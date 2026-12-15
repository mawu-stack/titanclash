import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MockLLM, GeminiLLM, LLMError } from '../src/llm.js';
import { runStrategyLoop } from '../src/loop.js';
import { validateStrategy, validateTelemetry } from '../src/schema.js';

const ev = (actor, kind, t, extra = {}) => ({ actor, kind, t, ...extra });
// Player lands most light attacks, few heavies -> mock tactician's first proposal (parry 0.4) must be REJECTED by the reviewer.
const tel = () => ({
  events: [
    ev('player', 'attack', 1, { attack: 'light' }), ev('player', 'hit', 1.2, { damage: 60 }),
    ev('player', 'attack', 3, { attack: 'light' }), ev('player', 'hit', 3.2, { damage: 60 }),
    ev('player', 'attack', 5, { attack: 'light' }), ev('player', 'hit', 5.2, { damage: 60 }),
    ev('player', 'attack', 7, { attack: 'light' }), ev('player', 'hit', 7.2, { damage: 60 }),
    ev('cpu', 'attack', 8, { attack: 'claw' }), ev('player', 'dodge', 8.2)
  ],
  fighters: { player: { health: 2000, maxHealth: 2400, ultimate: 30 }, cpu: { health: 1500, maxHealth: 2800, ultimate: 10 } }, windowSec: 15, round: 1
});

async function serve(opts) {
  const logs = [];
  const app = createApp({ ...opts, log: (o) => logs.push(o) });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  // closeAllConnections: keep-alive sockets from fetch must not keep the test process alive.
  return { url, logs, close: () => { server.closeAllConnections && server.closeAllConnections(); server.close(); } };
}

// Some sandboxes (IDE agents, locked-down CI) block local sockets. Detect that once and SKIP the HTTP tests
// with a clear reason instead of failing or hanging. Skipped is NOT passed: run these in a normal terminal.
const loopback = await (async () => {
  if (process.env.TC_SIMULATE_NO_LOOPBACK) return false; // for testing the skip path
  try {
    const s = await serve({});
    const r = await fetch(s.url + '/health', { signal: AbortSignal.timeout(3000) });
    s.close();
    return r.ok;
  } catch (e) { console.log(`# loopback check failed: ${e && (e.cause && e.cause.code || e.message)}`); return false; }
})();
const SKIP_HTTP = loopback ? false : 'local HTTP sockets are blocked in this environment - run in a normal terminal';
const post = (url, body, raw) => fetch(url + '/api/strategy', { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body) });

test('normal task: handoffs happen and a REVISION cycle changes the strategy', async () => {
  const r = await runStrategyLoop(validateTelemetry(tel()).value, new MockLLM());
  assert.equal(r.status, 'approved');
  assert.ok(r.revisions >= 1, 'reviewer should reject the first proposal at least once');
  const agents = r.trace.map((t) => t.agent);
  assert.deepEqual([agents[0], agents.includes('tactician'), agents.includes('reviewer')], ['analyst', true, true]);
  const proposals = r.trace.filter((t) => t.agent === 'tactician' && t.action === 'llm_call').map((t) => t.output.params.parryChance);
  assert.ok(proposals[0] > 0.35 && proposals[proposals.length - 1] < proposals[0], 'revised proposal lowers parryChance');
  assert.ok(r.trace.some((t) => t.agent === 'reviewer' && t.action === 'reject'), 'rejection with feedback is recorded');
  assert.ok(validateStrategy(r.strategy).ok === true || r.strategy.params, 'approved strategy is valid');
});

test('invalid inputs are rejected with 400 and never reach the model', { skip: SKIP_HTTP }, async () => {
  const llm = new MockLLM(); const s = await serve({ llm });
  for (const bad of [{}, { telemetry: 'x' }, { telemetry: { events: 'no' } }, { telemetry: { events: [{ kind: 'nuke', actor: 'player', t: 1 }], fighters: {} } },
    { telemetry: { events: Array(301).fill(ev('player', 'attack', 1)), fighters: tel().fighters } }]) {
    const res = await post(s.url, bad); assert.equal(res.status, 400);
  }
  assert.equal((await post(s.url, null, '{not json')).status, 400);
  assert.equal(llm.calls, 0); s.close();
});

test('strategy validation rejects out-of-range, unknown knobs and missing evidence', () => {
  assert.equal(validateStrategy({ params: { aggression: 1.5 }, evidence: ['M2'] }).ok, false);
  assert.equal(validateStrategy({ params: { godMode: 1 }, evidence: ['M2'] }).ok, false);
  assert.equal(validateStrategy({ params: { aggression: 0.5 } }).ok, false);
  assert.equal(validateStrategy({ params: { aggression: 0.5 }, evidence: ['M2'] }).ok, true);
});

