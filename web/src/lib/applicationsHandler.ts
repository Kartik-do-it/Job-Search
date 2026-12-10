import { cleanState, EMPTY, mergeState, type SyncState } from './sync.js'

// The request logic behind /api/applications (see api/applications.ts), kept apart from the storage so it can be
// tested without Vercel. Saves your list of applications online, so every device you link shows the same list.
// The browser sends its copy with its secret key; this merges it with the saved copy (newest change wins for each
// job) and returns the result. Lists are stored under a hash of the key, never the key itself.

/** What the handler needs from storage. `version` identifies the saved copy that was read (an ETag). */
export interface Store {
  read(id: string): Promise<{ data: unknown; version: string } | null>
  /** Writes only if the saved copy is still `version` (or, when `version` is null, if nothing is saved yet).
   *  Returns false when someone else saved first. */
  write(id: string, data: SyncState, version: string | null): Promise<boolean>
}

const KEY = /^[A-Za-z0-9_-]{32,128}$/
const MAX_BODY = 1_000_000

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })

async function hash(value: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** `store` is null when storage isn't set up (the app then keeps the list in the browser only). */
export function createHandler(store: Store | null) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply({ error: 'Use POST' }, 405)
    const key = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
    if (!KEY.test(key)) return reply({ error: 'Missing or invalid sync key' }, 401)
    const body = await req.text()
    if (body.length > MAX_BODY) return reply({ error: 'Too much data' }, 413)
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return reply({ error: 'Not JSON' }, 400)
    }
    const incoming = cleanState(parsed)
    if (!incoming) return reply({ error: 'Not a list of applications' }, 400)
    if (!store) return reply({ error: 'Online saving is not set up (no storage connected)' }, 503)

    const id = await hash(key)
    // Another device may save at the same moment: the write only succeeds if nobody changed the list since we read it.
    for (let attempt = 0; attempt < 5; attempt++) {
      const saved = await store.read(id)
      const current = (saved && cleanState(saved.data)) || EMPTY
      const merged = mergeState(current, incoming)
      if (saved && JSON.stringify(merged) === JSON.stringify(current)) return reply(merged) // nothing new to save
      if (await store.write(id, merged, saved?.version ?? null)) return reply(merged)
    }
    return reply({ error: 'Busy, try again' }, 409)
  }
}
