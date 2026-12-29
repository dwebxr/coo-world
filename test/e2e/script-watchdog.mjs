// The script watchdog (src/server/scriptWatchdog.js) against the real server, without a browser: app scripts that
// keep the server from running, on one throwaway world that is started again after each.
//
// usage: node test/e2e/script-watchdog.mjs [--port=3151]     (after `npm run build`; about two minutes)
//
// 1. An admin installs six apps, each with a script that goes round without end when it is told to: in an update, in a
//    timer, in a chat listener, after an await, while it calls another app's script, and in its first run, as the
//    world loads; and one that never does. The world saves.
// 2. Six times: one is told to, the server ends by itself with code 1 and the script is on the list in the world's
//    folder. Started again, every script runs but those on the list, and the log names their apps. What was changed
//    just before the end, and not saved yet, is there.
// 3. A script on the list that is replaced runs again. A script that is busy for less than the limit is left alone.
// 4. The server hangs with no app's script in it: it ends too, and it is counted. After the third in a day
//    a start runs no app script; a clean stop later, the next one tries again.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { arg, createResults, ensureOut, eq, ok, waitUntil } from './lib/common.mjs'
import { newWorldDir, startServer, worldAssetsDir } from './lib/server.mjs'
import { WireClient } from './lib/ws.mjs'

const PORT = Number(arg('port', 3151))
const OUT = ensureOut()
const LIMIT_S = 5
const { step, finish } = createResults('script-watchdog')

const must = async (name, fn) => {
  if (!(await step(name, fn))) throw new Error('the steps after it were not run')
}

// what each script does when it hears `loop <its name>` in the chat; all of them say that they ran
const told = (name, then) =>
  `world.on('chat', msg => { if (world.isServer && msg.body === 'loop ${name}') { ${then} } })`
const SCRIPTS = {
  update: `let on = false\n${told('update', 'on = true')}\napp.on('update', () => { while (on) {} })`,
  timer: told('timer', 'setTimeout(() => { while (true) {} }, 20)'),
  event: told('event', "world.set('e2e', 'event'); while (true) {}"),
  await: told('await', ';(async () => { await null; await null; while (true) {} })()'),
  // each call to the other app's listener returns: it is not that one that is stopped
  caller: told('caller', "while (true) world.emit('e2e-tick', {})"),
  first: 'if (world.isServer) while (props.loop) {}',
  // no loop without end: busy for 3 s
  quiet: `const busy = ms => { const until = Date.now() + ms; while (Date.now() < until) {} }
world.on('e2e-tick', () => busy(8))
${told('quiet', "busy(3000); console.log('E2E_BUSY_DONE')")}`,
}
const LOOPS = Object.keys(SCRIPTS).filter(name => name !== 'quiet')
const source = (name, code) => `if (world.isServer) console.log('E2E_RAN ${name}')\n${code}\n`

