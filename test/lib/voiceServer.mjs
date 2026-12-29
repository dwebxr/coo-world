import http from 'node:http'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'

// Waits for what the test expects, and fails when it does not come
export async function until(condition, what = String(condition)) {
  const end = performance.now() + 10_000
  while (!condition()) {
    assert.ok(performance.now() < end, `did not come: ${what}`)
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}

export const KEY = 'key'
export const SECRET = 'secret-of-the-voice-server-0123456789'

// The room service as the voice server answers it (livekit-server 1.14.1), over http: who is in the room, what they may
// do there, and the removals it was asked for. `hold(n)`: the next n requests are not answered until `release()`.
// `fail(true)`: it is down (`fail('RemoveParticipant')`: for that request); `fail('a page')`: something else answers in
// its place, with a web page that says 404. `kinds`: what a participant is, for one that is not a player. `may`: what
// each may do, for one who came with another token than the usual, or was given something else since.
export async function voiceServer(t) {
  const inRoom = new Set()
  const kinds = new Map()
  const may = new Map()
  const usual = {
    canSubscribe: true,
    canPublish: true,
    canPublishSources: ['MICROPHONE', 'SCREEN_SHARE'],
    canUpdateMetadata: true,
  }
  const asked = []
  const given = []
  let holding = 0
  const held = []
  let broken = false
  const answers = {
    ListParticipants: () => {
      const participants = [...inRoom].map(identity => ({
        identity,
        sid: `PA_${identity}`,
        kind: kinds.get(identity) ?? 'STANDARD',
        // (what is false is left out)
        permission: may.get(identity) ?? usual,
      }))
      return [200, { participants }]
    },
    RemoveParticipant: ({ identity }) =>
      inRoom.delete(identity) ? [200, {}] : [404, { code: 'not_found', msg: 'participant does not exist' }],
    UpdateParticipant: ({ identity, permission }) => {
      if (!inRoom.has(identity)) return [404, { code: 'not_found', msg: 'participant does not exist' }]
      may.set(identity, permission)
      return [200, { identity }]
    },
  }
  const server = http.createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const body = JSON.parse(text)
    const method = req.url.split('/').at(-1)
    const token = jwt.verify(req.headers.authorization.replace('Bearer ', ''), SECRET, { issuer: KEY })
    asked.push([method, body.room, ...(body.identity ? [body.identity] : [])])
    if (method === 'UpdateParticipant') given.push([body.identity, body.permission])
    assert.deepEqual(token.video, { roomAdmin: true, room: body.room })
    if (holding > 0) {
      holding--
      await new Promise(resolve => held.push(resolve))
    }
    if (broken === 'a page')
      return res.writeHead(404, { 'content-type': 'text/html' }).end('<html>\n<h1>404</h1>\n</html>')
    const [status, answer] =
      broken === true || broken === method ? [503, { code: 'unavailable', msg: 'down' }] : answers[method](body)
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    inRoom,
    kinds,
    may,
    asked,
    removed: () => asked.filter(([method]) => method === 'RemoveParticipant').map(([, , identity]) => identity),
    // who was given what, in order: [id, whether they may publish]
    told: () => given.map(([identity, permission]) => [identity, permission.canPublish === true]),
    given,
    hold: n => (holding = n),
    release: () => held.splice(0).forEach(resolve => resolve()),
    fail: value => (broken = value),
  }
}
