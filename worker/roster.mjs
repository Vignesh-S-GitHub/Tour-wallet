import { accountSessionQuery, handleAccount } from './accounts.mjs'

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

const accessToken = /^[A-Za-z0-9_-]{43}$/

async function tokenHash(key) {
  if (!key || !accessToken.test(key)) return null
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(key))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function roomIdentity(db, accountToken, roomToken) {
  if (accountToken !== null && accountToken !== undefined) {
    const sessionHash = await tokenHash(accountToken)
    const account = sessionHash && await accountSessionQuery(db, sessionHash).first()
    if (!account) throw new ApiError(401, 'Sign in again to access the shared trip.')
    return { accountId: account.id, sessionHash }
  }
  return { legacyHash: await tokenHash(roomToken) }
}

function requestIdentity(db, request) {
  return roomIdentity(db, request.headers.get('X-TourWallet-Account'), request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1])
}

function registeredAccount(db, id) {
  return db.prepare('SELECT id FROM auth_accounts WHERE id = ? UNION ALL SELECT id FROM retired_accounts WHERE id = ?').bind(id, id)
}

async function authorizedActor(db, room, identity) {
  if (identity.accountId) {
    const id = identity.accountId
    return room.owner_id === id || JSON.parse(room.roster).some(member => member.id === id) ? id : null
  }
  const hash = identity.legacyHash
  if (!hash) return null
  const id = room.owner_hash === hash ? room.owner_id : JSON.parse(room.roster).find(member => member.credential_hash === hash)?.id
  if (id && await registeredAccount(db, id).first()) throw new ApiError(401, 'Sign in again to access the shared trip.')
  return id || null
}

async function requireRoomAccess(db, id, identity) {
  const room = await readRoom(db, id)
  const actor = await authorizedActor(db, room, identity)
  if (!actor) throw new ApiError(403, 'Join the trip with your account to see its updates.')
  return { room, actor }
}

async function requireOwner(db, room, identity) {
  if (await authorizedActor(db, room, identity) !== room.owner_id) {
    throw new ApiError(403, 'Only the organizer can change the invitation.')
  }
}

async function readRoom(db, id) {
  const room = await db.prepare('SELECT owner_id, owner_hash, roster, revision FROM rooms WHERE id = ? AND snapshot <> ?').bind(id, '').first()
  if (!room) throw new ApiError(404, 'This invitation has been closed or is unavailable.')
  return room
}

