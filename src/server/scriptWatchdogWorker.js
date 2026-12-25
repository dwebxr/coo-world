import { Session } from 'node:inspector'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { isWrappedCode } from '../core/extras/scriptCompartment.js'
import { DEPTHS, SHARED, STATE, createHangWatch } from './scriptHang.js'
import { addStop, readCount, writeCount } from './scriptStops.js'

// The script watchdog's own thread (scriptWatchdog.js starts it and says what it is for). It keeps running while the
// main thread is stuck, so everything it does is its own: it writes files and log lines synchronously (a Worker's
// console goes through the main thread).
//
// Where the main thread is stuck is asked of Node's inspector, from inside the process; no port is opened. The main
// thread is paused, its stack is read and it goes on, all in some milliseconds; it is connected only while the main
// thread stands still, since code runs slower with the debugger enabled.

const { shared, worldDir, seconds, tickMs, stopped } = workerData
const MAX_ADDRESSES = 10_000
const watch = createHangWatch({ seconds })
const listed = new Set(stopped)
// the hash of a script's text as it is run -> its address, for the log and the list: the last MAX_ADDRESSES loaded
const addresses = new Map()
const addressOf = hash => addresses.get(hash) ?? 'loaded long ago'

const log = line => {
  try {
    fs.writeSync(2, `[scripts] ${line}\n`)
  } catch {
    // nowhere to say it
  }
}

parentPort.on('message', ({ hash, script, settled }) => {
  if (settled) {
    // the server has run for long enough. Here, so that it cannot undo what end() counts
    if (!ending) count(() => 0)
    return
  }
  addresses.delete(hash)
  addresses.set(hash, script)
  if (addresses.size > MAX_ADDRESSES) addresses.delete(addresses.keys().next().value)
})

let session = null
let hashes = new Map() // this session's scriptId -> the hash of an app script's text, or null
let asked = false // a pause was asked for and has not come
let paused = false // one has come, and the main thread does not go on yet
let ending = false

const post = (on, method, params) =>
  new Promise((resolve, reject) => on.post(method, params, (err, result) => (err ? reject(err) : resolve(result))))

// Also what lets a paused main thread go on when something fails here: it does when nobody is connected any more.
function disconnect() {
  const old = session
  session = null
  asked = false
  paused = false
  hashes = new Map()
  try {
    old?.disconnect()
  } catch {
    // it was not connected
  }
}

// a command that failed: nothing is known of what the main thread does with it. The next second starts anew
function failed(on) {
  if (on !== session) return
  watch.missed()
  disconnect()
}

function look() {
  if (asked) return
  asked = true
  // one at a time: a pause asked for while the main thread is paused is never answered. It is asked for when it goes on
  if (paused) return
  if (!session) {
    const on = new Session()
    on.connectToMainThread()
    on.on('Debugger.paused', ({ params }) => onPaused(on, params))
    on.on('Debugger.resumed', () => onResumed(on))
    session = on
    post(on, 'Debugger.enable').catch(() => failed(on))
  }
  const on = session
  post(on, 'Debugger.pause').catch(() => failed(on))
}

async function hashOf(on, scriptId) {
  if (!hashes.has(scriptId)) {
    const { scriptSource } = await post(on, 'Debugger.getScriptSource', { scriptId })
    const hash = isWrappedCode(scriptSource) ? createHash('sha256').update(scriptSource).digest('hex') : null
    hashes.set(scriptId, hash)
  }
  return hashes.get(scriptId)
}

// the stack as scriptHang.js wants it: App.callScript, known by its name, is where a call into a script begins
async function levelsOf(on, callFrames) {
  const levels = [[]]
  for (const { functionName, location } of callFrames.toReversed()) {
    const hash = await hashOf(on, location.scriptId)
    const scripts = levels.at(-1)
    if (!hash) {
      if (functionName === 'callScript') levels.push([])
    } else if (hash !== scripts[0]) {
      scripts.unshift(hash)
    }
  }
  return levels
}

