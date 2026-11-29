// What the image's entrypoint (scripts/coo-entrypoint.sh, which runs this as /app/scripts/coo-world-folder.mjs) asks
// about the settings the server is about to start with. The app root is /app, as in the image; there is no option
// to change it.
//
//   node coo-world-folder.mjs             the world folder the entrypoint may give to 1001:1001, decided by
//                                         scripts/lib/worldFolder.mjs on the folder as the file system resolves it
//     exit 0  the folder on stdout, as it is, with nothing after it (no line break: a name may end in one)
//     exit 1  refused: `[entrypoint] refused: WORLD="…" resolves to <folder>: <why>` on stderr
//     exit 2  something went wrong in the decision itself: the error on stderr
//     exit 3  WORLD is not set (or empty), in the environment and in the .env files alike: nothing is printed. The
//             server would stop with `[envs] WORLD not set`
//   node coo-world-folder.mjs --database  `sqlite` or `postgres` on stdout (exit 0): the database the server would
//                                         open (databaseKind in scripts/lib/worldFolder.mjs); exit 2 on an error
//
// The settings are the environment and then the .env files, read the way the server reads them: src/server/
// bootstrap.js imports `dotenv-flow/config`, and so does this, from the same working directory, with the same
// NODE_ENV and DOTENV_FLOW_* variables; a value in the environment wins over a file's, an empty one too. So a WORLD
// or a DB_URI that only a mounted /app/.env holds is seen here as the server will see it. Two differences: this
// runs as whoever started the container (root, normally) and the server as 1001:1001, so a file only root can read
// is read here and not there (the server then starts without it, or stops for a missing setting); and dotenv-flow's
// own command-line options (`--node-env=…`, `--dotenv-flow-path=…`), should the container's command carry any, are
// not looked at. dotenv-flow is told to be silent here (DOTENV_FLOW_SILENT, in this process only): the server
// prints its warning about missing or unreadable .env files itself.
import { databaseKind, resolveWorldFolder } from './lib/worldFolder.mjs'

const fail = text => {
  process.stderr.write(`[entrypoint] ${text}\n`)
  process.exitCode = 2
}

async function main(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--database')) {
    return fail(`coo-world-folder.mjs takes no argument, or --database; got ${JSON.stringify(args)}`)
  }
  try {
    process.env.DOTENV_FLOW_SILENT = 'true'
    await import('dotenv-flow/config')
  } catch (err) {
    return fail(`could not read the .env files as the server does (dotenv-flow): ${err?.message ?? err}`)
  }
  if (args[0] === '--database') {
    process.stdout.write(`${databaseKind(process.env)}\n`)
    return
  }
  if (!process.env.WORLD) {
    process.exitCode = 3
    return
  }
  try {
    const result = resolveWorldFolder({ world: process.env.WORLD })
    if (result.ok) {
      process.stdout.write(result.folder)
    } else {
      process.stderr.write(`[entrypoint] refused: ${result.reason}\n`)
      process.exitCode = 1
    }
  } catch (err) {
    fail(`could not work out the world folder from WORLD: ${err?.message ?? err}`)
  }
}

await main(process.argv.slice(2))
