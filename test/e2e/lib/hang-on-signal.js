// Preloaded into a server under test (startServer `preload`): on SIGUSR2 its main thread does not go on, and no app's
// script has a part in it (script-watchdog.mjs)
process.on('SIGUSR2', () => {
  for (;;) Date.now()
})
