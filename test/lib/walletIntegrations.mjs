// The client's two wallet integrations (src/client/solana-integration.js, src/client/evm-integration.js) as they are,
// for the tests: what they import is handed in here, once, and `context` adds or replaces what a test wants of its
// own (the environment, the window, the timers).
import { isDeepStrictEqual } from 'node:util'
import { PublicKey } from '@solana/web3.js'
import { Ranks } from '../../src/core/extras/ranks.js'
import {
  isEvmAddress,
  isEvmSigninSignature,
  parseEvmChainIds,
  sameEvmAddress,
} from '../../src/core/extras/evmChains.js'
import { encodeTransfer, isTxHash } from '../../src/core/extras/evmAbi.js'
import {
  KNOWN_CHAINS,
  explorerTxUrl,
  parseTipAmount,
  parseTipTokens,
  tipAmountReason,
} from '../../src/core/extras/evmTokens.js'
import { WALLET_LINKS, isAppScheme, sameHost } from '../../src/core/extras/walletLinks.js'
import * as tipOutcome from '../../src/core/extras/tipOutcome.js'
import { clientWorld, loadClient } from './clientHarness.mjs'

// what the integrations share, with the same timers as the integration
const loadWalletSignIn = context => loadClient('client/walletSignIn.js', 'createWalletSignIn', context)

export const loadSolanaIntegration = context =>
  loadClient('client/solana-integration.js', 'createSolanaIntegration', {
    PublicKey,
    Ranks,
    createWalletSignIn: loadWalletSignIn(context),
    ...context,
  })

export const loadEvmIntegration = context =>
  loadClient('client/evm-integration.js', 'createEvmIntegration', {
    isEvmAddress,
    isEvmSigninSignature,
    parseEvmChainIds,
    sameEvmAddress,
    encodeTransfer,
    isTxHash,
    KNOWN_CHAINS,
    explorerTxUrl,
    parseTipAmount,
    parseTipTokens,
    tipAmountReason,
    WALLET_LINKS,
    isAppScheme,
    sameHost,
    ...tipOutcome,
    createWalletSignIn: loadWalletSignIn(context),
    ...context,
  })

export const NONCE = 'ab'.repeat(32)
export const TEXT = 'Sign in to world.example'

// the account a request names, where it is not the one the wallet gave
const as = (address, account) => (address === account ? '' : ` as ${address}`)
const revoke = data => (isDeepStrictEqual(data, {}) ? 'revoke' : `revoke ${JSON.stringify(data)}`)

