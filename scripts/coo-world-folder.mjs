// What the image's entrypoint (scripts/coo-entrypoint.sh, which runs this as /app/scripts/coo-world-folder.mjs) asks
// about the settings the server is about to start with, and about the world folder. The app root is /app, as in
// the image; there is no option to change it. One of three questions, by the first argument:
//
//   --world [-- <the container's command…>]     the server's WORLD
//     exit 0  its value on stdout, as it is, with nothing after it (no line break: a name may end in one)
//     exit 3  WORLD is not set (or empty), in the environment and in the .env files alike: nothing is printed. The
//             server would stop with `[envs] WORLD not set`
//   --database [-- <the container's command…>]  `sqlite` or `postgres` and a line break on stdout (exit 0): the
//                                               database the server would open (databaseKind in
//                                               scripts/lib/worldFolder.mjs)
//   --folder                                    the world folder the entrypoint may give to 1001:1001 for the WORLD
//                                               of this process's environment (the .env files are NOT read: the
//                                               entrypoint hands over what --world answered), decided by
//                                               scripts/lib/worldFolder.mjs on the folder as the file system
//                                               resolves it
//     exit 0  the folder on stdout, as it is, with nothing after it
//     exit 1  refused: `[entrypoint] refused: WORLD="…" resolves to <folder>: <why>` on stderr
//   exit 2, for each: something went wrong in the answer itself (the error on stderr), or the arguments are not
//   these.
//
// --world and --database read the settings the way the server reads them: src/server/bootstrap.js imports
// `dotenv-flow/config`, and so does this. What that module looks at is the same here as there, as long as the
// entrypoint runs this
//   - in the same working directory (it does: neither changes it),
//   - with the same environment (NODE_ENV and the DOTENV_FLOW_* variables among it),
//   - as the same user (the entrypoint runs these two questions as the user the command will run as, through
//     su-exec when it was started as root: a .env file that user cannot read is not read here either),
//   - and with the command's own arguments after `--` (dotenv-flow also reads options such as
//     `--dotenv-flow-path=…` from the process's arguments, wherever they stand: the command's words are this
//     process's words too). A command that only starts the server from inside (`sh -c "node build/index.js
//     --dotenv-flow-path=…"`) hides such an option from here.
// By dotenv-flow's own rules a value in the environment wins over a file's, an empty one too (unless
// DOTENV_FLOW_PURGE_DOTENV asks it to forget what `.env` holds first; that is its decision here and there alike).
// Two things are changed, in this process only: dotenv-flow is told to be silent (DOTENV_FLOW_SILENT: the server
// prints the warning about missing or unreadable .env files itself), and whatever the module writes to stdout while
// it loads (its debug lines, with DOTENV_FLOW_DEBUG) goes to stderr, so that stdout holds the answer and nothing
// else.
import { databaseKind, resolveWorldFolder } from './lib/worldFolder.mjs'

const QUESTIONS = ['--world', '--database', '--folder']

const fail = text => {
  process.stderr.write(`[entrypoint] ${text}\n`)
  process.exitCode = 2
}

async function loadEnvFiles() {
  process.env.DOTENV_FLOW_SILENT = 'true'
  const write = process.stdout.write
  process.stdout.write = (...args) => process.stderr.write(...args)
  try {
    await import('dotenv-flow/config')
  } finally {
    process.stdout.write = write
  }
}

async function main([question, ...rest]) {
  const takesCommand = question === '--world' || question === '--database'
  if (!QUESTIONS.includes(question) || (takesCommand ? rest.length > 0 && rest[0] !== '--' : rest.length > 0)) {
    return fail(
      `coo-world-folder.mjs takes --world or --database (each with \`-- <command…>\` after it) or --folder; got ${JSON.stringify([question, ...rest].filter(arg => arg !== undefined))}`
    )
  }
  if (question === '--folder') {
    try {
      const result = resolveWorldFolder({ world: process.env.WORLD ?? '' })
      if (result.ok) {
        process.stdout.write(result.folder)
      } else {
        process.stderr.write(`[entrypoint] refused: ${result.reason}\n`)
        process.exitCode = 1
      }
    } catch (err) {
      fail(`could not work out the world folder from WORLD: ${err?.message ?? err}`)
    }
    return
  }
  try {
    await loadEnvFiles()
  } catch (err) {
    return fail(`could not read the .env files as the server does (dotenv-flow): ${err?.message ?? err}`)
  }
  if (question === '--database') {
    process.stdout.write(`${databaseKind(process.env)}\n`)
  } else if (process.env.WORLD) {
    process.stdout.write(process.env.WORLD)
  } else {
    process.exitCode = 3
  }
}

await main(process.argv.slice(2))
