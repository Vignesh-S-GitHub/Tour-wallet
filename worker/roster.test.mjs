import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import worker from './roster.mjs'

const origin = 'https://test.example'
const route = '/v2/rooms/' + 'a'.repeat(43)
const owner = 'o'.repeat(43)
const member = 'm'.repeat(43)
const intent = '3de110e7-3dde-11ec-9f8a-fb01f4a3c11b'

function fixture() {
  const sqlite = new DatabaseSync(':memory:')
  for (const file of ['./schema.sql', './accounts.sql']) sqlite.exec(readFileSync(new URL(file, import.meta.url), 'utf8'))
  const broadcasts = []
  const env = {
    APP_ORIGIN: origin, AUTH_PEPPER: 'test-secret',
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql)
        const bound = params => ({
          bind: (...next) => bound(next),
          run: () => ({ meta: statement.run(...params) }),
          execute: () => statement.columns().length ? { results: statement.all(...params) } : { meta: statement.run(...params) },
          first: () => statement.get(...params),
          all: () => ({ results: statement.all(...params) }),
        })
        return bound([])
      },
      batch(statements) {
        sqlite.exec('BEGIN')
        try {
          const results = statements.map(statement => statement.execute())
          sqlite.exec('COMMIT')
          return results
        } catch (error) {
          sqlite.exec('ROLLBACK')
          throw error
        }
      },
    },
    TRIP_EVENTS: { idFromName: id => id, get: () => ({ fetch: () => Promise.resolve(broadcasts.push('changed')) }) },
  }
  const send = (method, path = '', body, token, prefix = route, accountToken) => worker.fetch(new Request(origin + prefix + path, {
    method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(accountToken ? { 'X-TourWallet-Account': accountToken } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, { waitUntil() {} })
  return { send, broadcasts, sqlite }
}

test('a shared edit is authenticated, ordered, replayable, idempotent, and removed on close', async () => {
  const { send, broadcasts } = fixture()
  const creation = { owner: 'organizer', snapshot: 'ciphertext', members: [{ id: 'organizer', body: 'name' }] }
  assert.equal((await send('PUT', '', creation, owner, route.replace('/v2/', '/v1/'))).status, 410)
  assert.equal((await send('GET', '', undefined, undefined, route.replace('/v2/', '/v1/'))).status, 410)
  assert.equal((await send('PUT', '', creation, owner)).status, 200)
  assert.equal((await send('GET', '/sync')).status, 403)
  assert.equal((await (await send('GET', '/sync', undefined, owner)).json()).active, false)
  assert.equal((await send('GET')).status, 403)
  assert.equal((await send('PUT', '/sync', { snapshot: 'current' }, member)).status, 403)
  assert.equal((await send('PUT', '/sync', { snapshot: 'current' }, owner)).status, 200)
  assert.equal((await send('POST', '/members', { id: 'traveler', body: 'name' }, member)).status, 403)
  assert.equal((await send('POST', '', { accountId: 'traveler' }, undefined, '/v2/sharing-accounts')).status, 410)
  const profile = await (await send('POST', '', { username: 'traveler', proof: '1'.repeat(64), displayName: 'Traveler' }, undefined, '/v3/account/register')).json()
  const account = profile.token
  const traveler = profile.account.id
  assert.equal((await send('GET', '', undefined, undefined, route, account)).status, 200)
  assert.equal((await send('POST', '/members', { id: 'organizer', body: 'name' }, member, route, account)).status, 403)
  assert.equal((await send('POST', '/members', { id: traveler, body: 'name' }, member, route, account)).status, 200)
  assert.equal((await send('GET', '/sync', undefined, account)).status, 403)
  assert.equal((await send('GET', '/payments/organizer')).status, 403)
  assert.equal((await send('POST', '/members', { id: 'cash-traveler', body: 'name' }, owner)).status, 200)

  const edit = { after: 0, operation: intent, body: 'encryptedEdit' }
  assert.equal((await send('POST', '/sync', edit)).status, 403)
  assert.equal((await send('POST', '/sync', edit, member)).status, 200)
  assert.equal((await send('POST', '/sync', edit, member)).status, 200)
  const another = { ...edit, operation: intent.replace(/b$/, 'c') }
  assert.equal((await send('POST', '/sync', another, owner)).status, 409)
  assert.equal((await send('POST', '/sync', { ...another, after: 1 }, owner)).status, 200)
  await send('PUT', '', { ...creation, snapshot: 'stale' }, owner)
  const state = await (await send('GET', '/sync?bootstrap=1', undefined, member)).json()
  assert.equal(state.snapshot, 'current')
  assert.equal(state.members.length, 3)
  assert.deepEqual(state.edits.map(({ sequence, actor }) => [sequence, actor]), [[1, traveler], [2, 'organizer']])
  assert.deepEqual((await (await send('GET', '/sync?after=1', undefined, member)).json()).edits.map(edit => edit.sequence), [2])
  assert.ok(broadcasts.length >= 6)
  assert.equal((await send('DELETE', '', undefined, owner)).status, 200)
  assert.equal((await send('GET', '/sync')).status, 404)
})


test('online accounts sign in separately, open shared links, and revoke every session on password reset', async () => {
  const { send, sqlite } = fixture()
  const auth = (action, body, token, method = 'POST') => send(method, '', body, token, '/v3/account/' + action)
  const username = 'example_traveler'
  const proof = '3'.repeat(64)
  const original = await auth('register', { username, proof, displayName: 'Traveler' })
  assert.equal(original.status, 201)
  const first = await original.json()
  assert.equal(first.account.username, username)
  assert.equal(first.account.displayName, 'Traveler')
  assert.match(first.recoveryCode, /^(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/)
  assert.equal(sqlite.prepare('SELECT verifier FROM auth_accounts').get().verifier === proof, false)
  assert.equal(sqlite.prepare('SELECT token_hash FROM auth_sessions').get().token_hash === first.token, false)
  assert.equal((await auth('register', { username: username.toUpperCase(), proof, displayName: 'Other' })).status, 409)
  assert.equal((await auth('login', { username, proof: '0'.repeat(64) })).status, 401)
  const second = await (await auth('login', { username, proof })).json()
  assert.notEqual(second.token, first.token)
  assert.equal(second.account.id, first.account.id)
  assert.equal(second.account.roomSeed, first.account.roomSeed)

  const creation = { owner: 'organizer', snapshot: 'ciphertext', members: [{ id: 'organizer', body: 'name' }] }
  assert.equal((await send('PUT', '', creation, owner)).status, 200)
  assert.equal((await send('GET', '', undefined, undefined, route, second.token)).status, 200)
  assert.equal((await send('POST', '/members', { id: first.account.id, body: 'name' }, member, route, first.token)).status, 200)
  assert.equal((await send('POST', '/members', { id: first.account.id, body: 'name' }, member, route, second.token)).status, 200)

  assert.equal((await auth('profile', { displayName: 'Updated name' }, second.token)).status, 200)
  const sameIdentity = await (await auth('session', undefined, first.token, 'GET')).json()
  assert.equal(sameIdentity.account.displayName, 'Updated name')
  assert.equal((await auth('recovery', { proof: '9'.repeat(64) }, second.token)).status, 401)
  const code = (await (await auth('recovery', { proof }, second.token)).json()).code
  const resetBody = { username, proof: '7'.repeat(64), code }
  assert.equal((await auth('reset', { ...resetBody, code: first.recoveryCode })).status, 401)
  const results = await Promise.all([auth('reset', resetBody), auth('reset', resetBody)])
  assert.deepEqual(results.map(response => response.status).sort(), [200, 401])
  for (const session of [first, second]) assert.equal((await auth('session', undefined, session.token, 'GET')).status, 401)
  assert.equal((await send('GET', '', undefined, undefined, route, second.token)).status, 403)
  assert.equal((await auth('login', { username, proof })).status, 401)
  const next = await (await auth('login', { username, proof: resetBody.proof })).json()
  assert.equal(next.account.id, first.account.id)
  assert.equal((await auth('logout', undefined, next.token)).status, 200)
  assert.equal((await auth('session', undefined, next.token, 'GET')).status, 401)
})

test('only a verified legacy room credential preserves the prior membership ID', async () => {
  const { send, sqlite } = fixture()
  const legacyId = 'old-traveler'
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(member))
  const hash = Buffer.from(digest).toString('hex')
  sqlite.prepare('INSERT INTO auth_legacy_memberships VALUES (?, ?, ?)').run('a'.repeat(43), hash, legacyId)
  const body = { username: 'legacy_traveler', proof: '4'.repeat(64), displayName: 'Returning traveler',
    migration: { room: 'a'.repeat(43), credential: owner } }
  assert.equal((await send('POST', '', body, undefined, '/v3/account/register')).status, 409)
  body.migration.credential = member
  const response = await send('POST', '', body, undefined, '/v3/account/register')
  assert.equal(response.status, 201)
  assert.equal((await response.json()).account.id, legacyId)
})
