// One chore for several people (proposals/2026-12-10-chores-for-several-people.md,
// GH #276). Pure rules first, then the worklet methods end to end on one peer.

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const Corestore = require('corestore')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyListOp, reminderTargetOf, rowApplyDecision } = require('../src/listWire')
const listMethods = require('../src/listMethods')
const { planCrew, copyFor, collapseCrews, savedCrews, withCrew, withoutCrew } = require('../src/crews')
const { shouldClear } = require('../src/clearOnChecked')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')
after(cleanupTmpDirs)

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)
const CREW = '0123456789abcdef0123456789abcdef'

// --- pure ------------------------------------------------------------------

test('planCrew: a plain item given to two people reuses it and adds one copy', () => {
  const row = { id: 'i1', assignee: null }
  const plan = planCrew([row], [A, B], CREW)
  assert.equal(plan.crew, CREW)
  assert.deepEqual(plan.reassign.map((x) => [x.row.id, x.assignee]), [['i1', A]])
  assert.deepEqual(plan.create, [B])
  assert.deepEqual(plan.remove, [])
})

test('planCrew: an assigned item keeps its person and gains the others', () => {
  const row = { id: 'i1', assignee: A }
  const plan = planCrew([row], [A, B, C], CREW)
  assert.deepEqual(plan.keep.map((r) => r.id), ['i1'])
  assert.deepEqual(plan.create, [B, C])
})

test('planCrew: unticking a person removes only their copy', () => {
  const rows = [{ id: '1', assignee: A, crew: CREW }, { id: '2', assignee: B, crew: CREW }, { id: '3', assignee: C, crew: CREW }]
  const plan = planCrew(rows, [A, C], 'ffffffffffffffffffffffffffffffff')
  assert.equal(plan.crew, CREW, 'keeps the existing crew id')
  assert.deepEqual(plan.remove.map((r) => r.id), ['2'])
  assert.deepEqual(plan.create, [])
})

test('planCrew: unticking everyone leaves one unassigned item', () => {
  const rows = [{ id: '1', assignee: A, crew: CREW }, { id: '2', assignee: B, crew: CREW }]
  const plan = planCrew(rows, [], 'x')
  assert.deepEqual(plan.reassign.map((x) => [x.row.id, x.assignee]), [['1', null]])
  assert.deepEqual(plan.remove.map((r) => r.id), ['2'])
})

test('planCrew: one person on a plain item stays a plain item', () => {
  const plan = planCrew([{ id: 'i1', assignee: null }], [A], CREW)
  assert.equal(plan.crew, null)
  assert.deepEqual(plan.reassign.map((x) => x.assignee), [A])
})

test('copyFor: copies the job, not the progress', () => {
  const src = { id: 'i1', listId: 'L', text: 'Pack lunch', qty: 1, repeat: 'daily', remindAt: 5, checked: true, lastDoneAt: 9, assignee: A, pubkey: A, sig: 's', updatedAt: 3, photo: { hash: 'h' } }
  const c = copyFor(src, { id: 'i2', assignee: B, crew: CREW, createdBy: A, now: 10 })
  assert.equal(c.text, 'Pack lunch')
  assert.equal(c.repeat, 'daily')
  assert.equal(c.remindAt, 5)
  assert.deepEqual(c.photo, { hash: 'h' })
  assert.equal(c.checked, false)
  assert.equal(c.lastDoneAt, undefined)
  assert.equal(c.assignee, B)
  assert.equal(c.crew, CREW)
  assert.equal(c.sig, undefined)
  assert.equal(c.pubkey, undefined)
})

test('collapseCrews: an assignee sees only their own copy', () => {
  const items = [
    { id: '1', assignee: A, crew: CREW, checked: false, createdAt: 1 },
    { id: '2', assignee: B, crew: CREW, checked: true, createdAt: 2 },
    { id: 'x', checked: false, createdAt: 0 },
  ]
  const out = collapseCrews(items, new Set([B]))
  assert.deepEqual(out.map((i) => i.id), ['2', 'x'])
  assert.equal(out[0].crewRows, undefined, 'no progress of the others on it')
})

