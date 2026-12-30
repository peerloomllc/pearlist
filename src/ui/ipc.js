// IPC bridge to the worklet, matching the suite's window.pear = { call, on }
// shape. In a real shell, ReactNativeWebView carries { id, method, args } to the
// worklet and the shell calls window.__pearResponse / window.__pearEvent back.
// In a plain browser (design/dev preview) we fall back to an in-memory mock that
// mirrors the worklet methods, so the screens are fully clickable without a phone.

import { SCREENSHOT_SCENE, screenshotCall, installScreenshotEnv } from './screenshot-fixtures.js'
import aisles from '../aisles.js'
import { planCrew, copyFor, savedCrews, withCrew, withoutCrew } from '../crews.js'

const inShell = typeof window !== 'undefined' && !!window.ReactNativeWebView

// Screenshot mode: the shell injected a scene number, so drive the UI from
// deterministic fixtures instead of the worklet (or the browser mock). Prepare
// the capture environment (dark theme, no tour, frozen clock) once, at import.
if (SCREENSHOT_SCENE != null) installScreenshotEnv()

// --- real bridge ----------------------------------------------------------
const pending = new Map()
let nextId = 1
const listeners = new Map()

if (typeof window !== 'undefined') {
  window.__pearResponse = (msg) => {
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.error) {
      // `error` is the message and only the message - core keeps the stack on a
      // separate field precisely so this line cannot put it in front of a user
      // (see peerloom-core engine.js dispatch). Carry the extras onto the Error
      // so the WebView console still has them, without them reaching the UI: the
      // UI renders `.message` via userText, never the whole Error.
      const err = new Error(msg.error)
      if (msg.code) err.code = msg.code
      if (msg.stack) { err.workletStack = msg.stack; console.warn('[worklet] ' + msg.stack) }
      p.reject(err)
    } else p.resolve(msg.result)
  }
  window.__pearEvent = (name, data) => {
    const set = listeners.get(name)
    if (set && set.size) { for (const fn of set) { try { fn(data) } catch {} } }
    // No listener yet (e.g. a deep link delivered before React mounted): buffer
    // it and replay when a listener for this event subscribes.
    else earlyEvents.push([name, data])
  }
}

// Events that arrived before any listener was registered.
const earlyEvents = []

function realCall (method, args) {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    window.ReactNativeWebView.postMessage(JSON.stringify({ id, method, args: args || {} }))
  })
}

export function on (event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set())
  listeners.get(event).add(fn)
  // Replay any events that arrived for this name before a listener existed.
  for (let i = earlyEvents.length - 1; i >= 0; i--) {
    if (earlyEvents[i][0] === event) { const [, data] = earlyEvents.splice(i, 1)[0]; try { fn(data) } catch {} }
  }
  return () => listeners.get(event)?.delete(fn)
}

// Fire-and-forget haptic tap. The shell maps `kind` to expo-haptics; in the
// browser preview it is a no-op. Never throws or blocks the UI.
export function haptic (kind = 'light') {
  try { const p = call('shell:haptic', { kind }); if (p && p.catch) p.catch(() => {}) } catch {}
}

// --- browser mock ---------------------------------------------------------
// Preview helper: index.html?ios simulates an iPhone so you can review the
// iOS-hidden donation state. The real shell sets window.__pearPlatform itself.
if (typeof window !== 'undefined' && !window.__pearPlatform && /(?:\?|&)ios/.test(window.location.search || '')) {
  window.__pearPlatform = 'ios'
}

const rid = (n = 16) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
const MOCK_SELF = 'ab'.repeat(32) // this preview device's pubkey
// A few common groceries so the preview shows suggestions before you add anything.
const MOCK_RECENTS = ['Milk', 'Eggs', 'Bread', 'Bananas', 'Coffee beans', 'Butter', 'Chicken', 'Spinach']
  .map((text, i) => ({ norm: text.toLowerCase(), text, count: 10 - i, lastAt: 0 }))
