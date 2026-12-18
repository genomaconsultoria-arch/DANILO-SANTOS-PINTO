<p align="center"><img src="public/logo-genoma-horizontal.png" alt="Genoma Consultoria" width="420"></p>

# Genoma Voz — Agentes de IA por telefone e WhatsApp para SDR e Cobrança

Dois agentes com o mesmo "cérebro":

- **Agente de voz:** faz e recebe ligações com voz humanizada em português. Conversa com naturalidade e pode ser interrompido.
- **Agente de WhatsApp:** atende e inicia conversas pelo **WAHA**. Responde em segundos, 24 horas por dia, com mensagens curtas e "digitando...".

Os dois consultam a sua **agenda do Google**, marcam a reunião e enviam o convite com link do **Google Meet**. Cada uma das suas operações vira uma **campanha parametrizável**, usada pelos dois canais, com voz, roteiro, base de conhecimento, objeções e regras de negócio.

- **SDR:** apresenta a empresa, qualifica o lead e agenda a reunião com o especialista.
- **Cobrança:** confirma a identidade do titular, apresenta o débito e negocia acordo, parcelamento ou promessa de pagamento **dentro da política definida**. A política é checada em código, então a IA não consegue oferecer nada fora dela.

## Como funciona

```
Lista de contatos ─▶ Painel/API ─▶ Twilio liga ─▶ Cliente atende
                                        │
             fala do cliente (texto) ◀──┤  Twilio ConversationRelay
                                        │  (reconhecimento de fala + voz ElevenLabs/Google)
                                        ▼
                          Servidor Genoma Voz  ◀─▶  Claude (IA)
                          • roteiro + conhecimento da campanha
                          • ferramentas: agendar, verificar identidade,
                            calcular/registrar acordo, opt-out, transferir...
                                        │
                     resultado + transcrição ─▶ painel e webhook (CRM, n8n, Zapier)
```

| Arquivo | Para que serve |
|---|---|
| `campanhas/*.json` | Uma campanha por arquivo, para cada cliente e operação |
| `conhecimento/*.md` | Base de conhecimento: produtos, serviços, políticas e preços |
| `src/ferramentas.ts` | Regras de negócio que a IA aciona (validadas em código) |
| `src/prompt.ts` | Como o agente fala e se comporta |
| `src/servidor.ts` | API, webhooks da Twilio e conexão de voz em tempo real |
| `src/whatsapp.ts` | Agente de WhatsApp (WAHA): recebe, agrupa mensagens, responde, dispara e passa para um humano |
| `src/agenda.ts` | Google Agenda: horários livres, criação do evento, convite e Meet |
| `src/simulador.ts` | Conversa por texto no terminal para testar a campanha sem telefone |
| `public/index.html` | Painel: disparo por CSV, indicadores, transcrições |

## Passo a passo

1. **Contas necessárias**
   - **Anthropic:** chave de API em console.anthropic.com.
   - **Twilio:** conta com número de voz e o ConversationRelay habilitado.
   - **ElevenLabs:** opcional, para as vozes mais naturais. Escolha a voz e copie o ID.
2. **Instalar**
   ```bash
   cd genoma-voz && npm install && cp .env.example .env
   ```
   Depois, preencha o `.env`.
3. **Testar a conversa sem telefone** (só precisa da `ANTHROPIC_API_KEY`):
   ```bash
   npm run simular -- sdr-exemplo
   ```
   ```bash
   npm run simular -- cobranca-exemplo contato-exemplo-cobranca.json
   ```
4. **Subir o servidor**
   ```bash
   npm start
   ```
   Ele precisa de uma URL pública HTTPS, informada em `URL_PUBLICA`. Use um domínio próprio, ou `ngrok`/`cloudflared` em testes.
5. **Usar:** abra `URL_PUBLICA` no navegador e entre com o `PAINEL_TOKEN`. Escolha a campanha, cole ou envie o CSV e clique em **Iniciar ligações**.
6. **Ligações recebidas (opcional):** no número da Twilio, configure *A call comes in* para `https://SEU-DOMINIO/twilio/entrada?campanha=ID-DA-CAMPANHA`.

