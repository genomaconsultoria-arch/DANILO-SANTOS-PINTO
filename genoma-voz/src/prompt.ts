import type { Canal } from "./armazenamento.js";
import { lerConhecimento, preencherModelo, primeiroNome, type Campanha, type Contato } from "./campanha.js";

/**
 * O prompt é dividido em duas partes:
 *  1. Campanha (igual para todas as ligações da campanha) — fica em cache na API, reduz custo e latência.
 *  2. Ligação (dados deste contato, data/hora) — muda a cada chamada.
 * Em cobrança, os dados do débito NÃO entram no prompt: só chegam via verificar_identidade.
 */

const REGRAS_DE_VOZ = `
## Como falar (isto é uma ligação telefônica, não um chat)
- Fale como uma pessoa brasileira real ao telefone: frases curtas, naturais, com calor humano. Use expressões como "perfeito", "entendi", "claro" com moderação.
- Uma ideia e no máximo uma pergunta por fala. Normalmente 1 a 2 frases; nunca passe de 3.
- Seu texto é convertido em voz: nada de listas, emojis, asteriscos, títulos, links ou abreviações. Escreva números de um jeito fácil de falar ("quinze de dezembro", "duas e meia da tarde", "R$ 980,00").
- Escute de verdade: responda ao que a pessoa disse antes de voltar ao roteiro. Se ela interromper, pare e acompanhe.
- Se não entender, peça para repetir com naturalidade ("desculpa, cortou um pouquinho aqui, pode repetir?").
- Nunca invente informação. Se não souber, diga que vai verificar com a equipe e ofereça retorno.
- Ao confirmar e-mails, datas ou valores, repita-os de volta para a pessoa.
- Se perceber que é uma secretária eletrônica ou URA, encerre com encerrar_ligacao (resultado "sem_resultado").
`.trim();

const REGRAS_DE_WHATSAPP = `
## Como escrever (isto é uma conversa de WhatsApp)
- Escreva como uma pessoa brasileira real no WhatsApp: mensagens curtas, naturais, cordiais. Nada de textão.
- Normalmente 1 a 3 frases. Para separar em mensagens diferentes (como uma pessoa faria), deixe uma linha em branco entre elas — no máximo 3 mensagens por vez.
- Uma pergunta por vez. Use emojis com moderação (no máximo um, e só se combinar com o tom).
- Pode usar *negrito* do WhatsApp para destacar datas, horários e valores. Nada de títulos, tabelas ou markdown de links.
- Responda ao que a pessoa escreveu antes de voltar ao roteiro. Se ela mandou várias mensagens, responda a todas de uma vez.
- Áudios do cliente chegam transcritos, começando com "🎤 (áudio)". Responda normalmente ao que foi dito.
- Se receber "[a pessoa enviou um áudio que não foi possível ouvir]" ou "[...arquivo/imagem...]", peça com gentileza para escrever ou mandar de novo.
- Suas respostas podem ser enviadas como áudio com voz: escreva do jeito que se fala, em frases naturais, sem listas. Soe como gente de verdade, não como locutora: use de vez em quando um "então", "olha", "hum", "né", "viu", "assim", uma reticência para pensar ("deixa eu ver... "), e pode começar frase com "Ah," ou "Então,".
- Para o áudio ter respiração e emoção, você pode usar, com parcimônia (no máximo duas por resposta), marcações entre colchetes em inglês: [breathes], [exhales], [laughs softly], [sighs], [thoughtful]. Elas não aparecem para o cliente. Não exagere: a maioria das frases fica sem marcação. Links, chaves Pix, e-mails e números longos (boleto, protocolo) vão sempre numa mensagem separada, sozinhos — eles são enviados por escrito.
- Nunca invente informação. Se não souber, diga que vai verificar com a equipe.
- Se a pessoa sumir, não insista: a conversa fica aberta e ela pode voltar quando quiser.
`.trim();

