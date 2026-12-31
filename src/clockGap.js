// Does this phone's clock agree with the other phones'? Read from their entries, for
// phones where the system cannot say what time it is (iPhone and Android before 13).
//
// Two clocks differ when someone's entry is dated in the future, or when it is older than
// one of mine that its writer had already seen. That says nothing about which one is wrong.
//
// Only looks: which entries count is decided in rowDates.js and does not change here.

const b4a = require('b4a')
const { verifyValue } = require('@peerloom/core/records')

const APART_MS = 5 * 60 * 1000 // versions up to 1.1.25 ignore an entry this far ahead
const AGREE_MS = 2 * 60 * 1000
const RECENT_MS = 60 * 60 * 1000 // an older entry of mine may be from before the clock was set
const MAX_STEPS = 30

const gaps = new WeakMap() // base -> { pubkey -> ms, more than 0 when this phone is ahead }
const mine = new WeakMap() // base -> the date of my latest entry
const waiting = new WeakMap() // base -> { pubkey -> [value, node] }

const dateIn = (block) => {
  try { return JSON.parse(b4a.toString(block.node.value)).value.updatedAt || null } catch { return null }
}

// The date of my latest entry among the first `length` of my own log.
async function myDate (base, length) {
  for (let i = length - 1; i >= 0 && i >= length - MAX_STEPS; i--) {
    const at = dateIn(await base.local.get(i, { wait: false }))
    if (at) return at
  }
  return 0
}

// Follow back what the writer of `node` had seen until it reaches my own log.
async function seenOfMine (base, node) {
  const next = [...(node.heads || [])]
  for (let step = 0; next.length && step < MAX_STEPS; step++) {
    const { key, length } = next.shift()
    if (b4a.equals(key, base.local.key)) return myDate(base, length)
    const writer = base.activeWriters.get(key)
    const block = writer && await writer.core.get(length - 1, { wait: false })
    if (block && block.node && block.node.heads) next.push(...block.node.heads)
  }
  return 0
}

async function compare (base, v, node) {
  const now = Date.now()
  const known = gaps.get(base) || new Map()
  gaps.set(base, known)
  const gap = now - v.updatedAt
  if (Math.abs(gap) < AGREE_MS) { known.set(v.pubkey, 0); return }
  if (gap >= -APART_MS) {
    if (!mine.has(base)) mine.set(base, await myDate(base, base.local.length))
    const last = mine.get(base)
    if (v.updatedAt >= last - APART_MS || now < last || now - last > RECENT_MS) return
    if (v.updatedAt >= await seenOfMine(base, node) - APART_MS) return
  }
  if (verifyValue(v)) known.set(v.pubkey, gap)
}

// `base` is the space as the engine holds it. The one apply gets is another object.
// Only the latest entry of each person is looked at, so a long history costs nothing.
function lookAtClock (base, op, { node, selfKey }) {
  const v = op && op.type === 'put' && op.value
  if (!base || !v || typeof v.updatedAt !== 'number' || typeof v.pubkey !== 'string') return
  if (v.pubkey === selfKey) { mine.set(base, v.updatedAt); return }
  let latest = waiting.get(base)
  if (!latest) {
    waiting.set(base, latest = new Map())
    setTimeout(() => {
      waiting.delete(base)
      for (const [value, from] of latest.values()) compare(base, value, from).catch(() => {})
    }, 1000)
  }
  latest.set(v.pubkey, [v, node])
}

// [{ pubkey, ms }] for everyone who wrote something new since the app started. 0 when the
// clocks agree.
function clockGaps (base) {
  return [...(gaps.get(base) || [])].map(([pubkey, ms]) => ({ pubkey, ms }))
}

module.exports = { lookAtClock, clockGaps }
