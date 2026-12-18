import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { config } from "./config.js";

/**
 * Tudo o que torna uma campanha "parametrizável": quem fala, em nome de quem,
 * com que voz, com qual roteiro, com qual conhecimento e dentro de quais limites.
 * Cada arquivo JSON em /campanhas é validado contra este esquema.
 */
const Horario = z.string().regex(/^\d{2}:\d{2}$/, "use HH:MM");

export const CampanhaSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "use letras minúsculas, números e hífen"),
  tipo: z.enum(["sdr", "cobranca"]),
  ativa: z.boolean().default(true),

  empresa: z.object({
    nome: z.string(),
    descricao: z.string(),
    site: z.string().optional(),
    telefoneRetorno: z.string().optional(),
  }),

  agente: z.object({
    nome: z.string(),
    cargo: z.string(),
    tom: z.string().default("cordial, natural e objetivo"),
    idioma: z.string().default("pt-BR"),
  }),

  voz: z
    .object({
      /** Provedor de voz (TTS) do Twilio ConversationRelay: ElevenLabs, Google ou Amazon. */
      provedorTts: z.enum(["ElevenLabs", "Google", "Amazon"]).default("ElevenLabs"),
      /** ID da voz no provedor (ElevenLabs: "vozId-modelo-velocidade_estabilidade_similaridade"). Vazio = voz padrão do idioma. */
      voz: z.string().optional(),
      /** Provedor de reconhecimento de fala (STT). */
      provedorStt: z.enum(["Deepgram", "Google"]).default("Deepgram"),
      /** Palavras que o reconhecimento deve priorizar (nome da empresa, produtos...). */
      dicas: z.array(z.string()).default([]),
    }),

  objetivo: z.string(),

  roteiro: z.object({
    /** Primeira fala, dita assim que a pessoa atende. Aceita {{contato.nome}}, {{agente.nome}}, {{empresa.nome}}. */
    abertura: z.string(),
    /** Primeira fala em ligações RECEBIDAS (quando o cliente liga para a empresa). */
    aberturaRecebida: z.string().default("Olá, aqui é {{agente.nome}}, assistente virtual da {{empresa.nome}}. Como posso te ajudar?"),
    etapas: z.array(z.string()).default([]),
    encerramento: z.string().default(""),
    /** Primeira mensagem em conversas de WhatsApp iniciadas pela empresa. Mesmas variáveis da abertura. */
    aberturaWhatsapp: z.string().optional(),
    /** Mensagem deixada na caixa postal. Nunca deve citar dívida ou valores. */
    caixaPostal: z.string().optional(),
  }),

  conhecimento: z
    .object({
      /** Arquivos .md/.txt (caminho relativo à raiz do projeto) com produtos, serviços, políticas... */
      arquivos: z.array(z.string()).default([]),
      faq: z.array(z.object({ pergunta: z.string(), resposta: z.string() })).default([]),
    })
    .default({ arquivos: [], faq: [] }),

  objecoes: z.array(z.object({ objecao: z.string(), resposta: z.string() })).default([]),

  sdr: z
    .object({
      criteriosQualificacao: z.array(z.string()).default([]),
      duracaoReuniaoMin: z.number().int().positive().default(30),
      /** Janela em que reuniões podem ser marcadas. */
      agendaInicio: Horario.default("09:00"),
      agendaFim: Horario.default("18:00"),
      diasAntecedenciaMax: z.number().int().positive().default(15),
      /** Google Agenda: ID da agenda ("primary" = agenda principal da conta conectada). */
      calendarioId: z.string().default("primary"),
      /** Cria link do Google Meet no evento. */
      criarMeet: z.boolean().default(true),
      /** Título do evento. Aceita {{contato.nome}}, {{contato.empresa}}, {{empresa.nome}}. */
      tituloEvento: z.string().default("Reunião {{empresa.nome}} + {{contato.nome}}"),
      /** E-mails internos convidados para toda reunião (ex.: o especialista/closer). */
      convidadosInternos: z.array(z.string()).default([]),
    })
    .optional(),

  cobranca: z
    .object({
      /** "cpf_final": a pessoa confirma os 3 últimos dígitos do CPF/CNPJ. "verbal": apenas confirma que é o titular. */
      verificacaoIdentidade: z.enum(["cpf_final", "verbal"]).default("cpf_final"),
      descontoMaximoPercentual: z.number().min(0).max(100).default(0),
      parcelasMaximas: z.number().int().min(1).default(1),
      valorMinimoParcela: z.number().min(0).default(0),
      entradaMinimaPercentual: z.number().min(0).max(100).default(0),
      prazoMaximoPrimeiroPagamentoDias: z.number().int().min(0).default(5),
      meiosPagamento: z.array(z.string()).default(["Pix", "boleto"]),
    })
    .optional(),

  compliance: z
    .object({
      /** Informar logo no início que é um assistente virtual. Recomendado manter true. */
      divulgarQueEhIA: z.boolean().default(true),
      avisoGravacao: z.boolean().default(true),
      fusoHorario: z.string().default("America/Sao_Paulo"),
      horarioSemana: z.object({ inicio: Horario, fim: Horario }).default({ inicio: "08:00", fim: "20:00" }),
      horarioSabado: z.object({ inicio: Horario, fim: Horario }).nullable().default({ inicio: "08:00", fim: "14:00" }),
      ligarDomingo: z.boolean().default(false),
      /** Datas sem ligação (feriados), formato AAAA-MM-DD. */
      datasBloqueadas: z.array(z.string()).default([]),
      duracaoMaximaMin: z.number().positive().default(10),
    })
    .default({
      divulgarQueEhIA: true,
      avisoGravacao: true,
      fusoHorario: "America/Sao_Paulo",
      horarioSemana: { inicio: "08:00", fim: "20:00" },
      horarioSabado: { inicio: "08:00", fim: "14:00" },
      ligarDomingo: false,
      datasBloqueadas: [],
      duracaoMaximaMin: 10,
    }),

  /** Número de um humano para transferência (formato E.164, ex.: +5511999999999). */
  transferencia: z.object({ numero: z.string() }).optional(),

  /** Regras extras, em linguagem natural, que o agente nunca pode quebrar. */
  restricoes: z.array(z.string()).default([]),
}).superRefine((c, ctx) => {
  if (c.tipo === "sdr" && !c.sdr) ctx.addIssue({ code: "custom", message: "campanhas SDR precisam do bloco \"sdr\"", path: ["sdr"] });
  if (c.tipo === "cobranca" && !c.cobranca)
    ctx.addIssue({ code: "custom", message: "campanhas de cobrança precisam do bloco \"cobranca\"", path: ["cobranca"] });
});

