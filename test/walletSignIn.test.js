import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NONCE, TEXT, WALLETS, walletHarness } from './lib/walletIntegrations.mjs'

// The sign-in of the two wallet integrations as others see it, in order: what is announced, sent, asked of the wallet
// and told to the player (walletHarness explains the lines). The expected records of the two differ where the two do.
// Which addresses, signatures and wallets each takes, and what it says to the player, is in solanaClient.test.js and
// evmClient.test.js.

const TOAST = {
  solana: 'toast Could not verify your wallet. Please sign again.',
  evm: 'toast Could not verify your EVM wallet. Please sign again.',
}
const REVOKE_PERMISSIONS = 'wallet wallet_revokePermissions [{"eth_accounts":{}}]'

for (const kind of ['solana', 'evm']) {
  const solana = kind === 'solana'
  const harness = (t, options) => walletHarness(t, kind, options)
  const { account: own, shown } = WALLETS[kind]
  const onlySolana = (...lines) => (solana ? lines : [])
  const leave = solana ? 'wallet off accountChanged' : 'wallet removeListener accountsChanged'
  const listen = solana ? 'wallet on accountChanged' : 'wallet on accountsChanged'

  const connecting = address => [
    ...onlySolana(`state ${address ? 'unverified' : 'disconnected'} ${address ?? '-'}`),
    `state connecting ${address ?? '-'}`,
  ]
  const verified = [`state verified ${shown} yes`, ...onlySolana('script wallet yes', 'ask balance')]
  // An attempt that failed once it had its number. The server is told: by Solana's only when it was asked to verify,
  // by the other in any case
  const failed = ({ asked, address = own }) =>
    solana
      ? [`state unverified ${address}`, ...(asked ? ['revoke'] : []), `state unverified ${address}`, TOAST.solana]
      : [`revoke (unverified ${address})`, `state unverified ${address}`, TOAST.evm]
  const disconnected = solana
    ? ['state disconnected -', 'revoke', leave, 'wallet disconnect']
    : ['revoke (disconnected -)', leave, 'state disconnected -', REVOKE_PERMISSIONS]
  const disposed = solana ? ['state disconnected -', leave] : [leave, 'state disconnected -']

  test(`wallet sign-in (${kind}): each step, in order`, async t => {
    const h = harness(t)
    const started = h.connect()
    assert.deepEqual(
      h.take(),
      [...connecting(), listen, 'wallet connect'],
      'the wallet is asked in the same call, while the press of the button counts'
    )
    await started
    assert.deepEqual(h.timers(), [], 'the wallet may take its time')
    await h.answer()
    assert.deepEqual(h.take(), [`state signing ${own}`, 'ask nonce 1'])
    assert.deepEqual(h.timers(), [15000])
    h.server.nonce()
    await h.settle()
    assert.deepEqual(h.take(), [`wallet sign ${TEXT}`])
    assert.ok(h.idle())
    await h.answer()
    assert.deepEqual(h.take(), ['ask verify 1'])
    assert.deepEqual(h.timers(), [15000])
    h.server.accept()
    await h.settle()
    assert.deepEqual(h.take(), verified)
    assert.equal(h.result, shown)
    assert.ok(h.idle())
    const address = solana ? { walletAddress: own } : { address: own }
    assert.deepEqual(h.packets.slice(0, 2), [
      { ...address, attempt: 1 },
      {
        ...address,
        signature: solana ? Buffer.from(h.signature).toString('base64') : h.signature,
        nonce: NONCE,
        attempt: 1,
      },
    ])
  })

  test(`wallet sign-in (${kind}): what it says of itself at each point`, async t => {
    const h = harness(t)
    const says = () => [h.api.isConnected(), h.api.isVerified(), h.api.getAddress()]
    assert.deepEqual(says(), [false, false, null])
    await h.until('nonce')
    assert.deepEqual(says(), [true, false, own])
    await h.from('nonce', 'end')
    assert.deepEqual(says(), [true, true, shown])
    h.server.withdraw()
    assert.deepEqual(says(), [true, false, shown])
    await h.until('signature')
    await h.refuse()
    assert.deepEqual(says(), [true, false, own])
    h.api.disconnect()
    assert.deepEqual(says(), [false, false, null])
  })

  test(`wallet sign-in (${kind}): without a wallet in the browser`, async t => {
    const h = harness(t, { installed: false })
    await h.connect()
    assert.deepEqual(h.take(), [
      ...connecting(),
      'state disconnected -',
      ...onlySolana('state unverified -'),
      TOAST[kind],
    ])
    assert.equal(h.result, null)
  })

  test(`wallet sign-in (${kind}): a wallet that refuses the connection`, async t => {
    const h = harness(t)
    await h.connect()
    h.take()
    await h.refuse()
    assert.deepEqual(h.take(), ['state disconnected -', ...onlySolana('state unverified -'), TOAST[kind]])
    assert.equal(h.result, null)
    h.server.withdraw()
    assert.deepEqual(h.take(), ['state disconnected -', ...onlySolana('script wallet no')])

    // after a sign-in the address stays, while a new attempt waits and when it fails
    await h.until('end')
    h.take()
    await h.connect()
    assert.deepEqual(h.take(), [...connecting(shown), leave, listen, 'wallet connect'])
    await h.refuse()
    assert.deepEqual(h.take(), [...onlySolana(`state unverified ${shown}`), `state unverified ${shown}`, TOAST[kind]])
  })

  test(`wallet sign-in (${kind}): a refused signature, a refused verification`, async t => {
    const h = harness(t)
    await h.until('signature')
    h.take()
    await h.refuse()
    assert.deepEqual(h.take(), failed({ asked: false }))
    assert.equal(h.result, null)
    await h.until('verdict')
    h.take()
    h.server.refuse()
    await h.settle()
    assert.deepEqual(h.take(), [`state signing ${own}`, ...onlySolana('script wallet no'), ...failed({ asked: true })])
    assert.equal(h.result, null)
    assert.ok(h.idle())
  })

  test(`wallet sign-in (${kind}): the server has 15 seconds for the nonce and for the verdict`, async t => {
    for (const [stage, asked] of [
      ['nonce', false],
      ['verdict', true],
    ]) {
      const h = harness(t)
      await h.until(stage)
      h.take()
      await h.wait(14999)
      assert.equal(h.result, 'pending', stage)
      assert.deepEqual(h.take(), [], stage)
      await h.wait(1)
      assert.equal(h.result, null, stage)
      assert.deepEqual(h.take(), failed({ asked }), stage)
      assert.ok(h.idle())
    }
    // the wallet's own questions have no limit
    for (const stage of ['account', 'signature']) {
      const h = harness(t)
      await h.until(stage)
      h.take()
      await h.wait(600_000)
      assert.equal(h.result, 'pending', stage)
      assert.deepEqual(h.take(), [], stage)
    }
  })

  test(`wallet sign-in (${kind}): a packet that is not sent ends the attempt at once`, async t => {
    const replies = {
      false: () => false,
      nothing: () => undefined,
      'something else': () => 1,
      'an exception': () => {
        throw new Error('closed')
      },
    }
    for (const [name, reply] of Object.entries(replies)) {
      for (const [stage, packet] of [
        ['account', 'ask nonce 1'],
        ['signature', 'ask verify 1'],
      ]) {
        const h = harness(t)
        await h.until(stage)
        h.take()
        h.reply = line => (line === packet ? reply() : true)
        await h.answer()
        assert.deepEqual(
          h.take(),
          [...(stage === 'account' ? [`state signing ${own}`] : []), packet, ...failed({ asked: false })],
          `${packet}: ${name}`
        )
        assert.equal(h.result, null)
        assert.ok(h.idle())
      }
    }
  })

  test(`wallet sign-in (${kind}): asked to wait, it asks once more, within the same 15 seconds`, async t => {
    for (const ms of [1, 5000]) {
      const h = harness(t)
      await h.until('nonce')
      h.take()
      h.server.cooldown(ms)
      await h.wait(ms - 1)
      assert.deepEqual(h.take(), [])
      await h.wait(1)
      assert.deepEqual(h.take(), ['ask nonce 1'])
      assert.deepEqual(h.packets[1], h.packets[0], 'the same request')
      assert.deepEqual(h.timers(), [15000 - ms])
      h.server.nonce()
      await h.settle()
      assert.deepEqual(h.take(), [`wallet sign ${TEXT}`])
      assert.ok(h.idle())
    }
    const again = harness(t)
    await again.until('nonce')
    again.server.cooldown(1000)
    await again.wait(1000)
    again.take()
    again.server.cooldown(1000)
    await again.settle()
    assert.deepEqual(again.take(), failed({ asked: false }), 'a second wait')
    assert.ok(again.idle())

    for (const ms of [0, -1, 5001, NaN, Infinity, '1000', null, undefined]) {
      const h = harness(t)
      await h.until('nonce')
      h.take()
      h.server.cooldown(ms)
      await h.settle()
      assert.deepEqual(h.take(), failed({ asked: false }), String(ms))
      assert.ok(h.idle())
    }
    const both = harness(t)
    await both.until('nonce')
    both.take()
    both.server.nonce({ retryAfterMs: undefined })
    await both.settle()
    assert.deepEqual(both.take(), failed({ asked: false }), 'a nonce and a wait in one')

    for (const reply of [
      () => false,
      () => {
        throw new Error('closed')
      },
    ]) {
      const h = harness(t)
      await h.until('nonce')
      h.take()
      h.server.cooldown(1000)
      h.reply = line => (line === 'ask nonce 1' ? reply() : true)
      await h.wait(1000)
      assert.deepEqual(h.take(), ['ask nonce 1', ...failed({ asked: false })], 'the second request is not sent')
      assert.ok(h.idle())
    }
  })

  test(`wallet sign-in (${kind}): what it signs is a text of 1 to 1,024 bytes`, async t => {
    for (const [message, taken] of [
      ['a', true],
      ['a'.repeat(1024), true],
      ['é'.repeat(512), true],
      ['', false],
      ['a'.repeat(1025), false],
      ['é'.repeat(513), false],
      [undefined, false],
      [7, false],
    ]) {
      const h = harness(t)
      await h.until('nonce')
      h.take()
      h.server.nonce({ message })
      await h.settle()
      assert.deepEqual(h.take(), taken ? [`wallet sign ${message}`] : failed({ asked: false }))
    }
  })

  // What comes for an attempt that has ended (an answer of the wallet or the server, a deadline) is met with silence.
  // `cooldown`: it waits to ask for the nonce a second time
  const STAGES = ['account', 'nonce', 'cooldown', 'signature', 'verdict']
  const LATE = ['yes', 'no']
  const reach = async (h, stage) => {
    await h.until(stage === 'cooldown' ? 'nonce' : stage)
    if (stage === 'cooldown') h.server.cooldown(5000)
  }
  // the late answer to what the attempt waited for, whatever was asked since
  const lateAnswer = (h, stage, attempt, question) => async late => {
    if (stage === 'account' || stage === 'signature') await question[late === 'yes' ? 'answer' : 'refuse']()
    else if (stage === 'verdict') h.server[late === 'yes' ? 'accept' : 'refuse']({ attempt })
    else h.server.nonce({ attempt, ...(late === 'yes' ? {} : { message: '' }) })
    await h.settle()
  }
  const asksWallet = stage => stage === 'account' || stage === 'signature'

  for (const [name, end, seen] of [
    ['a disconnect', h => h.api.disconnect(), disconnected],
    ['the end of the connection', h => h.api.dispose('close'), disposed],
  ]) {
    test(`wallet sign-in (${kind}): ${name} ends an attempt wherever it is`, async t => {
      for (const stage of STAGES) {
        for (const late of LATE) {
          const h = harness(t)
          await reach(h, stage)
          h.take()
          end(h)
          assert.deepEqual(h.take(), seen, stage)
          assert.equal(h.walletListeners(), 0)
          assert.ok(h.idle(), `${stage}: no timer, no listener`)
          await h.settle()
          assert.equal(h.result, asksWallet(stage) ? 'pending' : null, stage)
          await lateAnswer(h, stage, 1, h.question())(late)
          assert.equal(h.result, null, stage)
          await h.wait(30_000)
          assert.deepEqual(h.take(), [], `${stage}, then a late ${late}`)
          assert.equal(h.api.isVerified(), false)
        }
      }
    })
  }

  test(`wallet sign-in (${kind}): a stopped world goes on with no attempt; its end disposes of them`, async t => {
    for (const stage of STAGES) {
      for (const late of LATE) {
        const h = harness(t)
        await reach(h, stage)
        h.take()
        h.world.fatalError = 'stopped'
        await lateAnswer(h, stage, 1, h.question())(late)
        assert.deepEqual(h.take(), [], `${stage}, then a late ${late}`)
        assert.equal(h.result, asksWallet(stage) ? null : 'pending')
        h.world.emit('fatal', 'stopped')
        assert.deepEqual(h.take(), disposed, stage)
        assert.ok(h.idle())
        await h.settle()
        assert.equal(h.result, null, stage)
      }
      // (before that end, what waits for the server gives up when its time is over, silently as well)
      const h = harness(t)
      await reach(h, stage)
      h.take()
      h.world.fatalError = 'stopped'
      await h.wait(stage === 'cooldown' ? 5000 : 15000)
      assert.equal(h.result, asksWallet(stage) ? 'pending' : null, stage)
      assert.ok(h.idle(), stage)
      assert.deepEqual(h.take(), [], stage)
    }
  })

  test(`wallet sign-in (${kind}): an answer and a disconnect in the same moment: the disconnect counts`, async t => {
    for (const [stage, arrives, seen] of [
      ['nonce', h => h.server.nonce(), []],
      ['verdict', h => h.server.accept(), verified],
    ]) {
      const h = harness(t)
      await h.until(stage)
      h.take()
      arrives(h)
      h.api.disconnect()
      await h.settle()
      assert.deepEqual(h.take(), [...seen, ...disconnected], `${stage}: the wallet is asked nothing more`)
      assert.equal(h.result, null, stage)
      assert.equal(h.api.getState().status, 'disconnected')
    }
  })

  test(`wallet sign-in (${kind}): a new attempt takes the place of the one before it`, async t => {
    for (const stage of STAGES) {
      for (const late of LATE) {
        const h = harness(t)
        await reach(h, stage)
        h.take()
        const answerFirst = lateAnswer(h, stage, 1, h.question())
        await h.connect()
        const address = stage === 'account' ? undefined : own
        assert.deepEqual(h.take(), [...connecting(address), leave, listen, 'wallet connect'], stage)
        assert.deepEqual(h.results, [asksWallet(stage) ? 'pending' : null, 'pending'], stage)
        assert.ok(h.idle(), stage)
        await h.from('account', 'nonce')
        // an attempt gets its number with the account
        const second = stage === 'account' ? 1 : 2
        assert.deepEqual(h.take(), [`state signing ${own}`, `ask nonce ${second}`])
        // (both would have the number 1 there: only the wallet's answer is late)
        await answerFirst(late)
        assert.deepEqual(h.results, [null, 'pending'], stage)
        assert.deepEqual(h.take(), [], `${stage}, then a late ${late}`)
        assert.deepEqual(h.timers(), [15000], 'the wait of the new one only')
        await h.from('nonce', 'end')
        assert.deepEqual(h.take(), [`wallet sign ${TEXT}`, `ask verify ${second}`, ...verified])
        assert.deepEqual(h.results, [null, shown], stage)
      }
    }
  })

  test(`wallet sign-in (${kind}): the number of an attempt is not used again`, async t => {
    for (const [name, end] of [
      ['a disconnect', h => h.api.disconnect()],
      ['a refusal', h => h.server.refuse()],
      ['a sign-in', h => h.server.accept()],
    ]) {
      const h = harness(t)
      await h.until('verdict')
      end(h)
      await h.settle()
      await h.until('nonce')
      assert.equal(h.attempt(), 2, name)
      await h.from('nonce', 'verdict')
      h.take()
      h.server.nonce({ attempt: 1 })
      h.server.accept({ attempt: 1 })
      h.server.refuse({ attempt: 1 })
      await h.settle()
      assert.deepEqual(h.take(), [], name)
      assert.equal(h.result, 'pending')
      assert.equal(h.api.isVerified(), false)
    }
  })

  test(`wallet sign-in (${kind}): the other wallet's sign-in at the same time is a sign-in of its own`, async t => {
    const h = harness(t)
    const other = walletHarness(t, solana ? 'evm' : 'solana', { world: h.world })
    await h.until('nonce')
    await other.until('nonce')
    assert.deepEqual([h.attempt(), other.attempt()], [1, 1])
    h.take()
    other.take()
    await h.from('nonce', 'verdict')
    assert.deepEqual(h.take(), [`wallet sign ${TEXT}`, 'ask verify 1'])
    assert.deepEqual(other.take(), [])
    assert.deepEqual([h.result, other.result], ['pending', 'pending'])
    other.api.disconnect()
    await h.settle()
    assert.deepEqual(h.take(), [])
    assert.deepEqual([h.result, other.result], ['pending', null])
    h.server.accept()
    await h.settle()
    assert.equal(h.result, shown)
    assert.equal(h.api.isVerified(), true)
    assert.equal(other.api.isVerified(), false)

    // and both can be signed in
    await other.until('end')
    await h.until('end')
    assert.deepEqual([h.result, other.result], [shown, other.shown])
    assert.deepEqual([h.api.isVerified(), other.api.isVerified()], [true, true])
  })

  test(`wallet sign-in (${kind}): statuses that are not for it change nothing`, async t => {
    const h = harness(t)
    const status = data => h.world.emit(h.events.status, data)
    const ignored = () => {
      const attempt = h.attempt()
      h.server.accept({ attempt: attempt + 1 })
      h.server.refuse({ attempt: attempt + 1 })
      for (const none of [undefined, null, 0]) {
        h.server.accept({ attempt: none })
        h.server.refuse({ attempt: none })
      }
      for (const wallet of [h.other, undefined, null, ...onlySolana(h.otherCase)]) h.server.accept({ wallet })
      for (const verified of [0, 1, 'yes', null, undefined]) {
        h.server.accept({ verified })
        status({ verified })
      }
      status({ verified: true, wallet: shown })
      status(undefined)
      status(null)
    }
    await h.until('verdict')
    h.take()
    ignored()
    await h.settle()
    assert.deepEqual(h.take(), [])
    assert.equal(h.result, 'pending')
    h.server.accept(solana ? {} : { wallet: h.otherCase })
    await h.settle()
    const accepted = solana ? shown : h.otherCase
    assert.equal(h.result, accepted)

    // once signed in, the attempt is over: only a status without one is taken
    h.take()
    h.server.refuse()
    h.server.accept()
    ignored()
    await h.settle()
    assert.deepEqual(h.take(), [])
    assert.equal(h.api.isVerified(), true)
    h.world.fatalError = 'stopped'
    h.server.withdraw()
    assert.deepEqual(h.take(), [], 'the world stopped')
    h.world.fatalError = null
    h.server.withdraw()
    assert.deepEqual(h.take(), [`state unverified ${accepted}`, ...onlySolana('script wallet no')])
    h.api.dispose('close')
    h.take()
    h.server.withdraw()
    h.world.emit('solana:balance')
    assert.deepEqual(h.take(), [], 'the connection ended')
  })

  test(`wallet sign-in (${kind}): a status before the server was asked for one`, async t => {
    for (const stage of ['nonce', 'signature']) {
      for (const [arrives, seen] of [
        [h => h.server.accept(), verified],
        [h => h.server.refuse(), [`state signing ${own}`, ...onlySolana('script wallet no')]],
        [h => h.server.withdraw(), [`state signing ${own}`, ...onlySolana('script wallet no')]],
      ]) {
        const h = harness(t)
        await h.until(stage)
        h.take()
        arrives(h)
        await h.settle()
        assert.deepEqual(h.take(), seen, stage)
        // the attempt goes on: the signature is still asked for, and the server's word on it
        await h.from(stage, 'verdict')
        assert.deepEqual(h.take(), [...(stage === 'nonce' ? [`wallet sign ${TEXT}`] : []), 'ask verify 1'])
        assert.equal(h.result, 'pending')
        await h.from('verdict', 'end')
        assert.equal(h.result, shown)
      }
    }
  })

  test(`wallet sign-in (${kind}): the server withdraws while its verdict is awaited, or with it`, async t => {
    const h = harness(t)
    await h.until('verdict')
    h.take()
    h.server.withdraw()
    await h.settle()
    assert.deepEqual(h.take(), [`state signing ${own}`, ...onlySolana('script wallet no'), ...failed({ asked: true })])

    // a verdict and its withdrawal, or a refusal and a success, in the same moment: not signed in
    const withdrawn = harness(t)
    await withdrawn.until('verdict')
    withdrawn.take()
    withdrawn.server.accept()
    withdrawn.server.withdraw()
    assert.deepEqual(withdrawn.take(), [...verified, `state unverified ${shown}`, ...onlySolana('script wallet no')])
    await withdrawn.settle()
    assert.deepEqual(
      withdrawn.take(),
      solana ? failed({ asked: true }) : ['revoke', `state unverified ${shown}`, TOAST.evm]
    )
    assert.equal(withdrawn.result, null)
    const refused = harness(t)
    await refused.until('verdict')
    refused.take()
    refused.server.refuse()
    refused.server.accept()
    assert.deepEqual(refused.take(), [`state signing ${own}`, ...onlySolana('script wallet no'), ...verified])
    await refused.settle()
    assert.deepEqual(refused.take(), failed({ asked: true, address: shown }))
    assert.equal(refused.result, null)
    assert.equal(refused.api.isVerified(), false)
  })

  test(`wallet sign-in (${kind}): a disconnect once signed in, and a second one`, async t => {
    const h = harness(t)
    await h.until('end')
    h.take()
    assert.equal(h.api.disconnect(), true)
    assert.deepEqual(h.take(), disconnected)
    assert.equal(h.walletListeners(), 0)
    assert.equal(h.api.isConnected(), false)
    assert.equal(h.api.disconnect(), true)
    assert.deepEqual(h.take(), solana ? ['state disconnected -', 'revoke'] : ['revoke', 'state disconnected -'])
    // the end of the connection has nothing of the wallet's left to leave
    h.api.dispose('close')
    assert.deepEqual(h.take(), ['state disconnected -'])
  })

  test(`wallet sign-in (${kind}): a wallet whose events cannot be left is let go all the same`, async t => {
    const h = harness(t)
    await h.until('end')
    h.take()
    h.wontLeave = true
    assert.equal(h.api.disconnect(), true)
    assert.deepEqual(h.take(), disconnected)
    h.switchAccount(h.other)
    assert.deepEqual(h.take(), [], 'its events are not listened to')
    h.api.dispose('close')
    assert.deepEqual(h.take(), ['state disconnected -'])
  })

  test(`wallet sign-in (${kind}): after the end of the connection, or in a stopped world, nothing starts`, async t => {
    const h = harness(t)
    await h.until('nonce')
    h.api.dispose('close')
    h.take()
    h.api.dispose('close')
    await h.connect()
    assert.equal(h.result, null)
    assert.deepEqual(h.take(), [])
    const stopped = harness(t)
    stopped.world.fatalError = 'stopped'
    await stopped.connect()
    assert.equal(stopped.result, null)
    assert.deepEqual(stopped.take(), [])
  })
}

