// Panes of the sidebar, rendered to a string through the real Sidebar (src/client/components/Sidebar.js) with that pane
// open. No effect runs and nothing is drawn again: what a handler does is seen in the hint it gives and in what it
// sends.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { bundleClient } from './lib/renderHarness.mjs'

let ui
before(async () => {
  ui = await bundleClient(`
    export { Sidebar } from './src/client/components/Sidebar'
    export { HintContext } from './src/client/components/Hint'
    export { HammerIcon } from 'lucide-react'
    export * from './src/core/extras/playerRanks'
    export { Ranks } from './src/core/extras/ranks'
  `)
})

// a world with these players; the first is the one who looks
function makeWorld(players) {
  const world = Object.assign(new EventEmitter(), {
    settings: Object.assign(new EventEmitter(), { rank: ui.Ranks.VISITOR, effectiveRank: ui.Ranks.VISITOR }),
    livekit: Object.assign(new EventEmitter(), { status: { available: false }, isMuted: () => false }),
    xr: { supportsVR: false },
    entities: Object.assign(new EventEmitter(), { players: new Map() }),
    sent: [],
  })
  world.network = { send: (name, data) => world.sent.push([name, data]) }
  for (const [index, { id, rank }] of players.entries()) {
    const player = {
      world,
      data: { id, name: id, rank },
      enteredAt: index,
      isRemote: index > 0,
      isAdmin: () => ui.isAdmin(player),
      isBuilder: () => ui.isBuilder(player),
      isMuted: () => ui.isMuted(player),
      outranks: other => ui.outranks(player, other),
    }
    world.entities.players.set(id, player)
    world.entities.player ??= player
  }
  return world
}

// renders the sidebar with this pane open -> its `html`, the `elements` made for it ({ type, props }), and the last
// `hint` a handler gave (null: none)
function openPane(world, pane) {
  const opened = { elements: [], hint: null }
  const context = { hint: null, setHint: hint => (opened.hint = hint) }
  ui.watch.element = (type, props) => {
    if (type === ui.HintContext.Provider) return { ...props, value: context }
    opened.elements.push({ type, props })
  }
  try {
    opened.html = ui.renderToString(ui.createElement(ui.Sidebar, { world, ui: { active: true, pane } }))
  } finally {
    ui.watch.element = null
  }
  return opened
}

test('players: the hint of the hammer says whether the player is a builder and what a click does', () => {
  const world = makeWorld([
    { id: 'me', rank: ui.Ranks.ADMIN },
    { id: 'visitor', rank: ui.Ranks.VISITOR },
    { id: 'builder', rank: ui.Ranks.BUILDER },
  ])
  const pane = openPane(world, 'players')
  const hammers = pane.elements.filter(({ props }) => props.children?.type === ui.HammerIcon)
  // both are on the page, not only made
  assert.equal(pane.html.split('lucide-hammer').length - 1, 2)
  const told = hammers.map(({ props }) => {
    props.onPointerEnter()
    const hint = pane.hint
    props.onPointerLeave()
    assert.equal(pane.hint, null)
    assert.deepEqual(world.sent, [])
    props.onClick()
    return [hint, ...world.sent.splice(0)]
  })
  assert.deepEqual(told, [
    [
      'Player is not a builder. Click to allow building.',
      ['modifyRank', { playerId: 'visitor', rank: ui.Ranks.BUILDER }],
    ],
    ['Player is a builder. Click to revoke.', ['modifyRank', { playerId: 'builder', rank: ui.Ranks.VISITOR }]],
  ])
})
