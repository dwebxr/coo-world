// scripts/coo-entrypoint.sh, the Docker image's entry point, run as it is: the real file, with `sh` and `dash`, the
// real `node` running the real scripts/coo-world-folder.mjs (the decision on the world folder), the real `mkdir`,
// `printf`, `chmod` and `find` traversal. What a test that is not root cannot do is stood in for
// (test/lib/entrypointStub.mjs): `id -u` says what the test wants (0 for the root branch); the command is only
// recorded, and so is `su-exec` but for its `test` checks and its `node` questions (the settings, read as the
// server's user), which run as the test user; `chown -h 1001:1001` is
// recorded and done as `chgrp -h` to the test's own group; and `find` is the real find with 1001 meaning the test's
// own uid and gid. So "not 1001:1001's" is here "in another group of the test user", and the uid side of the test is
// never "not theirs". `node` is the real node, with the image's path /app/scripts/coo-world-folder.mjs mapped to this
// checkout's; it reads the .env files of the working directory as the server does (the real dotenv-flow), so every
// run here has the sandbox as its working directory, where a test may put a `.env`.
//
// The script reaches folders outside /app through `..` in WORLD (path.join('/app/', '../tmp/x') is /tmp/x), so it
// needs no switch for tests, and nothing here touches /app: the refused folders are refused before anything is
// looked at, and the branches that would touch /app/world are the ones that do not (empty WORLD, not root). The temp
// folders are named by their real path (on macOS /var is a link to /private/var, and /var is a system tree).
//
// NOT covered here (only the image run in CI shows them, scripts/image-check.mjs --model=nonroot): BusyBox ash and
// BusyBox find, chown, chmod, test and su-exec themselves; a real change of owner; a uid that is not the test user's;
// -xdev on a real mount point (making one needs root). test/worldFolder.test.js has the decision's own cases.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { SETTING_NAMES } from '../scripts/lib/worldFolder.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const script = path.join(root, 'scripts/coo-entrypoint.sh')
const stub = path.join(root, 'test/lib/entrypointStub.mjs')
const cli = path.join(root, 'scripts/coo-world-folder.mjs')
const STUBS = ['id', 'su-exec', 'chown', 'chmod', 'find', 'coo-test-command']
const SYSTEM_TREES = ['/bin', '/sbin', '/lib', '/lib64', '/usr', '/etc', '/dev', '/proc', '/sys', '/run', '/root']
const underSystemTree = folder =>
  [...SYSTEM_TREES, '/home', '/boot', '/var', '/opt'].some(tree => folder === tree || folder.startsWith(`${tree}/`))
// the command the entrypoint is given, with words a shell would split, expand or take for options
const COMMAND = ['coo-test-command', 'build/index.js', 'two words', '', '-x', "it's", '*', '$HOME', 'line\nbreak', '--']

// a skip on a platform that cannot run these; in CI (Linux) nothing may be skipped
function skipReason() {
  if (process.platform === 'win32') return 'needs a POSIX shell'
  if (process.getuid() === 0) return 'runs as root: the stand-ins assume a user that cannot change owners'
  return null
}
function skipOrFail(t, reason) {
  if (process.env.CI) assert.fail(reason)
  t.skip(reason)
}

const available = shell => spawnSync(shell, ['-c', 'exit 0']).status === 0
const SHELLS = ['sh', 'dash']

