// Leaving a space removes its lists and keys from this phone (src/eraseSpace.js).
// Two real engines with real stores on disk, joined by a real encrypted connection.

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const EventEmitter = require('node:events')
const b4a = require('b4a')
const Corestore = require('corestore')
const SecretStream = require('@hyperswarm/secret-stream')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyListOp } = require('../src/listWire')
const { authorizeRevoke, admitWriter } = require('../src/revocation')
const { finishErasing } = require('../src/eraseSpace')
const listMethods = require('../src/listMethods')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')
after(cleanupTmpDirs)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until (fn, what, budget = 20000) {
  for (const end = Date.now() + budget; ;) { if (await fn()) return; if (Date.now() > end) assert.fail('waited too long: ' + what); await sleep(50) }
}

async function phone (dir) {
  const swarm = new EventEmitter()
  swarm.connections = new Set(); swarm.join = () => ({ flushed: async () => {} }); swarm.leave = swarm.destroy = async () => {}
  const store = new Corestore(dir)
  const engine = createGroupEngine({ appId: 'pearlist', corestore: store, createSwarm: () => swarm, applyOps: applyListOp, methods: listMethods, authorizeRevoke, admitWriter })
  const out = []; const read = new EventEmitter(); let n = 0
  engine.start({ read, write: (b) => out.push(JSON.parse(b.toString())) })
  const call = async (method, args = {}) => {
    const id = ++n
    read.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
    let r; await until(() => (r = out.find((x) => x.id === id)), method)
    if (r.error) throw new Error(method + ': ' + r.error)
    return r.result
  }
  await call('init')
  return { dir, engine, store, swarm, call }
}
function connect (t, a, b) {
  const s1 = new SecretStream(true); const s2 = new SecretStream(false)
  s1.on('error', () => {}); s2.on('error', () => {})
  s1.rawStream.pipe(s2.rawStream).pipe(s1.rawStream)
  a.swarm.emit('connection', s1, { publicKey: s2.publicKey }); b.swarm.emit('connection', s2, { publicKey: s1.publicKey })
  t.after(() => { s1.destroy(); s2.destroy() })
}
async function makeSpace (p, name) {
  const g = await p.call('group:create', { name })
  await p.call('space:init', { groupId: g.groupId, name }); await p.call('member:publish', { groupId: g.groupId })
  const { listId } = await p.call('list:create', { groupId: g.groupId, name: name + ' list', kind: 'grocery' })
  for (let i = 0; i < 20; i++) await p.call('item:add', { groupId: g.groupId, listId, text: name + ' item ' + i })
  return { groupId: g.groupId, inviteKey: g.inviteKey, listId }
}
const texts = async (p, s) => (await p.call('item:getAll', { groupId: s.groupId, listId: s.listId })).map((i) => i.text)
async function join (p, s) {
  await p.call('group:join', { inviteKey: s.inviteKey })
  await until(() => p.engine.bases.get(s.groupId)?.writable, 'let in')
  await until(async () => (await texts(p, s).catch(() => [])).length >= 20, 'its items')
}
const keysOf = async (p, s) => (await p.engine.localDb.get('groups:joined:' + s.groupId)).value
// Everything a phone has stored, by core, and whether a space's keys are in any file.
async function cores (p) {
  const all = []
  for await (const { discoveryKey } of p.store.storage.createCoreStream()) all.push(b4a.toString(discoveryKey, 'hex'))
  return all.sort()
}
function hasKeys (p, row) {
  const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)])
  return [row.encryptionKey, row.groupKey].flatMap((k) => [k, b4a.from(k, 'hex')]).some((x) => files(p.dir).some((f) => fs.readFileSync(f).includes(x)))
}

