import { AIError } from './errors.js';
import { createAnthropicProvider } from './providers/anthropic.js';
import { createOpenAICompatibleProvider } from './providers/openai-compatible.js';

/**
 * Registro de provedores. Para adicionar uma IA nova, crie um adaptador em
 * src/ai/providers/ que devolva { name, model, complete() } e registre aqui
 * (ou use registerProvider a partir do código de inicialização).
 *
 * Cada factory recebe { apiKey, model, baseUrl, fetchImpl } e devolve um provedor.
 */
const registry = new Map([
  [
    'anthropic',
    (cfg) =>
      createAnthropicProvider({
        ...cfg,
        model: cfg.model ?? 'claude-sonnet-5-5',
      }),
  ],
  [
    'openai',
    (cfg) =>
      createOpenAICompatibleProvider({
        ...cfg,
        name: 'openai',
        baseUrl: cfg.baseUrl ?? 'https://api.openai.com/v1',
      }),
  ],
  [
    'openai-compatible',
    (cfg) => createOpenAICompatibleProvider({ ...cfg, name: 'openai-compatible' }),
  ],
]);

/**
 * Permite registrar um provedor novo sem alterar este arquivo.
 * @param {string} name
 * @param {(cfg: object) => object} factory
 */
export function registerProvider(name, factory) {
  registry.set(name, factory);
}

/** Nomes de provedores disponíveis para configuração. */
export function listProviders() {
  return [...registry.keys()];
}

/**
 * Cria o cliente de IA a partir de variáveis de ambiente.
 *
 *   AI_PROVIDER   anthropic | openai | openai-compatible | (outro registrado)
 *   AI_API_KEY    chave do provedor escolhido (nunca versionar)
 *   AI_MODEL      modelo (opcional para anthropic, obrigatório para os demais)
 *   AI_BASE_URL   URL base (opcional; obrigatória para openai-compatible)
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export function createAIClient(env = process.env, { fetchImpl } = {}) {
  const providerName = (env.AI_PROVIDER ?? '').trim();
  if (!providerName) {
    throw new AIError('AI_PROVIDER não configurado. Defina, por exemplo, AI_PROVIDER=anthropic');
  }

  const factory = registry.get(providerName);
  if (!factory) {
    throw new AIError(
      `Provedor "${providerName}" desconhecido. Disponíveis: ${listProviders().join(', ')}`,
    );
  }

  const provider = factory({
    apiKey: env.AI_API_KEY,
    model: env.AI_MODEL,
    baseUrl: env.AI_BASE_URL,
    fetchImpl,
  });

  return {
    provider: provider.name,
    model: provider.model,
    /** Envia uma conversa ao provedor configurado. */
    complete: (req) => provider.complete(req),
  };
}
