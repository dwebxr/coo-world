// The sidebar and the panes that are not about one app, as a player meets them: what each rank is shown, what the
// controls do to the world, and that a pane follows the world while it is open and lets go of it when it closes.
// Everything goes through the real Sidebar (src/client/components/Sidebar.js) with a pane open.
// sidebarAppPanes.test.js has the panes of the inspected app.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'

import { findAll, send } from './lib/mountHarness.mjs'
import {
  loadSidebar,
  ADMIN,
  BUILDER,
  VISITOR,
  addApp,
  around,
  byClass,
  change,
  choose,
  click,
  client,
  enter,
  field,
  inputs,
  leave,
  lines,
  listening,
  makeWorld,
  noting,
  open,
  paneLines,
  seen,
  slide,
  took,
  type,
} from './lib/sidebarPage.mjs'

before(loadSidebar)

// --- the frame ---

test('frame: a visitor has two buttons, a builder three more, and an inspected app adds four; each opens its pane', async () => {
  const visitor = await open(makeWorld(), null)
  assert.deepEqual(lines(visitor.box), ['(MenuIcon)', '(users)'])
  await visitor.unmount()

  const world = makeWorld({ me: BUILDER })
  addApp(world)
  const view = await open(world, 'meta')
  assert.deepEqual(lines(view.box).slice(0, 9), [
    '(MenuIcon)',
    '(users)',
    '(earth)',
    '(layers)',
    '(circle-plus)',
    '(square-menu)',
    '(code)',
    '(list-tree)',
    '(tag) .active',
  ])
  for (const button of byClass(view.box, 'sidebar-btn')) await click(button)
  assert.deepEqual(
    took(world),
    ['prefs', 'players', 'world', 'apps', 'add', 'app', 'script', 'nodes', 'meta'].map(pane => ['ui.togglePane', pane])
  )
  await view.unmount()
})

test('frame: the builder buttons come and go with the rank', async () => {
  const world = makeWorld()
  const view = await open(world, null)
  world.entities.player.data.rank = BUILDER
  await client.act(() => world.emit('rank', { playerId: 'me' }))
  assert.equal(lines(view.box).length, 5)
  world.entities.player.data.rank = VISITOR
  await client.act(() => world.emit('rank', { playerId: 'me' }))
  assert.equal(lines(view.box).length, 2)
  await view.unmount()
  assert.deepEqual(listening(world), [])
})

test('frame: the microphone button follows the voice room, and the VR button shows where VR is', async () => {
  const world = makeWorld()
  world.xr.supportsVR = true
  const view = await open(world, null)
  const { status } = world.livekit
  const shown = async changes => {
    // (the voice room has one status, and changes it)
    await client.act(() => world.livekit.emit('status', Object.assign(status, changes)))
    return lines(view.box).slice(2)
  }
  assert.deepEqual(await shown({ available: false }), ['(VRIcon)'])
  assert.deepEqual(await shown({ available: true, connected: false }), ['(MicOffIcon) .disabled', '(VRIcon)'])
  assert.deepEqual(await shown({ connected: true }), ['(MicOffIcon)', '(VRIcon)'])
  assert.deepEqual(await shown({ mic: true }), ['(MicIcon)', '(VRIcon)'])
  assert.deepEqual(await shown({ muted: true }), ['(MicOffIcon) .muted', '(VRIcon)'])
  assert.deepEqual(await shown({ mic: false }), ['(MicOffIcon) .muted', '(VRIcon)'], 'a mute shows with it off, too')
  assert.deepEqual(await shown({ mic: true, muted: false, level: 'disabled' }), ['(MicOffIcon) .muted', '(VRIcon)'])
  for (const button of byClass(view.box, 'sidebar-btn').slice(2)) await click(button)
  assert.deepEqual(took(world), [['livekit.setMicrophoneEnabled'], ['xr.enter']])
  await view.unmount()
})

