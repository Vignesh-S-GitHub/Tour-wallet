import { lazy, Suspense, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Banknote, CalendarDays, Check, ChevronRight, CircleCheck, Clock3, Cloud, CloudOff, Copy, Download, ExternalLink, FileSpreadsheet, FileText, Link2, MapPin, Moon, Plus, QrCode, Search, Settings, Smartphone, Sun, Upload, UserRound, UsersRound, Wallet } from 'lucide-react'
import { asset, categories, dateText, days, inr, person, status, tripDays, type Activity, type Expense, type Payment, type Trip } from './model'
import { ledger, paymentLimit } from './finance'
import { Avatar, Budget, Empty, ExpenseRows, Progress, SectionHead, StatStrip, TripHero, colors } from './ui'
import { cloud, useStore } from './store'
import { GroupBalanceNotice, inviteUrl, mapsUrl, type PaymentTarget } from './forms'

const CategoryChart = lazy(() => import('./category-chart'))

export function Home({ trip, actor, navigate, openExpense, openActivity }: {
  trip: Trip; actor: string; navigate: (route: string) => void; openExpense: (expense: Expense) => void; openActivity: (activity: Activity) => void
}) {
  const latest = [...trip.expenses].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4)
  const upcoming = [...trip.plan].filter(item => !item.done).sort((a, b) => a.day - b.day || a.time.localeCompare(b.time)).slice(0, 2)
  return <>
    <div className="dashboard-top"><TripHero trip={trip} onOpen={() => navigate('overview')}/><Budget trip={trip} onOpen={() => navigate('budget')}/></div>
    <StatStrip trip={trip} actor={actor} onBalances={() => navigate('balances')} onBudget={() => navigate('budget')}/>
    <div className="dashboard-bottom">
      <section><SectionHead title="Recent expenses" action="View expenses" onAction={() => navigate('expenses')}/>
        {latest.length ? <div className="panel"><ExpenseRows expenses={latest} trip={trip} onClick={openExpense}/></div> : <Empty title="No expenses yet" description="Record your first expense to start tracking the trip."><button className="button secondary small" onClick={() => navigate('expense')}>Add expense</button></Empty>}
      </section>
      <section><SectionHead title="Trip itinerary" action="View plan" onAction={() => navigate('plan')}/>
        <div className="panel itinerary-preview"><div className="itinerary-banner" style={{ backgroundImage: 'linear-gradient(0deg,#102e2acc,transparent 90%),url(' + asset(upcoming[0]?.image || 'tea-garden') + ')' }}>
          <div><CalendarDays size={16}/>{upcoming[0] ? 'Day ' + upcoming[0].day : tripDays(trip)}</div>
        </div>
        {upcoming.length ? upcoming.map(item => <button className="activity-preview" key={item.id} onClick={() => openActivity(item)}><span className="dot"/><span><b>{item.title}</b><small>{item.time} · {item.kind}</small></span><ChevronRight size={16}/></button>) :
          <button className="activity-preview" onClick={() => navigate('plan')}><CalendarDays size={16}/><span><b>Plan your first activity</b><small>Pick a day to get started</small></span><ChevronRight size={16}/></button>}
        </div>
      </section>
    </div>
  </>
}

