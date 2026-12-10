import './style.css';
import { supabase } from './supabase.js';
import { tagAsk, tagAskSync, SKILLS } from './tags.js';
import { mountTwins } from './twins.js';
import { mountBingo } from './bingo.js';
import { INTENTS, intentChips } from './intents.js';

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

const state = {
  user: null,
  profile: null,
  asks: [],
  tab: 'for-you',
  view: 'join',
  channel: null,
  contacts: null, // my own profile_contacts row
  intents: new Map(), // profile id -> looking_for
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = (t) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(t)) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
};
const mySkills = () => state.profile?.skills || [];
const matches = (a) => (a.tags || []).some((t) => mySkills().includes(t));
const generalOnly = (a) => (a.tags || []).length === 1 && a.tags[0] === 'General';

// Remember what each card looked like last render, so new cards slide in and status changes flash.
const seen = new Map();
let seenReady = false;
const anims = new Map(); // keep the class across back-to-back re-renders

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 5000);
}

// ---------- Join ----------
function renderJoin() {
  const p = state.profile || {};
  const picked = new Set(p.skills || []);
  const wants = new Set(p.looking_for || []);
  const c = state.contacts || {};
  app.innerHTML = `
    <div class="brand">kaki<span>.</span></div>
    <p class="sub">Stuck at Builder Day? Post a one-liner. Someone who knows walks over. You owe them a kopi. <a class="about-link" href="/about/">What is Kaki?</a></p>
    <form id="join">
      <label for="name">Your name</label>
      <input id="name" required maxlength="40" placeholder="e.g. Wei Ming" value="${esc(p.name)}" />
      <div class="row">
        <div><label for="table">Table #</label><input id="table" required maxlength="8" inputmode="numeric" placeholder="12" value="${esc(p.table_no)}" /></div>
      </div>
      <label for="building">What you're building</label>
      <input id="building" maxlength="80" placeholder="A help board for hackathons" value="${esc(p.building)}" />
      <label>I can help with</label>
      <div class="chips" id="skills">
        ${SKILLS.map((s) => `<button type="button" class="chip ${picked.has(s) ? 'on' : ''}" data-skill="${esc(s)}" aria-pressed="${picked.has(s)}">${esc(s)}</button>`).join('')}
      </div>
      <label>Looking for…</label>
      <div class="chips" id="intents">
        ${INTENTS.map(([k, l]) => `<button type="button" class="chip ${wants.has(k) ? 'on' : ''}" data-intent="${k}" aria-pressed="${wants.has(k)}">${esc(l)}</button>`).join('')}
      </div>
      <label>Contacts <span class="label-note">optional · only people you meet see these</span></label>
      <input id="linkedin" maxlength="200" placeholder="LinkedIn URL or handle" value="${esc(c.linkedin)}" autocomplete="off" />
      <input id="github" maxlength="100" placeholder="GitHub username" value="${esc(c.github)}" autocomplete="off" class="stack" />
      <input id="telegram" maxlength="64" placeholder="Telegram @handle" value="${esc(c.telegram)}" autocomplete="off" class="stack" />
      <label class="toggle"><input type="checkbox" id="share" ${c.share_on_scan === false ? '' : 'checked'} /> Share my contacts on scan</label>
      <button class="btn" type="submit" id="joinBtn">${state.profile ? 'Save' : 'Join the room'}</button>
      ${state.profile ? '<button class="btn act ghost" type="button" id="cancel">Cancel</button>' : ''}
      <div class="err" id="err"></div>
    </form>`;
  app.querySelectorAll('.chip').forEach((b) =>
    b.addEventListener('click', () => {
      const set = b.dataset.intent ? wants : picked;
      const s = b.dataset.intent || b.dataset.skill;
      set.has(s) ? set.delete(s) : set.add(s);
      b.classList.toggle('on');
      b.setAttribute('aria-pressed', set.has(s));
    })
  );
  app.querySelector('#cancel')?.addEventListener('click', () => go('feed'));
  app.querySelector('#join').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = app.querySelector('#joinBtn');
    const err = app.querySelector('#err');
    btn.disabled = true;
    err.textContent = '';
    try {
      if (!state.user) {
        const { data, error } = await supabase.auth.signInAnonymously();
        if (error) throw error;
        state.user = data.user;
      }
      const profile = {
        id: state.user.id,
        name: app.querySelector('#name').value.trim(),
        table_no: app.querySelector('#table').value.trim(),
        building: app.querySelector('#building').value.trim(),
        skills: [...picked],
        looking_for: [...wants],
      };
      let { data, error } = await supabase.from('profiles').upsert(profile).select('id, name, table_no, building, skills, looking_for').single();
      if (error?.code === '23503') {
        // Stored session points at an auth user that no longer exists: start fresh.
        await supabase.auth.signOut();
        const fresh = await supabase.auth.signInAnonymously();
        if (fresh.error) throw fresh.error;
        state.user = fresh.data.user;
        ({ data, error } = await supabase.from('profiles').upsert({ ...profile, id: state.user.id }).select('id, name, table_no, building, skills, looking_for').single());
      }
      if (error) throw error;
      state.profile = data;
      state.intents.set(data.id, data.looking_for || []);
      const contacts = {
        user_id: state.user.id,
        linkedin: app.querySelector('#linkedin').value.trim() || null,
        github: app.querySelector('#github').value.trim() || null,
        telegram: app.querySelector('#telegram').value.trim() || null,
        share_on_scan: app.querySelector('#share').checked,
      };
      const saved = await supabase.from('profile_contacts').upsert(contacts).select().single();
      if (saved.error) throw saved.error;
      state.contacts = saved.data;
      await startFeed();
      go('feed');
    } catch (ex) {
      err.textContent = ex.message || String(ex);
      btn.disabled = false;
    }
  });
}

