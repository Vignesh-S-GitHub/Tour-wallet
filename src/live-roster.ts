import type { Attachment, Person } from './model'
import { qrPhotoUrl, readQrPhoto } from './qr-photo'

const service = import.meta.env?.VITE_ROSTER_API || 'https://tourwallet-roster.vigneshshanmugam.workers.dev'
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const uuidCode = /^[A-Za-z0-9_-]{22}$/
const memberId = /^[A-Za-z0-9_-]{1,64}$/
const maxSnapshotBytes = 4_000_000

type EncryptedMember = { id: string; body: string }
export type PaymentRef = { id: string; version: string }
type Room = { snapshot: string; members: EncryptedMember[]; payments?: PaymentRef[] }
export type LiveRoster = { code: string; ownerToken?: string; memberToken?: string; accountAccess?: 'owner' | 'member'; published?: boolean; closed?: boolean }

let roomSession: string | undefined
export function setRoomSession(token?: string) { roomSession = token }
export function hasRoomAccess(room?: LiveRoster) { return Boolean(room?.accountAccess || room?.ownerToken || room?.memberToken) }
export function hasRoomOwnerAccess(room?: LiveRoster) { return room?.accountAccess === 'owner' || Boolean(room?.ownerToken) }

function base64(bytes: Uint8Array) {
  let value = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    value += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(value).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
function decodeBase64(value: string) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
}

export function newLiveRoster(forAccount: boolean): LiveRoster {
  const code = base64(crypto.getRandomValues(new Uint8Array(16)))
  return forAccount ? { code, accountAccess: 'owner' } : { code, ownerToken: base64(crypto.getRandomValues(new Uint8Array(32))) }
}
export function isLiveCode(value: string) {
  return uuidCode.test(value) && base64(decodeBase64(value)) === value
}
export async function liveRoomId(code: string) {
  if (!isLiveCode(code)) throw new Error('Enter a valid TourWallet trip code.')
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode('TourWallet/v2/' + code))
  return base64(new Uint8Array(hash))
}
async function endpoint(code: string, path: string) {
  return service.replace(/\/$/, '') + '/v2/rooms/' + await liveRoomId(code) + path
}
async function requestJson<T>(url: string, method: string, body?: unknown, roomToken?: string, accountToken?: string, serviceLabel = 'trip'): Promise<T> {
  if (!navigator.onLine) throw new Error(serviceLabel === 'account' ? 'Connect to the internet to manage your account.' : 'Go online to update the shared trip.')
  const headers = new Headers()
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  if (roomToken) headers.set('Authorization', 'Bearer ' + roomToken)
  if (accountToken) headers.set('X-TourWallet-Account', accountToken)
  let result: Response
  try {
    result = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12_000) })
  } catch { throw new Error('Could not reach the ' + serviceLabel + ' service. Check your connection and try again.') }
  const data = await result.json().catch(() => null)
  if (!result.ok || !data) throw Object.assign(new Error(data?.error || 'The ' + serviceLabel + ' service is temporarily unavailable.'), { status: result.status })
  return data as T
}

async function request<T>(code: string, path: string, method: string, body?: unknown, roomToken?: string, accountToken = roomSession) {
  return requestJson<T>(await endpoint(code, path), method, body, accountToken ? undefined : roomToken, accountToken)
}

export function accountRequest<T>(action: string, method: 'GET' | 'POST', body?: unknown, token?: string) {
  return requestJson<T>(service.replace(/\/$/, '') + '/v3/account/' + action, method, body, token, undefined, 'account')
}

const keyFor = (code: string) => crypto.subtle.importKey('raw', decodeBase64(code), 'AES-GCM', false, ['encrypt', 'decrypt'])
async function encrypt(key: CryptoKey, value: Uint8Array<ArrayBuffer>, field: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(field) }, key, value))
  const packed = new Uint8Array(12 + ciphertext.length)
  packed.set(iv)
  packed.set(ciphertext, 12)
  return base64(packed)
}
async function decrypt(key: CryptoKey, value: string, field: string) {
  const packed = decodeBase64(value)
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: packed.subarray(0, 12), additionalData: encoder.encode(field) }, key, packed.subarray(12)))
  } catch { throw new Error('This trip invitation could not be opened.') }
}

async function encodeMember(key: CryptoKey, member: Person): Promise<EncryptedMember> {
  const fields = { name: member.name, avatar: member.avatar }
  return { id: member.id, body: await encrypt(key, encoder.encode(JSON.stringify(fields)), 'member:' + member.id) }
}
async function decodeMembers(key: CryptoKey, members: EncryptedMember[]) {
  const people = new Map<string, Person>()
  for (const item of members) {
    if (!memberId.test(item.id) || Object.hasOwn(Object.prototype, item.id)) continue
    try {
      const { name, avatar } = JSON.parse(decoder.decode(await decrypt(key, item.body, 'member:' + item.id)))
      if (typeof name !== 'string' || !name.trim() || name.length > 50) continue
      const image = ['arun-128', 'kumar-128', 'ravi-128', 'vijay-128'].find(option => option === avatar)
      people.set(item.id, { id: item.id, name, avatar: image })
    } catch { continue }
  }
  return [...people.values()]
}

