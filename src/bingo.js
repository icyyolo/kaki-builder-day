// Kaki Room Bingo: 3×3 card deterministically generated from room data; handshakes fill squares; +5 pts per line.
// main.js hooks: import { mountBingo }, a "Bingo" tab button, and mountBingo(app, state, toast) after mountTwins().
import { supabase } from './supabase.js';
import { SKILLS } from './tags.js';
import { INTENTS, intentLabel } from './intents.js';
import './bingo.css';

const b = {
  app: null,
  state: null,
  toast: () => {},
  userId: null,
  started: false,
  loading: false,
  reloadQueued: false,
  loaded: false,
  initialized: false,
  knownLines: new Set(),
  profiles: [],
  twins: [],
  anti: null,
  met: [],
  pitches: [],
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const STOP = new Set('the and for with that this from into your our app tool using build building based made make platform about thing'.split(' '));
const words = (s) => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((w) => !STOP.has(w)) || []);
const me = () => b.state?.user?.id;
const myProfile = () => ({ ...(b.profiles.find((x) => x.id === me()) || {}), ...(b.state?.profile || {}) });

const INTENT_PAIRS = [
  ['hiring', 'job'],
  ['job', 'hiring'],
  ['beta-users', 'feedback'],
  ['feedback', 'beta-users'],
  ['cofounder', 'cofounder'],
  ['teammate', 'teammate'],
  ['friends', 'friends'],
];

const LINES = [
  { id: 'r1', label: 'Row 1', cells: [0, 1, 2] },
  { id: 'r2', label: 'Row 2', cells: [3, 4, 5] },
  { id: 'r3', label: 'Row 3', cells: [6, 7, 8] },
  { id: 'c1', label: 'Col 1', cells: [0, 3, 6] },
  { id: 'c2', label: 'Col 2', cells: [1, 4, 7] },
  { id: 'c3', label: 'Col 3', cells: [2, 5, 8] },
  { id: 'd1', label: 'Diagonal ↘', cells: [0, 4, 8] },
  { id: 'd2', label: 'Diagonal ↙', cells: [2, 4, 6] },
];

// ---------- Deterministic hash & PRNG ----------
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, rng) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------- Mount & Realtime ----------
export function mountBingo(app, state, toast) {
  if (!state?.user || !state.profile) return;
  b.app = app;
  b.state = state;
  b.toast = toast || b.toast;
  if (b.userId !== state.user.id) {
    b.userId = state.user.id;
    b.loaded = false;
    b.initialized = false;
    b.knownLines = new Set();
  }
  start();
  paint();
}

function start() {
  if (b.started) return;
  b.started = true;
  load();
  supabase
    .channel('bingo')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'handshakes' }, (payload) => {
      const row = payload.new?.a ? payload.new : payload.old;
      if (row && row.a !== me() && row.b !== me()) return;
      load();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pitches' }, (payload) => {
      const row = payload.new?.a ? payload.new : payload.old;
      if (row && row.a !== me() && row.b !== me()) return;
      load();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => {
      load();
    })
    .subscribe();
}

// ---------- Data ----------
function hasMatchedIntent(mine, theirs) {
  const mx = new Set(mine?.looking_for || []);
  const ty = new Set(theirs?.looking_for || []);
  return INTENT_PAIRS.some(([x, y]) => mx.has(x) && ty.has(y));
}

function overlapTwins() {
  const mine = myProfile();
  const myTokens = new Set([...(mine.skills || []).map((s) => 's:' + s), ...[...words(mine.building)].map((w) => 'w:' + w)]);
  return b.profiles
    .filter((p) => p.id !== me())
    .map((p) => {
      const theirs = new Set([...(p.skills || []).map((s) => 's:' + s), ...[...words(p.building)].map((w) => 'w:' + w)]);
      const shared = [...theirs].filter((x) => myTokens.has(x)).length;
      const projSim = myTokens.size && theirs.size ? shared / Math.sqrt(myTokens.size * theirs.size) : 0;
      const intentBonus = hasMatchedIntent(mine, p) ? 0.2 : 0;
      return { ...p, similarity: 0.8 * projSim + intentBonus };
    })
    .sort((x, y) => y.similarity - x.similarity);
}

