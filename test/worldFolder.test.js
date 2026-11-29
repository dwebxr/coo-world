// scripts/lib/worldFolder.mjs: the folder the image's entrypoint may give to 1001:1001 for a WORLD, decided on the
// path as the file system resolves it. On real temp folders with real links; the app root is a temp folder laid out
// as /app is in the image (build, node_modules, src, scripts, world, package.json). The system trees are the real
// ones, reached from the temp app root with enough `..` (path.join stops at /).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  CODE_FOLDERS,
  SETTINGS_END,
  SETTING_NAMES,
  SHARED_FOLDERS,
  SYSTEM_TREES,
  databaseKind,
  parseSettings,
  resolveWorldFolder,
} from '../scripts/lib/worldFolder.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const posixOnly = { skip: process.platform === 'win32' ? 'needs POSIX paths and links' : false }

// a temp folder by its real path, with an app root in it and a data folder beside it
function layout() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coo-world-folder-')))
  const app = path.join(base, 'app')
  for (const name of [...CODE_FOLDERS, 'world', 'build/public']) fs.mkdirSync(path.join(app, name), { recursive: true })
  fs.writeFileSync(path.join(app, 'package.json'), '{}')
  const data = path.join(base, 'data')
  fs.mkdirSync(data)
  return { base, app, data, remove: () => fs.rmSync(base, { recursive: true, force: true }) }
}
// as many `..` as it takes to reach / from the app root
const toRoot = app => '../'.repeat(app.split('/').length)
const decide = (app, world) => resolveWorldFolder({ world, appRoot: app })
const refusedAs = (app, world) => {
  const result = decide(app, world)
  assert.equal(result.ok, false, `${JSON.stringify(world)} was taken: ${result.folder}`)
  return result.reason
}
const real = folder => (fs.existsSync(folder) ? fs.realpathSync(folder) : folder)

test('world folder: what is taken, joined as the server joins it and resolved', posixOnly, () => {
  const { base, app, data, remove } = layout()
  try {
    const takes = [
      ['world', `${app}/world`],
      ['world/', `${app}/world`],
      ['./world', `${app}/world`],
      ['world/../world', `${app}/world`],
      ['build/../world', `${app}/world`],
      // the server's join keeps an absolute-looking WORLD under the app root
      ['/world', `${app}/world`],
      ['/usr', `${app}/usr`],
      ['new/nested', `${app}/new/nested`],
      ['buildx', `${app}/buildx`],
      ['srcs/world', `${app}/srcs/world`],
      ['-rf', `${app}/-rf`],
      ['two words/and\na line break', `${app}/two words/and\na line break`],
      // out of the app root through `..`: a data folder beside it, whatever it is called
      ['../data', data],
      ['../data/world', `${data}/world`],
      ['../elsewhere/world', `${base}/elsewhere/world`],
    ]
    for (const [world, folder] of takes) {
      const result = decide(app, world)
      assert.deepEqual(result.ok && result.folder, folder, `${JSON.stringify(world)}: ${result.reason}`)
    }
    assert.equal(decide(app, 'world').joined, `${app}/world`)
  } finally {
    remove()
  }
})

