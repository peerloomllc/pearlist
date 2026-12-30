// How a failure is worded for a person.
//
// Most errors are thrown in the worklet (listMethods.js), where they are technical
// strings with other readers: logs, traces and callers that match on them. So the
// wording happens at the point of DISPLAY, here.

// Capitalise the first character, leaving the rest alone. NOT a title-caser and
// not a lower-caser: "That is a space invite" and "PearList could not start"
// must both survive unchanged, and so must an all-caps acronym mid-string.
function sentence (text) {
  const s = String(text == null ? '' : text).trim()
  if (!s) return ''
  return s[0].toUpperCase() + s.slice(1)
}

// Add a full stop unless the text already ends in terminal punctuation. Ellipses
// are left alone: "Linking…" is a status, not a sentence needing a stop.
function terminated (text) {
  const s = sentence(text)
  if (!s) return ''
  return /[.!?…]$/.test(s) ? s : s + '.'
}

// Why something failed, as the text of a pop-up. Never the text of the system: an error
// is shown as it is only when it was written for people (the app's own ones, from the
// worklet, start with one of WRITTEN). Anything else goes to the console.
const REASONS = [
  [/no answer|not initialized/i, 'PearList is not answering. Close the app and open it again.'],
  [/not writable/i, 'This phone cannot change this space yet. Open PearList on another phone that is in it, then try again.'],
  [/not found|^unknown (group|space)/i, 'It is no longer there. Someone may have deleted it.'],
  [/too large$/i, 'That picture is too large.'],
  [/not readable as JSON/, 'That file is not a PearList backup.'],
  [/^too many groups$/, 'There is no room for another group. Delete one first.'],
]
const WRITTEN = /^(that|this|the owner|only the owner|every member|a group|a note|paste the) /i

function plainReason (err) {
  const raw = String((err && err.message) || '').trim()
  if (err && (err.code === 'NO_ANSWER' || err.code === 'BACKEND_DOWN')) return REASONS[0][1]
  for (const [re, text] of REASONS) if (re.test(raw)) return text
  const system = !!err && err.name && err.name !== 'Error' // TypeError, SyntaxError, NotReadableError
  if (raw && !system && WRITTEN.test(raw)) return terminated(raw)
  return 'Something went wrong. Try again.'
}

module.exports = { sentence, terminated, plainReason }