async function load() {
  if (!me()) return;
  if (b.loading) {
    b.reloadQueued = true;
    return;
  }
  b.loading = true;
  try {
    const id = me();
    const [profiles, twins, anti, met, pitches] = await Promise.all([
      supabase.from('profiles').select('id, name, table_no, building, skills, looking_for'),
      supabase.rpc('match_twins', { me: id, k: 3 }),
      supabase.rpc('match_anti_twin', { me: id }),
      supabase.from('handshakes').select('a, b, bonus, created_at').or(`a.eq.${id},b.eq.${id}`).order('created_at', { ascending: false }),
      supabase.from('pitches').select('*').or(`a.eq.${id},b.eq.${id}`).order('created_at', { ascending: false }),
    ]);
    b.profiles = profiles.data || [];
    b.twins = twins.error ? overlapTwins().slice(0, 3) : twins.data || [];
    b.anti = anti.data?.find((x) => !b.twins.some((y) => y.id === x.id)) || null;
    b.met = met.data || [];
    b.pitches = pitches.data || [];
    b.loaded = true;
    checkNewLines();
  } finally {
    b.loading = false;
    if (b.reloadQueued) {
      b.reloadQueued = false;
      load();
    }
  }
  paint();
}

// ---------- Card generation & matching ----------
function buildCard(userId, profiles, mine) {
  const others = profiles.filter((p) => p.id !== userId);
  const validIntents = new Set(INTENTS.map(([k]) => k));
  const myTable = String(mine?.table_no || '').trim();

  const roomSkills = [...new Set(others.flatMap((p) => p.skills || []).filter(Boolean))].sort();
  const roomIntents = [...new Set(others.flatMap((p) => p.looking_for || []).filter((k) => validIntents.has(k)))].sort();
  const roomTables = [...new Set(others.map((p) => String(p.table_no || '').trim()).filter(Boolean))]
    .sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));

  const seedStr = [userId || '', roomSkills.join(','), roomIntents.join(','), roomTables.join(',')].join('|');
  const rng = mulberry32(hashStr(seedStr));

  const skillSq = (s) => ({ id: `skill:${s}`, badge: 'Skill', label: `Knows ${s}`, hint: `Meet a ${s} builder`, kind: 'skill', value: s });
  const intentSq = (k) => ({ id: `intent:${k}`, badge: 'Intent', label: `Seeking ${intentLabel(k)}`, hint: `Wants ${intentLabel(k).toLowerCase()}`, kind: 'intent', value: k });
  const tableSq = (tno) => ({ id: `table:${tno}`, badge: 'Table', label: `Table ${tno}`, hint: `Meet someone at T${tno}`, kind: 'table', value: tno });

  const roomSkillPool = shuffled(roomSkills, rng).map(skillSq);
  const roomIntentPool = shuffled(roomIntents, rng).map(intentSq);
  const otherTables = roomTables.filter((tno) => tno !== myTable);
  const orderedTables = otherTables.length ? otherTables : roomTables;
  const roomTablePool = shuffled(orderedTables, rng).map(tableSq);

  const specials = [
    { id: 'special:twin', badge: 'Twin +3', label: 'Project twin', hint: 'Scan a twin QR', kind: 'twin', value: 'twin' },
    { id: 'special:anti', badge: 'Opposite +5', label: 'Your opposite', hint: 'Scan anti-twin QR', kind: 'anti', value: 'anti' },
    { id: 'special:pitch', badge: 'Pitch', label: 'Mashup pitch', hint: 'Unlock a mashup', kind: 'pitch', value: 'pitch' },
    { id: 'special:diff_table', badge: 'Roam', label: 'Other table', hint: 'Meet outside your table', kind: 'diff_table', value: 'diff_table' },
    { id: 'special:any', badge: 'Say hi', label: 'Any builder', hint: 'Any QR handshake', kind: 'any', value: 'any' },
  ];
  if ((mine?.skills || []).length > 0) {
    specials.push({ id: 'special:shared_skill', badge: 'Overlap', label: 'Shared skill', hint: 'Shares a skill with you', kind: 'shared_skill', value: 'shared_skill' });
  }
  const specialPool = shuffled(specials, rng);

  const fallbackSkills = shuffled(SKILLS.filter((s) => !roomSkills.includes(s)), rng).map(skillSq);
  const fallbackIntents = shuffled(INTENTS.map(([k]) => k).filter((k) => !roomIntents.includes(k)), rng).map(intentSq);

  const picked = [];
  const seenIds = new Set();
  const addFrom = (pool, max) => {
    let added = 0;
    for (const item of pool) {
      if (picked.length >= 9 || added >= max) break;
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      picked.push(item);
      added++;
    }
  };

  addFrom(roomSkillPool, 3);
  addFrom(roomIntentPool, 2);
  addFrom(roomTablePool, 2);
  addFrom(specialPool, 3);

  // Fill remaining slots from remaining room data first, then general fallback pools for small rooms.
  addFrom(roomSkillPool, 9);
  addFrom(roomIntentPool, 9);
  addFrom(roomTablePool, 9);
  addFrom(specialPool, 9);
  addFrom(fallbackSkills, 9);
  addFrom(fallbackIntents, 9);

  return shuffled(picked.slice(0, 9), rng);
}

