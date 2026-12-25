import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import { VOICE_TOKEN_SECONDS } from '../src/core/extras/voiceToken.js'
import { fixture, sentTo, settle } from './lib/joinFixture.mjs'
import { bundleProbe } from './lib/workerProbe.mjs'
import { KEY, SECRET, until, voiceServer } from './lib/voiceServer.mjs'

// Who leaves the world leaves the voice room: what the network tells the voice system (the real ServerNetwork), and
// what that does with it (the real ServerLiveKit and SDK, over a stand-in voice server; voiceRemovals.test.js has
// the removals themselves).

function stage(t) {
  t.mock.method(console, 'log', () => {})
  const f = fixture(t)
  const left = []
  f.world.livekit.enabled = true
  f.world.livekit.leave = id => left.push(id)
  const enter = async id => {
    f.users.set(id, { id, name: id, avatar: null, rank: id === 'admin' ? 2 : 0 })
    const joined = await f.join({ authToken: id })
    return { ...joined, socket: f.network.sockets.get(id) }
  }
  f.world.settings.setHasAdminCode(true)
  return { f, left, enter }
}

test('a kicked player and one whose connection closes leave the voice room, once', async t => {
  const { f, left, enter } = stage(t)
  const admin = await enter('admin')
  await enter('kicked')
  const gone = await enter('gone')
  assert.deepEqual(left, [])
  f.send('kick', 'kicked', admin.socket)
  assert.deepEqual(left, ['kicked'])
  gone.ws.terminate()
  assert.deepEqual(left, ['kicked', 'gone'])
})

test('the late close of a connection its player has replaced is not a leaving; nor is the end of the server', async t => {
  const { f, left, enter } = stage(t)
  const first = await enter('p1')
  f.network.sockets.set('p1', { id: 'p1', disconnected: false })
  first.ws.terminate()
  assert.deepEqual(left, [])
  const second = await enter('p2')
  f.network.stopForFatal()
  second.ws.terminate()
  assert.deepEqual(left, [])
})

test('a player whose silent connection gives way to a new one: the old one leaves, once, before the new one gets a token', async t => {
  const { f, enter } = stage(t)
  const order = []
  f.world.livekit.leave = id => order.push(`leave ${id}`)
  f.world.livekit.serialize = async id => {
    order.push(`token for ${id}`)
    return null
  }
  f.network.takeoverPingMs = 1
  f.network.takeoverCloseMs = 1
  const first = await enter('p1')
  const again = await enter('p1')
  assert.equal(again.method, 'onSnapshot')
  assert.notEqual(again.socket, first.socket)
  f.network.onDisconnect(first.socket)
  assert.deepEqual(order, ['token for p1', 'leave p1', 'token for p1'])
})

test('a voice token on request: for the one who asks, within a budget, and not once they are gone', async t => {
  const { f, enter } = stage(t)
  const made = []
  let hold = null
  f.world.livekit.createToken = async id => {
    made.push(id)
    await hold
    return `token of ${id}`
  }
  const p1 = await enter('p1')
  const p2 = await enter('p2')
  const answers = async joined => {
    // (one after the other: each is written when the one before it is through)
    for (let i = 0; i < 4; i++) {
      await settle(2)
      joined.ws.drain()
    }
    return sentTo(joined.socket).filter(([name]) => name === 'onVoiceToken')
  }
  f.send('requestVoiceToken', { playerId: 'p2' }, p1.socket)
  assert.deepEqual(await answers(p1), [['onVoiceToken', { token: 'token of p1' }]])
  assert.deepEqual(await answers(p2), [])
  for (let i = 0; i < 20; i++) f.send('requestVoiceToken', undefined, p1.socket)
  await settle(2)
  assert.equal(made.length, 3)

  let made2
  hold = new Promise(resolve => (made2 = resolve))
  f.send('requestVoiceToken', undefined, p2.socket)
  assert.equal(made.at(-1), 'p2')
  p2.ws.terminate()
  const sent = t.mock.method(p2.socket, 'send', () => {})
  made2()
  await settle(4)
  assert.equal(sent.mock.callCount(), 0)
})

