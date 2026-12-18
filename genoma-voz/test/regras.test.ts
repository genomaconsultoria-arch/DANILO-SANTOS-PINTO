import { describe, expect, it } from "vitest";
import { calcularAcordo, executarFerramenta, lerValor, type ContextoFerramenta } from "../src/ferramentas.js";
import { podeLigarAgora } from "../src/compliance.js";
import { CampanhaSchema, carregarCampanha, preencherModelo } from "../src/campanha.js";
import { promptDaCampanha, promptDaLigacao, textoAbertura } from "../src/prompt.js";
import type { Ligacao } from "../src/armazenamento.js";

const cobranca = carregarCampanha("cobranca-exemplo");
const sdr = carregarCampanha("sdr-exemplo");

function ligacao(dados: Record<string, string | number> = {}): Ligacao {
  return {
    id: "00000000-0000-0000-0000-000000000000", canal: "voz", token: "x", campanhaId: "t",
    contato: { nome: "João da Silva", telefone: "+5511999998888", dados },
    status: "em_andamento", resultado: "sem_resultado", identidadeVerificada: false,
    transcricao: [], eventos: [], criadaEm: "", atualizadaEm: "",
  };
}
// Quinta-feira, 10/12/2026, 10h em São Paulo
const AGORA = new Date("2026-12-10T13:00:00Z");
const ctx = (c = cobranca, l = ligacao()): ContextoFerramenta => ({ campanha: c, ligacao: l, canal: "voz", agora: () => AGORA, acoes: {} });

describe("valores", () => {
  it("lê formatos brasileiros e americanos", async () => {
    expect(lerValor("1.250,50")).toBe(1250.5);
    expect(lerValor("R$ 1.250,50")).toBe(1250.5);
    expect(lerValor("1250.50")).toBe(1250.5);
    expect(lerValor(300)).toBe(300);
  });
});

describe("acordo de cobrança", () => {
  const regras = cobranca.cobranca!;
  it("aceita proposta dentro da política", async () => {
    const a = calcularAcordo(1250, regras, { parcelas: 4, descontoPercentual: 0, entradaPercentual: 20 });
    expect(a.ok).toBe(true);
    expect(a.entrada).toBe(250);
    expect(a.valorParcela).toBe(250);
  });
  it("recusa desconto, parcelas e entrada fora da política", async () => {
    const a = calcularAcordo(1250, regras, { parcelas: 6, descontoPercentual: 30, entradaPercentual: 0 });
    expect(a.ok).toBe(false);
    expect(a.erros).toHaveLength(3);
  });
  it("recusa parcela abaixo do mínimo", async () => {
    expect(calcularAcordo(300, regras, { parcelas: 4, descontoPercentual: 0, entradaPercentual: 20 }).ok).toBe(false);
  });
});

describe("proteção do débito", () => {
  it("não deixa calcular acordo sem verificar identidade", async () => {
    const r = await executarFerramenta(ctx(), "calcular_acordo", { parcelas: 1 });
    expect(r.conteudo).toMatch(/BLOQUEADO/);
  });
  it("só revela o débito com os dígitos certos do CPF", async () => {
    const l = ligacao({ valorDevido: "1.250,00", cpfFinal: "123" });
    const c = ctx(cobranca, l);
    expect((await executarFerramenta(c, "verificar_identidade", { confirmouSerTitular: true, digitos: "999" })).conteudo).not.toMatch(/1.250/);
    expect(l.identidadeVerificada).toBe(false);
    const ok = await executarFerramenta(c, "verificar_identidade", { confirmouSerTitular: true, digitos: "123" });
    expect(l.identidadeVerificada).toBe(true);
    expect(ok.conteudo).toMatch(/1.250,00/);
    expect(ok.conteudo).not.toMatch(/cpfFinal/);
  });
  it("bloqueia após 3 tentativas erradas", async () => {
    const l = ligacao({ valorDevido: "100", cpfFinal: "123" });
    const c = ctx(cobranca, l);
    for (let i = 0; i < 3; i++) await executarFerramenta(c, "verificar_identidade", { confirmouSerTitular: true, digitos: "000" });
    await executarFerramenta(c, "verificar_identidade", { confirmouSerTitular: true, digitos: "123" });
    expect(l.identidadeVerificada).toBe(false);
  });
  it("registra acordo válido e recusa data fora do prazo", async () => {
    const l = ligacao({ valorDevido: "1.250,00", cpfFinal: "123" });
    const c = ctx(cobranca, l);
    await executarFerramenta(c, "verificar_identidade", { confirmouSerTitular: true, digitos: "123" });
    const longe = await executarFerramenta(c, "registrar_acordo", { parcelas: 1, dataPrimeiroPagamento: "2026-12-30", meioPagamento: "Pix" });
    expect(longe.conteudo).toMatch(/Não registrado/);
    const ok = await executarFerramenta(c, "registrar_acordo", { parcelas: 1, dataPrimeiroPagamento: "2026-12-12", meioPagamento: "pix" });
    expect(ok.conteudo).toMatch(/Acordo registrado/);
    expect(l.resultado).toBe("acordo_fechado");
    // encerrar não rebaixa um resultado forte
    await executarFerramenta(c, "encerrar_ligacao", { resultado: "recusou", resumo: "x" });
    expect(l.resultado).toBe("acordo_fechado");
    expect(c.acoes.encerrar).toBe(true);
  });
});

