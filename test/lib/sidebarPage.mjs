// The sidebar on a page (mountHarness.mjs) for the tests of its panes: reading what is shown, doing what a player does,
// and a world that notes what the interface asks of it.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'

import { findAll, mountClient, send } from './mountHarness.mjs'

export const [VISITOR, BUILDER, ADMIN] = [0, 1, 2] // src/core/extras/ranks.js

const CLIENT = `
  export { Sidebar } from './src/client/components/Sidebar'
  export * as Icons from './src/client/components/Icons'
  export * as THREE from './src/core/extras/three'
  export * from './src/core/extras/playerRanks'
`
export let client
let ownIcons // the paths an icon of ours draws -> its name

// Asked for before the tests of a file. `touch`: on a phone or a tablet. `also`: more of the client's modules, and
// `moreIcons` when they draw icons that are not in Icons.js
export async function loadSidebar({ touch = false, also = '' } = {}) {
  client = await mountClient(CLIENT + also, { touch })
  ownIcons = new Map()
  for (const [name, Icon] of Object.entries({ ...client.Icons, ...client.moreIcons })) {
    const icon = await client.mount(Icon)
    ownIcons.set(pathOf(icon.box), name)
    await icon.unmount()
  }
}

const pathOf = node =>
  findAll(node, e => e.nodeName === 'PATH')
    .map(path => path.attributes.d)
    .join(' ')

// --- what is on the page ---

export const byClass = (node, name) => findAll(node, e => e.classes.includes(name))
const STATES = ['active', 'suspended', 'disabled', 'muted', 'hidden', 'dim', 'selected', 'hideperf']

// what a reader of the page sees, in order: texts, [the value of an input], (an icon), and .states
export function seen(node) {
  if (node.nodeType === 3) return [node.nodeValue]
  if (node.nodeName === 'STYLE') return []
  if (node.nodeName === 'SVG') {
    const lucide = node.classes.find(name => name.startsWith('lucide-'))
    return [`(${lucide ? lucide.slice('lucide-'.length) : (ownIcons.get(pathOf(node)) ?? 'drawing')})`]
  }
  if (node.nodeName === 'INPUT') return [node.type === 'file' ? '[file]' : `[${node.value}]`]
  if (node.nodeName === 'TEXTAREA') return [`[${node.value}]`]
  const states = node.classes.filter(name => STATES.includes(name)).map(name => `.${name}`)
  return [...node.childNodes.flatMap(seen), ...states]
}

// the page line by line: a field, a button, a player, an app in a list is one line
const LINE = /^(field[a-z0-9]+|sidebar-btn|players-item|appslist-row|add-item|app-head|app-toggles|script-head|hint)$/
export function lines(node) {
  if (node.nodeType !== 1 || node.nodeName === 'SVG' || node.classes.some(name => LINE.test(name))) {
    const line = seen(node).join(' ').replace(/\s+/g, ' ')
    return line ? [line] : []
  }
  return node.childNodes.flatMap(lines)
}
export const paneLines = view => lines(view.box).slice(byClass(view.box, 'sidebar-btn').length)

export const field = (view, label) => {
  const isField = e => e.classes.some(name => /^field[a-z0-9]+$/.test(name))
  const found = findAll(view.box, e => isField(e) && seen(e.childNodes[0])[0] === label)
  assert.equal(found.length, 1, `one field "${label}"`)
  return found[0]
}
export const inputs = node => findAll(node, e => e.nodeName === 'INPUT' || e.nodeName === 'TEXTAREA')
// the element of this class that begins with this icon
export function around(node, icon, name) {
  const found = findAll(node, e => e.classes.includes(name) && seen(e)[0] === `(${icon})`)
  assert.equal(found.length, 1, `one "${icon}"`)
  return found[0]
}

// --- what a player does ---

export const click = (node, fields) => client.act(() => send(node, 'click', fields))
export const enter = node => client.act(() => send(node, 'pointerover'))
export const leave = node => client.act(() => send(node, 'pointerout'))

export async function type(input, text) {
  input.value = text
  await client.act(() => send(input, 'input'))
  await client.act(() => send(input, 'focusout'))
}

// a press on the track of a range, at this part of its width
export async function slide(node, part) {
  const [track] = byClass(node, 'fieldrange-track')
  track.getBoundingClientRect = () => ({ left: 0, width: 100 })
  track.setPointerCapture = track.releasePointerCapture = () => {}
  for (const event of ['pointerdown', 'pointerup']) await client.act(() => send(track, event, { clientX: part * 100 }))
}

// a file with this name is chosen. It is hashed and uploaded first, so this waits until the world is asked for `last`
// -> the url the file gets
export async function choose(world, input, name, last) {
  input.files = [new File([name], name)]
  await client.act(() => send(input, 'change'))
  if (last) await until(() => world.calls.some(([call]) => call === last))
  return `asset://${createHash('sha256').update(name).digest('hex')}.${name.split('.').pop().toLowerCase()}`
}

export async function until(done) {
  const start = performance.now()
  while (!done()) {
    assert.ok(performance.now() - start < 30_000, 'within half a minute')
    await client.act(() => {})
  }
  await client.act(() => {})
}

// --- the world ---

// an object whose methods note in `calls` that they were called; `answers` gives what one returns
export function noting(calls, name, methods, answers = {}) {
  return Object.fromEntries(
    methods.map(method => [
      method,
      (...args) => {
        calls.push([`${name}.${method}`, ...args])
        return answers[method]?.(...args)
      },
    ])
  )
}

