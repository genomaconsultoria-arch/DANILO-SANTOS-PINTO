import type { Campanha } from "./campanha.js";

type Compliance = Campanha["compliance"];

interface MomentoLocal {
  data: string; // AAAA-MM-DD
  diaSemana: number; // 0 = domingo
  minutos: number; // minutos desde 00:00
}

export function momentoLocal(agora: Date, fusoHorario: string): MomentoLocal {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: fusoHorario,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    })
      .formatToParts(agora)
      .map((p) => [p.type, p.value]),
  );
  const dias = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    data: `${partes.year}-${partes.month}-${partes.day}`,
    diaSemana: dias.indexOf(partes.weekday!),
    minutos: Number(partes.hour) * 60 + Number(partes.minute),
  };
}

function paraMinutos(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

/**
 * Diz se é permitido ligar agora, segundo a janela da campanha.
 * Os padrões (seg–sex 8h–20h, sáb 8h–14h, sem domingos/feriados) seguem a prática
 * recomendada pelos Procons e pelo CDC para contatos de cobrança e oferta.
 */
export function podeLigarAgora(c: Compliance, agora = new Date()): { permitido: boolean; motivo?: string } {
  const m = momentoLocal(agora, c.fusoHorario);
  if (c.datasBloqueadas.includes(m.data)) return { permitido: false, motivo: `data bloqueada (${m.data})` };
  let janela: { inicio: string; fim: string } | null;
  if (m.diaSemana === 0) janela = c.ligarDomingo ? c.horarioSemana : null;
  else if (m.diaSemana === 6) janela = c.horarioSabado;
  else janela = c.horarioSemana;
  if (!janela) return { permitido: false, motivo: "dia sem ligações" };
  if (m.minutos < paraMinutos(janela.inicio) || m.minutos >= paraMinutos(janela.fim)) {
    return { permitido: false, motivo: `fora do horário (${janela.inicio}–${janela.fim})` };
  }
  return { permitido: true };
}

/** Normaliza para comparação de opt-out: só dígitos. */
export function normalizarTelefone(tel: string): string {
  return tel.replace(/\D/g, "");
}
