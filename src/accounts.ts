import { accountRequest } from './live-roster'

export type LegacyAccount = {
  id: string; username: string; salt: Uint8Array<ArrayBuffer>; verifier: Uint8Array<ArrayBuffer>
  recoveryHash?: string; sessionVersion?: string
}

const encoder = new TextEncoder()

export function normalizeUsername(value: string) {
  return value.trim().toLowerCase()
}

async function deriveVerifier(password: string, salt: LegacyAccount['salt']) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, key, 256))
}

export async function passwordCredentials(password: string) {
  if (password.length < 10 || password.length > 128) throw new Error('Use a password between 10 and 128 characters.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return { salt, verifier: await deriveVerifier(password, salt) }
}

export async function checkPassword(account: LegacyAccount, password: string) {
  if (password.length > 128 || account.verifier?.length !== 32 || account.salt?.length !== 16) return false
  const verifier = await deriveVerifier(password, account.salt)
  let differences = 0
  for (let i = 0; i < verifier.length; i++) differences |= verifier[i] ^ account.verifier[i]
  return differences === 0
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function recoveryDigest(accountId: string, value: string) {
  if (value.length > 64) return undefined
  const code = value.replace(/[\s-]/g, '').toLowerCase()
  if (!/^[a-f0-9]{32}$/.test(code)) return undefined
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('TourWallet recovery:' + accountId + ':' + code))))
}

export async function issueRecoveryCode(accountId: string) {
  const raw = hex(crypto.getRandomValues(new Uint8Array(16)))
  return { code: raw.match(/.{4}/g)!.join('-').toUpperCase(), recoveryHash: (await recoveryDigest(accountId, raw))! }
}

export function accountSession(account: LegacyAccount) {
  return account.sessionVersion ? account.id + ':' + account.sessionVersion : account.id
}


export type CloudIdentity = { id: string; username: string; displayName: string; roomSeed: string; hasRecovery: boolean }
export type CloudSession = { account: CloudIdentity; token: string; expiresAt: number; recoveryCode?: string }
export type MigrationProof = { room: string; credential: string; seed?: string }

const sessionKey = 'tourwallet-cloud-session'
export function readCloudSession(): CloudSession | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) || 'null') as CloudSession | null
    if (value?.expiresAt && value.expiresAt > Date.now() && value.account?.id && value.token) return value
  } catch { /* A stale or invalid cache is ignored. */ }
}
export function saveCloudSession(session?: CloudSession) {
  if (session) {
    const { account, token, expiresAt } = session
    sessionStorage.setItem(sessionKey, JSON.stringify({ account, token, expiresAt }))
  } else sessionStorage.removeItem(sessionKey)
}

async function passwordProof(username: string, password: string, newPassword = false) {
  if (password.length > 128 || (newPassword && password.length < 10)) {
    throw new Error('Use a password between 10 and 128 characters.')
  }
  const salt = encoder.encode('TourWallet online password v1:' + username)
  return hex(await deriveVerifier(password, salt))
}

export async function cloudSignIn(username: string, password: string) {
  return accountRequest<CloudSession>('login', 'POST', { username, proof: await passwordProof(username, password) })
}

export async function cloudRegister(username: string, password: string, displayName: string, migration?: MigrationProof) {
  return accountRequest<CloudSession>('register', 'POST', { username, displayName, migration, proof: await passwordProof(username, password, true) })
}

export function cloudVerify(token: string) {
  return accountRequest<Pick<CloudSession, 'account' | 'expiresAt'>>('session', 'GET', undefined, token)
}

export function cloudSignOut(token: string) {
  return accountRequest('logout', 'POST', undefined, token)
}

export async function cloudRecovery(session: CloudSession, password: string) {
  return accountRequest<{ code: string }>('recovery', 'POST', { proof: await passwordProof(session.account.username, password) }, session.token)
}

export async function cloudReset(username: string, code: string, password: string) {
  return accountRequest<{ code: string; accountId: string }>('reset', 'POST', { username, code, proof: await passwordProof(username, password, true) })
}

export function cloudDisplayName(token: string, displayName: string) {
  return accountRequest('profile', 'POST', { displayName }, token)
}
