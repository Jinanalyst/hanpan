// Touch controls for phones and tablets: a floating move stick on the left, drag anywhere on the right to look,
// and buttons for everything the keyboard does. Keys are sent as the same key events the keyboard sends,
// so throwing, kneeling, leaning and switching guns all run through one code path.

export const isTouch = () => /[?&]touch=1/.test(location.search) ||
  (!/[?&]touch=0/.test(location.search) && (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches));

const key = (type, code) => dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
const tap = code => { key('keydown', code); key('keyup', code); };

// id, label, what it does, where (class)
const BUTTONS = [
  ['fire', 'FIRE', 'fire'], ['fire2', 'FIRE', 'fire'],
  ['ads', 'AIM', 'ads'], ['jump', 'JUMP', 'Space'],
  ['kneel', 'KNEEL', 'KeyC'], ['prone', 'PRONE', 'KeyX'],
  ['reload', 'RELOAD', 'KeyR'], ['nade', 'BOMB', 'hold:KeyG'],
  ['swap', 'GUN', 'swap'], ['lean', 'LEAN', 'KeyF'],
  ['pause', '❚❚', 'pause'], ['board', 'SCORE', 'hold:Tab'],
  ['chat', 'CHAT', 'Enter'], ['mic', 'MIC', 'hold:KeyV'], ['team', 'TEAM', 'KeyT'],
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
    b.type = 'button'; b.className = 'tb ' + id; b.textContent = label; b.dataset.act = act; b.tabIndex = -1;
    b.setAttribute('aria-label', label);
    root.append(b); btn[id] = b;
  }
  document.body.append(root);

  const R = 56;   // stick radius in px
  const state = { f: 0, s: 0, sprint: false };
  let moveId = null, ox = 0, oy = 0;
  const looks = new Map();   // touch id -> last x, y (look drags, including drags that start on FIRE)
  const held = new Map();    // touch id -> button

  function press(b, id) {
    const act = b.dataset.act;
    b.classList.add('on'); held.set(id, b);
    if (act === 'fire') hooks.fire(true);
    else if (act === 'ads') hooks.ads();
    else if (act === 'swap') hooks.swap();
    else if (act === 'pause') hooks.pause();
    else if (act.startsWith('hold:')) key('keydown', act.slice(5));
    else tap(act);
  }
  function release(id) {
    const b = held.get(id); if (!b) return;
    held.delete(id); b.classList.remove('on');
    const act = b.dataset.act;
    if (act === 'fire' && ![...held.values()].some(o => o.dataset.act === 'fire')) hooks.fire(false);
    if (act.startsWith('hold:')) key('keyup', act.slice(5));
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
    paint({ alive, aiming, ads, stance, nearWall, onWall, voice, wait }) {
      root.classList.toggle('dead', !alive);
      btn.ads.classList.toggle('lit', ads || aiming);
      btn.ads.textContent = aiming ? 'CANCEL' : 'AIM';
      btn.kneel.classList.toggle('lit', stance === 1);
      btn.prone.classList.toggle('lit', stance === 2);
      btn.lean.hidden = !(nearWall || onWall);
      btn.lean.textContent = onWall ? 'STEP OFF' : 'LEAN';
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
