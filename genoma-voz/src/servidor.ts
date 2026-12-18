import crypto from "node:crypto";
import http from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import twilio from "twilio";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { config } from "./config.js";
import { carregarCampanha, ContatoSchema, listarCampanhas, type Campanha } from "./campanha.js";
import {
  criarLigacao,
  estaNoOptout,
  listarLigacoes,
  obterLigacao,
  registrarEvento,
  salvarLigacao,
  type Ligacao,
} from "./armazenamento.js";
import { podeLigarAgora } from "./compliance.js";
import { Agente } from "./agente.js";
import { iniciarLigacao, clienteTwilio, twimlConversa, twimlRecado } from "./telefonia.js";
import { textoAbertura, textoCaixaPostal } from "./prompt.js";
import { notificarResultado } from "./resultados.js";
import { enfileirarWhatsapp, processarEventoWaha, retomarConversa, wahaConfigurado } from "./whatsapp.js";

const app = express();
app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static("public"));

// ---------------- segurança ----------------

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function exigirPainel(req: Request, res: Response, next: NextFunction) {
  if (!config.painelToken) return res.status(503).json({ erro: "Defina PAINEL_TOKEN no .env para usar a API." });
  if (!iguais(String(req.header("x-painel-token") ?? ""), config.painelToken))
    return res.status(401).json({ erro: "Token do painel inválido." });
  next();
}

function exigirTwilio(req: Request, res: Response, next: NextFunction) {
  if (!config.twilio.validarAssinatura) return next();
  const assinatura = req.header("x-twilio-signature") ?? "";
  const url = config.urlPublica + req.originalUrl;
  if (!twilio.validateRequest(config.twilio.authToken, assinatura, url, req.body ?? {}))
    return res.status(403).send("assinatura inválida");
  next();
}

// ---------------- API do painel ----------------

app.get("/api/campanhas", exigirPainel, (_req, res) => {
  try {
    res.json(listarCampanhas().map((c) => ({ id: c.id, tipo: c.tipo, ativa: c.ativa, empresa: c.empresa.nome, agente: c.agente.nome, objetivo: c.objetivo })));
  } catch (err) {
    res.status(500).json({ erro: (err as Error).message });
  }
});

app.get("/api/ligacoes", exigirPainel, (_req, res) => {
  res.json(listarLigacoes().map(({ token: _t, ...l }) => l));
});

app.get("/api/ligacoes/:id", exigirPainel, (req, res) => {
  const lig = obterLigacao(String(req.params.id));
  if (!lig) return res.status(404).json({ erro: "não encontrada" });
  const { token: _t, ...publico } = lig;
  res.json(publico);
});

const fila: { campanha: Campanha; ligacao: Ligacao }[] = [];
let processandoFila = false;

async function processarFila() {
  if (processandoFila) return;
  processandoFila = true;
  try {
    while (fila.length) {
      const { campanha, ligacao } = fila.shift()!;
      const janela = podeLigarAgora(campanha.compliance);
      if (!janela.permitido || estaNoOptout(ligacao.contato.telefone)) {
        ligacao.status = "falha";
        registrarEvento(ligacao, "nao_disparada", { motivo: janela.motivo ?? "número no opt-out" });
        salvarLigacao(ligacao);
        continue;
      }
      try {
        ligacao.callSid = await iniciarLigacao(campanha, ligacao);
        ligacao.status = "chamando";
        registrarEvento(ligacao, "disparada", { callSid: ligacao.callSid });
      } catch (err) {
        ligacao.status = "falha";
        ligacao.resultado = "falha";
        registrarEvento(ligacao, "erro_disparo", { erro: (err as Error).message });
      }
      salvarLigacao(ligacao);
      await new Promise((r) => setTimeout(r, config.intervaloEntreLigacoesMs));
    }
  } finally {
    processandoFila = false;
  }
}

app.post("/api/campanhas/:id/disparar", exigirPainel, (req, res) => {
  let campanha: Campanha;
  try {
    campanha = carregarCampanha(String(req.params.id));
  } catch (err) {
    return res.status(404).json({ erro: (err as Error).message });
  }
  if (!campanha.ativa) return res.status(409).json({ erro: "Campanha inativa." });
  const corpo = z.object({ contatos: z.array(ContatoSchema).min(1).max(1000) }).safeParse(req.body);
  if (!corpo.success) return res.status(400).json({ erro: z.prettifyError(corpo.error) });

  const janela = podeLigarAgora(campanha.compliance);
  if (!janela.permitido) return res.status(409).json({ erro: `Fora da janela de ligações: ${janela.motivo}` });

  const criadas: { id: string; telefone: string; status: string }[] = [];
  for (const contato of corpo.data.contatos) {
    if (estaNoOptout(contato.telefone)) {
      criadas.push({ id: "", telefone: contato.telefone, status: "ignorado (opt-out)" });
      continue;
    }
    const ligacao = criarLigacao(campanha.id, contato);
    fila.push({ campanha, ligacao });
    criadas.push({ id: ligacao.id, telefone: contato.telefone, status: "na fila" });
  }
  void processarFila();
  res.status(202).json({ ligacoes: criadas });
});

