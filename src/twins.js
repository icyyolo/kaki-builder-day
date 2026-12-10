// Kaki networking mode: "Find your project twin".
// Twins tab (pgvector match_twins + overlap fallback), My QR handshake, mashup pitches.
// main.js hooks: import { mountTwins }, a "Twins" tab button, and mountTwins(app, state, toast) at the end of renderFeed().
import QRCode from 'qrcode';
import { supabase } from './supabase.js';
import { intentChips } from './intents.js';
import './twins.css';

const t = {
  app: null,
  state: null,
  toast: () => {},
  started: false,
  loading: false,
  loaded: false,
  embedSig: null,
  intentSig: null,
  profiles: [],
  twins: [],
  anti: null,
  token: null,
  met: [],
  pitches: [],
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const STOP = new Set('the and for with that this from into your our app tool using build building based made make platform about thing'.split(' '));
const words = (s) => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((w) => !STOP.has(w)) || []);
const me = () => t.state?.user?.id;
const myProfile = () => ({ ...(t.profiles.find((x) => x.id === me()) || {}), ...(t.state?.profile || {}) });
const short = (s, n = 60) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

// Mirrors public.intents_match(x, y) in supabase/migrations/20261210140100_twin_intent_weight.sql.
const INTENT_PAIRS = [
  ['hiring', 'job', 'You’re hiring and they’re looking for a job', '“Saw you’re looking for a role — want to hear what we’re building?”'],
  ['job', 'hiring', 'They’re hiring and you’re looking for a job', '“Saw you’re hiring — what kind of builder are you looking for?”'],
  ['beta-users', 'feedback', 'You want beta users and they’re down to give feedback', '“Looking for feedback on a prototype — got 2 minutes to try it?”'],
  ['feedback', 'beta-users', 'They want beta users and you’re down to give feedback', '“Happy to test your build — want to swap a quick demo?”'],
  ['cofounder', 'cofounder', 'You’re both looking for a cofounder', '“Both looking for a cofounder — what are you hoping to build next?”'],
  ['teammate', 'teammate', 'You’re both looking for teammates', '“Both looking for teammates — what are you teaming up to build?”'],
  ['friends', 'friends', 'You’re both here to make friends', '“Same wavelength — just here to meet fellow builders. What’s your project?”'],
];

function matchedIntents(mine, theirs) {
  const mx = new Set(mine?.looking_for || []);
  const ty = new Set(theirs?.looking_for || []);
  return INTENT_PAIRS.filter(([a, b]) => mx.has(a) && ty.has(b));
}

export function mountTwins(app, state, toast) {
  if (!state?.user || !state.profile) return;
  t.app = app;
  t.state = state;
  t.toast = toast || t.toast;
  const sig = (state.profile.looking_for || []).slice().sort().join(',');
  if (t.intentSig !== null && sig !== t.intentSig) t.loaded = false;
  t.intentSig = sig;
  start();
  maybeEmbed();
  paint();
}

// ---------- One-time setup: handshake from ?meet=, Realtime ----------
function start() {
  if (t.started) return;
  t.started = true;
  handleMeetParam();
  supabase.rpc('my_meet_token').then(({ data }) => {
    t.token = data;
    paint();
  });
  supabase
    .channel('twins')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'handshakes' }, ({ new: h }) => {
      if (h.a !== me() && h.b !== me()) return;
      const other = h.a === me() ? h.b : h.a;
      const p = t.profiles.find((x) => x.id === other);
      if (p) t.toast(`You met ${p.name}. +${h.bonus ?? 1}`);
      load();
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'pitches' }, ({ new: p }) => {
      if (p.a !== me() && p.b !== me()) return;
      t.toast(`Mashup: ${p.name}. ${p.pitch}`);
      load();
    })
    .subscribe();
}