let bundle
let ServerLiveKit
before(async () => {
  bundle = await bundleProbe(`export { ServerLiveKit } from './src/core/systems/ServerLiveKit'`)
  ;({ ServerLiveKit } = await import(bundle.url))
})
after(() => bundle?.destroy())

function voice(t, env) {
  const names = ['LIVEKIT_WS_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']
  const saved = names.map(name => process.env[name])
  names.forEach((name, i) => (process.env[name] = env[i] ?? ''))
  t.after(() => {
    names.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name]
      else process.env[name] = saved[i]
    })
  })
  const players = new Set()
  const world = {
    entities: { getPlayer: id => (players.has(id) ? {} : undefined) },
    network: { connecting: new Set(), send() {} },
  }
  const livekit = new ServerLiveKit(world)
  t.after(() => livekit.destroy())
  return { livekit, players, network: world.network }
}

test('a voice token is good for ten minutes, from now, in this room, for one player', async t => {
  const { livekit } = voice(t, ['wss://voice.invalid', KEY, SECRET])
  const now = Math.floor(Date.now() / 1000)
  assert.equal(VOICE_TOKEN_SECONDS, 600)
  for (const token of [(await livekit.serialize('p1')).token, await livekit.createToken('p1')]) {
    const { exp, nbf, sub, video } = jwt.verify(token, SECRET, { issuer: KEY })
    assert.equal(sub, 'p1')
    assert.equal(video.room, livekit.roomId)
    assert.ok(Math.abs(nbf - now) <= 5, 'a voice server that ends the tokens of who was removed takes a later one')
    assert.ok(Math.abs(exp - now - 600) <= 5)
    assert.deepEqual(video.canPublishSources, ['microphone', 'screen_share'])
    assert.equal(video.canPublishData, false)
  }
})

test('a player who comes back at once gets a token when the removal of who they were is over', async t => {
  const server = await voiceServer(t)
  const { livekit } = voice(t, [server.url, KEY, SECRET])
  server.inRoom.add('p1')
  server.hold(1)
  livekit.leave('p1')
  let back = null
  const coming = livekit.serialize('p1').then(data => (back = data))
  assert.ok((await livekit.serialize('p2')).token, 'nobody else waits')
  await until(() => server.asked.length === 1)
  assert.equal(back, null)
  assert.deepEqual(server.asked, [['RemoveParticipant', livekit.roomId, 'p1']])
  server.release()
  await coming
  assert.ok(back.token)
  assert.deepEqual([...server.inRoom], [])
})

test('a voice server that does not answer keeps a player who comes back waiting for three seconds, no longer', async t => {
  const server = await voiceServer(t)
  const { livekit } = voice(t, [server.url, KEY, SECRET])
  server.hold(1)
  livekit.leave('p1')
  const begun = performance.now()
  let back = null
  livekit.serialize('p1').then(data => (back = data))
  await until(() => back)
  const waited = performance.now() - begun
  assert.ok(waited > 2500 && waited < 8000, `${waited} ms`)
  assert.ok(back.token)
})

test('the voice room is for who is in the world, or on the way into it', async t => {
  const server = await voiceServer(t)
  const { livekit, players, network } = voice(t, [server.url, KEY, SECRET])
  for (const id of ['here', 'joining', 'gone']) server.inRoom.add(id)
  players.add('here')
  network.connecting.add('joining')
  livekit.leave('somebody')
  await until(() => !server.inRoom.has('gone'))
  await livekit.removals.settled('gone')
  assert.deepEqual([...server.inRoom], ['here', 'joining'])
})

test('taking players out of the voice room writes nothing to the log, on a server that has a `document`', async t => {
  const server = await voiceServer(t)
  const errors = t.mock.method(console, 'error', () => {})
  const { livekit } = voice(t, [server.url, KEY, SECRET])
  globalThis.document = {}
  t.after(() => delete globalThis.document)
  for (const id of ['p1', 'p2']) {
    livekit.leave(id)
    await livekit.removals.settled(id)
  }
  assert.deepEqual(server.removed(), ['p1', 'p2'])
  assert.equal(errors.mock.callCount(), 0)
})

test('without a voice server there is no token and nothing to leave', async t => {
  const { livekit } = voice(t, [])
  assert.equal(await livekit.serialize('p1'), null)
  livekit.leave('p1')
})