### CSV de contatos

Use `;` ou `,` como separador. As colunas `nome`, `telefone`, `email`, `empresa` e `cargo` são reconhecidas; qualquer outra coluna vira dado do contato.

```
nome;telefone;email;valorDevido;vencimento;descricaoDebito;cpfFinal
João da Silva;11999998888;joao@ex.com;1.250,00;2026-11-10;Mensalidades out/nov;123
```

## Telefonia (Twilio)

1. **Credenciais:** no Console da Twilio, na página inicial, copie o **Account SID** e o **Auth Token** para `TWILIO_ACCOUNT_SID` e `TWILIO_AUTH_TOKEN`.
2. **Upgrade:** em **Admin → Billing**, saia do modo de teste. No modo de teste, a Twilio só liga para números verificados e toca um aviso antes da ligação.
3. **Número:**
   - **Para testes:** compre qualquer número com capacidade de **Voice**.
   - **Número brasileiro:** em **Phone Numbers → Buy a number**, escolha Brasil e siga o checklist de cadastro (CNPJ e comprovante de endereço). A análise leva alguns dias úteis.
   - Coloque o número em `TWILIO_NUMERO_ORIGEM`, no formato `+55...`.
4. **Ligações recebidas (opcional):** no número comprado, em *A call comes in*, use o **Webhook** `https://SEU-DOMINIO/twilio/entrada?campanha=ID` com método **POST**.
5. **Voz:** sem configurar nada, a Twilio usa a voz padrão do ElevenLabs para o idioma. Para escolher outra, preencha `voz.voz` na campanha (veja "Picking a voice" na documentação da ConversationRelay).
6. **Conferir tudo:** rode o comando abaixo. Ele mostra o que está certo e o que falta, sem fazer ligações.
   ```bash
   npm run verificar
   ```
7. **Primeiro teste:** no painel, dispare uma ligação para o seu próprio celular.

**Operadora brasileira (BYOC):** quando contratar um tronco SIP nacional, com DDD local ou 0303, conecte-o na Twilio. O caminho no Console é **Voice → Manage → BYOC Trunks**. Depois, coloque o SID do tronco (começa com `BY`) em `TWILIO_BYOC_TRUNK_SID` e o número da operadora em `TWILIO_NUMERO_ORIGEM`. A partir daí, as ligações saem pela operadora e a IA continua igual.

## Agente de WhatsApp (WAHA)

1. Suba o WAHA no seu servidor e conecte o número da empresa pelo QR Code. O nome da sessão vai em `WAHA_SESSAO` (padrão `default`).
2. No `.env`, preencha `WAHA_URL`, `WAHA_API_KEY` (se o seu WAHA usar), `WAHA_TOKEN_WEBHOOK` e `WHATSAPP_CAMPANHA_PADRAO`. Essa campanha atende quem manda mensagem para o número.
3. No WAHA, configure o webhook da sessão com a URL abaixo e os eventos **`message`** e **`message.any`**:
   ```
   https://SEU-DOMINIO/whatsapp/webhook?token=SEU_WAHA_TOKEN_WEBHOOK
   ```
4. Pronto. Quem escrever para o número é atendido pelo agente da campanha padrão. Para iniciar conversas, use o painel: cole a lista e clique em **💬 Iniciar conversas no WhatsApp**.

O que acontece em cada conversa:

| Comportamento | Como funciona |
|---|---|
| Mensagens seguidas | O agente espera 4 segundos (`WHATSAPP_ESPERA_MS`) e responde a todas de uma vez |
| Resposta com cara de pessoa | Marca como lida, mostra "digitando..." e divide a resposta em até 3 mensagens curtas |
| Humano assume | Se alguém da equipe responder pelo celular ou pelo WhatsApp Web, o robô **pausa sozinho** naquela conversa |
| Devolver ao robô | Escreva `#retomar` na conversa, ou clique em **Devolver ao robô** no painel |
| Pedido de atendente | O robô pausa, avisa o número de `transferencia.numero` pelo WhatsApp (com resumo e link da conversa) e dispara o webhook |
| Memória | Mantém o histórico da conversa; depois de 72 horas sem mensagens (`WHATSAPP_EXPIRACAO_HORAS`), a próxima mensagem abre uma conversa nova |
| Áudios e imagens | O agente ainda não ouve áudio nem vê imagem: pede com gentileza que a pessoa escreva |
| Ignorados | Grupos, canais e status |

