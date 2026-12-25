// What the script watchdog's Worker (scriptWatchdogWorker.js) makes of what it sees: when the main thread counts as
// stuck, and which app script it is stuck in. No clock, no thread and no file here: it is told of each second.
//
// explicit `.js` imports only: this module is exercised directly by node:test

// what the main thread and the Worker share: an Int32Array of SHARED.LENGTH, and what is at each place
export const SHARED = Object.freeze({ BEAT: 0, STATE: 1, RETURNED: 2, LENGTH: 18 })
// From SHARED.RETURNED on: how many of the server's calls into scripts have returned, by how deep they were: 0 for one
// the server made by itself, 1 for one made while that one ran (a script emits an event another one listens to), ...
// Those deeper than there are places share the last.
export const DEPTHS = SHARED.LENGTH - SHARED.RETURNED
// SHARED.STATE, written by the Worker
export const STATE = Object.freeze({ WATCHING: 0, LOOKING: 1, ENDING: 2 })

// how many looks in a row, a second apart, have to agree: one look could catch a script in passing
export const LOOKS = 5
// Without a script to name, the server gets this many times the limit before it is ended: then it may be work of the
// server's own that ends by itself.
export const UNNAMED_FACTOR = 4

// `seconds`: the limit. A second is one of the Worker's own timer ticks, not of the clock: a machine that was suspended
// and wakes up has not been stuck for the time it slept.
export function createHangWatch({ seconds, looks = LOOKS, unnamedFactor = UNNAMED_FACTOR }) {
  let last = null
  let still = 0
  let before = null // the look before this one
  let level = 0 // the call the main thread is stuck in, as far as the last looks tell
  let agree = 0 // how many looks in a row say so
  let seen = 0
  let always = [] // the scripts that every look found
  const forget = () => {
    before = null
    agree = 0
  }
  return {
    // One second went by; `beat` is what the main thread counts up while it runs.
    // -> 'run' (it moves), 'wait' (it stands still, for less than the limit), 'look' (find out where), 'end' (it has
    // stood still for so long that the server is ended, with a name or without)
    second(beat) {
      if (beat !== last) {
        last = beat
        still = 0
        seen = 0
        forget()
        return 'run'
      }
      still++
      if (still < seconds) return 'wait'
      return still < seconds * unnamedFactor ? 'look' : 'end'
    },

    // What a look found on the main thread's stack. `levels`: its calls into scripts, from the outside in; each is the
    // list of the app scripts (their hashes) that run in it, the one that runs now first. The first level is what no
    // call made: what goes on after an `await`. `returned`: SHARED.RETURNED.
    // -> the script that does not return, once enough looks agree, or null
    saw({ beat, levels, returned }) {
      // the main thread ran since the last second
      if (beat !== last) return null
      const scripts = levels.flatMap(each => each.toReversed())
      always = seen++ ? always.filter(hash => scripts.includes(hash)) : scripts
      const old = before
      before = { levels, returned }
      if (!old) {
        agree = 1
        return null
      }
      // The calls that are the same ones as in the look before: down to the first depth where one returned since.
      // (Several pieces of work after an `await`, one after the other without a pause, cannot be told apart: they
      // count as one.)
      const calls = Math.min(levels.length, old.levels.length) - 1
      const changed = returned.findIndex((count, depth) => count !== old.returned[depth])
      const now = changed < 0 ? calls : Math.min(calls, changed)
      // The innermost of them is the one that does not return: what it calls does. Unless that has only just begun, or
      // there is no script in it
      const begun = levels.length - 1 > now && returned[now] === old.returned[now]
      const script = levels[now][0]
      if (begun || !script || script !== old.levels[now][0]) agree = 1
      else agree = now === level || agree === 1 ? agree + 1 : 2
      level = now
      return agree >= looks ? script : null
    },

    // a look that failed
    missed: forget,

    // At the end: the script that was on the stack in every look, however often it was called (the outermost, if there
    // are several); or null
    get common() {
      return (seen >= looks && always[0]) || null
    },
    get still() {
      return still
    },
  }
}
