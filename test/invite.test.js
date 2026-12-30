const test = require('node:test')
const assert = require('node:assert/strict')
const { findInvite } = require('../src/invite')
const { typedQty } = require('../src/typedQty')

const code = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const invite = (name = 'Family') => ({ groupId: 'a1'.repeat(11), groupKey: 'b2'.repeat(32), encryptionKey: 'c3'.repeat(32), bootstrap: 'd4'.repeat(32), name })
// Three names, so the code ends on each of the three base64 lengths.
const CODES = ['Family', 'Family1', 'Family 🍐', 'a}b'].map((n) => code(invite(n)))

test('every form of the link', () => {
  for (const c of CODES) {
    for (const s of [
      `https://peerloomllc.com/pearlist/join#${c}`, `https://peerloomllc.com/pearlist/join/#${c}`,
      `https://peerloomllc.com/pearlist/join?i=${c}`, `https://peerloomllc.com/pearlist/join/${c}`,
      `pear://pearlist/join#${c}`, `pear://pearlist/join?i=${c}`, `https://peerloomllc.com/pearlist/join%23${c}`, c, `  ${c}\n`,
    ]) assert.equal(findInvite(s), c, s.slice(0, 50))
  }
})

test('the whole message, as chat apps copy it', () => {
  for (const c of CODES) {
    const link = `https://peerloomllc.com/pearlist/join#${c}`
    const msg = `Join Family on PearList:\n\n${link}`
    for (const s of [
      msg, `${msg}\n\nSee you there!`, msg.replace(/\n/g, ' '),
      `[30/12/2026, 14:05:11] Alex: ${msg}\n[30/12/2026, 14:06:02] Sam: thanks!`, // WhatsApp, several messages
      `Alex, [30.12.2026 14:05]\n${msg}`, // Telegram
      `Alex wrote:\n> Join Family on PearList:\n>\n> <${link}>`, // mail
      `(${link}).`, `"${link}"`, `_${link}_`, `*${link}*`, `[PearList](${link})`, `${link}\u200b`,
      `Join http://example.com/#x on PearList: ${link} and https://example.com/after#eyJhbGciOiJIUzI1NiJ9`,
    ]) assert.equal(findInvite(s), c, s.slice(0, 60))
    // A box of one line may drop the line breaks, so the next word sticks to the link.
    for (const next of ['See you', 'Thanks', 'ok', 'x', '12']) assert.equal(findInvite(link + next), c, next)
  }
})

test('the first invite counts, a cut one is skipped', () => {
  const [a, b] = CODES
  assert.equal(findInvite(`${a} ${b}`), a)
  assert.equal(findInvite(`join#${a.slice(0, 60)} join#${b}`), b)
})

test('anything else is no invite', () => {
  for (const s of [
    '', null, undefined, 'hello', 'WIFI:T:WPA;S:Home;P:secret;;', 'https://example.com/#section', 'https://peerloomllc.com/pearlist/join#',
    `pear://pearlist-device?i=${code({ writerKey: 'x' })}`, code({ groupId: 'x' }), code([1]), CODES[0].slice(0, 80), 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc',
  ]) assert.equal(findInvite(s), '', String(s).slice(0, 50))
})

test('a quantity is read only with an x', () => {
  for (const [typed, text, qty] of [
    ['milk x2', 'milk', 2], ['2x milk', 'milk', 2], ['2 x milk', 'milk', 2], ['Milk X 12', 'Milk', 12], ['oat milk ×3', 'oat milk', 3],
    ['  2x  milk ', 'milk', 2], ['7 up x6', '7 up', 6],
  ]) assert.deepEqual(typedQty(typed), { text, qty }, typed)
  for (const typed of ['2 milk', '7 up', '3 in 1 oil', '500 g flour', '2% milk', '2x4 wood', '10 x 15 frame', 'frame 10 x 15', 'milk x0', 'milk x200', 'x2', '2x', 'xbox', 'milk']) {
    assert.deepEqual(typedQty(typed), { text: typed, qty: null }, typed)
  }
})
