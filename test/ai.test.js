import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAIClient, registerProvider, listProviders } from '../src/ai/index.js';
import { AIError } from '../src/ai/errors.js';
import { analyze } from '../src/analysis.js';

/** Fetch falso que registra a chamada e devolve a resposta indicada. */
function fakeFetch(status, payload) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { impl, calls };
}

test('anthropic: monta a requisição e lê o texto da resposta', async () => {
  const f = fakeFetch(200, {
    content: [{ type: 'text', text: 'Olá' }, { type: 'text', text: '!' }],
    usage: { input_tokens: 10, output_tokens: 3 },
  });
  const ai = createAIClient(
    { AI_PROVIDER: 'anthropic', AI_API_KEY: 'k-teste' },
    { fetchImpl: f.impl },
  );

  const out = await ai.complete({
    system: 'sistema',
    messages: [{ role: 'user', content: 'oi' }],
  });

  assert.equal(out.text, 'Olá!');
  assert.deepEqual(out.usage, { inputTokens: 10, outputTokens: 3 });
  assert.equal(f.calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(f.calls[0].init.headers['x-api-key'], 'k-teste');
  assert.equal(f.calls[0].body.system, 'sistema');
  assert.equal(f.calls[0].body.model, 'claude-sonnet-5-5');
});

test('openai-compatible: aceita URL base própria e coloca o system como mensagem', async () => {
  const f = fakeFetch(200, {
    choices: [{ message: { content: 'resposta' } }],
    usage: { prompt_tokens: 5, completion_tokens: 2 },
  });
  const ai = createAIClient(
    {
      AI_PROVIDER: 'openai-compatible',
      AI_API_KEY: 'k2',
      AI_MODEL: 'modelo-x',
      AI_BASE_URL: 'https://exemplo.test/v1/',
    },
    { fetchImpl: f.impl },
  );

  const out = await ai.complete({
    system: 'regras',
    messages: [{ role: 'user', content: 'pergunta' }],
  });

  assert.equal(out.text, 'resposta');
  assert.equal(f.calls[0].url, 'https://exemplo.test/v1/chat/completions');
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer k2');
  assert.deepEqual(f.calls[0].body.messages[0], { role: 'system', content: 'regras' });
});

test('erro do provedor vira AIError com status', async () => {
  const f = fakeFetch(401, { error: { message: 'chave inválida' } });
  const ai = createAIClient(
    { AI_PROVIDER: 'anthropic', AI_API_KEY: 'errada' },
    { fetchImpl: f.impl },
  );

  await assert.rejects(
    ai.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (err) => err instanceof AIError && err.status === 401 && /chave inválida/.test(err.message),
  );
});

test('provedor desconhecido ou ausente gera erro claro', () => {
  assert.throws(() => createAIClient({}), /AI_PROVIDER não configurado/);
  assert.throws(() => createAIClient({ AI_PROVIDER: 'inexistente' }), /desconhecido/);
});

test('registerProvider permite adicionar uma IA nova sem tocar no núcleo', async () => {
  registerProvider('meu-provedor', ({ model }) => ({
    name: 'meu-provedor',
    model,
    complete: async () => ({ text: 'ok', usage: {} }),
  }));
  assert.ok(listProviders().includes('meu-provedor'));

  const ai = createAIClient({ AI_PROVIDER: 'meu-provedor', AI_MODEL: 'm1' });
  const out = await ai.complete({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(out.text, 'ok');
  assert.equal(ai.model, 'm1');
});

test('analyze: exige task e data e envia os dados ao provedor', async () => {
  const seen = [];
  const ai = {
    provider: 'fake',
    model: 'fake-1',
    complete: async (req) => {
      seen.push(req);
      return { text: 'análise', usage: {} };
    },
  };

  await assert.rejects(analyze(ai, { task: '', data: {} }), TypeError);
  await assert.rejects(analyze(ai, { task: 'x' }), TypeError);

  const out = await analyze(ai, { task: 'Resumir vendas', data: { total: 10 } });
  assert.equal(out.result, 'análise');
  assert.equal(out.provider, 'fake');
  assert.match(seen[0].messages[0].content, /"total": 10/);
  assert.match(seen[0].system, /português do Brasil/);
});
