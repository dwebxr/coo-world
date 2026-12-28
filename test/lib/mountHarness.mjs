// Client components mounted by the real react-dom, in Node: effects run, a state that is set is drawn, unmounting
// cleans up. The page is a stand-in with just what react-dom asks of one. It has no layout, no styles and no parsing,
// the focus moves only where the client puts it, and a browser's own behaviour (a label's click reaching its input,
// say) does not happen: what depends on those is for test/e2e.
// An assertion is given what is read from an element, never the element: one that fails would write out all that the
// element hangs on to, which is the whole page and React's side of it, until the memory is used up.
import { setImmediate as turn } from 'node:timers/promises'

import { bundleClient } from './renderHarness.mjs'

const HTML = 'http://www.w3.org/1999/xhtml'

class PageNode {
  childNodes = []
  parentNode = null
  listeners = []

  constructor(ownerDocument, nodeType, nodeName) {
    this.ownerDocument = ownerDocument
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get lastChild() {
    return this.childNodes.at(-1) ?? null
  }

  get nextSibling() {
    const siblings = this.parentNode?.childNodes ?? []
    return siblings[siblings.indexOf(this) + 1] ?? null
  }

  get textContent() {
    return this.childNodes.map(child => child.textContent).join('')
  }

  set textContent(text) {
    this.childNodes = []
    if (text !== '') this.appendChild(this.ownerDocument.createTextNode(text))
  }

  insertBefore(child, before) {
    child.parentNode?.removeChild(child)
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child)
    child.parentNode = this
    return child
  }

  appendChild(child) {
    return this.insertBefore(child, null)
  }

  removeChild(child) {
    // an element that goes takes the focus with it
    for (let at = this.ownerDocument.activeElement; at; at = at.parentNode) {
      if (at === child) this.ownerDocument.activeElement = null
    }
    this.childNodes.splice(this.childNodes.indexOf(child), 1)
    child.parentNode = null
    return child
  }

  getRootNode() {
    return this.ownerDocument
  }

  addEventListener(type, listener, options) {
    const capture = options === true || !!options?.capture
    this.removeEventListener(type, listener, capture)
    this.listeners.push({ type, listener, capture })
  }

  removeEventListener(type, listener, options) {
    const capture = options === true || !!options?.capture
    this.listeners = this.listeners.filter(l => l.type !== type || l.listener !== listener || l.capture !== capture)
  }
}

class PageText extends PageNode {
  constructor(ownerDocument, text) {
    super(ownerDocument, 3, '#text')
    this.nodeValue = text
  }

  get textContent() {
    return this.nodeValue
  }
}

class PageElement extends PageNode {
  attributes = {}
  style = {
    setProperty(name, value) {
      this[name] = value
    },
  }

  constructor(ownerDocument, name, namespaceURI = HTML) {
    super(ownerDocument, 1, name.toUpperCase())
    this.tagName = this.nodeName
    this.namespaceURI = namespaceURI
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }

  removeAttribute(name) {
    delete this.attributes[name]
  }

  get classes() {
    return (this.attributes.class ?? '').split(' ').filter(Boolean)
  }

  // of a <select>
  get options() {
    return findAll(this, e => e.nodeName === 'OPTION')
  }

  // asked by d3 for what it drew before
  querySelectorAll() {
    return []
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }

  // without a layout
  offsetHeight = 0
  scroll() {}

  focus() {
    const { activeElement } = this.ownerDocument
    if (activeElement === this) return
    activeElement?.blur()
    this.ownerDocument.activeElement = this
    send(this, 'focusin')
  }

  blur() {
    if (this.ownerDocument.activeElement !== this) return
    this.ownerDocument.activeElement = null
    send(this, 'focusout')
  }

  click() {}
}

class PageInput extends PageElement {
  selectionStart = 0
  selectionEnd = 0
}

class PageTextarea extends PageInput {
  value = ''

  set defaultValue(text) {
    this.textContent = text
  }
}

