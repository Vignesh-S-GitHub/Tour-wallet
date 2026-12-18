import { lazy, Suspense, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Banknote, CalendarDays, Check, ChevronRight, CircleCheck, Cloud, CloudOff, Copy, Crown, Download, ExternalLink, FileSpreadsheet, FileText, Link2, MapPin, Moon, Pencil, Plus, QrCode, Search, Settings, Smartphone, Sun, Trash2, Upload, UserRound, UsersRound, Wallet } from 'lucide-react'
import { asset, categories, dateText, days, inr, person, rsvpLabels, rsvpOptions, status, timeText, tripDays, type Activity, type Expense, type Meetup, type Payment, type Person, type Rsvp, type Trip } from './model'
import { ledger, paymentLimit, settlementSummary } from './finance'
import { Avatar, Budget, Empty, ExpenseRows, Progress, SectionHead, StatStrip, TripHero, categoryIcons, colors } from './ui'
import { useStore } from './store'
import { GroupBalanceNotice, mapsUrl, PaymentQr, type PaymentTarget } from './forms'
import { qrPhotoUrl } from './qr-photo'
import { ChoiceField } from './fields'

const CategoryChart = lazy(() => import('./category-chart'))
const rsvpChoices = [{ value: 'unanswered', label: 'No response' }, ...rsvpOptions.map(value => ({ value, label: rsvpLabels[value] }))]

function MeetupRow({ meetup, edit }: { meetup: Meetup; edit?: () => void }) {
  return <div className="meetup-row">
    <span className="tile-icon mint"><MapPin size={18}/></span>
    <div className="meetup-copy"><small>Meetup spot</small><b>{meetup.location}</b>{meetup.time && <small>{timeText(meetup.time)}</small>}</div>
    <a className="icon-button" href={mapsUrl(meetup.location)} target="_blank" rel="noreferrer" aria-label="Open meetup spot in Maps"><ExternalLink size={16}/></a>
    {edit && <button type="button" className="icon-button" onClick={edit} aria-label="Edit meetup"><Pencil size={16}/></button>}
  </div>
}

export function Home({ trip, actor, navigate, openExpense, openActivity, addExpense }: {
  trip: Trip; actor: string; navigate: (route: string) => void; openExpense: (expense: Expense) => void; openActivity: (activity: Activity) => void; addExpense: () => void
}) {
  const latest = [...trip.expenses].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4)
  const upcoming = [...trip.plan].filter(item => !item.done).sort((a, b) => a.day - b.day || a.time.localeCompare(b.time)).slice(0, 2)
  return <>
    <div className="dashboard-top"><TripHero trip={trip} onOpen={() => navigate('overview')}/><Budget trip={trip} onOpen={() => navigate('budget')}/></div>
    <StatStrip trip={trip} actor={actor} onBalances={() => navigate('balances')} onBudget={() => navigate('budget')}/>
    <div className={'dashboard-bottom home-desktop-details' + (trip.meetup ? ' has-meetup' : '')}>
      <section className="home-recent"><SectionHead title="Recent expenses" action="View expenses" onAction={() => navigate('expenses')}/>
        {latest.length ? <div className="panel"><ExpenseRows expenses={latest} trip={trip} onClick={openExpense}/></div> : <Empty title="No expenses yet" description="Record your first expense to start tracking the trip."><button className="button secondary small" onClick={() => navigate('expense')}>Add expense</button></Empty>}
      </section>
      <section><SectionHead title="Trip itinerary" action="View plan" onAction={() => navigate('plan')}/>
        <div className="panel itinerary-preview"><div className="itinerary-banner" style={{ backgroundImage: 'linear-gradient(0deg,#102e2acc,transparent 90%),url(' + asset(upcoming[0]?.image || trip.image) + ')' }}>
          <div><CalendarDays size={16}/>{upcoming[0] ? 'Day ' + upcoming[0].day : tripDays(trip)}</div>
        </div>
        {trip.meetup && <MeetupRow meetup={trip.meetup}/>}
        <div className="home-upcoming">{upcoming.length ? upcoming.map(item => <button className="activity-preview" key={item.id} onClick={() => openActivity(item)}><span className="dot"/><span><b>{item.title}</b><small>{timeText(item.time)} · {item.kind}</small></span><ChevronRight size={16}/></button>) :
          <button className="activity-preview" onClick={() => navigate('plan')}><CalendarDays size={16}/><span><b>Plan your first activity</b><small>Pick a day to get started</small></span><ChevronRight size={16}/></button>}</div>
        </div>
      </section>
    </div>
    <section className="mobile-home-actions"><h2>Quick Shortcuts</h2>
      <div className="overview-links">{[
        { route: 'expenses', label: 'Expenses', icon: FileText }, { route: 'plan', label: 'Itinerary', icon: CalendarDays }, { route: 'members', label: 'Members', icon: UsersRound },
      ].map(({ route, label, icon: Icon }) => <button className="panel" key={route} onClick={() => navigate(route)}><Icon size={28}/>{label}</button>)}</div>
      <button className="button primary mobile-add-expense" onClick={addExpense}><Plus size={23}/> Add Expense</button>
    </section>
  </>
}

