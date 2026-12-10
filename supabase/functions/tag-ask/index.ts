// tag-ask: classify a one-line help request into 1-3 fixed tags. Signed-in users only.
import { createClient } from "jsr:@supabase/supabase-js@2"

const TAGS = ['Supabase', 'RLS', 'Realtime', 'React', 'CSS', 'Deploy', 'AI/prompts', 'Stripe', 'Python', 'General']

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const reply = (tags: string[]) =>
  new Response(JSON.stringify({ tags }), { headers: { ...cors, 'Content-Type': 'application/json' } })
const unauthorized = () =>
  new Response(JSON.stringify({ error: 'not signed in' }), { status: 401, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const caller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: { user } } = await caller.auth.getUser()
  if (!user) return unauthorized()
  try {
    const { text } = await req.json()
    const key = Deno.env.get('OPENAI_API_KEY')
    if (!key || typeof text !== 'string' || !text.trim()) return reply(['General'])

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              `You tag hackathon help requests. Reply as JSON {"tags": [...]} with 1-3 tags chosen ONLY from: ${TAGS.join(', ')}. ` +
              'Most specific first. Use General only if nothing else fits.',
          },
          { role: 'user', content: text.slice(0, 500) },
        ],
      }),
    })
    if (!res.ok) return reply(['General'])
    const data = await res.json()
    const parsed = JSON.parse(data.choices[0].message.content)
    const tags = [...new Set((parsed.tags || []).filter((t: string) => TAGS.includes(t)))].slice(0, 3) as string[]
    const specific = tags.filter((t) => t !== "General")
    return reply(specific.length ? specific : ["General"])
  } catch {
    return reply(['General'])
  }
})
