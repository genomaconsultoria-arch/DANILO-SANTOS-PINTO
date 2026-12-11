import type Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";
import { carregarCampanha, type Campanha, type Contato } from "./campanha.js";
import {
  conversaDoChat,
  criarLigacao,
  estaNoOptout,
  lerHistorico,
  obterLigacao,
  registrarEvento,
  salvarHistorico,
  salvarLigacao,
  vincularChat,
  type Ligacao,
} from "./armazenamento.js";
import { podeLigarAgora } from "./compliance.js";
import { Agente } from "./agente.js";
import { textoAberturaWhatsapp } from "./prompt.js";
import { notificarResultado } from "./resultados.js";

/**
 * Agente de texto no WhatsApp usando o WAHA (WhatsApp HTTP API).
 * Mesmo "cérebro", mesmas campanhas e mesmas regras do agente de voz.
 */

// ---------------- cliente WAHA ----------------

export function wahaConfigurado(): boolean {
  return Boolean(config.waha.url);
}

async function waha<T = unknown>(metodo: "GET" | "POST", caminho: string, corpo?: Record<string, unknown>): Promise<T> {
  if (!wahaConfigurado()) throw new Error("Configure WAHA_URL no .env");
  const r = await fetch(`${config.waha.url}${caminho}`, {
    method: metodo,
    headers: {
      "content-type": "application/json",
      ...(config.waha.apiKey ? { "x-api-key": config.waha.apiKey } : {}),
    },
    body: corpo ? JSON.stringify({ session: config.waha.sessao, ...corpo }) : undefined,
  });
  const texto = await r.text();
  if (!r.ok) throw new Error(`WAHA ${r.status} em ${caminho}: ${texto.slice(0, 200)}`);
  return (texto ? JSON.parse(texto) : {}) as T;
}

const enviadosRecentes = new Map<string, string[]>(); // chatId -> últimos textos enviados pelo robô

async function enviarTexto(chatId: string, texto: string) {
  const lista = enviadosRecentes.get(chatId) ?? [];
  lista.push(texto.trim());
  enviadosRecentes.set(chatId, lista.slice(-20));
  await waha("POST", "/api/sendText", { chatId, text: texto });
}

const digitando = (chatId: string, ligado: boolean) =>
  waha("POST", ligado ? "/api/startTyping" : "/api/stopTyping", { chatId }).catch(() => {});
const marcarLido = (chatId: string) => waha("POST", "/api/sendSeen", { chatId }).catch(() => {});
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Descobre o chatId correto (no Brasil, alguns números existem sem o nono dígito no WhatsApp). */
async function chatIdDoTelefone(telefone: string): Promise<string | null> {
  const fone = telefone.replace(/\D/g, "");
  const r = await waha<{ numberExists?: boolean; chatId?: string }>(
    "GET",
    `/api/contacts/check-exists?phone=${fone}&session=${encodeURIComponent(config.waha.sessao)}`,
  );
  return r.numberExists && r.chatId ? r.chatId : null;
}

/** Envia a resposta como uma pessoa: várias mensagens curtas, com "digitando..." proporcional ao tamanho. */
async function enviarComoPessoa(chatId: string, texto: string) {
  const partes = texto
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 4);
  for (const parte of partes) {
    await digitando(chatId, true);
    await esperar(Math.min(6000, 800 + parte.length * 35));
    await digitando(chatId, false);
    await enviarTexto(chatId, parte);
  }
}

// ---------------- conversas ----------------

const telefoneDoChat = (chatId: string) => (chatId.endsWith("@c.us") ? `+${chatId.split("@")[0]}` : "+0000000000");

function expirou(lig: Ligacao): boolean {
  return Date.now() - Date.parse(lig.atualizadaEm) > config.waha.expiracaoHoras * 3_600_000;
}

async function finalizar(lig: Ligacao) {
  lig.status = "finalizada";
  salvarLigacao(lig);
  await notificarResultado(lig);
}

function novoAgente(campanha: Campanha, lig: Ligacao, abertura?: string) {
  const historico = lerHistorico(lig.id) as Anthropic.Beta.BetaMessageParam[] | undefined;
  return new Agente({ campanha, ligacao: lig, canal: "whatsapp", historico, abertura });
}

// Agrupa mensagens seguidas e garante uma resposta por vez em cada chat.
const pendentes = new Map<string, { textos: string[]; timer?: NodeJS.Timeout }>();
const emAndamento = new Map<string, Promise<void>>();

