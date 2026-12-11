import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { createAIClient } from './ai/index.js';
import { AIError } from './ai/errors.js';
import { analyze } from './analysis.js';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

/**
 * Cria o servidor HTTP da API de integração.
 *
 * @param {{ ai: ReturnType<typeof createAIClient>, apiToken: string }} deps
 */
export function createServer({ ai, apiToken }) {
  if (!apiToken) throw new Error('API_TOKEN é obrigatório para iniciar o servidor');

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { ok: true });
      }

      // Daqui para baixo, tudo exige o token de integração.
      if (!isAuthorized(req, apiToken)) {
        return sendJson(res, 401, { error: 'Não autorizado' });
      }

      if (req.method === 'GET' && url.pathname === '/api/ai/info') {
        return sendJson(res, 200, { provider: ai.provider, model: ai.model });
      }

      if (req.method === 'POST' && url.pathname === '/api/ai/complete') {
        const body = await readJson(req);
        if (!Array.isArray(body.messages) || body.messages.length === 0) {
          return sendJson(res, 400, { error: 'Informe "messages" como lista não vazia' });
        }
        const result = await ai.complete({
          system: body.system,
          messages: body.messages,
          maxTokens: body.maxTokens,
          temperature: body.temperature,
        });
        return sendJson(res, 200, { provider: ai.provider, model: ai.model, ...result });
      }

      if (req.method === 'POST' && url.pathname === '/api/analysis') {
        const body = await readJson(req);
        const result = await analyze(ai, body);
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { error: 'Rota não encontrada' });
    } catch (err) {
      if (err instanceof AIError) {
        return sendJson(res, 502, { error: err.message, provider: err.provider });
      }
      if (err instanceof TypeError || err instanceof SyntaxError || err?.code === 'BAD_BODY') {
        return sendJson(res, 400, { error: err.message });
      }
      console.error(err);
      return sendJson(res, 500, { error: 'Erro interno' });
    }
  });
}

function isAuthorized(req, token) {
  const header = req.headers.authorization ?? '';
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) return false;
  const given = Buffer.from(header.slice(prefix.length));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const err = new Error('Corpo da requisição grande demais');
      err.code = 'BAD_BODY';
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.trim() === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('JSON inválido');
    err.code = 'BAD_BODY';
    throw err;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

// Inicialização quando executado diretamente (npm start).
if (import.meta.url === `file://${process.argv[1]}`) {
  const apiToken = process.env.API_TOKEN;
  if (!apiToken) {
    console.error('Defina API_TOKEN antes de iniciar o servidor.');
    process.exit(1);
  }
  const ai = createAIClient(process.env);
  const port = Number(process.env.PORT ?? 3000);
  createServer({ ai, apiToken }).listen(port, () => {
    console.log(`API de integração em http://localhost:${port} (provedor: ${ai.provider}, modelo: ${ai.model})`);
  });
}
