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

export interface Ligacao {
  id: string;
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

export function criarLigacao(campanhaId: string, contato: Contato): Ligacao {
  garantirPastas();
  const agora = new Date().toISOString();
  const lig: Ligacao = {
    id: crypto.randomUUID(),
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
