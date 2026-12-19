const test = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const relay = require('../src/relay')

const KEY = b4a.from('a'.repeat(64), 'hex')

test('the baked relay key decodes to 32 bytes', () => {
  assert.equal(relay.RELAY_PUBLIC_KEY.length, 32)
  assert.equal(relay.RELAY_PUBLIC_KEY_Z.length, 52)
})

test('direct-first: no relay until the punch has failed', () => {
  assert.equal(relayFor({ force: false, randomized: false }), null)
  assert.equal(relayFor({ force: true, randomized: false }), KEY)
})

test('a double-randomized NAT relays from the first attempt', () => {
  // It can never punch, so waiting for a failure would only add ~10s of nothing.
  assert.equal(relayFor({ force: false, randomized: true }), KEY)
})

test('the privacy toggle wins over every NAT signal', () => {
  assert.equal(relayFor({ force: true, randomized: true, useRelay: false }), null)
})

test('no configured relay key is a hard off', () => {
  assert.equal(relay.relayThroughFor({ force: true, randomized: true, useRelay: true, relayKey: null }), null)
})

function relayFor ({ force, randomized, useRelay = true }) {
  return relay.relayThroughFor({ force, randomized, useRelay, relayKey: KEY })
}

// --- the live-read policy Hyperswarm actually calls -------------------------

test('relays nothing until the stored toggle has been read', () => {
  relay._reset()
  assert.equal(relay.isHydrated(), false)
  // force=true would relay if we knew the user's choice; not knowing it, we do not.
  assert.equal(relay.swarmRelayThrough(true, { dht: { randomized: false } }), null)
})

test('hydrate defaults to on, and honours a stored off', async () => {
  relay._reset()
  await relay.hydrate({ get: async () => null })
  assert.equal(relay.getUseRelay(), true)
  assert.equal(relay.swarmRelayThrough(true, { dht: {} }), relay.RELAY_PUBLIC_KEY)

  relay._reset()
  await relay.hydrate({ get: async () => ({ value: { useRelay: false } }) })
  assert.equal(relay.getUseRelay(), false)
  assert.equal(relay.swarmRelayThrough(true, { dht: {} }), null)
})

test('a failed read leaves the backstop on rather than silently off', async () => {
  relay._reset()
  await relay.hydrate({ get: async () => { throw new Error('db gone') } })
  assert.equal(relay.isHydrated(), true)
  assert.equal(relay.getUseRelay(), true)
})

test('flipping the toggle applies to the next dial, no reconnect', async () => {
  relay._reset()
  await relay.hydrate({ get: async () => null })
  assert.equal(relay.swarmRelayThrough(true, { dht: {} }), relay.RELAY_PUBLIC_KEY)
  relay.setUseRelay(false)
  assert.equal(relay.swarmRelayThrough(true, { dht: {} }), null)
  relay.setUseRelay(true)
  assert.equal(relay.swarmRelayThrough(true, { dht: {} }), relay.RELAY_PUBLIC_KEY)
})

test('swarmRelayThrough reads randomized off the live swarm', async () => {
  relay._reset()
  await relay.hydrate({ get: async () => null })
  assert.equal(relay.swarmRelayThrough(false, { dht: { randomized: false } }), null)
  assert.equal(relay.swarmRelayThrough(false, { dht: { randomized: true } }), relay.RELAY_PUBLIC_KEY)
  assert.equal(relay.swarmRelayThrough(false, undefined), null) // no swarm handed in: direct
})

test('relayingDht: nothing relays before hydration, then direct first and relay after a failed punch', () => {
  const EventEmitter = require('node:events')
  const calls = []
  const dht = { randomized: false, other () { return 'kept' }, connect (key, opts) { const s = new EventEmitter(); calls.push({ opts, s }); return s } }
  const punch = Object.assign(new Error('x'), { code: 'HOLEPUNCH_ABORTED' })
  const SEEDER = b4a.alloc(32, 7)
  relay._reset()
  const w = relay.relayingDht(dht)
  w.connect(SEEDER, {})
  calls[0].s.emit('error', punch)
  w.connect(SEEDER, {})
  assert.deepEqual(calls[1].opts, {}, 'not hydrated: never relays')
  relay.setUseRelay(true)
  w.connect(SEEDER, { keyPair: 'kp' })
  assert.deepEqual(calls[2].opts, { keyPair: 'kp', relayThrough: relay.RELAY_PUBLIC_KEY })
  w.connect(b4a.alloc(32, 1), {})
  assert.deepEqual(calls[3].opts, {}, 'another seeder still goes direct')
  relay.setUseRelay(false)
  w.connect(SEEDER, {})
  assert.deepEqual(calls[4].opts, {}, 'switched off: never relays')
  assert.equal(w.other(), 'kept')
  relay._reset()
})

