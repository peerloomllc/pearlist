// Why a space is showing nothing, in the user's terms.
//
// A device that joined but has not been admitted as a writer looks EXACTLY like a
// device that is simply new: a space with a name and nothing in it. The name
// rides the invite, so it proves only that the invite parsed - not that a single
// byte ever arrived. Until this existed the app said nothing about either state,
// which left the user with one available conclusion: the app is broken.
//
// Reported 2026-07-28 by a user who reinstalled, rejoined from a member's invite,
// and got a space name with no members and no lists. See space:status in
// listMethods.js for what the three states are and how they are read.
//
// Pure so the copy is unit-tested rather than eyeballed, same as digestText and
// nextCollapseState.

// ONLY fires when this device cannot write to the space, which is exactly when a
// joiner has not been admitted yet.
//
// Deliberately NOT tied to being offline. A household adds groceries with the
// other phone asleep all the time; that write lands locally and syncs later, so
// flagging it would put a warning on a space that is working perfectly. Being
// alone is normal. Being unable to write is not.
//
// The two cases differ only in the advice, because the remedy differs: with
// nothing arriving there is nobody to do the approving and the user has to go get
// the other phone; once the space's own data is landing, the approval is in flight
// and the answer is to wait.
//
// The discriminator is WHETHER THIS SPACE'S DATA HAS ARRIVED, not the connection
// count. `conns` is swarm-wide - Hyperswarm gives one connection per peer and every
// mounted group shares it - so a device sitting in one working space and one
// stalled space reports connections for both, and a rule built on it tells the
// stalled space to keep waiting for an approval that is never coming. Measured on
// the TCL 2026-07-28: exactly that, a fabricated invite to a space nobody hosts
// read as "waiting" because an unrelated peer was connected. A member row or a
// list, on the other hand, can only have come from a peer in THIS space.
// A FOURTH STATE, 2026-09-10: the base never opened at all.
//
// The three states below all describe a space that IS open and has nothing in it
// yet, and all three are fixed by waiting or by waking another phone. This one is
// not. It is the space PearList could not open on this device, which since 1.0.9
// means the retention bug deleted local blocks nothing else can serve. Waiting
// cannot fix it, so it gets its own copy and an action.
//
// `retried` is the UI's, not the worklet's, and it is what makes this two steps
// rather than one. A 15s mount timeout is not proof of damage - a slow phone with a
// large store times out on a perfectly healthy space - so the first offer is a free
// retry that changes nothing, and the destructive rebuild is only reachable after
// that retry has also failed. See
// proposals/2026-09-10-repairing-a-space-1.0.9-broke.md.
function syncTrouble (status, retried = false) {
  if (!status) return null
  if (status.available === false) {
    return retried
      ? {
          title: 'This space still will not open',
          // THE INSTRUCTION GOES FIRST, and it is an instruction rather than an
          // explanation. Rebuilding pulls the lists from another phone, so if that
          // phone is not awake with PearList open, the rebuild does nothing and the
          // person has spent their one obvious remedy on a failed attempt. The first
          // draft said "open PearList there and keep both phones on" in the middle
          // of the second sentence, which buries it and lets "on" be read as
          // "powered on". Then the second draft opened with "First," and spelled out
          // the failure case, which said the same thing twice. Three sentences: do
          // this, here is why, here is what it costs.
          body: 'Open PearList on another phone in your household that has this space, and leave it on screen. The lists are copied back from it. Anything you added on this phone that never reached anyone else will not come back.',
          action: { kind: 'rebuild', label: 'Rebuild from another phone' },
        }
      : {
          title: 'This space did not open',
          body: 'Nothing has been deleted. Spaces are sometimes just slow to open, so try again first.',
          action: { kind: 'retry', label: 'Try again' },
        }
  }
  if (status.writable) return null
  const arrived = (status.members || 0) > 0 || (status.lists || 0) > 0
  return arrived
    ? {
        title: 'Waiting to be let in',
        body: 'Someone already in this space has to approve this phone before it can add anything. Keep both phones open on PearList and it should happen on its own.',
      }
    : {
        title: 'Not connected yet',
        body: 'Nothing from this space has reached this phone. Open PearList on another member\'s phone, on the same wifi if you can, and leave both open for a minute.',
      }
}

// Someone using PearList alone has their lists nowhere else: no other member's phone and
// no seeder. Said once there is something to lose. `seeders` is null until it is known.
function onlyOnThisPhone ({ members, lists, seeders }) {
  return members.length === 1 && lists.length >= 3 && !!seeders && seeders.length === 0
}

function spanText (ms) {
  const min = Math.floor(ms / 60000)
  const [n, unit] = min < 60 ? [min, 'minute'] : min < 24 * 60 ? [Math.floor(min / 60), 'hour'] : [Math.floor(min / (24 * 60)), 'day']
  return `${n} ${unit}${n === 1 ? '' : 's'}`
}
const agoText = (ms) => ms < 60000 ? 'just now' : spanText(ms) + ' ago'

// The quiet line under a list's title while no other phone and no seeder is connected.
// `status.away` (src/contact.js) is null while one is, and for the first seconds without.
// "Last update" is when this phone was last connected: until then everything arrived.
function awayText (status, members, now) {
  if (!status || !status.writable || !status.away || members.length < 2) return null
  const { at, unsent } = status.away
  if (!at) return 'Not connected'
  return `Not connected. Last update ${agoText(now - at)}` + (unsent ? '.\nYour latest changes are not sent yet.' : '')
}

// The pop-up about a clock that is off, said once until that clock was right again.
// `offset`: how far this phone is ahead of the network's time in ms, null where the system
// does not say. Then only `gaps` (src/clockGap.js) are left: two clocks differ, and nobody
// knows which one is wrong. `told`: what it was already said about.
const CLOCK_OFF_MS = 2 * 60 * 1000
const minutes = (ms) => spanText(Math.round(Math.abs(ms) / 60000) * 60000)
function clockNotice ({ offset, gaps, members, told }) {
  if (offset !== null) {
    if (Math.abs(offset) < CLOCK_OFF_MS) return { notice: null, told: {} }
    if (told.phone) return { notice: null, told }
    const off = offset > 0
      ? `${minutes(offset)} ahead. Changes you make here may not reach the others.`
      : `${minutes(offset)} behind. Changes from the others may not show up here.`
    return { notice: { title: "This phone's clock looks wrong", text: `It is ${off} Turn on automatic date and time in your phone's settings.` }, told: { phone: true } }
  }
  const next = { ...told }
  for (const g of gaps) if (!g.ms) delete next[g.pubkey]
  const first = Object.keys(next).length === 0
  let notice = null
  for (const g of gaps) {
    const name = g.ms && !next[g.pubkey] && members.find((m) => m.pubkey === g.pubkey || m.keys?.includes(g.pubkey))?.displayName
    if (!name) continue
    next[g.pubkey] = true
    if (first && !notice) notice = { title: 'Two clocks do not match', text: `This phone's clock and ${name}'s are ${minutes(g.ms)} apart. Check the time on both phones.` }
  }
  return { notice, told: next }
}

module.exports = { syncTrouble, onlyOnThisPhone, awayText, clockNotice }
