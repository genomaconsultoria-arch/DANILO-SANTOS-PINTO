/**
 * Serviço de análise: recebe uma tarefa e dados estruturados, monta o pedido
 * e pede ao provedor de IA configurado. Não conhece o provedor em si.
 *
 * @param {{ complete: Function, provider: string, model: string }} ai
 * @param {{ task: string, data: unknown, instructions?: string, maxTokens?: number }} input
 */
export async function analyze(ai, { task, data, instructions, maxTokens = 2048 }) {
  if (typeof task !== 'string' || task.trim() === '') {
    throw new TypeError('O campo "task" é obrigatório e deve ser texto');
  }
  if (data === undefined) {
    throw new TypeError('O campo "data" é obrigatório');
  }

  const system = [
    'Você é um analista da empresa. Responda sempre em português do Brasil.',
    'Baseie-se apenas nos dados fornecidos. Se algo não puder ser concluído com os dados, diga isso.',
    instructions?.trim(),
  ]
    .filter(Boolean)
    .join('\n');

  const userContent = [
    `Tarefa: ${task.trim()}`,
    '',
    'Dados (JSON):',
    JSON.stringify(data, null, 2),
  ].join('\n');

  const { text, usage } = await ai.complete({
    system,
    messages: [{ role: 'user', content: userContent }],
    maxTokens,
  });

  return {
    result: text,
    provider: ai.provider,
    model: ai.model,
    usage,
  };
}
