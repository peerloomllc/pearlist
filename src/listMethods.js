// PearList IPC method table. Each handler is (args, ctx) where ctx is the
// engine's method context: { identity, append, bases, emit, ... }. Handlers
// sign their writes with the device identity and append { type:'put', ... } ops;
// the engine's applyOps (applyListOp) does the merge. Reads pull from the
// linearized Hyperbee view.

const { signValue } = require('@peerloom/core/records')
const { newEntityId } = require('@peerloom/core/ids')
const { defaultEncodeInvite } = require('@peerloom/core/engine')
const b4a = require('b4a')
const sodium = require('sodium-universal')

const { sameIdentityAsOwner, myDeviceKeys, listKey, itemKey, memberKey, LIST_RANGE, MEMBER_RANGE, itemRange, normalizeKind, normalizeNotifyMode, isMemberVisible, REVOKE_CAP, REVOKE_SELF_CAP, PROMOTE_CAP, allMembersSupportRevoke, allMembersSupportSelfRevoke, allMembersSupportPromote, isDigestCountable, sortDigestLists, digestText, isReminderPending, reminderTimes, MAX_SCHEDULED_REMINDERS, normalizeRepeat, effectiveChecked, nextDueAt, reminderTargetOf } = require('./listWire')
const { datesOver } = require('./rowDates')
const { scheduleOf, repeatRefinement } = require('./repeatTime')
const { classifyAisle, normalizeAisle, sanitizeCustomAisle } = require('./aisles')
const { planNoteSave, sortNoteRows } = require('./noteText')
const { normalizeColor, isPinned, normalizeLabels } = require('./listStyle')
const { shownText, shownItem, shownList, memberName } = require('./shownText')
const { buildBackup, parseBackup, backupFilename } = require('./spaceBackup')
const relay = require('./relay')
const { collapseMembers, sameIdentityKeys, identityRootOf, evictionTargets, setTrace: setMemberIdentityTrace } = require('./memberIdentity')
const { noteErase, finishErasing } = require('./eraseSpace')
const { getDeviceLink, currentDeviceLink, setPhoneName, DEVICE_LINK_ENABLED, parsePairLink, buildPairLink, provisionMnemonic, attestSelf, setProfileMirror, putProfileRecord, setSpaceMirror, putSpaceRecord, delSpaceRecord, _trace: _dlTrace } = require('./deviceLink')
const { decideProfileMirror, shouldFetchAvatar } = require('./profileSync')
const { photoMethods, prefetchRows, notePhotos } = require('./photos')
const seeders = require('./seeders')
const { awayFrom } = require('./contact')
const { clockGaps } = require('./clockGap')
const { crewOf, crewMates, planCrew, copyFor, collapseCrews, savedCrews, withCrew, withoutCrew } = require('./crews')

// Offline keyword aisle classifier for the worklet-side ai:categorize methods.
// `classifyItem` is the single seam a smarter classifier would swap into; the RN
// shell can also compute a category out-of-band (its Learned Aisles overrides)
// and persist it via ai:setCategory below, so both paths write the same signed,
// synced `category` field.
async function classifyItem (_ctx, text) {
  return classifyAisle(text)
}

// Grace before the owner tears down a just-deleted space, so the `space`
// tombstone can replicate to connected members first.
const SPACE_DELETE_GRACE_MS = 5000
// This phone is out of a space: forget it now, close it after the grace and remove its
// data and keys from the phone (src/eraseSpace.js).
async function dropSpace (ctx, groupId, { grace = SPACE_DELETE_GRACE_MS } = {}) {
  await noteErase(ctx, groupId).catch(() => {})
  await ctx.localDb.del('groups:joined:' + groupId).catch(() => {})
  if (!grace) await ctx.destroyGroup(groupId).catch(() => {})
  const t = setTimeout(async () => {
    try {
      if (await ctx.localDb.get('groups:joined:' + groupId)) return // joined again meanwhile
      await ctx.destroyGroup(groupId)
      await finishErasing(ctx)
    } catch {} // the next start carries on
  }, grace)
  t.unref?.()
}
// How long space:repair gives a mount before reporting that it did not open. Longer
// than core's own 15s mount budget, because the user asked for this one and is
// watching it, and shorter than forever, because a mount waiting on a block nobody
// can serve is the exact failure being repaired.
const SPACE_REPAIR_TIMEOUT_MS = 30_000

// --- avatars: stored in the content blob store, not inline in member rows -----
// A member row carries a tiny { avatarBlob:{key,id}, avatarHash, avatarType }
// reference instead of a multi-MB data URL, so the append-only log stays small
// and avatars are not re-appended on every name change. Resolved back to a data
// URL for the UI, cached by content hash so a poll does not refetch. Legacy rows
// with an inline `avatar` data URL are still honored.
const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const avatarCache = new Map()   // contentHash -> data URL
const avatarPending = new Set()  // contentHash currently being fetched

function blobHash (buf) { const out = b4a.alloc(32); sodium.crypto_generichash(out, buf); return b4a.toString(out, 'hex') }
function parseDataUrl (s) {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(s))
  if (!m) return null
  return { mime: m[1] || 'application/octet-stream', base64: !!m[2], data: m[3] }
}
async function resolveAvatarAwait (ctx, row) {
  if (row?.avatar) return row.avatar // legacy inline data URL
  if (row?.avatarBlob && row?.avatarHash) {
    if (avatarCache.has(row.avatarHash)) return avatarCache.get(row.avatarHash)
    const bytes = await ctx.blobs.get(row.avatarBlob)
    if (!bytes) return null
    const url = `data:${row.avatarType || 'image/png'};base64,${b4a.toString(bytes, 'base64')}`
    avatarCache.set(row.avatarHash, url)
    return url
  }
  return null
}
// Non-blocking: returns the cached data URL or null, kicking off a background
// fetch so a remote avatar "pops in" on the next poll instead of stalling this one.
function resolveAvatarCached (ctx, row) {
  if (row?.avatar) return row.avatar
  if (row?.avatarBlob && row?.avatarHash) {
    if (avatarCache.has(row.avatarHash)) return avatarCache.get(row.avatarHash)
    if (!avatarPending.has(row.avatarHash)) {
      avatarPending.add(row.avatarHash)
      resolveAvatarAwait(ctx, row).catch(() => {}).finally(() => avatarPending.delete(row.avatarHash))
    }
    return null
  }
  return null
}

function pubkeyHex (ctx) { return b4a.toString(ctx.identity.publicKey, 'hex') }

// Sanitize a user-entered product link to a safe http(s) URL (or '' to clear).
// A bare domain like "kroger.com/p/123" is upgraded to https://. Anything that
// is not a plausible web link (javascript:, data:, etc.) is dropped.
function cleanUrl (u) {
  if (typeof u !== 'string') return ''
  const s = u.trim()
  if (!s) return ''
  if (/^https?:\/\/\S+$/i.test(s)) return s.slice(0, 2000)
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s)) return ('https://' + s).slice(0, 2000)
  return ''
}

// The founder is the Autobase bootstrap writer: their own local writer core IS
// the base key. A joiner mounts with the founder's bootstrap, so their local key
// always differs. Used only to migrate legacy spaces (no signed `space` record);
// new spaces claim ownership explicitly at creation via space:init.
function isFounder (base) {
  try { return !!base.local && b4a.equals(base.local.key, base.key) } catch { return false }
}

// --- item suggestions (device-local, private) --------------------------------
// A small recents tally of item texts this device has added, used to suggest
// re-adds (groceries repeat). Kept in localDb, NOT synced, and independent of
// item history retention - so purging old items never weakens suggestions.
const RECENTS_CAP = 200
function recentScore (x, now) {
  const ageDays = (now - (x.lastAt || 0)) / 86400000
  return (x.count || 1) * Math.pow(0.5, ageDays / 30) // frequency, 30-day recency half-life
}
const recentMatches = (norm, p) => norm.startsWith(p) || norm.split(/\s+/).some((w) => w.startsWith(p))
// Saved list templates, device-local (see the template:* methods below).
const TEMPLATES_KEY = 'listTemplates'
const TEMPLATES_CAP = 30       // templates kept, newest first
const TEMPLATE_ITEMS_CAP = 200 // entries snapshotted from one list

async function readTemplates (ctx) {
  const doc = (await ctx.localDb.get(TEMPLATES_KEY))?.value
  return Array.isArray(doc?.templates) ? doc.templates : []
}

async function writeTemplates (ctx, templates) {
  await ctx.localDb.put(TEMPLATES_KEY, { templates })
}

async function recordRecent (ctx, text) {
  const t = String(text || '').trim(); if (!t) return
  const norm = t.toLowerCase()
  const doc = (await ctx.localDb.get('itemRecents'))?.value || { items: [] }
  const items = doc.items
  const now = Date.now()
  const ex = items.find((x) => x.norm === norm)
  if (ex) { ex.count = (ex.count || 1) + 1; ex.lastAt = now; ex.text = t }
  else items.push({ norm, text: t, count: 1, lastAt: now })
  items.sort((a, b) => recentScore(b, now) - recentScore(a, now))
  if (items.length > RECENTS_CAP) items.length = RECENTS_CAP
  await ctx.localDb.put('itemRecents', { items })
}

// Publish this device's profile as its member:{pubkey} roster row to every group
// it can write to, so peers can resolve assignee pubkeys to a name + avatar.
// This device's attestation proof, hex, or null if it has no mnemonic to derive
// one from (i.e. device-link is off, or on but never linked).
//
// NOT memoised here. `attestSelf` caches against the mnemonic that produced the
// proof, which is the only cache that stays correct across a pairing - see the
// comment there. A second memo at this level would reintroduce exactly the bug
// that comment describes, because this module cannot see the mnemonic change.
async function deviceIdentityProof (ctx) {
  try {
    const hex = await attestSelf(pubkeyHex(ctx))
    _dlTrace('dl:attest', { got: !!hex })
    return hex || null
  } catch {
    // Never fatal. A member row without a proof is the pre-existing behaviour,
    // and publishing the row matters far more than proving who owns it.
    return null
  }
}


// Republish our member row for ONE space when the proof on it is not the one this
// device would publish today - either because there is none, or because it is the
// WRONG one.
//
// WHY THIS HANGS OFF member:getAll RATHER THAN BOOT. publishMember does not run
// on launch for a row that already exists - only on a profile change or a first
// join - so a device that was already a member before this feature existed would
// never publish a proof, and the collapse would never happen for anyone already
// in a space. Which is everyone.
//
// WHY THE ONCE-PER-SESSION GUARD, which is the whole point of this function's
// shape. The first version re-checked the stored row each time and republished if
// it still lacked a proof. An append is not visible in `base.view` until apply
// catches up, and member:getAll runs on a refresh interval - so it republished
// every ~2.5s, forever. Measured on hardware 2026-07-29 before it was caught:
// eight appends in twenty seconds and still going. A self-healing check that
// re-fires on stale state is a write-amplification bug, not a fix.
//
// Trying once per session is sufficient: if the append lands, later sessions see
// the proof and skip. If it does not, the next launch tries again.
//
// WHY THE GUARD IS KEYED ON THE PROOF WE OBSERVED, not on the space alone. The
// first version skipped whenever ANY proof was present, which made a WRONG proof
// permanent: a phone that paired mid-session had already published one under its
// previous identity, so "a proof exists" read as "done" forever and the members
// list showed one person as two. Not even a restart cleared it. Keying on the
// observed proof gives exactly one attempt per distinct state - so a proof that
// changes underneath us (pairing, or our own correction landing) is re-checked
// once and then settles, while the every-2.5s amplification stays fixed.
const _proofBackfilled = new Set()
function backfillIdentityProof (ctx, groupId, publishedProof) {
  // Set synchronously, before any await: member:getAll runs on a refresh
  // interval and two overlapping passes must not both decide to publish.
  const seen = groupId + ':' + (publishedProof || '')
  if (_proofBackfilled.has(seen)) return
  _proofBackfilled.add(seen)
  deviceIdentityProof(ctx).then(async (proof) => {
    if (!proof) return
    if (publishedProof) {
      // Compare IDENTITY ROOTS, not proof bytes. Two proofs for the same person
      // need not be byte-identical, and it is the root that decides whether the
      // collapse will treat this row as us.
      const [mineRoot, publishedRoot] = await Promise.all([
        identityRootOf(proof), identityRootOf(publishedProof),
      ])
      if (mineRoot && publishedRoot && mineRoot === publishedRoot) return
    }
    return publishMember(ctx, groupId)
  }).catch(() => {})
}

// SEED the personal profile from this device's local one.
//
// Without this the feature only works for people who rename AFTER it ships:
// `profile:set` is the only thing that writes the record, so a person already
// linked, already named, who never renames again, has no personal profile at all
// and nothing to sync. That is the "already-linked pair needs a one-time
// migration" line in the proposal's Compat section, and today's test devices are
// exactly that case.
//
// SAME SHAPE AS backfillIdentityProof, for the same reason. Once per session,
// keyed on the state we observed, so it cannot re-fire on stale state - that is
// what made dcdb22b append eight member rows in twenty seconds. Keying on
// updatedAt rather than on "a record exists" means a rename that happens while
// offline still gets one attempt when the base comes back.
//
// Convergence between two devices that BOTH seed is last-write-wins on updatedAt,
// decided independently on each device by decideProfileMirror, so the newer name
// wins whichever order the two ops linearize in.
const _personalProfileSeeded = new Set()
// MARKED ON SUCCESS, NOT ON ATTEMPT, and that distinction is the whole function.
//
// The first version marked the guard before trying, copying backfillIdentityProof.
// It is the wrong shape here: putProfileRecord returns false whenever device-link
// has not been constructed yet, and that is the NORMAL state at boot - member:getAll
// runs on the first roster refresh, device-link starts later. So the single
// per-session attempt was spent on a guaranteed no-op and the profile was never
// published at all.
//
// Caught on hardware 2026-07-31 with two linked signed devices holding two
// different names indefinitely, neither converging. Silent, of course: the failed
// attempt returned false and nothing said so. Hence the trace below.
//
// Retrying costs a localDb read and two boolean checks - putProfileRecord bails
// before touching anything when linking is off or not started - so there is no
// append to amplify. `_seedInFlight` keeps two overlapping refreshes from both
// publishing, which is the concurrency the old comment was really guarding.
let _seedInFlight = false
function seedPersonalProfile (ctx) {
  if (_seedInFlight) return
  _seedInFlight = true
  ;(async () => {
    try {
      const prof = (await ctx.localDb.get('profile'))?.value
      if (!prof || typeof prof.displayName !== 'string' || !prof.displayName) return
      const guard = 'profile:' + (prof.updatedAt || 0)
      if (_personalProfileSeeded.has(guard)) return
      if (await putProfileRecord(ctx, prof)) {
        _personalProfileSeeded.add(guard)
        _dlTrace('dl:profileSeeded', { at: prof.updatedAt || 0 })
      }
    } finally { _seedInFlight = false }
  })().catch(() => { _seedInFlight = false })
}

// A rename on one of this person's phones, arriving on the others.
//
// This is the half of proposals/2026-07-29-profile-belongs-to-the-person.md that
// the pairing-time copy below could never do: that one runs ONCE, at pairing, so
// renaming afterwards left the other phone publishing the old name and the
// household seeing whichever phone was touched last.
//
// Registered rather than imported, because listMethods already requires
// deviceLink and the dependency cannot run both ways. src/profileSync.js holds the
// decision, including the two guards that keep this from becoming the third write
// amplification bug in this file: equal timestamps are stale (the author applies
// its own op too), and a record that changes nothing visible is dropped.
// The collapse traces through the same channel as the pairing marks, so one
// pulled log shows the pairing, the profile sync, and what the members list made
// of both. See src/memberIdentity.js for why this exists.
setMemberIdentityTrace((name, extra) => _dlTrace(name, extra))

setProfileMirror(async (ctx, incoming) => {
  const current = (await ctx.localDb.get('profile'))?.value || null
  const { accept, reason } = decideProfileMirror({ incoming, current })
  if (!accept) { _dlTrace('dl:profileMirrorSkipped', { reason }); return }

  // Preserve the legacy inline avatar if the incoming record has no blob
  // reference: an old local profile carrying `avatar` as a data URL would
  // otherwise lose its picture to a name-only sync.
  const next = { ...incoming }
  if (!next.avatarBlob && current && current.avatar && !incoming.avatarHash) next.avatar = current.avatar

  // localDb is not a base, so writing it here is safe and is what device-link's own
  // apply does. Everything below is DEFERRED, and that distinction is the whole
  // point of the next comment.
  await ctx.localDb.put('profile', next)
  _dlTrace('dl:profileMirrored', { name: !!next.displayName, avatar: !!next.avatarBlob })

  // NOT INLINE. This handler runs inside the PERSONAL base's apply, and both of
  // these reach outside it:
  //
  //   publishMember   appends to the SPACE bases. Appending to one base from
  //                   inside another's apply asserts deep in Hyperbee -
  //                   "Invalid checkout N for batch, length is 0" - which is a
  //                   TIMING-DEPENDENT failure caught on the TCL 2026-07-30 and
  //                   still an open item. deviceLink.js:295 documents it, and
  //                   scheduleGroupWriterGrant exists for exactly this reason.
  //   the blob fetch  waits up to 8s for bytes to replicate, which would stall the
  //                   personal base's apply loop for that long.
  //
  // The first version of this did both inline. It was behind the off flag so it
  // reached nobody, but it re-created a known assert in code that had already
  // merged - found by reading the neighbouring comment, not by a test, because a
  // swallowed assert here looks exactly like "the publish silently did not happen".
  schedulePublishMember(ctx)
  if (shouldFetchAvatar(next, current)) scheduleAvatarFetch(ctx, next)
  try { ctx.emit('profile:changed', { displayName: next.displayName }) } catch {}
})

