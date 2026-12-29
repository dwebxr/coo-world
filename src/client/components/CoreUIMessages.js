import { css } from '@firebolt-dev/css'
import { useEffect, useRef, useState } from 'react'
import { HandCoinsIcon, InfoIcon } from 'lucide-react'
import { cls } from '../utils'
import { toText } from '../../core/extras/scriptText'
import { CHAT_APP_NAME_MAX_LENGTH, CHAT_BODY_MAX_LENGTH, CHAT_VIA_ID_MAX_LENGTH } from '../../core/extras/chatPolicy'
import { NAME_MAX_LENGTH } from '../../core/extras/entityModifyPolicy'

export function MiniMessages({ world }) {
  const [msg, setMsg] = useState(null)
  useEffect(() => {
    let init
    return world.chat.subscribe(msgs => {
      if (!init) {
        init = true
        return // skip first
      }
      const msg = msgs[msgs.length - 1]
      // a cleared chat (Chat.clear, deserialize([])) has no last line: the line shown goes, as in the full chat
      if (!msg) return setMsg(null)
      if (msg.fromId === world.network.id) return
      setMsg(msg)
    })
  }, [])
  useEffect(() => {
    const timerId = setTimeout(() => {
      setMsg(null)
    }, 4000)
    return () => clearTimeout(timerId)
  }, [msg])
  if (!msg) return null
  return <Message msg={msg} />
}

export function Messages({ world, active }) {
  const initRef = useRef()
  const contentRef = useRef()
  const spacerRef = useRef()
  // const [now, setNow] = useState(() => moment())
  const [msgs, setMsgs] = useState([])
  useEffect(() => {
    return world.chat.subscribe(setMsgs)
  }, [])
  // useEffect(() => {
  //   let timerId
  //   const updateNow = () => {
  //     setNow(moment())
  //     timerId = setTimeout(updateNow, MESSAGES_REFRESH_RATE * 1000)
  //   }
  //   timerId = setTimeout(updateNow, MESSAGES_REFRESH_RATE * 1000)
  //   return () => clearTimeout(timerId)
  // }, [])
  useEffect(() => {
    if (!msgs.length) return
    const didInit = !initRef.current
    if (didInit) {
      spacerRef.current.style.height = contentRef.current.offsetHeight + 'px'
    }
    setTimeout(() => {
      contentRef.current?.scroll({
        top: 9999999,
        behavior: didInit ? 'instant' : 'smooth',
      })
    }, 10)
    initRef.current = true
  }, [msgs])
  useEffect(() => {
    const content = contentRef.current
    // const spacer = spacerRef.current
    // spacer.style.height = content.offsetHeight + 'px'
    const observer = new ResizeObserver(() => {
      contentRef.current?.scroll({
        top: 9999999,
        behavior: 'instant',
      })
    })
    observer.observe(content)
    return () => {
      observer.disconnect()
    }
  }, [])
  return (
    <div
      ref={contentRef}
      className={cls('messages noscrollbar', { active })}
      css={css`
        /* padding: 0 0 0.5rem; */
        /* margin-bottom: 20px; */
        flex: 1;
        max-height: 16rem;
        transition: all 0.15s ease-out;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        overflow-y: auto;
        -webkit-mask-image: linear-gradient(to top, black calc(100% - 10rem), black 10rem, transparent);
        mask-image: linear-gradient(to top, black calc(100% - 10rem), black 10rem, transparent);
        &.active {
          pointer-events: auto;
        }
        .messages-spacer {
          flex-shrink: 0;
        }
      `}
    >
      <div className='messages-spacer' ref={spacerRef} />
      {msgs.map(msg => (
        <Message key={msg.id} msg={msg} /*now={now}*/ />
      ))}
    </div>
  )
}

// A chat line. Text is rendered only as host strings (toText). The kind is set by the host (chatPolicy.js): system
// and tip lines carry an icon and a colour no other line can show, an app's line always shows the app's name, and
// a player's line always shows the sender. An app line the server relayed from a visitor's connection also shows
// whose (`via`, set by the server: chatPolicy.js CHAT_KINDS): the name, and in the title the player id, which tells
// two visitors of one name apart. It says who relayed the line, not what wrote it. One without it is drawn as before.
// A line without a kind (an older server) is a plain line.
export function Message({ msg }) {
  const kind = msg?.kind
  const body = toText(msg?.body, CHAT_BODY_MAX_LENGTH)
  const from = toText(msg?.from, NAME_MAX_LENGTH)
  let head = null
  if (kind === 'tip') {
    head = (
      <span className='message-marker tip' title='Tip confirmed by the world'>
        <HandCoinsIcon size='0.9375rem' />
      </span>
    )
  } else if (kind === 'system') {
    head = (
      <span className='message-marker system' title='World notice'>
        <InfoIcon size='0.9375rem' />
      </span>
    )
  } else if (kind === 'app') {
    const via = msg.via
    let viaName = ''
    let viaTitle = ''
    if (via && typeof via === 'object') {
      viaName = toText(via.name, NAME_MAX_LENGTH) || 'Anonymous'
      // (the id only when it is text: a number is no player id)
      const id = via.id
      const viaId = typeof id === 'string' ? toText(id, CHAT_VIA_ID_MAX_LENGTH) : ''
      viaTitle = `Relayed from ${viaName}'s connection${viaId ? ` (player id: ${viaId})` : ''}`
    }
    head = (
      <>
        <span className='message-app'>{toText(msg.app, CHAT_APP_NAME_MAX_LENGTH) || 'App'}</span>
        {from && <span className='message-from'>[{from}]</span>}
        {viaName && (
          <span className='message-via' title={viaTitle}>
            via {viaName}
          </span>
        )}
      </>
    )
  } else if (kind === 'player' || msg?.fromId != null) {
    // players' lines always name the sender, even when the name is empty
    head = <span className='message-from'>[{from || 'Anonymous'}]</span>
  } else if (from) {
    head = <span className='message-from'>[{from}]</span>
  }
  return (
    <div
      className={cls('message', { tip: kind === 'tip', system: kind === 'system', app: kind === 'app' })}
      css={css`
        padding: 0.25rem 0;
        line-height: 1.4;
        font-size: 1rem;
        paint-order: stroke fill;
        -webkit-text-stroke: 0.25rem rgba(0, 0, 0, 0.2);
        .message-from {
          margin-right: 0.25rem;
        }
        .message-via {
          margin-right: 0.25rem;
          font-size: 0.8125rem;
          opacity: 0.6;
        }
        .message-marker {
          display: inline-flex;
          vertical-align: -0.125rem;
          margin-right: 0.375rem;
          -webkit-text-stroke: 0;
        }
        .message-app {
          display: inline-block;
          margin-right: 0.375rem;
          padding: 0 0.375rem;
          border-radius: 0.375rem;
          background: rgba(255, 255, 255, 0.14);
          font-size: 0.8125rem;
          -webkit-text-stroke: 0;
        }
        &.tip {
          color: #ffd36b;
        }
        &.system .message-body {
          color: rgba(255, 255, 255, 0.75);
          font-style: italic;
        }
      `}
    >
      {head}
      <span className='message-body'>{body}</span>
    </div>
  )
}
