import twilio from "twilio";
import { config } from "./config.js";
import type { Campanha } from "./campanha.js";
import type { Ligacao } from "./armazenamento.js";
import { textoAbertura } from "./prompt.js";

let _cliente: ReturnType<typeof twilio> | undefined;
export function clienteTwilio() {
  if (!config.twilio.accountSid || !config.twilio.authToken) throw new Error("Configure TWILIO_ACCOUNT_SID e TWILIO_AUTH_TOKEN no .env");
  _cliente ??= twilio(config.twilio.accountSid, config.twilio.authToken);
  return _cliente;
}

function urlWs(): string {
  return config.urlPublica.replace(/^http/, "ws") + "/relay";
}

/**
 * TwiML que conecta a ligação ao ConversationRelay: a Twilio converte a fala da
 * pessoa em texto (STT), envia ao nosso WebSocket, e transforma nossa resposta
 * em voz (TTS) — com suporte a interrupção.
 */
export function twimlConversa(c: Campanha, lig: Ligacao): string {
  const r = new twilio.twiml.VoiceResponse();
  const connect = r.connect({ action: `${config.urlPublica}/twilio/fim-relay?ligacao=${lig.id}` });
  const relay = connect.conversationRelay({
    url: urlWs(),
    welcomeGreeting: textoAbertura(c, lig.contato),
    welcomeGreetingInterruptible: "any",
    language: c.agente.idioma,
    ttsProvider: c.voz.provedorTts,
    ...(c.voz.voz ? { voice: c.voz.voz } : {}),
    transcriptionProvider: c.voz.provedorStt,
    interruptible: "any",
    dtmfDetection: true,
    ...(c.voz.dicas.length ? { hints: c.voz.dicas.join(",") } : {}),
  });
  relay.parameter({ name: "ligacaoId", value: lig.id });
  relay.parameter({ name: "token", value: lig.token });
  return r.toString();
}

export async function iniciarLigacao(c: Campanha, lig: Ligacao): Promise<string> {
  if (!config.urlPublica.startsWith("https://")) throw new Error("Configure URL_PUBLICA com https:// no .env");
  if (!config.twilio.numeroOrigem) throw new Error("Configure TWILIO_NUMERO_ORIGEM no .env");
  const chamada = await clienteTwilio().calls.create({
    to: lig.contato.telefone,
    from: config.twilio.numeroOrigem,
    twiml: twimlConversa(c, lig),
    timeLimit: Math.round(c.compliance.duracaoMaximaMin * 60),
    timeout: 30,
    // Detecção de caixa postal em segundo plano: se for máquina, deixamos recado neutro.
    machineDetection: "DetectMessageEnd",
    asyncAmd: "true",
    asyncAmdStatusCallback: `${config.urlPublica}/twilio/amd?ligacao=${lig.id}`,
    statusCallback: `${config.urlPublica}/twilio/status?ligacao=${lig.id}`,
    statusCallbackEvent: ["completed"],
    // Gravação da chamada (avisada na abertura). Desligue com GRAVAR_LIGACOES=false.
    record: config.gravarLigacoes,
    // Operadora brasileira conectada via BYOC (número local/0303, custo menor).
    ...(config.twilio.byocTrunkSid ? { byoc: config.twilio.byocTrunkSid } : {}),
  });
  return chamada.sid;
}

export function twimlRecado(texto: string): string {
  const r = new twilio.twiml.VoiceResponse();
  r.say({ language: "pt-BR", voice: "Polly.Camila-Neural" }, texto);
  r.hangup();
  return r.toString();
}