// What differs between the two in names only. `account` is as the wallet gives it, `shown` as it is shown once the
// server accepted it; `otherCase` is `account` in other letters' case. `rest`: what a state holds besides its status,
// address and verification while no balance is known. `packets`: the line of each packet (see walletHarness)
export const WALLETS = {
  solana: {
    account: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    shown: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    otherCase: 'TokenKegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    other: 'So11111111111111111111111111111111111111112',
    signature: new Uint8Array(64).fill(42),
    accountEvent: 'accountChanged',
    events: { state: 'solana:state', nonce: 'solana:builderNonce', status: 'solana:walletStatus' },
    rest: { known: false, balance: 0 },
    packets: {
      requestBuilderNonce: (data, account) => `ask nonce ${data.attempt}${as(data.walletAddress, account)}`,
      requestBuilderByToken: (data, account) => `ask verify ${data.attempt}${as(data.walletAddress, account)}`,
      revokeBuilderByToken: revoke,
      tokenBalanceRequest: () => 'ask balance',
      requestBuilderRecheck: () => 'ask recheck',
    },
    onNonce: (network, data) => network.onBuilderNonce(data),
    onStatus: (network, data) => network.onWalletStatus(data),
  },
  evm: {
    account: '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a',
    shown: '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A',
    otherCase: '0x19E7E376E7C213B7E7E7E46CC70A5DD086DAFF2A',
    other: '0x1563915e194D8CfBA1943570603F7606A3115508',
    signature: `0x${'ab'.repeat(65)}`,
    accountEvent: 'accountsChanged',
    events: { state: 'evm:state', nonce: 'evm:nonce', status: 'evm:walletStatus' },
    rest: {},
    packets: {
      requestEvmNonce: (data, account) => `ask nonce ${data.attempt}${as(data.address, account)}`,
      requestEvmVerify: (data, account) => `ask verify ${data.attempt}${as(data.address, account)}`,
      revokeEvmWallet: revoke,
    },
    onNonce: (network, data) => network.onEvmNonce(data),
    onStatus: (network, data) => network.onEvmWalletStatus(data),
  },
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

// One of the two (`kind`) with a wallet that answers when told to, a server played by the test and a clock of its own.
// `h.take()` gives what others noticed of it since the last call, in order, a line each:
//
//   state signing 0x19…       the state it announces: status, address (`-`: none), `yes` when verified, and what is
//                             not usual in it (a balance that is known)
//   ask nonce 1, ask verify 1 a packet to the server for that attempt; also `revoke`, `ask balance` and `ask
//                             recheck`. In brackets, the state at that moment, where it is another than the last
//                             one announced
//   wallet …                  a question to the wallet, or the wallet's own event taken or left
//                             (`as 0x…` after one of these: it names another account than the wallet gave)
//   toast …                   a message to the player
//   script …                  the `wallet` event of app scripts
//   walletconnect …           the WalletConnect steps of the panel
//
// `installed`: whether the browser has the wallet. `world`: that of another harness, to have both in one
export function walletHarness(t, kind, { hasOff = true, installed = true, world: shared } = {}) {
  const names = WALLETS[kind]
  const record = []
  const packets = []
  const world = shared ?? clientWorld()
  world.chat = { add() {} }
  world.entities.player = { data: { id: 'player', rank: Ranks.VISITOR } }
  if (kind === 'solana') {
    world.events = { emit: (name, data) => record.push(`script ${name} ${data.verified ? 'yes' : 'no'}`) }
  }

  const show = ({ status, address, verified, ...rest }) =>
    [
      status,
      address === null ? '-' : String(address),
      ...(verified === false ? [] : [verified === true ? 'yes' : `verified: ${verified}`]),
      ...(isDeepStrictEqual(rest, names.rest) ? [] : [JSON.stringify(rest, Object.keys(rest).sort())]),
    ].join(' ')
  let announced
  world.on(names.events.state, state => {
    announced = show(state)
    record.push(`state ${announced}`)
  })
  world.on('toast', text => record.push(`toast ${text}`))
  world.on('evm:walletconnect', status => record.push(`walletconnect ${status?.state}`))

  // the server's end of the line: `h.reply` is what a send returns, or throws
  const others = shared?.network.send
  world.network.send = (name, data) => {
    if (others && !names.packets[name]) return others(name, data)
    const line = names.packets[name]?.(data, names.account) ?? `${name} ${JSON.stringify(data)}`
    const now = show(api.getState())
    record.push(now === announced ? line : `${line} (${now})`)
    packets.push(data)
    return h.reply(line)
  }

  // the clock of the sign-in (the balance client has its own): a timer ends when `h.wait` gets there
  const timers = new Map()
  let now = 0
  let lastTimer = 0
  const setTimeout = (fn, ms) => {
    timers.set(++lastTimer, { fn, at: now + ms })
    return lastTimer
  }
  const clearTimeout = id => timers.delete(id)

  // the wallet: a question stays open until it is answered or refused
  const listeners = new Set()
  const questions = []
  const ask = (text, usual) => {
    record.push(`wallet ${text}`)
    return new Promise((resolve, reject) => {
      questions.push({
        answer: async (value = usual) => {
          resolve(value)
          await settle()
        },
        refuse: async () => {
          reject(new Error('refused'))
          await settle()
        },
      })
    })
  }
  const leave = method => (event, fn) => {
    record.push(`wallet ${method} ${event}`)
    if (h.wontLeave) throw new Error('wallet')
    listeners.delete(fn)
  }
  const provider = {
    on: (event, fn) => {
      record.push(`wallet on ${event}`)
      listeners.add(fn)
    },
    removeListener: leave('removeListener'),
    ...(hasOff ? { off: leave('off') } : {}),
  }
  if (kind === 'solana') {
    provider.publicKey = { toString: () => names.account }
    provider.connect = () => ask('connect')
    provider.signMessage = bytes => ask(`sign ${new TextDecoder().decode(bytes)}`, { signature: names.signature })
    provider.disconnect = async () => {
      record.push('wallet disconnect')
    }
  } else {
    provider.request = ({ method, params }) => {
      if (method === 'eth_requestAccounts') return ask('connect', [names.account])
      if (method === 'personal_sign') {
        const text = Buffer.from(params[0].slice(2), 'hex').toString()
        return ask(`sign ${text}${as(params[1], names.account)}`, names.signature)
      }
      record.push(`wallet ${method} ${JSON.stringify(params)}`)
      return Promise.resolve(null)
    }
  }

  const window = new EventTarget()
  if (installed) window[kind === 'solana' ? 'solana' : 'ethereum'] = provider
  const env = kind === 'solana' ? { PUBLIC_TOKEN_MINT: names.other } : { PUBLIC_EVM_CHAIN_IDS: '137' }
  const load = kind === 'solana' ? loadSolanaIntegration : loadEvmIntegration
  const api = load({ process: { env }, window, setTimeout, clearTimeout })(world)
  if (!shared) {
    t.after(() => {
      world.network.ws = null
      world.network.destroy()
    })
  }

  const attempt = () => packets.findLast(data => data.attempt).attempt
  const h = {
    ...names,
    world,
    api,
    packets,
    attempt,
    reply: () => true,
    wontLeave: false,
    take: () => record.splice(0),
    settle,
    // the time left of each running timer
    timers: () => [...timers.values()].map(timer => timer.at - now).sort((a, b) => a - b),
    wait: async ms => {
      const end = now + ms
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        now = next[1].at
        timers.delete(next[0])
        next[1].fn()
        await settle()
      }
      now = end
      await settle()
    },
    // nothing is left of an attempt: no timer, no listener for a nonce
    idle: () => timers.size === 0 && world.listenerCount(names.events.nonce) === 0,

    // what each connect() gave, 'pending' until it has; and the last one's
    results: [],
    get result() {
      return h.results.at(-1)
    },
    connect: async () => {
      const i = h.results.push('pending') - 1
      api.connect().then(value => (h.results[i] = value))
      await settle()
    },

    // the wallet's open question that was asked last, and the wallet's own event for its account
    question: () => questions.at(-1),
    answer: value => questions.at(-1).answer(value),
    refuse: () => questions.at(-1).refuse(),
    switchAccount: account => {
      for (const fn of [...listeners]) fn(kind === 'solana' ? account : [account])
    },
    walletListeners: () => listeners.size,

    // the server's packets as src/server/network/{solanaWallet,evmWallet}.js build them, for the last attempt unless
    // `data` names another. They only arrive: what follows from them needs a `settle`
    server: {
      nonce: data => names.onNonce(world.network, { attempt: attempt(), nonce: NONCE, message: TEXT, ...data }),
      cooldown: retryAfterMs => names.onNonce(world.network, { attempt: attempt(), retryAfterMs }),
      accept: data =>
        names.onStatus(world.network, {
          verified: true,
          wallet: names.shown,
          attempt: attempt(),
          ...(kind === 'evm' ? { reason: 'ok' } : {}),
          ...data,
        }),
      refuse: data =>
        names.onStatus(world.network, {
          verified: false,
          attempt: attempt(),
          ...(kind === 'evm' ? { reason: 'bad_request' } : {}),
          ...data,
        }),
      // the one status that names no attempt
      withdraw: () => names.onStatus(world.network, { verified: false }),
    },

    // goes on to where the attempt waits: for the wallet's account, the nonce, the signature or the verdict; or
    // through to the end
    until: async stage => {
      await h.connect()
      await h.from('account', stage)
    },
    from: async (start, stage) => {
      const steps = {
        account: () => h.answer(),
        nonce: () => h.server.nonce(),
        signature: () => h.answer(),
        verdict: () => h.server.accept(),
      }
      const order = Object.keys(steps)
      for (const name of order.slice(order.indexOf(start))) {
        if (name === stage) return
        steps[name]()
        await settle()
      }
    },
  }
  return h
}
