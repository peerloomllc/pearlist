// Which of two rows at one key is the later one, and the dates of a row written now.
// The same rule as pearcare/src/careRow.js. DECISIONS.md 2026-12-30.
//
// A row is dated by the clock of the phone that wrote it, and that clock can be
// wrong. So the reading phone's own clock plays no part here: every phone has to
// come to the same answer, whenever it reads the row.
//   - The later `updatedAt` counts. Dates past SORT_MAX count as SORT_MAX.
//   - `after` (optional) is the date of the row this one was written over. A row
//     always counts as later than the one it was written over.

const SORT_MAX = Date.UTC(2100, 0, 1)
// Versions up to 1.1.25 ignore a row dated more than 5 minutes ahead of their own
// clock. Up to this far ahead a row is dated just after the one it replaces, so they
// take it too.
const OLD_VERSIONS_TAKE_MS = 4 * 60 * 1000

function sortTime (row) {
  const after = Number.isFinite(row.after) ? row.after + 1 : 0
  return Math.min(SORT_MAX, Math.max(row.updatedAt, after))
}

// Does `incoming` replace `existing`? Ties go to the signature, so every phone
// picks the same one. At SORT_MAX, where dates say nothing any more, the one
// that comes later in the log does.
function isLater (incoming, existing) {
  if (!existing || typeof existing.updatedAt !== 'number') return true
  const a = sortTime(incoming)
  const b = sortTime(existing)
  if (a !== b) return a > b
  return a === SORT_MAX || String(incoming.sig) > String(existing.sig)
}

// The date fields of a row written now over `existing` (the row, or one without dates
// for a new one).
function datesOver (existing, now = Date.now()) {
  if (typeof existing.updatedAt !== 'number') return { updatedAt: now }
  const last = sortTime(existing)
  return { updatedAt: last >= now && last < now + OLD_VERSIONS_TAKE_MS ? last + 1 : now, after: last }
}

module.exports = { SORT_MAX, sortTime, isLater, datesOver }