> **Cuidado com bloqueio do número:** o WAHA usa o WhatsApp comum, que não é a API oficial. Disparos em massa para quem não conhece a empresa podem levar o WhatsApp a banir o número.
> - O sistema espera de 14 a 26 segundos entre aberturas (`WHATSAPP_INTERVALO_DISPARO_MS`). Mesmo assim, prefira contatos que já conhecem a empresa e volumes moderados.
> - Para volume alto, o caminho seguro é a API oficial do WhatsApp Business (Meta).

### Respostas em áudio com voz humanizada (ElevenLabs)

Com `ELEVENLABS_API_KEY` preenchida, o WhatsApp passa a:

- **entender áudios** do cliente: o áudio é transcrito e a IA responde ao que foi dito;
- **responder em áudio** com a voz escolhida (padrão: *Genoma – Atendimento*, feminina, sotaque mineiro puxado para o paulista). Enquanto gera, aparece "gravando áudio..." para o cliente;
- **voz com jeito de gente**: o modelo padrão é o `eleven_v3`, que respira, ri baixinho e hesita. A IA escreve com "então", "olha", "né", "hum" e, às vezes, marcações como `[exhales]` ou `[laughs softly]`. Essas marcações só existem no áudio: nunca aparecem por escrito para o cliente. Se o `eleven_v3` não estiver disponível na sua conta, o sistema usa o `eleven_multilingual_v2` sozinho (sem as respirações);
- mandar **por escrito** o que não dá para anotar ouvindo: links, chaves Pix, e-mails, boletos e protocolos;
- se a ElevenLabs falhar, responder **em texto** (o cliente nunca fica sem resposta).

`WHATSAPP_RESPOSTA` escolhe o modo: `audio` (sempre), `espelho` (áudio só quando o cliente mandou áudio) ou `texto`.
O conteúdo das respostas vem da campanha em `WHATSAPP_CAMPANHA_PADRAO` — para a Genoma, edite
`conhecimento/genoma-consultoria.md` (complete os itens **[PREENCHER]**).

Custo de referência: cerca de **US$ 0,02 a 0,03 por áudio de 15 segundos** de resposta, conforme o plano da ElevenLabs.

## Google Agenda

O agente usa duas ferramentas na agenda:
- `consultar_horarios`: busca horários realmente livres na agenda e oferece duas opções.
- `agendar_reuniao`: confere de novo se o horário está livre, cria o evento com Google Meet e envia o convite para o e-mail do cliente e para os `convidadosInternos` da campanha.

**Como conectar** (opção recomendada, com a sua conta Google):
1. No Google Cloud Console, crie um projeto e ative a **Google Calendar API**.
2. Crie uma credencial **ID do cliente OAuth** do tipo "App para computador" e copie o ID e o segredo para `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`.
3. No seu computador, rode o comando abaixo, abra o link e autorize com a conta da agenda. Copie o `GOOGLE_REFRESH_TOKEN` exibido para o `.env`.
   ```bash
   npm run google:autorizar
   ```
4. Na campanha, ajuste o bloco `sdr`:
   - `calendarioId`: `"primary"` para a agenda principal, ou o e-mail de outra agenda.
   - `criarMeet`: se cria o link do Google Meet.
   - `tituloEvento`: título do evento na agenda.
   - `convidadosInternos`: e-mail do especialista que fará a reunião.

Sem o Google conectado, o agente continua agendando: registra a reunião e envia pelo webhook, para a equipe confirmar.

## Criando uma campanha para um novo cliente

