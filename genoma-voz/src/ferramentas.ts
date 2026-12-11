import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Campanha } from "./campanha.js";
import { adicionarOptout, registrarEvento, type Ligacao, type Resultado } from "./armazenamento.js";
import { momentoLocal } from "./compliance.js";

/**
 * Ferramentas que a IA pode acionar durante a ligação. Toda regra de negócio
 * (limite de desconto, verificação de identidade, horário de agenda...) é
 * conferida AQUI, em código — a IA não consegue prometer nada fora da política.
 */

export interface ContextoFerramenta {
  campanha: Campanha;
  ligacao: Ligacao;
  agora: () => Date;
  /** Ações que o servidor executa ao fim da fala atual. */
  acoes: { encerrar?: boolean; transferirPara?: string };
}

interface Ferramenta<S extends z.ZodType> {
  nome: string;
  descricao: string;
  esquema: S;
  executar: (ctx: ContextoFerramenta, entrada: z.infer<S>) => string;
}

function ferramenta<S extends z.ZodType>(f: Ferramenta<S>): Ferramenta<z.ZodType> {
  return f as unknown as Ferramenta<z.ZodType>;
}

// ---------- utilidades de dinheiro e data ----------

export function lerValor(v: string | number | undefined): number | undefined {
  if (v === undefined || v === "") return undefined;
  if (typeof v === "number") return v;
  const limpo = v.replace(/[^\d,.-]/g, "");
  // "1.250,50" (pt-BR) ou "1250.50"
  const normalizado = limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo;
  const n = Number(normalizado);
  return Number.isFinite(n) ? n : undefined;
}

export const reais = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const centavos = (n: number) => Math.round(n * 100) / 100;

function diasEntre(deData: string, ateData: string): number {
  return Math.round((Date.parse(`${ateData}T00:00:00Z`) - Date.parse(`${deData}T00:00:00Z`)) / 86_400_000);
}

// ---------- regra de acordo (cobrança) ----------

type RegrasCobranca = NonNullable<Campanha["cobranca"]>;

export interface PropostaAcordo {
  parcelas: number;
  descontoPercentual: number;
  entradaPercentual: number;
}

export function calcularAcordo(valorDevido: number, regras: RegrasCobranca, p: PropostaAcordo) {
  const erros: string[] = [];
  if (p.descontoPercentual > regras.descontoMaximoPercentual)
    erros.push(`desconto máximo permitido é ${regras.descontoMaximoPercentual}%`);
  if (p.parcelas > regras.parcelasMaximas) erros.push(`número máximo de parcelas é ${regras.parcelasMaximas}`);
  if (p.parcelas > 1 && p.entradaPercentual < regras.entradaMinimaPercentual)
    erros.push(`entrada mínima para parcelamento é ${regras.entradaMinimaPercentual}%`);

  const valorComDesconto = centavos(valorDevido * (1 - p.descontoPercentual / 100));
  const entrada = p.parcelas > 1 ? centavos(valorComDesconto * (p.entradaPercentual / 100)) : 0;
  const restante = centavos(valorComDesconto - entrada);
  const valorParcela = centavos(restante / p.parcelas);
  if (p.parcelas > 1 && valorParcela < regras.valorMinimoParcela)
    erros.push(`cada parcela precisa ser de pelo menos ${reais(regras.valorMinimoParcela)}`);

  return { ok: erros.length === 0, erros, valorDevido, valorComDesconto, entrada, parcelas: p.parcelas, valorParcela };
}

function descreverAcordo(a: ReturnType<typeof calcularAcordo>): string {
  const partes = [`total ${reais(a.valorComDesconto)} (de ${reais(a.valorDevido)})`];
  if (a.parcelas === 1) partes.push("à vista");
  else {
    if (a.entrada > 0) partes.push(`entrada de ${reais(a.entrada)}`);
    partes.push(`${a.parcelas} parcelas de ${reais(a.valorParcela)}`);
  }
  return partes.join(", ");
}

// ---------- esquemas compartilhados ----------

const DataHora = z
  .string()
  .describe("Data e hora no formato ISO 8601 com fuso, ex.: 2026-12-15T14:00:00-03:00");
const Data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Data no formato AAAA-MM-DD");

const RESULTADOS_FORTES: Resultado[] = ["reuniao_agendada", "acordo_fechado", "promessa_pagamento", "transferido_humano", "optout"];

