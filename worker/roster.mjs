const roomPattern = /^[A-Za-z0-9_-]{43}$/
const identifier = /^[A-Za-z0-9_-]{1,64}$/
const base64 = /^[A-Za-z0-9_-]+$/
const maxMembers = 100
const maxSnapshot = 1_300_000
const maxRequest = 1_370_000
const versionPattern = /^[a-f0-9-]{36}$/
const publicRoster = members => members.map(({ id, body }) => ({ id, body }))
const encoder = new TextEncoder()

class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function jsonBody(request, limit) {
  const size = Number(request.headers.get('Content-Length') || 0)
  if (size > limit) throw new ApiError(413, 'This invitation is too large.')
  if (!request.body) throw new ApiError(400, 'A request body is required.')
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        throw new ApiError(413, 'This invitation is too large.')
      }
      body += decoder.decode(value, { stream: true })
    }
    return JSON.parse(body + decoder.decode())
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(400, 'The request could not be read.')
  } finally {
    reader.releaseLock()
  }
}

function checkedMember(member) {
  if (!member || typeof member.id !== 'string' || !identifier.test(member.id) ||
    typeof member.body !== 'string' || member.body.length > 512 || !base64.test(member.body)) {
    throw new ApiError(400, 'Invalid traveler information.')
  }
  return { id: member.id, body: member.body }
}

async function credentialHash(request) {
  const key = request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  if (!key) return null
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(key))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function requireOwner(room, hash) {
  if (room.owner_hash !== hash) throw new ApiError(403, 'Only the organizer can change the invitation.')
}

async function readRoom(db, id) {
  const room = await db.prepare('SELECT owner_id, owner_hash, roster, revision FROM rooms WHERE id = ? AND snapshot <> ?').bind(id, '').first()
  if (!room) throw new ApiError(404, 'This invitation has been closed or is unavailable.')
  return room
}