async function handleMeetParam() {
  const params = new URLSearchParams(location.search);
  const token = params.get('meet');
  if (!token) return;
  params.delete('meet');
  history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : '') + location.hash);
  if (!UUID.test(token)) return t.toast('That QR code is not a kaki code.');
  const { data, error } = await supabase.rpc('record_handshake', { token });
  if (error) return t.toast(/own code/.test(error.message) ? 'That is your own QR. Show it to someone else.' : 'Handshake failed: ' + error.message);
  const { other, other_name, already } = data?.[0] || {};
  if (!other) return;
  t.state.tab = 'twins';
  t.app.querySelector('[data-tab="twins"]')?.click();
  await load();
  const bonus = t.met.find((h) => h.a === other || h.b === other)?.bonus ?? 1;
  t.toast(already ? `You already met ${other_name || 'them'}.` : `Handshake with ${other_name || 'a builder'}! +${bonus}`);
  const res = await supabase.functions.invoke('twin-pitch', { body: { other } });
  if (res.data?.pitch) load();
}

// Re-embed after join or profile save (signature of what feeds the embedding changed).
async function maybeEmbed() {
  const p = t.state.profile;
  const sig = `${p.building}|${(p.skills || []).join(',')}`;
  if (sig === t.embedSig) return;
  t.embedSig = sig;
  const { data } = await supabase.functions.invoke('embed-profile', { body: {} });
  if (data?.ok) load();
}

// ---------- Data ----------
function overlapTwins() {
  const mine = myProfile();
  const myTokens = new Set([...(mine.skills || []).map((s) => 's:' + s), ...[...words(mine.building)].map((w) => 'w:' + w)]);
  return t.profiles
    .filter((p) => p.id !== me())
    .map((p) => {
      const theirs = new Set([...(p.skills || []).map((s) => 's:' + s), ...[...words(p.building)].map((w) => 'w:' + w)]);
      const shared = [...theirs].filter((x) => myTokens.has(x)).length;
      const projSim = myTokens.size && theirs.size ? shared / Math.sqrt(myTokens.size * theirs.size) : 0;
      const intentBonus = matchedIntents(mine, p).length ? 0.2 : 0;
      return { ...p, similarity: 0.8 * projSim + intentBonus };
    })
    .sort((x, y) => y.similarity - x.similarity);
}

async function load() {
  if (t.loading) return;
  t.loading = true;
  try {
    const id = me();
    const [profiles, twins, anti, met, pitches] = await Promise.all([
      supabase.from('profiles').select('id, name, table_no, building, skills, looking_for'),
      supabase.rpc('match_twins', { me: id, k: 3 }),
      supabase.rpc('match_anti_twin', { me: id }),
      supabase.from('handshakes').select('a, b, bonus, created_at').or(`a.eq.${id},b.eq.${id}`).order('created_at', { ascending: false }),
      supabase.from('pitches').select('*').or(`a.eq.${id},b.eq.${id}`).order('created_at', { ascending: false }),
    ]);
    t.profiles = profiles.data || [];
    const byId = new Map(t.profiles.map((p) => [p.id, p]));
    const withIntents = (p) =>
      p ? { ...p, looking_for: p.looking_for ?? byId.get(p.id)?.looking_for ?? t.state?.intents?.get(p.id) ?? [] } : null;
    // Server ranking decides the bonus, so show it as-is; local overlap only if the RPC fails.
    t.twins = (twins.error ? overlapTwins().slice(0, 3) : twins.data || []).map(withIntents);
    t.anti = withIntents(anti.data?.find((x) => !t.twins.some((y) => y.id === x.id)) || null);
    t.met = met.data || [];
    t.pitches = pitches.data || [];
    t.loaded = true;
  } finally {
    t.loading = false;
  }
  paint();
}

// ---------- View ----------
function whyAndOpener(p) {
  const mine = myProfile();
  const skills = (p.skills || []).filter((s) => (mine.skills || []).includes(s));
  const mw = words(mine.building);
  const shared = [...words(p.building)].filter((w) => mw.has(w));
  const intents = matchedIntents(mine, p);

  let projectWhy = '';
  if (skills.length && shared.length) projectWhy = `Both into ${skills.slice(0, 2).join(' + ')}, and both building around “${shared[0]}”.`;
  else if (skills.length) projectWhy = `You both know ${skills.slice(0, 2).join(' + ')}.`;
  else if (shared.length) projectWhy = `You are both building around “${shared[0]}”.`;

  const intentWhy = intents.length ? `${intents[0][2]}.` : '';
  const why = [intentWhy, projectWhy].filter(Boolean).join(' ') || 'Different stacks, so fresh eyes on each other’s demo.';

  let opener = '“What are you building? I’ll show you mine.”';
  if (intents.length) opener = intents[0][3];
  else if (skills.length) opener = `“I’m using ${skills[0]} too. What’s been the trickiest bit?”`;
  else if (shared.length) opener = `“I’m building something with ${shared[0]} too. Demo swap?”`;
  return { why, opener };
}

