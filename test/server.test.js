import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.js';

const TOKEN = 'token-de-teste';
let server;
let base;

const fakeAI = {
  provider: 'fake',
  model: 'fake-1',
  complete: async ({ messages }) => ({
    text: `eco: ${messages.at(-1).content}`,
    usage: { inputTokens: 1, outputTokens: 1 },
  }),
};

before(async () => {
  server = createServer({ ai: fakeAI, apiToken: TOKEN });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('health não exige token', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
});

test('rotas de IA recusam requisição sem token ou com token errado', async () => {
  const sem = await fetch(`${base}/api/ai/info`);
  assert.equal(sem.status, 401);

  const errado = await fetch(`${base}/api/ai/info`, {
    headers: { authorization: 'Bearer outro' },
  });
  assert.equal(errado.status, 401);
});

test('info expõe provedor e modelo, sem a chave', async () => {
  const res = await fetch(`${base}/api/ai/info`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert.deepEqual(await res.json(), { provider: 'fake', model: 'fake-1' });
});

test('complete repassa a conversa ao provedor', async () => {
  const res = await fetch(`${base}/api/ai/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'oi' }] }),
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.text, 'eco: oi');
  assert.equal(body.provider, 'fake');
});

test('analysis valida a entrada e responde com o resultado', async () => {
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

  const ruim = await fetch(`${base}/api/analysis`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ task: '' }),
  });
  assert.equal(ruim.status, 400);

  const ok = await fetch(`${base}/api/analysis`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ task: 'Somar', data: [1, 2] }),
  });
  const body = await ok.json();
  assert.equal(ok.status, 200);
  assert.match(body.result, /\[/);
});

test('JSON inválido retorna 400', async () => {
  const res = await fetch(`${base}/api/ai/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: '{quebrado',
  });
  assert.equal(res.status, 400);
});
