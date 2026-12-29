import { css } from '@firebolt-dev/css'
import { useEffect, useRef, useState } from 'react'
import 'moment'

import { AvatarPane } from './AvatarPane'
import { isTouch } from '../utils'
import { Sidebar } from './Sidebar'
import { WalletButton } from './WalletButton'
import { ErrorBoundary } from './ErrorBoundary'
import { LinkConfirm } from './LinkConfirm'
import { Chat } from './CoreUIChat'
import { Disconnected, LoadingOverlay, KickedOverlay } from './CoreUIOverlays'
import { ActionsBlock } from './CoreUIActions'
import { Reticle } from './CoreUIReticle'
import { Toast } from './CoreUIToast'
import { TouchBtns, TouchStick } from './CoreUITouch'
import { Confirm } from './CoreUIConfirm'

export function CoreUI({ world }) {
  const ref = useRef()
  // what the world has told so far (ClientUI.latest): this interface may be made again after a render error, long after
  // `ready` and the rest were told
  const [ready, setReady] = useState(() => world.ui.latest.ready)
  const [, setPlayer] = useState(() => world.entities.player)
  const [ui, setUI] = useState(world.ui.state)
  const [, setMenu] = useState(null)
  const [confirm, setConfirm] = useState(() => world.ui.latest.confirm)
  const [link, setLink] = useState(() => world.ui.latest.link)
  const [, setCode] = useState(false)
  const [avatar, setAvatar] = useState(() => world.ui.latest.avatar)
  const [fatal, setFatal] = useState(world.fatalError)
  const [disconnected, setDisconnected] = useState(() => world.ui.latest.disconnect)
  const [kicked, setKicked] = useState(() => world.ui.latest.kick)
  useEffect(() => {
    world.on('ready', setReady)
    world.on('player', setPlayer)
    world.on('ui', setUI)
    world.on('menu', setMenu)
    world.on('confirm', setConfirm)
    world.on('link', setLink)
    world.on('code', setCode)
    world.on('avatar', setAvatar)
    world.on('kick', setKicked)
    world.on('disconnect', setDisconnected)
    world.on('fatal', setFatal)
    // anything told between the render that read these and the listeners above
    const latest = world.ui.latest
    setReady(latest.ready)
    setConfirm(latest.confirm)
    setLink(latest.link)
    setAvatar(latest.avatar)
    setDisconnected(latest.disconnect)
    setKicked(latest.kick)
    setFatal(world.fatalError)
    return () => {
      world.off('ready', setReady)
      world.off('player', setPlayer)
      world.off('ui', setUI)
      world.off('menu', setMenu)
      world.off('confirm', setConfirm)
      world.off('link', setLink)
      world.off('code', setCode)
      world.off('avatar', setAvatar)
      world.off('kick', setKicked)
      world.off('disconnect', setDisconnected)
      world.off('fatal', setFatal)
    }
  }, [])

  useEffect(() => {
    const elem = ref.current
    const onEvent = e => {
      e.isCoreUI = true
    }
    elem.addEventListener('wheel', onEvent)
    elem.addEventListener('click', onEvent)
    elem.addEventListener('pointerdown', onEvent)
    elem.addEventListener('pointermove', onEvent)
    elem.addEventListener('pointerup', onEvent)
    elem.addEventListener('touchstart', onEvent)
    // elem.addEventListener('touchmove', onEvent)
    // elem.addEventListener('touchend', onEvent)
  }, [])
  useEffect(() => {
    document.documentElement.style.fontSize = `${16 * world.prefs.ui}px`
    function onChange(changes) {
      if (changes.ui) {
        document.documentElement.style.fontSize = `${16 * world.prefs.ui}px`
      }
    }
    world.prefs.on('change', onChange)
    return () => {
      world.prefs.off('change', onChange)
    }
  }, [])
  return (
    <div
      ref={ref}
      className='coreui'
      css={css`
        position: absolute;
        inset: 0;
        overflow: hidden;
      `}
    >
      {/* each part on its own (ErrorBoundary.js): one that throws while rendering leaves the others standing */}
      <Part name='disconnected'>
        {(disconnected || fatal) && <Disconnected message={fatal ? 'Physics stopped. Reload to reconnect.' : null} />}
      </Part>
      <Part name='reticle'>{!ui.reticleSuppressors && <Reticle world={world} />}</Part>
      <Part name='toast'>
        <Toast world={world} />
      </Part>
      <Part name='actions'>{ready && <ActionsBlock world={world} />}</Part>
      <Part name='sidebar'>{ready && <Sidebar world={world} ui={ui} />}</Part>
      <Part name='chat'>{ready && <Chat world={world} />}</Part>
      <ErrorBoundary name='avatar pane' mode='panel' resetKey={avatar?.hash}>
        {avatar && <AvatarPane key={avatar.hash} world={world} info={avatar} />}
      </ErrorBoundary>
      <Part name='loading'>{!ready && <LoadingOverlay world={world} />}</Part>
      <Part name='kicked'>{kicked && <KickedOverlay code={kicked} />}</Part>
      <Part name='touch buttons'>{ready && isTouch && <TouchBtns world={world} />}</Part>
      <Part name='touch stick'>{ready && isTouch && <TouchStick world={world} />}</Part>
      {/* a dialog that cannot be shown answers "cancel": whoever asked is waiting on its promise */}
      <ErrorBoundary name='confirm' mode='once' resetKey={confirm} onError={() => confirm?.cancel?.()}>
        {confirm && <Confirm options={confirm} />}
      </ErrorBoundary>
      <Part name='wallet'>{ready && (world.solana || world.evm) && <WalletButton world={world} />}</Part>
      {/* a question that cannot be shown is answered "cancel": the page is not opened */}
      <ErrorBoundary name='link confirm' mode='once' resetKey={link} onError={() => link?.cancel?.()}>
        {link && <LinkConfirm key={link.id} link={link} />}
      </ErrorBoundary>
      <div id='core-ui-portal' />
    </div>
  )
}

// a part of the HUD: tried again by itself when its render throws
function Part({ name, children }) {
  return (
    <ErrorBoundary name={name} mode='quiet'>
      {children}
    </ErrorBoundary>
  )
}