function twinCard(p) {
  const pct = Math.round(Math.max(0, Math.min(1, p.similarity || 0)) * 100);
  const { why, opener } = whyAndOpener(p);
  const metAlready = t.met.some((h) => h.a === p.id || h.b === p.id);
  const intents = intentChips(p.looking_for);
  return `<div class="card twin">
    <div class="meta"><span>Table ${esc(p.table_no)} · ${esc(p.name)}${metAlready ? ' · met' : ''}</span><span class="status open">${pct}% similar · +3</span></div>
    <div class="ask-text">${esc(short(p.building || 'Building something secret', 90))}</div>
    ${intents ? `<div class="tags intents"><span class="intent-label">Looking for</span>${intents}</div>` : ''}
    <div class="twin-why">${esc(why)}</div>
    <div class="twin-opener">Opener: ${esc(opener)}</div>
  </div>`;
}

function antiCard(p) {
  const metAlready = t.met.some((h) => h.a === p.id || h.b === p.id);
  const intents = intentChips(p.looking_for);
  return `<div class="card twin anti">
    <div class="meta"><span>Table ${esc(p.table_no)} · ${esc(p.name)}${metAlready ? ' · met' : ''}</span><span class="status anti-badge">Opposite · +5</span></div>
    <div class="ask-text">${esc(short(p.building || 'Building something secret', 90))}</div>
    ${intents ? `<div class="tags intents"><span class="intent-label">Looking for</span>${intents}</div>` : ''}
    <div class="twin-why">Least like you in the room. Best odds of learning something new.</div>
    <div class="twin-opener">Opener: “We have nothing in common. Want to fix that?”</div>
  </div>`;
}

function metList() {
  const rows = t.met.map((h) => {
    const other = h.a === me() ? h.b : h.a;
    const p = t.profiles.find((x) => x.id === other);
    const pitch = t.pitches.find((x) => x.a === h.a && x.b === h.b);
    return `<li><span>${esc(p?.name || 'A builder')}${p?.table_no ? ` · T${esc(p.table_no)}` : ''}</span><b>+${h.bonus ?? 1}</b>${
      pitch ? `<div class="twin-pitch"><b>${esc(pitch.name)}</b> ${esc(pitch.pitch)}</div>` : ''
    }</li>`;
  });
  return rows.length ? `<ul class="met-list">${rows.join('')}</ul>` : '<div class="hint">Nobody yet. Scan someone’s QR with your phone camera.</div>';
}

function paint() {
  const { app, state } = t;
  if (!app || state.view !== 'feed' || state.tab !== 'twins') return;
  const list = app.querySelector('#list');
  if (!list) return;
  app.querySelector('#stuck')?.setAttribute('hidden', '');
  if (!t.loaded) load();
  const points = t.met.reduce((n, h) => n + (h.bonus ?? 1), 0);
  list.innerHTML = `
    <div class="card my-qr">
      <canvas id="myQr"></canvas>
      <div>
        <h3 class="twin-h">My QR</h3>
        <div class="hint">Anyone scans this with their phone camera. You both score: +1, +3 for a twin, +5 for your opposite.</div>
      </div>
    </div>
    <h3 class="twin-h">Your project twins</h3>
    ${t.loaded ? (t.twins.length ? t.twins.map(twinCard).join('') : '<div class="empty">No other builders yet.</div>') : '<div class="empty">Finding your twins…</div>'}
    ${t.anti ? `<h3 class="twin-h">Your opposite</h3>${antiCard(t.anti)}` : ''}
    <div class="card">
      <div class="meta"><span class="met-count">Met: <b>${plural(t.met.length, 'builder')}</b></span><span class="status solved">${points} pts</span></div>
      ${metList()}
    </div>`;
  const qr = list.querySelector('#myQr');
  if (t.token) QRCode.toCanvas(qr, `${location.origin}/?meet=${t.token}`, { width: 220, margin: 1 });
}
