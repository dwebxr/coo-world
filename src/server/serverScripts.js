// Whether the server runs the scripts of the world's apps (App.build asks `world.serverScriptsDisabled`).
//
// With them off the world loads, people join and builders build as usual, so an app whose script misbehaves on the
// server can be disabled, removed or mended (docs/operations/recovery.md). Browsers run an app's script too, and go on
// doing so: `?safemode` in the page's address is the switch of one browser (App.js).

// DISABLE_SERVER_SCRIPTS: true or false. Unset is false. A bad value throws at start-up rather than run with another
// meaning than the one written.
export function readServerScriptsEnv(env) {
  const flag = env.DISABLE_SERVER_SCRIPTS
  if (flag === undefined || flag === '') return { disabled: false }
  if (flag !== 'true' && flag !== 'false') throw new Error('[envs] DISABLE_SERVER_SCRIPTS must be true or false')
  return { disabled: flag === 'true' }
}

// What the start-up says about it: nothing while scripts run. `fallback`: they are off for this start because the server
// had to be ended several times (scriptWatchdog.js), not by the setting
export function serverScriptsNote({ disabled, fallback = false }) {
  if (!disabled) return null
  if (fallback) {
    return {
      level: 'warn',
      message:
        '[scripts] this start runs no app script on the server: the server had to be ended several times because it did not run, and no script could be named for it. Disable the app that was added or changed last, then stop the server normally: the next start tries the scripts again (docs/operations/recovery.md).',
    }
  }
  return {
    level: 'warn',
    message:
      '[scripts] DISABLE_SERVER_SCRIPTS is on: no app script runs on the server. Browsers still run them (?safemode in the address turns them off in one). Unset it and restart to run them again.',
  }
}