// ---------- Feed ----------
function askCard(a) {
  const mine = a.author === state.user.id;
  const tags = (a.tags || []).map((t) => `<span class="tag ${mySkills().includes(t) ? 'match' : ''}">${esc(t)}</span>`).join('');
  const status =
    a.status === 'open'
      ? '<span class="status open">Open</span>'
      : a.status === 'coming'
      ? `<span class="status coming">${esc(a.helper === state.user.id ? 'You are' : (a.helper_name || 'Someone') + ' is')} coming</span>`
      : `<span class="status solved">Solved by ${esc(a.helper_name || 'a kaki')}</span>`;
  let actions = '';
  if (!mine && a.status === 'open') actions = `<button class="btn act accent" data-act="claim" data-id="${a.id}">I'll come</button>`;
  if (mine && a.status === 'coming')
    actions = `<button class="btn act" data-act="solve" data-id="${a.id}">Solved, owe a kopi</button>
      <button class="btn act ghost" data-act="reopen" data-id="${a.id}">Nobody came, reopen</button>`;
  if (mine && a.status === 'open') actions = `<div class="hint">Waiting for a kaki...</div>`;
  const was = seen.get(a.id);
  if (seenReady && was === undefined) anims.set(a.id, { c: 'enter', until: Date.now() + 600 });
  else if (seenReady && was !== a.status) anims.set(a.id, { c: 'flash', until: Date.now() + 1000 });
  const an = anims.get(a.id);
  const anim = an && an.until > Date.now() ? an.c : '';
  return `<div class="card ${mine ? 'mine' : ''} ${a.status} ${anim}">
    <div class="meta"><span>Table ${esc(a.table_no)} · ${esc(mine ? 'You' : a.author_name)} · ${ago(a.created_at)}</span>${status}</div>
    <div class="ask-text">${esc(a.text)}</div>
    <div class="tags">${tags}</div>
    ${state.intents.get(a.author)?.length ? `<div class="tags intents"><span class="intent-label">Looking for</span>${intentChips(state.intents.get(a.author))}</div>` : ''}
    ${actions}
  </div>`;
}

