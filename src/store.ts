import Dexie, { type Table } from 'dexie'
import { create } from 'zustand'
import { checkPassword, normalizeUsername, passwordAccount, type Account } from './accounts'
import { inviteFor, mergeRoster, replyFor, type Exchange } from './invitations'
import { closeLiveRoster, derivePaymentToken, fetchRoster, joinLiveRoster, newLiveRoster, newPaymentSeed, publishPayment, publishRoster, readPayment, type PaymentRef } from './live-roster'
import { qrPhotoUrl } from './qr-photo'
import { paymentLimit } from './finance'
import { type Activity, type Attachment, type Expense, type Payment, type Person, type Trip, uid } from './model'

type TripFields = Pick<Trip, 'name' | 'destination' | 'start' | 'end' | 'budget' | 'emergency' | 'contribution' | 'completed' | 'image'>
type Action =
  | { type: 'create'; value: Trip }
  | { type: 'trip'; value: TripFields }
  | { type: 'expense'; value: Expense }
  | { type: 'delete_expense'; value: string }
  | { type: 'activity'; value: Activity }
  | { type: 'delete_activity'; value: string }
  | { type: 'profile'; value: Person }
  | { type: 'add_member'; value: Person }
  | { type: 'report'; value: Payment }
  | { type: 'confirm'; value: string }
  | { type: 'withdraw'; value: string }
type Profile = { id: string; name: string; theme: 'light' | 'dark'; active: string; paymentSeed?: string }
type Identity = Pick<Account, 'id' | 'username'>
type StoredTrip = Trip & { workspace: string }
type State = { ready: boolean; trips: Trip[]; profile: Profile; account?: Identity; online: boolean }
const isLegacyDemo = (trip: Trip & { demo?: boolean }) => trip.demo === true
const guestKey = 'profile'
const sessionKey = 'tourwallet-account'
const accountKey = (id: string) => 'account:' + id
const defaultProfile = (id: string, name = 'Guest'): Profile => ({ id, name, theme: 'light', active: '' })

class LocalDatabase extends Dexie {
  workspaceTrips!: Table<StoredTrip, [string, string]>
  accounts!: Table<Account, string>
  settings!: Table<{ key: string; value: Profile }, string>
  constructor() {
    super('tourwallet-v1')
    this.version(1).stores({ trips: 'id', outbox: 'id,trip,order', settings: 'key' })
    this.version(2).upgrade(transaction => transaction.table<Trip, string>('trips').filter(isLegacyDemo).delete())
    this.version(3).stores({ workspaceTrips: '[workspace+id],workspace', accounts: 'id,&username' }).upgrade(async transaction => {
      const settings = transaction.table<{ key: string; value: Profile }, string>('settings')
      const guest = (await settings.get(guestKey))?.value || defaultProfile(uid())
      await settings.put({ key: guestKey, value: guest })
      const old = await transaction.table<Trip, string>('trips').toArray()
      await transaction.table<StoredTrip>('workspaceTrips').bulkAdd(old.map(trip => ({ ...trip, workspace: guest.id })))
    })
    this.version(4).stores({ trips: null, outbox: null })
  }
}
const db = new LocalDatabase()
export const useStore = create<State>(() => ({
  ready: false, trips: [], profile: defaultProfile(''), online: navigator.onLine,
}))
const visibleTrips = (workspace: string) => db.workspaceTrips.where('workspace').equals(workspace)

const upsert = <T extends {id: string}>(items: T[], value: T) => items.some(item => item.id === value.id) ? items.map(item => item.id === value.id ? value : item) : [...items, value]

