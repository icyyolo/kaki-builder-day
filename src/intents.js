// What a builder is looking for tonight. Keys match the CHECK on profiles.looking_for.
export const INTENTS = [
  ['cofounder', 'Cofounder'],
  ['teammate', 'Teammates'],
  ['hiring', 'Hiring'],
  ['job', 'A job'],
  ['beta-users', 'Beta users'],
  ['feedback', 'Feedback'],
  ['friends', 'Friends'],
];

const LABEL = Object.fromEntries(INTENTS);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const intentLabel = (k) => LABEL[k] || k;

// HTML for a row of intent chips; unknown keys are dropped.
export function intentChips(list) {
  return (list || []).filter((k) => LABEL[k]).map((k) => `<span class="tag intent">${esc(LABEL[k])}</span>`).join('');
}
