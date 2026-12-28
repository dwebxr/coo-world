// The four panes of the inspected app (app, script, nodes, metadata), through the real Sidebar as in
// sidebarPanes.test.js: what is shown of an app, what the controls do to it, and what is kept from one opening to the
// next.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'

import { send } from './lib/mountHarness.mjs'
import {
  loadSidebar,
  BUILDER,
  addApp,
  around,
  byClass,
  choose,
  click,
  client,
  enter,
  field,
  inputs,
  leave,
  listening,
  makeWorld,
  open,
  paneLines,
  seen,
  slide,
  took,
  type,
  until,
} from './lib/sidebarPage.mjs'

before(loadSidebar)

// --- the inspected app ---

test('app: what is shown of an app, of a frozen one and of the scene', async () => {
  const world = makeWorld({ me: BUILDER })
  const fields = [{ type: 'text', key: 'text', label: 'Text' }]
  const app = addApp(world, { unique: true, preload: true }, fields, { pinned: true })
  const view = await open(world, 'app')
  assert.deepEqual(paneLines(view), [
    'Lamp (download) [file] (box) (trash2)',
    '(octagon-x) (pin) .active (loader-pinwheel) .active (sparkle) .active',
    '(chevrons-up-down)',
    'Text []',
  ])
  await view.unmount()
  assert.deepEqual(listening(world), [])
  assert.equal(app.onFields, null)

  addApp(world, { frozen: true, disabled: true })
  const frozen = await open(world, 'app')
  assert.deepEqual(paneLines(frozen), [
    'Lamp (download) (trash2)',
    '(octagon-x) .active (pin) (loader-pinwheel) (sparkle)',
    '(chevrons-up-down)',
  ])
  await frozen.unmount()

  addApp(world, { scene: true, name: 'Scene' }, fields)
  const scene = await open(world, 'app')
  assert.deepEqual(paneLines(scene), ['Scene (download) [file] (box)', 'Text []'])
  await scene.unmount()
})

test('app: each button says what it is for, and the switches change the app', async () => {
  const world = makeWorld({ me: BUILDER })
  const app = addApp(world, { unique: true })
  const view = await open(world, 'app')
  const sent = []
  for (const [icon, name, hint] of [
    ['download', 'app-btn', 'Download this app'],
    ['box', 'app-btn', 'Change this apps base model'],
    ['trash2', 'app-btn', 'Delete this app'],
    ['octagon-x', 'app-toggle', 'Disable this app so that it is no longer active in the world.'],
    ['pin', 'app-toggle', "Pin this app so it can't accidentally be moved."],
    ['loader-pinwheel', 'app-toggle', 'Preload this app before entering the world.'],
    ['sparkle', 'app-toggle', 'Make this app unique so that new duplicates are not linked to this one.'],
  ]) {
    const button = around(view.box, icon, name)
    await enter(button)
    assert.equal(paneLines(view).at(-1), hint)
    await leave(button)
    if (name === 'app-toggle') {
      await click(button)
      sent.push(took(world))
    }
  }
  assert.deepEqual(sent, [
    [['blueprints.modify', { id: 'bp', version: 4, disabled: true }, true]],
    [['network.send', 'entityModified', { id: 'app', pinned: true }]],
    [['blueprints.modify', { id: 'bp', version: 5, preload: true }, true]],
    [['blueprints.modify', { id: 'bp', version: 6, unique: false }, true]],
  ])
  assert.equal(app.data.pinned, true)
  assert.equal(paneLines(view)[1], '(octagon-x) .active (pin) .active (loader-pinwheel) .active (sparkle)')

  await click(around(view.box, 'trash2', 'app-btn'))
  assert.deepEqual(took(world), [
    ['ui.setApp', null],
    ['app.destroy', true],
  ])
  await view.unmount()
})

test('each pane shows the app that is inspected when that changes', async () => {
  for (const pane of ['app', 'script', 'nodes', 'meta']) {
    const world = makeWorld({ me: BUILDER })
    addApp(world)
    const view = await open(world, pane)
    const door = addApp(world, { id: 'door', name: 'Door', disabled: true }, [], { id: 'other' })
    door.getNodes = () => ({ id: '$root', name: 'group', children: [{ id: 'Door', name: 'mesh' }] })
    await view.draw({ world, ui: { active: true, pane, app: door } })
    const shown = seen(view.box).join(' ')
    assert.match(shown, /Door/, pane)
    assert.doesNotMatch(shown, /Lamp|bulb/, pane)
    if (pane === 'app') assert.match(shown, /\(octagon-x\) \.active/)
    await view.unmount()
    assert.deepEqual(listening(world), [], pane)
  }
})

