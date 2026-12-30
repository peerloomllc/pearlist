// Phones whose clocks are wrong. Every phone comes to the same list, and whoever
// changes something they have seen wins over what they saw (src/rowDates.js).

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { fork } = require('node:child_process')
const b4a = require('b4a')
const createTestnet = require('@hyperswarm/testnet')
const { generateKeypair } = require('@peerloom/core/identity')
const { signValue } = require('@peerloom/core/records')
const { rowApplyDecision, itemKey } = require('../src/listWire')
const { SORT_MAX, datesOver } = require('../src/rowDates')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')

after(cleanupTmpDirs)

const MINUTE = 60 * 1000
const KP = generateKeypair()
const KEY = itemKey('L', 'I')
const NOW = 1_790_000_000_000
const row = (text, dates) => signValue({ id: 'I', listId: 'L', pubkey: b4a.toString(KP.publicKey, 'hex'), text, ...dates }, KP.secretKey)
const replaces = (a, b) => rowApplyDecision(KEY, a, b) === 'accept'

test('a change counts as later than what it was written over, whatever the clocks say', () => {
  for (const ahead of [-24 * 60 * MINUTE, -20 * MINUTE, 0, 3 * MINUTE, 20 * MINUTE, 24 * 60 * MINUTE, 500 * 365 * 24 * 60 * MINUTE]) {
    const first = row('first', { updatedAt: NOW + ahead })
    const second = row('second', datesOver(first, NOW))
    assert.equal(replaces(second, first), true, 'the change wins, ' + ahead)
    if (ahead < SORT_MAX - NOW) assert.equal(replaces(first, second), false, 'and stays, ' + ahead)
    const third = row('third', datesOver(second, NOW + ahead))
    assert.equal(replaces(third, second), true, 'and so does the next one, ' + ahead)
  }
})

test('the same rows give the same answer in every order', () => {
  const a = row('a', { updatedAt: NOW + 20 * MINUTE })
  const b = row('b', datesOver(a, NOW))
  const c = row('c', datesOver(b, NOW - 20 * MINUTE))
  const other = row('other', { updatedAt: NOW })
  const orders = (list) => list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.toSpliced(i, 1)).map((rest) => [x, ...rest]))
  for (const order of orders([a, b, c, other])) {
    assert.equal(order.reduce((kept, r) => (replaces(r, kept) ? r : kept), null).text, 'c')
  }
})

test('versions up to 1.1.25 take a change over a row up to 4 minutes ahead', () => {
  const first = { updatedAt: NOW + 3 * MINUTE }
  assert.deepEqual(datesOver(first, NOW), { updatedAt: first.updatedAt + 1, after: first.updatedAt })
  assert.deepEqual(datesOver({ updatedAt: NOW + 20 * MINUTE }, NOW), { updatedAt: NOW, after: NOW + 20 * MINUTE })
  assert.deepEqual(datesOver({}, NOW), { updatedAt: NOW })
})

async function until (label, fn) {
  const end = Date.now() + 30_000
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('timed out: ' + label)
}

async function startPhone (t, net, shift) {
  const child = fork(path.join(__dirname, 'helpers/phone.js'), [], {
    env: { ...process.env, PHONE_DIR: tmpDir('clock-'), PHONE_NET: JSON.stringify(net.bootstrap), PHONE_SHIFT: String(shift) },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  t.after(() => child.kill('SIGKILL'))
  const waiting = new Map()
  child.on('message', (m) => {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) m.error ? w.reject(new Error(m.error)) : w.resolve(m.result)
  })
  let id = 0
  const call = (method, args = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject })
    child.send({ id, method, args })
  })
  await call('init')
  return { call }
}

for (const [label, shiftA, shiftB] of [
  ['the phone that joins runs 20 minutes ahead', 0, 20 * MINUTE],
  ['the phone that made the space runs 20 minutes ahead', 20 * MINUTE, 0],
  ['one runs a day ahead, the other 20 minutes behind', 24 * 60 * MINUTE, -20 * MINUTE],
]) {
  test(label + ': both can change the list and see the same', async (t) => {
    const net = await createTestnet(3)
    t.after(() => net.destroy())
    const [a, b] = await Promise.all([startPhone(t, net, shiftA), startPhone(t, net, shiftB)])
    const { groupId } = await a.call('group:create', { name: 'Home' })
    await a.call('space:init', { groupId, name: 'Home' })
    const { listId } = await a.call('list:create', { groupId, name: 'Chores' })
    const { itemId } = await a.call('item:add', { groupId, listId, text: 'Dishes' })
    const { inviteKey } = (await a.call('spaces:list')).find((s) => s.groupId === groupId)
    await b.call('group:join', { inviteKey })
    await until('the second phone can write', () => b.call('writable', { groupId }))
    const item = async (phone) => (await phone.call('item:getAll', { groupId, listId })).find((i) => i.id === itemId)
    const both = (what, check) => until(what, async () => check(await item(a)) && check(await item(b)))

    await until('the item arrives', () => item(b))
    await b.call('item:toggle', { groupId, listId, itemId, checked: true })
    await both('ticked on the second phone', (i) => i.checked === true)
    await a.call('item:toggle', { groupId, listId, itemId, checked: false })
    await both('unticked on the first', (i) => i.checked === false)
    await b.call('item:edit', { groupId, listId, itemId, text: 'Dishes and pans' })
    await both('a new text from the second', (i) => i.text === 'Dishes and pans')
    await a.call('item:edit', { groupId, listId, itemId, text: 'Dishes' })
    await both('and back by the first', (i) => i.text === 'Dishes')
    await a.call('space:rename', { groupId, name: 'House' })
    await until('the new name', async () => (await b.call('spaces:list')).some((s) => s.name === 'House'))
    await b.call('item:delete', { groupId, listId, itemId })
    await until('gone on both', async () => { const [x, y] = [await item(a), await item(b)]; return (!x || x.deleted) && (!y || y.deleted) })
  })
}
