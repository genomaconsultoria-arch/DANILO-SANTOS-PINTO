import "dotenv/config";

function opcional(nome: string, padrao = ""): string {
  return process.env[nome]?.trim() || padrao;
}

export const config = {
  porta: Number(opcional("PORTA", "8080")),
  /** URL pública HTTPS deste servidor (ex.: https://voz.suaempresa.com.br). A Twilio precisa alcançá-la. */
  urlPublica: opcional("URL_PUBLICA").replace(/\/$/, ""),
  /** Token exigido no cabeçalho `x-painel-token` para usar a API e o painel. */
  painelToken: opcional("PAINEL_TOKEN"),

  claude: {
    modelo: opcional("MODELO_CLAUDE", "claude-opus-5-5"),
    /** low = respostas mais rápidas (melhor para voz). medium/high = mais raciocínio, mais latência. */
    esforco: opcional("ESFORCO_CLAUDE", "low") as "low" | "medium" | "high" | "xhigh" | "max",
  },

  twilio: {
    accountSid: opcional("TWILIO_ACCOUNT_SID"),
    authToken: opcional("TWILIO_AUTH_TOKEN"),
    numeroOrigem: opcional("TWILIO_NUMERO_ORIGEM"),
    /** Valida a assinatura X-Twilio-Signature nos webhooks. Deixe "true" em produção. */
    validarAssinatura: opcional("TWILIO_VALIDAR_ASSINATURA", "true") === "true",
  },

  /** Webhook opcional (CRM, n8n, Zapier, Make...) que recebe o resultado de cada ligação. */
  webhookResultados: opcional("WEBHOOK_RESULTADOS"),

  /** Grava o áudio das ligações na Twilio (consulta pelo console ou API da Twilio). */
  gravarLigacoes: opcional("GRAVAR_LIGACOES", "true") === "true",

  pastaCampanhas: opcional("PASTA_CAMPANHAS", "campanhas"),
  pastaDados: opcional("PASTA_DADOS", "data"),
  /** Intervalo entre o disparo de uma ligação e a próxima, em ms (evita rajadas). */
  intervaloEntreLigacoesMs: Number(opcional("INTERVALO_ENTRE_LIGACOES_MS", "3000")),
};
