import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "./config.js";
import type { Contato } from "./campanha.js";
import { normalizarTelefone } from "./compliance.js";

/**
 * Armazenamento simples em arquivos JSON (pasta /data). Suficiente para começar;
 * para volume alto, troque por um banco (Postgres/Supabase) mantendo esta interface.
 */

export type Resultado =
  | "reuniao_agendada"
  | "qualificado_sem_reuniao"
  | "nao_qualificado"
  | "acordo_fechado"
  | "promessa_pagamento"
  | "retorno_agendado"
  | "transferido_humano"
  | "recusou"
  | "pessoa_errada"
  | "optout"
  | "caixa_postal"
  | "nao_atendeu"
  | "falha"
  | "sem_resultado";

export interface Evento {
  em: string;
  tipo: string;
  dados: Record<string, unknown>;
}

export type Canal = "voz" | "whatsapp";

/** Uma conversa com um contato: ligação telefônica ou conversa de WhatsApp. */
export interface Ligacao {
  id: string;
  canal: Canal;
  /** WhatsApp: identificador do chat no WAHA (ex.: 5511999998888@c.us). */
  chatId?: string;
  /** WhatsApp: robô pausado porque um humano assumiu a conversa. */
  pausada?: boolean;
  /** Segredo usado para autenticar o WebSocket da Twilio para esta ligação. */
  token: string;
  campanhaId: string;
  contato: Contato;
  callSid?: string;
  status: "criada" | "chamando" | "em_andamento" | "finalizada" | "falha";
  resultado: Resultado;
  resumo?: string;
  identidadeVerificada: boolean;
  transcricao: { quem: "agente" | "cliente"; texto: string; em: string }[];
  eventos: Evento[];
  criadaEm: string;
  atualizadaEm: string;
}

const pastaLigacoes = () => path.join(config.pastaDados, "ligacoes");
const arquivoOptout = () => path.join(config.pastaDados, "optout.json");

function garantirPastas() {
  fs.mkdirSync(pastaLigacoes(), { recursive: true });
}

export function criarLigacao(campanhaId: string, contato: Contato, canal: Canal = "voz", chatId?: string): Ligacao {
  garantirPastas();
  const agora = new Date().toISOString();
  const lig: Ligacao = {
    id: crypto.randomUUID(),
    canal,
    ...(chatId ? { chatId } : {}),
    token: crypto.randomBytes(24).toString("hex"),
    campanhaId,
    contato,
    status: "criada",
    resultado: "sem_resultado",
    identidadeVerificada: false,
    transcricao: [],
    eventos: [],
    criadaEm: agora,
    atualizadaEm: agora,
  };
  salvarLigacao(lig);
  return lig;
}

export function salvarLigacao(lig: Ligacao): void {
  garantirPastas();
  lig.atualizadaEm = new Date().toISOString();
  const destino = path.join(pastaLigacoes(), `${lig.id}.json`);
  const tmp = `${destino}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(lig, null, 2));
  fs.renameSync(tmp, destino);
}

export function obterLigacao(id: string): Ligacao | undefined {
  if (!/^[0-9a-f-]{36}$/.test(id)) return undefined;
  const arq = path.join(pastaLigacoes(), `${id}.json`);
  return fs.existsSync(arq) ? (JSON.parse(fs.readFileSync(arq, "utf8")) as Ligacao) : undefined;
}

export function listarLigacoes(limite = 200): Ligacao[] {
  garantirPastas();
  return fs
    .readdirSync(pastaLigacoes())
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(pastaLigacoes(), f), "utf8")) as Ligacao)
    .map((l) => ({ ...l, canal: l.canal ?? "voz" }))
    .sort((a, b) => b.criadaEm.localeCompare(a.criadaEm))
    .slice(0, limite);
}

export function registrarEvento(lig: Ligacao, tipo: string, dados: Record<string, unknown> = {}): void {
  lig.eventos.push({ em: new Date().toISOString(), tipo, dados });
}

function lerOptouts(): string[] {
  if (!fs.existsSync(arquivoOptout())) return [];
  return JSON.parse(fs.readFileSync(arquivoOptout(), "utf8")) as string[];
}

export function estaNoOptout(telefone: string): boolean {
  return lerOptouts().includes(normalizarTelefone(telefone));
}

export function adicionarOptout(telefone: string): void {
  fs.mkdirSync(config.pastaDados, { recursive: true });
  const lista = new Set(lerOptouts());
  lista.add(normalizarTelefone(telefone));
  fs.writeFileSync(arquivoOptout(), JSON.stringify([...lista], null, 2));
}

// ---------- histórico da IA (necessário para conversas longas de WhatsApp) ----------

const pastaHistoricos = () => path.join(config.pastaDados, "historicos");

export function salvarHistorico(id: string, mensagens: unknown[]): void {
  fs.mkdirSync(pastaHistoricos(), { recursive: true });
  const destino = path.join(pastaHistoricos(), `${id}.json`);
  fs.writeFileSync(`${destino}.tmp`, JSON.stringify(mensagens));
  fs.renameSync(`${destino}.tmp`, destino);
}

export function lerHistorico(id: string): unknown[] | undefined {
  const arq = path.join(pastaHistoricos(), `${id}.json`);
  return fs.existsSync(arq) ? (JSON.parse(fs.readFileSync(arq, "utf8")) as unknown[]) : undefined;
}

// ---------- índice chat do WhatsApp -> conversa atual ----------

const arquivoIndice = () => path.join(config.pastaDados, "whatsapp-conversas.json");

function lerIndice(): Record<string, string> {
  return fs.existsSync(arquivoIndice()) ? (JSON.parse(fs.readFileSync(arquivoIndice(), "utf8")) as Record<string, string>) : {};
}

export function conversaDoChat(chatId: string): Ligacao | undefined {
  const id = lerIndice()[chatId];
  return id ? obterLigacao(id) : undefined;
}

export function vincularChat(chatId: string, ligacaoId: string): void {
  fs.mkdirSync(config.pastaDados, { recursive: true });
  const indice = lerIndice();
  indice[chatId] = ligacaoId;
  fs.writeFileSync(arquivoIndice(), JSON.stringify(indice, null, 2));
}