// ---------------- WhatsApp (WAHA) ----------------

app.post("/api/campanhas/:id/whatsapp", exigirPainel, (req, res) => {
  if (!wahaConfigurado()) return res.status(503).json({ erro: "Configure WAHA_URL no .env." });
  let campanha: Campanha;
  try {
    campanha = carregarCampanha(String(req.params.id));
  } catch (err) {
    return res.status(404).json({ erro: (err as Error).message });
  }
  if (!campanha.ativa) return res.status(409).json({ erro: "Campanha inativa." });
  const corpo = z.object({ contatos: z.array(ContatoSchema).min(1).max(500) }).safeParse(req.body);
  if (!corpo.success) return res.status(400).json({ erro: z.prettifyError(corpo.error) });
  const janela = podeLigarAgora(campanha.compliance);
  if (!janela.permitido) return res.status(409).json({ erro: `Fora da janela de contato: ${janela.motivo}` });
  res.status(202).json({ ligacoes: enfileirarWhatsapp(campanha, corpo.data.contatos) });
});

app.post("/api/conversas/:id/retomar", exigirPainel, (req, res) => {
  const lig = retomarConversa(String(req.params.id));
  if (!lig) return res.status(404).json({ erro: "Conversa de WhatsApp não encontrada." });
  res.json({ ok: true });
});

/** Configure no WAHA: webhook https://SEU-DOMINIO/whatsapp/webhook?token=WAHA_TOKEN_WEBHOOK, eventos "message" e "message.any". */
app.post("/whatsapp/webhook", (req, res) => {
  if (!config.waha.tokenWebhook) return res.status(503).send("defina WAHA_TOKEN_WEBHOOK");
  if (!iguais(String(req.query.token ?? ""), config.waha.tokenWebhook)) return res.status(403).send("token inválido");
  res.sendStatus(200); // responde já; o processamento segue em segundo plano
  processarEventoWaha(req.body).catch((err) => console.error("[whatsapp]", err));
});

// ---------------- webhooks da Twilio ----------------

app.post("/twilio/status", exigirTwilio, async (req, res) => {
  const lig = obterLigacao(String(req.query.ligacao ?? ""));
  if (lig) {
    const status = String(req.body.CallStatus ?? "");
    registrarEvento(lig, "status_twilio", { status, duracao: req.body.CallDuration });
    if (["no-answer", "busy", "failed", "canceled"].includes(status) && lig.resultado === "sem_resultado")
      lig.resultado = status === "failed" ? "falha" : "nao_atendeu";
    lig.status = "finalizada";
    salvarLigacao(lig);
    await notificarResultado(lig);
  }
  res.sendStatus(204);
});

app.post("/twilio/amd", exigirTwilio, async (req, res) => {
  const lig = obterLigacao(String(req.query.ligacao ?? ""));
  const resposta = String(req.body.AnsweredBy ?? "");
  if (lig && resposta.startsWith("machine_end")) {
    const campanha = carregarCampanha(lig.campanhaId);
    registrarEvento(lig, "caixa_postal", { resposta });
    lig.resultado = "caixa_postal";
    salvarLigacao(lig);
    try {
      await clienteTwilio().calls(String(req.body.CallSid)).update({ twiml: twimlRecado(textoCaixaPostal(campanha, lig.contato)) });
    } catch (err) {
      registrarEvento(lig, "erro_recado", { erro: (err as Error).message });
      salvarLigacao(lig);
    }
  }
  res.sendStatus(204);
});

/**
 * Ligações RECEBIDAS: aponte o webhook "A call comes in" do número na Twilio para
 * https://SEU-DOMINIO/twilio/entrada?campanha=ID-DA-CAMPANHA
 */
app.post("/twilio/entrada", exigirTwilio, (req, res) => {
  let campanha: Campanha;
  try {
    campanha = carregarCampanha(String(req.query.campanha ?? ""));
  } catch {
    return res.type("text/xml").send(twimlRecado("Desculpe, este número não está disponível no momento."));
  }
  const telefone = String(req.body.From ?? "");
  const contato = ContatoSchema.safeParse({ nome: "cliente", telefone, dados: { origem: "ligação recebida" } });
  const ligacao = criarLigacao(campanha.id, contato.success ? contato.data : { nome: "cliente", telefone: "+0000000000", dados: {} });
  ligacao.callSid = String(req.body.CallSid ?? "");
  ligacao.status = "chamando";
  registrarEvento(ligacao, "recebida", { de: telefone });
  salvarLigacao(ligacao);
  res.type("text/xml").send(twimlConversa(campanha, ligacao));
});

