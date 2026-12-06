import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { motion, MotionConfig } from 'framer-motion'
import { ArrowDownLeft, ArrowLeft, ArrowRight, BriefcaseBusiness, CalendarDays, Check, ChevronDown, ClipboardList, CloudOff, Compass, House, Link2, Map, Plus, ReceiptText, Settings, UsersRound, Wallet } from 'lucide-react'
import '@fontsource-variable/plus-jakarta-sans'
import { registerSW } from 'virtual:pwa-register'
import { asset, inr, person, type Activity, type Expense, type Payment } from './model'
import { useStore, backup, commit, linkGoogle, restore, retrySync, setProfile, signInGoogle, start } from './store'
import { Avatar, Brand, Budget, Sheet, StatStrip, TripHero } from './ui'
import { Balances, BudgetScreen, ExpenseScreen, Home, Members, Plan, SettingsView, Trips } from './screens'
import { ActivityForm, AttachmentButton, ExpenseForm, JoinForm, PaySheet, PaymentProfile, SplitForm, TripForm, type Draft, type PaymentTarget } from './forms'
import { csv, download, pdf } from './exports'
import './styles.css'

const nav = [
  { id: 'home', label: 'Home', icon: House },
  { id: 'trips', label: 'Trips', icon: BriefcaseBusiness },
  { id: 'expense', label: 'Add', icon: Plus },
  { id: 'expenses', label: 'Expenses', icon: ReceiptText },
  { id: 'plan', label: 'Plan', icon: Map },
]
const pageTitles: Record<string, string> = {
  home: 'Trip dashboard', trips: 'My trips', create: 'Create trip', join: 'Join trip', overview: 'Trip overview',
  budget: 'Budget & contributions', expenses: 'Expenses', expense: 'Add expense', split: 'Split the expense',
  balances: 'Balances & settlements', members: 'Members & invitations', plan: 'Day-wise itinerary', settings: 'Settings & backup',
}
type Modal =
  | { type: 'expense'; item: Expense }
  | { type: 'pay'; target: PaymentTarget }
  | { type: 'activity'; item?: Activity }
  | { type: 'profile' }
  | { type: 'quick' }
  | { type: 'confirm'; title: string; description: string; action: () => Promise<void> }
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
const path = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'home')
const params = () => new URLSearchParams(location.hash.split('?')[1] || '')
const go = (next: string) => { location.hash = '/' + next }

