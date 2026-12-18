import { describe, expect, it } from "vitest";
import { escolherSugestoes, horariosCandidatos, instanteLocal } from "../src/agenda.js";
import { momentoLocal } from "../src/compliance.js";

const FUSO = "America/Sao_Paulo";
const regras = { agendaInicio: "09:00", agendaFim: "18:00", duracaoReuniaoMin: 30, diasAntecedenciaMax: 5 };
// Quinta, 10/12/2026, 10h em SP
const AGORA = new Date("2026-12-10T13:00:00Z");

describe("agenda", () => {
  it("monta instante no fuso de São Paulo", () => {
    expect(instanteLocal("2026-12-14", 14 * 60, FUSO).toISOString()).toBe("2026-12-14T17:00:00.000Z");
  });

  it("gera candidatos só em dias úteis, na janela e com 2h de antecedência", () => {
    const c = horariosCandidatos(regras, FUSO, AGORA);
    expect(c.length).toBeGreaterThan(0);
    for (const x of c) {
      const m = momentoLocal(x.inicio, FUSO);
      expect([0, 6]).not.toContain(m.diaSemana);
      expect(m.minutos).toBeGreaterThanOrEqual(9 * 60);
      expect(m.minutos + 30).toBeLessThanOrEqual(18 * 60);
      expect(x.inicio.getTime()).toBeGreaterThanOrEqual(AGORA.getTime() + 2 * 3600_000);
    }
    expect(momentoLocal(c[0]!.inicio, FUSO).minutos).toBe(12 * 60); // hoje às 12h
  });

  it("sugere horários livres, evitando ocupados, até 2 por dia", () => {
    const c = horariosCandidatos(regras, FUSO, AGORA);
    // dia de hoje todo ocupado
    const ocupados = [{ inicio: new Date("2026-12-10T12:00:00Z"), fim: new Date("2026-12-10T21:00:00Z") }];
    const s = escolherSugestoes(c, ocupados, FUSO, 4);
    expect(s).toHaveLength(4);
    const dias = s.map((x) => momentoLocal(x.inicio, FUSO).data);
    expect(dias).not.toContain("2026-12-10");
    expect(dias.filter((d) => d === dias[0]).length).toBeLessThanOrEqual(2);
  });
});
