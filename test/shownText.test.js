// Names and texts from other devices reach the screen as short plain strings.

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const EventEmitter = require('node:events')
const Corestore = require('corestore')
const { createGroupEngine, defaultEncodeInvite } = require('@peerloom/core/engine')
const { signValue } = require('@peerloom/core/records')
const { applyListOp } = require('../src/listWire')
const listMethods = require('../src/listMethods')
const { shownText, shownItem, shownList, memberName, inviteName, inviteSpace, UNREADABLE, TEXT_MAX, NAME_MAX, PERSON_MAX } = require('../src/shownText')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')
after(cleanupTmpDirs)

const ODD = [{ a: 1 }, [1], 5, true, null]
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

test('what is not text is left out, what is too long is cut', () => {
  for (const v of ODD) {
    assert.equal(shownText(v), '')
    assert.equal(memberName({ displayName: v }), 'Member')
    assert.equal(shownList({ id: 'l', name: v, labels: v }).name, '')
    const it = shownItem({ id: 'i', text: v, note: v, url: v, category: v })
    assert.equal(it.text, UNREADABLE)
    for (const k of ['note', 'url', 'category']) assert.ok(it[k] === '' || it[k] === null, k)
  }
  assert.equal(shownText('x'.repeat(999)).length, NAME_MAX)
  assert.equal(shownItem({ text: 'x'.repeat(5e6) }).text.length, TEXT_MAX)
  assert.equal(memberName({ displayName: 'x'.repeat(999) }).length, PERSON_MAX)
})

test('an ordinary row is shown exactly as stored', () => {
  const item = { id: 'i', listId: 'l', text: 'Milk', note: 'oat', qty: 2, category: 'Dairy', crew: 'c', createdAt: 5 }
  assert.deepEqual(shownItem(item), item)
  assert.deepEqual(shownItem({ id: 'i', text: 'Milk' }), { id: 'i', text: 'Milk' })
  assert.equal(shownItem({ text: '' }).text, '', 'an empty line in a note stays empty')
  const list = { id: 'l', name: 'Shopping', labels: ['Home'], color: 'red' }
  assert.deepEqual(shownList(list), list)
  const line = 'word '.repeat(3000) // a long paragraph in a note, 15,000 characters
  assert.equal(shownItem({ text: line }).text, line)
})

test('the name in an invite', () => {
  const inv = (name) => defaultEncodeInvite({ groupId: 'g', groupKey: 'k', name })
  assert.equal(inviteName(inv('Groceries')), 'Groceries')
  assert.equal(inviteName(inv('Épicerie 🍐')), 'Épicerie 🍐')
  assert.equal(inviteName(inv('a\n\n  b')), 'a b')
  assert.equal(inviteSpace(inv('Groceries')), JSON.parse(Buffer.from(inv('Groceries'), 'base64url')).groupId)
  assert.equal(inviteSpace('no invite'), undefined)
  assert.equal(inviteName(inv('x'.repeat(500))).length, 60)
  for (const v of [undefined, ...ODD]) assert.equal(inviteName(inv(v)), '')
  for (const v of ['', 'not an invite', '%%%']) assert.equal(inviteName(v), '')
})