test('leaving removes the lists and keys, and the other space stays', async (t) => {
  const a = await phone(tmpDir('erase-a-')); const b = await phone(tmpDir('erase-b-'))
  t.after(async () => { await a.engine.close(); await b.engine.close() })
  connect(t, a, b)
  const s = await makeSpace(a, 'Shared'); const own = await makeSpace(b, 'Own')
  const before = await cores(b)
  await join(b, s)
  const row = await keysOf(b, s)
  assert.ok((await cores(b)).length > before.length && hasKeys(b, row), 'control: the checks see them before leaving')

  await b.call('space:leave', { groupId: s.groupId })
  await b.engine.destroyGroup(s.groupId) // what the grace timer does after 5 s
  const mid = b.call('item:add', { groupId: own.groupId, listId: own.listId, text: 'added meanwhile' })
  const set = b.engine.localDb.put('written-meanwhile', { ok: 1 })
  await finishErasing(b.engine, { wait: 0 }); await mid; await set

  assert.deepEqual(await cores(b), before, 'nothing of the space is left, all of the other one is')
  assert.ok(!hasKeys(b, row))
  assert.equal((await texts(b, own)).length, 21)
  assert.deepEqual((await b.engine.localDb.get('written-meanwhile')).value, { ok: 1 })
  assert.equal(await b.engine.localDb.get('erase:' + s.groupId), null, 'nothing left to do')
  assert.equal((await texts(a, s)).length, 20, 'the other member keeps the lists')

  // The same space again: everything comes back and both can write.
  await join(b, s)
  await b.call('item:add', { groupId: s.groupId, listId: s.listId, text: 'back again' })
  await until(async () => (await texts(a, s)).includes('back again'), 'the new item at the other phone')
  await a.call('item:add', { groupId: s.groupId, listId: s.listId, text: 'welcome back' })
  await until(async () => (await texts(b, s)).includes('welcome back'), 'an answer')
  assert.deepEqual((await texts(a, s)).sort(), (await texts(b, s)).sort())
})

test('closed right after leaving: the next start finishes it', async (t) => {
  const dir = tmpDir('erase-c-')
  let p = await phone(dir)
  const stays = await makeSpace(p, 'Stays'); const before = await cores(p); const gone = await makeSpace(p, 'Gone')
  const row = await keysOf(p, gone)
  await p.call('space:leave', { groupId: gone.groupId })
  await p.engine.close()

  p = await phone(dir)
  assert.ok((await cores(p)).length > before.length, 'control: still there after the restart')
  await finishErasing(p.engine, { wait: 0 })
  assert.deepEqual(await cores(p), before)
  assert.ok(!hasKeys(p, row))
  await p.engine.close()

  p = await phone(dir)
  t.after(() => p.engine.close())
  assert.deepEqual((await p.call('spaces:list')).map((x) => x.name), ['Stays'])
  assert.equal((await texts(p, stays)).length, 20)
  await p.call('item:add', { groupId: stays.groupId, listId: stays.listId, text: 'still works' })
})

test('two spaces left together, and one joined again before the removal', async (t) => {
  const a = await phone(tmpDir('erase-d-')); const b = await phone(tmpDir('erase-e-'))
  t.after(async () => { await a.engine.close(); await b.engine.close() })
  connect(t, a, b)
  const one = await makeSpace(a, 'One'); const two = await makeSpace(a, 'Two')
  await join(b, two); const withTwo = await cores(b); await join(b, one)
  await b.call('space:leave', { groupId: one.groupId }); await b.call('space:leave', { groupId: two.groupId })

  // One is closed, two still waits for its turn: only one goes.
  await b.engine.destroyGroup(one.groupId)
  await finishErasing(b.engine, { wait: 0 })
  assert.deepEqual(await cores(b), withTwo)
  assert.ok(await b.engine.localDb.get('erase:' + two.groupId), 'two is still noted')

  await b.engine.destroyGroup(two.groupId)
  await join(b, two)
  await finishErasing(b.engine, { wait: 0 })
  assert.equal((await texts(b, two)).length, 20, 'a space joined again is left alone')
  await b.call('item:add', { groupId: two.groupId, listId: two.listId, text: 'from b' })
  await until(async () => (await texts(a, two)).includes('from b'), 'the item at the other phone')
})