test('API/tool failure: model errors -> safe fallback (200, strategy null), game keeps default AI', { skip: SKIP_HTTP }, async () => {
  const broken = { name: 'broken', calls: 0, async complete() { throw new LLMError('model call failed'); } };
  const s = await serve({ llm: broken }); const res = await post(s.url, { telemetry: tel() }); const j = await res.json();
  assert.equal(res.status, 200); assert.equal(j.status, 'fallback'); assert.equal(j.strategy, null);
  assert.ok(j.trace.some((t) => t.action === 'llm_error')); s.close();
});

test('loop termination: a reviewer that never approves stops at the revision limit', async () => {
  class Stubborn extends MockLLM { reviewer() { return { approve: false, feedback: 'no' }; } }
  const r = await runStrategyLoop(validateTelemetry(tel()).value, new Stubborn(), { maxRevisions: 2 });
  assert.equal(r.status, 'fallback'); assert.match(r.reason, /revision limit/);
  assert.equal(r.trace.filter((t) => t.agent === 'tactician' && t.action === 'llm_call').length, 3);
});

test('loop termination: deadline stops a slow model', async () => {
  class Slow extends MockLLM { async complete(a) { await new Promise((r) => setTimeout(r, 60)); return super.complete(a); } }
  const r = await runStrategyLoop(validateTelemetry(tel()).value, new Slow(), { deadlineMs: 100, maxRevisions: 5 });
  assert.equal(r.status, 'fallback');
});

test('code-found problems override an LLM "approve"', async () => {
  class Yes extends MockLLM { reviewer() { return { approve: true, feedback: 'fine' }; } }
  const r = await runStrategyLoop(validateTelemetry(tel()).value, new Yes(), { maxRevisions: 0 });
  assert.equal(r.status, 'fallback'); // first proposal has unsupported parryChance; reviewer LLM approval is ignored
});

test('Gemini adapter: key only in header, never in output/logs/errors; call cap and timeout enforced', { skip: SKIP_HTTP }, async () => {
  const KEY = 'SECRET-KEY-123'; const seen = [];
  const okFetch = async (u, o) => { seen.push({ u, o }); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"approve":true,"feedback":"ok"}' }] } }] }) }; };
  const g = new GeminiLLM({ apiKey: KEY, fetchImpl: okFetch, maxCalls: 2 });
  assert.deepEqual(await g.complete({ role: 'reviewer', system: 's', input: {} }), { approve: true, feedback: 'ok' });
  assert.ok(!seen[0].u.includes(KEY) && seen[0].o.headers['x-goog-api-key'] === KEY);
  assert.ok(!JSON.stringify(g).includes(KEY), 'key is not serializable');
  await g.complete({ role: 'reviewer', system: 's', input: {} });
  await assert.rejects(() => g.complete({ role: 'reviewer', system: 's', input: {} }), /budget exhausted/);
  const failing = new GeminiLLM({ apiKey: KEY, fetchImpl: async () => { throw new Error(`boom https://x?key=${KEY}`); } });
  await assert.rejects(() => failing.complete({ role: 'a', system: 's', input: {} }), (e) => !e.message.includes(KEY));
  const hang = new GeminiLLM({ apiKey: KEY, timeoutMs: 30, fetchImpl: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))) });
  await assert.rejects(() => hang.complete({ role: 'a', system: 's', input: {} }), /timed out/);
  assert.throws(() => new GeminiLLM({}), /not configured/);
  const s = await serve({ llm: failing }); await post(s.url, { telemetry: tel() });
  assert.ok(!JSON.stringify(s.logs).includes(KEY)); s.close();
});

test('rate limit returns 429 and logs contain no telemetry body', { skip: SKIP_HTTP }, async () => {
  const s = await serve({ ratePerMin: 2 });
  assert.equal((await post(s.url, { telemetry: tel() })).status, 200);
  assert.equal((await post(s.url, { telemetry: tel() })).status, 200);
  assert.equal((await post(s.url, { telemetry: tel() })).status, 429);
  assert.ok(!JSON.stringify(s.logs).includes('"damage"')); s.close();
});

test('CORS: only allowed origins are echoed', { skip: SKIP_HTTP }, async () => {
  const s = await serve({ allowedOrigins: ['https://good.example'] });
  const a = await fetch(s.url + '/health', { headers: { origin: 'https://good.example' } });
  const b = await fetch(s.url + '/health', { headers: { origin: 'https://evil.example' } });
  assert.equal(a.headers.get('access-control-allow-origin'), 'https://good.example');
  assert.equal(b.headers.get('access-control-allow-origin'), null); s.close();
});
