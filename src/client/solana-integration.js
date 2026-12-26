import { PublicKey } from '@solana/web3.js'
import { Ranks } from '../core/extras/ranks'
import { parseRequiredTokenAmount } from '../core/extras/tokenRequirement'
import { createWalletSignIn } from './walletSignIn'

// デフォルト設定
const DEFAULT_CONFIG = {
  // HYPERトークンのミントアドレス (未設定なら機能無効)
  tokenMint: null,
}

// 実行時に環境変数を解決する。
// ビルド時に焼き込まれる process.env.PUBLIC_* だけでなく、コンテナ起動時に
// /env.js が注入する globalThis.env も見る (Layers.js と同じ慣習)。
// これが無いと Docker/Fly デプロイ経路では PUBLIC_* がビルド時に存在せず設定不能になる。
const resolveEnv = key => {
  const fromBuild = typeof process !== 'undefined' ? process.env?.[key] : undefined
  const fromRuntime = typeof globalThis !== 'undefined' ? globalThis.env?.[key] : undefined
  return fromBuild ?? fromRuntime
}

// requiredTokenAmount はサーバーと同じ読み方 (未設定なら 10,000、0 より大きい数でなければ null)。
// null のワールドではトークンでビルダー権限は付かない。決めるのはサーバーで、ここは表示のためだけ
const buildConfig = () => ({
  ...DEFAULT_CONFIG,
  tokenMint: resolveEnv('PUBLIC_TOKEN_MINT') ?? DEFAULT_CONFIG.tokenMint,
  requiredTokenAmount: parseRequiredTokenAmount(resolveEnv('PUBLIC_REQUIRED_TOKEN_AMOUNT')),
})

const uint8ToBase64 = bytes => {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

const isWalletAddress = value => {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false
  try {
    return new PublicKey(value).toBase58() === value
  } catch {
    return false
  }
}

// サーバーの確認状態とビルド権限は独立して扱う
export function createSolanaIntegration(world) {
  const config = buildConfig()
  if (!config.tokenMint) return null

  const balances = world.network.tokenBalance
  let provider = null
  // 接続の試行と検証の状態。無効化のたびに残高も捨てる (その通知で solana:state が出る)
  const signIn = createWalletSignIn(world, {
    nonceEvent: 'solana:builderNonce',
    noncePacket: { name: 'requestBuilderNonce', addressField: 'walletAddress' },
    onInvalidate: () => balances.invalidate(),
  })
  const { current, send, invalidate } = signIn

  const getState = () => ({
    status: signIn.status,
    address: signIn.address,
    ...balances.peek(),
    verified: signIn.verified,
  })
  const publish = () => world.emit('solana:state', getState())

  const fail = run => {
    if (!current(run)) return
    invalidate('failure')
    signIn.status = 'unverified'
    // 検証要求を送った後の失敗 (確認待ちの期限切れなど) では、遅れて届く成功でサーバーだけが
    // 検証済みのまま残らないように取り下げる。それより前の失敗では、この試行で取り下げるものがないので送らない
    if (run.verifySent) send('revokeBuilderByToken', {})
    publish()
    world.emit('toast', 'Could not verify your wallet. Please sign again.')
  }

  // このゲートを通った status だけがキャッシュとスクリプトイベントに影響する
  const onWalletStatus = data => {
    if (!signIn.accepts(data, wallet => wallet === signIn.address && isWalletAddress(wallet))) return
    signIn.setVerified(data.verified)
    balances.invalidate()
    signIn.answerVerdict(data)
    if (world.network.isClient && world.entities.player) {
      world.events.emit('wallet', Object.freeze({ playerId: world.entities.player.data.id, verified: signIn.verified }))
    }
    if (signIn.verified) void balances.get()
  }

  const detachProvider = () => {
    try {
      if (typeof provider?.off === 'function') provider.off('accountChanged', onAccountChanged)
      else provider?.removeListener?.('accountChanged', onAccountChanged)
    } catch {
      // プロバイダー側の例外でもローカルの破棄を進める
    }
    provider = null
  }
  const disconnect = () => {
    invalidate('disconnect')
    send('revokeBuilderByToken', {})
    const previous = provider
    detachProvider()
    // 切断の拒否・永久待ちがローカル状態を保持しないよう、await しない
    try {
      Promise.resolve(previous?.disconnect?.()).catch(() => {})
    } catch {
      // ウォレット側の後始末は best effort
    }
    return true
  }
  const onAccountChanged = () => {
    if (signIn.disposed || !provider) return
    disconnect()
    world.emit('toast', 'Wallet changed. Reconnect and sign again.')
  }

  const connect = async () => {
    if (!signIn.usable()) return null
    const run = signIn.begin()
    publish()
    try {
      detachProvider()
      provider = typeof window !== 'undefined' ? window.solana : null
      if (!provider?.connect || !provider?.signMessage) throw new Error('wallet unavailable')
      const wallet = provider
      provider.on?.('accountChanged', onAccountChanged)
      await wallet.connect()
      if (!current(run)) return null
      const publicKey = wallet.publicKey?.toString()
      if (!isWalletAddress(publicKey)) throw new Error('invalid wallet address')
      signIn.setAccount(run, publicKey)
      publish()
      const challenge = await signIn.requestNonce(run)
      if (!current(run)) return null
      if (!challenge) throw new Error('nonce unavailable')
      const signed = await wallet.signMessage(challenge.bytes, 'utf8')
      if (!current(run)) return null
      const signature = signed?.signature ?? signed
      if (!(signature instanceof Uint8Array) && !Array.isArray(signature)) throw new Error('invalid signature')
      if (signature.length !== 64) throw new Error('invalid signature')
      for (const byte of signature) {
        if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new Error('invalid signature')
      }
      const verdict = signIn.requestVerdict(run, 'requestBuilderByToken', {
        walletAddress: signIn.address,
        signature: uint8ToBase64(signature),
        nonce: challenge.nonce,
        attempt: run.id,
      })
      // 送れた後だけ立てる (送れなかった検証要求のために revoke を送ると、既存のビルダー権限まで外れる)
      run.verifySent = true
      const ack = await verdict
      if (!current(run)) return null
      if (!ack?.verified || !signIn.verified) throw new Error('verification unavailable')
      signIn.endAttempt()
      return signIn.address
    } catch {
      fail(run)
      return null
    }
  }

  const dispose = reason => {
    if (!signIn.dispose(reason)) return
    detachProvider()
    world.off('solana:walletStatus', onWalletStatus)
    world.off('solana:balance', publish)
  }
  world.on('solana:walletStatus', onWalletStatus)
  world.on('solana:balance', publish)
  world.solana = {
    getConfig: () => ({ ...config }),
    getState,
    connect,
    disconnect,
    invalidate,
    dispose,
    isConnected: () => !!signIn.address,
    isVerified: () => signIn.verified,
    getAddress: () => signIn.address,
    getTokenBalance: () => balances.get(),
    getRequiredTokenAmount: () => config.requiredTokenAmount,
    refreshBalance: () => {
      if (signIn.verified && world.entities.player?.data.rank < Ranks.BUILDER) send('requestBuilderRecheck', {})
      return balances.get({ refresh: true })
    },
  }
  return world.solana
}