export type Campanha = z.infer<typeof CampanhaSchema>;

export const ContatoSchema = z.object({
  nome: z.string().min(1),
  telefone: z.string().regex(/^\+\d{10,15}$/, "telefone no formato E.164, ex.: +5511999998888"),
  empresa: z.string().optional(),
  cargo: z.string().optional(),
  email: z.string().optional(),
  /**
   * Dados livres do contato. Em cobrança, use por exemplo:
   * valorDevido, vencimento, contrato, descricaoDebito, cpfFinal (3 últimos dígitos).
   */
  dados: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
});
export type Contato = z.infer<typeof ContatoSchema>;

export function carregarCampanha(id: string): Campanha {
  const arquivo = path.join(config.pastaCampanhas, `${id}.json`);
  if (!fs.existsSync(arquivo)) throw new Error(`Campanha "${id}" não encontrada em ${arquivo}`);
  const bruto = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  const resultado = CampanhaSchema.safeParse(bruto);
  if (!resultado.success) {
    throw new Error(`Campanha "${id}" inválida:\n${z.prettifyError(resultado.error)}`);
  }
  if (resultado.data.id !== id) throw new Error(`O arquivo ${id}.json declara id "${resultado.data.id}"`);
  return resultado.data;
}

export function listarCampanhas(): Campanha[] {
  if (!fs.existsSync(config.pastaCampanhas)) return [];
  return fs
    .readdirSync(config.pastaCampanhas)
    .filter((f) => f.endsWith(".json"))
    .map((f) => carregarCampanha(f.replace(/\.json$/, "")));
}

/** Lê os arquivos de conhecimento da campanha e devolve o texto concatenado. */
export function lerConhecimento(c: Campanha): string {
  return c.conhecimento.arquivos
    .map((arq) => {
      if (!fs.existsSync(arq)) throw new Error(`Arquivo de conhecimento não encontrado: ${arq}`);
      return `### ${path.basename(arq)}\n${fs.readFileSync(arq, "utf8").trim()}`;
    })
    .join("\n\n");
}

/** Substitui {{caminho.do.campo}} pelos valores do contexto. Campos ausentes ficam vazios. */
export function preencherModelo(modelo: string, contexto: Record<string, unknown>): string {
  return modelo.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, caminho: string) => {
    let valor: unknown = contexto;
    for (const parte of caminho.split(".")) {
      valor = valor && typeof valor === "object" ? (valor as Record<string, unknown>)[parte] : undefined;
    }
    return valor === undefined || valor === null ? "" : String(valor);
  });
}

export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? nome;
}
