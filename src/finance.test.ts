import assert from 'node:assert/strict'
import { test } from 'node:test'
import { examples } from './demo'
import { ledger, paymentLimit, splitAmount } from './finance'
import type { Payment } from './model'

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
  const trip = examples[0]
  const result = ledger(trip)
  assert.equal(result.totalCollected, 1500000)
  assert.equal(result.spent, 1200000)
  assert.equal(result.groupSpent, 800000)
  assert.equal(result.remaining, 800000)
  assert.equal(result.fund, 700000)
  assert.deepEqual(result.net, { arun: 300000, kumar: -100000, ravi: -100000, vijay: -100000 })
})
test('reported partial payments reserve the amount without settling it', () => {
  const trip = structuredClone(examples[0])
  const payment: Payment = { id: 'p', kind: 'settlement', from: 'vijay', to: 'arun', amount: 40000, date: '2025-03-16', method: 'upi', status: 'reported' }
  trip.payments.push(payment)
  assert.equal(ledger(trip).net.vijay, -100000)
  assert.equal(paymentLimit(trip, 'settlement', 'vijay', 'arun'), 60000)
  payment.status = 'confirmed'
  assert.equal(ledger(trip).net.vijay, -60000)
  assert.equal(ledger(trip).spent, 1200000)
})
test('a confirmed partial advance increases the group fund and leaves debts unchanged', () => {
  const trip = structuredClone(examples[0])
  trip.payments.push({ id: 'p', kind: 'advance', from: 'vijay', to: 'arun', amount: 200000, date: '2025-03-16', method: 'cash', status: 'confirmed' })
  const book = ledger(trip)
  assert.equal(book.fund, 900000)
  assert.equal(book.net.arun, 300000)
  assert.equal(paymentLimit(trip, 'advance', 'vijay', 'arun'), 300000)
})
