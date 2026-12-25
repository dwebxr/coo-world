// The formats scripts give world.getTimestamp.
//
// moment keeps what it makes of each different format for as long as the process lives (the server, or a visitor's
// page). So a format has a limited length, and there is a limited number of different ones: that an app can bring,
// and for all apps together. One that is known already does not count, for any app. Past a limit the call throws.

export const FORMAT_MAX_LENGTH = 128
export const FORMATS_PER_APP = 32
export const FORMATS_MAX = 1024

export function createTimestampFormats() {
  const known = new Set()
  const added = new Map() // app id -> how many of them it was the first to use
  return {
    check(format, appId) {
      if (typeof format !== 'string') throw refusal('the format must be a string')
      if (format.length > FORMAT_MAX_LENGTH) throw refusal(`a format of more than ${FORMAT_MAX_LENGTH} characters`)
      if (known.has(format)) return
      const count = added.get(appId) ?? 0
      if (count >= FORMATS_PER_APP) throw refusal(`more than ${FORMATS_PER_APP} different formats`)
      if (known.size >= FORMATS_MAX) throw refusal(`the apps here use more than ${FORMATS_MAX} different formats`)
      known.add(format)
      added.set(appId, count + 1)
    },
  }
}

const refusal = reason => new Error(`[app] world.getTimestamp: ${reason}`)

// one for the process, as moment's own store is
export const timestampFormats = createTimestampFormats()
