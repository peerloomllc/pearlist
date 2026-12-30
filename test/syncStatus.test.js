// The rule behind the "why is this space empty" banner. The interesting part is
// not that it warns, it is everything it must STAY QUIET about: a working space
// with nobody else online is the normal case in a household, and warning there
// would put a permanent complaint on an app that is fine.

const test = require('node:test')
const assert = require('node:assert/strict')

const { syncTrouble, onlyOnThisPhone, awayText, clockNotice } = require('../src/syncStatus')

const status = (over = {}) => ({ writable: true, conns: 0, members: 0, lists: 0, ...over })

test('silent before the first status read', () => {
  assert.equal(syncTrouble(null), null)
  assert.equal(syncTrouble(undefined), null)
})

test('silent on a writable space, connected or not', () => {
  // The offline case is the one that matters: adding groceries while the other
  // phone is asleep is normal use, not a fault.
  assert.equal(syncTrouble(status({ writable: true, conns: 0 })), null)
  assert.equal(syncTrouble(status({ writable: true, conns: 3 })), null)
})

test('silent on a brand new empty space we founded', () => {
  // A founder is writable immediately, so an empty space of their own says nothing.
  assert.equal(syncTrouble(status({ writable: true, members: 0, lists: 0 })), null)
})

test('not writable and nothing has arrived: go get the other phone', () => {
  const t = syncTrouble(status({ writable: false, members: 0, lists: 0 }))
  assert.ok(t, 'expected a warning')
  assert.equal(t.title, 'Not connected yet')
  assert.match(t.body, /open pearlist on another member/i)
})

test('not writable but the space is arriving: wait for the approval', () => {
  assert.equal(syncTrouble(status({ writable: false, members: 2, lists: 0 })).title, 'Waiting to be let in')
  assert.equal(syncTrouble(status({ writable: false, members: 0, lists: 3 })).title, 'Waiting to be let in')
})

test('a swarm connection alone does NOT count as the space arriving', () => {
  // The bug this rule replaced: `conns` is swarm-wide, so a peer from a DIFFERENT
  // space made a stalled space claim an approval was in flight. Measured on the
  // TCL 2026-07-28 with a fabricated invite to a space nobody hosts.
  const t = syncTrouble(status({ writable: false, conns: 4, members: 0, lists: 0 }))
  assert.equal(t.title, 'Not connected yet')
})

test('the two cases are distinguishable, not the same warning twice', () => {
  const alone = syncTrouble(status({ writable: false, members: 0, lists: 0 }))
  const paired = syncTrouble(status({ writable: false, members: 2, lists: 1 }))
  assert.notEqual(alone.title, paired.title)
  assert.notEqual(alone.body, paired.body)
})

test('copy is plain language: no jargon leaks to the user', () => {
  // The whole point is that a household member can act on it. "writer",
  // "Autobase", "peer" and "swarm" are ours, not theirs.
  for (const s of [status({ writable: false, members: 0 }), status({ writable: false, members: 2 })]) {
    const t = syncTrouble(s)
    const text = t.title + ' ' + t.body
    assert.doesNotMatch(text, /writer|autobase|swarm|peer|pubkey|replicat/i, 'jargon in: ' + text)
  }
})

// --- the fourth state: the base never opened (2026-09-10) -------------------
// proposals/2026-09-10-repairing-a-space-1.0.9-broke.md. The three states above
// all describe a space that IS open and empty, and all three are fixed by waiting
// or by waking another phone. This one is fixed by neither.

test('an unavailable space gets its own copy, not the waiting copy', () => {
  const t = syncTrouble({ available: false, writable: false, members: 0, lists: 0 })
  assert.ok(t, 'it must say something: this is the one case waiting cannot fix')
  const waiting = syncTrouble(status({ writable: false, members: 0, lists: 0 }))
  assert.notEqual(t.title, waiting.title)
  assert.notEqual(t.body, waiting.body)
})

test('the free retry is offered FIRST, and the destructive rebuild only after it', () => {
  // A 15s mount timeout is not proof of damage. Offering a rebuild up front would
  // throw away a good local writer on a phone that was merely slow.
  assert.equal(syncTrouble({ available: false }).action.kind, 'retry')
  assert.equal(syncTrouble({ available: false }, true).action.kind, 'rebuild')
})

test('the rebuild copy says what it costs before the user taps it', () => {
  const t = syncTrouble({ available: false }, true)
  assert.match(t.body, /another phone/i, 'it needs one, and says so')
  assert.match(t.body, /will not come back/i, 'and names what is lost')
})

test('the rebuild copy tells them to OPEN PEARLIST on the other phone, first', () => {
  // Asked for by Tim 2026-09-10 on reading the first draft, which had the
  // instruction buried mid-paragraph. The rebuild copies the lists back from the
  // other phone, so a phone that is merely powered on and not running PearList
  // gives a failed rebuild - and the person has spent their one obvious remedy.
  const t = syncTrouble({ available: false }, true)
  assert.match(t.body, /open PearList/i, 'it names the app, not just the phone')
  assert.match(t.body, /leave it on screen|keep it open/i, 'and says to leave it there')
  // First sentence, not buried: the instruction has to land before the caveats.
  const first = t.body.split('.')[0] + '.'
  assert.match(first, /another phone/i, 'the very first sentence is the instruction')
  assert.doesNotMatch(first, /will not come back/i, 'and not the warning')
})

