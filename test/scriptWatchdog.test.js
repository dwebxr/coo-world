// The script watchdog (src/server/scriptWatchdog.js): the setting, what it makes of what it sees, its files, what a
// start does with them, and its Worker on a main thread that really is stuck, in a process of its own. The same on a
// real server is test/e2e/script-watchdog.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import inspector from 'node:inspector'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHARED, STATE, createHangWatch } from '../src/server/scriptHang.js'
import { COUNT_FILE, STOPS_FILE, addEnd, addStop, readEnds, readStops, writeEnds } from '../src/server/scriptStops.js'
import { createScriptWatchdog, readScriptWatchdogEnv } from '../src/server/scriptWatchdog.js'
import { serverScriptsNote } from '../src/server/serverScripts.js'

const world = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)

test('SCRIPT_WATCHDOG_S: 30 unless set, 0 for off, else 5 to 600 whole seconds; anything else throws', () => {
  for (const [value, seconds] of [
    [undefined, 30],
    ['', 30],
    ['0', 0],
    ['5', 5],
    ['600', 600],
  ]) {
    assert.deepEqual(readScriptWatchdogEnv({ SCRIPT_WATCHDOG_S: value }), { seconds }, String(value))
  }
  for (const value of ['4', '601', '-1', '30s', '7.5', ' ', 'off', '1e2']) {
    assert.throws(
      () => readScriptWatchdogEnv({ SCRIPT_WATCHDOG_S: value }),
      /^Error: \[envs\] SCRIPT_WATCHDOG_S must be 0 or a whole number from 5 to 600$/,
      value
    )
  }
})

test('stuck: no beat for the limit; a beat in between starts anew', () => {
  const watch = createHangWatch({ seconds: 3 })
  assert.deepEqual(
    [1, 1, 1, 2, 2, 2, 2, 2].map(beat => watch.second(beat)),
    ['run', 'wait', 'wait', 'run', 'wait', 'wait', 'look', 'look']
  )
})

const watching = () => {
  const watch = createHangWatch({ seconds: 3 })
  watch.second(1)
  // looks one after the other, each [the scripts of every level, how many calls have returned at each depth]
  const saw = (...looks) =>
    looks.map(([levels, returned = []]) =>
      watch.saw({ beat: 1, levels, returned: Object.assign([0, 0, 0, 0], returned) })
    )
  return { watch, saw }
}
const times = (n, look) => Array.from({ length: n }, (_, i) => (typeof look === 'function' ? look(i) : look))
const nobody = n => times(n, null)
const none = []

test('stuck in a script: five looks in a row find it in the same call', () => {
  assert.deepEqual(watching().saw(...times(5, [[none, [A]]])), [...nobody(4), A])
  // after an `await`: no call of the server's
  assert.deepEqual(watching().saw(...times(5, [[[A]]])), [...nobody(4), A])
  // the innermost call, not the one that made it, nor what it calls directly in passing
  assert.deepEqual(watching().saw(...times(5, [[none, [B], [A]]])), [...nobody(4), A])
  assert.deepEqual(watching().saw(...times(5, [[none, [A, B]]])), [...nobody(4), A])
  // another call, another script or none in between: it was passing by
  assert.deepEqual(watching().saw(...times(9, i => [[none, [i === 4 ? A : B]]])), nobody(9))
  assert.deepEqual(watching().saw(...times(8, i => [i === 4 ? [none] : [none, [A]]])), nobody(8))
  assert.deepEqual(watching().saw(...times(9, [[none]])), nobody(9))
})

test('many calls that return are not one that does not', () => {
  // the server calls the same script again and again (every copy of an app has its update)
  assert.deepEqual(watching().saw(...times(9, i => [[none, [A]], [i]])), nobody(9))
  // one that does not return calls another that does, each time: it is the caller that is stuck
  assert.deepEqual(
    watching().saw(
      ...times(5, i => [
        [none, [A], [B]],
        [0, i],
      ])
    ),
    [...nobody(4), A]
  )
  assert.deepEqual(watching().saw(...times(5, i => [[[A], [B]], [i]])), [...nobody(4), A])
  // also when some looks find it between two calls
  assert.deepEqual(watching().saw(...times(5, i => [i % 2 ? [none, [A], [B]] : [none, [A]], [0, i]])), [
    ...nobody(4),
    A,
  ])
  // A called B once, and B calls A back without end
  assert.deepEqual(
    watching().saw(
      ...times(5, i => [
        [none, [A], [B], [A]],
        [0, 0, i],
      ])
    ),
    [...nobody(4), B]
  )
})

