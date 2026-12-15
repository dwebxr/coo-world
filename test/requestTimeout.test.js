// REQUEST_TIMEOUT_S (src/server/requestTimeout.js): the env rule, the Fastify options, the start-up notes, the wiring in
// index.js, and on loopback with the real CSP, upload and error-handler code what is cut and what is not. The limits
// are milliseconds here (600 ms, checked every 50 ms); times are taken with a monotonic clock before anything is sent,
// so a cut can only be measured later than it came, never earlier.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import WebSocket from 'ws'

process.env.JWT_SECRET = 'request-timeout-test-secret'
const { createJWT, readJWT } = await import('../src/core/utils-server.js')
const {
  CHECK_INTERVAL_MS,
  FALLBACK_MS,
  HEADERS_TIMEOUT_MS,
  MAX_S,
  ROOT_BODY_LIMIT,
  readRequestTimeoutEnv,
  requestTimeoutNote,
  serverTimeoutOptions,
} = await import('../src/server/requestTimeout.js')
const { uploadRoutes } = await import('../src/server/uploadRoutes.js')
const { createUploadLimits, readUploadLimitsEnv } = await import('../src/server/uploadLimits.js')
const { cspReportRoute } = await import('../src/server/cspReports.js')
const { errorHandler } = await import('../src/server/errorHandler.js')

const root = fileURLToPath(new URL('..', import.meta.url))
const ERROR = /^\[envs\] REQUEST_TIMEOUT_S must be a whole number of seconds from 0 to 86400 \(0 turns the limit off\)$/
const TIMEOUT_408 = '{"error":"Request Timeout","message":"Client Timeout","statusCode":408}'

// --- the rule ---

test('env: unset or empty is the header limit plus the slot timeout, or 180 s without one', () => {
  for (const raw of [undefined, '']) {
    const env = raw === undefined ? {} : { REQUEST_TIMEOUT_S: raw }
    assert.deepEqual(readRequestTimeoutEnv(env, { slotTimeoutMs: 120_000 }), {
      requestTimeoutMs: 180_000,
      from: 'slot',
      slotTimeoutMs: 120_000,
      capped: false,
    })
    assert.deepEqual(readRequestTimeoutEnv(env, { slotTimeoutMs: 0 }), {
      requestTimeoutMs: FALLBACK_MS,
      from: 'fallback',
      slotTimeoutMs: 0,
      capped: false,
    })
  }
  assert.equal(HEADERS_TIMEOUT_MS, 60_000)
  assert.equal(FALLBACK_MS, 180_000)
  assert.equal(readRequestTimeoutEnv({}).requestTimeoutMs, FALLBACK_MS, 'no slot timeout given')
  assert.equal(readRequestTimeoutEnv({}, { slotTimeoutMs: 600_000 }).requestTimeoutMs, 660_000)
  assert.equal(readRequestTimeoutEnv({}, { slotTimeoutMs: 500 }).requestTimeoutMs, 60_500)
  // UPLOAD_SLOT_TIMEOUT_S may have a fraction; Fastify takes whole milliseconds
  assert.equal(readRequestTimeoutEnv({}, { slotTimeoutMs: 1.5 }).requestTimeoutMs, 60_002)
  const big = readRequestTimeoutEnv({}, { slotTimeoutMs: 1e12 })
  assert.equal(big.requestTimeoutMs, MAX_S * 1000)
  assert.equal(big.capped, true)
  const edge = readRequestTimeoutEnv({}, { slotTimeoutMs: MAX_S * 1000 - HEADERS_TIMEOUT_MS })
  assert.equal(edge.requestTimeoutMs, MAX_S * 1000)
  assert.equal(edge.capped, false)
})