function agendarResposta(chatId: string, texto: string) {
  const p = pendentes.get(chatId) ?? { textos: [] };
  p.textos.push(texto);
  if (p.timer) clearTimeout(p.timer);
  p.timer = setTimeout(() => {
    const anterior = emAndamento.get(chatId) ?? Promise.resolve();
    const proxima = anterior.then(() => responder(chatId)).catch((err) => console.error("[whatsapp]", err));
    emAndamento.set(chatId, proxima);
  }, config.waha.esperaAgruparMs);
  pendentes.set(chatId, p);
}

async function responder(chatId: string) {
  const p = pendentes.get(chatId);
  if (!p?.textos.length) return;
  const textos = p.textos.splice(0);
  const lig = conversaDoChat(chatId);
  if (!lig || lig.pausada || lig.status === "finalizada") return;
  const campanha = carregarCampanha(lig.campanhaId);
  const agente = novoAgente(campanha, lig);

  await marcarLido(chatId);
  await digitando(chatId, true);
  let resposta = "";
  try {
    resposta = await agente.responder(textos.join("\n"));
  } catch (err) {
    registrarEvento(lig, "erro_ia", { erro: (err as Error).message });
    salvarLigacao(lig);
    await digitando(chatId, false);
    return; // sem resposta automática em caso de erro: melhor silêncio que mensagem errada
  }
  salvarHistorico(lig.id, agente.historico);
  await digitando(chatId, false);

  if (resposta) {
    lig.transcricao.push({ quem: "agente", texto: resposta, em: new Date().toISOString() });
    salvarLigacao(lig);
    await enviarComoPessoa(chatId, resposta);
  }

  const { transferirPara, encerrar } = agente.ctx.acoes;
  if (lig.pausada) {
    registrarEvento(lig, "aguardando_humano");
    if (transferirPara) {
      const aviso = [
        `🔔 *Atendimento humano solicitado* — ${campanha.empresa.nome}`,
        `Contato: ${lig.contato.nome} (${lig.contato.telefone})`,
        lig.resumo ? `Motivo: ${lig.resumo}` : "",
        lig.contato.telefone !== "+0000000000" ? `Abrir conversa: https://wa.me/${lig.contato.telefone.replace(/\D/g, "")}` : "",
        `Para devolver ao robô, escreva #retomar na conversa.`,
      ]
        .filter(Boolean)
        .join("\n");
      const destino = `${transferirPara.replace(/\D/g, "")}@c.us`;
      await enviarTexto(destino, aviso).catch((err) => registrarEvento(lig, "erro_aviso_humano", { erro: (err as Error).message }));
    }
    salvarLigacao(lig);
    await notificarResultado(lig);
  } else if (encerrar) {
    await finalizar(lig);
  } else {
    salvarLigacao(lig);
  }
}

// ---------------- webhook do WAHA ----------------

interface EventoWaha {
  event?: string;
  session?: string;
  payload?: {
    id?: string;
    from?: string;
    to?: string;
    fromMe?: boolean;
    body?: string;
    hasMedia?: boolean;
    type?: string;
    _data?: { notifyName?: string; type?: string };
  };
}

const vistos = new Set<string>();

export async function processarEventoWaha(evento: EventoWaha): Promise<void> {
  if (!["message", "message.any"].includes(evento.event ?? "")) return;
  if (evento.session && evento.session !== config.waha.sessao) return;
  const m = evento.payload;
  if (!m?.id || vistos.has(m.id)) return;
  vistos.add(m.id);
  if (vistos.size > 5000) vistos.clear();

  const chatId = (m.fromMe ? m.to : m.from) ?? "";
  if (!chatId || /@(g\.us|newsletter|broadcast)$/.test(chatId) || chatId === "status@broadcast") return;
  const corpo = (m.body ?? "").trim();

  // Mensagem enviada pelo próprio número: ou foi o robô, ou um humano assumiu pelo celular.
  if (m.fromMe) {
    const recentes = enviadosRecentes.get(chatId) ?? [];
    const idx = recentes.indexOf(corpo);
    if (idx >= 0) {
      recentes.splice(idx, 1);
      return;
    }
    const lig = conversaDoChat(chatId);
    if (!lig) return;
    if (corpo.toLowerCase() === "#retomar") {
      lig.pausada = false;
      registrarEvento(lig, "robo_retomado");
    } else if (!lig.pausada) {
      lig.pausada = true;
      registrarEvento(lig, "humano_assumiu");
    }
    if (corpo && !corpo.startsWith("#")) lig.transcricao.push({ quem: "agente", texto: `[humano] ${corpo}`, em: new Date().toISOString() });
    salvarLigacao(lig);
    return;
  }

  const texto = corpo || (m.hasMedia ? `[a pessoa enviou um ${m.type === "ptt" || m._data?.type === "ptt" ? "áudio" : "arquivo/imagem"} que você não consegue ver nem ouvir]` : "");
  if (!texto) return;

  let lig = conversaDoChat(chatId);
  if (lig && (lig.status === "finalizada" || expirou(lig))) {
    if (lig.status !== "finalizada") await finalizar(lig);
    lig = undefined;
  }
  if (!lig) {
    if (!config.waha.campanhaPadrao) {
      console.warn(`[whatsapp] mensagem de ${chatId} ignorada: defina WHATSAPP_CAMPANHA_PADRAO para atender conversas novas.`);
      return;
    }
    const campanha = carregarCampanha(config.waha.campanhaPadrao);
    const contato: Contato = {
      nome: m._data?.notifyName?.trim() || "cliente",
      telefone: telefoneDoChat(chatId),
      dados: { origem: "whatsapp recebido" },
    };
    lig = criarLigacao(campanha.id, contato, "whatsapp", chatId);
    lig.status = "em_andamento";
    registrarEvento(lig, "conversa_recebida");
    vincularChat(chatId, lig.id);
  }
  lig.transcricao.push({ quem: "cliente", texto, em: new Date().toISOString() });
  salvarLigacao(lig);
  if (!lig.pausada) agendarResposta(chatId, texto);
}