export function Trips({ trips, active, select, create, join }: { trips: Trip[]; active: string; select: (id: string) => void; create: () => void; join: () => void }) {
  const [filter, setFilter] = useState('All trips')
  const [query, setQuery] = useState('')
  const matching = trips.filter(trip => (filter === 'All trips' || status(trip) === filter) && (trip.name + ' ' + trip.destination).toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    <div className="list-toolbar"><label className="search"><Search size={18}/><input aria-label="Search trips" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search your trips…"/></label>
    <div className="segments wrap">{['All trips', 'Upcoming', 'Ongoing', 'Completed'].map(item => <button className={filter === item ? 'selected' : ''} aria-pressed={filter === item} key={item} onClick={() => setFilter(item)}>{item}</button>)}</div></div>
    {!matching.length && <Empty title="No matching trips" description="Try another search or change the trip filter."/>}
    <div className="trip-grid">{matching.map(trip => {
      const spent = ledger(trip).spent
      const pct = Math.round(trip.budget ? spent * 100 / trip.budget : 0)
      return <button className="trip-card panel" key={trip.id} onClick={() => select(trip.id)}><div className="trip-card-art" style={{ backgroundImage: 'url(' + asset(trip.image) + ')' }}/><div className="trip-card-text">
        <h2>{trip.name}</h2><span className="status-pill confirmed">{status(trip)}</span>
        <p><UsersRound size={14}/>{trip.members.length} members <CalendarDays size={14}/>{tripDays(trip)}</p>
        {trip.id === active && <small className="current-trip">Selected trip</small>}
      </div><div className="trip-card-money"><Wallet size={17}/><span>Budget: <b>{inr(trip.budget)}</b></span><span>Spent: <b>{inr(spent)}</b> ({pct}%)</span></div></button>
    })}</div>
    <div className="form-actions trips-mobile-actions"><button className="button primary" onClick={create}><Plus size={18}/> New Trip</button><button className="button secondary" onClick={join}><Link2 size={17}/> Join Trip</button></div>
  </>
}

export function BudgetScreen({ trip, actor, open }: { trip: Trip; actor: string; open: (target: PaymentTarget) => void }) {
  const book = ledger(trip)
  const goal = trip.members.length * trip.contribution
  const percent = goal ? Math.floor(book.totalCollected * 100 / goal) : 0
  const categoryData = categories.map((key, index) => ({ name: key, value: trip.expenses.filter(item => item.kind !== 'personal' && item.category === key).reduce((sum, item) => sum + item.amount, 0), color: colors[index] })).filter(item => item.value)
  const chartData = categoryData.map(item => ({ ...item, value: item.value / 100 }))
  return <>
    <div className="dashboard-top"><Budget trip={trip} variant="detail"/><section className="panel contributions"><span className="tile-icon mint"><UsersRound size={20}/></span><h2>Contribution tracker</h2><p><strong>{inr(book.totalCollected)}</strong> / {inr(goal)} collected</p><div className="meter"><Progress label="Contributions collected" value={percent}/><span>{percent}%</span></div><small>{inr(Math.max(0, goal - book.totalCollected))} remaining to collect</small></section></div>
    <div className="dashboard-bottom">
      <section><SectionHead title="Member contributions"/><div className="panel rows">{trip.members.map(member => {
        const amount = book.collected[member.id] || 0
        const state = amount >= trip.contribution ? 'Confirmed' : trip.payments.some(item => item.kind === 'advance' && item.from === member.id && item.status === 'reported') ? 'Reported' : 'Pending'
        const limit = paymentLimit(trip, 'advance', member.id, trip.owner)
        const canAct = limit > 0 && (actor === member.id || actor === trip.owner)
        return <div className="member-row contribution-row" key={member.id}>
          <Avatar member={member}/>
          <span className="row-title"><b>{member.name}</b><small>{member.id === trip.owner ? 'Organizer' : 'Member'}</small></span>
          <div className="contribution-value"><b>{inr(amount)}</b><span className={'status-pill ' + state.toLowerCase()}>{state}</span></div>
          {canAct && <div className="contribution-actions">
            <button className="button secondary small" onClick={() => open({ kind: 'advance', from: member.id, to: trip.owner })}>{actor === member.id ? actor === trip.owner ? 'Record' : 'Pay' : 'Cash'}</button>
            {actor === trip.owner && actor !== member.id && <a className="icon-button" aria-label={'Remind ' + member.name + ' on WhatsApp'} href={'https://wa.me/?text=' + encodeURIComponent('Hi ' + member.name + ', your pending contribution for ' + trip.name + ' is ' + inr(limit) + '.')} target="_blank" rel="noreferrer"><ExternalLink size={16}/></a>}
          </div>}
        </div>
      })}</div><div className="below"><GroupBalanceNotice trip={trip}/></div>
      <section className="below"><SectionHead title="Organizer payment"/><OrganizerPayment trip={trip} actor={actor} open={open}/></section></section>
      <section><SectionHead title="Category spending"/><div className="panel category-panel">
        {chartData.length ? <><Suspense fallback={<div className="category-chart"/>}><CategoryChart data={chartData}/></Suspense>
        {categoryData.map(item => { const Icon = categoryIcons[item.name]; return <div className="category-row" key={item.name}><Icon size={17}/><span>{item.name}</span><Progress label={item.name + ' share of spending'} value={book.spent ? item.value * 100 / book.spent : 0}/><b>{inr(item.value)}</b></div> })}</> : <p>No trip expenses yet.</p>}
        <div className="category-row emergency"><Wallet size={17}/><span>Emergency reserve</span><b>{inr(trip.emergency)}</b></div>
      </div></section>
    </div>
  </>
}

function OrganizerPayment({ trip, actor, open }: { trip: Trip; actor: string; open: (target: PaymentTarget) => void }) {
  const organizer = trip.members.find(member => member.id === trip.owner)
  if (!organizer) return null
  const eligible = paymentLimit(trip, 'advance', actor, trip.owner) > 0
  return <div className="panel organizer-payment">
    <span className="tile-icon mint"><QrCode size={25}/></span>
    <div><small>Pay to organizer</small><b>{organizer.name}</b>{organizer.upi && <small>{organizer.upi}</small>}
    {!organizer.upi && !qrPhotoUrl(organizer.qr) && <small>Payment details haven’t been added yet.</small>}</div>
    {organizer.qr && qrPhotoUrl(organizer.qr) && <div className="organizer-qr"><PaymentQr file={organizer.qr} name={organizer.name}/></div>}
    {eligible && <button className="button secondary small" onClick={() => open({ kind: 'advance', from: actor, to: trip.owner })}>{actor === trip.owner ? 'Record' : 'Contribute'}</button>}
  </div>
}

export function ExpenseScreen({ trip, open, add }: { trip: Trip; open: (expense: Expense) => void; add: () => void }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All categories')
  const entries = useMemo(() => [...trip.expenses].sort((a, b) => b.date.localeCompare(a.date))
    .filter(item => (category === 'All categories' || category === item.category) && item.title.toLowerCase().includes(query.toLowerCase().trim())), [trip.expenses, category, query])
  return <>
    <div className="dashboard-top"><TripHero trip={trip} variant="compact"/><Budget trip={trip} variant="detail"/></div>
    <details className="expense-filters"><summary>Filter expenses</summary><div className="list-toolbar"><label className="search"><Search size={18}/><input aria-label="Search expenses" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search expenses"/></label>
    <ChoiceField label="Expense category" compact options={['All categories', ...categories]} value={category} onValueChange={setCategory}/></div></details>
    <SectionHead title="Recent Expenses"/>
    {entries.length ? <div className="panel"><ExpenseRows expenses={entries} trip={trip} onClick={open}/></div> :
      <Empty image={trip.expenses.length ? undefined : asset('expense-journal', 'webp')} title={trip.expenses.length ? 'No matching expenses' : 'No expenses yet'} description={trip.expenses.length ? 'Change the category or search term.' : 'Add an expense to see it here.'}/>}
    <button className="button primary mobile-add-expense" onClick={add}><Plus size={22}/> Add Expense</button>
  </>
}

function SettlementPeople({ trip, from, to }: { trip: Trip; from: string; to: string }) {
  return <span className="settlement-people">
    <b>{person(trip, from)}</b>
    <span><ArrowRight size={13} aria-hidden="true"/> <span>{person(trip, to)}</span></span>
  </span>
}

export function Balances({ trip, actor, open, review, copy }: { trip: Trip; copy: (text: string) => void; actor: string; open: (target: PaymentTarget) => void; review: (payment: Payment, operation: 'confirm' | 'withdraw') => void }) {
  const book = ledger(trip)
  const net = book.net[actor] || 0
  return <>
    <div className="balance-banner"><img src={asset(trip.image)} alt=""/></div>
    <div className="notice settlement-notice"><Banknote size={22}/><div><b>Settlement tracking</b><p>Track who owes whom. Payments happen in your UPI app or in cash.</p></div></div>
    <div className={'balance-hero panel' + (net < 0 ? ' balance-hero--due' : '')}><span className={'tile-icon ' + (net < 0 ? 'sand' : 'mint')}>{net < 0 ? <ArrowUpRight size={24}/> : <ArrowDownLeft size={24}/>}</span><div><span>{net < 0 ? 'You owe' : net > 0 ? 'You’ll receive' : 'Your balance'}</span><strong>{inr(Math.abs(net))}</strong></div><p>Only confirmed settlements change the balance.</p></div>
    <div className="dashboard-bottom">
      <section><SectionHead title="Who pays whom" action={book.settlements.length ? 'Copy summary' : undefined} onAction={() => copy(settlementSummary(trip, book.settlements))}/>{book.settlements.length ?
        <div className="panel rows">{book.settlements.map(item => <div className="settlement-row" key={item.from + item.to}>
          <Avatar member={trip.members.find(member => member.id === item.from)}/>
          <SettlementPeople trip={trip} from={item.from} to={item.to}/>
          <b className="settlement-amount">{inr(item.amount)}</b>
          {(actor === item.from || actor === item.to) && paymentLimit(trip, 'settlement', item.from, item.to) > 0 && <button className="button secondary small settlement-action" onClick={() => open({ ...item, kind: 'settlement' })}>{actor === item.from ? 'Settle' : 'Cash'}</button>}
        </div>)}</div> :
        <Empty image={asset('expense-journal', 'webp')} title="Everyone is settled" description="Shared expenses and confirmed payments are balanced."/>}</section>
      <section><SectionHead title="Payment history"/>{trip.payments.length ?
        <div className="panel rows">{[...trip.payments].reverse().map(payment => <div className="payment-row" key={payment.id}>
          <div className="settlement-row"><span className={'tile-icon ' + (payment.kind === 'advance' ? 'sky' : 'mint')}><Banknote size={19}/></span>
            <div className="settlement-details"><SettlementPeople trip={trip} from={payment.from} to={payment.to}/>
              <small>{payment.kind === 'advance' ? 'Contribution' : 'Settlement'} · {payment.method === 'upi' ? 'UPI' : payment.method === 'opening' ? 'Own funds' : 'Cash'} · {dateText(payment.date)}</small>
            </div>
            <div className="settlement-amount"><b>{inr(payment.amount)}</b><span className={'status-pill ' + payment.status}>{payment.status}</span></div>
          </div>
          {payment.status === 'reported' && (actor === payment.from || actor === payment.to) && <div className="payment-review">{actor === payment.to && <button className="button primary small" onClick={() => review(payment, 'confirm')}>Confirm receipt</button>}<button className="button secondary small" onClick={() => review(payment, 'withdraw')}>Withdraw report</button></div>}
        </div>)}</div> : <Empty title="No payments recorded" description="Reported and confirmed payments will appear here."/>}</section>
    </div>
  </>
}

export function Members({ trip, actor, profile, add, share, openReply, tripNotice, respond }: {
  trip: Trip; actor: string; profile: () => void; add: () => void; share: () => void; openReply: () => void; tripNotice?: string;
  respond: (response: Rsvp | null) => Promise<void>
}) {
  const organizer = trip.owner === actor
  const canConnect = Boolean(trip.shareKey && !trip.liveRoster?.published && !trip.liveRoster?.closed)
  const self = trip.members.find(member => member.id === actor)
  const [savingRsvp, setSavingRsvp] = useState(false)
  const counts = { going: 0, maybe: 0, declined: 0 }
  for (const member of trip.members) if (member.rsvp) counts[member.rsvp] += 1
  return <>
    <section className="members-banner" style={{ backgroundImage: 'linear-gradient(0deg,#093d29b0,#083b2926),url(' + asset(trip.image) + ')' }}>
      <span className="tile-icon"><UsersRound size={23}/></span><div><h2>{trip.name}</h2><p>{trip.members.length} {trip.members.length === 1 ? 'member' : 'members'}</p></div>
    </section>
    <div className="dashboard-bottom">
      <section>
        <div className="panel rows">
          <div className="rsvp-summary" aria-label="RSVP totals">{rsvpOptions.map(value =>
            <span key={value} className={'status-pill ' + (value === 'going' ? 'confirmed' : value === 'maybe' ? 'pending' : 'neutral')}>{counts[value]} {rsvpLabels[value]}</span>)}</div>
          {self && !trip.completed && !trip.liveRoster?.closed && <div className="member-row rsvp-control">
            <span>Your RSVP</span>
            <ChoiceField label="Your RSVP" compact options={rsvpChoices} value={self.rsvp || 'unanswered'} disabled={savingRsvp}
              onValueChange={async value => {
                setSavingRsvp(true)
                try { await respond(rsvpOptions.find(option => option === value) || null) }
                finally { setSavingRsvp(false) }
              }}/>
          </div>}
          {trip.members.map(member => <div className="member-row" key={member.id}>
            <Avatar member={member}/>
            <span className="row-title"><b>{member.name}{member.id === actor && <small> · You</small>}</b>
              {member.rsvp && <small>{rsvpLabels[member.rsvp]}</small>}
            </span>
            <span className="status-pill neutral">{member.id === trip.owner && <Crown size={13}/>}{member.id === trip.owner ? 'Organizer' : 'Member'}</span>
          </div>)}
        </div>
      </section>
      <section>{(organizer || canConnect || tripNotice) && <><SectionHead title="Cross-device invitations"/>
        <div className="panel settings-card invite-settings">
          {tripNotice && <p className="trip-sync-status invitation-notice" role="status"><CloudOff size={15}/> {tripNotice}</p>}
          {organizer ? <>
            {!trip.completed && <SettingRow icon={<Link2 size={21}/>} title="Share trip invitation" detail="Send a link for travelers to join with an account" onClick={share}/>}
            {!trip.completed && <SettingRow icon={<Upload size={20}/>} title="Open a join reply" detail="Add a traveler who sent you their reply" onClick={openReply}/>}
            <SettingRow icon={<UsersRound size={20}/>} title="Add Traveler" detail="Include someone in trip splits" onClick={add}/>
          </> : canConnect && <>
            <SettingRow icon={<Link2 size={20}/>} title="Connect to the shared trip" detail="Open the organizer’s short invite or trip code" onClick={openReply}/>
            <SettingRow icon={<Upload size={20}/>} title="Send join reply" detail="For a trip shared as an offline file" onClick={share}/>
          </>}
        </div></>}
        {trip.members.some(member => member.id === actor) && <div className="panel settings-card payment-profile-card"><SettingRow icon={<QrCode size={21}/>} title="QR Setup (Payments)" detail="Manage your UPI ID and payment QR" onClick={profile}/></div>}
      </section>
    </div>
  </>
}

export function Plan({ trip, day, setDay, edit, toggle, editMeetup }: { trip: Trip; editMeetup?: () => void; day: number; setDay: (day: number) => void; edit: (item?: Activity) => void; toggle: (item: Activity) => void }) {
  const tripLength = days(trip)
  const items = trip.plan.filter(item => item.day === day).sort((a, b) => a.time.localeCompare(b.time))
  return <>
    {trip.meetup ? <div className="panel plan-meetup"><MeetupRow meetup={trip.meetup} edit={editMeetup}/></div>
      : editMeetup && <button type="button" className="text-button" onClick={editMeetup}><MapPin size={16}/> Pin meetup spot</button>}
    <div className={'list-toolbar itinerary-toolbar' + (tripLength < 9 ? ' itinerary-toolbar--days' : '')}>
      {tripLength < 9 ? <div className="segments days">
        {Array.from({ length: tripLength }, (_, i) => i + 1).map(item => <button className={item === day ? 'selected' : ''} aria-pressed={item === day} key={item} onClick={() => setDay(item)}>Day {item}</button>)}
      </div> : <ChoiceField label="Itinerary day" compact value={String(day)} onValueChange={value => setDay(Number(value))}
        options={Array.from({ length: tripLength }, (_, i) => ({ value: String(i + 1), label: 'Day ' + (i + 1) }))}/>}
      <button className="button secondary small" onClick={() => edit()}><Plus size={17}/> Add item</button>
    </div>
    <div className="itinerary-day-content" key={day}>
    {items.length ? <div className="timeline">{items.map(item => <article className="timeline-item panel" key={item.id}>
      <div className="timeline-main"><small><span className="timeline-dot"/>{timeText(item.time)}</small><h2><button onClick={() => edit(item)}>{item.title}</button></h2>{item.details && <p>{item.details}</p>}
      <div className="timeline-actions">{item.location && <a href={mapsUrl(item.location)} aria-label={'Open ' + item.location + ' in Maps'} target="_blank" rel="noreferrer"><MapPin size={15}/> Map</a>}<button className="text-button" onClick={() => toggle(item)}>{item.done ? <CircleCheck size={16}/> : <Check size={16}/>} {item.done ? 'Completed' : 'Mark complete'}</button></div></div>
      {item.image && <img src={asset(item.image)} alt=""/>}
    </article>)}</div> : <Empty image={asset('journey-notebook', 'webp')} title="Nothing planned for this day" description="Add a stop, hotel or transport detail."/>}
    {items.length > 0 && <div className="plan-summary">
      <div className="budget-callout panel"><Wallet size={26}/><span><small>Estimated Activity Cost</small></span><strong>{inr(items.reduce((sum, item) => sum + item.cost, 0))}</strong></div>
      <a className="panel button secondary" href={mapsUrl(trip.destination)} target="_blank" rel="noreferrer"><MapPin size={20}/> Open Destination in Maps <ExternalLink size={15}/></a>
    </div>}
    </div>
  </>
}

export function SettingRow({ icon, title, detail, onClick }: { icon: React.ReactNode; title: string; detail?: string; onClick?: () => void }) {
  const values = <><span className="tile-icon mint">{icon}</span><span className="row-title"><b>{title}</b>{detail && <small>{detail}</small>}</span>{onClick && <ChevronRight size={16}/>}</>
  return onClick ? <button className="setting-row" onClick={onClick}>{values}</button> : <div className="setting-row">{values}</div>
}
export function SettingsView({ theme, name, avatar, editName, setTheme, open, localBackup, upload, accountAction, recoveryAction, deleteAccountAction, pdf, csv, install, installable }: {
  theme: 'light' | 'dark'; name: string; avatar?: Person; editName: () => void; setTheme: (theme: 'light' | 'dark') => void; open: () => void;
  localBackup: () => void; upload: () => void; accountAction: () => void; recoveryAction: () => void; deleteAccountAction: () => void; pdf?: () => void; csv?: () => void; install: () => void; installable: boolean
}) {
  const { account } = useStore()
  return <div className="dashboard-bottom settings-grid">
    <section><SectionHead title="Profile & appearance"/><div className="panel settings-card">
      <div className="settings-profile">
        <img className="settings-profile-art" src={asset('ooty-banner')} alt=""/>
        <Avatar member={avatar} size={54}/>
        <div className="settings-profile-copy"><b>{name || (account ? 'Traveler' : 'Guest User')}</b>
          {account ? <p className="settings-username"><span>Username</span><strong>{account.username}</strong></p>
            : <p>Using TourWallet as a guest</p>}</div>
      </div>
      <SettingRow icon={<UserRound size={19}/>} title={name ? 'Edit display name' : 'Add your name'} detail="The name shown in your greeting" onClick={editName}/>
      <SettingRow icon={<UserRound size={19}/>} title={account ? 'Sign out to guest' : 'Sign in or create an account'} detail={account ? 'Switch to your guest workspace' : 'Use your account across devices'} onClick={accountAction}/>
      <SettingRow icon={<UserRound size={19}/>} title={account ? 'Password recovery' : 'Forgot password?'} detail={account ? 'Generate a one-time recovery code' : 'Reset with your saved recovery code'} onClick={recoveryAction}/>
      {account && <div className="danger-setting"><SettingRow icon={<Trash2 size={19}/>} title="Delete account" detail="Permanently remove your TourWallet account" onClick={deleteAccountAction}/></div>}
    </div></section>
    <section className="settings-appearance"><div className="panel settings-card">
      <div className="setting-row"><span className="tile-icon mint"><Settings size={18}/></span><span className="row-title"><b>Theme</b></span><div className="segments"><button aria-label="Light theme" aria-pressed={theme === 'light'} className={theme === 'light' ? 'selected' : ''} onClick={() => setTheme('light')}><Sun size={17}/> Light</button><button aria-label="Dark theme" aria-pressed={theme === 'dark'} className={theme === 'dark' ? 'selected' : ''} onClick={() => setTheme('dark')}><Moon size={17}/> Dark</button></div></div>
      <SettingRow icon={<Smartphone size={19}/>} title="Install TourWallet" detail={installable ? 'Add the app to your home screen' : 'Use the install option in your browser menu'} onClick={install}/>
      <SettingRow icon={<UserRound size={19}/>} title="Welcome screen" detail="Get started or join a trip" onClick={open}/>
    </div></section>
    <section className="settings-data"><SectionHead title="Data & backup"/><div className="panel settings-card">
      <SettingRow icon={<CloudOff size={19}/>} title="Offline mode" detail="Your saved trip data is available offline"/>
      <SettingRow icon={<Download size={19}/>} title="Local Backup" detail="Save all your own trips as JSON" onClick={localBackup}/>
      <SettingRow icon={<Upload size={19}/>} title="Restore from backup" detail="Import trips from a TourWallet JSON file" onClick={upload}/>
      {csv && <SettingRow icon={<FileSpreadsheet size={19}/>} title="Export CSV" detail="Expenses and payment history for the selected trip" onClick={csv}/>}
      {pdf && <SettingRow icon={<FileText size={19}/>} title="Export PDF" detail="Budget, expenses and balances for the selected trip" onClick={pdf}/>}
    </div></section>
  </div>
}
