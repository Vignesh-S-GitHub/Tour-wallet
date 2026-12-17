const encoder = new TextEncoder()
const usernamePattern = /^[a-z0-9_-]{3,32}$/
const digestPattern = /^[a-f0-9]{64}$/
const roomPattern = /^[A-Za-z0-9_-]{43}$/
const sessionLifetime = 14 * 24 * 60 * 60 * 1000

const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const hash = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
const randomHex = size => hex(crypto.getRandomValues(new Uint8Array(size)))
const generateToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)))
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}
function matches(left, right) {
  let difference = left.length ^ right.length
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ (right.charCodeAt(i) || 0)
  return difference === 0
}

async function passwordVerifier(env, username, salt, proof) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.AUTH_PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode('TourWallet account v1:' + username + ':' + salt + ':' + proof))))
}
function publicIdentity(row) {
  return { id: row.id, username: row.username, displayName: row.display_name, roomSeed: row.room_seed, hasRecovery: Boolean(row.recovery_hash) }
}

function sessionQuery(db, digest, columns) {
  return db.prepare(`SELECT ${columns} FROM auth_sessions s
    JOIN auth_accounts a ON a.id = s.account_id AND a.auth_version = s.auth_version
    WHERE s.token_hash = ? AND s.expires_at > ?`).bind(digest, Date.now())
}

export function accountSessionQuery(db, digest) {
  return sessionQuery(db, digest, 'a.id')
}

export async function cloudAccount(db, tokenHash, token) {
  const digest = await tokenHash(token)
  return digest ? sessionQuery(db, digest, 'a.*, s.expires_at').first() : undefined
}