test('frame: a pane that is open is hidden while the interface is inactive, and lets go of the world when it closes', async () => {
  const world = makeWorld({ me: ADMIN })
  world.collections = { get: () => ({ blueprints: [] }) }
  const app = addApp(world)
  const view = await open(world, null)
  const show = ui => view.draw({ world, ui: { active: true, app, ...ui } })
  const heard = listening(world)
  for (const pane of ['prefs', 'players', 'world', 'apps', 'add', 'app', 'script', 'nodes', 'meta']) {
    const hidden = () => byClass(view.box, pane === 'script' ? 'script' : 'sidebarpane')[0].classes.includes('hidden')
    const buttons = state => lines(view.box).filter(line => line.endsWith(` .${state}`)).length
    await show({ pane })
    assert.deepEqual([hidden(), buttons('active'), buttons('suspended')], [false, 1, 0], pane)
    await show({ pane, active: false })
    assert.deepEqual([hidden(), buttons('active'), buttons('suspended')], [true, 0, 1], pane)
    assert.deepEqual(took(world), [], pane)
    await show({ pane: null })
    assert.equal(paneLines(view).length, 0, pane)
    assert.deepEqual(listening(world), heard, pane)
    // (the list of apps may have been pointing at one)
    assert.deepEqual(took(world), pane === 'apps' ? [['target.hide']] : [], pane)
  }
  await view.unmount()
  assert.deepEqual(listening(world), [])
})

// --- preferences ---

test('prefs: what a visitor and a builder are shown', async () => {
  const world = makeWorld()
  const view = await open(world, 'prefs')
  const shown = [
    'Name [Me]',
    'Interface',
    'Scale 1',
    'Fullscreen Disabled',
    'Stats Hidden',
    'Hide Interface Z',
    'Graphics',
    'Resolution (ChevronLeftIcon) 1x (ChevronRightIcon)',
    'Shadows (ChevronLeftIcon) Med (ChevronRightIcon)',
    'Post-processing On',
    'Bloom On',
    'Ambient Occlusion On',
    'Audio',
    'Music 1',
    'SFX 1',
    'Voice 1',
    'Lip Sync Off',
  ]
  assert.deepEqual(paneLines(view), shown)
  await view.unmount()

  const building = makeWorld({ me: BUILDER })
  building.settings.ao = false
  const builder = await open(building, 'prefs')
  const expected = shown.toSpliced(4, 0, 'Build Prompts Visible').filter(line => line !== 'Ambient Occlusion On')
  assert.deepEqual(paneLines(builder), expected)
  await builder.unmount()
})

test('prefs: each control sets its preference', async () => {
  const world = makeWorld({ me: BUILDER })
  const view = await open(world, 'prefs')
  await type(inputs(field(view, 'Name'))[0], 'Ann')
  await slide(field(view, 'Scale'), 1)
  for (const label of ['Build Prompts', 'Stats', 'Hide Interface']) await click(field(view, label))
  for (const label of ['Resolution', 'Shadows']) await click(byClass(field(view, label), 'right')[0])
  for (const label of ['Post-processing', 'Bloom', 'Ambient Occlusion']) await click(field(view, label))
  await slide(field(view, 'Music'), 0.25)
  await slide(field(view, 'SFX'), 0.75)
  await slide(field(view, 'Voice'), 1)
  await click(field(view, 'Lip Sync'))
  assert.deepEqual(took(world), [
    ['me.setName', 'Ann'],
    ['prefs.setUI', 1.5],
    ['prefs.setActions', false],
    ['prefs.setStats', true],
    ['ui.toggleVisible'],
    ['prefs.setDPR', 0.5],
    ['prefs.setShadows', 'high'],
    ['prefs.setPostprocessing', false],
    ['prefs.setBloom', false],
    ['prefs.setAO', false],
    ['prefs.setMusic', 0.5],
    ['prefs.setSFX', 1.5],
    ['prefs.setVoice', 2],
    ['prefs.setLipsync', true],
  ])
  await slide(field(view, 'Scale'), 0)
  assert.deepEqual(took(world), [['prefs.setUI', 0.5]], 'the least')
  // an empty name is not taken
  await type(inputs(field(view, 'Name'))[0], '')
  assert.deepEqual(took(world), [])
  await view.unmount()
})

test('prefs: the resolutions on offer go up to what the screen has', async t => {
  t.after(() => (window.devicePixelRatio = 1))
  for (const [ratio, last] of [
    [1, 1],
    [2, 2],
    [3, 3],
    [3.5, 3.5],
  ]) {
    window.devicePixelRatio = ratio
    const world = makeWorld()
    world.prefs.dpr = 0.5
    const view = await open(world, 'prefs')
    // one back from the first is the last
    await click(byClass(field(view, 'Resolution'), 'left')[0])
    assert.deepEqual(took(world), [['prefs.setDPR', last]])
    await view.unmount()
  }
})

