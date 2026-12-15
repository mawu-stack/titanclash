// Analyst -> Tactician -> Reviewer feedback/revision loop with bounded revisions, deadline and safe fallback.
import { PROMPTS } from './prompts.js';
import { computeMetrics, legalActions, verifyAgainstEvidence } from './tools.js';
import { validateStrategy, PARAM_LIMITS } from './schema.js';

export const DEFAULTS = { maxRevisions: 3, deadlineMs: 8000, llmRetries: 1 };

async function callAgent(llm, role, input, trace, retries) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const t0 = Date.now();
    try {
      const out = await llm.complete({ role, system: PROMPTS[role], input });
      trace.push({ agent: role, action: 'llm_call', attempt: attempt + 1, ms: Date.now() - t0, output: out });
      return out;
    } catch (e) {
      lastErr = e;
      trace.push({ agent: role, action: 'llm_error', attempt: attempt + 1, ms: Date.now() - t0, error: String(e.message).slice(0, 120) });
    }
  }
  throw lastErr;
}

/** Returns {status:'approved'|'fallback', strategy|null, reason, revisions, trace}. Never throws. */
export async function runStrategyLoop(telemetry, llm, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const trace = [];
  const started = Date.now();
  const fallback = (reason, revisions) => ({ status: 'fallback', strategy: null, reason, revisions, trace, llm: llm.name });
  const timeLeft = () => cfg.deadlineMs - (Date.now() - started);
  try {
    // 1. Analyst: tool call (deterministic metrics) then LLM interpretation
    const pack = computeMetrics(telemetry);
    trace.push({ agent: 'analyst', action: 'tool:computeMetrics', output: { metrics: Object.fromEntries(Object.values(pack.metrics).map((m) => [m.id, m.value])), warnings: pack.warnings } });
    const analysis = await callAgent(llm, 'analyst', { metrics: pack.metrics, warnings: pack.warnings }, trace, cfg.llmRetries);
    const validIds = new Set(Object.keys(pack.metrics));
    const findings = (Array.isArray(analysis.findings) ? analysis.findings : [])
      .filter((f) => f && typeof f.text === 'string' && Array.isArray(f.evidence) && f.evidence.some((id) => validIds.has(id)))
      .map((f) => ({ text: f.text.slice(0, 200), evidence: f.evidence.filter((id) => validIds.has(id)) })).slice(0, 4);
    if (!findings.length) return fallback('analyst produced no evidence-backed findings', 0);

    // 2-3. Tactician proposes, Reviewer verifies; revise on rejection (bounded)
    let feedback = null;
    let previous = null;          // the Tactician's last proposal, so revisions build on it
    const feedbackHistory = [];   // every objection so far, so fixes are not undone
    for (let rev = 0; rev <= cfg.maxRevisions; rev++) {
      if (timeLeft() <= 0) return fallback('deadline exceeded', rev);
      const proposal = await callAgent(llm, 'tactician', { findings, legal: { ...legalActions(), limits: PARAM_LIMITS }, reviewer_feedback: feedback, previous_proposal: previous, feedback_history: feedbackHistory }, trace, cfg.llmRetries);
      previous = proposal;
      const checked = validateStrategy(proposal);
      if (!checked.ok) {
        feedback = `schema: ${checked.errors.join('; ')}`;
        feedbackHistory.push(feedback);
        trace.push({ agent: 'reviewer', action: 'tool:validateStrategy', verdict: 'reject', feedback });
        continue; // counts as a revision
      }
      const codeProblems = verifyAgainstEvidence(checked.value, pack);
      trace.push({ agent: 'reviewer', action: 'tool:verifyAgainstEvidence', output: { problems: codeProblems } });
      const verdict = await callAgent(llm, 'reviewer', { strategy: checked.value, findings, code_problems: codeProblems }, trace, cfg.llmRetries);
      // Code-found problems always win over an LLM "approve".
      const approve = verdict && verdict.approve === true && codeProblems.length === 0;
      if (approve) {
        return { status: 'approved', strategy: { id: `s${Date.now().toString(36)}`, ...checked.value }, reason: String(verdict.feedback || '').slice(0, 160), revisions: rev, trace, llm: llm.name };
      }
      feedback = [...new Set([...codeProblems, verdict && typeof verdict.feedback === 'string' ? verdict.feedback : 'rejected'])].join('; ').slice(0, 400);
      feedbackHistory.push(feedback);
      trace.push({ agent: 'reviewer', action: 'reject', feedback });
    }
    return fallback('revision limit reached without approval', cfg.maxRevisions + 1);
  } catch (e) {
    trace.push({ agent: 'loop', action: 'error', error: String(e && e.message).slice(0, 120) });
    return fallback('agent/model failure', 0);
  }
}
