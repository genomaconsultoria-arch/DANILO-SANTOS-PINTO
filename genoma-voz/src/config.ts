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
    /** BYOC: SID do tronco da operadora brasileira (BY...). Com ele, as ligações saem pela operadora. */
    byocTrunkSid: opcional("TWILIO_BYOC_TRUNK_SID"),
    /** Valida a assinatura X-Twilio-Signature nos webhooks. Deixe "true" em produção. */
    validarAssinatura: opcional("TWILIO_VALIDAR_ASSINATURA", "true") === "true",
  },

  /** WhatsApp via WAHA (https://waha.devlike.pro), instalado no seu servidor. */
  waha: {
    url: opcional("WAHA_URL").replace(/\/$/, ""),
    apiKey: opcional("WAHA_API_KEY"),
    sessao: opcional("WAHA_SESSAO", "default"),
    /** Segredo colocado na URL do webhook configurado no WAHA (?token=...). */
    tokenWebhook: opcional("WAHA_TOKEN_WEBHOOK"),
    /** Campanha usada quando alguém manda mensagem sem conversa em andamento. */
    campanhaPadrao: opcional("WHATSAPP_CAMPANHA_PADRAO"),
    /** Espera após a última mensagem antes de responder (pessoas mandam várias seguidas). */
    esperaAgruparMs: Number(opcional("WHATSAPP_ESPERA_MS", "4000")),
    /** Intervalo entre mensagens de abertura em disparos ativos (protege o número contra bloqueio). */
    intervaloDisparoMs: Number(opcional("WHATSAPP_INTERVALO_DISPARO_MS", "20000")),
    /** Após quantas horas sem mensagens a conversa é considerada encerrada. */
    expiracaoHoras: Number(opcional("WHATSAPP_EXPIRACAO_HORAS", "72")),
  },

  /** Voz humanizada no WhatsApp (ElevenLabs): responde em áudio e entende áudios do cliente. */
  elevenlabs: {
    apiKey: opcional("ELEVENLABS_API_KEY"),
    /** ID da voz (ElevenLabs > Voices). Padrão: "Genoma – Atendimento", feminina, sotaque mineiro puxado para o paulista. */
    vozId: opcional("ELEVENLABS_VOZ_ID", "6AQd9ZjEpD3Cw0MZOeLC"),
    /** eleven_v3: voz expressiva, com respiração, risos e hesitações. Se for recusado, cai para eleven_multilingual_v2. */
    modelo: opcional("ELEVENLABS_MODELO", "eleven_v3"),
    modeloTranscricao: opcional("ELEVENLABS_MODELO_TRANSCRICAO", "scribe_v1"),
    estabilidade: Number(opcional("ELEVENLABS_ESTABILIDADE", "0.4")),
    similaridade: Number(opcional("ELEVENLABS_SIMILARIDADE", "0.8")),
    velocidade: Number(opcional("ELEVENLABS_VELOCIDADE", "1.0")),
    /** Só para testes. */
    urlApi: process.env.ELEVENLABS_URL_API?.trim() || undefined,
  },

  /**
   * Como o robô responde no WhatsApp:
   *  audio   = sempre em áudio (links, Pix e números longos vão por escrito)
   *  espelho = áudio quando o cliente mandou áudio; texto quando ele escreveu
   *  texto   = sempre por escrito
   */
  whatsappResposta: opcional("WHATSAPP_RESPOSTA", "audio") as "audio" | "espelho" | "texto",

  /** Google Agenda: OAuth da conta (recomendado, permite convidar) OU conta de serviço. */
  google: {
    clientId: opcional("GOOGLE_CLIENT_ID"),
    clientSecret: opcional("GOOGLE_CLIENT_SECRET"),
    refreshToken: opcional("GOOGLE_REFRESH_TOKEN"),
    /** JSON da conta de serviço (conteúdo do arquivo, numa linha) — alternativa ao OAuth. */
    contaServicoJson: opcional("GOOGLE_CONTA_SERVICO_JSON"),
    /** Com conta de serviço + delegação em todo o domínio: e-mail do usuário a representar. */
    contaServicoUsuario: opcional("GOOGLE_CONTA_SERVICO_USUARIO"),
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
