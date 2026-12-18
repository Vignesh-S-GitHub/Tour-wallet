import type { LiveRoster } from './live-roster'

export const categories = ['Transport', 'Accommodation', 'Food & dining', 'Activities', 'Shopping', 'Other'] as const
export type Category = typeof categories[number]
export type Split = 'equal' | 'selected' | 'custom' | 'percentage'
export type Attachment = { name: string; type: string; data?: string; path?: string }
export const rsvpLabels = { going: 'Going', maybe: 'Maybe', declined: 'Can’t go' } as const
export type Rsvp = keyof typeof rsvpLabels
export const rsvpOptions = Object.keys(rsvpLabels) as Rsvp[]
export type Meetup = { location: string; time?: string }
export type Person = { id: string; name: string; avatar?: string; rsvp?: Rsvp; upi?: string; qr?: Attachment; paymentVersion?: string; pendingPayment?: string }
export type Expense = {
  id: string; title: string; amount: number; category: Category; payer: string
  kind: 'shared' | 'personal' | 'fund'; date: string; method: Split
  shares: Record<string, number>; weights?: Record<string, number>; receipt?: Attachment; notes: string
}
export type Payment = {
  id: string; from: string; to: string; amount: number; kind: 'advance' | 'settlement'
  method: 'upi' | 'cash' | 'opening'; status: 'reported' | 'confirmed'; date: string
}
export type Activity = { id: string; title: string; day: number; time: string; location: string; cost: number; details: string; done: boolean; image?: string; kind: 'Activity' | 'Hotel' | 'Transport' }
export type Trip = {
  id: string; name: string; destination: string; start: string; end: string; budget: number; emergency: number
  contribution: number; owner: string; members: Person[]; completed: boolean; image: string
  expenses: Expense[]; payments: Payment[]; plan: Activity[]; meetup?: Meetup
  shareKey?: string; liveRoster?: LiveRoster; sharedSequence?: number
}
const illustratedArt = new Set(['ooty-banner', 'goa', 'munnar', 'ooty-lake', 'welcome-board', 'join-board', 'split-travelers', 'western-ghats'])
const itineraryArt: Readonly<Record<string, string | undefined>> = {
  'tea-garden': 'ooty-banner',
  'ooty-town': 'ooty-banner',
  'road-trip': 'western-ghats',
}
export function asset(name: string, format?: string) {
  const image = Object.hasOwn(itineraryArt, name) ? itineraryArt[name]! : name
  return import.meta.env.BASE_URL + 'art/' + image + '.' + (format ?? (illustratedArt.has(image) ? 'webp' : 'png'))
}
export const uid = () => crypto.randomUUID()
export const toCents = (value: FormDataEntryValue | string | number | null) => {
  const text = String(value ?? '').trim()
  if (!text) return 0
  return /^\d{1,9}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : NaN
}
export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
export const dateText = (value: string, options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Date(value + 'T12:00:00').toLocaleDateString('en-IN', options)
export const timeText = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number)
  return (hours % 12 || 12) + ':' + String(minutes).padStart(2, '0') + (hours >= 12 ? ' PM' : ' AM')
}
export const days = (trip: Trip) => Math.max(1, Math.round((Date.parse(trip.end) - Date.parse(trip.start)) / 86400000) + 1)
export function status(trip: Trip) {
  if (trip.completed || trip.end < today()) return 'Completed'
  if (trip.start > today()) return 'Upcoming'
  return 'Ongoing'
}
export const inr = (amount: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: amount % 100 ? 2 : 0 }).format(amount / 100)
export const tripDays = (trip: Trip) => {
  const span = days(trip)
  return span === 1 ? '1 day' : span + ' days ' + (span - 1) + (span === 2 ? ' night' : ' nights')
}
export const person = (trip: Trip, id: string) => trip.members.find(member => member.id === id)?.name || 'Member'
