// DISABLE_SERVER_SCRIPTS against the real server, over real sockets and without a browser: what an operator does in
// docs/operations/recovery.md, on one throwaway world that is started three times.
//
// usage: node test/e2e/server-scripts.mjs [--port=3141]     (after `npm run build`)
//
// 1. As usual: an admin installs four apps, each with a script of its own that writes its line to the server's log.
//    Each writes it.
// 2. With DISABLE_SERVER_SCRIPTS=true and the clean-up on: the start says so, a visitor joins and sees the apps, and
//    an admin (by the code) disables one app, deletes one and gives another a mended script. None writes a line. That
//    is read once the process has ended, on its whole log: builds are not waited for one by one.
// 3. As usual again, the clean-up still on: the disabled app is there, disabled and silent, the deleted one is gone,
//    the others run, the mended one with its new script. Enabled again, the disabled one runs too: the clean-up left
//    its script's file.
// And a value that is neither true nor false stops the start-up.
//
// The scripts are named by the hash of their bytes, as uploaded ones are: the clean-up leaves the files of the built-in
// world, which are not named so, alone.
//
// What it does not ask: the upload of a script, the panes of the page an admin does this with, and `?safemode`
// (test/serverScripts.test.js).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { arg, createResults, ensureOut, eq, ok, waitUntil } from './lib/common.mjs'
import { failedStart, newWorldDir, startServer, worldAssetsDir } from './lib/server.mjs'
import { WireClient } from './lib/ws.mjs'

const PORT = Number(arg('port', 3141))
const OUT = ensureOut()
const APPS = ['stays', 'disabled', 'deleted', 'broken']
const { step, finish } = createResults('server-scripts')

// a step the ones after it build on: they are not tried when it failed
const must = async (name, fn) => {
  if (!(await step(name, fn))) throw new Error('the steps after it were not run')
}

const appOf = (snapshot, id) => snapshot.entities.find(entity => entity.id === id)
const blueprintOf = (snapshot, id) => snapshot.blueprints.find(blueprint => blueprint.id === `${id}-bp`)
const marks = server => server.lines(/E2E_SERVER_MARK /).map(line => /E2E_SERVER_MARK (\S+)/.exec(line)[1])
const ran = (server, mark) =>
  waitUntil(() => marks(server).includes(mark), { interval: 50, message: `the server's line of ${mark}` })

const worldDir = newWorldDir()
let server
const start = async (n, env = {}) => {
  server = await startServer({ port: PORT, worldDir, env, logPath: path.join(OUT, `server-scripts-${n}.log`) })
}
// a clean stop, which is when this harness's servers save (SAVE_INTERVAL=0)
const stop = async () => {
  await server.stop()
  eq(server.exited, 0, 'the exit code')
  ok(server.out.includes('[network] final save complete'), 'the final save')
}
// puts a script that writes `mark` in the world's store -> its url
const storeScript = mark => {
  const code = `if (world.isServer) console.log('E2E_SERVER_MARK ${mark}')\n`
  const name = `${createHash('sha256').update(code).digest('hex')}.js`
  fs.writeFileSync(path.join(worldAssetsDir(server), name), code)
  return `asset://${name}`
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
  await must('as usual: the script of each app runs on the server', async () => {
    await start(1)
    eq(server.count('DISABLE_SERVER_SCRIPTS'), 0, 'nothing is said about the setting')
    const admin = await joinAsAdmin()
    for (const id of APPS) {
      admin.installApp({ id, script: storeScript(id) })
      await ran(server, id)
    }
    admin.close()
    await stop()
  })

  await must('scripts off: the world starts, says so, and lets a visitor in', async () => {
    await start(2, { DISABLE_SERVER_SCRIPTS: 'true', CLEAN: 'true' })
    eq(server.count('[scripts] DISABLE_SERVER_SCRIPTS is on: '), 1, 'the line at start-up')
    ok(server.out.includes('[clean] complete'), 'the clean-up ran')
    const visitor = await join('visitor')
    for (const id of APPS) {
      ok(appOf(visitor.snapshot, id), `${id} is in the world`)
      ok(blueprintOf(visitor.snapshot, id).script, `${id} has its script`)
    }
    visitor.close()
  })

  await must('scripts off: an admin disables an app, deletes one and mends one', async () => {
    const admin = await joinAsAdmin()
    const mended = storeScript('mended')
    admin.send('blueprintModified', { id: 'disabled-bp', version: 1, disabled: true })
    admin.send('entityRemoved', 'deleted')
    admin.send('blueprintModified', { id: 'broken-bp', version: 1, script: mended })
    await settled(admin)
    const witness = await join('witness')
    eq(blueprintOf(witness.snapshot, 'disabled').disabled, true, 'disabled')
    eq(appOf(witness.snapshot, 'deleted'), undefined, 'deleted')
    eq(blueprintOf(witness.snapshot, 'broken').script, mended, 'mended')
    witness.close()
    admin.close()
  })

  await must('scripts off: no app script ran on the server, from its start to its end', async () => {
    await stop()
    eq(marks(server).join(), '', 'lines of the scripts')
  })

  await must('as usual again: what the admin did holds, and the other scripts run', async () => {
    await start(3, { CLEAN: 'true' })
    ok(server.out.includes('[clean] complete'), 'the clean-up ran')
    await ran(server, 'stays')
    await ran(server, 'mended')
    const admin = await joinAsAdmin()
    eq(blueprintOf(admin.snapshot, 'disabled').disabled, true, 'still disabled')
    eq(appOf(admin.snapshot, 'deleted'), undefined, 'still deleted')
    eq(marks(server).sort().join(), 'mended,stays', 'the scripts that ran')
    admin.send('blueprintModified', { id: 'disabled-bp', version: 2, disabled: false })
    await ran(server, 'disabled')
    admin.close()
    await stop()
    eq(marks(server).sort().join(), 'disabled,mended,stays', 'the scripts that ran, to the end')
  })

  await step('a value that is neither true nor false stops the start-up', async () => {
    const { code, out } = await failedStart({ port: PORT, env: { DISABLE_SERVER_SCRIPTS: 'yes' } })
    eq(code, 1, 'the exit code')
    ok(out.includes('[envs] DISABLE_SERVER_SCRIPTS must be true or false'), 'the reason')
  })
} catch (err) {
  console.error(`[server-scripts] ${err.message}`)
} finally {
  await server?.stop().catch(err => console.error(err.message))
  fs.rmSync(worldDir, { recursive: true, force: true })
}

process.exit(finish() ? 1 : 0)
