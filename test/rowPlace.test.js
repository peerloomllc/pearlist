// A row counts only under the key its own ids name, and in its own space
// (rowFitsKey in listWire.js). On a REAL Autobase with two peers.

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const Autobase = require('autobase')
const Corestore = require('corestore')
const Hyperbee = require('hyperbee')
const { generateKeypair } = require('@peerloom/core/identity')
const { signValue } = require('@peerloom/core/records')
const { applyListOp } = require('../src/listWire')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')
after(cleanupTmpDirs)

const GID = 'space-a'
const openView = (s) => new Hyperbee(s.get('view'), { keyEncoding: 'utf-8', valueEncoding: 'json' })
const hex = (b) => b4a.toString(b, 'hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const device = () => { const k = generateKeypair(); return { ...k, pubkey: hex(k.publicKey) } }

async function peer (bootstrap) {
  const store = new Corestore(tmpDir('place-'))
  const events = []
  const addWriterErrors = []
  const base = new Autobase(store, bootstrap, {
    open: openView,
    valueEncoding: 'json',
    apply: async (nodes, view, b) => {
      for (const node of nodes) {
        if (node.value.type === 'addWriter') { await b.addWriter(b4a.from(node.value.pubkey, 'hex'), { indexer: false }); continue }
        await applyListOp(node.value, { view, base: b, groupId: GID, node, emit: (name) => events.push(name), mark: (m, d) => { if (m === 'promote:threw') addWriterErrors.push(d) } })
      }
    },
  })
  await base.ready()
  return { store, base, events, addWriterErrors }
}

async function space (t, { gid = GID } = {}) {
  const owner = device(); const member = device()
  const a = await peer(null); const b = await peer(a.base.key)
  const s1 = a.store.replicate(true); const s2 = b.store.replicate(false)
  s1.pipe(s2).pipe(s1); s1.on('error', () => {}); s2.on('error', () => {})
  t.after(async () => { s1.destroy(); s2.destroy(); await a.base.close(); await b.base.close() })

  let clock = Date.now() - 100000
  const sign = (d, v) => signValue({ ...v, pubkey: d.pubkey, updatedAt: ++clock }, d.secretKey)
  const put = (p, key, value) => p.base.append({ type: 'put', key, value })
  const settle = async () => { for (let i = 0; i < 3; i++) { await a.base.update(); await b.base.update(); await sleep(100) } }
  const read = async (key) => {
    const [x, y] = [await a.base.view.get(key), await b.base.view.get(key)]
    assert.deepEqual(x?.value, y?.value, 'both peers hold the same row at ' + key)
    return x?.value ?? null
  }
  await a.base.append({ type: 'addWriter', pubkey: hex(b.base.local.key) })
  const rows = {
    space: { name: 'Family', owner: owner.pubkey, revokeV1: true, revokeV2: true, ...(gid ? { gid } : {}) },
    ['member:' + owner.pubkey]: { displayName: 'Ann', ...(gid ? { gid } : {}) },
    'list:l1': { id: 'l1', name: 'Shopping', deleted: false },
    'item:l1:i1': { id: 'i1', listId: 'l1', text: 'Milk', deleted: false },
  }
  for (const [key, v] of Object.entries(rows)) await put(a, key, sign(owner, v))
  await settle()
  return { a, b, owner, member, rows, sign, put, settle, read }
}

test('a row is stored only under its own key', async (t) => {
  const s = await space(t)
  const keys = [...Object.keys(s.rows), 'list:other', 'item:l1:other', 'item:other:i1']
  const before = {}
  for (const k of keys) before[k] = await s.read(k)
  for (const from of Object.keys(s.rows)) {
    for (const flag of [{}, { deleted: true }]) {
      for (const to of keys) if (to !== from) await s.put(s.b, to, s.sign(s.owner, { ...s.rows[from], ...flag }))
    }
  }
  await s.settle()
  for (const k of keys) assert.deepEqual(await s.read(k), before[k], 'unchanged: ' + k)
  assert.deepEqual([...s.a.events, ...s.b.events].filter((e) => e === 'space:deleted'), [])

  // Its own key still takes the same rows, newer.
  for (const [k, v] of Object.entries(s.rows)) await s.put(s.a, k, s.sign(s.owner, { ...v, again: true }))
  await s.settle()
  for (const k of Object.keys(s.rows)) assert.equal((await s.read(k)).again, true, 'still editable: ' + k)
})

test('a space or member row counts only in the space it names', async (t) => {
  const s = await space(t)
  const mine = 'member:' + s.owner.pubkey
  for (const extra of [{ gid: 'space-b' }, { gid: null }]) {
    await s.put(s.b, 'space', s.sign(s.owner, { ...s.rows.space, name: 'Work', ...extra }))
    await s.put(s.b, mine, s.sign(s.owner, { displayName: 'Other', ...extra }))
  }
  const { gid, ...unnamed } = s.rows.space // eslint-disable-line no-unused-vars
  await s.put(s.b, 'space', s.sign(s.owner, { ...unnamed, name: 'Work' }))
  await s.settle()
  assert.equal((await s.read('space')).name, 'Family')
  assert.equal((await s.read(mine)).displayName, 'Ann')
})

test('rows as the released versions write them all count', async (t) => {
  const s = await space(t, { gid: null }) // the space row names no space yet
  await s.put(s.a, 'space', s.sign(s.owner, { ...s.rows.space, evicted: {} }))
  await s.put(s.b, 'member:' + s.member.pubkey, s.sign(s.member, { left: true })) // left before a name was published
  await s.settle()
  assert.deepEqual((await s.read('space')).evicted, {})
  assert.equal((await s.read('member:' + s.member.pubkey)).left, true)
  await s.put(s.b, 'member:' + s.member.pubkey, s.sign(s.member, { displayName: 'Bob', caps: ['revoke1'], avatar: 'data:,' }))
  await s.put(s.b, 'list:l2', s.sign(s.member, { id: 'l2', name: '', createdBy: s.member.pubkey, deleted: false }))
  await s.put(s.b, 'item:l2:i9', s.sign(s.member, { id: 'i9', listId: 'l2', text: '', qty: 1, checked: false, deleted: false }))
  await s.put(s.b, 'item:l1:i1', s.sign(s.member, { ...s.rows['item:l1:i1'], deleted: true }))
  await s.put(s.a, 'space', s.sign(s.owner, { ...s.rows.space, deleted: true, deletedAt: 1 }))
  await s.settle()
  assert.equal((await s.read('member:' + s.member.pubkey)).displayName, 'Bob')
  assert.ok(await s.read('list:l2')); assert.ok(await s.read('item:l2:i9'))
  assert.equal((await s.read('item:l1:i1')).deleted, true)
  assert.equal((await s.read('space')).deleted, true)
  assert.ok(s.b.events.includes('space:deleted'), 'the owner can still delete the space')
})

test('a member row with a damaged writer key is stored and its key is not used', async () => {
  const owner = device(); const me = device()
  const rows = new Map([['space', { owner: owner.pubkey, promoteV1: true }]])
  const added = []
  for (const _w of ['', 'zz', 'ab'.repeat(31), 'ab'.repeat(33), 'g'.repeat(64)]) {
    const marks = []
    await applyListOp({ type: 'put', key: 'member:' + me.pubkey, value: signValue({ pubkey: me.pubkey, updatedAt: Date.now(), displayName: 'Bob', _w }, me.secretKey) }, {
      view: { get: async (k) => (rows.has(k) ? { value: rows.get(k) } : null), put: async () => {}, createReadStream: () => [] },
      groupId: GID,
      base: { addWriter: async (k) => added.push(k) },
      mark: (m) => marks.push(m),
    })
    assert.ok(!marks.includes('promote:not-same-identity'), 'stopped at the key: ' + _w.slice(0, 4))
  }
  assert.deepEqual(added, [])
})
