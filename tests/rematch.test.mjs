// node tests/rematch.test.mjs   (in-process: no network)
import { ServerCombatMatch } from '../src/server_combat.js';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
const realNow = Date.now; Date.now = () => 1700000000000; // frozen clock: worst case, rematch within the same millisecond
const m = new ServerCombatMatch('ABCD', 'gipsy', 'leatherback');
m.update(0.04); m.getSnapshot();
const key1 = m.matchKey;
m.p1Wins = 2; m.gameState = 'match_over';
m.resetMatch();               // what handleRematch does when both vote
const snap = m.getSnapshot(); // first snapshot AFTER the rematch
Date.now = realNow;
ok(snap.matchKey !== key1, 'rematch starts a new matchKey so clients reset their buffers');
ok(snap.gameState === 'countdown' && snap.p1Wins === 0 && snap.p2Wins === 0, 'rematch resets wins and re-enters countdown');
const started = snap.events.filter(e => e.type === 'round_started');
ok(started.length === 1 && !!started[0].id, 'round_started raised by the rematch reaches the very next snapshot (was lost before)');
const ids = [started[0].id];
m.update(0.04); m.update(0.04);
const later = m.getSnapshot().events.map(e => e.id);
ok(!later.includes(ids[0]), 'events are delivered once, not repeated');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