function update(trip: Trip, action: Action): Trip {
  switch (action.type) {
    case 'create': return action.value
    case 'trip': return { ...trip, ...action.value }
    case 'expense': return { ...trip, expenses: upsert(trip.expenses, action.value) }
    case 'delete_expense': return { ...trip, expenses: trip.expenses.filter(item => item.id !== action.value) }
    case 'activity': return { ...trip, plan: upsert(trip.plan, action.value) }
    case 'delete_activity': return { ...trip, plan: trip.plan.filter(item => item.id !== action.value) }
    case 'add_member': return { ...trip, members: upsert(trip.members, action.value) }
    case 'profile': {
      const saved = trip.members.find(member => member.id === action.value.id)
      const { name, upi, qr } = action.value
      const changed = (saved?.upi || '') !== (upi || '') || saved?.qr?.data !== qr?.data
      const pendingPayment = changed ? uid() : saved?.pendingPayment
      return { ...trip, members: upsert(trip.members, { ...saved, id: action.value.id, name, upi, qr, pendingPayment }) }
    }
    case 'report': return { ...trip, payments: upsert(trip.payments, action.value) }
    case 'confirm': return { ...trip, payments: trip.payments.map(item => item.id === action.value ? { ...item, status: 'confirmed' } : item) }
    case 'withdraw': return { ...trip, payments: trip.payments.filter(item => item.id !== action.value) }
  }
}

function validate(trip: Trip, actor: string, action: Action) {
  if (!trip.members.some(member => member.id === actor)) throw new Error('Join this trip to make changes.')
  if (action.type === 'trip' && actor !== trip.owner) throw new Error('Only the organizer can edit the trip.')
  if (action.type === 'add_member') {
    if (actor !== trip.owner) throw new Error('Only the organizer can add travelers.')
    if (trip.members.length >= 100) throw new Error('A trip can include up to 100 travelers.')
    if (trip.members.some(member => member.name.toLowerCase() === action.value.name.toLowerCase())) throw new Error('That name is already on the trip.')
  }
  if (action.type === 'profile' && actor !== action.value.id) throw new Error('You can edit your own payment profile.')
  if (action.type === 'expense' || action.type === 'delete_expense') {
    const old = trip.expenses.find(item => item.id === (action.type === 'expense' ? action.value.id : action.value))
    const payer = action.type === 'expense' ? action.value.payer : old?.payer
    if (actor !== trip.owner && (payer !== actor || old && old.payer !== actor)) throw new Error('Only the payer or organizer can change this expense.')
  }
  if (action.type === 'report') {
    const payment = action.value
    if (!trip.members.some(member => member.id === payment.to) || !trip.members.some(member => member.id === payment.from)) throw new Error('Both payment participants must belong to this trip.')
    const ownFunding = payment.kind === 'advance' && payment.method === 'opening' && actor === trip.owner && payment.from === actor && payment.to === actor
    if (actor !== payment.from && !(actor === payment.to && payment.method === 'cash')) throw new Error('Only the sender or cash recipient can record this payment.')
    if (payment.amount <= 0 || payment.amount > paymentLimit(trip, payment.kind, payment.from, payment.to)) throw new Error('Enter an amount within the outstanding balance.')
    if (!ownFunding && payment.status !== 'reported') throw new Error('The recipient must confirm the payment.')
  }
  if (action.type === 'confirm' || action.type === 'withdraw') {
    const payment = trip.payments.find(item => item.id === action.value && item.status === 'reported')
    if (!payment) throw new Error('This report is no longer pending.')
    if (action.type === 'confirm' && payment.to !== actor) throw new Error('Only the recipient can confirm receipt.')
    if (action.type === 'withdraw' && payment.to !== actor && payment.from !== actor) throw new Error('Only the payer or recipient can withdraw this report.')
    if (action.type === 'confirm') {
      const withoutReport = { ...trip, payments: trip.payments.filter(item => item.id !== payment.id) }
      if (payment.amount > paymentLimit(withoutReport, payment.kind, payment.from, payment.to, true)) throw new Error('The outstanding balance changed. Withdraw this report and review the amount.')
    }
  }
}

async function refresh(workspace = useStore.getState().profile.id) {
  const entries = await visibleTrips(workspace).toArray()
  const trips = entries.map(({ workspace: _workspace, ...trip }) => trip)
  if (useStore.getState().profile.id === workspace) useStore.setState({ trips })
}

