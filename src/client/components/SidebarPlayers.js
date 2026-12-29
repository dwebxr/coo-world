import { css } from '@firebolt-dev/css'
import { MicIcon, MicOffIcon } from './Icons'
import { UserXIcon, Volume2Icon, HammerIcon, CircleArrowRightIcon, HandCoinsIcon } from 'lucide-react'
import { cls } from './cls'
import { Fragment, useContext, useEffect, useState } from 'react'
import { HintContext } from './Hint'
import { sortBy } from 'lodash-es'
import * as THREE from '../../core/extras/three'
import { Ranks } from '../../core/extras/ranks'
import { TipForm } from './TipForm'
import { toText } from '../../core/extras/scriptText'
import { Pane } from './SidebarPane'

function getPlayers(world) {
  let players = []
  world.entities.players.forEach(player => {
    players.push(player)
  })
  players = sortBy(players, player => player.data.enteredAt)
  return players
}

export function Players({ world, hidden }) {
  const { setHint } = useContext(HintContext)
  const localPlayer = world.entities.player
  const isAdmin = localPlayer.isAdmin()
  const [players, setPlayers] = useState(() => getPlayers(world))
  // 投げゼニのフォームを開いている相手 (一度に 1 人)
  const [tipTarget, setTipTarget] = useState(null)
  const [, setTipRevision] = useState(0)
  useEffect(() => {
    const onChange = () => {
      setPlayers(getPlayers(world))
    }
    // 受け取りの切替や自分の EVM 検証が変わったら Tip ボタンの表示を描き直す
    const onTipChange = () => {
      setTipRevision(n => n + 1)
      setPlayers(getPlayers(world))
    }
    world.entities.on('added', onChange)
    world.entities.on('removed', onChange)
    world.livekit.on('speaking', onChange)
    world.livekit.on('muted', onChange)
    world.on('rank', onChange)
    world.on('name', onChange)
    world.on('evmTips', onTipChange)
    world.on('evm:state', onTipChange)
    // 描画してから購読するまでの間に届いた変更 (ペインを開いた直後の受け取り切替など) を拾い直す
    onTipChange()
    return () => {
      world.entities.off('added', onChange)
      world.entities.off('removed', onChange)
      world.livekit.off('speaking', onChange)
      world.livekit.off('muted', onChange)
      world.off('rank', onChange)
      world.off('name', onChange)
      world.off('evmTips', onTipChange)
      world.off('evm:state', onTipChange)
    }
  }, [])
  const canTip = player =>
    player.isRemote && player.data.evmTips === true && !!world.evm?.isVerified() && world.evm.getTipTokens().length > 0
  const toggleBuilder = player => {
    if (player.data.rank === Ranks.BUILDER) {
      world.network.send('modifyRank', { playerId: player.data.id, rank: Ranks.VISITOR })
    } else {
      world.network.send('modifyRank', { playerId: player.data.id, rank: Ranks.BUILDER })
    }
  }
  const toggleMute = player => {
    world.network.send('mute', { playerId: player.data.id, muted: !player.isMuted() })
  }
  const kick = player => {
    world.network.send('kick', player.data.id)
  }
  const teleportTo = player => {
    // behind player 0.6m (capsule size)
    const position = new THREE.Vector3(0, 0, 1)
    position.applyQuaternion(player.base.quaternion)
    position.multiplyScalar(0.6).add(player.base.position)
    localPlayer.teleport({
      position,
      rotationY: player.base.rotation.y,
    })
  }
  return (
    <Pane hidden={hidden}>
      <div
        className='players'
        css={css`
          background: rgba(11, 10, 21, 0.9);
          border: 1px solid rgba(255, 255, 255, 0.05);
          border-radius: 1.375rem;
          display: flex;
          flex-direction: column;
          min-height: 1rem;
          .players-head {
            height: 3.125rem;
            padding: 0 1rem;
            border-bottom: 1px solid rgba(255, 255, 255, 0.05);
            display: flex;
            align-items: center;
          }
          .players-title {
            flex: 1;
            font-weight: 500;
            font-size: 1rem;
            line-height: 1;
            white-space: nowrap;
            text-overflow: ellipsis;
            overflow: hidden;
          }
          .players-content {
            flex: 1;
            overflow-y: auto;
            padding: 0.5rem 0;
          }
          .players-item {
            display: flex;
            align-items: center;
            padding: 0.1rem 0.5rem 0.1rem 1rem;
            height: 36px;
          }
          .players-name {
            flex: 1;
            display: flex;
            align-items: center;
            span {
              white-space: nowrap;
              text-overflow: ellipsis;
              overflow: hidden;
              margin-right: 0.5rem;
            }
            svg {
              color: rgba(255, 255, 255, 0.6);
            }
          }
          button.players-btn {
            background: none;
            border: none;
            padding: 0;
            font: inherit;
          }
          .players-btn {
            width: 2rem;
            height: 2rem;
            display: flex;
            align-items: center;
            justify-content: center;
            color: rgba(255, 255, 255, 0.8);
            &:hover:not(.readonly) {
              cursor: pointer;
              color: white;
            }
            &.dim {
              color: #556181;
            }
          }
        `}
      >
        <div className='players-head'>
          <div className='players-title'>Players</div>
        </div>
        <div className='players-content noscrollbar'>
          {players.map(player => (
            <Fragment key={player.data.id}>
              <div className='players-item'>
                <div className='players-name'>
                  <span>{toText(player.data.name)}</span>
                  {player.speaking && <Volume2Icon size='1rem' />}
                  {player.isMuted() && <MicOffIcon size='1rem' />}
                </div>
                {isAdmin && player.isRemote && !player.isAdmin() && world.settings.rank < Ranks.BUILDER && (
                  <div
                    className={cls('players-btn', { dim: !player.isBuilder() })}
                    onPointerEnter={() =>
                      setHint(
                        player.isBuilder()
                          ? 'Player is a builder. Click to revoke.'
                          : 'Player is not a builder. Click to allow building.'
                      )
                    }
                    onPointerLeave={() => setHint(null)}
                    onClick={() => toggleBuilder(player)}
                  >
                    <HammerIcon size='1.125rem' />
                  </div>
                )}
                {player.isRemote && localPlayer.outranks(player) && (
                  <div
                    className='players-btn'
                    onPointerEnter={() => setHint('Teleport to player.')}
                    onPointerLeave={() => setHint(null)}
                    onClick={() => teleportTo(player)}
                  >
                    <CircleArrowRightIcon size='1.125rem' />
                  </div>
                )}
                {player.isRemote && localPlayer.outranks(player) && (
                  <div
                    className='players-btn'
                    onPointerEnter={() =>
                      setHint(
                        player.isMuted() ? 'Player is muted. Click to unmute.' : 'Player is not muted. Click to mute.'
                      )
                    }
                    onPointerLeave={() => setHint(null)}
                    onClick={() => toggleMute(player)}
                  >
                    {player.isMuted() ? <MicOffIcon size='1.125rem' /> : <MicIcon size='1.125rem' />}
                  </div>
                )}
                {player.isRemote && localPlayer.outranks(player) && (
                  <div
                    className='players-btn'
                    onPointerEnter={() => setHint('Kick this player.')}
                    onPointerLeave={() => setHint(null)}
                    onClick={() => kick(player)}
                  >
                    <UserXIcon size='1.125rem' />
                  </div>
                )}
                {canTip(player) && (
                  // キーボードでも押せる本物の button。Enter / Space はワールドの操作 (チャット・ジャンプ) に渡さない
                  <button
                    type='button'
                    className='players-btn players-tip'
                    aria-label={`Tip ${player.data.name}`}
                    aria-expanded={tipTarget === player.data.id}
                    onPointerEnter={() => setHint('Send this player a tip from your wallet.')}
                    onPointerLeave={() => setHint(null)}
                    onKeyDown={e => e.stopPropagation()}
                    onKeyUp={e => e.stopPropagation()}
                    onClick={e => {
                      if (e.detail > 0) e.currentTarget.blur()
                      setTipTarget(tipTarget === player.data.id ? null : player.data.id)
                    }}
                  >
                    <HandCoinsIcon size='1.125rem' />
                  </button>
                )}
              </div>
              {/* 開いたフォームは、送金中に相手が受け取りをやめても結果 (送信済み・リンク) を見せるため残す。
                  次の送金はサーバーの tip intent が断る */}
              {tipTarget === player.data.id && (
                <TipForm world={world} player={player} onClose={() => setTipTarget(null)} />
              )}
            </Fragment>
          ))}
        </div>
      </div>
    </Pane>
  )
}
