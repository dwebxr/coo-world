// Which folder the image's entrypoint (scripts/coo-entrypoint.sh) may give to the service user, 1001:1001, for a
// WORLD: the decision, made on the folder as the file system resolves it. Run through scripts/coo-world-folder.mjs
// (/app/scripts/coo-world-folder.mjs in the image), as root, before anything is created, given away or chmodded.
// Node's own modules only (the command that runs it, scripts/coo-world-folder.mjs, is what reads the settings).
//
// 1. WORLD is joined to the app root as the server joins it (path.join('/app/', WORLD): src/server/index.js).
// 2. That path is resolved: its deepest part that exists is put through realpath, and the part that does not exist
//    yet is put back after it. The resolved folder is what the entrypoint creates, gives away and chmods. So a link
//    anywhere in the path is followed here as `mkdir` and `find` would follow it, and a world that is a link to a
//    data folder is taken as that data folder. The realpath is the system's own (fs.realpathSync.native): Node's
//    other one, written in JavaScript, shortens a `..` in a link's target before it has followed the links in front
//    of it, and so names another folder than the one the kernel, and with it the server, reaches.
// 3. Refused, for the joined path and for the resolved folder alike:
//    - `/`;
//    - the app root, and any folder at or under its build, node_modules, src or scripts (the image's code), as
//      written and as resolved;
//    - any folder that is an ANCESTOR of those (giving it away gives them away: the app root's parent, `/`);
//    - any folder at or under a system tree (SYSTEM_TREES): node, the entrypoint itself, the shell, the libraries,
//      the accounts. Handed to 1001, those could be replaced by the server, and the entrypoint runs as root;
//    - /tmp itself: the owner of that shared, sticky folder may remove anyone's files in it;
//    - a folder that exists but is not a folder, a link that leads nowhere, a path that cannot be looked at, a
//      path that resolves to a name that is not valid UTF-8 (the server reaches it through the link all the same;
//      what cannot be done is to hand that name to `find` and `chown` as text without changing it);
//    - (a belt) a resolved folder whose realpath is not itself.
//    Not refused, on purpose: folders BELOW /tmp (a throw-away world), and /data, /mnt, /media, /srv and anything else
//    outside the trees above: a data volume mounted outside /app (`WORLD=../data` with a volume at /data) has to
//    stay possible.
//
// NOT atomic: the decision, the `mkdir`, the walk that changes owners and modes, and the server's own use of the
// path are separate steps, and something that wrote the world's file system between them (a link swapped into a
// component) could change what they reach. The entrypoint decides a second time after its `mkdir`; beyond that, the
// guard is that nothing else in the container writes the world before the server does (the entrypoint's own
// questions about the settings and the image's health check run, and write nothing there), and that on a Fly
// volume attached to one machine nothing else writes the volume at that moment.
import nodeFs from 'node:fs'
import path from 'node:path'

export const APP_ROOT = '/app'
export const CODE_FOLDERS = ['build', 'node_modules', 'src', 'scripts']
export const SYSTEM_TREES = [
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/usr',
  '/etc',
  '/dev',
  '/proc',
  '/sys',
  '/run',
  '/root',
  '/home',
  '/boot',
  '/var',
  '/opt',
]
// refused as the folder itself only (what is below it is not)
export const SHARED_FOLDERS = ['/tmp']

const atOrUnder = (folder, tree) => folder === tree || folder.startsWith(tree === '/' ? '/' : `${tree}/`)
const ancestorOf = (folder, tree) => folder !== tree && atOrUnder(tree, folder)
// a path without its trailing slash (path.join keeps one: `world/` is /app/world/)
const trimmed = folder => (folder.length > 1 && folder.endsWith('/') ? folder.slice(0, -1) : folder)

/**
 * The folder for `world`: `{ ok: true, folder, joined }`, or `{ ok: false, reason }` naming the WORLD value and the
 * folder. `fs` is node:fs or a stand-in with lstatSync, realpathSync (its `native`, when it has one) and statSync.
 */