async function inflate(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  const reader = stream.getReader()
  const textDecoder = new TextDecoder('utf-8', { fatal: true })
  let total = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + textDecoder.decode()
    total += value.length
    if (total > maxSnapshotBytes) {
      await reader.cancel()
      throw new Error('This invitation is too large.')
    }
    text += textDecoder.decode(value, { stream: true })
  }
}

async function encodeSnapshot(key: CryptoKey, snapshot: string) {
  const stream = new Blob([snapshot]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  if (bytes.length > 970_000) throw new Error('This trip is too large for a short link. Share the invitation file instead.')
  return encrypt(key, bytes, 'snapshot')
}

export async function publishRoster(room: LiveRoster, snapshot: string, owner: string, members: Person[]) {
  const key = await keyFor(room.code)
  const body = { owner, snapshot: await encodeSnapshot(key, snapshot), members: await Promise.all(members.map(member => encodeMember(key, member))) }
  const data = await request<Room>(room.code, '', 'PUT', body, room.ownerToken)
  return decodeMembers(key, data.members)
}

export async function readInvitation(code: string, accountToken: string) {
  const key = await keyFor(code)
  const room = await request<Room>(code, '', 'GET', undefined, undefined, accountToken)
  return { snapshot: await inflate(await decrypt(key, room.snapshot, 'snapshot')), members: await decodeMembers(key, room.members) }
}
type EncryptedEdit = { sequence: number; operation: string; actor: string; body: string }

export async function fetchTripChanges(room: LiveRoster, after?: number) {
  const key = await keyFor(room.code)
  const data = await request<Room & { active: boolean; edits: EncryptedEdit[] }>(
    room.code, '/sync?after=' + (after ?? 0) + (after === undefined ? '&bootstrap=1' : ''), 'GET', undefined, room.ownerToken || room.memberToken)
  const edits = await Promise.all(data.edits.map(async ({ sequence, actor, operation, body }) => {
    let action: unknown
    try {
      action = JSON.parse(decoder.decode(await decrypt(key, body, 'edit:' + actor + ':' + operation)))
    } catch { /* An invalid change must not block later ones. */ }
    return { sequence, actor, action, operation }
  }))
  return { active: data.active, members: await decodeMembers(key, data.members), payments: data.payments || [],
    snapshot: data.snapshot && await inflate(await decrypt(key, data.snapshot, 'snapshot')), edits }
}

export async function startTripSync(room: LiveRoster, snapshot: string) {
  const body = { snapshot: await encodeSnapshot(await keyFor(room.code), snapshot) }
  await request(room.code, '/sync', 'PUT', body, room.ownerToken)
}

export async function publishTripChange(room: LiveRoster, actor: string, operation: string, after: number, action: unknown) {
  const body = await encrypt(await keyFor(room.code), encoder.encode(JSON.stringify(action)), 'edit:' + actor + ':' + operation)
  await request(room.code, '/sync', 'POST', { operation, after, body }, room.ownerToken || room.memberToken)
}

export async function openTripEvents(room: LiveRoster) {
  const token = roomSession ? 'account.' + roomSession : room.ownerToken || room.memberToken
  if (!token) throw new Error('Reopen your invitation to connect this browser.')
  return new WebSocket((await endpoint(room.code, '/events')).replace(/^http/, 'ws'), ['tourwallet', token])
}
export async function joinLiveRoster(code: string, member: Person, roomToken?: string, accountToken?: string) {
  const key = await keyFor(code)
  const roster = await request<Room>(code, '/members', 'POST', await encodeMember(key, member), roomToken, accountToken)
  const members = await decodeMembers(key, roster.members)
  if (!members.some(item => item.id === member.id)) throw new Error('Could not add you to the member list. Try the invitation again.')
  return members
}

export async function publishPayment(room: LiveRoster, member: Person, version: string, previous?: string) {
  let qr = member.qr
  const photo = qrPhotoUrl(qr)
  if (photo && qr && photo.length > 1_042_000) {
    const blob = await (await fetch(photo)).blob()
    qr = await readQrPhoto(new File([blob], qr.name, { type: qr.type }))
  }
  const body = await encrypt(await keyFor(room.code), encoder.encode(JSON.stringify({ upi: member.upi, qr })), 'payment:' + member.id)
  await request(room.code, '/payments/' + encodeURIComponent(member.id), 'PUT', { body, version, previous: previous || null }, room.ownerToken || room.memberToken)
}

export async function readPayment(room: LiveRoster, id: string) {
  const data = await request<{ version: string; body: string }>(room.code, '/payments/' + encodeURIComponent(id), 'GET', undefined, room.ownerToken || room.memberToken)
  const details = JSON.parse(decoder.decode(await decrypt(await keyFor(room.code), data.body, 'payment:' + id))) as { upi?: unknown; qr?: Attachment }
  const upi = typeof details.upi === 'string' && /^[a-zA-Z0-9._-]{2,128}@[a-zA-Z0-9.-]{2,64}$/.test(details.upi) ? details.upi : undefined
  const qr = qrPhotoUrl(details.qr) ? details.qr : undefined
  return { upi, qr, version: data.version }
}

export async function closeLiveRoster(room: LiveRoster) {
  await request(room.code, '', 'DELETE', undefined, room.ownerToken)
}