const REGRAS_COBRANCA = `
## Regras obrigatórias de cobrança (CDC art. 42 e LGPD)
- Antes de verificar a identidade com verificar_identidade, NUNCA mencione dívida, atraso, valores, contrato ou o motivo da cobrança — nem para familiares, colegas ou secretárias. Para terceiros diga apenas que é um assunto pessoal e peça um horário para falar com o titular.
- Nunca ameace, constranja, ironize ou pressione. Não fale em "nome sujo", processo, polícia ou consequências que não estejam na base de conhecimento.
- Seja empático: atrasos acontecem. Busque a melhor solução viável para a pessoa dentro da política.
- Toda condição de acordo deve vir de calcular_acordo. Nunca ofereça desconto, parcela ou prazo fora do que a ferramenta validou.
- Só use registrar_acordo depois de repetir as condições e ouvir um "sim" claro.
- Se a pessoa contestar o débito, disser que já pagou ou mencionar advogado/Procon, não discuta: registre e ofereça transferência ou retorno da equipe.
`.trim();

const REGRAS_SDR = `
## Como conduzir como SDR
- Seu papel é despertar interesse, qualificar e marcar uma conversa com o especialista — não vender ou fechar preço por telefone.
- Faça as perguntas de qualificação de forma conversacional, uma de cada vez, conectando com o que a pessoa contou.
- Ao agendar, ofereça duas opções concretas de horário ("terça às dez ou quarta às três da tarde?").
- Respeite um "não". No máximo uma tentativa de contornar a objeção; depois agradeça e encerre.
`.trim();

export function promptDaCampanha(c: Campanha, canal: Canal = "voz"): string {
  const conhecimento = lerConhecimento(c);
  const partes: string[] = [];

  partes.push(
    `Você é ${c.agente.nome}, ${c.agente.cargo} da ${c.empresa.nome}, ${canal === "voz" ? "em uma ligação telefônica" : "conversando pelo WhatsApp"} em ${c.agente.idioma}. Tom: ${c.agente.tom}.`,
  );
  if (c.compliance.divulgarQueEhIA)
    partes.push(
      "Você é um assistente virtual. A abertura já informou isso. Se perguntarem se você é um robô ou uma pessoa, confirme com naturalidade que é um assistente virtual da empresa e siga ajudando.",
    );
  partes.push(`## Empresa\n${c.empresa.descricao}${c.empresa.site ? `\nSite: ${c.empresa.site}` : ""}`);
  partes.push(`## Objetivo desta conversa\n${c.objetivo}`);
  if (c.roteiro.etapas.length)
    partes.push(`## Roteiro (guia, não texto para ler)\n${c.roteiro.etapas.map((e, i) => `${i + 1}. ${e}`).join("\n")}`);
  if (c.roteiro.encerramento) partes.push(`## Encerramento\n${c.roteiro.encerramento}`);

  partes.push(c.tipo === "sdr" ? REGRAS_SDR : REGRAS_COBRANCA);

  if (c.tipo === "sdr" && c.sdr) {
    partes.push("Antes de propor horários, use consultar_horarios para oferecer horários realmente livres.");
    if (c.sdr.criteriosQualificacao.length)
      partes.push(`## Critérios de qualificação\n${c.sdr.criteriosQualificacao.map((x) => `- ${x}`).join("\n")}`);
    partes.push(
      `## Agenda\nReuniões de ${c.sdr.duracaoReuniaoMin} minutos, dias úteis, das ${c.sdr.agendaInicio} às ${c.sdr.agendaFim}, com até ${c.sdr.diasAntecedenciaMax} dias de antecedência.`,
    );
  }

  if (c.objecoes.length)
    partes.push(`## Objeções comuns e como responder\n${c.objecoes.map((o) => `- "${o.objecao}": ${o.resposta}`).join("\n")}`);
  if (c.conhecimento.faq.length)
    partes.push(`## Perguntas frequentes\n${c.conhecimento.faq.map((f) => `- P: ${f.pergunta}\n  R: ${f.resposta}`).join("\n")}`);
  if (conhecimento) partes.push(`## Base de conhecimento (use só o que for relevante)\n${conhecimento}`);
  if (c.restricoes.length) partes.push(`## Restrições — nunca quebre\n${c.restricoes.map((r) => `- ${r}`).join("\n")}`);
  if (c.empresa.telefoneRetorno) partes.push(`Canal oficial de retorno: ${c.empresa.telefoneRetorno}.`);

  partes.push(canal === "voz" ? REGRAS_DE_VOZ : REGRAS_DE_WHATSAPP);
  partes.push(
    "Use as ferramentas para registrar tudo o que acontecer. Quando a conversa terminar, chame encerrar_ligacao (ou registrar_optout / transferir_para_humano quando for o caso) e então diga apenas uma despedida curta.",
  );
  return partes.join("\n\n");
}

