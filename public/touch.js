// Touch controls for phones and tablets: a floating move stick on the left, drag anywhere on the right to look,
// and buttons for everything the keyboard does. Keys are sent as the same key events the keyboard sends,
// so throwing, kneeling, leaning and switching guns all run through one code path.

export const isTouch = () => /[?&]touch=1/.test(location.search) ||
  (!/[?&]touch=0/.test(location.search) && (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches));

const key = (type, code) => dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
const tap = code => { key('keydown', code); key('keyup', code); };

// Line icons, drawn with the text colour.
const svg = d => `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  fire: svg('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
  ads: svg('<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>'),
  cancel: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  jump: svg('<path d="M6 14l6-6 6 6"/><path d="M6 19l6-6 6 6" opacity=".5"/>'),
  crouch: svg('<path d="M6 6l6 6 6-6"/><path d="M5 18h14"/>'),
  reload: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
  nade: svg('<circle cx="12" cy="14" r="6.5"/><path d="M10 7.5V5h4v2.5M14 5l3-2"/>'),
  pause: svg('<path d="M9 5v14M15 5v14"/>'),
  board: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  chat: svg('<path d="M4 5h16v11H9l-5 4z"/>'),
  mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  team: svg('<path d="M4 8h14l-3-3M20 16H6l3 3"/>'),
};
// id, label (for screen readers), what it does
const BUTTONS = [
  ['fire', 'Fire', 'fire'], ['ads', 'Aim', 'ads'], ['jump', 'Jump', 'Space'],
  ['crouch', 'Kneel (hold: lie down)', 'crouch'], ['reload', 'Reload', 'KeyR'], ['nade', 'Bomb (hold to aim)', 'hold:KeyG'],
  ['pause', 'Pause', 'pause'], ['board', 'Score', 'hold:Tab'], ['chat', 'Team chat', 'Enter'],
  ['mic', 'Talk', 'hold:KeyV'], ['team', 'Change team', 'KeyT'],
];

/* hooks: look(dx, dy) in screen pixels, fire(down), ads(), swap(), pause() */
export function createTouch(hooks) {
  const root = document.createElement('div');
  root.id = 'touch'; root.hidden = true;
  const stick = document.createElement('div'); stick.className = 'stick';
  const knob = document.createElement('i'); stick.append(knob);
  const sprintTag = document.createElement('span'); sprintTag.className = 'sprintTag'; sprintTag.textContent = 'SPRINT';
  stick.append(sprintTag);
  root.append(stick);
  const btn = {};
  for (const [id, label, act] of BUTTONS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tb ' + id; b.innerHTML = ICON[id]; b.dataset.act = act; b.tabIndex = -1;
    b.setAttribute('aria-label', label);
    root.append(b); btn[id] = b;
  }
  document.body.append(root);

  const weaponBox = document.getElementById('ammobox');   // tap the gun name to switch guns
  const R = 56;   // stick radius in px
  const state = { f: 0, s: 0, sprint: false };
  let moveId = null, ox = 0, oy = 0;
  const looks = new Map();   // touch id -> last x, y (look drags, including drags that start on FIRE)
  const held = new Map();    // touch id -> button
  let crouchTimer = 0;
  const inBox = (el, x, y) => { const r = el.getBoundingClientRect(); return r.width && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8; };

  function press(b, id) {
    const act = b.dataset.act;
    b.classList.add('on'); held.set(id, b);
    if (act === 'fire') hooks.fire(true);
    else if (act === 'ads') hooks.ads();
    else if (act === 'swap') hooks.swap();
    else if (act === 'pause') hooks.pause();
    else if (act === 'crouch') crouchTimer = setTimeout(() => { crouchTimer = 0; tap('KeyX'); }, 420);   // hold: lie down
    else if (act.startsWith('hold:')) key('keydown', act.slice(5));
    else tap(act);
  }
  function release(id) {
    const b = held.get(id); if (!b) return;
    held.delete(id); b.classList.remove('on');
    const act = b.dataset.act;
    if (act === 'fire' && ![...held.values()].some(o => o.dataset.act === 'fire')) hooks.fire(false);
    if (act.startsWith('hold:')) key('keyup', act.slice(5));
    if (act === 'crouch' && crouchTimer) { clearTimeout(crouchTimer); crouchTimer = 0; tap('KeyC'); }
  }
  function setStick(dx, dy) {
    const d = Math.hypot(dx, dy), k = d > R ? R / d : 1;
    knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    state.f = -dy * k / R; state.s = dx * k / R;
    // pushing well past the rim while going forward sprints
    state.sprint = d > R * 1.35 && -dy > Math.abs(dx) * 1.2;
    stick.classList.toggle('sprint', state.sprint);
  }
  function endStick() {
    moveId = null; state.f = state.s = 0; state.sprint = false;
    stick.classList.remove('live', 'sprint'); stick.style.left = stick.style.top = '';
    knob.style.transform = '';
  }

  root.addEventListener('touchstart', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      const b = t.target.closest?.('.tb');
      if (!b && inBox(weaponBox, t.clientX, t.clientY)) { hooks.swap(); weaponBox.classList.add('tapped'); setTimeout(() => weaponBox.classList.remove('tapped'), 150); continue; }
      if (b && !b.hidden) {
        press(b, t.identifier);
        if (b.dataset.act === 'fire') looks.set(t.identifier, [t.clientX, t.clientY]);   // drag the fire button to aim while shooting
      } else if (t.clientX < innerWidth * 0.42 && moveId === null) {
        moveId = t.identifier; ox = t.clientX; oy = t.clientY;
        stick.style.left = ox + 'px'; stick.style.top = oy + 'px'; stick.classList.add('live');
        setStick(0, 0);
      } else looks.set(t.identifier, [t.clientX, t.clientY]);
    }
  }, { passive: false });
  root.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === moveId) setStick(t.clientX - ox, t.clientY - oy);
      const l = looks.get(t.identifier);
      if (l) { hooks.look(t.clientX - l[0], t.clientY - l[1]); l[0] = t.clientX; l[1] = t.clientY; }
    }
  }, { passive: false });
  const end = e => {
    for (const t of e.changedTouches) {
      if (t.identifier === moveId) endStick();
      looks.delete(t.identifier); release(t.identifier);
    }
  };
  root.addEventListener('touchend', end);
  root.addEventListener('touchcancel', end);

  function reset() {
    endStick(); looks.clear();
    for (const id of [...held.keys()]) release(id);
  }

  return {
    state,
    show(on) { if (root.hidden === !on) return; root.hidden = !on; if (!on) reset(); },
    // what the buttons should show this frame
    paint({ alive, aiming, ads, stance, voice, wait }) {
      root.classList.toggle('dead', !alive);
      btn.ads.classList.toggle('lit', ads || aiming);
      const want = aiming ? 'cancel' : 'ads';
      if (btn.ads.dataset.icon !== want) { btn.ads.dataset.icon = want; btn.ads.innerHTML = ICON[want]; }
      btn.crouch.classList.toggle('lit', stance > 0);
      btn.crouch.classList.toggle('low', stance === 2);
      btn.mic.hidden = !voice;
      btn.team.hidden = !wait;
    },
    reset,
  };
}

// Best effort: go full screen and turn sideways. iPhone Safari allows neither, so this simply does nothing there.
export function goFullscreen() {
  const el = document.documentElement;
  if (document.fullscreenElement || !el.requestFullscreen) return;
  el.requestFullscreen({ navigationUI: 'hide' }).then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
}
