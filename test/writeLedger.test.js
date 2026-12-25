import { callForScript } from '../src/core/extras/scriptValues.js'
import { holdEffect } from './lib/effectPlayer.mjs'
import * as runTeardown from '../src/core/extras/runTeardown.js'
import { stoppedError } from '../src/core/extras/physicsFailure.js'
import { chatEnvelope, scriptChatMessage } from '../src/core/extras/chatPolicy.js'
import { applyInitials, copyFields } from '../src/core/extras/appFields.js'
import { createLogOnce } from '../src/core/extras/logOnce.js'
import { NODE_CLIMB_LIMIT, placeWorldNode, unplaceWorldNode } from '../src/core/extras/nodeLimits.js'
import { eventPayload } from '../src/core/extras/eventPayload.js'
import {
  isAvatarUrl,
  isEmoteUrl,
  rememberScriptEmote,
  sanitizePlayerSelfModify,
} from '../src/core/extras/entityModifyPolicy.js'
import { readVec3, warnOnce } from '../src/core/extras/physxConvert.js'
import { createEventLedger } from '../src/core/extras/appEventQueue.js'
import { isPrimitive } from '../src/core/extras/scriptPrimitives.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import * as THREE from 'three'
import {
  createWriteLedger,
  PACKET_CAP,
  SNAPSHOT_CAP,
  BACKLOG_CAP,
  SCRIPT_BACKLOG_CAP,
  SCRIPT_TICK_CAP,
  WRITE_OVERHEAD,
} from '../src/core/extras/writeLedger.js'
import { fakeWs, loadNetwork, makeNetwork } from './lib/network.mjs'
import { writePacket } from '../src/core/packets.js'
import { readPacket } from '../src/core/packets.js'
import { readScriptData } from '../src/core/extras/scriptData.js'
import { toEngineNumber } from '../src/core/extras/engineNumber.js'

// (the old harness's network saved nothing on a timer and logged nowhere unless a test asked; a join's session token
// here names its stored user)
const SESSION = 'src/core/utils-server.js'
const net = await loadNetwork({ env: { SAVE_INTERVAL: 0 }, standIns: [SESSION] })
const { Socket } = net

const bytes = n => new Uint8Array(n)
const addSocket = (network, id = 'player') => {
  const ws = fakeWs()
  const socket = new Socket({ id, ws, network })
  network.sockets.set(id, socket)
  return socket
}

test('writeLedger: exact-size views, charged overhead, and callbacks release once in any order', () => {
  const ledger = createWriteLedger()
  const ws = fakeWs()
  const backing = Buffer.alloc(10000)
  const view = backing.subarray(13, 42)
  assert.equal(ledger.write(ws, view), true)
  assert.equal(ledger.write(ws, bytes(3)), true)
  const copy = ws.packets[0]
  assert.notEqual(copy.buffer, backing.buffer)
  assert.equal(copy.byteOffset, 0)
  assert.equal(copy.buffer.byteLength, 29)
  assert.equal(ledger.state(ws).queued, 32 + 2 * WRITE_OVERHEAD)
  ws.pending[1]()
  ws.pending[1]()
  assert.equal(ledger.state(ws).queued, 29 + WRITE_OVERHEAD)
  ws.pending[0]()
  assert.equal(ledger.state(ws).queued, 0)
})

test('writeLedger: exact cap is accepted; larger packets refuse without terminating anyone', () => {
  const logs = []
  const ledger = createWriteLedger({ log: line => logs.push(line) })
  const ws = fakeWs()
  assert.equal(ledger.write(ws, bytes(PACKET_CAP)), true)
  for (let i = 0; i < 3; i++) assert.equal(ledger.write(ws, bytes(PACKET_CAP + 1), { name: 'large' }), false)
  assert.equal(ws.terminations, 0)
  assert.equal(logs.length, 1)
  assert.equal(ws.packets.length, 1)
})