// A temp folder, by its real path, with the stand-ins on a PATH of their own, before the real node and the system's
// tools.
function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coo-entrypoint-')))
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  for (const name of STUBS) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${stub}" ${name} "$@"\n`, {
      mode: 0o755,
    })
  }
  fs.writeFileSync(
    path.join(bin, 'node'),
    [
      '#!/bin/sh',
      'if [ "$1" = /app/scripts/coo-world-folder.mjs ]; then',
      '  shift',
      `  set -- "${cli}" "$@"`,
      'fi',
      `exec "${process.execPath}" "$@"`,
      '',
    ].join('\n'),
    { mode: 0o755 }
  )
  const calls = () => {
    const file = path.join(dir, 'calls.jsonl')
    if (!fs.existsSync(file)) return []
    return fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
  }
  const PATH = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter)
  // `world` set to undefined leaves WORLD out of the environment. `dotenv`: the text of the `.env` file in the
  // working directory (none when null); `extra`: more of the environment (DB_URI).
  const run = (
    shell,
    { world, uid = 0, chown = 'apply', chmod = 'real', args = COMMAND, dotenv = null, extra = {} } = {}
  ) => {
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const env = { PATH, STUB_DIR: dir, STUB_UID: String(uid), STUB_CHOWN: chown, STUB_CHMOD: chmod, HOME: dir }
    if (world !== undefined) env.WORLD = world
    Object.assign(env, extra)
    const envFile = path.join(dir, '.env')
    if (dotenv === null) fs.rmSync(envFile, { force: true })
    else fs.writeFileSync(envFile, dotenv)
    const out = spawnSync(shell, [script, ...args], { encoding: 'utf8', env, cwd: dir, timeout: 30_000 })
    // a question about the settings: its PATH is shown as `…`, and what it got on standard input is kept apart
    const raw = calls()
    const shown = raw.map(call => {
      // (the helper in the command's own place, as the stand-in for su-exec tells a question from a command)
      const isAsked =
        call[0] === 'su-exec' &&
        call[2] === 'env' &&
        call[3] === '-i' &&
        (call[4] ?? '').startsWith('PATH=') &&
        call[5] === 'node' &&
        call[6] === '/app/scripts/coo-world-folder.mjs'
      if (!isAsked) return call
      assert.equal(call[4], `PATH=${PATH}`)
      return [...call.slice(0, 4), '…', ...call.slice(5)]
    })
    const stdinFile = path.join(dir, 'stdin.jsonl')
    const settings = !fs.existsSync(stdinFile)
      ? []
      : fs
          .readFileSync(stdinFile, 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
          .map(text => {
            // every record ends in a NUL character, and the last one is the end record
            assert.ok(text.endsWith('end\0') && (text.length === 4 || text.at(-5) === '\0'), JSON.stringify(text))
            return text.split('\0').slice(0, -2)
          })
    fs.rmSync(stdinFile, { force: true })
    const envFile2 = path.join(dir, 'env.json')
    const commandEnv = fs.existsSync(envFile2) ? JSON.parse(fs.readFileSync(envFile2, 'utf8')) : null
    fs.rmSync(envFile2, { force: true })
    return { status: out.status, stdout: out.stdout, stderr: out.stderr, calls: shown, raw, settings, commandEnv }
  }
  return { dir, run, remove: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

// WORLD for a folder outside /app, the way the server would reach it: path.join('/app/', '..' + absolute)
const worldFor = folder => `..${folder}`

// Two groups of the test user: its own (standing for 1001) and another one it may give its files (standing for
// "not 1001's"). null when the user is in one group only.
function groups(probeDir) {
  const own = process.getgid()
  const probe = path.join(probeDir, 'probe')
  fs.writeFileSync(probe, '')
  try {
    for (const gid of process.getgroups()) {
      if (gid === own) continue
      if (spawnSync('chgrp', [String(gid), probe]).status === 0) return { own, other: gid }
    }
    return null
  } finally {
    fs.rmSync(probe)
  }
}
const groupOf = file => fs.lstatSync(file).gid
const setGroup = (file, gid) => assert.equal(spawnSync('chgrp', ['-h', String(gid), file]).status, 0, file)

// A world folder with entries in both groups, a link out of it to a file and one to a folder, and a name with a line
// break; the folder's own name has a space and begins with a dash.
function makeWorld(base, { own, other }) {
  const world = path.join(base, '-my world')
  const outside = path.join(base, 'outside')
  fs.mkdirSync(path.join(world, 'assets'), { recursive: true })
  fs.mkdirSync(outside)
  const entries = {
    world,
    db: path.join(world, 'db.sqlite'),
    assets: path.join(world, 'assets'),
    theirs: path.join(world, 'assets', 'theirs.glb'),
    notTheirs: path.join(world, 'assets', 'root-wrote-this.glb'),
    newline: path.join(world, 'two\nlines'),
    linkToFile: path.join(world, 'link-out'),
    linkToFolder: path.join(world, 'folder-out'),
    secret: path.join(outside, 'secret'),
    inner: path.join(outside, 'inner'),
  }
  for (const file of [entries.db, entries.theirs, entries.notTheirs, entries.newline, entries.secret, entries.inner]) {
    fs.writeFileSync(file, 'x')
  }
  fs.symlinkSync(entries.secret, entries.linkToFile)
  fs.symlinkSync(outside, entries.linkToFolder)
  for (const file of [base, world, entries.assets, entries.theirs, entries.linkToFolder]) setGroup(file, own)
  for (const file of [entries.db, entries.notTheirs, entries.newline, entries.linkToFile, outside]) {
    setGroup(file, other)
  }
  setGroup(entries.secret, other)
  setGroup(entries.inner, other)
  return entries
}

const names = (calls, stand) => calls.filter(call => call[0] === stand).map(call => call.slice(1))
// Started as root, the entrypoint reads the server's settings as 1001:1001: `su-exec 1001:1001 env -i PATH=… node
// /app/scripts/coo-world-folder.mjs --world|--database -- <the command>`, with the settings on that command's
// standard input. A run's calls show such a question with `…` in place of its PATH; what it was given on standard
// input is in the run's `settings` (one list of `NAME=value` records per question). `asked` is those questions, in
// order, from the helper's path on; `suExec` is everything else it ran through su-exec (its `test` checks, and the
// command).
const HELPER = '/app/scripts/coo-world-folder.mjs'
const AS_SERVICE = ['1001:1001', 'env', '-i', '…', 'node']
const isQuestion = args => AS_SERVICE.every((word, i) => args[i] === word)
const suExec = calls => names(calls, 'su-exec').filter(args => !isQuestion(args))
const asked = calls =>
  names(calls, 'su-exec')
    .filter(isQuestion)
    .map(args => args.slice(AS_SERVICE.length))
const ID = ['id', '-u']
const question = (which, command = COMMAND) => [HELPER, which, '--', ...command]
const worldAsked = (command = COMMAND) => ['su-exec', ...AS_SERVICE, ...question('--world', command)]
// what is asked, and nothing more, before a WORLD is refused: who this runs as and, as root, the WORLD as 1001:1001
const beforeRefusal = uid => (uid === 0 ? [ID, worldAsked()] : [ID])
// the two lines the root branch prints, and the checks it makes as 1001:1001 before it runs the command
const lines = (dir, given, modes) =>
  `[entrypoint] entries given to 1001:1001 under ${dir}: ${given}\n` +
  `[entrypoint] entries given u+rw (files) or u+rwx (folders) under ${dir}: ${modes}\n`
// (`dbDir`: the folder of the file the database really is, where SQLite keeps its journal)
const checks = (dir, db = null, dbDir = dir) => [
  ['1001:1001', 'test', '-w', dir],
  ['1001:1001', 'test', '-x', dir],
  ...(db
    ? [
        ['1001:1001', 'test', '-r', db],
        ['1001:1001', 'test', '-w', db],
        ['1001:1001', 'test', '-w', dbDir],
        ['1001:1001', 'test', '-x', dbDir],
      ]
    : []),
]
const modeOf = file => fs.statSync(file).mode & 0o7777
const notRoot = (uid, dir) =>
  `[entrypoint] started as uid ${uid}, not as root: nothing under ${dir} changes owner, and the command runs as that user\n`
const postgresLine = (dir, who = '1001:1001') =>
  `[entrypoint] DB_URI names a PostgreSQL database: whether ${who} can read and write ${dir}/db.sqlite is not checked (the server does not open it)\n`
// a sandbox whose temp folder is not under a system tree (where every world would be refused), or a reason
function usableBox() {
  const box = sandbox()
  if (underSystemTree(box.dir)) {
    box.remove()
    return { reason: `the temp folder ${box.dir} is under a system tree: set TMPDIR elsewhere` }
  }
  return { box }
}

test('the entrypoint: POSIX sh syntax, with sh and dash', t => {
  const reason = skipReason()
  if (reason) return skipOrFail(t, reason)
  assert.match(fs.readFileSync(script, 'utf8'), /^#!\/bin\/sh\n/)
  for (const shell of SHELLS) {
    if (!available(shell)) return skipOrFail(t, `${shell} is not installed`)
    const out = spawnSync(shell, ['-n', script], { encoding: 'utf8' })
    assert.equal(out.status, 0, `${shell} -n: ${out.stderr}`)
  }
})

for (const shell of SHELLS) {
  test(`the entrypoint (${shell}): an empty or missing WORLD runs the command at once, and never as root`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const box = sandbox()
    try {
      for (const world of [undefined, '']) {
        // started as root: nothing is made, given or checked, and the command goes through su-exec all the same
        const out = box.run(shell, { world })
        assert.equal(out.status, 0, out.stderr)
        assert.deepEqual(out.calls, [ID, worldAsked(), ['su-exec', '1001:1001', ...COMMAND]])
        assert.equal(out.stdout, '')
        assert.equal(out.stderr, '')
        // started as another user: the command itself, with its arguments as they were
        const asOther = box.run(shell, { world, uid: 2000 })
        assert.equal(asOther.status, 0, asOther.stderr)
        assert.deepEqual(asOther.calls, [ID, COMMAND])
        assert.equal(asOther.stdout, '')
        assert.equal(asOther.stderr, '')
      }
      const none = box.run(shell, { world: 'world', args: [] })
      assert.equal(none.status, 1)
      assert.equal(none.stderr, '[entrypoint] no command to run\n')
      assert.deepEqual(none.calls, [])
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): /, /app, the image's code and the system trees are refused, whoever starts it`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      // a link on the way into a system tree (the decision is made on the resolved folder)
      const viaLink = path.join(box.dir, 'world')
      fs.mkdirSync(viaLink)
      fs.symlinkSync('/usr/local', path.join(viaLink, 'link'))
      const real = folder => (fs.existsSync(folder) ? fs.realpathSync(folder) : folder)
      const refused = [
        ['..', '/'],
        ['../..', '/'],
        ['.', '/app'],
        ['./', '/app'],
        ['world/..', '/app'],
        ['build', '/app/build'],
        ['build/', '/app/build'],
        ['/build', '/app/build'],
        ['world/../build/world', '/app/build/world'],
        ['node_modules', '/app/node_modules'],
        ['node_modules/.cache/world', '/app/node_modules/.cache/world'],
        ['src', '/app/src'],
        ['src/world', '/app/src/world'],
        ['scripts', '/app/scripts'],
        ['scripts/lib', '/app/scripts/lib'],
        ['../app/build', '/app/build'],
        // (refused by their place as written, before anything is looked at: the folder named is the written one)
        ['../usr/local/bin', '/usr/local/bin'],
        ['../etc', '/etc'],
        ['../var/lib/world', '/var/lib/world'],
        ['../home/world', '/home/world'],
        ['../tmp', '/tmp'],
        // (refused by where a link leads: the folder named is the resolved one)
        [`..${viaLink}/link/bin`, real('/usr/local/bin')],
      ]
      for (const [world, dir] of refused) {
        for (const uid of [0, 2000]) {
          const out = box.run(shell, { world, uid })
          assert.equal(out.status, 1, `${world}: ${out.stderr}`)
          const said = `[entrypoint] refused: WORLD=${JSON.stringify(world)} resolves to ${dir ?? ''}`
          assert.ok(out.stderr.startsWith(said), `${world}: ${out.stderr}`)
          assert.match(
            out.stderr,
            /\n\[entrypoint\] not starting: WORLD names no folder that may be given to 1001:1001 \(why: above\)\n$/
          )
          // refused before anything is made, given or run
          assert.deepEqual(out.calls, beforeRefusal(uid), world)
          assert.equal(out.stdout, '')
        }
      }
      // what is next to them is not refused (started as another user, so nothing is touched)
      for (const [world, dir] of [
        ['world', '/app/world'],
        ['buildx', '/app/buildx'],
        ['build-cache', '/app/build-cache'],
        ['srcs', '/app/srcs'],
        ['app', '/app/app'],
        ['-rf', '/app/-rf'],
        ['/usr', '/app/usr'],
        ['../data', '/data'],
        ['../application', '/application'],
        ['../mnt/world', `${real('/mnt')}/world`],
      ]) {
        const out = box.run(shell, { world, uid: 2000 })
        assert.equal(out.status, 0, `${world}: ${out.stderr}`)
        assert.equal(
          out.stdout,
          `[entrypoint] started as uid 2000, not as root: nothing under ${dir} changes owner, and the command runs as that user\n`
        )
        assert.deepEqual(out.calls, [['id', '-u'], COMMAND], world)
      }
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): started as root, it gives what is not 1001's to 1001, with read and write, and runs the command through su-exec`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const ids = groups(box.dir)
      if (!ids) return skipOrFail(t, 'the test user is in one group only: no entry can be made "not theirs"')
      const base = path.join(box.dir, 'base')
      fs.mkdirSync(base)
      const world = makeWorld(base, ids)
      // modes root could live with: a database the owner may only read, a folder it may not write
      fs.chmodSync(world.db, 0o400)
      fs.chmodSync(world.assets, 0o500)
      // (path.join on the server's side: /app/ joined to `..<folder>`)
      const out = box.run(shell, { world: worldFor(world.world) })
      assert.equal(out.status, 0, out.stderr)
      assert.equal(out.stderr, '')
      assert.equal(out.stdout, lines(world.world, 4, 2))

      // find: from the world folder, on its own file system
      const finds = names(out.calls, 'find')
      const owners = ['-xdev', '(', '!', '-user', '1001', '-o', '!', '-group', '1001', ')']
      const modes = ['-xdev', '(', '-type', 'f', '!', '-perm', '-600', '-o', '-type', 'd', '!', '-perm', '-700', ')']
      const count = ['-exec', 'printf', '.%.0s', '{}', '+']
      assert.deepEqual(finds, [
        // owners: counted, changed, counted again
        [world.world, ...owners, ...count],
        [world.world, ...owners, '-exec', 'chown', '-h', '1001:1001', '{}', '+'],
        [world.world, ...owners, ...count],
        // modes: counted, files, folders, counted again
        [world.world, ...modes, ...count],
        [world.world, '-xdev', '-type', 'f', '!', '-perm', '-600', '-exec', 'chmod', 'u+rw', '{}', '+'],
        [world.world, '-xdev', '-type', 'd', '!', '-perm', '-700', '-exec', 'chmod', 'u+rwx', '{}', '+'],
        [world.world, ...modes, ...count],
      ])

      // chown: always -h, always 1001:1001, and only for what was not theirs: the links themselves, nothing they
      // point to, and nothing in a folder a link points to
      const chowns = names(out.calls, 'chown')
      for (const args of chowns) assert.deepEqual(args.slice(0, 2), ['-h', '1001:1001'])
      assert.deepEqual(
        chowns.flatMap(args => args.slice(2)).sort(),
        [world.db, world.notTheirs, world.linkToFile, world.newline].sort()
      )
      // chmod: only the file and the folder that lacked it, never a link
      assert.deepEqual(names(out.calls, 'chmod'), [
        ['u+rw', world.db],
        ['u+rwx', world.assets],
      ])
      assert.equal(modeOf(world.db), 0o600)
      assert.equal(modeOf(world.assets), 0o700)

      // what that did, as the stand-in does it: everything in the world is "1001's", outside nothing changed
      for (const file of [world.world, world.db, world.assets, world.theirs, world.notTheirs, world.newline]) {
        assert.equal(groupOf(file), ids.own, file)
      }
      assert.equal(groupOf(world.linkToFile), ids.own)
      assert.equal(groupOf(world.secret), ids.other, 'the file a link points to is not changed')
      assert.equal(groupOf(world.inner), ids.other, 'a folder a link points to is not entered')
      assert.equal(groupOf(path.dirname(world.secret)), ids.other)

      // then, as 1001:1001: the folder and db.sqlite; then the command, with its arguments as they were
      assert.deepEqual(suExec(out.calls), [...checks(world.world, world.db), ['1001:1001', ...COMMAND]])
      assert.equal(names(out.calls, 'coo-test-command').length, 0, 'nothing runs it before su-exec')
      assert.deepEqual(out.calls[0], ['id', '-u'])

      // a second start: nothing left to give, and it says 0 twice
      const again = box.run(shell, { world: worldFor(world.world) })
      assert.equal(again.status, 0, again.stderr)
      assert.equal(again.stdout, lines(world.world, 0, 0))
      assert.deepEqual(names(again.calls, 'chown'), [])
      assert.deepEqual(names(again.calls, 'chmod'), [])
      assert.equal(names(again.calls, 'find').length, 2, 'counted once each')
      assert.deepEqual(again.calls.at(-1), ['su-exec', '1001:1001', ...COMMAND])

      // one file root wrote later under a folder that is already theirs is found on the next start
      setGroup(world.theirs, ids.other)
      const mixed = box.run(shell, { world: worldFor(world.world) })
      assert.equal(mixed.stdout, lines(world.world, 1, 0))
      assert.deepEqual(names(mixed.calls, 'chown'), [['-h', '1001:1001', world.theirs]])
      assert.equal(groupOf(world.theirs), ids.own)
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): a world that is a link is taken as the folder it leads to`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const ids = groups(box.dir)
      if (!ids) return skipOrFail(t, 'the test user is in one group only: no entry can be made "not theirs"')
      const data = path.join(box.dir, 'data')
      fs.mkdirSync(data)
      fs.writeFileSync(path.join(data, 'db.sqlite'), 'x')
      setGroup(data, ids.other)
      setGroup(path.join(data, 'db.sqlite'), ids.other)
      const link = path.join(box.dir, 'world-link')
      fs.symlinkSync(data, link)
      setGroup(link, ids.own)
      const out = box.run(shell, { world: worldFor(link) })
      assert.equal(out.status, 0, out.stderr)
      // the data folder is what is given away and checked; the link is left as it is
      assert.equal(out.stdout, lines(data, 2, 0))
      assert.deepEqual(names(out.calls, 'chown'), [['-h', '1001:1001', data, path.join(data, 'db.sqlite')]])
      assert.equal(groupOf(data), ids.own)
      assert.deepEqual(suExec(out.calls), [...checks(data, path.join(data, 'db.sqlite')), ['1001:1001', ...COMMAND]])
      // and a world that does not exist yet below such a link is made in the data folder
      const nested = box.run(shell, { world: worldFor(path.join(link, 'new', 'world')) })
      assert.equal(nested.status, 0, nested.stderr)
      assert.ok(fs.statSync(path.join(data, 'new', 'world')).isDirectory())
      assert.match(nested.stdout, new RegExp(`under ${data.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/new/world: `))
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): a server that could not read and write its database is not started`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      // db.sqlite is a link to a read-only file outside the world: neither owner nor mode is changed there
      const world = path.join(box.dir, 'world')
      fs.mkdirSync(world)
      const elsewhere = path.join(box.dir, 'elsewhere.sqlite')
      fs.writeFileSync(elsewhere, 'x')
      fs.chmodSync(elsewhere, 0o400)
      fs.symlinkSync(elsewhere, path.join(world, 'db.sqlite'))
      const out = box.run(shell, { world: worldFor(world) })
      assert.equal(out.status, 1)
      assert.ok(
        out.stderr.endsWith(`[entrypoint] 1001:1001 cannot read and write ${world}/db.sqlite; not starting\n`),
        out.stderr
      )
      assert.deepEqual(suExec(out.calls), checks(world, path.join(world, 'db.sqlite')).slice(0, 4))
      assert.equal(modeOf(elsewhere), 0o400)
      // db.sqlite is a link to a file that can be written, in a folder that cannot: SQLite could not keep its
      // journal beside it, so the database would load and nothing would be saved
      fs.rmSync(path.join(world, 'db.sqlite'))
      const locked = path.join(box.dir, 'locked')
      fs.mkdirSync(locked)
      fs.writeFileSync(path.join(locked, 'world.sqlite'), 'x')
      fs.symlinkSync(path.join(locked, 'world.sqlite'), path.join(world, 'db.sqlite'))
      fs.chmodSync(locked, 0o500)
      try {
        const kept = box.run(shell, { world: worldFor(world) })
        assert.equal(kept.status, 1)
        assert.ok(
          kept.stderr.endsWith(
            `[entrypoint] 1001:1001 cannot write or search ${locked}, the folder of the database (${world}/db.sqlite): SQLite keeps its journal there; not starting\n`
          ),
          kept.stderr
        )
        assert.deepEqual(
          suExec(kept.calls),
          checks(world, path.join(world, 'db.sqlite'), locked).slice(0, 5),
          'it stopped at the folder: the server was not started'
        )
      } finally {
        fs.chmodSync(locked, 0o700)
      }
      // ... and in a folder that can: started
      const fine = box.run(shell, { world: worldFor(world) })
      assert.equal(fine.status, 0, fine.stderr)
      // a folder whose name ends in a newline, locked, beside one of the same name without it, open: the check is
      // of the folder the database is in (a command substitution would have dropped the newline)
      fs.rmSync(path.join(world, 'db.sqlite'))
      const open = path.join(box.dir, 'ends')
      const closed = `${open}\n`
      fs.mkdirSync(open)
      fs.mkdirSync(closed)
      fs.writeFileSync(path.join(closed, 'world.sqlite'), 'x')
      fs.symlinkSync(path.join(closed, 'world.sqlite'), path.join(world, 'db.sqlite'))
      fs.chmodSync(closed, 0o500)
      try {
        const newline = box.run(shell, { world: worldFor(world) })
        assert.equal(newline.status, 1, newline.stderr)
        assert.ok(
          newline.stderr.includes(`cannot write or search ${closed}, the folder of the database`),
          newline.stderr
        )
      } finally {
        fs.chmodSync(closed, 0o700)
      }
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): a WORLD that only a .env file holds is the server's WORLD, and is treated like one`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const world = path.join(box.dir, 'from-file')
      const other = path.join(box.dir, 'from-env')
      // not in the environment, in the file: as root the folder is made and given, and the command is never run as
      // root (it goes through su-exec)
      const out = box.run(shell, { world: undefined, dotenv: `WORLD=${worldFor(world)}\n` })
      assert.equal(out.status, 0, out.stderr)
      assert.equal(out.stderr, '')
      assert.match(out.stdout, new RegExp(`^\\[entrypoint\\] entries given to 1001:1001 under ${world}: \\d+\\n`))
      assert.ok(fs.statSync(world).isDirectory())
      assert.deepEqual(suExec(out.calls), [...checks(world), ['1001:1001', ...COMMAND]])
      assert.deepEqual(names(out.calls, 'coo-test-command'), [], 'not run as whoever started the container')
      assert.deepEqual(out.calls.slice(0, 2), [ID, worldAsked()], 'the WORLD is read as 1001:1001')
      // ... and started as another user, it is that folder the line names
      const asOther = box.run(shell, { world: undefined, uid: 2000, dotenv: `WORLD=${worldFor(world)}\n` })
      assert.equal(asOther.stdout, notRoot(2000, world))
      assert.deepEqual(asOther.calls, [['id', '-u'], COMMAND])
      // a refused folder is refused from a file too, before anything is asked or run
      const refused = box.run(shell, { world: undefined, dotenv: 'WORLD=build\n' })
      assert.equal(refused.status, 1)
      assert.ok(
        refused.stderr.startsWith('[entrypoint] refused: WORLD="build" resolves to /app/build: '),
        refused.stderr
      )
      assert.deepEqual(refused.calls, beforeRefusal(0))
      // the environment wins over the file, as it does for the server
      const both = box.run(shell, { world: worldFor(other), dotenv: `WORLD=${worldFor(world)}\n` })
      assert.equal(both.status, 0, both.stderr)
      assert.match(both.stdout, new RegExp(`^\\[entrypoint\\] entries given to 1001:1001 under ${other}: `))
      // ... an empty one too: the server takes WORLD for not set then, and so does the entrypoint
      const empty = box.run(shell, { world: '', dotenv: `WORLD=${worldFor(world)}\n` })
      assert.equal(empty.status, 0, empty.stderr)
      assert.deepEqual(empty.calls, [ID, worldAsked(), ['su-exec', '1001:1001', ...COMMAND]])
      assert.equal(empty.stdout, '')
      // a file without WORLD, and a file that is no .env text at all: no WORLD, the command at once
      for (const dotenv of ['PORT=3000\n', '\u0000\u0001 not = a "file\n']) {
        const none = box.run(shell, { world: undefined, dotenv })
        assert.equal(none.status, 0, none.stderr)
        assert.deepEqual(none.calls, [ID, worldAsked(), ['su-exec', '1001:1001', ...COMMAND]])
        assert.equal(none.stderr, '')
      }
      // a file in another folder, named by an option of the command itself (dotenv-flow reads its options from the
      // server's arguments): the entrypoint hands the command's words to the reading, so it is that file's WORLD
      const settings = path.join(box.dir, 'settings')
      const third = path.join(box.dir, 'from-option')
      fs.mkdirSync(settings)
      fs.writeFileSync(path.join(settings, '.env'), `WORLD=${worldFor(third)}\n`)
      for (const option of [[`--dotenv-flow-path=${settings}`], ['--dotenv-flow-path', settings]]) {
        const command = [...COMMAND.slice(0, 2), ...option]
        const byOption = box.run(shell, { world: undefined, args: command, dotenv: `WORLD=${worldFor(world)}\n` })
        assert.equal(byOption.status, 0, byOption.stderr)
        assert.match(byOption.stdout, new RegExp(`^\\[entrypoint\\] entries given to 1001:1001 under ${third}: `))
        assert.deepEqual(byOption.calls.slice(0, 2), [ID, worldAsked(command)])
        assert.deepEqual(byOption.calls.at(-1), ['su-exec', '1001:1001', ...command])
      }
      // dotenv-flow's debug lines (DOTENV_FLOW_DEBUG) go to stderr: the folder is still the folder
      const debug = box.run(shell, {
        world: undefined,
        dotenv: `WORLD=${worldFor(world)}\n`,
        extra: { DOTENV_FLOW_DEBUG: 'true' },
      })
      assert.equal(debug.status, 0, debug.stderr)
      assert.match(debug.stdout, new RegExp(`^\\[entrypoint\\] entries given to 1001:1001 under ${world}: \\d+\\n`))
      assert.match(debug.stderr, /dotenv-flow/)
      assert.deepEqual(debug.calls.at(-1), ['su-exec', '1001:1001', ...COMMAND])
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): the settings are read with PATH as the whole environment, and get what decides the answer on standard input`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const world = path.join(box.dir, 'world')
      const settingsFolder = path.join(box.dir, 'settings')
      fs.mkdirSync(world)
      fs.mkdirSync(settingsFolder)
      fs.writeFileSync(path.join(world, 'db.sqlite'), 'x')
      const value = 'a "quoted" $HOME `id` $(id) value\nwith a line break'
      const uri = 'postgres://world:the-database-password@db.internal/world'
      const out = box.run(shell, {
        world: worldFor(world),
        extra: {
          // what decides the answer: handed on when set, an empty value as empty
          DB_URI: uri,
          NODE_ENV: 'production',
          DEFAULT_NODE_ENV: '',
          DOTENV_FLOW_PATH: settingsFolder,
          DOTENV_FLOW_PATTERN: value,
          // what could make node load something first, and the rest of a container's settings: not handed on
          NODE_OPTIONS: '--no-warnings',
          NODE_COMPILE_CACHE: path.join(box.dir, 'cache'),
          OPENSSL_CONF: path.join(box.dir, 'openssl.cnf'),
          NODE_PATH: box.dir,
          LD_PRELOAD: '',
          JWT_SECRET: 'not for the helper',
        },
      })
      assert.equal(out.status, 0, out.stderr)
      assert.equal(out.stdout, lines(world, 0, 0) + postgresLine(world))
      const expected = [
        `WORLD=${worldFor(world)}`,
        `DB_URI=${uri}`,
        'NODE_ENV=production',
        'DEFAULT_NODE_ENV=',
        `DOTENV_FLOW_PATH=${settingsFolder}`,
        `DOTENV_FLOW_PATTERN=${value}`,
      ]
      // the WORLD before the walk and after it, and the database: the same settings each time
      assert.deepEqual(out.settings, [expected, expected, expected])
      assert.deepEqual(asked(out.calls), [question('--world'), question('--world'), question('--database')])
      // DB_URI can hold a password: it is in no command's words (which others on the host can read), nor in what
      // the entrypoint printed
      assert.ok(!JSON.stringify(out.raw).includes('the-database-password'), "the password is among a command's words")
      assert.ok(!(out.stdout + out.stderr).includes('the-database-password'))
      // with nothing of it set: nothing is handed on
      const bare = box.run(shell, { world: undefined })
      assert.deepEqual(bare.settings, [[]])
      // the names the script hands on are the helper's list: WORLD, DB_URI, the ones dotenv-flow reads from the
      // environment, and the one name it trips over
      const passed = fs
        .readFileSync(script, 'utf8')
        .match(/^coo_settings="([^"]+)"$/m)[1]
        .split(' ')
      const dotenvFlow = fs.readFileSync(path.join(root, 'node_modules/dotenv-flow/lib/env-options.js'), 'utf8')
      const read = [...dotenvFlow.slice(0, dotenvFlow.indexOf('};')).matchAll(/^\s+([A-Z_]+): '/gm)].map(m => m[1])
      assert.ok(read.length >= 8, `the names dotenv-flow reads were found (${read})`)
      assert.deepEqual(passed, ['WORLD', 'DB_URI', ...read, 'hasOwnProperty'])
      assert.deepEqual(passed, SETTING_NAMES)

      // `hasOwnProperty` as a variable: dotenv-flow then loads no .env file, in the server and so in the helper. A
      // WORLD that only the file holds is no WORLD: nothing is prepared (without the name on the list, the helper
      // would read the file and root would prepare a folder the server never uses)
      const trip = { hasOwnProperty: 'set by someone' }
      const fromFile = `WORLD=${worldFor(path.join(box.dir, 'never'))}\n`
      const server = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "await import('dotenv-flow/config'); process.stdout.write(String(process.env.WORLD))",
        ],
        { encoding: 'utf8', cwd: root, env: { PATH: process.env.PATH, DOTENV_FLOW_PATH: box.dir, ...trip } }
      )
      fs.writeFileSync(path.join(box.dir, '.env'), fromFile)
      const loaded = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "await import('dotenv-flow/config'); process.stdout.write(String(process.env.WORLD))",
        ],
        { encoding: 'utf8', cwd: root, env: { PATH: process.env.PATH, DOTENV_FLOW_PATH: box.dir, ...trip } }
      )
      assert.deepEqual([server.stdout, loaded.stdout], ['undefined', 'undefined'], 'what the server would read')
      const tripped = box.run(shell, { world: undefined, dotenv: fromFile, extra: trip })
      assert.equal(tripped.status, 0, tripped.stderr)
      assert.deepEqual(tripped.settings, [['hasOwnProperty=set by someone']])
      assert.deepEqual(tripped.calls, [ID, worldAsked(), ['su-exec', '1001:1001', ...COMMAND]])
      assert.equal(fs.existsSync(path.join(box.dir, 'never')), false)

      // a command that only names the helper among its words, in the very form of a question but for its
      // executable, is the command: recorded, not run, and shown as it was given
      const lookAlike = ['env', '-i', 'PATH=/bin', 'echo', HELPER, '--world']
      const named = box.run(shell, { world: worldFor(world), args: lookAlike })
      assert.equal(named.status, 0, named.stderr)
      assert.deepEqual(named.calls.at(-1), ['su-exec', '1001:1001', ...lookAlike])
      assert.deepEqual(asked(named.calls), [
        question('--world', lookAlike),
        question('--world', lookAlike),
        question('--database', lookAlike),
      ])
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): settings that were not written to their end are no settings: the command is not run`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const world = path.join(box.dir, 'world')
      fs.mkdirSync(world)
      // The script's writer with a printf that fails: at its first record, at a later one, and at the end record.
      // (A copy of the script with `printf` replaced inside `settings` only; everything else is the script.)
      const source = fs.readFileSync(script, 'utf8')
      const from = source.indexOf('\nsettings() {\n')
      const to = source.indexOf('\n}\n', from)
      assert.ok(from > 0 && to > from)
      const writer = source.slice(from, to)
      assert.equal(writer.match(/printf /g).length, 2, 'one printf for the records, one for the end record')
      for (const [failing, what] of [
        ['printf() { return 1; }', 'every printf fails'],
        // (the first record is lost and the later ones are not: an end record after it would make the rest look whole)
        [
          'coo_n=0; printf() { coo_n=$((coo_n + 1)); [ "$coo_n" -ne 1 ] && command printf "$@"; }',
          'only the first fails',
        ],
        ['coo_n=0; printf() { coo_n=$((coo_n + 1)); [ "$coo_n" -lt 2 ] && command printf "$@"; }', 'the second fails'],
        ['printf() { [ "$1" != "end\\0" ] && command printf "$@"; }', 'the end record fails'],
      ]) {
        const broken = path.join(box.dir, 'broken.sh')
        fs.writeFileSync(
          broken,
          source.slice(0, from) +
            writer.replace('\nsettings() {\n', `\nsettings() {\n  ${failing}\n`) +
            source.slice(to)
        )
        for (const uid of [0, 2000]) {
          const out = spawnSync(shell, [broken, ...COMMAND], {
            encoding: 'utf8',
            cwd: box.dir,
            env: {
              PATH: [path.join(box.dir, 'bin'), path.dirname(process.execPath), '/usr/bin', '/bin'].join(
                path.delimiter
              ),
              STUB_DIR: box.dir,
              STUB_UID: String(uid),
              WORLD: worldFor(world),
              NODE_ENV: 'production',
            },
            timeout: 30_000,
          })
          assert.equal(out.status, 1, `${what}, uid ${uid}: ${out.stderr}`)
          assert.match(
            out.stderr,
            /\[entrypoint\] could not take the settings from standard input: the settings on standard input are not complete: they do not end with the end record\n\[entrypoint\] not starting: the server's WORLD could not be read \(exit code 2 of the reading; why: above\)\n$/,
            what
          )
          const calls = fs
            .readFileSync(path.join(box.dir, 'calls.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .map(line => JSON.parse(line))
          fs.rmSync(path.join(box.dir, 'calls.jsonl'))
          fs.rmSync(path.join(box.dir, 'stdin.jsonl'), { force: true })
          assert.ok(
            !calls.some(call => call.includes(COMMAND[0]) && !call.includes(HELPER)),
            `${what}: the command ran`
          )
        }
      }
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): the command gets the environment as it came in, whatever the script calls its own variables`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const world = path.join(box.dir, 'world')
      fs.mkdirSync(world)
      fs.writeFileSync(path.join(world, 'db.sqlite'), 'x')
      // names a script like this one would use for itself (and did): were it to assign to one of them, the command
      // would get the script's value in place of the container's
      const theirs = {
        SETTINGS: '/config/server.json',
        path: 'their path',
        dir: 'their dir',
        uid: 'their uid',
        who: 'they',
        world: 'their world',
        status: 'their status',
        name: 'their name',
        value: 'their value',
        question: 'their question',
        db: 'their db',
        kind: 'their kind',
        given: 'their given',
        left: 'their left',
        modes: 'their modes',
        again: 'their again',
      }
      const extra = { ...theirs, STUB_SHOW_ENV: Object.keys(theirs).join(' ') }
      for (const uid of [0, 2000]) {
        const out = box.run(shell, { world: worldFor(world), uid, extra })
        assert.equal(out.status, 0, out.stderr)
        assert.deepEqual(out.commandEnv, theirs, `uid ${uid}`)
        // ... and with no WORLD at all
        const none = box.run(shell, { world: undefined, uid, extra })
        assert.deepEqual(none.commandEnv, theirs, `uid ${uid}, no WORLD`)
      }
      // every variable the script assigns begins coo_
      const code = fs
        .readFileSync(script, 'utf8')
        .split('\n')
        .filter(line => !/^\s*#/.test(line))
        .join('\n')
      const assigned = [...code.matchAll(/(?:^|\|\| |; |\bfor )\s*([A-Za-z_][A-Za-z0-9_]*)(?:=| in )/gm)].map(m => m[1])
      assert.ok(assigned.length > 20, `the assignments were found (${assigned.length})`)
      assert.deepEqual([...new Set(assigned.filter(name => !name.startsWith('coo_')))], [])
      assert.deepEqual(
        [...new Set(code.match(/\beval "[^\n]*/g))],
        ['eval "[ -n \\"\\${$coo_name+set}\\" ]"; then', 'eval "coo_value=\\$$coo_name"']
      )
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): a module NODE_OPTIONS preloads is not run before the server, and a WORLD that changes stops the start`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      // A module NODE_OPTIONS would preload into every node of the container. Loaded for the helper, it would write
      // to stdout and note which question it was loaded for (and could start something that outlives the question).
      const preload = path.join(box.dir, 'preload.cjs')
      const seen = path.join(box.dir, 'preloaded')
      fs.writeFileSync(
        preload,
        [
          "const fs = require('node:fs')",
          "if ((process.argv[1] ?? '').endsWith('coo-world-folder.mjs')) {",
          "  console.log('a line on stdout from a preloaded module')",
          `  fs.appendFileSync(${JSON.stringify(seen)}, process.argv[2] + '\\n')`,
          '}',
          '',
        ].join('\n')
      )
      const world = path.join(box.dir, 'world')
      fs.mkdirSync(world)
      fs.writeFileSync(path.join(world, 'db.sqlite'), 'x')
      const extra = { NODE_OPTIONS: `--require=${preload}` }
      for (const uid of [0, 2000]) {
        const out = box.run(shell, { world: worldFor(world), uid, extra })
        assert.equal(out.status, 0, out.stderr)
        assert.equal(out.stdout, uid === 0 ? lines(world, 0, 0) : notRoot(2000, world))
        assert.equal(out.stderr, '')
        // not for the questions asked as the server's user, and not for the decision root makes
        assert.equal(fs.existsSync(seen), false, 'the module was loaded for a question')
      }
      // (the module does what this test says when it is loaded: the check above is not vacuous)
      const direct = spawnSync(process.execPath, [cli, '--folder'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, WORLD: 'world', ...extra },
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      })
      assert.deepEqual([direct.stdout, direct.output[3]], ['a line on stdout from a preloaded module\n', '/app/world'])
      assert.equal(fs.readFileSync(seen, 'utf8'), '--folder\n')

      // A WORLD that is another one once the folder was given (here: the .env file changes between the two
      // readings; in a container: a .env file 1001 can only read once the world is its own): the command is not run
      const fromFile = `WORLD=${worldFor(world)}\n`
      const other = path.join(box.dir, 'other')
      const changed = box.run(shell, {
        world: undefined,
        dotenv: fromFile,
        extra: { STUB_DOTENV_THEN: `WORLD=${worldFor(other)}\n` },
      })
      assert.equal(changed.status, 1)
      assert.ok(
        changed.stderr.endsWith(
          `[entrypoint] not starting: the server's WORLD is not the same after ${world} was given to 1001:1001 as before (a .env file inside the world?)\n`
        ),
        changed.stderr
      )
      assert.deepEqual(asked(changed.calls), [question('--world'), question('--world')])
      assert.deepEqual(suExec(changed.calls), [], 'neither a check nor the command')
      assert.equal(fs.existsSync(other), false, 'nothing is made for the other WORLD')
      // ... one that is gone by then
      const gone = box.run(shell, { world: undefined, dotenv: fromFile, extra: { STUB_DOTENV_THEN: '' } })
      assert.equal(gone.status, 1)
      assert.match(gone.stderr, /not starting: the server's WORLD is not the same after /)
      assert.deepEqual(suExec(gone.calls), [])
      // ... and one that is the same text again: started
      const same = box.run(shell, { world: undefined, dotenv: fromFile, extra: { STUB_DOTENV_THEN: fromFile } })
      assert.equal(same.status, 0, same.stderr)
      assert.deepEqual(same.calls.at(-1), ['su-exec', '1001:1001', ...COMMAND])
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): with PostgreSQL chosen by DB_URI, a db.sqlite left in the world is not looked at`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      // a db.sqlite the server could not write (a link to a read-only file), and one that leads nowhere
      const world = path.join(box.dir, 'world')
      fs.mkdirSync(world)
      const elsewhere = path.join(box.dir, 'archived.sqlite')
      fs.writeFileSync(elsewhere, 'x')
      fs.chmodSync(elsewhere, 0o400)
      const db = path.join(world, 'db.sqlite')
      const cases = [
        [elsewhere, { extra: { DB_URI: 'postgres://db.internal/world' } }],
        [elsewhere, { dotenv: 'DB_URI=postgresql://db.internal/world\n' }],
        [path.join(box.dir, 'gone.sqlite'), { extra: { DB_URI: 'postgresql://db.internal/world' } }],
      ]
      for (const [target, how] of cases) {
        fs.rmSync(db, { force: true })
        fs.symlinkSync(target, db)
        const out = box.run(shell, { world: worldFor(world), ...how })
        assert.equal(out.status, 0, out.stderr)
        assert.equal(out.stdout, lines(world, 0, 0) + postgresLine(world))
        assert.deepEqual(suExec(out.calls), [...checks(world), ['1001:1001', ...COMMAND]])
        // (which database: asked as 1001:1001, like the WORLD)
        // (the WORLD twice: before the folder is prepared, and after it was given)
        assert.deepEqual(asked(out.calls), [question('--world'), question('--world'), question('--database')])
        const asOther = box.run(shell, { world: worldFor(world), uid: 2000, ...how })
        assert.equal(asOther.status, 0, asOther.stderr)
        assert.equal(asOther.stdout, notRoot(2000, world) + postgresLine(world, 'uid 2000'))
        assert.deepEqual(asOther.calls, [['id', '-u'], COMMAND])
      }
      // any other DB_URI, or none: the server opens db.sqlite, and this one (it leads nowhere) stops the start
      for (const extra of [{}, { DB_URI: '' }, { DB_URI: 'mysql://db.internal/world' }, { DB_URI: 'postgres:/x' }]) {
        const out = box.run(shell, { world: worldFor(world), extra })
        assert.equal(out.status, 1, JSON.stringify(extra))
        assert.ok(out.stderr.endsWith(`[entrypoint] 1001:1001 cannot read and write ${db}; not starting\n`))
        assert.deepEqual(suExec(out.calls).at(-1).slice(0, 2), ['1001:1001', 'test'])
      }
      assert.equal(modeOf(elsewhere), 0o400)
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): started as another user that could not read and write the database, the command is not run`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const world = path.join(box.dir, 'world')
      fs.mkdirSync(world)
      const db = path.join(world, 'db.sqlite')
      fs.writeFileSync(db, 'x')
      // a database this user may only read (restored by someone else, say): nothing is repaired, nothing is run
      fs.chmodSync(db, 0o400)
      const readOnly = box.run(shell, { world: worldFor(world), uid: 2000 })
      assert.equal(readOnly.status, 1)
      assert.equal(readOnly.stdout, notRoot(2000, world))
      assert.equal(readOnly.stderr, `[entrypoint] uid 2000 cannot read and write ${db}; not starting\n`)
      assert.deepEqual(readOnly.calls, [['id', '-u']], 'no chown, no chmod, no su-exec, and not the command')
      assert.equal(modeOf(db), 0o400)
      // one it may write, in a folder it may not: SQLite could not keep its journal there
      fs.chmodSync(db, 0o600)
      fs.chmodSync(world, 0o500)
      try {
        const locked = box.run(shell, { world: worldFor(world), uid: 2000 })
        assert.equal(locked.status, 1)
        assert.equal(
          locked.stderr,
          `[entrypoint] uid 2000 cannot write or search ${world}, the folder of the database (${db}): SQLite keeps its journal there; not starting\n`
        )
        assert.deepEqual(locked.calls, [['id', '-u']])
      } finally {
        fs.chmodSync(world, 0o700)
      }
      // one it can read and write, in a folder it can write: run, as that user, with nothing else asked
      const fine = box.run(shell, { world: worldFor(world), uid: 2000 })
      assert.equal(fine.status, 0, fine.stderr)
      assert.deepEqual(fine.calls, [['id', '-u'], COMMAND])
      // no database yet in a folder it cannot write: left to the server's own start-up, which says so
      fs.rmSync(db)
      fs.chmodSync(world, 0o500)
      try {
        const fresh = box.run(shell, { world: worldFor(world), uid: 2000 })
        assert.equal(fresh.status, 0, fresh.stderr)
        assert.deepEqual(fresh.calls, [['id', '-u'], COMMAND])
      } finally {
        fs.chmodSync(world, 0o700)
      }
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): a missing world folder is made; one that cannot be made stops the start`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const fresh = path.join(box.dir, 'new', 'world')
      const made = box.run(shell, { world: worldFor(fresh) })
      assert.equal(made.status, 0, made.stderr)
      assert.ok(fs.statSync(fresh).isDirectory())
      assert.match(made.stdout, /^\[entrypoint\] entries given to 1001:1001 under .*\/new\/world: \d+\n/)
      assert.deepEqual(suExec(made.calls), [...checks(fresh), ['1001:1001', ...COMMAND]])

      // a file where a folder of the path should be: refused by the decision, before anything is made
      const blocker = path.join(box.dir, 'a-file')
      fs.writeFileSync(blocker, '')
      const blocked = box.run(shell, { world: worldFor(path.join(blocker, 'world')) })
      assert.equal(blocked.status, 1)
      assert.ok(
        blocked.stderr.startsWith(
          `[entrypoint] refused: WORLD=${JSON.stringify(worldFor(path.join(blocker, 'world')))} resolves to ${blocker}/world: ${blocker} is not a folder\n`
        ),
        blocked.stderr
      )
      assert.deepEqual(blocked.calls, beforeRefusal(0))
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): a chown or chmod that fails, or that leaves entries behind, never runs the command`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const ids = groups(box.dir)
      if (!ids) return skipOrFail(t, 'the test user is in one group only: no entry can be made "not theirs"')
      const base = path.join(box.dir, 'base')
      fs.mkdirSync(base)
      const world = makeWorld(base, ids)

      // the chown fails (a read-only volume): find passes the failure on, and the script stops
      const failed = box.run(shell, { world: worldFor(world.world), chown: 'fail' })
      assert.equal(failed.status, 1)
      assert.ok(failed.stderr.includes(`[entrypoint] could not give ${world.world} to 1001:1001`), failed.stderr)
      assert.match(failed.stderr, /not starting as root\n$/)
      assert.equal(failed.stdout, '')
      assert.deepEqual(suExec(failed.calls), [])
      assert.deepEqual(names(failed.calls, 'coo-test-command'), [])
      assert.equal(groupOf(world.db), ids.other)

      // a chown that says it worked and changed nothing: the count after it is what decides
      const silent = box.run(shell, { world: worldFor(world.world), chown: 'noop' })
      assert.equal(silent.status, 1)
      assert.ok(
        silent.stderr.endsWith(
          `[entrypoint] could not give ${world.world} to 1001:1001: 4 of 4 entries are still not theirs after the chown; not starting as root\n`
        ),
        silent.stderr
      )
      assert.equal(names(silent.calls, 'find').length, 3)
      assert.deepEqual(suExec(silent.calls), [])
      assert.deepEqual(names(silent.calls, 'coo-test-command'), [])

      // the owners given, a mode the owner lacks: a chmod that fails, and one that changes nothing
      fs.chmodSync(world.db, 0o400)
      const chmodFailed = box.run(shell, { world: worldFor(world.world), chmod: 'fail' })
      assert.equal(chmodFailed.status, 1)
      assert.ok(
        chmodFailed.stderr.endsWith(
          `[entrypoint] could not give the owner read and write under ${world.world} (a read-only volume?); not starting\n`
        ),
        chmodFailed.stderr
      )
      assert.deepEqual(suExec(chmodFailed.calls), [])
      const chmodSilent = box.run(shell, { world: worldFor(world.world), chmod: 'noop' })
      assert.equal(chmodSilent.status, 1)
      assert.ok(
        chmodSilent.stderr.endsWith(
          `[entrypoint] could not give the owner read and write under ${world.world}: 1 of 1 entries still lack it after the chmod; not starting\n`
        ),
        chmodSilent.stderr
      )
      assert.deepEqual(suExec(chmodSilent.calls), [])
      assert.equal(modeOf(world.db), 0o400)
    } finally {
      box.remove()
    }
  })

  test(`the entrypoint (${shell}): started as another user, it changes nothing and runs the command as that user`, t => {
    const reason = skipReason() ?? (available(shell) ? null : `${shell} is not installed`)
    if (reason) return skipOrFail(t, reason)
    const { box, reason: tmp } = usableBox()
    if (tmp) return skipOrFail(t, tmp)
    try {
      const ids = groups(box.dir)
      if (!ids) return skipOrFail(t, 'the test user is in one group only: no entry can be made "not theirs"')
      const base = path.join(box.dir, 'base')
      fs.mkdirSync(base)
      const world = makeWorld(base, ids)
      const missing = path.join(box.dir, 'missing')
      for (const folder of [world.world, missing]) {
        const out = box.run(shell, { world: worldFor(folder), uid: 1001 })
        assert.equal(out.status, 0, out.stderr)
        assert.equal(
          out.stdout,
          `[entrypoint] started as uid 1001, not as root: nothing under ${folder} changes owner, and the command runs as that user\n`
        )
        assert.deepEqual(out.calls, [['id', '-u'], COMMAND])
      }
      assert.equal(groupOf(world.db), ids.other)
      assert.equal(fs.existsSync(missing), false, 'not made: the server makes it, or says why it cannot')
    } finally {
      box.remove()
    }
  })
}

