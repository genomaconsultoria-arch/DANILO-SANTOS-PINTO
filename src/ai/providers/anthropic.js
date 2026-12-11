import { AIError } from '../errors.js';

/**
 * Adaptador para a API de Mensagens da Anthropic (Claude).
 *
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   baseUrl?: string,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createAnthropicProvider({
  apiKey,
  model,
  baseUrl = 'https://api.anthropic.com',
  fetchImpl = fetch,
}) {
  if (!apiKey) throw new AIError('Chave de API ausente para o provedor anthropic', { provider: 'anthropic' });
  if (!model) throw new AIError('Modelo não definido para o provedor anthropic', { provider: 'anthropic' });

  return {
    name: 'anthropic',
    model,

    /**
     * @param {{ system?: string, messages: {role: 'user'|'assistant', content: string}[], maxTokens?: number, temperature?: number }} req
     * @returns {Promise<{ text: string, usage: { inputTokens?: number, outputTokens?: number } }>}
     */
    async complete({ system, messages, maxTokens = 1024, temperature }) {
      const body = {
        model,
        max_tokens: maxTokens,
        messages,
      };
      if (system) body.system = system;
      if (temperature !== undefined) body.temperature = temperature;

      let res;
      try {
        res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/v1/messages`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(body),
        });
      } catch (cause) {
        throw new AIError('Falha de rede ao chamar a Anthropic', { provider: 'anthropic', cause });
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = data?.error?.message ?? `HTTP ${res.status}`;
        throw new AIError(`Anthropic recusou a requisição: ${detail}`, {
          provider: 'anthropic',
          status: res.status,
        });
      }

      const text = (data.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');

      return {
        text,
        usage: {
          inputTokens: data.usage?.input_tokens,
          outputTokens: data.usage?.output_tokens,
        },
      };
    },
  };
}