test('a call that has only just begun gets its own five looks', () => {
  const long = times(4, [[none, [A]]])
  assert.deepEqual(watching().saw(...long, ...times(5, [[none, [A], [B]]])), [...nobody(8), B])
})

test('a look that comes late, after the main thread ran, or one that failed, does not count', () => {
  const { watch, saw } = watching()
  assert.deepEqual(saw(...times(4, [[none, [A]]])), nobody(4))
  const late = () => watch.saw({ beat: 2, levels: [none, [A]], returned: [0] })
  assert.equal(late(), null)
  watch.second(2)
  assert.deepEqual([late(), late(), late(), late()], nobody(4))
  watch.missed()
  assert.deepEqual([late(), late(), late(), late(), late()], [...nobody(4), A])
})

test('at the end: the script every look found, if there were enough', () => {
  const at = (...looks) => {
    const { watch, saw } = watching()
    saw(...looks)
    return watch.common
  }
  assert.equal(at(...times(6, i => [[none, [A]], [i]])), A)
  assert.equal(at(...times(6, i => [i % 2 ? [none, [A]] : [none, [A], [B]], [i]])), A)
  assert.equal(at(...times(6, i => [[none, [A], [B]], [i]])), A, 'the outermost')
  assert.equal(at(...times(4, i => [[none, [A]], [i]])), null, 'too few looks')
  assert.equal(at(...times(6, i => [i === 3 ? [none] : [none, [A]], [i]])), null)
  assert.equal(at(...times(6, i => [[none, [i % 2 ? A : B]], [i]])), null)
  assert.equal(at(), null)
})

test('stuck without a script to name: four times the limit', () => {
  const watch = createHangWatch({ seconds: 3 })
  watch.second(1)
  const verdicts = Array.from({ length: 12 }, () => watch.second(1))
  assert.deepEqual(verdicts, [...Array(2).fill('wait'), ...Array(9).fill('look'), 'end'])
})

test('the list: a missing file is an empty one, and what is added is read back', t => {
  const dir = world(t)
  assert.deepEqual([...readStops(dir).stopped.keys()], [])
  assert.equal(readStops(dir).problem, null)
  const entry = { hash: A, script: 'asset://a.js', at: '2026-01-02T03:04:05.678Z', seconds: 34 }
  addStop(dir, entry)
  addStop(dir, { ...entry, hash: B, script: 'asset://b.js' })
  addStop(dir, { ...entry, seconds: 35 })
  assert.deepEqual([...readStops(dir).stopped.keys()], [B, A], 'the newest last, each once')
  assert.deepEqual(readStops(dir).stopped.get(A), { ...entry, seconds: 35 })
  assert.deepEqual(fs.readdirSync(dir), [STOPS_FILE], 'no temp file is left')
  for (let i = 0; i < 205; i++) addStop(dir, { ...entry, hash: String(i).padStart(64, '0') })
  assert.equal(readStops(dir).stopped.size, 207, 'none is dropped')
})

test('the list: what an operator took out stays out, and what cannot be read is said and kept', t => {
  const dir = world(t)
  const file = path.join(dir, STOPS_FILE)
  addStop(dir, { hash: A, script: 'asset://a.js', at: '', seconds: 1 })
  fs.writeFileSync(file, '{ "stopped": [] }')
  addStop(dir, { hash: B, script: 'asset://b.js', at: '', seconds: 1 })
  assert.deepEqual([...readStops(dir).stopped.keys()], [B])
  for (const broken of ['{ "stopped": [', '[]', 'null', '{ "stopped": {} }']) {
    fs.writeFileSync(file, broken)
    assert.equal(readStops(dir).problem, 'is not the list it should be', broken)
    addStop(dir, { hash: A, script: 'asset://a.js', at: '', seconds: 1 })
    assert.deepEqual([...readStops(dir).stopped.keys()], [A])
    const kept = fs.readdirSync(dir).filter(name => name.startsWith(`${STOPS_FILE}.unreadable-`))
    assert.deepEqual(
      kept.map(name => fs.readFileSync(path.join(dir, name), 'utf8')),
      [broken]
    )
    fs.rmSync(path.join(dir, kept[0]))
  }
  fs.writeFileSync(file, JSON.stringify({ stopped: [{ hash: [A] }, { hash: { toString: null } }, null, { hash: A }] }))
  assert.deepEqual([...readStops(dir).stopped.keys()], [A])
  assert.equal(readStops(dir).problem, "has 3 entries without a script's hash")
})

