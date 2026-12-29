import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RoomServiceClient } from 'livekit-server-sdk'
import { createVoiceKeeper } from '../src/server/voiceKeeper.js'
import { KEY, SECRET, until, voiceServer } from './lib/voiceServer.mjs'

// the removals over that server, with a timer of the test's own
async function setUp(t, { timeout = 3 } = {}) {
  const server = await voiceServer(t)
  const timers = []
  const here = new Set()
  const joining = new Set()
  const lines = []
  const service = new RoomServiceClient(server.url, KEY, SECRET, { requestTimeout: timeout, failover: false })
  // the removals that were begun and are not over
  let begun = 0
  let most = 0
  const { removeParticipant } = service
  service.removeParticipant = async (...args) => {
    most = Math.max(most, ++begun)
    try {
      return await removeParticipant.apply(service, args)
    } finally {
      begun--
    }
  }
  const done = () => until(() => begun === 0, 'the end of the removals')
  const removals = createVoiceKeeper({
    room: 'room',
    service,
    isHere: id => here.has(id),
    isJoining: id => joining.has(id),
    // (when that changes: voiceMute.test.js)
    permission: () => ({ canPublish: true }),
    log: line => lines.push(line),
    setTimeout: (fn, ms) => {
      const timer = { fn, ms, unref: () => (timer.unrefd = true) }
      timers.push(timer)
      return timer
    },
    clearTimeout: timer => {
      if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1)
    },
  })
  t.after(() => removals.stop())
  // the next look at the room, when its time has come; resolves with how long that was
  const look = async () => {
    assert.equal(timers.length, 1)
    const timer = timers.shift()
    assert.ok(timer.unrefd, 'it does not keep the process alive')
    await timer.fn()
    await done()
    return timer.ms
  }
  const looks = () => server.asked.filter(([method]) => method === 'ListParticipants').length
  return { most: () => most, server, timers, here, joining, lines, removals, done, look, looks }
}

test('voice removals: who leaves the world is removed from the room; one who is not in it is no error', async t => {
  const { server, lines, removals, done } = await setUp(t)
  server.inRoom.add('p1').add('p2')
  assert.equal(removals.leave('p1'), undefined)
  removals.leave('absent')
  await done()
  assert.deepEqual(
    server.asked.sort((a, b) => (a[2] > b[2] ? 1 : -1)),
    [
      ['RemoveParticipant', 'room', 'absent'],
      ['RemoveParticipant', 'room', 'p1'],
    ]
  )
  assert.deepEqual([...server.inRoom], ['p2'])
  assert.deepEqual(lines, [])
})

test('voice removals: in the room without being in the world: removed, however long after they left', async t => {
  const { server, here, removals, done, look } = await setUp(t)
  here.add('stays')
  server.inRoom.add('stays')
  removals.leave('p1')
  await done()
  assert.equal(await look(), 1000, 'looked at soon after somebody left')
  for (let i = 0; i < 100; i++) assert.equal(await look(), 15_000)
  server.inRoom.add('p1')
  assert.equal(await look(), 15_000)
  assert.deepEqual([...server.inRoom], ['stays'])
  // back at once, again and again: found soon
  for (let i = 0; i < 3; i++) {
    server.inRoom.add('p1')
    assert.equal(await look(), 1000)
    assert.deepEqual([...server.inRoom], ['stays'])
  }
  for (let i = 0; i < 30; i++) assert.equal(await look(), 1000)
  assert.equal(await look(), 15_000)
  assert.equal(server.removed().length, 5)
})

test('voice removals: what the voice server itself has in the room (a recording) is left alone', async t => {
  const { server, here, look } = await setUp(t)
  here.add('p1')
  server.inRoom.add('EG_1')
  server.kinds.set('EG_1', 'EGRESS')
  await look()
  assert.deepEqual([...server.inRoom], ['EG_1'])
})

test('voice removals: the room is looked at with nobody in the world, too', async t => {
  const { server, look } = await setUp(t)
  for (let i = 0; i < 20; i++) await look()
  server.inRoom.add('p1')
  assert.equal(await look(), 15_000)
  assert.deepEqual([...server.inRoom], [])
})

test('voice removals: one who is in the world again, or on the way into it, is not removed by a look', async t => {
  const { server, here, joining, removals, done, look } = await setUp(t)
  removals.leave('p1')
  await done()
  joining.add('p1')
  server.inRoom.add('p1')
  await look()
  assert.deepEqual([...server.inRoom], ['p1'])
  here.add('p1')
  joining.delete('p1')
  await look()
  assert.deepEqual([...server.inRoom], ['p1'])
  here.delete('p1')
  await look()
  assert.deepEqual([...server.inRoom], [], 'a join that came to nothing')
})

test('voice removals: a player who joins while a look is under way is not removed by its answer', async t => {
  const { server, here, done, look, looks } = await setUp(t)
  server.inRoom.add('p1')
  server.hold(1)
  const looking = look()
  await until(() => looks() === 1)
  here.add('p1')
  server.release()
  await looking
  await done()
  assert.deepEqual([...server.inRoom], ['p1'])
})

test('voice removals: a voice server that does not answer holds up nobody but the one who comes back, and them not for long', async t => {
  const { server, removals } = await setUp(t, { timeout: 0.3 })
  server.inRoom.add('p1')
  server.hold(1)
  let over = false
  assert.equal(removals.leave('p1'), undefined, 'leaving waits for nothing')
  const back = removals.settled('p1').then(() => (over = true))
  await removals.settled('p2')
  assert.equal(over, false, 'nor does somebody else')
  await until(() => over)
  await back
  assert.deepEqual([...server.inRoom], ['p1'], 'it was not answered')
})

