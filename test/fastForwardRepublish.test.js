// A PHONE LINKED TO A LONG ACCOUNT GETS THE OLD ROWS TOO.
//
// Found in PearCare 2026-11-29 and fixed in @peerloom/device-link 0.2.0 (its
// DECISIONS 2026-11-29, PR #19). Autobase fast-forwarded a device 16 or more
// entries behind the last signed checkpoint and skipped apply for those entries.
// Device-link hands records to the app only from apply, so a newly linked phone
// could miss the profile and spaces written before it joined. 0.2.0 opens personal
// bases with `fastForward: false`.
//
// This file runs device-link with PEARLIST'S record registry and the same profile
// rule PearList's mirror uses (decideProfileMirror), over a testnet, and checks:
//   1. a phone linked to a long personal log ends with the newest profile and
//      every space, and its personal base did not fast-forward;
//   2. the one-time republish sends the profile and never a space;
//   3. a stale republished profile does not overwrite a newer name.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const createTestnet = require('@hyperswarm/testnet')
const Hyperswarm = require('hyperswarm')
const Corestore = require('corestore')
const Hyperbee = require('hyperbee')
const Hypercore = require('hypercore')
// The same Autobase copy device-link resolves: PearList has exactly one.
const Autobase = require('autobase')
const { createDeviceLink } = require('@peerloom/device-link/personal')
const deviceLink = require('../src/deviceLink')
const { decideProfileMirror } = require('../src/profileSync')
const { tmpDir: _tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')

test.after(cleanupTmpDirs)

assert.equal(require.resolve('autobase', { paths: [path.dirname(require.resolve('@peerloom/device-link'))] }), require.resolve('autobase'),
  'device-link and this test share one Autobase, so the patch below sees its fast-forwards')

// Count fast-forwards per base.
const forwarded = new Map()
const origFF = Autobase.prototype._applyFastForward
Autobase.prototype._applyFastForward = function (...args) {
  const k = this.key ? this.key.toString('hex') : '?'
  forwarded.set(k, (forwarded.get(k) || 0) + 1)
  return origFF.apply(this, args)
}
const ffCount = (dl) => forwarded.get(dl.personalBase.key.toString('hex')) || 0

function memKeystore () {
  let m = null
  return { hasMnemonic: async () => !!m, getMnemonic: async () => m, setMnemonic: async (x) => { m = x } }
}

async function peer (bootstrap) {
  const dir = _tmpDir('plist-ff-')
  const store = new Corestore(path.join(dir, 'store')); await store.ready()
  const swarm = new Hyperswarm({ bootstrap })
  swarm.on('connection', (conn) => store.replicate(conn))
  const localDb = new Hyperbee(new Hypercore(path.join(dir, 'db')), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await localDb.ready()
  return { store, swarm, localDb }
}
async function closePeer (p) {
  await p.swarm.destroy()
  await p.localDb.close().catch(() => {})
  await p.store.close().catch(() => {})
}
const waitFor = async (fn, ms = 20000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)) }
  return false
}

// PearList's mirror, minus the parts that need a whole engine: the profile goes
// through decideProfileMirror into localDb `profile`, exactly as listMethods does,
// and spaces are recorded (null is a delete).
function mirrorFor (p) {
  const spaces = new Map()
  return {
    spaces,
    mirror: async (type, key, value) => {
      if (type === 'profile') {
        const current = (await p.localDb.get('profile'))?.value || null
        if (decideProfileMirror({ incoming: value, current }).accept) await p.localDb.put('profile', value)
        return
      }
      if (type === 'space') { if (value === null) spaces.delete(key); else spaces.set(key, value) }
    },
  }
}

function makeDl (p, m, platform) {
  return createDeviceLink({ store: p.store, swarm: p.swarm, localDb: p.localDb, keystore: memKeystore(), platform, records: deviceLink._recordsForTest(), mirror: m.mirror })
}

async function pair (dlA, dlB) {
  const link = await dlA.startPairing()
  let timer
  const timeout = new Promise((_, r) => { timer = setTimeout(() => r(new Error('pair timeout')), 25000) })
  const res = await Promise.race([
    dlB.consumePairLink({ topic: link.topicHex, handshake: link.handshakeHex, identity: link.identityHex, expiresMs: link.expiresAt }),
    timeout,
  ]).finally(() => clearTimeout(timer))
  assert.equal(res.ok, true, 'pairing resolved')
  assert.equal(await waitFor(() => dlB.personalBase && dlB.personalBase.writable), true, 'B writable')
}

const space = (i, name) => ({ groupId: 'g' + i, groupKey: 'k' + i, name })
const profile = (name, updatedAt) => ({ displayName: name, updatedAt, v: 1 })