describe("agenda SDR", () => {
  it("aceita horário útil e recusa fim de semana e fora da janela", async () => {
    const c = ctx(sdr);
    expect((await executarFerramenta(c, "agendar_reuniao", { dataHora: "2026-12-12T10:00:00-03:00" })).conteudo).toMatch(/dias úteis/);
    expect((await executarFerramenta(c, "agendar_reuniao", { dataHora: "2026-12-14T17:45:00-03:00" })).conteudo).toMatch(/agenda funciona/);
    expect((await executarFerramenta(c, "agendar_reuniao", { dataHora: "2026-12-14T14:00:00-03:00" })).conteudo).toMatch(/Reunião registrada/);
    expect(c.ligacao.resultado).toBe("reuniao_agendada");
  });
  it("rejeita entrada inválida sem lançar erro", async () => {
    expect((await executarFerramenta(ctx(sdr), "agendar_reuniao", { foo: 1 })).erro).toBe(true);
  });
});

describe("horário de ligação", () => {
  const comp = cobranca.compliance;
  it("permite dia útil em horário comercial", async () => expect(podeLigarAgora(comp, AGORA).permitido).toBe(true));
  it("bloqueia à noite, domingo e feriado", async () => {
    expect(podeLigarAgora(comp, new Date("2026-12-10T23:30:00Z")).permitido).toBe(false); // 20h30 SP
    expect(podeLigarAgora(comp, new Date("2026-12-13T13:00:00Z")).permitido).toBe(false); // domingo
    expect(podeLigarAgora(comp, new Date("2026-12-25T13:00:00Z")).permitido).toBe(false); // Natal
  });
  it("sábado só até 14h", async () => {
    expect(podeLigarAgora(comp, new Date("2026-12-12T13:00:00Z")).permitido).toBe(true); // 10h
    expect(podeLigarAgora(comp, new Date("2026-12-12T18:00:00Z")).permitido).toBe(false); // 15h
  });
});

describe("prompt", () => {
  it("cobrança não coloca o débito no prompt", async () => {
    const contato = { nome: "João", telefone: "+5511999998888", dados: { valorDevido: "1.250,00", cpfFinal: "123" } };
    const p = promptDaCampanha(cobranca) + promptDaLigacao(cobranca, contato, AGORA);
    expect(p).not.toMatch(/1\.250/);
    expect(p).not.toMatch(/123/);
  });
  it("abertura preenche variáveis e avisa gravação", async () => {
    const a = textoAbertura(sdr, { nome: "Ana Souza", telefone: "+5511999998888", dados: {} });
    expect(a).toMatch(/^Oi, Ana\?/);
    expect(a).toMatch(/gravada/);
  });
  it("modelo ignora campos ausentes", async () => expect(preencherModelo("{{a.b}}x", {})).toBe("x"));
  it("valida campanha incompleta", async () => {
    expect(CampanhaSchema.safeParse({ ...sdr, sdr: undefined }).success).toBe(false);
  });
});