export async function setProfile(change: Partial<Omit<Profile, 'id'>>) {
  const { account, profile } = useStore.getState()
  const key = account ? accountKey(account.id) : guestKey
  const next = await db.transaction('rw', db.settings, async () => {
    const saved = (await db.settings.get(key))?.value || profile
    const value = { ...saved, ...change }
    await db.settings.put({ key, value })
    return value
  })
  if (useStore.getState().profile.id === profile.id) useStore.setState({ profile: next })
}

async function openWorkspace(account?: Identity) {
  const key = account ? accountKey(account.id) : guestKey
  const profile = await db.transaction('rw', db.settings, async () => {
    const saved = await db.settings.get(key)
    if (saved) return saved.value
    const value = defaultProfile(account?.id || uid(), account?.username)
    await db.settings.add({ key, value })
    return value
  })
  useStore.setState({ account, profile, trips: [] })
  await refresh(profile.id)
}

export async function start() {
  const session = sessionStorage.getItem(sessionKey)
  const account = session ? await db.accounts.get(session) : undefined
  await openWorkspace(account && { id: account.id, username: account.username })
  useStore.setState({ ready: true })
}

export async function useAccount(mode: 'register' | 'login', value: string, password: string) {
  const username = normalizeUsername(value)
  let account: Account
  if (mode === 'register') {
    account = await passwordAccount(username, password)
    try { await db.accounts.add(account) }
    catch (error) {
      if (error instanceof Error && error.name === 'ConstraintError') throw new Error('That username is already registered on this device.')
      throw error
    }
  } else {
    const found = await db.accounts.where('username').equals(username).first()
    if (!found || !await checkPassword(found, password)) throw new Error('Check your username and password. Accounts are created on this device.')
    account = found
  }
  sessionStorage.setItem(sessionKey, account.id)
  await openWorkspace({ id: account.id, username: account.username })
}

export async function signOut() {
  sessionStorage.removeItem(sessionKey)
  await openWorkspace()
}

export async function commit(trip: Trip, action: Action) {
  const workspace = useStore.getState().profile.id
  if (action.type === 'add_member') {
    const latest = await db.workspaceTrips.get([workspace, trip.id])
    if (latest?.liveRoster?.published) {
      validate(latest, workspace, action)
      const { members } = await joinLiveRoster(latest.liveRoster.code, action.value)
      await saveRoster(workspace, trip.id, latest.liveRoster.code, members)
      return
    }
  }
  await db.transaction('rw', db.workspaceTrips, async () => {
    const current = await db.workspaceTrips.get([workspace, trip.id])
    if (!current && action.type !== 'create') throw new Error('This trip is no longer available.')
    if (current && action.type === 'create') throw new Error('This trip already exists.')
    const latest = current || trip
    validate(latest, workspace, action)
    await db.workspaceTrips.put({ ...update(latest, action), workspace })
  })
  await refresh(workspace)
  if (action.type === 'profile' && navigator.onLine) {
    const current = await db.workspaceTrips.get([workspace, trip.id])
    const room = current?.liveRoster
    if (room?.published && (room.ownerToken || room.memberToken)) void syncTripMembers(workspace, trip.id, room.code).catch(() => {})
  }
}
export async function createTrip(trip: Trip) {
  await commit(trip, { type: 'create', value: trip })
  await setProfile({ active: trip.id })
}

export async function deleteTrip(id: string) {
  const { account, profile } = useStore.getState()
  const key = account ? accountKey(account.id) : guestKey
  const entry = await db.workspaceTrips.get([profile.id, id])
  if (entry?.owner === profile.id && entry.liveRoster?.published && entry.liveRoster.ownerToken) {
    await closeLiveRoster(entry.liveRoster)
  }
  const active = await db.transaction('rw', db.workspaceTrips, db.settings, async () => {
    await db.workspaceTrips.delete([profile.id, id])
    const saved = await db.settings.get(key)
    if (!saved || saved.value.active !== id) return undefined
    const next = (await visibleTrips(profile.id).first())?.id || ''
    await db.settings.put({ ...saved, value: { ...saved.value, active: next } })
    return next
  })
  if (active !== undefined && useStore.getState().profile.id === profile.id) {
    useStore.setState(({ profile: current }) => ({ profile: { ...current, active } }))
  }
  await refresh(profile.id)
}