test('app: a change of its blueprint is shown, one of another is not', async () => {
  const world = makeWorld({ me: BUILDER })
  addApp(world)
  const view = await open(world, 'app')
  const change = blueprint => client.act(() => world.blueprints.emit('modify', blueprint))
  await change({ ...world.blueprints.get('bp'), id: 'other', disabled: true })
  assert.equal(paneLines(view)[1], '(octagon-x) (pin) (loader-pinwheel) (sparkle)')
  await change({ ...world.blueprints.get('bp'), disabled: true })
  assert.equal(paneLines(view)[1], '(octagon-x) .active (pin) (loader-pinwheel) (sparkle)')
  await view.unmount()
})

test('app: position, rotation and scale are folded away until asked for, and stay as they were left', async () => {
  const world = makeWorld({ me: BUILDER })
  const app = addApp(world)
  app.root.rotation.set(0, Math.PI / 2, 0)
  const folded = await open(world, 'app')
  await click(byClass(folded.box, 'app-transforms-btn')[0])
  const shown = ['Position [1.00] [2.00] [3.00]', 'Rotation [0.00] [90.00] [0.00]', 'Scale [1.00] [1.00] [1.00]']
  assert.deepEqual(paneLines(folded).slice(3), shown)
  await folded.unmount()

  const view = await open(world, 'app')
  assert.deepEqual(paneLines(view).slice(3), shown)
  await type(inputs(field(view, 'Position'))[0], '5')
  await type(inputs(field(view, 'Rotation'))[1], '180')
  await type(inputs(field(view, 'Scale'))[2], '4')
  const [move, moved, turn, turned, ...scale] = took(world)
  assert.deepEqual(move, ['app.modify', { position: [5, 2, 3] }])
  assert.deepEqual(moved, ['network.send', 'entityModified', { id: 'app', position: [5, 2, 3] }])
  const { quaternion } = turn[1]
  assert.deepEqual(
    quaternion.map(n => Math.round(n * 1e6) / 1e6 + 0),
    [0, 1, 0, 0]
  )
  assert.deepEqual(turned, ['network.send', 'entityModified', { id: 'app', quaternion }])
  assert.deepEqual(scale, [
    ['app.modify', { scale: [1, 1, 4] }],
    ['network.send', 'entityModified', { id: 'app', scale: [1, 1, 4] }],
  ])
  assert.deepEqual(paneLines(view).slice(3), [
    'Position [5.00] [2.00] [3.00]',
    'Rotation [0.00] [180.00] [0.00]',
    'Scale [1.00] [1.00] [4.00]',
  ])
  // the arrow keys step it, more with shift and less with alt
  for (const [label, ...values] of [
    ['Position', '5.10', '6.10', '6.11'],
    ['Rotation', '1.00', '6.00', '6.10'],
    ['Scale', '1.10', '2.10', '2.11'],
  ]) {
    for (const [i, held] of [{}, { shiftKey: true }, { altKey: true }].entries()) {
      await client.act(() => send(inputs(field(view, label))[0], 'keydown', { code: 'ArrowUp', ...held }))
      assert.equal(inputs(field(view, label))[0].value, values[i], label)
    }
  }
  await click(byClass(view.box, 'app-transforms-btn')[0])
  assert.deepEqual(paneLines(view).slice(3), [])
  await view.unmount()
})