test('a write that fails leaves the list as it was, and what a killed one left goes at the next start', t => {
  const dir = world(t)
  const file = path.join(dir, STOPS_FILE)
  const before = JSON.stringify({ stopped: [{ hash: A }, null] })
  fs.writeFileSync(file, before)
  t.mock.method(fs, 'fsyncSync', () => {
    throw new Error('disk full')
  })
  assert.throws(() => addStop(dir, { hash: B, script: 'asset://b.js', at: '', seconds: 1 }), /disk full/)
  t.mock.restoreAll()
  t.mock.method(fs, 'readFileSync', () => {
    throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
  })
  assert.throws(() => addStop(dir, { hash: B, script: 'asset://b.js', at: '', seconds: 1 }), /EACCES/)
  t.mock.restoreAll()
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  const left = ['~tmp-1-1-script-stops.json', '~tmp-1-2-script-watchdog.json', '~tmp-1-3-storage.json']
  for (const name of left) fs.writeFileSync(path.join(dir, name), '')
  dogOf(dir)
  assert.deepEqual(
    fs.readdirSync(dir).filter(name => name.startsWith('~')),
    left.slice(2)
  )
})

const HOUR = 60 * 60 * 1000
// ends without a name, so many hours ago
const endsAgo = (dir, ...hours) => {
  const ends = hours.map(ago => Date.now() - ago * HOUR)
  writeEnds(dir, ends)
  return ends
}

test('the ends without a name: a missing or broken file is none, and what cannot be a time is left out', t => {
  const dir = world(t)
  const file = path.join(dir, COUNT_FILE)
  assert.deepEqual(readEnds(dir), [])
  writeEnds(dir, [1000, 2000])
  assert.deepEqual(readEnds(dir), [1000, 2000])
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).unidentified, [
    '1970-01-01T00:00:01.000Z',
    '1970-01-01T00:00:02.000Z',
  ])
  writeEnds(dir, [])
  assert.equal(fs.existsSync(file), false)
  for (const broken of ['', '{', 'null', '{ "unidentified": 3 }', '{ "unidentified": ["soon", 7, null] }']) {
    fs.writeFileSync(file, broken)
    assert.deepEqual(readEnds(dir), [], broken)
  }
})

test('one more end: those of the last day are counted with it, however long the server ran in between', t => {
  const dir = world(t)
  const now = Date.now()
  const add = (...hours) => {
    writeEnds(
      dir,
      hours.map(ago => now - ago * HOUR)
    )
    return [addEnd(dir, now), readEnds(dir).map(at => (now - at) / HOUR)]
  }
  assert.deepEqual(add(), [1, [0]])
  assert.deepEqual(add(23, 11), [3, [23, 11, 0]])
  assert.deepEqual(add(25, 11), [2, [11, 0]])
  assert.deepEqual(add(24), [1, [0]])
  // (a clock that was set back)
  assert.deepEqual(add(-1, -30), [2, [-1, 0]])
  // no more than a start asks for
  assert.deepEqual(add(5, 4, 3, 2), [3, [3, 2, 0]])
})

const quiet = () => {
  const lines = []
  return { lines, warn: line => lines.push(line) }
}
const fakeWorker = () => {
  const worker = { sent: [], ended: false, unref() {}, on() {}, terminate: () => (worker.ended = true) }
  worker.postMessage = message => worker.sent.push(message)
  return worker
}
const dogOf = (worldDir, options = {}) => {
  const worker = fakeWorker()
  const made = []
  const log = quiet()
  const dog = createScriptWatchdog({
    worldDir,
    seconds: 30,
    log,
    createWorker: (url, given) => {
      made.push(given)
      return worker
    },
    ...options,
  })
  return { dog, worker, made, log }
}