test('writeLedger: only explicit system snapshots get the larger cap; warn once across writers', () => {
  const logs = []
  const ledger = createWriteLedger({ log: line => logs.push(line) })
  const ws = fakeWs()
  assert.equal(ledger.write(ws, bytes(SNAPSHOT_CAP / 2), { snapshot: true }), true)
  assert.equal(logs.length, 0)
  ws.drain()
  assert.equal(ledger.write(ws, bytes(SNAPSHOT_CAP / 2 + 1), { snapshot: true }), true)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /warning: snapshot exceeds 50%/)
  ws.drain()
  const other = createWriteLedger({ log: line => logs.push(line) })
  assert.equal(other.write(ws, bytes(SNAPSHOT_CAP), { snapshot: true }), true)
  assert.equal(other.state(ws).queued, BACKLOG_CAP)
  assert.equal(logs.length, 1, 'the warning is per process, not per socket or writer')
  ws.drain()
  assert.equal(other.state(ws).queued, 0)
  assert.equal(other.write(ws, bytes(SNAPSHOT_CAP + 1), { snapshot: true }), false)
  assert.equal(other.write(ws, bytes(900 * 1024), { name: 'snapshot' }), false)
  assert.equal(
    other.asScript(() => other.write(ws, bytes(900 * 1024), { snapshot: true })),
    false
  )
  assert.equal(ws.terminations, 0)
})

test('writeLedger: only the recipient exceeding its system backlog terminates; callbacks retain credit', () => {
  const logs = []
  const ledger = createWriteLedger({ log: line => logs.push(line) })
  const a = fakeWs()
  const b = fakeWs()
  const packet = bytes(PACKET_CAP - WRITE_OVERHEAD)
  assert.equal(ledger.write(a, packet), true)
  assert.equal(ledger.write(a, packet), true)
  assert.equal(ledger.state(a).queued, BACKLOG_CAP)
  assert.equal(ledger.write(a, bytes(1)), false)
  assert.equal(ledger.write(a, bytes(1)), false)
  assert.equal(a.terminations, 1)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /queued=1048576/)
  assert.equal(ledger.write(b, bytes(1)), true)
  assert.equal(b.terminations, 0)
  assert.equal(ledger.state(a).queued, BACKLOG_CAP)
  a.drain()
  assert.equal(ledger.state(a).queued, 0)
})

test('writeLedger: broadcast copies once, reserves unique script bytes once, and returns partial delivery', t => {
  const network = makeNetwork(t, { net, log: () => {} })
  const a = addSocket(network, 'a')
  const b = addSocket(network, 'b')
  const entity = {}
  assert.equal(
    network.asScript(() => network.send('entityEvent', bytes(300 * 1024)), entity, 'event'),
    true
  )
  assert.equal(a.ws.packets[0], b.ws.packets[0])
  assert.equal(a.ws.packets[0].buffer.byteLength, a.ws.packets[0].length)
  assert.equal(
    network.asScript(() => network.send('entityEvent', bytes(300 * 1024)), entity, 'event'),
    false
  )
  assert.equal(a.ws.packets.length, 1)
  b.ws.drain()
  network.writer.resetTick()
  assert.equal(
    network.asScript(() => network.send('entityEvent', bytes(300 * 1024)), entity, 'event'),
    false
  )
  assert.equal(a.ws.packets.length, 1)
  assert.equal(b.ws.packets.length, 2)
  assert.equal(a.ws.terminations + b.ws.terminations, 0)
})

test('writeLedger: 40 x 400 KiB script sendTo calls stop at the producer without disconnecting', t => {
  const network = makeNetwork(t, { net, log: () => {} })
  const socket = addSocket(network)
  const entity = {}
  const results = []
  for (let i = 0; i < 40; i++) {
    results.push(network.asScript(() => network.sendTo(socket.id, 'entityEvent', bytes(400 * 1024)), entity, 'burst'))
    socket.ws.drain() // even an immediately reading peer cannot defeat the per-tick producer cap
  }
  assert.equal(results.filter(Boolean).length, 1)
  assert.equal(socket.ws.packets.length, 1)
  assert.equal(socket.ws.terminations, 0)
  network.writer.resetTick()
  assert.equal(
    network.asScript(() => network.sendTo(socket.id, 'entityEvent', bytes(400 * 1024)), entity, 'burst'),
    true
  )
})

