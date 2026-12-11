# Sistema empresarial

Base do sistema com uma **camada de integração de IA plugável**. O sistema pode usar
qualquer provedor (Claude, OpenAI, Gemini, modelos locais etc.) sem mudar o código
do núcleo: basta trocar a configuração.

## Como funciona

```
cliente HTTP ──► API de integração (src/server.js)
                    │  autenticação por API_TOKEN
                    ▼
              serviço de análise (src/analysis.js)
                    ▼
              cliente de IA (src/ai/index.js)
                    ▼
       adaptador do provedor (src/ai/providers/*.js)
```

- **Adaptadores:** `anthropic` (API de Mensagens) e `openai-compatible` (formato
  `chat/completions`, usado por OpenAI, Gemini pela camada compatível, Groq, Mistral,
  Ollama etc.).
- **Padronização:** todo provedor devolve `{ text, usage }` e todo erro vira `AIError`.
  O restante do sistema não sabe qual IA está por trás.

## Rodando

Requer Node.js 22 ou superior. Não há dependências externas.

```bash
cp .env.example .env      # preencha API_TOKEN, AI_PROVIDER, AI_API_KEY
export $(grep -v '^#' .env | xargs)
npm start
npm test
```

## Endpoints

| Método | Rota | Autenticação | Descrição |
|---|---|---|---|
| GET | `/health` | não | Verificação de disponibilidade |
| GET | `/api/ai/info` | Bearer | Provedor e modelo em uso (nunca a chave) |
| POST | `/api/ai/complete` | Bearer | Envia uma conversa direto ao provedor |
| POST | `/api/analysis` | Bearer | Análise de dados: `{ "task": "...", "data": {...} }` |

Exemplo:

```bash
curl -X POST http://localhost:3000/api/analysis \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "content-type: application/json" \
  -d '{"task": "Resuma as vendas do mês", "data": {"vendas": [120, 340, 90]}}'
```

## Configuração de IA

| Variável | Obrigatória | Descrição |
|---|---|---|
| `AI_PROVIDER` | sim | `anthropic`, `openai`, `openai-compatible` ou um provedor registrado |
| `AI_API_KEY` | sim | Chave do provedor. Use a chave da conta do cliente. |
| `AI_MODEL` | depende | Padrão `claude-sonnet-5-5` no Anthropic; obrigatório nos demais |
| `AI_BASE_URL` | depende | Obrigatória no `openai-compatible` |
| `API_TOKEN` | sim | Token que protege a API de integração |

## Adicionando outra IA

Crie um arquivo em `src/ai/providers/` que devolva um objeto com `name`, `model` e
`complete({ system, messages, maxTokens, temperature })`, que retorna
`{ text, usage }`. Depois registre-o com `registerProvider` (ver `src/ai/index.js`).
Se a IA seguir o formato OpenAI, não precisa de adaptador novo: use
`AI_PROVIDER=openai-compatible` com a URL base dela.

## Segurança

- Chaves de API ficam apenas em variáveis de ambiente de produção. Nunca no código.
- `.env` está no `.gitignore`.
- O token de integração é comparado em tempo constante.
- Corpo de requisição limitado a 1 MB.
