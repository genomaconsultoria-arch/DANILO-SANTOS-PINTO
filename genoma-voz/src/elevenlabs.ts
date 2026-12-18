import { config } from "./config.js";

/**
 * ElevenLabs: transforma a resposta do agente em áudio com voz humanizada (TTS)
 * e transcreve os áudios que o cliente manda no WhatsApp (STT).
 */

const API = "https://api.elevenlabs.io/v1";

export function elevenlabsConfigurado(): boolean {
  return Boolean(config.elevenlabs.apiKey && config.elevenlabs.vozId);
}

/** Texto -> áudio MP3. */
export async function gerarAudio(texto: string): Promise<Buffer> {
  const { apiKey, vozId, modelo, estabilidade, similaridade, velocidade } = config.elevenlabs;
  const r = await fetch(`${config.elevenlabs.urlApi ?? API}/text-to-speech/${encodeURIComponent(vozId)}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": apiKey, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({
      text: texto,
      model_id: modelo,
      language_code: modelo.includes("multilingual_v2") ? undefined : "pt",
      voice_settings: { stability: estabilidade, similarity_boost: similaridade, speed: velocidade },
    }),
  });
  if (!r.ok) throw new Error(`ElevenLabs TTS ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Áudio do cliente -> texto (Scribe). */
export async function transcreverAudio(audio: Buffer, mimetype = "audio/ogg"): Promise<string> {
  const form = new FormData();
  form.append("model_id", config.elevenlabs.modeloTranscricao);
  form.append("language_code", "por");
  form.append("file", new Blob([new Uint8Array(audio)], { type: mimetype }), "audio.ogg");
  const r = await fetch(`${config.elevenlabs.urlApi ?? API}/speech-to-text`, {
    method: "POST",
    headers: { "xi-api-key": config.elevenlabs.apiKey },
    body: form,
  });
  if (!r.ok) throw new Error(`ElevenLabs STT ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const json = (await r.json()) as { text?: string };
  return (json.text ?? "").trim();
}

/**
 * Prepara o texto para ser falado: tira formatação do WhatsApp, emojis e símbolos
 * que soariam estranhos em voz alta.
 */
export function textoParaFala(texto: string): string {
  return texto
    .replace(/[*_~`#>]/g, "")
    .replace(/\[(.*?)\]\(.*?\)/g, "$1")
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .replace(/\s+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Partes que precisam ir por escrito mesmo no modo áudio: links, e-mails,
 * chaves Pix/códigos de barras e números longos (ninguém anota isso ouvindo).
 */
export function precisaIrPorEscrito(parte: string): boolean {
  return /https?:\/\/|www\.|\S+@\S+\.\S+|\d[\d .\-/]{9,}\d/.test(parte);
}
