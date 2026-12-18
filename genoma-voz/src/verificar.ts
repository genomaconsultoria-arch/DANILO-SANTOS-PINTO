/**
 * Confere se o .env e as contas estão prontos: `npm run verificar`
 * Não faz ligações nem envia mensagens; só leituras.
 */
import Anthropic from "@anthropic-ai/sdk";
import twilio from "twilio";
import { config } from "./config.js";
import { listarCampanhas } from "./campanha.js";
import { agendaConfigurada } from "./agenda.js";

type Status = "ok" | "aviso" | "erro";
const linhas: [Status, string, string][] = [];
const marca = { ok: "✅", aviso: "⚠️ ", erro: "❌" };
const registrar = (s: Status, item: string, detalhe = "") => linhas.push([s, item, detalhe]);

async function checar(item: string, fn: () => Promise<string | void>) {
  try {
    registrar("ok", item, (await fn()) ?? "");
  } catch (err) {
    registrar("erro", item, (err as Error).message);
  }
}

// Campanhas
await checar("Campanhas", async () => {
  const cs = listarCampanhas();
  const semVoz = cs.filter((c) => !c.voz.voz);
  if (semVoz.length) registrar("aviso", "Voz das campanhas", `usando a voz padrão da Twilio em: ${semVoz.map((c) => c.id).join(", ")} (escolha uma voz no ElevenLabs para personalizar)`);
  return cs.map((c) => `${c.id} (${c.tipo})`).join(", ");
});

// Servidor
if (!config.urlPublica.startsWith("https://")) registrar("erro", "URL_PUBLICA", "precisa ser https:// e acessível pela internet");
else registrar("ok", "URL_PUBLICA", config.urlPublica);
if (!config.painelToken || config.painelToken.length < 16) registrar("erro", "PAINEL_TOKEN", "defina um token com 16+ caracteres");
else registrar("ok", "PAINEL_TOKEN");

// Anthropic
await checar("Claude (Anthropic)", async () => {
  const m = await new Anthropic().models.retrieve(config.claude.modelo);
  return `${m.display_name}, esforço ${config.claude.esforco}`;
});

// Twilio
if (!config.twilio.accountSid || !config.twilio.authToken) {
  registrar("erro", "Twilio", "preencha TWILIO_ACCOUNT_SID e TWILIO_AUTH_TOKEN");
} else {
  const cli = twilio(config.twilio.accountSid, config.twilio.authToken);
  await checar("Twilio — conta", async () => {
    const conta = await cli.api.v2010.accounts(config.twilio.accountSid).fetch();
    if (conta.type === "Trial")
      registrar("aviso", "Twilio — conta de teste", "só liga para números verificados e toca um aviso da Twilio; faça o upgrade para produção");
    return `${conta.friendlyName} (${conta.status}, ${conta.type})`;
  });
  await checar("Twilio — número de origem", async () => {
    if (!config.twilio.numeroOrigem) throw new Error("preencha TWILIO_NUMERO_ORIGEM (formato +55...)");
    if (config.twilio.byocTrunkSid) return `${config.twilio.numeroOrigem} via operadora BYOC ${config.twilio.byocTrunkSid}`;
    const nums = await cli.incomingPhoneNumbers.list({ phoneNumber: config.twilio.numeroOrigem, limit: 1 });
    if (nums.length) return `${config.twilio.numeroOrigem} (comprado na Twilio)`;
    const verificados = await cli.outgoingCallerIds.list({ phoneNumber: config.twilio.numeroOrigem, limit: 1 });
    if (verificados.length) return `${config.twilio.numeroOrigem} (número próprio verificado)`;
    throw new Error(`${config.twilio.numeroOrigem} não pertence à conta nem está verificado`);
  });
}

// WhatsApp
if (!config.waha.url) registrar("aviso", "WhatsApp (WAHA)", "WAHA_URL vazio — agente de WhatsApp desligado");
else
  await checar("WhatsApp (WAHA)", async () => {
    const r = await fetch(`${config.waha.url}/api/sessions/${encodeURIComponent(config.waha.sessao)}`, {
      headers: config.waha.apiKey ? { "x-api-key": config.waha.apiKey } : {},
    });
    if (!r.ok) throw new Error(`WAHA respondeu ${r.status}`);
    const sessao = (await r.json()) as { status?: string; me?: { id?: string } };
    if (sessao.status !== "WORKING") throw new Error(`sessão "${config.waha.sessao}" está ${sessao.status} (conecte pelo QR Code)`);
    if (!config.waha.tokenWebhook) registrar("erro", "WAHA_TOKEN_WEBHOOK", "defina o segredo do webhook");
    if (!config.waha.campanhaPadrao) registrar("aviso", "WHATSAPP_CAMPANHA_PADRAO", "sem ela, mensagens recebidas não são respondidas");
    return `sessão ${config.waha.sessao} conectada${sessao.me?.id ? ` (${sessao.me.id})` : ""}`;
  });

// Voz humanizada no WhatsApp (ElevenLabs)
if (!config.elevenlabs.apiKey)
  registrar(config.waha.url && config.whatsappResposta !== "texto" ? "aviso" : "ok", "ElevenLabs", config.waha.url ? "ELEVENLABS_API_KEY vazio — WhatsApp responde só em texto e não entende áudios" : "não usado");
else
  await checar("ElevenLabs", async () => {
    const r = await fetch(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(config.elevenlabs.vozId)}`, {
      headers: { "xi-api-key": config.elevenlabs.apiKey },
    });
    if (r.status === 401) throw new Error("chave inválida");
    if (!r.ok) throw new Error(`voz ${config.elevenlabs.vozId} não encontrada (${r.status}) — adicione-a em My Voices`);
    const voz = (await r.json()) as { name?: string };
    return `voz "${voz.name}" — WhatsApp responde em ${config.whatsappResposta}`;
  });

// Google
if (!agendaConfigurada()) registrar("aviso", "Google Agenda", "não conectado — reuniões serão só registradas (rode npm run google:autorizar)");
else registrar("ok", "Google Agenda", "credenciais presentes (teste real ao agendar)");

console.log("\nVerificação do Genoma Voz\n");
for (const [s, item, detalhe] of linhas) console.log(`${marca[s]} ${item}${detalhe ? ` — ${detalhe}` : ""}`);
const erros = linhas.filter(([s]) => s === "erro").length;
console.log(erros ? `\n${erros} item(ns) para corrigir.\n` : "\nTudo pronto para ligar.\n");
process.exit(erros ? 1 : 0);
