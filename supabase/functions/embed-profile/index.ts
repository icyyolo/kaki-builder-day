// embed-profile: embed the caller's "building" + skills and store it on their own profile row.
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    // Client acts as the caller, so RLS limits the update to auth.uid()'s row.
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return reply({ ok: false, reason: 'not signed in' }, 401)

    const key = Deno.env.get('OPENAI_API_KEY')
    if (!key) return reply({ ok: false, reason: 'no OPENAI_API_KEY' })

    const { data: p } = await supabase.from('profiles').select('building, skills').eq('id', user.id).single()
    if (!p) return reply({ ok: false, reason: 'no profile' })
    const input = `Building: ${p.building || 'unknown'}. Skills: ${(p.skills || []).join(', ') || 'none'}.`

    const res = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'text-embedding-3-small', input }),
    })
    if (!res.ok) return reply({ ok: false, reason: `openai ${res.status}` })
    const embedding = (await res.json()).data[0].embedding

    const { error } = await supabase.from('profiles').update({ embedding }).eq('id', user.id)
    if (error) return reply({ ok: false, reason: error.message })
    return reply({ ok: true })
  } catch (e) {
    return reply({ ok: false, reason: String(e) })
  }
})
