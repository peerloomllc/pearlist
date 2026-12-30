// Linking a phone: the one with the account asks first, both show the same number, and
// Cancel on either side shares nothing. Two processes over a private test network.

const test = require('node:test')
const assert = require('node:assert/strict')
const createTestnet = require('@hyperswarm/testnet')
const { startPeer, waitFor } = require('./fixtures/peerProcess')
const { tmpDir, cleanupTmpDirs } = require('./helpers/tmpdir')

async function phones (t) {
  const testnet = await createTestnet(3)
  const out = []
  t.after(async () => {
    await Promise.all(out.map((p) => p.stop().catch(() => {})))
    await testnet.destroy().catch(() => {})
    cleanupTmpDirs()
  })
  for (const n of ['a', 'b']) {
    const p = startPeer(n, { LIST_DIR: tmpDir(), LIST_BOOTSTRAP: JSON.stringify(testnet.bootstrap) })
    out.push(p)
    await p.call('init', {})
  }
  return out
}

// B opens A's link. Resolves with A's question; `end` holds how linking ended.
async function scan (A, B, url) {
  const end = { result: null, error: null }
  B.call('device:consumePairLink', { url, phoneName: 'Pixel 9' }, 120000).then((r) => { end.result = r }, (e) => { end.error = e.message })
  let q = null
  await waitFor('A asks', async () => { q = (await A.call('device:pairingStatus')).confirm; return !!q })
  return { q, end }
}
const names = async (p) => (await p.call('spaces:list')).map((s) => s.name)

test('Cancel on either phone shares nothing, then a new link works with the same number on both', { timeout: 120000 }, async (t) => {
  const [A, B] = await phones(t)
  await A.call('group:create', { name: 'Home' })
  assert.deepEqual(await B.call('device:pairingStatus'), { confirm: null, number: null })
  const first = (await A.call('device:startPairing')).url

  // Cancel on the new phone. The link still works.
  const one = await scan(A, B, first)
  await B.call('device:cancelPairing')
  await waitFor('linking ends', async () => !!one.end.result)
  assert.deepEqual(one.end.result, { cancelled: true })
  await waitFor('the question goes away', async () => (await A.call('device:pairingStatus')).confirm === null)

  // Cancel on the phone with the account. The link is closed.
  const two = await scan(A, B, first)
  assert.deepEqual(await A.call('device:answerPairing', { id: two.q.id, yes: false }), { ok: true })
  await waitFor('linking fails', async () => !!two.end.error)
  assert.match(two.end.error, /did not link/)
  assert.deepEqual(await names(B), [])
  assert.ok((await A.call('device:list')).length < 2, 'no phone was added')
  const second = (await A.call('device:startPairing')).url
  assert.notEqual(second, first)

  // Link.
  const three = await scan(A, B, second)
  assert.equal(three.q.name, 'Pixel 9')
  assert.match(three.q.number, /^\d{6}$/)
  assert.equal((await B.call('device:pairingStatus')).number, three.q.number)
  assert.deepEqual(await names(B), [], 'nothing before the tap')
  await A.call('device:answerPairing', { id: three.q.id, yes: true })
  await waitFor('linked', async () => three.end.result?.ok === true)
  await waitFor('the space follows', async () => (await names(B)).includes('Home'))
  await waitFor('both listed', async () => (await A.call('device:list')).length === 2)
  assert.deepEqual(await B.call('device:pairingStatus'), { confirm: null, number: null })
})

test('a link from an older app is refused with what to do', { timeout: 60000 }, async (t) => {
  const [A, B] = await phones(t)
  const { url } = await A.call('device:startPairing')
  const old = url.replace('&v=2', '')
  assert.notEqual(old, url)
  await assert.rejects(B.call('device:consumePairLink', { url: old }), /Update the app on your other device first/)
  await assert.rejects(B.call('device:consumePairLink', { url: url.replace(/expires=\d+/, 'expires=1') }), /that link ran out/)
})
