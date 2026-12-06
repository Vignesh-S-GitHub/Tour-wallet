import Dexie, { type Table } from 'dexie'
import { create } from 'zustand'
import { createClient } from '@supabase/supabase-js'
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
type Job = { id: string; trip: string; actor: string; action: Action; order: number }
type Profile = { id: string; name: string; theme: 'light' | 'dark'; active: string }
type State = {
  ready: boolean; trips: Trip[]; profile: Profile; cloudUser?: string; linked: boolean
  sync: string; pending: number; lastError: string; online: boolean
}
const isLegacyDemo = (trip: Trip & { demo?: boolean }) => trip.demo === true

class LocalDatabase extends Dexie {
  trips!: Table<Trip, string>
  outbox!: Table<Job, string>
  settings!: Table<{ key: string; value: Profile }, string>
  constructor() {
    super('tourwallet-v1')
    this.version(1).stores({ trips: 'id', outbox: 'id,trip,order', settings: 'key' })
    this.version(2).upgrade(transaction => transaction.table<Trip, string>('trips').filter(isLegacyDemo).delete())
  }
}
const db = new LocalDatabase()
export const useStore = create<State>(() => ({
  ready: false, trips: [], profile: { id: '', name: 'Guest', theme: 'light', active: '' },
  linked: false, sync: 'On this device', pending: 0, lastError: '', online: navigator.onLine,
}))
const endpoint = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
export const cloud = endpoint && key ? createClient(endpoint, key) : undefined
type RemoteTrip = { id: string; data: Trip }

const upsert = <T extends {id: string}>(items: T[], value: T) => items.some(item => item.id === value.id) ? items.map(item => item.id === value.id ? value : item) : [...items, value]

function update(trip: Trip, action: Action): Trip {
  switch (action.type) {
    case 'create': return action.value
    case 'trip': return { ...trip, ...action.value }
    case 'expense': return { ...trip, expenses: upsert(trip.expenses, action.value) }
    case 'delete_expense': return { ...trip, expenses: trip.expenses.filter(item => item.id !== action.value) }
    case 'activity': return { ...trip, plan: upsert(trip.plan, action.value) }
    case 'delete_activity': return { ...trip, plan: trip.plan.filter(item => item.id !== action.value) }
    case 'add_member':
    case 'profile': return { ...trip, members: upsert(trip.members, action.value) }
    case 'report': return { ...trip, payments: upsert(trip.payments, action.value) }
    case 'confirm': return { ...trip, payments: trip.payments.map(item => item.id === action.value ? { ...item, status: 'confirmed' } : item) }
    case 'withdraw': return { ...trip, payments: trip.payments.filter(item => item.id !== action.value) }
  }
}

function validate(trip: Trip, actor: string, action: Action) {
  if (!trip.members.some(member => member.id === actor)) throw new Error('Join this trip to make changes.')
  if (action.type === 'trip' && actor !== trip.owner) throw new Error('Only the organizer can edit the trip.')
  if (action.type === 'add_member') {
    if ((cloud && !trip.localOnly) || actor !== trip.owner) throw new Error('Members join shared trips using an invitation.')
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

async function refresh() {
  const [trips, pending] = await Promise.all([db.trips.toArray(), db.outbox.count()])
  useStore.setState({ trips, pending })
}
export async function setProfile(change: Partial<Profile>) {
  const profile = { ...useStore.getState().profile, ...change }
  useStore.setState({ profile })
  await db.settings.put({ key: 'profile', value: profile })
}
export async function start() {
  const item = await db.settings.get('profile')
  await setProfile(item?.value || { id: uid() })
  localStorage.removeItem('tourwallet-demo-member')
  await refresh()
  useStore.setState({ ready: true })
  if (cloud) {
    cloud.auth.onAuthStateChange(() => window.setTimeout(() => void synchronize(), 0))
    await synchronize()
    window.setInterval(() => void synchronize(), 45_000)
  }
}
export async function commit(trip: Trip, action: Action) {
  const actor = useStore.getState().profile.id
  await db.transaction('rw', db.trips, db.outbox, async () => {
    const latest = action.type === 'create' ? trip : await db.trips.get(trip.id)
    if (!latest) throw new Error('This trip is no longer available.')
    validate(latest, actor, action)
    await db.trips.put(update(latest, action))
    if (cloud && !latest.localOnly) {
      const prior = await db.outbox.orderBy('order').last()
      await db.outbox.put({ id: uid(), trip: trip.id, actor, action, order: Math.max(Date.now(), (prior?.order || 0) + 1) })
    }
  })
  await refresh()
  void synchronize()
}
export async function createTrip(trip: Trip) {
  const value = cloud ? trip : { ...trip, localOnly: true }
  await commit(value, { type: 'create', value })
  await setProfile({ active: trip.id })
}
export function canDeleteTrip(trip: Trip, actor: string) {
  return trip.owner === actor && (!cloud || Boolean(trip.localOnly))
}
export async function deleteTrip(id: string) {
  const actor = useStore.getState().profile.id
  const active = await db.transaction('rw', db.trips, db.outbox, db.settings, async () => {
    const trip = await db.trips.get(id)
    if (!trip) return undefined
    if (!canDeleteTrip(trip, actor)) throw new Error('Only the organizer can delete a trip saved on this device.')
    await db.trips.delete(id)
    await db.outbox.where('trip').equals(id).delete()

    const saved = await db.settings.get('profile')
    if (!saved || saved.value.active !== id) return undefined
    const next = (await db.trips.toCollection().first())?.id || ''
    await db.settings.put({ ...saved, value: { ...saved.value, active: next } })
    return next
  })
  if (active !== undefined) useStore.setState(({ profile }) => ({ profile: { ...profile, active } }))
  await refresh()
}
function rekey(trip: Trip, old: string, next: string): Trip {
  const id = (value: string) => value === old ? next : value
  const remap = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([from, amount]) => [id(from), amount]))
  return { ...trip, owner: id(trip.owner), members: trip.members.map(member => ({ ...member, id: id(member.id) })),
    expenses: trip.expenses.map(expense => ({ ...expense, payer: id(expense.payer), shares: remap(expense.shares), weights: expense.weights && remap(expense.weights) })),
    payments: trip.payments.map(payment => ({ ...payment, to: id(payment.to), from: id(payment.from) })) }
}
let authRequest: Promise<string> | undefined
async function authenticate() {
  if (!cloud) throw new Error('Shared trips need a configured Supabase project.')
  const client = cloud
  authRequest ??= (async () => {
    const current = await client.auth.getSession()
    if (current.error) throw current.error
    const session = current.data.session
    const response = session ? undefined : await client.auth.signInAnonymously()
    if (response?.error) throw response.error
    const user = session?.user || response?.data.user
    if (!user) throw new Error('Guest sign-in is unavailable.')
    useStore.setState({ cloudUser: user.id, linked: user.is_anonymous === false })
    return user.id
  })().finally(() => { authRequest = undefined })
  return authRequest
}