const mock = { groups: new Map(), profile: null, recents: MOCK_RECENTS.slice() }
function mockGroup (groupId) {
  const g = mock.groups.get(groupId)
  if (!g) throw new Error('unknown group: ' + groupId)
  return g
}
const newGroup = (groupId, name, inviteKey, owner = true) => ({ groupId, name, inviteKey, owner, lists: new Map(), items: new Map(), members: new Map() })
const mockMethods = {
  init: async () => ({ ok: true }),
  'identity:get': async () => ({ pubkey: MOCK_SELF }),
  'group:create': async ({ name }) => {
    const groupId = rid(22)
    const inviteKey = btoa(JSON.stringify({ groupId, groupKey: rid(64), encryptionKey: rid(64), bootstrap: rid(64), name })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    mock.groups.set(groupId, newGroup(groupId, name || 'Household', inviteKey, true))
    return { groupId, inviteKey }
  },
  'group:join': async ({ inviteKey }) => {
    const groupId = rid(22)
    mock.groups.set(groupId, newGroup(groupId, 'Household', inviteKey, false))
    return { groupId }
  },
  'spaces:list': async () => [...mock.groups.values()].map((g) => ({ groupId: g.groupId, name: g.name, inviteKey: g.inviteKey, owner: g.owner })),
  'space:init': async () => ({ ok: true }),
  'space:retain': async () => ({ ok: true, cleared: 0, cores: 0 }),
  'space:rename': async ({ groupId, name }) => { mockGroup(groupId).name = name; return { ok: true } },
  'space:delete': async ({ groupId }) => { mock.groups.delete(groupId); return { ok: true } },
  'space:forget': async ({ groupId }) => { mock.groups.delete(groupId); return { ok: true } },
  'member:publish': async ({ groupId }) => {
    mockGroup(groupId).members.set(MOCK_SELF, { pubkey: MOCK_SELF, displayName: mock.profile?.displayName || 'You', avatar: mock.profile?.avatar || null })
    return { published: true }
  },
  'member:getAll': async ({ groupId }) => [...mockGroup(groupId).members.values()],
  'list:create': async ({ groupId, name, kind }) => {
    const id = rid(); mockGroup(groupId).lists.set(id, { id, name: name || '', kind: kind || 'list', assignee: null, deleted: false }); return { listId: id }
  },
  'list:rename': async ({ groupId, listId, name }) => { mockGroup(groupId).lists.get(listId).name = name; return { ok: true } },
  'list:setKind': async ({ groupId, listId, kind }) => { mockGroup(groupId).lists.get(listId).kind = kind || 'list'; return { ok: true } },
  'list:setNotifyOnComplete': async ({ groupId, listId, mode }) => { mockGroup(groupId).lists.get(listId).notifyOnComplete = mode || 'off'; return { ok: true } },
  'list:delete': async ({ groupId, listId }) => { mockGroup(groupId).lists.get(listId).deleted = true; return { ok: true } },
  'list:assign': async ({ groupId, listId, assignee }) => { mockGroup(groupId).lists.get(listId).assignee = assignee || null; return { ok: true } },
  'list:getAll': async ({ groupId }) => [...mockGroup(groupId).lists.values()].filter(l => !l.deleted),
  'list:setColor': async ({ groupId, listId, color }) => { const l = mockGroup(groupId).lists.get(listId); if (color && color !== 'default') l.color = color; else delete l.color; return { ok: true } },
  'list:setLabels': async ({ groupId, listId, labels }) => { const l = mockGroup(groupId).lists.get(listId); const next = [...new Set((labels || []).map(s => String(s).trim()).filter(Boolean))].slice(0, 10); if (next.length) l.labels = next; else delete l.labels; return { ok: true, labels: next } },
  'list:setPinned': async ({ groupId, listId, pinned }) => { const l = mockGroup(groupId).lists.get(listId); if (pinned === true) l.pinned = true; else delete l.pinned; return { ok: true } },
  'list:previews': async ({ groupId }) => {
    const g = mockGroup(groupId)
    const out = {}
    for (const l of g.lists.values()) {
      if (l.deleted) continue
      const rows = [...g.items.values()].filter(i => i.listId === l.id && !i.deleted)
      const ordered = rows.slice().sort((a, b) => (a.checked === b.checked ? 0 : a.checked ? 1 : -1))
      out[l.id] = { open: rows.filter(i => !i.checked).length, total: rows.length, lines: ordered.slice(0, 8).map(i => ({ text: String(i.text || ''), checked: !!i.checked })), photos: [] }
    }
    return out
  },
  'item:add': async ({ groupId, listId, text, qty }) => {
    const id = rid()
    mockGroup(groupId).items.set(id, { id, listId, text: text || '', qty: qty || 1, checked: false, assignee: null, deleted: false })
    const t = String(text || '').trim()
    if (t) { const norm = t.toLowerCase(); const ex = mock.recents.find((x) => x.norm === norm); if (ex) { ex.count++; ex.text = t } else mock.recents.push({ norm, text: t, count: 1, lastAt: 0 }) }
    return { itemId: id }
  },
  'item:suggest': async ({ prefix, limit } = {}) => {
    const p = String(prefix || '').trim().toLowerCase()
    let items = mock.recents
    if (p) items = items.filter((x) => x.norm !== p && (x.norm.startsWith(p) || x.norm.split(/\s+/).some((w) => w.startsWith(p))))
    return items.slice().sort((a, b) => b.count - a.count).slice(0, Math.max(1, Math.min(limit || 5, 10))).map((x) => x.text)
  },
  'item:toggle': async ({ groupId, listId, itemId, checked }) => { mockGroup(groupId).items.get(itemId).checked = !!checked; return { ok: true } },
  'item:edit': async ({ groupId, listId, itemId, text, qty, note, url }) => {
    const it = mockGroup(groupId).items.get(itemId)
    if (text !== undefined) it.text = text
    if (qty !== undefined) it.qty = qty
    if (note !== undefined) it.note = note ? String(note) : ''
    if (url !== undefined) it.url = url ? (/^https?:\/\//i.test(url) ? url : 'https://' + url) : ''
    return { ok: true }
  },
  'item:assign': async ({ groupId, listId, itemId, assignee }) => { mockGroup(groupId).items.get(itemId).assignee = assignee || null; return { ok: true } },
  'item:assignMany': async ({ groupId, itemId, assignees }) => {
    const g = mockGroup(groupId); const it = g.items.get(itemId)
    const mates = [...g.items.values()].filter((r) => !r.deleted && (r.id === it.id || (it.crew && r.crew === it.crew)))
    const plan = planCrew(mates, assignees || [], rid())
    for (const r of [...plan.keep, ...plan.reassign.map((x) => x.row)]) if (plan.crew) r.crew = plan.crew
    for (const { row, assignee } of plan.reassign) row.assignee = assignee
    for (const a of plan.create) { const id = rid(); g.items.set(id, copyFor(it, { id, assignee: a, crew: plan.crew, createdBy: 'me', now: Date.now() })) }
    for (const r of plan.remove) r.deleted = true
    return { ok: true, crew: plan.crew }
  },
  'crew:list': async ({ groupId }) => { const g = mockGroup(groupId); return { crews: savedCrews({ crews: g.crews || {} }), canEdit: true } },
  'crew:save': async ({ groupId, crewId, name, members }) => { const g = mockGroup(groupId); const id = crewId || rid(); g.crews = withCrew({ crews: g.crews || {} }, { id, name, members, now: Date.now() }); return { crewId: id } },
  'crew:delete': async ({ groupId, crewId }) => { const g = mockGroup(groupId); g.crews = withoutCrew({ crews: g.crews || {} }, crewId); return { ok: true } },
  'item:delete': async ({ groupId, listId, itemId, all }) => {
    const g = mockGroup(groupId); const it = g.items.get(itemId)
    const rows = [...g.items.values()].filter((r) => !r.deleted && (r === it || (all && it.crew && r.crew === it.crew)))
    for (const r of rows) r.deleted = true
    return { ok: true, itemIds: rows.map((r) => r.id) }
  },
  'item:restore': async ({ groupId, itemIds, uncheck }) => {
    const g = mockGroup(groupId)
    return { itemIds: itemIds.map((old) => { const id = rid(); g.items.set(id, { ...g.items.get(old), id, deleted: false, ...(uncheck ? { checked: false } : {}) }); return id }) }
  },
  'item:getAll': async ({ groupId, listId }) => [...mockGroup(groupId).items.values()].filter(i => i.listId === listId && !i.deleted),
  // Mirrors the worklet's ai:* methods using the same offline classifier, so the
  // browser preview groups a grocery list by aisle without a phone.
  'ai:categorize': async ({ groupId, itemId }) => {
    const it = mockGroup(groupId).items.get(itemId)
    it.category = aisles.classifyAisle(it.text); return { category: it.category }
  },
  // A user drag, or clearing the aisle to pull an item back out to Other. The
  // browser preview has no RN shell, so there are no Learned Aisles overrides
  // here; `by: 'user'` is the only caller.
  'ai:setCategory': async ({ groupId, itemId, category, by }) => {
    const it = mockGroup(groupId).items.get(itemId)
    if (it && by === 'user' && (category == null || category === '')) { delete it.category; delete it.catBy; return { category: null } }
    const aisle = aisles.normalizeAisle(category) || (by === 'user' ? aisles.sanitizeCustomAisle(category) : null)
    if (it && aisle) { it.category = aisle; if (by === 'user') it.catBy = 'user' }
    return { category: it?.category, catBy: it?.catBy }
  },
  'ai:categorizeList': async ({ groupId, listId, force }) => {
    let categorized = 0
    for (const it of mockGroup(groupId).items.values()) {
      if (it.listId !== listId || it.deleted || (!force && it.category)) continue
      it.category = aisles.classifyAisle(it.text); categorized++
    }
    return { categorized }
  },
  'profile:get': async () => mock.profile,
  'profile:set': async ({ displayName, ...rest }) => {
    if (!displayName || !displayName.trim()) throw new Error('displayName required')
    const p = { ...(mock.profile || {}), displayName: displayName.trim().slice(0, 64), updatedAt: Date.now(), v: 1 }
    if ('avatar' in rest) { if (rest.avatar) p.avatar = rest.avatar; else delete p.avatar }
    mock.profile = p
    for (const g of mock.groups.values()) if (g.members.has(MOCK_SELF)) g.members.set(MOCK_SELF, { pubkey: MOCK_SELF, displayName: p.displayName, avatar: p.avatar || null })
    return p
  },
  // Donation reminder: ?donate forces "due" so it can be previewed on demand.
  'donation:status': async () => ({ due: /(?:\?|&)donate/.test(window.location.search || ''), shown: false, firstUseAt: 0 }),
  'donation:dismiss': async () => ({ ok: true }),
  // Saved list templates, device-local. The preview keeps them in the mock only.
  'template:list': async () => (mock.templates || []).map((t) => ({ id: t.id, name: t.name, kind: t.kind, count: t.entries.length, updatedAt: t.updatedAt })),
  'template:save': async ({ groupId, listId, name }) => {
    const g = mockGroup(groupId)
    const list = g.lists.get(listId)
    if (!list) throw new Error('list not found')
    const entries = [...g.items.values()].filter((i) => i.listId === listId && !i.deleted).map((i) => ({ text: i.text, qty: i.qty || 1 }))
    if (!entries.length) throw new Error('nothing to save: the list is empty')
    mock.templates = mock.templates || []
    const title = (name || list.name || 'Saved list').trim()
    mock.templates = mock.templates.filter((t) => t.name.toLowerCase() !== title.toLowerCase())
    mock.templates.unshift({ id: 'tpl' + Date.now(), name: title, kind: list.kind, entries, updatedAt: Date.now() })
    return { name: title, count: entries.length }
  },
  'template:delete': async ({ id }) => { mock.templates = (mock.templates || []).filter((t) => t.id !== id); return { deleted: true } },
  'template:apply': async ({ groupId, id }) => {
    const t = (mock.templates || []).find((x) => x.id === id)
    if (!t) throw new Error('template not found')
    const { listId } = await mockCall('list:create', { groupId, name: t.name, kind: t.kind })
    for (const e of t.entries) await mockCall('item:add', { groupId, listId, text: e.text, qty: e.qty })
    return { listId, added: t.entries.length }
  },
  // Off-LAN relay toggle. In the preview it is just a remembered boolean.
  'relay:get': async () => ({ useRelay: mock.useRelay !== false, configured: true }),
  'seeder:list': async () => [],
  'seeder:pair': async () => { throw new Error('Pairing needs the app') },
  'seeder:stop': async () => ({ stopped: true, dropping: 0 }),
  'relay:set': async ({ on }) => { mock.useRelay = on !== false; return { useRelay: mock.useRelay } },
  'relay:stats': async () => ({ useRelay: mock.useRelay !== false, relaying: { attempts: 0, successes: 0, aborts: 0 }, punches: { consistent: 0, random: 0, open: 0 }, connections: 1, randomized: false }),
  // Shell actions (real shell intercepts these; here we approximate for preview).
  'shell:openUrl': async ({ url }) => { try { window.open(url, '_blank', 'noopener') } catch {} return { ok: true } },
  'shell:share': async ({ title, text }) => { try { if (navigator.share) await navigator.share({ title, text }); else alert('Share:\n\n' + text) } catch {} return { ok: true } },
  'shell:canOpenURL': async () => ({ can: false }),
  'shell:openSettings': async () => ({ ok: true }),
  'shell:clipboard': async ({ text }) => { try { await navigator.clipboard?.writeText?.(text) } catch {} return { ok: true } },
  'shell:haptic': async () => ({ ok: true }),
  'shell:navState': async () => ({ ok: true }),
  'shell:notifications:get': async () => ({ enabled: false }),
  'shell:notifications:set': async ({ enabled }) => ({ enabled: !!enabled }),
  // Daily reminder. Preview-only: remembered in mock state, never scheduled.
  // Per-item reminders. Preview-only: remembered in mock state, never scheduled.
  'item:setRepeat': async ({ repeat }) => ({ repeat: repeat || null }),
  'item:setReminder': async ({ remindAt }) => ({ remindAt: remindAt ?? null }),
  'reminder:pending': async () => ({ reminders: [], dropped: 0 }),
  'shell:reminder:get': async () => ({ ...(mock.reminder || { enabled: false, hour: 18, minute: 0 }) }),
  'shell:reminder:set': async ({ enabled, hour, minute }) => {
    mock.reminder = { enabled: !!enabled, hour: Number(hour) || 0, minute: Number(minute) || 0 }
    return { ...mock.reminder, notificationsEnabled: true }
  },
  'shell:clock:get': async () => ({ offset: null }),
  'shell:bgsync:get': async () => ({ supported: false, enabled: false }),
  'shell:bgsync:set': async ({ enabled }) => ({ supported: false, enabled: !!enabled }),
  'shell:scanQr': async () => { const code = window.prompt ? window.prompt('Paste an invite code (camera scan on device):') : null; return { code: code || null } },
  // Browser preview stands in for the OS file pickers: a download for save, a
  // paste box for pick. Enough to exercise the flow without a device.
  'shell:saveFile': async ({ filename, content }) => {
    try {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
      a.download = filename || 'pearlist-export.json'
      a.click()
      URL.revokeObjectURL(a.href)
    } catch {}
    return { ok: true }
  },
  // Backup: enough for the browser preview to exercise the flow. The real ones
  // live in the worklet (src/listMethods.js); this only has to be shaped the same.
  'backup:export': async ({ learnedAisles, customAisles } = {}) => {
    const spaces = [...mock.groups.values()].map((g) => ({
      name: g.name,
      ...(customAisles && customAisles[g.groupId] ? { customAisles: customAisles[g.groupId] } : {}),
      lists: [...g.lists.values()].filter((l) => !l.deleted).map((l) => ({
        name: l.name, kind: l.kind, notifyOnComplete: l.notifyOnComplete,
        items: [...g.items.values()].filter((i) => i.listId === l.id && !i.deleted),
      })),
    }))
    const doc = { kind: 'pearlist-backup', version: 1, exportedAt: 0, spaces, ...(learnedAisles && Object.keys(learnedAisles).length ? { learnedAisles } : {}) }
    const lists = spaces.reduce((n, s) => n + s.lists.length, 0)
    const items = spaces.reduce((n, s) => n + s.lists.reduce((m, l) => m + l.items.length, 0), 0)
    return { json: JSON.stringify(doc, null, 2), filename: 'pearlist-backup-preview.json', counts: { spaces: spaces.length, lists, items, templates: 0, learnedAisles: Object.keys(learnedAisles || {}).length } }
  },
  'backup:import': async ({ jsonString }) => {
    let doc
    try { doc = JSON.parse(jsonString) } catch { throw new Error('that file is not readable as JSON') }
    if (!doc || doc.kind !== 'pearlist-backup') throw new Error('that file is not a PearList backup')
    const created = []
    let lists = 0, items = 0
    for (const sp of (doc.spaces || [])) {
      const groupId = rid(22)
      const g = newGroup(groupId, sp.name || 'Space', 'mock-' + groupId, true)
      for (const l of (sp.lists || [])) {
        const id = rid()
        g.lists.set(id, { id, name: l.name || 'List', kind: l.kind || 'list', assignee: null, deleted: false, notifyOnComplete: l.notifyOnComplete })
        lists++
        for (const it of (l.items || [])) {
          const iid = rid()
          g.items.set(iid, { id: iid, listId: id, text: it.text || '', qty: it.qty || 1, checked: it.checked === true, assignee: null, deleted: false, category: it.category, catBy: it.catBy })
          items++
        }
      }
      mock.groups.set(groupId, g)
      created.push({ groupId, name: g.name, customAisles: sp.customAisles || [] })
    }
    if (!created.length) throw new Error('that backup has nothing in it')
    return { spaces: created, learnedAisles: doc.learnedAisles || {}, counts: { spaces: created.length, lists, items, templates: 0, learnedAisles: Object.keys(doc.learnedAisles || {}).length } }
  },
  'shell:pickFile': async () => {
    const content = window.prompt ? window.prompt('Paste an exported PearList space (JSON):') : null
    return content ? { canceled: false, content, name: 'pasted.json' } : { canceled: true }
  },
}
// Browser design preview: open index.html?seed to land on a populated list
// instead of onboarding. Seeds lazily on the first mock call (after all module
// state is initialized), so it is order-independent. No effect in a real shell.
let seeded = false
function seedIfRequested () {
  if (seeded) return
  seeded = true
  if (typeof window === 'undefined') return
  if (!/(?:\?|&)seed/.test(window.location.search || '')) return
  const me = (g) => g.members.set(MOCK_SELF, { pubkey: MOCK_SELF, displayName: mock.profile?.displayName || 'You', avatar: mock.profile?.avatar || null })
  const member = (g, pk, name) => g.members.set(pk, { pubkey: pk, displayName: name, avatar: null })
  const list = (g, name, assignee = null, kind = 'list') => { const id = rid(); g.lists.set(id, { id, name, assignee, kind, deleted: false }); return id }
  const item = (g, listId, text, extra = {}) => { const id = rid(); g.items.set(id, { id, listId, text, qty: 1, checked: false, assignee: null, deleted: false, ...extra }) }

  // Space 1: Family
  const SAM = '5a'.repeat(32); const ALEX = 'a1'.repeat(32)
  const fam = newGroup(rid(22), 'Family', 'mock-fam')
  me(fam); member(fam, SAM, 'Sam'); member(fam, ALEX, 'Alex')
  const groceries = list(fam, 'Groceries', null, 'grocery'); const chores = list(fam, 'Chores', ALEX, 'chore')
  item(fam, groceries, 'Oat milk', { qty: 2 }); item(fam, groceries, 'Sourdough'); item(fam, groceries, 'Coffee beans', { checked: true })
  item(fam, groceries, 'Spinach', { assignee: SAM }); item(fam, groceries, 'Lemons', { qty: 6, checked: true })
  item(fam, chores, 'Water the plants', { assignee: ALEX }); item(fam, chores, 'Take out recycling', { checked: true })
  mock.groups.set(fam.groupId, fam)

  // Space 2: Party Crew (different people, separate)
  const JORDAN = 'c3'.repeat(32); const RILEY = 'd4'.repeat(32)
  const party = newGroup(rid(22), 'Party Crew', 'mock-party')
  me(party); member(party, JORDAN, 'Jordan'); member(party, RILEY, 'Riley')
  const supplies = list(party, 'Supplies', JORDAN)
  item(party, supplies, 'Cups + plates'); item(party, supplies, 'Ice', { qty: 3 }); item(party, supplies, 'Playlist', { assignee: RILEY, checked: true })
  mock.groups.set(party.groupId, party)
}

async function mockCall (method, args) {
  seedIfRequested()
  const fn = mockMethods[method]
  if (!fn) throw new Error('unknown method: ' + method)
  return fn(args || {})
}

export const call = SCREENSHOT_SCENE != null ? screenshotCall : (inShell ? realCall : mockCall)
export const isMock = !inShell

if (typeof window !== 'undefined') window.pear = { call, on }
