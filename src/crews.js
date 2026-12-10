// One chore for several people (proposals/2026-12-10-chores-for-several-people.md,
// GH #276).
//
// A chore given to several people is stored as one ordinary item per person, each
// with its own `assignee`, joined by a shared `crew` id. Each person ticks only
// their own copy, so two kids ticking at once never overwrite each other (an item
// row is last-writer-wins as a whole). Repeats, reminders and notifications all
// work per copy with no change, because each copy IS a normal item.
//
// Saved groups ("the kids") live on the `space` row as `crews`, which only the
// owner can write (applyListOp's existing gate). Picking a group in the assign
// picker just ticks its members: a chore stores people, never the group.
//
// Pure, so the planning and the collapsing are unit-tested without a base.

const ID_RE = /^[0-9a-z]{6,64}$/i

// The fields a new copy takes from the chore it joins. Everything that describes
// the JOB, nothing that describes one person's progress (checked, lastDoneAt) or
// one device's write (pubkey, sig, updatedAt).
const SHARED_FIELDS = ['text', 'qty', 'note', 'url', 'category', 'catBy', 'repeat', 'repeatEvery', 'repeatDays', 'repeatFrom', 'repeatFor', 'remindAt', 'remindBy', 'photo', 'ord']

function crewOf (row) {
  return row && typeof row.crew === 'string' && ID_RE.test(row.crew) ? row.crew : null
}

// Live rows that share `row`'s crew, `row` included. `rows` is the list's items.
function crewMates (rows, row) {
  const crew = crewOf(row)
  if (!crew) return row && !row.deleted ? [row] : []
  return rows.filter((r) => r && !r.deleted && crewOf(r) === crew)
}

function uniqueKeys (list) {
  const out = []
  for (const k of Array.isArray(list) ? list : []) {
    if (typeof k === 'string' && k && !out.includes(k)) out.push(k)
  }
  return out
}

// What to write so `mates` (the live rows of one chore) ends up with exactly one
// row per person in `desired`.
//
//   keep     rows already assigned to someone still wanted
//   reassign [{ row, assignee }]: an unassigned row given to a new person, so turning
//            a plain item into a crew reuses it instead of leaving an orphan
//   create   assignees that need a new copy
//   remove   rows to delete (their person was unticked, or a duplicate)
//   crew     the crew id every row should carry (null when it stays a plain item)
//
// Never removes the last row: unticking everyone leaves one unassigned item, the
// same as choosing "Nobody" on a plain item.
function planCrew (mates, desired, newCrewId) {
  const want = uniqueKeys(desired)
  const existingCrew = mates.map(crewOf).find(Boolean) || null
  const crew = existingCrew || (want.length > 1 ? newCrewId : null)
  const keep = []
  const remove = []
  const free = []
  const seen = new Set()
  for (const r of mates) {
    if (r.assignee && want.includes(r.assignee) && !seen.has(r.assignee)) { keep.push(r); seen.add(r.assignee) } else if (!r.assignee && !seen.has(null)) { free.push(r); seen.add(null) } else remove.push(r)
  }
  const missing = want.filter((k) => !seen.has(k))
  const reassign = []
  if (free.length && missing.length) reassign.push({ row: free.shift(), assignee: missing.shift() })
  // An unassigned row nobody claimed: keep it only when nobody is wanted at all.
  if (free.length) { if (want.length) remove.push(...free); else keep.push(...free) }
  // Unticking everyone: keep one row and clear its assignee.
  if (!want.length && !keep.length && remove.length) reassign.push({ row: remove.shift(), assignee: null })
  return { crew, keep, reassign, create: missing, remove }
}

// A new copy of `source` for `assignee`. Fresh progress: not done, no stamp.
function copyFor (source, { id, assignee, crew, createdBy, now }) {
  const row = { id, listId: source.listId }
  for (const f of SHARED_FIELDS) if (source[f] !== undefined) row[f] = source[f]
  return { ...row, checked: false, assignee, crew, createdBy, createdAt: now, deleted: false }
}

// What a list looks like to one person. `items` are the rows from item:getAll
// (checked already effective), `mine` a Set of this person's device keys.
//
// - A chore with fewer than two live copies is shown as it is.
// - If one of the copies is mine, I see only my copy, like any chore given to me
//   (Tim, 2026-12-10: the assignee does not see how the others are doing).
// - Otherwise I see ONE row standing for all of them, with `crewRows` holding
//   every copy (for the avatars, "1 of 3 done" and the detail sheet) and
//   `checked` true only once everyone is done.
function collapseCrews (items, mine) {
  const groups = new Map()
  for (const it of items) {
    const crew = crewOf(it)
    if (!crew || it.deleted) continue
    if (!groups.has(crew)) groups.set(crew, [])
    groups.get(crew).push(it)
  }
  const out = []
  const done = new Set()
  for (const it of items) {
    const crew = crewOf(it)
    const rows = crew ? groups.get(crew) : null
    if (!rows || rows.length < 2) { out.push(it); continue }
    if (done.has(crew)) continue
    done.add(crew)
    const own = rows.filter((r) => r.assignee && mine && mine.has(r.assignee))
    if (own.length) { out.push(...own); continue }
    const sorted = [...rows].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    const doneCount = sorted.filter((r) => r.checked).length
    out.push({ ...sorted[0], crewRows: sorted, crewDone: doneCount, checked: doneCount === sorted.length })
  }
  return out
}

// --- saved groups on the space row ----------------------------------------

const MAX_CREWS = 50
const MAX_NAME = 40

function cleanCrewName (name) {
  return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME)
}

// The saved groups as a sorted array, dropping anything malformed. `space.crews`
// is written by the owner, but read defensively like every other field.
function savedCrews (space) {
  const raw = space && space.crews && typeof space.crews === 'object' ? space.crews : {}
  const out = []
  for (const [id, v] of Object.entries(raw)) {
    if (!ID_RE.test(id) || !v || typeof v !== 'object') continue
    const name = cleanCrewName(v.name)
    if (!name) continue
    out.push({ id, name, members: uniqueKeys(v.members) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

// The space row's `crews` after saving one group (`members` empty is allowed: a
// group can be made first and filled later). Returns null when the name is empty.
function withCrew (space, { id, name, members, now }) {
  const clean = cleanCrewName(name)
  if (!clean) return null
  const crews = { ...(space && space.crews && typeof space.crews === 'object' ? space.crews : {}) }
  if (!crews[id] && Object.keys(crews).length >= MAX_CREWS) throw new Error('too many groups')
  crews[id] = { name: clean, members: uniqueKeys(members), updatedAt: now }
  return crews
}

function withoutCrew (space, id) {
  const crews = { ...(space && space.crews && typeof space.crews === 'object' ? space.crews : {}) }
  delete crews[id]
  return crews
}

module.exports = { crewOf, crewMates, planCrew, copyFor, collapseCrews, savedCrews, withCrew, withoutCrew, cleanCrewName, SHARED_FIELDS }