export function resolveWorldFolder({ world, appRoot = APP_ROOT, fs = nodeFs }) {
  // The system's realpath (a stand-in without one is asked its own), taken as bytes: a name that is not valid UTF-8
  // would come back as text with U+FFFD in place of the bad bytes, which is another name, and may be the name of a
  // folder that exists beside it. Such a path is not resolved at all (the error refuses the WORLD below).
  const realpath = target => {
    if (!fs.realpathSync.native) return fs.realpathSync(target)
    const bytes = fs.realpathSync.native(target, { encoding: 'buffer' })
    const text = bytes.toString('utf8')
    if (!Buffer.from(text, 'utf8').equals(bytes)) {
      throw Object.assign(new Error(`a name in what ${target} resolves to is not valid UTF-8`), { code: 'ENOTUTF8' })
    }
    return text
  }
  const named = `WORLD=${JSON.stringify(world ?? '')}`
  if (typeof world !== 'string' || world === '') return { ok: false, reason: `${named} names no folder` }
  const joined = trimmed(path.join(`${appRoot}/`, world))
  const refuse = (folder, why) => ({ ok: false, joined, reason: `${named} resolves to ${folder}: ${why}` })

  // the image's code, as written and as resolved (in the image /app is no link; elsewhere it may be)
  const roots = [appRoot]
  try {
    roots.push(realpath(appRoot))
  } catch {
    // (no app root here: the written one is all there is)
  }
  const codeTrees = [...new Set(roots.flatMap(root => CODE_FOLDERS.map(name => path.join(root, name))))]
  // what refuses a folder by its place alone; `shown` is the folder the reason names
  const refusedByPlace = (candidate, shown) => {
    if (candidate === '/') return refuse(shown, 'that is the root of the file system')
    if (roots.includes(candidate)) return refuse(shown, `that is the app root, which holds the image's code`)
    const code = codeTrees.find(tree => atOrUnder(candidate, tree))
    if (code) return refuse(shown, `that is the image's own code (at or under ${code})`)
    const holds = codeTrees.find(tree => ancestorOf(candidate, tree))
    if (holds) return refuse(shown, `that folder holds the image's own code (${holds})`)
    const system = SYSTEM_TREES.find(tree => atOrUnder(candidate, tree))
    if (system) return refuse(shown, `that is a system folder (at or under ${system})`)
    const above = SYSTEM_TREES.find(tree => ancestorOf(candidate, tree))
    if (above) return refuse(shown, `that folder holds a system folder (${above})`)
    if (SHARED_FOLDERS.includes(candidate)) {
      return refuse(shown, `that folder is shared by every user of the container (a folder below it may be used)`)
    }

    return null
  }
  // First on the path as written, before anything is looked at: a place that is refused is refused whether or not
  // this process may look into it (run by another user than root, /root cannot even be read: the answer is the
  // same "system folder", not "cannot be looked at").
  const byName = refusedByPlace(joined, joined)
  if (byName) return byName

  // the deepest part of the path that exists, and the names after it that do not exist yet
  let existing = joined
  const rest = []
  for (;;) {
    try {
      fs.lstatSync(existing)
      break
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        return refuse(joined, `${existing} cannot be looked at (${err?.code ?? err})`)
      }
      if (existing === '/') return refuse(joined, '/ cannot be looked at')
      rest.unshift(path.basename(existing))
      existing = path.dirname(existing)
    }
  }
  let real
  try {
    real = realpath(existing)
  } catch (err) {
    if (err?.code === 'ENOTUTF8') return refuse(joined, `${err.message}, and cannot be handed on unchanged as text`)
    return refuse(joined, `${existing} is a link that leads nowhere, or through one (${err?.code ?? err})`)
  }
  // (path.join took every `..` and `.` out; looked at again, since the names are put after a resolved path)
  if (rest.some(name => name === '' || name === '.' || name === '..' || name.includes('/'))) {
    return refuse(joined, `the part that does not exist yet, ${rest.join('/')}, is not plain names`)
  }
  const folder = rest.length ? path.join(real, ...rest) : real
  if (!fs.statSync(real).isDirectory()) {
    return refuse(folder, rest.length ? `${real} is not a folder` : 'it is not a folder')
  }

  // ... and on where it leads, links resolved
  const byPlace = refusedByPlace(folder, folder)
  if (byPlace) return byPlace
  for (const shared of SHARED_FOLDERS) {
    try {
      if (folder === realpath(shared)) {
        return refuse(
          folder,
          `that is ${shared}, shared by every user of the container (a folder below it may be used)`
        )
      }
    } catch {
      // (not there)
    }
  }
  // a belt: what was resolved resolves to itself
  if (realpath(real) !== real) return refuse(folder, `${real} does not resolve to itself`)
  return { ok: true, folder, joined }
}