async function uploadAttachment(trip: string, file: Attachment | undefined, attachmentId: string, actor: string) {
  if (!cloud || !file?.data) return file
  const path = trip + '/' + actor + '/' + attachmentId
  const response = await fetch(file.data)
  const { error } = await cloud.storage.from('tourwallet-files').upload(path, await response.blob(), { contentType: file.type, upsert: true })
  if (error) throw error
  return { ...file, path, data: undefined }
}
export async function attachmentUrl(file: Attachment) {
  if (file.data) return file.data
  if (!file.path || !cloud) throw new Error('This attachment is unavailable offline.')
  const { data, error } = await cloud.storage.from('tourwallet-files').createSignedUrl(file.path, 60)
  if (error) throw error
  return data.signedUrl
}
async function cacheAttachment(file: Attachment | undefined, previous?: Attachment) {
  if (!file?.path || file.data || !cloud) return file
  if (previous?.path === file.path && previous.data) return { ...file, data: previous.data }
  const { data, error } = await cloud.storage.from('tourwallet-files').download(file.path)
  if (error) return file
  return { ...file, data: await fileData(data) }
}
async function cacheTrip(trip: Trip, previous?: Trip) {
  const [members, expenses] = await Promise.all([
    Promise.all(trip.members.map(async member => ({ ...member, qr: await cacheAttachment(member.qr, previous?.members.find(item => item.id === member.id)?.qr) }))),
    Promise.all(trip.expenses.map(async expense => ({ ...expense, receipt: await cacheAttachment(expense.receipt, previous?.expenses.find(item => item.id === expense.id)?.receipt) }))),
  ])
  return { ...trip, members, expenses }
}
let syncing = false
let rerun = false
let realtimeUser = ''
async function synchronize() {
  if (!cloud || !navigator.onLine) return
  if (syncing) { rerun = true; return }
  syncing = true
  useStore.setState({ sync: 'Syncing…' })
  try {
    const remoteId = await authenticate()
    const localActor = useStore.getState().profile.id
    if (realtimeUser !== remoteId) {
      realtimeUser = remoteId
      cloud.channel('trip-updates-' + remoteId).on('postgres_changes', { event: '*', schema: 'public', table: 'tw_trips' }, () => void synchronize()).subscribe()
    }
    const failures = new Map<string, string>()
    for (const job of await db.outbox.orderBy('order').toArray()) {
      if (failures.has(job.trip)) continue
      try {
        if (job.actor !== localActor) throw new Error('A queued edit belongs to another profile.')
        let action = job.action
        if (action.type === 'create') action = { ...action, value: rekey(action.value, localActor, remoteId) }
        if (action.type === 'expense') {
          const value = action.value
          const id = (item: string) => item === localActor ? remoteId : item
          const shares = Object.fromEntries(Object.entries(value.shares).map(([member, amount]) => [id(member), amount]))
          const weights = value.weights && Object.fromEntries(Object.entries(value.weights).map(([member, amount]) => [id(member), amount]))
          action = { ...action, value: { ...value, payer: id(value.payer), shares, weights, receipt: await uploadAttachment(job.trip, value.receipt, job.id, remoteId) } }
        }
        if (action.type === 'profile') action = { ...action, value: { ...action.value, id: remoteId, qr: await uploadAttachment(job.trip, action.value.qr, job.id, remoteId) } }
        if (action.type === 'report') action = { ...action, value: { ...action.value,
          from: action.value.from === localActor ? remoteId : action.value.from, to: action.value.to === localActor ? remoteId : action.value.to } }
        const { error } = await cloud.rpc('tw_apply', { trip_id: job.trip, operation_id: job.id, action })
        if (error) throw error
        await db.outbox.delete(job.id)
      } catch (cause) {
        failures.set(job.trip, (cause as { message?: string })?.message || 'An update could not sync.')
      }
    }
    const { data, error } = await cloud.from('tw_trips').select('id,data')
    if (error) throw error
    const rows = await Promise.all((data as RemoteTrip[]).map(async row => cacheTrip(rekey(row.data, remoteId, localActor), await db.trips.get(row.id))))
    await db.transaction('rw', db.trips, db.outbox, async () => {
      const unsent = new Set((await db.outbox.toArray()).map(job => job.trip))
      for (const row of rows) if (!unsent.has(row.id)) await db.trips.put(row)
    })
    await refresh()
    const firstFailure = failures.values().next().value
    useStore.setState({ sync: firstFailure ? 'Sync paused for a trip' : 'Synced', lastError: firstFailure || '' })
  } catch (error) {
    useStore.setState({ sync: 'Sync paused', lastError: error instanceof Error ? error.message : String((error as {message?: string}).message || 'Check your connection and configuration.') })
  } finally {
    syncing = false
    if (rerun) { rerun = false; void synchronize() }
  }
}
window.addEventListener('online', () => { useStore.setState({ online: true }); void synchronize() })
window.addEventListener('offline', () => useStore.setState({ online: false }))
export const retrySync = synchronize
export async function joinTrip(code: string, name: string) {
  const local = (await db.trips.toArray()).find(trip => trip.code === code)
  if (local && local.members.some(member => member.id === useStore.getState().profile.id)) return local.id
  const client = cloud
  if (!client || !navigator.onLine) throw new Error('Joining a shared trip requires internet access and a configured Supabase project.')
  const remoteId = await authenticate()
  const { data, error } = await client.rpc('tw_join', { invite: code, display_name: name })
  if (error) throw error
  const profile = useStore.getState().profile
  const trip = rekey(data as Trip, remoteId, profile.id)
  await db.trips.put(trip)
  await refresh()
  void synchronize()
  return trip.id
}
export async function linkGoogle() {
  if (!cloud) throw new Error('Google linking requires a configured Supabase project.')
  await authenticate()
  const redirectTo = location.origin + location.pathname
  const { error } = await cloud.auth.linkIdentity({ provider: 'google', options: { redirectTo } })
  if (error) throw error
}
export async function signInGoogle() {
  if (!cloud) throw new Error('Google sign-in requires a configured Supabase project.')
  if (await db.trips.count()) {
    throw new Error('This device has trips. Link its guest profile to preserve them.')
  }
  const redirectTo = location.origin + location.pathname
  const { error } = await cloud.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } })
  if (error) throw error
}
function fileData(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not open this file.'))
    reader.readAsDataURL(file)
  })
}
export async function readAttachment(file: File | undefined, qr = false): Promise<Attachment | undefined> {
  if (!file?.size) return undefined
  if (!['image/png', 'image/jpeg', 'image/webp', ...(qr ? [] : ['application/pdf'])].includes(file.type) || file.size > 2 * 1024 * 1024) {
    throw new Error('Choose a supported PNG, JPEG, WebP' + (qr ? '' : ' or PDF') + ' file up to 2 MB.')
  }
  return { name: file.name, type: file.type, data: await fileData(file) }
}
export async function backup() {
  return { version: 1, owner: useStore.getState().profile.id, trips: await db.trips.toArray() }
}
export async function restore(file: File) {
  const data = JSON.parse(await file.text()) as Awaited<ReturnType<typeof backup>>
  if (data.version !== 1 || typeof data.owner !== 'string' || !Array.isArray(data.trips) ||
    data.trips.some(trip => !trip.id || typeof trip.name !== 'string' || !Array.isArray(trip.members) ||
      !Array.isArray(trip.expenses) || !Array.isArray(trip.payments) || !Array.isArray(trip.plan) ||
      !Number.isSafeInteger(trip.budget) || !trip.members.some(member => member.id === data.owner))) throw new Error('Choose a valid TourWallet JSON backup.')
  const profile = useStore.getState().profile
  const copies = data.trips.filter(trip => !isLegacyDemo(trip)).map(trip => rekey(trip, data.owner, profile.id))
  const imported = await db.transaction('rw', db.trips, async () => {
    let count = 0
    for (const trip of copies) {
      if (await db.trips.get(trip.id)) continue
      await db.trips.add(trip)
      count++
    }
    return count
  })
  await refresh()
  return imported
}
