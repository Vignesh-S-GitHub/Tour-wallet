import { accountRequest } from './live-roster'

const encoder = new TextEncoder()
const sessionKey = 'tourwallet-cloud-session'
const signupKey = 'tourwallet-pending-signup'
const usernamePattern = /^[a-z0-9_-]{3,32}$/
const commonPasswords = new Set(['password12345678', '123456789012345', '1234567890123456', 'qwertyuiopasdfgh', 'abcdefghijklmnop'])
export const passwordHint = 'Use 15–128 characters. A few unrelated words work well.'
export type CloudIdentity = { id: string; username: string; displayName: string }
export type CloudSession = { account: CloudIdentity; token: string; expiresAt: number; recoveryCode?: string }

export function checkedUsername(value: string) {
  const username = value.trim().toLowerCase()
  if (!usernamePattern.test(username)) throw new Error('Use 3–32 letters, numbers, underscores or hyphens for your username.')
  return username
}

export function readCloudSession(): CloudSession | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) || 'null') as CloudSession | null
    if (value?.expiresAt && value.expiresAt > Date.now() && value.account?.id && value.token) return value
  } catch { /* A stale or invalid cache is ignored. */ }
}
export function saveCloudSession(session?: CloudSession) {
  if (session) {
    const { id, username, displayName } = session.account
    sessionStorage.setItem(sessionKey, JSON.stringify({ account: { id, username, displayName }, token: session.token, expiresAt: session.expiresAt }))
  } else sessionStorage.removeItem(sessionKey)
}

async function passwordProof(username: string, password: string, newPassword = false) {
  const length = Array.from(password).length
  if (newPassword) {
    if (length < 15 || length > 128) throw new Error(passwordHint)
    const normalized = password.trim().toLowerCase()
    if (!normalized || normalized === username || commonPasswords.has(normalized) || /^(.)\1+$/su.test(normalized)) {
      throw new Error('Choose a less predictable password.')
    }
  } else if (!length || length > 128) {
    throw new Error('Enter your password, up to 128 characters.')
  }
  const salt = encoder.encode('TourWallet online password v1:' + username)
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bytes = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, key, 256))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

function signupAttempt(username: string) {
  const stored = sessionStorage.getItem(signupKey)?.split(':')
  if (stored?.[0] === username && Number(stored[1]) > Date.now() && /^[A-Za-z0-9_-]{43}$/.test(stored[2] || '')) return stored[2]
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const key = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  sessionStorage.setItem(signupKey, username + ':' + (Date.now() + 14 * 60_000) + ':' + key)
  return key
}

export async function cloudSignIn(username: string, password: string) {
  return accountRequest<CloudSession>('login', 'POST', { username, proof: await passwordProof(username, password) })
}

export async function cloudRegister(username: string, password: string, displayName: string) {
  const proof = await passwordProof(username, password, true)
  const payload = { username, displayName, signupKey: signupAttempt(username), proof }
  const send = () => accountRequest<CloudSession>('register', 'POST', payload)
  try { return await send() }
  catch (error) {
    const status = (error as { status?: number })?.status
    if (!navigator.onLine || (status !== undefined && status < 500)) throw error
    return send()
  }
}

export function clearSignupAttempt() { sessionStorage.removeItem(signupKey) }

export function cloudVerify(token: string) {
  return accountRequest<Pick<CloudSession, 'account' | 'expiresAt'>>('session', 'GET', undefined, token)
}

export function cloudSignOut(token: string) {
  return accountRequest('logout', 'POST', undefined, token)
}

export async function cloudRecovery(session: CloudSession, password: string) {
  return accountRequest<{ code: string }>('recovery', 'POST', { proof: await passwordProof(session.account.username, password) }, session.token)
}

export async function cloudDelete(session: CloudSession, password: string) {
  return accountRequest<{ deleted: true }>('delete', 'POST', { confirm: true, proof: await passwordProof(session.account.username, password) }, session.token)
}

export async function cloudReset(username: string, code: string, password: string) {
  return accountRequest<{ code: string; accountId: string }>('reset', 'POST', { username, code, proof: await passwordProof(username, password, true) })
}

export function cloudDisplayName(token: string, displayName: string) {
  return accountRequest('profile', 'POST', { displayName }, token)
}