test('env: digits from 0 to 86400 win over the derivation; 0 is no limit; anything else throws', () => {
  for (const [raw, ms] of [
    ['0', 0],
    ['1', 1000],
    ['007', 7000],
    ['30', 30_000],
    ['86400', 86_400_000],
  ]) {
    for (const slotTimeoutMs of [0, 120_000, 1e9]) {
      assert.deepEqual(readRequestTimeoutEnv({ REQUEST_TIMEOUT_S: raw }, { slotTimeoutMs }), {
        requestTimeoutMs: ms,
        from: 'env',
        slotTimeoutMs,
        capped: false,
      })
    }
  }
  for (const raw of ['-1', '1.5', '1e2', ' 5', '5 ', '0x10', '86401', '180000', 'abc', 'Infinity', '١٢']) {
    assert.throws(
      () => readRequestTimeoutEnv({ REQUEST_TIMEOUT_S: raw }, { slotTimeoutMs: 120_000 }),
      { message: ERROR },
      raw
    )
  }
})

test('options: the request limit, a header limit not above it, the check interval, and nothing else', () => {
  assert.equal(CHECK_INTERVAL_MS, 5_000)
  assert.deepEqual(serverTimeoutOptions({ requestTimeoutMs: 180_000 }), {
    requestTimeout: 180_000,
    http: { headersTimeout: 60_000, connectionsCheckingInterval: 5_000 },
  })
  assert.deepEqual(serverTimeoutOptions({ requestTimeoutMs: 20_000 }), {
    requestTimeout: 20_000,
    http: { headersTimeout: 20_000, connectionsCheckingInterval: 5_000 },
  })
  assert.deepEqual(serverTimeoutOptions({ requestTimeoutMs: 0 }), {
    requestTimeout: 0,
    http: { headersTimeout: 60_000, connectionsCheckingInterval: 5_000 },
  })
  assert.deepEqual(serverTimeoutOptions({ requestTimeoutMs: 600 }, { checkIntervalMs: 50 }), {
    requestTimeout: 600,
    http: { headersTimeout: 600, connectionsCheckingInterval: 50 },
  })
})

test('options: a Fastify server made with them has those limits, and keeps its own socket and keep-alive timeouts', async () => {
  for (const requestTimeoutMs of [180_000, 20_000, 0]) {
    const app = Fastify({ logger: false, ...serverTimeoutOptions({ requestTimeoutMs }) })
    await app.ready()
    assert.equal(app.server.requestTimeout, requestTimeoutMs)
    assert.equal(app.server.headersTimeout, requestTimeoutMs > 0 ? Math.min(60_000, requestTimeoutMs) : 60_000)
    assert.equal(app.server.timeout, 0, 'connectionTimeout stays 0')
    assert.equal(app.server.keepAliveTimeout, 72_000, "Fastify's keep-alive timeout")
    await app.close()
  }
})

