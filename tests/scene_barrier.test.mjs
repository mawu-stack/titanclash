// Run: SCENE_READY_TIMEOUT_MS=2500 PORT=3912 node server.js &  then node tests/scene_barrier.test.mjs
import { createRequire } from 'module';
const require = createRequire(process.env.TC_CLIENT_DEPS || '/tmp/tcdeps/');
const { io } = require('socket.io-client');
const URL = `http://127.0.0.1:${process.env.PORT || 3912}`;
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const connect = (auth) => new Promise(res => { const s = io(URL, { transports: ['websocket'], forceNew: true, auth }); s.on('connect', () => res(s)); });
const once = (s, ev, ms = 2500) => new Promise(res => { const t = setTimeout(() => res(null), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });

async function setup(authA, authB) {
  const a = await connect(authA); const b = await connect(authB);
  const created = once(a, 'room:created'); a.emit('room:create', { playerName: 'A', charId: 'gipsy' });
  const c = await created;
  const bj = once(b, 'room:joined'); b.emit('room:join', { roomCode: c.roomCode, playerName: 'B' }); await bj;
  const snaps = { a: [], b: [] };
  a.on('match:snapshot', s => snaps.a.push(s)); b.on('match:snapshot', s => snaps.b.push(s));
  a.emit('room:asset_progress', { progress: 100 }); b.emit('room:asset_progress', { progress: 100 });
  const cd = once(a, 'match:countdown', 4000);
  a.emit('room:ready', { ready: true }); b.emit('room:ready', { ready: true });
  await cd; // clients only ack after they have been told to build the scene
  return { a, b, snaps };
}
const lastCd = s => s.length ? s[s.length - 1].countdownTimer : null;

// 1) Barrier holds countdown until BOTH ack
{
  const { a, b, snaps } = await setup({ sceneAck: true }, { sceneAck: true });
  await sleep(1200);
  ok(snaps.a.length > 5 && snaps.a.every(s => s.waitingForClients === true), 'snapshots report waitingForClients while barrier is up');
  ok(lastCd(snaps.a) === 3, 'countdown does NOT tick before clients are ready');
  a.emit('match:scene_ready'); await sleep(600);
  ok(lastCd(snaps.a) === 3, 'countdown still held after only ONE client is ready');
  b.emit('match:scene_ready'); await sleep(900);
  ok(lastCd(snaps.a) < 3 && snaps.a[snaps.a.length - 1].waitingForClients === false, 'countdown starts once BOTH are ready');
  ok(snaps.a.some(s => s.tick) && snaps.b.length > 0, 'both clients receive the same match snapshots');
  a.disconnect(); b.disconnect();
}
// 2) Backward compat: clients without sceneAck are not waited on
{
  const { a, b, snaps } = await setup(undefined, undefined);
  await sleep(900);
  ok(snaps.a.length && snaps.a[0].waitingForClients === false && lastCd(snaps.a) < 3, 'old clients (no sceneAck) start immediately, no deadlock');
  a.disconnect(); b.disconnect();
}
// 3) Timeout cancels with no result
{
  const { a, b } = await setup({ sceneAck: true }, { sceneAck: true });
  const cancelled = once(a, 'match:cancelled', 5000);
  a.emit('match:scene_ready'); // b never reports
  const c = await cancelled;
  ok(!!c && /cancelled/i.test(c.message), 'timeout cancels the match when a client never finishes loading');
  const upd = await once(b, 'room:update', 1500);
  ok(upd && upd.status === 'lobby' && upd.p1.ready === false, 'room returns to lobby with ready cleared (no result recorded)');
  a.disconnect(); b.disconnect();
}
// 4) Event ids are unique across snapshots
{
  const { a, b, snaps } = await setup({ sceneAck: true }, { sceneAck: true });
  a.emit('match:scene_ready'); b.emit('match:scene_ready'); await sleep(4800);
  const ids = snaps.a.flatMap(s => s.events || []).map(e => e.id);
  ok(ids.length > 0 && ids.every(Boolean) && new Set(ids).size === ids.length, `all ${ids.length} events carry unique ids`);
  a.disconnect(); b.disconnect();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
