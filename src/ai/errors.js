/**
 * Erro padronizado para qualquer provedor de IA.
 * O restante do sistema trata apenas este tipo, sem conhecer o formato de cada API.
 */
export class AIError extends Error {
  /**
   * @param {string} message
   * @param {{ provider?: string, status?: number, cause?: unknown }} [details]
   */
  constructor(message, { provider, status, cause } = {}) {
    super(message, { cause });
    this.name = 'AIError';
    this.provider = provider;
    this.status = status;
  }
}
