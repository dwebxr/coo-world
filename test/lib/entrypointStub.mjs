// Stand-ins for test/entrypoint.test.js, which runs scripts/coo-entrypoint.sh with a PATH on which `id`, `su-exec`,
// `chown`, `find` and the command the entrypoint runs (`coo-test-command`) are one-line wrappers around this file:
// `node entrypointStub.mjs <name> <arguments…>`. Every call is appended to STUB_DIR/calls.jsonl as
// [name, …arguments], exactly as the entrypoint passed them. (`node` itself is a shell wrapper the test writes: the
// real node, with the image's path of coo-world-folder.mjs mapped to this checkout's.)
//   id               only `id -u` is answered: STUB_UID (0 for the root branch)
//   su-exec          `su-exec 1001:1001 test …` (the entrypoint's last checks) runs the real `test` as the test's
//                    own user, which stands for 1001 here as it does for `find`, and `su-exec 1001:1001 env -i
//                    PATH=… node /app/scripts/coo-world-folder.mjs …` (the settings, read as the server's user)
//                    runs that command the same way, with the real `env` and what it was given on standard input;
//                    any other command is recorded and not run (it is the server)
//   coo-test-command recorded (with STUB_SHOW_ENV, like su-exec's command: what it was started with of those names)
//   chown            STUB_CHOWN 'apply' (the default): only `chown -h 1001:1001 <names…>` is accepted, and what it
//                    stands for is done with the test's own ids: `chgrp -h <the test's group>` on the names (a test
//                    that is not root can change a group, not an owner). 'fail': exits 1 and changes nothing (a
//                    read-only volume). 'noop': exits 0 and changes nothing (a chown whose failures were not
//                    reported).
//   chmod            STUB_CHMOD 'real' (the default): the real chmod (the test owns the files). 'fail': exits 1 and
//                    changes nothing. 'noop': exits 0 and changes nothing.
//   find             the real /usr/bin/find, with the one change that 1001 after `-user` and `-group` is the test's
//                    own uid and gid: the test cannot make files that belong to 1001. Everything else (the
//                    traversal, -xdev, links not followed, `-exec … {} +` and the `printf` and `chown` it runs) is
//                    the real find's.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const [name, ...args] = process.argv.slice(2)
const HELPER = '/app/scripts/coo-world-folder.mjs'
const dir = process.env.STUB_DIR
fs.appendFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify([name, ...args])}\n`)

const own = { uid: String(process.getuid()), gid: String(process.getgid()) }
// a question about the settings: `1001:1001 env -i PATH=… node /app/scripts/coo-world-folder.mjs --world|--database …`,
// the helper in the command's own place (not just anywhere among a command's words)
const isQuestion = words =>
  words[1] === 'env' &&
  words[2] === '-i' &&
  (words[3] ?? '').startsWith('PATH=') &&
  words[4] === 'node' &&
  words[5] === HELPER
// STUB_SHOW_ENV (names, separated by spaces): what the command was started with of them, in STUB_DIR/env.json
const showEnv = () => {
  if (!process.env.STUB_SHOW_ENV) return
  const shown = Object.fromEntries(process.env.STUB_SHOW_ENV.split(' ').map(key => [key, process.env[key] ?? null]))
  fs.writeFileSync(path.join(dir, 'env.json'), JSON.stringify(shown))
}
// (`stdio`: the node questions answer on descriptor 3, which the entrypoint opened for them)
const run = (command, argv, stdio = 'inherit') => {
  const result = spawnSync(command, argv, { stdio })
  if (result.error) throw result.error
  return result.status ?? 1
}

switch (name) {
  case 'id':
    if (args.length !== 1 || args[0] !== '-u') {
      process.stderr.write(`id stand-in: only \`id -u\` is answered, not ${JSON.stringify(args)}\n`)
      process.exitCode = 2
    } else {
      process.stdout.write(`${process.env.STUB_UID}\n`)
    }
    break
  case 'su-exec':
    if (args[0] !== '1001:1001') {
      process.stderr.write(`su-exec stand-in: expected 1001:1001, got ${JSON.stringify(args[0])}\n`)
      process.exitCode = 2
    } else if (args[1] === 'test') {
      process.exitCode = run('test', args.slice(2))
    } else if (isQuestion(args)) {
      // The real `env`, and the `node` on the PATH (the test's wrapper, which finds coo-world-folder.mjs in the
      // checkout). What the entrypoint wrote to this command's standard input (the settings) is noted in
      // STUB_DIR/stdin.jsonl and handed on. STUB_DOTENV_THEN: from the second `--world` question on, the `.env`
      // file of the working directory holds this text instead, or is gone when it is empty: a WORLD that changes
      // while the folder is prepared.
      const input = fs.readFileSync(0)
      fs.appendFileSync(path.join(dir, 'stdin.jsonl'), `${JSON.stringify(input.toString('utf8'))}\n`)
      const then = process.env.STUB_DOTENV_THEN
      const worldQuestions = fs
        .readFileSync(path.join(dir, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(line => JSON.parse(line).includes('--world')).length
      if (then !== undefined && args.includes('--world') && worldQuestions > 1) {
        if (then === '') fs.rmSync('.env', { force: true })
        else fs.writeFileSync('.env', then)
      }
      const result = spawnSync('env', args.slice(2), { input, stdio: ['pipe', 1, 2, 3] })
      if (result.error) throw result.error
      process.exitCode = result.status ?? 1
    } else {
      showEnv()
    }
    break
  case 'coo-test-command':
    showEnv()
    break
  case 'chown': {
    const mode = process.env.STUB_CHOWN || 'apply'
    if (args[0] !== '-h' || args[1] !== '1001:1001' || args.length < 3) {
      process.stderr.write(`chown stand-in: expected -h 1001:1001 <names…>, got ${JSON.stringify(args)}\n`)
      process.exitCode = 2
    } else if (mode === 'fail') {
      process.stderr.write(`chown: ${args[2]}: Read-only file system\n`)
      process.exitCode = 1
    } else if (mode === 'apply') {
      process.exitCode = run('chgrp', ['-h', own.gid, ...args.slice(2)])
    }
    break
  }
  case 'chmod': {
    const mode = process.env.STUB_CHMOD || 'real'
    if (mode === 'fail') {
      process.stderr.write(`chmod: ${args.at(-1)}: Read-only file system\n`)
      process.exitCode = 1
    } else if (mode === 'real') {
      process.exitCode = run('/bin/chmod', args)
    }
    break
  }
  case 'find': {
    const mapped = args.map((arg, i) => {
      if (arg !== '1001') return arg
      if (args[i - 1] === '-user') return own.uid
      if (args[i - 1] === '-group') return own.gid
      return arg
    })
    process.exitCode = run('/usr/bin/find', mapped)
    break
  }
  default:
    process.stderr.write(`no stand-in named ${name}\n`)
    process.exitCode = 2
}
