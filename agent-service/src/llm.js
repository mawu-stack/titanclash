// LLM adapters. The agents only call llm.complete({role, system, input}) -> parsed JSON object.
// MockLLM: deterministic and offline, used for development, tests and cost-free demos (clearly labelled "mock" in traces).
// GeminiLLM: real model; API key comes ONLY from the server environment and is never logged or returned.
export class LLMError extends Error {}

export class MockLLM {
  constructor() { this.name = 'mock'; this.calls = 0; }
  async complete({ role, input }) {
    this.calls++;
    if (role === 'analyst') return this.analyst(input);
    if (role === 'tactician') return this.tactician(input);
    if (role === 'reviewer') return this.reviewer(input);
    throw new LLMError(`unknown role ${role}`);
  }
  analyst({ metrics }) {
    const v = (id) => metrics[id].value;
    const f = [];
    if (v('M2') >= 0.6) f.push({ text: `Player lands ${Math.round(v('M2') * 100)}% of attacks; the CPU is getting hit too easily.`, evidence: ['M2'] });
    else if (v('M2') <= 0.35) f.push({ text: `Player only lands ${Math.round(v('M2') * 100)}% of attacks; the CPU is defending well already.`, evidence: ['M2'] });
    if (v('M5') <= 0.3) f.push({ text: `CPU attacks connect only ${Math.round(v('M5') * 100)}% of the time (dodged/blocked).`, evidence: ['M5', 'M8'] });
    if (v('M6') >= 0.4) f.push({ text: `Player leans on heavy attacks (${Math.round(v('M6') * 100)}% of attacks) which are slow and parry-able.`, evidence: ['M6'] });
    if (v('M10') > v('M11') + 0.2) f.push({ text: 'Player is ahead on health; CPU needs to pressure.', evidence: ['M10', 'M11'] });
    if (!f.length) f.push({ text: 'Fight is even; no clear pattern in this window.', evidence: ['M10', 'M11'] });
    return { findings: f.slice(0, 4) };
  }
  tactician({ findings, reviewer_feedback, previous_proposal, feedback_history = [] }) {
    const cited = new Set(findings.flatMap((x) => x.evidence));
    const has = (s) => findings.some((x) => x.text.includes(s));
    // Revisions start from the previous proposal (cumulative), not from scratch.
    const s = previous_proposal && previous_proposal.params
      ? { mode: previous_proposal.mode || 'closing_in', params: { ...previous_proposal.params }, evidence: [...(previous_proposal.evidence || [])], rationale: String(previous_proposal.rationale || '').replace(/ \(revised.*$/, '') }
      : { mode: 'closing_in', params: {}, evidence: [...cited].slice(0, 4), rationale: '' };
    if (!previous_proposal) {
      if (has('getting hit too easily')) { s.params.blockChance = 0.6; s.params.parryChance = 0.4; s.rationale = 'Player lands most attacks: guard and parry more.'; }
      if (has('parry-able')) { s.params.parryChance = Math.max(s.params.parryChance || 0, 0.38); s.rationale += ' Heavy-reliant player: parry more.'; }
      if (has('needs to pressure')) { s.params.aggression = 0.9; s.params.punishChance = 0.9; s.rationale += ' Pressure while behind.'; }
      if (has('defending well')) { s.params.specialChance = 0.6; s.mode = 'circling'; s.rationale += ' Player is defensive: use specials from range.'; }
      if (!Object.keys(s.params).length) { s.params.aggression = 0.78; s.rationale = 'Even fight: slight pressure.'; }
    }
    const fb = [reviewer_feedback, ...feedback_history].filter(Boolean).join(' | ');
    if (fb) {
      if (/parryChance/.test(fb) && s.params.parryChance !== undefined) s.params.parryChance = Math.min(s.params.parryChance, 0.2);
      if (/blockChance/.test(fb) && s.params.blockChance !== undefined) s.params.blockChance = Math.min(s.params.blockChance, 0.4);
      if (/aggression/.test(fb) && s.params.aggression !== undefined) s.params.aggression = Math.min(s.params.aggression, 0.7);
      if (/extremes|moderate/.test(fb)) for (const k of Object.keys(s.params)) if (s.params[k] >= 0.9) s.params[k] = 0.8;
      if (/evidence|schema/.test(fb) && !s.evidence.length) s.evidence = [...cited].slice(0, 4).length ? [...cited].slice(0, 4) : ['M2'];
      s.rationale += ' (revised after review)';
    }
    return s;
  }
  reviewer({ strategy, code_problems }) {
    if (code_problems.length) return { approve: false, feedback: code_problems.join('; ') };
    const extreme = Object.values(strategy.params).filter((x) => x >= 0.9).length;
    return extreme > 1 ? { approve: false, feedback: 'too many knobs pushed to extremes; moderate them' } : { approve: true, feedback: 'supported by cited evidence' };
  }
}

export class GeminiLLM {
  constructor({ apiKey, model = process.env.GEMINI_MODEL || 'gemini-2.5-flash', maxCalls = Number(process.env.MAX_LLM_CALLS) || 40, timeoutMs = 8000, fetchImpl = globalThis.fetch } = {}) {
    if (!apiKey) throw new LLMError('GEMINI_API_KEY is not configured');
    this.name = `gemini:${model}`; this.model = model; this.maxCalls = maxCalls; this.timeoutMs = timeoutMs; this.fetch = fetchImpl; this.calls = 0;
    // Non-enumerable so it can never be serialized into a log or response by accident.
    Object.defineProperty(this, '_key', { value: apiKey, enumerable: false });
  }
  async complete({ role, system, input }) {
    if (this.calls >= this.maxCalls) throw new LLMError('LLM call budget exhausted (testing cap)');
    this.calls++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this._key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(input) }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.4 }
        })
      });
      if (!res.ok) throw new LLMError(`model API returned HTTP ${res.status}`);
      const data = await res.json();
      const text = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
      if (!text) throw new LLMError('model returned no content');
      try { return JSON.parse(text); } catch { throw new LLMError('model returned invalid JSON'); }
    } catch (e) {
      if (e instanceof LLMError) throw e;
      throw new LLMError(e && e.name === 'AbortError' ? 'model call timed out' : 'model call failed'); // message never contains URL/key
    } finally { clearTimeout(timer); }
  }
}
