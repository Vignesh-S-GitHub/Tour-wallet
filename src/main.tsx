import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { motion, MotionConfig } from 'framer-motion'
import { ArrowDownLeft, ArrowLeft, ArrowRight, Banknote, BriefcaseBusiness, CalendarDays, ChartNoAxesColumnIncreasing, Check, ChevronDown, CirclePlus, ClipboardList, Cloud, CloudOff, Compass, House, Link2, Map, Plus, ReceiptText, Settings, Trash2, UserRound, UsersRound, Wallet } from 'lucide-react'
import '@fontsource-variable/plus-jakarta-sans'
import { registerSW } from 'virtual:pwa-register'
import { asset, inr, person, type Activity, type Expense, type Payment } from './model'
import { useStore, backup, commit, deleteTrip, profileName, publishTrip, restore, setProfile, shareTrip, signOut, start, syncTripMembers, validateAccountSession, welcomeKey } from './store'
import { Avatar, Brand, Budget, Sheet, TripHero } from './ui'
import { Balances, BudgetScreen, ExpenseScreen, Home, Members, Plan, SettingsView, Trips } from './screens'
import { AccountForm, ActivityForm, AttachmentButton, DeleteAccountForm, DisplayNameForm, ExpenseForm, LocalMemberForm, JoinForm, MeetupForm, PaySheet, PaymentProfile, RecoveryCodeForm, ShareTripSheet, SplitForm, TripForm, type Draft, type PaymentTarget } from './forms'
import { csv, download, pdf } from './exports'
import { hasRoomAccess, openTripEvents } from './live-roster'
import { exchangeLink, invitationToken, liveInvitationLink, type Exchange } from './invitations'
import './styles.css'