export async function shareTrip(id: string): Promise<Exchange> {
  const workspace = useStore.getState().profile.id
  return db.transaction('rw', db.workspaceTrips, async () => {
    const trip = await db.workspaceTrips.get([workspace, id])
    if (!trip) throw new Error('This trip is no longer available.')
    if (trip.owner !== workspace) {
      const member = trip.members.find(member => member.id === workspace)
      if (!member) throw new Error('Join this trip first.')
      return replyFor(trip, member)
    }
    if (trip.completed) throw new Error('This trip is complete.')
    const key = trip.shareKey || uid()
    const invite = inviteFor(trip, key)
    if (!trip.shareKey) await db.workspaceTrips.update([workspace, id], { shareKey: key })
    return invite
  })
}

export async function publishTrip(id: string, data: Extract<Exchange, { kind: 'invite' }>) {
  const workspace = useStore.getState().profile.id
  const room = await db.transaction('rw', db.workspaceTrips, async () => {
    const trip = await db.workspaceTrips.get([workspace, id])
    if (!trip || trip.owner !== workspace || trip.completed) throw new Error('Only the organizer of an open trip can share it.')
    if (trip.liveRoster?.ownerToken) return trip.liveRoster
    const liveRoster = newLiveRoster()
    await db.workspaceTrips.update([workspace, id], { liveRoster })
    return liveRoster
  })
  const members = await publishRoster(room, JSON.stringify(data), data.trip.owner, data.trip.members)
  await db.transaction('rw', db.workspaceTrips, async () => {
    const current = await db.workspaceTrips.get([workspace, id])
    if (!current || current.liveRoster?.code !== room.code) return
    await db.workspaceTrips.update([workspace, id], { liveRoster: { ...room, published: true }, members: mergeRoster(current.members, members) })
  })
  await refresh(workspace)
  return room.code
}

async function saveRoster(workspace: string, id: string, code: string, members: Person[]) {
  const changed = await db.transaction('rw', db.workspaceTrips, async () => {
    const trip = await db.workspaceTrips.get([workspace, id])
    if (trip?.liveRoster?.code !== code) return false
    const merged = mergeRoster(trip.members, members)
    if (merged.length === trip.members.length) return false
    await db.workspaceTrips.update([workspace, id], { members: merged })
    return true
  })
  if (changed) await refresh(workspace)
}
async function syncPaymentProfiles(workspace: string, id: string, code: string, payments: PaymentRef[]) {
  const trip = await db.workspaceTrips.get([workspace, id])
  const room = trip?.liveRoster
  if (!trip || !room?.published || room.code !== code) return
  const refs = new Map(payments.map(ref => [ref.id, ref.version]))
  const self = trip.members.find(member => member.id === workspace)
  const previous = refs.get(workspace)
  if (self && (room.ownerToken || room.memberToken) &&
      (self.pendingPayment || (!self.paymentVersion && !previous && (self.upi || qrPhotoUrl(self.qr))))) {
    const version = self.pendingPayment || uid()
    await publishPayment(room, self, version, previous)
    await db.transaction('rw', db.workspaceTrips, async () => {
      const current = await db.workspaceTrips.get([workspace, id])
      const member = current?.members.find(item => item.id === workspace)
      if (current?.liveRoster?.code !== code || !member || member.pendingPayment !== self.pendingPayment ||
          member.paymentVersion !== self.paymentVersion) return
      await db.workspaceTrips.update([workspace, id], {
        members: upsert(current.members, { ...member, paymentVersion: version, pendingPayment: undefined }),
      })
    })
    refs.set(workspace, version)
  }
  const changes = trip.members.filter(member =>
    refs.has(member.id) && refs.get(member.id) !== member.paymentVersion &&
    (member.id !== workspace || (!member.pendingPayment && previous === refs.get(workspace))))
  if (changes.length) {
    for (let offset = 0; offset < changes.length; offset += 4) {
      const batch = await Promise.allSettled(changes.slice(offset, offset + 4).map(async member =>
        ({ member, details: await readPayment(code, member.id) })))
      await db.transaction('rw', db.workspaceTrips, async () => {
        const current = await db.workspaceTrips.get([workspace, id])
        if (current?.liveRoster?.code !== code) return
        let members = current.members
        for (const result of batch) {
          if (result.status !== 'fulfilled') continue
          const { details, member } = result.value
          const saved = members.find(item => item.id === member.id)
          if (!saved || saved.paymentVersion !== member.paymentVersion ||
              (saved.id === workspace && saved.pendingPayment)) continue
          members = upsert(members, { ...saved, upi: details.upi, qr: details.qr, paymentVersion: details.version })
        }
        if (members !== current.members) await db.workspaceTrips.update([workspace, id], { members })
      })
    }
    await refresh(workspace)
  }
}