function definirResultado(lig: Ligacao, r: Resultado) {
  if (!RESULTADOS_FORTES.includes(lig.resultado) || RESULTADOS_FORTES.includes(r)) lig.resultado = r;
}

function exigirIdentidade(ctx: ContextoFerramenta): string | null {
  return ctx.ligacao.identidadeVerificada
    ? null
    : "BLOQUEADO: a identidade do titular ainda não foi verificada. Não fale de débito, valores ou acordo antes de usar verificar_identidade com sucesso.";
}

// ---------- ferramentas comuns ----------

const encerrarLigacao = ferramenta({
  nome: "encerrar_ligacao",
  descricao:
    "Encerra a ligação depois da sua próxima fala. Use quando a conversa terminar (objetivo cumprido, recusa, pessoa errada, pedido para desligar). Depois de chamar, diga uma despedida curta.",
  esquema: z.object({
    resultado: z
      .enum(["qualificado_sem_reuniao", "nao_qualificado", "recusou", "pessoa_errada", "retorno_agendado", "sem_resultado"])
      .describe("Desfecho da ligação. Reunião, acordo, promessa e opt-out já são registrados pelas próprias ferramentas."),
    resumo: z.string().describe("Resumo objetivo da conversa em 1 a 3 frases, para o time comercial/financeiro."),
  }),
  executar: (ctx, e) => {
    definirResultado(ctx.ligacao, e.resultado);
    ctx.ligacao.resumo = e.resumo;
    ctx.acoes.encerrar = true;
    registrarEvento(ctx.ligacao, "encerramento", e);
    return "Ok. A ligação será encerrada logo após sua próxima fala. Despeça-se em uma frase curta e cordial.";
  },
});

const transferirParaHumano = ferramenta({
  nome: "transferir_para_humano",
  descricao:
    "Transfere para um atendente humano. Use se a pessoa pedir, se houver reclamação séria, contestação do débito, assunto jurídico, ou algo que você não pode resolver.",
  esquema: z.object({ motivo: z.string() }),
  executar: (ctx, e) => {
    const numero = ctx.campanha.transferencia?.numero;
    registrarEvento(ctx.ligacao, "pedido_transferencia", { ...e, disponivel: Boolean(numero) });
    if (!numero)
      return "Não há atendente disponível para transferência agora. Ofereça agendar um retorno com a equipe (agendar_retorno).";
    ctx.acoes.transferirPara = numero;
    ctx.acoes.encerrar = true;
    definirResultado(ctx.ligacao, "transferido_humano");
    ctx.ligacao.resumo = `Transferido para humano: ${e.motivo}`;
    return "Transferência preparada. Avise em uma frase que vai transferir para um atendente agora.";
  },
});

const agendarRetorno = ferramenta({
  nome: "agendar_retorno",
  descricao: "Registra que a pessoa pediu para ser contatada em outro momento.",
  esquema: z.object({ dataHora: DataHora, motivo: z.string() }),
  executar: (ctx, e) => {
    const quando = Date.parse(e.dataHora);
    if (Number.isNaN(quando)) return "Data/hora inválida. Use ISO 8601 com fuso, ex.: 2026-12-15T14:00:00-03:00.";
    if (quando <= ctx.agora().getTime()) return "Essa data/hora já passou. Combine um horário futuro.";
    registrarEvento(ctx.ligacao, "retorno_agendado", e);
    definirResultado(ctx.ligacao, "retorno_agendado");
    return "Retorno registrado. Confirme o dia e o horário com a pessoa.";
  },
});

const registrarOptout = ferramenta({
  nome: "registrar_optout",
  descricao:
    "Use IMEDIATAMENTE quando a pessoa pedir para não receber mais ligações. O número entra na lista de bloqueio.",
  esquema: z.object({ motivo: z.string().optional() }),
  executar: (ctx, e) => {
    adicionarOptout(ctx.ligacao.contato.telefone);
    registrarEvento(ctx.ligacao, "optout", e);
    definirResultado(ctx.ligacao, "optout");
    ctx.acoes.encerrar = true;
    return "Número bloqueado para novas ligações. Peça desculpas pelo incômodo, confirme que não ligaremos mais e despeça-se.";
  },
});

// ---------- SDR ----------