test('a start: three ends without a name within a day, and it runs no app script', t => {
  const dir = world(t)
  for (const [hours, fallback] of [
    [[], false],
    [[2, 1], false],
    [[3, 2, 1], true],
    // they were within a day of each other: a later start is not another one
    [[60, 50, 40], true],
  ]) {
    const ends = endsAgo(dir, ...hours)
    const { dog, made } = dogOf(dir)
    assert.equal(dog.fallback, fallback, `after ${hours}`)
    dog.start()
    assert.equal(made.length, fallback ? 0 : 1, 'nothing to watch without scripts')
    assert.deepEqual(readEnds(dir), ends, 'the start changes nothing')
    dog.stop()
    assert.deepEqual(readEnds(dir), ends, 'nor a stop that did not save the world')
    dog.saved()
    assert.equal(readEnds(dir).length, fallback ? 2 : 0, `after ${hours} and a clean stop`)
  }
})

test('the start after a clean stop of one without scripts is a trial, for a day', t => {
  const dir = world(t)
  endsAgo(dir, 60, 50, 40)
  const { dog } = dogOf(dir)
  dog.start()
  dog.stop()
  dog.saved()
  const stopped = Date.now()
  assert.equal(dogOf(dir).dog.fallback, false)
  assert.equal(addEnd(dir, stopped + 23 * HOUR), 3)
  assert.equal(dogOf(dir).dog.fallback, true)
  dog.saved()
  assert.equal(addEnd(dir, stopped + 25 * HOUR), 1)
})

test('running for long does not change the count', t => {
  const dir = world(t)
  const ends = endsAgo(dir, 2, 1)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { dog, worker } = dogOf(dir)
  dog.start()
  t.mock.timers.tick(HOUR)
  assert.deepEqual([worker.sent, readEnds(dir)], [[], ends])
  dog.stop()
})

test('a start with DISABLE_SERVER_SCRIPTS watches nothing, and its clean stop ends the count', t => {
  const dir = world(t)
  endsAgo(dir, 3, 2, 1)
  const { dog, made } = dogOf(dir, { scriptsDisabled: true })
  assert.equal(dog.fallback, false, 'it is off by the setting')
  dog.start()
  assert.equal(made.length, 0)
  dog.stop()
  dog.saved()
  assert.deepEqual(readEnds(dir), [])
})

test('a start with SCRIPT_WATCHDOG_S=0 looks at neither file', t => {
  const dir = world(t)
  const ends = endsAgo(dir, 3, 2, 1)
  const read = t.mock.method(fs, 'readFileSync')
  const { dog, made } = dogOf(dir, { seconds: 0 })
  assert.equal(dog.fallback, false)
  dog.start()
  dog.loaded({ code: 'x' }, 'asset://x.js')
  assert.equal(made.length, 0)
  dog.stop()
  dog.saved()
  assert.equal(read.mock.callCount(), 0)
  assert.deepEqual(readEnds(dir), ends)
})

test('once the Worker is ending the server, a clean stop leaves its count alone', t => {
  const dir = world(t)
  const { dog, made } = dogOf(dir)
  dog.start()
  const ends = endsAgo(dir, 2, 1, 0)
  Atomics.store(made[0].workerData.shared, SHARED.STATE, STATE.ENDING)
  dog.stop()
  dog.saved()
  assert.deepEqual(readEnds(dir), ends)
})

test('the calls into scripts that returned are counted by how deep they were', t => {
  const { dog, made } = dogOf(world(t))
  dog.start()
  dog.enter()
  dog.enter()
  dog.leave()
  dog.enter()
  dog.leave()
  dog.leave()
  const { shared } = made[0].workerData
  assert.deepEqual([...shared.slice(SHARED.RETURNED, SHARED.RETURNED + 3)], [1, 2, 0])
  for (let i = 0; i < 50; i++) dog.enter()
  for (let i = 0; i < 50; i++) dog.leave()
  assert.equal(shared.at(-1), 50 - (SHARED.LENGTH - SHARED.RETURNED) + 1, 'the last place is for all that are deeper')
  dog.stop()
})