test('prefs: the browser is asked for full screen and to leave it', async t => {
  const page = document.documentElement
  const calls = []
  Object.assign(page, noting(calls, 'page', ['requestFullscreen']))
  Object.assign(document, noting(calls, 'document', ['exitFullscreen']))
  t.after(() => {
    delete page.requestFullscreen
    delete document.exitFullscreen
    delete document.fullscreenElement
  })
  const view = await open(makeWorld(), 'prefs')
  await click(field(view, 'Fullscreen'))
  document.fullscreenElement = page
  await client.act(() => send(document, 'fullscreenchange'))
  await click(field(view, 'Fullscreen'))
  assert.deepEqual(calls, [['page.requestFullscreen'], ['document.exitFullscreen']])
  await view.unmount()
})

test('prefs: the pane follows the preferences, and the browser going to full screen', async t => {
  t.after(() => delete document.fullscreenElement)
  const world = makeWorld({ me: BUILDER })
  const view = await open(world, 'prefs')
  const values = {
    ui: 1.2,
    actions: false,
    dpr: 0.5,
    shadows: 'none',
    postprocessing: false,
    bloom: false,
    ao: false,
    music: 0.1,
    sfx: 0.2,
    voice: 0.3,
    lipsync: true,
  }
  for (const [key, value] of Object.entries(values)) await change(world.prefs, { [key]: value })
  document.fullscreenElement = document.body
  await client.act(() => send(document, 'fullscreenchange'))
  await change(world.prefs, { stats: true })
  assert.deepEqual(paneLines(view), [
    'Name [Me]',
    'Interface',
    'Scale 1.2',
    'Fullscreen Enabled',
    'Build Prompts Hidden',
    'Stats Visible',
    'Hide Interface Z',
    'Graphics',
    'Resolution (ChevronLeftIcon) 0.5x (ChevronRightIcon)',
    'Shadows (ChevronLeftIcon) None (ChevronRightIcon)',
    'Post-processing Off',
    'Bloom Off',
    'Ambient Occlusion Off',
    'Audio',
    'Music 0.1',
    'SFX 0.2',
    'Voice 0.3',
    'Lip Sync On',
  ])
  await view.unmount()
  assert.deepEqual(listening(world), [])
})

test('a control shows its hint under the pane while the pointer is on it', async () => {
  const view = await open(makeWorld(), 'prefs')
  await enter(field(view, 'Bloom'))
  assert.equal(paneLines(view).at(-1), 'Enable or disable the bloom effect')
  await leave(field(view, 'Bloom'))
  assert.equal(paneLines(view).at(-1), 'Lip Sync Off')
  await view.unmount()
})

// --- the world's settings ---

const WORLD_LINES = [
  'World',
  'Title [A world]',
  'Description [About it]',
  'Image view.png (x) [file]',
  'Default Avatar vrm [file]',
  'Voice Chat (ChevronLeftIcon) Spatial (ChevronRightIcon)',
  'Player Limit [8]',
  'Ambient Occlusion On',
]

test('world: a builder sees the settings; an admin, where the world has `hasAdminCode`, also who may build and bring avatars', async () => {
  for (const [who, lines] of [
    [{ me: BUILDER }, WORLD_LINES],
    [{ hasAdminCode: false }, WORLD_LINES],
    [{ me: ADMIN }, [...WORLD_LINES.toSpliced(5, 0, 'Custom Avatars Off'), 'Free Build Off']],
  ]) {
    const view = await open(makeWorld(who), 'world')
    assert.deepEqual(paneLines(view), lines)
    await view.unmount()
  }
})

