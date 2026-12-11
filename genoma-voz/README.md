<p align="center"><img src="public/logo-genoma-horizontal.png" alt="Genoma Consultoria" width="420"></p>

# Genoma Voz — Agente de IA por telefone para SDR e Cobrança

Agente de voz humanizada que **faz e recebe ligações** em português. Ele conversa com naturalidade e pode ser interrompido. Cada uma das suas operações vira uma **campanha parametrizável** com voz, roteiro, base de conhecimento, objeções e regras de negócio.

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

## Criando uma campanha para um novo cliente

Copie `campanhas/sdr-exemplo.json` ou `campanhas/cobranca-exemplo.json` e ajuste:

| Campo | O que define |
|---|---|
| `empresa` | Nome, descrição, site e telefone de retorno do seu cliente |
| `agente` | Nome, cargo e tom de voz do agente |
| `voz` | Provedor e voz (TTS), reconhecimento de fala e palavras-chave |
| `objetivo`, `roteiro` | Abertura (aceita `{{contato.primeiroNome}}`, `{{agente.nome}}`, `{{empresa.nome}}`), etapas, encerramento e recado de caixa postal |
| `conhecimento` | Arquivos `.md` com produtos e serviços, e perguntas frequentes |
| `objecoes` | Objeções comuns e como responder |
| `sdr` | Critérios de qualificação e janela de agenda |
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

O comando cobre as regras de acordo, a verificação de identidade, a agenda, os horários permitidos e a proteção do débito no prompt.
