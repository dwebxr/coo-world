// The interface around the world on a phone or a tablet, as in coreUi.test.js. In a file of its own: whether the page
// is on one is asked once, as the client loads. That a finger that is lifted sends the button's pointerleave is the
// browser's doing, and is not seen here.
import { test, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'

import { around, byClass, click, client, seen, took } from './lib/sidebarPage.mjs'
import { send } from './lib/mountHarness.mjs'
import {
  chatInput,
  chatLines,
  hasFocus,
  held,
  isOpen,
  loadCoreUI,
  makeHud,
  one,
  parts,
  press,
  say,
  show,
  tell,
  write,
} from './lib/coreUiPage.mjs'

before(() => loadCoreUI({ touch: true }))
afterEach(() => client.unmountAll())

const mockTimeouts = t => t.mock.timers.enable({ apis: ['setTimeout'] })
const pass = (t, ms) => client.act(() => t.mock.timers.tick(ms))
// the button of the sidebar that opens the chat, and closes it
const toggleChat = view => click(around(view.box, 'message-square-text', 'sidebar-btn'))

test('parts: buttons and a stick in place of the hints, and always a reticle', async () => {
  const world = makeHud()
  const before = held(world)
  const view = await show(world, { ready: false })
  assert.deepEqual(parts(view), ['reticle', 'loading-image', 'core-ui-portal'])
  await tell(world, 'ready', true)
  assert.deepEqual(parts(view), ['reticle', 'sidebar', 'mainchat', 'touchbtns', 'stick', 'core-ui-portal'])
  await tell(world, 'pointer-lock', false)
  assert.ok(one(view, 'reticle'))
  await view.unmount()
  assert.deepEqual(held(world), before)
})

test('chat: closed, it shows the last line of someone else for four seconds; open, all of them', async t => {
  mockTimeouts(t)
  const world = makeHud()
  await say(world, 'before', { kind: 'player', from: 'Ann', fromId: 'ann' })
  const view = await show(world)
  assert.deepEqual(chatLines(view), [])
  await say(world, 'hello', { kind: 'player', from: 'Ann', fromId: 'ann' })
  assert.deepEqual(chatLines(view), ['[ Ann ] hello'])
  await pass(t, 3000)
  await say(world, 'mine', { kind: 'player', from: 'Me', fromId: 'me' })
  assert.deepEqual(chatLines(view), ['[ Ann ] hello'])
  await say(world, 'you there?', { kind: 'player', from: 'Ann', fromId: 'ann' })
  await pass(t, 3999)
  assert.deepEqual(chatLines(view), ['[ Ann ] you there?'])
  await pass(t, 1)
  assert.deepEqual(chatLines(view), [])
  await toggleChat(view)
  assert.deepEqual(chatLines(view), ['[ Ann ] before', '[ Ann ] hello', '[ Me ] mine', '[ Ann ] you there?'])
  await toggleChat(view)
  assert.deepEqual(chatLines(view), [])
  await say(world, 'bye', { kind: 'player', from: 'Ann', fromId: 'ann' })
  await client.act(() => world.chat.clear())
  assert.deepEqual(chatLines(view), [])
})

test('chat: opened and closed by the button of the sidebar, with the focus in its field', async () => {
  const world = makeHud()
  const view = await show(world)
  for (const open of [true, false, true]) {
    await toggleChat(view)
    assert.deepEqual([isOpen(view), hasFocus(view)], [open, open])
  }
  await client.act(() => chatInput(view).blur())
  assert.ok(isOpen(view), 'it stays open without the focus: its button is outside the field')
})

test('chat: a line that is sent closes it a moment later, by Enter and by its button; a command does not', async t => {
  mockTimeouts(t)
  const world = makeHud()
  const view = await show(world)
  const [button] = byClass(view.box, 'mainchat-send')
  assert.deepEqual(seen(button), ['(send-horizontal)'])
  const icon = button.childNodes.find(child => child.nodeName === 'SVG')
  const ways = [
    ['the field', chatInput(view), () => press(world, 'Enter')],
    ['the button', button, () => click(button)],
    ['the icon in it', icon, () => click(icon)],
  ]
  const asked = [] // to let the focus go
  for (const [name, target] of ways) {
    const { blur } = target
    target.blur = () => {
      asked.push(name)
      blur.call(target)
    }
  }
  for (const [name, , submit] of ways) {
    await toggleChat(view)
    await write(chatInput(view), 'hello')
    assert.ok(hasFocus(view), name)
    asked.length = 0
    await submit()
    assert.deepEqual([took(world), chatInput(view).value], [[['chat.send', 'hello']], ''], name)
    assert.deepEqual(asked, [name])
    await pass(t, 9)
    assert.ok(isOpen(view), name)
    await pass(t, 1)
    assert.deepEqual([isOpen(view), hasFocus(view)], [false, false], name)
  }

  await toggleChat(view)
  await write(chatInput(view), '/name Ann')
  await click(button)
  await pass(t, 1000)
  assert.deepEqual([took(world), isOpen(view)], [[['chat.command', '/name Ann']], true])
  await click(button)
  assert.ok(!isOpen(view), 'with nothing written it closes')
})

// a finger on a button of the touch screen, and off it -> what was asked of the button
async function hold(button, pointerId) {
  const asked = []
  for (const name of ['setPointerCapture', 'releasePointerCapture']) button[name] = id => asked.push([name, id])
  await client.act(() => send(button, 'pointerdown', { pointerId }))
  return { asked, lift: () => client.act(() => send(button, 'pointerout', { pointerId })) }
}

test('buttons: jump and, near something to do, the action; each is down while a finger is on it', async () => {
  const world = makeHud()
  const view = await show(world)
  const buttons = () => byClass(view.box, 'touchbtns-btn').map(e => [e.classes.at(-1), ...seen(e)])
  assert.deepEqual(buttons(), [['jump', '(ChevronDoubleUpIcon)']])
  await client.act(() => world.actions.emit('change', true))
  assert.deepEqual(buttons(), [
    ['action', '(HandIcon)'],
    ['jump', '(ChevronDoubleUpIcon)'],
  ])
  for (const [name, button] of [
    ['jump', 'touchA'],
    ['action', 'touchB'],
  ]) {
    const { asked, lift } = await hold(one(view, name), 7)
    assert.deepEqual(took(world), [['controls.setTouchBtn', button, true]], name)
    await lift()
    assert.deepEqual(took(world), [['controls.setTouchBtn', button, false]], name)
    assert.deepEqual(asked, [
      ['setPointerCapture', 7],
      ['releasePointerCapture', 7],
    ])
  }
  await client.act(() => world.actions.emit('change', false))
  assert.equal(buttons().length, 1)
  await view.unmount()

  world.actions.current.node = {}
  const near = await show(world)
  assert.ok(one(near, 'action'))
})

test('buttons: they are let go when the interface goes', async () => {
  const world = makeHud()
  const view = await show(world)
  await hold(one(view, 'jump'), 7)
  took(world)
  await view.unmount()
  assert.deepEqual(took(world), [
    ['controls.setTouchBtn', 'touchA', false],
    ['controls.setTouchBtn', 'touchB', false],
  ])
})

test('stick: under the finger while it is used, and otherwise faint in the corner', async t => {
  t.after(() => {
    delete globalThis.innerWidth
    delete globalThis.innerHeight
  })
  const world = makeHud()
  const at = (view, name) => {
    const { left, top } = one(view, name).style
    return [left, top]
  }
  const opacity = view => Number(one(view, 'stick-inner').style.opacity)
  const corner = side => [
    `calc(env(safe-area-inset-left) + 50px + ${side}px)`,
    'calc(100dvh - env(safe-area-inset-bottom) - 50px - 50px)',
  ]
  Object.assign(globalThis, { innerWidth: 400, innerHeight: 800 })
  const view = await show(world)
  const both = () => [at(view, 'stick-outer'), at(view, 'stick-inner'), opacity(view)]
  assert.deepEqual(both(), [corner(50), corner(50), 0.1], 'upright')
  // the world has one stick, moves it, and tells of it each time
  const stick = { center: { x: 100, y: 200 }, touch: { position: { x: 110, y: 190 } } }
  await tell(world, 'stick', stick)
  assert.deepEqual(both(), [['100px', '200px'], ['110px', '190px'], 1])
  Object.assign(stick.center, { x: 120, y: 215 })
  Object.assign(stick.touch.position, { x: 140, y: 230 })
  await tell(world, 'stick', stick)
  assert.deepEqual(both(), [['120px', '215px'], ['140px', '230px'], 1])
  Object.assign(globalThis, { innerWidth: 800, innerHeight: 400 })
  await tell(world, 'stick', null)
  assert.deepEqual(both(), [corner(90), corner(90), 0.1], 'on its side')
})