const worldDir = newWorldDir()
let server
let starts = 0
const start = async (env = {}, options = {}) => {
  server = await startServer({
    port: PORT,
    worldDir,
    env: { SCRIPT_WATCHDOG_S: String(LIMIT_S), SAVE_INTERVAL: '600', ...env },
    logPath: path.join(OUT, `script-watchdog-${++starts}.log`),
    ...options,
  })
}
const ran = () => [...new Set(server.lines(/E2E_RAN /).map(line => /E2E_RAN (\S+)/.exec(line)[1]))].sort().join()
const listed = () => {
  const file = path.join(worldDir, 'script-stops.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).stopped : []
}
const storeScript = (name, code) => {
  const text = source(name, code)
  const file = `${createHash('sha256').update(text).digest('hex')}.js`
  fs.writeFileSync(path.join(worldAssetsDir(server), file), text)
  return `asset://${file}`
}
const joinAsAdmin = async () => {
  const admin = await new WireClient(PORT, 'admin').connect()
  await admin.becomeAdmin()
  return admin
}
const say = (client, body) => client.send('chatAdded', { body })
const ended = async seconds => {
  await waitUntil(() => server.exited !== null, { timeout: seconds * 1000, message: 'the server to end by itself' })
  // its output has ended too once stop() returns
  await server.stop()
}

const urls = {}
try {
  await must('seven apps run on the server, and the world is saved', async () => {
    await start()
    const admin = await joinAsAdmin()
    for (const [name, code] of Object.entries(SCRIPTS)) {
      urls[name] = storeScript(name, code)
      admin.installApp({ id: name, script: urls[name], props: { loop: false } })
    }
    await waitUntil(() => ran() === Object.keys(SCRIPTS).sort().join(), { message: 'each script to run' })
    eq(listed().length, 0, 'scripts on the list')
    admin.close()
    await server.stop()
    eq(server.exited, 0, 'a clean stop')
    await start()
    await waitUntil(() => ran() === Object.keys(SCRIPTS).sort().join(), { message: 'each script to run again' })
  })

  for (const [i, name] of LOOPS.entries()) {
    await must(`${name}: the server ends, and the next start runs every other script`, async () => {
      if (name === 'first') {
        // its app is told while no script runs, and the start after that loads the world
        await server.stop()
        await start({ DISABLE_SERVER_SCRIPTS: 'true', SAVE_INTERVAL: '1' })
        const admin = await joinAsAdmin()
        admin.send('blueprintModified', { id: 'first-bp', version: 1, props: { loop: true } })
        await waitUntil(() => server.count('world saved') > 0, { message: 'a save' })
        await server.stop()
        // (it may end before it listens, or after)
        const failed = await start().then(
          () => ended(LIMIT_S + 20).then(() => server.exited),
          err => Number(/^server exited early \((\d+)\)/.exec(err.message)?.[1])
        )
        eq(failed, 1, 'the exit code')
      } else {
        const admin = await joinAsAdmin()
        admin.installApp({ id: `late-${name}`, script: null })
        if (i > 0) admin.send('entityRemoved', `late-${LOOPS[i - 1]}`)
        say(admin, `loop ${name}`)
        await ended(LIMIT_S + 20)
        eq(server.exited, 1, 'the exit code')
        eq(server.count('world saved'), 0, 'saves before the end')
      }
      const list = listed()
      eq(list.length, i + 1, 'scripts on the list')
      eq(list[i].script, urls[name], 'the script on the list')
      await start(name === 'first' ? { SAVE_INTERVAL: '1' } : {})
      const others = Object.keys(SCRIPTS).filter(other => !LOOPS.slice(0, i + 1).includes(other))
      await waitUntil(() => ran() === others.sort().join(), { message: `the scripts of ${others}, not ${ran()}` })
      for (const stopped of LOOPS.slice(0, i + 1)) {
        await waitUntil(() => server.lines(new RegExp(`\\[scripts\\] not run on the server: .*"${stopped}"`)).length, {
          message: `the line about ${stopped}`,
        })
      }
      if (name !== 'first') {
        const { entities, blueprints } = (await joinAsAdmin()).snapshot
        const late = list => list.map(item => item.id).filter(id => id.startsWith('late-'))
        eq(late(entities).join(), `late-${name}`, 'the app added just before the end, without the one removed')
        eq(late(blueprints).length, i + 1, 'the blueprints added just before each end')
      }
      if (name === 'event') {
        const stored = JSON.parse(fs.readFileSync(path.join(worldDir, 'storage.json'), 'utf8'))
        eq(stored.e2e, 'event', 'what the script stored just before the end')
      }
    })
  }

  await must('a script that takes the place of a stopped one runs; one busy for 3 s is left alone', async () => {
    const admin = await joinAsAdmin()
    const mended = storeScript('mended', '')
    admin.send('blueprintModified', { id: 'update-bp', version: 1, script: mended })
    await waitUntil(() => ran() === 'mended,quiet', { message: 'the new script to run' })
    const token = `busy-${admin.mark()}`
    say(admin, 'loop quiet')
    admin.send('ping', token)
    await admin.waitFor(m => m.method === 'onPong' && m.data === token)
    await waitUntil(() => server.count('E2E_BUSY_DONE') === 1, { message: 'it to be busy to its end' })
    await waitUntil(() => server.count('world saved') > 0, { message: 'a save' })
    eq(server.exited, null, 'the server goes on')
    eq(listed().length, LOOPS.length, 'scripts on the list')
  })

  await must('a server that hangs with no script to name ends too, and it is counted', async () => {
    await server.stop()
    // (two of the three it takes, as two ends like this one leave them)
    const unidentified = [20, 10].map(hours => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString())
    fs.writeFileSync(path.join(worldDir, 'script-watchdog.json'), JSON.stringify({ version: 1, unidentified }))
    await start({}, { preload: fileURLToPath(new URL('./lib/hang-on-signal.js', import.meta.url)) })
    server.child.kill('SIGUSR2')
    await ended(LIMIT_S * 4 + 20)
    eq(server.exited, 1, 'the exit code')
    eq(listed().length, LOOPS.length, 'scripts on the list')
    ok(server.out.includes('no app script could be named'), 'the reason in the log')
    ok(server.out.includes('3 such ends within a day'), 'how many there were')
  })

  await must('after the third, a start runs no app script; after a clean stop the next one does', async () => {
    await start()
    ok(server.out.includes('[scripts] this start runs no app script on the server'), 'the line at start-up')
    const admin = await joinAsAdmin()
    ok(
      admin.snapshot.entities.some(entity => entity.id === 'quiet'),
      'the apps are there'
    )
    await server.stop()
    eq(server.exited, 0, 'a clean stop')
    eq(ran(), '', 'the scripts that ran')
    await start()
    await waitUntil(() => ran() === 'mended,quiet', { message: 'the scripts to run again' })
    await server.stop()
    eq(server.exited, 0, 'a clean stop')
  })
} catch (err) {
  console.error(`[script-watchdog] ${err.message}`)
} finally {
  await server?.stop().catch(err => console.error(err.message))
  fs.rmSync(worldDir, { recursive: true, force: true })
}

process.exit(finish() ? 1 : 0)