// Every pause is answered, asked for or not (one that comes late, a `debugger` statement in a script): the main thread
// stands still until it is. Only one that was asked for is a look, so there is at most one a second.
async function onPaused(on, { callFrames }) {
  if (on !== session) return
  // one before the last is dealt with: from an earlier session's
  if (paused) return failed(on)
  const wanted = asked
  asked = false
  paused = true
  try {
    if (wanted && !ending) {
      const levels = await levelsOf(on, callFrames)
      // (disconnected in the meantime: the main thread goes on already)
      if (on !== session) return
      const returned = Array.from({ length: DEPTHS }, (_, depth) => Atomics.load(shared, SHARED.RETURNED + depth))
      const hash = watch.saw({ beat: Atomics.load(shared, SHARED.BEAT), levels, returned })
      if (hash) end(hash, levels.flat())
    }
    if (ending) {
      // from the server's own main thread: that works for the first process of a container too
      await post(on, 'Runtime.evaluate', { expression: 'process.exit(1)' })
    }
  } catch {
    return failed(on)
  }
  post(on, 'Debugger.resume').catch(() => failed(on))
}

// The main thread goes on: only now, and not with the answer to the resume, can it be asked to pause again.
function onResumed(on) {
  if (on !== session) return
  paused = false
  if (asked) post(on, 'Debugger.pause').catch(() => failed(on))
}

// the ends without a name that were written down in a row
function count(next) {
  try {
    const now = next(readCount(worldDir))
    writeCount(worldDir, now)
    return now
  } catch (err) {
    log(`the count of ends without a name could not be written: ${String(err?.message).slice(0, 200)}`)
    return null
  }
}

// `hash`: the script the server is stuck in, or null; `scripts`: those on the stack with it
function end(hash, scripts = []) {
  if (ending) return
  ending = true
  // from here on the main thread leaves the count alone, should it run again
  Atomics.store(shared, SHARED.STATE, STATE.ENDING)
  const time = `${Math.round((watch.still * tickMs) / 1000)} s`
  let named = false
  if (hash && !listed.has(hash)) {
    const script = addressOf(hash)
    const others = [...new Set(scripts)].filter(other => other !== hash).map(addressOf)
    const where = `the server has not run for ${time}: it is in the script ${script}${others.length ? ` (with it: ${others.join(', ')})` : ''}. The server ends now`
    try {
      addStop(worldDir, { hash, script, at: new Date().toISOString(), seconds: watch.still })
      named = true
      log(`${where}; from its next start on it does not run that script (docs/operations/recovery.md)`)
    } catch (err) {
      log(`${where}. The script could not be put on the list: ${String(err?.message).slice(0, 200)}`)
    }
  } else {
    log(`the server has not run for ${time}, and no app script could be named for it. The server ends now`)
  }
  const now = count(before => (named ? 0 : before + 1))
  if (now) log(`${now} such ends in a row (docs/operations/recovery.md)`)
  // (time for the main thread to keep what was not saved, on a slow disk too)
  setTimeout(() => {
    process.kill(process.pid, 'SIGKILL')
    setTimeout(() => {
      log('the server did not end: stop it from outside (docs/operations/recovery.md)')
    }, 2 * tickMs)
  }, 10 * tickMs)
}

const timer = setInterval(() => {
  if (ending) return
  const verdict = watch.second(Atomics.load(shared, SHARED.BEAT))
  if (verdict === 'run') {
    if (Atomics.exchange(shared, SHARED.STATE, STATE.WATCHING) === STATE.LOOKING) log('the server runs again')
    disconnect()
  } else if (verdict === 'look') {
    if (Atomics.exchange(shared, SHARED.STATE, STATE.LOOKING) === STATE.WATCHING) {
      log(`the server has not run for ${watch.still} s; looking for the script it is in`)
    }
    look()
  } else if (verdict === 'end') {
    end(watch.common)
    look()
  }
}, tickMs)

process.on('uncaughtException', err => {
  clearInterval(timer)
  disconnect()
  log(`the watchdog ended: ${String(err?.message).slice(0, 200)}`)
  process.exit(1)
})
