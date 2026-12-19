// The PeerLoom blind relay - the off-LAN backstop when two phones cannot
// hole-punch each other. Adopted from PearTune, which built and deployed the
// relay node: see ../peartune/proposals/2026-07-23-blind-relay.md and this
// repo's proposals/2026-07-23-blind-relay-adoption.md.
//
// PearList is phone-to-phone, so BOTH ends can sit behind a carrier CGNAT - the
// hardest punch case there is, and one no retry budget rescues. The relay is a
// public node both ends can reach outbound; it forwards the still-Noise-encrypted
// UDX stream, so it carries ciphertext plus metadata (which two keys talk, how
// many bytes) and never a readable list. Transient encrypted transit, not storage.
//
// Nothing above the socket changes. Hyperswarm hands back the same stream and the
// same authenticated remotePublicKey a direct dial does, so Autobase replication,
// pairing and revocation are untouched. Only socket acquisition changes, and only
// on the fail path.

const z32 = require('z32')
const b4a = require('b4a')

// The deployed PeerLoom relay's public key (2026-07-23), shared suite-wide - a
// blind byte-forwarder cares nothing about which app is talking. Its private seed
// lives only on the relay box. Null here would mean "no relay configured", which
// the policy below treats as a hard off.
const RELAY_PUBLIC_KEY_Z = 'qshao3eawtzecrt5p7buswr4meyyhw6q6b51qtxazd8wwfdp8uqy'

const RELAY_PUBLIC_KEY = RELAY_PUBLIC_KEY_Z ? z32.decode(RELAY_PUBLIC_KEY_Z) : null

// localDb key holding the user's toggle. Device-local, never synced.
const PREF_KEY = 'relay'

// The direct-first relay policy - the decision Hyperswarm asks us to make on every
// outbound connect (it accepts `relayThrough` as a key or a `(force, swarm) => key|null`).
// Returns the relay key to route through, or null for a direct-only attempt.
//
//   force      - Hyperswarm sets forceRelaying=true on this peer after a
//                HOLEPUNCH_ABORTED / HOLEPUNCH_DOUBLE_RANDOMIZED_NATS /
//                REMOTE_NOT_HOLEPUNCHABLE. This is what makes us direct-FIRST:
//                null on the normal attempt, the key only after a punch failed.
//   randomized - our own NAT is double-randomized, i.e. a direct punch can never
//                land; relay from the first attempt (Hyperswarm's own default gate
//                is exactly `force || swarm.dht.randomized`).
//   useRelay   - the user's privacy toggle (Settings -> Connection, default on).
//                Off means pure device-to-device: never touch PeerLoom's relay, and
//                accept that an unpunchable network simply will not sync.
//   relayKey   - the baked relay key, or null when no relay is configured.
//
// Order matters: the toggle and the "is a relay even configured" check gate first,
// so a user who opted out never relays regardless of what the NAT is doing.
function relayThroughFor ({ force, randomized, useRelay, relayKey }) {
  if (!useRelay || !relayKey) return null
  return (force || randomized) ? relayKey : null
}

// The toggle, cached in memory because Hyperswarm calls the policy SYNCHRONOUSLY
// per dial and the stored value lives in an async Hyperbee. `hydrated` is the
// "do we know the user's choice yet" gate: until the read lands we relay nothing,
// so a device whose owner opted out can never leak a dial through the relay in the
// window between swarm construction and the read completing.
const prefs = { useRelay: true, hydrated: false }

function setUseRelay (on) {
  prefs.useRelay = on !== false
  prefs.hydrated = true
  return prefs.useRelay
}

function getUseRelay () { return prefs.useRelay }
function isHydrated () { return prefs.hydrated }

// Load the persisted toggle into the cache. Called once at swarm construction,
// which the engine does right after localDb is ready. A read failure must NOT
// silently disable the backstop, so it falls back to the default (on).
async function hydrate (localDb) {
  try {
    const row = await localDb.get(PREF_KEY)
    return setUseRelay(row?.value?.useRelay !== false)
  } catch {
    return setUseRelay(true)
  }
}

// The function handed to Hyperswarm as `relayThrough`. Reading the cache here,
// rather than baking a static key, is what lets the toggle apply live: the next
// dial after the user flips it already follows the new choice, with no reconnect.
function swarmRelayThrough (force, swarm) {
  if (!prefs.hydrated) return null
  return relayThroughFor({
    force,
    randomized: !!(swarm && swarm.dht && swarm.dht.randomized),
    useRelay: prefs.useRelay,
    relayKey: RELAY_PUBLIC_KEY,
  })
}