test('notes: what the server says at start-up, and when it warns', () => {
  const note = (env, slotTimeoutMs) => requestTimeoutNote(readRequestTimeoutEnv(env, { slotTimeoutMs }))
  assert.deepEqual(note({}, 120_000), {
    level: 'log',
    message:
      '[envs] a request must arrive within 180 s of its first byte, its headers within 60 s (REQUEST_TIMEOUT_S is not set: 60 s plus UPLOAD_SLOT_TIMEOUT_S)',
  })
  assert.deepEqual(note({}, 0), {
    level: 'warn',
    message:
      '[envs] a request must arrive within 180 s of its first byte, its headers within 60 s (REQUEST_TIMEOUT_S is not set, UPLOAD_SLOT_TIMEOUT_S is 0): uploads are held to it as well',
  })
  assert.deepEqual(note({}, 1e12), {
    level: 'warn',
    message:
      '[envs] a request must arrive within 86400 s of its first byte, its headers within 60 s (REQUEST_TIMEOUT_S is not set; 60 s plus UPLOAD_SLOT_TIMEOUT_S is above the 86400 s cap): an upload may meet this limit first',
  })
  assert.deepEqual(note({}, 1500), {
    level: 'log',
    message:
      '[envs] a request must arrive within 61.5 s of its first byte, its headers within 60 s (REQUEST_TIMEOUT_S is not set: 60 s plus UPLOAD_SLOT_TIMEOUT_S)',
  })
  assert.deepEqual(note({ REQUEST_TIMEOUT_S: '0' }, 120_000), {
    level: 'warn',
    message:
      "[envs] REQUEST_TIMEOUT_S is 0: a request's body may take any time to arrive, except an admitted upload's (UPLOAD_SLOT_TIMEOUT_S: 120 s); its headers: 60 s",
  })
  assert.deepEqual(note({ REQUEST_TIMEOUT_S: '0' }, 0), {
    level: 'warn',
    message:
      "[envs] REQUEST_TIMEOUT_S is 0: a request's body may take any time to arrive, uploads included (UPLOAD_SLOT_TIMEOUT_S is 0); its headers: 60 s",
  })
  assert.deepEqual(note({ REQUEST_TIMEOUT_S: '30' }, 120_000), {
    level: 'warn',
    message:
      '[envs] a request must arrive within 30 s of its first byte, its headers within 30 s (REQUEST_TIMEOUT_S), less than 60 s plus UPLOAD_SLOT_TIMEOUT_S (180 s together): an upload may meet this limit first',
  })
  assert.equal(note({ REQUEST_TIMEOUT_S: '179' }, 120_000).level, 'warn')
  assert.deepEqual(note({ REQUEST_TIMEOUT_S: '180' }, 120_000), {
    level: 'log',
    message: '[envs] a request must arrive within 180 s of its first byte, its headers within 60 s (REQUEST_TIMEOUT_S)',
  })
  assert.deepEqual(note({ REQUEST_TIMEOUT_S: '600' }, 0), {
    level: 'log',
    message:
      '[envs] a request must arrive within 600 s of its first byte, its headers within 60 s (REQUEST_TIMEOUT_S; UPLOAD_SLOT_TIMEOUT_S is 0: uploads are held to it as well)',
  })
  // UPLOAD_SLOT_TIMEOUT_S may have a fraction: one under a millisecond is still named, and no float noise shows
  assert.match(note({ REQUEST_TIMEOUT_S: '0' }, 0.4).message, /\(UPLOAD_SLOT_TIMEOUT_S: 0\.0004 s\)/)
  assert.match(note({}, 1.1 * 1000).message, /within 61\.1 s of its first byte/)
  assert.match(note({ REQUEST_TIMEOUT_S: '0' }, 0.0021 * 1000).message, /\(UPLOAD_SLOT_TIMEOUT_S: 0\.0021 s\)/)
})

test('index.js: reads the setting with the slot timeout, says it, and builds the one Fastify server with it', () => {
  const source = fs.readFileSync(path.join(root, 'src/server/index.js'), 'utf8')
  assert.match(source, /^import \{[^}]*\breadRequestTimeoutEnv\b[^}]*\} from '\.\/requestTimeout'$/m)
  const uploads = source.indexOf('const uploadLimitsConfig = readUploadLimitsEnv(process.env)')
  const read = source.indexOf(
    'const requestTimeoutConfig = readRequestTimeoutEnv(process.env, { slotTimeoutMs: uploadLimitsConfig.slotTimeoutMs })'
  )
  const said = source.indexOf('const requestTimeoutLine = requestTimeoutNote(requestTimeoutConfig)')
  const shutdown = source.indexOf('const shutdown = installShutdown()')
  assert.ok(
    uploads > 0 && read > uploads && said > read && shutdown > said,
    'read after the upload limits, before shutdown'
  )
  assert.match(source, /^console\[requestTimeoutLine\.level\]\(requestTimeoutLine\.message\)$/m)
  // at the top level: a start-up with a bad value stops before the world exists
  assert.match(source, /^const requestTimeoutConfig = /m)
  assert.equal(source.match(/\bFastify\(/g).length, 1, 'one server')
  // the root body limit and the time limits, on the one server
  assert.ok(
    source
      .replace(/\s+/g, ' ')
      .includes(
        "const fastify = Fastify({ logger: { level: 'error' }, bodyLimit: ROOT_BODY_LIMIT, ...serverTimeoutOptions(requestTimeoutConfig), })"
      )
  )
  assert.match(source, /^import \{[^}]*\bROOT_BODY_LIMIT\b[^}]*\} from '\.\/requestTimeout'$/m)
})