function renderFeed() {
  const solved = state.asks.filter((a) => a.status === 'solved').length;
  const list =
    state.tab === 'for-you'
      ? state.asks.filter((a) => a.author === state.user.id || (a.status !== 'solved' && (matches(a) || generalOnly(a))))
      : state.asks;
  app.innerHTML = `
    <div class="top">
      <div class="brand">kaki<span>.</span></div>
      <div class="top-actions">
        <a class="back pill" href="/recap.html">Your night</a>
        <button class="back" id="edit" aria-label="Edit profile">${esc(state.profile.name)} · T${esc(state.profile.table_no)}</button>
      </div>
    </div>
    <div class="counter" data-testid="counter"><b>${solved}</b><span>unblocked tonight</span></div>
    <div class="tabs" role="tablist">
      <button role="tab" data-tab="for-you" class="${state.tab === 'for-you' ? 'on' : ''}">For you</button>
      <button role="tab" data-tab="all" class="${state.tab === 'all' ? 'on' : ''}">All asks (${state.asks.length})</button>
      <button role="tab" data-tab="twins" class="${state.tab === 'twins' ? 'on' : ''}">Twins</button>
      <button role="tab" data-tab="bingo" class="${state.tab === 'bingo' ? 'on' : ''}">Bingo</button>
    </div>
    <div id="list">${list.length ? list.map(askCard).join('') : `<div class="empty"><div class="empty-icon">${state.tab === 'for-you' ? '☕' : '🚀'}</div><b>${state.tab === 'for-you' ? 'All quiet for your skills' : 'No asks yet'}</b><span>${state.tab === 'for-you' ? 'We will ping you when someone needs you. Peek at All asks meanwhile.' : 'Everyone is flying. Stuck? Tap the button below.'}</span></div>`}</div>
    <button class="fab" id="stuck">I'm stuck</button>`;
  app.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; renderFeed(); }));
  app.querySelector('#stuck').addEventListener('click', () => go('post'));
  app.querySelector('#edit').addEventListener('click', () => go('join'));
  app.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => act(b.dataset.act, Number(b.dataset.id), b)));
  mountTwins(app, state, toast);
  mountBingo(app, state, toast);
  seen.clear();
  state.asks.forEach((a) => seen.set(a.id, a.status));
  seenReady = true;
}

async function act(kind, id, btn) {
  btn.disabled = true;
  let q;
  if (kind === 'claim')
    q = supabase.from('asks').update({ status: 'coming', helper: state.user.id, helper_name: state.profile.name }).eq('id', id).eq('status', 'open');
  else if (kind === 'solve') q = supabase.from('asks').update({ status: 'solved' }).eq('id', id);
  else q = supabase.from('asks').update({ status: 'open', helper: null, helper_name: null }).eq('id', id);
  const { data, error } = await q.select();
  if (error || !data?.length) {
    toast(error?.message || 'Someone else got there first.');
    btn.disabled = false;
    return;
  }
  upsertAsk(data[0]);
  if (kind === 'claim') toast(`Head to table ${data[0].table_no}.`);
  if (kind === 'solve') toast(`Nice. You owe ${data[0].helper_name} a kopi.`);
  render();
}

