// Screenshot-mode fixtures. Activated when the RN shell injects
// window.__PEARLIST_SCREENSHOT_SCENE (a scene number) into the WebView HTML
// before this bundle runs. The shell derives that number from a launch deep
// link (pear://pearlist/screenshot/<N>) driven by the capture scripts
// (scripts/ios-screenshots.sh, scripts/android-screenshots.sh).
//
// Unlike PearGuard (whose UI calls window.callBare directly, so fixtures swap
// that global), PearList's UI imports a bound `call` from ipc.js. So the swap
// lives in ipc.js: when a scene is set, ipc.js uses screenshotCall below instead
// of the real bridge, and installScreenshotEnv() freezes the clock, forces the
// dark theme and marks the guided tour as seen so nothing overlays the frame.
//
// Scenes (all render against one deterministic household, "Family"):
//   1  Lists overview: cards with colors, labels and a note with a photo
//   2  Groceries: sorted into aisles, quantities, a photo, checked items
//   3  Chores used as a chore board (people assigned, one chore for two)
//   4  A note with a photo
//   5  Invite sheet (QR + share) for the Family space
//   6  Space switcher (Family + Party Crew - one app, many private groups)

const FROZEN_MS = new Date('2026-07-06T09:41:00').getTime()

// Stable member identities (hex pubkeys). Items/lists reference these so the
// assignee avatars resolve against member:getAll.
const SELF = '00'.repeat(32) // this device: Satoshi
const HAL = '5a'.repeat(32)
const LUKE = 'a1'.repeat(32)
const JORDAN = 'c3'.repeat(32)
const RILEY = 'd4'.repeat(32)

// Opaque invite blobs (ride in the URL fragment). Long enough to render a
// realistic, dense QR in the invite scene.
const INVITE_FAMILY = 'pl1KQZ4nR7xW2mB9tD6vY0aH3cJ8fL5gN1sU4pE7qO2iX6yA9zC3bV0dM8kT5wR2nG7hP4'
const INVITE_PARTY = 'pl1TmP9wKQ2xR7nB4vY6aH0cJ3fL8gN5sU1pE9qO7iX2yA4zC6bV3dM0kT8wR5nG2hP1oD'

const PROFILE = { displayName: 'Satoshi', avatar: null, updatedAt: FROZEN_MS, v: 1 }

// Spaces in insertion order; the shell boots into the first one (Family).
const SPACES = [
  { groupId: 'fam', name: 'Family', inviteKey: INVITE_FAMILY, owner: true },
  { groupId: 'party', name: 'Party Crew', inviteKey: INVITE_PARTY, owner: false },
]

const MEMBERS = {
  fam: [
    { pubkey: SELF, displayName: 'Satoshi', avatar: null },
    { pubkey: HAL, displayName: 'Hal', avatar: null },
    { pubkey: LUKE, displayName: 'Luke', avatar: null },
  ],
  party: [
    { pubkey: SELF, displayName: 'Satoshi', avatar: null },
    { pubkey: JORDAN, displayName: 'Jordan', avatar: null },
    { pubkey: RILEY, displayName: 'Riley', avatar: null },
  ],
}

