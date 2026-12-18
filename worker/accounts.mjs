const encoder = new TextEncoder()
const usernamePattern = /^[a-z0-9_-]{3,32}$/
const digestPattern = /^[a-f0-9]{64}$/
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const signupLifetime = 15 * 60 * 1000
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

async function sessionRecord(db, row) {
  const token = generateToken()
  const expiresAt = Date.now() + sessionLifetime
  const statement = db.prepare(`INSERT INTO auth_sessions (token_hash, account_id, auth_version, expires_at)
    SELECT ?, id, auth_version, ? FROM auth_accounts WHERE id = ? AND auth_version = ?`)
    .bind(await hash(token), expiresAt, row.id, row.auth_version)
  return { response: { account: publicIdentity(row), token, expiresAt }, statement }
}

async function startSession(db, row, ApiError) {
  const session = await sessionRecord(db, row)
  const [, inserted] = await db.batch([
    db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').bind(Date.now()),
    session.statement,
  ])
  if (!inserted.meta.changes) throw new ApiError(409, 'Account settings changed. Sign in again.')
  return session.response
}

async function newRecovery(id, raw = randomHex(16)) {
  return { code: raw.match(/.{4}/g).join('-').toUpperCase(), digest: await hash('TourWallet recovery:' + id + ':' + raw) }
}

async function signupRecovery(env, id, keyHash) {
  if (!keyHash) return newRecovery(id)
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.AUTH_PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const raw = hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode('TourWallet signup recovery:' + id + ':' + keyHash))).slice(0, 16))
  return newRecovery(id, raw)
}

