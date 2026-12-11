import { AIError } from '../errors.js';

/**
 * Adaptador genérico para APIs no formato "chat/completions" da OpenAI.
 * Serve para OpenAI e para os provedores que seguem o mesmo formato
 * (ex.: Gemini pela camada compatível, Groq, Mistral, Ollama local, etc.),
 * bastando informar a URL base e o modelo.
 *
 * @param {{
 *   name?: string,
 *   apiKey?: string,
 *   model: string,
 *   baseUrl: string,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createOpenAICompatibleProvider({
  name = 'openai-compatible',
  apiKey,
  model,
  baseUrl,
  fetchImpl = fetch,
}) {
  if (!model) throw new AIError(`Modelo não definido para o provedor ${name}`, { provider: name });
  if (!baseUrl) throw new AIError(`URL base não definida para o provedor ${name}`, { provider: name });

  return {
    name,
    model,

    /**
     * @param {{ system?: string, messages: {role: 'user'|'assistant', content: string}[], maxTokens?: number, temperature?: number }} req
     * @returns {Promise<{ text: string, usage: { inputTokens?: number, outputTokens?: number } }>}
     */
    async complete({ system, messages, maxTokens = 1024, temperature }) {
      const body = {
        model,
        max_tokens: maxTokens,
        messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
      };
      if (temperature !== undefined) body.temperature = temperature;

      const headers = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      let res;
      try {
        res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
      } catch (cause) {
        throw new AIError(`Falha de rede ao chamar ${name}`, { provider: name, cause });
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = data?.error?.message ?? `HTTP ${res.status}`;
        throw new AIError(`${name} recusou a requisição: ${detail}`, {
          provider: name,
          status: res.status,
        });
      }

      const text = data.choices?.[0]?.message?.content ?? '';

      return {
        text,
        usage: {
          inputTokens: data.usage?.prompt_tokens,
          outputTokens: data.usage?.completion_tokens,
        },
      };
    },
  };
}