// ---------- Post ----------
function renderPost() {
  app.innerHTML = `
    <button class="back" id="back">← Back</button>
    <h2>What's blocking you?</h2>
    <form id="post">
      <label for="text">One line is enough</label>
      <textarea id="text" required maxlength="200" placeholder="RLS policy keeps returning 403 on insert"></textarea>
      <div class="tags" id="tagPreview" style="margin-top:10px"></div>
      <label for="table">Table #</label>
      <input id="table" required maxlength="8" value="${esc(state.profile.table_no)}" />
      <button class="btn accent" type="submit" id="postBtn">Get a kaki</button>
      <div class="err" id="err"></div>
    </form>`;
  const text = app.querySelector('#text');
  const preview = app.querySelector('#tagPreview');
  const showTags = () => {
    preview.innerHTML = text.value.trim()
      ? tagAskSync(text.value).map((t) => `<span class="tag match">${esc(t)}</span>`).join('')
      : '';
  };
  text.addEventListener('input', showTags);
  text.focus();
  app.querySelector('#back').addEventListener('click', () => go('feed'));
  app.querySelector('#post').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = app.querySelector('#postBtn');
    btn.disabled = true;
    btn.textContent = 'Tagging…';
    const t = text.value.trim();
    const tags = await tagAsk(t);
    btn.textContent = 'Posting…';
    const { data, error } = await supabase
      .from('asks')
      .insert({ author: state.user.id, author_name: state.profile.name, table_no: app.querySelector('#table').value.trim(), text: t, tags })
      .select()
      .single();
    if (error) {
      app.querySelector('#err').textContent = error.message;
      btn.disabled = false;
      btn.textContent = 'Get a kaki';
      return;
    }
    upsertAsk(data);
    state.tab = 'all';
    go('feed');
    toast('Posted. Kakis with matching skills just got pinged.');
  });
}

// ---------- Data ----------
function upsertAsk(a) {
  const i = state.asks.findIndex((x) => x.id === a.id);
  if (i >= 0) state.asks[i] = a;
  else state.asks.unshift(a);
  state.asks.sort((x, y) => new Date(y.created_at) - new Date(x.created_at));
}

async function startFeed() {
  const { data, error } = await supabase.from('asks').select('*').order('created_at', { ascending: false }).limit(300);
  if (!error) state.asks = data;
  const { data: ps } = await supabase.from('profiles').select('id, looking_for');
  (ps || []).forEach((p) => state.intents.set(p.id, p.looking_for || []));
  if (state.channel) return;
  state.channel = supabase
    .channel('asks-feed')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'asks' }, (payload) => {
      if (payload.eventType === 'DELETE') {
        state.asks = state.asks.filter((a) => a.id !== payload.old.id);
      } else {
        const a = payload.new;
        const prev = state.asks.find((x) => x.id === a.id);
        const isNew = !prev;
        upsertAsk(a);
        if (isNew && a.author !== state.user.id && matches(a)) toast(`Table ${a.table_no} needs ${a.tags.join(', ')}: "${a.text}"`);
        if (a.author === state.user.id && a.status === 'coming' && prev && prev.status !== 'coming')
          toast(`${a.helper_name || 'A kaki'} is on the way.`);
      }
      if (state.view === 'feed') render();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, (payload) => {
      const p = payload.new;
      if (!p?.id) return;
      const before = JSON.stringify(state.intents.get(p.id) || []);
      state.intents.set(p.id, p.looking_for || []);
      if (state.view === 'feed' && before !== JSON.stringify(p.looking_for || [])) render();
    })
    .subscribe();
  setInterval(() => state.view === 'feed' && render(), 60000);
}

function go(view) {
  state.view = view;
  render();
  window.scrollTo(0, 0);
}
function render() {
  if (state.view === 'feed' && state.profile) return renderFeed();
  if (state.view === 'post' && state.profile) return renderPost();
  renderJoin();
}

// ---------- Boot ----------
(async () => {
  const { data } = await supabase.auth.getSession();
  state.user = data.session?.user || null;
  if (state.user) {
    // Drop a stored session whose auth user was deleted server-side.
    const { error } = await supabase.auth.getUser();
    if (error) {
      await supabase.auth.signOut().catch(() => {});
      state.user = null;
    }
  }
  if (state.user) {
    const { data: p } = await supabase.from('profiles').select('id, name, table_no, building, skills, looking_for').eq('id', state.user.id).maybeSingle();
    state.profile = p;
    const { data: c } = await supabase.from('profile_contacts').select('*').eq('user_id', state.user.id).maybeSingle();
    state.contacts = c;
  }
  if (state.profile) {
    await startFeed();
    go('feed');
  } else go('join');
})();