async function registerAccount(env, username, data, send, ApiError) {
  const db = env.DB
  const displayName = checkedName(data.displayName, ApiError)
  if (data.migration !== undefined) throw new ApiError(410, 'Browser-only sign-in has ended. Create an online account to continue.')
  if (data.signupKey !== undefined && (typeof data.signupKey !== 'string' || !tokenPattern.test(data.signupKey))) {
    throw new ApiError(400, 'Restart account creation and try again.')
  }
  const keyHash = data.signupKey && await hash(data.signupKey)
  const id = crypto.randomUUID()
  const salt = randomHex(16)
  const recovery = await signupRecovery(env, id, keyHash)
  const row = { id, username, display_name: displayName, salt, room_seed: generateToken(), auth_version: 1,
    verifier: await passwordVerifier(env, username, salt, data.proof), recovery_hash: recovery.digest }
  const session = await sessionRecord(db, row)
  const statements = [
    db.prepare(`INSERT OR IGNORE INTO auth_accounts
      (id, username, display_name, salt, verifier, room_seed, recovery_hash) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, username, displayName, salt, row.verifier, row.room_seed, row.recovery_hash),
    session.statement,
    db.prepare('DELETE FROM auth_signup_attempts WHERE expires_at <= ?').bind(Date.now()),
  ]
  if (keyHash) statements.push(db.prepare(`INSERT INTO auth_signup_attempts (key_hash, account_id, expires_at)
    SELECT ?, id, ? FROM auth_accounts WHERE id = ?`).bind(keyHash, Date.now() + signupLifetime, id))
  const [created] = await db.batch(statements)
  if (created.meta.changes) return send({ ...session.response, recoveryCode: recovery.code }, 201)
  const previous = keyHash && await db.prepare(`SELECT a.* FROM auth_signup_attempts t
    JOIN auth_accounts a ON a.id = t.account_id WHERE t.key_hash = ? AND t.expires_at > ? AND a.username = ?`)
    .bind(keyHash, Date.now(), username).first()
  if (!previous || previous.auth_version !== 1 ||
      !matches(await passwordVerifier(env, username, previous.salt, data.proof), previous.verifier)) {
    throw new ApiError(409, 'That username is already registered. Sign in or choose a different username.')
  }
  const original = await signupRecovery(env, previous.id, keyHash)
  const resumed = await startSession(db, previous, ApiError)
  return send({ ...resumed, recoveryCode: previous.recovery_hash === original.digest ? original.code : undefined })
}

async function deleteAccount(db, row, digest, notifyRooms, ApiError) {
  const { results: affected } = await db.prepare(`SELECT id FROM rooms WHERE owner_id = ? AND snapshot <> ''
    UNION SELECT room_id AS id FROM payment_profiles WHERE member_id = ? LIMIT 40`).bind(row.id, row.id).all()
  const retired = '(SELECT id FROM retired_accounts WHERE id = ?)'
  const [authorized] = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO retired_accounts (id)
      SELECT a.id FROM auth_accounts a JOIN auth_sessions s ON s.account_id = a.id AND s.auth_version = a.auth_version
      WHERE a.id = ? AND a.auth_version = ? AND s.token_hash = ? AND s.expires_at > ?`)
      .bind(row.id, row.auth_version, digest, Date.now()),
    db.prepare(`DELETE FROM payment_profiles WHERE member_id = ${retired}`).bind(row.id),
    db.prepare(`DELETE FROM rooms WHERE owner_id = ${retired}`).bind(row.id),
    db.prepare(`DELETE FROM sharing_accounts WHERE account_id = ${retired}`).bind(row.id),
    db.prepare(`DELETE FROM auth_legacy_memberships WHERE account_id = ${retired}`).bind(row.id),
    db.prepare(`DELETE FROM auth_accounts WHERE id = ${retired}`).bind(row.id),
  ])
  if (!authorized.meta.changes) {
    const prior = await db.prepare('SELECT id FROM retired_accounts WHERE id = ?').bind(row.id).first()
    if (!prior) throw new ApiError(401, 'Sign in again to delete this account.')
  }
  notifyRooms(affected.map(room => room.id))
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
  if (request.method !== 'POST' || !['register', 'login', 'recovery', 'reset', 'profile', 'delete'].includes(action)) {
    return send({ error: 'Not found.' }, 404)
  }
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new ApiError(415, 'A JSON request is required.')
  const address = request.headers.get('CF-Connecting-IP') || 'unknown'
  await throttle(env, 'auth:' + address)
  const data = await jsonBody(request, 2048)
  if (!data || typeof data !== 'object') throw new ApiError(400, 'Check the account details.')
  if (action === 'profile' || action === 'recovery' || action === 'delete') {
    const row = await cloudAccount(db, tokenHash, token)
    if (!row) throw new ApiError(401, 'Sign in again to continue.')
    if (action === 'profile') {
      const name = checkedName(data.displayName, ApiError)
      await db.prepare('UPDATE auth_accounts SET display_name = ? WHERE id = ?').bind(name, row.id).run()
      return send({ displayName: name })
    }
    await throttle(env, 'auth-user:' + row.username)
    if (typeof data.proof !== 'string' || !digestPattern.test(data.proof) ||
      !matches(await passwordVerifier(env, row.username, row.salt, data.proof), row.verifier)) {
      throw new ApiError(action === 'delete' ? 403 : 401, 'Enter your current password.')
    }
    if (action === 'delete') {
      if (data.confirm !== true) throw new ApiError(400, 'Confirm that you want to delete the account.')
      await deleteAccount(db, row, await tokenHash(token), helpers.notifyRooms, ApiError)
      return send({ deleted: true })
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

  if (action === 'register') return registerAccount(env, username, data, send, ApiError)

  const row = await db.prepare('SELECT * FROM auth_accounts WHERE username = ?').bind(username).first()
  if (action === 'login') {
    const candidate = await passwordVerifier(env, username, row?.salt || '00000000000000000000000000000000', data.proof)
    if (!matches(candidate, row?.verifier || '0'.repeat(64)) || !row) throw new ApiError(401, 'Check your username and password.')
    return send(await startSession(db, row, ApiError))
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