// A SPACE ARRIVING FROM ANOTHER OF THIS PERSON'S PHONES.
//
// `value` is the record for a join, or null for a DELETE - which is how leaving
// travels, because leaving is per person (see delSpaceRecord). Both are DEFERRED for
// exactly the reason the profile handler spells out above: this runs inside the
// PERSONAL base's apply, and joining or destroying a space reaches a DIFFERENT base.
// Doing that inline is the "Invalid checkout N for batch" assert, which is timing
// dependent and therefore the kind of thing that passes in a test and fails on a
// phone. Nothing here touches a space base directly.
setSpaceMirror(async (ctx, key, value) => {
  const groupId = typeof key === 'string' && key.startsWith('space:') ? key.slice('space:'.length) : null
  if (!groupId) return

  if (!value) {
    // Someone left on another phone. Leave here too - unless we are already out,
    // which is the common case: the phone that pressed Leave wrote this delete and
    // then removed its own row, so the mirror comes straight back to it.
    const existing = await ctx.localDb.get('groups:joined:' + groupId).catch(() => null)
    if (!existing?.value) return
    _dlTrace('dl:spaceMirrorLeave', { gid: groupId.slice(0, 8) })
    scheduleSpaceWork(ctx, { leave: groupId })
    return
  }

  // Already in it is the ordinary case - every announce re-puts every space, and a
  // re-pair replays the lot. Joining twice would mount a second base for one space,
  // which is why seedGroups skips the same way.
  const existing = await ctx.localDb.get('groups:joined:' + groupId).catch(() => null)
  if (existing?.value) return
  _dlTrace('dl:spaceMirrorJoin', { gid: groupId.slice(0, 8) })
  scheduleSpaceWork(ctx, { join: value })
})

// Deferred space mounting/unmounting, off the personal base's apply loop.
//
// A QUEUE rather than the single coalescing flag schedulePublishMember uses: those
// are all "publish the same row", so collapsing them is right. These are distinct
// spaces, and dropping one because another was pending would silently lose a space -
// the exact failure this feature exists to fix.
const _spaceWork = []
let _spaceWorkRunning = false
function scheduleSpaceWork (ctx, item) {
  _spaceWork.push(item)
  if (_spaceWorkRunning) return
  _spaceWorkRunning = true
  setTimeout(async () => {
    while (_spaceWork.length) {
      const next = _spaceWork.shift()
      try {
        if (next.join) {
          await ctx.joinGroup({
            inviteKey: defaultEncodeInvite({
              groupId: next.join.groupId,
              groupKey: next.join.groupKey,
              encryptionKey: next.join.encryptionKey,
              bootstrap: next.join.bootstrap,
              name: next.join.name,
            }),
          })
          _dlTrace('dl:spaceJoined', { gid: next.join.groupId.slice(0, 8) })
          try { ctx.emit('spaces:changed', { groupId: next.join.groupId }) } catch {}
        } else if (next.leave) {
          await dropSpace(ctx, next.leave)
          _dlTrace('dl:spaceLeft', { gid: next.leave.slice(0, 8) })
          try { ctx.emit('spaces:changed', { groupId: next.leave }) } catch {}
        }
      } catch (e) {
        // ONE BAD SPACE MUST NOT ABORT THE REST, the same rule seedGroups follows: a
        // phone that gets four of five spaces is far better than one that gets none.
        _dlTrace('dl:spaceWorkFailed', { err: (e && e.message) || String(e) })
      }
    }
    _spaceWorkRunning = false
  }, 0)
}

// Publish our member row to every space, on a LATER TURN. See the comment above
// for why it cannot happen inline.
//
// COALESCED, which is also the debounce the proposal asks for: several mirrored
// records in a burst (a rename and an avatar change land as two ops) produce one
// publish, not one each.
//
// RETRIED while it reports nothing published, because a space base can be
// mid-update when the first attempt lands - the same reason and the same shape as
// scheduleGroupWriterGrant. Bounded, and traced either way, since the original
// grant bug was invisible precisely because a swallowed failure looked like success.
let _publishQueued = false
function schedulePublishMember (ctx, attempt = 1) {
  if (_publishQueued) return
  _publishQueued = true
  const run = async () => {
    _publishQueued = false
    let ok = false
    try { ok = await publishMember(ctx) } catch (e) { _dlTrace('dl:profilePublishFailed', { err: (e && e.message) || String(e), attempt }) }
    // Only retry if there is somewhere to publish TO. A device in no spaces
    // reports false forever, and retrying that is just noise.
    if (!ok && attempt < 4 && ctx.bases && ctx.bases.size > 0) {
      const t = setTimeout(() => schedulePublishMember(ctx, attempt + 1), 400 * attempt)
      if (t && t.unref) t.unref()
    } else if (ok && attempt > 1) {
      _dlTrace('dl:profilePublished', { attempt })
    }
  }
  const t = setTimeout(run, 0)
  if (t && t.unref) t.unref()
}

// Pull the avatar BYTES when a mirrored profile brings a new picture.
//
// Same reasoning as the pairing-time fetch: a record only arrives because the
// other device is connected RIGHT NOW, so this is the moment the bytes are
// certainly available. `resolveAvatarCached` would otherwise fetch on the next
// roster render, which may be after that phone is pocketed or swiped away.
//
// Deferred for the second reason above - it can wait 8s - and never fatal: the
// lazy path still runs on every roster render, so a missed fetch heals the next
// time both devices are connected.
function scheduleAvatarFetch (ctx, profile) {
  const t = setTimeout(async () => {
    try {
      const got = !!(await resolveAvatarAwait(ctx, profile))
      if (got) {
        await ctx.localDb.put('blobref:' + profile.avatarHash,
          { key: profile.avatarBlob.key, id: profile.avatarBlob.id, type: profile.avatarType || 'image/png' }).catch(() => {})
      }
      _dlTrace('dl:profileAvatarFetched', { got })
    } catch { _dlTrace('dl:profileAvatarFetched', { got: false }) }
  }, 0)
  if (t && t.unref) t.unref()
}

// STOPGAP, and labelled as one. A phone you just linked should already be you -
// same name, same picture - because that is what "this is my other phone" means.
// The real fix is to store the profile on the PERSON, in device-link's personal
// base: see proposals/2026-07-29-profile-belongs-to-the-person.md, which rejects
// this copy as a *fix* precisely because it does not keep the two in step
// afterwards. It is here because Tim decided linking ships FIRST (2026-07-29), and
// without it every freshly paired phone keeps its own default name and the
// household sees the wrong one - turning a rare annoyance into the common case.
//
// WHAT MAKES IT SAFE TO COPY: we only ever adopt from a member row that PROVES the
// same identity root as ours, which is the same verified check the collapse uses.
// A row that merely claims a name is never a source. So the worst case is that we
// adopt nothing.
//
// ONLY OVER AN UNTOUCHED PROFILE. If this device has a real name of its own, the
// user chose it and we must not overwrite it - that is the ambiguous case the
// proposal says to ask about, and asking is not this stopgap's job.
const DEFAULT_DISPLAY_NAME = 'Member'
function isUntouchedProfile (prof) {
  if (!prof) return true
  const n = String(prof.displayName || '').trim()
  if (n && n !== DEFAULT_DISPLAY_NAME) return false
  return !prof.avatarBlob && !prof.avatar
}

// Guarded per session AND per source, the same shape as backfillIdentityProof: the
// source row's proof is stable, so a failed adoption retries on the next refresh
// tick only if what we are adopting from has changed. Without this, member:getAll
// runs every ~2.5 s and this would be a write loop - the bug dcdb22b fixed.
const _profileAdopted = new Set()
function adoptProfileFromMyOtherDevice (ctx, rows) {
  const self = pubkeyHex(ctx)
  const mine = rows.find((r) => r && r.pubkey === self)
  if (!mine || !mine.identityProof) return // no proof of our own = no claim about anyone
  const candidates = rows.filter((r) => r && r.pubkey !== self && r.identityProof && String(r.displayName || '').trim())
  if (!candidates.length) return

  ;(async () => {
    const myRoot = await identityRootOf(mine.identityProof, self)
    if (!myRoot) return
    // Newest first, so linking a third phone adopts the name you most recently set
    // rather than whichever row happens to sort first.
    candidates.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    for (const row of candidates) {
      if (await identityRootOf(row.identityProof, row.pubkey) !== myRoot) continue // not us
      const guard = self + ':' + row.identityProof
      if (_profileAdopted.has(guard)) return
      _profileAdopted.add(guard)

      const prof = (await ctx.localDb.get('profile'))?.value
      if (!isUntouchedProfile(prof)) return // the user named this phone; leave it

      const adopted = { displayName: String(row.displayName).slice(0, 64), updatedAt: Date.now(), v: 1 }
      // Carry the avatar REFERENCE, not bytes. The blob lives in a content store
      // and is fetched on render; the proposal's eager-fetch-at-pairing step is
      // separate work, so until it lands this may render initials until the bytes
      // arrive. Better than the wrong name.
      if (row.avatarBlob && row.avatarHash) {
        adopted.avatarBlob = row.avatarBlob
        adopted.avatarHash = row.avatarHash
        adopted.avatarType = row.avatarType || 'image/png'
      }
      await ctx.localDb.put('profile', adopted)

      // PULL THE IMAGE NOW, not on first render.
      //
      // Tim's point, 2026-07-29: the phone we are adopting from is online BY
      // CONSTRUCTION at this moment - it generated the pair link and held the
      // session open - so this is the one window where both devices are certainly
      // connected. `resolveAvatarCached` is lazy and would fetch whenever something
      // first renders a roster, which may be long after the other phone was
      // pocketed, closed or swiped away (the TCL reaps the worklet on swipe-away).
      // So the cheapest guaranteed opportunity is the one the lazy path skips.
      //
      // `ctx.blobs.get` downloads the blocks into this device's own copy, so once
      // this resolves the picture survives the other phone going away. It also
      // warms avatarCache, so the UI shows it immediately rather than a beat later.
      //
      // NOT fatal if it fails: the lazy path still runs on every roster render, so
      // a missed fetch heals the next time both devices are connected. The name is
      // the part that matters most and it is already saved above.
      let gotAvatar = false
      if (adopted.avatarBlob) {
        try {
          gotAvatar = !!(await resolveAvatarAwait(ctx, adopted))
          // Record the content hash the way profile:set does, so if this person
          // later re-saves the same image it dedupes instead of appending it again.
          if (gotAvatar) {
            await ctx.localDb.put('blobref:' + adopted.avatarHash,
              { key: adopted.avatarBlob.key, id: adopted.avatarBlob.id, type: adopted.avatarType }).catch(() => {})
          }
        } catch { gotAvatar = false }
      }
      _dlTrace('dl:adoptedProfile', { from: row.pubkey.slice(0, 8), avatar: !!adopted.avatarBlob, gotBytes: gotAvatar })
      await publishMember(ctx) // every space, so the household stops seeing two names
      try { ctx.emit('profile:changed', { displayName: adopted.displayName }) } catch {}
      return
    }
  })().catch(() => {})
}

// groupId -> the space's name, from this phone's joined-groups records.
async function spaceNames (ctx) {
  const names = new Map()
  for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
    if (value && value.groupId) names.set(value.groupId, String(value.name || ''))
  }
  // A rename lands on the space row; prefer it.
  for (const [groupId, base] of ctx.bases) {
    const name = (await base.view.get('space').catch(() => null))?.value?.name
    if (typeof name === 'string' && name) names.set(groupId, name)
  }
  return names
}

async function publishMember (ctx, onlyGroupId) {
  const prof = (await ctx.localDb.get('profile'))?.value
  // `caps` advertises what this build understands. It is the capability gate for
  // writer revocation: the owner may only ARM revocation once every other member
  // advertises REVOKE_CAP, because a peer that does not understand a revokeWriter op
  // keeps accepting the revoked writer's blocks and SILENTLY forks the space.
  // Additive field -> old peers store it verbatim and ignore it. No fork.
  // REVOKE_SELF_CAP is advertised alongside it for the same reason one step later:
  // honouring a SAME-IDENTITY revocation is a rule an old peer decides differently,
  // so the owner may only arm revokeV2 once everyone advertises revoke2. Advertising
  // it is free and additive; it does nothing until a space is armed.
  const value = { displayName: prof?.displayName || 'Member', caps: [REVOKE_CAP, REVOKE_SELF_CAP, PROMOTE_CAP] }
  if (prof?.avatarBlob) { value.avatarBlob = prof.avatarBlob; value.avatarHash = prof.avatarHash; value.avatarType = prof.avatarType || 'image/png' }
  else if (prof?.avatar) value.avatar = prof.avatar // legacy inline (pre-blob profiles)

  // `identityProof` proves this device key belongs to a person, so two phones can
  // be shown as one member and an assignment can reach both. Additive optional
  // field, exactly like `caps`: an old peer stores it verbatim, ignores it, shows
  // two rows and routes to one device - i.e. today's behaviour, which is the right
  // degradation. See proposals/2026-07-29-one-person-many-devices.md.
  //
  // Only present once this device has a mnemonic, which means only after linking.
  // A phone that never links publishes nothing here and is unaffected - and
  // src/memberIdentity.js will not merge it with anything, because an ABSENT proof
  // is not evidence that two people are the same person.
  const proof = await deviceIdentityProof(ctx)
  if (proof) value.identityProof = proof
  // The seeders this device backs up to (src/seeders.js). Absent until it pairs
  // with one, so a row from a device without a seeder is unchanged.
  const seederKeys = await seeders.pairedKeys(ctx.engine).catch(() => [])
  if (seederKeys.length) value.seeders = seederKeys
  _dlTrace('dl:publishMember', { proof: !!proof })

  const key = memberKey(pubkeyHex(ctx))
  let published = false
  for (const [groupId, base] of ctx.bases) {
    if (onlyGroupId && groupId !== onlyGroupId) continue
    if (!base.writable) continue
    try {
      const { updatedAt, after } = await readRow(base, key) || {}
      await ctx.append(groupId, { type: 'put', key, value: signRow(ctx, { ...value, gid: groupId, updatedAt, after }) }); published = true
    } catch {}
    // ARM THE MOMENT OUR ROW EXISTS, rather than waiting to be looked at.
    //
    // The catch-up in space:revocationStatus already arms, and it runs on the roster
    // refresh - which fires on open, on every change, on reconnect and on a 15s
    // backstop. So a space the owner is LOOKING AT arms within seconds, which is how
    // the automatic arming was seen working on hardware.
    //
    // The hole that leaves: the refresh only ever runs for the ACTIVE space, and only
    // the owner DEVICE can perform the first arming (canActAsOwner needs revokeV2, so
    // a linked phone cannot). A space its founder creates and never opens again
    // therefore never arms, and the founder's OTHER phone can never manage it - the
    // exact "my second phone has no buttons" complaint, on a space nobody thinks to
    // revisit. It self-heals when the founder opens it, which is precisely why it
    // would be reported as intermittent.
    //
    // Publishing is the right moment because it is when the precondition becomes true:
    // allMembersSupportCap returns FALSE on an empty row set, so arming any earlier is
    // a silent no-op. Best-effort and idempotent - armRevocation re-checks the gate,
    // ownership and the capabilities itself, so this can only ever be early, never
    // wrong.
    armAfterPublish(ctx, groupId).catch(() => {})
  }
  return published
}

// Deliberately separated so publishMember stays a publish. Updates first: our own
// append has to be APPLIED before the row is visible to the capability gate, and
// without that the first attempt always sees an empty set.
async function armAfterPublish (ctx, groupId) {
  const base = ctx.bases.get(groupId)
  if (!base || !base.writable) return
  try { await base.update() } catch {}
  const meta = await readRow(base, 'space')
  // Only the owner device, and only a space that is not already armed. Anything else
  // is armRevocation's business and it will refuse anyway.
  if (!meta || meta.revokeV1 === true || meta.owner !== pubkeyHex(ctx)) return
  await armRevocation(ctx, groupId)
}

// Stamp authorship + fresh dates, then sign. Every write records the
// CURRENT editor as pubkey (proves who made this edit; createdBy is preserved
// by the caller spreading the existing row). The dates of that row come along with it
// and say what this one is written over. Never read them again here: the row at the key
// can be newer by now than the one the caller changed.
function signRow (ctx, value) {
  return signValue({ ...value, pubkey: pubkeyHex(ctx), ...datesOver(value) }, ctx.identity.secretKey)
}

async function putRow (ctx, groupId, key, value) {
  // These two name their space (rowFitsKey in listWire.js).
  const named = key === 'space' || key.startsWith('member:') ? { ...value, gid: groupId } : value
  await ctx.append(groupId, { type: 'put', key, value: signRow(ctx, named) })
}

