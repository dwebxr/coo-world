import fs from 'node:fs'
import path from 'node:path'
import { removeTempFiles, writeFileAtomicSync } from './atomicWrite.js'

// explicit `.js` imports only: this module is exercised directly by node:test, and bundled into the Worker

// The script watchdog's two files in the world's folder. Both are read and written synchronously: the Worker writes
// them while the main thread is stuck, and asynchronous file work goes through threads the two share.

// The scripts the server does not run, for the operator to read and to edit:
// { "version": 1, "stopped": [{ "hash", "script", "at", "seconds" }] }, the newest last. `hash` is of the script's
// text and is what counts; `script` (its address) is for the reader. Nothing is dropped from it: each entry cost an
// end of the server, and a script that is dropped would cost another.
export const STOPS_FILE = 'script-stops.json'
// { "version": 1, "unidentified": n }: how many times in a row the watchdog ended the server without a script to name.
// It is about the server's last starts, not about the world: a backup leaves it out (scripts/lib/backupWorld.mjs).
export const COUNT_FILE = 'script-watchdog.json'

const HASH = /^[0-9a-f]{64}$/

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')

// -> { stopped: Map hash -> { hash, script, at, seconds }, problem: null | string, err: when it could not be read }
export function readStops(worldDir) {
  const stopped = new Map()
  let data
  try {
    data = fs.readFileSync(path.join(worldDir, STOPS_FILE), 'utf8')
  } catch (err) {
    return err.code === 'ENOENT'
      ? { stopped, problem: null }
      : { stopped, problem: `cannot be read (${err.code})`, err }
  }
  try {
    const list = JSON.parse(data)?.stopped
    if (!Array.isArray(list)) throw new Error('no list')
    let bad = 0
    for (const item of list) {
      if (typeof item?.hash !== 'string' || !HASH.test(item.hash)) {
        bad++
        continue
      }
      stopped.set(item.hash, {
        hash: item.hash,
        script: text(item.script, 2048),
        at: text(item.at, 40),
        seconds: Number.isFinite(item.seconds) ? item.seconds : null,
      })
    }
    return { stopped, problem: bad ? `has ${bad} entries without a script's hash` : null }
  } catch {
    return { stopped, problem: 'is not the list it should be' }
  }
}

// Adds a script to the list as it is on the disk now (an operator may have edited it since the start).
export function addStop(worldDir, entry) {
  const file = path.join(worldDir, STOPS_FILE)
  const { stopped, problem, err } = readStops(worldDir)
  // what it holds is not known, so it is not replaced
  if (err) throw err
  if (problem) {
    try {
      // what cannot be read as the list is not lost: it stays beside the new one
      fs.copyFileSync(file, `${file}.unreadable-${Date.now()}`)
    } catch {
      // the entry is worth more than the copy
    }
  }
  stopped.delete(entry.hash)
  stopped.set(entry.hash, entry)
  writeFileAtomicSync(file, `${JSON.stringify({ version: 1, stopped: [...stopped.values()] }, null, 2)}\n`)
}

export function readCount(worldDir) {
  try {
    const count = JSON.parse(fs.readFileSync(path.join(worldDir, COUNT_FILE), 'utf8'))?.unidentified
    return Number.isSafeInteger(count) && count > 0 ? count : 0
  } catch {
    return 0
  }
}

export function writeCount(worldDir, count) {
  const file = path.join(worldDir, COUNT_FILE)
  if (count > 0) writeFileAtomicSync(file, `${JSON.stringify({ version: 1, unidentified: count })}\n`)
  else fs.rmSync(file, { force: true })
}

// what an end in the middle of a write left behind; for the start, before anything writes
export function removeUnfinished(worldDir) {
  removeTempFiles(worldDir, { match: name => [STOPS_FILE, COUNT_FILE].some(file => name.endsWith(`-${file}`)) })
}
