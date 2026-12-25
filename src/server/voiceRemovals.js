// Who leaves the world leaves the voice room, which is a connection of its own to another server. A player's client
// does that by itself (ClientLiveKit.leave); this sees to it from the server's side.
//
// - Nothing waits for the voice server: a kick or a closed connection is over whether it answers or not.
// - The room is also looked at, every LOOK_MS: whoever is in it and not in the world is removed. That makes up for a
//   removal that failed. After somebody left, or was found so, the next look is sooner.
// - A removal names the player, not the connection: one that is still under way when the player comes back could put
//   out the new connection. So the join waits for its answer (settled), or until `service` gives up on it, and one
//   that has not begun is dropped (the voice server ends the old connection itself when the new one comes; if the
//   join comes to nothing, the next look finds them).
const LOOK_MS = 15_000
const SOON_MS = 1_000
// how many looks follow that soon on one that found somebody
const SOON_LOOKS = 30
// removals under way at a time, and how many of players who left can wait for their turn (for one who is over that and
// still in the room, the next look asks)
const UNDER_WAY_MAX = 16
const WAITING_MAX = 1024
// ParticipantInfo.Kind of the voice server's protocol: a client with a token (not a recording, a phone line or the like)
const STANDARD = 0

// room: its name. service: the SDK's RoomServiceClient, whose requests must end by themselves. isHere(id), isJoining(id):
// whether that player is in the world, or a join of theirs is under way.
export function createVoiceRemovals({
  room,
  service,
  isHere,
  isJoining,
  log = console.warn,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
}) {
  const waiting = new Set() // player ids whose removal has not begun, in their order
  const underWay = new Map() // player id -> their removal, settled when it is over
  const failing = new Set() // what failed the last time it was asked
  let soon = 0 // how many looks are to follow soon
  let timer = null
  let hurried = false // whether `timer` is for one of those
  let looking = false
  let stopped = false

  // what became of a request; a failure is said once, until the same succeeds
  function answered(what, err) {
    // (not in the room: the usual case, their client has left it. Only the voice server itself says it with a code)
    if (!err || err.code === 'not_found') return failing.delete(what)
    if (!failing.has(what) && !stopped) {
      const why = [err.message, err.status, err.cause?.code]
        .filter(Boolean)
        .join(', ')
        .replace(/\s+/g, ' ')
        .slice(0, 200)
      log(`[livekit] ${what} failed, and is tried again: ${why}`)
    }
    failing.add(what)
  }

  function begin() {
    for (const id of waiting) {
      if (underWay.size >= UNDER_WAY_MAX) return
      if (underWay.has(id)) continue
      waiting.delete(id)
      const what = 'taking players who left out of the voice room'
      const removal = service
        .removeParticipant(room, id)
        .then(
          () => answered(what),
          err => answered(what, err)
        )
        .then(() => {
          underWay.delete(id)
          begin()
        })
      underWay.set(id, removal)
    }
  }

  function plan() {
    if (stopped || looking || hurried) return
    clearTimeout(timer)
    hurried = soon > 0
    timer = setTimeout(look, hurried ? SOON_MS : LOOK_MS)
    timer.unref?.()
  }

  async function look() {
    const what = 'asking the voice server who is in the voice room'
    looking = true
    hurried = false
    if (soon > 0) soon--
    try {
      const participants = await service.listParticipants(room)
      answered(what)
      for (const { identity, kind } of participants) {
        if (stopped || kind !== STANDARD || isHere(identity) || isJoining(identity) || underWay.has(identity)) continue
        waiting.add(identity)
        soon = SOON_LOOKS
      }
      begin()
    } catch (err) {
      answered(what, err)
    }
    looking = false
    plan()
  }

  plan()

  return {
    // `id` is out of the world
    leave(id) {
      if (stopped) return
      if (waiting.size < WAITING_MAX) waiting.add(id)
      begin()
      soon = Math.max(soon, 1)
      plan()
    },
    // `id` comes back: resolves when no request to remove them is waited for any more; never rejects
    settled(id) {
      waiting.delete(id)
      return Promise.resolve(underWay.get(id))
    },
    stop() {
      stopped = true
      waiting.clear()
      clearTimeout(timer)
      timer = null
    },
  }
}
