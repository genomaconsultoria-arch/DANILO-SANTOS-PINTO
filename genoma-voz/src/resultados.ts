import { config } from "./config.js";
import { registrarEvento, salvarLigacao, type Ligacao } from "./armazenamento.js";

/** Envia o resultado final da conversa para o WEBHOOK_RESULTADOS (CRM, n8n, Zapier, Make...), uma única vez. */
export async function notificarResultado(lig: Ligacao): Promise<void> {
  if (!config.webhookResultados || lig.eventos.some((e) => e.tipo === "webhook_enviado")) return;
  const { token: _t, ...publico } = lig;
  try {
    const r = await fetch(config.webhookResultados, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(publico),
    });
    registrarEvento(lig, "webhook_enviado", { status: r.status });
  } catch (err) {
    registrarEvento(lig, "webhook_falhou", { erro: (err as Error).message });
  }
  salvarLigacao(lig);
}