test('world: each control sets its setting, for everyone', async () => {
  const world = makeWorld({ me: ADMIN })
  const view = await open(world, 'world')
  await type(inputs(field(view, 'Title'))[0], 'New')
  await type(inputs(field(view, 'Description'))[0], 'Newer')
  await click(byClass(field(view, 'Image'), 'fieldfile-x')[0].childNodes[0])
  await click(field(view, 'Custom Avatars'))
  await click(byClass(field(view, 'Voice Chat'), 'right')[0])
  await type(inputs(field(view, 'Player Limit'))[0], '12')
  await click(field(view, 'Ambient Occlusion'))
  await click(field(view, 'Free Build'))
  assert.deepEqual(took(world), [
    ['settings.set', 'title', 'New', true],
    ['settings.set', 'desc', 'Newer', true],
    ['settings.set', 'image', null, true],
    ['settings.set', 'customAvatars', true, true],
    ['settings.set', 'voice', 'global', true],
    ['settings.set', 'playerLimit', 12, true],
    ['settings.set', 'ao', false, true],
    ['settings.set', 'rank', BUILDER, true],
  ])
  for (const [label, key, type, name] of [
    ['Image', 'image', 'image', 'new.png'],
    ['Default Avatar', 'avatar', 'avatar', 'new.vrm'],
  ]) {
    const url = await choose(world, inputs(field(view, label))[0], name, 'settings.set')
    assert.deepEqual(took(world).at(-1), ['settings.set', key, { type, name, url }, true])
  }
  await view.unmount()
})

test('world: the pane follows the settings', async () => {
  const world = makeWorld({ me: ADMIN })
  const view = await open(world, 'world')
  const values = {
    title: 'Other',
    desc: 'Else',
    image: null,
    avatar: { type: 'avatar', name: 'cat.vrm', url: 'asset://cat.vrm' },
    customAvatars: true,
    voice: 'disabled',
    playerLimit: 0,
    ao: false,
    rank: BUILDER,
  }
  for (const [key, value] of Object.entries(values)) await change(world.settings, { [key]: value })
  assert.deepEqual(paneLines(view), [
    'World',
    'Title [Other]',
    'Description [Else]',
    'Image jpg,png,webp [file]',
    'Default Avatar cat.vrm (x) [file]',
    'Custom Avatars On',
    'Voice Chat (ChevronLeftIcon) Disabled (ChevronRightIcon)',
    'Player Limit [0]',
    'Ambient Occlusion Off',
    'Free Build On',
  ])
  await click(field(view, 'Free Build'))
  assert.deepEqual(took(world), [['settings.set', 'rank', VISITOR, true]])
  await view.unmount()
  assert.deepEqual(listening(world), [])
})

// --- the list of apps ---

test('apps: the list is searched and widened, and is found as it was left', async () => {
  const world = makeWorld({ me: BUILDER })
  addApp(world, { id: 'lamp', name: 'Lamp' }, [], { id: 'a' })
  addApp(world, { id: 'door', name: 'Door' }, [], { id: 'b' })
  const names = view => byClass(view.box, 'appslist-row').map(row => seen(row)[0])
  const search = view => inputs(view.box)[0]
  // is the button lit, are the columns there, and how wide is the pane
  const wide = view => {
    const rule = `.${byClass(view.box, 'sidebarpane')[0].classes[0]}{width:`
    const [sheet] = findAll(document, e => e.innerHTML?.startsWith(rule))
    return [
      byClass(view.box, 'apps-toggle')[0].classes.includes('active'),
      !byClass(view.box, 'appslist')[0].classes.includes('hideperf'),
      sheet.innerHTML.slice(rule.length).split(';')[0],
    ]
  }
  const pane = await open(world, 'apps')
  assert.deepEqual(seen(byClass(pane.box, 'apps-head')[0]), ['Apps', '(search)', '[]', '(rocket)'])
  assert.deepEqual(names(pane), ['Lamp', 'Door'])
  assert.deepEqual(wide(pane), [false, false, '20rem'])

  await client.act(() => {
    search(pane).value = 'doo'
    send(search(pane), 'input')
  })
  assert.deepEqual(names(pane), ['Door'])
  await click(byClass(pane.box, 'apps-toggle')[0])
  assert.deepEqual(wide(pane), [true, true, '40rem'])
  const [list] = byClass(pane.box, 'apps-content')
  list.scrollTop = 120
  await client.act(() => send(list, 'scroll'))
  await pane.unmount()
  assert.deepEqual(took(world), [['target.hide']])

  const again = await open(world, 'apps')
  assert.equal(search(again).value, 'doo')
  assert.deepEqual(names(again), ['Door'])
  assert.deepEqual(wide(again), [true, true, '40rem'])
  assert.equal(byClass(again.box, 'apps-content')[0].scrollTop, 120)

  // it follows the apps that come and go, and a click on one inspects it
  addApp(world, { id: 'doorbell', name: 'Doorbell' }, [], { id: 'c' })
  await client.act(() => world.entities.emit('added'))
  assert.deepEqual(names(again), ['Door', 'Doorbell'])
  world.entities.items.delete('b')
  await client.act(() => world.entities.emit('removed'))
  assert.deepEqual(names(again), ['Doorbell'])
  world.ui.state.app = null
  await click(byClass(again.box, 'appslist-rowitem')[0])
  assert.deepEqual(
    took(world).map(([name, app]) => [name, app.data.id]),
    [['ui.setApp', 'c']]
  )

  // one that is pointed at in the world is so until the pane closes
  await click(around(again.box, 'crosshair', 'appslist-action'))
  assert.deepEqual(
    took(world).map(([name, position]) => [name, position.toArray()]),
    [['target.show', [1, 2, 3]]]
  )
  await again.unmount()
  assert.deepEqual(took(world), [['target.hide']])
  assert.deepEqual(listening(world), [])
})