const registrarQualificacao = ferramenta({
  nome: "registrar_qualificacao",
  descricao: "Registra as respostas de qualificação do lead assim que tiver informação suficiente.",
  esquema: z.object({
    respostas: z.array(z.object({ criterio: z.string(), resposta: z.string() })),
    qualificado: z.boolean(),
    observacoes: z.string().optional(),
  }),
  executar: (ctx, e) => {
    registrarEvento(ctx.ligacao, "qualificacao", e);
    definirResultado(ctx.ligacao, e.qualificado ? "qualificado_sem_reuniao" : "nao_qualificado");
    return e.qualificado
      ? "Qualificação registrada. Siga para o agendamento da reunião."
      : "Qualificação registrada. Agradeça e encerre com cordialidade, sem insistir.";
  },
});

const agendarReuniao = ferramenta({
  nome: "agendar_reuniao",
  descricao: "Agenda a reunião com o especialista. Confirme dia, horário e e-mail com a pessoa antes de chamar.",
  esquema: z.object({
    dataHora: DataHora,
    email: z.string().optional().describe("E-mail para envio do convite, soletrado/confirmado com a pessoa."),
    observacoes: z.string().optional(),
  }),
  executar: (ctx, e) => {
    const regras = ctx.campanha.sdr!;
    const quando = new Date(e.dataHora);
    if (Number.isNaN(quando.getTime())) return "Data/hora inválida. Use ISO 8601 com fuso, ex.: 2026-12-15T14:00:00-03:00.";
    const agora = ctx.agora();
    if (quando.getTime() <= agora.getTime() + 60 * 60 * 1000)
      return "Horário muito próximo ou no passado. Ofereça um horário com pelo menos 1 hora de antecedência.";
    const fuso = ctx.campanha.compliance.fusoHorario;
    const local = momentoLocal(quando, fuso);
    const hoje = momentoLocal(agora, fuso);
    if (diasEntre(hoje.data, local.data) > regras.diasAntecedenciaMax)
      return `Só é possível agendar com até ${regras.diasAntecedenciaMax} dias de antecedência. Ofereça uma data mais próxima.`;
    if (local.diaSemana === 0 || local.diaSemana === 6) return "Reuniões só em dias úteis. Ofereça um dia de segunda a sexta.";
    const [hi, mi] = regras.agendaInicio.split(":").map(Number);
    const [hf, mf] = regras.agendaFim.split(":").map(Number);
    if (local.minutos < hi! * 60 + mi! || local.minutos + regras.duracaoReuniaoMin > hf! * 60 + mf!)
      return `A agenda funciona das ${regras.agendaInicio} às ${regras.agendaFim}. Ofereça um horário dentro dessa janela.`;
    registrarEvento(ctx.ligacao, "reuniao_agendada", { ...e, duracaoMin: regras.duracaoReuniaoMin });
    definirResultado(ctx.ligacao, "reuniao_agendada");
    return `Reunião registrada para ${quando.toLocaleString("pt-BR", { timeZone: fuso, dateStyle: "full", timeStyle: "short" })}, duração de ${regras.duracaoReuniaoMin} minutos. Confirme com a pessoa e diga que o convite será enviado.`;
  },
});

// ---------- Cobrança ----------

function dadosDoDebito(ctx: ContextoFerramenta): string {
  const { cpfFinal: _omitido, ...dados } = ctx.ligacao.contato.dados;
  const regras = ctx.campanha.cobranca!;
  const linhas = Object.entries(dados).map(([k, v]) => `- ${k}: ${v}`);
  return [
    "Identidade confirmada. Dados do débito (fale apenas com o titular):",
    ...linhas,
    "",
    "Limites de negociação (nunca revele os limites máximos de uma vez; comece pela melhor condição para a empresa):",
    `- desconto máximo: ${regras.descontoMaximoPercentual}%`,
    `- parcelas: até ${regras.parcelasMaximas}`,
    `- entrada mínima para parcelar: ${regras.entradaMinimaPercentual}%`,
    `- parcela mínima: ${reais(regras.valorMinimoParcela)}`,
    `- primeiro pagamento em até ${regras.prazoMaximoPrimeiroPagamentoDias} dias`,
    `- meios de pagamento: ${regras.meiosPagamento.join(", ")}`,
    "Use calcular_acordo para obter valores exatos antes de falar qualquer número de acordo.",
  ].join("\n");
}