// PeerLoom Seeder dials (blind-peering backups and requests, in
// @peerloom/core's seeding) use dht.connect outside Hyperswarm, where a relay
// key means "relay from the first attempt". This wraps the DHT so those are
// direct first too, per remote key: after a failed holepunch to a key, later
// dials to it relay. A seeder on a Start9 is reachable from a phone on the
// same network only through the relay. Nothing relays before the switch is
// read. Same as PearOffice's, PearCircle's (#245) and PearCal's (#342).
//
// The swarm's own dials go through this too (see bare.js createSwarm), because
// Hyperswarm only switches a peer to the relay after the first three codes below.
// A phone that has just started on mobile data often has not worked out its NAT
// type yet, and its punch then fails with HOLEPUNCH_PROBE_TIMEOUT instead, which
// Hyperswarm does not count, so it retried direct until it gave up and never
// tried the relay. Field report 2026-10-15: an Android and an iPhone, both on
// mobile data, joined a space but never synced until both were put on one wifi.
//
// THE LIST ABOVE WAS NOT ENOUGH. The same user wrote back on 1.1.20 (2026-12-04):
// still no sync on mobile data until both phones shared a wifi. hyperdht can end
// a direct attempt in more ways than those six codes: CANNOT_HOLEPUNCH when the
// other phone reports no holepunch relays, a dht-rpc REQUEST_TIMEOUT in the middle
// of a probe round, a punch that seems to land and then never finishes the Noise
// handshake. Each left Hyperswarm dialling direct forever. So now ANY failed dial
// to a peer switches it to the relay, except the failures below, where the other
// phone was never reached or nothing about the path is wrong, so a relay cannot help.
// Direct still goes first, and again after every network change.
const NOT_A_PATH_FAILURE = new Set([
  'PEER_NOT_FOUND', 'PEER_CONNECTION_FAILED', 'SUSPENDED', 'NODE_DESTROYED',
  'DUPLICATE_CONNECTION', 'SERVER_INCOMPATIBLE', 'SERVER_ERROR',
  'KEYPAIR_ALREADY_USED', 'ALREADY_LISTENING',
])
// The newest failed direct dial, for Settings -> Connection, so a field report can
// say what actually happened instead of "it did not sync".
let lastFailure = null
let relayDials = 0
function lastDirectFailure () { return lastFailure }
// The newest dial that never connected, whatever the reason: also a phone that
// could not be found (it is offline or asleep) and a relayed dial. Settings shows
// it while nothing is connected. These codes are our own doing, so they are left out.
const NOT_A_FAILURE = new Set(['SUSPENDED', 'NODE_DESTROYED', 'DUPLICATE_CONNECTION'])
let lastFailedAny = null
function lastFailedDial () { return lastFailedAny }
// How many dials THIS phone sent through the relay. hyperdht's own relaying
// counters only climb on the side that accepted, so the dialling phone read 0.
function relayDialCount () { return relayDials }

// `relayKey` is overridable for TESTS ONLY, so a test can relay through its own
// node on a local testnet.
function relayingDht (dht, { relayKey = RELAY_PUBLIC_KEY } = {}) {
  const failed = new Set()
  // A failed punch is a fact about the network it happened on. After a network
  // change (mobile data to wifi, say) go direct first again, so two phones that
  // now share a wifi do not keep routing through the relay.
  if (typeof dht.on === 'function') dht.on('network-change', () => failed.clear())
  function connect (remotePublicKey, opts = {}) {
    const key = b4a.toString(remotePublicKey, 'hex')
    const relayThrough = prefs.hydrated
      ? relayThroughFor({ force: failed.has(key), randomized: !!dht.randomized, useRelay: prefs.useRelay, relayKey })
      : null
    const viaRelay = !!(relayThrough || opts.relayThrough)
    if (viaRelay) relayDials++
    const socket = dht.connect(remotePublicKey, relayThrough ? { ...opts, relayThrough } : opts)
    let opened = false
    socket.on('open', () => { opened = true })
    socket.on('error', (err) => {
      // A connection that opened and later dropped found its path; only a dial
      // that never opened says anything about the route.
      if (opened) return
      const code = (err && err.code) || 'UNKNOWN'
      if (!NOT_A_FAILURE.has(code)) lastFailedAny = { code, relayed: viaRelay, at: Date.now() }
      if (viaRelay) return
      if (NOT_A_PATH_FAILURE.has(code)) return
      failed.add(key)
      lastFailure = { code, at: Date.now() }
    })
    return socket
  }
  return new Proxy(dht, {
    get (target, prop) {
      if (prop === 'connect') return connect
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

// Test-only: drop back to the pre-hydration state.
function _reset () { prefs.useRelay = true; prefs.hydrated = false; lastFailure = null; lastFailedAny = null; relayDials = 0 }

module.exports = {
  lastFailedDial,
  RELAY_PUBLIC_KEY,
  RELAY_PUBLIC_KEY_Z,
  PREF_KEY,
  relayThroughFor,
  swarmRelayThrough,
  relayingDht,
  lastDirectFailure,
  relayDialCount,
  hydrate,
  setUseRelay,
  getUseRelay,
  isHydrated,
  _reset,
}
