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
  sqlite.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
  const broadcasts = []
  const env = {
    APP_ORIGIN: origin,
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql)
        const bound = params => ({
          bind: (...next) => bound(next),
          run: () => ({ meta: statement.run(...params) }),
          first: () => statement.get(...params),
          all: () => ({ results: statement.all(...params) }),
        })
        return bound([])
      },
      batch: statements => statements.map(statement => statement.all()),
    },
    TRIP_EVENTS: { idFromName: id => id, get: () => ({ fetch: () => Promise.resolve(broadcasts.push('changed')) }) },
  }
  const send = (method, path = '', body, token, prefix = route) => worker.fetch(new Request(origin + prefix + path, {
    method, headers: { Origin: origin, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, { waitUntil() {} })
  return { send, broadcasts }
}

test('a shared edit is authenticated, ordered, replayable, idempotent, and removed on close', async () => {
  const { send, broadcasts } = fixture()
  const creation = { owner: 'organizer', snapshot: 'ciphertext', members: [{ id: 'organizer', body: 'name' }] }
  assert.equal((await send('PUT', '', creation, owner, route.replace('/v2/', '/v1/'))).status, 410)
  assert.equal((await send('GET', '', undefined, undefined, route.replace('/v2/', '/v1/'))).status, 410)
  assert.equal((await send('PUT', '', creation, owner)).status, 200)
  assert.equal((await (await send('GET', '/sync')).json()).active, false)
  assert.equal((await send('PUT', '/sync', { snapshot: 'current' }, member)).status, 403)
  assert.equal((await send('PUT', '/sync', { snapshot: 'current' }, owner)).status, 200)
  assert.equal((await send('POST', '/members', { id: 'traveler', body: 'name' }, member)).status, 200)

  const edit = { after: 0, operation: intent, body: 'encryptedEdit' }
  assert.equal((await send('POST', '/sync', edit)).status, 403)
  assert.equal((await send('POST', '/sync', edit, member)).status, 200)
  assert.equal((await send('POST', '/sync', edit, member)).status, 200)
  const another = { ...edit, operation: intent.replace(/b$/, 'c') }
  assert.equal((await send('POST', '/sync', another, owner)).status, 409)
  assert.equal((await send('POST', '/sync', { ...another, after: 1 }, owner)).status, 200)
  await send('PUT', '', { ...creation, snapshot: 'stale' }, owner)
  const state = await (await send('GET', '/sync?bootstrap=1')).json()
  assert.equal(state.snapshot, 'current')
  assert.equal(state.members.length, 2)
  assert.deepEqual(state.edits.map(({ sequence, actor }) => [sequence, actor]), [[1, 'traveler'], [2, 'organizer']])
  assert.deepEqual((await (await send('GET', '/sync?after=1')).json()).edits.map(edit => edit.sequence), [2])
  assert.ok(broadcasts.length >= 6)
  assert.equal((await send('DELETE', '', undefined, owner)).status, 200)
  assert.equal((await send('GET', '/sync')).status, 404)
})