test('writeLedger: 995 x 29 B script events skip at half backlog and a reading peer stays connected', () => {
  const ledger = createWriteLedger()
  const ws = fakeWs()
  let sent = 0
  for (let i = 0; i < 995; i++) if (ledger.write(ws, bytes(29), { script: true })) sent++
  assert.equal(sent, Math.floor(SCRIPT_BACKLOG_CAP / (29 + WRITE_OVERHEAD)))
  assert.ok(ledger.state(ws).queued <= SCRIPT_BACKLOG_CAP)
  assert.equal(ws.terminations, 0)
  ws.drain()
  assert.equal(ledger.write(ws, bytes(29), { script: true }), true)
})

test('writeLedger: script tick boundary, system reserve, nested context and throw restoration', () => {
  const ledger = createWriteLedger()
  const ws = fakeWs()
  assert.ok(ledger.prepare(bytes(SCRIPT_TICK_CAP), { script: true }))
  assert.equal(ledger.prepare(bytes(1), { script: true }), false)
  assert.throws(
    () =>
      ledger.asScript(() => {
        throw new Error('script')
      }, {}),
    /script/
  )
  assert.equal(ledger.write(ws, bytes(1)), true)
  assert.equal(
    ledger.asScript(() => {
      ledger.asScript(() => ledger.write(ws, bytes(1)), {})
    }, {}),
    false
  )
  ledger.resetTick()
  assert.equal(
    ledger.asScript(() => ledger.write(ws, bytes(1)), {}),
    true
  )
})

test('writeLedger: logs refusals once per app and name', () => {
  const logs = []
  const ledger = createWriteLedger({ log: line => logs.push(line) })
  const packet = bytes(PACKET_CAP + 1)
  const a = {},
    b = {}
  for (const source of [a, a, b]) ledger.asScript(() => ledger.prepare(packet), source, 'same')
  ledger.asScript(() => ledger.prepare(packet), a, 'different')
  assert.equal(logs.length, 3)
})

test('writeLedger: ping credit clears in callback; unsolicited pong cannot hide a pending ping', t => {
  const network = makeNetwork(t, { net, log: () => {} })
  const socket = addSocket(network)
  network.checkSockets()
  assert.equal(socket.alive, false)
  assert.equal(socket.pingPending, true)
  assert.equal(network.writer.state(socket.ws).queued, WRITE_OVERHEAD)
  socket.ws.emit('pong')
  network.checkSockets()
  assert.equal(socket.ws.terminations, 1)
  socket.ws.drain()
  assert.equal(socket.pingPending, false)
  assert.equal(network.writer.state(socket.ws).queued, 0)
  const other = addSocket(network, 'other')
  network.sockets.delete(socket.id)
  network.checkSockets()
  other.ws.drain()
  other.ws.emit('pong')
  network.checkSockets()
  assert.equal(other.ws.terminations, 0)
  other.ws.drain()
  network.checkSockets() // no pong this time
  assert.equal(other.ws.terminations, 1)
})

test('writeLedger: synchronous send errors release credit and close only that transport', () => {
  const ledger = createWriteLedger()
  const ws = fakeWs()
  ws.send = () => {
    throw new Error('closed')
  }
  assert.equal(ledger.write(ws, bytes(1)), false)
  assert.equal(ledger.state(ws).queued, 0)
  assert.equal(ws.terminations, 1)
})