export async function syncTripMembers(workspace: string, id: string, code: string) {
  try {
    const roster = await fetchRoster(code)
    await saveRoster(workspace, id, code, roster.members)
    await syncPaymentProfiles(workspace, id, code, roster.payments)
  } catch (error) {
    if ((error as { status?: number }).status === 404) {
      await db.transaction('rw', db.workspaceTrips, async () => {
        const trip = await db.workspaceTrips.get([workspace, id])
        if (trip?.liveRoster?.code !== code || trip.owner === workspace) return
        const members = trip.members.map(member => member.id !== workspace && member.paymentVersion ?
          { ...member, qr: undefined, upi: undefined, paymentVersion: undefined } : member)
        await db.workspaceTrips.update([workspace, id], { members, liveRoster: { ...trip.liveRoster, published: false } })
      })
      await refresh(workspace)
    }
    throw error
  }
}

async function paymentToken(code: string) {
  const { account, profile } = useStore.getState()
  const key = account ? accountKey(account.id) : guestKey
  const seed = await db.transaction('rw', db.settings, async () => {
    const saved = await db.settings.get(key)
    if (saved?.value.paymentSeed) return saved.value.paymentSeed
    const paymentSeed = newPaymentSeed()
    await db.settings.put({ key, value: { ...(saved?.value || profile), paymentSeed } })
    return paymentSeed
  })
  return derivePaymentToken(seed, code)
}

function verifyInvitation(existing: Trip, invitation: Extract<Exchange, { kind: 'invite' }>, workspace: string) {
  if (existing.owner !== invitation.trip.owner || (existing.owner !== workspace && existing.shareKey !== invitation.key)) {
    throw new Error('This invitation does not match the trip on your device.')
  }
  if (existing.liveRoster?.published && invitation.liveCode && existing.liveRoster.code !== invitation.liveCode) {
    throw new Error('This trip already uses a different shared invitation.')
  }
}

export async function joinTrip(exchange: Extract<Exchange, { kind: 'invite' }>, name: string) {
  const workspace = useStore.getState().profile.id
  const source = exchange.trip
  const existing = await db.workspaceTrips.get([workspace, source.id])
  if (existing) verifyInvitation(existing, exchange, workspace)
  if (source.completed && !existing) throw new Error('This trip is complete.')
  const known = existing?.members.find(member => member.id === workspace) || source.members.find(member => member.id === workspace)
  const member = known || { id: workspace, name }
  if (!known && source.members.length >= 100) throw new Error('This trip is full.')
  if (!known && source.members.some(item => item.name.toLowerCase() === name.toLowerCase())) throw new Error('Choose a name that is not already on this trip.')
  const code = exchange.liveCode
  const token = code ? await paymentToken(code) : undefined
  const joined = code ? await joinLiveRoster(code, member, token) : { members: upsert(source.members, member), paymentAuthorized: false }
  await db.transaction('rw', db.workspaceTrips, async () => {
    const current = await db.workspaceTrips.get([workspace, source.id])
    if (current) verifyInvitation(current, exchange, workspace)
    if (current && !code) return
    const liveRoster = code ? { code, published: true, ownerToken: current?.liveRoster?.ownerToken,
      memberToken: joined.paymentAuthorized ? token : current?.liveRoster?.memberToken } : undefined
    await db.workspaceTrips.put({ ...(current || source), members: mergeRoster(current?.members || source.members, joined.members),
      workspace, shareKey: exchange.key, liveRoster })
  })
  await refresh(workspace)
  return source.id
}