test('the Dockerfile runs this script as its entrypoint, as root, and the server through it', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8')
  const production = dockerfile.slice(dockerfile.indexOf('AS production'))
  assert.match(dockerfile, /\nRUN npm ci\n/)
  assert.ok(!/npm install/.test(dockerfile))
  assert.match(production, /apk add --no-cache --upgrade curl 'brotli-libs>=1\.2\.1' su-exec && \\\n/)
  assert.match(production, / {4}addgroup -S -g 1001 nodeuser && \\\n {4}adduser -S -u 1001 -G nodeuser nodeuser\n/)
  assert.match(production, /\nCOPY scripts\/coo-entrypoint\.sh \/usr\/local\/bin\/coo-entrypoint\.sh\n/)
  assert.match(production, /\nRUN chmod 755 \/usr\/local\/bin\/coo-entrypoint\.sh\n/)
  assert.ok(!/^COPY .*--chmod/m.test(dockerfile), 'the mode is set by RUN: COPY --chmod needs BuildKit')
  assert.match(
    production,
    /\nENTRYPOINT \["\/usr\/local\/bin\/coo-entrypoint\.sh"\]\nCMD \["node", "build\/index\.js"\]\n/
  )
  assert.match(production, /\n {2}CMD curl -fsS "http:\/\/127\.0\.0\.1:\$\{PORT:-3000\}\/health" \|\| exit 1\n/)
  // what the image holds can be read by a user that does not own it, whatever modes the build context had: after
  // the last COPY, and only where a bit is missing
  const lastCopy = production.lastIndexOf('\nCOPY ')
  const readable = production.indexOf(
    '\nRUN find /app \\( -type f ! -perm -444 -o -type d ! -perm -555 \\) -exec chmod a+rX {} + && \\\n' +
      '    find /app \\( -type f -o -type d \\) \\( -perm -020 -o -perm -002 \\) -exec chmod go-w {} +\n'
  )
  assert.ok(readable > lastCopy, 'the modes are set after everything was copied')
  assert.ok(!/chown/.test(production), 'nothing in the image is given to nodeuser')
  // the entrypoint gives the rights up itself, after the chown: no USER, and no VOLUME
  assert.ok(!/^USER /m.test(dockerfile))
  assert.ok(!/^VOLUME /m.test(dockerfile))
  // the build context holds the script (.dockerignore keeps out *.md, world, .env, … but not scripts/)
  const ignored = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8').split('\n')
  assert.ok(!ignored.some(line => /^(scripts|\*\.sh|scripts\/.*|\*\.mjs)$/.test(line.trim())))
  // the decision it runs is in the image at the path it names: scripts/ is copied to /app/scripts
  assert.match(production, /\nCOPY --from=builder \/app\/scripts \.\/scripts\n/)
  const entrypoint = fs.readFileSync(script, 'utf8')
  assert.ok(
    entrypoint.includes(
      '  settings | try env -i PATH="$coo_path" node /app/scripts/coo-world-folder.mjs "$coo_question" -- "$@" 3>&1 1>&2\n'
    )
  )
  assert.ok(entrypoint.includes('  ask --world "$@" && printf .\n'))
  assert.ok(
    entrypoint.includes(
      '{ env -i PATH="$coo_path" WORLD="$coo_world" node /app/scripts/coo-world-folder.mjs --folder 3>&1 1>&2; } && printf .'
    )
  )
  assert.ok(entrypoint.includes('    coo_kind="$(ask --database "$@")" ||\n'))
  // (the helper is run from those two places and no other, and never without an environment of its own)
  assert.equal(entrypoint.match(/^[^#\n]*coo-world-folder\.mjs/gm).length, 2)
  assert.equal(entrypoint.match(/^[^#\n]*\benv -i PATH="\$coo_path" /gm).length, 2)
  assert.ok(!/^[^#\n]*\bnode\b(?! \/app\/scripts\/coo-world-folder\.mjs)/m.test(entrypoint.replace(/^\s*#.*$/gm, '')))
  // started as root, every `exec` of the command goes through su-exec: the two bare ones are behind a test of the uid
  assert.equal(entrypoint.match(/^\s*exec su-exec 1001:1001 "\$@"$/gm).length, 2)
  assert.equal(entrypoint.match(/^\s*exec "\$@"$/gm).length, 2)
  // ... and what it imports to read the .env files is a dependency the production stage keeps (`npm prune
  // --omit=dev` leaves `dependencies`), the one the server itself reads them with
  assert.match(
    fs.readFileSync(path.join(root, 'scripts/coo-world-folder.mjs'), 'utf8'),
    /await import\('dotenv-flow\/config'\)/
  )
  assert.match(fs.readFileSync(path.join(root, 'src/server/bootstrap.js'), 'utf8'), /\nimport 'dotenv-flow\/config'\n/)
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies['dotenv-flow'])
  assert.match(production, /\nCOPY --from=builder \/app\/node_modules \.\/node_modules\n/)
  assert.ok(fs.existsSync(path.join(root, 'scripts/coo-world-folder.mjs')))
})