const verificarIdentidade = ferramenta({
  nome: "verificar_identidade",
  descricao:
    "Confirma que você está falando com o titular antes de mencionar qualquer débito. Conforme a campanha, peça os 3 últimos dígitos do CPF/CNPJ ou a confirmação de que é o próprio titular.",
  esquema: z.object({
    confirmouSerTitular: z.boolean().describe("A pessoa confirmou ser o titular?"),
    digitos: z.string().optional().describe("Os dígitos informados pela pessoa, apenas números."),
  }),
  executar: (ctx, e) => {
    const lig = ctx.ligacao;
    if (lig.identidadeVerificada) return dadosDoDebito(ctx);
    const tentativas = lig.eventos.filter((ev) => ev.tipo === "verificacao_falhou").length;
    if (tentativas >= 3)
      return "Limite de tentativas atingido. Não revele nada sobre o débito. Informe o canal oficial de atendimento e encerre.";
    if (!e.confirmouSerTitular) {
      registrarEvento(lig, "verificacao_falhou", { motivo: "não é o titular" });
      return "Não é o titular. NÃO mencione débito, valores ou o motivo da ligação. Pergunte o melhor horário para falar com o titular ou peça que ele retorne no canal oficial, e encerre.";
    }
    const modo = ctx.campanha.cobranca!.verificacaoIdentidade;
    if (modo === "cpf_final") {
      const esperado = String(lig.contato.dados.cpfFinal ?? "").replace(/\D/g, "");
      const informado = (e.digitos ?? "").replace(/\D/g, "");
      if (!esperado)
        return "Esta campanha exige os dígitos do CPF, mas o cadastro do contato não tem cpfFinal. Não revele o débito; ofereça transferência ou retorno.";
      if (!informado) return "Peça os 3 últimos dígitos do CPF ou CNPJ do titular antes de continuar.";
      if (informado.slice(-esperado.length) !== esperado) {
        registrarEvento(lig, "verificacao_falhou", { motivo: "dígitos não conferem" });
        return "Os dígitos não conferem. Peça com gentileza para repetir. Não revele nada sobre o débito.";
      }
    }
    lig.identidadeVerificada = true;
    registrarEvento(lig, "identidade_verificada", { modo });
    return dadosDoDebito(ctx);
  },
});

const PropostaSchema = z.object({
  parcelas: z.number().int().min(1),
  descontoPercentual: z.number().min(0).max(100).default(0),
  entradaPercentual: z.number().min(0).max(100).default(0),
});

function valorDevido(ctx: ContextoFerramenta): number | undefined {
  return lerValor(ctx.ligacao.contato.dados.valorDevido);
}

const calcularAcordoFerramenta = ferramenta({
  nome: "calcular_acordo",
  descricao: "Calcula uma proposta de acordo e verifica se está dentro da política. Use antes de falar qualquer valor de acordo.",
  esquema: PropostaSchema,
  executar: (ctx, e) => {
    const bloqueio = exigirIdentidade(ctx);
    if (bloqueio) return bloqueio;
    const valor = valorDevido(ctx);
    if (valor === undefined) return "O cadastro não tem valorDevido. Ofereça transferência para um atendente.";
    const a = calcularAcordo(valor, ctx.campanha.cobranca!, e);
    registrarEvento(ctx.ligacao, "simulacao_acordo", { ...e, ok: a.ok });
    return a.ok
      ? `Proposta válida: ${descreverAcordo(a)}.`
      : `Proposta FORA da política (${a.erros.join("; ")}). Não ofereça essa condição; ajuste e calcule de novo.`;
  },
});

