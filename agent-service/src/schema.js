// Single source of truth for what the agents may output. Everything the game applies passes through here.
export const PARAM_LIMITS = {
  aggression: [0.2, 0.95], blockChance: [0.1, 0.7], dodgeChance: [0.05, 0.6],
  parryChance: [0.0, 0.45], punishChance: [0.2, 0.95], specialChance: [0.1, 0.8]
};
export const MODES = ['closing_in', 'circling', 'retreating', 'attacking'];
export const MAX_TELEMETRY_EVENTS = 300;

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** Validates + sanitizes the telemetry the browser sends. Returns {ok, value|error}. Anonymous: no names/ids kept. */
export function validateTelemetry(t) {
  if (!t || typeof t !== 'object') return { ok: false, error: 'telemetry must be an object' };
  if (!Array.isArray(t.events)) return { ok: false, error: 'events must be an array' };
  if (t.events.length > MAX_TELEMETRY_EVENTS) return { ok: false, error: `too many events (max ${MAX_TELEMETRY_EVENTS})` };
  const KINDS = ['attack', 'hit', 'block', 'parry', 'dodge', 'special', 'ultimate'];
  const events = [];
  for (const e of t.events) {
    if (!e || !KINDS.includes(e.kind) || !['player', 'cpu'].includes(e.actor) || !num(e.t)) return { ok: false, error: 'malformed event' };
    events.push({ t: Math.round(e.t * 100) / 100, kind: e.kind, actor: e.actor,
      attack: typeof e.attack === 'string' ? e.attack.slice(0, 24) : undefined, damage: num(e.damage) ? Math.max(0, Math.min(2000, e.damage)) : 0 });
  }
  const f = t.fighters || {};
  const hp = (x) => (x && num(x.health) && num(x.maxHealth) && x.maxHealth > 0 ? { health: Math.max(0, x.health), maxHealth: x.maxHealth, ultimate: num(x.ultimate) ? x.ultimate : 0 } : null);
  const player = hp(f.player), cpu = hp(f.cpu);
  if (!player || !cpu) return { ok: false, error: 'fighters.player and fighters.cpu need health/maxHealth' };
  const windowSec = num(t.windowSec) && t.windowSec > 0 && t.windowSec <= 120 ? t.windowSec : 15;
  return { ok: true, value: { events, fighters: { player, cpu }, windowSec, round: num(t.round) ? t.round : 1, phase: t.phase === 'between_rounds' ? 'between_rounds' : 'live', distance: num(t.distance) ? t.distance : null } };
}

/** Validates a Tactician proposal. Returns {ok, value|errors[]}; value is clamped to PARAM_LIMITS. */
export function validateStrategy(s) {
  const errors = [];
  if (!s || typeof s !== 'object') return { ok: false, errors: ['strategy must be an object'] };
  const out = { params: {}, mode: undefined, rationale: '', evidence: [] };
  if (s.mode !== undefined) { if (!MODES.includes(s.mode)) errors.push(`mode must be one of ${MODES.join(',')}`); else out.mode = s.mode; }
  for (const [k, [lo, hi]] of Object.entries(PARAM_LIMITS)) {
    const v = s.params && s.params[k];
    if (v === undefined) continue;
    if (!num(v)) errors.push(`params.${k} must be a number`);
    else if (v < lo || v > hi) errors.push(`params.${k}=${v} outside allowed ${lo}..${hi}`);
    else out.params[k] = v;
  }
  for (const k of Object.keys(s.params || {})) if (!(k in PARAM_LIMITS)) errors.push(`unknown param "${k}"`);
  if (!Object.keys(out.params).length && !out.mode) errors.push('strategy changes nothing');
  out.rationale = typeof s.rationale === 'string' ? s.rationale.slice(0, 280) : '';
  out.evidence = Array.isArray(s.evidence) ? s.evidence.filter((x) => typeof x === 'string').slice(0, 6) : [];
  if (!out.evidence.length) errors.push('strategy must cite at least one evidence id (e.g. "M2")');
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}
