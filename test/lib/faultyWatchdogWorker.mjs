// The watchdog's Worker with a fault (the last argument), for test/lib/watchdogChild.mjs:
// - throws: it fails outside of any handler while the main thread is paused
// - slow: what it asks about a script takes longer than the time between two looks
// - resume, source: the first command to go on, or the first question about a script, is refused
import { Session } from 'node:inspector'

const fault = process.argv.at(-1)
const { post } = Session.prototype
let refused = false
Session.prototype.post = function (method, ...rest) {
  const go = () => post.call(this, method, ...rest)
  if (method === 'Debugger.getScriptSource') {
    if (fault === 'throws') {
      setTimeout(() => {
        throw new Error('a fault')
      })
      return
    }
    if (fault === 'slow') return setTimeout(go, 130)
  }
  const wrong = { resume: 'Debugger.resume', source: 'Debugger.getScriptSource' }[fault]
  if (method === wrong && !refused) {
    refused = true
    return rest.at(-1)(new Error('refused'))
  }
  go()
}
await import('../../src/server/scriptWatchdogWorker.js')
