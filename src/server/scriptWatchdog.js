import { createHash } from 'node:crypto'
import inspector from 'node:inspector'
import { Worker } from 'node:worker_threads'
import { wrapRawCode } from '../core/extras/scriptCompartment.js'
import { DEPTHS, SHARED, STATE } from './scriptHang.js'
import { STOPS_FILE, readCount, readStops, removeUnfinished, writeCount } from './scriptStops.js'

// explicit `.js` imports only: this module is exercised directly by node:test

// Keeps one app's script from keeping the server from running.
//
// App scripts run on the server's main thread. A Worker (scriptWatchdogWorker.js) watches whether that thread still
// turns: it counts a beat. When there has been none for SCRIPT_WATCHDOG_S seconds, the Worker looks which script the
// thread is in. Found five times, a second apart, in the same call into a script, that script goes on a list in the
// world's folder (scriptStops.js) and the server is ended with exit code 1; whatever runs the server starts it again.
// (scriptHang.js has the rules. App.callScript tells of each call that returns: many short ones in a row are work, not
// a script that is stuck.) Otherwise the server gets four times the limit; then it is ended, with the script that every
// look found, or, without one, counted.
//
// What a start does with that:
// - a script on the list is not run on the server (App.build asks `stops`); browsers run it still. It is the script's
//   text that counts, wherever it is used: every copy of the app is covered, and a mended script is another one.
// - after three ends in a row without a name, a start runs no app script at all (`fallback`, as with
//   DISABLE_SERVER_SCRIPTS). A clean stop of that one, with the world saved, makes the next start a trial: one more such
//   end and the one after it is without scripts again. A server that has run for ten minutes starts the count anew:
//   what it is for is a server that does not get going.
//
// The server ends on its main thread (process.exit, which the Worker has it run), so `onEnd` can keep what was not saved
// yet (unsavedChanges.js). A thread that has not ended ten seconds later is killed; then what was not saved is lost.

export const WATCHDOG_DEFAULTS = Object.freeze({ seconds: 30 })
const MIN_SECONDS = 5
const MAX_SECONDS = 600
// ends in a row without a name before a start is made without scripts
export const FALLBACK_AFTER = 3
const BEAT_MS = 250
// a server that has run for this long has not failed to start
const SETTLED_MS = 10 * 60 * 1000

// SCRIPT_WATCHDOG_S: whole seconds from 5 to 600, or 0 (no watching, and the list is not looked at). Unset is 30. A
// bad value throws at start-up rather than run with another meaning than the one written.
export function readScriptWatchdogEnv(env) {
  const raw = env.SCRIPT_WATCHDOG_S
  if (raw === undefined || raw === '') return { seconds: WATCHDOG_DEFAULTS.seconds }
  // digits only: Number() reads a blank as 0, which here would mean "off"
  const seconds = /^\d+$/.test(raw) ? Number(raw) : NaN
  if (seconds !== 0 && !(seconds >= MIN_SECONDS && seconds <= MAX_SECONDS)) {
    throw new Error(`[envs] SCRIPT_WATCHDOG_S must be 0 or a whole number from ${MIN_SECONDS} to ${MAX_SECONDS}`)
  }
  return { seconds }
}

// the text of a script as it is run, which is the one a stack is read back in
const hashOf = code => createHash('sha256').update(wrapRawCode(code)).digest('hex')
const shown = value => JSON.stringify(String(value ?? '').slice(0, 64))
// a script's address, for a log line and the list: one line, whatever is in it
const addressOf = url =>
  String(url)
    .replace(/[\p{Cc}\u2028\u2029]/gu, '')
    .slice(0, 2048)