test('a server a debugger can attach to is not watched', async t => {
  const said = ['[scripts] the watchdog is off: a debugger can attach (--inspect)']
  const later = dogOf(world(t))
  later.dog.start()
  t.after(() => inspector.close())
  inspector.open(0, '127.0.0.1')
  const { dog, made, log } = dogOf(world(t))
  dog.start()
  assert.deepEqual([made.length, log.lines], [0, said], 'from the start')
  for (let i = 0; i < 100 && !later.worker.ended; i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual([later.worker.ended, later.log.lines], [true, said], 'or from when it can')
})

test('a script on the list is not run, whatever its address, and said once for each app', t => {
  const dir = world(t)
  const first = dogOf(dir)
  first.dog.start()
  first.dog.loaded({ code: 'loop()' }, 'asset://one.js')
  const [{ hash }] = first.worker.sent
  addStop(dir, { hash, script: 'asset://one.js', at: '2026-01-02T03:04:05.678Z', seconds: 34 })

  const { dog, log, made, worker } = dogOf(dir)
  dog.start()
  assert.deepEqual(made[0].workerData.stopped, [hash])
  assert.deepEqual(made[0].execArgv, [], 'the server’s own flags are not the Worker’s')
  const [same, elsewhere, mended] = [{ code: 'loop()' }, { code: 'loop()' }, { code: 'once()' }]
  dog.loaded(same, 'asset://one.js')
  dog.loaded(elsewhere, 'https://elsewhere.example/two.js#b')
  dog.loaded(mended, 'asset://one.js')
  assert.equal(dog.stops(same, { id: 'bp', name: 'Lamp' }), true)
  assert.equal(dog.stops(same, { id: 'bp', name: 'Lamp' }), true)
  assert.equal(dog.stops(elsewhere, { id: 'bp2', name: 'x'.repeat(500) + '\n[scripts] forged' }), true)
  assert.equal(dog.stops(mended, { id: 'bp3', name: 'Lamp' }), false)
  dog.loaded(mended, 'asset://x.js\n[scripts] forged')
  assert.equal(worker.sent.at(-1).script, 'asset://x.js[scripts] forged', 'an address is one line')
  assert.equal(log.lines.length, 2)
  assert.match(log.lines[0], /^\[scripts\] not run on the server: the script of the app "Lamp" \(blueprint "bp"\)/)
  assert.ok(log.lines[1].length < 500 && !log.lines[1].includes('\n'))
})

test('a Worker that cannot be made is a warning, and the server goes on', t => {
  const log = quiet()
  const { dog } = dogOf(world(t), {
    log,
    createWorker() {
      throw new Error('no threads')
    },
  })
  dog.start()
  dog.loaded({ code: 'x' }, 'asset://x.js')
  dog.beat()
  dog.stop()
  assert.deepEqual(log.lines, ['[scripts] the watchdog could not be started: no threads'])
})

test('the note of a start without scripts says why they are off', () => {
  const note = serverScriptsNote({ disabled: true, fallback: true })
  assert.equal(note.level, 'warn')
  assert.match(note.message, /^\[scripts\] this start runs no app script on the server: /)
  assert.doesNotMatch(note.message, /DISABLE_SERVER_SCRIPTS/)
})

const CHILD = fileURLToPath(new URL('./lib/watchdogChild.mjs', import.meta.url))
const runChild = async (dir, ...args) => {
  const child = spawn(process.execPath, [CHILD, dir, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', data => (out += data))
  child.stderr.on('data', data => (out += data))
  let late = false
  const timer = setTimeout(() => {
    late = true
    child.kill('SIGKILL')
  }, 20_000)
  const [code, signal] = await once(child, 'close')
  clearTimeout(timer)
  assert.equal(late, false, `it did not end by itself:\n${out}`)
  const list = [...readStops(dir).stopped.values()].map(item => item.script)
  return { end: code ?? signal, out, done: /^done$/m.test(out), list, count: readEnds(dir).length }
}
// at most three at a time, each a process with a thread that never rests
const inThrees = async (t, cases) => {
  const next = Object.entries(cases)
  const one = async () => {
    while (next.length) await t.test(...next.shift())
  }
  await Promise.all([one(), one(), one()])
}

test('the Worker on a main thread that is stuck', { concurrency: 3 }, async t => {
  const stopped = async (t, script, ...args) => {
    const dir = world(t)
    const before = endsAgo(dir, 2)
    const { end, done, list, count, out } = await runChild(dir, ...args)
    // (an end with a name is none of those that are counted)
    assert.deepEqual({ end, done, list, count }, { end: 1, done: false, list: [script], count: 1 }, out)
    assert.deepEqual(readEnds(dir), before)
    // (what a server does to keep what it has not saved, on its main thread: unsavedChanges.js)
    assert.equal(out.split(`on end in ${args[0]}\n`).length, 2, out)
    return out
  }
  await inThrees(t, {
    'in a script: the process ends with 1, and the script is on the list': async t => {
      await stopped(t, 'asset://loop.js', 'loop')
    },
    'in a script another one called: the one that runs is named, and the caller is in the log': async t => {
      const out = await stopped(t, 'asset://other.js', 'called')
      assert.match(out, /in the script asset:\/\/other\.js \(with it: asset:\/\/called\.js\)/)
    },
    'in a script that calls another without end: the caller is named': async t => {
      await stopped(t, 'asset://caller.js', 'caller')
    },
    'in a script that is called back by the one it calls: it is named, not the other': async t => {
      await stopped(t, 'asset://round.js', 'round')
    },
    'in a script that keeps calling back the one that called it once: it is named': async t => {
      await stopped(t, 'asset://endless.js', 'middle')
    },
    'in a script that goes round over a `debugger` statement': async t => {
      await stopped(t, 'asset://debuggers.js', 'debuggers')
    },
    'also when an answer takes longer than the time to the next look': async t => {
      await stopped(t, 'asset://loop.js', 'loop', 'slow')
    },
    'also when the first command to go on is refused': async t => {
      await stopped(t, 'asset://loop.js', 'loop', 'resume')
    },
    'also when the first question about a script is refused': async t => {
      await stopped(t, 'asset://loop.js', 'loop', 'source')
    },
    'waiting for something else: it is killed, and the third time in a day it then starts without scripts': async t => {
      const dir = world(t)
      endsAgo(dir, 30, 20)
      for (const count of [2, 3]) {
        const got = await runChild(dir, 'silent')
        assert.deepEqual([got.end, got.done, got.list, got.count], ['SIGKILL', false, [], count], got.out)
        assert.ok(got.out.includes(`[scripts] ${count} such ends within a day (docs/operations/recovery.md)`), got.out)
      }
      const { end, done, count, out } = await runChild(dir, 'silent')
      assert.deepEqual([end, done, count], [0, true, 2], out)
      assert.match(out, /^fallback$/m)
      assert.doesNotMatch(out, /on end/)
    },
  })
})

test('an end that is not the watchdog’s is left alone', async t => {
  const { end, out } = await runChild(world(t), 'exit')
  assert.equal(end, 0, out)
  assert.doesNotMatch(out, /on end/)
})

test('the Worker leaves alone a main thread that is only busy', { concurrency: 3 }, async t => {
  const goesOn = async (t, said, ...args) => {
    const { end, done, list, count, out } = await runChild(world(t), ...args)
    assert.deepEqual({ end, done, list, count }, { end: 0, done: true, list: [], count: 0 }, out)
    assert.match(out, said)
    assert.doesNotMatch(out, /on end/)
  }
  const again = /looking for the script it is in\n(.*\n)*\[scripts\] the server runs again/
  await inThrees(t, {
    'in a script, for more than the limit': t => goesOn(t, again, 'busy'),
    'in a script with `debugger` statements': t => goesOn(t, again, 'debugger'),
    'waiting for something else, so that the pause comes late': t => goesOn(t, again, 'native'),
    'with many calls into one script, all of which return': t => goesOn(t, again, 'batch'),
    'and it goes on when the Worker fails while it is paused': t =>
      goesOn(t, /the watchdog ended: a fault/, 'busy', 'throws'),
    'or when the first command to go on is refused': t => goesOn(t, again, 'busy', 'resume'),
    'or when there is no Worker': t => goesOn(t, /the watchdog failed and is off/, 'busy', 'missing'),
  })
})
