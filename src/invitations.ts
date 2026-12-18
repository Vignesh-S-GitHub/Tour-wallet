import { isLiveCode, readInvitation } from './live-roster'
import { categories, rsvpOptions, type Activity, type Attachment, type Expense, type Meetup, type Payment, type Person, type Trip } from './model'

const maxFileBytes = 4_000_000
const maxLinkChars = 24_000
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/
const keyPattern = /^[a-f0-9-]{36}$/
const imageKeys = ['ooty-banner', 'munnar', 'goa', 'ooty-town', 'tea-garden', 'ooty-lake', 'road-trip']
const avatarKeys = ['arun-128', 'kumar-128', 'ravi-128', 'vijay-128']
type Invite = { version: 1; kind: 'invite'; key: string; trip: Trip; liveCode?: string }
type JoinReply = { version: 1; kind: 'reply'; key: string; tripId: string; traveler: Person }
export type Exchange = Invite | JoinReply

function invalid(): never {
  throw new Error('This TourWallet invitation or reply is invalid.')
}
const record = (data: unknown): Record<string, unknown> => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return invalid()
  return data as Record<string, unknown>
}
const list = (data: unknown, max: number): unknown[] => Array.isArray(data) && data.length <= max ? data : invalid()
const text = (data: unknown, max: number, min = 1): string =>
  typeof data === 'string' && data.length <= max && data.trim().length >= min ? data : invalid()
