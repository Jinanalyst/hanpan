// The open-world connection (/velos/ws) and the story progress kept in this browser.
// Online, the server's copy of the progress wins; missions finished offline are sent along and kept when the
// story allows them (see server/velos.js). Offline, the city still works: missions run in this browser only.
import { accessToken, maybeSignedIn } from '../auth.js';

const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };

// A random secret that names this browser to the server (the server stores only its hash).
export function playerKey() {
  let k = get('velos-key');
  if (!k || !/^[A-Za-z0-9_-]{16,64}$/.test(k)) {
    const a = new Uint8Array(24); crypto.getRandomValues(a);
    k = [...a].map(b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63]).join('');
    set('velos-key', k);
  }
  return k;
}
export function loadProgress() {
  try { const p = JSON.parse(get('velos-progress')); return { done: p && typeof p.done === 'object' && p.done ? p.done : {} }; } catch { return { done: {} }; }
}
export const saveProgress = p => set('velos-progress', JSON.stringify({ done: p.done }));
export function loadSpot() { try { const s = JSON.parse(get('velos-spot')); return s && Number.isFinite(s.x) && Number.isFinite(s.z) && Number.isFinite(s.y) ? s : null; } catch { return null; } }
export const saveSpot = s => set('velos-spot', JSON.stringify({ x: Math.round(s.x * 10) / 10, y: Math.round(s.y * 10) / 10, z: Math.round(s.z * 10) / 10 }));

export function createNet({ name, gear, done, onMsg, onState }) {
  let ws = null, live = false, tries = 0, closed = false;
  const state = s => { live = s === 'online'; onState(s); };
  async function open() {
    if (closed) return;
    state('connecting');
    const token = maybeSignedIn() ? await accessToken().catch(() => null) : null;
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/velos/ws');
    ws.onopen = () => { tries = 0; ws.send(JSON.stringify({ t: 'hello', key: playerKey(), name, gear, token, done: Object.keys(done()) })); };
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'welcome') state('online');
      if (m.t === 'deny') { closed = m.why === 'elsewhere'; state(m.why === 'elsewhere' ? 'elsewhere' : 'offline'); }
      onMsg(m);
    };
    ws.onclose = () => {
      const was = live;
      state(closed ? 'elsewhere' : 'offline');
      if (closed) return;
      if (was) onMsg({ t: 'lost' });
      setTimeout(open, Math.min(30000, 1500 * 2 ** tries++));
    };
  }
  open();
  return {
    send(m) { if (live && ws.readyState === 1) ws.send(JSON.stringify(m)); },
    get live() { return live; },
  };
}
