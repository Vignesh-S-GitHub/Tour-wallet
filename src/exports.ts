import { inr, person, type Trip } from './model'
import { ledger } from './finance'

export function download(data: Blob, name: string) {
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 3000)
}

export function csv(trip: Trip) {
  const escape = (value: string | number) => {
    const text = String(value)
    const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  const data = [
    ['Date', 'Expense', 'Category', 'Payer', 'Type', 'Amount (INR)'],
    ...trip.expenses.map(item => [item.date, item.title, item.category, person(trip, item.payer), item.kind, item.amount / 100]),
    [],
    ['Date', 'Payment type', 'From', 'To', 'Method', 'Status', 'Amount (INR)'],
    ...trip.payments.map(item => [item.date, item.kind, person(trip, item.from), person(trip, item.to), item.method, item.status, item.amount / 100]),
  ]
  download(new Blob(['\uFEFF' + data.map(row => row.map(escape).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'TourWallet-expenses.csv')
}
export async function pdf(trip: Trip) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF()
  const book = ledger(trip)
  const money = (amount: number) => inr(amount).replace('₹', 'INR ')
  let y = 20
  const line = (text: string, size = 11) => {
    doc.setFontSize(size)
    const pieces: string[] = doc.splitTextToSize(text, 180)
    for (const piece of pieces) {
      if (y > 280) { doc.addPage(); y = 20 }
      doc.text(piece, 15, y)
      y += size === 20 ? 12 : 7
    }
  }
  line(trip.name, 20)
  line(trip.destination + '  /  ' + trip.start + ' to ' + trip.end)
  line('Budget ' + money(trip.budget) + '    Spent ' + money(book.spent) + '    Remaining ' + money(book.remaining))
  line('Advances collected ' + money(book.totalCollected) + '    Group fund remaining ' + money(book.fund))
  y += 6
  line('Expenses', 15)
  for (const item of trip.expenses) line([item.date, item.title, item.category, money(item.amount)].join('  /  '))
  y += 6
  line('Outstanding settlements', 15)
  for (const row of book.settlements) line(person(trip, row.from) + ' pays ' + person(trip, row.to) + '  /  ' + money(row.amount))
  y += 6
  line('Payments', 15)
  for (const item of trip.payments) line([item.date, item.kind, person(trip, item.from) + ' to ' + person(trip, item.to), item.method, item.status, money(item.amount)].join('  /  '))
  doc.save('TourWallet-trip.pdf')
}