// --- on loopback ---

const LIMIT = 600
const CHECK = 50
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// a raw client: what it received (as text), when the first byte came and when the connection ended, counted from
// `start`, which is taken before the connection is opened. Every one is destroyed at the end (`after`), so a test
// that fails with connections open ends instead of holding its server's close. `maxText`: how much of what it
// receives is kept as text; the 408 is looked for in all of it, a chunk at a time
const clients = new Set()
function rawClient(port, maxText = Infinity) {
  const start = performance.now()
  const socket = net.connect(port, '127.0.0.1')
  clients.add(socket)
  const client = { socket, start, text: '', firstAt: null, at408: null, closedAt: null, trickled: 0 }
  const marker = 'HTTP/1.1 408 '
  let tail = '' // the end of what came before, for a status line split across two chunks
  socket.on('data', data => {
    client.firstAt ??= performance.now() - start
    const chunk = data.toString('latin1')
    if (client.text.length < maxText) client.text += chunk.slice(0, maxText - client.text.length)
    const scan = tail + chunk
    if (client.at408 === null && scan.includes(marker)) client.at408 = performance.now() - start
    tail = scan.slice(1 - marker.length)
  })
  socket.on('error', () => {})
  client.closed = new Promise(resolve =>
    socket.on('close', () => {
      client.closedAt = performance.now() - start
      resolve()
    })
  )
  // a byte every 100 ms, while the connection is open; returns a stop
  client.trickle = (byte = '1') => {
    const timer = setInterval(() => {
      if (socket.destroyed) return clearInterval(timer)
      socket.write(byte)
      client.trickled += byte.length
    }, 100)
    socket.on('close', () => clearInterval(timer))
    return () => clearInterval(timer)
  }
  return client
}
// waits for the connection to close, at most `ms`: past that it is destroyed and the test fails
const within = async (client, ms = 3000) => {
  let timer
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      client.socket.destroy()
      reject(new Error(`still open after ${ms} ms: ${client.text}`))
    }, ms)
  })
  try {
    await Promise.race([client.closed, late])
  } finally {
    clearTimeout(timer)
  }
}
// the next `event` of `emitter`, at most `ms`: an 'error' or a 'close' first, or nothing in time, fails
const next = (emitter, event, ms = 3000) =>
  new Promise((resolve, reject) => {
    const settle = (fn, value) => {
      clearTimeout(timer)
      emitter.off(event, onEvent).off('error', onError).off('close', onClose)
      fn(value)
    }
    const onEvent = (...args) => settle(resolve, args)
    const onError = error => settle(reject, error)
    const onClose = () => settle(reject, new Error(`closed before ${event}`))
    const timer = setTimeout(() => settle(reject, new Error(`no ${event} within ${ms} ms`)), ms)
    emitter.once(event, onEvent).once('error', onError).once('close', onClose)
  })
// a server of a test's own: its connections are closed with it, open or not
const closeServer = async server => {
  server.server.closeAllConnections()
  await server.close()
}
// a status line may follow the previous answer's body directly: these bodies hold no such text
const statuses = text => [...text.matchAll(/HTTP\/1\.1 (\d{3}) [A-Z]/g)].map(match => Number(match[1]))
const waitFor = async (check, ms = 2000) => {
  const end = performance.now() + ms
  while (!check()) {
    if (performance.now() > end) return false
    await sleep(10)
  }
  return true
}