// Strip imports only; exercise the real script APIs and their synchronous downstream sends.
const System = class {
  constructor(world) {
    this.world = world
  }
}
const loadClass = (file, name, context = {}) => {
  const source = fs.readFileSync(new URL(`../src/core/${file}`, import.meta.url), 'utf8')
  return vm.runInNewContext(`${source.replace(/^import .*\n/gm, '').replace(/^export /gm, '')}\n${name}`, {
    System,
    console,
    THREE,
    uuid: () => 'id',
    internalEvents: [],
    moment: () => ({ toISOString: () => 'now' }),
    chatEnvelope: msg => chatEnvelope({ ...msg }),
    createEventLedger,
    scriptChatMessage,
    applyInitials,
    copyFields,
    createLogOnce,
    NODE_CLIMB_LIMIT,
    placeWorldNode,
    unplaceWorldNode,
    eventPayload,
    readScriptData,
    ...context,
  })
}

test('writeLedger: real Apps send, sendTo, chat, proxy relays and LiveKit updates carry script attribution', t => {
  const network = makeNetwork(t, { net, log: () => {} })
  const socket = addSocket(network)
  const world = { network, events: { emit() {} }, entities: { get: () => player } }
  const player = {
    world,
    data: { id: socket.id, owner: socket.id, health: 100 },
    modify(data) {
      Object.assign(this.data, data)
    },
    setEffect: holdEffect,
  }
  const Chat = loadClass('systems/Chat.js', 'Chat')
  const Apps = loadClass('systems/Apps.js', 'Apps')
  const LiveKit = loadClass('systems/ServerLiveKit.js', 'ServerLiveKit', { process: { env: {} } })
  world.chat = new Chat(world)
  world.livekit = new LiveKit(world)
  const apps = new Apps(world)
  const entity = { data: { id: 'app' }, blueprint: { version: 0 } }
  const proxySource = fs.readFileSync(new URL('../src/core/extras/createPlayerProxy.js', import.meta.url), 'utf8')
  const { createPlayerProxy: createProxy, cleanupPlayerProxy } = vm.runInNewContext(
    `${proxySource.replace(/^import .*\n/gm, '').replace(/^export function/gm, 'function')}\n({ createPlayerProxy, cleanupPlayerProxy })`,
    {
      THREE,
      readVec3,
      warnOnce,
      callForScript,
      stoppedError,
      ...runTeardown,
      isPrimitive,
      toEngineNumber,
      console,
      clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
      sanitizePlayerSelfModify: (data, id) => sanitizePlayerSelfModify({ ef: { ...data.ef } }, id),
      isAvatarUrl,
      isEmoteUrl,
      rememberScriptEmote,
    }
  )
  const proxy = createProxy(entity, player)
  // an effect given while there is room, to be ended when there is none
  const effect = proxy.applyEffect({ snare: 0.5 })
  assert.equal(effect.active, true)
  assert.equal(socket.ws.packets.length, 1)
  socket.ws.packets.length = 0
  // (a new tick: the write above took some of the last one's room)
  network.writer.resetTick()
  // Exhaust only the unique script bytes; every accidental system write would still go through.
  network.writer.prepare(bytes(SCRIPT_TICK_CAP), { script: true })
  // ending an effect is a script's write too: refused, nobody is told, and the effect stays as it is
  assert.equal(effect.cancel(), false)
  assert.equal(proxy.cancelEffect(), false)
  assert.equal(effect.active, true)
  // and so is giving one: refused, the player does not get it, and keeps the one it has with its handle
  assert.equal(proxy.applyEffect({ freeze: true }), false)
  assert.deepEqual(player.data.effect, { snare: 0.5 })
  assert.equal(effect.active, true)
  for (const call of [
    () => apps.appMethods.send(entity, 'event', 1),
    () => apps.appMethods.sendTo(entity, socket.id, 'event', 1),
    () => apps.worldMethods.chat(entity, { body: 'hello' }, true),
    () => proxy.teleport(new THREE.Vector3(), 0),
    () => proxy.push(new THREE.Vector3()),
    () => proxy.setSessionAvatar('asset://avatar.vrm'),
    () => proxy.damage(1),
    () => proxy.heal(1),
    () => proxy.setVoiceLevel('global'),
    () => proxy.setVoiceLevel('spatial'),
    () => proxy.setVoiceLevel(null),
  ])
    assert.equal(call(), false)
  assert.equal(socket.ws.packets.length, 0)
  // Engine teardown must undo voice overrides and give back the effect even when scripts exhausted their tick
  // budget: those two writes are the engine's own.
  proxy.setVoiceLevel('global')
  cleanupPlayerProxy(proxy)
  assert.equal(effect.active, false)
  assert.equal(socket.ws.packets.length, 2)
  assert.deepEqual(
    socket.ws.packets.map(packet => readPacket(packet)).find(([name]) => name === 'onEntityModified'),
    ['onEntityModified', { id: socket.id, ef: null }]
  )
  assert.equal(network.writer.state(socket.ws).queued > 0, true)
  assert.equal(network.send('chatAdded', { body: 'system' }), true)
  assert.equal(socket.ws.packets.length, 3)
  assert.equal(socket.ws.terminations, 0)
})