test('the retry copy does NOT frighten anyone: nothing is lost by trying', () => {
  const t = syncTrouble({ available: false })
  assert.match(t.body, /Nothing has been deleted/i)
  assert.doesNotMatch(t.body, /will not come back/i, 'that warning belongs to the rebuild, not the retry')
})

test('a status without `available` behaves exactly as it did before', () => {
  // Every existing caller and every older worklet reply omits the field.
  assert.equal(syncTrouble({ writable: true }), null)
  assert.equal(syncTrouble(status({ writable: false, members: 2, lists: 1 })).title, 'Waiting to be let in')
})

test('the new copy is plain language too', () => {
  for (const t of [syncTrouble({ available: false }), syncTrouble({ available: false }, true)]) {
    const text = t.title + ' ' + t.body + ' ' + t.action.label
    assert.doesNotMatch(text, /writer|autobase|swarm|peer|pubkey|replicat|namespace|core\b|mount/i, 'jargon in: ' + text)
  }
})

test('"only on this phone": one member, three lists and no seeder', () => {
  const alone = { members: [{}], lists: [{}, {}, {}], seeders: [] }
  assert.equal(onlyOnThisPhone(alone), true)
  for (const other of [{ members: [] }, { members: [{}, {}] }, { lists: [{}, {}] }, { seeders: [{}] }, { seeders: null }]) {
    assert.equal(onlyOnThisPhone({ ...alone, ...other }), false, JSON.stringify(other))
  }
})

test('the quiet line: only without contact, only in a space with others', () => {
  const now = 1e12
  const two = [{}, {}]
  const away = (over) => status({ away: { at: now - 2 * 3600e3, unsent: false, ...over } })
  assert.equal(awayText(away(), two, now), 'Not connected. Last update 2 hours ago')
  assert.equal(awayText(away({ unsent: true }), two, now), 'Not connected. Last update 2 hours ago.\nYour latest changes are not sent yet.')
  assert.equal(awayText(away({ at: null }), two, now), 'Not connected')
  assert.equal(awayText(status({ away: null }), two, now), null, 'connected')
  assert.equal(awayText(away(), [{}], now), null, 'a space only you are in')
  assert.equal(awayText({ ...away(), writable: false }, two, now), null, 'syncTrouble speaks then')
  assert.equal(awayText(null, two, now), null)
})

test('the quiet line says how long ago in one unit', () => {
  const now = 1e12
  const ago = (ms) => awayText(status({ away: { at: now - ms, unsent: false } }), [{}, {}], now).replace('Not connected. Last update ', '')
  assert.deepEqual([-5000, 59e3, 60e3, 59 * 60e3, 3600e3, 23.9 * 3600e3, 86400e3, 3 * 86400e3].map(ago),
    ['just now', 'just now', '1 minute ago', '59 minutes ago', '1 hour ago', '23 hours ago', '1 day ago', '3 days ago'])
})

const MIN = 60 * 1000
const people = [{ pubkey: 'me', displayName: 'Me' }, { pubkey: 'anna', displayName: 'Anna', keys: ['anna', 'annas-tablet'] }, { pubkey: 'ben', displayName: 'Ben' }]

test('a wrong clock is said once, and again only after it was right in between', () => {
  const look = (offset, told) => clockNotice({ offset, gaps: [], members: people, told })
  const first = look(20 * MIN - 800, {})
  assert.equal(first.notice.title, "This phone's clock looks wrong")
  assert.equal(first.notice.text, "It is 20 minutes ahead. Changes you make here may not reach the others. Turn on automatic date and time in your phone's settings.")
  assert.equal(look(20 * MIN, first.told).notice, null, 'not at every start')
  assert.equal(look(119 * 1000, {}).notice, null, 'two minutes are fine')
  const right = look(0, first.told)
  assert.equal(right.notice, null)
  assert.match(look(-3 * 60 * MIN, right.told).notice.text, /^It is 3 hours behind\. Changes you make here may not reach the others\./)
})

test('where the phone cannot ask for the time, it says that two clocks differ and names nobody as wrong', () => {
  const look = (gaps, told) => clockNotice({ offset: null, gaps, members: people, told })
  const first = look([{ pubkey: 'annas-tablet', ms: -20 * MIN }, { pubkey: 'ben', ms: -20 * MIN }], {})
  assert.equal(first.notice.text, "This phone's clock and Anna's are 20 minutes apart. Check the time on both phones.")
  assert.equal(look([{ pubkey: 'annas-tablet', ms: -20 * MIN }, { pubkey: 'ben', ms: -20 * MIN }], first.told).notice, null, 'one pop-up, not one for each person')
  assert.equal(look([], first.told).notice, null)
  const right = look([{ pubkey: 'annas-tablet', ms: 0 }, { pubkey: 'ben', ms: 0 }], first.told)
  assert.deepEqual(right, { notice: null, told: {} })
  assert.ok(look([{ pubkey: 'ben', ms: 9 * MIN }], right.told).notice)
  assert.equal(look([{ pubkey: 'someone-gone', ms: 9 * MIN }], {}).notice, null)
})
