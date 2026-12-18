import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import worker, { TripEvents } from './roster.mjs'

const origin = 'https://test.example'
const route = '/v2/rooms/' + 'a'.repeat(43)
const owner = 'o'.repeat(43)
const member = 'm'.repeat(43)
const intent = '3de110e7-3dde-11ec-9f8a-fb01f4a3c11b'

function fixture() {
  const sqlite = new DatabaseSync(':memory:')
  for (const file of ['./schema.sql', './accounts.sql', './account-lifecycle.sql']) sqlite.exec(readFileSync(new URL(file, import.meta.url), 'utf8'))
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
  return { send, broadcasts, sqlite, env }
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
  assert.equal((await send('POST', '/sync', edit, undefined, route, account)).status, 200)
  assert.equal((await send('POST', '/sync', edit, undefined, route, account)).status, 200)
  const another = { ...edit, operation: intent.replace(/b$/, 'c') }
  assert.equal((await send('POST', '/sync', another, owner)).status, 409)
  assert.equal((await send('POST', '/sync', { ...another, after: 1 }, owner)).status, 200)
  await send('PUT', '', { ...creation, snapshot: 'stale' }, owner)
  const state = await (await send('GET', '/sync?bootstrap=1', undefined, undefined, route, account)).json()
  assert.equal(state.snapshot, 'current')
  assert.equal(state.members.length, 3)
  assert.deepEqual(state.edits.map(({ sequence, actor }) => [sequence, actor]), [[1, traveler], [2, 'organizer']])
  assert.deepEqual((await (await send('GET', '/sync?after=1', undefined, undefined, route, account)).json()).edits.map(edit => edit.sequence), [2])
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
  assert.equal((await send('GET', '', undefined, undefined, route, second.token)).status, 401)
  assert.equal((await auth('login', { username, proof })).status, 401)
  const next = await (await auth('login', { username, proof: resetBody.proof })).json()
  assert.equal(next.account.id, first.account.id)
  assert.equal((await auth('logout', undefined, next.token)).status, 200)
  assert.equal((await auth('session', undefined, next.token, 'GET')).status, 401)
})

test('retired browser-account migration is rejected', async () => {
  const { send } = fixture()
  const response = await send('POST', '', { username: 'legacy_traveler', proof: '4'.repeat(64), displayName: 'Returning traveler',
    migration: { room: 'a'.repeat(43), credential: member } }, undefined, '/v3/account/register')
  assert.equal(response.status, 410)
})


test('shared-trip access requires a current account session and reset disconnects its old live feed', async () => {
  const { send, sqlite, env } = fixture()
  const auth = (action, body) => send('POST', '', body, undefined, '/v3/account/' + action)
  const username = 'session_traveler'
  const proof = 'b'.repeat(64)
  const organizer = await (await auth('register', { username: 'session_organizer', proof, displayName: 'Organizer' })).json()
  const traveler = await (await auth('register', { username, proof, displayName: 'Traveler' })).json()
  const other = await (await auth('register', { username: 'session_other', proof, displayName: 'Other' })).json()
  const roomData = { owner: organizer.account.id, snapshot: 'ciphertext', members: [{ id: organizer.account.id, body: 'name' }] }
  const tokenDigest = async token => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex')

  assert.equal((await send('PUT', '', roomData, owner)).status, 403)
  assert.equal((await send('PUT', '', roomData, undefined, route, organizer.token)).status, 200)
  assert.equal((await send('PUT', '/sync', { snapshot: 'current' }, undefined, route, organizer.token)).status, 200)
  assert.equal((await send('POST', '/members', { id: traveler.account.id, body: 'name' }, undefined, route, traveler.token)).status, 200)
  assert.equal((await send('GET', '/sync', undefined, undefined, route, other.token)).status, 403)

  // Represent an existing room from before account sessions governed room access.
  const originalRoster = JSON.parse(sqlite.prepare('SELECT roster FROM rooms').get().roster)
  originalRoster.find(entry => entry.id === traveler.account.id).credential_hash = await tokenDigest(member)
  sqlite.prepare('UPDATE rooms SET owner_hash = ?, roster = ?').run(await tokenDigest(owner), JSON.stringify(originalRoster))
  assert.equal((await send('GET', '/sync', undefined, owner)).status, 401)
  assert.equal((await send('GET', '/sync', undefined, member)).status, 401)
  assert.equal((await send('GET', '/sync', undefined, member, route, other.token)).status, 403)

  const paymentPath = '/payments/' + traveler.account.id
  const photo = { version: intent, previous: null, body: 'encryptedPhoto' }
  const edit = { after: 0, operation: intent, body: 'encryptedEdit' }
  assert.equal((await send('PUT', paymentPath, photo, undefined, route, traveler.token)).status, 200)
  assert.equal((await send('GET', paymentPath, undefined, undefined, route, organizer.token)).status, 200)
  assert.equal((await send('DELETE', '', undefined, undefined, route, traveler.token)).status, 403)

  const feed = (actor, sessionHash) => ({
    received: [], closed: false,
    deserializeAttachment: () => ({ actor, sessionHash }),
    send(value) { this.received.push(value) },
    close() { this.closed = true },
  })
  const travelerFeed = feed(traveler.account.id, await tokenDigest(traveler.token))
  const organizerFeed = feed(organizer.account.id, await tokenDigest(organizer.token))
  const oldFeed = feed(traveler.account.id)
  const legacyFeed = feed('guest-organizer')
  const connections = [travelerFeed, organizerFeed, oldFeed, legacyFeed]
  const events = new TripEvents({ getWebSockets: () => connections.filter(socket => !socket.closed) }, env)
  const notify = () => events.fetch(new Request('https://trip-events.internal/', { method: 'POST' }))
  await notify()
  assert.deepEqual(travelerFeed.received, ['changed'])
  assert.deepEqual(legacyFeed.received, ['changed'])
  assert.equal(oldFeed.closed, true)

  assert.equal((await auth('reset', { username, code: traveler.recoveryCode, proof: 'c'.repeat(64) })).status, 200)
  assert.equal((await send('GET', '/sync', undefined, member, route, traveler.token)).status, 401)
  assert.equal((await send('POST', '/sync', edit, member, route, traveler.token)).status, 401)
  assert.equal((await send('GET', paymentPath, undefined, member, route, traveler.token)).status, 401)
  assert.equal((await send('PUT', paymentPath, photo, member, route, traveler.token)).status, 401)
  await notify()
  assert.deepEqual(travelerFeed.received, ['changed'])
  assert.equal(travelerFeed.closed, true)
  assert.deepEqual(organizerFeed.received, ['changed', 'changed'])

  const renewed = await (await auth('login', { username, proof: 'c'.repeat(64) })).json()
  assert.equal((await send('GET', '/sync', undefined, undefined, route, renewed.token)).status, 200)
  assert.equal((await send('POST', '/sync', edit, undefined, route, renewed.token)).status, 200)
  assert.equal((await send('DELETE', '', undefined, undefined, route, organizer.token)).status, 200)
})