// a getter in app.send data that sends: the data is read before anything is packed (extras/scriptData.js), so the
// inner message goes out first, whole, and the outer one after it, whole (packed inside the reading of the outer
// one it could come out unreadable, and the outer one with its bytes in it)
test('Apps: a send from a getter in the data of another send delivers both messages whole, the inner one first', t => {
  const network = makeNetwork(t, { net, log: () => {} })
  const socket = addSocket(network)
  const world = { network, events: { emit() {} }, entities: { get: () => ({ data: { id: socket.id } }) } }
  const Apps = loadClass('systems/Apps.js', 'Apps')
  const apps = new Apps(world)
  const entity = { data: { id: 'app' }, blueprint: { version: 3 } }
  for (const inner of [
    () => apps.appMethods.send(entity, 'inner', { body: 'x', n: 2 }),
    () => apps.appMethods.sendTo(entity, socket.id, 'inner', { body: 'x', n: 2 }),
  ]) {
    for (const outer of [
      data => apps.appMethods.send(entity, 'outer', data),
      data => apps.appMethods.sendTo(entity, socket.id, 'outer', data),
    ]) {
      socket.ws.packets.length = 0
      let innerResult
      const data = {
        // (the shape the inner message has: the outer one has written it before the getter runs)
        a: { body: 'x', n: 1 },
        get g() {
          innerResult = inner()
          return 1
        },
        after: 'y'.repeat(9000),
      }
      assert.equal(outer(data), true)
      assert.equal(innerResult, true)
      assert.deepEqual(
        socket.ws.packets.map(packet => readPacket(packet)),
        [
          ['onEntityEvent', ['app', 3, 'inner', { body: 'x', n: 2 }]],
          ['onEntityEvent', ['app', 3, 'outer', { a: { body: 'x', n: 1 }, g: 1, after: 'y'.repeat(9000) }]],
        ]
      )
    }
  }
})

test('Apps: unknown players and internal-event refusals return false without sending', () => {
  const logs = []
  const Apps = loadClass('systems/Apps.js', 'Apps', {
    internalEvents: ['update'],
    console: { error: line => logs.push(line) },
  })
  // (nothing sent: recorded and asserted after, as a throw in the methods could be caught there)
  const sent = []
  const world = {
    network: { isServer: true, send: (...args) => (sent.push(args), true) },
    entities: { get: () => undefined },
  }
  const apps = new Apps(world)
  assert.equal(apps.appMethods.send({}, 'update', {}), false)
  assert.equal(apps.appMethods.sendTo({}, 'missing', 'update', {}), false)
  assert.equal(apps.appMethods.sendTo({}, 'missing', 'probe', {}), false)
  assert.deepEqual(sent, [], 'unexpected send')
  assert.equal(logs.length, 2)
})

