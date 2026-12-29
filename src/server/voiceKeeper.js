// Who leaves the world leaves the voice room, which is a connection of its own to another server. A player's client
// does that by itself (ClientLiveKit.leave); this sees to it from the server's side.
//
// - Nothing waits for the voice server: a kick or a closed connection is over whether it answers or not.
// - The room is also looked at, every LOOK_MS: whoever is in it and not in the world is removed. That makes up for a
//   removal that failed. After somebody left, or was found so, the next look is sooner.
// - What a player may do in the room can change while they are in it (a mute): `permit` tells the voice server, and the
//   look finds who may still do what they no longer may, or not yet what they may again: a request that failed or came
//   late, a client that came in with a token from before the change.
// - A removal names the player, not the connection: one that is still under way when the player comes back could put
//   out the new connection. So the join waits for its answer (settled), or until `service` gives up on it, and one
//   that has not begun is dropped (the voice server ends the old connection itself when the new one comes; if the
//   join comes to nothing, the next look finds them). One that is carried out later still puts the new connection out,
//   and the player's client makes it again (ClientLiveKit.lost).
const LOOK_MS = 15_000
const SOON_MS = 1_000
// how many looks follow that soon on one that found somebody
const SOON_LOOKS = 30
// removals under way at a time (changes of what players may do, too), and how many of players who left can wait for their
// turn (for one who is over that and still in the room, the next look asks)
const UNDER_WAY_MAX = 16
const WAITING_MAX = 1024
const TELLING = 'telling the voice server who may speak'
// ParticipantInfo.Kind of the voice server's protocol: a client with a token (not a recording, a phone line or the like)
const STANDARD = 0

// room: its name. service: the SDK's RoomServiceClient, whose requests must end by themselves. isHere(id), isJoining(id):
// whether that player is in the world, or a join of theirs is under way. permission(id): what that player may do in the
// room, as the voice server's ParticipantPermission.
export function createVoiceKeeper({
  room,
  service,
  isHere,
  isJoining,
  permission,
  log = console.warn,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
}) {
  const waiting = new Set() // player ids whose removal has not begun, in their order
  const underWay = new Map() // player id -> their removal, settled when it is over
  const changed = new Set() // player ids of whom the voice server is to be told what they may do, in their order
  const changing = new Set() // those of whom it is being told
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

  // One request per player at a time, with what holds when it is made: the last word counts
  function tell() {
    for (const id of changed) {
      if (changing.size >= UNDER_WAY_MAX) return
      if (changing.has(id)) continue
      changed.delete(id)
      if (!isHere(id)) continue
      changing.add(id)
      service
        .updateParticipant(room, id, { permission: permission(id) })
        .then(
          () => answered(TELLING),
          err => {
            // The look that was to follow soon may have been while this was asked: others do, for a while (not for as
            // long as it goes on failing)
            const first = !failing.has(TELLING)
            answered(TELLING, err)
            if (first && failing.has(TELLING)) soon = SOON_LOOKS
            plan()
          }
        )
        .then(() => {
          changing.delete(id)
          tell()
        })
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
      for (const { identity, kind, permission: has } of participants) {
        if (stopped || kind !== STANDARD) continue
        if (isHere(identity)) {
          if (changing.has(identity) || !has || has.canPublish === permission(identity).canPublish) continue
          changed.add(identity)
          if (failing.has(TELLING)) continue
        } else {
          if (isJoining(identity) || underWay.has(identity)) continue
          waiting.add(identity)
        }
        soon = SOON_LOOKS
      }
      begin()
      tell()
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
    // what `id` may do in the room has changed
    permit(id) {
      if (stopped) return
      changed.add(id)
      tell()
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
      changed.clear()
      clearTimeout(timer)
      timer = null
    },
  }
}
