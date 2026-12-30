// The owner renames a space, and every phone in it takes the new name.
//
// The name a phone shows is in its own record of the space (groups:joined), which starts
// with the name in the invite. spaces:list brings it in line with the signed row.
// Real engines on both sides, so the other phone's apply rules decide what counts.
const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const Corestore = require('corestore')
const SecretStream = require('@hyperswarm/secret-stream')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyListOp } = require('../src/listWire')
const { authorizeRevoke, admitWriter } = require('../src/revocation')
const listMethods = require('../src/listMethods')
const { inviteName } = require('../src/shownText')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')
after(cleanupTmpDirs)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function phone (dir = tmpDir('rename-')) {
  const read = new EventEmitter(); const waiting = new Map(); let nextId = 1
  const swarm = Object.assign(new EventEmitter(), { connections: new Set(), join: () => ({ flushed: async () => {} }), leave: async () => {}, destroy: async () => {} })
  const engine = createGroupEngine({
    appId: 'pearlist', corestore: new Corestore(dir), createSwarm: () => swarm,
    applyOps: applyListOp, methods: listMethods, mountTimeout: 4000, authorizeRevoke, admitWriter,
  })
  engine.start({ read, write: (buf) => { const m = JSON.parse(buf.toString()); waiting.get(m.id)?.(m) } })
  const call = (method, args = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    waiting.set(id, (m) => m.error ? reject(new Error(m.error)) : resolve(m.result))
    read.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
  })
  const space = async (groupId) => (await call('spaces:list')).find((s) => s.groupId === groupId)
  return { engine, swarm, call, space, dir }
}

function connect (a, b) {
  const s1 = new SecretStream(true); const s2 = new SecretStream(false)
  s1.rawStream.pipe(s2.rawStream).pipe(s1.rawStream)
  a.swarm.connections.add(s1); b.swarm.connections.add(s2)
  a.swarm.emit('connection', s1, { publicKey: s2.publicKey }); b.swarm.emit('connection', s2, { publicKey: s1.publicKey })
}

async function until (fn, budget = 20_000) {
  for (const t0 = Date.now(); Date.now() - t0 < budget; await sleep(50)) if (await fn()) return true
  return false
}

async function founded (name) {
  const A = phone()
  await A.call('init')
  const { groupId } = await A.call('group:create', { name })
  await A.call('space:init', { groupId, name })
  return { A, groupId, invite: (await A.space(groupId)).inviteKey }
}

test('a rename reaches the other phones, their invites and a phone joining by an old link', async () => {
  const { A, groupId, invite } = await founded('Family')
  await A.call('list:create', { groupId, name: 'Groceries' })
  const B = phone(); await B.call('init'); connect(A, B)
  await B.call('group:join', { inviteKey: invite })
  assert.ok(await until(async () => (await B.call('space:status', { groupId })).writable), 'admitted')

  await assert.rejects(B.call('space:rename', { groupId, name: 'Mine' }), /only the owner can rename a space/)
  await assert.rejects(A.call('space:rename', { groupId, name: '  ' }), /a space needs a name/)
  await A.call('space:rename', { groupId, name: '  The Smiths 🍐 ' })
  assert.equal((await A.space(groupId)).name, 'The Smiths 🍐')
  assert.equal(inviteName((await A.space(groupId)).inviteKey), 'The Smiths 🍐')

  // What the open screen compares its name with, to know when to load the spaces again.
  assert.ok(await until(async () => (await B.call('space:revocationStatus', { groupId })).name === 'The Smiths 🍐'))
  const onB = await B.space(groupId)
  assert.equal(onB.name, 'The Smiths 🍐')
  assert.equal(onB.owner, false, 'the rename leaves the owner alone')
  assert.equal(inviteName(onB.inviteKey), 'The Smiths 🍐', 'an invite from this phone too')

  const C = phone(); await C.call('init'); connect(A, C)
  await C.call('group:join', { inviteKey: invite })
  assert.equal(inviteName(invite), 'Family')
  assert.ok(await until(async () => (await C.space(groupId)).name === 'The Smiths 🍐'), 'the old link still works and the name follows')
  assert.equal((await C.call('list:getAll', { groupId })).length, 1)
  for (const p of [A, B, C]) await p.engine.close()
})

test('the new name is kept after a restart, and groups and removals survive a rename', async () => {
  const { A, groupId } = await founded('Family')
  const me = (await A.call('identity:get')).pubkey
  await A.call('member:publish', { groupId })
  await A.call('crew:save', { groupId, name: 'Kids', members: [me] })
  await sleep(5) // two writes in the same millisecond count as one, the first
  await A.call('space:rename', { groupId, name: 'Home' })
  assert.equal((await A.call('crew:list', { groupId })).crews[0].name, 'Kids')
  assert.equal((await A.space(groupId)).name, 'Home')
  await A.engine.close()
  const again = phone(A.dir); await again.call('init')
  const s = await again.space(groupId)
  assert.equal(s.name, 'Home')
  assert.equal(s.owner, true)
  await again.engine.close()
})