test('app: a new model is shown at once, uploaded, and then told to everyone', async () => {
  const world = makeWorld({ me: BUILDER })
  addApp(world)
  const view = await open(world, 'app')
  const model = () => inputs(byClass(view.box, 'appmodelbtn')[0])[0]
  assert.equal(model().attributes.accept, '.glb,.vrm')
  // no file, or not a model: the calls below are all there is
  model().files = []
  await client.act(() => send(model(), 'change'))
  await choose(world, model(), 'new.png')
  for (const [name, type, version] of [
    ['new.glb', 'model', 4],
    ['new.VRM', 'avatar', 5],
  ]) {
    const input = model()
    const url = await choose(world, input, name, 'network.send')
    assert.notEqual(model(), input, 'another input, so that the same file can be chosen again')
    const change = { id: 'bp', version, model: url }
    const [file] = input.files
    const calls = took(world)
    assert.deepEqual(calls, [
      ['blueprints.preflight', change],
      ['loader.insert', type, url, file],
      ['blueprints.modify', change],
      ['network.upload', file],
      ['network.send', 'blueprintModified', change],
    ])
    // (deepEqual takes one file for another)
    assert.ok(calls[1][3] === file && calls[3][1] === file)
  }
  // refused before anything is done
  world.blueprints.refuse = true
  const url = await choose(world, model(), 'other.glb', 'blueprints.preflight')
  assert.deepEqual(took(world), [['blueprints.preflight', { id: 'bp', version: 6, model: url }]])
  await view.unmount()
})

test('app: a model that could not be uploaded is taken back, unless something else came in its place', async t => {
  t.mock.method(console, 'error', () => {})
  for (const [between, last] of [
    [() => {}, ['blueprints.modify', { id: 'bp', version: 3, model: 'asset://lamp.glb' }]],
    [world => world.blueprints.modify({ id: 'bp', version: 9, model: 'asset://other.glb' }), undefined],
  ]) {
    const world = makeWorld({ me: BUILDER })
    addApp(world)
    const toasts = []
    world.on('toast', text => toasts.push(text))
    world.upload = async () => {
      between(world)
      took(world)
      throw new Error('Upload failed')
    }
    const view = await open(world, 'app')
    await choose(world, inputs(byClass(view.box, 'appmodelbtn')[0])[0], 'new.glb')
    await until(() => toasts.length)
    assert.deepEqual(toasts, ['Upload failed'])
    assert.deepEqual(took(world), last ? [last] : [])
    await view.unmount()
  }
})

// what the page gives the browser to download, instead of a file on disk
function downloads(t) {
  const files = []
  t.mock.method(URL, 'createObjectURL', file => files.push(file) && 'blob:')
  // (a downloaded file is let go of a minute later)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return files
}

test('app: the download carries the values the fields show', async t => {
  const world = makeWorld({ me: BUILDER })
  const fields = [
    { type: 'text', key: 'set', initial: 'first' },
    { type: 'text', key: 'unset', initial: 'second' },
  ]
  addApp(world, { props: { set: 'mine' } }, fields)
  const view = await open(world, 'app')
  const files = downloads(t)
  await click(around(view.box, 'download', 'app-btn'))
  await until(() => files.length)
  assert.deepEqual(
    files.map(file => file.name),
    ['Lamp.hyp']
  )
  const bytes = Buffer.from(await files[0].arrayBuffer())
  const { blueprint, assets } = JSON.parse(bytes.subarray(4, 4 + bytes.readUInt32LE(0)))
  assert.deepEqual(blueprint.props, { set: 'mine', unset: 'second' })
  assert.deepEqual(
    assets.map(asset => asset.url),
    ['asset://lamp.glb']
  )
  await view.unmount()
})

test('app: a click with shift on the model button downloads the model', async t => {
  const world = makeWorld({ me: BUILDER })
  addApp(world)
  const view = await open(world, 'app')
  const files = downloads(t)
  const plain = await client.act(() => send(byClass(view.box, 'appmodelbtn')[0], 'click', { shiftKey: false }))
  assert.equal(plain.defaultPrevented, false)
  const shifted = await client.act(() => send(byClass(view.box, 'appmodelbtn')[0], 'click', { shiftKey: true }))
  assert.equal(shifted.defaultPrevented, true)
  await until(() => files.length)
  assert.deepEqual(
    files.map(file => file.name),
    ['lamp.glb']
  )
  await view.unmount()
})

