import { supabase } from './supabase.js';
// Keyword tagging. Keep the signature: async function tagAsk(text) -> string[]
const RULES = [
  ['RLS', /\b(rls|policy|policies|403|permission|row level|denied|auth\.uid)\b/i],
  ['Supabase', /\b(supabase|postgres|sql|table|migration|database|db|query|edge function)\b/i],
  ['Realtime', /\b(realtime|real-time|subscribe|subscription|channel|websocket|live)\b/i],
  ['React', /\b(react|jsx|hook|usestate|useeffect|component|next\.?js|re-?render)\b/i],
  ['CSS', /\b(css|tailwind|layout|flex|grid|style|styling|responsive|mobile|ui|center)\b/i],
  ['Deploy', /\b(vercel|netlify|env|environment|deploy|deployment|build|domain|404|production)\b/i],
  ['AI/prompts', /\b(ai|llm|prompt|openai|gpt|claude|gemini|embedding|vector|rag|model)\b/i],
  ['Stripe', /\b(stripe|payment|checkout|billing|webhook)\b/i],
  ['Python', /\b(python|pip|django|flask|fastapi|pandas|venv)\b/i],
];

export function tagAskSync(text) {
  const tags = RULES.filter(([, re]) => re.test(text || '')).map(([t]) => t);
  return tags.length ? tags : ['General'];
}

// AI tags from the tag-ask Edge Function; keyword rules on error or after 2.5 s.
export async function tagAsk(text) {
  try {
    const call = supabase.functions.invoke('tag-ask', { body: { text } });
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500));
    const { data, error } = await Promise.race([call, timeout]);
    if (error || !data?.tags?.length) throw error || new Error('no tags');
    return data.tags;
  } catch {
    return tagAskSync(text);
  }
}

export const SKILLS = ['Supabase', 'RLS', 'Realtime', 'React', 'CSS', 'Deploy', 'AI/prompts', 'Stripe', 'Python'];
