// The interface around the world as a player meets it: which parts of the HUD are on screen and when, what the chat,
// the hints, the messages and the dialogs show, what they ask of the world, and that everything lets go of the world
// when the interface goes. All of it goes through the real CoreUI (src/client/components/CoreUI.js) on a stand-in page
// (lib/mountHarness.mjs). That page has no styles and no layout: a chat that is closed is told by its `active` class,
// not by what can be seen, and of a scroll only what is asked for. The avatar pane draws in 3D and cannot be mounted
// here (coreUiRemount.test.js has when it is shown). coreUiTouch.test.js has the interface on a phone or a tablet.
import { test, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'

import { findAll, send } from './lib/mountHarness.mjs'
import { byClass, change, click, client, seen, took } from './lib/sidebarPage.mjs'
import {
  chatInput,
  chatLines,
  clickWorld,
  hasFocus,
  held,
  isOpen,
  loadCoreUI,
  lockPointer,
  makeHud,
  one,
  parts,
  press,
  resized,
  rule,
  say,
  show,
  tell,
  text,
  watched,
  write,
} from './lib/coreUiPage.mjs'

before(loadCoreUI)
afterEach(() => client.unmountAll())

const mockTimeouts = t => t.mock.timers.enable({ apis: ['setTimeout'] })
const pass = (t, ms) => client.act(() => t.mock.timers.tick(ms))
const HUD = ['actions', 'sidebar', 'mainchat', 'core-ui-portal']

// --- the parts ---

test('parts: a loading screen until the player is in, then the hints, the sidebar and the chat', async () => {
  const world = makeHud()
  const before = held(world)
  const view = await show(world, { ready: false })
  assert.deepEqual(parts(view), ['loading-image', 'core-ui-portal'])
  await tell(world, 'ready', true)
  assert.deepEqual(parts(view), HUD)
  await view.unmount()
  assert.deepEqual(held(world), before)
})

test('parts: each has its place in the order of the page', async () => {
  const world = makeHud()
  world.solana = wallet()
  await lockPointer(world)
  const view = await show(world)
  await tell(world, 'toast', 'Saved')
  await tell(world, 'kick', 'kicked')
  await tell(world, 'disconnect', true)
  await client.act(() => void world.ui.confirm({ title: 'Sure?' }))
  // (the lost connection is a veil and a button, and the kick a text: the veil and the text have no name)
  const behind = [undefined, 'lucide']
  const shown = ['toast', 'actions', 'sidebar', 'mainchat', undefined, 'confirm', 'solana-wallet']
  assert.deepEqual(parts(view), [...behind, 'reticle', ...shown, 'core-ui-portal'])
  // a link takes the pointer from the world, and the reticle goes with it
  await client.act(() => void world.ui.askOpen({ host: 'other.test' }))
  assert.deepEqual(parts(view), [...behind, ...shown, 'link-confirm', 'core-ui-portal'])
})

// this is told after the interface is drawn and before its frame listens: the toasts listen before the frame does
function tellEarly(world, event, value) {
  const { on } = world
  world.on = (name, listener) => {
    on.call(world, name, listener)
    if (name === 'toast') world.emit(event, value)
  }
}

test('parts: what the world tells between the first drawing and the listening is not missed', async () => {
  const told = {
    ready: [true, HUD],
    kick: ['outdated', ['loading-image', undefined, 'core-ui-portal']],
    disconnect: [true, [undefined, 'lucide', 'loading-image', 'core-ui-portal']],
    confirm: [{ title: 'Sure?' }, ['loading-image', 'confirm', 'core-ui-portal']],
    link: [{ id: 1, host: 'other.test' }, ['loading-image', 'link-confirm', 'core-ui-portal']],
    fatal: ['Physics stopped.', [undefined, 'lucide', 'loading-image', 'core-ui-portal']],
  }
  for (const [event, [value, expected]] of Object.entries(told)) {
    const world = makeHud()
    world.once('fatal', reason => (world.fatalError = reason))
    tellEarly(world, event, value)
    const view = await show(world, { ready: false })
    assert.deepEqual(parts(view), expected, event)
    await view.unmount()
  }
})

test('parts: one that cannot be drawn leaves the others standing, and is tried again after three seconds', async t => {
  mockTimeouts(t)
  t.mock.method(console, 'error', () => {})
  const world = makeHud()
  await lockPointer(world)
  const release = world.ui.suppressReticle()
  const view = await show(world)
  const { builder } = world
  delete world.builder
  await assert.rejects(client.act(release), TypeError)
  assert.deepEqual(parts(view), HUD)
  world.builder = builder
  await pass(t, 2999)
  assert.deepEqual(parts(view), HUD)
  await pass(t, 1)
  assert.deepEqual(parts(view), ['reticle', ...HUD])
})

test('parts: they are drawn again when the world tells of a player, a menu or a code', async () => {
  for (const event of ['player', 'menu', 'code']) {
    const world = makeHud()
    const view = await show(world)
    world.solana = wallet()
    await tell(world, event, {})
    assert.ok(one(view, 'solana-wallet'), event)
    await view.unmount()
  }
})

test('parts: a pane for an avatar; one that cannot be drawn, as here, says so in its place until it is closed', async t => {
  t.mock.method(console, 'error', () => {})
  const avatar = { hash: 'abc', url: 'asset://abc.vrm' }
  const world = makeHud()
  const view = await show(world)
  await assert.rejects(tell(world, 'avatar', avatar), /getContext/)
  assert.deepEqual(parts(view), ['actions', 'sidebar', 'mainchat', 'ui-error', 'core-ui-portal'])
  assert.deepEqual(seen(one(view, 'ui-error')), ['This panel hit an error.', 'Retry'])
  await tell(world, 'avatar', null)
  assert.deepEqual(parts(view), HUD)
  await view.unmount()

  tellEarly(world, 'avatar', avatar)
  await assert.rejects(show(world), /getContext/)
})

test('page: what is done on the interface is marked, so that the world leaves it alone', async () => {
  const world = makeHud()
  const view = await show(world)
  for (const type of ['wheel', 'click', 'pointerdown', 'pointermove', 'pointerup', 'touchstart']) {
    assert.equal(send(one(view, 'mainchat-msgs'), type).isCoreUI, true, type)
    assert.equal(send(view.box, type).isCoreUI, undefined, type)
  }
  for (const type of ['touchmove', 'touchend']) {
    assert.equal(send(one(view, 'mainchat-msgs'), type).isCoreUI, undefined, type)
  }
})

test('page: the size of the text follows the scale in the preferences', async () => {
  const world = makeHud()
  world.prefs.ui = 1.5
  const { style } = document.documentElement
  await show(world)
  assert.equal(style.fontSize, '24px')
  await change(world.prefs, { ui: 0.5 })
  assert.equal(style.fontSize, '8px')
  world.prefs.ui = 2
  await change(world.prefs, { stats: true })
  assert.equal(style.fontSize, '8px', 'another preference')
})

// --- the screens in place of the world ---

test('loading: the title, the text and the image of the world, and how far it has come', async () => {
  const world = makeHud()
  const view = await show(world, { ready: false })
  assert.deepEqual([text(one(view, 'loading-title')), text(one(view, 'loading-desc'))], ['A world', 'About it'])
  assert.equal(one(view, 'loading-image').style.backgroundImage, 'url("https://world.test/view.png")')
  const overlay = one(view, 'loading-image').parentNode
  assert.doesNotMatch(rule(overlay, 'loading-bar'), /width|background/, 'nothing to see at first')
  for (const progress of [40, 75]) {
    await tell(world, 'progress', progress)
    assert.equal(byClass(one(view, 'loading-track'), 'loading-bar').length, 1)
    assert.match(rule(overlay, 'loading-bar'), new RegExp(`;width:${progress}%;background:white;`))
  }
  await view.unmount()

  Object.assign(world.settings, { title: '', desc: null, image: null })
  const bare = await show(world, { ready: false })
  assert.deepEqual(seen(bare.box), [])
})

test('kicked: why, in words', async () => {
  const reasons = {
    duplicate_user: 'Player already active on another device or window.',
    player_limit: 'Player limit reached.',
    outdated: 'This world was updated. Reload to continue.',
    admin_attempts: 'Too many admin code attempts.',
    moderation: 'You were removed by a moderator.',
    kicked: 'You were removed by a moderator. Try again in a few minutes.',
    unknown: 'You were kicked.',
    'something new': 'You were kicked.',
  }
  for (const [code, reason] of Object.entries(reasons)) {
    const world = makeHud()
    const view = await show(world, { ready: false })
    assert.deepEqual(seen(view.box), ['A world', 'About it'])
    await tell(world, 'kick', code)
    assert.deepEqual(seen(view.box), ['A world', 'About it', reason], code)
    await view.unmount()
  }
})

test('disconnected: a button that loads the page again; when the physics stopped, it says so', async t => {
  let reloads = 0
  t.after(() => delete globalThis.location)
  globalThis.location = { reload: () => reloads++ }
  const world = makeHud()
  const view = await show(world)
  const icons = () => byClass(view.box, 'lucide-refresh-cw')
  const button = () => icons()[0].parentNode
  assert.equal(icons().length, 0)
  await tell(world, 'disconnect', true)
  assert.equal(text(button()), '(refresh-cw) Reconnect')
  await click(button())
  assert.equal(reloads, 1)
  await tell(world, 'disconnect', false)
  assert.equal(icons().length, 0)
  await tell(world, 'fatal', 'anything')
  assert.equal(text(button()), '(refresh-cw) Physics stopped. Reload to reconnect.')
  await view.unmount()

  world.fatalError = 'anything'
  const later = await show(world)
  assert.match(text(later.box), /Physics stopped\./)
})

// --- the chat ---

test('chat: opened by /, Enter and its button, with the focus in its field; what was written stays', async () => {
  const world = makeHud()
  const view = await show(world)
  assert.equal(chatInput(view).attributes.placeholder, 'Say something...')
  assert.equal(byClass(one(view, 'mainchat-btn'), 'lucide-message-square-text').length, 1)
  const ways = {
    '/': () => press(world, 'Slash', { key: '/' }),
    Enter: () => press(world, 'Enter'),
    'its button': () => click(one(view, 'mainchat-btn')),
  }
  for (const [name, open] of Object.entries(ways)) {
    const active = () => one(view, 'messages').classes.includes('active')
    assert.deepEqual([isOpen(view), active(), hasFocus(view)], [false, false, false], name)
    await open()
    assert.deepEqual([isOpen(view), active(), hasFocus(view)], [true, true, true], name)
    if (name === '/') await write(chatInput(view), 'a draft')
    assert.equal(chatInput(view).value, 'a draft', name)
    await press(world, 'Escape')
  }
  assert.deepEqual([isOpen(view), hasFocus(view), took(world)], [false, false, []])
})

test('chat: it asks for its keys as a part of the interface, once, and lets them go when it goes', async () => {
  const world = makeHud()
  const view = await show(world)
  const priorities = () => world.controls.controls.map(control => control.options.priority)
  assert.deepEqual(priorities(), [5])
  await press(world, 'Enter')
  assert.deepEqual(priorities(), [5])
  await view.unmount()
  assert.deepEqual(priorities(), [])
})

test('chat: the button of the mouse closes it when the world holds the pointer', async () => {
  const world = makeHud()
  const view = await show(world)
  await press(world, 'Enter')
  await clickWorld(world)
  assert.ok(isOpen(view), 'by the button alone: in a browser such a click also takes the focus, which closes it')
  await lockPointer(world)
  await clickWorld(world)
  assert.ok(!isOpen(view))
  await clickWorld(world)
  assert.ok(!isOpen(view))
})

test('chat: Enter sends the text, or gives a command, and the field is empty again', async t => {
  mockTimeouts(t)
  const world = makeHud()
  const view = await show(world)
  const input = chatInput(view)
  await press(world, 'Enter')
  await write(input, 'hello')
  assert.equal(input.value, 'hello')
  await press(world, 'KeyA')
  assert.deepEqual(took(world), [])
  await press(world, 'Enter')
  assert.deepEqual([took(world), input.value], [[['chat.send', 'hello']], ''])
  await write(input, '/name Ann')
  await press(world, 'Enter', { code: '' }) // a headset's keyboard
  assert.deepEqual([took(world), input.value], [[['chat.command', '/name Ann']], ''])
  await write(input, '/')
  await press(world, 'Enter')
  assert.deepEqual(took(world), [['chat.command', '/']])
  await write(input, '  as it is  ')
  await press(world, 'Enter', { key: 'Unidentified' })
  assert.deepEqual(took(world), [['chat.send', '  as it is  ']])
  await pass(t, 1000)
  assert.ok(isOpen(view), 'it stays open for the next line')
})

test('chat: a line that is sent closes it, a moment later, when the world holds the pointer', async t => {
  mockTimeouts(t)
  const world = makeHud()
  await lockPointer(world)
  const view = await show(world)
  await press(world, 'Enter')
  await write(chatInput(view), 'hello')
  await press(world, 'Enter')
  assert.deepEqual(took(world), [['chat.send', 'hello']])
  await pass(t, 9)
  assert.ok(isOpen(view))
  await pass(t, 1)
  assert.ok(!isOpen(view))
})

test('chat: closed by Enter with nothing written, by Escape, and when its field loses the focus', async () => {
  const world = makeHud()
  const view = await show(world)
  const ways = {
    // (the world does not take the same key as a wish to open it)
    Enter: () => press(world, 'Enter'),
    Escape: () => press(world, 'Escape'),
    'the focus': () => client.act(() => chatInput(view).blur()),
  }
  for (const [name, close] of Object.entries(ways)) {
    await press(world, 'Enter')
    assert.ok(isOpen(view), name)
    await close()
    assert.deepEqual([isOpen(view), hasFocus(view), took(world)], [false, false, []], name)
  }
})

test('chat: the keys that end a conversion belong to the input method', async () => {
  const world = makeHud()
  const view = await show(world)
  await press(world, 'Enter')
  await write(chatInput(view), 'こんにちは')
  for (const key of ['Enter', 'Escape']) {
    await press(world, key, { isComposing: true })
    await press(world, key, { keyCode: 229 })
  }
  assert.deepEqual([isOpen(view), chatInput(view).value, took(world)], [true, 'こんにちは', []])
})

test('chat lines: who says it; a tip, a notice and an app are marked', async t => {
  mockTimeouts(t)
  const world = makeHud()
  const view = await show(world)
  await say(world, 'hello', { kind: 'player', from: 'Ann', fromId: 'ann' })
  await say(world, 'no name', { kind: 'player', from: '', fromId: 'bob' })
  await say(world, 'no kind', { fromId: 'cat' }) // an older server
  await say(world, 'a gift', { kind: 'tip' })
  await say(world, 'be kind', { kind: 'system' })
  await say(world, 'ding', { kind: 'app', app: 'Bell', from: 'Door', via: { name: 'Ann', id: 'ann' } })
  assert.deepEqual(chatLines(view), [
    '[ Ann ] hello',
    '[ Anonymous ] no name',
    '[ Anonymous ] no kind',
    '(hand-coins) a gift',
    '(info) be kind',
    'Bell [ Door ] via  Ann ding',
  ])
  const titles = findAll(one(view, 'messages'), e => e.attributes.title).map(e => e.attributes.title)
  assert.deepEqual(titles, [
    'Tip confirmed by the world',
    'World notice',
    "Relayed from Ann's connection (player id: ann)",
  ])
  const states = byClass(view.box, 'message').map(e => e.classes.filter(name => /^(tip|system|app)$/.test(name))[0])
  assert.deepEqual(states, [undefined, undefined, undefined, 'tip', 'system', 'app'])
  await client.act(() => world.chat.clear())
  assert.deepEqual(chatLines(view), [])
})

// what is asked of the list of lines, which has this height (where a browser then puts it is not seen here)
function scrolling(view, height) {
  const list = one(view, 'messages')
  const asked = []
  list.offsetHeight = height
  list.scroll = ({ top, behavior }) => asked.push([top, behavior])
  return { list, took: () => asked.splice(0) }
}
const DOWN = 9999999

test('chat lines: a new line asks the list to scroll to its end, at once the first time and smoothly after', async t => {
  mockTimeouts(t)
  const world = makeHud()
  const view = await show(world)
  const { took, list } = scrolling(view, 40)
  await pass(t, 1000)
  assert.deepEqual(took(), [], 'an empty chat')
  await say(world, 'one')
  const [spacer] = byClass(list, 'messages-spacer')
  assert.equal(spacer.style.height, '40px')
  await pass(t, 9)
  assert.deepEqual(took(), [])
  await pass(t, 1)
  assert.deepEqual(took(), [[DOWN, 'instant']])
  list.offsetHeight = 60
  await say(world, 'two')
  await pass(t, 10)
  assert.deepEqual(took(), [[DOWN, 'smooth']])
  assert.equal(spacer.style.height, '40px')
  await client.act(() => world.chat.clear())
  await pass(t, 1000)
  assert.deepEqual(took(), [], 'a cleared chat')

  await say(world, 'three')
  await view.unmount()
  await pass(t, 1000)
  assert.deepEqual(took(), [], 'a list that is gone')
})

test('chat lines: a change of its size asks the list to scroll to its end at once', async () => {
  const world = makeHud()
  const view = await show(world)
  const { took, list } = scrolling(view, 40)
  assert.deepEqual([watched().length, watched()[0] === list], [1, true])
  await resized(list)
  assert.deepEqual(took(), [[DOWN, 'instant']])
  await view.unmount()
  assert.equal(watched().length, 0)
})

test('chat lines: the oldest goes and the others stay as they are drawn', async t => {
  mockTimeouts(t)
  const world = makeHud()
  const view = await show(world)
  for (let i = 1; i <= 50; i++) await say(world, `line ${i}`)
  const before = byClass(view.box, 'message')
  await say(world, 'line 51')
  const after = byClass(view.box, 'message')
  assert.deepEqual([after.length, text(after[0]), text(after[49])], [50, 'line 2', 'line 51'])
  assert.ok(after.slice(0, 49).every((line, i) => line === before[i + 1]))
})

// --- the hints, the reticle, the messages ---

test('hints: what each key does; only what is a key is named', async () => {
  const world = makeHud()
  const view = await show(world)
  const hints = () => byClass(view.box, 'actions-item').map(text)
  assert.deepEqual(hints(), [])
  const [first, second] = [0, 1].map(priority => world.controls.bind({ priority }))
  await client.act(() => first.setActions([{ type: 'mouseLeft', label: 'use' }]))
  assert.deepEqual(hints(), ['(MouseLeftIcon) use'])
  const [use] = byClass(view.box, 'actions-item')
  await client.act(() =>
    second.setActions([
      { type: 'custom', btn: 'WASD', label: 'steer' },
      { type: 'controlLeft', label: 'brake' },
      { type: 'mouseRight', label: 'look' },
      { type: 'mouseWheel', label: 'zoom' },
      { type: 'keyE', label: 'leave' },
      { type: 'nothing known', label: 'wonder' },
    ])
  )
  assert.deepEqual(hints(), [
    'WASD steer',
    'Ctrl brake',
    '(MouseRightIcon) look',
    '(MouseWheelIcon) zoom',
    'E leave',
    '? wonder',
    '(MouseLeftIcon) use',
  ])
  assert.ok(byClass(view.box, 'actions-item')[6] === use, 'a hint that moves is not drawn anew')
  await client.act(() => second.release())
  await view.unmount()
  const again = await show(world)
  assert.deepEqual(text(one(again, 'actions')), '(MouseLeftIcon) use')
})

test('hints: shown or not as the preferences say', async () => {
  const world = makeHud()
  const view = await show(world)
  const shown = () => !!one(view, 'actions')
  assert.ok(shown())
  await change(world.prefs, { actions: false })
  assert.ok(!shown())
  await change(world.prefs, { stats: true })
  assert.ok(!shown())
  await change(world.prefs, { actions: true })
  assert.ok(shown())
  await view.unmount()

  world.prefs.actions = false
  const without = await show(world)
  assert.ok(!one(without, 'actions'))
})

test('reticle: there while the world holds the pointer and nothing asks for it to go, red while building', async () => {
  const world = makeHud()
  const view = await show(world)
  const colour = () => {
    const [reticle] = byClass(view.box, 'reticle')
    if (!reticle) return 'none'
    assert.equal(byClass(reticle, 'reticle-item').length, 1)
    return /background:([^;]+);/.exec(rule(reticle, 'reticle-item'))[1]
  }
  assert.equal(colour(), 'none')
  await lockPointer(world)
  assert.equal(colour(), 'white')
  world.builder.enabled = true
  await tell(world, 'build-mode', true)
  assert.equal(colour(), '#ff4d4d')
  let release
  await client.act(() => (release = world.ui.suppressReticle()))
  assert.equal(colour(), 'none')
  await client.act(release)
  assert.equal(colour(), '#ff4d4d')
  world.builder.enabled = false
  await tell(world, 'build-mode', false)
  assert.equal(colour(), 'white')
  await client.act(() => world.controls.unlockPointer())
  assert.equal(colour(), 'none')
})

test('toast: a message for a second; the next one takes its place and has a second of its own', async t => {
  mockTimeouts(t)
  const world = makeHud()
  const view = await show(world)
  const toast = () => byClass(view.box, 'toast-msg').map(e => [text(e), e.classes.includes('visible')])
  assert.ok(!one(view, 'toast'))
  await tell(world, 'toast', 'Saved')
  assert.deepEqual(toast(), [['Saved', true]])
  await pass(t, 999)
  assert.deepEqual(toast(), [['Saved', true]])
  await pass(t, 1)
  assert.deepEqual(toast(), [['Saved', false]])
  await tell(world, 'toast', 'Saved')
  assert.deepEqual(toast(), [['Saved', true]], 'the same text again')
  await pass(t, 600)
  await tell(world, 'toast', 'Copied')
  await pass(t, 600)
  assert.deepEqual(toast(), [['Copied', true]])
  await pass(t, 400)
  assert.deepEqual(toast(), [['Copied', false]])
})

// --- the dialogs ---

test('confirm: the question with its two buttons, and the answer to whoever asked', async () => {
  const world = makeHud()
  const view = await show(world)
  const ask = async options => {
    let answer
    await client.act(() => {
      world.ui.confirm(options).then(value => (answer = value))
    })
    return { shown: seen(one(view, 'confirm')), answer: () => answer }
  }
  const first = await ask({ title: 'Delete?', message: 'For good.', confirmText: 'Delete', cancelText: 'Keep' })
  assert.deepEqual(first.shown, ['Delete?', 'For good.', 'Delete', 'Keep'])
  await click(byClass(view.box, 'confirm-action')[0])
  assert.deepEqual([first.answer(), !!one(view, 'confirm')], [true, false])
  const second = await ask({ title: 'Sure?', message: 'Really.' })
  assert.deepEqual(second.shown, ['Sure?', 'Really.', 'Okay', 'Cancel'])
  await click(byClass(view.box, 'confirm-action')[1])
  assert.deepEqual([second.answer(), !!one(view, 'confirm')], [false, false])
})

test('dialogs: a question that cannot be shown is answered with no, and the next one is shown', async t => {
  t.mock.method(console, 'error', () => {})
  const world = makeHud()
  const view = await show(world)
  let answer
  await assert.rejects(client.act(() => void world.ui.confirm({ title: {} }).then(value => (answer = value))))
  assert.deepEqual([answer, parts(view)], [false, HUD])
  await client.act(() => void world.ui.confirm({ title: 'Sure?' }))
  assert.ok(one(view, 'confirm'))
  await client.act(() => world.ui.latest.confirm.cancel())

  let opened = 0
  await assert.rejects(client.act(() => void world.ui.askOpen({ host: {}, go: () => opened++ })))
  assert.deepEqual([world.ui.latest.link, opened, parts(view)], [null, 0, HUD])
  await client.act(() => void world.ui.askOpen({ host: 'other.test' }))
  assert.ok(one(view, 'link-confirm'))
})

test('dialogs: a second link waits for its own moment before it can be opened', async t => {
  mockTimeouts(t)
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const wait = ms => {
    now += ms
    return pass(t, ms)
  }
  const world = makeHud()
  const view = await show(world)
  const opened = []
  const ask = host => void world.ui.askOpen({ host, go: () => opened.push(host) })
  const waiting = () => one(view, 'open').classes.includes('waiting')
  await client.act(() => ask('one.test'))
  await wait(1000)
  assert.deepEqual([text(one(view, 'link-confirm-host')), waiting()], ['one.test', false])
  await client.act(() => {
    world.ui.latest.link.cancel()
    ask('two.test')
  })
  assert.deepEqual([text(one(view, 'link-confirm-host')), waiting()], ['two.test', true])
  await wait(999)
  await click(one(view, 'open'))
  assert.deepEqual([opened, waiting()], [[], true])
  await wait(1000)
  await click(one(view, 'open'))
  assert.deepEqual([opened, !!one(view, 'link-confirm')], [['two.test'], false])
})

// a wallet that nothing is connected to
function wallet() {
  return {
    getState: () => ({ status: 'disconnected' }),
    getRequiredTokenAmount: () => null,
    getConfig: () => ({ chainIds: [1] }),
    getProviders: () => [],
    getTipTokens: () => [],
    getTipMarkers: () => [],
  }
}

test('wallet: a button when the world has a wallet of either kind, once the player is in', async () => {
  for (const kinds of [[], ['solana'], ['evm'], ['solana', 'evm']]) {
    const world = makeHud()
    for (const kind of kinds) world[kind] = wallet()
    const view = await show(world, { ready: false })
    assert.ok(!one(view, 'solana-wallet'))
    await tell(world, 'ready', true)
    assert.equal(!!one(view, 'solana-wallet'), kinds.length > 0, `${kinds}`)
    await view.unmount()
  }
})
