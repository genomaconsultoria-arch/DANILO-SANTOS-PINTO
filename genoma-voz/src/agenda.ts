import crypto from "node:crypto";
import { JWT, OAuth2Client } from "google-auth-library";
import { config } from "./config.js";
import { momentoLocal } from "./compliance.js";

/**
 * Integração com o Google Agenda (API REST v3).
 * - OAuth (GOOGLE_CLIENT_ID/SECRET/REFRESH_TOKEN): age como a sua conta Google; pode convidar participantes.
 * - Conta de serviço (GOOGLE_CONTA_SERVICO_JSON): a agenda precisa ser compartilhada com ela; para enviar
 *   convites a terceiros é preciso delegação em todo o domínio (GOOGLE_CONTA_SERVICO_USUARIO).
 */

const API = "https://www.googleapis.com/calendar/v3";
const ESCOPO = "https://www.googleapis.com/auth/calendar";

let _auth: OAuth2Client | JWT | undefined;

export function agendaConfigurada(): boolean {
  const g = config.google;
  return Boolean((g.clientId && g.clientSecret && g.refreshToken) || g.contaServicoJson);
}

function auth(): OAuth2Client | JWT {
  if (_auth) return _auth;
  const g = config.google;
  if (g.clientId && g.clientSecret && g.refreshToken) {
    const o = new OAuth2Client(g.clientId, g.clientSecret);
    o.setCredentials({ refresh_token: g.refreshToken });
    _auth = o;
  } else if (g.contaServicoJson) {
    const sa = JSON.parse(g.contaServicoJson) as { client_email: string; private_key: string };
    _auth = new JWT({ email: sa.client_email, key: sa.private_key, scopes: [ESCOPO], subject: g.contaServicoUsuario || undefined });
  } else {
    throw new Error("Google Agenda não configurado (.env: GOOGLE_*).");
  }
  return _auth;
}

async function google<T>(metodo: "GET" | "POST", caminho: string, corpo?: unknown): Promise<T> {
  const { token } = await auth().getAccessToken();
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const json = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!r.ok) throw new Error(`Google Agenda ${r.status}: ${json.error?.message ?? "erro desconhecido"}`);
  return json;
}

// ---------- datas no fuso da campanha ----------

/** Deslocamento do fuso numa data, ex.: "-03:00". */
export function deslocamentoFuso(fuso: string, em: Date): string {
  const nome = new Intl.DateTimeFormat("en-US", { timeZone: fuso, timeZoneName: "longOffset" })
    .formatToParts(em)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = nome?.match(/GMT([+-]\d{2}:\d{2})/);
  return m ? m[1]! : "+00:00";
}

/** Monta um instante a partir de uma data local (AAAA-MM-DD) e minutos desde 00:00 no fuso. */
export function instanteLocal(data: string, minutos: number, fuso: string): Date {
  const hh = String(Math.floor(minutos / 60)).padStart(2, "0");
  const mm = String(minutos % 60).padStart(2, "0");
  const aprox = new Date(`${data}T${hh}:${mm}:00Z`);
  return new Date(`${data}T${hh}:${mm}:00${deslocamentoFuso(fuso, aprox)}`);
}

function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

const paraMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
};

// ---------- disponibilidade ----------

export interface Intervalo {
  inicio: Date;
  fim: Date;
}

export async function horariosOcupados(calendarioId: string, de: Date, ate: Date): Promise<Intervalo[]> {
  const r = await google<{ calendars: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }> }>(
    "POST",
    "/freeBusy",
    { timeMin: de.toISOString(), timeMax: ate.toISOString(), items: [{ id: calendarioId }] },
  );
  const cal = r.calendars[calendarioId];
  if (cal?.errors?.length) throw new Error(`Sem acesso à agenda ${calendarioId}`);
  return (cal?.busy ?? []).map((b) => ({ inicio: new Date(b.start), fim: new Date(b.end) }));
}

const conflita = (a: Intervalo, ocupados: Intervalo[]) => ocupados.some((o) => a.inicio < o.fim && o.inicio < a.fim);

export interface RegrasAgenda {
  agendaInicio: string;
  agendaFim: string;
  duracaoReuniaoMin: number;
  diasAntecedenciaMax: number;
}

