import './style.css';
import { supabase } from './supabase.js';
import { intentChips, intentLabel } from './intents.js';

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 4000);
}

// Contacts are typed by other people: only ever build http(s) links from them.
const handle = (s) => String(s || '').trim().replace(/^@/, '');
function link(kind, raw) {
  const v = String(raw || '').trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return v.replace(/\s+/g, "");
  const h = encodeURIComponent(handle(v).replace(/\/+$/, ''));
  if (kind === 'linkedin') return `https://www.linkedin.com/in/${h}`;
  if (kind === 'github') return `https://github.com/${h}`;
  return `https://t.me/${h}`;
}
const contactsOf = (c) =>
  [['linkedin', 'LinkedIn'], ['github', 'GitHub'], ['telegram', 'Telegram']]
    .map(([k, label]) => ({ k, label, url: link(k, c[k]) }))
    .filter((x) => x.url);

const vEsc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
function vcard(c) {
  const note = [
    'Met at Supabase Builder Day SG',
    c.table_no && `Table ${c.table_no}`,
    c.building && `Building: ${c.building}`,
    c.mashup_name && `Mashup: ${c.mashup_name}${c.mashup_pitch ? ' - ' + c.mashup_pitch : ''}`,
  ].filter(Boolean).join('. ');
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${vEsc(c.name)}`, `N:${vEsc(c.name)};;;;`, `NOTE:${vEsc(note)}`];
  contactsOf(c).forEach((x) => lines.push(`URL;TYPE=${x.label}:${x.url}`));
  lines.push('END:VCARD');
  return lines.join('\r\n');
}
function download(c) {
  const blob = new Blob([vcard(c)], { type: 'text/vcard' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(c.name || 'kaki').replace(/[^\w-]+/g, '_')}.vcf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function summary(list) {
  return list
    .map((c) => {
      const out = [`${c.name} (Table ${c.table_no || '?'})${c.building ? ' - ' + c.building : ''}`];
      if (c.looking_for?.length) out.push(`  Looking for: ${c.looking_for.map(intentLabel).join(', ')}`);
      if (c.mashup_name) out.push(`  Mashup: ${c.mashup_name}${c.mashup_pitch ? ' - ' + c.mashup_pitch : ''}`);
      contactsOf(c).forEach((x) => out.push(`  ${x.label}: ${x.url}`));
      return out.join('\n');
    })
    .join('\n\n');
}

function personCard(c, i) {
  const contacts = contactsOf(c);
  return `<div class="card person">
    <div class="meta"><span>Table ${esc(c.table_no || '?')} · met ${new Date(c.met_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></div>
    <div class="person-name">${esc(c.name)}</div>
    ${c.building ? `<div class="person-building">${esc(c.building)}</div>` : ''}
    ${c.looking_for?.length ? `<div class="tags intents">${intentChips(c.looking_for)}</div>` : ''}
    ${c.mashup_name ? `<div class="person-pitch"><b>${esc(c.mashup_name)}</b> ${esc(c.mashup_pitch || '')}</div>` : ''}
    <div class="contact-row">
      ${contacts.length ? contacts.map((x) => `<a class="contact" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${x.label}</a>`).join('') : '<span class="hint">No contacts shared</span>'}
    </div>
    <button class="btn act ghost" data-vcf="${i}">Save contact (.vcf)</button>
  </div>`;
}

function keepBanner(user) {
  if (!user.is_anonymous) return `<div class="keep ok">Saved to <b>${esc(user.email)}</b>. Sign in with it on any device to see your night again.</div>`;
  if (user.new_email) return `<div class="keep">Check <b>${esc(user.new_email)}</b> and tap the confirmation link to keep your connections.</div>`;
  return `<form class="keep" id="keep">
    <b>Keep your connections: add your email</b>
    <span>Your kaki account lives only in this browser. Add an email so tonight's connections survive.</span>
    <div class="keep-row"><input id="email" type="email" required placeholder="you@example.com" autocomplete="email" /><button class="btn accent" type="submit">Keep</button></div>
  </form>`;
}

function signInForm() {
  app.innerHTML = `
    <a class="back" href="/">← Back to kaki</a>
    <h2>Your night</h2>
    <p class="sub">Not signed in here. If you saved your account with an email, get a sign-in link.</p>
    <form id="signin">
      <label for="email">Email</label>
      <input id="email" type="email" required autocomplete="email" placeholder="you@example.com" />
      <button class="btn accent" type="submit">Email me a sign-in link</button>
      <div class="err" id="err"></div>
    </form>`;
  app.querySelector('#signin').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { error } = await supabase.auth.signInWithOtp({
      email: app.querySelector('#email').value.trim(),
      options: { shouldCreateUser: false, emailRedirectTo: `${location.origin}/recap.html` },
    });
    app.querySelector('#err').textContent = error ? error.message : '';
    if (!error) toast('Sign-in link sent. Open it on this device.');
  });
}

async function render() {
  const { data: u, error: ue } = await supabase.auth.getUser();
  if (ue || !u.user) return signInForm();
  const user = u.user;
  const { data, error } = await supabase.rpc('my_connections');
  const list = error ? [] : data || [];
  app.innerHTML = `
    <a class="back" href="/">← Back to kaki</a>
    <h2>Your night</h2>
    <p class="sub">${list.length ? `You met ${list.length} builder${list.length === 1 ? '' : 's'} tonight.` : 'Nobody yet. Scan a twin’s QR in the Twins tab.'}</p>
    ${keepBanner(user)}
    ${list.length ? '<button class="btn" id="copyAll">Copy all</button>' : ''}
    <div id="people">${list.map(personCard).join('')}</div>
    ${error ? `<div class="err">${esc(error.message)}</div>` : ''}`;
  app.querySelector('#copyAll')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(summary(list));
      toast('Copied everyone to your clipboard.');
    } catch {
      toast('Copy failed. Long-press to select instead.');
    }
  });
  app.querySelectorAll('[data-vcf]').forEach((b) => b.addEventListener('click', () => download(list[Number(b.dataset.vcf)])));
  app.querySelector('#keep')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    const { error: err } = await supabase.auth.updateUser(
      { email: app.querySelector('#email').value.trim() },
      { emailRedirectTo: `${location.origin}/recap.html` }
    );
    if (err) {
      toast(err.message);
      btn.disabled = false;
      return;
    }
    toast('Confirmation sent. Tap the link in your inbox.');
    render();
  });
}

render();
