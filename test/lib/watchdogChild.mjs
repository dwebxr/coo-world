// A main thread for the script watchdog's Worker to watch (test/scriptWatchdog.test.js): it starts the watchdog with
// ticks of 100 ms, so the limit of 5 is half a second, then does what `kind` says, and says `done` if it gets there.
//
// usage: node test/lib/watchdogChild.mjs <world folder> <kind> [fault]     fault: `missing` (there is no Worker), or
//        one of faultyWatchdogWorker.mjs
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import vm from 'node:vm'
import { Worker } from 'node:worker_threads'
import { wrapRawCode } from '../../src/core/extras/scriptCompartment.js'
import { SHARED, STATE } from '../../src/server/scriptHang.js'
import { createScriptWatchdog } from '../../src/server/scriptWatchdog.js'

const [worldDir, kind, fault] = process.argv.slice(2)
const FILES = { missing: './no-such-worker.mjs', undefined: null }
let shared = null
let worker = null
const dog = createScriptWatchdog({
  worldDir,
  seconds: 5,
  tickMs: 100,
  onEnd() {
    console.log(`on end in ${kind}`)
    if (kind === 'called') throw new Error('a fault at the end')
  },
  createWorker(url, options) {
    shared = options.workerData.shared
    const file = fault in FILES ? FILES[fault] : './faultyWatchdogWorker.mjs'
    worker = new Worker(file ? new URL(file, import.meta.url) : url, { ...options, argv: [fault] })
    return worker
  },
})

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const scripts = {
  // a script that does not return
  loop: 'while (true) {}',
  // one that another script calls
  called: 'props.other()',
  // the same, where the other one calls back into the first, and all of it returns but the first
  round: 'if (props.turn()) props.sleep(20); else while (true) props.call(props.back)',
  // and where it is the other one that goes on calling back
  middle: 'if (props.turn()) props.sleep(20); else props.call(props.endless)',
  // one whose every call returns, called again and again by one that does not
  caller: 'while (true) props.call(props.quick)',
  // busy until the Worker looks and for a look or two more, not for good
  busy: 'while (!props.over()) {}',
  debugger: 'while (!props.over()) { debugger }',
  // the same, without end
  debuggers: 'while (true) { debugger }',
  // the process waits for another one: the first ends before the server is ended, the other does not
  native: "props.spawn('1.5')",
  silent: "props.spawn('8')",
}
const load = (code, url) => {
  dog.loaded({ code }, url)
  return props => vm.runInThisContext(wrapRawCode(code))({}, {}, null, props, null)
}
// as App.callScript (the Worker knows it by its name)
const callScript = (fn, ...args) => {
  dog.enter()
  try {
    return fn(...args)
  } finally {
    dog.leave()
  }
}

let looked = 0
const over = () => {
  if (!looked && (!worker || Atomics.load(shared, SHARED.STATE) === STATE.LOOKING)) looked = Date.now()
  return looked > 0 && Date.now() - looked > 150
}

if (dog.fallback) console.log('fallback')
dog.start()
worker?.on('exit', () => (worker = null))
// (neither the watchdog's timers nor its Worker keep a process alive)
const awake = setInterval(() => {}, 1000)
const other = load('while (true) {} // the other', 'asset://other.js')
const quick = load('props.sleep(20)', 'asset://quick.js')
const back = load('props.again()', 'asset://back.js')
const endless = load('while (true) props.call(props.again)', 'asset://endless.js')
let turns = 0
const props = {
  other,
  over,
  call: callScript,
  sleep,
  quick: () => quick({ sleep }),
  spawn: seconds => spawnSync('sleep', [seconds]),
  turn: () => turns++ > 0,
  back: () => back({ again: () => run(props) }),
  endless: () => endless({ call: callScript, again: () => run(props) }),
}

const run = load(scripts[kind] ?? '', `asset://${kind}.js`)
// `loop` and `called` in the same turn as the start: the Worker has not run yet
if (!['loop', 'called'].includes(kind) && fault !== 'missing' && !dog.fallback) await once(worker, 'online')
if (fault === 'missing') await new Promise(resolve => worker.once('exit', resolve))
if (kind === 'batch') {
  // 100 calls that return, 1.5 s without a turn: three times the limit, and not the four that end the server
  for (let i = 0; i < 75; i++) callScript(props.quick)
} else if (kind === 'exit') {
  // an end of the server's own while it is watched
  process.exit(0)
} else if (!dog.fallback) {
  callScript(run, props)
}
// a turn for the beat, and time for the Worker to act on what it saw before
setTimeout(() => {
  console.log('done')
  dog.stop()
  dog.saved()
  clearInterval(awake)
}, 600)