/** Gera horários candidatos (dias úteis, dentro da janela), do mais próximo ao mais distante. */
export function horariosCandidatos(regras: RegrasAgenda, fuso: string, agora: Date): Intervalo[] {
  const hoje = momentoLocal(agora, fuso).data;
  const lista: Intervalo[] = [];
  const passo = Math.max(30, regras.duracaoReuniaoMin);
  for (let d = 0; d <= regras.diasAntecedenciaMax; d++) {
    const data = somarDias(hoje, d);
    const diaSemana = new Date(`${data}T12:00:00Z`).getUTCDay();
    if (diaSemana === 0 || diaSemana === 6) continue;
    for (let m = paraMin(regras.agendaInicio); m + regras.duracaoReuniaoMin <= paraMin(regras.agendaFim); m += passo) {
      const inicio = instanteLocal(data, m, fuso);
      if (inicio.getTime() < agora.getTime() + 2 * 60 * 60 * 1000) continue; // pelo menos 2h de antecedência
      lista.push({ inicio, fim: new Date(inicio.getTime() + regras.duracaoReuniaoMin * 60_000) });
    }
  }
  return lista;
}

/** Até `quantidade` horários livres, no máximo 2 por dia, alternando manhã e tarde. */
export function escolherSugestoes(candidatos: Intervalo[], ocupados: Intervalo[], fuso: string, quantidade = 4): Intervalo[] {
  const porDia = new Map<string, Intervalo[]>();
  for (const c of candidatos) {
    if (conflita(c, ocupados)) continue;
    const dia = momentoLocal(c.inicio, fuso).data;
    porDia.set(dia, [...(porDia.get(dia) ?? []), c]);
  }
  const escolhidos: Intervalo[] = [];
  for (const livres of porDia.values()) {
    const manha = livres.find((l) => momentoLocal(l.inicio, fuso).minutos < 12 * 60);
    const tarde = livres.find((l) => momentoLocal(l.inicio, fuso).minutos >= 13 * 60);
    for (const x of [manha, tarde]) if (x && escolhidos.length < quantidade) escolhidos.push(x);
    if (escolhidos.length >= quantidade) break;
  }
  return escolhidos;
}

export async function sugerirHorarios(calendarioId: string, regras: RegrasAgenda, fuso: string, agora: Date) {
  const candidatos = horariosCandidatos(regras, fuso, agora);
  if (!candidatos.length) return [];
  const ocupados = await horariosOcupados(calendarioId, candidatos[0]!.inicio, candidatos.at(-1)!.fim);
  return escolherSugestoes(candidatos, ocupados, fuso);
}

export async function estaLivre(calendarioId: string, intervalo: Intervalo): Promise<boolean> {
  const ocupados = await horariosOcupados(calendarioId, intervalo.inicio, intervalo.fim);
  return !conflita(intervalo, ocupados);
}

// ---------- eventos ----------

export interface NovoEvento {
  calendarioId: string;
  inicio: Date;
  fim: Date;
  fuso: string;
  titulo: string;
  descricao: string;
  convidados: string[];
  criarMeet: boolean;
}

export async function criarEvento(e: NovoEvento): Promise<{ id: string; link: string; meet?: string }> {
  const corpo: Record<string, unknown> = {
    summary: e.titulo,
    description: e.descricao,
    start: { dateTime: e.inicio.toISOString(), timeZone: e.fuso },
    end: { dateTime: e.fim.toISOString(), timeZone: e.fuso },
    attendees: e.convidados.map((email) => ({ email })),
    reminders: { useDefault: true },
  };
  if (e.criarMeet)
    corpo.conferenceData = { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } };
  const params = new URLSearchParams({ sendUpdates: e.convidados.length ? "all" : "none", conferenceDataVersion: e.criarMeet ? "1" : "0" });
  const r = await google<{ id: string; htmlLink: string; hangoutLink?: string }>(
    "POST",
    `/calendars/${encodeURIComponent(e.calendarioId)}/events?${params}`,
    corpo,
  );
  return { id: r.id, link: r.htmlLink, meet: r.hangoutLink };
}
