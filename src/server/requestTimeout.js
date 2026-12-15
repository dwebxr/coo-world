// How long a request may take to arrive: its headers and its body, counted from its first byte (REQUEST_TIMEOUT_S).
//
// The limit is Node's `server.requestTimeout`, which Fastify sets to 0 (none) unless it is given one. Without it a
// request whose headers have arrived can send the rest of its body as slowly as it likes, and the server holds what
// it has read of that body for as long: on the 404 path that is up to ROOT_BODY_LIMIT (16 KiB) without any
// check, on /csp-report 8 KiB; an admitted upload (up to the upload cap) is held until its own deadline, or for as
// long when UPLOAD_SLOT_TIMEOUT_S is 0; a body left unread after an answer (a refusal in onRequest) is read and
// dropped by Node for as long. With a limit, Node cuts such a request: Fastify's default clientError handler
// attempts a raw `408 Request Timeout` and destroys the connection.
//
// - Server-wide: every route, and requests that have no route. The longest legitimate receipt is an upload, which
//   has its own deadline once admitted (UPLOAD_SLOT_TIMEOUT_S, counted from onRequest, after the headers). So the
//   default is the header limit plus the slot timeout, up to MAX_S: below that cap, a request whose headers arrive
//   within the header limit and whose upload body arrives within the slot timeout is not cut by this one. The cap, or
//   a lower REQUEST_TIMEOUT_S, can make this limit act first. A route added later that receives for longer than an
//   upload needs the limit raised.
// - Not counted: the time a handler takes once the request has arrived, an idle keep-alive connection between
//   requests, an upgraded connection (/ws), and the sending of a response.
// - Node checks the limits every CHECK_INTERVAL_MS (its own default is 30 s), so a cut comes up to that much late,
//   later still when the event loop is busy; a request that completes between two checks is not cut.
// - The header limit is Node's 60 s, or the request limit when that is lower: Node gives the header phase the smaller
//   of the two and the whole request the larger, so a header limit left above the request limit would move the cut
//   of a body to the header limit.
// - It limits how long one request can stay unfinished, not how many there are nor what each holds: any number of
//   connections can each hold a body up to its route's limit until they are cut, and begin again.
// - When a check finds a request still incomplete, Fastify attempts a raw 408 if the connection is still writable,
//   whatever was written on it before (its handler does not look), even after a refusal, and then destroys the
//   connection: a client that pipelined a request behind an earlier one can lose the answer to the earlier one, whose
//   handler still runs to its end.

export const HEADERS_TIMEOUT_MS = 60_000 // Node's default for the header phase, written out
export const CHECK_INTERVAL_MS = 5_000
// with the upload deadline off (UPLOAD_SLOT_TIMEOUT_S=0): the default slot timeout (120 s) plus the header limit
export const FALLBACK_MS = 180_000
// the most body data the root's JSON and plain-text parsers accept (and the default of a buffered parser added
// without a bodyLimit of its own): a body to a path without a route, read before the 404. No route reads a body
// through them (/api/upload and /csp-report set their own limits), so this only bounds the bytes accepted for such a
// request, not the memory they cost (buffers, the parse) nor how many there are. Fastify refuses a longer body with
// 413 and closes the connection, before reading it when its Content-Length says so. Fastify's default is 1 MiB; a
// route added later that takes a larger body sets its own bodyLimit (a streaming parser enforces its own limit)
export const ROOT_BODY_LIMIT = 16 * 1024
// an operator's limit; it also refuses a value typed in milliseconds when that is above 86400 (180000 for 180 s, not
// 60000 for 60 s); the derived value is held to it as well
export const MAX_S = 86_400

const ERROR = `[envs] REQUEST_TIMEOUT_S must be a whole number of seconds from 0 to ${MAX_S} (0 turns the limit off)`

/**
 * REQUEST_TIMEOUT_S, unset or empty: the header limit plus `slotTimeoutMs` (UPLOAD_SLOT_TIMEOUT_S, in ms), or
 * FALLBACK_MS when that is 0; at most MAX_S. Otherwise a whole number of seconds in digits (Number() would read
 * ' 5' and '1e2'), 0 to MAX_S, and 0 is no limit. Anything else throws.
 * → { requestTimeoutMs, from: 'env' | 'slot' | 'fallback', slotTimeoutMs, capped }
 */
