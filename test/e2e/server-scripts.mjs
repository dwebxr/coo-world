// DISABLE_SERVER_SCRIPTS against the real server, over real sockets and without a browser: what an operator does in
// docs/operations/recovery.md, on one throwaway world that is started three times.
//
// usage: node test/e2e/server-scripts.mjs [--port=3141]     (after `npm run build`)
//
// 1. As usual: an admin installs four apps whose script writes a line to the server's log. Each writes it.
// 2. With DISABLE_SERVER_SCRIPTS=true and the clean-up on: the start says so, a visitor joins and sees the apps, and
//    an admin (by the code) disables one app, deletes one and changes another's props. None writes a line. That is
//    read once the process has ended, on its whole log: builds are not waited for one by one.
// 3. As usual again: the disabled app is there, disabled and silent, the deleted one is gone, the others run, the
//    changed one with its new props. Enabled again, the disabled one runs too.
// And a value that is neither true nor false stops the start-up.
//
// What it does not ask: the panes of the page an admin does this with, and `?safemode` (test/serverScripts.test.js).
import fs from 'node:fs'
import path from 'node:path'

import { APPS_DIR, arg, createResults, ensureOut, eq, ok, waitUntil } from './lib/common.mjs'
import { failedStart, installAsset, newWorldDir, startServer } from './lib/server.mjs'
import { WireClient } from './lib/ws.mjs'

const PORT = Number(arg('port', 3141))
const OUT = ensureOut()
const { step, finish } = createResults('server-scripts')

const appOf = (snapshot, id) => snapshot.entities.find(entity => entity.id === id)
const blueprintOf = (snapshot, id) => snapshot.blueprints.find(blueprint => blueprint.id === `${id}-bp`)
const marks = server => server.lines(/E2E_SERVER_MARK /).map(line => /E2E_SERVER_MARK (\S+)/.exec(line)[1])
const ran = (server, mark) =>
  waitUntil(() => marks(server).includes(mark), { interval: 50, message: `the server's line of ${mark}` })

const worldDir = newWorldDir()
let server
const start = async (n, env = {}) => {
  server = await startServer({
    port: PORT,
    worldDir,
    env,
    logPath: path.join(OUT, `server-scripts-${n}.log`),
  })
  return server
}
// a clean stop, which is when this harness's servers save (SAVE_INTERVAL=0)
const stop = async () => {
  await server.stop()
  eq(server.exited, 0, 'the exit code')
  ok(server.out.includes('[network] final save complete'), 'the final save')
}
// what one connection sent has been through its handlers once a ping sent after it is answered
const settled = async client => {
  const token = `settled-${client.mark()}`
  client.send('ping', token)
  await client.waitFor(m => m.method === 'onPong' && m.data === token)
}
const join = label => new WireClient(PORT, label).connect()
const joinAsAdmin = async () => {
  const admin = await join('admin')
  await admin.becomeAdmin()
  return admin
}

try {
  await step('as usual: the script of each app runs on the server', async () => {
    await start(1)
    eq(server.count('DISABLE_SERVER_SCRIPTS'), 0, 'nothing is said about the setting')
    const script = installAsset(server, path.join(APPS_DIR, 'server-mark.js'))
    const admin = await joinAsAdmin()
    for (const id of ['stays', 'disabled', 'deleted', 'changed']) {
      admin.installApp({ id, script, props: { mark: id } })
      await ran(server, id)
    }
    admin.close()
    await stop()
  })

  await step('scripts off: the world starts, says so, and lets a visitor in', async () => {
    await start(2, { DISABLE_SERVER_SCRIPTS: 'true', CLEAN: 'true' })
    eq(server.count('[scripts] DISABLE_SERVER_SCRIPTS is on: '), 1, 'the line at start-up')
    ok(server.out.includes('[clean] complete'), 'the clean-up ran')
    const visitor = await join('visitor')
    for (const id of ['stays', 'disabled', 'deleted', 'changed']) {
      ok(appOf(visitor.snapshot, id), `${id} is in the world`)
      ok(blueprintOf(visitor.snapshot, id).script, `${id} has its script`)
    }
    visitor.close()
  })

  await step('scripts off: an admin disables, deletes and changes apps', async () => {
    const admin = await joinAsAdmin()
    admin.send('blueprintModified', { id: 'disabled-bp', version: 1, disabled: true })
    admin.send('entityRemoved', 'deleted')
    admin.send('blueprintModified', { id: 'changed-bp', version: 1, props: { mark: 'changed-again' } })
    await settled(admin)
    const { snapshot } = await join('witness')
    eq(blueprintOf(snapshot, 'disabled').disabled, true, 'disabled')
    eq(appOf(snapshot, 'deleted'), undefined, 'deleted')
    eq(blueprintOf(snapshot, 'changed').props.mark, 'changed-again', 'changed')
  })

  await step('scripts off: no app script ran on the server, from its start to its end', async () => {
    await stop()
    eq(marks(server).join(), '', 'lines of the scripts')
  })

  await step('as usual again: what the admin did holds, and the other scripts run', async () => {
    await start(3, { CLEAN: 'true' })
    ok(server.out.includes('[clean] complete'), 'the clean-up ran')
    await ran(server, 'stays')
    await ran(server, 'changed-again')
    const admin = await joinAsAdmin()
    eq(blueprintOf(admin.snapshot, 'disabled').disabled, true, 'still disabled')
    eq(appOf(admin.snapshot, 'deleted'), undefined, 'still deleted')
    eq(marks(server).sort().join(), 'changed-again,stays', 'the scripts that ran')
    admin.send('blueprintModified', { id: 'disabled-bp', version: 2, disabled: false })
    await ran(server, 'disabled')
    await stop()
    eq(marks(server).sort().join(), 'changed-again,disabled,stays', 'the scripts that ran, to the end')
  })

  await step('a value that is neither true nor false stops the start-up', async () => {
    const { code, out } = await failedStart({ port: PORT, env: { DISABLE_SERVER_SCRIPTS: 'yes' } })
    eq(code, 1, 'the exit code')
    ok(out.includes('[envs] DISABLE_SERVER_SCRIPTS must be true or false'), 'the reason')
  })
} finally {
  await server?.stop().catch(err => console.error(err.message))
  fs.rmSync(worldDir, { recursive: true, force: true })
}

process.exit(finish() ? 1 : 0)
