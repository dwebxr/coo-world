// What an end by the script watchdog leaves unsaved (src/server/unsavedChanges.js): what the real network has not
// written yet goes into a file, and the next start puts it into a real SQLite database (as db.js opens it, its tables
// made as the migrations make them). The end itself is test/scriptWatchdog.test.js, all of it on a real server
// test/e2e/script-watchdog.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Knex from 'knex'
import { loadNetwork } from './lib/network.mjs'
import { appData, fixture } from './lib/persistenceFixture.mjs'
import { Storage } from '../src/server/Storage.js'
import { UNSAVED_FILE, applyUnsaved, keepUnsaved } from '../src/server/unsavedChanges.js'

const net = await loadNetwork()
const LONG_AGO = '2020-01-01T00:00:00.000Z'

async function sqlite(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unsaved-'))
  const db = Knex({
    client: 'better-sqlite3',
    connection: { filename: path.join(dir, 'db.sqlite') },
    useNullAsDefault: true,
  })
  t.after(async () => {
    await db.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  for (const name of ['entities', 'blueprints']) {
    await db.schema.createTable(name, table => {
      table.string('id').primary()
      table.text('data').notNullable()
      table.timestamp('createdAt').notNullable()
      table.timestamp('updatedAt').notNullable()
    })
  }
  await db.schema.createTable('config', table => {
    table.string('key').primary()
    table.text('value')
  })
  await db.schema.createTable('users', table => {
    table.string('id').primary()
    table.string('name').notNullable()
    table.string('avatar').nullable()
    table.integer('rank').notNullable().defaultTo(0)
  })
  // the last start's id: the one a file left by its end has
  await db('config').insert({ key: 'run', value: 'r1' })
  return { dir, db }
}
const logger = () => {
  const lines = []
  const add = line => lines.push(line)
  return { log: add, warn: add, error: add, lines }
}
const row = (id, data = {}, at = LONG_AGO) => ({
  id,
  data: JSON.stringify({ id, ...data }),
  createdAt: at,
  updatedAt: at,
})
const names = dir => fs.readdirSync(dir).filter(name => !name.startsWith('db.sqlite'))
// a database that takes no write, so that what the network means to save stays unsaved
const refusing = () => () => ({
  insert: () => ({ onConflict: () => ({ merge: () => Promise.reject(new Error('refused')) }) }),
  where: () => ({
    delete: () => Promise.reject(new Error('refused')),
    update: () => Promise.reject(new Error('refused')),
  }),
})
const storageOf = dir => new Storage(path.join(dir, 'storage.json'))

test('what was not saved at such an end is in the database after the next start, once', { timeout: 60000 }, async t => {
  t.mock.method(console, 'error', () => {})
  const { dir, db } = await sqlite(t)
  await db('blueprints').insert([row('bp', { version: 0 }), row('kept', { version: 7 })])
  await db('entities').insert([row('app'), row('gone'), row('old-id'), row('kept')])
  await db('config').insert({ key: 'version', value: '20' })
  await db('users').insert([
    { id: 'u1', name: 'before', rank: 0 },
    { id: 'u2', name: 'kept', rank: 1 },
  ])

  const { network, world } = fixture(t, { net, db: refusing() })
  network.markBlueprintDirty({ id: 'bp', version: 1, script: 'asset://new.js' })
  network.markBlueprintDirty({ id: 'bp2', version: 0 })
  network.markAppDirty({ ...appData(), position: [1, 2, 3] })
  network.markAppDeleted('gone')
  network.dirtyApps.set('new-id', {
    revision: ++network.persistenceRevision,
    record: { id: 'new-id', data: '{"id":"new-id"}' },
    replaces: 'old-id',
  })
  world.settings.title = 'Changed'
  network.spawn = { position: [4, 5, 6], quaternion: [0, 0, 0, 1] }
  network.userRows().intend('u1', { name: 'after', rank: 2 })
  await network.userRows().idle()

  const said = logger()
  keepUnsaved({ worldDir: dir, run: 'r1', network, storage: storageOf(dir), log: said })
  assert.deepEqual(names(dir), [UNSAVED_FILE])
  const kept = fs.readFileSync(path.join(dir, UNSAVED_FILE))
  assert.match(said.lines.join('\n'), /unsaved-changes\.json/)

  const next = logger()
  const run = await applyUnsaved({ worldDir: dir, db, log: next })
  assert.deepEqual(names(dir), [], 'the file is gone')
  assert.match(next.lines.join('\n'), /2 blueprints, 2 apps, 1 apps removed, spawn, settings, 1 users/)

  const data = async (table, id) => JSON.parse((await db(table).where('id', id).first()).data)
  assert.deepEqual(await data('blueprints', 'bp'), { id: 'bp', version: 1, script: 'asset://new.js' })
  assert.deepEqual(await data('blueprints', 'kept'), { id: 'kept', version: 7 })
  assert.equal((await db('blueprints').where('id', 'bp').first()).createdAt, LONG_AGO)
  assert.deepEqual((await data('entities', 'app')).position, [1, 2, 3])
  assert.deepEqual((await db('blueprints').select('id').orderBy('id')).map(item => item.id).join(), 'bp,bp2,kept')
  assert.deepEqual((await db('entities').select('id').orderBy('id')).map(item => item.id).join(), 'app,kept,new-id')
  const config = Object.fromEntries((await db('config')).map(item => [item.key, item.value]))
  assert.equal(config.version, '20')
  assert.deepEqual(JSON.parse(config.spawn).position, [4, 5, 6])
  assert.equal(JSON.parse(config.settings).title, 'Changed')
  assert.deepEqual(await db('users').select('id', 'name', 'rank').orderBy('id'), [
    { id: 'u1', name: 'after', rank: 2 },
    { id: 'u2', name: 'kept', rank: 1 },
  ])
  assert.equal(config.run, run)
  assert.notEqual(run, 'r1')

  // the same file again (out of a backup, say), when the world has gone on in ways that leave no time behind
  await db('entities').where('id', 'app').delete()
  await db('users').where('id', 'u1').update({ rank: 0 })
  fs.writeFileSync(path.join(dir, UNSAVED_FILE), kept)
  await applyUnsaved({ worldDir: dir, db, log: next })
  assert.equal(await db('entities').where('id', 'app').first(), undefined)
  assert.equal((await db('users').where('id', 'u1').first()).rank, 0)
  assert.equal(asideOf(dir).length, 1)
  assert.match(next.lines.at(-1), /is not as that end left it/)
})

test('an app on its way to another id is kept as one change', { timeout: 60000 }, async t => {
  const { network } = fixture(t, { net, db: refusing() })
  // its old row's removal is queued while the app is torn down, and taken back after that (rekeyApp)
  network.markAppDirty({ ...appData(), id: 'new-id' })
  network.dirtyApps.get('new-id').replaces = 'old-id'
  network.markAppDeleted('old-id')
  network.markAppDeleted('gone')
  assert.deepEqual(
    network.unsaved().entities.map(item => [item.id, item.record === null, item.replaces]),
    [
      ['new-id', false, 'old-id'],
      ['gone', true, undefined],
    ]
  )
})

test('with everything saved there is no file, and a start without one does nothing', { timeout: 60000 }, async t => {
  const { dir, db } = await sqlite(t)
  const { network } = fixture(t, { net })
  const said = logger()
  keepUnsaved({ worldDir: dir, network, storage: storageOf(dir), log: said })
  const run = await applyUnsaved({ worldDir: dir, db, log: said })
  assert.deepEqual(names(dir), [])
  assert.deepEqual(said.lines, [])
  assert.deepEqual(await db('config'), [{ key: 'run', value: run }])
})

test('script storage is written at once, also when a write of it was under way', { timeout: 60000 }, async t => {
  const { dir } = await sqlite(t)
  const { network } = fixture(t, { net })
  const held = { ...fs.promises, open: () => new Promise(() => {}) }
  const storage = new Storage(path.join(dir, 'storage.json'), { fs: held })
  storage.set('a', 1)
  storage.write()
  assert.equal(storage.dirty, false)
  keepUnsaved({ worldDir: dir, network, storage, log: logger() })
  assert.equal(storageOf(dir).get('a'), 1)
  storage.set('b', 2)
  keepUnsaved({ worldDir: dir, network, storage, log: logger() })
  assert.equal(storageOf(dir).get('b'), 2)
  assert.deepEqual(names(dir), ['storage.json'])
})

test('a write that fails at the end is said, does not throw, and does not keep the other from being made', t => {
  const { network } = fixture(t, { net })
  network.markBlueprintDirty({ id: 'bp', version: 1 })
  const said = logger()
  const storage = {
    saveNow() {
      throw new Error('no room')
    },
  }
  keepUnsaved({ worldDir: '/no/such/folder', network, storage, log: said })
  assert.match(said.lines.join('\n'), /no room[^]*ENOENT/)
  network.unsaved = () => {
    throw new Error('not that either')
  }
  keepUnsaved({ worldDir: '/no/such/folder', network, storage, log: said })
  assert.match(said.lines.at(-1), /not that either/)
})

const file = (dir, changes) => {
  const text =
    typeof changes === 'string'
      ? changes
      : JSON.stringify({
          version: 1,
          run: 'r1',
          at: '2024-05-05T00:00:00.000Z',
          blueprints: [],
          entities: [],
          config: {},
          users: [],
          ...changes,
        })
  fs.writeFileSync(path.join(dir, UNSAVED_FILE), text)
  return text
}
const asideOf = dir => names(dir).filter(name => name.startsWith(`${UNSAVED_FILE}.not-applied-`))

const record = id => ({ id, record: { id, data: JSON.stringify({ id }) } })
// `db`, where `fail` says what becomes of the nth write to a table, if not what it should
const failing = (db, fail) => {
  const counts = {}
  return table => ({
    max: name => db(table).max(name),
    where: (...args) => db(table).where(...args),
    insert: row => ({
      onConflict: key => ({
        merge: values =>
          fail(table, (counts[table] = (counts[table] ?? 0) + 1)) ??
          db(table).insert(row).onConflict(key).merge(values),
      }),
    }),
  })
}

test('a start cut off in the middle of it does it again at the next one', { timeout: 60000 }, async t => {
  const { dir, db } = await sqlite(t)
  file(dir, { blueprints: [record('a'), record('b')] })
  await new Promise(cut => {
    const db2 = failing(db, (table, n) => (table === 'blueprints' && n === 2 ? new Promise(cut) : undefined))
    applyUnsaved({ worldDir: dir, db: db2, log: logger() })
  })
  assert.equal((await db('blueprints')).length, 1)
  await applyUnsaved({ worldDir: dir, db, log: logger() })
  assert.deepEqual((await db('blueprints')).map(item => item.id).sort(), ['a', 'b'])
  assert.deepEqual(names(dir), [])
})

test('a database that fails in the middle of it ends the start, and the next one does it again', async t => {
  const { dir, db } = await sqlite(t)
  file(dir, { blueprints: [record('a'), record('b')] })
  let gone = false
  const db2 = failing(db, (table, n) => {
    gone ||= table === 'blueprints' && n === 2
    return gone ? Promise.reject(new Error('gone')) : undefined
  })
  await assert.rejects(applyUnsaved({ worldDir: dir, db: db2, log: logger() }), /gone/)
  assert.deepEqual(names(dir), [UNSAVED_FILE])
  await applyUnsaved({ worldDir: dir, db, log: logger() })
  assert.equal((await db('blueprints')).length, 2)
  assert.deepEqual(names(dir), [])
})

test('a change that fails once is tried again', async t => {
  const { dir, db } = await sqlite(t)
  file(dir, { blueprints: [record('a'), record('b')] })
  const once = (table, n) => (table === 'blueprints' && n === 1 ? Promise.reject(new Error('busy')) : undefined)
  const said = logger()
  await applyUnsaved({ worldDir: dir, db: failing(db, once), log: said })
  assert.equal((await db('blueprints')).length, 2)
  assert.deepEqual(names(dir), [])
  assert.equal(said.lines.length, 1)
})

test('changes older than the last save of the database are put aside, not saved over it', async t => {
  const { dir, db } = await sqlite(t)
  await db('entities').insert(row('app', { n: 'newer' }, '2024-05-05T00:00:00.001Z'))
  const text = file(dir, { entities: [{ id: 'app', record: { id: 'app', data: '{"id":"app","n":"older"}' } }] })
  const said = logger()
  await applyUnsaved({ worldDir: dir, db, log: said })
  assert.equal(JSON.parse((await db('entities').first()).data).n, 'newer')
  const [aside] = asideOf(dir)
  assert.equal(fs.readFileSync(path.join(dir, aside), 'utf8'), text)
  assert.deepEqual(names(dir), [aside])
  assert.match(said.lines.join('\n'), /is not as that end left it/)
})

test('changes are not used on a database without the id of the server that kept them', async t => {
  const { dir, db } = await sqlite(t)
  await db('config').delete()
  file(dir, { run: undefined, blueprints: [record('a')] })
  await applyUnsaved({ worldDir: dir, db, log: logger() })
  assert.equal((await db('blueprints')).length, 0)
  assert.equal(asideOf(dir).length, 1)
})

test('a file that is not what it should be is put aside, and the start goes on', async t => {
  const { dir, db } = await sqlite(t)
  for (const [i, text] of ['', '{"version":1', '[]', 'null', '{"version":2}'].entries()) {
    file(dir, text)
    const said = logger()
    await applyUnsaved({ worldDir: dir, db, log: said })
    assert.equal(asideOf(dir).length, i + 1, text)
    assert.ok(!names(dir).includes(UNSAVED_FILE), text)
    assert.equal(said.lines.length, 1, text)
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.equal((await db('entities')).length, 0)
})

test('a change the database refuses does not hold back the others, and the file is put aside', async t => {
  const { dir, db } = await sqlite(t)
  file(dir, {
    blueprints: [
      { id: 'bad', record: { id: 'bad', data: null } },
      null,
      { id: 'good', record: { id: 'good', data: '{}' } },
    ],
    users: [['u1', { name: null, rank: 2 }]],
    config: { spawn: '{}' },
  })
  await db('users').insert({ id: 'u1', name: 'before' })
  const said = logger()
  await applyUnsaved({ worldDir: dir, db, log: said })
  assert.deepEqual(
    (await db('blueprints')).map(item => item.id),
    ['good']
  )
  assert.equal((await db('config').where('key', 'spawn').first()).value, '{}')
  assert.deepEqual(await db('users').select('name', 'rank'), [{ name: 'before', rank: 2 }])
  assert.equal(asideOf(dir).length, 1)
  assert.match(said.lines.join('\n'), /3 of its changes/)
})

test('what a write that was cut off left behind goes at the next start', async t => {
  const { dir, db } = await sqlite(t)
  fs.writeFileSync(path.join(dir, `~tmp-0123456789ab-${UNSAVED_FILE}`), '{"vers')
  await applyUnsaved({ worldDir: dir, db, log: logger() })
  assert.deepEqual(names(dir), [])
})

test('index.js: what was left unsaved is saved before the clean-up looks what the world uses, and before it loads', () => {
  const source = fs.readFileSync(new URL('../src/server/index.js', import.meta.url), 'utf8')
  const steps = ['getDB({', 'applyUnsaved({', 'cleaner.init({', 'new Storage(', 'world.init({']
  const at = steps.map(step => source.indexOf(step))
  assert.ok(at.every(index => index > 0))
  assert.deepEqual(
    at.toSorted((a, b) => a - b),
    at
  )
})