const builderSocket = {
  id: 'builder',
  disconnected: false,
  player: { data: { rank: 1 }, isBuilder: () => true },
}
// the last upload the store was given
let stored = null
const assets = {
  upload: async upload => {
    stored = upload
  },
  exists: async () => false,
}
const uploadOptions = limits => ({
  readJWT,
  getSocket: id => (id === 'builder' ? builderSocket : undefined),
  assets,
  getSettings: () => ({ customAvatars: false, effectiveRank: 0 }),
  maxUploadSize: 1,
  limits,
})
const UPLOAD_HEAD = (token, length) =>
  'POST /api/upload HTTP/1.1\r\nHost: x\r\n' +
  (token ? `Authorization: Bearer ${token}\r\n` : '') +
  `Content-Type: multipart/form-data; boundary=b\r\nContent-Length: ${length}\r\n\r\n--b\r\n`
const POST_HEAD = (url, length, type = 'application/json') =>
  `POST ${url} HTTP/1.1\r\nHost: x\r\nContent-Type: ${type}\r\nContent-Length: ${length}\r\n\r\n`

let token
let app
let limits
// more than the socket buffers hold, so the server is still sending while a client does not read
const BIG = Buffer.alloc(32 * 1024 * 1024, 0x61)
// /held answers when the test calls held.release()
const held = { started: 0, done: 0, release: null }
const errors = []
const consoleError = console.error

before(async () => {
  token = await createJWT({ userId: 'builder' })
  console.error = (...args) => errors.push(args.join(' '))
  limits = createUploadLimits(readUploadLimitsEnv({}))
  app = Fastify({
    logger: false,
    bodyLimit: ROOT_BODY_LIMIT,
    ...serverTimeoutOptions({ requestTimeoutMs: LIMIT }, { checkIntervalMs: CHECK }),
  })
  await app.register(websocket)
  app.register(cspReportRoute, {})
  app.register(uploadRoutes, { ...uploadOptions(limits), slotTimeoutMs: 0 })
  app.get('/health', async () => ({ status: 'ok' }))
  app.get('/ping', async () => 'pong')
  app.post('/slow', async () => {
    await sleep(1300)
    return 'late'
  })
  app.get('/big', async (req, reply) => reply.type('application/octet-stream').send(BIG))
  app.post('/held', async () => {
    held.started++
    await new Promise(resolve => (held.release = resolve))
    held.done++
    return 'held'
  })
  app.get('/ws', { websocket: true }, socket => socket.on('message', message => socket.send(`echo:${message}`)))
  app.setErrorHandler(errorHandler)
  await app.listen({ port: 0, host: '127.0.0.1' })
})
after(async () => {
  console.error = consoleError
  held.release?.()
  for (const socket of clients) socket.destroy()
  await closeServer(app)
})

test('cut: a request not fully received at the limit gets a 408 and is closed, with or without a route', async () => {
  const port = app.server.address().port
  const cases = {
    // a path without a route for POST: Fastify's 404 handling reads a JSON body
    unrouted: [POST_HEAD('/health', 100) + '[', [408]],
    report: [POST_HEAD('/csp-report', 100, 'application/csp-report') + '{', [408]],
    // no token: refused at once in onRequest, and the rest of the body is read and dropped until the cut
    refusedUpload: [UPLOAD_HEAD(null, 1000), [401, 408]],
    admittedUpload: [UPLOAD_HEAD(token, 1000), [408]],
    // a GET is answered without its body being read; Node reads it after the answer
    getWithBody: ['GET /ping HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n', [200, 408]],
    headers: ['POST /health HTTP/1.1\r\nHost: x\r\n', [408], 'X-A: 1\r\n'],
    silent: ['', [408], null],
  }
  const clients = Object.fromEntries(
    Object.entries(cases).map(([name, [first, , byte = '1']]) => {
      const client = rawClient(port)
      if (first) client.socket.write(first)
      if (byte) client.trickle(byte)
      return [name, client]
    })
  )
  // the admitted upload holds its slot while it is pending
  assert.ok(await waitFor(() => limits.stats().active === 1), 'the upload is admitted')
  await Promise.all(Object.values(clients).map(client => within(client)))
  for (const [name, [, expected]] of Object.entries(cases)) {
    const client = clients[name]
    assert.deepEqual(statuses(client.text), expected, `${name}: ${client.text}`)
    assert.ok(client.text.endsWith(TIMEOUT_408), `${name}: Fastify's 408 body last`)
    assert.ok(client.at408 >= LIMIT, `${name}: not before the limit (${client.at408.toFixed(0)} ms)`)
    assert.ok(client.closedAt < 3000, `${name}: closed (${client.closedAt.toFixed(0)} ms)`)
  }
  // the server side settles in its own time: the slot comes back, and the root handler writes its line for a body
  // it was reading (as for a client that hangs up mid-body); the report route writes none
  assert.ok(await waitFor(() => limits.stats().active === 0), 'the slot is given back')
  assert.ok(await waitFor(() => errors.includes('[http] 400 POST /health')), errors.join(' | '))
  assert.ok(await waitFor(() => errors.includes('[http] 400 POST /api/upload')), errors.join(' | '))
  assert.ok(!errors.some(line => line.includes('/csp-report')), errors.join(' | '))
})

