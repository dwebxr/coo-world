// The whole interface (src/client/components/CoreUI.js) on a page, for coreUi.test.js and coreUiTouch.test.js: the
// world of sidebarPage.mjs with what the HUD asks of one besides, and readers for the parts of the HUD.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { findAll, send } from './mountHarness.mjs'
import { byClass, client, listening, loadSidebar, makeWorld, noting, seen, took } from './sidebarPage.mjs'

const CLIENT = `
  import { MouseLeftIcon } from './src/client/components/MouseLeftIcon'
  import { MouseRightIcon } from './src/client/components/MouseRightIcon'
  import { MouseWheelIcon } from './src/client/components/MouseWheelIcon'
  export const moreIcons = { MouseLeftIcon, MouseRightIcon, MouseWheelIcon }
  export { CoreUI } from './src/client/components/CoreUI'
  export { ClientUI } from './src/core/systems/ClientUI'
  export { ClientControls } from './src/core/systems/ClientControls'
  export { Chat } from './src/core/systems/Chat'
`

// What watches the size of an element. resized() says that the size changed. (A browser says so once at first too.)
const observers = new Set()
class PageResizeObserver {
  constructor(callback) {
    this.callback = callback
  }
  observe(element) {
    this.element = element
    observers.add(this)
  }
  disconnect() {
    observers.delete(this)
  }
}
export const watched = () => [...observers].map(observer => observer.element)
export const resized = element =>
  client.act(() => observers.forEach(observer => observer.element === element && observer.callback()))

export async function loadCoreUI({ touch = false } = {}) {
  globalThis.ResizeObserver = PageResizeObserver
  await loadSidebar({ touch, also: CLIENT })
  document.exitPointerLock = () => {}
}

// A world with the real ClientUI, ClientControls and Chat. What is sent, commanded or held down is noted in `calls`
export function makeHud(options) {
  const world = makeWorld(options)
  const { calls } = world
  world.ui = new client.ClientUI(world)
  world.controls = new client.ClientControls(world)
  world.chat = new client.Chat(world)
  Object.assign(world.controls, noting(calls, 'controls', ['setTouchBtn']))
  Object.assign(world.chat, noting(calls, 'chat', ['command', 'send']))
  world.fatalError = null
  world.builder = { enabled: false }
  world.actions = Object.assign(new EventEmitter(), { current: { node: null } })
  world.events = { emit() {} }
  world.entities.getPlayer = () => null
  return world
}

// the interface as the page has it; `ready`: once the player is in
export async function show(world, { ready = true } = {}) {
  if (ready) world.emit('ready', true)
  const view = await client.mount(client.CoreUI, { world })
  took(world)
  return view
}

// what the interface holds on to in the world and on the page
export const held = world => ({
  listeners: [...listening(world), ...world.actions.eventNames().map(name => [name, 'actions'])],
  chat: world.chat.listeners.size,
  controls: world.controls.controls.length,
  watched: watched().length,
})

// --- what happens ---

// the world tells the interface something
export const tell = (world, event, value) => client.act(() => world.emit(event, value))

// the world takes the pointer, as it does when it is clicked
export const lockPointer = world =>
  client.act(() => {
    world.controls.pointer.shouldLock = true
    world.controls.onPointerLockStart()
  })

// the left button of the mouse, in the world
export const clickWorld = world =>
  client.act(() => {
    world.controls.onPointerDown({ buttons: 1 })
    world.controls.onPointerUp({ buttons: 0 })
  })

// a key: what has the focus hears it first, then the world does -> the event
export async function press(world, key, fields) {
  const at = document.activeElement ?? document.body
  const event = await client.act(() => send(at, 'keydown', { code: key, key, ...fields }))
  await client.act(() => world.controls.onKeyDown(event))
  return event
}

export const write = (input, value) =>
  client.act(() => {
    input.value = value
    send(input, 'input')
  })

// a chat line reaches this client
let ids = 0
export const say = (world, body, fields) => client.act(() => world.chat.add({ id: `line-${++ids}`, body, ...fields }))

// --- what is on the page ---

const named = node => node.attributes.id ?? node.classes.find(name => !name.startsWith('_'))
// the parts that are shown, in the order of the page: each by the first name in it
export function parts(view) {
  const [ui] = byClass(view.box, 'coreui')
  return ui.childNodes.filter(e => e.nodeName !== 'STYLE').map(e => named(e) ?? named(findAll(e, named)[0] ?? e))
}
export const one = (view, name) => byClass(view.box, name)[0]
export const text = node => seen(node).join(' ')

export const chatInput = view => findAll(one(view, 'mainchat'), e => e.nodeName === 'INPUT')[0]
export const isOpen = view => one(view, 'mainchat').classes.includes('active')
export const hasFocus = view => document.activeElement === chatInput(view)
// the chat lines that are shown
export const chatLines = view => byClass(view.box, 'message').map(text)

// the rule that the styles of `node` have for the elements of this class in it
export function rule(node, name) {
  const own = node.classes.find(name => name.startsWith('_'))
  const css = findAll(document.head, e => e.nodeName === 'STYLE')
    .map(style => style.innerHTML)
    .join('')
  const [, rule] = css.split(`.${own} .${name}{`)
  assert.ok(rule, `a rule for "${name}"`)
  return rule.split('}')[0]
}
