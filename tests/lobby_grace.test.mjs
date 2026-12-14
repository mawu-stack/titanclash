// Run: LOBBY_GRACE_MS=1200 PORT=3911 node server.js &  then node tests/lobby_grace.test.mjs
import { createRequire } from 'module';
const require = createRequire(process.env.TC_CLIENT_DEPS || '/tmp/tcdeps/');
const { io } = require('socket.io-client');
const URL = `http://127.0.0.1:${process.env.PORT || 3911}`;
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const connect = () => new Promise(res => { const s = io(URL, { transports: ['websocket'], forceNew: true }); s.on('connect', () => res(s)); });
const once = (s, ev, ms = 2000) => new Promise(res => { const t = setTimeout(() => res(null), ms); s.once(ev, d => { clearTimeout(t); res(d); }); });

const a = await connect();
const created = once(a, 'room:joined'); // created emits room:created or joined
a.emit('room:create', { playerName: 'Host', charId: 'gipsy' });
const c = await Promise.race([once(a, 'room:created'), created]);
const code = c.roomCode;
let last; a.on('room:update', r => last = r);
const b = await connect();
const bj = once(b, 'room:joined');
b.emit('room:join', { roomCode: code, playerName: 'Guest' });
const bd = await bj;
ok(bd && bd.slot === 'p2' && bd.room.p2.charId === 'leatherback', 'guest gets p2 with server-assigned Leatherback');
a.emit('room:ready', { ready: true }); await sleep(150);
ok(last && last.p1.ready === true, 'host ready is set');

// blip: guest socket drops
b.disconnect(); await sleep(300);
ok(last.p2 && last.p2.connected === false, 'guest slot is HELD (not removed) after blip');
ok(last.p1.ready === true, 'host ready NOT reset by guest blip');

// guest comes back with token on a new socket
const b2 = await connect();
const rj = once(b2, 'room:joined');
b2.emit('session:reconnect', { sessionToken: bd.sessionToken });
const rd = await rj;
ok(rd && rd.slot === 'p2' && rd.room.p2.connected === true, 'guest rebinds to same slot with new socket');
await sleep(150);
ok(last.p2.connected === true && last.p1.ready === true, 'lobby shows guest connected, host still ready');

// stale token -> silent session:invalid
const x = await connect();
const inv = once(x, 'session:invalid');
x.emit('session:reconnect', { sessionToken: 'deadbeef' });
ok(!!(await inv), 'stale token yields session:invalid (no error toast)');

// held slot expires after grace
b2.disconnect(); await sleep(300);
ok(last.p2 && last.p2.connected === false, 'slot held again');
await sleep(1500);
ok(last.p2 === null, 'slot released after grace window');
ok(last.p1.ready === false, 'host ready reset only when roster really changed');

a.disconnect(); x.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
