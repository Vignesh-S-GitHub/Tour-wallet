export type Account = { id: string; username: string; salt: Uint8Array<ArrayBuffer>; verifier: Uint8Array<ArrayBuffer> }

const encoder = new TextEncoder()
const usernamePattern = /^[a-z0-9_-]{3,32}$/

export function normalizeUsername(value: string) {
  return value.trim().toLowerCase()
}

async function deriveVerifier(password: string, salt: Account['salt']) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, key, 256))
}

export async function passwordAccount(username: string, password: string): Promise<Account> {
  if (!usernamePattern.test(username)) throw new Error('Use 3–32 letters, numbers, underscores or hyphens for your username.')
  if (password.length < 10 || password.length > 128) throw new Error('Use a password between 10 and 128 characters.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return { id: crypto.randomUUID(), username, salt, verifier: await deriveVerifier(password, salt) }
}

export async function checkPassword(account: Account, password: string) {
  if (password.length > 128) return false
  const verifier = await deriveVerifier(password, account.salt)
  let differences = 0
  for (let i = 0; i < verifier.length; i++) differences |= verifier[i] ^ account.verifier[i]
  return differences === 0
}