function matchesSquare(sq, entry, mine) {
  const p = entry.profile;
  switch (sq.kind) {
    case 'skill':
      return (p?.skills || []).includes(sq.value);
    case 'intent':
      return (p?.looking_for || []).includes(sq.value);
    case 'table':
      return Boolean(p?.table_no) && String(p.table_no).trim() === sq.value;
    case 'twin':
      return entry.isTwin;
    case 'anti':
      return entry.isAnti;
    case 'pitch':
      return Boolean(entry.pitch);
    case 'diff_table': {
      const theirTable = String(p?.table_no || '').trim();
      const myTable = String(mine?.table_no || '').trim();
      return Boolean(theirTable) && (!myTable || theirTable !== myTable);
    }
    case 'shared_skill': {
      const mineSkills = mine?.skills || [];
      return (p?.skills || []).some((s) => mineSkills.includes(s));
    }
    case 'any':
      return true;
    default:
      return false;
  }
}

function evaluateBoard() {
  const id = me();
  const mine = myProfile();
  const squares = buildCard(id, b.profiles, mine);
  const byId = new Map(b.profiles.map((p) => [p.id, p]));
  const twinIds = new Set(b.twins.map((t) => t.id));

  // Chronological order so earlier matches anchor squares consistently.
  const entries = b.met
    .slice()
    .reverse()
    .map((h) => {
      const otherId = h.a === id ? h.b : h.a;
      const profile = byId.get(otherId) || null;
      const pitch = b.pitches.find((x) => (x.a === h.a && x.b === h.b) || (x.a === h.b && x.b === h.a)) || null;
      return {
        otherId,
        handshake: h,
        profile,
        pitch,
        isTwin: twinIds.has(otherId) || h.bonus === 3,
        isAnti: b.anti?.id === otherId || h.bonus === 5,
      };
    });

  const shownIds = new Set();
  const cells = squares.map((sq) => {
    const candidates = entries.filter((e) => matchesSquare(sq, e, mine));
    const chosen = candidates.find((e) => !shownIds.has(e.otherId)) || candidates[0] || null;
    if (chosen) shownIds.add(chosen.otherId);
    const matchedName = chosen ? chosen.profile?.name || chosen.pitch?.name || 'A builder' : '';
    return {
      ...sq,
      filled: Boolean(chosen),
      matchedName,
    };
  });

  const completedLines = LINES.filter((line) => line.cells.every((idx) => cells[idx]?.filled));
  const winCells = new Set(completedLines.flatMap((l) => l.cells));
  return { cells, completedLines, winCells };
}

