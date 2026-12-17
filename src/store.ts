import Dexie, { type Table } from 'dexie'
import { create } from 'zustand'
import { accountSession, checkPassword, cloudDisplayName, cloudRecovery, cloudRegister, cloudReset, cloudSignIn, cloudSignOut, cloudVerify,
  issueRecoveryCode, normalizeUsername, passwordCredentials, readCloudSession, recoveryDigest, saveCloudSession,
  type CloudIdentity, type CloudSession, type LegacyAccount, type MigrationProof } from './accounts'
import { inviteFor, mergeRoster, parseExchange, replyFor, validatedTrip, type Exchange } from './invitations'
import { closeLiveRoster, derivePaymentToken, fetchTripChanges, joinLiveRoster, newLiveRoster, newPaymentSeed, publishPayment, publishRoster, publishTripChange, readPayment, liveRoomId, startTripSync, type PaymentRef } from './live-roster'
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
  | { type: 'member_name'; value: string }
  | { type: 'report'; value: Payment }
  | { type: 'confirm'; value: string }
  | { type: 'withdraw'; value: string }
type Profile = { id: string; name: string; displayName?: string; theme: 'light' | 'dark'; active: string; paymentSeed?: string }
type Identity = Pick<CloudIdentity, 'id' | 'username'> & { cloud?: boolean }
type StoredTrip = Trip & { workspace: string }
type State = { ready: boolean; trips: Trip[]; profile: Profile; account?: Identity; online: boolean; hasLegacyAccounts: boolean }
const isLegacyDemo = (trip: Trip & { demo?: boolean; example?: boolean }) => trip.demo === true || trip.example === true
const guestKey = 'profile'
const legacySessionKey = 'tourwallet-account-v2'
export const welcomeKey = 'tourwallet-welcomed-v2'
const accountKey = (id: string) => 'account:' + id
const defaultProfile = (id: string, name = 'Guest'): Profile => ({ id, name, theme: 'light', active: '' })

