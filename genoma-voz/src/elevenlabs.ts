import { config } from "./config.js";

/**
 * ElevenLabs: transforma a resposta do agente em áudio com voz humanizada (TTS)
 * e transcreve os áudios que o cliente manda no WhatsApp (STT).
 */

const API = "https://api.elevenlabs.io/v1";

export function elevenlabsConfigurado(): boolean {
  return Boolean(config.elevenlabs.apiKey && config.elevenlabs.vozId);
}

/** Modelo usado se o configurado for recusado pela ElevenLabs. */
const MODELO_RESERVA = "eleven_multilingual_v2";

/** Modelos expressivos: entendem marcações como [breathes], [exhales], [laughs softly]. */
export function modeloAceitaTags(modelo: string): boolean {
  return /^eleven_v[3-9]/.test(modelo);
}

/**
 * Tira as marcações de emoção/respiração ("[exhales]", "[risos]") de um texto.
 * Links em markdown ("[texto](url)") não são tocados.
 */
export function semTags(texto: string): string {
  return texto
    .replace(/\[[^\[\]\n]{1,40}\](?!\()/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.!?…])/g, "$1")
    .trim();
}

/** Texto -> áudio MP3. Se o modelo expressivo falhar, tenta de novo com o modelo clássico. */
export async function gerarAudio(texto: string): Promise<Buffer> {
  const { modelo } = config.elevenlabs;
  try {
    return await sintetizar(texto, modelo);
  } catch (err) {
    const status = (err as { status?: number }).status ?? 0;
    if (modelo === MODELO_RESERVA || status < 400 || status >= 500 || status === 401) throw err;
    console.error(`[elevenlabs] modelo ${modelo} recusado (${status}); usando ${MODELO_RESERVA}`);
    return sintetizar(texto, MODELO_RESERVA);
  }
}

async function sintetizar(texto: string, modelo: string): Promise<Buffer> {
  const { apiKey, vozId, estabilidade, similaridade, velocidade } = config.elevenlabs;
  const expressivo = modeloAceitaTags(modelo);
  const r = await fetch(`${config.elevenlabs.urlApi ?? API}/text-to-speech/${encodeURIComponent(vozId)}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": apiKey, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({
      text: expressivo ? texto : semTags(texto),
      model_id: modelo,
      language_code: modelo.includes("multilingual_v2") ? undefined : "pt",
      voice_settings: {
        // Os modelos expressivos só aceitam 0 (criativo), 0.5 (natural) ou 1 (robusto).
        stability: expressivo ? Math.round(estabilidade * 2) / 2 : estabilidade,
        similarity_boost: similaridade,
        speed: velocidade,
      },
    }),
  });
  if (!r.ok) {
    const erro = new Error(`ElevenLabs TTS ${r.status}: ${(await r.text()).slice(0, 200)}`) as Error & { status: number };
    erro.status = r.status;
    throw erro;
  }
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