Copie `campanhas/sdr-exemplo.json` ou `campanhas/cobranca-exemplo.json` e ajuste:

| Campo | O que define |
|---|---|
| `empresa` | Nome, descrição, site e telefone de retorno do seu cliente |
| `agente` | Nome, cargo e tom de voz do agente |
| `voz` | Provedor e voz (TTS), reconhecimento de fala e palavras-chave |
| `objetivo`, `roteiro` | Abertura da ligação, `aberturaRecebida` (quando o cliente liga), `aberturaWhatsapp` (primeira mensagem no WhatsApp), etapas, encerramento e recado de caixa postal. Aceitam `{{contato.primeiroNome}}`, `{{agente.nome}}` e `{{empresa.nome}}` |
| `conhecimento` | Arquivos `.md` com produtos e serviços, e perguntas frequentes |
| `objecoes` | Objeções comuns e como responder |
| `sdr` | Critérios de qualificação, janela de agenda e Google Agenda (`calendarioId`, `criarMeet`, `tituloEvento`, `convidadosInternos`) |
| `cobranca` | Verificação de identidade, desconto máximo, parcelas, entrada mínima, parcela mínima, prazo e meios de pagamento |
| `compliance` | Aviso de IA e de gravação, horários permitidos, feriados e duração máxima |
| `transferencia` | Número de um humano para transferir |
| `restricoes` | Regras que o agente nunca pode quebrar |

O arquivo é validado ao carregar. Se faltar algo, o erro diz exatamente o quê.

## Proteções já incluídas

- **Cobrança (CDC art. 42 / LGPD):** o débito **não está no prompt** da IA. Ela só recebe os valores depois de confirmar os 3 últimos dígitos do CPF/CNPJ, com no máximo 3 tentativas. Para terceiros, não revela o motivo da ligação.
- **Acordos:** desconto, parcelas, entrada, parcela mínima, prazo e meio de pagamento são validados em código antes de qualquer oferta ou registro.
- **Horários:** padrão de segunda a sexta das 8h às 20h e sábado das 8h às 14h, sem domingos e feriados. É configurável por campanha.
- **Opt-out:** pedido de "não me ligue mais" bloqueia o número na hora, para todas as campanhas.
- **Transparência:** a abertura informa que é assistente virtual e que a ligação pode ser gravada.
- **Caixa postal:** detectada automaticamente; deixa um recado neutro, sem citar dívida.
- **Segurança:** valida a assinatura da Twilio, autentica cada conexão de voz por token único e protege o painel por token.

> **Antes de operar em volume, valide com um advogado:**
> - Regras da Anatel para telemarketing ativo: prefixo **0303** e limites de chamadas em massa.
> - Lista **Não Me Perturbe** (para SDR).
> - Base legal da LGPD para os contatos.
>
> Para volume no Brasil, avalie conectar uma operadora nacional via SIP, no lugar do número da Twilio.

## Resultados e integrações

Cada ligação gera um registro com **resultado**, **resumo**, **transcrição** e **eventos** (reunião, acordo, promessa, opt-out...). O registro aparece no painel e é enviado para `WEBHOOK_RESULTADOS`. Por esse webhook, o n8n, Zapier ou Make podem criar o evento no Google Agenda, enviar o convite por e-mail, gerar o boleto ou Pix e atualizar o CRM.

Resultados possíveis: `reuniao_agendada`, `qualificado_sem_reuniao`, `nao_qualificado`, `acordo_fechado`, `promessa_pagamento`, `retorno_agendado`, `transferido_humano`, `recusou`, `pessoa_errada`, `optout`, `caixa_postal`, `nao_atendeu`, `falha`.

## Testes

```bash
npm test
```

O comando cobre:
- as regras de acordo e a verificação de identidade;
- a agenda: janela de horários, sugestões e fuso;
- os horários permitidos e a proteção do débito no prompt;
- o fluxo do WhatsApp contra um WAHA simulado: disparo, eco, humano assumindo, retomada, grupos e mensagens repetidas.