test('signup retry keeps one account and returns the same recovery code', async () => {
  const { send, sqlite } = fixture()
  const register = data => send('POST', '', data, undefined, '/v3/account/register')
  const signup = { username: 'repeat_signup', displayName: 'New traveler', proof: 'e'.repeat(64), signupKey: 'r'.repeat(43) }
  const responses = await Promise.all([register(signup), register(signup)])
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 201])
  const [first, retry] = await Promise.all(responses.map(response => response.json()))
  assert.equal(first.account.id, retry.account.id)
  assert.equal(first.recoveryCode, retry.recoveryCode)
  assert.notEqual(first.token, retry.token)
  assert.equal((await register({ ...signup, signupKey: 'z'.repeat(43) })).status, 409)
  assert.equal((await register({ ...signup, proof: 'f'.repeat(64) })).status, 409)
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM auth_accounts').get().total, 1)
})

test('account deletion is self-service and removes credentials, sessions and owned shared data', async () => {
  const { send, sqlite } = fixture()
  const auth = (action, body, token, method = 'POST') => send(method, '', body, token, '/v3/account/' + action)
  const proof = 'e'.repeat(64)
  const details = { username: 'delete_me', displayName: 'Departing traveler', proof, signupKey: 'g'.repeat(43) }
  const target = await (await auth('register', details)).json()
  const secondSession = await (await auth('login', details)).json()
  const other = await (await auth('register', { username: 'other_traveler', displayName: 'Other traveler', proof })).json()
  const shared = route.replace(/a+$/, 'b'.repeat(43))
  const publish = (server, traveler) => send('PUT', '', { owner: traveler.account.id, snapshot: 'ciphertext',
    members: [{ id: traveler.account.id, body: 'name' }] }, undefined, server, traveler.token)
  assert.equal((await publish(route, target)).status, 200)
  assert.equal((await publish(shared, other)).status, 200)
  assert.equal((await send('POST', '/members', { id: target.account.id, body: 'name' }, undefined, shared, target.token)).status, 200)
  assert.equal((await send('PUT', '/sync', { snapshot: 'current' }, undefined, route, target.token)).status, 200)
  const photo = '/payments/' + target.account.id
  assert.equal((await send('PUT', photo, { body: 'ciphertext', previous: null, version: intent }, undefined, shared, target.token)).status, 200)
  assert.equal((await auth('delete', { proof, confirm: true })).status, 401)
  assert.equal((await auth('delete', { proof: 'a'.repeat(64), confirm: true }, target.token)).status, 403)
  assert.equal((await auth('delete', { proof }, target.token)).status, 400)

  const removed = await auth('delete', { proof, confirm: true, accountId: other.account.id }, target.token)
  assert.equal(removed.status, 200)
  assert.equal((await removed.json()).deleted, true)
  assert.equal(sqlite.prepare('SELECT * FROM auth_accounts WHERE id = ?').get(target.account.id), undefined)
  assert.equal(sqlite.prepare('SELECT * FROM auth_sessions WHERE account_id = ?').get(target.account.id), undefined)
  assert.equal(sqlite.prepare('SELECT * FROM auth_signup_attempts WHERE account_id = ?').get(target.account.id), undefined)
  assert.equal(sqlite.prepare('SELECT * FROM rooms WHERE owner_id = ?').get(target.account.id), undefined)
  assert.equal(sqlite.prepare('SELECT * FROM shared_trip_bases').get(), undefined)
  assert.equal((await auth('login', details)).status, 401)
  assert.equal((await auth('session', undefined, secondSession.token, 'GET')).status, 401)
  assert.equal((await send('GET', photo, undefined, undefined, shared, other.token)).status, 404)
  assert.equal((await send('GET', '/sync', undefined, undefined, shared, other.token)).status, 200)
  assert.equal((await auth('session', undefined, other.token, 'GET')).status, 200)
  const recreated = await auth('register', { ...details, signupKey: 'x'.repeat(43) })
  assert.equal(recreated.status, 201)
  assert.notEqual((await recreated.json()).account.id, target.account.id)
})