function makeDocument() {
  const document = new PageNode(null, 9, '#document')
  const elements = { input: PageInput, textarea: PageTextarea }
  document.createElement = name => new (elements[name] ?? PageElement)(document, name)
  document.createElementNS = (namespace, name) => new PageElement(document, name, namespace)
  document.createTextNode = text => new PageText(document, text)
  // react-dom listens for `input` where the document has this
  document.oninput = null
  document.activeElement = null
  // asked only for style sheets that are there already
  document.querySelector = () => null
  document.querySelectorAll = () => []
  document.documentElement = document.appendChild(document.createElement('html'))
  document.head = document.documentElement.appendChild(document.createElement('head'))
  document.body = document.documentElement.appendChild(document.createElement('body'))
  document.defaultView = globalThis
  return document
}

// The page's globals, set before the client's modules are read (some ask about the screen as they load), and those
// modules with `mount`. `touch`: a page on a phone or a tablet. One page for each test file: it is the process's.
export async function mountClient(contents, { touch = false } = {}) {
  const stored = new Map()
  Object.assign(globalThis, {
    window: globalThis,
    self: globalThis,
    addEventListener() {}, // what listens to the window hears nothing here
    removeEventListener() {},
    document: makeDocument(),
    HTMLIFrameElement: class {},
    localStorage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
    },
    matchMedia: () => ({ matches: touch }),
    devicePixelRatio: 1,
  })
  Object.defineProperty(navigator, 'maxTouchPoints', { value: touch ? 5 : 0, configurable: true })
  const client = await bundleClient(`
    export { createRoot } from 'react-dom/client'
    export { flushSync } from 'react-dom'
    ${contents}
  `)

  const errors = []
  const onError = error => errors.push(error)

  // Runs what a user or the world does, then lets the page draw it. A component that fails to draw fails this, also
  // where the client would catch it.
  async function act(action) {
    const result = client.flushSync(action)
    // what is not drawn at once (a hint, an effect) waits for a turn of the loop, and may ask for another
    for (let i = 0; i < 5; i++) await turn()
    if (errors.length) throw errors.splice(0)[0]
    return result
  }

  // draws the component -> its `box` on the page, `draw(props)` with other props, `unmount()`. One that fails to draw
  // is taken off the page again
  const mounted = new Set()
  async function mount(component, props) {
    const box = document.body.appendChild(document.createElement('div'))
    const root = client.createRoot(box, { onCaughtError: onError, onUncaughtError: onError })
    const draw = props => act(() => root.render(client.createElement(component, props)))
    const unmount = async () => {
      mounted.delete(unmount)
      await act(() => root.unmount())
      document.body.removeChild(box)
    }
    mounted.add(unmount)
    try {
      await draw(props)
    } catch (error) {
      await unmount()
      throw error
    }
    return { box, draw, unmount }
  }

  // for afterEach: what a test left on the page, also one that failed half way
  async function unmountAll() {
    for (const unmount of mounted) await unmount()
  }

  return { ...client, act, mount, unmountAll }
}

// the elements inside `node` that pass the test, in the order of the page
export function findAll(node, test) {
  return node.childNodes.flatMap(child => [
    ...(child.nodeType === 1 && test(child) ? [child] : []),
    ...findAll(child, test),
  ])
}

// An event as the browser sends it: down to the node and up again, through each listener on the way. -> the event
export function send(node, type, fields = {}) {
  const event = {
    type,
    target: node,
    timeStamp: performance.now(),
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true
    },
    stopPropagation() {
      event.cancelBubble = true
    },
    ...fields,
  }
  const way = [node]
  for (let at = node.parentNode; at; at = at.parentNode) way.push(at)
  for (const [capture, nodes] of [
    [true, way.toReversed()],
    [false, way],
  ]) {
    for (const at of nodes) {
      if (event.cancelBubble) return event
      event.currentTarget = at
      for (const l of [...at.listeners]) if (l.type === type && l.capture === capture) l.listener.call(at, event)
    }
  }
  return event
}