function App() {
  const { ready, trips, profile, online } = useStore()
  const [route, setRoute] = useState(path)
  const [modal, setModal] = useState<Modal>()
  const [draft, setDraft] = useState<Draft>()
  const [editing, setEditing] = useState<Expense>()
  const [day, setDay] = useState(1)
  const [flash, setFlash] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [installPrompt, setInstallPrompt] = useState<InstallPrompt>()
  const [initError, setInitError] = useState('')
  const restoreInput = useRef<HTMLInputElement>(null)
  const flashTimer = useRef<number>(0)
  const trip = trips.find(item => item.id === profile.active) || trips[0]
  const notify = (message: string) => {
    window.clearTimeout(flashTimer.current)
    setFlash(message)
    flashTimer.current = window.setTimeout(() => setFlash(''), 3800)
  }
  const run = async (action: () => Promise<unknown>, success?: string) => {
    try { await action(); if (success) notify(success) }
    catch (cause) { notify((cause as { message?: string })?.message || 'Could not complete the action.') }
  }
  useEffect(() => {
    const changed = () => { setRoute(path()); setModal(undefined); window.scrollTo({ top: 0 }) }
    const install = (event: Event) => { event.preventDefault(); setInstallPrompt(event as InstallPrompt) }
    window.addEventListener('hashchange', changed)
    window.addEventListener('beforeinstallprompt', install)
    void start().catch(error => setInitError(error.message || 'Local storage is unavailable.'))
    return () => { window.removeEventListener('hashchange', changed); window.removeEventListener('beforeinstallprompt', install) }
  }, [])
  useEffect(() => { document.documentElement.dataset.theme = profile.theme }, [profile.theme])
  useEffect(() => { setDay(1); setEditing(undefined); setDraft(undefined) }, [trip?.id])
  useEffect(() => { document.title = route === 'home' ? 'TourWallet — Plan Together. Spend Smarter.' : (pageTitles[route] || 'Welcome') + ' · TourWallet' }, [route])

  if (!ready) return <div className="onboarding splash" style={{ backgroundImage: 'url(' + asset('western-ghats', 'webp') + ')' }}><div><Brand/>{initError ? <p className="error">{initError}</p> : <div className="loader" aria-label="Loading TourWallet" role="status"/>}</div></div>
  const actor = profile.id
  const actorMember = trip?.members.find(item => item.id === actor)
  const organizer = actor === trip?.owner
  const view = pageTitles[route] ? route : 'home'
  const title = view === 'create' && organizer && params().has('edit') ? 'Edit trip' : view === 'expense' && editing ? 'Edit expense' : pageTitles[view]
  const description = {
    home: trip ? 'Hi, ' + profile.name + '. Here’s what’s happening with your trip.' : undefined,
    trips: 'Pick a trip, start a new one or join your group.',
    create: 'Set the dates, budget and planned contributions.',
    join: 'Use the invitation your organizer shared with you.',
    overview: trip?.destination, budget: trip?.name, expenses: trip?.name, expense: trip?.name, split: draft?.expense.title,
    balances: trip?.name, members: trip?.name, plan: trip?.name, settings: 'Manage your profile, appearance and trip data.',
  }[view]
  const changeTrip = (id: string, next = 'overview') => void run(async () => { await setProfile({ active: id }); go(next) })
  const addExpense = () => { setEditing(undefined); setDraft(undefined); go('expense') }
  const savedExpense = () => { setEditing(undefined); setDraft(undefined); go('expenses'); notify('Expense saved.') }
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
    })
  }
  const back: Record<string, string> = { create: 'trips', join: 'trips', overview: 'trips', budget: 'overview', split: 'expense', balances: 'overview', members: 'overview', settings: 'home' }
  const navActive = ['overview', 'budget', 'members', 'create', 'join'].includes(view) ? 'trips' : ['balances', 'split'].includes(view) ? 'expenses' : view
  const navClick = (id: string) => id === 'expense' ? setModal({ type: 'quick' }) : go(id)

  if (route === 'welcome') return <div className="welcome-shell"><div className="welcome-visual"><Brand/><img src={asset('travel-kit', 'webp')} alt=""/></div>
    <div className="welcome-copy"><h1>Plan trips, share expenses, and travel together.</h1><p>Keep the itinerary, budget and group expenses in one place. Start as a guest and take your trip offline.</p>
      <button className="button primary" onClick={() => go('create')}><Plus size={19}/> Create a trip</button><button className="button secondary" onClick={() => go('join')}><Link2 size={18}/> Join with an invitation</button>
      <button className="button secondary" onClick={() => void run(trips.length ? linkGoogle : signInGoogle)}>{trips.length ? 'Link Google account' : 'Sign in with Google'} · Optional</button><button className="text-button" onClick={() => go('home')}>Open trip dashboard <ArrowRight size={16}/></button>
    </div><div className="toast" role="status">{flash && <span>{flash}</span>}</div></div>

  return <div className="shell">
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
      <div className="sidebar-profile"><Avatar member={actorMember}/><span><b>{profile.name}</b><small>Your profile</small></span></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><div className="top-inner">
        <button className="mobile-brand brand-button" onClick={() => go('home')} aria-label="TourWallet home"><Brand/></button>
        <div className="breadcrumb"><button onClick={() => go('home')}>Workspace</button><span>/</span><b>{view === 'home' ? 'Overview' : title}</b></div>
        <div className="top-actions">{!online && <span className="offline-chip"><CloudOff size={15}/> Offline</span>}
          <button className="button secondary small top-join" onClick={() => go('join')}><Link2 size={16}/> Join trip</button>
          <button className="button primary small top-create" onClick={() => go('create')}><Plus size={17}/> New trip</button>
          <button className="icon-button top-profile" onClick={() => go('settings')} aria-label="Settings"><Settings size={21}/></button>
        </div>
      </div></header>
      <main className="content" id="main">
        <MotionConfig reducedMotion="user"><motion.div key={view} className="page" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .2 }}>
        <div className="page-head">
          <div>{back[view] && <button className="back-button" onClick={() => go(back[view])}><ArrowLeft size={16}/> Back</button>}<h1>{title}</h1>{description && <p>{description}</p>}</div>
          {trip && (view === 'home' || view === 'expenses') ? <button className="button primary page-action" onClick={addExpense}><Plus size={19}/><span>Add expense</span></button> : null}
          {trip && view === 'trips' && <button className="button primary page-action" onClick={() => go('create')}><Plus size={19}/> New trip</button>}
          {trip && view === 'plan' && <button className="button primary page-action" onClick={() => openActivity()}><Plus size={19}/> Add item</button>}
          {view === 'overview' && organizer && <button className="button secondary page-action" onClick={() => go('create?edit=1')}>Edit trip</button>}
        </div>
        {!trip && !['create', 'join', 'settings'].includes(view) && <section className="panel first-trip">
          <img src={asset('western-ghats', 'webp')} alt=""/>
          <div className="first-trip-copy">
            <h2>No trips yet</h2>
            <p>Create a trip to track expenses and plan your itinerary, or join a trip with an invitation.</p>
            <div className="form-actions">
              <button className="button primary" onClick={() => go('create')}><Plus size={18}/> Create a trip</button>
              <button className="button secondary" onClick={() => go('join')}><Link2 size={17}/> Join a trip</button>
            </div>
          </div>
        </section>}
        {view === 'create' && <TripForm key={String(params().has('edit'))} trip={params().has('edit') && organizer ? trip : undefined} done={id => { changeTrip(id); notify('Trip saved.') }}/>}
        {view === 'join' && <JoinForm code={params().get('code') || ''} done={id => { changeTrip(id); notify('You joined the trip.') }}/>}
        {trip && <>
        {view === 'home' && <Home trip={trip} actor={actor} navigate={go} openExpense={openExpense} openActivity={openActivity}/>}
        {view === 'trips' && <Trips trips={trips} active={trip.id} select={changeTrip}/>}
        {view === 'overview' && <>
          <div className="dashboard-top"><TripHero trip={trip}/><Budget trip={trip} onOpen={() => go('budget')}/></div>
          <StatStrip trip={trip} actor={actor} onBalances={() => go('balances')} onBudget={() => go('budget')}/>
          <h2 className="tools-heading">{'Trip tools'}</h2>
          <div className="overview-links">{[
            { id: 'expenses', name: 'Expenses', icon: ReceiptText }, { id: 'plan', name: 'Itinerary', icon: CalendarDays },
            { id: 'members', name: 'Members', icon: UsersRound }, { id: 'balances', name: 'Settlements', icon: Wallet },
          ].map(({ id, name, icon: Icon }) => <button className="panel" key={id} onClick={() => go(id)}><span className="tile-icon mint"><Icon size={19}/></span>{name}<ArrowRight size={16}/></button>)}</div>
          {organizer && !trip.completed && <button className="button secondary below" onClick={() => setModal({ type: 'confirm', title: 'Complete this trip?', description: 'The trip will move to Completed. Your expenses and balances stay available.',
            action: () => commit(trip, { type: 'trip', value: { name: trip.name, destination: trip.destination, start: trip.start, end: trip.end, budget: trip.budget, emergency: trip.emergency, contribution: trip.contribution, image: trip.image, completed: true } }) })}><Check size={17}/> Complete trip</button>}
        </>}
        {view === 'budget' && <><BudgetScreen trip={trip} actor={actor} open={openPay}/><button className="button secondary below" onClick={() => go('balances')}><Wallet size={17}/> View payment history & confirmations</button></>}
        {view === 'expenses' && <ExpenseScreen trip={trip} open={openExpense}/>}
        {view === 'expense' && <ExpenseForm trip={trip} existing={editing} initial={draft} next={value => { setDraft(value); go('split') }} saved={savedExpense}/>}
        {view === 'split' && (draft ? <SplitForm trip={trip} draft={draft} setDraft={setDraft} saved={savedExpense}/> : <div className="panel simple"><p>Enter an expense to choose how to split it.</p><button className="button primary" onClick={addExpense}>Add expense</button></div>)}
        {view === 'balances' && <Balances trip={trip} actor={actor} open={openPay} review={review}/>}
        {view === 'members' && <Members trip={trip} actor={actor} profile={() => setModal({ type: 'profile' })} copy={copy}/>}
        {view === 'plan' && <Plan trip={trip} day={Math.min(day, Math.max(1, Math.ceil((Date.parse(trip.end) - Date.parse(trip.start)) / 86400000) + 1))} setDay={setDay} edit={openActivity}
          toggle={item => void run(() => commit(trip, { type: 'activity', value: { ...item, done: !item.done } }), item.done ? 'Activity reopened.' : 'Activity completed.')}/>}
        </>}
        {view === 'settings' && <SettingsView theme={profile.theme} name={profile.name} setTheme={theme => void run(() => setProfile({ theme }))} open={() => go('welcome')}
          localBackup={() => void run(async () => download(new Blob([JSON.stringify(await backup(), null, 2)], { type: 'application/json' }), 'TourWallet-backup.json'))}
          upload={() => restoreInput.current?.click()} retry={() => void retrySync()} canLink={trips.length > 0} google={() => void run(trips.length ? linkGoogle : signInGoogle)}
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
    {modal?.type === 'activity' && <ActivityForm trip={trip} current={modal.item} day={day} close={close} done={() => { close(); notify('Itinerary saved.') }}
      remove={() => { const item = modal.item; if (item) setModal({ type: 'confirm', title: 'Delete itinerary item?', description: item.title, action: () => commit(trip, { type: 'delete_activity', value: item.id }) }) }}/>}
    {modal?.type === 'expense' && <Sheet title={modal.item.title} description={modal.item.category + ' · ' + modal.item.date} close={close}>
      <div className="pay-amount"><span>Total expense</span><strong>{inr(modal.item.amount)}</strong></div>
      <p className="muted">{modal.item.kind === 'fund' ? 'Paid from group funds' : 'Paid by ' + person(trip, modal.item.payer)}{modal.item.kind === 'personal' ? ' · Personal expense' : ''}</p>
      {modal.item.notes && <p>{modal.item.notes}</p>}
      <div className="split-rows">{Object.entries(modal.item.shares).map(([id, amount]) => <div className="split-row" key={id}><Avatar member={trip.members.find(item => item.id === id)}/><b>{person(trip, id)}</b><b>{inr(amount)}</b></div>)}</div>
      {modal.item.receipt && <AttachmentButton file={modal.item.receipt}/>}
      {(organizer || modal.item.payer === actor) && <div className="form-actions"><button className="button primary" onClick={() => { setEditing(modal.item); setDraft(undefined); close(); go('expense') }}>Edit expense</button>
      <button className="button danger" onClick={() => { const item = modal.item; setModal({ type: 'confirm', title: 'Delete expense?', description: item.title + ' will be removed from the trip.', action: () => commit(trip, { type: 'delete_expense', value: item.id }) }) }}>Delete</button></div>}
    </Sheet>}
    </>}
    {modal?.type === 'confirm' && <Sheet title={modal.title} description={modal.description} close={close}>
      <div className="form-actions"><button className="button primary" disabled={confirming} onClick={() => {
        setConfirming(true); void modal.action().then(() => { close(); notify('Changes saved.') }).catch(error => notify(error.message || 'Could not save.')).finally(() => setConfirming(false))
      }}>{confirming ? 'Saving…' : 'Confirm'}</button><button className="button secondary" onClick={close}>Cancel</button></div>
    </Sheet>}
    <div className="toast" role="status">{flash && <span>{flash}</span>}</div>
  </div>
}

if (import.meta.env.PROD) registerSW({ immediate: true })
createRoot(document.getElementById('root')!).render(<App />)
