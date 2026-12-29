import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import { bundleProbe } from './lib/workerProbe.mjs'
import { KEY, SECRET, until, voiceServer } from './lib/voiceServer.mjs'

// A muted player publishes nothing in the voice room: what the real ServerLiveKit asks of the voice server through the
// SDK (a stand-in answers), and what a player's token allows. The clients' part is in voiceRoom.test.js.

let bundle
let ServerLiveKit
before(async () => {
  bundle = await bundleProbe(`export { ServerLiveKit } from './src/core/systems/ServerLiveKit'`)
  ;({ ServerLiveKit } = await import(bundle.url))
})
after(() => bundle?.destroy())

// the voice system over that server, with p1 and p2 in the world and in the room. `look()`: the next look at the
// room, now; resolves with how long it was away
async function setUp(t, { url } = {}) {
  const server = await voiceServer(t)
  const env = { LIVEKIT_WS_URL: url ?? server.url, LIVEKIT_API_KEY: KEY, LIVEKIT_API_SECRET: SECRET }
  for (const [name, value] of Object.entries(env)) {
    const saved = process.env[name]
    process.env[name] = value
    t.after(() => (saved === undefined ? delete process.env[name] : (process.env[name] = saved)))
  }
  const lines = []
  t.mock.method(console, 'warn', line => lines.push(line))
  const timers = []
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout }
  const isLook = ms => ms === 1000 || ms === 15_000
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (!isLook(ms)) return real.set(fn, ms, ...args)
    const timer = { fn, ms, unref() {} }
    timers.push(timer)
    return timer
  })
  t.mock.method(globalThis, 'clearTimeout', timer => {
    if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1)
    else real.clear(timer)
  })
  const here = new Set(['p1', 'p2'])
  const sent = []
  const livekit = new ServerLiveKit({
    entities: { getPlayer: id => (here.has(id) ? {} : undefined) },
    network: { connecting: new Set(), send: (name, data) => sent.push([name, data]) },
  })
  t.after(() => livekit.destroy())
  here.forEach(id => server.inRoom.add(id))
  const look = async () => {
    assert.equal(timers.length, 1)
    const { fn, ms } = timers.shift()
    await fn()
    return ms
  }
  const told = n => until(() => server.given.length === n, `${n} changes`)
  // time for a request that should not be made
  const quiet = (ms = 50) => new Promise(resolve => real.set(resolve, ms))
  const grant = async id => jwt.verify((await livekit.serialize(id)).token, SECRET).video
  return { server, livekit, here, sent, lines, look, told, quiet, grant }
}

test('a mute takes the right to publish at the voice server; lifting it gives it back; nothing else changes', async t => {
  const { server, livekit, sent, lines, told, quiet } = await setUp(t)
  assert.equal(livekit.setMuted('p1', true), true)
  assert.deepEqual(sent, [['mute', { playerId: 'p1', muted: true }]], 'said at once, whatever the voice server does')
  await told(1)
  livekit.setMuted('p1', true)
  livekit.setMuted('p2', false)
  await quiet()
  assert.equal(server.given.length, 1, 'nothing changed, nothing asked')
  livekit.setMuted('p1', false)
  await told(2)
  const rest = {
    canSubscribe: true,
    canPublishSources: ['MICROPHONE', 'SCREEN_SHARE'],
    canUpdateMetadata: true,
  }
  assert.deepEqual(server.given, [
    ['p1', rest],
    ['p1', { ...rest, canPublish: true }],
  ])
  assert.deepEqual(lines, [])
})

test("a player's token says the same: muted, they come back without the right to publish", async t => {
  const { livekit, grant } = await setUp(t)
  const free = await grant('p1')
  livekit.setMuted('p1', true)
  const muted = await grant('p1')
  assert.equal(free.canPublish, true)
  assert.deepEqual(muted, { ...free, canPublish: false })
  assert.deepEqual(await grant('p2'), free)
  livekit.setMuted('p1', false)
  assert.deepEqual(await grant('p1'), free)
})

