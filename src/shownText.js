// Names and texts written by other devices, as the app shows them: always a string
// (what is not text is left out) and never longer than `max`. From PearOffice's
// src/shared/text.js. Stored rows are not changed by any of this.
const { normalizeLabels } = require('./listStyle')

const NAME_MAX = 200
const PERSON_MAX = 64 // the same limit profile:set has
// High on purpose: the note editor saves back the lines it was given, so a low
// limit could cut a real text.
const TEXT_MAX = 20000
const UNREADABLE = 'This item can\'t be shown'

function shownText (value, max = NAME_MAX) {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function shownItem (row) {
  // crewRows and crewDone are added on this device (crews.js), never stored.
  const { crewRows, crewDone, ...out } = row // eslint-disable-line no-unused-vars
  // Some text rather than none: an empty row has no height, so nobody could tap it.
  out.text = typeof row.text === 'string' ? shownText(row.text, TEXT_MAX) : UNREADABLE
  for (const k of ['note', 'url', 'category']) if (row[k] != null) out[k] = shownText(row[k], TEXT_MAX)
  return out
}

function shownList (row) {
  const out = { ...row, name: shownText(row.name) }
  if (row.labels != null) out.labels = normalizeLabels(row.labels)
  return out
}

function memberName (row) { return shownText(row && row.displayName, PERSON_MAX) || 'Member' }

function readInvite (inviteKey) {
  try {
    const bytes = Uint8Array.from(atob(inviteKey.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch { return {} }
}

// The space name inside an invite, for the question before joining, or ''.
function inviteName (inviteKey) { return shownText(readInvite(inviteKey).name, 60).replace(/\s+/g, ' ').trim() }

// The groupId of the space an invite leads to, or undefined.
function inviteSpace (inviteKey) { return readInvite(inviteKey).groupId }

module.exports = { shownText, shownItem, shownList, memberName, inviteName, inviteSpace, UNREADABLE, NAME_MAX, PERSON_MAX, TEXT_MAX }