test('not cut: handler time, keep-alive idle time and a WebSocket do not count', async () => {
  const port = app.server.address().port
  // a complete body whose handler answers after 1.3 s
  const slow = rawClient(port)
  slow.socket.write(POST_HEAD('/slow', 2) + '{}')
  // keep-alive: a request, 1.3 s of silence, a second request on the same connection
  const idle = rawClient(port)
  idle.socket.write('GET /ping HTTP/1.1\r\nHost: x\r\n\r\n')
  // a WebSocket, still echoing after more than twice the limit
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  ws.on('error', () => {})
  try {
    await next(ws, 'open')
    await sleep(1300)
    idle.socket.write('GET /ping HTTP/1.1\r\nHost: x\r\n\r\n')
    assert.ok(await waitFor(() => statuses(idle.text).length === 2), idle.text)
    assert.deepEqual(statuses(idle.text), [200, 200])
    assert.equal(idle.closedAt, null, 'the idle connection is still open')
    assert.ok(await waitFor(() => slow.text.endsWith('late')), slow.text)
    assert.deepEqual(statuses(slow.text), [200])
    assert.ok(slow.text.endsWith('late'))
    assert.equal(slow.closedAt, null)
    assert.equal(ws.readyState, WebSocket.OPEN, 'the WebSocket is still open')
    ws.send('x')
    const [echo] = await next(ws, 'message')
    assert.equal(String(echo), 'echo:x')
  } finally {
    ws.terminate()
    slow.socket.destroy()
    idle.socket.destroy()
  }
})

test('not cut: the sending of a response, to a client that stops reading for more than twice the limit', async () => {
  const port = app.server.address().port
  const client = rawClient(port, 1024)
  client.socket.pause()
  const sending = next(app.server, 'request')
  client.socket.write('GET /big HTTP/1.1\r\nHost: x\r\n\r\n')
  const [, response] = await sending
  assert.ok(await waitFor(() => response.headersSent), 'the answer has begun')
  await sleep(2.5 * LIMIT)
  // the server is still sending (the client does not read, and the socket buffers hold less than the answer)
  assert.equal(response.writableFinished, false, 'still sending')
  assert.equal(client.closedAt, null, 'still open while the client does not read')
  client.socket.resume()
  const received = () => {
    const end = client.text.indexOf('\r\n\r\n')
    return end < 0 ? 0 : client.socket.bytesRead - end - 4
  }
  assert.ok(await waitFor(() => received() === BIG.length, 5000), `${received()} of ${BIG.length} bytes`)
  assert.deepEqual(statuses(client.text), [200])
  assert.equal(client.at408, null)
  assert.equal(client.closedAt, null)
  client.socket.destroy()
})