test('relayingDht: the punch failures Hyperswarm ignores also switch a peer to the relay', () => {
  const EventEmitter = require('node:events')
  for (const code of ['HOLEPUNCH_PROBE_TIMEOUT', 'REMOTE_NOT_HOLEPUNCHING', 'REMOTE_ABORTED']) {
    const calls = []
    const dht = { randomized: false, connect (key, opts) { const s = new EventEmitter(); calls.push({ opts, s }); return s } }
    relay._reset()
    relay.setUseRelay(true)
    const w = relay.relayingDht(dht)
    w.connect(KEY, {})
    calls[0].s.emit('error', Object.assign(new Error('x'), { code }))
    w.connect(KEY, {})
    assert.deepEqual(calls[1].opts, { relayThrough: relay.RELAY_PUBLIC_KEY }, code)
  }
  relay._reset()
})

test('relayingDht: a network change sends every peer direct first again', () => {
  const EventEmitter = require('node:events')
  const calls = []
  const dht = Object.assign(new EventEmitter(), { randomized: false, connect (key, opts) { const s = new EventEmitter(); calls.push({ opts, s }); return s } })
  relay._reset()
  relay.setUseRelay(true)
  const w = relay.relayingDht(dht)
  w.connect(KEY, {})
  calls[0].s.emit('error', Object.assign(new Error('x'), { code: 'HOLEPUNCH_PROBE_TIMEOUT' }))
  dht.emit('network-change')
  w.connect(KEY, {})
  assert.deepEqual(calls[1].opts, {}, 'direct again after moving to a new network')
  relay._reset()
})

test('relayingDht: a connection error that is not a punch failure does not relay', () => {
  const EventEmitter = require('node:events')
  const calls = []
  const dht = { randomized: false, connect (key, opts) { const s = new EventEmitter(); calls.push({ opts, s }); return s } }
  relay._reset()
  relay.setUseRelay(true)
  const w = relay.relayingDht(dht)
  w.connect(KEY, {})
  calls[0].s.emit('error', Object.assign(new Error('x'), { code: 'PEER_NOT_FOUND' }))
  w.connect(KEY, {})
  assert.deepEqual(calls[1].opts, {})
  relay._reset()
})

// 2026-12-04, the same user again on 1.1.20: hyperdht ends direct attempts in more
// ways than the punch codes. Any dial that never opened now switches the peer.
test('relayingDht: any failed direct dial switches that peer to the relay', () => {
  const EventEmitter = require('node:events')
  for (const code of ['CANNOT_HOLEPUNCH', 'REQUEST_TIMEOUT', 'HANDSHAKE_UNFINISHED', undefined]) {
    const calls = []
    const dht = { randomized: false, connect (key, opts) { const s = new EventEmitter(); calls.push({ opts, s }); return s } }
    relay._reset()
    relay.setUseRelay(true)
    const w = relay.relayingDht(dht)
    w.connect(KEY, {})
    calls[0].s.emit('error', Object.assign(new Error('x'), code ? { code } : {}))
    w.connect(KEY, {})
    assert.deepEqual(calls[1].opts, { relayThrough: relay.RELAY_PUBLIC_KEY }, String(code))
    assert.equal(relay.lastDirectFailure().code, code || 'UNKNOWN')
    assert.equal(relay.relayDialCount(), 1)
  }
  relay._reset()
})

test('relayingDht: a peer that was never reached, or a dial that opened, does not switch', () => {
  const EventEmitter = require('node:events')
  for (const code of ['PEER_CONNECTION_FAILED', 'SUSPENDED', 'DUPLICATE_CONNECTION']) {
    const calls = []
    const dht = { randomized: false, connect (key, opts) { const s = new EventEmitter(); calls.push({ opts, s }); return s } }
    relay._reset()
    relay.setUseRelay(true)
    const w = relay.relayingDht(dht)
    w.connect(KEY, {})
    calls[0].s.emit('error', Object.assign(new Error('x'), { code }))
    w.connect(KEY, {})
    assert.deepEqual(calls[1].opts, {}, code)
    assert.equal(relay.lastDirectFailure(), null)
    assert.equal(relay.lastFailedDial()?.code, code === 'PEER_CONNECTION_FAILED' ? code : undefined)
  }
  const calls = []
  const dht = { randomized: false, connect (key, opts) { const s = new EventEmitter(); calls.push({ opts, s }); return s } }
  relay._reset()
  relay.setUseRelay(true)
  const w = relay.relayingDht(dht)
  w.connect(KEY, {})
  calls[0].s.emit('open')
  calls[0].s.emit('error', Object.assign(new Error('x'), { code: 'ETIMEDOUT' }))
  w.connect(KEY, {})
  assert.deepEqual(calls[1].opts, {}, 'opened, then dropped: the path was fine')
  relay._reset()
})
