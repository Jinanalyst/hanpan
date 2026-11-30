// Velos City missions: the rules for a mission file (missions/*.json) and for story progress.
// The server checks every file with cleanMission() when it loads them; the client and the tests use the same code.
// See docs/missions.md for how to write one.

export const OBJECTIVES = ['eliminate', 'goto', 'defend', 'acquire'];
export const MAX_PARTY = 4;
export const ENEMY_WEAPONS = ['rifle', 'smg', 'shotgun', 'sniper', 'dmr', 'lmg', 'battle', 'bullpup', 'pistol', 'revolver', 'mpistol'];
const ID = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const POS = 1200;

// Checks one mission. -> { mission } with defaults filled in, or { errors: [...] }
export function cleanMission(m, file = '') {
  const errors = [], E = s => errors.push(s);
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { errors: ['the file must hold one JSON object'] };
  if (!ID.test(m.id || '')) E('id: lower-case letters, digits, _ or -, 2 to 48 long');
  if (file && m.id && file.replace(/\.json$/i, '') !== m.id) E(`id "${m.id}" must match the file name (${file})`);
  if (!str(m.title, 60)) E('title: text up to 60 characters');
  if (!str(m.briefing, 1200)) E('briefing: text up to 1200 characters');
  const point = (p, where, roofOk = true) => {
    if (!p || typeof p !== 'object') { E(where + ': needs { "x": .., "z": .. }'); return null; }
    if (!num(p.x, -POS, POS) || !num(p.z, -POS, POS)) { E(where + ': x and z must be numbers from -1200 to 1200'); return null; }
    if (p.y !== undefined && !num(p.y, -10, 400)) E(where + ': y must be a number from -10 to 400');
    if (p.roof !== undefined && (typeof p.roof !== 'boolean' || !roofOk)) E(where + ': roof must be true or false');
    return { x: p.x, z: p.z, ...(p.y !== undefined ? { y: p.y } : {}), ...(p.roof ? { roof: true } : {}) };
  };
  const start = point(m.start, 'start', false);
  if (start) start.radius = num(m.start.radius, 1.5, 12) ? m.start.radius : 3;
  const players = { min: 1, max: MAX_PARTY };
  if (m.players !== undefined) {
    if (!m.players || !num(m.players.min ?? 1, 1, MAX_PARTY) || !num(m.players.max ?? MAX_PARTY, 1, MAX_PARTY) || (m.players.min ?? 1) > (m.players.max ?? MAX_PARTY)) E(`players: { "min": 1..${MAX_PARTY}, "max": min..${MAX_PARTY} }`);
    else { players.min = Math.floor(m.players.min ?? 1); players.max = Math.floor(m.players.max ?? MAX_PARTY); }
  }
  // enemies
  const groups = new Set(), enemies = [];
  if (m.enemies !== undefined && !Array.isArray(m.enemies)) E('enemies: a list');
  (Array.isArray(m.enemies) ? m.enemies : []).forEach((e, i) => {
    const w = `enemies[${i}]`;
    if (!e || typeof e !== 'object') return E(w + ': an object');
    if (!ID.test(e.group || '')) E(w + '.group: a name like "dock_guards"');
    const at = point(e.spawn, w + '.spawn');
    const count = e.count ?? 1, spread = e.spread ?? 4, hp = e.hp ?? 100, accuracy = e.accuracy ?? 0.35, trigger = e.trigger ?? 0, delay = e.delay ?? 0;
    if (!Number.isInteger(count) || count < 1 || count > 24) E(w + '.count: a whole number from 1 to 24');
    if (!num(spread, 0, 40)) E(w + '.spread: metres from 0 to 40');
    if (!num(hp, 1, 2000)) E(w + '.hp: from 1 to 2000');
    if (!num(accuracy, 0, 1)) E(w + '.accuracy: from 0 to 1');
    if (!Number.isInteger(trigger) || trigger < 0) E(w + '.trigger: the objective number (0 = first) when they appear');
    if (!num(delay, 0, 600)) E(w + '.delay: seconds from 0 to 600');
    if (e.weapon !== undefined && !ENEMY_WEAPONS.includes(e.weapon)) E(w + '.weapon: one of ' + ENEMY_WEAPONS.join(', '));
    if (e.behavior !== undefined && !['guard', 'patrol', 'assault'].includes(e.behavior)) E(w + '.behavior: guard, patrol or assault');
    if (e.boss !== undefined && typeof e.boss !== 'boolean') E(w + '.boss: true or false');
    if (e.name !== undefined && !str(e.name, 30)) E(w + '.name: text up to 30 characters');
    groups.add(e.group);
    if (at) enemies.push({ group: e.group, spawn: at, count, spread, hp, accuracy, trigger, delay, weapon: e.weapon || 'rifle', behavior: e.behavior || (trigger > 0 && delay > 0 ? 'assault' : 'guard'), boss: !!e.boss, ...(e.name ? { name: e.name.trim() } : {}) });
  });
  // objectives
  const objectives = [];
  if (!Array.isArray(m.objectives) || !m.objectives.length || m.objectives.length > 20) E('objectives: a list of 1 to 20');
  (Array.isArray(m.objectives) ? m.objectives : []).forEach((o, i) => {
    const w = `objectives[${i}]`;
    if (!o || !OBJECTIVES.includes(o.type)) return E(w + '.type: one of ' + OBJECTIVES.join(', '));
    if (!str(o.text, 120)) E(w + '.text: what the player sees, up to 120 characters');
    const ob = { type: o.type, text: (o.text || '').trim() };
    if (o.type === 'goto') {
      ob.target = point(o.target, w + '.target');
      ob.radius = num(o.radius ?? 6, 1, 60) ? o.radius ?? 6 : (E(w + '.radius: 1 to 60 metres'), 6);
      ob.all = o.all === true;
    } else if (o.type === 'eliminate') {
      const g = o.group === undefined ? [] : Array.isArray(o.group) ? o.group : [o.group];
      for (const x of g) if (!groups.has(x)) E(`${w}.group: no enemies[] group called "${x}"`);
      ob.groups = g;   // empty: every enemy out at that moment
      if (o.count !== undefined && (!Number.isInteger(o.count) || o.count < 1)) E(w + '.count: a whole number');
      if (o.count !== undefined) ob.count = o.count;
    } else if (o.type === 'defend') {
      ob.target = point(o.target, w + '.target');
      ob.radius = num(o.radius ?? 15, 3, 80) ? o.radius ?? 15 : (E(w + '.radius: 3 to 80 metres'), 15);
      ob.seconds = num(o.seconds, 5, 900) ? o.seconds : (E(w + '.seconds: how long to hold, 5 to 900'), 60);
      ob.grace = num(o.grace ?? 12, 0, 120) ? o.grace ?? 12 : 12;
    } else if (o.type === 'acquire') {
      const it = o.item;
      if (!it || !str(it.name, 40)) E(w + '.item: { "name": "...", "x": .., "z": .. }');
      const at = point(it, w + '.item');
      ob.item = at ? { ...at, name: (it.name || 'Package').trim() } : null;
    }
    objectives.push(ob);
  });
  for (const e of enemies) if (e.trigger >= objectives.length) E(`enemies group "${e.group}": trigger ${e.trigger} is past the last objective`);
  // reward and story
  const r = m.reward ?? {};
  if (typeof r !== 'object' || !num(r.money ?? 0, 0, 1e6) || !num(r.xp ?? 0, 0, 1e6)) E('reward: { "money": 0..1000000, "xp": 0..1000000 }');
  const reward = { money: Math.floor(r.money ?? 0), xp: Math.floor(r.xp ?? 0) };
  if (m.next !== undefined && m.next !== null && !ID.test(m.next)) E('next: the id of the mission that follows, or null');
  if (m.chapter !== undefined && !num(m.chapter, 0, 99)) E('chapter: 0 to 99');
  if (m.timeLimit !== undefined && !num(m.timeLimit, 30, 3600)) E('timeLimit: seconds from 30 to 3600');
  if (m.story !== undefined && typeof m.story !== 'boolean') E('story: true or false');
  if (errors.length) return { errors };
  return {
    mission: {
      id: m.id, title: m.title.trim(), briefing: m.briefing.trim(), chapter: m.chapter ?? 0, story: m.story !== false,
      start, players, objectives, enemies, reward, next: m.next || null, ...(m.timeLimit ? { timeLimit: m.timeLimit } : {}),
    },
  };
}

