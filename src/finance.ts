import { inr, person, type Split, type Trip } from './model'

export function splitAmount(amount: number, method: Split, people: string[], weights: Record<string, number> = {}) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Enter a valid expense amount.')
  if (!people.length) throw new Error('Select at least one member.')
  if (method === 'custom' || method === 'percentage') {
    if (people.some(id => !Number.isSafeInteger(weights[id]) || weights[id] < 0)) throw new Error('Enter a valid share for each member.')
    const total = people.reduce((sum, id) => sum + weights[id], 0)
    if (method === 'custom') {
      if (total !== amount) throw new Error('Custom shares must add up to the expense amount.')
      return Object.fromEntries(people.map(id => [id, weights[id]]))
    }
    if (total !== 10000) throw new Error('Percentages must add up to 100%.')
  }
  const denominator = BigInt(method === 'percentage' ? 10000 : people.length)
  const portions = people.map((id, index) => {
    const scaled = BigInt(amount) * BigInt(method === 'percentage' ? weights[id] : 1)
    return { id, index, share: Number(scaled / denominator), fraction: Number(scaled % denominator) }
  })
  const spare = amount - portions.reduce((sum, part) => sum + part.share, 0)
  portions.sort((a, b) => b.fraction - a.fraction || a.index - b.index)
  return Object.fromEntries(portions.map((part, index) => [part.id, part.share + Number(index < spare)]))
}

export function ledger(trip: Trip) {
  const net: Record<string, number> = Object.fromEntries(trip.members.map(({ id }) => [id, 0]))
  const shares = { ...net }
  let spent = 0
  let groupSpent = 0
  for (const expense of trip.expenses) {
    if (expense.kind !== 'personal') spent += expense.amount
    if (expense.kind === 'fund') groupSpent += expense.amount
    for (const [id, share] of Object.entries(expense.shares)) shares[id] += share
    if (expense.kind !== 'shared') continue
    net[expense.payer] += expense.amount
    for (const [id, share] of Object.entries(expense.shares)) net[id] -= share
  }
  const collected = { ...Object.fromEntries(trip.members.map(({ id }) => [id, 0])) }
  for (const payment of trip.payments) {
    if (payment.status !== 'confirmed') continue
    if (payment.kind === 'advance') collected[payment.from] += payment.amount
    else {
      net[payment.from] += payment.amount
      net[payment.to] -= payment.amount
    }
  }
  const credits = Object.entries(net).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1])
  const debts = Object.entries(net).filter(([, amount]) => amount < 0).map(([id, amount]): [string, number] => [id, -amount]).sort((a, b) => b[1] - a[1])
  const settlements: { from: string; to: string; amount: number }[] = []
  for (const debt of debts) {
    for (const credit of credits) {
      const amount = Math.min(debt[1], credit[1])
      if (!amount) continue
      settlements.push({ from: debt[0], to: credit[0], amount })
      debt[1] -= amount
      credit[1] -= amount
    }
  }
  const totalCollected = Object.values(collected).reduce((a, b) => a + b, 0)
  return { spent, groupSpent, remaining: trip.budget - spent, net, shares, collected, totalCollected, fund: totalCollected - groupSpent, settlements }
}

export function settlementSummary(trip: Trip, settlements = ledger(trip).settlements) {
  const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
  const lines = settlements.map(({ from, to, amount }) =>
    '- ' + oneLine(person(trip, from)) + ' owes ' + oneLine(person(trip, to)) + ' ' + inr(amount))
  if (!lines.length) lines.push('Everyone is settled.')
  const waitingForConfirmation = trip.payments.some(payment => payment.kind === 'settlement' && payment.status === 'reported')
  if (waitingForConfirmation) lines.push('', 'Reported payments are included until the recipient confirms them.')
  return [oneLine(trip.name) + ' — Settlements', ...lines].join('\n')
}

export function paymentLimit(trip: Trip, kind: 'advance' | 'settlement', from: string, to: string, confirm = false) {
  const book = ledger(trip)
  const reports = trip.payments.filter(item => item.kind === kind && item.status === 'reported')
  const reservedBy = (direction: 'from' | 'to', member: string) => reports
    .filter(item => item[direction] === member).reduce((sum, item) => sum + item.amount, 0)
  if (kind === 'advance') {
    if (to !== trip.owner) return 0
    return Math.max(0, trip.contribution - (book.collected[from] || 0) - reservedBy('from', from))
  }
  const availableDebt = -(book.net[from] || 0) - reservedBy('from', from)
  const availableCredit = (book.net[to] || 0) - reservedBy('to', to)
  const pair = book.settlements.find(item => item.from === from && item.to === to)?.amount || 0
  const reservedPair = reports.filter(item => item.from === from && item.to === to).reduce((sum, item) => sum + item.amount, 0)
  return Math.max(0, Math.min(availableDebt, availableCredit, confirm ? Infinity : pair - reservedPair))
}