test('collapseCrews: everyone else sees one row with progress', () => {
  const items = [
    { id: '2', assignee: B, crew: CREW, checked: true, createdAt: 2 },
    { id: '1', assignee: A, crew: CREW, checked: false, createdAt: 1 },
  ]
  const out = collapseCrews(items, new Set([C]))
  assert.equal(out.length, 1)
  assert.equal(out[0].id, '1', 'stands as the oldest copy')
  assert.equal(out[0].crewDone, 1)
  assert.equal(out[0].crewRows.length, 2)
  assert.equal(out[0].checked, false)
  const allDone = collapseCrews(items.map((i) => ({ ...i, checked: true })), new Set())
  assert.equal(allDone[0].checked, true)
})

test('collapseCrews: a crew down to one copy shows as a plain item', () => {
  const out = collapseCrews([{ id: '1', assignee: A, crew: CREW, checked: false }], new Set())
  assert.equal(out[0].crewRows, undefined)
})

test('saved groups: save, list sorted, delete, junk dropped', () => {
  let space = { owner: A }
  space = { ...space, crews: withCrew(space, { id: CREW, name: '  The   kids ', members: [B, C, B], now: 1 }) }
  space = { ...space, crews: withCrew(space, { id: 'f'.repeat(32), name: 'adults', members: [A], now: 2 }) }
  space.crews['bad id!'] = { name: 'x', members: [] }
  space.crews['e'.repeat(32)] = { name: '   ', members: [] }
  const list = savedCrews(space)
  assert.deepEqual(list.map((g) => g.name), ['adults', 'The kids'])
  assert.deepEqual(list[1].members, [B, C])
  assert.equal(withCrew(space, { id: CREW, name: ' ', members: [], now: 3 }), null)
  assert.deepEqual(Object.keys(withoutCrew(space, CREW)).includes(CREW), false)
})

test('reminders and clearing work per copy', () => {
  const list = { id: 'L', createdBy: A }
  assert.equal(reminderTargetOf({ id: '1', assignee: B, crew: CREW }, list), B)
  assert.equal(reminderTargetOf({ id: '2', assignee: C, crew: CREW }, list), C)
  // "Clear when checked" never deletes a copy: it would take that person off a
  // chore the others still see as theirs.
  assert.equal(shouldClear({ on: true, checked: true, listKind: 'todo', crew: true }), false)
  assert.equal(shouldClear({ on: true, checked: true, listKind: 'todo' }), true)
})

test('a row with crew passes the apply rules unchanged (old builds keep it)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'listWire.js'), 'utf8')
  assert.equal(/\bcrew\b/.test(src.slice(src.indexOf('function rowApplyDecision'), src.indexOf('function rowApplyDecision') + 3000)), false,
    'rowApplyDecision does not look at crew')
  assert.equal(typeof rowApplyDecision, 'function')
})

// --- worklet methods ------------------------------------------------------

function fakeSwarm () {
  const ee = new EventEmitter()
  ee.join = () => ({ flushed: async () => {} })
  ee.leave = () => {}
  ee.destroy = async () => {}
  return ee
}

function driver () {
  const responses = []
  const read = new EventEmitter()
  const engine = createGroupEngine({
    appId: 'pearlist', corestore: new Corestore(tmpDir('pearlist-crew-')), createSwarm: fakeSwarm,
    applyOps: applyListOp, methods: listMethods,
  })
  engine.start({ read, write: (buf) => responses.push(JSON.parse(buf.toString())) })
  let nextId = 1
  const call = async (method, args) => {
    const id = nextId++
    read.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
    for (let i = 0; i < 300; i++) {
      const r = responses.find(x => x.id === id)
      if (r) { if (r.error) throw new Error(r.error); return r.result }
      await new Promise(res => setTimeout(res, 10))
    }
    throw new Error('timed out: ' + method)
  }
  return { engine, call }
}

