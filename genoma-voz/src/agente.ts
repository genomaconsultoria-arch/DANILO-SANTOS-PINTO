import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";
import type { Campanha } from "./campanha.js";
import type { Canal, Ligacao } from "./armazenamento.js";
import { definicoesParaClaude, executarFerramenta, type ContextoFerramenta } from "./ferramentas.js";
import { promptDaCampanha, promptDaLigacao } from "./prompt.js";

// Criado só na primeira conversa: assim o servidor sobe mesmo antes da chave ser cadastrada.
let clienteCriado: Anthropic | undefined;
const claude = () => (clienteCriado ??= new Anthropic());

/** Remove marcações que soariam estranhas na voz. */
export function limparParaVoz(texto: string): string {
  return texto.replace(/[*_#`>]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1");
}

export interface OpcoesAgente {
  campanha: Campanha;
  ligacao: Ligacao;
  canal: Canal;
  /** Primeira fala/mensagem já enviada pela empresa (abertura). Ignorada se houver histórico. */
  abertura?: string;
  /** Histórico salvo de uma conversa em andamento (WhatsApp). */
  historico?: Anthropic.Beta.BetaMessageParam[];
  agora?: () => Date;
}

/**
 * Uma conversa com a IA (ligação ou WhatsApp). Mantém o histórico apenas
 * acrescentando mensagens, e executa ferramentas até a IA terminar a resposta.
 */
export class Agente {
  readonly historico: Anthropic.Beta.BetaMessageParam[];
  private readonly sistema: Anthropic.Beta.BetaTextBlockParam[];
  private readonly ferramentas: Anthropic.Beta.BetaTool[];
  readonly ctx: ContextoFerramenta;

  constructor(o: OpcoesAgente) {
    const agora = o.agora ?? (() => new Date());
    this.ctx = { campanha: o.campanha, ligacao: o.ligacao, canal: o.canal, agora, acoes: {} };
    const inicio = new Date(o.ligacao.criadaEm || agora());
    this.sistema = [
      // Bloco estável da campanha: fica em cache entre conversas.
      { type: "text", text: promptDaCampanha(o.campanha, o.canal), cache_control: { type: "ephemeral" } },
      { type: "text", text: promptDaLigacao(o.campanha, o.ligacao.contato, inicio, o.canal) },
    ];
    this.ferramentas = definicoesParaClaude(o.campanha);
    if (o.historico?.length) {
      this.historico = o.historico;
    } else if (o.abertura) {
      this.historico = [
        {
          role: "user",
          content: `[${o.canal === "voz" ? "A ligação foi atendida." : "Conversa iniciada pela empresa."} Você já ${o.canal === "voz" ? "disse" : "enviou"} a abertura abaixo; continue a partir da resposta da pessoa.]`,
        },
        { role: "assistant", content: o.abertura },
      ];
    } else {
      this.historico = [];
    }
  }

  /**
   * Processa o que a pessoa disse/escreveu. `aoGerar` recebe trechos de texto
   * assim que são gerados (na voz, a fala começa antes da resposta terminar).
   */
  async responder(fala: string, aoGerar: (trecho: string) => void = () => {}, sinal?: AbortSignal): Promise<string> {
    const agora = this.ctx.agora();
    const carimbo =
      this.ctx.canal === "whatsapp"
        ? `[${agora.toLocaleString("pt-BR", { timeZone: this.ctx.campanha.compliance.fusoHorario, dateStyle: "short", timeStyle: "short" })}] `
        : "";
    this.historico.push({ role: "user", content: carimbo + fala });
    const voz = this.ctx.canal === "voz";
    let texto = "";

    for (let rodada = 0; rodada < 6; rodada++) {
      if (rodada > 0 && texto && !texto.endsWith("\n")) {
        texto += voz ? " " : "\n\n";
        aoGerar(voz ? " " : "\n\n");
      }
      const stream = claude().beta.messages.stream(
        {
          model: config.claude.modelo,
          max_tokens: 16000,
          system: this.sistema,
          tools: this.ferramentas,
          messages: this.historico,
          output_config: { effort: config.claude.esforco },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { signal: sinal },
      );
      stream.on("text", (t) => {
        const limpo = voz ? limparParaVoz(t) : t;
        if (limpo) {
          texto += limpo;
          aoGerar(limpo);
        }
      });
      const msg = await stream.finalMessage();
      this.historico.push({ role: "assistant", content: msg.content });

      if (msg.stop_reason === "refusal") {
        const desculpa = "Desculpe, não consigo ajudar com isso por aqui. Posso pedir para alguém da equipe retornar?";
        aoGerar(desculpa);
        return texto + desculpa;
      }
      if (msg.stop_reason !== "tool_use") break;

      const chamadas = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = await Promise.all(
        chamadas.map(async (c) => {
          const r = await executarFerramenta(this.ctx, c.name, c.input);
          return { type: "tool_result" as const, tool_use_id: c.id, content: r.conteudo, is_error: r.erro };
        }),
      );
      this.historico.push({ role: "user", content: resultados });
    }
    return texto.trim();
  }

  /** Voz: registra o que a pessoa chegou a ouvir quando interrompeu a IA. */
  registrarInterrupcao(ouvido: string): void {
    const ultima = this.historico.at(-1);
    if (ultima?.role === "user") {
      this.historico.push({ role: "assistant", content: ouvido.trim() || "(interrompido)" });
    }
    this.historico.push({
      role: "user",
      content: "[A pessoa interrompeu sua fala. Ela ouviu apenas até: \"" + ouvido.trim() + "\"]",
    });
  }
}
