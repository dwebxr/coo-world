// The sidebar on a phone or a tablet, as in sidebarPanes.test.js. In a file of its own: whether the page is on one is
// asked once, as the client loads.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'

import { byClass, click, lines, loadSidebar, makeWorld, open, paneLines } from './lib/sidebarPage.mjs'

before(() => loadSidebar({ touch: true }))

test('on a touch screen the sidebar has a chat button, and the preferences do not offer to hide the interface', async () => {
  const world = makeWorld()
  const view = await open(world, 'prefs')
  assert.deepEqual(lines(view.box).slice(0, 3), ['(MenuIcon) .active', '(users)', '(message-square-text)'])
  assert.ok(!paneLines(view).some(line => line.startsWith('Hide Interface')))
  let toggled = 0
  world.on('sidebar-chat-toggle', () => toggled++)
  await click(byClass(view.box, 'sidebar-btn')[2])
  assert.equal(toggled, 1)
  await view.unmount()
})