test('muted before the voice room is joined: no error, and one who comes with an earlier token is found', async t => {
  const { server, livekit, lines, look, told } = await setUp(t)
  server.inRoom.delete('p1')
  livekit.setMuted('p1', true)
  await told(1)
  assert.deepEqual(lines, [])
  assert.equal(await look(), 1000, 'the next look is a soon one')
  server.inRoom.add('p1')
  await look()
  await told(2)
  assert.deepEqual(server.told(), [
    ['p1', false],
    ['p1', false],
  ])
  assert.equal(await look(), 1000, 'and so are those after somebody was found')
  assert.equal(server.given.length, 2, 'everything is as it should be')
})

test('unmuted before the voice room is joined: one who comes with the token of a muted player is found, too', async t => {
  const { server, livekit, look, told } = await setUp(t)
  livekit.muted.add('p1')
  server.inRoom.delete('p1')
  livekit.setMuted('p1', false)
  await told(1)
  server.inRoom.add('p1')
  server.may.set('p1', { canSubscribe: true })
  await look()
  await told(2)
  assert.deepEqual(server.told().at(-1), ['p1', true])
})

test('muted and unmuted in quick succession: one request at a time, and the last word counts', async t => {
  const { server, livekit, told, quiet } = await setUp(t)
  server.hold(1)
  livekit.setMuted('p1', true)
  await told(1)
  livekit.setMuted('p1', false)
  livekit.setMuted('p1', true)
  livekit.setMuted('p1', false)
  livekit.setMuted('p2', true)
  await told(2)
  await quiet()
  assert.deepEqual(server.told(), [
    ['p1', false],
    ['p2', false],
  ])
  server.release()
  await told(3)
  await quiet()
  assert.deepEqual(server.told().slice(2), [['p1', true]])
  assert.equal(server.may.get('p1').canPublish, true)
})

test('a voice server that is down: the mute stands in the world, is said once in the log, and is made up for', async t => {
  const { server, livekit, sent, lines, look, told } = await setUp(t)
  server.fail(true)
  livekit.setMuted('p1', true)
  assert.deepEqual(sent, [['mute', { playerId: 'p1', muted: true }]])
  await told(1)
  await until(() => lines.length === 1)
  assert.match(lines[0], /^\[livekit\] telling the voice server who may speak failed, and is tried again: /)
  server.fail('UpdateParticipant')
  await look()
  await told(2)
  server.fail(false)
  await look()
  await told(3)
  assert.equal(lines.filter(line => line.includes('who may speak')).length, 1)
  await until(() => server.may.get('p1')?.canPublish === undefined && server.may.has('p1'))
})

test('a request that was given up and is carried out after the next one: the look puts it right', async t => {
  const { server, livekit, look, told } = await setUp(t)
  server.hold(1)
  livekit.setMuted('p1', true)
  livekit.setMuted('p1', false)
  // the first is given up after three seconds, and the second is made
  await told(2)
  assert.deepEqual(server.told(), [
    ['p1', false],
    ['p1', true],
  ])
  server.release()
  await until(() => server.may.get('p1').canPublish === undefined)
  await look()
  await told(3)
  await until(() => server.may.get('p1').canPublish === true)
})

test('a request that is given up: the look that passed it by meanwhile is followed by another soon', async t => {
  const { server, livekit, look, told, lines } = await setUp(t)
  server.hold(1)
  livekit.setMuted('p1', true)
  await told(1)
  assert.equal(await look(), 1000)
  await until(() => lines.length === 1)
  assert.equal(await look(), 1000)
  await told(2)
  await until(() => server.may.has('p1'))
  assert.equal(server.may.get('p1').canPublish, undefined)
})

test('a voice server that refuses every change is asked again soon for a while, then at the usual pace', async t => {
  const { server, livekit, look, told, lines, quiet } = await setUp(t)
  server.fail('UpdateParticipant')
  livekit.setMuted('p1', true)
  await told(1)
  await until(() => lines.length === 1)
  const waits = []
  for (let i = 0; i < 34; i++) {
    waits.push(await look())
    await told(i + 2)
    await quiet(5)
  }
  assert.deepEqual(waits, [...Array(30).fill(1000), ...Array(4).fill(15_000)])
  server.fail(false)
  await look()
  await until(() => server.may.has('p1'))
  assert.equal(lines.length, 1)
})