export function readRequestTimeoutEnv(env, { slotTimeoutMs = 0 } = {}) {
  const raw = env.REQUEST_TIMEOUT_S
  if (raw !== undefined && raw !== '') {
    const seconds = /^\d+$/.test(raw) ? Number(raw) : NaN
    if (!Number.isSafeInteger(seconds) || seconds > MAX_S) throw new Error(ERROR)
    return { requestTimeoutMs: seconds * 1000, from: 'env', slotTimeoutMs, capped: false }
  }
  if (!(slotTimeoutMs > 0)) {
    return { requestTimeoutMs: FALLBACK_MS, from: 'fallback', slotTimeoutMs: 0, capped: false }
  }
  // Fastify takes whole milliseconds; UPLOAD_SLOT_TIMEOUT_S may have a fraction
  const derived = Math.ceil(slotTimeoutMs + HEADERS_TIMEOUT_MS)
  const capped = derived > MAX_S * 1000
  return { requestTimeoutMs: capped ? MAX_S * 1000 : derived, from: 'slot', slotTimeoutMs, capped }
}

/**
 * The Fastify options for the limits: `requestTimeout`, and for Node's server the header limit and how often the
 * limits are checked. Nothing else: connectionTimeout and keepAliveTimeout stay Fastify's.
 */
export function serverTimeoutOptions({ requestTimeoutMs }, { checkIntervalMs = CHECK_INTERVAL_MS } = {}) {
  return {
    requestTimeout: requestTimeoutMs,
    http: {
      headersTimeout: requestTimeoutMs > 0 ? Math.min(HEADERS_TIMEOUT_MS, requestTimeoutMs) : HEADERS_TIMEOUT_MS,
      connectionsCheckingInterval: checkIntervalMs,
    },
  }
}

// to 12 significant digits: no float noise (1.1 * 1000), and a slot timeout under a millisecond is not shown as 0
const seconds = ms => `${Number((ms / 1000).toPrecision(12))} s`

// what index.js says at start-up about the limit: { level, message }
export function requestTimeoutNote({ requestTimeoutMs, from, slotTimeoutMs, capped }) {
  const headersMs = serverTimeoutOptions({ requestTimeoutMs }).http.headersTimeout
  if (requestTimeoutMs === 0) {
    const uploads =
      slotTimeoutMs > 0
        ? `except an admitted upload's (UPLOAD_SLOT_TIMEOUT_S: ${seconds(slotTimeoutMs)})`
        : 'uploads included (UPLOAD_SLOT_TIMEOUT_S is 0)'
    return {
      level: 'warn',
      message: `[envs] REQUEST_TIMEOUT_S is 0: a request's body may take any time to arrive, ${uploads}; its headers: ${seconds(headersMs)}`,
    }
  }
  // the default margin, written as a number: the header limit in effect is lower when the request limit is
  const margin = seconds(HEADERS_TIMEOUT_MS)
  const limit = `[envs] a request must arrive within ${seconds(requestTimeoutMs)} of its first byte, its headers within ${seconds(headersMs)}`
  if (from === 'fallback') {
    return {
      level: 'warn',
      message: `${limit} (REQUEST_TIMEOUT_S is not set, UPLOAD_SLOT_TIMEOUT_S is 0): uploads are held to it as well`,
    }
  }
  if (from === 'slot') {
    return capped
      ? {
          level: 'warn',
          message: `${limit} (REQUEST_TIMEOUT_S is not set; ${margin} plus UPLOAD_SLOT_TIMEOUT_S is above the ${MAX_S} s cap): an upload may meet this limit first`,
        }
      : {
          level: 'log',
          message: `${limit} (REQUEST_TIMEOUT_S is not set: ${margin} plus UPLOAD_SLOT_TIMEOUT_S)`,
        }
  }
  if (!(slotTimeoutMs > 0)) {
    return {
      level: 'log',
      message: `${limit} (REQUEST_TIMEOUT_S; UPLOAD_SLOT_TIMEOUT_S is 0: uploads are held to it as well)`,
    }
  }
  if (requestTimeoutMs < slotTimeoutMs + HEADERS_TIMEOUT_MS) {
    return {
      level: 'warn',
      message: `${limit} (REQUEST_TIMEOUT_S), less than ${margin} plus UPLOAD_SLOT_TIMEOUT_S (${seconds(slotTimeoutMs + HEADERS_TIMEOUT_MS)} together): an upload may meet this limit first`,
    }
  }
  return { level: 'log', message: `${limit} (REQUEST_TIMEOUT_S)` }
}
