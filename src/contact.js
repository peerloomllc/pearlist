// Is this phone in contact with anyone in a space, until when was it, and has what was
// added here reached another device? For the line under a list's title (awayText in
// syncStatus.js). A seeder counts as another device.
//
// Kept in the user data of this phone's own log in that space, so it is also known after
// a restart. It is overwritten there (localDb only ever adds), belongs to that log's
// writer key and goes with it when the space is left. Nothing of it is sent.

const b4a = require('b4a')

const TICK_MS = 3000
const GRACE_MS = 15000 // a short drop, or the first seconds after opening, says nothing
const SAVE_MS = 60000
const KEY = 'pearlist/contact'

const watched = new WeakMap() // bases -> { groupId -> state }

function coresOf (base) {
  const cores = [base.local, base.system && base.system.core, base.view && base.view.core]
  for (const w of base.activeWriters || []) if (w) cores.push(w.core)
  return cores.filter((c) => c && c.peers)
}

// Per space, unlike the swarm's connection count: a peer from another space opens none
// of this one's cores.
function hasContact (base) {
  return coresOf(base).some((c) => c.peers.length > 0)
}

// How much of this phone's own log another device holds. Goes back from the end, because
// a device that skipped ahead never fetched the old entries.
function sentLength (core, known) {
  for (let i = core.length - 1; i >= known; i--) {
    for (const p of core.peers) if (i < p.remoteContiguousLength || p.remoteBitfield.get(i)) return i + 1
  }
  return known
}

// Items and lists only. The other rows are also written without anyone changing something.
async function hasChangesAfter (core, from) {
  for (let i = from; i < core.length; i++) {
    const block = await core.get(i, { wait: false }).catch(() => null)
    const value = block && block.node && block.node.value
    if (!value) continue
    try {
      const { key } = JSON.parse(b4a.toString(value))
      if (typeof key === 'string' && /^(item|list):/.test(key)) return true
    } catch {}
  }
  return false
}

function watchContact (engine, { tickMs = TICK_MS, graceMs = GRACE_MS } = {}) {
  const states = new Map()
  watched.set(engine.bases, states)
  let lastTick = Date.now()
  let busy = false

  async function look (groupId, base, slept) {
    const local = base.local
    if (!local) return
    let s = states.get(groupId)
    if (!s || s.local !== local) { // new here, or this phone writes under a new key now
      const saved = await local.getUserData(KEY)
      s = { at: null, sent: null, ...(saved ? JSON.parse(b4a.toString(saved)) : null), local, connected: false, alone: 0, away: false, savedAt: 0 }
      states.set(groupId, s)
    }
    const was = s.connected
    const sentBefore = s.sent
    s.connected = hasContact(base)
    if (s.connected) {
      s.at = Date.now()
      s.sent = sentLength(local, s.sent || 0) || s.sent
      s.alone = 0
    } else s.alone = slept ? 0 : s.alone + tickMs
    const awayBefore = s.away
    s.away = !s.connected && s.alone >= graceMs
    if (s.at && (was !== s.connected || s.sent !== sentBefore || (s.connected && Date.now() - s.savedAt >= SAVE_MS))) {
      s.savedAt = Date.now()
      await local.setUserData(KEY, b4a.from(JSON.stringify({ at: s.at, sent: s.sent })))
    }
    if (s.away !== awayBefore) engine.emit('space:contact', { groupId })
  }

  async function tick () {
    if (busy) return
    busy = true
    // The app was asleep: what it knew about its connections is old, so count from now.
    const slept = Math.abs(Date.now() - lastTick) > tickMs * 3
    lastTick = Date.now()
    for (const groupId of states.keys()) if (!engine.bases.has(groupId)) states.delete(groupId)
    try { for (const [groupId, base] of engine.bases) await look(groupId, base, slept).catch(() => {}) } finally { busy = false }
  }
  const timer = setInterval(tick, tickMs)
  return () => clearInterval(timer)
}

// null while in contact, and during the first seconds without it.
async function awayFrom (ctx, groupId) {
  const s = watched.get(ctx.bases)?.get(groupId)
  const base = ctx.bases.get(groupId)
  if (!s || !s.away || !base || hasContact(base)) return null
  return { at: s.at, unsent: s.sent !== null && await hasChangesAfter(base.local, s.sent) }
}

module.exports = { watchContact, awayFrom }