test('a look asks for nothing while the player is being told of; many at once are told of in turn', async t => {
  const { server, livekit, here, look, told, quiet } = await setUp(t)
  const many = Array.from({ length: 40 }, (_, i) => `m${i}`)
  for (const id of many) {
    here.add(id)
    server.inRoom.add(id)
  }
  server.hold(16)
  for (const id of many) livekit.setMuted(id, true)
  await told(16)
  await quiet()
  assert.equal(server.given.length, 16, 'at a time')
  await look()
  server.release()
  await told(40)
  await quiet()
  assert.deepEqual(server.told().sort(), many.map(id => [id, false]).sort(), 'once for each')
})

test('at the limit of the list a mute that is not made asks for nothing; the one who gives way comes back with the right', async t => {
  const { server, livekit, here, sent, told, quiet, look, grant } = await setUp(t)
  for (let i = 0; i < 1024; i++) livekit.muted.add(`m${i}`)
  for (const id of livekit.muted) here.add(id)
  assert.equal(livekit.setMuted('p1', true), false)
  await quiet()
  assert.deepEqual([sent, server.given], [[], []])
  // on their way in, with a token made while they were muted
  here.delete('m5')
  assert.equal((await grant('m5')).canPublish, false)
  assert.equal(livekit.setMuted('p1', true), true)
  await told(1)
  here.add('m5')
  server.inRoom.add('m5')
  server.may.set('m5', { canSubscribe: true })
  await look()
  await told(2)
  assert.deepEqual(server.told(), [
    ['p1', false],
    ['m5', true],
  ])
})

test('a muted player who leaves and comes back: removed, nothing asked for them meanwhile, and still muted', async t => {
  const { server, livekit, here, told, quiet, look, grant } = await setUp(t)
  livekit.setMuted('p1', true)
  await told(1)
  here.delete('p1')
  livekit.leave('p1')
  await livekit.keeper.settled('p1')
  assert.deepEqual(server.removed(), ['p1'])
  livekit.setMuted('p1', false)
  livekit.setMuted('p1', true)
  await quiet()
  assert.equal(server.given.length, 1)
  assert.equal((await grant('p1')).canPublish, false)
  here.add('p1')
  server.inRoom.add('p1')
  server.may.set('p1', { canSubscribe: true })
  await look()
  await quiet()
  assert.equal(server.given.length, 1, 'their token said it')
})

test('the server stops while a change is under way: nothing follows', async t => {
  const { server, livekit, told, quiet } = await setUp(t)
  server.hold(1)
  livekit.setMuted('p1', true)
  await told(1)
  livekit.setMuted('p1', false)
  livekit.destroy()
  livekit.setMuted('p2', true)
  server.release()
  await quiet()
  assert.equal(server.given.length, 1)
})

test('a look leaves alone who is not in the world, or not a player', async t => {
  const { server, livekit, here, look, quiet } = await setUp(t)
  server.inRoom.add('EG_1').add('gone')
  server.kinds.set('EG_1', 'EGRESS')
  server.may.set('EG_1', { canSubscribe: true })
  server.may.set('gone', { canSubscribe: true })
  await look()
  await quiet()
  assert.deepEqual(server.given, [])
  assert.deepEqual(server.removed(), ['gone'])
  // one who has left has nothing asked for them
  here.delete('p2')
  server.inRoom.delete('p2')
  livekit.setMuted('p2', true)
  await quiet()
  assert.deepEqual(server.given, [])
  assert.ok(livekit.muted.has('p2'))
})

test('without a voice server a mute is the list and the message', t => {
  for (const name of ['LIVEKIT_WS_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) {
    const saved = process.env[name]
    delete process.env[name]
    t.after(() => saved !== undefined && (process.env[name] = saved))
  }
  const livekit = new ServerLiveKit({ entities: { getPlayer: () => ({}) }, network: { send() {} } })
  t.after(() => livekit.destroy())
  assert.equal(livekit.setMuted('p1', true), true)
  assert.deepEqual([...livekit.muted], ['p1'])
})