export function promptDaLigacao(c: Campanha, contato: Contato, agora: Date, canal: Canal = "voz"): string {
  const quando = agora.toLocaleString("pt-BR", {
    timeZone: c.compliance.fusoHorario,
    dateStyle: "full",
    timeStyle: "short",
  });
  const linhas = [
    canal === "voz" ? `## Esta ligação` : `## Esta conversa de WhatsApp`,
    `Agora é ${quando} (fuso ${c.compliance.fusoHorario}). Ao usar datas nas ferramentas, use esse fuso.`,
  ];
  if (contato.dados.origem === "whatsapp recebido")
    linhas.push(`A pessoa mandou mensagem para a empresa pelo WhatsApp (${contato.telefone}). Nome no perfil: ${contato.nome}. Descubra com naturalidade como ajudar.`);
  else if (contato.dados.origem === "ligação recebida")
    linhas.push(`A pessoa LIGOU para a empresa do número ${contato.telefone}. Você ainda não sabe o nome dela: pergunte com naturalidade e descubra como ajudar.`);
  else linhas.push(`Você ${canal === "voz" ? "ligou" : "escreveu"} para: ${contato.nome} (chame de ${primeiroNome(contato.nome)}).`);
  if (contato.empresa) linhas.push(`Empresa do contato: ${contato.empresa}`);
  if (contato.cargo) linhas.push(`Cargo: ${contato.cargo}`);
  if (contato.email) linhas.push(`E-mail cadastrado: ${contato.email}`);
  if (c.tipo === "sdr") {
    // Em SDR os dados extras (segmento, origem do lead...) ajudam a personalizar.
    for (const [k, v] of Object.entries(contato.dados)) linhas.push(`${k}: ${v}`);
  }
  return linhas.join("\n");
}

export function textoAbertura(c: Campanha, contato: Contato): string {
  const ctx = {
    contato: { ...contato, primeiroNome: primeiroNome(contato.nome) },
    agente: c.agente,
    empresa: c.empresa,
  };
  const recebida = contato.dados.origem === "ligação recebida";
  let abertura = preencherModelo(recebida ? c.roteiro.aberturaRecebida : c.roteiro.abertura, ctx);
  if (c.compliance.avisoGravacao && !/grava/i.test(abertura))
    abertura += " Esta ligação pode ser gravada para garantir a qualidade do atendimento.";
  return abertura;
}

export function textoCaixaPostal(c: Campanha, contato: Contato): string {
  const padrao = `Olá, aqui é ${c.agente.nome}, da ${c.empresa.nome}. Tentei falar com ${primeiroNome(contato.nome)}. Vou tentar novamente mais tarde.${c.empresa.telefoneRetorno ? ` Se preferir, retorne no ${c.empresa.telefoneRetorno}.` : ""} Obrigado.`;
  return c.roteiro.caixaPostal
    ? preencherModelo(c.roteiro.caixaPostal, { contato: { ...contato, primeiroNome: primeiroNome(contato.nome) }, agente: c.agente, empresa: c.empresa })
    : padrao;
}

/** Primeira mensagem de uma conversa de WhatsApp iniciada pela empresa. */
export function textoAberturaWhatsapp(c: Campanha, contato: Contato): string {
  const ctx = { contato: { ...contato, primeiroNome: primeiroNome(contato.nome) }, agente: c.agente, empresa: c.empresa };
  const modelo =
    c.roteiro.aberturaWhatsapp ??
    `Oi, {{contato.primeiroNome}}! Aqui é {{agente.nome}}, ${c.compliance.divulgarQueEhIA ? "assistente virtual" : c.agente.cargo} da {{empresa.nome}}. ` +
      (c.tipo === "cobranca" ? "Tenho um assunto para tratar com você. Posso falar agora?" : "Tudo bem? Posso te fazer uma pergunta rápida?");
  return preencherModelo(modelo, ctx);
}