test('voice removals: who comes back waits until the removal under way is carried out', async t => {
  const { server, removals } = await setUp(t)
  server.inRoom.add('p1')
  server.hold(1)
  removals.leave('p1')
  let back = false
  const waiting = removals.settled('p1').then(() => (back = true))
  await until(() => server.asked.length === 1)
  await removals.settled('p2')
  assert.equal(back, false)
  server.release()
  await waiting
  assert.deepEqual([...server.inRoom], [])
})

test('voice removals: gone twice while the first removal is under way: a second one follows, unless they are back', async t => {
  for (const back of [false, true]) {
    const { server, removals, done } = await setUp(t)
    server.hold(1)
    removals.leave('p1')
    removals.leave('p1')
    await until(() => server.asked.length === 1)
    const waiting = back && removals.settled('p1')
    server.release()
    await waiting
    await done()
    await until(() => server.asked.length >= (back ? 1 : 2))
    await done()
    assert.equal(server.removed().length, back ? 1 : 2)
  }
})

test('voice removals: a look asks for no second removal of who is being removed', async t => {
  const { server, timers, removals, done } = await setUp(t)
  server.inRoom.add('p1')
  server.hold(1)
  removals.leave('p1')
  await until(() => server.asked.length === 1)
  await timers.shift().fn()
  server.release()
  await done()
  assert.deepEqual(server.removed(), ['p1'])
})

test('voice removals: many leave at once: a bounded number of requests at a time, and one for each of them', async t => {
  const { server, lines, removals, done, most } = await setUp(t)
  server.hold(16)
  for (let i = 0; i < 40; i++) removals.leave(`p${i}`)
  await until(() => server.asked.length === 16)
  // one who has not had their turn and is back: neither waits nor is removed
  await removals.settled('p39')
  assert.equal(server.asked.length, 16)
  server.release()
  await until(() => server.asked.length === 39)
  await done()
  assert.equal(most(), 16)
  assert.deepEqual(server.removed().sort(), Array.from({ length: 39 }, (_, i) => `p${i}`).sort())
  assert.deepEqual(lines, [])
})

test('voice removals: however many wait for their turn, who is in the room and not in the world gets one', async t => {
  const { server, timers, removals, done } = await setUp(t)
  server.hold(16)
  for (let i = 0; i < 16 + 1024 + 5; i++) removals.leave(`p${i}`)
  await until(() => server.asked.length === 16)
  server.inRoom.add('found')
  await timers.shift().fn()
  server.release()
  await until(() => server.removed().includes('found'))
  await until(() => server.removed().length === 16 + 1024 + 1)
  await done()
  assert.equal(server.inRoom.size, 0)
  assert.equal(server.removed().length, 16 + 1024 + 1)
})

test('voice removals: a failure is said once until the server answers again, and the removal is made up for', async t => {
  const { server, lines, removals, done, look } = await setUp(t)
  server.inRoom.add('p1').add('p2')
  server.fail(true)
  removals.leave('p1')
  removals.leave('p2')
  await done()
  for (let i = 0; i < 3; i++) await look()
  assert.equal(lines.length, 2, 'one for the removals, one for the looks')
  for (const line of lines) {
    assert.match(line, /^\[livekit\] .* failed, and is tried again: down/)
    assert.ok(!line.includes(SECRET))
  }
  server.fail(false)
  await look()
  assert.deepEqual([...server.inRoom], [])
  server.fail(true)
  await look()
  assert.equal(lines.length, 3)
})

test('voice removals: looks that are answered do not make a removal that keeps failing said again', async t => {
  const { server, lines, look } = await setUp(t)
  server.inRoom.add('p1')
  server.fail('RemoveParticipant')
  for (let i = 0; i < 5; i++) await look()
  assert.equal(server.removed().length, 5)
  assert.equal(lines.length, 1)
})

test('voice removals: "not found" from something else than the voice server is a failure', async t => {
  const { server, lines, removals, done } = await setUp(t)
  server.fail('a page')
  removals.leave('p1')
  await done()
  assert.equal(lines.length, 1)
  assert.match(lines[0], /404|not found/i)
  assert.ok(!lines[0].includes('\n'))
})

test('voice removals: the line says what went wrong: no answer in time, nobody there', async t => {
  const { server, lines, removals, done } = await setUp(t, { timeout: 0.1 })
  server.hold(1)
  removals.leave('p1')
  await done()
  assert.match(lines[0], /timeout/)
  const gone = createVoiceKeeper({
    room: 'room',
    service: new RoomServiceClient('ws://127.0.0.1:1', KEY, SECRET, { requestTimeout: 3, failover: false }),
    log: line => lines.push(line),
  })
  gone.leave('p1')
  await gone.settled('p1')
  gone.stop()
  assert.match(lines[1], /fetch failed/)
})

test('voice removals: stopped, it asks the voice server nothing more', async t => {
  const { server, timers, removals, done } = await setUp(t)
  removals.leave('p1')
  await done()
  removals.stop()
  assert.equal(timers.length, 0)
  removals.leave('p2')
  await done()
  assert.deepEqual(server.removed(), ['p1'])
})

test('voice removals: stopped during a look, its answer removes nobody and no look follows', async t => {
  const { server, timers, removals, done, looks } = await setUp(t)
  server.inRoom.add('p1')
  server.hold(1)
  const looking = timers.shift().fn()
  await until(() => looks() === 1)
  removals.stop()
  server.release()
  await looking
  await done()
  assert.deepEqual(server.removed(), [])
  assert.equal(timers.length, 0)
})
