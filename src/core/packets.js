import { Packr } from 'msgpackr'

export const PROTOCOL_VERSION = 2

const packr = new Packr({ structuredClone: true })
const clientPackr = new Packr({ useRecords: false, structuredClone: false, moreTypes: false, bundleStrings: false })

// External agents (Coo: dwebxr/coo-hyperliza lib/world-protocol.ts) pin PROTOCOL_VERSION and a copy of this table.
// Append new names at the end only; inserting or reordering shifts their ids, and a version bump kicks them.
// prettier-ignore
const names = [
  'snapshot',
  'command',
  'chatAdded',
  'chatCleared',
  'blueprintAdded',
  'blueprintModified',
  'entityAdded',
  'entityModified',
  'entityEvent',
  'entityRemoved',
  'playerTeleport',
  'playerPush',
  'playerSessionAvatar',
  'liveKitLevel',
  'mute',
  'settingsModified',
  'spawnModified',
  'modifyRank',
  'kick',
  'ai',
  'ping',
  'pong',
  'requestBuilderByToken',
  'revokeBuilderByToken',
  'requestBuilderNonce',
  'builderNonce',
  'walletStatus',
  'tokenBalanceRequest',
  'tokenBalance',
  'requestBuilderRecheck',
  'requestEvmNonce',
  'evmNonce',
  'requestEvmVerify',
  'evmWalletStatus',
  'revokeEvmWallet',
  'setEvmTipReceive',
  'requestEvmTipIntent',
  'evmTipIntent',
  'evmTip',
  'evmTipStatus',
  // client -> server: a client script's broadcast world.chat(); the server relays it as an app line (kind 'app')
  'appChat',
  // client -> server and back: a voice token for a player who enters the voice room long after they joined the world
  'requestVoiceToken',
  'voiceToken',
]

const byName = {}
const byId = {}

let ids = -1

for (const name of names) {
  const id = ++ids
  const info = {
    id,
    name,
    method: `on${capitalize(name)}`, // eg 'connect' -> 'onConnect'
  }
  byName[name] = info
  byId[id] = info
}

// peekPacketId reads the id from the second byte, which holds as long as every id is a positive fixint
if (names.length > 128) throw new Error('packets: more than 128 names; peekPacketId relies on fixint ids')

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1)
}

// the id of a packet without decoding it. msgpackr writes `[id, data]` as a 2-element fixarray whose first
// element is a positive fixint for every id this table can hold; anything else is not a packet of this protocol
export function peekPacketId(packet) {
  if (!packet || packet.length < 2 || packet[0] !== 0x92 || packet[1] > 0x7f) return -1
  return byId[packet[1]] ? packet[1] : -1
}

export function packetNameById(id) {
  return byId[id]?.name
}

export function packetMethodById(id) {
  return byId[id]?.method
}

// msgpackr cannot be entered twice: its packers share one buffer and one write position, and each keeps where its
// message began. A pack begun inside another (from code that runs while a value is read: a getter, a toJSON, a Proxy
// trap) left the outer one's bytes wrong, could come out unreadable itself (a record the outer one had already
// defined is only referred to), and, when it moved the buffer on, made the outer one write outside it and the next
// message of anyone throw. What a script hands the engine to send is therefore read before it is packed, by our own
// reader (extras/scriptData.js), and what is packed here is host data, whose packing runs no script code. Should a
// pack still begin inside another, it is refused before the packer is touched, and the outer one goes on untouched.
export const PACK_NESTED = 'a message cannot be packed while another one is being packed'
let packing = false

function packOnce(packer, value) {
  if (packing) throw new Error(PACK_NESTED)
  packing = true
  try {
    return packer.pack(value)
  } finally {
    packing = false
  }
}

export function writePacket(name, data) {
  const info = byName[name]
  if (!info) throw new Error(`writePacket failed: ${name} (name not found)`)
  return packOnce(packr, [info.id, data])
}

export function writeClientPacket(name, data) {
  const info = byName[name]
  if (!info) throw new Error(`writeClientPacket failed: ${name} (name not found)`)
  return packOnce(clientPackr, [info.id, data])
}

export function readPacket(packet) {
  try {
    const [id, data] = packr.unpack(packet)
    const info = byId[id]
    if (!info) throw new Error(`readPacket failed: ${id} (id not found)`)
    return [info.method, data]
  } catch (err) {
    console.error(err)
    return []
  }
}
