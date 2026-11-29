// What the image's entrypoint (scripts/coo-entrypoint.sh, which runs this as /app/scripts/coo-world-folder.mjs) asks
// about the settings the server is about to start with, and about the world folder. The app root is /app, as in
// the image; there is no option to change it. One of three questions, by the first argument:
//
//   --world [-- <the container's command…>]     the server's WORLD
//     exit 0  its value on descriptor 3, as it is, with nothing after it (no line break: a name may end in one)
//     exit 3  WORLD is not set (or empty), in the environment and in the .env files alike: nothing is printed. The
//             server would stop with `[envs] WORLD not set`
//   --database [-- <the container's command…>]  `sqlite` or `postgres` and a line break on descriptor 3 (exit 0): the
//                                               database the server would open (databaseKind in
//                                               scripts/lib/worldFolder.mjs)
//   --folder                                    the world folder the entrypoint may give to 1001:1001 for the WORLD
//                                               of this process's environment (the .env files are NOT read: the
//                                               entrypoint hands over what --world answered), decided by
//                                               scripts/lib/worldFolder.mjs on the folder as the file system
//                                               resolves it
//     exit 0  the folder on descriptor 3, as it is, with nothing after it
//     exit 1  refused: `[entrypoint] refused: WORLD="…" resolves to <folder>: <why>` on stderr
//   exit 2, for each: something went wrong in the answer itself (the error on stderr), or the arguments are not
//   these.
// THE ANSWER IS WRITTEN TO FILE DESCRIPTOR 3, not to stdout (the entrypoint calls this with `3>&1 1>&2`, so that
// its `$(...)` takes the answer and stdout goes to stderr): whatever else writes to stdout in this process
// (dotenv-flow's debug lines) is then not part of the answer. Called without a descriptor 3, it exits 2 where it
// has an answer to write (an exit 1 or 3 writes none, and stays 1 or 3).
//
// --world and --database read the settings the way the server reads them: src/server/bootstrap.js imports
// `dotenv-flow/config`, and so does this. What that module looks at is the same here as there, as long as the
// entrypoint runs this
//   - in the same working directory (it does: neither changes it),
//   - with the settings that decide the answer. The entrypoint gives this process PATH as its whole environment,
//     and hands it those settings on STANDARD INPUT, as `NAME=value` records that each end in a NUL character, for
//     the names of SETTING_NAMES (scripts/lib/worldFolder.mjs) that are set, and the record `end` after the last:
//     they are put into this process's environment before dotenv-flow is loaded, and without the end record
//     nothing is answered (exit 2). Not as words of the command (DB_URI may hold a password), and nothing else of
//     the container's environment, so that nothing it could make node load, NODE_OPTIONS for one, runs here: what
//     such a module would do to the settings is not seen. Run by hand, it needs at least `printf 'end\0'` on
//     standard input, and reads its own environment besides,
//   - as the same user (the entrypoint runs these two questions as the user the command will run as, through
//     su-exec when it was started as root: a .env file that user cannot read is not read here either),
//   - and with the command's own arguments after `--` (dotenv-flow also reads options such as
//     `--dotenv-flow-path=…` from the process's arguments, wherever they stand: the command's words are this
//     process's words too). A command that only starts the server from inside (`sh -c "node build/index.js
//     --dotenv-flow-path=…"`) hides such an option from here.
// By dotenv-flow's own rules a value in the environment wins over a file's, an empty one too (unless
// DOTENV_FLOW_PURGE_DOTENV or the option `--dotenv-flow-purge-dotenv=true` asks it to forget, before it merges
// the files, an environment value that equals the one `.env` holds; that is its decision here and there alike).
// One thing is changed, in this process only: dotenv-flow is told to be silent (DOTENV_FLOW_SILENT: the server
// prints the warning about missing or unreadable .env files itself).
// What this cannot see is a setting that reaches the server some other way: Node's own `--env-file`, a preloaded
// module, a wrapper that sets or drops something (WORLD, or DB_URI alone) before it starts the server. The
// entrypoint then prepares the folder of the WORLD read here (or none) and, by the DB_URI read here, checks the
// access to db.sqlite or skips that check, and the server, never root, runs on the ones it was given.
import { readFileSync, writeSync } from 'node:fs'
import { applySettings, databaseKind, resolveWorldFolder } from './lib/worldFolder.mjs'

const QUESTIONS = ['--world', '--database', '--folder']

const fail = text => {
  process.stderr.write(`[entrypoint] ${text}\n`)
  process.exitCode = 2
}

// (a failure to write it, a descriptor 3 that is not open, is an error of the answer: exit 2)
const answer = text => {
  try {
    writeSync(3, text)
  } catch (err) {
    fail(`could not write the answer to descriptor 3 (call this with \`3>&1\`): ${err?.code ?? err}`)
  }
}

// the settings the entrypoint handed over on standard input, into this process's environment
const takeSettings = () => applySettings(process.env, readFileSync(0, 'utf8'))

async function loadEnvFiles() {
  process.env.DOTENV_FLOW_SILENT = 'true'
  await import('dotenv-flow/config')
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
        answer(result.folder)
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
    takeSettings()
  } catch (err) {
    return fail(`could not take the settings from standard input: ${err?.message ?? err}`)
  }
  try {
    await loadEnvFiles()
  } catch (err) {
    return fail(`could not read the .env files as the server does (dotenv-flow): ${err?.message ?? err}`)
  }
  if (question === '--database') {
    answer(`${databaseKind(process.env)}\n`)
  } else if (process.env.WORLD) {
    answer(process.env.WORLD)
  } else {
    process.exitCode = 3
  }
}

await main(process.argv.slice(2))
