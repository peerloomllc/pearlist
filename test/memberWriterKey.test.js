// The writer key (`_w`) on a member row: stored only from the block it came in, and a
// removal only cuts off a key that is nobody else's. DECISIONS.md 2026-12-29.

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const sodium = require('sodium-universal')
const Autobase = require('autobase')
const Corestore = require('corestore')
const Hyperbee = require('hyperbee')
const { signValue } = require('@peerloom/core/records')
const { applyListOp, REVOKE_CAP } = require('../src/listWire')
const { authorizeRevoke } = require('../src/revocation')
const methods = require('../src/listMethods')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')
after(cleanupTmpDirs)

const hex = (b) => b4a.toString(b, 'hex')
function person () {
  const publicKey = b4a.alloc(32); const secretKey = b4a.alloc(64)
  sodium.crypto_sign_keypair(publicKey, secretKey)
  return { publicKey, secretKey }
}
const wait = async (fn, what) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 25)) } assert.fail('waited too long: ' + what) }

// An owner and two members, each with their own writer.
async function space (t, { armed }) {
  const open = (store) => new Hyperbee(store.get('view'), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  const apply = async (nodes, view, host) => {
    for (const node of nodes) {
      const op = node.value
      if (op.type === 'stored before') { await view.put(op.key, op.value); continue }
      if (op.type === 'addWriter') { await host.addWriter(b4a.from(op.key, 'hex'), { indexer: false }); continue }
      if (op.type === 'revokeWriter') { if (await authorizeRevoke(op, { view, groupId: 'g' })) await host.removeWriter(b4a.from(op.pubkey, 'hex')); continue }
      await applyListOp(op, { view, base: host, groupId: 'g', node, emit () {} })
    }
  }
  const peers = {}
  for (const name of ['owner', 'ann', 'bob']) {
    const base = new Autobase(new Corestore(tmpDir('writer-key-')), peers.owner?.base.key || null, { open, apply, valueEncoding: 'json', ackInterval: 0 })
    await base.ready(); base.on('error', () => {})
    peers[name] = { base, me: person() }
    if (name !== 'owner') {
      const s1 = peers.owner.base.replicate(true); const s2 = base.replicate(false); s1.on('error', () => {}); s2.on('error', () => {}); s1.pipe(s2).pipe(s1)
      t.after(() => { s1.destroy(); s2.destroy() })
      await peers.owner.base.append({ type: 'addWriter', key: hex(base.local.key) })
      await wait(async () => { await base.update(); return base.writable }, name + ' let in')
    }
  }
  t.after(async () => { for (const p of Object.values(peers)) await p.base.close().catch(() => {}) })
  const { owner, ann, bob } = peers
  let clock = 1000
  const put = (p, key, value) => p.base.append({ type: 'put', key, value: signValue({ gid: 'g', updatedAt: ++clock, ...value, pubkey: hex(p.me.publicKey), createdBy: hex(p.me.publicKey) }, p.me.secretKey) })
  const memberKey = (p) => 'member:' + hex(p.me.publicKey)
  const row = async (p, at = owner) => { await at.base.update(); return (await at.base.view.get(memberKey(p)))?.value }
  await put(owner, 'space', { name: 'Home', owner: hex(owner.me.publicKey), ...(armed ? { revokeV1: true } : {}) })
  const member = (p, extra = {}) => put(p, memberKey(p), { displayName: 'x', caps: [REVOKE_CAP], ...extra })
  return { owner, ann, bob, put, member, row, memberKey, w: (p) => hex(p.base.local.key) }
}

test('a row sent with a writer key is stored without it until the space is armed', async (t) => {
  const s = await space(t, { armed: false })
  await s.member(s.owner); await s.member(s.ann, { _w: s.w(s.bob) }); await s.member(s.bob)
  await wait(async () => await s.row(s.ann) && await s.row(s.bob), 'the rows')
  for (const p of [s.owner, s.ann, s.bob]) assert.equal('_w' in await s.row(p), false)
  assert.equal((await s.row(s.ann)).displayName, 'x', 'the rest of the row is there')
})

test('in an armed space the key is the one the row came in with', async (t) => {
  const s = await space(t, { armed: true })
  await s.member(s.ann, { _w: s.w(s.bob) }); await s.member(s.bob)
  await wait(async () => await s.row(s.ann) && await s.row(s.bob), 'the rows')
  assert.equal((await s.row(s.ann))._w, s.w(s.ann))
  assert.equal((await s.row(s.bob))._w, s.w(s.bob))
})

// A row from before the space was armed can still have someone else's key on it.
async function withOldRow (t, whose) {
  const s = await space(t, { armed: true })
  await s.member(s.owner); await s.member(s.ann); await s.member(s.bob)
  await wait(async () => await s.row(s.ann) && await s.row(s.bob), 'the rows')
  await s.owner.base.append({ type: 'stored before', key: s.memberKey(s.ann), value: { ...await s.row(s.ann), _w: s.w(s[whose]) } })
  const asked = []
  const ctx = {
    bases: new Map([['g', s.owner.base]]),
    identity: s.owner.me,
    localDb: { get: async () => null, put: async () => {} },
    emit () {},
    append: async (_, op) => { if (op.type === 'revokeWriter') asked.push(op.pubkey); return s.owner.base.append(op) },
  }
  const remove = async (p) => { const res = await methods['member:remove']({ groupId: 'g', pubkey: hex(p.me.publicKey) }, ctx); await s.owner.base.update(); return res }
  return { ...s, asked, remove }
}

test('removing someone cuts off their own key only', async (t) => {
  await t.test('their own key: cut off', async (t) => {
    const s = await withOldRow(t, 'ann')
    assert.equal((await s.remove(s.ann)).revoked, true)
    assert.deepEqual(s.asked, [s.w(s.ann)])
    await wait(async () => { await s.ann.base.update(); return !s.ann.base.writable }, 'ann cut off')
  })
  for (const whose of ['bob', 'owner']) {
    await t.test(`the key of ${whose === 'bob' ? 'someone who stays' : 'this phone'}: hidden only, and it says so`, async (t) => {
      const s = await withOldRow(t, whose)
      const res = await s.remove(s.ann)
      assert.equal(res.revoked, false)
      assert.ok(res.evicted)
      assert.deepEqual(s.asked, [])
      assert.ok(s[whose].base.writable)
    })
  }
})

test('a normal row is stored byte for byte as 1.1.25 stores it', () => {
  // The rows are compared between phones, so the order of the fields counts.
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/listWire.js'), 'utf8')
  assert.match(src, /value = \{ \.\.\.op\.value, _w: w \}/)
})