function checkNewLines() {
  if (!b.loaded) return;
  const { completedLines } = evaluateBoard();
  const ids = completedLines.map((l) => l.id);
  if (!b.initialized) {
    b.knownLines = new Set(ids);
    b.initialized = true;
    return;
  }
  const fresh = completedLines.filter((l) => !b.knownLines.has(l.id));
  b.knownLines = new Set(ids);
  if (fresh.length) {
    const bonus = completedLines.length * 5;
    b.toast(`Bingo! ${fresh.map((l) => l.label).join(' + ')} (+${fresh.length * 5} pts · ${plural(completedLines.length, 'line')}, +${bonus} total)`);
  }
}

// ---------- View ----------
function paint() {
  const { app, state } = b;
  if (!app || state.view !== 'feed' || state.tab !== 'bingo') return;
  const list = app.querySelector('#list');
  if (!list) return;
  app.querySelector('#stuck')?.setAttribute('hidden', '');
  if (!b.loaded) {
    load();
    list.innerHTML = '<div class="empty">Building your room bingo card…</div>';
    return;
  }

  const { cells, completedLines, winCells } = evaluateBoard();
  const filledCount = cells.filter((c) => c.filled).length;
  const lineCount = completedLines.length;
  const bingoPts = lineCount * 5;
  const handshakePts = b.met.reduce((n, h) => n + (h.bonus ?? 1), 0);
  const totalPts = handshakePts + bingoPts;

  list.innerHTML = `
    <div class="card bingo-summary">
      <div class="meta">
        <span>Room Bingo · <b>${filledCount}/9</b> squares</span>
        <span class="status ${lineCount ? 'solved' : 'open'}">${lineCount ? `${plural(lineCount, 'line')} · +${bingoPts} pts` : '0 lines · +5 / line'}</span>
      </div>
      <div class="bingo-stats">
        <div><b>${handshakePts}</b><span>Handshake pts</span></div>
        <div><b>+${bingoPts}</b><span>Bingo (${plural(lineCount, 'line')})</span></div>
        <div><b>${totalPts}</b><span>Total pts</span></div>
      </div>
      <div class="bingo-sub">Handshakes from QR scans automatically mark matching squares. Any 3 in a row is +5 pts.</div>
    </div>

    <div class="bingo-grid" role="grid" aria-label="Room Bingo 3 by 3 card">
      ${cells
        .map(
          (sq, i) => `
        <div class="bingo-cell ${sq.filled ? 'filled' : ''} ${winCells.has(i) ? 'win' : ''}" role="gridcell" data-idx="${i}">
          <span class="bingo-badge">${esc(sq.badge)}</span>
          <div class="bingo-label">${esc(sq.label)}</div>
          ${sq.filled ? `<div class="bingo-who">✓ ${esc(sq.matchedName)}</div>` : `<div class="bingo-hint">${esc(sq.hint)}</div>`}
        </div>`
        )
        .join('')}
    </div>

    ${
      lineCount
        ? `<div class="card bingo-lines">
            <div class="meta"><span>Completed lines</span><span class="status solved">+${bingoPts} pts</span></div>
            <div class="bingo-lines-list">
              ${completedLines.map((l) => `<span class="bingo-line-pill">${esc(l.label)} · +5</span>`).join('')}
            </div>
          </div>`
        : ''
    }

    <div class="card bingo-cta">
      <div class="hint" style="margin-top:0">${
        b.met.length
          ? `Met <b>${esc(plural(b.met.length, 'builder'))}</b> tonight. Scan more QRs in Twins to complete lines.`
          : 'No handshakes yet. Show your QR or scan a builder in Twins to start filling squares.'
      }</div>
      <button class="btn act ghost" type="button" id="bingoToTwins">Open Twins &amp; My QR</button>
    </div>
  `;

  list.querySelector('#bingoToTwins')?.addEventListener('click', () => {
    app.querySelector('[data-tab="twins"]')?.click();
  });
}