// One chore for several people (src/crews.js). The other live copies of `row`'s
// chore, `row` itself excluded. Empty for a plain item, so callers can fan out
// unconditionally.
async function crewSiblings (base, listId, row) {
  if (!crewOf(row)) return []
  const rows = []
  for await (const { value } of base.view.createReadStream(itemRange(listId))) if (value) rows.push(value)
  return crewMates(rows, row).filter((r) => r.id !== row.id)
}

// Write the same change to every other copy of a chore. `change(row)` returns the
// new row. Ticking never comes through here: each person's done mark is their own.
async function fanOut (ctx, groupId, base, listId, row, change) {
  for (const mate of await crewSiblings(base, listId, row)) {
    await putRow(ctx, groupId, itemKey(listId, mate.id), change(mate))
  }
}

// Owner-only edit of the `space` row's `evicted` map (read-modify-write, so it
// preserves owner/name/createdAt). Refuses to evict the owner: that would hide
// the one account that can un-hide anyone, and it is not how an owner exits (they
// delete the space, or - later - hand ownership off).
//
// Two owner devices evicting concurrently both RMW this row and resolve LWW, so
// one eviction can be lost. Rare (a single owner), and re-doing it just works.
const HEX_64 = /^[0-9a-f]{64}$/i

// May THIS device manage the space - remove a member, arm, delete it? Either it is
// the owner device itself, or it is another phone the SAME PERSON holds, on a space
// armed for revokeV2.
//
// WHY IT IS NOT JUST `meta.owner === me`, which is what all three checks used to be:
// every owner check compared DEVICE keys, so once you linked a second phone that
// phone could not do anything its owner could - and "this phone becomes you" is the
// entire promise of linking. Tim, from the iPhone after it linked, 2026-07-31: "the
// iPhone doesn't inherit the Space ownership - I can't remove members on the iPhone
// but I can on the TCL."
//
// THIS IS NOT A NEW CAPABILITY. applyListOp already accepts a `space` write from a
// device that proves the owner's identity on a revokeV2 space (the ownership-transfer
// exception, and the reasoning for why it is not a seizure button lives there). The
// wire has permitted this since PR #150; only the client refused. So this is the
// client catching up, and it reuses apply's OWN predicate rather than restating it.
//
// THE GATE MUST NOT BE WIDER THAN APPLY'S. On an un-armed space this returns false,
// because apply would silently drop that write - the UI would report a removal that
// no peer, including this one after a restart, ever performed. Refusing is the honest
// answer there.
//
// ACTING ON THE OWNER'S BEHALF, NOT TAKING OVER: every caller does a read-modify-write
// that spreads the existing `space` row, so `owner` is preserved and apply's second
// condition (the NEW owner must also prove the identity) holds trivially. Transferring
// ownership stays where it already is - the removal path in revokeDeviceFromSpaces,
// for when the original phone is gone.
async function canActAsOwner (ctx, base, meta) {
  if (!meta || typeof meta.owner !== 'string') return false
  const me = pubkeyHex(ctx)
  if (meta.owner === me) return true
  if (meta.revokeV2 !== true) return false
  return await sameIdentityAsOwner(base.view, me, meta.owner)
}

async function setEvicted (ctx, groupId, pubkey, evicted) {
  if (typeof pubkey !== 'string' || !HEX_64.test(pubkey)) throw new Error('invalid pubkey')
  const base = viewFor(ctx, groupId)
  const meta = await readRow(base, 'space')
  if (!await canActAsOwner(ctx, base, meta)) throw new Error('only the owner can remove a member')
  if (pubkey === meta.owner) throw new Error('the owner cannot be removed')
  // A PERSON, NOT A DEVICE. The members list merges someone's phones into one row
  // (src/memberIdentity.js), so "remove Sam" means every device Sam signs with -
  // but eviction is keyed per ROW, and this used to evict only the key the UI
  // happened to pass. The result was a removal that half-worked: Sam's second
  // phone stayed visible as a separate member AND, on an armed space, kept its
  // writer, because only the first row's `_w` was revoked. That is a security
  // property quietly not holding, not a display quirk.
  //
  // RESOLVED HERE RATHER THAN TAKEN FROM THE CALLER. The worklet verifies the
  // identity proofs itself, so a caller that forgets to send the other keys - or
  // sends the wrong ones - cannot produce a half-removal. sameIdentityKeys falls
  // back to just this key when the target has no verified proof, which is the
  // right answer for an unlinked device and for the ghost rows a wiped phone
  // leaves behind.
  const memberRows = []
  for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) if (value) memberRows.push(value)
  const targets = await evictionTargets(memberRows, pubkey, meta.owner)
  if (!targets.length) throw new Error('the owner cannot be removed')

  const next = { ...(meta.evicted || {}) }
  for (const k of targets) {
    if (evicted) next[k] = { at: Date.now() }
    else delete next[k]
  }
  await putRow(ctx, groupId, 'space', { ...meta, evicted: next })

  // HARD REVOCATION (proposals/2026-07-13-writer-revocation.md). Hiding a member
  // does not stop their device WRITING. If the space is armed, also revoke their
  // Autobase writer core, so an evicted device can no longer write at all.
  //
  // The writer key comes from `_w`, which apply derived from the block's AUTHORING
  // core (listWire.writerKeyOf) - never from anything the member declared, or a
  // member could name a victim's writer key and have us revoke the VICTIM.
  //
  // Best-effort: no `_w` (member never wrote a row while armed) = nothing to revoke,
  // and they stay hidden-only. Restoring a member does NOT re-add their writer; they
  // rejoin via a fresh invite, which admits them again.
  // Revoke EVERY device we just evicted, for the same reason we evicted them all:
  // leaving one writer alive is the whole bug. `revoked` stays a boolean meaning
  // "every device was cut off", so the caller's existing honest warning - "removed
  // from the list, but their device could not be cut off" - still fires whenever
  // ANY of them could not be, rather than only when the first could not.
  // THE HARD HALF STAYS WITH THE OWNER'S OWN DEVICE, and this is the one place the
  // client gate above is deliberately WIDER than what follows.
  //
  // Hiding a member is a `space` write, which apply accepts from any of the owner's
  // phones. Cutting their WRITER off is a separate op with a separate apply rule:
  // revocation.js authorizeRevoke honours it from `meta.owner` exactly, or from a
  // device proving it is the same person as the TARGET (that is "remove my own
  // phone"). The owner's second phone is neither, so a revokeWriter it appended would
  // be dropped by every peer while we counted it as a clean cut - the precise failure
  // this whole change exists to avoid, one layer down.
  //
  // So do not append it, and say so: `why` reaches the UI, which otherwise blames the
  // member for not having been online since arming and sends the user to fix the
  // wrong thing. Widening authorizeRevoke would need its own capability flag and its
  // own arming round, since peers that disagree about the writer set FORK. Left as a
  // TODO rather than smuggled in here.
  let revoked = false
  let why = null
  const ownerDevice = meta.owner === pubkeyHex(ctx)
  if (evicted && meta.revokeV1 === true && !ownerDevice) why = 'not-owner-device'
  if (evicted && meta.revokeV1 === true && ownerDevice) {
    let cut = 0
    for (const k of targets) {
      const writerKey = await writerKeyToRevoke(base, k, targets)
      if (!writerKey) continue
      await ctx.append(groupId, signValue({
        type: 'revokeWriter', pubkey: writerKey, by: pubkeyHex(ctx), groupId,
      }, ctx.identity.secretKey))
      cut++
    }
    revoked = cut > 0 && cut === targets.length
  }
  return { ok: true, evicted, revoked, devices: targets.length, why }
}

// Revoke ONE OF MY OWN DEVICES from every space it can write to.
//
// This is the space half of "remove this phone": device-link revokes it on the
// personal base, and this cuts it off from the shared lists, which is the part a
// person actually cares about after losing a phone.
//
// `appPubkey` is the removed device's CORE identity key, carried on its roster row
// precisely so this lookup is possible - see the comment in device-meta.js for why
// self-attesting it is safe.
//
// WE DO NOT NEED TO OWN THE SPACE. authorizeRevoke accepts a revocation from a device
// that proves the same identity root as the target, which is exactly this case - my
// phone revoking my other phone. That is what makes removal work in a housemate's
// space at all. See proposals/2026-07-29-removing-a-phone-should-remove-it.md.
//
// BEST-EFFORT PER SPACE, and it reports which ones it could not do rather than
// pretending. A space is skipped when:
//   - it is not armed for revokeV2 (an old member has not updated, so honouring a
//     same-identity revocation would fork it)
//   - the device has no `_w` binding, i.e. it never wrote while the space was armed,
//     so there is nothing to name
//   - this device cannot write to that space
// The caller surfaces `blocked` so the UI can say "3 of 4 spaces" instead of implying
// a clean sweep.
// Why this space cannot honour the revocation, or null if it can. Its own function
// so the PREVIEW the user is shown before confirming and the ACTION that follows
// are the same decision - see device:removalPreview. They drifted once already:
// the confirm promised a lost phone kept its access while the very next dialog
// said it had been cut off (watched on the TCL 2026-07-30).
//
// Deliberately does NOT try to predict the owner-transfer failure below. That one
// is only knowable by attempting it, so the preview must not promise around it.
async function spaceRevokeBlocker (ctx, base, appPubkey) {
  if (!base.writable) return 'not-writable'
  const meta = await readRow(base, 'space')
  if (!(meta && meta.revokeV1 === true && meta.revokeV2 === true)) return 'not-armed'
  const writerKey = await writerKeyToRevoke(base, appPubkey, [appPubkey])
  if (!writerKey) return 'no-writer-binding'
  // AUTOBASE WILL NOT REMOVE THE LAST INDEXER, and asking it to fails SILENTLY:
  // core's engine marks apply:revokewriter-unremoveable and skips. We used to
  // append anyway and count it revoked, so the app said "that phone can no longer
  // edit your shared lists" about a phone that could.
  //
  // Found by Tim 2026-07-30 removing the TCL from the iPhone: the TCL created the
  // space so it is the only INDEXER (the iPhone was admitted with indexer:false),
  // and the removal reported success while the TCL went on editing. The reverse
  // direction had worked precisely because the phone being removed was NOT an
  // indexer, which is what hid this.
  //
  // Asking the same question the engine will ask, up front, so the preview and the
  // result both tell the truth.
  try {
    if (typeof base.removeable === 'function' && !base.removeable(b4a.from(writerKey, 'hex'))) {
      return 'sole-indexer'
    }
  } catch { /* a malformed key is caught by no-writer-binding above; do not block on it */ }
  return null
}

async function revokeDeviceFromSpaces (ctx, appPubkey) {
  const out = { revoked: 0, blocked: [] }
  if (typeof appPubkey !== 'string' || !appPubkey) return out
  const me = pubkeyHex(ctx)
  if (appPubkey === me) return out // never revoke the phone we are holding

  for (const [groupId, base] of ctx.bases) {
    try {
      const blocker = await spaceRevokeBlocker(ctx, base, appPubkey)
      if (blocker) { out.blocked.push({ groupId, why: blocker }); continue }
      const meta = await readRow(base, 'space')
      // If the phone being removed OWNS this space, take ownership first.
      //
      // Revoking an owner without this leaves the space permanently unmanageable -
      // the owner is the only device that may rename, delete, evict or arm. Watched
      // on hardware 2026-07-29: a button labelled "remove this phone" locked its own
      // user out of their own space.
      //
      // Legitimate because it is the SAME PERSON: applyListOp only honours a
      // same-identity owner change, so this cannot hand a space to anyone else. And
      // it must land BEFORE the revocation, because once the old owner's writer is
      // gone it can no longer sign anything - including a handover.
      if (meta.owner === appPubkey) {
        try {
          await putRow(ctx, groupId, 'space', { ...meta, owner: me })
          _dlTrace('dl:ownershipTaken', { gid: String(groupId).slice(0, 8) })
        } catch {
          // Could not take it over, so do NOT revoke - that is the state that
          // bricks the space. Report it instead.
          out.blocked.push({ groupId, why: 'owner-transfer-failed' }); continue
        }
      }
      const writerKey = await writerKeyToRevoke(base, appPubkey, [appPubkey])
      if (!writerKey) { out.blocked.push({ groupId, why: 'no-writer-binding' }); continue }

      await ctx.append(groupId, signValue({
        type: 'revokeWriter', pubkey: writerKey, by: me, groupId,
      }, ctx.identity.secretKey))
      out.revoked++
      _dlTrace('dl:revokedFromSpace', { gid: String(groupId).slice(0, 8), writer: writerKey.slice(0, 8) })
    } catch (e) {
      // One bad space must not stop the others - the same reasoning as the backup
      // fan-out. A phone cut off from three of four spaces is far better than none.
      out.blocked.push({ groupId, why: 'error' })
    }
  }
  return out
}

// Arm hard revocation for a space. Owner only, and ONE WAY - it changes how every
// peer applies writer ops, so there is no un-arming without re-forking.
//
// The gate: every member EXCEPT any already-evicted one must advertise REVOKE_CAP.
// A peer that does not understand a revokeWriter op keeps accepting a revoked
// writer's blocks and SILENTLY forks the space (peerloom-core
// test/writer-revocation.test.js). The already-evicted are excluded on purpose: the
// stale device we want gone is exactly the one that will never advertise support, so
// requiring it would mean the gate never opens.
// ALSO ARMS revokeV2 when everyone advertises revoke2, so that "remove my lost
// phone" works without a second trip through this gate. They are separate flags
// because they are separate rules an old peer decides differently, but there is no
// reason to make the owner arm twice: if the space can honour a same-identity
// revocation it should, and if it cannot, revokeV1 alone still arms.
async function armRevocation (ctx, groupId) {
  const base = viewFor(ctx, groupId)
  const meta = await readRow(base, 'space')
  // The owner's other phone can only ever reach the catch-up path below: canActAsOwner
  // requires revokeV2, and revokeV2 implies revokeV1, so the FIRST arming of a space
  // is still the owner device's alone. That is not a limitation to work around - an
  // un-armed space is exactly the one whose peers would drop the write.
  if (!await canActAsOwner(ctx, base, meta)) throw new Error('only the owner can arm revocation')
  const rows = []
  for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) if (value) rows.push(value)
  const evicted = Object.keys(meta.evicted || {})
  const selfOk = allMembersSupportSelfRevoke(rows, evicted)
  // promoteV1 lets the owner's OWN other phones sign the view, so the pair can cover
  // for each other and either can be removed. Without it the space's creator is its
  // only indexer and Autobase will never let it go - see
  // proposals/2026-07-30-the-space-creator-cannot-be-removed.md.
  const promoteOk = allMembersSupportPromote(rows, evicted)

  // Already armed for v1: still worth a pass to add the later flags if everyone has
  // since updated. Each is added independently - a space stuck on an old peer for
  // one capability should still gain the others.
  if (meta.revokeV1 === true) {
    const next = { ...meta }
    let changed = false
    if (meta.revokeV2 !== true && selfOk) { next.revokeV2 = true; changed = true }
    if (meta.promoteV1 !== true && promoteOk) { next.promoteV1 = true; changed = true }
    if (changed) await putRow(ctx, groupId, 'space', next)
    return {
      ok: true,
      armed: true,
      already: true,
      selfRevoke: next.revokeV2 === true,
      promote: next.promoteV1 === true,
    }
  }

  if (!allMembersSupportRevoke(rows, evicted)) {
    const missing = rows
      .filter((r) => r.pubkey && !evicted.includes(r.pubkey) && r.deleted !== true && r.left !== true)
      .filter((r) => !(Array.isArray(r.caps) && r.caps.includes(REVOKE_CAP)))
      .map(memberName)
    throw new Error('every member must update first. Still on an old version: ' + (missing.join(', ') || 'unknown'))
  }
  const next = { ...meta, revokeV1: true }
  if (selfOk) next.revokeV2 = true
  if (promoteOk) next.promoteV1 = true
  await putRow(ctx, groupId, 'space', next)
  return { ok: true, armed: true, selfRevoke: !!selfOk, promote: !!promoteOk }
}

function viewFor (ctx, groupId) {
  const base = ctx.bases.get(groupId)
  if (!base) throw new Error('unknown group: ' + groupId)
  return base
}

// This device's writer core key on a base, hex, or null if it has none yet.
// The writer key to cut off when `pubkey` is removed, or null. A key that is also this
// phone's own, or on the row of someone who stays, is left alone: the removal then only
// hides them. Rows stored before a space was armed can still have such a key.
async function writerKeyToRevoke (base, pubkey, targets) {
  const key = (await readRow(base, memberKey(pubkey)))?._w
  if (typeof key !== 'string' || key === localWriterHex(base)) return null
  for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) {
    if (value && value._w === key && !targets.includes(value.pubkey)) return null
  }
  return key
}

// The thing `_w` on our own member row is supposed to equal - see
// space:revocationStatus. Never throws: a base without a local core is a
// legitimate state during startup, and the callers all degrade to "cannot tell".
function localWriterHex (base) {
  try {
    const k = base && base.local && base.local.key
    return k ? b4a.toString(k, 'hex') : null
  } catch { return null }
}

// Linearize before reading so a mutate sees the latest committed state (e.g.
// an item:add that just replicated or was appended a moment ago).
// Is this list a free-text note? Used to keep note-only behaviour out of the
// checklist paths (today: the autosuggest corpus). Failure is non-fatal and
// answers "no", so a read hiccup can never block an add.
async function isNoteList (ctx, groupId, listId) {
  try { return (await readRow(viewFor(ctx, groupId), listKey(listId)))?.kind === 'note' } catch { return false }
}