class LocalDatabase extends Dexie {
  workspaceTrips!: Table<StoredTrip, [string, string]>
  accounts!: Table<LegacyAccount, string>
  settings!: Table<{ key: string; value: Profile }, string>
  constructor() {
    super('tourwallet-v2')
    this.version(1).stores({ workspaceTrips: '[workspace+id],workspace', accounts: 'id,&username', settings: 'key' })
  }
}
const db = new LocalDatabase()
let cloudSession: CloudSession | undefined
let sessionCheck: Promise<void> | undefined
export const useStore = create<State>(() => ({
  ready: false, trips: [], profile: defaultProfile(''), online: navigator.onLine, hasLegacyAccounts: false,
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
    case 'member_name': return trip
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
    if (trip.payments.some(item => item.id === payment.id)) throw new Error('This payment has already been recorded.')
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

export function profileName(profile: Profile, account?: Identity) {
  if (profile.displayName) return profile.displayName
  if (profile.name === 'Guest' || profile.name === account?.username) return ''
  return profile.name
}

function checkedDisplayName(value: string) {
  const name = value.trim()
  if (!name || name.length > 50) throw new Error('Enter a name of up to 50 characters.')
  return name
}

export async function setDisplayName(value: string) {
  const name = checkedDisplayName(value)
  const session = cloudSession
  if (session) {
    await cloudDisplayName(session.token, name)
    if (cloudSession?.token !== session.token) return
    cloudSession = { ...session, account: { ...session.account, displayName: name } }
    saveCloudSession(cloudSession)
  }
  await setProfile({ displayName: name, name })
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

async function openWorkspace(account?: Identity, displayName?: string, roomSeed?: string) {
  const key = account ? accountKey(account.id) : guestKey
  const profile = await db.transaction('rw', db.settings, async () => {
    const saved = await db.settings.get(key)
    if (saved && (!displayName || saved.value.displayName === displayName && saved.value.paymentSeed === roomSeed)) return saved.value
    const base = saved?.value || defaultProfile(account?.id || uid(), account?.username)
    const value = displayName ? { ...base, displayName, name: displayName, paymentSeed: roomSeed } : base
    await db.settings.put({ key, value })
    return value
  })
  useStore.setState({ account, profile, trips: [] })
  await refresh(profile.id)
}

async function openCloudWorkspace(session: CloudSession) {
  const { account } = session
  await openWorkspace({ id: account.id, username: account.username, cloud: true }, account.displayName, account.roomSeed)
}

function rememberSession(session?: CloudSession) {
  cloudSession = session
  saveCloudSession(session)
}

export function validateAccountSession() {
  if (!cloudSession || !navigator.onLine) return Promise.resolve()
  if (sessionCheck) return sessionCheck
  const session = cloudSession
  sessionCheck = (async () => {
    try {
      const fresh = await cloudVerify(session.token)
      if (cloudSession?.token !== session.token) return
      rememberSession({ ...fresh, token: session.token })
      if (useStore.getState().profile.displayName !== fresh.account.displayName) {
        await setProfile({ displayName: fresh.account.displayName, name: fresh.account.displayName })
      }
    } catch (error) {
      if (errorStatus(error) === 401 && cloudSession?.token === session.token) {
        rememberSession()
        await openWorkspace()
      }
    }
  })().finally(() => { sessionCheck = undefined })
  return sessionCheck
}

const errorStatus = (error: unknown) => (error as { status?: number })?.status

async function clearRetiredWorkspace() {
  sessionStorage.removeItem('tourwallet-account')
  localStorage.removeItem('tourwallet-welcomed')
  await new Promise<void>((resolve, reject) => {
    const removal = indexedDB.deleteDatabase('tourwallet-v1')
    removal.onsuccess = () => resolve()
    // An older tab can delay deletion. It never shares the new database.
    removal.onblocked = () => resolve()
    removal.onerror = () => reject(removal.error)
  })
}

export async function start() {
  await clearRetiredWorkspace()
  const session = readCloudSession()
  if (session) {
    rememberSession(session)
    await openCloudWorkspace(session)
    if (navigator.onLine) await validateAccountSession()
  } else {
    rememberSession()
    const legacy = sessionStorage.getItem(legacySessionKey)
    const row = legacy ? await db.accounts.get(legacy.split(':', 1)[0]) : undefined
    const account = row && accountSession(row) === legacy ? { id: row.id, username: row.username } : undefined
    if (!account) sessionStorage.removeItem(legacySessionKey)
    await openWorkspace(account)
  }
  useStore.setState({ ready: true, hasLegacyAccounts: (await db.accounts.count()) > 0 })
}

async function migrationProof(legacy: LegacyAccount): Promise<MigrationProof | undefined> {
  const [trips, saved] = await Promise.all([visibleTrips(legacy.id).toArray(), db.settings.get(accountKey(legacy.id))])
  const live = trips.map(trip => trip.liveRoster).filter(room => room?.published && !room.closed)
  const room = live.find(candidate => candidate?.memberToken) || live.find(candidate => candidate?.ownerToken)
  const credential = room?.memberToken || room?.ownerToken
  if (room && credential) return { room: await liveRoomId(room.code), credential, seed: saved?.value.paymentSeed }
}

async function moveLocalWorkspace(previous: string, next: string) {
  await db.transaction('rw', db.workspaceTrips, db.settings, db.accounts, async () => {
    if (previous !== next) {
      const mapId = (id: string) => id === previous ? next : id
      const mapShares = (items: Record<string, number>) => Object.fromEntries(Object.entries(items).map(([id, value]) => [mapId(id), value]))
      const trips = await visibleTrips(previous).toArray()
      for (const trip of trips) {
        await db.workspaceTrips.add({ ...trip, workspace: next, owner: mapId(trip.owner), liveRoster: undefined, shareKey: undefined, sharedSequence: undefined,
          members: trip.members.map(member => ({ ...member, id: mapId(member.id) })),
          expenses: trip.expenses.map(expense => ({ ...expense, payer: mapId(expense.payer), shares: mapShares(expense.shares),
            weights: expense.weights && mapShares(expense.weights) })),
          payments: trip.payments.map(payment => ({ ...payment, from: mapId(payment.from), to: mapId(payment.to) })) })
        await db.workspaceTrips.delete([previous, trip.id])
      }
      const saved = await db.settings.get(accountKey(previous))
      if (saved) {
        await db.settings.put({ key: accountKey(next), value: { ...saved.value, id: next } })
        await db.settings.delete(accountKey(previous))
      }
    }
    await db.accounts.delete(previous)
  })
}

export async function useAccount(mode: 'register' | 'login', value: string, password: string, name = '') {
  const username = normalizeUsername(value)
  const legacy = await db.accounts.where('username').equals(username).first()
  let session: CloudSession
  if (mode === 'register') {
    if (legacy) throw new Error('Sign in with your existing password to move this account online.')
    session = await cloudRegister(username, password, checkedDisplayName(name))
  } else {
    try {
      session = await cloudSignIn(username, password)
    } catch (error) {
      if (errorStatus(error) !== 401 || !legacy || !await checkPassword(legacy, password)) throw error
      const saved = (await db.settings.get(accountKey(legacy.id)))?.value
      const displayName = (saved && profileName(saved, legacy)) || username
      session = await cloudRegister(username, password, displayName, await migrationProof(legacy))
      await moveLocalWorkspace(legacy.id, session.account.id)
      useStore.setState({ hasLegacyAccounts: (await db.accounts.count()) > 0 })
    }
  }
  sessionStorage.removeItem(legacySessionKey)
  rememberSession(session)
  await openCloudWorkspace(session)
  return session.recoveryCode
}

export async function openLegacyAccount(value: string, password: string) {
  const row = await db.accounts.where('username').equals(normalizeUsername(value)).first()
  if (!row || !await checkPassword(row, password)) throw new Error('Check the username and password for this browser’s account.')
  if (cloudSession) await signOut()
  sessionStorage.setItem(legacySessionKey, accountSession(row))
  await openWorkspace({ id: row.id, username: row.username })
}

export async function setRecoveryCode(password: string) {
  if (!cloudSession) {
    const identity = useStore.getState().account
    const legacy = identity && await db.accounts.get(identity.id)
    if (!legacy || !await checkPassword(legacy, password)) throw new Error('Enter the current password for this account.')
    const recovery = await issueRecoveryCode(legacy.id)
    await db.accounts.update(legacy.id, { recoveryHash: recovery.recoveryHash })
    return recovery.code
  }
  return (await cloudRecovery(cloudSession, password)).code
}

export async function resetAccountPassword(value: string, code: string, password: string) {
  const username = normalizeUsername(value)
  try {
    const reset = await cloudReset(username, code, password)
    if (cloudSession?.account.id === reset.accountId) await signOut()
    return reset.code
  } catch (error) {
    if (errorStatus(error) !== 401) throw error
    const legacy = await db.accounts.where('username').equals(username).first()
    if (!legacy?.recoveryHash || await recoveryDigest(legacy.id, code) !== legacy.recoveryHash) throw error
    const [credentials, recovery] = await Promise.all([passwordCredentials(password), issueRecoveryCode(legacy.id)])
    await db.transaction('rw', db.accounts, async () => {
      const saved = await db.accounts.get(legacy.id)
      if (!saved || saved.recoveryHash !== legacy.recoveryHash) throw error
      await db.accounts.update(legacy.id, { ...credentials, recoveryHash: recovery.recoveryHash, sessionVersion: uid() })
    })
    if (useStore.getState().account?.id === legacy.id) await signOut()
    return recovery.code
  }
}

export async function sharingCredential() {
  if (!cloudSession || cloudSession.expiresAt <= Date.now()) throw new Error('Sign in to open this invitation.')
  return cloudSession.token
}

export async function signOut() {
  const session = cloudSession
  rememberSession()
  sessionStorage.removeItem(legacySessionKey)
  await openWorkspace()
  if (session && navigator.onLine) await cloudSignOut(session.token).catch(() => {})
}

const sharedActions = new Set(['trip', 'expense', 'delete_expense', 'activity', 'delete_activity', 'report', 'confirm', 'withdraw', 'member_name'])
const tripFields = ({ name, destination, start, end, budget, emergency, contribution, completed, image }: Trip): TripFields =>
  ({ name, destination, start, end, budget, emergency, contribution, completed, image })

function applyShared(trip: Trip, actor: string, action: Action) {
  if (!sharedActions.has(action.type)) throw new Error('Invalid trip change.')
  validate(trip, actor, action)
  if (action.type === 'member_name') {
    const name = action.value.trim()
    if (!name || name.length > 50 || trip.members.some(member => member.id !== actor && member.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('Choose a different display name for this trip.')
    }
    return { ...trip, members: trip.members.map(member => member.id === actor ? { ...member, name } : member) }
  }
  const changed = update(trip, action.type === 'trip' ? { type: 'trip', value: tripFields({ ...trip, ...action.value }) } : action)
  const canonical = inviteFor(changed, trip.shareKey!).trip
  const privateById = new Map(trip.expenses.filter(item => item.kind !== 'personal').map(item => [item.id, item]))
  return { ...trip, ...tripFields(canonical), plan: canonical.plan, payments: canonical.payments,
    expenses: [...canonical.expenses.map(item => ({ ...item, notes: privateById.get(item.id)?.notes || '',
      receipt: privateById.get(item.id)?.receipt, weights: item.weights || privateById.get(item.id)?.weights })),
      ...trip.expenses.filter(item => item.kind === 'personal' && !canonical.expenses.some(shared => shared.id === item.id))] }
}

const tripWork = new Map<string, Promise<unknown>>()
function serializeTrip<T>(workspace: string, id: string, task: () => Promise<T>): Promise<T> {
  const key = workspace + ':' + id
  const result = (tripWork.get(key) || Promise.resolve()).catch(() => {}).then(task)
  const settled = result.catch(() => {})
  tripWork.set(key, settled)
  void settled.then(() => { if (tripWork.get(key) === settled) tripWork.delete(key) })
  return result
}

async function commitShared(workspace: string, trip: Trip, action: Action) {
  const room = trip.liveRoster!
  if (!room.ownerToken && !room.memberToken) throw new Error('This older membership can read updates. Use the organizer’s invite in a new workspace to edit.')
  if (!navigator.onLine) throw new Error('Go online to save changes to the shared trip.')
  const operation = uid()
  let change = action
  if (action.type === 'expense') {
    const { notes: _notes, receipt: _receipt, ...value } = action.value
    change = { type: 'expense', value: { ...value, notes: '' } }
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    await pullTrip(workspace, trip.id, room.code)
    const latest = await db.workspaceTrips.get([workspace, trip.id])
    if (latest?.sharedSequence === undefined) throw new Error('The organizer needs to open this trip once to enable shared editing.')
    applyShared(latest, workspace, change)
    try {
      await publishTripChange(room, workspace, operation, latest.sharedSequence, change)
    } catch (error) {
      if ((error as { status?: number }).status === 409 && attempt < 3) continue
      throw error
    }
    await pullTrip(workspace, trip.id, room.code)
    return
  }
}

export function commit(trip: Trip, action: Action) {
  const workspace = useStore.getState().profile.id
  return serializeTrip(workspace, trip.id, () => saveAction(workspace, trip, action))
}

async function saveAction(workspace: string, trip: Trip, action: Action) {
  const current = await db.workspaceTrips.get([workspace, trip.id])
  if (current?.liveRoster?.published) {
    if (action.type === 'add_member') {
      validate(current, workspace, action)
      if (!current.liveRoster.ownerToken) throw new Error('Only the organizer can add travelers.')
      const { members } = await joinLiveRoster(current.liveRoster.code, action.value, current.liveRoster.ownerToken)
      await saveRoster(workspace, trip.id, current.liveRoster.code, members)
      return
    }
    const oldExpense = action.type === 'expense' || action.type === 'delete_expense' ?
      current.expenses.find(item => item.id === (typeof action.value === 'string' ? action.value : action.value.id)) : undefined
    if (action.type === 'expense' && action.value.kind === 'personal' && oldExpense && oldExpense.kind !== 'personal') {
      await commitShared(workspace, current, { type: 'delete_expense', value: action.value.id })
    } else if (action.type === 'expense' && action.value.kind !== 'personal') {
      await commitShared(workspace, current, action)
      await db.transaction('rw', db.workspaceTrips, async () => {
        const latest = await db.workspaceTrips.get([workspace, trip.id])
        const saved = latest?.expenses.find(item => item.id === action.value.id)
        if (!latest || !saved) return
        const { notes, receipt } = action.value
        await db.workspaceTrips.update([workspace, trip.id], { expenses: upsert(latest.expenses, { ...saved, notes, receipt }) })
      })
      await refresh(workspace)
      return
    } else if (action.type === 'delete_expense' ? oldExpense?.kind !== 'personal' :
      sharedActions.has(action.type) && action.type !== 'expense') {
      await commitShared(workspace, current, action)
      return
    } else if (action.type === 'profile' && (current.liveRoster.ownerToken || current.liveRoster.memberToken) &&
      current.members.find(member => member.id === workspace)?.name !== action.value.name) {
      await commitShared(workspace, current, { type: 'member_name', value: action.value.name })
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
  await syncTripMembers(workspace, id, room.code)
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
        ({ member, details: await readPayment(room, member.id) })))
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

function hasLocalRecords(current: Trip, next: Trip) {
  const comparable = (trip: Trip) => {
    const snapshot = inviteFor(trip, trip.shareKey!).trip
    return [snapshot.expenses, snapshot.plan, snapshot.payments]
  }
  try {
    const shared = comparable(next)
    return comparable(current).some((items, index) => {
      const records = new Map(shared[index].map(item => [item.id, JSON.stringify(item)]))
      return items.some(item => records.get(item.id) !== JSON.stringify(item))
    })
  } catch { return true }
}

async function pullTrip(workspace: string, id: string, code: string): Promise<void> {
  const saved = await db.workspaceTrips.get([workspace, id])
  const room = saved?.liveRoster
  if (!saved || !room?.published || room.code !== code) return
  const changes = await fetchTripChanges(room, saved.sharedSequence)
  if (!changes.active && room.ownerToken && saved.shareKey) {
    await startTripSync(room, JSON.stringify(inviteFor(saved, saved.shareKey)))
    return pullTrip(workspace, id, code)
  }
  if (!changes.active) {
    await saveRoster(workspace, id, code, changes.members)
    await syncPaymentProfiles(workspace, id, code, changes.payments).catch(() => {})
    return
  }
  const snapshot = changes.snapshot ? parseExchange(changes.snapshot) : undefined
  const base = snapshot?.kind === 'invite' && snapshot.trip.id === id && snapshot.trip.owner === saved.owner ? snapshot.trip : undefined
  if (saved.sharedSequence === undefined && !base) throw new Error('The shared trip could not be loaded.')
  if (base || changes.edits.length || changes.members.length !== saved.members.length ||
      changes.members.some((member, index) => saved.members[index]?.id !== member.id)) {
    await db.transaction('rw', db.workspaceTrips, async () => {
      const current = await db.workspaceTrips.get([workspace, id])
      if (!current || current.liveRoster?.code !== code || current.sharedSequence !== saved.sharedSequence) return
      const currentMembers = new Map(current.members.map(member => [member.id, member]))
      let next: StoredTrip = { ...current, members: changes.members.map(member => currentMembers.get(member.id) || member) }
      if (base) {
        const prior = new Map(current.expenses.map(item => [item.id, item]))
        next = { ...next, ...tripFields(base), plan: base.plan, payments: base.payments,
          expenses: [...base.expenses.map(item => ({ ...item, notes: prior.get(item.id)?.notes || '', receipt: prior.get(item.id)?.receipt,
            weights: item.weights || prior.get(item.id)?.weights })),
            ...current.expenses.filter(item => item.kind === 'personal')], sharedSequence: 0 }
      }
      for (const edit of changes.edits) {
        if (edit.sequence !== (next.sharedSequence ?? 0) + 1) throw new Error('The shared trip has missing changes. Try again.')
        try { next = { ...next, ...applyShared(next, edit.actor, edit.action as Action) } } catch { /* Ignore unauthorized or malformed changes. */ }
        next.sharedSequence = edit.sequence
      }
      if (base && current.owner !== workspace && hasLocalRecords(current, next)) {
        const members = current.members.map(({ pendingPayment: _pending, paymentVersion: _version, ...member }) => member)
        await db.workspaceTrips.add({ ...current, id: uid(), name: current.name.slice(0, 46) + ' (local copy)', members,
          liveRoster: undefined, shareKey: undefined, sharedSequence: undefined })
      }
      await db.workspaceTrips.put(next)
    })
    await refresh(workspace)
  }
  if (changes.edits.length === 50) return pullTrip(workspace, id, code)
  await syncPaymentProfiles(workspace, id, code, changes.payments).catch(() => {})
}

export function syncTripMembers(workspace: string, id: string, code: string) {
  return serializeTrip(workspace, id, () => syncLiveTrip(workspace, id, code))
}

async function syncLiveTrip(workspace: string, id: string, code: string) {
  try {
    await pullTrip(workspace, id, code)
  } catch (error) {
    if ((error as { status?: number }).status === 404) {
      await db.transaction('rw', db.workspaceTrips, async () => {
        const trip = await db.workspaceTrips.get([workspace, id])
        if (trip?.liveRoster?.code !== code || trip.owner === workspace) return
        const members = trip.members.map(member => member.id !== workspace && member.paymentVersion ?
          { ...member, qr: undefined, upi: undefined, paymentVersion: undefined } : member)
        await db.workspaceTrips.update([workspace, id], { members, liveRoster: { ...trip.liveRoster, published: false, closed: true } })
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
  const { account, profile } = useStore.getState()
  if (exchange.liveCode && !account?.cloud) throw new Error('Sign in to join this invitation.')
  const workspace = profile.id
  const source = exchange.trip
  const existing = await db.workspaceTrips.get([workspace, source.id])
  if (existing) {
    verifyInvitation(existing, exchange, workspace)
    if (existing.owner === workspace) return existing.id
  }
  if (source.completed && !existing) throw new Error('This trip is complete.')
  const known = existing?.members.find(member => member.id === workspace) || source.members.find(member => member.id === workspace)
  const member = known || { id: workspace, name }
  if (!known && source.members.length >= 100) throw new Error('This trip is full.')
  if (!known && source.members.some(item => item.name.toLowerCase() === name.toLowerCase())) throw new Error('Choose a name that is not already on this trip.')
  const code = exchange.liveCode
  const token = code ? await paymentToken(code) : undefined
  const joined = code && token ? await joinLiveRoster(code, member, token, await sharingCredential())
    : { members: upsert(source.members, member), paymentAuthorized: false }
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
  if (code) await syncTripMembers(workspace, source.id, code)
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
  const existing = trip.members.some(member => member.id === next)
  const id = (value: string) => value === old && !existing ? next : value
  const remap = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([from, amount]) => [id(from), amount]))
  return { ...trip, liveRoster: old === next ? trip.liveRoster : undefined, sharedSequence: old === next ? trip.sharedSequence : undefined, owner: id(trip.owner), members: trip.members.map(member => ({ ...member, id: id(member.id) })),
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
  const trips = (await visibleTrips(owner).toArray()).map(({
    workspace: _workspace, liveRoster: _liveRoster, shareKey: _shareKey, sharedSequence: _sharedSequence, ...trip
  }) => trip)
  return { version: 1, owner, trips }
}
export async function restore(file: File) {
  const workspace = useStore.getState().profile.id
  let copies: Trip[]
  try {
    if (file.size > 25_000_000) throw new Error()
    const data = JSON.parse(await file.text()) as Awaited<ReturnType<typeof backup>>
    if (!data || data.version !== 1 || typeof data.owner !== 'string' || !Array.isArray(data.trips) || data.trips.length > 500) throw new Error()
    copies = data.trips.filter(trip => !isLegacyDemo(trip)).map(entry => {
      const trip = validatedTrip(entry, true)
      if (!trip.members.some(member => member.id === data.owner)) throw new Error()
      return rekey(trip, data.owner, workspace)
    })
  } catch { throw new Error('Choose a valid TourWallet JSON backup under 25 MB.') }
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