test('wallet sign-in (solana): a known balance is in the state until the sign-in ends', async t => {
  const h = walletHarness(t, 'solana')
  await h.until('end')
  h.take()
  h.world.network.onTokenBalance({ id: h.packets.at(-1).id, verified: true, known: true, balance: 12 })
  assert.deepEqual(h.take(), [`state verified ${h.shown} yes {"balance":12,"known":true}`])
  h.api.disconnect()
  assert.deepEqual(h.take().slice(0, 2), ['state disconnected -', 'revoke'])
})

test('wallet sign-in (solana): the balance is read again on request, and the grant checked only while verified', async t => {
  const h = walletHarness(t, 'solana')
  await h.until('nonce')
  h.take()
  h.api.refreshBalance()
  assert.deepEqual(h.take(), [])
  await h.from('nonce', 'end')
  h.world.network.onTokenBalance({ id: h.packets.at(-1).id, verified: true, known: true, balance: 12 })
  h.take()
  h.api.refreshBalance()
  assert.deepEqual(h.take(), ['ask recheck', 'ask balance'])
})

test('wallet sign-in (solana): a signature can be a plain list of bytes', async t => {
  const h = walletHarness(t, 'solana')
  await h.until('signature')
  await h.answer({ signature: Array.from(h.signature) })
  assert.equal(h.packets.at(-1).signature, Buffer.from(h.signature).toString('base64'))
})