// --- adding an app ---

test('add: a click adds the app to the world, and selects it a moment later', async t => {
  const lamp = { id: 'lamp', name: 'Lamp', version: 7, image: { url: 'asset://lamp.png' }, props: { on: true } }
  const world = makeWorld({ me: BUILDER })
  world.collections = { get: id => id === 'default' && { blueprints: [lamp, { id: 'door', name: 'Door' }] } }
  world.builder = {
    control: { pointer: noting(world.calls, 'pointer', ['lock']) },
    ...noting(world.calls, 'builder', ['toggle', 'select', 'getSpawnTransform'], {
      getSpawnTransform: () => ({ position: [1, 2, 3], quaternion: [0, 0, 0, 1] }),
    }),
  }
  world.added = { id: 'the new app' }
  const view = await open(world, 'add')
  assert.deepEqual(paneLines(view), ['Add', 'Lamp', 'Door'])
  const [item, door] = byClass(view.box, 'add-item')
  assert.match(byClass(item, 'add-item-image')[0].style.backgroundImage, /^url\("https:\/\/world\.test\/lamp\.png"\)$/)
  assert.equal(byClass(door, 'add-item-image')[0].style.backgroundImage, 'none')

  t.mock.timers.enable({ apis: ['setTimeout'] })
  await click(item)
  const [added, ...rest] = took(world)
  const { id } = added[1]
  assert.deepEqual(added, ['blueprints.add', { ...lamp, id, version: 0 }, true])
  assert.match(id, /^[\w-]+$/)
  assert.notEqual(id, lamp.id)
  assert.deepEqual(rest, [['builder.getSpawnTransform', true], ['builder.toggle', true], ['pointer.lock']])
  t.mock.timers.tick(99)
  assert.deepEqual(took(world), [])
  t.mock.timers.tick(1)
  const [placed, selected] = took(world)
  assert.deepEqual(placed, [
    'entities.add',
    {
      id: placed[1].id,
      type: 'app',
      blueprint: id,
      position: [1, 2, 3],
      quaternion: [0, 0, 0, 1],
      scale: [1, 1, 1],
      mover: 'me',
      uploader: null,
      pinned: false,
      state: {},
    },
    true,
  ])
  assert.match(placed[1].id, /^[\w-]+$/)
  assert.notEqual(placed[1].id, id)
  assert.deepEqual(selected, ['builder.select', world.added])

  // an app or a blueprint that is refused
  world.added = null
  await click(item)
  t.mock.timers.tick(100)
  assert.equal(took(world).at(-1)[0], 'entities.add')
  world.blueprints.refuse = true
  await click(item)
  t.mock.timers.tick(100)
  assert.deepEqual(
    took(world).map(([name]) => name),
    ['blueprints.add']
  )
  await view.unmount()
})

// --- the players ---

test('players: everyone in the order they came, whatever order the world has them in', async () => {
  const at = enteredAt => ({ data: { enteredAt } })
  const world = makeWorld({
    others: [
      ['ann', ADMIN, at(300)],
      ['bob', BUILDER, at(1000)],
      ['cat', VISITOR, at(20)],
      // the same moment: as the world has them
      ['eve', VISITOR, at(300)],
    ],
  })
  world.entities.player.data.enteredAt = 400
  const view = await open(world, 'players')
  const names = () => byClass(view.box, 'players-name').map(name => lines(name)[0])
  assert.deepEqual(names(), ['Cat', 'Ann', 'Eve', 'Me', 'Bob'])
  // whoever comes later has their place too
  const dan = world.join('dan', VISITOR, at(350))
  await client.act(() => world.entities.emit('added', dan))
  assert.deepEqual(names(), ['Cat', 'Ann', 'Eve', 'Dan', 'Me', 'Bob'])
  await view.unmount()
})