const nav = [
  { id: 'home', label: 'Home', icon: House },
  { id: 'trips', label: 'Trips', icon: BriefcaseBusiness },
  { id: 'expense', label: 'Add', icon: CirclePlus },
  { id: 'expenses', label: 'Expenses', icon: ChartNoAxesColumnIncreasing },
  { id: 'plan', label: 'Plan', icon: Map },
]
const pageTitles: Record<string, string> = {
  home: 'Trip dashboard', trips: 'My Trips', create: 'Create Trip', join: 'Join Trip', overview: 'Trip Overview',
  budget: 'Budget & Contributions', expenses: 'Expense List', expense: 'Add Expense', split: 'Automatic Bill Splitting',
  balances: 'Balances & Settlements', members: 'Members & Invitations', plan: 'Day-wise Itinerary', settings: 'Settings & Backup', account: 'TourWallet Account',
}
type Modal =
  | { type: 'expense'; item: Expense }
  | { type: 'pay'; target: PaymentTarget }
  | { type: 'activity'; item?: Activity }
  | { type: 'meetup' }
  | { type: 'profile' }
  | { type: 'display-name' }
  | { type: 'recovery-code' }
  | { type: 'delete-account' }
  | { type: 'local-member' }
  | { type: 'quick' }
  | { type: 'share'; data: Exchange; link: string; code?: string }
  | { type: 'confirm'; title: string; description: string; action: () => Promise<void>; deleteLabel?: string; success?: string; successCheck?: boolean }
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
const path = (hash: string) => hash.startsWith('#/j/') ? 'join' : (hash.replace(/^#\/?/, '').split('?')[0] || 'home')
const go = (next: string) => { location.hash = '/' + next }

function App() {
  const { ready, trips, profile, account, online } = useStore()
  const [hash, setHash] = useState(() => location.hash)
  const route = path(hash)
  const query = new URLSearchParams(hash.split('?')[1] || '')
  const [modal, setModal] = useState<Modal>()
  const [draft, setDraft] = useState<Draft>()
  const [editing, setEditing] = useState<Expense>()
  const [day, setDay] = useState(1)
  const [flash, setFlash] = useState<{ message: string; check: boolean; id: number }>()
  const [rosterUnavailable, setRosterUnavailable] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [installPrompt, setInstallPrompt] = useState<InstallPrompt>()
  const [initError, setInitError] = useState('')
  const restoreInput = useRef<HTMLInputElement>(null)
  const flashTimer = useRef<number>(0)
  const trip = trips.find(item => item.id === profile.active) || trips[0]
  const selectedExpense = modal?.type === 'expense' ? trip?.expenses.find(item => item.id === modal.item.id) : undefined
  const tripId = trip?.id
  const roster = trip?.liveRoster
  const rosterCode = roster?.published ? roster.code : ''
  const roomAccess = hasRoomAccess(roster)
  const notify = (message: string, check = false) => {
    window.clearTimeout(flashTimer.current)
    setFlash({ message, check, id: performance.now() })
    flashTimer.current = window.setTimeout(() => setFlash(undefined), 3800)
  }
  const run = async (action: () => Promise<unknown>, success?: string) => {
    try { await action(); if (success) notify(success) }
    catch (cause) { notify((cause as { message?: string })?.message || 'Could not complete the action.') }
  }
  useEffect(() => {
    const changed = () => { setHash(location.hash); setModal(undefined); window.scrollTo({ top: 0 }) }
    const install = (event: Event) => { event.preventDefault(); setInstallPrompt(event as InstallPrompt) }
    window.addEventListener('hashchange', changed)
    window.addEventListener('beforeinstallprompt', install)
    void start().catch(error => setInitError(error.message || 'Local storage is unavailable.'))
    const checkAccount = () => { if (document.visibilityState === 'visible') void validateAccountSession() }
    const sessionTimer = window.setInterval(checkAccount, 60_000)
    document.addEventListener('visibilitychange', checkAccount)
    window.addEventListener('online', checkAccount)
    return () => {
      window.removeEventListener('hashchange', changed)
      window.removeEventListener('beforeinstallprompt', install)
      document.removeEventListener('visibilitychange', checkAccount)
      window.removeEventListener('online', checkAccount)
      window.clearInterval(sessionTimer)
    }
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = profile.theme
    const background = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background)
  }, [profile.theme])
  useEffect(() => { setDay(1); setEditing(undefined); setDraft(undefined) }, [trip?.id])
  useEffect(() => {
    setRosterUnavailable(false)
    if (!tripId || !rosterCode || !online) return
    let active = true
    let socket: WebSocket | undefined
    let connecting = false
    let pending = false
    let needsUpdate = false
    let lastRead = 0
    const pull = () => {
      if (!active || document.hidden) return
      if (pending) { needsUpdate = true; return }
      pending = true
      lastRead = Date.now()
      void syncTripMembers(profile.id, tripId, rosterCode)
        .then(() => { if (active) setRosterUnavailable(false) })
        .catch((error: { status?: number }) => {
          if (error?.status === 401) void validateAccountSession()
          if (active) setRosterUnavailable(true)
        })
        .finally(() => {
          pending = false
          if (needsUpdate) { needsUpdate = false; pull() }
        })
    }
    const connect = () => {
      if (!active || document.hidden || connecting || socket || !roster || !roomAccess) return
      connecting = true
      void openTripEvents(roster).then(connection => {
        if (!active) { connection.close(); return }
        socket = connection
        const timeout = window.setTimeout(() => {
          if (connection.readyState === WebSocket.CONNECTING) connection.close()
        }, 8000)
        connection.onopen = () => {
          window.clearTimeout(timeout)
          if (!active) return
          pull()
        }
        connection.onmessage = pull
        connection.onclose = event => {
          if (event.code === 1008) void validateAccountSession()
          window.clearTimeout(timeout)
          if (socket === connection) socket = undefined
        }
        connection.onerror = () => connection.close()
      }).catch(() => {}).finally(() => { connecting = false })
    }
    const resume = () => { pull(); connect() }
    resume()
    const interval = window.setInterval(() => {
      if (document.hidden) return
      if (Date.now() - lastRead >= (socket?.readyState === WebSocket.OPEN ? 30_000 : 4000)) pull()
      connect()
    }, 4000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    return () => {
      active = false
      socket?.close()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
    }
  }, [profile.id, tripId, rosterCode, roster?.ownerToken, roster?.memberToken, roomAccess, online])
  useEffect(() => {
    if (!profile.id || !online) return
    let pending = false
    let active = true
    const catchUp = async () => {
      if (document.hidden || pending) return
      pending = true
      try {
        for (const saved of useStore.getState().trips) {
          if (!active || document.hidden || useStore.getState().profile.id !== profile.id) break
          if (saved.id !== tripId && saved.liveRoster?.published) {
            await syncTripMembers(profile.id, saved.id, saved.liveRoster.code).catch(() => {})
          }
        }
      } finally { pending = false }
    }
    void catchUp()
    const interval = window.setInterval(catchUp, 30000)
    document.addEventListener('visibilitychange', catchUp)
    return () => {
      active = false
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', catchUp)
    }
  }, [profile.id, online, tripId])
  useEffect(() => { document.title = route === 'home' ? 'TourWallet — Plan Together. Spend Smarter.' : (pageTitles[route] || 'Welcome') + ' · TourWallet' }, [route])

  if (!ready) return <div className="onboarding splash">
    <div className="splash-brand"><Brand/></div><img className="splash-landscape" src={asset('ooty-banner')} alt=""/>
    <div className="splash-status">{initError ? <p className="error">{initError}</p> : <div role="status"><div className="loader"/>Loading TourWallet…</div>}</div>
  </div>
  const actor = profile.id
  const actorMember = trip?.members.find(item => item.id === actor)
  const organizer = actor === trip?.owner
  const displayName = profileName(profile, account)
  const profileAvatar = displayName ? { id: actor, name: displayName, avatar: actorMember?.avatar } : undefined
  const greeting = 'Hi, ' + (displayName || 'traveler')
  const tripNotice = trip?.liveRoster?.closed ? 'This shared trip has been closed.' : rosterCode ?
    !online ? 'Offline. Showing saved trip details.' :
    !roomAccess ? 'Open the invitation again to connect this browser.' :
    rosterUnavailable ? 'Connection unavailable. Showing saved trip details.' : undefined : undefined
  const showWelcome = route === 'welcome' || (!hash && !trip && !account && !localStorage.getItem(welcomeKey))
  const view = pageTitles[route] ? route : 'home'
  const title = view === 'create' && organizer && query.has('edit') ? 'Edit Trip' : view === 'expense' && editing ? 'Edit Expense' : pageTitles[view]
  const description = {
    home: trip ? 'Here’s what’s happening with your trip.' : undefined,
    trips: 'Pick a trip, start a new one or join your group.',
    create: 'Set the dates, budget and planned contributions.',
    join: 'Use the invitation your organizer shared with you.',
    account: undefined,
    overview: trip?.destination, budget: trip?.name, expenses: trip?.name, expense: trip?.name, split: draft?.expense.title,
    balances: trip?.name, members: trip?.name, plan: trip?.name, settings: 'Manage your profile, appearance and trip data.',
  }[view]
  const changeTrip = (id: string, next = 'overview') => void run(async () => { await setProfile({ active: id }); go(next) })
  const openShare = (id: string) => void run(async () => {
    const data = await shareTrip(id)
    if (data.kind === 'reply') {
      setModal({ type: 'share', data, link: await exchangeLink(data) })
      return
    }
    let code = rosterCode
    if (online && !code) {
      try { code = await publishTrip(id, data) }
      catch (cause) { notify((cause as Error).message) }
    }
    setModal({ type: 'share', data, code, link: code ? liveInvitationLink(code) : '' })
  })
  const joinToken = invitationToken(hash) || query.get('share') || ''
  const returnToJoin = () => go('join' + (joinToken ? '?share=' + encodeURIComponent(joinToken) : ''))
  const addExpense = () => { setEditing(undefined); setDraft(undefined); go('expense') }
  const savedExpense = () => { setEditing(undefined); setDraft(undefined); go('expenses'); notify('Expense saved.', true) }
  const openExpense = (item: Expense) => setModal({ type: 'expense', item })
  const openActivity = (item?: Activity) => setModal({ type: 'activity', item })
  const openPay = (target: PaymentTarget) => setModal({ type: 'pay', target })
  const copy = (value: string) => void run(() => navigator.clipboard.writeText(value), 'Copied to clipboard.')
  const close = () => setModal(undefined)
  const review = (payment: Payment, operation: 'confirm' | 'withdraw') => {
    if (!trip) return
    setModal({
    type: 'confirm',
    title: operation === 'confirm' ? 'Confirm receipt?' : 'Withdraw payment report?',
    description: (operation === 'confirm' ? 'Confirm only if you received ' : 'Remove the pending report for ') + inr(payment.amount) + ' from ' + person(trip, payment.from) + '.',
    action: () => commit(trip, { type: operation, value: payment.id }),
    success: operation === 'confirm' ? (payment.kind === 'advance' ? 'Contribution confirmed.' : 'Settlement confirmed.') : 'Payment report withdrawn.',
    successCheck: operation === 'confirm',
    })
  }
  const back: Record<string, string> = { expense: 'expenses', expenses: 'overview', plan: 'overview', create: 'trips', join: 'trips', overview: 'trips', budget: 'overview', split: 'expense', balances: 'overview', members: 'overview', settings: 'home', account: query.has('return') ? 'join' + (joinToken ? '?share=' + encodeURIComponent(joinToken) : '') : 'settings' }
  const navActive = view === 'create' ? 'expense' : ['overview', 'budget', 'members', 'join'].includes(view) ? 'trips' : ['balances', 'expense', 'split'].includes(view) ? 'expenses' : view
  const navClick = (id: string) => id === 'expense' ? setModal({ type: 'quick' }) : go(id)
  const enter = (target: string) => { localStorage.setItem(welcomeKey, '1'); go(target) }

  const toast = <div className="toast" role="status">{flash && <span key={flash.id}>
    {flash.check && <Check className="toast-check" size={17} aria-hidden="true"/>}{flash.message}
  </span>}</div>

  if (showWelcome) return <div className="welcome-shell">
    <div className="welcome-visual" style={{ backgroundImage: 'linear-gradient(#e2f5efbb,#d9f6e756),url(' + asset('ooty-banner') + ')' }}><Brand/></div>
    <main className="welcome-copy">
      <div className="welcome-brand"><Brand/></div>
      <h1>Plan trips, share expenses, and travel together.</h1>
      <img className="welcome-art" src={asset('welcome-board')} alt=""/>
      <div className="welcome-perks"><div><span className="tile-icon mint"><Cloud size={21}/></span><span><b>Works offline</b><small>Track your trip anywhere</small></span></div><div><span className="tile-icon mint"><UserRound size={21}/></span><span><b>Guest access</b><small>Start without an account</small></span></div></div>
      <button className="button primary" onClick={() => enter(account ? 'home' : 'account')}>{account ? 'Open TourWallet' : 'Sign in or create an account'} <ArrowRight size={19}/></button>
      {!account && <button className="button secondary" onClick={() => enter('home')}><UserRound size={19}/> Continue as guest</button>}
      <button className="button secondary" onClick={() => enter('join')}><Link2 size={19}/> Join a trip <ArrowRight size={17}/></button>
    </main>{toast}
  </div>

  return <div className={'shell view-' + view}>
    <aside className="sidebar">
      <button className="brand-button" onClick={() => go('home')} aria-label="TourWallet home"><Brand/></button>
      <div className="sidebar-main"><p className="nav-caption">Workspace</p>
      {[nav[0], nav[1], nav[3], nav[4]].map(({ id, label, icon: Icon }) => <button className={'side-link ' + (navActive === id ? 'active' : '')} key={id} aria-current={navActive === id ? 'page' : undefined} onClick={() => go(id)}><Icon size={19}/>{id === 'plan' ? 'Itinerary' : id === 'trips' ? 'My trips' : label}</button>)}
      {trip && <><p className="nav-caption trip-caption">Selected trip</p>
      <button className="side-trip" onClick={() => go('trips')}><img src={asset(trip.image)} alt=""/><span><b>{trip.name}</b><small>{trip.destination}</small></span><ChevronDown size={15}/></button>
      <button className={'side-link ' + (view === 'budget' ? 'active' : '')} onClick={() => go('budget')}><Wallet size={19}/>Budget</button>
      <button className={'side-link ' + (view === 'balances' ? 'active' : '')} onClick={() => go('balances')}><ArrowDownLeft size={19}/>Settlements</button>
      <button className={'side-link ' + (view === 'members' ? 'active' : '')} onClick={() => go('members')}><UsersRound size={19}/>Members</button></>}</div>
      <button className={'side-link sidebar-settings ' + (view === 'settings' ? 'active' : '')} onClick={() => go('settings')}><Settings size={19}/>Settings & backup</button>
      <div className="sidebar-profile"><Avatar member={profileAvatar}/><span><b>{displayName || (account ? 'Traveler' : 'Guest User')}</b><small>Your profile</small></span></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><div className="top-inner">
        {view === 'home' ? <div className="mobile-header mobile-greeting">
          <Avatar member={profileAvatar} size={44}/><div><h1>{greeting}</h1></div>
        </div> : <div className="mobile-header mobile-title">
          {back[view] ? <button className="icon-button" onClick={() => go(back[view])} aria-label="Back"><ArrowLeft size={20}/></button> : <span/>}
          <h1>{title}</h1>
        </div>}
        <div className="breadcrumb"><button onClick={() => go('home')}>Workspace</button><span>/</span><b>{view === 'home' ? 'Overview' : title}</b></div>
        <div className="top-actions">{!online && <span className="offline-chip"><CloudOff size={15}/> Offline</span>}
          <button className="button secondary small top-join" onClick={() => go('join')}><Link2 size={16}/> Join trip</button>
          <button className="button primary small top-create" onClick={() => go('create')}><Plus size={17}/> New trip</button>
          {view === 'overview' && organizer ? <button className="icon-button top-profile" onClick={() => go('create?edit=1')} aria-label="Edit trip"><Settings size={20}/></button> :
            view !== 'settings' && <button className="icon-button top-profile" onClick={() => go('settings')} aria-label="Settings"><Settings size={20}/></button>}
        </div>
      </div></header>
      <main className="content" id="main">
        <MotionConfig reducedMotion="user"><motion.div key={view} className="page" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .2 }}>
        <div className="page-head desktop-page-head">
          <div>{back[view] && <button className="back-button" onClick={() => go(back[view])}><ArrowLeft size={16}/> Back</button>}<h1>{view === 'home' ? greeting : title}</h1>{description && <p>{description}</p>}</div>
          {trip && (view === 'home' || view === 'expenses') ? <button className="button primary page-action" onClick={addExpense}><Plus size={19}/><span>Add expense</span></button> : null}
          {trip && view === 'trips' && <button className="button primary page-action" onClick={() => go('create')}><Plus size={19}/> New trip</button>}
          {trip && view === 'plan' && <button className="button primary page-action" onClick={() => openActivity()}><Plus size={19}/> Add item</button>}
          {view === 'overview' && organizer && <button className="button secondary page-action" onClick={() => go('create?edit=1')}>Edit trip</button>}
        </div>
        {!trip && !['create', 'join', 'settings', 'account'].includes(view) && <section className="panel first-trip">
          <img src={asset('western-ghats', 'webp')} alt=""/>
          <div className="first-trip-copy">
            <h2>No trips yet</h2>
            <p>Create a trip to track expenses and plan your itinerary, or join a trip with an invitation.</p>
            <div className="form-actions">
              <button className="button primary" onClick={() => go('create')}><Plus size={18}/> Create a trip</button>
              <button className="button secondary" onClick={() => go('join')}><Link2 size={17}/> Join a trip</button>
            </div>
            {!account && <button className="text-button returning-traveler" onClick={() => go('account')}>Sign in to TourWallet <ArrowRight size={15}/></button>}
          </div>
        </section>}
        {view === 'create' && <TripForm key={String(query.has('edit'))} trip={query.has('edit') && organizer ? trip : undefined} done={id => { changeTrip(id); notify('Trip saved.') }}/>}
        {view === 'join' && <JoinForm key={joinToken} token={joinToken} done={(id, message) => { changeTrip(id); notify(message) }}
          account={pending => go('account?return=join&share=' + encodeURIComponent(pending))}/> }
        {view === 'account' && <AccountForm key={String(query.has('recover'))} startRecovery={query.has('recover')} done={() => query.has('return') ? returnToJoin() : go('home')}
          guest={query.has('return') ? undefined : () => void run(async () => { await signOut(); go('home') })}/>}
        {trip && <>
        {view === 'home' && <Home trip={trip} actor={actor} navigate={go} openExpense={openExpense} openActivity={openActivity} addExpense={addExpense}/>}
        {view === 'trips' && <Trips trips={trips} active={trip.id} select={changeTrip} create={() => go('create')} join={() => go('join')}/>}
        {view === 'overview' && <>
          <div className="overview-summary"><TripHero trip={trip} variant="overview"/>
            <div className="panel overview-dates"><CalendarDays size={21}/><b>{new Date(trip.start + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} – {new Date(trip.end + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</b></div>
            <Budget trip={trip} variant="overview" onOpen={() => go('budget')}/>
          </div>
          <h2 className="tools-heading">Quick Shortcuts</h2>
          <div className="overview-links">{[
            { id: 'expenses', name: 'Expenses', icon: ReceiptText }, { id: 'plan', name: 'Itinerary', icon: CalendarDays },
            { id: 'members', name: 'Members', icon: UsersRound }, { id: 'balances', name: 'Settlements', icon: Wallet },
            { id: 'budget', name: 'Advances', icon: Banknote }, { id: 'expense', name: 'Add Expense', icon: CirclePlus },
          ].map(({ id, name, icon: Icon }) => <button className="panel" key={id} onClick={id === 'expense' ? addExpense : () => go(id)}><span className="tile-icon mint"><Icon size={19}/></span><span>{name}</span></button>)}</div>
          {tripNotice && <p className="trip-sync-status" role="status"><CloudOff size={15}/> {tripNotice}</p>}
          <div className="form-actions below">
            {organizer && !trip.completed && <button className="button secondary" onClick={() => setModal({ type: 'confirm', title: 'Complete this trip?', description: 'The trip will move to Completed. Your expenses and balances stay available.',
              action: () => commit(trip, { type: 'trip', value: { name: trip.name, destination: trip.destination, start: trip.start, end: trip.end, budget: trip.budget, emergency: trip.emergency, contribution: trip.contribution, image: trip.image, completed: true } }) })}><Check size={17}/> Complete trip</button>}
            <button className="button danger" onClick={() => setModal({
              type: 'confirm', title: 'Delete trip?', deleteLabel: 'Delete trip', success: 'Trip deleted.',
              description: 'Delete “' + trip.name + '” and its records from this device?' +
                (organizer && rosterCode ? ' This closes its shared invitation. Travelers keep their saved copies.' : ''),
              action: async () => { await deleteTrip(trip.id); go('trips') },
            })}><Trash2 size={17}/> Delete trip</button>
          </div>
        </>}
        {view === 'budget' && <><BudgetScreen trip={trip} actor={actor} open={openPay}/><button className="button secondary below" onClick={() => go('balances')}><Wallet size={17}/> View payment history & confirmations</button></>}
        {view === 'expenses' && <ExpenseScreen trip={trip} open={openExpense} add={addExpense}/>}
        {view === 'expense' && <ExpenseForm trip={trip} existing={editing} initial={draft} next={value => { setDraft(value); go('split') }} saved={savedExpense}/>}
        {view === 'split' && (draft ? <SplitForm trip={trip} draft={draft} setDraft={setDraft} saved={savedExpense}/> : <div className="panel simple"><p>Enter an expense to choose how to split it.</p><button className="button primary" onClick={addExpense}>Add expense</button></div>)}
        {view === 'balances' && <Balances trip={trip} actor={actor} open={openPay} review={review} copy={copy}/>}
        {view === 'members' && <Members trip={trip} actor={actor} profile={() => setModal({ type: 'profile' })} add={() => setModal({ type: 'local-member' })} share={() => openShare(trip.id)} openReply={() => go('join')} tripNotice={tripNotice}
          respond={response => run(() => commit(trip, { type: 'rsvp', value: response }), 'RSVP saved.')}/>}
        {view === 'plan' && <Plan trip={trip} day={Math.min(day, Math.max(1, Math.ceil((Date.parse(trip.end) - Date.parse(trip.start)) / 86400000) + 1))} setDay={setDay} edit={openActivity}
          editMeetup={organizer && !trip.completed && !trip.liveRoster?.closed ? () => setModal({ type: 'meetup' }) : undefined}
          toggle={item => void run(() => commit(trip, { type: 'activity', value: { ...item, done: !item.done } }), item.done ? 'Activity reopened.' : 'Activity completed.')}/>}
        </>}
        {view === 'settings' && <SettingsView theme={profile.theme} name={displayName} avatar={profileAvatar} editName={() => setModal({ type: 'display-name' })} setTheme={theme => void run(() => setProfile({ theme }))} open={() => go('welcome')}
          localBackup={() => void run(async () => download(new Blob([JSON.stringify(await backup(), null, 2)], { type: 'application/json' }), 'TourWallet-backup.json'))}
          upload={() => restoreInput.current?.click()} recoveryAction={() => account ? setModal({ type: 'recovery-code' }) : go('account?recover=1')} accountAction={() => {
            if (account) void run(async () => { await signOut(); go('home') }, 'Switched to guest.')
            else go('account')
          }}
          deleteAccountAction={() => setModal({ type: 'delete-account' })}
          pdf={trip && (() => void run(() => pdf(trip)))} csv={trip && (() => csv(trip))} installable={Boolean(installPrompt)}
          install={() => { if (!installPrompt) { notify('Open your browser menu and choose Install app or Add to Home Screen.'); return }
            void run(async () => { await installPrompt.prompt(); await installPrompt.userChoice; setInstallPrompt(undefined) }) }}/>}
        </motion.div></MotionConfig>
      </main>
    </div>
    <nav className="bottom-nav" aria-label="Main navigation">{nav.map(({ id, icon: Icon, label }) => <button key={id} type="button" className={(navActive === id ? 'active ' : '') + (id === 'expense' ? 'nav-add' : '')} aria-current={navActive === id ? 'page' : undefined} onClick={() => navClick(id)}><span><Icon size={22}/></span><small>{label}</small></button>)}</nav>
    <input type="file" hidden ref={restoreInput} accept=".json,application/json" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ''
      if (file) void run(async () => { const count = await restore(file); notify(count ? 'Backup imported. Trips already on this device were kept.' : 'This backup has no new trips.') })
    }}/>
    {modal?.type === 'recovery-code' && account && <RecoveryCodeForm close={close}/> }
    {modal?.type === 'delete-account' && account && <DeleteAccountForm username={account.username} close={close} done={() => {
      close(); go('home'); notify('Account deleted.')
    }}/>}
    {modal?.type === 'display-name' && <DisplayNameForm name={displayName} close={close} done={() => { close(); notify('Name saved.') }}/>}
    {modal?.type === 'share' && <ShareTripSheet data={modal.data} link={modal.link} code={modal.code} close={close} copy={copy}/>}
    {modal?.type === 'quick' && <Sheet title="Add to TourWallet" close={close}><div className="quick-actions">
      {[
        ...(trip ? [
          { label: 'Add expense', icon: ReceiptText, action: addExpense },
          { label: 'Add itinerary item', icon: ClipboardList, action: () => openActivity() },
        ] : []),
        { label: 'Create trip', icon: Compass, action: () => go('create') },
        { label: 'Join trip', icon: Link2, action: () => go('join') },
      ].map(({ label, icon: Icon, action }) => <button className="button secondary" key={label} onClick={() => { close(); action() }}><Icon size={19}/>{label}<ArrowRight size={17}/></button>)}</div></Sheet>}
    {trip && <>
    {modal?.type === 'pay' && <PaySheet trip={trip} target={modal.target} close={close} done={() => { close(); notify('Payment recorded.') }} copy={copy}/>}
    {modal?.type === 'profile' && actorMember && <PaymentProfile trip={trip} member={actorMember} close={close} done={() => { close(); notify('Payment profile saved.') }}/>}
    {modal?.type === 'local-member' && <LocalMemberForm trip={trip} close={close} done={() => { close(); notify('Traveler added.') }}/> }
    {modal?.type === 'meetup' && <MeetupForm trip={trip} close={close} done={message => { close(); notify(message) }}/>}
    {modal?.type === 'activity' && <ActivityForm trip={trip} current={modal.item} day={day} close={close} done={() => { close(); notify('Itinerary saved.') }}
      remove={() => { const item = modal.item; if (item) setModal({ type: 'confirm', title: 'Delete itinerary item?', description: item.title, action: () => commit(trip, { type: 'delete_activity', value: item.id }) }) }}/>}
    {selectedExpense && <Sheet title={selectedExpense.title} description={selectedExpense.category + ' · ' + selectedExpense.date} close={close}>
      <div className="pay-amount"><span>Total expense</span><strong>{inr(selectedExpense.amount)}</strong></div>
      <p className="muted">{selectedExpense.kind === 'fund' ? 'Paid from group funds' : 'Paid by ' + person(trip, selectedExpense.payer)}{selectedExpense.kind === 'personal' ? ' · Personal expense' : ''}</p>
      {selectedExpense.notes && <p>{selectedExpense.notes}</p>}
      <div className="split-rows">{Object.entries(selectedExpense.shares).map(([id, amount]) => <div className="split-row" key={id}><Avatar member={trip.members.find(item => item.id === id)}/><b>{person(trip, id)}</b><b>{inr(amount)}</b></div>)}</div>
      {selectedExpense.receipt && <AttachmentButton file={selectedExpense.receipt}/>}
      {(organizer || selectedExpense.payer === actor) && <div className="form-actions"><button className="button primary" onClick={() => { setEditing(selectedExpense); setDraft(undefined); close(); go('expense') }}>Edit expense</button>
      <button className="button danger" onClick={() => { const item = selectedExpense; setModal({ type: 'confirm', title: 'Delete expense?', description: item.title + ' will be removed from the trip.', action: () => commit(trip, { type: 'delete_expense', value: item.id }) }) }}>Delete</button></div>}
    </Sheet>}
    </>}
    {modal?.type === 'confirm' && <Sheet title={modal.title} description={modal.description} close={close}>
      <div className="form-actions"><button className={'button ' + (modal.deleteLabel ? 'danger' : 'primary')} disabled={confirming} onClick={() => {
        setConfirming(true); void modal.action().then(() => { close(); notify(modal.success || 'Changes saved.', modal.successCheck) }).catch(error => notify(error.message || 'Could not save.')).finally(() => setConfirming(false))
      }}>{confirming ? (modal.deleteLabel ? 'Deleting…' : 'Saving…') : (modal.deleteLabel || 'Confirm')}</button><button className="button secondary" onClick={close}>Cancel</button></div>
    </Sheet>}
    {toast}
  </div>
}

if (import.meta.env.PROD) registerSW({ immediate: true })
createRoot(document.getElementById('root')!).render(<App />)