test('pipelined: a cut destroys the connection, and an earlier request on it loses its answer but still runs', async () => {
  const port = app.server.address().port
  const { started, done } = held
  const client = rawClient(port)
  client.socket.write(POST_HEAD('/held', 2) + '{}' + POST_HEAD('/health', 100) + '[')
  client.trickle()
  await within(client)
  // cut while the earlier request's handler is still waiting: its answer is not there
  assert.equal(held.started, started + 1, 'the earlier handler started')
  assert.equal(held.done, done, 'and was still waiting at the cut')
  assert.deepEqual(statuses(client.text), [408], client.text)
  assert.ok(client.text.endsWith(TIMEOUT_408))
  assert.ok(client.at408 >= LIMIT, `cut at ${client.at408.toFixed(0)} ms`)
  held.release()
  assert.ok(await waitFor(() => held.done === done + 1), 'the earlier handler runs to its end')
})

test('root body limit: 16 KiB for a body to a path without a route; a longer one is refused and its connection closed', async () => {
  assert.equal(ROOT_BODY_LIMIT, 16 * 1024)
  const port = app.server.address().port
  // valid JSON of exactly `length` bytes
  const json = length => '[' + ' '.repeat(length - 3) + '1]'
  // at the limit: read, then the 404; the connection is kept
  const at = rawClient(port)
  at.socket.write(POST_HEAD('/health', ROOT_BODY_LIMIT) + json(ROOT_BODY_LIMIT))
  assert.ok(await waitFor(() => statuses(at.text).length === 1), at.text)
  assert.deepEqual(statuses(at.text), [404])
  assert.ok(!/^connection: close/im.test(at.text), at.text)
  // and the connection is used again
  at.socket.write('GET /ping HTTP/1.1\r\nHost: x\r\n\r\n')
  assert.ok(await waitFor(() => statuses(at.text).length === 2), at.text)
  assert.deepEqual(statuses(at.text), [404, 200])
  // malformed, of exactly 16 KiB: the parser's 400, so it was read in full (an unread body would get the 404)
  const malformed = rawClient(port)
  malformed.socket.write(POST_HEAD('/health', ROOT_BODY_LIMIT) + '{' + ' '.repeat(ROOT_BODY_LIMIT - 1))
  await within(malformed)
  assert.deepEqual(statuses(malformed.text), [400], malformed.text)
  // one byte more, declared: refused before it is read (only the headers are sent), and closed without a 408
  const declared = rawClient(port)
  declared.socket.write(POST_HEAD('/health', ROOT_BODY_LIMIT + 1))
  await within(declared)
  assert.deepEqual(statuses(declared.text), [413], declared.text)
  assert.match(declared.text, /^connection: close/im)
  assert.ok(await waitFor(() => errors.includes('[http] 413 POST /health')), errors.join(' | '))
  // chunked, growing past the limit: refused and closed when it does
  const chunked = rawClient(port)
  const kib = ' '.repeat(1024)
  chunked.socket.write(
    'POST /health HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n' +
      '1\r\n[\r\n' +
      `400\r\n${kib}\r\n`.repeat(17)
  )
  await within(chunked)
  assert.deepEqual(statuses(chunked.text), [413], chunked.text)
  assert.match(chunked.text, /^connection: close/im)
  at.socket.destroy()
})

