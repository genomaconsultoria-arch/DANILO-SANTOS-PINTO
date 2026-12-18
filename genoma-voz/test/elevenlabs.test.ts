import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const pedidos: { model_id: string; text: string; voice_settings: { stability: number } }[] = [];
let servidor: ReturnType<typeof createServer>;

beforeAll(async () => {
  servidor = createServer((req, res) => {
    let corpo = "";
    req.on("data", (c) => (corpo += c));
    req.on("end", () => {
      const pedido = JSON.parse(corpo);
      pedidos.push(pedido);
      if (pedido.model_id === "eleven_v3") {
        res.statusCode = 400;
        return res.end('{"detail":"model not available"}');
      }
      res.setHeader("content-type", "audio/mpeg");
      res.end("MP3");
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  Object.assign(process.env, {
    ELEVENLABS_API_KEY: "chave",
    ELEVENLABS_VOZ_ID: "voz",
    ELEVENLABS_URL_API: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
  });
  vi.resetModules();
});

afterAll(() => servidor.close());

describe("ElevenLabs", () => {
  it("tira as marcações de voz do texto escrito, sem mexer em links", async () => {
    const { semTags } = await import("../src/elevenlabs.js");
    expect(semTags("Oi, [laughs softly] tudo bem? [exhales]")).toBe("Oi, tudo bem?");
    expect(semTags("[breathes] Então...")).toBe("Então...");
    expect(semTags("veja [o site](https://x.com)")).toBe("veja [o site](https://x.com)");
  });

  it("se o modelo expressivo for recusado, gera com o modelo clássico e sem marcações", async () => {
    const { gerarAudio } = await import("../src/elevenlabs.js");
    const mp3 = await gerarAudio("Então... [exhales] te explico, viu?");
    expect(mp3.toString()).toBe("MP3");
    expect(pedidos.map((p) => p.model_id)).toEqual(["eleven_v3", "eleven_multilingual_v2"]);
    expect(pedidos[0].text).toBe("Então... [exhales] te explico, viu?");
    expect(pedidos[0].voice_settings.stability).toBe(0.5);
    expect(pedidos[1].text).toBe("Então... te explico, viu?");
    expect(pedidos[1].voice_settings.stability).toBe(0.4);
  });
});