// The real engine behind its IPC loop. `put` writes a row as this device.
function app () {
  const swarm = new EventEmitter()
  swarm.join = () => ({ flushed: async () => {} }); swarm.leave = () => {}; swarm.destroy = async () => {}
  const methods = {
    ...listMethods,
    'test:put': async ({ groupId, key, value }, ctx) => ctx.append(groupId, { type: 'put', key, value: signValue({ ...value, pubkey: ctx.identity.publicKey.toString('hex'), updatedAt: Date.now() }, ctx.identity.secretKey) }),
    'test:get': async ({ groupId, key }, ctx) => { const b = ctx.bases.get(groupId); await b.update(); return (await b.view.get(key))?.value },
  }
  const engine = createGroupEngine({ appId: 'pearlist', corestore: new Corestore(tmpDir('shown-')), createSwarm: () => swarm, applyOps: applyListOp, methods })
  const out = []
  const ipc = new EventEmitter()
  engine.start({ read: ipc, write: (buf) => out.push(JSON.parse(buf.toString())) })
  let n = 0
  const call = async (method, args) => {
    const id = ++n
    ipc.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
    for (let i = 0; i < 500; i++) {
      const r = out.find((x) => x.id === id)
      if (r) { if (r.error) throw new Error(r.error); return r.result }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('timed out: ' + method)
  }
  return { engine, call }
}

test('rows with odd names and texts come out of the worklet as text', async () => {
  const { engine, call } = app()
  await call('init', {})
  const { groupId } = await call('group:create', { name: 'Home' })
  await call('space:init', { groupId, name: 'Home' })
  const { pubkey } = await call('identity:get', {})
  const put = (key, value) => call('test:put', { groupId, key, value })
  await put('member:' + pubkey, { displayName: { a: 1 } })
  await put('list:l1', { id: 'l1', name: { a: 1 }, labels: { a: 1 } })
  await put('item:l1:i1', { id: 'i1', listId: 'l1', text: { a: 1 }, note: [1], category: { a: 1 }, crewRows: 5 })
  await put('item:l1:i2', { id: 'i2', listId: 'l1', text: 'Milk' })

  const [list] = await call('list:getAll', { groupId })
  assert.equal(list.name, ''); assert.deepEqual(list.labels, [])
  const items = await call('item:getAll', { groupId, listId: 'l1' })
  assert.deepEqual(items.map((i) => i.text), [UNREADABLE, 'Milk'])
  assert.equal(items[0].note, ''); assert.equal(items[0].category, ''); assert.equal(items[0].crewRows, undefined)
  assert.ok((await call('member:getAll', { groupId })).some((m) => m.displayName === 'Member'))
  const previews = await call('list:previews', { groupId })
  assert.ok(previews.l1.lines.every((l) => typeof l.text === 'string'))
  await call('item:delete', { groupId, listId: 'l1', itemId: 'i1' })
  assert.equal((await call('item:getAll', { groupId, listId: 'l1' })).length, 1, 'the odd item can be deleted')
  await engine.close()
})

test('space and member rows name their space, a space from before that once', async () => {
  const { engine, call } = app()
  await call('init', {})
  const { pubkey } = await call('identity:get', {})
  const get = (groupId, key) => call('test:get', { groupId, key })

  const fresh = (await call('group:create', { name: 'New' })).groupId
  await call('space:init', { groupId: fresh, name: 'New' })
  await call('member:publish', { groupId: fresh })
  assert.equal((await get(fresh, 'space')).gid, fresh)
  assert.equal((await get(fresh, 'member:' + pubkey)).gid, fresh)

  const older = (await call('group:create', { name: 'Old' })).groupId
  await call('test:put', { groupId: older, key: 'space', value: { owner: pubkey, name: 'Old', createdAt: 5, evicted: { x: { at: 1 } } } })
  await call('spaces:list', {})
  const row = await get(older, 'space')
  assert.equal(row.gid, older)
  assert.deepEqual({ name: row.name, createdAt: row.createdAt, evicted: row.evicted }, { name: 'Old', createdAt: 5, evicted: { x: { at: 1 } } })
  await call('spaces:list', {})
  assert.equal((await get(older, 'space')).updatedAt, row.updatedAt, 'written once')
  await engine.close()
})

test('a tapped invite asks first and the app has an error screen', () => {
  const app = read('src/ui/App.jsx')
  const handler = app.slice(app.indexOf("on('deeplink:invite'"), app.indexOf('const joinQuestion'))
  assert.ok(!/joinSpace|group:join/.test(handler), 'the link itself joins nothing')
  assert.equal(app.split('{joinQuestion}').length - 1, 2, 'on the first-run screen and in the app')
  assert.match(read('src/ui/main.jsx'), /<ErrorBoundary onLeave=\{forgetOpenList\}><Root \/><\/ErrorBoundary>/)
  assert.match(read('src/ui/main.jsx'), /<App key=.*\n *<LinkConfirm \/>/, 'Root is the app and the linking question')
})