test('wallet sign-in (solana): another account while the wallet connects ends the attempt', async t => {
  const h = walletHarness(t, 'solana')
  await h.connect()
  h.take()
  h.switchAccount(h.other)
  assert.deepEqual(h.take(), [
    'state disconnected -',
    'revoke',
    'wallet off accountChanged',
    'wallet disconnect',
    'toast Wallet changed. Reconnect and sign again.',
  ])
  await h.answer()
  assert.deepEqual(h.take(), [])
  assert.equal(h.result, null)
})

test('wallet sign-in (solana): a wallet without off() is left with removeListener()', async t => {
  const h = walletHarness(t, 'solana', { hasOff: false })
  await h.until('end')
  h.take()
  h.api.disconnect()
  assert.deepEqual(h.take(), [
    'state disconnected -',
    'revoke',
    'wallet removeListener accountChanged',
    'wallet disconnect',
  ])
  assert.equal(h.walletListeners(), 0)
})

test('wallet sign-in (evm): the message is about the refusal, by the last reason the server gave', async t => {
  const EXPIRED = 'toast Signature expired. Please sign again.'
  const INVALID = 'toast Signature not accepted. Please sign again.'
  const reason = 'nonce_expired'
  for (const [name, statuses, toast] of [
    ['a reason', [server => server.refuse({ reason })], EXPIRED],
    ['another after it', [s => s.refuse({ reason }), s => s.refuse({ reason: 'signature_invalid' })], INVALID],
    ['then a refusal without one', [s => s.refuse({ reason }), s => s.refuse({ reason: undefined })], EXPIRED],
    ['then one that is not a text', [s => s.refuse({ reason }), s => s.refuse({ reason: 7 })], EXPIRED],
    ['one with a success', [s => s.accept({ reason }), s => s.withdraw()], TOAST.evm],
  ]) {
    const h = walletHarness(t, 'evm')
    await h.until('verdict')
    for (const status of statuses) status(h.server)
    await h.settle()
    assert.equal(h.take().at(-1), toast, name)
  }
  const h = walletHarness(t, 'evm')
  await h.until('verdict')
  h.world.emit(h.events.status, { verified: false, reason })
  await h.settle()
  assert.equal(h.take().at(-1), TOAST.evm, 'one that names no attempt')
})

