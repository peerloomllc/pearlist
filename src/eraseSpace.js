// Removes a space this phone has left from its storage: the lists, and the space's
// keys in the phone's own list of spaces (localDb). Closing the space (destroyGroup)
// only stops it, everything stays on disk. DECISIONS.md 2026-12-29.
//
// Nothing in here is PearList's own, so @peerloom/core can take it over.

const b4a = require('b4a')
const crypto = require('hypercore-crypto')

const PREFIX = 'erase:'
const NOTES = { gt: PREFIX, lt: PREFIX + '~' }
const hex = (b) => b4a.toString(b, 'hex')

// Note what has to go, before the space's own row (which has the keys) is dropped. The
// note stays until all of it is gone, so finishErasing can carry on after a restart.
async function noteErase (ctx, groupId) {
  const row = (await ctx.localDb.get('groups:joined:' + groupId))?.value
  if (row?.bootstrap) await ctx.localDb.put(PREFIX + groupId, { groupId, bootstrap: row.bootstrap })
}

const joinedRow = async (ctx, groupId) => (await ctx.localDb.get('groups:joined:' + groupId))?.value

// The cores of one space. Autobase sets 'referrer' (the space's key) on every core with
// signed content: the writers', the system core and the views, also the ones it no longer
// uses. What it is still working on sits in cores without that mark. Those are signed
// by one of the same writers, or, from before the space had any, named after its key.
// Left behind, they stop the space from opening when it is joined again.
async function coresOf (ctx, bootstrap) {
  const cores = []
  for await (const { discoveryKey } of ctx.store.storage.createCoreStream()) {
    const core = ctx.store.get({ discoveryKey, active: false })
    await core.ready()
    const referrer = await core.getUserData('referrer')
    cores.push({ discoveryKey, manifest: core.manifest, referrer: referrer && hex(referrer) })
    await core.close()
  }
  const signers = (c) => (c.manifest?.signers || []).map((s) => hex(s.publicKey))
  const writers = new Set(cores.filter((c) => c.referrer === bootstrap).flatMap(signers))
  const unsigned = new Set(['_system', '_encryption', 'view']
    .map((name) => hex(crypto.hash([b4a.from(bootstrap, 'hex'), b4a.from(name)]))))
  return cores.filter((c) => c.referrer
    ? c.referrer === bootstrap
    : signers(c).some((k) => writers.has(k)) || (c.manifest?.prologue && unsigned.has(hex(c.manifest.prologue.hash))))
}

// Resolves to false when something is left to do at the next start.
async function removeCores (ctx, groupId, bootstrap) {
  // The marked ones last: they are what the others are recognised by after a restart.
  const cores = (await coresOf(ctx, bootstrap)).sort((a, b) => !!a.referrer - !!b.referrer)
  for (const { discoveryKey } of cores) {
    if (ctx.bases.has(groupId) || await joinedRow(ctx, groupId)) return true // joined again
    const core = ctx.store.get({ discoveryKey, active: false })
    try {
      await core.ready()
      await core.purge()
    } catch {
      await core.close().catch(() => {})
      return false
    }
  }
  return true
}

// localDb only ever adds, so a dropped row can still be read in its history. Write every
// current row again and return where the new ones start: nothing before that is needed.
// Under the lock, so a write at the same moment waits and is not undone.
async function rewriteLocalDb (localDb) {
  const batch = localDb.batch()
  await batch.lock()
  const start = localDb.core.length
  const rows = []
  for await (const row of localDb.createReadStream()) rows.push(row)
  for (const { key, value } of rows) await batch.put(key, value)
  await batch.flush()
  return start
}

// One at a time: two spaces left together would rewrite localDb over each other.
let running = Promise.resolve()

// Finish what noteErase started, for every space that is closed by now. `wait` lets a
// read of localDb that began before the rewrite end first, it would hang on a removed
// block.
function finishErasing (ctx, { wait = 30000 } = {}) {
  running = running.catch(() => {}).then(async () => {
    const done = []
    let any = false
    for await (const { value } of ctx.localDb.createReadStream(NOTES)) {
      const joined = !!await joinedRow(ctx, value.groupId)
      if (!joined && ctx.bases.has(value.groupId)) continue // still open: it gets its own turn
      any = true
      if (joined || await removeCores(ctx, value.groupId, value.bootstrap)) done.push(value.groupId)
    }
    if (!any) return
    const start = await rewriteLocalDb(ctx.localDb)
    if (wait) await new Promise((resolve) => { const t = setTimeout(resolve, wait); t.unref?.() })
    await ctx.localDb.core.clear(1, start) // block 0 is the header
    for (const groupId of done) await ctx.localDb.del(PREFIX + groupId)
    await ctx.store.storage.compact() // until then the removed data is still in the files
  })
  return running
}

module.exports = { noteErase, finishErasing }
