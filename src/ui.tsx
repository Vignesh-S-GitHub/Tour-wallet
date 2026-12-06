import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowDownLeft, ArrowRight, ArrowUpRight, BedDouble, CalendarDays, CarFront, ChevronRight, CircleHelp, Coffee, Compass, IndianRupee, MapPin, ShoppingBag, UsersRound, Wallet, X } from 'lucide-react'
import { asset, dateText, inr, status, tripDays, type Category, type Expense, type Person, type Trip } from './model'
import { ledger } from './finance'

export const categoryIcons = { 'Transport': CarFront, 'Accommodation': BedDouble, 'Food & dining': Coffee, 'Activities': Compass, 'Shopping': ShoppingBag, 'Other': CircleHelp }
export const colors = ['#08795b', '#2da786', '#7ab5a2', '#c9a453', '#8e78b8', '#6886a2']
export const categoryClass = (category: Category) => 'cat-' + Object.keys(categoryIcons).indexOf(category)

export function Avatar({ member, size = 36 }: { member?: Person; size?: number }) {
  return <span className="avatar" style={{ width: size, height: size }}>{member?.avatar ? <img src={asset(member.avatar)} alt="" /> : (member?.name || 'Guest').slice(0, 2).toUpperCase()}</span>
}
export function Brand() {
  return <span className="brand"><span className="brand-symbol"><img src={asset('logo-mark-128')} alt="" /></span><span>Tour<span>Wallet</span><small>Plan Together. Spend Smarter.</small></span></span>
}
export function TripHero({ trip, onOpen }: { trip: Trip; onOpen?: () => void }) {
  return <section className="trip-hero" style={{ backgroundImage: 'linear-gradient(0deg,rgba(7,38,32,.96),rgba(7,38,32,.10) 64%,transparent),url("' + asset(trip.image) + '")' }}>
    <div className="hero-top"><span className="hero-status"><span/>{status(trip)}</span>{trip.demo && <span className="hero-demo">Sample trip</span>}</div>
    <div className="hero-footer">
      <div><div className="hero-location"><MapPin size={14}/>{trip.destination}</div><h2>{trip.name}</h2>
      <div className="hero-meta"><span><CalendarDays size={15}/>{dateText(trip.start)} – {dateText(trip.end)}</span><span><UsersRound size={16}/>{trip.members.length} members</span><span>{tripDays(trip)}</span></div></div>
      {onOpen && <button type="button" className="hero-button" onClick={onOpen} aria-label="Open trip overview"><ArrowUpRight size={23}/></button>}
    </div>
  </section>
}
export function Progress({ value, label }: { value: number; label: string }) {
  const safe = Math.max(0, Math.min(100, value))
  return <div className="progress-track" role="progressbar" aria-label={label} aria-valuenow={Math.round(safe)}><span style={{ transform: 'scaleX(' + safe / 100 + ')' }}/></div>
}
export function Budget({ trip, onOpen }: { trip: Trip; onOpen?: () => void }) {
  const book = ledger(trip)
  const pct = trip.budget ? Math.round(book.spent * 100 / trip.budget) : 0
  return <section className="panel budget-panel">
    <div className="budget-heading"><span className="tile-icon mint"><Wallet size={20}/></span><div><h3>Trip budget</h3><p>{pct > 100 ? 'Over budget' : 'Remaining budget'}</p></div></div>
    <strong className="budget-number">{inr(book.remaining)}</strong>
    <div className="budget-detail"><div><span>Total budget</span><b>{inr(trip.budget)}</b></div><div><span>Spent</span><b>{inr(book.spent)}</b></div></div>
    <div className="meter"><Progress value={pct} label="Budget used"/><span>{pct}% used</span></div>
    {onOpen && <button className="text-button budget-link" onClick={onOpen}>Budget & contributions <ArrowRight size={16}/></button>}
  </section>
}
export function StatStrip({ trip, actor, onBalances, onBudget }: { trip: Trip; actor: string; onBalances: () => void; onBudget: () => void }) {
  const book = ledger(trip)
  const net = book.net[actor] || 0
  return <div className="stat-strip">
    <button onClick={onBalances}><span className="tile-icon mint">{net < 0 ? <ArrowUpRight size={19}/> : <ArrowDownLeft size={19}/>}</span><span><small>{net < 0 ? 'You owe' : 'You’ll receive'}</small><b>{inr(Math.abs(net))}</b></span><ChevronRight className="stat-arrow" size={16}/></button>
    <button onClick={onBalances}><span className="tile-icon sky"><UsersRound size={19}/></span><span><small>Your expense share</small><b>{inr(book.shares[actor] || 0)}</b></span><ChevronRight className="stat-arrow" size={16}/></button>
    <button onClick={onBudget}><span className="tile-icon sand"><IndianRupee size={19}/></span><span><small>Contributions collected</small><b>{inr(book.totalCollected)}</b></span><ChevronRight className="stat-arrow" size={16}/></button>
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
  return <div className="empty panel">{image && <img src={asset(image)} alt=""/>}<h3>{title}</h3>{description && <p>{description}</p>}{children}</div>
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