async function publishRoom(db, id, request) {
  const hash = await credentialHash(request)
  if (!hash) throw new ApiError(403, 'Only the organizer can change the invitation.')
  const data = await jsonBody(request, maxRequest)
  if (!data || typeof data.snapshot !== 'string' || data.snapshot.length > maxSnapshot || !base64.test(data.snapshot) ||
    typeof data.owner !== 'string' || !identifier.test(data.owner) || !Array.isArray(data.members) || data.members.length > maxMembers) {
    throw new ApiError(400, 'Invalid trip invitation.')
  }
  const members = data.members.map(checkedMember)
  if (!members.some(member => member.id === data.owner) || new Set(members.map(member => member.id)).size !== members.length) {
    throw new ApiError(400, 'Invalid trip membership.')
  }
  const roster = JSON.stringify(members)
  const created = await db.prepare('INSERT OR IGNORE INTO rooms (id, owner_id, owner_hash, snapshot, roster) VALUES (?, ?, ?, ?, ?)')
    .bind(id, data.owner, hash, data.snapshot, roster).run()
  if (created.meta.changes) return members
  for (let attempt = 0; attempt < 5; attempt++) {
    const room = await readRoom(db, id)
    requireOwner(room, hash)
    if (room.owner_id !== data.owner) throw new ApiError(403, 'Only the organizer can change the invitation.')
    const existing = JSON.parse(room.roster)
    const combined = new Map(existing.map(member => [member.id, member]))
    for (const member of members) {
      if (!combined.has(member.id) || member.id === data.owner) combined.set(member.id, member)
    }
    if (combined.size > maxMembers) throw new ApiError(409, 'This trip can include up to 100 travelers.')
    const updated = [...combined.values()]
    const saved = await db.prepare('UPDATE rooms SET snapshot = ?, roster = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
      .bind(data.snapshot, JSON.stringify(updated), id, room.revision).run()
    if (saved.meta.changes) return publicRoster(updated)
  }
  throw new ApiError(409, 'The roster changed. Please try again.')
}

async function joinRoom(db, id, request) {
  const member = checkedMember(await jsonBody(request, 1_024))
  const hash = await credentialHash(request)
  for (let attempt = 0; attempt < 5; attempt++) {
    const room = await readRoom(db, id)
    const roster = JSON.parse(room.roster)
    const existing = roster.find(item => item.id === member.id)
    if (existing) return { members: publicRoster(roster), paymentAuthorized: Boolean(hash && existing.credential_hash === hash) }
    if (roster.length >= maxMembers) throw new ApiError(409, 'This trip is full.')
    roster.push({ ...member, credential_hash: hash })
    const updated = await db.prepare('UPDATE rooms SET roster = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
      .bind(JSON.stringify(roster), id, room.revision).run()
    if (updated.meta.changes) return { members: publicRoster(roster), paymentAuthorized: Boolean(hash) }
  }
  throw new ApiError(409, 'The roster changed. Please try joining again.')
}

async function savePayment(db, id, member, request) {
  const hash = await credentialHash(request)
  const room = await readRoom(db, id)
  const authorized = member === room.owner_id ? room.owner_hash === hash
    : JSON.parse(room.roster).some(entry => entry.id === member && entry.credential_hash === hash)
  if (!hash || !authorized) throw new ApiError(403, 'This device cannot publish a payment photo for this traveler.')
  const data = await jsonBody(request, 1_450_000)
  if (!data || !versionPattern.test(data.version || '') || (data.previous !== null && !versionPattern.test(data.previous || '')) ||
      typeof data.body !== 'string' || data.body.length > 1_430_000 || !base64.test(data.body)) {
    throw new ApiError(400, 'Invalid payment photo.')
  }
  const existing = await db.prepare('SELECT version FROM payment_profiles WHERE room_id = ? AND member_id = ?').bind(id, member).first()
  if (existing?.version === data.version) return { version: data.version }
  const saved = await db.prepare(`INSERT INTO payment_profiles (room_id, member_id, version, body)
    SELECT id, ?, ?, ? FROM rooms WHERE id = ? AND snapshot <> ''
    ON CONFLICT (room_id, member_id) DO UPDATE
      SET body = excluded.body, version = excluded.version WHERE payment_profiles.version = ?`)
    .bind(member, data.version, data.body, id, data.previous).run()
  if (!saved.meta.changes) throw new ApiError(409, 'Payment details changed. Your device will try again.')
  return { version: data.version }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin')
    const headers = { 'Cache-Control': 'no-store', 'Vary': 'Origin', 'Referrer-Policy': 'no-referrer' }
    if (origin && origin !== env.APP_ORIGIN) return new Response(null, { status: 403, headers })
    if (origin) headers['Access-Control-Allow-Origin'] = origin
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
      } })
    }
    const send = (data, status = 200) => Response.json(data, { status, headers })
    const [, version, collection, id, section, member, extra] = new URL(request.url).pathname.split('/')
    if (version === 'v1' && collection === 'health' && !id && request.method === 'GET') return send({ ready: true })
    const payment = section === 'payments' && identifier.test(member || '')
    if (version !== 'v1' || collection !== 'rooms' || !roomPattern.test(id || '') || extra !== undefined ||
      (!payment && (member !== undefined || (section !== undefined && section !== 'members')))) return send({ error: 'Not found.' }, 404)
    try {
      const db = env.DB
      if (request.method === 'GET') {
        if (payment) {
          const entry = await db.prepare(`SELECT p.body, p.version FROM payment_profiles p
            JOIN rooms r ON r.id = p.room_id WHERE p.room_id = ? AND p.member_id = ? AND r.snapshot <> ''`).bind(id, member).first()
          if (!entry) throw new ApiError(404, 'This payment photo is unavailable.')
          return send(entry)
        }
        if (section === 'members') {
          const room = await readRoom(db, id)
          const payments = await db.prepare('SELECT member_id AS id, version FROM payment_profiles WHERE room_id = ?').bind(id).all()
          return send({ members: publicRoster(JSON.parse(room.roster)), payments: payments.results })
        }
        const row = await db.prepare('SELECT snapshot, roster FROM rooms WHERE id = ?').bind(id).first()
        if (!row?.snapshot) throw new ApiError(404, 'This invitation has been closed or is unavailable.')
        return send({ snapshot: row.snapshot, members: publicRoster(JSON.parse(row.roster)) })
      }
      if (env.WRITE_LIMIT) {
        const key = request.headers.get('CF-Connecting-IP') || 'unknown'
        const result = await env.WRITE_LIMIT.limit({ key })
        if (!result.success) throw new ApiError(429, 'Too many requests. Please try again in a minute.')
      }
      if (request.method === 'PUT' && !section) return send({ members: await publishRoom(db, id, request) })
      if (request.method === 'POST' && section === 'members') return send(await joinRoom(db, id, request))
      if (request.method === 'PUT' && payment) return send(await savePayment(db, id, member, request))
      if (request.method === 'DELETE' && !section) {
        const hash = await credentialHash(request)
        if (!hash) throw new ApiError(403, 'Only the organizer can change the invitation.')
        const room = await db.prepare('SELECT owner_hash FROM rooms WHERE id = ?').bind(id).first()
        if (room) {
          requireOwner(room, hash)
          await db.batch([
            db.prepare('UPDATE rooms SET snapshot = ?, roster = ?, revision = revision + 1 WHERE id = ? AND owner_hash = ?')
              .bind('', '[]', id, hash),
            db.prepare('DELETE FROM payment_profiles WHERE room_id = ?').bind(id),
          ])
        }
        return send({ closed: true })
      }
      return send({ error: 'Method not allowed.' }, 405)
    } catch (error) {
      if (error instanceof ApiError) return send({ error: error.message }, error.status)
      console.error('Roster database request failed', { method: request.method, operation: section || 'invitation' })
      return send({ error: 'The trip service is temporarily unavailable.' }, 503)
    }
  }
}