test('world folder: /, the app root, its code, and what holds them are refused', posixOnly, () => {
  const { app, remove } = layout()
  try {
    assert.match(refusedAs(app, ''), /^WORLD="" names no folder$/)
    assert.equal(
      refusedAs(app, '.'),
      `WORLD="." resolves to ${app}: that is the app root, which holds the image's code`
    )
    for (const world of ['./', 'world/..', 'build/..']) assert.match(refusedAs(app, world), /that is the app root/)
    for (const world of ['..', '../..', toRoot(app), `${toRoot(app)}..`]) {
      assert.match(refusedAs(app, world), /that is the root of the file system|holds the image's own code/, world)
    }
    // the app root's parent holds its code: refused by the ancestor rule alone
    assert.equal(
      refusedAs(app, '..'),
      `WORLD=".." resolves to ${path.dirname(app)}: that folder holds the image's own code (${app}/build)`
    )
    assert.equal(
      refusedAs(app, toRoot(app)),
      `WORLD=${JSON.stringify(toRoot(app))} resolves to /: that is the root of the file system`
    )
    for (const name of CODE_FOLDERS) {
      for (const world of [name, `${name}/`, `/${name}`, `${name}/world`, `${name}/a/b/c`, `world/../${name}/x`]) {
        assert.match(
          refusedAs(app, world),
          new RegExp(`that is the image's own code \\(at or under ${app}/${name}\\)$`),
          world
        )
      }
    }
    // a file where a folder is wanted
    assert.equal(
      refusedAs(app, 'package.json'),
      `WORLD="package.json" resolves to ${app}/package.json: it is not a folder`
    )
    assert.equal(
      refusedAs(app, 'package.json/world'),
      `WORLD="package.json/world" resolves to ${app}/package.json/world: ${app}/package.json is not a folder`
    )
  } finally {
    remove()
  }
})

test('world folder: the system trees, as written and through a link, and /tmp itself', posixOnly, () => {
  const { app, remove } = layout()
  try {
    const up = toRoot(app)
    for (const tree of SYSTEM_TREES) {
      for (const below of ['', '/world', '/a/b']) {
        const world = `${up}${tree.slice(1)}${below}`
        assert.match(refusedAs(app, world), new RegExp(`that is a system folder \\(at or under ${tree}\\)$`), world)
      }
    }
    // the ones that matter most, by their resolved folder too
    assert.equal(
      refusedAs(app, `${up}usr/local/bin`),
      `WORLD=${JSON.stringify(`${up}usr/local/bin`)} resolves to ${real('/usr/local/bin')}: that is a system folder (at or under /usr)`
    )
    for (const shared of SHARED_FOLDERS) {
      // (where this test's own folders are below it, as on a Linux runner, it is refused sooner, as the folder that
      // holds the code: refused either way, and the reason is the first that applies)
      const why = [app, real(app)].some(root => root.startsWith(`${shared}/`))
        ? /that folder holds the image's own code/
        : /shared by every user of the container/
      assert.match(refusedAs(app, `${up}${shared.slice(1)}`), why)
      assert.match(refusedAs(app, `${up}${shared.slice(1)}/`), why)
      // a folder below it is not refused
      const below = decide(app, `${up}${shared.slice(1)}/coo-world-test-${process.pid}`)
      assert.equal(below.ok, true, below.reason)
    }
    // the trees left open on purpose: a data volume mounted outside /app
    for (const open of ['data', 'mnt/world', 'media/world', 'srv/world', 'data/world']) {
      const result = decide(app, `${up}${open}`)
      assert.equal(result.ok, true, `${open}: ${result.reason}`)
    }
  } finally {
    remove()
  }
})

test('world folder: links are followed; the decision is on where they lead', posixOnly, () => {
  const { base, app, data, remove } = layout()
  try {
    const world = path.join(app, 'world')
    // a link in a parent component into the code: refused, existing or not below it
    fs.symlinkSync(path.join(app, 'build'), path.join(world, 'link'))
    assert.equal(
      refusedAs(app, 'world/link/public'),
      `WORLD="world/link/public" resolves to ${app}/build/public: that is the image's own code (at or under ${app}/build)`
    )
    assert.match(refusedAs(app, 'world/link/new/deeper'), new RegExp(`resolves to ${app}/build/new/deeper: `))
    assert.match(refusedAs(app, 'world/link'), new RegExp(`resolves to ${app}/build: `))
    // links to the app root, to /, to a system tree
    fs.symlinkSync(app, path.join(world, 'up'))
    assert.match(refusedAs(app, 'world/up'), /that is the app root/)
    fs.symlinkSync('/', path.join(world, 'top'))
    assert.match(refusedAs(app, 'world/top'), /resolves to \/: that is the root of the file system/)
    fs.symlinkSync('/usr/local', path.join(world, 'sys'))
    assert.match(refusedAs(app, 'world/sys/bin'), /that is a system folder \(at or under \/usr\)/)
    // a link that leads nowhere, and a path through it
    fs.symlinkSync(path.join(base, 'nothing-here'), path.join(world, 'dangling'))
    assert.match(refusedAs(app, 'world/dangling'), /is a link that leads nowhere, or through one \(ENOENT\)$/)
    assert.match(refusedAs(app, 'world/dangling/x'), /world\/dangling is a link that leads nowhere/)
    // a world that is a link to a data folder is taken as that data folder, and so is a folder below it that does
    // not exist yet
    fs.symlinkSync(data, path.join(app, 'linked'))
    assert.deepEqual(decide(app, 'linked'), { ok: true, folder: data, joined: `${app}/linked` })
    assert.deepEqual(decide(app, 'linked/').folder, data)
    assert.deepEqual(decide(app, 'linked/new/world').folder, `${data}/new/world`)
    // a link to a link
    fs.symlinkSync(path.join(app, 'linked'), path.join(app, 'linked-twice'))
    assert.equal(decide(app, 'linked-twice').folder, data)
    // a link to a file
    fs.writeFileSync(path.join(data, 'file'), '')
    fs.symlinkSync(path.join(data, 'file'), path.join(app, 'to-a-file'))
    assert.match(refusedAs(app, 'to-a-file'), /resolves to .*\/data\/file: it is not a folder$/)
  } finally {
    remove()
  }
})

test('world folder: what cannot be looked at, and the belt, through a stand-in file system', () => {
  const real = { ...fs }
  const failing = code => ({
    ...real,
    lstatSync: () => {
      throw Object.assign(new Error(code), { code })
    },
  })
  assert.equal(
    resolveWorldFolder({ world: 'world', appRoot: '/app', fs: failing('EACCES') }).reason,
    'WORLD="world" resolves to /app/world: /app/world cannot be looked at (EACCES)'
  )
  // A place that is refused is refused before anything is looked at: run by a user who cannot read /root (any but
  // root: a CI runner), the answer for a world there is "a system folder", not "cannot be looked at". Here every
  // question to the file system fails, and the answer is the same.
  const untouchable = new Proxy(
    {},
    {
      get: (_, name) => () => {
        throw Object.assign(new Error(`${String(name)} was called`), { code: 'EACCES' })
      },
    }
  )
  for (const [world, why] of [
    ['../root/world', 'that is a system folder (at or under /root)'],
    ['../etc', 'that is a system folder (at or under /etc)'],
    ['build/public', "that is the image's own code (at or under /app/build)"],
    ['..', 'that is the root of the file system'],
    ['.', "that is the app root, which holds the image's code"],
  ]) {
    const result = resolveWorldFolder({ world, appRoot: '/app', fs: untouchable })
    assert.equal(result.ok, false, world)
    assert.ok(result.reason.endsWith(`: ${why}`), `${world}: ${result.reason}`)
  }
  // a realpath that does not resolve to itself (it cannot, on a real file system)
  const unstable = {
    lstatSync: () => ({}),
    statSync: () => ({ isDirectory: () => true }),
    realpathSync: (() => {
      let calls = 0
      return folder => (folder === '/data/world' ? (calls++ === 0 ? '/data/world' : '/data/elsewhere') : folder)
    })(),
  }
  assert.equal(
    resolveWorldFolder({ world: '../data/world', appRoot: '/app', fs: unstable }).reason,
    'WORLD="../data/world" resolves to /data/world: /data/world does not resolve to itself'
  )
})

test('world folder: a `..` in a link is followed as the kernel follows it, not shortened first', posixOnly, () => {
  // world -> data/active/../save, where data/active -> mnt/blue/current. The kernel (and so the server, `mkdir` and
  // `find`) goes through the link first: mnt/blue/current/.. is mnt/blue, and the world is mnt/blue/save. Node's
  // realpath in JavaScript shortens `active/..` away and says data/save, which also exists: the entrypoint would
  // give away one folder and the server would use the other.
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coo-world-dots-')))
  try {
    const app = path.join(base, 'app')
    for (const folder of ['app', 'data/save', 'mnt/blue/current', 'mnt/blue/save']) {
      fs.mkdirSync(path.join(base, folder), { recursive: true })
    }
    fs.symlinkSync(path.join(base, 'mnt/blue/current'), path.join(base, 'data/active'))
    // (written out: path.join would shorten the `..` itself)
    fs.symlinkSync(`${base}/data/active/../save`, path.join(app, 'world'))
    const kernel = path.join(base, 'mnt/blue/save')
    assert.equal(fs.realpathSync.native(path.join(app, 'world')), kernel)
    assert.deepEqual(resolveWorldFolder({ world: 'world', appRoot: app }), {
      ok: true,
      folder: kernel,
      joined: path.join(app, 'world'),
    })
    // a world that does not exist yet below such a link is put after the same folder
    assert.equal(resolveWorldFolder({ world: 'world/new/one', appRoot: app }).folder, path.join(kernel, 'new/one'))
    // and a link whose `..` leads into the image's code is refused for where it really leads
    fs.mkdirSync(path.join(app, 'build'))
    fs.mkdirSync(path.join(base, 'elsewhere/deep'), { recursive: true })
    fs.symlinkSync(path.join(app, 'build'), path.join(base, 'elsewhere/deep/code'))
    fs.symlinkSync(`${base}/elsewhere/deep/code/../build`, path.join(app, 'sneaky'))
    const refused = resolveWorldFolder({ world: 'sneaky', appRoot: app })
    assert.equal(refused.ok, false)
    assert.match(refused.reason, /that is the image's own code \(at or under /)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test(
  'world folder: a path that resolves to a name that is not valid UTF-8 is refused, not taken for a look-alike',
  posixOnly,
  t => {
    // The kernel's names are bytes. Read as text, a bad byte becomes U+FFFD, and the text is then the name of another
    // folder, which may exist: the entrypoint would give that one away and the server would open the real one.
    // First on a stand-in, which needs no such folder: the system's realpath answers with the bytes /data/w<ff>rld
    const bytes = Buffer.concat([Buffer.from('/data/w'), Buffer.from([0xff]), Buffer.from('rld')])
    assert.equal(bytes.toString('utf8'), '/data/w�rld')
    const asked = []
    const standIn = {
      lstatSync: () => ({}),
      statSync: () => ({ isDirectory: () => true }),
      realpathSync: Object.assign(target => target, {
        native: (target, options) => {
          asked.push(options)
          return target === '/app/world' ? bytes : Buffer.from(target)
        },
      }),
    }
    const refused = resolveWorldFolder({ world: 'world', appRoot: '/app', fs: standIn })
    assert.equal(refused.ok, false)
    assert.equal(
      refused.reason,
      'WORLD="world" resolves to /app/world: a name in what /app/world resolves to is not valid UTF-8, and cannot be handed on unchanged as text'
    )
    assert.ok(asked.length > 0 && asked.every(options => options?.encoding === 'buffer'), 'asked for bytes, every time')
    // (valid names of more than one byte per character are fine)
    const fine = {
      ...standIn,
      realpathSync: Object.assign(target => target, { native: target => Buffer.from(target) }),
    }
    assert.equal(
      resolveWorldFolder({ world: '../data/wörld-世界', appRoot: '/app', fs: fine }).folder,
      '/data/wörld-世界'
    )

    // Then on a real file system, where one lets such a name be made (Linux does; macOS refuses the mkdir)
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coo-world-bytes-')))
    try {
      const app = path.join(base, 'app')
      fs.mkdirSync(app)
      const real = Buffer.concat([Buffer.from(`${base}/w`), Buffer.from([0xff]), Buffer.from('rld')])
      try {
        fs.mkdirSync(real)
      } catch (err) {
        if (process.env.CI && process.platform === 'linux') throw err
        return t.diagnostic(`no folder with a name that is not UTF-8 can be made here (${err.code}): stand-in only`)
      }
      // the look-alike exists too, and is what a reading as text would name
      fs.mkdirSync(real.toString('utf8'))
      fs.symlinkSync(real, path.join(app, 'world'))
      const onDisk = resolveWorldFolder({ world: 'world', appRoot: app })
      assert.equal(onDisk.ok, false)
      assert.match(onDisk.reason, /is not valid UTF-8, and cannot be handed on unchanged as text$/)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
)

test('world folder: the CLI answers --folder, --world and --database', posixOnly, () => {
  const cli = path.join(root, 'scripts/coo-world-folder.mjs')
  // (an empty working directory of its own: --world and --database read the .env files there, as the server does)
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coo-world-cli-')))
  try {
    // (the answer is on descriptor 3; `stdout` here is that answer, and what the process wrote to its real stdout
    // must be nothing unless a test says otherwise)
    // (--world and --database take nothing without the end record on standard input; here that is all they get
    // there, and the settings are in the environment)
    const run = (args, env = {}) =>
      spawnSync(process.execPath, [cli, ...args], {
        encoding: 'utf8',
        cwd,
        env: { PATH: process.env.PATH, ...env },
        input: 'end\0',
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      })
    const call = (args, env = {}) => {
      const out = run(args, env)
      assert.equal(out.stdout, '', `stdout of ${JSON.stringify(args)}`)
      return [out.status, out.output[3], out.stderr]
    }
    const refusedBuild =
      '[entrypoint] refused: WORLD="build" resolves to /app/build: that is the image\'s own code (at or under /app/build)\n'

    // --folder: the decision, on the WORLD of the environment and nothing else
    // (the app root is /app, which this machine does not have: textual from there)
    assert.deepEqual(call(['--folder'], { WORLD: 'world' }), [0, '/app/world', ''], 'no line break after the folder')
    assert.deepEqual(call(['--folder'], { WORLD: 'a\n' }), [0, '/app/a\n', ''], 'a name that ends in one keeps it')
    assert.deepEqual(call(['--folder'], { WORLD: 'build' }), [1, '', refusedBuild])
    assert.match(
      call(['--folder'], { WORLD: '../usr/local/bin' })[2],
      /^\[entrypoint\] refused: WORLD="\.\.\/usr\/local\/bin" resolves to /
    )
    for (const env of [{}, { WORLD: '' }]) {
      assert.deepEqual(call(['--folder'], env), [1, '', '[entrypoint] refused: WORLD="" names no folder\n'])
    }

    // --world, with no .env file anywhere: the environment's, or exit 3 and not a word
    assert.deepEqual(call(['--world'], { WORLD: 'world' }), [0, 'world', ''], 'dotenv-flow is silent here')
    assert.deepEqual(call(['--world'], { WORLD: 'a\n' }), [0, 'a\n', ''])
    assert.deepEqual(call(['--world', '--', 'node', 'build/index.js'], { WORLD: 'build' }), [0, 'build', ''])
    for (const env of [{}, { WORLD: '' }]) assert.deepEqual(call(['--world'], env), [3, '', ''])

    // the .env files of the working directory, as the server reads them (src/server/bootstrap.js): a WORLD and a
    // DB_URI that only a file holds count; the environment wins, an empty value too
    fs.writeFileSync(path.join(cwd, '.env'), 'WORLD=from-file\nDB_URI=postgres://db.internal/world\n')
    assert.deepEqual(call(['--world']), [0, 'from-file', ''])
    assert.deepEqual(call(['--world'], { WORLD: 'from-env' }), [0, 'from-env', ''])
    assert.deepEqual(call(['--world'], { WORLD: '' }), [3, '', ''])
    // (--folder does not read them: the entrypoint hands it what --world answered)
    assert.deepEqual(call(['--folder']), [1, '', '[entrypoint] refused: WORLD="" names no folder\n'])
    // ... the files dotenv-flow adds for NODE_ENV (the image sets production), in its order
    fs.writeFileSync(path.join(cwd, '.env.production'), 'WORLD=from-production\n')
    assert.deepEqual(call(['--world'], { NODE_ENV: 'production' }), [0, 'from-production', ''])
    assert.deepEqual(call(['--world'], { NODE_ENV: 'development' }), [0, 'from-file', ''])
    // ... the folder DOTENV_FLOW_PATH names instead, and the one an option of the command names (dotenv-flow reads
    // the process's arguments: the command's words after `--` are this process's words too), in either spelling
    const elsewhere = path.join(cwd, 'settings')
    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(elsewhere, '.env'), 'WORLD=from-elsewhere\n')
    assert.deepEqual(call(['--world'], { DOTENV_FLOW_PATH: elsewhere }), [0, 'from-elsewhere', ''])
    const server = ['node', 'build/index.js']
    assert.deepEqual(call(['--world', '--', ...server, `--dotenv-flow-path=${elsewhere}`]), [0, 'from-elsewhere', ''])
    assert.deepEqual(call(['--world', '--', ...server, '--dotenv-flow-path', elsewhere]), [0, 'from-elsewhere', ''])
    assert.deepEqual(call(['--world', '--', ...server, '--node-env=production']), [0, 'from-production', ''])
    // ... and with dotenv-flow's debug lines turned on, by the variable or by the command: they are on the real
    // stdout (which the entrypoint sends to stderr), and the answer on descriptor 3 is the answer and nothing else
    for (const [args, env] of [
      [['--world'], { DOTENV_FLOW_DEBUG: 'true' }],
      [['--world', '--', ...server, '--dotenv-flow-debug=true'], {}],
      [['--database'], { DOTENV_FLOW_DEBUG: 'true' }],
    ]) {
      const out = run(args, env)
      assert.deepEqual([out.status, out.output[3]], [0, args[0] === '--world' ? 'from-file' : 'postgres\n'])
      assert.match(out.stdout + out.stderr, /\[dotenv-flow@[^\]]+\]/)
    }
    // without a descriptor 3 there is no answer: exit 2, and nothing on stdout
    const closed = spawnSync(process.execPath, [cli, '--world'], {
      encoding: 'utf8',
      cwd,
      env: { PATH: process.env.PATH, WORLD: 'world' },
      input: 'end\0',
    })
    assert.deepEqual([closed.status, closed.stdout], [2, ''])
    assert.match(closed.stderr, /^\[entrypoint\] could not write the answer to descriptor 3 /)

    // the settings on standard input (how the entrypoint hands them over, with PATH as the whole environment):
    // they count like the environment's, an empty value as empty, and before the .env files are read
    const fed = (args, input) => {
      const out = spawnSync(process.execPath, [cli, ...args], {
        encoding: 'utf8',
        cwd,
        env: { PATH: process.env.PATH },
        input,
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      })
      assert.equal(out.stdout, '', `stdout of ${JSON.stringify(args)}`)
      return [out.status, out.output[3], out.stderr]
    }
    assert.deepEqual(fed(['--world'], 'end\0'), [0, 'from-file', ''], 'no setting handed over: the .env file')
    assert.deepEqual(fed(['--world'], 'WORLD=handed over\0end\0'), [0, 'handed over', ''])
    assert.deepEqual(fed(['--world'], 'WORLD=a=b\nc\0NODE_ENV=production\0end\0'), [0, 'a=b\nc', ''])
    assert.deepEqual(fed(['--world'], 'WORLD=\0end\0'), [3, '', ''], 'an empty WORLD wins over the file: no WORLD')
    assert.deepEqual(fed(['--world'], 'NODE_ENV=production\0end\0'), [0, 'from-production', ''])
    assert.deepEqual(fed(['--world'], `DOTENV_FLOW_PATH=${elsewhere}\0end\0`), [0, 'from-elsewhere', ''])
    assert.deepEqual(fed(['--database'], 'DB_URI=\0end\0'), [0, 'sqlite\n', ''])
    assert.deepEqual(fed(['--database'], 'DB_URI=postgresql://u:p@h/d\0WORLD=w\0end\0'), [0, 'postgres\n', ''])
    // a variable named hasOwnProperty: dotenv-flow then loads no file (the server's too), so the file's WORLD is none
    assert.deepEqual(fed(['--world'], 'hasOwnProperty=x\0end\0'), [3, '', ''])
    // Without the end record nothing is answered, whatever came before it: a writer that stopped before its first
    // record (nothing at all) must not look like a container with no settings, which is exit 3
    for (const input of ['', 'WORLD=w\0', 'WORLD=w', 'WORLD=w\0en']) {
      const [status, answer, stderr] = fed(['--world'], input)
      assert.deepEqual([status, answer], [2, ''], JSON.stringify(input))
      assert.equal(
        stderr,
        '[entrypoint] could not take the settings from standard input: the settings on standard input are not complete: they do not end with the end record\n'
      )
      assert.equal(fed(['--database'], input)[0], 2)
    }
    // anything that is not one of the settings, or not a record, is an error too
    for (const input of ['NODE_OPTIONS=--require=/x\0end\0', 'WORLD\0end\0', 'WORLD=a\0WORLD=b\0end\0', '=x\0end\0']) {
      const [status, answer, stderr] = fed(['--world'], input)
      assert.deepEqual([status, answer], [2, ''], JSON.stringify(input))
      assert.match(stderr, /^\[entrypoint\] could not take the settings from standard input: /)
    }
    // (--folder takes nothing from standard input, and asks for nothing there)
    assert.deepEqual(fed(['--folder'], 'WORLD=world\0'), [1, '', '[entrypoint] refused: WORLD="" names no folder\n'])

    // --database: what the server would open
    assert.deepEqual(call(['--database']), [0, 'postgres\n', ''], 'DB_URI from the .env file')
    assert.deepEqual(call(['--database'], { DB_URI: '' }), [0, 'sqlite\n', ''], 'an empty one in the environment wins')
    assert.deepEqual(call(['--database'], { DB_URI: 'postgresql://h/d' }), [0, 'postgres\n', ''])
    assert.deepEqual(call(['--database'], { DOTENV_FLOW_PATH: elsewhere }), [0, 'sqlite\n', ''])
    assert.deepEqual(call(['--database', '--', ...server, `--dotenv-flow-path=${elsewhere}`]), [0, 'sqlite\n', ''])

    // anything else on the command line is an error, and nothing is answered
    for (const args of [
      [],
      ['--word'],
      [''],
      ['--world', 'node'],
      ['--database', 'x'],
      ['--folder', '--'],
      ['--', '--world'],
    ]) {
      const [status, stdout, stderr] = call(args, { WORLD: 'world' })
      assert.deepEqual([status, stdout], [2, ''], JSON.stringify(args))
      assert.match(stderr, /^\[entrypoint\] coo-world-folder\.mjs takes --world or --database /)
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
  // The library is Node's own modules only. The CLI adds one import, at run time: `dotenv-flow/config`, the module
  // the server reads the .env files with and a dependency the image keeps (test/entrypoint.test.js holds that).
  for (const file of ['scripts/coo-world-folder.mjs', 'scripts/lib/worldFolder.mjs']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    for (const [, name] of source.matchAll(/^import [^'"]*['"]([^'"]+)['"]/gm)) {
      assert.ok(name.startsWith('node:') || name === './lib/worldFolder.mjs', `${file} imports ${name}`)
    }
    const dynamic = [...source.matchAll(/\bimport\(([^)]*)\)/g)].map(match => match[1])
    assert.deepEqual(dynamic, file.endsWith('coo-world-folder.mjs') ? ["'dotenv-flow/config'"] : [], file)
  }
})

test('world folder: the database the entrypoint expects is the one the server opens', () => {
  for (const [uri, kind] of [
    ['postgres://user:pass@db.internal:5432/world', 'postgres'],
    ['postgresql://db.internal/world', 'postgres'],
    [undefined, 'sqlite'],
    ['', 'sqlite'],
    ['POSTGRES://db.internal/world', 'sqlite'],
    [' postgres://db.internal/world', 'sqlite'],
    ['postgres:/db.internal/world', 'sqlite'],
    ['mysql://db.internal/world', 'sqlite'],
    ['sqlite://world/db.sqlite', 'sqlite'],
  ]) {
    assert.equal(databaseKind(uri === undefined ? {} : { DB_URI: uri }), kind, String(uri))
  }
  assert.equal(databaseKind(undefined), 'sqlite')
  // the server's own decision, in src/server/db.js: the same two beginnings, and db.sqlite in the world folder
  // for everything else
  const source = fs.readFileSync(path.join(root, 'src/server/db.js'), 'utf8')
  assert.ok(
    source.includes(
      "const isPostgres = process.env.DB_URI?.startsWith('postgres://') || process.env.DB_URI?.startsWith('postgresql://')"
    )
  )
  assert.match(
    source,
    /if \(isPostgres\) \{[\s\S]*?\} else \{\s+db = Knex\(\{\s+client: 'better-sqlite3',\s+connection: \{\s+filename: path\.join\(worldDir, '\/db\.sqlite'\),/
  )
})

test('world folder: the settings records the entrypoint hands over', () => {
  assert.equal(SETTINGS_END, 'end')
  assert.deepEqual(parseSettings('end\0'), [])
  assert.deepEqual(parseSettings('WORLD=world\0DB_URI=\0end\0'), [
    ['WORLD', 'world'],
    ['DB_URI', ''],
  ])
  // a value is everything after the first `=`, line breaks and further `=` included
  assert.deepEqual(parseSettings('DOTENV_FLOW_PATTERN=a=b\n=c\0end\0'), [['DOTENV_FLOW_PATTERN', 'a=b\n=c']])
  // (a value that is the end record's word is a value)
  assert.deepEqual(parseSettings('WORLD=end\0end\0'), [['WORLD', 'end']])
  for (const name of SETTING_NAMES) assert.deepEqual(parseSettings(`${name}=x\0end\0`), [[name, 'x']])
  const incomplete = /are not complete: they do not end with the end record/
  for (const [text, why] of [
    // a writer that stopped: before its first record, after a whole one, within one, within the end record
    ['', incomplete],
    ['WORLD=world\0', incomplete],
    ['WORLD=world\0DB_U', incomplete],
    ['WORLD=world\0en', incomplete],
    ['WORLD=world\0end', incomplete],
    ['end', incomplete],
    ['end\0end', incomplete],
    ['end\0\0', incomplete],
    // records that are none
    ['WORLD\0end\0', /record 1 of the settings on standard input has no `=`/],
    ['WORLD=w\0end\0end\0', /record 2 of the settings on standard input has no `=`/],
    ['\0end\0', /record 1 of the settings on standard input has no `=`/],
    ['world=x\0end\0', /record 1 .* has a name that is not one of the settings/],
    ['NODE_OPTIONS=x\0end\0', /record 1 .* has a name that is not one of the settings/],
    ['=x\0end\0', /record 1 .* has a name that is not one of the settings/],
    ['__proto__=x\0end\0', /record 1 .* has a name that is not one of the settings/],
    ['WORLD=a\0WORLD=b\0end\0', /hold WORLD twice/],
  ]) {
    assert.throws(() => parseSettings(text), why, JSON.stringify(text))
  }
  // no message repeats what a record held: a record that is all "name" may be a password put in the wrong place
  for (const text of ['postgres://world:the-password@db/world\0end\0', 'postgres://w:the-password@db/w?a=b\0end\0']) {
    assert.throws(
      () => parseSettings(text),
      err => !err.message.includes('the-password') && !err.message.includes('postgres')
    )
  }
})