/** Chamado pela Twilio quando a sessão de IA termina: transfere para humano ou desliga. */
app.post("/twilio/fim-relay", exigirTwilio, (req, res) => {
  const r = new twilio.twiml.VoiceResponse();
  let transferirPara: string | undefined;
  try {
    transferirPara = JSON.parse(String(req.body.HandoffData ?? "{}")).transferirPara;
  } catch {
    /* sem dados de transferência */
  }
  if (transferirPara) r.dial({ callerId: config.twilio.numeroOrigem }, transferirPara);
  else r.hangup();
  res.type("text/xml").send(r.toString());
});

// ---------------- WebSocket do ConversationRelay ----------------

type MensagemTwilio =
  | { type: "setup"; callSid: string; customParameters?: Record<string, string> }
  | { type: "prompt"; voicePrompt: string; last?: boolean }
  | { type: "interrupt"; utteranceUntilInterrupt?: string }
  | { type: "dtmf"; digit: string }
  | { type: "error"; description?: string };

function tratarConexao(ws: WebSocket) {
  let lig: Ligacao | undefined;
  let agente: Agente | undefined;
  let controle: AbortController | undefined;
  let emAndamento: Promise<void> | undefined;
  let encerrando = false;

  const enviar = (m: object) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  const salvar = () => lig && salvarLigacao(lig);

  async function aoFalarCliente(texto: string) {
    if (!lig || !agente || encerrando) return;
    controle?.abort();
    await emAndamento?.catch(() => {});
    controle = new AbortController();
    const sinal = controle.signal;
    lig.transcricao.push({ quem: "cliente", texto, em: new Date().toISOString() });

    emAndamento = (async () => {
      try {
        const resposta = await agente!.responder(texto, (trecho) => enviar({ type: "text", token: trecho, last: false }), sinal);
        enviar({ type: "text", token: "", last: true });
        if (resposta.trim()) lig!.transcricao.push({ quem: "agente", texto: resposta.trim(), em: new Date().toISOString() });
        const { encerrar, transferirPara } = agente!.ctx.acoes;
        if (encerrar) {
          encerrando = true;
          // Dá tempo da voz terminar a despedida antes de encerrar a sessão.
          const espera = Math.min(8000, 1500 + resposta.length * 70);
          setTimeout(() => enviar({ type: "end", handoffData: JSON.stringify({ transferirPara }) }), espera);
        }
      } catch (err) {
        if (sinal.aborted) return; // interrompido pela própria pessoa
        registrarEvento(lig!, "erro_ia", { erro: (err as Error).message });
        enviar({ type: "text", token: "Desculpe, tive uma instabilidade aqui. Pode repetir, por favor?", last: true });
      } finally {
        salvar();
      }
    })();
  }

  ws.on("message", async (bruto) => {
    let m: MensagemTwilio;
    try {
      m = JSON.parse(bruto.toString());
    } catch {
      return;
    }
    switch (m.type) {
      case "setup": {
        const p = m.customParameters ?? {};
        const candidata = obterLigacao(p.ligacaoId ?? "");
        if (!candidata || !iguais(p.token ?? "", candidata.token)) {
          ws.close(1008, "não autorizado");
          return;
        }
        lig = candidata;
        const campanha = carregarCampanha(lig.campanhaId);
        const abertura = textoAbertura(campanha, lig.contato);
        agente = new Agente({ campanha, ligacao: lig, canal: "voz", abertura });
        lig.status = "em_andamento";
        lig.callSid ??= m.callSid;
        lig.transcricao.push({ quem: "agente", texto: abertura, em: new Date().toISOString() });
        registrarEvento(lig, "atendida");
        salvar();
        break;
      }
      case "prompt":
        if (m.last !== false && m.voicePrompt?.trim()) await aoFalarCliente(m.voicePrompt.trim());
        break;
      case "dtmf":
        await aoFalarCliente(`[A pessoa digitou "${m.digit}" no teclado do telefone]`);
        break;
      case "interrupt":
        controle?.abort();
        agente?.registrarInterrupcao(m.utteranceUntilInterrupt ?? "");
        break;
      case "error":
        if (lig) registrarEvento(lig, "erro_relay", { descricao: m.description });
        salvar();
        break;
    }
  });

  ws.on("close", async () => {
    controle?.abort();
    if (!lig) return;
    lig.status = "finalizada";
    salvar();
    await notificarResultado(lig);
  });
}

// ---------------- inicialização ----------------

const servidor = http.createServer(app);
const wss = new WebSocketServer({ server: servidor, path: "/relay" });
wss.on("connection", tratarConexao);

servidor.listen(config.porta, () => {
  console.log(`Genoma Voz rodando na porta ${config.porta}`);
  if (!config.urlPublica) console.warn("Atenção: URL_PUBLICA não configurada — a Twilio não conseguirá alcançar o servidor.");
  try {
    const cs = listarCampanhas();
    console.log(`Campanhas carregadas: ${cs.map((c) => `${c.id} (${c.tipo})`).join(", ") || "nenhuma"}`);
  } catch (err) {
    console.error((err as Error).message);
  }
});
