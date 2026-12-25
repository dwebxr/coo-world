import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { briefError } from '../core/extras/logOnce.js'
import { removeTempFiles, writeFileAtomicSync } from './atomicWrite.js'
import { saveRow } from './saveRow.js'

// explicit `.js` imports only: this module is exercised directly by node:test

// What the world has not saved when the script watchdog ends the server (scriptWatchdog.js). That end waits for
// nothing, and the database takes time, so the rows go into a file in the world's folder, and the next start puts them
// into the database before anything reads it:
// { "version": 1, "run", "at": <ISO time>, "blueprints" and "entities": [{ id, record, replaces }] (saveRow.js),
//   "config": { key: value }, "users": [[id, { column: value }]] } (persistence.js, unsaved)
//
// What the file says is only true for the database as that end left it. So each start gives the database an id of its
// own (`run` in the table `config`), and the file has the one of the server that wrote it: once the next start is
// through, or with a copy of the database from an earlier start, the two differ and the file is not used. (A copy made
// since that server's start has the same id: docs/operations/recovery.md.) A database that has rows saved after that
// end is left as it is too (a server from before `run` does not change it). A file that is not used, or not all of it,
// is put aside under another name, which nothing reads or removes.
export const UNSAVED_FILE = 'unsaved-changes.json'
const ROWS = ['blueprints', 'entities']

// At the end, on the main thread, in one go. Never throws: the end goes on whatever happens here.
export function keepUnsaved({ worldDir, run, network, storage, log = console }) {
  const attempt = (what, fn) => {
    try {
      fn()
    } catch (err) {
      log.error(`[unsaved] ${what} could not be kept: ${briefError(err)}`)
    }
  }
  attempt('what the scripts stored last', () => storage.saveNow())
  attempt('what was not saved yet', () => {
    const changes = network.unsaved()
    const { blueprints, entities, config, users } = changes
    if (!blueprints.length && !entities.length && !Object.keys(config).length && !users.length) return
    const text = JSON.stringify({ version: 1, run, at: new Date().toISOString(), ...changes })
    writeFileAtomicSync(path.join(worldDir, UNSAVED_FILE), text)
    log.log(`[unsaved] what was not saved yet is in ${UNSAVED_FILE}; the next start saves it`)
  })
}

// At the start, before anything else reads the database. Returns the id of this start, for keepUnsaved. Throws when the
// database does not take a write (the file stays for the next start), or when the file can neither be removed nor
// renamed.
export async function applyUnsaved({ worldDir, db, log = console }) {
  const file = path.join(worldDir, UNSAVED_FILE)
  removeTempFiles(worldDir, { match: name => name.endsWith(`-${UNSAVED_FILE}`) })
  const { changes, problem } = read(file)
  if (changes || problem) {
    const why = problem ?? (await use(changes, db, log))
    if (why) {
      const aside = `${file}.not-applied-${Date.now()}`
      fs.renameSync(file, aside)
      log.error(`[unsaved] ${UNSAVED_FILE} ${why}; it is kept as ${path.basename(aside)}`)
    } else {
      fs.rmSync(file)
    }
  }
  const run = randomUUID()
  await saveConfig(db, 'run', run)
  return run
}

const saveConfig = (db, key, value) => db('config').insert({ key, value }).onConflict('key').merge({ value })

// -> { changes }, { problem } or, without a file, neither
function read(file) {
  try {
    const changes = JSON.parse(fs.readFileSync(file, 'utf8'))
    const { version, at, blueprints, entities, config, users } = changes ?? {}
    const whole = [blueprints, entities, users].every(Array.isArray) && typeof config === 'object' && config
    if (version !== 1 || !(Date.parse(at) > 0) || !whole) throw new Error('not what it should hold')
    return { changes }
  } catch (err) {
    return err.code === 'ENOENT' ? {} : { problem: `could not be read (${err.code || briefError(err)})` }
  }
}

// Puts the changes into the database. Returns why the file is to be put aside, or nothing.
async function use(changes, db, log) {
  const run = (await db('config').where('key', 'run').first())?.value
  let fits = run !== undefined && run === changes.run
  for (const table of ROWS) {
    const { at } = await db(table).max('updatedAt as at').first()
    if (new Date(at) > new Date(changes.at)) fits = false
  }
  if (!fits) return 'was not used: the database is not as that end left it'

  // each change on its own, as in a save: one the database refuses does not hold back the others
  let failed = 0
  const attempt = async fn => {
    try {
      await fn()
    } catch {
      // is it the change, or the database? (this write changes nothing)
      await saveConfig(db, 'run', run)
      try {
        await fn()
      } catch (err) {
        failed++
        log.error(`[unsaved] a change could not be saved: ${briefError(err)}`)
      }
    }
  }
  for (const table of ROWS) {
    // (with the time of that end: a start that is cut off here can be made again)
    for (const row of changes[table]) await attempt(() => saveRow(db, table, row.id, row, changes.at))
  }
  for (const [key, value] of Object.entries(changes.config)) await attempt(() => saveConfig(db, key, value))
  for (const [id, values] of changes.users) {
    for (const [column, value] of Object.entries(values)) {
      await attempt(() =>
        db('users')
          .where('id', id)
          .update({ [column]: value })
      )
    }
  }
  if (failed) return `was used, but ${failed} of its changes could not be saved`
  const apps = changes.entities.filter(row => row.record).length
  const list = [
    `${changes.blueprints.length} blueprints`,
    `${apps} apps`,
    `${changes.entities.length - apps} apps removed`,
    ...Object.keys(changes.config),
    `${changes.users.length} users`,
  ]
  log.log(`[unsaved] saved now, from before the last end: ${list.join(', ')}`)
}
