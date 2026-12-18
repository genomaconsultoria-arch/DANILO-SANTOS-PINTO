import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// WAHA falso: registra as chamadas recebidas.
const chamadas: { caminho: string; corpo: any }[] = [];
let servidor: http.Server;
const dados = fs.mkdtempSync(path.join(os.tmpdir(), "genoma-wpp-"));

beforeAll(async () => {
  servidor = http.createServer((req, res) => {
    let corpo = "";
    req.on("data", (c) => (corpo += c));
    req.on("end", () => {
      chamadas.push({ caminho: req.url ?? "", corpo: corpo ? JSON.parse(corpo) : null });
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/api/contacts/check-exists"))
        return res.end(JSON.stringify({ numberExists: true, chatId: "551199998888@c.us" }));
      res.end("{}");
    });
  });
  await new Promise<void>((r) => servidor.listen(0, r));
  const porta = (servidor.address() as { port: number }).port;
  process.env.WAHA_URL = `http://127.0.0.1:${porta}`;
  process.env.WAHA_SESSAO = "default";
  process.env.PASTA_DADOS = dados;
  process.env.WHATSAPP_INTERVALO_DISPARO_MS = "10";
  process.env.WEBHOOK_RESULTADOS = "";
});
afterAll(() => servidor.close());

describe("WhatsApp", () => {
  it("dispara abertura, detecta humano assumindo e retoma", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T13:00:00Z")); // quinta 10h SP
    const { carregarCampanha } = await import("../src/campanha.js");
    const wpp = await import("../src/whatsapp.js");
    const arm = await import("../src/armazenamento.js");

    const campanha = carregarCampanha("sdr-exemplo");
    const [criada] = wpp.enfileirarWhatsapp(campanha, [{ nome: "Ana Souza", telefone: "+5511999998888", dados: {} }]);
    await vi.waitFor(() => expect(chamadas.some((c) => c.caminho === "/api/sendText")).toBe(true), { timeout: 8000 });

    const envio = chamadas.find((c) => c.caminho === "/api/sendText")!;
    expect(envio.corpo.chatId).toBe("551199998888@c.us"); // usa o chatId devolvido pelo WAHA
    expect(envio.corpo.text).toMatch(/^Oi, Ana!/);

    await vi.waitFor(() => expect(arm.obterLigacao(criada!.id)?.status).toBe("em_andamento"));
    expect(arm.lerHistorico(criada!.id)).toHaveLength(2);

    // eco da própria mensagem do robô: ignorado
    await wpp.processarEventoWaha({ event: "message.any", session: "default", payload: { id: "a1", fromMe: true, to: "551199998888@c.us", body: envio.corpo.text } });
    expect(arm.obterLigacao(criada!.id)?.pausada).toBeFalsy();

    // humano escreve pelo celular: robô pausa
    await wpp.processarEventoWaha({ event: "message.any", session: "default", payload: { id: "a2", fromMe: true, to: "551199998888@c.us", body: "Oi Ana, aqui é o Pedro" } });
    expect(arm.obterLigacao(criada!.id)?.pausada).toBe(true);

    // cliente responde enquanto humano atende: só registra, não chama a IA
    await wpp.processarEventoWaha({ event: "message", session: "default", payload: { id: "a3", from: "551199998888@c.us", body: "Oi Pedro!" } });
    const lig = arm.obterLigacao(criada!.id)!;
    expect(lig.transcricao.at(-1)).toMatchObject({ quem: "cliente", texto: "Oi Pedro!" });

    // ignora grupos e mensagens repetidas
    await wpp.processarEventoWaha({ event: "message", session: "default", payload: { id: "a4", from: "123@g.us", body: "oi" } });
    await wpp.processarEventoWaha({ event: "message", session: "default", payload: { id: "a3", from: "551199998888@c.us", body: "Oi Pedro!" } });
    expect(arm.obterLigacao(criada!.id)!.transcricao.filter((t) => t.texto === "Oi Pedro!")).toHaveLength(1);

    expect(wpp.retomarConversa(criada!.id)?.pausada).toBe(false);
    vi.useRealTimers();
  }, 15000);
});
