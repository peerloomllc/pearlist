// What the line under a list's title knows (src/contact.js): contact per space, the time
// it ended and whether this phone's changes reached another device. And what the entries
// say about the clocks (src/clockGap.js). Real engines with real stores on disk, joined by
// real encrypted connections.

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const Corestore = require('corestore')
const SecretStream = require('@hyperswarm/secret-stream')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyListOp } = require('../src/listWire')
const { authorizeRevoke, admitWriter } = require('../src/revocation')
const { watchContact } = require('../src/contact')
const { lookAtClock, clockGaps } = require('../src/clockGap')
const listMethods = require('../src/listMethods')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')
after(cleanupTmpDirs)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until (fn, what, budget = 20000) {
  for (const end = Date.now() + budget; ;) { if (await fn()) return; if (Date.now() > end) assert.fail('waited too long: ' + what); await sleep(20) }
}

async function phone (t, dir = tmpDir('contact-'), graceMs = 300) {
  const swarm = new EventEmitter()
  swarm.connections = new Set(); swarm.join = () => ({ flushed: async () => {} }); swarm.leave = swarm.destroy = async () => {}
  const engine = createGroupEngine({ appId: 'pearlist', corestore: new Corestore(dir), createSwarm: () => swarm, applyOps: (op, ctx) => { lookAtClock(engine.bases.get(ctx.groupId), op, ctx); return applyListOp(op, ctx) }, methods: listMethods, authorizeRevoke, admitWriter })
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
  const stop = watchContact(engine, { tickMs: 50, graceMs })
  let closed = false
  const close = async () => { if (closed) return; closed = true; stop(); await engine.close() }
  t.after(close)
  return { dir, engine, swarm, call, close, events: out, away: async (groupId) => (await call('space:status', { groupId })).away }
}
function connect (t, a, b) {
  const s1 = new SecretStream(true); const s2 = new SecretStream(false)
  s1.on('error', () => {}); s2.on('error', () => {})
  s1.rawStream.pipe(s2.rawStream).pipe(s1.rawStream)
  a.swarm.emit('connection', s1, { publicKey: s2.publicKey }); b.swarm.emit('connection', s2, { publicKey: s1.publicKey })
  const cut = () => { s1.destroy(); s2.destroy() }
  t.after(cut)
  return cut
}
async function shared (t, graceMs) {
  const A = await phone(t, undefined, graceMs); const B = await phone(t)
  const g = await A.call('group:create', { name: 'Home' })
  await A.call('space:init', { groupId: g.groupId, name: 'Home' })
  const { listId } = await A.call('list:create', { groupId: g.groupId, name: 'Food', kind: 'grocery' })
  const cut = connect(t, A, B)
  await B.call('group:join', { inviteKey: g.inviteKey })
  await until(() => B.engine.bases.get(g.groupId)?.writable, 'let in')
  const add = (p, text) => p.call('item:add', { groupId: g.groupId, listId, text })
  const has = async (p, text) => (await p.call('item:getAll', { groupId: g.groupId, listId })).some((i) => i.text === text)
  return { A, B, G: g.groupId, listId, cut, add, has }
}

test('the line knows when contact ended and what has not gone out, also after a restart', async (t) => {
  const { A, B, G, cut, add, has } = await shared(t)
  await add(A, 'milk')
  await until(() => has(B, 'milk'), 'milk on B')
  await sleep(600)
  assert.equal(await A.away(G), null, 'silent while connected')

  const before = Date.now()
  cut()
  await until(() => A.away(G), 'the line')
  assert.ok(A.events.some((e) => e.event === 'space:contact' && e.data.groupId === G), 'the page is told')
  let away = await A.away(G)
  assert.ok(Math.abs(away.at - before) < 1000, 'the time contact ended')
  assert.equal(away.unsent, false, 'milk had arrived')

  await A.call('member:publish', { groupId: G })
  assert.equal((await A.away(G)).unsent, false, 'a member row is not a change someone made')
  await add(A, 'bread')
  assert.equal((await A.away(G)).unsent, true)

  // A phone from no space of ours is not contact.
  const C = await phone(t)
  connect(t, A, C)
  await sleep(400)
  assert.equal((await A.away(G)).unsent, true, 'a stranger does not count')

  await A.close()
  const A2 = await phone(t, A.dir)
  await until(() => A2.away(G), 'the line after a restart')
  away = await A2.away(G)
  assert.ok(Math.abs(away.at - before) < 1000, 'the saved time, not the start of the app')
  assert.equal(away.unsent, true)

  const cut2 = connect(t, A2, B)
  await until(() => has(B, 'bread'), 'bread on B')
  await until(async () => (await A2.away(G)) === null, 'gone when connected')
  await sleep(200)
  cut2()
  await until(() => A2.away(G), 'the line again')
  assert.equal((await A2.away(G)).unsent, false, 'bread went out')
})