const emitter = fields => Object.assign(new EventEmitter(), fields)

// `me`: the rank of the one who looks. `calls`: what the interface asked of the world, taken by took()
export function makeWorld({ me = VISITOR, hasAdminCode = true, freeBuild = false, others = [] } = {}) {
  const calls = []
  const rank = freeBuild ? BUILDER : VISITOR
  const world = emitter({ calls })
  world.settings = emitter({
    title: 'A world',
    desc: 'About it',
    image: { type: 'image', name: 'view.png', url: 'asset://view.png' },
    avatar: null,
    customAvatars: false,
    voice: 'spatial',
    playerLimit: 8,
    ao: true,
    rank,
    hasAdminCode,
    ...noting(calls, 'settings', ['set']),
  })
  Object.defineProperty(world.settings, 'effectiveRank', {
    get: () => (world.settings.hasAdminCode ? world.settings.rank : ADMIN),
  })
  const PREFS = 'UI Actions Stats DPR Shadows Postprocessing Bloom AO Music SFX Voice Lipsync'.split(' ')
  world.prefs = emitter({
    ui: 1,
    actions: true,
    stats: false,
    dpr: 1,
    shadows: 'med',
    postprocessing: true,
    bloom: true,
    ao: true,
    music: 1,
    sfx: 1,
    voice: 1,
    lipsync: false,
    ...noting(
      calls,
      'prefs',
      PREFS.map(name => `set${name}`)
    ),
  })
  world.livekit = emitter({
    status: { available: false },
    muted: new Set(),
    isMuted: id => world.livekit.muted.has(id),
    ...noting(calls, 'livekit', ['setMicrophoneEnabled']),
  })
  world.xr = { supportsVR: false, ...noting(calls, 'xr', ['enter']) }
  world.ui = { state: { app: null }, ...noting(calls, 'ui', ['togglePane', 'toggleVisible', 'setApp']) }
  world.network = {
    id: 'me',
    ...noting(calls, 'network', ['send', 'upload'], { upload: file => world.upload?.(file) }),
  }
  world.loader = {
    files: new Map(),
    get: () => null,
    getFile: url => world.loader.files.get(url),
    loadFile: async url => new File([url], url.split('/').pop()),
    ...noting(calls, 'loader', ['insert']),
  }
  world.resolveURL = url => url.replace('asset://', 'https://world.test/')
  world.rig = { position: new client.THREE.Vector3() }
  world.target = noting(calls, 'target', ['show', 'hide'])
  world.blueprints = emitter({
    items: new Map(),
    refuse: false,
    get: id => world.blueprints.items.get(id),
    ...noting(calls, 'blueprints', ['add', 'preflight', 'modify'], {
      add: () => !world.blueprints.refuse,
      preflight: change => !world.blueprints.refuse && change,
      modify: change => {
        const blueprint = { ...world.blueprints.get(change.id), ...change }
        world.blueprints.items.set(change.id, blueprint)
        world.blueprints.emit('modify', blueprint)
        return true
      },
    }),
  })
  world.entities = emitter({
    items: new Map(),
    players: new Map(),
    ...noting(calls, 'entities', ['add'], { add: () => world.added }),
  })
  world.join = (id, rank, { data, ...fields } = {}) => {
    const player = {
      world,
      data: { id, name: id[0].toUpperCase() + id.slice(1), rank, ...data },
      isRemote: id !== 'me',
      isAdmin: () => client.isAdmin(player),
      isBuilder: () => client.isBuilder(player),
      isMuted: () => client.isMuted(player),
      outranks: other => client.outranks(player, other),
      ...noting(calls, id, ['setName', 'teleport']),
      ...fields,
    }
    world.entities.players.set(id, player)
    return player
  }
  world.entities.player = world.join('me', me)
  for (const other of others) world.join(...other)
  return world
}

// what the interface asked of the world since the last time
export const took = world => world.calls.splice(0)

// an app of this blueprint in the world, inspected in the app panes
export function addApp(world, blueprint, fields = [], data = {}) {
  blueprint = { id: 'bp', version: 3, name: 'Lamp', model: 'asset://lamp.glb', props: {}, ...blueprint }
  world.blueprints.items.set(blueprint.id, blueprint)
  const root = new client.THREE.Group()
  root.position.set(1, 2, 3)
  const app = {
    world,
    isApp: true,
    data: { id: 'app', blueprint: blueprint.id, pinned: false, ...data },
    fields,
    root,
    get blueprint() {
      return world.blueprints.get(blueprint.id)
    },
    getNodes: () => ({ id: '$root', name: 'group', children: [{ id: 'bulb', name: 'mesh' }] }),
    ...noting(world.calls, 'app', ['modify', 'destroy']),
  }
  world.entities.items.set(app.data.id, app)
  world.ui.state.app = app
  return app
}

// the interface with this pane open
export async function open(world, pane, ui) {
  const view = await client.mount(client.Sidebar, {
    world,
    ui: { active: true, pane, app: world.ui.state.app, ...ui },
  })
  assert.deepEqual(took(world), [], 'opening a pane asks nothing of the world')
  return view
}

// the settings or the preferences are given these values, and say so
export const change = (source, values) =>
  client.act(() => {
    Object.assign(source, values)
    source.emit('change', Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }])))
  })

// what listens to the world: [event, how many], for each part of it
export const listening = world =>
  [world, world.settings, world.prefs, world.livekit, world.blueprints, world.entities].flatMap(source =>
    source.eventNames().map(event => [event, source.listenerCount(event)])
  )