// Checks the links between missions. -> list of problems (warnings: the missions still load)
export function checkLinks(list) {
  const ids = new Set(list.map(m => m.id)), out = [];
  for (const m of list) if (m.next && !ids.has(m.next)) out.push(`${m.id}: next "${m.next}" is not a loaded mission`);
  return out;
}

// Missions that come right after another one. A mission nobody leads to is open from the start.
export function prerequisites(list) {
  const pre = new Map(list.map(m => [m.id, []]));
  for (const m of list) if (m.next && pre.has(m.next)) pre.get(m.next).push(m.id);
  return pre;
}
// Can someone with these finished missions (Set or object of ids) take mission m?
export function available(m, done, pre) {
  const has = id => (done instanceof Set ? done.has(id) : !!done?.[id]);
  const need = pre.get(m.id) || [];
  return !need.length || need.some(has);
}
// Totals come from the finished missions, so a reward can never be counted twice.
export function totals(done, byId) {
  let money = 0, xp = 0;
  for (const id of Object.keys(done || {})) { const m = byId.get(id); if (m) { money += m.reward.money; xp += m.reward.xp; } }
  return { money, xp, level: 1 + Math.floor(Math.sqrt(xp / 120)) };
}
// The story mission to play next, for the HUD.
export function nextStory(list, done, pre) {
  return list.filter(m => m.story && !done[m.id] && available(m, done, pre)).sort((a, b) => a.chapter - b.chapter)[0] || null;
}