async function readRow (base, key) {
  await base.update()
  const node = await base.view.get(key)
  return node?.value ?? null
}

const methods = {
  // --- spaces -------------------------------------------------------------
  // Each joined group is a "space": its own members, lists, and invite, kept
  // cryptographically separate (own encryption key + swarm topic). A device can
  // be in many. The engine already tracks them in groups:joined; this lists them
  // (re-encoding each invite so the UI can re-share without stashing it).
  'spaces:list': async (_args, ctx) => {
    const out = []
    for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
      if (!value || !value.groupId) continue
      let name = value.name
      let owner = false
      const base = ctx.bases.get(value.groupId)
      if (base) {
        try {
          await base.update()
          let meta = (await base.view.get('space'))?.value
          // Migrate spaces created before the signed `space` owner record existed:
          // the founder (bootstrap writer) claims ownership once, on first list.
          if (!meta && base.writable && isFounder(base)) {
            await putRow(ctx, value.groupId, 'space', { owner: pubkeyHex(ctx), name: String(value.name || ''), createdAt: value.joinedAt || Date.now() })
            await base.update()
            meta = (await base.view.get('space'))?.value
          }
          // "owner" here means MAY MANAGE, not "is the owner device" - the Spaces
          // sheet swaps trash for leave on it, and the Members sheet gates Remove and
          // Add back on it. Without this the server would allow the owner's other
          // phone to remove a member and the UI would still not offer the button.
          owner = await canActAsOwner(ctx, base, meta)
          // A space from before its row named it: write the row again, once. putRow
          // adds the name. Read again, so an edit made meanwhile is kept.
          if (owner && base.writable && meta.gid === undefined && meta.deleted !== true) {
            await putRow(ctx, value.groupId, 'space', await readRow(base, 'space'))
          }
          // The owner can rename a space (space:rename). This phone's own record, which
          // invites and notifications read, takes the name of the signed row.
          const signed = meta && meta.deleted !== true ? shownText(meta.name) : ''
          if (signed && signed !== name) {
            name = signed
            const key = 'groups:joined:' + value.groupId
            const now = (await ctx.localDb.get(key))?.value
            if (now) await ctx.localDb.put(key, { ...now, name })
          }
        } catch {}
      }
      const inviteKey = defaultEncodeInvite({
        groupId: value.groupId, groupKey: value.groupKey, encryptionKey: value.encryptionKey,
        bootstrap: value.bootstrap, name,
      })
      // A space whose base never opened is still IN this list, because the list is
      // read from localDb and the membership record survives a failed mount. Before
      // this flag it came back looking completely ordinary and then failed every
      // later call with 'unknown group', which the UI rendered as an empty space.
      const why = (ctx.engine && ctx.engine.unmounted && ctx.engine.unmounted.get(value.groupId)) || null
      out.push({
        groupId: value.groupId, name: shownText(name) || 'Space', inviteKey,
        joinedAt: value.joinedAt || 0, owner,
        available: !why, ...(why ? { unavailableReason: why } : {}),
      })
    }
    out.sort((a, b) => a.joinedAt - b.joinedAt)
    return out
  },

  // Why a space is showing nothing. Three states that look IDENTICAL in the UI
  // today - an empty space - and need completely different things from the user:
  //
  //   no connection    nothing can arrive. The other member's phone is asleep, or
  //                    the two are on networks that cannot reach each other.
  //   not writable     we joined and replicated, but no existing writer has
  //                    admitted this device yet, so our writes go nowhere and our
  //                    roster row is never published (publishMember skips it).
  //   writable         normal.
  //
  // Reported 2026-07-28: a user who reinstalled and rejoined saw the space NAME
  // and nothing else - no members, no lists - with no way to tell which of these
  // it was. The name rides the invite, so it proves only that the invite parsed.
  //
  // `conns` is swarm-wide, not per-group: Hyperswarm gives one connection per peer
  // and every mounted group shares it, so a group cannot count its own. It answers
  // "is this device talking to anyone at all", which is the question that matters
  // when the answer is zero.
  'space:status': async ({ groupId }, ctx) => {
    // A FOURTH STATE, added 2026-09-10: the base never opened at all. This used to
    // go through viewFor and throw 'unknown group', the UI caught it to null, and
    // the banner showed nothing - so the one case where the user genuinely cannot
    // fix anything by waiting was the one case that said nothing. See
    // proposals/2026-09-10-repairing-a-space-1.0.9-broke.md.
    const mounted = ctx.bases.get(groupId)
    if (!mounted) {
      // Still throw for a groupId we have never heard of. "Not a space" and "a
      // space that would not open" are different answers and the caller acts
      // differently on each.
      const known = await ctx.localDb.get('groups:joined:' + groupId)
      if (!known) throw new Error('unknown group: ' + groupId)
      return {
        available: false,
        reason: (ctx.engine && ctx.engine.unmounted && ctx.engine.unmounted.get(groupId)) || null,
        writable: false,
        conns: (ctx.swarm && ctx.swarm.connections && ctx.swarm.connections.size) || 0,
        members: 0,
        lists: 0,
      }
    }
    const base = viewFor(ctx, groupId)
    try { await base.update() } catch {}
    let members = 0
    for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) if (value) members++
    let lists = 0
    for await (const { value } of base.view.createReadStream(LIST_RANGE)) if (value) lists++
    return {
      available: true,
      writable: !!base.writable,
      conns: (ctx.swarm && ctx.swarm.connections && ctx.swarm.connections.size) || 0,
      members,
      lists,
      away: await awayFrom(ctx, groupId),
      clock: clockGaps(mounted),
    }
  },

  // GETTING A SPACE BACK THAT WOULD NOT OPEN.
  // proposals/2026-09-10-repairing-a-space-1.0.9-broke.md, approved as PR #188.
  //
  // TWO DIFFERENT ACTIONS BEHIND ONE METHOD, and the difference is the whole point:
  //
  //   rebuild: false   just try mounting again, in the SAME namespace. Costs
  //                    nothing and changes nothing. A 15s mount timeout is not
  //                    proof of damage - a slow phone with a large store, or a cold
  //                    start racing its first connection, times out on a perfectly
  //                    healthy space - so this is what the user is offered first
  //                    and it is what usually works.
  //   rebuild: true    give the space a FRESH corestore namespace. That is the
  //                    repair, and it is not reversible in any useful sense: the
  //                    cores under a namespace are deterministic, so re-joining the
  //                    same invite reopens the same damaged cores, and the only way
  //                    forward is a new local writer that re-syncs from a peer.
  //
  // WHAT REBUILDING COSTS, which the UI must say before calling it with true:
  //   - anything this phone wrote that no peer ever received is abandoned with the
  //     old local core. The old cores are left on disk rather than deleted (core's
  //     choice, e2cfce8) but nothing reads them again.
  //   - a new namespace means a new writer key, so this device has to be re-admitted
  //     by an existing writer exactly like a new phone. If nobody else has this
  //     space, or nobody is awake, it mounts and stays read-only.
  //
  // NO NEW INVITE IS NEEDED from the other side: the membership record already
  // holds groupKey, encryptionKey, bootstrap and name, which is everything
  // encodeInvite wants, and spaces:list has been re-encoding one from it all along.
  //
  // WHY THIS DOES NOT REFUSE WHEN THIS PHONE MIGHT BE THE ONLY WRITER, which open
  // question 2 of the proposal asked about: it cannot know. The writer set lives in
  // the base's view and the base is exactly what will not open, and core's
  // persistMembership writes the SAME record shape for a space you created and one
  // you joined, so there is no local marker either. A flag added today would not
  // help the phones this exists for, which were damaged before it. So the method
  // reports honestly instead of guessing: it returns `writable`, and a repaired
  // space that nobody admits sits in the existing "Waiting to be let in" state,
  // which already says what to do.
  'space:repair': async ({ groupId, rebuild = false }, ctx) => {
    if (typeof groupId !== 'string' || !groupId) throw new Error('groupId required')
    const open = ctx.bases.get(groupId)
    if (open) return { ok: true, alreadyOpen: true, rebuilt: false, writable: !!open.writable }

    const row = (await ctx.localDb.get('groups:joined:' + groupId))?.value
    if (!row || !row.groupKey) throw new Error('unknown space')

    const inviteKey = defaultEncodeInvite({
      groupId, groupKey: row.groupKey, encryptionKey: row.encryptionKey,
      bootstrap: row.bootstrap, name: row.name,
    })
    // A retry keeps whatever namespace the record already carries (undefined means
    // the default, which is the groupId). A rebuild mints one that has never been
    // used, so the cores derived under it are new.
    const namespace = rebuild ? `${groupId}:rebuild:${Date.now()}` : (row.namespace || null)

    // BOUNDED. joinGroup awaits a mount, and a mount waiting on a block nobody can
    // serve is exactly the failure being repaired - unbounded here would reproduce
    // the hang this whole line of work exists to remove.
    const TIMED_OUT = Symbol('repair timeout')
    let timedOut = false
    const joinP = ctx.joinGroup({ inviteKey, announce: row.announce !== false, namespace })
    joinP.then(async () => {
      if (!timedOut || !row.joinedAt) return
      const now = (await ctx.localDb.get('groups:joined:' + groupId).catch(() => null))?.value
      if (now) await ctx.localDb.put('groups:joined:' + groupId, { ...now, joinedAt: row.joinedAt }).catch(() => {})
    }).catch(() => {})
    const raced = await Promise.race([
      joinP,
      new Promise((r) => setTimeout(() => { timedOut = true; r(TIMED_OUT) }, SPACE_REPAIR_TIMEOUT_MS)),
    ])
    if (raced === TIMED_OUT) {
      return { ok: false, rebuilt: false, why: 'did-not-open', reason: (ctx.engine && ctx.engine.unmounted && ctx.engine.unmounted.get(groupId)) || null }
    }

    // joinGroup re-persists the membership and stamps a fresh joinedAt, which would
    // silently move the space to the end of the switcher. Put the original back.
    if (row.joinedAt) {
      const now = (await ctx.localDb.get('groups:joined:' + groupId))?.value
      if (now) await ctx.localDb.put('groups:joined:' + groupId, { ...now, joinedAt: row.joinedAt })
    }
    return { ok: true, rebuilt: !!rebuild, alreadyOpen: false, writable: !!raced.writable }
  },

  // Establish ownership of a freshly created space: the founder writes the signed
  // `space` owner record before anyone else can join (first-writer claims owner).
  // Idempotent: a no-op if a `space` record already exists.
  'space:init': async ({ groupId, name }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, 'space')
    if (existing) return { ok: true, owner: existing.owner }
    await putRow(ctx, groupId, 'space', { owner: pubkeyHex(ctx), name: String(name || ''), createdAt: Date.now() })
    return { ok: true, owner: pubkeyHex(ctx) }
  },

  // Owner only. Phones before this version keep showing the name from their invite.
  'space:rename': async ({ groupId, name }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    if (!await canActAsOwner(ctx, base, meta)) throw new Error('only the owner can rename a space')
    const n = shownText(name).trim()
    if (!n) throw new Error('a space needs a name')
    await putRow(ctx, groupId, 'space', { ...meta, name: n })
    return { ok: true }
  },

  // Delete a whole space. Owner only. Writes a `space` tombstone (only the owner's
  // signed update is accepted) that replicates to members (their apply emits
  // space:deleted so their UI tears the space down), then forgets it locally.
  // The base is kept a short grace period so the tombstone can propagate to
  // connected members, then torn down to free RAM/CPU/connections this session.
  'space:delete': async ({ groupId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    if (!await canActAsOwner(ctx, base, meta)) throw new Error('only the owner can delete a space')
    await putRow(ctx, groupId, 'space', { ...meta, deleted: true, deletedAt: Date.now() })
    await delSpaceRecord(ctx, groupId)
    await dropSpace(ctx, groupId)
    return { ok: true }
  },

  // Forget a space locally (drop the membership record so it does not remount)
  // and tear it down now to stop replicating a space we have left. Called by a
  // member's UI after it receives space:deleted (it already has the tombstone,
  // so no propagation grace is needed).
  'space:forget': async ({ groupId }, ctx) => {
    await delSpaceRecord(ctx, groupId)
    await dropSpace(ctx, groupId, { grace: 0 })
    return { ok: true }
  },

  // Retention (roadmap #4, P1): prune old already-applied input blocks to bound
  // append-only growth. Background maintenance - the UI calls it, throttled, for
  // the active space. keepRecent is generous so small spaces are untouched and
  // only long-churned ones shrink. Safe: the view is persisted and lagging/new
  // peers re-download or fast-forward (see @peerloom/core engine.retain).
  'space:retain': async ({ groupId, keepRecent }, ctx) => {
    return ctx.retain(groupId, { keepRecent: Number.isFinite(keepRecent) ? keepRecent : 512 })
  },

  // --- profile (device-local) --------------------------------------------
  // Stored in localDb as { displayName, avatarBlob?, avatarHash?, avatarType?,
  // updatedAt, v }. The avatar bytes live in the content blob store (not inline);
  // get/set resolve them back to a data URL so the UI is unchanged.
  'profile:get': async (_args, ctx) => {
    const row = await ctx.localDb.get('profile')
    if (!row) return null
    const p = row.value
    const out = { displayName: p.displayName, updatedAt: p.updatedAt, v: p.v }
    const avatar = await resolveAvatarAwait(ctx, p) // own blob is local -> fast
    if (avatar) out.avatar = avatar
    return out
  },

  'profile:set': async (args = {}, ctx) => {
    const { displayName } = args
    if (typeof displayName !== 'string' || !displayName.trim()) throw new Error('displayName required')
    const existing = (await ctx.localDb.get('profile'))?.value || {}
    const profile = { displayName: displayName.trim().slice(0, 64), updatedAt: Date.now(), v: 1 }
    // avatar: key absent -> preserve; null -> clear; data URL -> store in the
    // blob store (deduped by content hash so re-saving the same image, or a
    // name-only edit, does not append new bytes).
    if (Object.prototype.hasOwnProperty.call(args, 'avatar')) {
      if (args.avatar) {
        const parsed = parseDataUrl(args.avatar)
        if (!parsed || !parsed.base64) throw new Error('avatar must be a base64 data URL')
        const bytes = b4a.from(parsed.data, 'base64')
        if (bytes.length > AVATAR_MAX_BYTES) throw new Error('avatar too large')
        const hash = blobHash(bytes)
        let ref = (await ctx.localDb.get('blobref:' + hash))?.value
        if (!ref) { const put = await ctx.blobs.put(bytes); ref = { key: put.key, id: put.id, type: parsed.mime }; await ctx.localDb.put('blobref:' + hash, ref) }
        profile.avatarBlob = { key: ref.key, id: ref.id }; profile.avatarHash = hash; profile.avatarType = ref.type
        avatarCache.set(hash, String(args.avatar)) // warm cache with the exact bytes we were handed
      }
      // else (avatar null): leave the avatar fields off -> cleared.
    } else if (existing.avatarBlob) {
      profile.avatarBlob = existing.avatarBlob; profile.avatarHash = existing.avatarHash; profile.avatarType = existing.avatarType
    } else if (existing.avatar) {
      profile.avatar = existing.avatar // legacy inline passthrough
    }
    await ctx.localDb.put('profile', profile)
    // ...and to this person's OTHER phones, so a rename here does not leave them
    // publishing the old name and the household seeing whichever was touched last.
    // Best-effort and not awaited-for-failure: an unlinked phone has no personal
    // base and this is a no-op, which is exactly today's behaviour.
    putProfileRecord(ctx, profile).catch(() => {})
    await publishMember(ctx) // push updated name/avatar-ref to the roster
    const out = { displayName: profile.displayName, updatedAt: profile.updatedAt, v: 1 }
    const avatar = await resolveAvatarAwait(ctx, profile)
    if (avatar) out.avatar = avatar
    return out
  },

  // --- identity + members -------------------------------------------------
  'identity:get': async (_args, ctx) => ({ pubkey: pubkeyHex(ctx) }),

  // Publish our roster row to a group (call after join once writable; the UI
  // retries until it lands). Returns whether the base was writable.
  'member:publish': async ({ groupId }, ctx) => ({ published: await publishMember(ctx, groupId) }),

  // The roster, minus anyone the owner evicted (space.evicted), anyone who left
  // (row.left) and any tombstoned row. See listWire.isMemberVisible.
  'member:getAll': async ({ groupId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    const out = []
    const self = pubkeyHex(ctx)
    // The proof currently published on OUR row, if any. Kept as the value rather
    // than a boolean: "is there a proof" cannot tell a correct one from one this
    // device published under a previous identity, before it was paired.
    let minePublishedProof = null
    // Raw rows for adoptProfileFromMyOtherDevice: it needs the avatar REFERENCE
    // fields, and `out` carries a resolved data URL instead. Cheap - same pass.
    const raw = []
    for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) {
      if (value && value.pubkey === self && value.identityProof) minePublishedProof = value.identityProof
      if (!isMemberVisible(value, meta)) continue
      raw.push(value)
      // identityProof + updatedAt are carried only so collapseMembers can verify
      // and order; it strips both before the UI sees the row. Tim's call: the
      // members list shows people, never hardware.
      out.push({
        pubkey: value.pubkey,
        displayName: memberName(value),
        avatar: resolveAvatarCached(ctx, value),
        identityProof: value.identityProof,
        updatedAt: value.updatedAt,
      })
    }
    // If our own row predates this feature it carries no proof, and nothing else
    // would ever add one - and if it carries one from before this phone was paired,
    // that is worse than none. Cheap because the stream above already told us.
    backfillIdentityProof(ctx, groupId, minePublishedProof)
    // A phone you just linked should already be you. STOPGAP until the profile
    // moves to personal scope - see the comment on the function.
    adoptProfileFromMyOtherDevice(ctx, raw)
    // And put this device's profile on the PERSON, so a later rename on either
    // phone reaches the other. Hangs off the same call as the two above for the
    // same reason: it needs a moment that recurs but is not a timer.
    seedPersonalProfile(ctx)
    // Two phones of one person become one row. Rows with no verified proof are
    // never merged - see src/memberIdentity.js for why that rule has no exception.
    return await collapseMembers(out)
  },

  // Remove a member from the space, or put one back. Owner only, and enforced
  // TWICE: here for a clear error, and deterministically in apply, where the
  // existing `space` rule accepts an update only from the established owner - so
  // a forged eviction from a non-owner is dropped identically on every peer.
  //
  // `evicted` is a revocable map, never a tombstone (a tombstone would trip the
  // no-resurrection rule and make a re-invited member permanently unrosterable),
  // which is what makes member:restore possible at all.
  //
  // This HIDES a member; it does not revoke them. The device stays an admitted
  // Autobase writer and can still read the space. Real revocation is a separate
  // T3 (proposals/2026-07-13-space-member-eviction.md, open question 2).
  'member:remove': async ({ groupId, pubkey }, ctx) => setEvicted(ctx, groupId, pubkey, true),
  'member:restore': async ({ groupId, pubkey }, ctx) => setEvicted(ctx, groupId, pubkey, false),

  // Arm hard revocation (owner only, one way). Until this is called, removal only
  // HIDES a member; after it, removal also cuts the device off from writing.
  'space:armRevocation': async ({ groupId }, ctx) => armRevocation(ctx, groupId),

  // Can this space be armed yet, and if not, who is holding it up? Drives the UI so
  // the owner sees "3 of 4 members have updated" rather than a bare error.
  //
  // ALSO SELF-HEALS THE WRITER BINDING. apply only stamps `_w` (the authoring writer
  // core) onto a member row while the space is ARMED, so every row written BEFORE
  // arming has no binding - and a removal then silently degrades to hide-only, with
  // nothing to revoke. (Found exactly that way on-device: armed a space whose member
  // had joined earlier, removed them, and their writes still landed.) So once armed,
  // each device re-publishes its OWN row until it carries a binding. Same shape as
  // the existing "republish until it lands" retry in the UI.
  'space:revocationStatus': async ({ groupId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    const rows = []
    for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) if (value) rows.push(value)
    const evicted = Object.keys(meta?.evicted || {})
    const active = rows.filter((r) => r.pubkey && !evicted.includes(r.pubkey) && r.deleted !== true && r.left !== true)
    const missing = active.filter((r) => !(Array.isArray(r.caps) && r.caps.includes(REVOKE_CAP)))
    const armed = meta?.revokeV1 === true

    const me = pubkeyHex(ctx)
    const mine = rows.find((r) => r.pubkey === me)
    // BOUND MEANS "names the key we write with NOW", not merely "has a binding".
    //
    // It used to test `typeof mine._w === 'string'`, which was fine while a writer
    // key could never change. It can now: re-pairing a removed phone rotates it
    // (proposals/2026-07-30-repairing-a-removed-phone.md). A stale `_w` naming the
    // OLD, already-revoked key would then sail through a presence check, the
    // republish would never fire, and a later removal would revoke a dead key and
    // report success - a removal silently degraded to hide-only, which is the exact
    // failure this retry exists to prevent.
    //
    // Only answerable for OURSELVES: `base.local.key` is this device's writer core,
    // and there is no equivalent for anyone else's row. `unbound` below therefore
    // still uses presence for other members, which is the best available there.
    const myWriter = localWriterHex(base)
    const bound = !!(mine && typeof mine._w === 'string' && (!myWriter || mine._w === myWriter))
    if (armed && mine && !bound) publishMember(ctx, groupId).catch(() => {})

    // CATCH UP LATER CAPABILITIES ON AN ALREADY-ARMED SPACE, or they are unreachable.
    //
    // The Turn-on control disappears once a space is armed - correctly, it is one
    // way - so nothing ever calls armRevocation again. Any capability added AFTER a
    // space was armed would therefore never turn on for it, no matter how long
    // everyone waited or how many times they updated. promoteV1 was the first to hit
    // this and it would have been silently unreachable on every existing space.
    //
    // Owner-only, best-effort and idempotent: armRevocation itself re-checks the
    // gate, and it only ever ADDS a flag once every member advertises the capability.
    // canManage, not `meta.owner === me`: the owner's other phone may run the
    // catch-up too. It can only ever ADD promoteV1 - reaching here at all means
    // revokeV2 is already on - and armRevocation re-checks the capability gate.
    //
    // NOW ARMS revokeV1 TOO, so nobody is asked. See
    // proposals/2026-07-31-arming-should-not-be-a-user-decision.md.
    //
    // WHY THE SPLIT WAS NEVER PRINCIPLED: revokeV2 and promoteV1 have turned
    // themselves on here with no confirm and no copy since PR #150. Only revokeV1
    // still demanded a dialog, because it shipped first, when the capability gate was
    // new and not yet trusted. Two capabilities later it is trusted completely, and
    // the gate - "every member advertises support" - is the whole safety property. It
    // is computed from replicated state and is not something a person can evaluate,
    // so asking them to confirm it was theatre with a real cost: the control that
    // gates whether your OWN other phone can manage a space was named after removals
    // and nothing connected the two. Tim, 2026-07-31: "the Stronger Removal language
    // doesn't make sense to me ... I don't think the regular user will understand it."
    //
    // ORDERING TRAP, and it is silent if you get it wrong: allMembersSupportCap
    // returns FALSE on an EMPTY row set (listWire.js), so a freshly created space
    // whose own member row has not landed yet does not arm. That is correct rather
    // than a race to defeat - this runs on every roster refresh, so the next call
    // once the row is applied arms it. Do NOT "fix" it by dropping the empty check.
    const canManage = await canActAsOwner(ctx, base, meta)
    const wantsFirstArm = !armed && allMembersSupportRevoke(rows, evicted)
    const wantsCatchUp = armed && (meta.revokeV2 !== true || meta.promoteV1 !== true) &&
      (allMembersSupportSelfRevoke(rows, evicted) || allMembersSupportPromote(rows, evicted))
    // The FIRST arming is still the owner device's alone: canActAsOwner needs
    // revokeV2, and revokeV2 implies revokeV1, so a linked phone cannot reach
    // wantsFirstArm. That is not a gap to close - an un-armed space is exactly the one
    // whose peers would drop the write. armRevocation enforces it either way.
    if ((wantsFirstArm && meta?.owner === me) || (wantsCatchUp && canManage)) {
      armRevocation(ctx, groupId).catch(() => {})
    }

    return {
      armed,
      name: shownText(meta?.name),
      isOwner: canManage,
      canArm: allMembersSupportRevoke(rows, evicted),
      total: active.length,
      ready: active.length - missing.length,
      waitingOn: missing.map(memberName),
      // Who can actually be hard-revoked yet. A member that has not been online since
      // arming has no binding, so removing them only HIDES them - the UI should not
      // promise more than that.
      unbound: active.filter((r) => typeof r._w !== 'string').map(memberName),
    }
  },

  // The removed members, so the owner can put one back. Restore has to be reachable
  // from the UI: an evicted pubkey stays evicted even if that device re-joins with a
  // fresh invite (only the owner can write the `space` row, so the joiner cannot
  // clear its own eviction). Without this the removal would be one-way in practice,
  // whatever the data model allows.
  'member:getRemoved': async ({ groupId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    const ev = (meta && meta.evicted) || {}
    if (!Object.keys(ev).length) return []
    const out = []
    for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) {
      if (value && value.pubkey && ev[value.pubkey]) out.push({ pubkey: value.pubkey, displayName: memberName(value), avatar: resolveAvatarCached(ctx, value), at: ev[value.pubkey].at || 0 })
    }
    return out
  },

  // Leave a space. Self only: retires our OWN roster row with an additive `left`
  // flag, which the owner-scoped member rule already permits (and which nobody
  // else could write for us), then drops the space locally. Revocable: rejoining
  // republishes the row without `left`.
  //
  // Best-effort ordering: the flag has to replicate to a peer BEFORE we tear the
  // group down, else we vanish locally while staying in everyone else's roster.
  // Same grace the owner's space:delete uses for its tombstone.
  // A device that was never admitted CANNOT append, so the retract throws
  // `Not writable` and, before this, the whole method threw with it - leaving the
  // user trapped in a dead space they could not remove. Found on the TCL
  // 2026-07-28 trying to leave a space joined from an invite nobody hosts, which
  // is the exact state the 2026-07-28 user report describes.
  //
  // There is nothing to retract in that case: an unadmitted device never published
  // a roster row, so no peer has ever seen it as a member. Dropping it locally IS
  // the complete departure. `retracted` says which of the two happened.
  'space:leave': async ({ groupId }, ctx) => {
    const base = ctx.bases.get(groupId)
    let retracted = false
    if (base && base.writable) {
      const mine = await readRow(base, memberKey(pubkeyHex(ctx)))
      await putRow(ctx, groupId, memberKey(pubkeyHex(ctx)), { ...(mine || {}), left: true })
      retracted = true
    }
    // LEAVING IS PER PERSON, so retract the record before forgetting locally. If it
    // stayed on the personal base, apply would mirror it straight back and this phone
    // would rejoin the space it just left - a leave button that undoes itself. See
    // proposals/2026-07-31-your-spaces-follow-you.md, "the lifecycle".
    await delSpaceRecord(ctx, groupId)
    await dropSpace(ctx, groupId, { grace: base ? SPACE_DELETE_GRACE_MS : 0 })
    return { ok: true, retracted }
  },

  // WHICH SPACES THIS PERSON IS IN, announced to their other phones.
  //
  // Shaped after `device:announceSpaceWriters` below, and for the same reason: the
  // thing being announced becomes true at a moment the pairing handshake has long
  // passed. collectGroups/seedGroups already carry spaces across, but only inside the
  // handshake, so a space created afterwards was never going to arrive.
  //
  // IDEMPOTENT AND BEST-EFFORT. putSpaceRecord is a last-writer-wins put on a key
  // derived from the groupId, so re-announcing is free; it returns false rather than
  // throwing when this device is not a personal-base writer yet, which is the routine
  // case immediately after linking.
  'device:announceSpaces': async (_args, ctx) => {
    if (!DEVICE_LINK_ENABLED) return { ok: false, announced: 0, why: 'not-enabled' }
    let announced = 0
    for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
      if (!value || !value.groupId || !value.groupKey) continue
      if (await putSpaceRecord(ctx, value)) announced++
    }
    _dlTrace('dl:announceSpaces', { announced })
    return { ok: announced > 0, announced }
  },

  // --- device linking (SLICE 1, dark) --------------------------------------
  // The only device-link surface for now: does the engine come up, and what
  // identity does it derive. Read-only, and returns `{ enabled: false }` on an
  // ordinary build so the UI can ask without caring whether the flag is on.
  //
  // Everything user-facing - pairing, the roster, the recovery phrase - is slices
  // 2 and 3. See proposals/2026-07-28-device-linking.md.
  'device:status': async (_args, ctx) => {
    if (!DEVICE_LINK_ENABLED) return { enabled: false }
    try {
      const dl = await getDeviceLink(ctx)
      return {
        enabled: true,
        identityPublicKey: dl.identityPublicKeyHex,
        personalBaseOpen: dl.isEnabled,
        // The roster is device-link's own; empty until a second device pairs.
        devices: await dl.listLinkedDevices().catch(() => []),
      }
    } catch (e) {
      // Never throw from a diagnostic: a broken device-link must not be able to
      // take down a method table the rest of the app depends on.
      return { enabled: true, error: e?.message ?? String(e) }
    }
  },

  // Hand the worklet the mnemonic the SHELL holds in secure storage (Keystore /
  // Keychain). Called once at boot, before anything touches device-link.
  //
  // The phrase never goes to localDb: the worklet keeps it in memory and the shell
  // owns the only copy at rest. `null` on a device that has never had one - the
  // engine mints it on first enable and the deviceLink:mnemonic event carries it
  // back to the shell to store.
  'device:provisionMnemonic': async ({ mnemonic, storeReadable = true }, _ctx) => {
    const had = provisionMnemonic(mnemonic, storeReadable)
    // `readable:false` is the interesting case and the reason this trace exists:
    // it means the phrase may still be sitting in a keystore we could not open, so
    // device linking refuses to start rather than minting a replacement identity.
    _dlTrace('dl:provisioned', { had, readable: storeReadable !== false })
    return { had, storeReadable: storeReadable !== false }
  },

  // Start pairing on the device that ALREADY has the identity (the "primary").
  // Returns a link to show as a QR / copy. Short-lived by design - device-link
  // expires the session - and `enable()` first, because a personal base has to
  // exist before another device can be admitted to it.
  'device:startPairing': async (_args, ctx) => {
    const dl = await getDeviceLink(ctx)
    if (!dl.isEnabled) await dl.enable()
    _dlTrace('dl:startPairing:called')
    const invite = await dl.startPairing()
    // Build the link OURSELVES from the session snapshot rather than using
    // device-link's `invite.url`. Its default is `peerloom://pair?...`, which is
    // not a scheme this app is registered for and not what our parser accepts -
    // so a link built there could be shown and never open anything.
    return {
      url: buildPairLink({
        topic: invite.topicHex,
        handshake: invite.handshakeHex,
        identity: invite.identityHex,
        expiresMs: invite.expiresAt,
        v: invite.v,
      }),
      expiresAt: invite.expiresAt,
    }
  },

  // The question on the phone that already has the account, and the number on both
  // (LinkConfirm in App.jsx). `confirm` is the open question, `number` is what the new
  // phone shows. Read when the page was loaded again; never starts device-link.
  'device:pairingStatus': async () => {
    const dl = currentDeviceLink()
    const { confirm = null, number = null } = dl ? dl.getPairingStatus() : {}
    return { confirm, number }
  },

  // The person's answer to `pairingConfirm`. No closes the link for good.
  'device:answerPairing': async ({ id, yes }, ctx) => {
    const dl = await getDeviceLink(ctx)
    return { ok: await dl.answerPairing(id, yes === true) }
  },

  'device:cancelPairing': async (_args, ctx) => {
    const dl = await getDeviceLink(ctx)
    dl.cancelPairing()
    return { ok: true }
  },

  // The NEW device consumes the link. On success it holds the same identity, is a
  // writer on the personal base, and - via the group plugin - has been seeded
  // with every space the primary is in and granted write on them.
  //
  // Deliberately NOT wrapped in a timeout here: device-link expires its own
  // session, and a UI timeout on top would report failure while the handshake was
  // still in flight.
  //
  // The other phone asks first and shows `phoneName` there. Returns
  // { cancelled: true } when the person cancels on this phone.
  'device:consumePairLink': async ({ url, phoneName }, ctx) => {
    const dl = await getDeviceLink(ctx)
    const parsed = parsePairLink(String(url || ''))
    _dlTrace('dl:consumePairLink:parsed', { ok: parsed.ok, error: parsed.error })
    if (!parsed.ok) throw new Error('that does not look like a PearList device link')
    setPhoneName(phoneName)
    try {
      await dl.consumePairLink(parsed)
    } catch (e) {
      // The failure mode that stalled 2026-07-28 was a consume that never
      // resolved OR rejected quietly. Trace both outcomes.
      _dlTrace('dl:consumePairLink:failed', { err: e?.message })
      if (e?.code === 'stopped') return { cancelled: true }
      if (/expired/.test(e?.message)) throw new Error('that link ran out. Tap Pair on your other phone for a new one')
      throw e
    } finally {
      ctx.emit('pairingNumber', { number: null })
    }
    _dlTrace('dl:consumePairLink:ok')
    return { ok: true, identityPublicKey: dl.identityPublicKeyHex }
  },

  'device:list': async (_args, ctx) => {
    const dl = await getDeviceLink(ctx)
    return await dl.listLinkedDevices()
  },

  // Renames THIS device, and only this device. Not a limitation of the IPC - it
  // is what deviceMeta is: a self-attested row, so `decideDeviceMetaPut` checks
  // the op's author against the row's writerKey and drops anything else. A phone
  // naming another phone is rejected by the merge rule, so offering it would be a
  // button that silently does nothing.
  //
  // TOOK A writerKey UNTIL 2026-07-29 and passed it as the FIRST argument to
  // `setDeviceNickname(nickname)`, which takes one. So the nickname was set to
  // the writer key - a 64-char hex string - and the real nickname was dropped.
  // Nothing caught it because no UI could reach this method (see the roster sheet
  // in App.jsx, added the same day).
  // `ok` is now the REAL result, not a constant. It used to hard-code true, which
  // became a lie once revocation existed: a device removed from the account is no
  // longer writable, so the rename was refused while the UI closed as if it had
  // worked. Seen on hardware 2026-07-29 from the revoked side. `writable` lets the
  // UI say WHY rather than just failing quietly.
  'device:setNickname': async ({ nickname }, ctx) => {
    const dl = await getDeviceLink(ctx)
    const saved = await dl.setDeviceNickname(String(nickname || ''))
    const writable = typeof dl.isWritable === 'function' ? dl.isWritable() : true
    return { ok: !!saved, writable }
  },

  // Takes a device off the roster AND revokes its writer key on the personal base.
  // Read what this does and does not do before writing copy for it, because the
  // obvious reading is still too generous:
  //
  //   it does     drop the deviceMeta row and leave a `deviceMetaHidden:`
  //               tombstone, so the device stops appearing on every device that
  //               applies the op
  //   it does     revoke the device's writer key on the PERSONAL base, as of
  //               peerloom-device-link PR #6, so it can no longer write there and
  //               cannot be silently re-admitted by a replayed addWriter
  //   it does     revoke it in each SHARED SPACE that is armed for revokeV2 and has
  //               a writer binding for it, taking ownership first where the removed
  //               phone owned the space. Best-effort per space, reported in
  //               `spaces`. (This paragraph said "NOT built yet" until 2026-07-30,
  //               months after revokeDeviceFromSpaces below started doing it. The
  //               removal confirm was written off that stale text and inherited the
  //               error - see device:removalPreview.)
  //   it does NOT stop the device READING. Core replicates to anyone holding the
  //               topic and key, and the removed phone has both on disk. Cutting
  //               reads off means a new space (DECISIONS.md 2026-07-28).
  //   it does NOT un-know the recovery phrase.
  //   it does NOT reach a space that is unarmed, that this phone cannot write to,
  //               or where the removed phone never wrote while armed.
  //
  // So the honest promise is "off your device list, it can no longer write to your
  // own account, and it is cut off from the shared spaces that were ready" - with
  // the count, never a clean sweep. Do not let the copy round that up in either
  // direction. Telling someone a lost phone has been shut out when it has not is
  // the worst possible thing to be wrong about on this screen; telling them it has
  // NOT been when it has sends them to rebuild spaces they did not need to.
  //
  // Returns device-link's own { hidden, revoked, self? } verbatim rather than a flat
  // ok:true, because those can differ - a revocation that would leave no indexer is
  // skipped, and removing the phone you are holding is refused - and the UI needs to
  // be able to say which happened.
  // What removing this device WOULD do to the shared spaces, so the confirm can
  // say it before the user commits. Read-only: it runs the same
  // `spaceRevokeBlocker` predicate the removal itself runs, so the two cannot
  // disagree the way they did before 2026-07-30.
  //
  // `ready` is deliberately a FLOOR, not a promise: the owner-transfer step can
  // still fail at removal time and is not predictable from here, so the confirm
  // says what will be attempted and the result message says what landed.
  'device:removalPreview': async ({ writerKey }, ctx) => {
    const none = { ready: 0, total: 0 }
    try {
      const dl = await getDeviceLink(ctx)
      const rows = await dl.listLinkedDevices().catch(() => [])
      const row = rows.find((r) => r && r.writerKey === String(writerKey || ''))
      const appPubkey = row && typeof row.appPubkey === 'string' ? row.appPubkey : null
      // No mapping means this device predates appPubkey being recorded
      // (device-link PR #7), so nothing space-side can be aimed at it.
      if (!appPubkey || appPubkey === pubkeyHex(ctx)) return none
      let ready = 0; let total = 0
      for (const [, base] of ctx.bases) {
        total++
        try { if (!(await spaceRevokeBlocker(ctx, base, appPubkey))) ready++ } catch {}
      }
      return { ready, total }
    } catch {
      // A preview that cannot be computed must not block the removal. The caller
      // falls back to the cautious wording.
      return none
    }
  },

  // Re-pairing a phone that was REMOVED, second half. Announces this device's
  // per-space writer key so the other phone re-grants it.
  //
  // WHY IT IS A SEPARATE STEP and not part of pairing: at handshake time this
  // device is not yet a writer on the personal base - it becomes one only once the
  // primary's addWriter replicates back - so it cannot append anything then. And
  // `seedGroups` SKIPS a space the device is already in, which is right (joining
  // twice would mount a second base) but leaves a re-paired phone in the space with
  // a revoked writer key and no way to say so.
  //
  // Shared spaces need no protocol change for this: they keep no denylist, so an
  // ordinary addWriter re-admits (test/readmission.test.js). The op below is the
  // existing `deviceGroupWriter`, whose apply branch has been in device-link since
  // it was written with nothing producing it.
  'device:announceSpaceWriters': async (_args, ctx) => {
    const dl = await getDeviceLink(ctx)
    if (!dl.isEnabled) return { ok: false, announced: 0, why: 'not-enabled' }
    // Only meaningful once the personal base will accept our writes.
    if (!dl.isWritable()) return { ok: false, announced: 0, why: 'not-writable' }
    let announced = 0
    for (const [groupId, base] of ctx.bases) {
      const w = localWriterHex(base)
      if (!w) continue
      try { if (await dl.announceGroupWriter(groupId, w)) announced++ } catch {}
    }
    _dlTrace('dl:announceSpaceWriters', { announced })
    return { ok: true, announced }
  },

  // Move this phone to a fresh writer key on the personal base.
  //
  // Exposed for the "set this phone up again" path and for diagnosis. The normal
  // route is automatic: consumePairLink rotates when it detects a RE-pair, because
  // a removed phone's old key is refused forever and the grant would fail silently.
  'device:rotateLocalWriter': async (_args, ctx) => {
    const dl = await getDeviceLink(ctx)
    if (!dl.isEnabled) throw new Error('device linking is not set up on this phone')
    const before = dl.personalBase ? b4a.toString(dl.personalBase.local.key, 'hex') : null
    const after = await dl.rotateLocalWriter()
    _dlTrace('dl:rotateLocalWriter', { before: before && before.slice(0, 8), after: after && after.slice(0, 8) })
    return { ok: !!after, before, after }
  },

  'device:remove': async ({ writerKey }, ctx) => {
    const dl = await getDeviceLink(ctx)
    const res = await dl.removeDevice(String(writerKey || ''))
    const spaces = res?.appPubkey ? await revokeDeviceFromSpaces(ctx, res.appPubkey) : { revoked: 0, blocked: [] }
    _dlTrace('dl:removeDevice', {
      hidden: !!res?.hidden, revoked: !!res?.revoked, self: !!res?.self,
      mapped: !!res?.appPubkey, spacesRevoked: spaces.revoked, spacesBlocked: spaces.blocked.length,
      // Whether the removal also moved us off the base the removed phone can read,
      // and if not, why not. Silence here is the failure mode the rotation proposal
      // calls out: a device that quietly did NOT rotate looks identical to one that
      // did, and the difference is whether a removed phone keeps reading everything.
      rotated: !!res?.rotated?.rotated, rotateWhy: res?.rotated?.why || null,
    })
    return { ok: !!(res && (res.hidden || res.revoked)), ...res, spaces }
  },

  // --- backup export / import ----------------------------------------------
  // A file is the one way out that needs no peer. See src/spaceBackup.js for the
  // format and for why it is deliberately unsigned.

  // EVERY space on this device, as one JSON document. Not just the one on screen:
  // "back up my lists" means the phone, and a one-space file silently leaves the
  // others unprotected (Tim, 2026-07-28).
  //
  // Reads only; appends nothing, so a space this device cannot WRITE to is still
  // exported - which is exactly the space someone most needs to get lists out of.
  // One failing space must not take the whole backup down with it either: a
  // half-mounted or unreadable space is skipped, and the rest still saves.
  //
  // `learnedAisles` and `customAisles` come IN from the UI: they live in the
  // WebView's localStorage (a personal shopping habit, not household data), which
  // the worklet cannot read. Saved templates DO live in localDb, so they are read
  // here. All three are device-local and were lost silently by a wipe until now.
  'backup:export': async ({ learnedAisles, customAisles } = {}, ctx) => {
    const byGroup = (customAisles && typeof customAisles === 'object') ? customAisles : {}
    const spaces = []
    for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
      if (!value || !value.groupId) continue
      const base = ctx.bases.get(value.groupId)
      if (!base) continue
      try {
        await base.update()
        const meta = await readRow(base, 'space')
        // The signed `space` row is the household's name for it; groups:joined is
        // what the invite said. Prefer the shared one, fall back to the local one -
        // an unadmitted device has only ever seen the second.
        const name = (meta && meta.name) || value.name || 'Space'
        const lists = []
        for await (const { value: l } of base.view.createReadStream(LIST_RANGE)) {
          if (!l || l.deleted) continue
          const items = []
          const seenCrews = new Set()
          for await (const { value: it } of base.view.createReadStream(itemRange(l.id))) {
            if (!it || it.deleted) continue
            if (it.crew) {
              if (seenCrews.has(it.crew)) continue
              seenCrews.add(it.crew)
            }
            items.push(it)
          }
          lists.push({ name: l.name, kind: l.kind, notifyOnComplete: l.notifyOnComplete, color: l.color, pinned: l.pinned, labels: l.labels, items })
        }
        spaces.push({ name, customAisles: byGroup[value.groupId], lists })
      } catch { continue }
    }

    const at = Date.now()
    const doc = buildBackup({ spaces, templates: await readTemplates(ctx), learnedAisles, exportedAt: at })
    const lists = doc.spaces.reduce((n, sp) => n + sp.lists.length, 0)
    const items = doc.spaces.reduce((n, sp) => n + sp.lists.reduce((m, l) => m + l.items.length, 0), 0)
    // Pretty-printed on purpose: the file is meant to be openable, and readable,
    // by the person whose groceries are in it.
    return {
      json: JSON.stringify(doc, null, 2),
      filename: backupFilename(at),
      counts: {
        spaces: doc.spaces.length,
        lists,
        items,
        templates: (doc.templates || []).length,
        learnedAisles: Object.keys(doc.learnedAisles || {}).length,
      },
    }
  },

  // Import into BRAND NEW spaces that this device founds, never into existing
  // ones. That is a deliberate limit, not an oversight: merging a file into a live
  // shared space is a sync problem (which rows are the same row?), and getting it
  // wrong would duplicate a household's whole list rather than fail visibly. New
  // spaces are always safe, and re-inviting the household is two taps.
  'backup:import': async ({ jsonString }, ctx) => {
    const parsed = parseBackup(jsonString) // throws a human-readable reason
    const created = []
    for (const sp of parsed.spaces) {
      const { groupId } = await ctx.createGroup({ name: sp.name })
      // Claim ownership immediately, same as the UI does after group:create: the
      // first signed `space` write wins, and this device is the only one here.
      await putRow(ctx, groupId, 'space', { owner: pubkeyHex(ctx), name: sp.name, createdAt: Date.now() })

      for (const l of sp.lists) {
        const listId = newEntityId()
        await putRow(ctx, groupId, listKey(listId), {
          id: listId, name: l.name, kind: normalizeKind(l.kind), assignee: null,
          createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false,
          // A user's own setting for this list, so it is restored. Normalized
          // here because the file may have been hand-edited.
          ...(normalizeNotifyMode(l.notifyOnComplete) ? { notifyOnComplete: normalizeNotifyMode(l.notifyOnComplete) } : {}),
          ...(normalizeColor(l.color) !== 'default' ? { color: normalizeColor(l.color) } : {}),
          ...(isPinned(l) ? { pinned: true } : {}),
          ...(normalizeLabels(l.labels).length ? { labels: normalizeLabels(l.labels) } : {}),
        })
        for (const e of l.items) {
          const itemId = newEntityId()
          const repeat = normalizeRepeat(e.repeat)
          await putRow(ctx, groupId, itemKey(listId, itemId), {
            id: itemId, listId, text: String(e.text ?? ''), qty: Number.isFinite(e.qty) ? e.qty : 1,
            checked: e.checked === true, createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false,
            ...(e.category ? { category: e.category, ...(e.catBy ? { catBy: String(e.catBy) } : {}) } : {}),
            ...(e.ord ? { ord: e.ord } : {}),
            ...(e.note ? { note: e.note } : {}),
            ...(e.url ? { url: e.url } : {}),
            // normalizeRepeat is the one gate on an unknown value from the file,
            // and it returns null rather than throwing. lastDoneAt only means
            // anything alongside a repeat, and that is the only case that reads
            // it: effectiveChecked derives a recurring item's done-state from it,
            // ignoring `checked` entirely.
            ...(repeat ? { repeat } : {}),
            ...(repeat ? repeatRefinement(repeat, e.repeatEvery, e.repeatDays, e.repeatFrom) : {}),
            ...(repeat && Number.isFinite(e.lastDoneAt) ? { lastDoneAt: e.lastDoneAt } : {}),
          })
        }
      }
      // The space's own hand-made aisle names ride back out with the id they now
      // belong to: the UI writes them to localStorage keyed by groupId, and the
      // NEW id is only known here. Matching them up by index in the caller would
      // break the moment an empty space is skipped.
      created.push({ groupId, name: sp.name, customAisles: sp.customAisles || [] })
    }

    // Saved lists are device-local (localDb), so they are restored here. MERGE,
    // never overwrite: a name that already exists on this device keeps what is
    // already there. An import must not be able to quietly rewrite a template the
    // user has since changed - and on the main case, a fresh phone, there is
    // nothing to collide with.
    let templatesAdded = 0
    if (parsed.templates.length) {
      const existing = await readTemplates(ctx)
      const taken = new Set(existing.map((t) => String(t.name || '').toLowerCase()))
      const next = existing.slice()
      for (const t of parsed.templates) {
        if (next.length >= TEMPLATES_CAP) break
        const norm = String(t.name || '').toLowerCase()
        if (taken.has(norm)) continue
        taken.add(norm)
        next.push({ id: newEntityId(), name: t.name, kind: normalizeKind(t.kind), entries: t.entries, savedAt: Date.now(), updatedAt: Date.now() })
        templatesAdded++
      }
      if (templatesAdded) await writeTemplates(ctx, next)
    }
    // Deliberately NOT recordRecent'd, for the same reason template:apply is not:
    // the autosuggest corpus learns what you TYPE, and an import would dump a
    // whole household's history into it at once.
    // learnedAisles goes back to the UI to write: it lives in the WebView's
    // localStorage, which the worklet cannot touch.
    return { spaces: created, learnedAisles: parsed.learnedAisles, counts: { ...parsed.counts, templates: templatesAdded } }
  },

  // --- donation reminder (device-local) ----------------------------------
  // Suite pattern: nudge once after 2 weeks of use. Tracks first use + whether
  // shown. The UI additionally gates this off on iOS (App Store 3.1.1).
  'donation:status': async (_args, ctx) => {
    let row = (await ctx.localDb.get('donateReminder'))?.value
    if (!row) { row = { firstUseAt: Date.now(), shown: false }; await ctx.localDb.put('donateReminder', row) }
    const FOURTEEN_DAYS = 14 * 24 * 60 * 60 * 1000
    return { due: !row.shown && (Date.now() - row.firstUseAt >= FOURTEEN_DAYS), shown: !!row.shown, firstUseAt: row.firstUseAt }
  },
  'donation:dismiss': async (_args, ctx) => {
    const row = (await ctx.localDb.get('donateReminder'))?.value || { firstUseAt: Date.now() }
    row.shown = true
    await ctx.localDb.put('donateReminder', row)
    return { ok: true }
  },

  // --- connection ---------------------------------------------------------

  // The off-LAN relay toggle ("Connect Anywhere"), device-local and never synced.
  // The swarm's relayThrough function reads the cached value live on every dial,
  // so flipping it applies to the next connection with no reconnect. See
  // proposals/2026-07-23-blind-relay-adoption.md.
  'relay:get': async () => ({ useRelay: relay.getUseRelay(), configured: !!relay.RELAY_PUBLIC_KEY }),
  // Whether the relay is actually doing anything, which is otherwise invisible:
  // a relayed connection looks exactly like a direct one from up here. NOTE the
  // counters live on hyperdht's SERVER side (lib/server.js), so they climb on the
  // peer that ACCEPTED a relayed connection, not on the one that asked for it.
  // In a two-device test, read both phones.
  'relay:stats': async (_args, ctx) => {
    const dht = ctx.swarm && ctx.swarm.dht
    const stats = (dht && dht.stats) || {}
    return {
      useRelay: relay.getUseRelay(),
      relaying: { attempts: 0, successes: 0, aborts: 0, ...(stats.relaying || {}) },
      punches: { consistent: 0, random: 0, open: 0, ...(stats.punches || {}) },
      connections: (ctx.swarm && ctx.swarm.connections && ctx.swarm.connections.size) || 0,
      randomized: !!(dht && dht.randomized),
      relayDials: relay.relayDialCount(),
      lastDirectFailure: relay.lastDirectFailure(),
      lastFailedDial: relay.lastFailedDial(),
    }
  },
  'relay:set': async ({ on }, ctx) => {
    const useRelay = relay.setUseRelay(on)
    await ctx.localDb.put(relay.PREF_KEY, { useRelay })
    return { useRelay }
  },

  // --- blind seeder backup (src/seeders.js) ---------------------------------
  // Pair with a seeder from its link, then list it on our member row in every
  // space so the other members back up to it too.
  'seeder:pair': async ({ link }, ctx) => {
    if (typeof link !== 'string' || !link.trim()) throw new Error('Paste the link the seeder shows')
    const s = seeders.getSeeding(ctx.engine)
    s.start()
    const { seederKey } = await s.pair(link.trim())
    await publishMember(ctx)
    s.sweep().catch(() => {})
    return { seederKey }
  },
  // Seeders this phone paired with plus any another member still lists, each
  // with the spaces that back up to it. A seeder nobody lists any more and this
  // phone is not paired with is left out.
  'seeder:list': async (_args, ctx) => {
    const s = seeders.getSeeding(ctx.engine)
    const names = await spaceNames(ctx)
    const out = new Map()
    for (const p of await s.paired()) out.set(p.seederKey, { seederKey: p.seederKey, pairedAt: p.pairedAt, paired: true, spaceNames: [] })
    for (const [groupId, base] of ctx.bases) {
      for (const k of await seeders.seedersOfSpace(base).catch(() => [])) {
        if (!out.has(k)) out.set(k, { seederKey: k, pairedAt: null, paired: false, spaceNames: [] })
        out.get(k).spaceNames.push(names.get(groupId) || 'Space')
      }
    }
    return [...out.values()].map((x) => ({ ...x, spaces: x.spaceNames.length }))
  },
  // Stop using a seeder: take it off our member rows, then ask it to drop each
  // space nobody else still backs up there. The requests go in the background so
  // an offline seeder does not hold up the screen. Returns the spaces that keep
  // it because another member still lists it.
  'seeder:stop': async ({ seederKey }, ctx) => {
    if (typeof seederKey !== 'string' || !/^[0-9a-f]{64}$/.test(seederKey)) throw new Error('seederKey required')
    const s = seeders.getSeeding(ctx.engine)
    await s.forget(seederKey)
    await publishMember(ctx)
    const names = await spaceNames(ctx)
    const kept = []
    const drops = []
    for (const [groupId, base] of ctx.bases) {
      try { await base.update() } catch {}
      if ((await seeders.seedersOfSpace(base).catch(() => [])).includes(seederKey)) kept.push(names.get(groupId) || 'Space')
      else drops.push(b4a.toString(base.key, 'hex'))
    }
    for (const bootstrap of drops) s.drop(seederKey, bootstrap).catch(() => {})
    const dl = currentDeviceLink()
    if (dl && dl.personalBase && dl.personalBase.key && dl.isEncrypted && !dl.personalBase.closing) {
      s.drop(seederKey, b4a.toString(dl.personalBase.key, 'hex')).catch(() => {})
    }
    s.sweep().catch(() => {})
    return { stopped: true, dropping: drops.length, kept }
  },

  // --- saved list templates (device-local) ---------------------------------
  //
  // A template is a snapshot of a list's items kept on THIS phone, the same shape
  // of thing as the item:suggest recents: local, private, never synced. See
  // proposals/2026-07-23-saved-list-templates.md for why local rather than shared.
  //
  // What is snapshotted is the list's SHAPE, not its state: text, qty, aisle and
  // note-line order, never `checked`, never assignees, never who created it. So
  // starting a list from a template gives a fresh, all-unchecked list.

  'template:save': async ({ groupId, listId, name }, ctx) => {
    const base = viewFor(ctx, groupId)
    await base.update()
    const list = await readRow(base, listKey(listId))
    if (!list || list.deleted) throw new Error('list not found')

    const entries = []
    for await (const { value } of base.view.createReadStream(itemRange(listId))) {
      if (!value || value.deleted) continue
      entries.push({
        text: String(value.text ?? ''),
        qty: Number.isFinite(value.qty) ? value.qty : 1,
        ...(value.category ? { category: value.category, catBy: value.catBy } : {}),
        ...(typeof value.ord === 'string' && value.ord ? { ord: value.ord } : {}),
      })
      if (entries.length >= TEMPLATE_ITEMS_CAP) break
    }
    if (!entries.length) throw new Error('nothing to save: the list is empty')

    const title = String(name ?? list.name ?? '').trim() || 'Saved list'
    const templates = await readTemplates(ctx)
    // Re-saving under a name already used REPLACES it, so refreshing a template
    // after adding an item is one tap and does not leave two near-identical
    // entries behind. Matching is case-insensitive for the same reason.
    const norm = title.toLowerCase()
    const existing = templates.find((t) => String(t.name || '').toLowerCase() === norm)
    const row = {
      id: existing ? existing.id : newEntityId(),
      name: title,
      kind: normalizeKind(list.kind),
      entries,
      savedAt: existing?.savedAt || Date.now(),
      updatedAt: Date.now(),
    }
    const next = templates.filter((t) => t.id !== row.id)
    next.unshift(row)
    if (next.length > TEMPLATES_CAP) next.length = TEMPLATES_CAP
    await writeTemplates(ctx, next)
    return { id: row.id, name: row.name, count: entries.length, replaced: !!existing }
  },

  // Summaries only - the UI never needs every entry to render the picker, and a
  // 30 x 200 payload over IPC on every open would be silly.
  'template:list': async (_args, ctx) => {
    const templates = await readTemplates(ctx)
    return templates.map((t) => ({
      id: t.id, name: t.name, kind: t.kind, count: (t.entries || []).length, updatedAt: t.updatedAt,
    }))
  },

  'template:delete': async ({ id }, ctx) => {
    const templates = await readTemplates(ctx)
    const next = templates.filter((t) => t.id !== id)
    await writeTemplates(ctx, next)
    return { deleted: next.length !== templates.length }
  },

  // Create a NEW list from a template. Everything it writes is ordinary signed
  // list:/item: rows, so peers see a normal list appear - there is nothing about
  // it a peer could fail to understand, which is the whole point of keeping
  // templates device-local.
  'template:apply': async ({ groupId, id, name }, ctx) => {
    const templates = await readTemplates(ctx)
    const t = templates.find((x) => x.id === id)
    if (!t) throw new Error('template not found')

    const listId = newEntityId()
    await putRow(ctx, groupId, listKey(listId), {
      id: listId, name: String(name ?? t.name ?? '').trim() || t.name, kind: normalizeKind(t.kind),
      assignee: null, createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false,
    })
    for (const e of (t.entries || [])) {
      const itemId = newEntityId()
      await putRow(ctx, groupId, itemKey(listId, itemId), {
        id: itemId, listId, text: String(e.text ?? ''), qty: Number.isFinite(e.qty) ? e.qty : 1,
        checked: false, createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false,
        ...(e.category ? { category: e.category, ...(e.catBy ? { catBy: e.catBy } : {}) } : {}),
        ...(e.ord ? { ord: e.ord } : {}),
      })
    }
    // Deliberately NOT recordRecent'd: the autosuggest corpus is meant to learn
    // what you TYPE, and one template application would otherwise dump 20 items
    // into it at once and skew the ranking.
    return { listId, added: (t.entries || []).length }
  },

  // --- lists --------------------------------------------------------------
  'list:create': async ({ groupId, name, kind }, ctx) => {
    const listId = newEntityId()
    await putRow(ctx, groupId, listKey(listId), {
      id: listId, name: String(name ?? ''), kind: normalizeKind(kind), assignee: null, createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false,
    })
    return { listId }
  },

  // Set (or change) a list's category. Presentation for now; a chore kind is the
  // hook completion notifications will key off later. Normalized to a known kind.
  'list:setKind': async ({ groupId, listId, kind }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing || existing.deleted) throw new Error('list not found')
    await putRow(ctx, groupId, listKey(listId), { ...existing, kind: normalizeKind(kind) })
    return { ok: true }
  },

  // Set a list's completion-notification mode ('off' | 'each' | 'done'). When
  // set, it overrides the kind-derived default (chore -> 'done'). Notifies the
  // list's overseer (list.assignee) when someone else checks items; see
  // listWire maybeNotify. Junk normalizes to 'off'.
  'list:setNotifyOnComplete': async ({ groupId, listId, mode }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing || existing.deleted) throw new Error('list not found')
    await putRow(ctx, groupId, listKey(listId), { ...existing, notifyOnComplete: normalizeNotifyMode(mode) || 'off' })
    return { ok: true }
  },

  // Card colour and pin (proposals/2026-10-29-keep-style-notes.md), shared with
  // the space. 'default' and false are written as absent, so a list nobody styled
  // keeps the row shape older builds wrote.
  'list:setColor': async ({ groupId, listId, color }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing || existing.deleted) throw new Error('list not found')
    const { color: _old, ...rest } = existing
    const c = normalizeColor(color)
    await putRow(ctx, groupId, listKey(listId), c === 'default' ? rest : { ...rest, color: c })
    return { ok: true }
  },

  // Replaces the list's labels. None left drops the field, like the default colour.
  'list:setLabels': async ({ groupId, listId, labels }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing || existing.deleted) throw new Error('list not found')
    const { labels: _old, ...rest } = existing
    const next = normalizeLabels(labels)
    await putRow(ctx, groupId, listKey(listId), next.length ? { ...rest, labels: next } : rest)
    return { ok: true, labels: next }
  },

  'list:setPinned': async ({ groupId, listId, pinned }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing || existing.deleted) throw new Error('list not found')
    const { pinned: _old, ...rest } = existing
    await putRow(ctx, groupId, listKey(listId), pinned === true ? { ...rest, pinned: true } : rest)
    return { ok: true }
  },

  // What each card on the Lists page shows: open and total counts, the first
  // lines (a note's text in order, a list's open items first) and the first item
  // with a photo. One read of the item range, appends nothing.
  'list:previews': async ({ groupId }, ctx) => {
    const base = viewFor(ctx, groupId)
    await base.update()
    const now = Date.now()
    const byList = new Map()
    for await (const { value } of base.view.createReadStream({ gt: 'item:', lt: 'item:~' })) {
      if (!value || value.deleted || !value.listId) continue
      const it = normalizeRepeat(value.repeat) ? { ...value, checked: effectiveChecked(value, now) } : value
      if (!byList.has(it.listId)) byList.set(it.listId, [])
      byList.get(it.listId).push(it)
    }
    const out = {}
    // A chore given to several people is one line on the card, the same as in the
    // list (src/crews.js): my own copy if I am on it, else one row for everyone.
    const mine = await myDeviceKeys({ view: base.view, groupId, selfKey: pubkeyHex(ctx) })
    for await (const { value: l } of base.view.createReadStream(LIST_RANGE)) {
      if (!l || l.deleted) continue
      const rows = collapseCrews(byList.get(l.id) || [], mine)
      const ordered = l.kind === 'note'
        ? sortNoteRows(rows)
        : rows.slice().sort((a, b) => (a.checked === b.checked ? (a.createdAt || 0) - (b.createdAt || 0) : a.checked ? 1 : -1))
      // Only a note shows photos on its card. A shopping list's item photos stay
      // inside the list.
      const photos = l.kind === 'note' ? notePhotos(l).map((p) => ({ id: p.hash, listId: l.id, photo: p, note: true })) : []
      out[l.id] = {
        open: rows.filter((it) => !it.checked).length,
        total: rows.length,
        lines: ordered.slice(0, 8).map((it) => ({ text: shownText(it.text), checked: !!it.checked })),
        photos,
      }
    }
    return out
  },

  'list:rename': async ({ groupId, listId, name }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing || existing.deleted) throw new Error('list not found')
    await putRow(ctx, groupId, listKey(listId), { ...existing, name: String(name ?? '') })
    return { ok: true }
  },

  // Assign a whole list to a member (a "responsible person") by pubkey, or null.
  'list:assign': async ({ groupId, listId, assignee }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing || existing.deleted) throw new Error('list not found')
    await putRow(ctx, groupId, listKey(listId), { ...existing, assignee: assignee ? String(assignee) : null })
    return { ok: true }
  },

  'list:delete': async ({ groupId, listId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, listKey(listId))
    if (!existing) throw new Error('list not found')
    await putRow(ctx, groupId, listKey(listId), { ...existing, deleted: true })
    return { ok: true }
  },

  'list:getAll': async ({ groupId }, ctx) => {
    const base = viewFor(ctx, groupId)
    await base.update()
    const out = []
    for await (const { value } of base.view.createReadStream(LIST_RANGE)) {
      if (value && !value.deleted) out.push(shownList(value))
    }
    return out
  },

  // What is still open, across every joined space. Read-only, appends nothing.
  // Chores, to-dos and untyped lists count; shopping lists and notes never do -
  // see isDigestCountable for why.
  //
  // Feeds the daily reminder (P1 of proposals/2026-07-27-reminder-notifications.md):
  // the shell calls this, gets ready-made copy back in `digest` and schedules it,
  // so the wording lives here where it is unit-tested instead of in the shell
  // where it is not. `digest` is null when nothing is open, which the shell reads
  // as "cancel", never as "schedule an empty nudge".
  //
  // Spans spaces on purpose: the reminder is one notification for the whole
  // phone, not one per household.
  'list:openSummary': async (_args, ctx) => {
    const lists = []
    const now = Date.now()
    let total = 0
    for (const [groupId, base] of ctx.bases) {
      // One bad base must not silently zero the whole digest, so failures are
      // per-space and the rest still counts.
      try {
        await base.update()
        const rows = []
        for await (const { value } of base.view.createReadStream(LIST_RANGE)) {
          if (isDigestCountable(value)) rows.push(value)
        }
        const mine = await myDeviceKeys({ view: base.view, groupId, selfKey: pubkeyHex(ctx) })
        for (const list of rows) {
          const items = []
          for await (const { value: it } of base.view.createReadStream(itemRange(list.id))) {
            // effectiveChecked: a weekly chore already done this week is not open
            // work and must not inflate the nudge.
            if (it && !it.deleted) items.push({ ...it, checked: effectiveChecked(it, now) })
          }
          // One chore for several people counts once, as it shows in the list.
          const open = collapseCrews(items, mine).filter((it) => !it.checked).length
          if (open > 0) {
            lists.push({ groupId, listId: list.id, name: shownText(list.name), kind: list.kind || 'list', open })
            total += open
          }
        }
      } catch { continue }
    }
    const sorted = sortDigestLists(lists)
    return { total, lists: sorted, digest: digestText(sorted) }
  },

  // --- items --------------------------------------------------------------
  'item:add': async ({ groupId, listId, text, qty, ord }, ctx) => {
    const itemId = newEntityId()
    await putRow(ctx, groupId, itemKey(listId, itemId), {
      id: itemId, listId, text: String(text ?? ''), qty: Number.isFinite(qty) ? qty : 1,
      checked: false, createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false,
      ...(typeof ord === 'string' && ord ? { ord } : {}),
    })
    // Learn this item for the add-item autosuggest - but NOT on a note list. A
    // note's rows are lines of prose, and feeding them to the recents corpus
    // would have sentences turning up as suggestions on the shopping list.
    if (!(await isNoteList(ctx, groupId, listId))) await recordRecent(ctx, text).catch(() => {})
    return { itemId }
  },

  // Save a note (kind 'note') as a three-way merge, NOT an overwrite. The editor
  // sends the rows as it LOADED them (`baseline`) plus what the user has now
  // typed (`lines`); we re-read the note's rows here and derive the operations
  // from baseline -> lines, applying them to what is actually stored.
  //
  // The consequence that matters: a line a peer added while the user was typing
  // is not in the baseline, so nothing in the plan refers to it and this save
  // cannot tombstone it. See planNoteSave in noteText.js.
  'note:save': async ({ groupId, listId, baseline, lines }, ctx) => {
    const base = viewFor(ctx, groupId)
    await base.update()
    const list = await readRow(base, listKey(listId))
    if (!list || list.deleted) throw new Error('list not found')

    const rows = []
    for await (const { value } of base.view.createReadStream(itemRange(listId))) {
      if (value && !value.deleted) rows.push(value)
    }
    const byId = new Map(rows.map((r) => [String(r.id), r]))
    const plan = planNoteSave(baseline, lines, rows)

    // Read-modify-write each row so a concurrent edit to another FIELD is not
    // clobbered, the same shape as item:edit.
    for (const u of plan.updates) {
      const existing = byId.get(String(u.id))
      if (!existing) continue
      await putRow(ctx, groupId, itemKey(listId, u.id), { ...existing, text: u.text })
    }
    for (const id of plan.deletes) {
      const existing = byId.get(String(id))
      if (!existing) continue
      await putRow(ctx, groupId, itemKey(listId, id), { ...existing, deleted: true })
    }
    for (const ins of plan.inserts) {
      const itemId = newEntityId()
      await putRow(ctx, groupId, itemKey(listId, itemId), {
        id: itemId, listId, text: ins.text, qty: 1, checked: false, ord: ins.ord,
        createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false,
      })
    }
    return { updated: plan.updates.length, deleted: plan.deletes.length, inserted: plan.inserts.length }
  },

  // Suggest previously-added item texts for the add-item composer. Device-local
  // and private; ranked by frequency + recency, matched on any word prefix.
  'item:suggest': async ({ prefix, limit } = {}, ctx) => {
    const doc = (await ctx.localDb.get('itemRecents'))?.value
    if (!doc || !Array.isArray(doc.items)) return []
    const p = String(prefix || '').trim().toLowerCase()
    const now = Date.now()
    let items = doc.items
    if (p) items = items.filter((x) => x.norm !== p && recentMatches(x.norm, p))
    return items.slice().sort((a, b) => recentScore(b, now) - recentScore(a, now))
      .slice(0, Math.max(1, Math.min(limit || 5, 10))).map((x) => x.text)
  },

  'item:toggle': async ({ groupId, listId, itemId, checked }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    const patch = { checked: !!checked }
    // Recurring chores: checking one records WHEN it was done, which is the only
    // write the whole feature needs - open-ness is derived from it at read time,
    // so nothing ever writes a reset (proposals/2026-07-27-recurring-chores.md).
    // Unchecking clears the stamp, which is what "I ticked that by mistake" means.
    if (normalizeRepeat(existing.repeat)) patch.lastDoneAt = checked ? Date.now() : null
    await putRow(ctx, groupId, itemKey(listId, itemId), { ...existing, ...patch })
    return { ok: true }
  },

  // Make an item recur, or stop it recurring. Signed read-modify-write like
  // item:assign. Setting a repeat leaves lastDoneAt alone: an item checked off
  // BEFORE it was ever recurring has no stamp, so it reads as open immediately,
  // which is the right default when you are declaring it a chore going forward.
  // `every` (2-99) and `days` (weekdays, daily only) are the refinements from
  // proposals/2026-10-31-more-repeat-schedules.md. Any change to the schedule
  // rewrites all of them, so a stale refinement never outlives the schedule it
  // belonged to, and resets repeatFrom so every-N blocks count from today.
  'item:setRepeat': async ({ groupId, listId, itemId, repeat, every, days }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    const next = normalizeRepeat(repeat)
    const { repeatEvery, repeatDays, repeatFrom, repeatFor, ...rest } = existing
    const row = { ...rest, repeat: next }
    const refinement = repeatRefinement(next, every, days, Date.now())
    Object.assign(row, refinement)
    await putRow(ctx, groupId, itemKey(listId, itemId), row)
    await fanOut(ctx, groupId, base, listId, existing, (mate) => {
      const { repeatEvery: _e, repeatDays: _d, repeatFrom: _f, repeatFor: _r, ...m } = mate // eslint-disable-line no-unused-vars
      return { ...m, repeat: next, ...refinement }
    })
    const sched = scheduleOf(row)
    return { repeat: next, ...(sched && sched.every > 1 ? { every: sched.every } : {}), ...(sched && sched.days ? { days: sched.days } : {}) }
  },

  'item:edit': async ({ groupId, listId, itemId, text, qty, note, url }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    const patch = {}
    if (text !== undefined) patch.text = String(text)
    if (qty !== undefined && Number.isFinite(qty)) patch.qty = qty
    // note: free-text, capped. url: sanitized to a safe http(s) link (or ''). An
    // explicit undefined leaves the field untouched; '' clears it.
    if (note !== undefined) patch.note = note ? String(note).slice(0, 2000) : ''
    if (url !== undefined) patch.url = cleanUrl(url)
    await putRow(ctx, groupId, itemKey(listId, itemId), { ...existing, ...patch })
    await fanOut(ctx, groupId, base, listId, existing, (mate) => ({ ...mate, ...patch }))
    return { ok: true }
  },

  'item:assign': async ({ groupId, listId, itemId, assignee }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    await putRow(ctx, groupId, itemKey(listId, itemId), { ...existing, assignee: assignee ? String(assignee) : null })
    return { ok: true }
  },

  // Give one chore to any number of people (src/crews.js, GH #276). `assignees` is
  // the full set wanted afterwards. Two or more makes it a crew: one ordinary item
  // per person, sharing a `crew` id. Unticked people lose their copy; unticking
  // everyone leaves one unassigned item. One person on a plain item is exactly
  // item:assign.
  'item:assignMany': async ({ groupId, listId, itemId, assignees }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    const mates = [existing, ...await crewSiblings(base, listId, existing)]
    const plan = planCrew(mates, (Array.isArray(assignees) ? assignees : []).map(String), newEntityId())
    const withCrewId = (row) => plan.crew ? { ...row, crew: plan.crew } : row
    for (const row of plan.keep) {
      if (plan.crew && row.crew !== plan.crew) await putRow(ctx, groupId, itemKey(listId, row.id), withCrewId(row))
    }
    for (const { row, assignee } of plan.reassign) {
      await putRow(ctx, groupId, itemKey(listId, row.id), withCrewId({ ...row, assignee }))
    }
    const now = Date.now()
    for (const assignee of plan.create) {
      const id = newEntityId()
      await putRow(ctx, groupId, itemKey(listId, id), copyFor(existing, { id, assignee, crew: plan.crew, createdBy: pubkeyHex(ctx), now }))
    }
    for (const row of plan.remove) await putRow(ctx, groupId, itemKey(listId, row.id), { ...row, deleted: true })
    return { ok: true, crew: plan.crew, created: plan.create.length, removed: plan.remove.length }
  },

  // Saved groups ("the kids"), on the `space` row. Everyone reads them; only the
  // owner (or the owner's other phone, on an armed space) saves or deletes, which
  // is the same gate applyListOp enforces for that row.
  'crew:list': async ({ groupId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    return { crews: savedCrews(meta), canEdit: await canActAsOwner(ctx, base, meta) }
  },
  'crew:save': async ({ groupId, crewId, name, members }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    if (!await canActAsOwner(ctx, base, meta)) throw new Error('only the owner can change groups')
    const id = typeof crewId === 'string' && /^[0-9a-f]{32}$/.test(crewId) ? crewId : newEntityId()
    const crews = withCrew(meta, { id, name, members, now: Date.now() })
    if (!crews) throw new Error('a group needs a name')
    await putRow(ctx, groupId, 'space', { ...meta, crews })
    return { crewId: id }
  },
  'crew:delete': async ({ groupId, crewId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const meta = await readRow(base, 'space')
    if (!await canActAsOwner(ctx, base, meta)) throw new Error('only the owner can change groups')
    await putRow(ctx, groupId, 'space', { ...meta, crews: withoutCrew(meta, crewId) })
    return { ok: true }
  },

  // Set or clear a reminder on one item (P2 of the reminders proposal). A signed
  // read-modify-write exactly like item:assign, so the whole row survives and old
  // builds keep the field. `remindAt` is epoch ms; null / undefined clears it.
  //
  // Refuses a time in the past. Scheduling one would be a silent no-op (the OS
  // fires nothing) and it would then sit on the row looking set forever, which is
  // worse than an error the UI can show. A REPEATING item is the exception: its
  // remindAt is the first ring and later ones follow from it, so a past one still
  // rings tomorrow (listWire reminderTimes).
  'item:setReminder': async ({ groupId, listId, itemId, remindAt }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    let next = null
    if (remindAt !== null && remindAt !== undefined) {
      const t = Number(remindAt)
      if (!Number.isFinite(t)) throw new Error('remindAt must be a timestamp')
      if (t <= Date.now() && !normalizeRepeat(existing.repeat)) throw new Error('that time has already passed')
      next = Math.trunc(t)
    }
    // Record WHO asked. reminderTargetOf uses it so the reminder rings on the
    // device that set it, rather than falling through to the list's creator -
    // which is a DEVICE identity and sent it to the wrong phone.
    const remindBy = next === null ? null : pubkeyHex(ctx)
    await putRow(ctx, groupId, itemKey(listId, itemId), { ...existing, remindAt: next, remindBy })
    await fanOut(ctx, groupId, base, listId, existing, (mate) => ({ ...mate, remindAt: next, remindBy }))
    return { remindAt: next, remindBy }
  },

  // Every reminder THIS device should have scheduled, across every joined space.
  // Read-only. The shell reconciles the OS's pending set against this, so the
  // decision of who rings lives here (pure + unit-tested) and not in the shell.
  //
  // Capped at MAX_SCHEDULED_REMINDERS because iOS silently drops past 64 pending
  // local notifications. `dropped` is returned rather than swallowed: a cap that
  // hides what it discarded reads as "everything is scheduled" when it is not.
  'reminder:pending': async (_args, ctx) => {
    const selfKey = pubkeyHex(ctx)
    const now = Date.now()
    const out = []
    let elsewhere = 0
    for (const [groupId, base] of ctx.bases) {
      try {
        await base.update()
        const lists = new Map()
        for await (const { value } of base.view.createReadStream(LIST_RANGE)) {
          if (value && value.id && !value.deleted) lists.set(value.id, value)
        }
        // MY PHONES, not this phone. A reminder resolves to a DEVICE key (an
        // assignee, or whoever set it), so a chore reminder aimed at someone with two
        // phones was scheduled on exactly one of them - and if that was the one in a
        // drawer it never rang at all. Same key set the assignment notification
        // already uses, memoised per space in listWire.
        //
        // It does mean both phones ring for one reminder. That is the right end of
        // the trade: a duplicate is noise, a reminder that never fires is the feature
        // not working.
        const myKeys = await myDeviceKeys({ view: base.view, groupId, selfKey })
        for (const [listId, list] of lists) {
          for await (const { value: it } of base.view.createReadStream(itemRange(listId))) {
            const times = reminderTimes(it, now)
            if (!times.length) continue
            if (!isReminderPending(it, list, myKeys, now)) {
              // Would have been pending for SOMEONE, just not us.
              if (reminderTargetOf(it, list)) elsewhere++
              continue
            }
            // A repeating item books several rings ahead, one OS notification each,
            // so each needs its own identifier. The ring time keeps it stable across
            // reconciles. A one-off keeps the bare item key it always had.
            const repeats = !!normalizeRepeat(it.repeat)
            for (const t of times) {
              out.push({
                key: repeats ? `${itemKey(listId, it.id)}@${t}` : itemKey(listId, it.id), groupId, listId, itemId: it.id,
                text: shownText(it.text) || 'an item', listName: shownText(list.name) || 'a list',
                kind: list.kind || 'list', remindAt: t,
              })
            }
          }
        }
      } catch { continue }
    }
    out.sort((a, b) => a.remindAt - b.remindAt) // soonest first, so the cap keeps the urgent ones
    // `elsewhere` is a diagnostic, not a feature: future reminders that resolve to
    // a DIFFERENT member. Some is normal (a parent setting one for a kid), but it
    // is also exactly what a targeting bug looks like from this side - "nothing to
    // schedule" and "nothing exists" are indistinguishable without it.
    return {
      reminders: out.slice(0, MAX_SCHEDULED_REMINDERS),
      dropped: Math.max(0, out.length - MAX_SCHEDULED_REMINDERS),
      elsewhere,
    }
  },

  // `all` deletes every copy of a chore given to several people (the single row
  // everyone else sees). Without it only this copy goes, so a person removing
  // their own copy does not remove everyone's.
  'item:delete': async ({ groupId, listId, itemId, all }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing) throw new Error('item not found')
    const rows = [existing, ...(all === true ? await crewSiblings(base, listId, existing) : [])]
    for (const row of rows) await putRow(ctx, groupId, itemKey(listId, row.id), { ...row, deleted: true })
    return { ok: true, itemIds: rows.map((r) => r.id) }
  },

  // Undo for item:delete. A deleted row never comes back (no resurrection), but it
  // still holds everything the item had, so this writes it again under a new id: the
  // photo, aisle, person, reminder and repeat, and its place in the list. `uncheck` is
  // for "Clear when checked", where what comes back is still to buy.
  'item:restore': async ({ groupId, listId, itemIds, uncheck }, ctx) => {
    const base = viewFor(ctx, groupId)
    const list = await readRow(base, listKey(listId))
    if (!list || list.deleted) throw new Error('list not found')
    const restored = []
    for (const id of Array.isArray(itemIds) ? itemIds : []) {
      const row = await readRow(base, itemKey(listId, id))
      if (!row || row.deleted !== true) continue
      const itemId = newEntityId()
      const open = uncheck ? { checked: false, ...(normalizeRepeat(row.repeat) ? { lastDoneAt: null } : {}) } : {}
      await putRow(ctx, groupId, itemKey(listId, itemId), { ...row, id: itemId, deleted: false, ...open })
      restored.push(itemId)
    }
    if (!restored.length) throw new Error('item not found')
    return { itemIds: restored }
  },

  // THE SEAM (proposals/2026-07-27-recurring-chores.md). `checked` returned here
  // is the EFFECTIVE one: for a recurring chore that means "done in the current
  // period", not "was ever ticked". Deriving it at this single point is what keeps
  // the UI, the strike-through and the auto-collapse right without each of them
  // having to know about recurrence. `nextDueAt` rides along so a closed chore can
  // say when it comes back.
  'item:getAll': async ({ groupId, listId }, ctx) => {
    const base = viewFor(ctx, groupId)
    await base.update()
    const now = Date.now()
    const out = []
    for await (const { value } of base.view.createReadStream(itemRange(listId))) {
      if (!value || value.deleted) continue
      const row = shownItem(value)
      out.push(normalizeRepeat(value.repeat)
        ? { ...row, checked: effectiveChecked(value, now), nextDueAt: nextDueAt(value, now) }
        : row)
    }
    // Items with a photo this device does not hold yet: download in the background.
    prefetchRows(ctx, groupId, out)
    return out
  },

  // --- ai: on-device categorization --------------------------------------
  // Classify one item into a grocery aisle and write it onto the item row as a
  // normal signed op, so the category replicates to every peer (only ONE
  // capable device need run the classifier). `category` is additive: old peers
  // and non-grocery lists just ignore it. Re-reads before writing so a
  // concurrent edit is not clobbered.
  'ai:categorize': async ({ groupId, listId, itemId }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    const category = normalizeAisle(await classifyItem(ctx, existing.text)) || 'Other'
    await putRow(ctx, groupId, itemKey(listId, itemId), { ...existing, category })
    return { category }
  },

  // Persist a category decided elsewhere (a user drag, or the shell's Learned
  // Aisles override) as a normal signed op, so one device's filing syncs to every
  // peer. The category is validated against the known aisles; an unknown value
  // is dropped rather than written. Re-reads to avoid clobbering a concurrent edit.
  'ai:setCategory': async ({ groupId, listId, itemId, category, by }, ctx) => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, itemKey(listId, itemId))
    if (!existing || existing.deleted) throw new Error('item not found')
    // User cleared the category (pulled the item out of its aisle/section): drop
    // both the label and the manual-pin marker so it groups as un-filed again.
    if (by === 'user' && (category == null || category === '')) {
      const { category: _c, catBy: _b, ...rest } = existing
      await putRow(ctx, groupId, itemKey(listId, itemId), rest)
      await fanOut(ctx, groupId, base, listId, existing, ({ category: _mc, catBy: _mb, ...m }) => m) // eslint-disable-line no-unused-vars
      return { category: null }
    }
    // A built-in aisle, or - only when the user chose it by hand - a sanitized
    // custom aisle/section name. The classifier (by omitted) stays locked to built-ins.
    const aisle = normalizeAisle(category) || (by === 'user' ? sanitizeCustomAisle(category) : null)
    if (!aisle) throw new Error('unknown aisle: ' + category)
    // A user-chosen aisle (drag or the item-detail picker) is pinned via catBy so
    // the AI fallback never re-sorts it - notably so an item can rest under 'Other'
    // on purpose. The AI path omits `by`, leaving any existing pin (and its value)
    // untouched. catBy is additive + synced, so the pin holds across every peer.
    const next = { ...existing, category: aisle }
    if (by === 'user') next.catBy = 'user'
    await putRow(ctx, groupId, itemKey(listId, itemId), next)
    if (by === 'user') await fanOut(ctx, groupId, base, listId, existing, (mate) => ({ ...mate, category: aisle, catBy: 'user' }))
    return { category: aisle, catBy: next.catBy }
  },

  // Categorize every item in a list that lacks a category (or all of them when
  // `force`). Returns how many rows were written. This is the call the UI fires
  // in the background when a grocery list opens; it is a no-op once everything
  // is categorized, so it is safe to call on every load.
  'ai:categorizeList': async ({ groupId, listId, force }, ctx) => {
    const base = viewFor(ctx, groupId)
    await base.update()
    const todo = []
    for await (const { value } of base.view.createReadStream(itemRange(listId))) {
      if (value && !value.deleted && (force || !value.category)) todo.push(value)
    }
    let categorized = 0
    for (const it of todo) {
      const category = normalizeAisle(await classifyItem(ctx, it.text)) || 'Other'
      const cur = await readRow(base, itemKey(listId, it.id)) // re-read: skip if edited/deleted meanwhile
      if (!cur || cur.deleted) continue
      await putRow(ctx, groupId, itemKey(listId, it.id), { ...cur, category })
      categorized++
    }
    return { categorized }
  },
}

// Photos on items (src/photos.js). Spread in last so the helpers above are defined.
Object.assign(methods, photoMethods({ viewFor, readRow, putRow, crewSiblings }))

module.exports = methods
// Exported for tests only. isUntouchedProfile decides whether the linked-device
// profile copy is allowed to overwrite - i.e. whether the user has named this phone
// themselves - so it is the part worth pinning down.
module.exports._isUntouchedProfile = isUntouchedProfile
// The multi-space half of a device removal. Exported so test/multiSpaceRemoval.test.js
// can drive it against REAL Autobases: every removal proven before 2026-07-31 was one
// person, two phones, ONE space, so `revoked: 1, blocked: 0` was the only result ever
// observed and the SKIP paths had never executed. `spaceRevokeBlocker` comes with it
// because 'sole-indexer' is answered by Autobase's own `removeable`, which a mock view
// cannot tell the truth about.
module.exports._revokeDeviceFromSpaces = revokeDeviceFromSpaces
module.exports._spaceRevokeBlocker = spaceRevokeBlocker