test('ServerNetwork: a snapshot over its cap after every step refuses the join (player_limit), never sent, no player added', async t => {
  const logs = []
  // a stored admin: the visitor headroom does not apply, only the snapshot's real size
  const user = { id: 'player', rank: 2 }
  const network = makeNetwork(t, {
    net,
    log: line => logs.push(line),
    init: { db: () => ({ where: () => ({ first: async () => user }) }) },
    modules: { [SESSION]: { readJWT: async () => ({ userId: user.id }), expiredSessionUser: async () => null } },
  })
  network.spawn = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }
  const serial = { serialize: () => [] }
  let added = 0
  network.world = {
    ...network.world,
    settings: { ...serial, playerLimit: 0 },
    livekit: { ...serial, clearModifiers() {}, leave() {} },
    collections: serial,
    chat: serial,
    ai: serial,
    blueprints: { serialize: () => 'x'.repeat(SNAPSHOT_CAP) },
    entities: { ...serial, get: () => undefined, add: () => (added++, { data: user, destroy() {} }) },
    events: { emit() {} },
  }
  const ws = fakeWs()
  ws.close = code => {
    ws.closeCode = code
  }
  await network.onConnection(ws, { authToken: 'valid' })
  assert.equal(ws.closeCode, undefined, 'an ordinary close after the kick')
  assert.equal(logs.length, 1)
  assert.match(logs[0], /^\[network\] a player was turned away: the join snapshot is \d+ bytes after every step/)
  assert.equal(ws.packets.length, 1)
  assert.deepEqual(readPacket(ws.packets[0]), ['onKick', 'player_limit'])
  assert.equal(added, 0)
  assert.equal(network.sockets.size, 0)
})

test('ServerNetwork: each tick resets the script budget before dispatching inbound handlers', t => {
  const network = makeNetwork(t, { net, log: () => {} })
  const socket = addSocket(network)
  network.writer.prepare(bytes(SCRIPT_TICK_CAP), { script: true })
  const send = () => network.send('entityEvent', 1)
  assert.equal(network.asScript(send, {}), false)
  network.flush = () => assert.equal(network.asScript(send, {}), true)
  network.preFixedUpdate()
  assert.equal(socket.ws.packets.length, 1)
})

test('writeLedger: explicit system option cannot bypass script attribution and closed writes return false', () => {
  const ledger = createWriteLedger()
  const ws = fakeWs()
  ledger.prepare(bytes(SCRIPT_TICK_CAP), { script: true })
  assert.equal(
    ledger.asScript(() => ledger.write(ws, bytes(1), { script: false }), {}),
    false
  )
  ws.readyState = 3
  assert.equal(
    ledger.asScript(() => {
      ledger.write(ws, bytes(1))
    }, {}),
    false
  )
})

test('ServerNetwork.reserve: a packet is admitted once, when it is reserved, and sent later with the room it took', t => {
  const network = makeNetwork(t, { net, log: () => {} })
  const socket = addSocket(network)
  const data = { id: socket.id, ef: { freeze: true } }
  const size = writePacket('entityModified', data).length
  network.asScript(
    () => {
      // room for exactly one such packet is left in this tick
      network.writer.prepare(bytes(SCRIPT_TICK_CAP - size), { script: true })
      const send = network.reserve('entityModified', data)
      assert.equal(typeof send, 'function')
      // it holds its room from now on: a second one is refused, and nothing was written yet
      assert.equal(network.reserve('entityModified', data), null)
      assert.equal(socket.ws.packets.length, 0)
      // sending it does not ask for the room again
      assert.equal(send(), 'delivered')
    },
    { id: 'script' },
    'reserve'
  )
  assert.deepEqual(
    socket.ws.packets.map(packet => readPacket(packet)),
    [['onEntityModified', data]]
  )
  // outside a script it is the engine's write, which the tick's room for scripts does not concern
  const engine = network.reserve('entityModified', data)
  assert.equal(engine(), 'delivered')
  assert.equal(socket.ws.packets.length, 2)
})
