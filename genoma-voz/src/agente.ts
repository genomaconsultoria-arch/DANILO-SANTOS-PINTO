import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";
import type { Campanha } from "./campanha.js";
import type { Ligacao } from "./armazenamento.js";
import { definicoesParaClaude, executarFerramenta, type ContextoFerramenta } from "./ferramentas.js";
import { promptDaCampanha, promptDaLigacao } from "./prompt.js";

const cliente = new Anthropic();

/** Remove marcações que soariam estranhas na voz. */
export function limparParaVoz(texto: string): string {
  return texto.replace(/[*_#`>]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1");
}

/**
 * Uma conversa telefônica com a IA. Mantém o histórico (apenas acrescentando,
 * nunca editando) e executa ferramentas até a IA terminar sua fala.
 */
export class Agente {
  private historico: Anthropic.Beta.BetaMessageParam[] = [];
  private readonly sistema: Anthropic.Beta.BetaTextBlockParam[];
  private readonly ferramentas: Anthropic.Beta.BetaTool[];
  readonly ctx: ContextoFerramenta;

  constructor(campanha: Campanha, ligacao: Ligacao, abertura: string, agora: () => Date = () => new Date()) {
    this.ctx = { campanha, ligacao, agora, acoes: {} };
    this.sistema = [
      // Bloco estável da campanha: em cache entre ligações.
      { type: "text", text: promptDaCampanha(campanha), cache_control: { type: "ephemeral" } },
      { type: "text", text: promptDaLigacao(campanha, ligacao.contato, agora()) },
    ];
    this.ferramentas = definicoesParaClaude(campanha);
    // A abertura é falada pela própria telefonia assim que atendem (sem esperar a IA).
    this.historico.push(
      { role: "user", content: "[A ligação foi atendida. Você já disse a abertura abaixo; continue a partir da resposta da pessoa.]" },
      { role: "assistant", content: abertura },
    );
  }

  /**
   * Processa uma fala da pessoa. `aoFalar` recebe trechos de texto assim que
   * são gerados (para a voz começar antes da resposta terminar).
   */
  async responder(fala: string, aoFalar: (trecho: string) => void, sinal?: AbortSignal): Promise<string> {
    this.historico.push({ role: "user", content: fala });
    let falado = "";

    for (let rodada = 0; rodada < 6; rodada++) {
      const stream = cliente.beta.messages.stream(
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
        const limpo = limparParaVoz(t);
        if (limpo) {
          falado += limpo;
          aoFalar(limpo);
        }
      });
      const msg = await stream.finalMessage();
      this.historico.push({ role: "assistant", content: msg.content });

      if (msg.stop_reason === "refusal") {
        const desculpa = "Desculpe, não consigo ajudar com isso por aqui. Posso pedir para alguém da equipe retornar?";
        aoFalar(desculpa);
        return falado + desculpa;
      }
      if (msg.stop_reason !== "tool_use") break;

      const chamadas = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = chamadas.map((c) => {
        const r = executarFerramenta(this.ctx, c.name, c.input);
        return { type: "tool_result", tool_use_id: c.id, content: r.conteudo, is_error: r.erro };
      });
      this.historico.push({ role: "user", content: resultados });
    }
    return falado;
  }

  /** Registra o que a pessoa chegou a ouvir quando interrompeu a IA. */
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