const identifier = (data: unknown) => typeof data === 'string' && idPattern.test(data) && !Object.hasOwn(Object.prototype, data) && data !== 'prototype' ? data : invalid()
const integer = (value: unknown, min = 0, max = 99_999_999_999): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : invalid()
const flag = (data: unknown) => typeof data === 'boolean' ? data : invalid()
const option = <T extends string>(data: unknown, choices: readonly T[]): T => choices.find(choice => choice === data) ?? invalid()
const date = (data: unknown) => {
  if (typeof data !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return invalid()
  const timestamp = Date.parse(data)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === data ? data : invalid()
}
function traveler(data: unknown): Person {
  const member = record(data)
  return { id: identifier(member.id), name: text(member.name, 50).trim(),
    avatar: avatarKeys.find(key => key === member.avatar), rsvp: member.rsvp === undefined ? undefined : option(member.rsvp, rsvpOptions) }
}

export function validatedMeetup(data: unknown): Meetup {
  const item = record(data)
  const location = text(item.location, 110).trim()
  const time = item.time === undefined ? undefined : text(item.time, 5)
  if (time !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return invalid()
  return { location, time }
}

const upiPattern = /^[A-Za-z0-9._-]{2,128}@[A-Za-z0-9.-]{2,64}$/

function backupAttachment(data: unknown, allowed: string[]): Attachment | undefined {
  if (data === undefined) return undefined
  const item = record(data)
  const type = option(item.type, allowed)
  const prefix = 'data:' + type + ';base64,'
  const content = text(item.data, 2_800_000)
  if (!content.startsWith(prefix) || !/^[A-Za-z0-9+/]+={0,2}$/.test(content.slice(prefix.length))) return invalid()
  return { type, data: content, name: text(item.name, 255) }
}

export function validatedTrip(data: unknown, local = false): Trip {
  const trip = record(data)
  const owner = identifier(trip.owner)
  const members = list(trip.members, 100).map(data => {
    const member = traveler(data)
    const original = record(data)
    if ((local || member.id === owner) && typeof original.upi === 'string' && upiPattern.test(original.upi)) member.upi = original.upi
    if (local) member.qr = backupAttachment(original.qr, ['image/png', 'image/jpeg', 'image/webp'])
    return member
  })
  const ids = new Set(members.map(member => member.id))
  const memberId = (value: unknown) => typeof value === 'string' && ids.has(value) ? value : invalid()
  if (ids.size !== members.length) return invalid()
  const start = date(trip.start), end = date(trip.end)
  const span = (Date.parse(end) - Date.parse(start)) / 86400000
  const budget = integer(trip.budget, 1)
  if (span < 0 || span > 364) return invalid()
  const expenses = list(trip.expenses, 5000).map((entry): Expense => {
    const item = record(entry)
    const amount = integer(item.amount, 1)
    const entries = Object.entries(record(item.shares)).map(([id, share]) => [memberId(id), integer(share)] as const)
    if (entries.reduce((sum, [, share]) => sum + share, 0) !== amount) return invalid()
    const weights = item.weights === undefined ? undefined : Object.fromEntries(
      Object.entries(record(item.weights)).map(([id, share]) => [memberId(id), integer(share)]))
    return { id: identifier(item.id), title: text(item.title, 80), category: option(item.category, categories), amount,
      payer: memberId(item.payer), kind: option(item.kind, local ? ['shared', 'fund', 'personal'] : ['shared', 'fund']), date: date(item.date),
      method: option(item.method, ['equal', 'selected', 'custom', 'percentage']), shares: Object.fromEntries(entries), weights,
      notes: local ? text(item.notes ?? '', 500, 0) : '',
      receipt: local ? backupAttachment(item.receipt, ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']) : undefined }
  })
  const payments = list(trip.payments, 5000).map((entry): Payment => {
    const item = record(entry)
    return { id: identifier(item.id), from: memberId(item.from), to: memberId(item.to), amount: integer(item.amount, 1),
      date: date(item.date), kind: option(item.kind, ['advance','settlement']), method: option(item.method, ['upi','cash','opening']),
      status: option(item.status, ['reported','confirmed']) }
  })
  const plan = list(trip.plan, 5000).map((entry): Activity => {
    const item = record(entry)
    const time = text(item.time, 5)
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return invalid()
    return { id: identifier(item.id), title: text(item.title, 80), day: integer(item.day, 1, 365), time, location: text(item.location, 110, 0),
      cost: integer(item.cost), details: text(item.details, 500, 0), done: flag(item.done),
      image: imageKeys.find(key => key === item.image), kind: option(item.kind, ['Activity','Hotel','Transport']) }
  })
  for (const items of [expenses, payments, plan]) if (new Set(items.map(item => item.id)).size !== items.length) return invalid()
  return { id: identifier(trip.id), name: text(trip.name, 64), destination: text(trip.destination, 80), start, end,
    budget, emergency: integer(trip.emergency, 0, budget), contribution: integer(trip.contribution), owner: memberId(trip.owner),
    members, completed: flag(trip.completed), image: option(trip.image, imageKeys.slice(0, 3)), expenses, payments, plan,
    meetup: trip.meetup === undefined ? undefined : validatedMeetup(trip.meetup) }
}

export function inviteFor(trip: Trip, key: string): Invite {
  const invite: Invite = { version: 1, kind: 'invite', key, trip: validatedTrip({ ...trip,
    expenses: trip.expenses.filter(item => item.kind !== 'personal'),
  }) }
  if (new Blob([JSON.stringify(invite)]).size > maxFileBytes) throw new Error('The trip is too large to send in one invitation.')
  return invite
}
export function replyFor(trip: Trip, member: Person): JoinReply {
  if (!trip.shareKey) throw new Error('This trip has no invitation to reply to.')
  return { version: 1, kind: 'reply', key: trip.shareKey, tripId: trip.id, traveler: traveler(member) }
}

export function parseExchange(source: string): Exchange {
  if (source.length > maxFileBytes) return invalid()
  let data: unknown
  try { data = JSON.parse(source) } catch { return invalid() }
  const value = record(data)
  if (value.version !== 1 || typeof value.key !== 'string' || !keyPattern.test(value.key)) return invalid()
  if (value.kind === 'invite') return { version: 1, kind: 'invite', key: value.key, trip: validatedTrip(value.trip) }
  if (value.kind === 'reply') return { version: 1, kind: 'reply', key: value.key, tripId: identifier(value.tripId), traveler: traveler(value.traveler) }
  return invalid()
}

export async function exchangeLink(data: Exchange) {
  if (typeof CompressionStream === 'undefined') return ''
  const compressed = new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer())
  if (bytes.length > 16_000) return ''
  const token = btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '')
  const url = new URL(location.pathname, location.origin)
  url.hash = '/join?share=' + token
  return url.href.length <= maxLinkChars ? url.href : ''
}

export function liveInvitationLink(code: string) {
  const url = new URL(location.pathname, location.origin)
  url.hash = '/j/' + code
  return url.href
}
export function invitationToken(hash: string) {
  if (hash.startsWith('#/j/')) return hash.slice(4)
  if (!hash.startsWith('#/join?')) return ''
  return new URLSearchParams(hash.slice(7)).get('share') || ''
}

export function tokenFromLink(value: string) {
  if (isLiveCode(value)) return value
  if (value.length > maxLinkChars) return invalid()
  try {
    const url = new URL(value)
    if (!/^https?:$/.test(url.protocol)) return invalid()
    return invitationToken(url.hash) || invalid()
  } catch {
    return invalid()
  }
}

export async function exchangeFromToken(token: string, accountToken?: string): Promise<Exchange> {
  if (isLiveCode(token)) {
    if (!accountToken) throw new Error('Sign in to open this invitation.')
    const { snapshot, members } = await readInvitation(token, accountToken)
    const data = parseExchange(snapshot)
    if (data.kind !== 'invite') return invalid()
    data.trip.members = mergeRoster(data.trip.members, members)
    return { ...data, liveCode: token }
  }
  if (token.length > maxLinkChars || !/^[A-Za-z0-9_-]+$/.test(token)) return invalid()
  if (typeof DecompressionStream === 'undefined') throw new Error('Open a compatible browser or use an invitation file.')
  try {
    const bytes = Uint8Array.from(atob(token.replaceAll('-','+').replaceAll('_','/')), char => char.charCodeAt(0))
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let size = 0
    let source = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxFileBytes) {
        await reader.cancel()
        return invalid()
      }
      source += decoder.decode(value, { stream: true })
    }
    return parseExchange(source + decoder.decode())
  } catch { return invalid() }
}

export async function exchangeFromFile(file: File) {
  if (file.size > maxFileBytes) return invalid()
  return parseExchange(await file.text())
}

export function mergeRoster(existing: Person[], members: Person[]) {
  const people = new Map(existing.map(member => [member.id, member]))
  for (const member of members) {
    const saved = people.get(member.id)
    if (!saved) people.set(member.id, member)
  }
  return [...people.values()]
}