test('wallet sign-in (evm): Cancel ends an attempt wherever it is', async t => {
  const { account: own } = WALLETS.evm
  for (const stage of ['account', 'nonce', 'signature', 'verdict']) {
    const h = walletHarness(t, 'evm')
    assert.equal(h.api.cancelConnect(), false, 'nothing to cancel')
    await h.until(stage)
    h.take()
    h.world.fatalError = 'stopped'
    assert.equal(h.api.cancelConnect(), false, 'a stopped world')
    assert.deepEqual(h.take(), [])
    h.world.fatalError = null
    assert.equal(h.api.cancelConnect(), true)
    // without an address the wallet is left; with one it stays, for another try
    assert.deepEqual(
      h.take(),
      stage === 'account'
        ? ['wallet removeListener accountsChanged', 'walletconnect idle', 'state disconnected -']
        : [`revoke (unverified ${own})`, 'walletconnect idle', `state unverified ${own}`],
      stage
    )
    assert.equal(h.walletListeners(), stage === 'account' ? 0 : 1, stage)
    assert.ok(h.idle())
    assert.equal(h.api.cancelConnect(), false, 'once')
    if (stage === 'account' || stage === 'signature') await h.answer()
    else if (stage === 'nonce') h.server.nonce()
    else h.server.accept()
    await h.wait(30_000)
    assert.deepEqual(h.take(), [], stage)
    assert.equal(h.result, null, stage)
  }
})

test('wallet sign-in (evm): another account in the wallet ends the sign-in, the same one does not', async t => {
  const { shown, otherCase, other } = WALLETS.evm
  for (const [stage, result] of [
    ['nonce', null],
    ['signature', 'pending'],
    ['verdict', null],
    ['end', shown],
  ]) {
    const h = walletHarness(t, 'evm')
    await h.until(stage)
    h.take()
    h.switchAccount(otherCase)
    assert.deepEqual(h.take(), [], stage)
    h.switchAccount(other)
    assert.deepEqual(
      h.take(),
      [
        'revoke (disconnected -)',
        'wallet removeListener accountsChanged',
        'state disconnected -',
        'toast Wallet account changed. Reconnect and sign again.',
      ],
      stage
    )
    await h.settle()
    assert.equal(h.result, result, stage)
  }
})
