import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// A IA é simulada: aqui testamos só o caminho do áudio (WAHA <-> ElevenLabs).
const recebidoPelaIa: string[] = [];
vi.mock("../src/agente.js", () => ({
  Agente: class {
    historico: unknown[] = [];
    ctx = { acoes: {} };
    async responder(texto: string) {
      recebidoPelaIa.push(texto);
      return "Claro, [exhales] te explico agora mesmo! *Fica R$ 980,00* 😊\n\n[laughs softly] Segue a proposta: https://genomaconsultoria.com/proposta";
    }
  },
}));

const chamadasWaha: { caminho: string; corpo: any }[] = [];
const chamadasEleven: { caminho: string; corpo: string; chave?: string }[] = [];
const servidores: http.Server[] = [];
const dados = fs.mkdtempSync(path.join(os.tmpdir(), "genoma-wpp-audio-"));

function subir(handler: http.RequestListener): Promise<number> {
  const s = http.createServer(handler);
  servidores.push(s);
  return new Promise((r) => s.listen(0, () => r((s.address() as { port: number }).port)));
}

beforeAll(async () => {
  const portaWaha = await subir((req, res) => {
    let corpo = "";
    req.on("data", (c) => (corpo += c));
    req.on("end", () => {
      if (req.url?.startsWith("/api/files/")) {
        expect(req.headers["x-api-key"]).toBe("chave-waha");
        return res.end(Buffer.from("OGG-DO-CLIENTE"));
      }
      chamadasWaha.push({ caminho: req.url ?? "", corpo: corpo ? JSON.parse(corpo) : null });
      res.setHeader("content-type", "application/json");
      res.end("{}");
    });
  });
  const portaEleven = await subir((req, res) => {
    const partes: Buffer[] = [];
    req.on("data", (c) => partes.push(c));
    req.on("end", () => {
      chamadasEleven.push({ caminho: req.url ?? "", corpo: Buffer.concat(partes).toString("latin1"), chave: req.headers["xi-api-key"] as string });
      if (req.url?.startsWith("/speech-to-text")) {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ text: "quero saber quanto custa a consultoria" }));
      }
      res.setHeader("content-type", "audio/mpeg");
      res.end(Buffer.from("MP3-FALSO"));
    });
  });
  Object.assign(process.env, {
    WAHA_URL: `http://127.0.0.1:${portaWaha}`,
    WAHA_API_KEY: "chave-waha",
    WAHA_SESSAO: "default",
    PASTA_DADOS: dados,
    WHATSAPP_CAMPANHA_PADRAO: "sdr-exemplo",
    WHATSAPP_ESPERA_MS: "10",
    WHATSAPP_RESPOSTA: "audio",
    WEBHOOK_RESULTADOS: "",
    ELEVENLABS_API_KEY: "chave-eleven",
    ELEVENLABS_VOZ_ID: "voz-teste",
    ELEVENLABS_URL_API: `http://127.0.0.1:${portaEleven}`,
  });
});
afterAll(() => servidores.forEach((s) => s.close()));

describe("WhatsApp com voz (ElevenLabs)", () => {
  it("transcreve o áudio do cliente e responde em áudio, com o link por escrito", async () => {
    const wpp = await import("../src/whatsapp.js");
    const arm = await import("../src/armazenamento.js");
    const chat = "5511988887777@c.us";

    await wpp.processarEventoWaha({
      event: "message",
      session: "default",
      payload: {
        id: "aud1",
        from: chat,
        hasMedia: true,
        type: "ptt",
        _data: { notifyName: "João" },
        // o WAHA costuma mandar a URL com o endereço interno dele: precisa ser reescrita
        media: { url: "http://localhost:3000/api/files/default/aud1.oga", mimetype: "audio/ogg; codecs=opus" },
      },
    });

    // transcrição chegou à IA
    await vi.waitFor(() => expect(recebidoPelaIa).toHaveLength(1), { timeout: 5000 });
    expect(recebidoPelaIa[0]).toBe("🎤 (áudio) quero saber quanto custa a consultoria");
    const stt = chamadasEleven.find((c) => c.caminho.startsWith("/speech-to-text"))!;
    expect(stt.chave).toBe("chave-eleven");
    expect(stt.corpo).toContain("OGG-DO-CLIENTE");
    expect(stt.corpo).toContain("scribe_v1");

    // resposta: um áudio + o link por escrito
    await vi.waitFor(() => expect(chamadasWaha.some((c) => c.caminho === "/api/sendText")).toBe(true), { timeout: 15000 });
    const tts = chamadasEleven.find((c) => c.caminho.startsWith("/text-to-speech/voz-teste"))!;
    const pedidoTts = JSON.parse(tts.corpo);
    expect(pedidoTts.text).toBe("Claro, [exhales] te explico agora mesmo! Fica R$ 980,00"); // sem asteriscos nem emoji, com a respiração
    expect(pedidoTts.model_id).toBe("eleven_v3");
    expect(pedidoTts.voice_settings.stability).toBe(0.5);

    const voz = chamadasWaha.find((c) => c.caminho === "/api/sendVoice")!;
    expect(voz.corpo).toMatchObject({ chatId: chat, convert: true, session: "default" });
    expect(Buffer.from(voz.corpo.file.data, "base64").toString()).toBe("MP3-FALSO");
    expect(chamadasWaha.some((c) => c.caminho === "/api/default/presence" && c.corpo.presence === "recording")).toBe(true);

    const textos = chamadasWaha.filter((c) => c.caminho === "/api/sendText").map((c) => c.corpo.text);
    expect(textos).toEqual(["Segue a proposta: https://genomaconsultoria.com/proposta"]); // marcação [..] não vai por escrito

    // eco do áudio enviado pelo próprio robô não pausa a conversa
    await wpp.processarEventoWaha({ event: "message.any", session: "default", payload: { id: "eco1", fromMe: true, to: chat, hasMedia: true, type: "ptt" } });
    const lig = arm.conversaDoChat(chat)!;
    expect(lig.pausada).toBeFalsy();
    expect(lig.contato.nome).toBe("João");
  }, 20000);
});