// `scriptsDisabled`: DISABLE_SERVER_SCRIPTS is on, so there is nothing to watch. `onEnd`: called, synchronously, when the
// watchdog ends the server.
export function createScriptWatchdog({
  worldDir,
  seconds,
  scriptsDisabled = false,
  onEnd = () => {},
  tickMs = 1000,
  settledMs = SETTLED_MS,
  log = console,
  createWorker = (url, options) => new Worker(url, options),
}) {
  const on = seconds > 0
  if (on) removeUnfinished(worldDir)
  const count = on ? readCount(worldDir) : 0
  const fallback = on && !scriptsDisabled && count >= FALLBACK_AFTER
  const watching = on && !scriptsDisabled && !fallback
  const { stopped, problem } = watching ? readStops(worldDir) : { stopped: new Map(), problem: null }
  if (problem) log.warn(`[scripts] ${STOPS_FILE} ${problem}: what it does not say is run on the server`)

  const shared = new Int32Array(new SharedArrayBuffer(4 * SHARED.LENGTH))
  let depth = 0 // how many calls into scripts are under way, one inside the other
  const hashes = new WeakMap() // a loaded script -> the hash of its text
  const said = new Set() // the blueprints a line was written for
  let worker = null
  let beating = null
  let settling = null

  const countTo = n => {
    // the Worker has counted this start already and is ending it
    if (Atomics.load(shared, SHARED.STATE) === STATE.ENDING) return
    try {
      if (readCount(worldDir) !== n) writeCount(worldDir, n)
    } catch (err) {
      log.warn(`[scripts] the watchdog's count could not be written: ${err.message}`)
    }
  }

  // (the script that is stuck is still on the stack below this)
  const onExit = () => {
    if (Atomics.load(shared, SHARED.STATE) !== STATE.ENDING) return
    try {
      onEnd()
    } catch (err) {
      log.error(`[scripts] at the end: ${err?.message}`)
    }
  }

  const unwatch = () => {
    clearInterval(beating)
    beating = null
    worker?.terminate()
    worker = null
  }

  return {
    // this start runs no app script on the server, because the last ones ended without one to name
    fallback,

    // before the world loads: from here on the main thread is watched
    start() {
      if (!watching) return
      process.once('exit', onExit)
      const step = () => {
        // a debugger that holds the main thread looks like a script that does
        if (!inspector.url()) return this.beat()
        unwatch()
        log.warn('[scripts] the watchdog is off: a debugger can attach (--inspect)')
      }
      settling = setTimeout(() => (worker ? worker.postMessage({ settled: true }) : countTo(0)), settledMs)
      settling.unref()
      beating = setInterval(step, BEAT_MS)
      beating.unref()
      step()
      if (!beating) return
      try {
        worker = createWorker(new URL('./scriptWatchdogWorker.js', import.meta.url), {
          workerData: { shared, worldDir, seconds, tickMs, stopped: [...stopped.keys()] },
          // not the flags of the server's own process: what it preloads is not for this thread
          execArgv: [],
        })
        worker.unref()
        worker.on('error', err => log.warn(`[scripts] the watchdog failed and is off: ${err.message}`))
        worker.on('exit', () => (worker = null))
      } catch (err) {
        worker = null
        log.warn(`[scripts] the watchdog could not be started: ${err.message}`)
      }
    },

    // the main thread runs. Also called by App.build before a script's first run: the copies of an app are built one
    // after the other without a turn in between, and that is not one of them being stuck
    beat() {
      Atomics.add(shared, SHARED.BEAT, 1)
    },

    // around each call into a script (App.callScript). No beat: a script can have itself called without end
    enter() {
      depth++
    },
    leave() {
      depth--
      Atomics.add(shared, SHARED.RETURNED + Math.min(depth, DEPTHS - 1), 1)
    },

    // the loader has read a script: the Worker learns what its text looks like on a stack
    loaded(script, url) {
      if (!watching) return
      const hash = hashOf(script.code)
      hashes.set(script, hash)
      worker?.postMessage({ hash, script: addressOf(url) })
    },

    // whether this script is not to be run for this blueprint; the first time for a blueprint is said in the log
    stops(script, blueprint) {
      const stop = stopped.get(hashes.get(script))
      if (!stop) return false
      if (!said.has(blueprint.id)) {
        said.add(blueprint.id)
        log.warn(
          `[scripts] not run on the server: the script of the app ${shown(blueprint.name)} (blueprint ${shown(blueprint.id)}), which kept the server from running on ${stop.at || 'an earlier day'}. Give the app a mended script, or see docs/operations/recovery.md`
        )
      }
      return true
    },

    // the server stops: nothing is watched from here on
    stop() {
      unwatch()
      clearTimeout(settling)
      process.off('exit', onExit)
    },

    // The server has stopped in order, with the world saved. The count of ends without a name starts anew, but for a
    // start that was made without scripts: the next one is a trial.
    saved() {
      if (on) countTo(fallback ? FALLBACK_AFTER - 1 : 0)
    },
  }
}