test('a phone linked to a long account gets the newest profile and every space, without fast-forwarding', async (t) => {
  const testnet = await createTestnet(3)
  t.after(() => testnet.destroy())
  const A = await peer(testnet.bootstrap)
  const B = await peer(testnet.bootstrap)
  const mA = mirrorFor(A); const mB = mirrorFor(B)
  const dlA = makeDl(A, mA, 'a'); const dlB = makeDl(B, mB, 'b')
  t.after(async () => { await dlA.stop().catch(() => {}); await dlB.stop().catch(() => {}); await closePeer(A); await closePeer(B) })
  await dlA.start(); await dlB.start()
  await dlA.enable()

  // B had its own name before it linked, older than every rename on A.
  await B.localDb.put('profile', profile('TCL', 1))

  // 40 renames, 100 spaces, 20 of them renamed and 10 left: 170 record ops.
  for (let i = 1; i <= 40; i++) assert.equal(await dlA.putRecord('profile', 'profile', profile('Tim ' + i, 1000 + i)), true)
  for (let i = 0; i < 100; i++) assert.equal(await dlA.putRecord('space', 'space:g' + i, space(i, 'v1')), true)
  for (let i = 0; i < 20; i++) await dlA.putRecord('space', 'space:g' + i, space(i, 'v2'))
  for (let i = 90; i < 100; i++) await dlA.delRecord('space', 'space:g' + i)
  await dlA.personalBase.update()
  assert.equal(mA.spaces.size, 90)
  assert.equal((await A.localDb.get('profile')).value.displayName, 'Tim 40')
  const signed = dlA.personalBase.core.signedLength
  assert.ok(signed >= 16, 'enough signed entries that B would have fast-forwarded: ' + signed)

  await pair(dlA, dlB)

  // One write after linking, so B showing it means B is caught up.
  await dlA.putRecord('space', 'space:after', space('after', 'after'))
  assert.equal(await waitFor(() => mB.spaces.has('space:after')), true, 'B is caught up with A')
  await new Promise((r) => setTimeout(r, 1000))

  const gap = []
  for (const [k, v] of mA.spaces) if (JSON.stringify(mB.spaces.get(k)) !== JSON.stringify(v)) gap.push(k)
  for (const k of mB.spaces.keys()) if (!mA.spaces.has(k)) gap.push(k + ' (left on A)')
  t.diagnostic(`A signed ${signed} before link; B holds ${mB.spaces.size}/${mA.spaces.size} spaces; missing ${gap.length}; B fast-forwards ${ffCount(dlB)}`)
  assert.deepEqual(gap, [], 'B holds every space A holds, renames and leaves included')
  assert.equal((await B.localDb.get('profile')).value.displayName, 'Tim 40', "B shows A's newest name")
  assert.equal(ffCount(dlB), 0, 'B applied every entry instead of fast-forwarding')

  // The republish, as PearList runs it. A sends its profile once; a second call
  // is a no-op.
  const rA = await deviceLink.republishProfileOnce({ localDb: A.localDb }, dlA)
  assert.deepEqual([rA.ok, rA.republished], [true, 1], 'A republished one record, its profile')
  const again = await deviceLink.republishProfileOnce({ localDb: A.localDb }, dlA)
  assert.equal(again.already, true, 'once per device and base')

  // A STALE REPUBLISH CANNOT WIN. B republishes the name it had before linking, as
  // a phone that fast-forwarded before 0.2.0 might. Both mirrors drop it.
  const staleCtx = { localDb: { get: async (k) => (k === 'profile' ? { value: profile('TCL', 1) } : null) } }
  const rB = await deviceLink.republishProfileOnce(staleCtx, dlB)
  assert.deepEqual([rB.ok, rB.republished], [true, 1])
  await dlA.putRecord('space', 'space:after2', space('after2', 'after2'))
  assert.equal(await waitFor(() => mA.spaces.has('space:after2') && mB.spaces.has('space:after2')), true, 'both applied the stale profile op')
  assert.equal((await A.localDb.get('profile')).value.displayName, 'Tim 40', 'A keeps the newer name')
  assert.equal((await B.localDb.get('profile')).value.displayName, 'Tim 40', 'and so does B')
})

// A localDb with a profile and a joined space, like any phone in a space.
function fakeLocalDb (prof) {
  const rows = new Map([['groups:joined:g1', { groupId: 'g1', groupKey: 'k1', name: 'Home' }]])
  if (prof) rows.set('profile', prof)
  return { get: async (k) => (rows.has(k) ? { value: rows.get(k) } : null) }
}

test('the republish sends the profile and never a space', async () => {
  assert.deepEqual(deviceLink.REPUBLISH_TYPES, ['profile'],
    'a republished space record would rejoin a space the person left')

  let asked = null
  const dl = { personalBase: {}, republishRecordsOnce: async (opts) => { asked = { types: opts.types, rows: await opts.list() }; return { ok: true, republished: asked.rows.length } } }
  const ctx = { localDb: fakeLocalDb({ displayName: 'Tim', updatedAt: 5, avatar: 'data:legacy' }) }
  const res = await deviceLink.republishProfileOnce(ctx, dl)
  assert.equal(res.ok, true)
  assert.deepEqual(asked.types, ['profile'])
  assert.deepEqual(asked.rows, [{ type: 'profile', key: 'profile', value: { displayName: 'Tim', updatedAt: 5, v: 1 } }],
    'the profile as putProfileRecord writes it, and nothing else')
})

test('no profile means nothing to republish', async () => {
  assert.deepEqual(await deviceLink.profileRepublishList({ localDb: fakeLocalDb(null) }), [])
  assert.deepEqual(await deviceLink.profileRepublishList({ localDb: fakeLocalDb({ displayName: '', updatedAt: 1 }) }), [])
})

test('the republish never throws and never starts device-link', async () => {
  assert.equal((await deviceLink.republishProfileOnce({}, null)).ok, false)
  assert.equal((await deviceLink.republishProfileOnce({}, { republishRecordsOnce: async () => ({ ok: true }) })).why, 'no-base')
  const boom = { personalBase: {}, republishRecordsOnce: async () => { throw new Error('boom') } }
  assert.deepEqual(await deviceLink.republishProfileOnce({}, boom), { ok: false, why: 'threw' })
  assert.equal(deviceLink.isDeviceLinkStarted(), false, 'nothing here constructed the engine')
})
