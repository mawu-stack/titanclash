// "Tools" the agents call. They are deterministic code: the LLM never computes the numbers it reasons about.
export function computeMetrics(tel) {
  const ev = tel.events, by = (a, k) => ev.filter((e) => e.actor === a && e.kind === k);
  const count = (a, k) => by(a, k).length;
  const dmg = (a) => by(a, 'hit').reduce((s, e) => s + e.damage, 0);
  const pAttacks = count('player', 'attack'), pHits = count('player', 'hit');
  const cAttacks = count('cpu', 'attack'), cHits = count('cpu', 'hit');
  const heavy = by('player', 'attack').filter((e) => /heavy|smash|hook/.test(e.attack || '')).length;
  const m = {
    M1: { id: 'M1', name: 'player_attacks', value: pAttacks },
    M2: { id: 'M2', name: 'player_hit_rate', value: pAttacks ? +(pHits / pAttacks).toFixed(2) : 0 },
    M3: { id: 'M3', name: 'player_damage_dealt', value: dmg('player') },
    M4: { id: 'M4', name: 'cpu_damage_dealt', value: dmg('cpu') },
    M5: { id: 'M5', name: 'cpu_hit_rate', value: cAttacks ? +(cHits / cAttacks).toFixed(2) : 0 },
    M6: { id: 'M6', name: 'player_heavy_share', value: pAttacks ? +(heavy / pAttacks).toFixed(2) : 0 },
    M7: { id: 'M7', name: 'player_blocks', value: count('player', 'block') },
    M8: { id: 'M8', name: 'player_dodges', value: count('player', 'dodge') },
    M9: { id: 'M9', name: 'cpu_blocks_vs_player_attacks', value: pAttacks ? +(count('cpu', 'block') / pAttacks).toFixed(2) : 0 },
    M10: { id: 'M10', name: 'health_pct_player', value: +(tel.fighters.player.health / tel.fighters.player.maxHealth).toFixed(2) },
    M11: { id: 'M11', name: 'health_pct_cpu', value: +(tel.fighters.cpu.health / tel.fighters.cpu.maxHealth).toFixed(2) }
  };
  const warnings = [];
  if (tel.events.length < 6) warnings.push('very little data in this window; recommendations are low-confidence');
  return { metrics: m, warnings, eventCount: ev.length };
}

export function legalActions() {
  return { note: 'Only these knobs exist. Values outside the range are rejected.', params: 'see PARAM_LIMITS', modes: ['closing_in', 'circling', 'retreating', 'attacking'] };
}

/** The reviewer's objective checks (run as code, then summarised by the LLM reviewer). */
export function verifyAgainstEvidence(strategy, metricsPack) {
  const problems = [];
  const ids = new Set(Object.keys(metricsPack.metrics));
  for (const id of strategy.evidence) if (!ids.has(id)) problems.push(`evidence id "${id}" does not exist`);
  const M = metricsPack.metrics;
  const p = strategy.params;
  if (p.blockChance !== undefined && p.blockChance > 0.5 && M.M6.value < 0.2 && M.M2.value < 0.4) problems.push('raising blockChance a lot is not supported: player rarely uses heavies and misses often');
  if (p.aggression !== undefined && p.aggression > 0.85 && M.M10.value > 0 && M.M11.value < 0.25) problems.push('very high aggression while CPU health is under 25% is reckless');
  if (p.parryChance !== undefined && p.parryChance > 0.35 && M.M6.value < 0.15) problems.push('high parryChance is unsupported: few heavy/slow attacks to parry');
  return problems;
}
