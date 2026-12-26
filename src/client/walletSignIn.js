// A sign-in with a wallet: the player picks an account, the server gives a text to sign, with a nonce in it, the
// wallet signs it and the server says whether it holds. Here is what does not depend on the wallet: which attempt is
// the current one, the waits for the server and which of its answers count.
//
// The rest is left to the integration that uses this: the wallet and its events, the signature, when the server is
// told to forget the wallet, what the player is told and when the state is announced. It reads the fields of `signIn`
// and changes them through the functions, with two exceptions: Solana sets the `status` after a failure, and EVM the
// `address` of a verified wallet, as the server writes it.

// the nonce's time includes the one retry after the server's cooldown (5 s)
const NONCE_WAIT_MS = 15000
const VERDICT_WAIT_MS = 15000
const MAX_ATTEMPT = 0x7fffffff

// nonceEvent: the world event that brings the server's nonce. noncePacket: the packet that asks for it, and its field
// for the address. onInvalidate (optional): called at the end of every invalidation
export function createWalletSignIn(world, { nonceEvent, noncePacket, onInvalidate }) {
  let lastAttempt = 0

  const signIn = {
    status: 'disconnected',
    address: null,
    verified: false,
    disposed: false,
    // the attempt under way
    active: null,
    // goes up with every invalidation: what began at a lower number is over
    generation: 0,
  }

  const usable = () => !signIn.disposed && !world.fatalError
  // asked again after everything an attempt waited for: it may have ended meanwhile
  const current = run => usable() && signIn.active === run && signIn.generation === run.generation

  const send = (name, data) => {
    try {
      return world.network.send(name, data) === true
    } catch {
      return false
    }
  }

  const endAttempt = () => {
    if (!signIn.active) return
    for (const cleanup of signIn.active.cleanups) cleanup()
    signIn.active.cleanups.clear()
    signIn.active = null
  }

  // Always in the same turn as its cause, before anything is awaited. The address stays for a new attempt and after
  // a failure
  const invalidate = reason => {
    signIn.generation++
    endAttempt()
    signIn.verified = false
    if (reason !== 'attempt' && reason !== 'failure') signIn.address = null
    signIn.status = signIn.address ? 'unverified' : 'disconnected'
    onInvalidate?.()
  }

  // false when it was disposed before
  const dispose = reason => {
    if (signIn.disposed) return false
    signIn.disposed = true
    invalidate(reason)
    return true
  }

  // A new attempt, in place of the one before. `id`: its number, once it has an account; `cleanups`: what to do when
  // it ends; `ack`: takes the verdict while that is awaited. The integration may keep more of its own on it
  const begin = () => {
    invalidate('attempt')
    const run = { generation: signIn.generation, id: null, cleanups: new Set(), ack: null }
    signIn.active = run
    signIn.status = 'connecting'
    return run
  }

  const setAccount = (run, address) => {
    if (lastAttempt === MAX_ATTEMPT) throw new Error('no attempt left')
    signIn.address = address
    run.id = ++lastAttempt
    signIn.status = 'signing'
  }

  const askNonce = run => send(noncePacket.name, { [noncePacket.addressField]: signIn.address, attempt: run.id })

  const waitForNonce = run =>
    new Promise(resolve => {
      let retried = false
      let retryTimer
      const finish = value => {
        clearTimeout(timer)
        clearTimeout(retryTimer)
        world.off(nonceEvent, onNonce)
        run.cleanups.delete(cancel)
        resolve(value)
      }
      const cancel = () => finish(null)
      const onNonce = data => {
        if (!current(run) || data?.attempt !== run.id) return
        if ('retryAfterMs' in data) {
          if (retried || !Number.isFinite(data.retryAfterMs) || data.retryAfterMs <= 0 || data.retryAfterMs > 5000) {
            return finish(null)
          }
          retried = true
          retryTimer = setTimeout(() => {
            if (!current(run) || !askNonce(run)) finish(null)
          }, data.retryAfterMs)
          return
        }
        if (
          typeof data.nonce !== 'string' ||
          data.nonce.length !== 64 ||
          !/^[a-f0-9]{64}$/.test(data.nonce) ||
          typeof data.message !== 'string'
        ) {
          return finish(null)
        }
        const bytes = new TextEncoder().encode(data.message)
        if (!bytes.length || bytes.length > 1024) return finish(null)
        finish({ nonce: data.nonce, bytes })
      }
      const timer = setTimeout(cancel, NONCE_WAIT_MS)
      run.cleanups.add(cancel)
      world.on(nonceEvent, onNonce)
    })

  const waitForVerdict = run =>
    new Promise(resolve => {
      const finish = value => {
        clearTimeout(timer)
        run.ack = null
        run.cleanups.delete(cancel)
        resolve(value)
      }
      const cancel = () => finish(null)
      const timer = setTimeout(cancel, VERDICT_WAIT_MS)
      run.ack = finish
      run.cleanups.add(cancel)
    })

  // The two questions to the server. Each throws when it cannot be sent, else gives a promise of the answer: the nonce
  // with the bytes to sign, or the status. null: no answer of use in time (for the nonce, also when it cannot be asked
  // for again after the cooldown), or the attempt ended
  const requestNonce = run => {
    const answer = waitForNonce(run)
    if (!askNonce(run)) throw new Error('send refused')
    return answer
  }
  const requestVerdict = (run, name, data) => {
    const answer = waitForVerdict(run)
    if (!send(name, data)) throw new Error('send refused')
    return answer
  }

  // Whether a status from the server counts: a verdict on the current attempt (a success only for the address signed
  // in with: `isOwn`), or a withdrawal, which names no attempt
  const accepts = (data, isOwn) => {
    if (!usable() || typeof data?.verified !== 'boolean') return false
    if (!Object.prototype.hasOwnProperty.call(data, 'attempt')) return !data.verified
    if (!Number.isInteger(data.attempt) || data.attempt < 1 || data.attempt > MAX_ATTEMPT) return false
    if (!signIn.active || !current(signIn.active) || data.attempt !== signIn.active.id) return false
    return !data.verified || isOwn(data.wallet)
  }

  const setVerified = verified => {
    signIn.verified = verified
    if (verified) signIn.status = 'verified'
    // (an attempt under way goes on)
    else if (!signIn.active || signIn.status === 'verified') {
      signIn.status = signIn.address ? 'unverified' : 'disconnected'
    }
  }

  // to the attempt that waits for the verdict, if one does
  const answerVerdict = data => signIn.active?.ack?.(data)

  return Object.assign(signIn, {
    usable,
    current,
    send,
    endAttempt,
    invalidate,
    dispose,
    begin,
    setAccount,
    requestNonce,
    requestVerdict,
    accepts,
    setVerified,
    answerVerdict,
  })
}
