import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ledger, paymentLimit, settlementSummary, splitAmount } from './finance'
import type { Expense, Payment, Trip } from './model'

function tripFixture(): Trip {
  const members = ['owner', 'guestA', 'guestB', 'guestC'].map(id => ({ id, name: id }))
  const ids = members.map(member => member.id)
  const expense = (id: string, amount: number, kind: Expense['kind']): Expense => ({
    id, amount, kind, title: id, category: 'Other', payer: 'owner', date: '2026-01-01',
    method: 'equal', shares: splitAmount(amount, 'equal', ids), notes: '',
  })
  return {
    id: 'fixture', name: 'Fixture', destination: 'Fixture', start: '2026-01-01', end: '2026-01-02',
    budget: 2000000, emergency: 0, contribution: 500000, owner: 'owner', members,
    completed: false, image: 'ooty-banner', plan: [],
    expenses: [expense('fund', 800000, 'fund'), expense('shared', 400000, 'shared')],
    payments: ids.slice(0, 3).map(from => ({ id: from, from, to: 'owner', amount: 500000,
      kind: 'advance', method: 'cash', status: 'confirmed', date: '2026-01-01' })),
  }
}

test('all four splitting methods preserve the full amount in paise', () => {
  const members = ['a', 'b', 'c']
  assert.deepEqual(splitAmount(100, 'equal', members), { a: 34, b: 33, c: 33 })
  assert.deepEqual(splitAmount(100, 'selected', ['a', 'c']), { a: 50, c: 50 })
  assert.deepEqual(splitAmount(100, 'custom', members, { a: 10, b: 40, c: 50 }), { a: 10, b: 40, c: 50 })
  assert.deepEqual(splitAmount(101, 'percentage', members, { a: 5000, b: 3000, c: 2000 }), { a: 51, b: 30, c: 20 })
  assert.throws(() => splitAmount(100, 'percentage', members, { a: 4000, b: 3000, c: 2000 }), /100%/)
  assert.throws(() => splitAmount(100, 'custom', members, { a: 10, b: 30, c: 50 }), /expense amount/)
})
test('advances never count as expenses and group-fund payments create no personal debt', () => {
  const trip = tripFixture()
  const result = ledger(trip)
  assert.equal(result.totalCollected, 1500000)
  assert.equal(result.spent, 1200000)
  assert.equal(result.groupSpent, 800000)
  assert.equal(result.remaining, 800000)
  assert.equal(result.fund, 700000)
  assert.deepEqual(result.net, { owner: 300000, guestA: -100000, guestB: -100000, guestC: -100000 })
})
test('reported partial payments reserve the amount without settling it', () => {
  const trip = tripFixture()
  const payment: Payment = { id: 'p', kind: 'settlement', from: 'guestC', to: 'owner', amount: 40000, date: '2025-03-16', method: 'upi', status: 'reported' }
  trip.payments.push(payment)
  assert.equal(ledger(trip).net.guestC, -100000)
  assert.equal(paymentLimit(trip, 'settlement', 'guestC', 'owner'), 60000)
  payment.status = 'confirmed'
  assert.equal(ledger(trip).net.guestC, -60000)
  assert.equal(ledger(trip).spent, 1200000)
})
test('a confirmed partial advance increases the group fund and leaves debts unchanged', () => {
  const trip = tripFixture()
  trip.payments.push({ id: 'p', kind: 'advance', from: 'guestC', to: 'owner', amount: 200000, date: '2025-03-16', method: 'cash', status: 'confirmed' })
  const book = ledger(trip)
  assert.equal(book.fund, 900000)
  assert.equal(book.net.owner, 300000)
  assert.equal(paymentLimit(trip, 'advance', 'guestC', 'owner'), 300000)
})


test('the shared summary uses confirmed balances and warns about reports awaiting confirmation', () => {
  const trip = tripFixture()
  const payment: Payment = { id: 'summary', kind: 'settlement', from: 'guestC', to: 'owner', amount: 40025,
    date: '2025-03-16', method: 'cash', status: 'reported' }
  trip.payments.push(payment)
  assert.match(settlementSummary(trip), /guestC owes owner ₹1,000/)
  assert.match(settlementSummary(trip), /until the recipient confirms them/)
  payment.status = 'confirmed'
  assert.match(settlementSummary(trip), /guestC owes owner ₹599\.75/)
  assert.doesNotMatch(settlementSummary(trip), /Reported payments/)
})