async function startSession(db, row) {
  const token = generateToken()
  const expiresAt = Date.now() + sessionLifetime
  await db.batch([
    db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').bind(Date.now()),
    db.prepare('INSERT INTO auth_sessions (token_hash, account_id, auth_version, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await hash(token), row.id, row.auth_version, expiresAt),
  ])
  return { account: publicIdentity(row), token, expiresAt }
}

async function newRecovery(id) {
  const raw = randomHex(16)
  return { code: raw.match(/.{4}/g).join('-').toUpperCase(), digest: await hash('TourWallet recovery:' + id + ':' + raw) }
}

async function legacyIdentity(db, migration, { tokenHash, ApiError }) {
  if (!migration) return undefined
  const { room, credential, seed } = migration
  if (typeof room !== 'string' || !roomPattern.test(room) || typeof credential !== 'string') throw new ApiError(400, 'The saved trip membership could not be checked.')
  const claim = await db.prepare('SELECT account_id FROM auth_legacy_memberships WHERE room_id = ? AND token_hash = ?')
    .bind(room, await tokenHash(credential)).first()
  if (!claim) throw new ApiError(409, 'Could not verify the saved membership. Open your shared trip on this device and try again.')
  const roomSeed = typeof seed === 'string' && roomPattern.test(seed) ? seed : generateToken()
  return { id: claim.account_id, roomSeed }
}

export async function handleAccount(request, env, action, send, helpers) {
  const { ApiError, jsonBody, tokenHash, throttle } = helpers
  const db = env.DB
  if (!env.AUTH_PEPPER) throw new ApiError(503, 'Sign-in is temporarily unavailable.')
  const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1]
  if (action === 'session' && request.method === 'GET') {
    const row = await cloudAccount(db, tokenHash, token)
    if (!row) throw new ApiError(401, 'Sign in again to continue.')
    return send({ account: publicIdentity(row), expiresAt: row.expires_at })
  }
  if (action === 'logout' && request.method === 'POST') {
    const digest = await tokenHash(token)
    if (digest) await db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').bind(digest).run()
    return send({ ready: true })
  }
  if (request.method !== 'POST' || !['register', 'login', 'recovery', 'reset', 'profile'].includes(action)) {
    return send({ error: 'Not found.' }, 404)
  }
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new ApiError(415, 'A JSON request is required.')
  const address = request.headers.get('CF-Connecting-IP') || 'unknown'
  await throttle(env, 'auth:' + address)
  const data = await jsonBody(request, 2048)
  if (!data || typeof data !== 'object') throw new ApiError(400, 'Check the account details.')
  if (action === 'profile' || action === 'recovery') {
    const row = await cloudAccount(db, tokenHash, token)
    if (!row) throw new ApiError(401, 'Sign in again to continue.')
    if (action === 'profile') {
      const name = checkedName(data.displayName, ApiError)
      await db.prepare('UPDATE auth_accounts SET display_name = ? WHERE id = ?').bind(name, row.id).run()
      return send({ displayName: name })
    }
    if (typeof data.proof !== 'string' || !digestPattern.test(data.proof) ||
      !matches(await passwordVerifier(env, row.username, row.salt, data.proof), row.verifier)) {
      throw new ApiError(401, 'Enter your current password.')
    }
    const next = await newRecovery(row.id)
    const saved = await db.prepare('UPDATE auth_accounts SET recovery_hash = ? WHERE id = ? AND auth_version = ?')
      .bind(next.digest, row.id, row.auth_version).run()
    if (!saved.meta.changes) throw new ApiError(409, 'Account settings changed. Sign in again.')
    return send({ code: next.code })
  }

  const username = typeof data.username === 'string' ? data.username.trim().toLowerCase() : ''
  if (!usernamePattern.test(username)) throw new ApiError(400, 'Use 3–32 letters, numbers, underscores or hyphens for your username.')
  if (typeof data.proof !== 'string' || !digestPattern.test(data.proof)) throw new ApiError(400, 'Check the password and try again.')
  if (action === 'login' || action === 'reset') await throttle(env, 'auth-user:' + username)

  if (action === 'register') {
    const name = checkedName(data.displayName, ApiError)
    const migration = await legacyIdentity(db, data.migration, helpers)
    const salt = randomHex(16)
    const row = { id: migration?.id || crypto.randomUUID(), username, display_name: name, salt,
      verifier: await passwordVerifier(env, username, salt, data.proof), room_seed: migration?.roomSeed || generateToken(),
      auth_version: 1, recovery_hash: null }
    const initialRecovery = await newRecovery(row.id)
    row.recovery_hash = initialRecovery.digest
    const inserted = await db.prepare(`INSERT OR IGNORE INTO auth_accounts
      (id, username, display_name, salt, verifier, room_seed, recovery_hash) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(row.id, row.username, row.display_name, row.salt, row.verifier, row.room_seed, row.recovery_hash).run()
    if (!inserted.meta.changes) throw new ApiError(409, 'That username or membership already has an online account.')
    return send({ ...await startSession(db, row), recoveryCode: initialRecovery.code }, 201)
  }

  const row = await db.prepare('SELECT * FROM auth_accounts WHERE username = ?').bind(username).first()
  if (action === 'login') {
    const candidate = await passwordVerifier(env, username, row?.salt || '00000000000000000000000000000000', data.proof)
    if (!matches(candidate, row?.verifier || '0'.repeat(64)) || !row) throw new ApiError(401, 'Check your username and password.')
    return send(await startSession(db, row))
  }

  const raw = typeof data.code === 'string' && data.code.length <= 64 ? data.code.replace(/[\s-]/g, '').toLowerCase() : ''
  const oldRecovery = await hash('TourWallet recovery:' + (row?.id || 'unavailable') + ':' + raw)
  const invalid = () => new ApiError(401, 'That username and recovery code don’t match.')
  if (!matches(oldRecovery, row?.recovery_hash || '0'.repeat(64)) || !row || !/^[a-f0-9]{32}$/.test(raw)) throw invalid()
  const salt = randomHex(16)
  const next = await newRecovery(row.id)
  const saved = await db.prepare(`UPDATE auth_accounts SET salt = ?, verifier = ?, recovery_hash = ?, auth_version = auth_version + 1
    WHERE id = ? AND recovery_hash = ?`).bind(salt, await passwordVerifier(env, username, salt, data.proof), next.digest, row.id, oldRecovery).run()
  if (!saved.meta.changes) throw invalid()
  return send({ code: next.code, accountId: row.id })
}

function checkedName(value, ApiError) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 50) throw new ApiError(400, 'Enter a name of up to 50 characters.')
  return value.trim()
}
