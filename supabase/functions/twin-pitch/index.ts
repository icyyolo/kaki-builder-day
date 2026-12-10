// twin-pitch: after a handshake, invent a cheeky merged startup from both builders' one-liners.
// Input {other: uuid}. Checks the caller really shook hands with `other`, then stores one pitch per pair.
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const short = (s: string) => (s || 'a mystery project').replace(/[.!]+$/, '')
function templatePitch(an: string, ab: string, bn: string, bb: string) {
  const name = `${an.split(' ')[0]}${bn.split(' ')[0]}.ai`
  return { name, pitch: `${short(ab)} meets ${short(bb)}. Same seed round, twice the bugs.` }
}

async function aiPitch(key: string, ab: string, bb: string) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.9,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'Two hackathon builders just met. Merge their projects into one cheeky startup. ' +
            'Reply as JSON {"name": "<2-3 word startup name>", "pitch": "<one punchy sentence, max 20 words>"}. Keep it friendly.',
        },
        { role: 'user', content: `Project A: ${ab.slice(0, 200)}\nProject B: ${bb.slice(0, 200)}` },
      ],
    }),
  })
  if (!res.ok) throw new Error(`openai ${res.status}`)
  const out = JSON.parse((await res.json()).choices[0].message.content)
  if (!out.name || !out.pitch) throw new Error('bad json')
  return { name: String(out.name).slice(0, 60), pitch: String(out.pitch).slice(0, 200) }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const asCaller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: { user } } = await asCaller.auth.getUser()
    if (!user) return reply({ error: 'not signed in' }, 401)

    const { other } = await req.json()
    if (!other || other === user.id) return reply({ error: 'bad other' }, 400)
    const [a, b] = [user.id, other].sort()

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: hs } = await admin.from('handshakes').select('a').eq('a', a).eq('b', b).maybeSingle()
    if (!hs) return reply({ error: 'no handshake' }, 403)

    const { data: existing } = await admin.from('pitches').select('name, pitch').eq('a', a).eq('b', b).maybeSingle()
    if (existing) return reply(existing)

    const { data: ps } = await admin.from('profiles').select('id, name, building').in('id', [a, b])
    const pa = ps?.find((p) => p.id === a) ?? { name: 'Someone', building: '' }
    const pb = ps?.find((p) => p.id === b) ?? { name: 'Someone', building: '' }

    let result = templatePitch(pa.name, pa.building, pb.name, pb.building)
    const key = Deno.env.get('OPENAI_API_KEY')
    if (key) {
      try {
        result = await aiPitch(key, pa.building || pa.name, pb.building || pb.name)
      } catch {
        // keep template
      }
    }

    await admin
      .from('pitches')
      .upsert({ a, b, a_name: pa.name, b_name: pb.name, ...result }, { onConflict: 'a,b', ignoreDuplicates: true })
    return reply(result)
  } catch (e) {
    return reply({ error: String(e) }, 500)
  }
})