// ---------------- disparo ativo ----------------

const filaDisparo: { campanha: Campanha; ligacao: Ligacao }[] = [];
let processando = false;

async function processarDisparos() {
  if (processando) return;
  processando = true;
  try {
    while (filaDisparo.length) {
      const { campanha, ligacao } = filaDisparo.shift()!;
      const janela = podeLigarAgora(campanha.compliance);
      if (!janela.permitido || estaNoOptout(ligacao.contato.telefone)) {
        ligacao.status = "falha";
        registrarEvento(ligacao, "nao_disparada", { motivo: janela.motivo ?? "número no opt-out" });
        salvarLigacao(ligacao);
        continue;
      }
      try {
        const chatId = await chatIdDoTelefone(ligacao.contato.telefone);
        if (!chatId) {
          ligacao.status = "falha";
          ligacao.resultado = "falha";
          registrarEvento(ligacao, "sem_whatsapp");
          salvarLigacao(ligacao);
          continue;
        }
        const atual = conversaDoChat(chatId);
        if (atual && atual.status !== "finalizada" && !expirou(atual)) {
          ligacao.status = "falha";
          registrarEvento(ligacao, "nao_disparada", { motivo: "já existe conversa em andamento", conversa: atual.id });
          salvarLigacao(ligacao);
          continue;
        }
        const abertura = textoAberturaWhatsapp(campanha, ligacao.contato);
        ligacao.chatId = chatId;
        ligacao.status = "em_andamento";
        vincularChat(chatId, ligacao.id);
        const agente = novoAgente(campanha, ligacao, abertura);
        salvarHistorico(ligacao.id, agente.historico);
        await enviarComoPessoa(chatId, abertura);
        ligacao.transcricao.push({ quem: "agente", texto: abertura, em: new Date().toISOString() });
        registrarEvento(ligacao, "whatsapp_enviado", { chatId });
      } catch (err) {
        ligacao.status = "falha";
        ligacao.resultado = "falha";
        registrarEvento(ligacao, "erro_disparo", { erro: (err as Error).message });
      }
      salvarLigacao(ligacao);
      // Intervalo com variação aleatória: disparos em rajada levam o número a ser bloqueado.
      await esperar(config.waha.intervaloDisparoMs * (0.7 + Math.random() * 0.6));
    }
  } finally {
    processando = false;
  }
}

export function enfileirarWhatsapp(campanha: Campanha, contatos: Contato[]) {
  const criadas: { id: string; telefone: string; status: string }[] = [];
  for (const contato of contatos) {
    if (estaNoOptout(contato.telefone)) {
      criadas.push({ id: "", telefone: contato.telefone, status: "ignorado (opt-out)" });
      continue;
    }
    const ligacao = criarLigacao(campanha.id, contato, "whatsapp");
    filaDisparo.push({ campanha, ligacao });
    criadas.push({ id: ligacao.id, telefone: contato.telefone, status: "na fila" });
  }
  void processarDisparos();
  return criadas;
}

/** Painel: devolve a conversa ao robô depois que um humano a assumiu. */
export function retomarConversa(id: string): Ligacao | undefined {
  const lig = obterLigacao(id);
  if (!lig || lig.canal !== "whatsapp") return undefined;
  lig.pausada = false;
  registrarEvento(lig, "robo_retomado", { via: "painel" });
  salvarLigacao(lig);
  return lig;
}