test('app: a field of each type is shown, and what it changes is stored with the other props', async () => {
  const world = makeWorld({ me: BUILDER })
  const pressed = []
  const options = [
    { label: 'One', value: 1 },
    { label: 'Two', value: 2 },
  ]
  const fields = [
    { type: 'section', key: 'section', label: 'Section' },
    { type: 'text', key: 'text', label: 'Text' },
    { type: 'textarea', key: 'textarea', label: 'Textarea', initial: 'some' },
    { type: 'number', key: 'number', label: 'Number', dp: 1, min: 0, max: 5, initial: 2 },
    { type: 'file', key: 'file', label: 'File', kind: 'texture' },
    { type: 'switch', key: 'switch', label: 'Switch', options, initial: 1 },
    { type: 'dropdown', key: 'dropdown', label: 'Dropdown', options, initial: 1 },
    { type: 'switch', key: 'single', label: 'Single', options: options.slice(0, 1) },
    { type: 'toggle', key: 'toggle', label: 'Toggle', trueLabel: 'Yep', falseLabel: 'Nope' },
    { type: 'range', key: 'range', label: 'Range', min: 0, max: 10, step: 1, initial: 3 },
    { type: 'curve', key: 'curve', label: 'Curve', yMin: 0, yMax: 1 },
    { type: 'button', key: 'button', label: 'Button', onClick: (...args) => pressed.push(args) },
    { type: 'color', key: 'color', label: 'Color', initial: '#112233' },
    { type: 'text', key: 'hidden', label: 'Hidden', hidden: true },
    { type: 'text', key: 'when', label: 'When', when: [{ op: 'eq', key: 'toggle', value: true }] },
    { type: 'unknown', key: 'unknown', label: 'Unknown' },
  ]
  addApp(world, { props: { single: 1 } }, fields)
  const view = await open(world, 'app')
  assert.deepEqual(paneLines(view).slice(3), [
    'Section',
    'Text []',
    'Textarea [some]',
    'Number [2.0]',
    'File jpg,png,webp [file]',
    'Switch (ChevronLeftIcon) One (ChevronRightIcon)',
    'Dropdown (ChevronLeftIcon) One (ChevronRightIcon)',
    'Single (ChevronLeftIcon) One (ChevronRightIcon)',
    'Toggle Nope',
    'Range 3',
    'Curve (drawing)',
    'Button',
    'Color #112233',
  ])
  await type(inputs(field(view, 'Text'))[0], 'typed')
  await type(inputs(field(view, 'Textarea'))[0], 'more')
  await type(inputs(field(view, 'Number'))[0], '4.5')
  // (Single has nothing else to change to)
  for (const label of ['Switch', 'Dropdown', 'Single']) await click(byClass(field(view, label), 'right')[0])
  await click(field(view, 'Toggle'))
  await slide(field(view, 'Range'), 0.8)
  await click(byClass(view.box, 'fieldcolor-control')[0])
  await click(byClass(view.box, 'fieldcolor-preset')[6])
  await click(byClass(view.box, 'fieldcolor-control')[0])
  await click(field(view, 'Button'))
  assert.deepEqual(pressed, [[]], 'a script callback gets no event')
  const props = { single: 1 }
  let version = 3
  const changes = [
    ['text', 'typed'],
    ['textarea', 'more'],
    ['number', 4.5],
    ['switch', 2],
    ['dropdown', 2],
    ['toggle', true],
    ['range', 8],
    ['color', '#EF4444'],
  ].map(([key, value]) => {
    props[key] = value
    return ['blueprints.modify', { id: 'bp', version: ++version, props: { ...props } }, true]
  })
  assert.deepEqual(took(world), changes)
  assert.deepEqual(paneLines(view).slice(3), [
    'Section',
    'Text [typed]',
    'Textarea [more]',
    'Number [4.5]',
    'File jpg,png,webp [file]',
    'Switch (ChevronLeftIcon) Two (ChevronRightIcon)',
    'Dropdown (ChevronLeftIcon) Two (ChevronRightIcon)',
    'Single (ChevronLeftIcon) One (ChevronRightIcon)',
    'Toggle Yep',
    'Range 8',
    'Curve (drawing)',
    'Button',
    'Color #EF4444',
    'When []', // now that the toggle is on
  ])

  const url = await choose(world, inputs(field(view, 'File'))[0], 'new.png', 'blueprints.modify')
  const change = { id: 'bp', version: 12, props: { ...props, file: { type: 'texture', name: 'new.png', url } } }
  assert.deepEqual(
    took(world).filter(([name]) => name.startsWith('blueprints.')),
    [
      ['blueprints.preflight', change],
      ['blueprints.preflight', change],
      ['blueprints.modify', change, true],
    ]
  )
  assert.deepEqual(seen(field(view, 'File')), ['File', 'new.png', '(x)', '[file]'])
  await view.unmount()
})