async function publishRoom(db, id, request, identity) {
  const data = await jsonBody(request, maxRequest)
  if (!data || typeof data.snapshot !== 'string' || data.snapshot.length > maxSnapshot || !base64.test(data.snapshot) ||
    typeof data.owner !== 'string' || !identifier.test(data.owner) || !Array.isArray(data.members) || data.members.length > maxMembers) {
    throw new ApiError(400, 'Invalid trip invitation.')
  }
  const members = data.members.map(checkedMember)
  if (!members.some(member => member.id === data.owner) || new Set(members.map(member => member.id)).size !== members.length) {
    throw new ApiError(400, 'Invalid trip membership.')
  }
  if (identity.accountId ? identity.accountId !== data.owner : !identity.legacyHash || await registeredAccount(db, data.owner).first()) {
    throw new ApiError(403, 'Only the organizer can change the invitation.')
  }
  const roster = JSON.stringify(members)
  const created = await db.prepare('INSERT OR IGNORE INTO rooms (id, owner_id, owner_hash, snapshot, roster) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM retired_accounts WHERE id = ?)')
    .bind(id, data.owner, identity.accountId ? '' : identity.legacyHash, data.snapshot, roster, data.owner).run()
  if (created.meta.changes) return members
  for (let attempt = 0; attempt < 5; attempt++) {
    const room = await readRoom(db, id)
    await requireOwner(db, room, identity)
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

async function joinRoom(db, id, request, identity) {
  const member = checkedMember(await jsonBody(request, 1_024))
  for (let attempt = 0; attempt < 5; attempt++) {
    const room = await readRoom(db, id)
    const owner = await authorizedActor(db, room, identity) === room.owner_id
    const joiningSelf = identity.accountId === member.id
    if (!owner && !joiningSelf) throw new ApiError(403, 'Sign in to join this invitation.')
    const roster = JSON.parse(room.roster)
    if (roster.some(item => item.id === member.id)) {
      return { members: publicRoster(roster) }
    }
    if (roster.length >= maxMembers) throw new ApiError(409, 'This trip is full.')
    roster.push(member)
    const updated = await db.prepare('UPDATE rooms SET roster = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
      .bind(JSON.stringify(roster), id, room.revision).run()
    if (updated.meta.changes) return { members: publicRoster(roster) }
  }
  throw new ApiError(409, 'The roster changed. Please try joining again.')
}

function roomSocket(env, id) {
  return env.TRIP_EVENTS?.get(env.TRIP_EVENTS.idFromName(id))
}

export class TripEvents {
  constructor(state, env) {
    this.state = state
    this.db = env.DB
  }

  async fetch(request) {
    if (request.method === 'POST') {
      const connections = this.state.getWebSockets()
      for (let i = 0; i < connections.length; i += 50) {
        const pending = []
        for (const socket of connections.slice(i, i + 50)) {
          const identity = socket.deserializeAttachment()
          if (!identity?.actor) {
            socket.close(1008, 'Reconnect with TourWallet.')
            continue
          }
          const query = identity.sessionHash
            ? accountSessionQuery(this.db, identity.sessionHash)
            : registeredAccount(this.db, identity.actor)
          pending.push({ socket, identity, query })
        }
        if (!pending.length) continue
        const results = await this.db.batch(pending.map(entry => entry.query))
        for (const [index, { socket, identity }] of pending.entries()) {
          const account = results[index].results[0]
          const allowed = identity.sessionHash ? account?.id === identity.actor : !account
          if (!allowed) {
            socket.close(1008, 'Sign in again to receive updates.')
            continue
          }
          try { socket.send('changed') } catch { socket.close() }
        }
      }
      return new Response(null, { status: 204 })
    }
    const [client, server] = Object.values(new WebSocketPair())
    this.state.acceptWebSocket(server)
    server.serializeAttachment(JSON.parse(request.headers.get('X-TourWallet-Connection')))
    return new Response(null, { status: 101, headers: { 'Sec-WebSocket-Protocol': 'tourwallet' }, webSocket: client })
  }

  webSocketMessage(socket) { socket.close(1008, 'Updates are read-only.') }
  webSocketClose(socket) { socket.close() }
}

async function publishBase(db, id, request, identity) {
  const room = await readRoom(db, id)
  await requireOwner(db, room, identity)
  const { snapshot } = await jsonBody(request, maxRequest) || {}
  if (typeof snapshot !== 'string' || snapshot.length > maxSnapshot || !base64.test(snapshot)) {
    throw new ApiError(400, 'Invalid shared trip.')
  }
  await db.prepare(`INSERT OR IGNORE INTO shared_trip_bases (room_id, snapshot)
    SELECT id, ? FROM rooms WHERE id = ? AND snapshot <> ''`).bind(snapshot, id).run()
}

async function readEdits(db, id, url) {
  const after = Number(url.searchParams.get('after') || 0)
  if (!Number.isSafeInteger(after) || after < 0) throw new ApiError(400, 'Invalid trip revision.')
  const [room, base, edits, payments] = await db.batch([
    db.prepare("SELECT roster FROM rooms WHERE id = ? AND snapshot <> ''").bind(id),
    db.prepare(`SELECT ${url.searchParams.has('bootstrap') ? 'snapshot' : '1 AS ready'} FROM shared_trip_bases WHERE room_id = ?`).bind(id),
    db.prepare('SELECT sequence, operation, actor, body FROM shared_trip_edits WHERE room_id = ? AND sequence > ? ORDER BY sequence LIMIT 50').bind(id, after),
    db.prepare('SELECT member_id AS id, version FROM payment_profiles WHERE room_id = ?').bind(id),
  ])
  if (!room.results.length) throw new ApiError(404, 'This invitation has been closed or is unavailable.')
  return { active: Boolean(base.results.length), snapshot: base.results[0]?.snapshot,
    edits: edits.results, members: publicRoster(JSON.parse(room.results[0].roster)), payments: payments.results }
}

async function throttle(env, key) {
  if (env.WRITE_LIMIT && !(await env.WRITE_LIMIT.limit({ key })).success) {
    throw new ApiError(429, 'Too many requests. Please try again in a minute.')
  }
}

async function appendEdit(env, db, id, request, identity) {
  const { actor } = await requireRoomAccess(db, id, identity)
  await throttle(env, 'edit:' + id + ':' + actor)
  const { after, operation, body } = await jsonBody(request, 16_384) || {}
  if (!Number.isSafeInteger(after) || after < 0 || typeof operation !== 'string' || !versionPattern.test(operation) ||
      typeof body !== 'string' || body.length > 16_000 || !base64.test(body)) throw new ApiError(400, 'Invalid trip change.')
  const saved = await db.prepare(`INSERT OR IGNORE INTO shared_trip_edits (room_id, sequence, operation, actor, body)
    SELECT base.room_id, ?, ?, ?, ? FROM shared_trip_bases base
    JOIN rooms ON rooms.id = base.room_id
    WHERE base.room_id = ? AND rooms.snapshot <> ''
      AND COALESCE((SELECT MAX(sequence) FROM shared_trip_edits WHERE room_id = base.room_id), 0) = ?`)
    .bind(after + 1, operation, actor, body, id, after).run()
  if (saved.meta.changes) return
  const previous = await db.prepare('SELECT actor FROM shared_trip_edits WHERE room_id = ? AND operation = ?').bind(id, operation).first()
  if (previous?.actor !== actor) throw new ApiError(409, 'The shared trip changed. Your device will try again.')
}

async function savePayment(db, id, member, request, identity) {
  const { actor } = await requireRoomAccess(db, id, identity)
  if (actor !== member) throw new ApiError(403, 'You can publish your own payment photo.')
  const data = await jsonBody(request, 1_450_000)
  if (!data || !versionPattern.test(data.version || '') || (data.previous !== null && !versionPattern.test(data.previous || '')) ||
      typeof data.body !== 'string' || data.body.length > 1_430_000 || !base64.test(data.body)) {
    throw new ApiError(400, 'Invalid payment photo.')
  }
  const existing = await db.prepare('SELECT version FROM payment_profiles WHERE room_id = ? AND member_id = ?').bind(id, member).first()
  if (existing?.version === data.version) return { version: data.version }
  const saved = await db.prepare(`INSERT INTO payment_profiles (room_id, member_id, version, body)
    SELECT id, ?, ?, ? FROM rooms WHERE id = ? AND snapshot <> ''
      AND NOT EXISTS (SELECT 1 FROM retired_accounts WHERE id = ?)
    ON CONFLICT (room_id, member_id) DO UPDATE
      SET body = excluded.body, version = excluded.version WHERE payment_profiles.version = ?`)
    .bind(member, data.version, data.body, id, member, data.previous).run()
  if (!saved.meta.changes) throw new ApiError(409, 'Payment details changed. Your device will try again.')
  return { version: data.version }
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin')
    const headers = { 'Cache-Control': 'no-store', 'Vary': 'Origin', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }
    if (origin && origin !== env.APP_ORIGIN) return new Response(null, { status: 403, headers })
    if (origin) headers['Access-Control-Allow-Origin'] = origin
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-TourWallet-Account',
        'Access-Control-Max-Age': '600',
      } })
    }
    const send = (data, status = 200) => Response.json(data, { status, headers })
    const url = new URL(request.url)
    const [, version, collection, id, section, member, extra] = url.pathname.split('/')
    if (version === 'v1' && collection === 'health' && !id && request.method === 'GET') return send({ ready: true })
    if (version === 'v1' && collection === 'rooms') {
      return send({ error: 'TourWallet was reset. Reopen the app to start a new trip.' }, 410)
    }
    if (version === 'v2' && collection === 'health' && !id && request.method === 'GET') return send({ ready: true })
    if (version === 'v2' && collection === 'sharing-accounts') {
      return send({ error: 'Reopen TourWallet and sign in with your online account.' }, 410)
    }
    const payment = section === 'payments' && identifier.test(member || '')
    const accountAction = version === 'v3' && collection === 'account' && id && !section
    if (!accountAction && (version !== 'v2' || collection !== 'rooms' || !roomPattern.test(id || '') || extra !== undefined ||
      (!payment && (member !== undefined || (section !== undefined && !['members', 'sync', 'events'].includes(section)))))) return send({ error: 'Not found.' }, 404)
    try {
      const db = env.DB
      if (accountAction) {
        if (origin !== env.APP_ORIGIN) throw new ApiError(403, 'Open TourWallet to manage your account.')
        return await handleAccount(request, env, id, send, { ApiError, jsonBody, tokenHash, throttle,
          notifyRooms: rooms => {
            const updates = rooms.map(id => roomSocket(env, id)?.fetch('https://trip-events.internal/', { method: 'POST' }))
            if (updates.length) ctx.waitUntil(Promise.allSettled(updates))
          },
        })
      }
      if ((request.method !== 'GET' && !(request.method === 'POST' && section === 'sync')) || !section) {
        const bucket = request.method === 'GET' ? 'invite:' : 'write:'
        const key = bucket + (request.headers.get('CF-Connecting-IP') || 'unknown')
        await throttle(env, key)
      }
      const announce = data => {
        const socket = roomSocket(env, id)
        if (socket) ctx.waitUntil(socket.fetch('https://trip-events.internal/', { method: 'POST' }).catch(() => {}))
        return send(data)
      }
      if (request.method === 'GET') {
        if (section === 'events') {
          if (origin !== env.APP_ORIGIN || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
            throw new ApiError(403, 'A TourWallet connection is required.')
          }
          const protocols = request.headers.get('Sec-WebSocket-Protocol')?.split(',').map(value => value.trim()) || []
          if (protocols.length !== 2 || protocols[0] !== 'tourwallet') throw new ApiError(403, 'A TourWallet session or guest credential is required.')
          const token = protocols[1]
          const identity = token.startsWith('account.') ? await roomIdentity(db, token.slice(8)) : await roomIdentity(db, undefined, token)
          const { actor } = await requireRoomAccess(db, id, identity)
          const socket = roomSocket(env, id)
          if (!socket) throw new ApiError(503, 'Live updates are temporarily unavailable.')
          const handshake = new Headers({ Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'tourwallet',
            'X-TourWallet-Connection': JSON.stringify({ actor, sessionHash: identity.sessionHash }) })
          return socket.fetch(new Request('https://trip-events.internal/', { headers: handshake }))
        }
        const identity = await requestIdentity(db, request)
        const access = section && await requireRoomAccess(db, id, identity)
        if (section === 'sync') return send(await readEdits(db, id, url))
        if (payment) {
          const entry = await db.prepare(`SELECT p.body, p.version FROM payment_profiles p
            JOIN rooms r ON r.id = p.room_id WHERE p.room_id = ? AND p.member_id = ? AND r.snapshot <> ''`).bind(id, member).first()
          if (!entry) throw new ApiError(404, 'This payment photo is unavailable.')
          return send(entry)
        }
        if (section === 'members') {
          const { room } = access
          const payments = await db.prepare('SELECT member_id AS id, version FROM payment_profiles WHERE room_id = ?').bind(id).all()
          return send({ members: publicRoster(JSON.parse(room.roster)), payments: payments.results })
        }
        if (!identity.accountId) throw new ApiError(403, 'Sign in to open this invitation.')
        const row = await db.prepare('SELECT COALESCE(b.snapshot, r.snapshot) AS snapshot, r.roster FROM rooms r LEFT JOIN shared_trip_bases b ON b.room_id = r.id WHERE r.id = ?').bind(id).first()
        if (!row?.snapshot) throw new ApiError(404, 'This invitation has been closed or is unavailable.')
        return send({ snapshot: row.snapshot, members: publicRoster(JSON.parse(row.roster)) })
      }
      const identity = await requestIdentity(db, request)
      if (request.method === 'PUT' && !section) return announce({ members: await publishRoom(db, id, request, identity) })
      if (request.method === 'POST' && section === 'members') return announce(await joinRoom(db, id, request, identity))
      if (request.method === 'PUT' && payment) return announce(await savePayment(db, id, member, request, identity))
      if (request.method === 'PUT' && section === 'sync') {
        await publishBase(db, id, request, identity)
        return announce({ saved: true })
      }
      if (request.method === 'POST' && section === 'sync') {
        await appendEdit(env, db, id, request, identity)
        return announce({ saved: true })
      }
      if (request.method === 'DELETE' && !section) {
        if (!identity.accountId && !identity.legacyHash) throw new ApiError(403, 'Only the organizer can change the invitation.')
        const room = await db.prepare('SELECT owner_id, owner_hash, roster FROM rooms WHERE id = ?').bind(id).first()
        if (room) {
          await requireOwner(db, room, identity)
          await db.batch([
            db.prepare('UPDATE rooms SET snapshot = ?, roster = ?, revision = revision + 1 WHERE id = ? AND owner_hash = ?')
              .bind('', '[]', id, room.owner_hash),
            db.prepare('DELETE FROM shared_trip_edits WHERE room_id = ?').bind(id),
            db.prepare('DELETE FROM shared_trip_bases WHERE room_id = ?').bind(id),
            db.prepare('DELETE FROM payment_profiles WHERE room_id = ?').bind(id),
          ])
        }
        return announce({ closed: true })
      }
      return send({ error: 'Method not allowed.' }, 405)
    } catch (error) {
      if (error instanceof ApiError) return send({ error: error.message }, error.status)
      console.error('TourWallet service request failed', { method: request.method, operation: accountAction ? id : section || 'invitation' })
      return send({ error: accountAction ? 'The account service is temporarily unavailable.' : 'The trip service is temporarily unavailable.' }, 503)
    }
  }
}