test('a short drop says nothing', async (t) => {
  const { A, B, G, cut } = await shared(t, 60000)
  await sleep(200)
  cut()
  await sleep(600)
  assert.equal(await A.away(G), null)
  connect(t, A, B)
  await sleep(200)
  assert.equal(A.events.some((e) => e.event === 'space:contact'), false)
})

test('a space that was never connected has no time to show', async (t) => {
  const A = await phone(t)
  const { groupId } = await A.call('group:create', { name: 'Alone' })
  await A.call('space:init', { groupId, name: 'Alone' })
  await A.call('list:create', { groupId, name: 'Food', kind: 'grocery' })
  await until(() => A.away(groupId), 'away')
  assert.deepEqual(await A.away(groupId), { at: null, unsent: false })
})

test('a seeder counts: it holds the logs without being able to read them', async (t) => {
  const { A, G, listId, cut } = await shared(t)
  await sleep(200)
  cut()
  await until(() => A.away(G), 'the line')
  await A.call('item:add', { groupId: G, listId, text: 'eggs' })
  assert.equal((await A.away(G)).unsent, true)

  const store = new Corestore(tmpDir('contact-seeder-'))
  t.after(() => store.close())
  const swarm = new EventEmitter()
  swarm.on('connection', (conn) => store.replicate(conn))
  const cutSeeder = connect(t, A, { swarm })
  const copy = store.get({ key: A.engine.bases.get(G).local.key })
  copy.download({ start: 0, end: -1 })
  await until(() => copy.contiguousLength > 0 && copy.contiguousLength === A.engine.bases.get(G).local.length, 'the copy')
  await until(async () => (await A.away(G)) === null, 'the line is gone')
  await sleep(200)
  cutSeeder()
  await until(() => A.away(G), 'the line again')
  assert.equal((await A.away(G)).unsent, false, 'the seeder has it')
})

// Everything inside `fn` runs with the clock this far off. The phones share one process,
// so they write and read one after the other, with the connection cut in between.
async function withClock (off, fn) {
  const real = Date.now
  Date.now = () => real() + off
  try { return await fn() } finally { Date.now = real }
}

for (const min of [20, -20]) {
  test(`a clock ${min} minutes off shows in the entries, on both phones`, async (t) => {
    const { A, B, G, cut, add, has } = await shared(t)
    const [a, b] = [A, B].map((p) => Buffer.from(p.engine.identity.publicKey).toString('hex'))
    const gap = (p, who) => { const g = clockGaps(p.engine.bases.get(G)).find((x) => x.pubkey === who); return g && Math.round(g.ms / 60000) }
    await add(B, 'bread'); await until(() => has(A, 'bread'), 'bread on A')
    await until(() => gap(A, b) === 0, 'the clocks agree')

    cut()
    await withClock(min * 60000, () => add(A, 'milk'))
    const cut2 = connect(t, A, B)
    await until(() => gap(B, a) === -min, 'B sees the difference')
    cut2()
    await add(B, 'eggs')
    await withClock(min * 60000, async () => {
      const cut3 = connect(t, A, B)
      await until(() => gap(A, b) === min, 'A sees it too')
      cut3()
    })

    connect(t, A, B)
    await add(A, 'jam'); await add(B, 'tea')
    await until(() => gap(B, a) === 0 && gap(A, b) === 0, 'the clocks agree again')
  })
}

test('changes from a phone that was offline for a while say nothing about its clock', async (t) => {
  const { A, B, G, add, has } = await withClock(-40 * 60000, async () => {
    const s = await shared(t)
    s.cut()
    await s.add(s.B, 'written 40 minutes ago')
    return s
  })
  await add(A, 'written now')
  connect(t, A, B)
  await until(() => has(A, 'written 40 minutes ago'), 'it arrives')
  await sleep(300)
  assert.deepEqual(clockGaps(A.engine.bases.get(G)).filter((g) => g.ms), [])
})
