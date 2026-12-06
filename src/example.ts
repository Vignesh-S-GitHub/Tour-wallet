import { splitAmount } from './finance'
import { today, uid, type Activity, type Expense, type Trip } from './model'

export function exampleTrip(owner: string): Trip {
  const start = today()
  const end = new Date(Date.parse(start) + 2 * 86400000).toISOString().slice(0, 10)
  const members = [
    { id: owner, name: 'Arun', avatar: 'arun-128' },
    { id: uid(), name: 'Kumar', avatar: 'kumar-128' },
    { id: uid(), name: 'Ravi', avatar: 'ravi-128' },
    { id: uid(), name: 'Vijay', avatar: 'vijay-128' },
  ]
  const ids = members.map(member => member.id)
  const expense = (title: string, category: Expense['category'], rupees: number, payer: string): Expense => ({
    id: uid(), title, category, payer, amount: rupees * 100, date: start, kind: 'shared', method: 'equal', notes: '',
    shares: splitAmount(rupees * 100, 'equal', ids),
  })
  const activity = (time: string, title: string, details: string, location: string, image: string, cost: number, kind: Activity['kind'] = 'Activity', day = 1): Activity => ({
    id: uid(), day, time, title, details, location, image, cost: cost * 100, kind, done: false,
  })
  return {
    id: uid(), localOnly: true, example: true, owner, name: 'Ooty Adventure', destination: 'Ooty, Tamil Nadu',
    start, end, budget: 2000000, contribution: 500000, emergency: 100000, image: 'ooty-banner', completed: false,
    code: uid().replaceAll('-', '').slice(0, 12).toUpperCase(), members,
    expenses: [
      expense('Cab to Ooty', 'Transport', 5000, owner),
      expense('Hotel', 'Accommodation', 4000, ids[1]),
      expense('Lunch at Ooty', 'Food & dining', 1200, ids[2]),
      expense('Botanical Garden Tickets', 'Activities', 1000, ids[3]),
      expense('Dinner in town', 'Food & dining', 800, ids[2]),
    ],
    payments: members.slice(0, 3).map(({ id }, index) => ({
      id: uid(), from: id, to: owner, amount: 500000, kind: 'advance',
      method: index === 0 ? 'opening' : 'cash', status: 'confirmed', date: start,
    })),
    plan: [
      activity('09:00', 'Arrive in Ooty', 'Check in and freshen up before exploring.', 'Ooty', 'ooty-town', 0, 'Hotel'),
      activity('11:00', 'Tea Garden Visit', 'Explore the scenic tea estates of Ooty.', 'Doddabetta Tea Factory', 'tea-garden', 900),
      activity('14:30', 'Boating & Sightseeing', 'Enjoy boating at Ooty Lake and nearby spots.', 'Ooty Lake', 'ooty-lake', 1600),
      activity('17:30', 'Return to town', 'Take the scenic road back to town.', 'Ooty', 'road-trip', 1000, 'Transport'),
      activity('10:00', 'Botanical Gardens', 'Take a walk through the gardens.', 'Government Botanical Garden Ooty', 'tea-garden', 350, 'Activity', 2),
      activity('10:00', 'Checkout & Return', 'Check out and head home.', 'Ooty', 'road-trip', 0, 'Transport', 3),
    ],
  }
}