export function Trips({ trips, active, select }: { trips: Trip[]; active: string; select: (id: string) => void }) {
  const [filter, setFilter] = useState('All trips')
  const [query, setQuery] = useState('')
  const matching = trips.filter(trip => (filter === 'All trips' || status(trip) === filter) && (trip.name + ' ' + trip.destination).toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    <div className="list-toolbar"><label className="search"><Search size={18}/><input aria-label="Search trips" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search trips or destinations"/></label>
    <div className="segments wrap">{['All trips', 'Upcoming', 'Ongoing', 'Completed'].map(item => <button className={filter === item ? 'selected' : ''} aria-pressed={filter === item} key={item} onClick={() => setFilter(item)}>{item}</button>)}</div></div>
    {!matching.length && <Empty title="No matching trips" description="Try another search or change the trip filter."/>}
    <div className="trip-grid">{matching.map(trip => {
      const spent = ledger(trip).spent
      return <button className="trip-card panel" key={trip.id} onClick={() => select(trip.id)}><div className="trip-card-art" style={{ backgroundImage: 'url(' + asset(trip.image) + ')' }}><span className="status-pill confirmed">{status(trip)}</span></div>
        <div className="trip-card-text"><h2>{trip.name}</h2><p><MapPin size={15}/>{trip.destination}</p><p><UsersRound size={15}/>{trip.members.length} members <span>·</span> {tripDays(trip)} {trip.id === active && <span className="current-trip">· Selected</span>}</p>
        <Progress label="Budget spent" value={trip.budget ? spent * 100 / trip.budget : 0}/><div className="trip-card-money"><span>{inr(spent)} spent</span><b>{inr(trip.budget)} budget</b></div></div>
      </button>
    })}</div>
  </>
}

export function BudgetScreen({ trip, actor, open }: { trip: Trip; actor: string; open: (target: PaymentTarget) => void }) {
  const book = ledger(trip)
  const goal = trip.members.length * trip.contribution
  const percent = goal ? Math.floor(book.totalCollected * 100 / goal) : 0
  const categoryData = categories.map((key, index) => ({ name: key, value: trip.expenses.filter(item => item.kind !== 'personal' && item.category === key).reduce((sum, item) => sum + item.amount, 0), color: colors[index] })).filter(item => item.value)
  const chartData = categoryData.map(item => ({ ...item, value: item.value / 100 }))
  return <>
    <div className="dashboard-top"><Budget trip={trip}/><section className="panel contributions"><span className="tile-icon mint"><UsersRound size={20}/></span><h2>Contribution tracker</h2><p><strong>{inr(book.totalCollected)}</strong> / {inr(goal)} collected</p><div className="meter"><Progress label="Contributions collected" value={percent}/><span>{percent}%</span></div><small>{inr(Math.max(0, goal - book.totalCollected))} remaining to collect</small></section></div>
    <div className="dashboard-bottom">
      <section><SectionHead title="Member contributions"/><div className="panel rows">{trip.members.map(member => {
        const amount = book.collected[member.id] || 0
        const state = amount >= trip.contribution ? 'Confirmed' : trip.payments.some(item => item.kind === 'advance' && item.from === member.id && item.status === 'reported') ? 'Reported' : 'Pending'
        const limit = paymentLimit(trip, 'advance', member.id, trip.owner)
        return <div className="member-row" key={member.id}><Avatar member={member}/><span className="row-title"><b>{member.name}</b><small>{member.id === trip.owner ? 'Organizer' : 'Member'} · {inr(amount)} received</small></span><span className={'status-pill ' + state.toLowerCase()}>{state}</span>
          {limit > 0 && (actor === member.id || actor === trip.owner) && <button className="button secondary small" onClick={() => open({ kind: 'advance', from: member.id, to: trip.owner })}>{actor === member.id ? actor === trip.owner ? 'Record' : 'Pay' : 'Cash'}</button>}
          {limit > 0 && actor === trip.owner && actor !== member.id && <a className="icon-button" aria-label={'Remind ' + member.name + ' on WhatsApp'} href={'https://wa.me/?text=' + encodeURIComponent('Hi ' + member.name + ', your pending contribution for ' + trip.name + ' is ' + inr(limit) + '. ' + inviteUrl(trip))} target="_blank" rel="noreferrer"><ExternalLink size={16}/></a>}
        </div>
      })}</div><div className="below"><GroupBalanceNotice trip={trip}/></div></section>
      <section><SectionHead title="Category spending"/><div className="panel category-panel">
        {chartData.length ? <><Suspense fallback={<div className="category-chart"/>}><CategoryChart data={chartData}/></Suspense>
        {categoryData.map(item => <div className="category-row" key={item.name}><span className="dot" style={{ background: item.color }}/><span>{item.name}</span><b>{inr(item.value)}</b></div>)}</> : <p>No trip expenses yet.</p>}
        <div className="category-row emergency"><Wallet size={17}/><span>Emergency reserve</span><b>{inr(trip.emergency)}</b></div>
      </div></section>
    </div>
  </>
}

export function ExpenseScreen({ trip, open }: { trip: Trip; open: (expense: Expense) => void }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All categories')
  const entries = useMemo(() => [...trip.expenses].sort((a, b) => b.date.localeCompare(a.date))
    .filter(item => (category === 'All categories' || category === item.category) && item.title.toLowerCase().includes(query.toLowerCase().trim())), [trip.expenses, category, query])
  return <>
    <div className="dashboard-top"><TripHero trip={trip}/><Budget trip={trip}/></div>
    <div className="list-toolbar"><label className="search"><Search size={18}/><input aria-label="Search expenses" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search expenses"/></label>
    <select className="filter-select" aria-label="Expense category" value={category} onChange={event => setCategory(event.target.value)}><option>All categories</option>{categories.map(item => <option key={item}>{item}</option>)}</select></div>
    {entries.length ? <div className="panel"><ExpenseRows expenses={entries} trip={trip} onClick={open}/></div> :
      <Empty image="empty-expenses" title={trip.expenses.length ? 'No matching expenses' : 'No expenses yet'} description={trip.expenses.length ? 'Change the category or search term.' : 'Add an expense to see it here.'}/>}
  </>
}

export function Balances({ trip, actor, open, review }: { trip: Trip; actor: string; open: (target: PaymentTarget) => void; review: (payment: Payment, operation: 'confirm' | 'withdraw') => void }) {
  const book = ledger(trip)
  const net = book.net[actor] || 0
  return <>
    <div className="balance-hero panel"><span className="tile-icon mint">{net < 0 ? <ArrowUpRight size={24}/> : <ArrowDownLeft size={24}/>}</span><div><span>{net < 0 ? 'You owe' : net > 0 ? 'You’ll receive' : 'Your balance'}</span><strong>{inr(Math.abs(net))}</strong></div><p>Only confirmed settlements change the balance.</p></div>
    <div className="dashboard-bottom">
      <section><SectionHead title="Who pays whom"/>{book.settlements.length ?
      <div className="panel rows">{book.settlements.map(item => <div className="member-row" key={item.from + item.to}><Avatar member={trip.members.find(member => member.id === item.from)}/><span className="row-title"><b>{person(trip, item.from)} <ArrowRight size={13}/> {person(trip, item.to)}</b><small>Settlement</small></span><b>{inr(item.amount)}</b>{(actor === item.from || actor === item.to) && paymentLimit(trip, 'settlement', item.from, item.to) > 0 && <button className="button secondary small" onClick={() => open({ ...item, kind: 'settlement' })}>{actor === item.from ? 'Settle' : 'Cash'}</button>}</div>)}</div> :
      <Empty title="Everyone is settled" description="Shared expenses and confirmed payments are balanced."/>}</section>
      <section><SectionHead title="Payment history"/>{trip.payments.length ?
      <div className="panel rows">{[...trip.payments].reverse().map(payment => <div className="payment-row" key={payment.id}>
        <div className="member-row"><span className={'tile-icon ' + (payment.kind === 'advance' ? 'sky' : 'mint')}><Banknote size={19}/></span><span className="row-title"><b>{person(trip, payment.from)} <ArrowRight size={13}/> {person(trip, payment.to)}</b><small>{payment.kind === 'advance' ? 'Contribution' : 'Settlement'} · {payment.method === 'upi' ? 'UPI' : payment.method === 'opening' ? 'Own funds' : 'Cash'} · {dateText(payment.date)}</small></span><span className="row-money"><b>{inr(payment.amount)}</b><span className={'status-pill ' + payment.status}>{payment.status}</span></span></div>
        {payment.status === 'reported' && (actor === payment.from || actor === payment.to) && <div className="payment-review">{actor === payment.to && <button className="button primary small" onClick={() => review(payment, 'confirm')}>Confirm receipt</button>}<button className="button secondary small" onClick={() => review(payment, 'withdraw')}>Withdraw report</button></div>}
      </div>)}</div> : <Empty title="No payments recorded" description="Reported and confirmed payments will appear here."/>}</section>
    </div>
  </>
}

export function Members({ trip, actor, profile, copy, switchDemo }: { trip: Trip; actor: string; profile: () => void; copy: (value: string) => void; switchDemo: (id: string) => void }) {
  return <>
    <TripHero trip={trip}/>
    <div className="dashboard-bottom">
      <section><SectionHead title="Trip members"/><div className="panel rows">{trip.members.map(member => <div className="member-row" key={member.id}><Avatar member={member}/><span className="row-title"><b>{member.name}{member.id === actor && <small> · You</small>}</b><small>{member.id === trip.owner ? 'Organizer' : 'Member'}</small></span>{member.id === actor && <button className="button secondary small" onClick={profile}><QrCode size={16}/> Payment profile</button>}</div>)}</div></section>
      <section><SectionHead title="Invite to trip"/><div className="panel settings-card">
        {trip.demo ? <label>Try a sample member<select value={actor} onChange={event => switchDemo(event.target.value)}>{trip.members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label> :
          <><SettingRow icon={<Copy size={18}/>} title={trip.code} detail="Copy invitation code" onClick={() => copy(trip.code)}/><SettingRow icon={<Link2 size={18}/>} title="Copy invite link" detail={cloud ? 'Share with a traveler' : 'Cross-device joining needs Supabase setup'} onClick={() => copy(inviteUrl(trip))}/></>}
      </div></section>
    </div>
  </>
}

const timeLabel = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number)
  return (hours % 12 || 12) + ':' + String(minutes).padStart(2, '0') + (hours >= 12 ? ' PM' : ' AM')
}
export function Plan({ trip, day, setDay, edit, toggle }: { trip: Trip; day: number; setDay: (day: number) => void; edit: (item?: Activity) => void; toggle: (item: Activity) => void }) {
  const items = trip.plan.filter(item => item.day === day).sort((a, b) => a.time.localeCompare(b.time))
  return <>
    <div className="list-toolbar">{days(trip) < 9 ? <div className="segments days">{Array.from({ length: days(trip) }, (_, i) => i + 1).map(item => <button className={item === day ? 'selected' : ''} aria-pressed={item === day} key={item} onClick={() => setDay(item)}>Day {item}</button>)}</div> :
    <select className="filter-select" aria-label="Itinerary day" value={day} onChange={event => setDay(Number(event.target.value))}>{Array.from({ length: days(trip) }, (_, i) => i + 1).map(item => <option key={item} value={item}>Day {item}</option>)}</select>}
    <b className="estimate">Day estimate <strong>{inr(items.reduce((sum, item) => sum + item.cost, 0))}</strong></b></div>
    {items.length ? <div className="timeline">{items.map(item => <article className="timeline-item panel" key={item.id}>
      <div className="timeline-main"><small><Clock3 size={15}/>{timeLabel(item.time)} · {item.kind}</small><h2><button onClick={() => edit(item)}>{item.title}</button></h2>{item.details && <p>{item.details}</p>}
      <div className="timeline-actions">{item.location && <a href={mapsUrl(item.location)} target="_blank" rel="noreferrer"><MapPin size={15}/>{item.location}</a>}<button className="text-button" onClick={() => toggle(item)}>{item.done ? <CircleCheck size={16}/> : <Check size={16}/>} {item.done ? 'Completed' : 'Mark complete'}</button></div></div>
      {item.image && <img src={asset(item.image)} alt=""/>}
    </article>)}</div> : <Empty image="empty-itinerary" title="Nothing planned for this day" description="Add a stop, hotel or transport detail."><button className="button primary small" onClick={() => edit()}><Plus size={16}/> Add itinerary item</button></Empty>}
  </>
}

