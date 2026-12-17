export type Account = {
  id: string; username: string; salt: Uint8Array<ArrayBuffer>; verifier: Uint8Array<ArrayBuffer>
  recoveryHash?: string; sessionVersion?: string
}

const encoder = new TextEncoder()
const usernamePattern = /^[a-z0-9_-]{3,32}$/

export function normalizeUsername(value: string) {
  return value.trim().toLowerCase()
}

async function deriveVerifier(password: string, salt: Account['salt']) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, key, 256))
}

export async function passwordCredentials(password: string) {
  if (password.length < 10 || password.length > 128) throw new Error('Use a password between 10 and 128 characters.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return { salt, verifier: await deriveVerifier(password, salt) }
}

export async function passwordAccount(username: string, password: string): Promise<Account> {
  if (!usernamePattern.test(username)) throw new Error('Use 3–32 letters, numbers, underscores or hyphens for your username.')
  return { id: crypto.randomUUID(), username, ...await passwordCredentials(password) }
}

export async function checkPassword(account: Account, password: string) {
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

export function accountSession(account: Account) {
  return account.sessionVersion ? account.id + ':' + account.sessionVersion : account.id
}