test('players: everyone with the buttons the looker may use', async () => {
  const others = [
    ['ann', ADMIN],
    ['bob', BUILDER],
    ['cat', VISITOR, { speaking: true }],
  ]
  for (const [who, shown] of [
    [{ me: VISITOR }, ['Me', 'Ann', 'Bob (MicOffIcon)', 'Cat (volume2)']],
    [{ me: BUILDER }, ['Me', 'Ann', 'Bob (MicOffIcon)', 'Cat (volume2) (circle-arrow-right) (MicIcon) (user-x)']],
    [
      { me: ADMIN },
      [
        'Me',
        'Ann',
        'Bob (MicOffIcon) (hammer) (circle-arrow-right) (MicOffIcon) (user-x)',
        'Cat (volume2) (hammer) .dim (circle-arrow-right) (MicIcon) (user-x)',
      ],
    ],
    // everyone may build: there is no right to give
    [
      { me: ADMIN, freeBuild: true },
      [
        'Me',
        'Ann',
        'Bob (MicOffIcon) (circle-arrow-right) (MicOffIcon) (user-x)',
        'Cat (volume2) (circle-arrow-right) (MicIcon) (user-x)',
      ],
    ],
  ]) {
    const world = makeWorld({ ...who, others })
    world.livekit.muted.add('bob')
    const view = await open(world, 'players')
    assert.deepEqual(paneLines(view), ['Players', ...shown])
    await view.unmount()
  }
})

test('players: each button says what a click does, which is what it does', async () => {
  const at = (x, turn) => {
    const base = new client.THREE.Object3D()
    base.position.set(x, 0, 5)
    base.rotation.set(0, turn, 0)
    return { base }
  }
  const world = makeWorld({
    me: ADMIN,
    others: [
      ['cat', VISITOR, at(10, Math.PI)],
      ['bob', BUILDER, at(20, 0)],
    ],
  })
  world.livekit.muted.add('bob')
  const view = await open(world, 'players')
  const told = []
  for (const item of byClass(view.box, 'players-item').slice(1)) {
    for (const button of byClass(item, 'players-btn')) {
      await enter(button)
      const hint = paneLines(view).at(-1)
      await leave(button)
      assert.equal(byClass(view.box, 'hint').length, 0)
      assert.deepEqual(took(world), [])
      await click(button)
      const [call, ...none] = took(world)
      assert.deepEqual(none, [])
      if (call[0] === 'me.teleport') {
        const { position, rotationY } = call[1]
        call.splice(
          1,
          1,
          position.toArray().map(n => Math.round(n * 1e6) / 1e6 + 0),
          rotationY
        )
      }
      told.push([hint, ...call])
    }
  }
  assert.deepEqual(told, [
    [
      'Player is not a builder. Click to allow building.',
      'network.send',
      'modifyRank',
      { playerId: 'cat', rank: BUILDER },
    ],
    // behind them: cat looks along +z here, bob along -z
    ['Teleport to player.', 'me.teleport', [10, 0, 4.4], Math.PI],
    ['Player is not muted. Click to mute.', 'network.send', 'mute', { playerId: 'cat', muted: true }],
    ['Kick this player.', 'network.send', 'kick', 'cat'],
    ['Player is a builder. Click to revoke.', 'network.send', 'modifyRank', { playerId: 'bob', rank: VISITOR }],
    ['Teleport to player.', 'me.teleport', [20, 0, 5.6], 0],
    ['Player is muted. Click to unmute.', 'network.send', 'mute', { playerId: 'bob', muted: false }],
    ['Kick this player.', 'network.send', 'kick', 'bob'],
  ])
  await view.unmount()
})

