import { splitAmount } from './finance'
import type { Activity, Expense, Trip } from './model'

const members = ['Arun', 'Kumar', 'Ravi', 'Vijay'].map(name => ({ id: name.toLowerCase(), name, avatar: name.toLowerCase() + '-128' }))
const shared = members.map(member => member.id)
const expenses: Expense[] = [
  { id: 'cab', title: 'Cab to Ooty', category: 'Transport', amount: 500000, payer: 'arun', kind: 'fund', date: '2025-03-16', method: 'equal', shares: splitAmount(500000, 'equal', shared), notes: '' },
  { id: 'hotel', title: 'Hill View Hotel', category: 'Accommodation', amount: 400000, payer: 'arun', kind: 'shared', date: '2025-03-15', method: 'equal', shares: splitAmount(400000, 'equal', shared), notes: '' },
  { id: 'food', title: 'Lunch at Ooty', category: 'Food & dining', amount: 200000, payer: 'kumar', kind: 'fund', date: '2025-03-15', method: 'equal', shares: splitAmount(200000, 'equal', shared), notes: '' },
  { id: 'garden', title: 'Botanical Garden tickets', category: 'Activities', amount: 100000, payer: 'ravi', kind: 'fund', date: '2025-03-14', method: 'equal', shares: splitAmount(100000, 'equal', shared), notes: '' },
]
const plan: Activity[] = [
  { id: 'arrive', title: 'Arrive in Ooty', day: 1, time: '09:00', location: 'Ooty, Tamil Nadu', cost: 0, details: 'Check in and drop your bags.', done: false, image: 'ooty-town', kind: 'Hotel' },
  { id: 'tea', title: 'Tea garden visit', day: 1, time: '11:00', location: 'Doddabetta Tea Factory, Ooty', cost: 120000, details: 'Explore the tea estates and stop for a tasting.', done: false, image: 'tea-garden', kind: 'Activity' },
  { id: 'lake', title: 'Boating & sightseeing', day: 1, time: '14:30', location: 'Ooty Lake', cost: 180000, details: 'Rent a boat and walk around the lake.', done: false, image: 'ooty-lake', kind: 'Activity' },
  { id: 'return', title: 'Checkout & return', day: 3, time: '17:30', location: 'Ooty bus stand', cost: 50000, details: 'Check out before heading home.', done: false, image: 'road-trip', kind: 'Transport' },
]
const ooty: Trip = {
  id: 'ooty', name: 'Ooty Adventure', destination: 'Ooty, Tamil Nadu', start: '2025-03-14', end: '2025-03-16',
  budget: 2000000, emergency: 200000, contribution: 500000, owner: 'arun', members, code: 'OOTY2025',
  completed: false, image: 'ooty-banner', expenses, plan, demo: true,
  payments: members.slice(0, 3).map(({ id }) => ({ id: 'advance-' + id, from: id, to: 'arun', amount: 500000,
    kind: 'advance', method: id === 'arun' ? 'opening' : 'cash', status: 'confirmed', date: '2025-03-14' })),
}
export const examples: Trip[] = [
  ooty,
  { ...ooty, id: 'goa', name: 'Goa Getaway', destination: 'South Goa, Goa', start: '2025-05-22', end: '2025-05-25', budget: 3000000, emergency: 300000, contribution: 750000, image: 'goa', code: 'GOA2025', expenses: [], plan: [], payments: [] },
  { ...ooty, id: 'munnar', name: 'Munnar Escape', destination: 'Munnar, Kerala', start: '2025-01-17', end: '2025-01-19', budget: 1800000, contribution: 450000, image: 'munnar', code: 'MUNNAR25', completed: true, plan: [], payments: [], expenses: [{...expenses[1], id: 'stay', title: 'Weekend stay', amount: 1800000, shares: splitAmount(1800000, 'equal', shared)}] },
]