/**
 * Which database the server opens with these settings, as getDB in src/server/db.js decides it: 'postgres' when
 * DB_URI begins `postgres://` or `postgresql://`, 'sqlite' (db.sqlite in the world folder) for anything else, an
 * unset DB_URI included. test/worldFolder.test.js holds the two to each other.
 */
export function databaseKind(env) {
  const uri = env?.DB_URI
  const postgres = typeof uri === 'string' && (uri.startsWith('postgres://') || uri.startsWith('postgresql://'))
  return postgres ? 'postgres' : 'sqlite'
}

/**
 * The settings the entrypoint hands to scripts/coo-world-folder.mjs for --world and --database, on standard input:
 * what decides the server's WORLD and DB_URI. Those two; the variables dotenv-flow reads from the environment (its
 * lib/env-options.js); and `hasOwnProperty`, a name dotenv-flow trips over (it calls `process.env.hasOwnProperty`,
 * so an environment variable of that name changes what it does, for the server and so for the helper).
 * scripts/coo-entrypoint.sh has the same list (`coo_settings`); test/entrypoint.test.js holds the three together.
 */
// the record that ends them
export const SETTINGS_END = 'end'
export const SETTING_NAMES = [
  'WORLD',
  'DB_URI',
  'NODE_ENV',
  'DEFAULT_NODE_ENV',
  'DOTENV_FLOW_PATH',
  'DOTENV_FLOW_PATTERN',
  'DOTENV_FLOW_ENCODING',
  'DOTENV_FLOW_PURGE_DOTENV',
  'DOTENV_FLOW_DEBUG',
  'DOTENV_FLOW_SILENT',
  'hasOwnProperty',
]

/**
 * The records of `text` as [name, value] pairs: `NAME=value` records, each ended by a NUL character, and after the
 * last of them the record `end`, which the entrypoint writes only when it has written all the others. Throws when
 * that end record is missing (an empty text included: a writer that failed before its first record must not look
 * like "no settings"), for a record that is not of that form, for a name that is not one of SETTING_NAMES, and for
 * a name given twice. No message repeats what a record holds: a value may be a password, and a record without `=`
 * is all "name".
 */
export function parseSettings(text) {
  const records = text.split('\0')
  if (records.pop() !== '' || records.pop() !== SETTINGS_END) {
    throw new Error('the settings on standard input are not complete: they do not end with the end record')
  }
  const pairs = []
  records.forEach((record, i) => {
    const at = record.indexOf('=')
    if (at === -1) throw new Error(`record ${i + 1} of the settings on standard input has no \`=\``)
    const name = record.slice(0, at)
    if (!SETTING_NAMES.includes(name)) {
      throw new Error(`record ${i + 1} of the settings on standard input has a name that is not one of the settings`)
    }
    if (pairs.some(([seen]) => seen === name)) throw new Error(`the settings on standard input hold ${name} twice`)
    pairs.push([name, record.slice(at + 1)])
  })
  return pairs
}

/** Puts the settings of `text` (parseSettings) into `env`, the helper's own environment. */
export function applySettings(env, text) {
  for (const [name, value] of parseSettings(text)) env[name] = value
}