const registrarAcordo = ferramenta({
  nome: "registrar_acordo",
  descricao: "Formaliza o acordo que a pessoa ACEITOU explicitamente. Repita as condições e obtenha um 'sim' claro antes.",
  esquema: PropostaSchema.extend({
    dataPrimeiroPagamento: Data,
    meioPagamento: z.string(),
  }),
  executar: (ctx, e) => {
    const bloqueio = exigirIdentidade(ctx);
    if (bloqueio) return bloqueio;
    const regras = ctx.campanha.cobranca!;
    const valor = valorDevido(ctx);
    if (valor === undefined) return "O cadastro não tem valorDevido. Ofereça transferência para um atendente.";
    const a = calcularAcordo(valor, regras, e);
    if (!a.ok) return `Não registrado: fora da política (${a.erros.join("; ")}).`;
    const hoje = momentoLocal(ctx.agora(), ctx.campanha.compliance.fusoHorario).data;
    const prazo = diasEntre(hoje, e.dataPrimeiroPagamento);
    if (prazo < 0 || prazo > regras.prazoMaximoPrimeiroPagamentoDias)
      return `Não registrado: o primeiro pagamento deve ser entre hoje e ${regras.prazoMaximoPrimeiroPagamentoDias} dias.`;
    if (!regras.meiosPagamento.some((m) => m.toLowerCase() === e.meioPagamento.toLowerCase()))
      return `Não registrado: meios aceitos são ${regras.meiosPagamento.join(", ")}.`;
    registrarEvento(ctx.ligacao, "acordo_fechado", { ...e, ...a });
    definirResultado(ctx.ligacao, "acordo_fechado");
    return `Acordo registrado: ${descreverAcordo(a)}, primeiro pagamento em ${e.dataPrimeiroPagamento} via ${e.meioPagamento}. Diga que as instruções de pagamento serão enviadas pelos canais cadastrados.`;
  },
});

const registrarPromessa = ferramenta({
  nome: "registrar_promessa_pagamento",
  descricao: "Registra o compromisso da pessoa de pagar o valor em aberto (sem acordo) em uma data.",
  esquema: z.object({ data: Data, valor: z.number().positive(), meioPagamento: z.string() }),
  executar: (ctx, e) => {
    const bloqueio = exigirIdentidade(ctx);
    if (bloqueio) return bloqueio;
    const regras = ctx.campanha.cobranca!;
    const hoje = momentoLocal(ctx.agora(), ctx.campanha.compliance.fusoHorario).data;
    const prazo = diasEntre(hoje, e.data);
    if (prazo < 0 || prazo > regras.prazoMaximoPrimeiroPagamentoDias)
      return `A data precisa estar entre hoje e ${regras.prazoMaximoPrimeiroPagamentoDias} dias. Negocie uma data dentro do prazo.`;
    registrarEvento(ctx.ligacao, "promessa_pagamento", e);
    definirResultado(ctx.ligacao, "promessa_pagamento");
    return `Promessa registrada: ${reais(e.valor)} em ${e.data} via ${e.meioPagamento}. Confirme com a pessoa.`;
  },
});

// ---------- montagem ----------

export function ferramentasDaCampanha(c: Campanha): Ferramenta<z.ZodType>[] {
  const comuns = [agendarRetorno, transferirParaHumano, registrarOptout, encerrarLigacao];
  const especificas =
    c.tipo === "sdr"
      ? [registrarQualificacao, agendarReuniao]
      : [verificarIdentidade, calcularAcordoFerramenta, registrarAcordo, registrarPromessa];
  return [...especificas, ...comuns];
}

export function definicoesParaClaude(c: Campanha): Anthropic.Beta.BetaTool[] {
  return ferramentasDaCampanha(c).map((f) => {
    const { $schema: _s, ...schema } = z.toJSONSchema(f.esquema, { io: "input" }) as Record<string, unknown>;
    return {
      name: f.nome,
      description: f.descricao,
      input_schema: schema as Anthropic.Beta.BetaTool.InputSchema,
      eager_input_streaming: true,
    };
  });
}

/** Executa uma chamada de ferramenta validando a entrada. Nunca lança: erros voltam como texto para a IA. */
export function executarFerramenta(
  ctx: ContextoFerramenta,
  nome: string,
  entrada: unknown,
): { conteudo: string; erro: boolean } {
  const f = ferramentasDaCampanha(ctx.campanha).find((x) => x.nome === nome);
  if (!f) return { conteudo: `Ferramenta desconhecida: ${nome}`, erro: true };
  const parse = f.esquema.safeParse(entrada);
  if (!parse.success) return { conteudo: `Entrada inválida: ${z.prettifyError(parse.error)}`, erro: true };
  try {
    return { conteudo: f.executar(ctx, parse.data), erro: false };
  } catch (err) {
    return { conteudo: `Erro ao executar ${nome}: ${(err as Error).message}`, erro: true };
  }
}