// Drawn here, so no photo of anybody ships with the app.
const svg = (body) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>${body}</svg>`)
const PHOTOS = {
  lake: svg("<defs><linearGradient id='s' x2='0' y2='1'><stop stop-color='#2b4a7a'/><stop offset='.6' stop-color='#e58f5c'/><stop offset='1' stop-color='#f7d08a'/></linearGradient><linearGradient id='w' x2='0' y2='1'><stop stop-color='#e9a76c'/><stop offset='1' stop-color='#1d3557'/></linearGradient></defs><rect width='100' height='58' fill='url(#s)'/><circle cx='66' cy='46' r='8' fill='#fff1c9'/><path d='M0 58 20 32l14 16 16-24 22 30 12-12 16 16z' fill='#3b3a5a'/><path d='M0 58 14 46l16 10 20-14 26 16h24z' fill='#24263f'/><rect y='58' width='100' height='42' fill='url(#w)'/><path d='M58 62h16M54 68h24M60 75h13M56 83h20' stroke='#fff1c9' stroke-width='1.6' opacity='.7'/><path d='m6 78 5-34 5 34zM16 84l6-42 6 42z' fill='#10251d'/><path d='M36 86h22l-4 6H40z' fill='#7a2f22'/>"),
  oil: svg("<rect width='100' height='100' fill='#d9c7a8'/><rect y='70' width='100' height='30' fill='#a57f52'/><path d='M43 12h14v18q11 6 11 18v38q0 4-4 4H36q-4 0-4-4V48q0-12 11-18z' fill='#5f7d2a'/><rect x='42' y='8' width='16' height='10' rx='2' fill='#2b2b2b'/><rect x='34' y='52' width='32' height='26' fill='#f6efdc'/><path d='M50 56q9 6 0 17-9-11 0-17z' fill='#6d8f34'/><path d='M38 48q-2 14 0 36' stroke='#fff' stroke-width='2' opacity='.35' fill='none'/>"),
}

const LISTS = {
  fam: [
    { id: 'groceries', name: 'Groceries', kind: 'grocery', color: 'green', labels: ['Home'], assignee: null },
    { id: 'lake', name: 'Lake weekend', kind: 'note', color: 'blue', labels: ['Trips'], assignee: null, photos: [{ hash: 'lake' }] },
    { id: 'chores', name: 'Chores', kind: 'chore', color: 'yellow', labels: ['Home'], assignee: null },
    { id: 'packing', name: 'Packing', kind: 'todo', color: 'orange', labels: ['Trips'], assignee: null },
    { id: 'hardware', name: 'Hardware store', kind: 'grocery', labels: ['Home'], assignee: HAL },
    { id: 'gifts', name: 'Gift ideas', kind: 'list', color: 'purple', labels: [], assignee: null },
  ],
  party: [
    { id: 'supplies', name: 'Supplies', kind: 'grocery', labels: [], assignee: JORDAN },
  ],
}

// listId -> items (insertion order is display order).
const item = (listId) => ([text, more], i) => ({ id: listId + i, listId, text, qty: 1, checked: false, assignee: null, createdAt: FROZEN_MS + i, ...more })
const ITEMS = {
  groceries: [
    ['Bananas', { category: 'Produce', qty: 6 }],
    ['Cherry tomatoes', { category: 'Produce', assignee: LUKE, note: 'For the salad' }],
    ['Spinach', { category: 'Produce', checked: true }],
    ['Oat milk', { category: 'Dairy & Eggs', qty: 2 }],
    ['Eggs', { category: 'Dairy & Eggs', qty: 12 }],
    ['Sourdough bread', { category: 'Bakery' }],
    ['Olive oil', { category: 'Pantry', note: 'The green bottle', photo: { hash: 'oil' } }],
    ['Coffee beans', { category: 'Pantry', assignee: HAL }],
    ['Peanut butter', { category: 'Pantry', checked: true }],
    ['Dish soap', { category: 'Household' }],
  ].map(item('groceries')),
  chores: [
    ['Water the plants', { assignee: LUKE }],
    ['Vacuum the living room', { assignee: HAL }],
    ['Tidy your room', { crewRows: [{ assignee: HAL, checked: true }, { assignee: LUKE, checked: false }], crewDone: 1 }],
    ['Take out the recycling', { assignee: SELF, note: 'Pickup is on Tuesday' }],
    ['Clean the fish tank', { assignee: LUKE }],
    ['Fold the laundry', {}],
    ['Load the dishwasher', { checked: true, assignee: SELF }],
    ['Feed the cat', { checked: true, assignee: HAL }],
  ].map(item('chores')),
  lake: [
    'We leave Friday at 4 pm', 'Cabin 12, the key is under the bench', '', 'Bring:', '- Swimsuits and towels', '- The board games', '- Food for two evenings', '', 'Boat rental: opens at 9, two hours are enough', '', 'Luke wants to see the sunset from the dock',
  ].map((text, i) => item('lake')([text], i)),
  packing: [['Sunscreen'], ['Phone chargers'], ['Rain jackets', { checked: true }], ['First aid kit']].map(item('packing')),
  hardware: [['Light bulbs', { qty: 4 }], ['Picture hooks']].map(item('hardware')),
  gifts: [['Telescope'], ['Concert tickets'], ['A good knife']].map(item('gifts')),
  supplies: [['Cups and plates'], ['Ice', { qty: 3 }], ['Lemonade', { qty: 6 }]].map(item('supplies')),
}

// What the cards on the Lists page show (list:previews in src/listMethods.js).
const preview = (l) => {
  const rows = ITEMS[l.id] || []
  return {
    open: rows.filter((it) => !it.checked).length,
    total: rows.length,
    lines: [...rows.filter((it) => !it.checked), ...rows.filter((it) => it.checked)].slice(0, 8).map(({ text, checked }) => ({ text, checked })),
    photos: (l.photos || []).map((photo) => ({ id: photo.hash, listId: l.id, photo, note: true })),
  }
}

// Per-scene routing the UI applies after boot (see App.jsx). openList is matched
// by name against the active space's lists; sheet/view name an overlay to open.
const ROUTES = {
  1: {},
  2: { openList: 'Groceries' },
  3: { openList: 'Chores' },
  4: { openList: 'Lake weekend' },
  5: { sheet: 'invite' },
  6: { sheet: 'spaces' },
}

const P = (v) => Promise.resolve(v)
const clone = (arr) => arr.map((x) => ({ ...x }))

// Deterministic replacement for ipc.js's real bridge. Read methods return canned
// data; mutations/shell calls are not exercised by a static capture, so they
// resolve to a benign null.
function screenshotCall (method, args = {}) {
  const g = args.groupId
  switch (method) {
    case 'init': return P({ ok: true })
    case 'identity:get': return P({ pubkey: SELF })
    case 'profile:get': return P({ ...PROFILE })
    case 'spaces:list': return P(clone(SPACES))
    case 'list:getAll': return P(clone(LISTS[g] || []))
    case 'item:getAll': return P(clone(ITEMS[args.listId] || []))
    case 'list:previews': return P(Object.fromEntries((LISTS[g] || []).map((l) => [l.id, preview(l)])))
    case 'item:getPhoto': return P(PHOTOS.oil)
    case 'member:getRemoved': return P([])
    case 'crew:list': return P({ crews: [], canEdit: true })
    case 'space:status': return P({ available: true, writable: true, conns: 2, members: 3, lists: 6, away: null, clock: [] })
    case 'note:getPhoto': return P(PHOTOS[args.hash])
    case 'member:getAll': return P(clone(MEMBERS[g] || []))
    case 'member:publish': return P({ published: true })
    case 'donation:status': return P({ due: false, shown: true, firstUseAt: FROZEN_MS })
    case 'item:suggest': return P([])
    case 'shell:navState': return P({ ok: true })
    default: return P(null)
  }
}

// Freeze Date so any relative-time rendering (and future date-dependent UI) is
// deterministic across runs. Mirrors PearGuard's fixtures.
function freezeDate () {
  const OrigDate = window.Date
  const FrozenDate = function (...a) { return a.length === 0 ? new OrigDate(FROZEN_MS) : new OrigDate(...a) }
  FrozenDate.now = () => FROZEN_MS
  FrozenDate.parse = OrigDate.parse
  FrozenDate.UTC = OrigDate.UTC
  FrozenDate.prototype = OrigDate.prototype
  window.Date = FrozenDate
}

export const SCREENSHOT_SCENE =
  (typeof window !== 'undefined' && Number.isInteger(window.__PEARLIST_SCREENSHOT_SCENE))
    ? window.__PEARLIST_SCREENSHOT_SCENE
    : null

export const SCREENSHOT_ROUTE = SCREENSHOT_SCENE != null ? (ROUTES[SCREENSHOT_SCENE] || {}) : null

export { screenshotCall }

// Prepare the environment for a clean capture: force the dark theme, mark the
// guided tour as already seen (so it never overlays the frame), close the list that
// was open and freeze the clock. Called by ipc.js once, at import, when a scene is active.
export function installScreenshotEnv () {
  try { window.localStorage.setItem('pearlist:theme', 'dark') } catch {}
  try { window.localStorage.setItem('pearlist:tourSeen:v3', '1') } catch {}
  try { window.localStorage.removeItem('pearlist:place') } catch {} // or the list of the scene before reopens
  try { window.localStorage.setItem('pearlist:cardorder:fam', JSON.stringify(['groceries', 'lake', 'chores', 'packing', 'gifts', 'hardware'])) } catch {}
  freezeDate()
}