export function SettingRow({ icon, title, detail, onClick }: { icon: React.ReactNode; title: string; detail?: string; onClick?: () => void }) {
  const values = <><span className="tile-icon mint">{icon}</span><span className="row-title"><b>{title}</b>{detail && <small>{detail}</small>}</span>{onClick && <ChevronRight size={16}/>}</>
  return onClick ? <button className="setting-row" onClick={onClick}>{values}</button> : <div className="setting-row">{values}</div>
}
export function SettingsView({ theme, name, setTheme, open, localBackup, upload, retry, google, pdf, csv, install, installable, canLink }: {
  theme: 'light' | 'dark'; name: string; setTheme: (theme: 'light' | 'dark') => void; open: () => void;
  localBackup: () => void; upload: () => void; retry: () => void; google: () => void; pdf: () => void; csv: () => void; install: () => void; installable: boolean; canLink: boolean
}) {
  const { sync, pending, online, linked, lastError } = useStore()
  return <div className="dashboard-bottom settings-grid">
    <section><SectionHead title="Profile & appearance"/><div className="panel settings-card">
      <SettingRow icon={<UserRound size={19}/>} title={name} detail={linked ? 'Google account linked' : 'Guest profile'}/>
      <SettingRow icon={<Link2 size={19}/>} title={linked ? 'Google account linked' : canLink ? 'Link Google account' : 'Sign in with Google'} detail={cloud ? 'Optional sign-in for access on other devices' : 'Available after Supabase is configured'} onClick={linked ? undefined : google}/>
      <div className="setting-row"><span className="tile-icon mint"><Settings size={18}/></span><span className="row-title"><b>Theme</b></span><div className="segments"><button aria-label="Light theme" aria-pressed={theme === 'light'} className={theme === 'light' ? 'selected' : ''} onClick={() => setTheme('light')}><Sun size={17}/></button><button aria-label="Dark theme" aria-pressed={theme === 'dark'} className={theme === 'dark' ? 'selected' : ''} onClick={() => setTheme('dark')}><Moon size={17}/></button></div></div>
      <SettingRow icon={<Smartphone size={19}/>} title="Install TourWallet" detail={installable ? 'Add the app to your home screen' : 'Use the install option in your browser menu'} onClick={install}/>
      <SettingRow icon={<UserRound size={19}/>} title="Welcome screen" detail="Get started or join a trip" onClick={open}/>
    </div></section>
    <section><SectionHead title="Data & backup"/><div className="panel settings-card">
      <SettingRow icon={online ? <Cloud size={19}/> : <CloudOff size={19}/>} title={online ? sync : 'Offline'} detail={pending ? pending + ' queued update' + (pending === 1 ? '' : 's') : 'Trip data is saved on this device'} onClick={cloud && online ? retry : undefined}/>
      {lastError && <p className="error settings-error">{lastError}</p>}
      <SettingRow icon={<Download size={19}/>} title="Download local backup" detail="Save all your own trips as JSON" onClick={localBackup}/>
      <SettingRow icon={<Upload size={19}/>} title="Restore from backup" detail="Import trips from a TourWallet JSON file" onClick={upload}/>
      <SettingRow icon={<FileSpreadsheet size={19}/>} title="Export CSV" detail="Expenses and payment history for the selected trip" onClick={csv}/>
      <SettingRow icon={<FileText size={19}/>} title="Export PDF" detail="Budget, expenses and balances for the selected trip" onClick={pdf}/>
    </div></section>
  </div>
}
