// DISABLE_SERVER_SCRIPTS: the setting (src/server/serverScripts.js) and what App.build does with it, beside the
// browser's own `?safemode`. The start of a real server in this mode is test/e2e/server-scripts.mjs.
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { loadClient, Blueprints } from './lib/clientHarness.mjs'
import { Entity } from '../src/core/entities/Entity.js'
import { createEventQueue } from '../src/core/extras/appEventQueue.js'
import { createScriptTimers } from '../src/core/extras/scriptTimers.js'
import { briefError } from '../src/core/extras/logOnce.js'
import { readServerScriptsEnv, serverScriptsNote } from '../src/server/serverScripts.js'

test('DISABLE_SERVER_SCRIPTS: scripts run unless it is `true`; a bad value throws', () => {
  assert.deepEqual(readServerScriptsEnv({}), { disabled: false })
  assert.deepEqual(readServerScriptsEnv({ DISABLE_SERVER_SCRIPTS: '' }), { disabled: false })
  assert.deepEqual(readServerScriptsEnv({ DISABLE_SERVER_SCRIPTS: 'false' }), { disabled: false })
  assert.deepEqual(readServerScriptsEnv({ DISABLE_SERVER_SCRIPTS: 'true' }), { disabled: true })
  for (const value of ['1', '0', 'yes', 'TRUE', ' true', 'true ', 'off']) {
    assert.throws(
      () => readServerScriptsEnv({ DISABLE_SERVER_SCRIPTS: value }),
      /^Error: \[envs\] DISABLE_SERVER_SCRIPTS must be true or false$/,
      JSON.stringify(value)
    )
  }
})

test('DISABLE_SERVER_SCRIPTS: said at start-up only when it is on', () => {
  assert.equal(serverScriptsNote({ disabled: false }), null)
  const note = serverScriptsNote({ disabled: true })
  assert.equal(note.level, 'warn')
  assert.match(note.message, /^\[scripts\] DISABLE_SERVER_SCRIPTS is on: /)
})

// One app with a script, built. `search` is the page's query (a browser); without it there is no window (a server or
// an agent). -> what ran, how often a model was
// mounted, and the app
async function build({ isServer, disabled, search, watchdog }) {
  const runs = []
  const mounted = { count: 0 }
  const root = () => ({
    position: { fromArray() {} },
    quaternion: { fromArray() {} },
    scale: { fromArray() {} },
    activate: () => mounted.count++,
    deactivate() {},
  })
  const Apps = loadClient('core/systems/Apps.js', 'Apps')
  const App = loadClient('core/entities/App.js', 'App', {
    Entity,
    createEventQueue,
    createScriptTimers,
    createNode: root,
    createEntityProxy: entity => entity,
    registerAppProxy() {},
    LerpVector3: class {},
    LerpQuaternion: class {},
    briefError,
    assertScriptActive() {},
    serializeError: err => ({ message: String(err?.message) }),
    window: search === undefined ? undefined : { location: { search } },
  })
  const world = Object.assign(new EventEmitter(), {
    network: { isServer, isClient: !isServer, id: 'here', send: () => true },
    entities: { items: new Map(), remove: id => world.entities.items.delete(id), stateEmptied() {} },
    events: { off() {} },
    setHot() {},
    loader: {
      get: type =>
        type === 'script'
          ? {
              code: '// the source',
              exec(_world, app) {
                runs.push('exec')
                app.on('update', () => runs.push('update'))
              },
            }
          : { toNodes: root },
    },
  })
  if (disabled !== undefined) world.serverScriptsDisabled = disabled
  if (watchdog) world.scriptWatchdog = watchdog(runs)
  world.apps = new Apps(world)
  world.blueprints = new Blueprints(world)
  world.blueprints.add({ id: 'bp', version: 0, model: 'asset://a.glb', script: 'asset://a.js', props: { a: 1 } })
  const app = new App(world, {
    id: 'app',
    blueprint: 'bp',
    position: [],
    quaternion: [],
    scale: [],
    state: {},
  })
  world.entities.items.set('app', app)
  await settle()
  return { world, app, runs, mounted }
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 1))
}

test('a server with its scripts off builds an app and runs none of its script, on a rebuild neither', async () => {
  const { world, app, runs, mounted } = await build({ isServer: true, disabled: true })
  assert.equal(app.building, false, 'the build finished')
  assert.equal(mounted.count, 1, 'with its model')
  assert.equal(app.script.code, '// the source', 'and the source at hand, for the editor')
  assert.equal(app.crashed, false)
  app.update(1)
  world.blueprints.modify({ id: 'bp', version: 1, props: { a: 2 } })
  await settle()
  assert.deepEqual([app.blueprint.version, app.building, mounted.count], [1, false, 2], 'rebuilt')
  app.crash()
  await settle()
  app.modify({ position: [1, 2, 3] })
  await settle()
  assert.deepEqual(runs, [])
  assert.deepEqual(
    [world.blueprints.get('bp').script, world.blueprints.get('bp').props],
    ['asset://a.js', { a: 2 }],
    'the blueprint keeps its script and what the builder set'
  )
})

test('a server as it is by default runs the script (the control)', async () => {
  for (const disabled of [undefined, false]) {
    const { app, runs } = await build({ isServer: true, disabled })
    app.update(1)
    assert.deepEqual(runs, ['exec', 'update'], String(disabled))
  }
})

test('the setting is the server’s: a client’s world runs its scripts whatever that flag says', async () => {
  const { runs } = await build({ isServer: false, disabled: true })
  assert.deepEqual(runs, ['exec'])
})

test('?safemode, with or without a value, keeps a browser from running app scripts', async () => {
  for (const search of ['?safemode', '?safemode=', '?safemode=1', '?a=b&safemode']) {
    const { app, runs, mounted } = await build({ isServer: false, search })
    assert.deepEqual(runs, [], search)
    assert.deepEqual([app.building, mounted.count], [false, 1], `${search}: built with its model`)
    assert.equal(app.script.code, '// the source', `${search}: the source at hand, for the editor`)
  }
  for (const search of ['', '?a=safemode', '?safemodes=1']) {
    assert.deepEqual((await build({ isServer: false, search })).runs, ['exec'], search)
  }
})

test('a script the watchdog stopped is not run on the server; the app is built, and a new script runs', async () => {
  const asked = []
  const watchdog = runs => ({
    beat: () => runs.push('beat'),
    enter: () => runs.push('enter'),
    leave: () => runs.push('leave'),
    stops: (script, blueprint) => {
      asked.push([script.code, blueprint.id])
      return blueprint.script === 'asset://a.js'
    },
  })
  const { world, app, runs, mounted } = await build({ isServer: true, watchdog })
  assert.deepEqual([app.building, mounted.count, runs], [false, 1, []])
  assert.deepEqual(asked, [['// the source', 'bp']])
  world.blueprints.modify({ id: 'bp', version: 1, script: 'asset://b.js' })
  await settle()
  assert.deepEqual(runs, ['beat', 'enter', 'exec', 'leave'], 'the first run is told of')
  runs.length = 0
  app.update(0.1)
  assert.deepEqual(runs, ['enter', 'update', 'leave'], 'and so is each call after it')
  asked.length = 0
  assert.ok((await build({ isServer: false, watchdog })).runs.includes('exec'))
  assert.deepEqual(asked, [], 'it is asked on the server only')
})