test('players: the list follows who comes, goes, speaks, is muted, renamed or given a rank', async () => {
  const world = makeWorld({ me: ADMIN })
  // who comes after the list is drawn and before it listens is not missed
  world.entities.once('newListener', () => world.join('ann', ADMIN))
  const view = await open(world, 'players')
  assert.deepEqual(paneLines(view), ['Players', 'Me', 'Ann'])
  world.entities.players.delete('ann')
  const after = async (source, event) => {
    await client.act(() => source.emit(event, { playerId: 'cat' }))
    return paneLines(view)[2]
  }
  const cat = world.join('cat', VISITOR)
  assert.match(await after(world.entities, 'added'), /^Cat \(hammer\) \.dim /)
  cat.speaking = true
  assert.match(await after(world.livekit, 'speaking'), /^Cat \(volume2\) /)
  cat.speaking = false
  world.livekit.muted.add('cat')
  assert.match(await after(world.livekit, 'muted'), /^Cat \(MicOffIcon\) \(hammer\) /)
  world.livekit.muted.clear()
  cat.data.name = 'Kit'
  assert.match(await after(world, 'name'), /^Kit \(hammer\) \.dim /)
  cat.data.rank = BUILDER
  assert.match(await after(world, 'rank'), /^Kit \(hammer\) \(circle/)
  world.entities.players.delete('cat')
  assert.equal(await after(world.entities, 'removed'), undefined)
  await view.unmount()
  assert.deepEqual(listening(world), [])
})

test('players: Tip is there for who takes tips from a verified wallet, and opens one form at a time', async () => {
  const takes = { data: { evmTips: true } }
  const world = makeWorld({
    others: [
      ['ann', VISITOR, takes],
      ['bob', VISITOR],
      ['cat', VISITOR, takes],
    ],
  })
  world.entities.player.data.evmTips = true
  let verified = false
  const tokens = [{ symbol: 'TKN', min: '1', max: '10' }]
  world.evm = {
    isVerified: () => verified,
    getTipTokens: () => tokens,
    getConfig: () => ({ chainIds: [1] }),
    getTipsConfirmed: () => null,
  }
  const view = await open(world, 'players')
  const tips = () => byClass(view.box, 'players-tip')
  // whom the open form is for
  const forms = () => byClass(view.box, 'tip-title').map(title => title.textContent)
  const told = event => client.act(() => world.emit(event))
  assert.equal(tips().length, 0, 'not verified')
  const [token] = tokens.splice(0)
  verified = true
  await told('evm:state')
  assert.equal(tips().length, 0, 'no token')
  tokens.push(token)
  await told('evm:state')
  assert.deepEqual(
    tips().map(tip => tip.attributes['aria-label']),
    ['Tip Ann', 'Tip Cat']
  )

  await enter(tips()[0])
  assert.equal(paneLines(view).at(-1), 'Send this player a tip from your wallet.')
  await leave(tips()[0])
  assert.equal(byClass(view.box, 'hint').length, 0)
  assert.equal(paneLines(view).at(-1), 'Cat (hand-coins)')
  const opened = () => tips().map(tip => tip.attributes['aria-expanded'])
  assert.deepEqual(opened(), ['false', 'false'])
  let blurred = 0
  for (const tip of tips()) tip.blur = () => blurred++
  // with the pointer (detail 1) the button lets go of the keyboard, with a key (detail 0) it keeps it
  await click(tips()[0], { detail: 1 })
  assert.deepEqual([opened(), forms(), blurred], [['true', 'false'], ['Tip Ann'], 1])
  await click(tips()[1], { detail: 0 })
  assert.deepEqual([opened(), forms(), blurred], [['false', 'true'], ['Tip Cat'], 1])
  await click(tips()[1], { detail: 0 })
  assert.deepEqual([opened(), forms()], [['false', 'false'], []])
  for (const type of ['keydown', 'keyup']) {
    const event = await client.act(() => send(tips()[0], type))
    assert.equal(event.cancelBubble, true, `${type} is not the world's`)
  }

  // a form that is open stays when its player stops taking tips
  await click(tips()[0], { detail: 0 })
  world.entities.players.get('ann').data.evmTips = false
  await told('evmTips')
  assert.deepEqual([tips().length, forms()], [1, ['Tip Ann']])

  // and it stays the same form when the list around it changes
  await click(tips()[0], { detail: 0 })
  assert.deepEqual(forms(), ['Tip Cat'])
  const [form] = byClass(view.box, 'tip-form')
  world.entities.players.delete('ann')
  await client.act(() => world.entities.emit('removed'))
  assert.ok(form && byClass(view.box, 'tip-form')[0] === form)
  await view.unmount()
})
