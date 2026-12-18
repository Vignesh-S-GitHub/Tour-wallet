import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowDownLeft, ArrowRight, ArrowUpRight, BedDouble, CalendarDays, CarFront, ChevronRight, CircleHelp, Coffee, Compass, IndianRupee, MapPin, Plane, ShoppingBag, UserRound, UsersRound, Wallet, X } from 'lucide-react'
import { asset, dateText, inr, status, tripDays, type Category, type Expense, type Person, type Trip } from './model'
import { ledger } from './finance'

export const categoryIcons = { 'Transport': CarFront, 'Accommodation': BedDouble, 'Food & dining': Coffee, 'Activities': Compass, 'Shopping': ShoppingBag, 'Other': CircleHelp }
export const colors = ['#08795b', '#2da786', '#7ab5a2', '#c9a453', '#8e78b8', '#6886a2']
export const categoryClass = (category: Category) => 'cat-' + Object.keys(categoryIcons).indexOf(category)

export function Avatar({ member, size = 36 }: { member?: Person; size?: number }) {
  const initials = member?.name.trim().match(/^[^\s]+/u)?.[0]
  return <span className="avatar" aria-hidden="true" style={{ width: size, height: size }}>
    {member?.avatar ? <img src={asset(member.avatar)} alt=""/> :
      initials ? Array.from(initials).slice(0, 2).join('').toUpperCase() : <UserRound size={Math.round(size / 2)}/>}
  </span>
}
export function Brand() {
  return <span className="brand"><span className="brand-symbol"><img src={asset('logo-mark-128')} alt="" /></span><span>Tour<span>Wallet</span><small>Plan Together. Spend Smarter.</small></span></span>
}
export function TripHero({ trip, onOpen, variant = 'standard' }: { trip: Trip; onOpen?: () => void; variant?: 'standard' | 'overview' | 'compact' }) {
  const state = status(trip)
  return <section className={'trip-hero trip-hero--' + variant} style={{ backgroundImage: 'linear-gradient(0deg,#062a24 0%,#082b22a8 32%,transparent 76%),url("' + asset(trip.image) + '")' }}>
    <div className="hero-footer">
      <div>
        {variant !== 'compact' && state === 'Ongoing' && <span className="hero-active"><Plane size={13}/> Active trip</span>}
        <h2>{trip.name}</h2>
        <div className="hero-meta"><span><UsersRound size={16}/>{trip.members.length} {trip.members.length === 1 ? 'member' : 'members'}</span><span><CalendarDays size={15}/>{tripDays(trip)}</span><span className="hero-location"><MapPin size={14}/>{trip.destination}</span></div>
      </div>
      <div className="hero-aside">
        {onOpen && <button type="button" className="hero-button" onClick={onOpen} aria-label="Open trip overview"><ArrowRight size={19}/></button>}
        <span className="hero-status">{state}</span>
      </div>
    </div>
  </section>
}
export function Progress({ value, label }: { value: number; label: string }) {
  const safe = Math.max(0, Math.min(100, value))
  return <div className="progress-track" role="progressbar" aria-label={label} aria-valuenow={Math.round(safe)}><span style={{ transform: 'scaleX(' + safe / 100 + ')' }}/></div>
}
export function Budget({ trip, onOpen, variant = 'home' }: { trip: Trip; onOpen?: () => void; variant?: 'home' | 'detail' | 'overview' }) {
  const book = ledger(trip)
  const pct = trip.budget ? Math.round(book.spent * 100 / trip.budget) : 0
  const remainingLabel = book.remaining < 0 ? 'Over budget' : 'Remaining'
  if (variant === 'overview') return <button className="budget-callout panel" type="button" onClick={onOpen}>
    <Wallet size={31}/><span><small>{book.remaining < 0 ? 'Over budget' : 'Remaining budget'}</small><strong>{inr(Math.abs(book.remaining))}</strong></span><ChevronRight size={21}/>
  </button>
  const amounts = [
    { label: remainingLabel, amount: Math.abs(book.remaining), key: 'remaining' },
    { label: 'Spent', amount: book.spent, key: 'spent' },
    { label: 'Total budget', amount: trip.budget, key: 'total' },
  ]
  return <section className={'panel budget-panel budget-panel--' + variant} aria-label="Trip budget">
    <div className="budget-amounts">{(variant === 'home' ? amounts : [...amounts].reverse()).map(({ label, amount, key }) => <div key={key} className={'budget-cell ' + key + (key === 'remaining' && book.remaining < 0 ? ' over-budget' : '')}><span>{label}</span><strong>{inr(amount)}</strong></div>)}</div>
    <div className="meter"><Progress value={pct} label="Budget used"/><span>{pct}%</span></div>
    {onOpen && <button className="text-button budget-link" onClick={onOpen}>Budget & contributions <ArrowRight size={16}/></button>}
  </section>
}
export function StatStrip({ trip, actor, onBalances, onBudget }: { trip: Trip; actor: string; onBalances: () => void; onBudget: () => void }) {
  const book = ledger(trip)
  const net = book.net[actor] || 0
  return <div className="stat-strip">
    <button onClick={onBalances}><span className={'tile-icon ' + (net < 0 ? 'sand' : 'mint')}>{net < 0 ? <ArrowUpRight size={19}/> : <ArrowDownLeft size={19}/>}</span><span><small>{net < 0 ? 'You owe' : net > 0 ? 'You’ll receive' : 'Your balance'}</small><b>{inr(Math.abs(net))}</b></span><ChevronRight className="stat-arrow" size={16}/></button>
    <button onClick={onBalances}><span className="tile-icon sky"><UsersRound size={19}/></span><span><small>Your share</small><b>{inr(book.shares[actor] || 0)}</b></span><ChevronRight className="stat-arrow" size={16}/></button>
    <button className="stat-contributions" onClick={onBudget}><span className="tile-icon mint"><IndianRupee size={19}/></span><span><small>Contributions collected</small><b>{inr(book.totalCollected)}</b></span><ChevronRight className="stat-arrow" size={16}/></button>
  </div>
}
export function ExpenseRows({ expenses, trip, onClick }: { expenses: Expense[]; trip: Trip; onClick: (expense: Expense) => void }) {
  return <div className="rows">{expenses.map(expense => {
    const Icon = categoryIcons[expense.category] || CircleHelp
    const payer = trip.members.find(member => member.id === expense.payer)?.name
    return <button type="button" className="expense-row" key={expense.id} onClick={() => onClick(expense)}>
      <span className={'tile-icon ' + categoryClass(expense.category)}><Icon size={19}/></span>
      <span className="row-title"><b>{expense.title}</b><small>{expense.category} <span>·</span> {expense.kind === 'fund' ? 'Group fund' : payer}</small></span>
      <span className="row-money"><b>{inr(expense.amount)}</b><small>{dateText(expense.date)}</small></span>
      <ChevronRight className="row-arrow" size={15}/>
    </button>
  })}</div>
}
export function SectionHead({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return <div className="section-head"><h2>{title}</h2>{action && <button type="button" className="text-button" onClick={onAction}>{action}<ArrowRight size={15}/></button>}</div>
}
export function Empty({ image, title, description, children }: { image?: string; title: string; description?: string; children?: ReactNode }) {
  return <div className={image ? "empty panel empty--illustrated" : "empty panel"}>{image && <img src={image} alt=""/>}<h3>{title}</h3>{description && <p>{description}</p>}{children}</div>
}
export function Sheet({ title, description, close, children }: { title: string; description?: string; close: () => void; children: ReactNode }) {
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Portal><Dialog.Overlay className="overlay"/><Dialog.Content className="sheet" aria-describedby={description ? undefined : ''}>
      <div className="sheet-head"><div><Dialog.Title>{title}</Dialog.Title>{description && <Dialog.Description>{description}</Dialog.Description>}</div>
      <Dialog.Close className="icon-button" aria-label="Close dialog"><X size={20}/></Dialog.Close></div>
      {children}
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>
}
