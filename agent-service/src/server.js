// Express service: POST /api/strategy {telemetry} -> {status, strategy, trace}. Keys stay in env; nothing sensitive is logged.
import { pathToFileURL } from 'node:url';
import express from 'express';
import { validateTelemetry } from './schema.js';
import { runStrategyLoop } from './loop.js';
import { MockLLM, GeminiLLM } from './llm.js';

const DEFAULT_ORIGINS = ['https://titan-clashers.netlify.app', 'http://localhost:3000', 'http://localhost:5173', 'http://127.0.0.1:3000', 'http://localhost:8080'];

export function buildLLMFromEnv(env = process.env, log = console.log) {
  if ((env.LLM_PROVIDER || 'mock') === 'gemini') {
    if (!env.GEMINI_API_KEY) { log(JSON.stringify({ level: 'warn', msg: 'LLM_PROVIDER=gemini but GEMINI_API_KEY missing; using mock' })); return new MockLLM(); }
    return new GeminiLLM({ apiKey: env.GEMINI_API_KEY });
  }
  return new MockLLM();
}

export function createApp({ llm = new MockLLM(), allowedOrigins = DEFAULT_ORIGINS, ratePerMin = 12, loopOpts = {}, log = (o) => console.log(JSON.stringify(o)) } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowedOrigins.includes('*') || allowedOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // Tiny in-memory per-IP rate limit (protects the model budget from abuse).
  const hits = new Map();
  const limiter = (req, res, next) => {
    const now = Date.now(), ip = req.ip || 'x';
    const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
    if (arr.length >= ratePerMin) { res.setHeader('Retry-After', '30'); return res.status(429).json({ error: 'rate limit exceeded' }); }
    arr.push(now); hits.set(ip, arr); next();
  };

  app.get('/health', (req, res) => res.json({ status: 'ok', llm: llm.name, llmCalls: llm.calls }));

  app.post('/api/strategy', limiter, async (req, res) => {
    const checked = validateTelemetry(req.body && req.body.telemetry);
    if (!checked.ok) { log({ evt: 'rejected_input', error: checked.error }); return res.status(400).json({ error: checked.error }); }
    const result = await runStrategyLoop(checked.value, llm, loopOpts);
    log({ evt: 'strategy', status: result.status, revisions: result.revisions, llm: result.llm, events: checked.value.events.length, reason: result.reason });
    // 200 even on fallback: the game must keep playing with its default AI.
    res.json({ status: result.status, strategy: result.strategy, reason: result.reason || null, revisions: result.revisions, llm: result.llm, trace: result.trace });
  });

  app.use((err, req, res, next) => { // malformed JSON, oversize body, etc.
    log({ evt: 'bad_request', type: err.type || 'error' });
    res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'payload too large' : 'invalid request' });
  });
  return app;
}

// pathToFileURL: a plain `file://${argv[1]}` comparison never matches on Windows (C:\\ paths).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8787;
  const origins = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
  const llm = buildLLMFromEnv();
  createApp({ llm, allowedOrigins: origins }).listen(port, () => console.log(JSON.stringify({ msg: 'agent service up', port, llm: llm.name })));
}