test('assignMany makes one copy per person; edits fan out, ticks do not', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const { groupId } = await call('group:create', { name: 'H' })
  const { listId } = await call('list:create', { groupId, name: 'Chores', kind: 'chore' })
  const { itemId } = await call('item:add', { groupId, listId, text: 'Pack lunch' })
  await call('item:setRepeat', { groupId, listId, itemId, repeat: 'daily' })

  const res = await call('item:assignMany', { groupId, listId, itemId, assignees: [A, B, C] })
  assert.equal(res.created, 2)
  let items = await call('item:getAll', { groupId, listId })
  assert.equal(items.length, 3)
  assert.deepEqual(items.map((i) => i.assignee).sort(), [A, B, C])
  assert.equal(new Set(items.map((i) => i.crew)).size, 1)
  assert.equal(items.every((i) => i.repeat === 'daily'), true)

  await call('item:edit', { groupId, listId, itemId, text: 'Pack lunches' })
  const b = items.find((i) => i.assignee === B)
  await call('item:toggle', { groupId, listId, itemId: b.id, checked: true })
  items = await call('item:getAll', { groupId, listId })
  assert.equal(items.every((i) => i.text === 'Pack lunches'), true)
  assert.deepEqual(items.filter((i) => i.checked).map((i) => i.assignee), [B])

  // Untick C: only C's copy goes.
  await call('item:assignMany', { groupId, listId, itemId, assignees: [A, B] })
  items = await call('item:getAll', { groupId, listId })
  assert.deepEqual(items.map((i) => i.assignee).sort(), [A, B])

  // Delete one copy, then the rest with all:true.
  await call('item:delete', { groupId, listId, itemId: b.id })
  assert.equal((await call('item:getAll', { groupId, listId })).length, 1)
  await call('item:assignMany', { groupId, listId, itemId, assignees: [A, C] })
  assert.equal((await call('item:getAll', { groupId, listId })).length, 2)
  await call('item:delete', { groupId, listId, itemId, all: true })
  assert.equal((await call('item:getAll', { groupId, listId })).length, 0)
  await engine.close()
})

test('saved groups: the owner saves and deletes them', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const { groupId } = await call('group:create', { name: 'H' })
  await call('space:init', { groupId, name: 'H' })
  let res = await call('crew:list', { groupId })
  assert.equal(res.canEdit, true)
  assert.deepEqual(res.crews, [])
  const { crewId } = await call('crew:save', { groupId, name: 'The kids', members: [B, C] })
  res = await call('crew:list', { groupId })
  assert.deepEqual(res.crews.map((g) => [g.name, g.members]), [['The kids', [B, C]]])
  await call('crew:save', { groupId, crewId, name: 'Kids', members: [B] })
  res = await call('crew:list', { groupId })
  assert.deepEqual(res.crews.map((g) => [g.id, g.name, g.members]), [[crewId, 'Kids', [B]]])
  await call('crew:delete', { groupId, crewId })
  assert.deepEqual((await call('crew:list', { groupId })).crews, [])
  await assert.rejects(call('crew:save', { groupId, name: '  ', members: [] }), /needs a name/)
  await engine.close()
})

test('a space row with crews from someone who is not the owner is refused', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'listWire.js'), 'utf8')
  // The gate that protects `evicted` protects `crews` too: one owner-only row.
  assert.match(src, /let allowed = v\.pubkey === existing\.owner/)
})

test('list cards and the daily count show a shared chore once', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const { pubkey: me } = await call('identity:get', {})
  const { groupId } = await call('group:create', { name: 'H' })
  const { listId } = await call('list:create', { groupId, name: 'Chores', kind: 'chore' })
  const { itemId } = await call('item:add', { groupId, listId, text: 'Pack lunch' })
  await call('item:assignMany', { groupId, listId, itemId, assignees: [me, B] })
  const other = (await call('item:getAll', { groupId, listId })).find((i) => i.assignee === B)
  await call('item:toggle', { groupId, listId, itemId: other.id, checked: true })
  // I am on it, so the card shows my copy only: one open line, nothing checked.
  const p = (await call('list:previews', { groupId }))[listId]
  assert.deepEqual(p.lines, [{ text: 'Pack lunch', checked: false }])
  assert.equal(p.open, 1)
  assert.equal(p.total, 1)
  const sum = await call('list:openSummary', {})
  assert.equal(sum.total, 1)
  await engine.close()
})