test('app: the fields follow the script while the pane is open', async () => {
  const world = makeWorld({ me: BUILDER })
  const app = addApp(world, {}, [{ type: 'text', key: 'text', label: 'Text' }])
  const view = await open(world, 'app')
  await client.act(() => app.onFields([{ type: 'text', key: 'other', label: 'Other', initial: 'first' }]))
  assert.deepEqual(paneLines(view).slice(3), ['Other [first]'])
  await view.unmount()
})

// --- script, nodes, metadata ---

test('script: the app is named, Save is passed to the editor, and the width is kept from one opening to the next', async () => {
  const world = makeWorld({ me: BUILDER })
  addApp(world)
  const width = view => byClass(view.box, 'script')[0].style.width
  const view = await open(world, 'script')
  assert.deepEqual(paneLines(view), ['Script: Lamp (save)'])
  assert.equal(width(view), '500px')
  // (there is no editor on this page, so no text: that the script would be changed is all there is to see)
  world.blueprints.refuse = true
  await click(byClass(view.box, 'script-btn')[0])
  await until(() => world.calls.length)
  assert.deepEqual(
    took(world).map(([name, change]) => [name, change.id, change.version]),
    [['blueprints.preflight', 'bp', 4]]
  )

  const [edge] = byClass(view.box, 'script-resizer')
  const [pane] = byClass(view.box, 'script')
  const captured = []
  edge.setPointerCapture = id => captured.push(id)
  edge.releasePointerCapture = id => captured.push(-id)
  const drag = (offsetWidth, movementX) => {
    pane.offsetWidth = offsetWidth
    return client.act(() => send(edge, 'pointermove', { movementX }))
  }
  await drag(500, 50)
  assert.equal(width(view), '500px', 'not before it is pressed')
  await client.act(() => send(edge, 'pointerdown', { pointerId: 7 }))
  await drag(500, -400)
  assert.equal(width(view), '250px', 'the least')
  await drag(500, 140)
  await client.act(() => send(edge, 'pointerup', { pointerId: 7 }))
  await drag(640, 50)
  assert.equal(width(view), '640px')
  assert.deepEqual(captured, [7, -7])
  await view.unmount()
  assert.deepEqual(edge.listeners, [])

  const again = await open(world, 'script')
  assert.equal(width(again), '640px')
  await again.unmount()
  assert.deepEqual(listening(world), [])
})

test('nodes: the nodes of the inspected app', async () => {
  const world = makeWorld({ me: BUILDER })
  addApp(world)
  const view = await open(world, 'nodes')
  assert.equal(paneLines(view)[0], 'Nodes')
  assert.deepEqual(
    byClass(view.box, 'nodehierarchy-item').map(item => seen(item).join(' ')),
    ['(folder) app .selected', '(box) bulb']
  )
  await view.unmount()
})

test('meta: the metadata of the inspected app is shown, changed and followed', async () => {
  const world = makeWorld({ me: BUILDER })
  addApp(world, { author: 'Ann', url: 'https://example.com', desc: 'Shines', image: { name: 'lamp.png' } })
  const view = await open(world, 'meta')
  assert.deepEqual(paneLines(view), [
    'Metadata',
    'Name [Lamp]',
    'Image lamp.png (x) [file]',
    'Author [Ann]',
    'URL [https://example.com]',
    'Description [Shines]',
  ])
  const changes = { Name: 'name', Author: 'author', URL: 'url', Description: 'desc' }
  for (const label of Object.keys(changes)) await type(inputs(field(view, label))[0], `new ${label}`)
  assert.deepEqual(
    took(world),
    Object.entries(changes).map(([label, key], i) => [
      'blueprints.modify',
      { id: 'bp', version: 4 + i, [key]: `new ${label}` },
      true,
    ])
  )
  const url = await choose(world, inputs(field(view, 'Image'))[0], 'new.png', 'blueprints.modify')
  const change = { id: 'bp', version: 8, image: { type: 'texture', name: 'new.png', url } }
  assert.deepEqual(
    took(world).filter(([name]) => name.startsWith('blueprints.')),
    [
      ['blueprints.preflight', change],
      ['blueprints.preflight', change],
      ['blueprints.modify', change, true],
    ]
  )
  await client.act(() => world.blueprints.emit('modify', { id: 'other', name: 'Other' }))
  assert.equal(paneLines(view)[1], 'Name [new Name]')
  await view.unmount()
  assert.deepEqual(listening(world), [])
})