test('root body limit: an upload larger than it is taken, by its own parser limit', async () => {
  const data = Buffer.concat([
    Buffer.from('glTF', 'latin1'),
    Buffer.from([2, 0, 0, 0]),
    Buffer.alloc(4 * ROOT_BODY_LIMIT),
  ])
  const boundary = 'rootbodylimit'
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="model.glb"\r\nContent-Type: application/octet-stream\r\n\r\n`
    ),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: payload,
  })
  assert.equal(response.status, 200, await response.text())
  assert.ok(payload.length > ROOT_BODY_LIMIT)
  assert.equal(stored?.name, 'model.glb')
  assert.ok(stored.buffer.equals(data), 'the bytes reach the store')
})

test('slot timer first: an admitted upload with a shorter slot timeout is cut by it, without an answer', async () => {
  const slotLimits = createUploadLimits(readUploadLimitsEnv({}))
  const server = Fastify({
    logger: false,
    // the request limit well above the slot timeout: a stalled event loop must not let the 408 come first
    ...serverTimeoutOptions({ requestTimeoutMs: 5 * LIMIT }, { checkIntervalMs: CHECK }),
  })
  server.register(uploadRoutes, { ...uploadOptions(slotLimits), slotTimeoutMs: 200 })
  await server.listen({ port: 0, host: '127.0.0.1' })
  try {
    const client = rawClient(server.server.address().port)
    client.socket.write(UPLOAD_HEAD(token, 1000))
    client.trickle()
    // admitted: the slot is held (for the 200 ms of the slot timeout)
    assert.ok(await waitFor(() => slotLimits.stats().active === 1), 'admitted')
    await within(client)
    assert.equal(client.text, '', 'closed without an answer')
    assert.ok(client.closedAt >= 190, `${client.closedAt.toFixed(0)} ms`)
    assert.ok(await waitFor(() => slotLimits.stats().active === 0), 'the slot is given back')
  } finally {
    await closeServer(server)
  }
})

test('off: with 0, a trickled body is still being received after twice the limit', async () => {
  const server = Fastify({
    logger: false,
    ...serverTimeoutOptions({ requestTimeoutMs: 0 }, { checkIntervalMs: CHECK }),
  })
  server.post('/x', async () => 'ok')
  await server.listen({ port: 0, host: '127.0.0.1' })
  try {
    const client = rawClient(server.server.address().port)
    client.socket.write(POST_HEAD('/x', 100) + '[')
    const stop = client.trickle(' ')
    await sleep(2 * LIMIT)
    stop()
    assert.equal(client.closedAt, null)
    assert.equal(client.text, '')
    // and the body, completed, is answered
    client.socket.write(' '.repeat(100 - 2 - client.trickled) + ']')
    assert.ok(await waitFor(() => client.text.endsWith('ok')), client.text)
    assert.deepEqual(statuses(client.text), [200])
    assert.ok(client.text.endsWith('ok'))
    client.socket.destroy()
  } finally {
    await closeServer(server)
  }
})

// Node's own rule, which serverTimeoutOptions relies on: the header phase is cut at the smaller of the two limits and a
// whole request at the larger. With a header limit left above the request limit, a body is cut only at the header limit.
test("Node's rule: the header phase gets the smaller limit, the whole request the larger", async () => {
  const run = async (requestTimeout, headersTimeout) => {
    const server = Fastify({
      logger: false,
      requestTimeout,
      http: { headersTimeout, connectionsCheckingInterval: CHECK },
    })
    server.post('/x', async () => 'ok')
    await server.listen({ port: 0, host: '127.0.0.1' })
    try {
      const port = server.server.address().port
      const headers = rawClient(port)
      headers.socket.write('POST /x HTTP/1.1\r\nHost: x\r\n')
      headers.trickle('X-A: 1\r\n')
      const body = rawClient(port)
      body.socket.write(POST_HEAD('/x', 100) + '[')
      body.trickle()
      await Promise.all([within(headers), within(body)])
      for (const client of [headers, body]) {
        assert.deepEqual(statuses(client.text), [408], client.text)
        assert.ok(client.text.endsWith(TIMEOUT_408))
      }
      return { headers: headers.at408, body: body.at408 }
    } finally {
      await closeServer(server)
    }
  }
  const ordered = await run(1500, 300)
  assert.ok(ordered.headers >= 300 && ordered.headers < 1500, `headers cut at ${ordered.headers.toFixed(0)} ms`)
  assert.ok(ordered.body >= 1500, `body cut at ${ordered.body.toFixed(0)} ms`)
  const inverted = await run(300, 1500)
  assert.ok(inverted.headers >= 300 && inverted.headers < 1500, `headers cut at ${inverted.headers.toFixed(0)} ms`)
  assert.ok(inverted.body >= 1500, `with the header limit above it, the body is cut at ${inverted.body.toFixed(0)} ms`)
})
