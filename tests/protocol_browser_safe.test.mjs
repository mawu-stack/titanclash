// node tests/protocol_browser_safe.test.mjs — protocol.js must load where `process` is undefined (browsers).
import vm from 'node:vm'; import fs from 'node:fs';
const src = fs.readFileSync(new URL('../src/protocol.js', import.meta.url), 'utf8').replace(/export /g, '');
const ctx = vm.createContext({}); // no process, no require: like a browser
let ok = true, msg = '';
try { vm.runInContext(src + '\n;globalThis.__n = NETWORK_CONFIG;', ctx); } catch (e) { ok = false; msg = e.message; }
console.log(ok && ctx.__n.LOBBY_GRACE_MS === 15000 && ctx.__n.SCENE_READY_TIMEOUT_MS === 30000 ? 'PASS protocol.js loads without `process` and uses defaults' : 'FAIL ' + msg);
process.exit(ok ? 0 : 1);