export async function acceptTraveler(exchange: Extract<Exchange, { kind: 'reply' }>) {
  const workspace = useStore.getState().profile.id
  const trip = await db.workspaceTrips.get([workspace, exchange.tripId])
  if (!trip || trip.owner !== workspace || trip.shareKey !== exchange.key) throw new Error('Open this reply in the workspace that sent the invitation.')
  if (trip.members.some(member => member.id === exchange.traveler.id)) return trip.id
  if (trip.completed) throw new Error('This trip is complete.')
  await commit(trip, { type: 'add_member', value: exchange.traveler })
  return trip.id
}

window.addEventListener('online', () => useStore.setState({ online: true }))
window.addEventListener('offline', () => useStore.setState({ online: false }))

function rekey(trip: Trip, old: string, next: string): Trip {
  const id = (value: string) => value === old ? next : value
  const remap = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([from, amount]) => [id(from), amount]))
  return { ...trip, liveRoster: old === next ? trip.liveRoster : undefined, owner: id(trip.owner), members: trip.members.map(member => ({ ...member, id: id(member.id) })),
    expenses: trip.expenses.map(expense => ({ ...expense, payer: id(expense.payer), shares: remap(expense.shares), weights: expense.weights && remap(expense.weights) })),
    payments: trip.payments.map(payment => ({ ...payment, to: id(payment.to), from: id(payment.from) })) }
}
export async function attachmentUrl(file: Attachment) {
  const prefix = 'data:' + file.type + ';base64,'
  if (['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type) && file.data?.startsWith(prefix)) return file.data
  throw new Error('This attachment is unavailable on this device.')
}
function fileData(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not open this file.'))
    reader.readAsDataURL(file)
  })
}
export async function readAttachment(file: File | undefined): Promise<Attachment | undefined> {
  if (!file?.size) return undefined
  if (!['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type) || file.size > 2 * 1024 * 1024) {
    throw new Error('Choose a supported PNG, JPEG, WebP or PDF file up to 2 MB.')
  }
  return { name: file.name, type: file.type, data: await fileData(file) }
}
export async function backup() {
  const owner = useStore.getState().profile.id
  const trips = (await visibleTrips(owner).toArray()).map(({ workspace: _workspace, ...trip }) => trip)
  return { version: 1, owner, trips }
}
export async function restore(file: File) {
  const data = JSON.parse(await file.text()) as Awaited<ReturnType<typeof backup>>
  if (!data || data.version !== 1 || typeof data.owner !== 'string' || !Array.isArray(data.trips) ||
    data.trips.some(trip => !trip?.id || typeof trip.name !== 'string' || !Array.isArray(trip.members) ||
      !Array.isArray(trip.expenses) || !Array.isArray(trip.payments) || !Array.isArray(trip.plan) ||
      !Number.isSafeInteger(trip.budget) || !trip.members.some(member => member.id === data.owner))) throw new Error('Choose a valid TourWallet JSON backup.')
  const workspace = useStore.getState().profile.id
  const copies = data.trips.filter(trip => !isLegacyDemo(trip)).map(trip => rekey(trip, data.owner, workspace))
  const imported = await db.transaction('rw', db.workspaceTrips, async () => {
    let count = 0
    for (const trip of copies) {
      if (await db.workspaceTrips.get([workspace, trip.id])) continue
      await db.workspaceTrips.add({ ...trip, workspace })
      count++
    }
    return count
  })
  await refresh(workspace)
  return imported
}
