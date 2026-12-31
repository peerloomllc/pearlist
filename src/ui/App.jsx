import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import QRCode from 'qrcode'
import jsQR from 'jsqr'
import { call, on, isMock, haptic } from './ipc.js'
import { SCREENSHOT_SCENE, SCREENSHOT_ROUTE } from './screenshot-fixtures.js'
import { colors as c, spacing as sp, radius as r, FONT, MONO, setTheme, loadTheme, setSystemScheme } from './theme.js'
import { APP_ICON } from './appIcon.js'
import aisles from '../aisles.js'
import { sortNoteRows, splitLines, joinLines } from '../noteText.js'
import { splitLinks, firstLink, siteName } from '../links.js'
import { movingPicture } from './pictureData.js'
import { nextCollapseState } from '../autoCollapse.js'
import { shouldClear } from '../clearOnChecked.js'
import { checkedLast } from '../checkedLast.js'
import { relaySummary } from '../relaySummary.js'
import { LIST_COLORS, normalizeColor, isPinned, normalizeLabels, spaceLabels, hasLabels, LABELS_MAX, LABEL_MAX_LEN } from '../listStyle.js'
import { orderCards, moveCard, moveStep } from '../cardOrder.js'
import { addCategory } from '../addToGroup.js'
import { pairLinkProblem } from '../linkShape.js'
import { plainReason, terminated } from '../userText.js'
import { isMyRow, isMine, myDeviceKeys } from '../selfKeys.js'
import { collapseCrews, crewOf } from '../crews.js'
import { deviceRemovalMessage } from '../removalText.js'
import { syncTrouble, onlyOnThisPhone, awayText, clockNotice } from '../syncStatus.js'
import { itemPresets, dailyPresets, describeWhen, stepDays, stepMinutes, defaultExact } from '../reminderPresets.js'
import { nextOccurrence, scheduleOf } from '../repeatTime.js'
import { groupByReminder } from '../reminderGroups.js'
import { whatsNew, boldParts } from './whatsNew.js'
import { inviteName, inviteSpace } from '../shownText.js'
import { findInvite } from '../invite.js'
import { typedQty } from '../typedQty.js'
import RELEASE_NOTES from '../../whats-new.json'
import { ShareNetwork, Trash, Link, CaretRight, CaretLeft, CaretDown, X, Check, Plus, Minus, DotsThree, DotsSixVertical, ShoppingCart, Broom, ListChecks, ListBullets, Note, Lightning, CheckCircle, ArrowSquareOut, Info, GearSix, House, Sparkle, BellRinging, ArrowsClockwise, DeviceMobile, UsersThree, UserMinus, SignOut, PencilSimple, Palette, Broadcast, Archive, Camera, Image as ImageIcon, SquaresFour, Rows, PushPin, Tag } from '@phosphor-icons/react'

// Single-sourced from app.json's expo.version: scripts/build-ui.mjs substitutes
// __APP_VERSION__ at bundle time, and every release rebuilds the bundle (release.sh
// runs `npm run verify` -> build:ui), so the number on the Settings screen cannot
// drift from the shipped one. The typeof guard keeps a bundler that does not
// define it from crashing the whole UI on an undefined global.
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'
// [{ license, texts: [{ packages, text }] }], also from the build (scripts/licenses.mjs).
const LICENSES = typeof __LICENSES__ === 'object' ? __LICENSES__ : []
// Suite donation config (shared across PeerLoom apps). See the canonical spec at
// peerloomllc/patterns/btc-donation-sheet.md; constants are identical everywhere.
const LIGHTNING_ADDRESS = 'peerloomllc@strike.me'
const STRIKE_TIP_URL = 'https://strike.me/peerloomllc/'
// Strike deposit address (custodial, derived from Strike's xpub, so reuse is
// fine). Empty string hides the on-chain row. Rotate here in one line.
const BTC_ONCHAIN_ADDRESS = 'bc1q0kksenz3j4u9ppe6f4krclvzwxk7sjy00cc9cf'
// Shared height so every option box (buttons, copy fields, wallet rows) lines up.
const DONATE_OPTION_MIN_H = 56
const BUYMEACOFFEE_URL = 'https://buymeacoffee.com/peerloomllc'
const LIGHTNING_WALLETS = [
  { name: 'Strike', url: 'https://strike.me', desc: 'Simple Lightning payments' },
  { name: 'Cash App', url: 'https://cash.app', desc: 'Send Bitcoin via Lightning' },
  { name: 'Wallet of Satoshi', url: 'https://walletofsatoshi.com', desc: 'Beginner-friendly Lightning wallet' },
  { name: 'Phoenix', url: 'https://phoenix.acinq.co', desc: 'Self-custodial Lightning wallet' },
]
// The shell injects window.__pearPlatform ('ios'|'android') before the bundle.
// (The donation UI used to be hidden on iOS pending the App Store release; it now
// ships on both platforms, so the only caller left is the tour's platform slide.)
const isIOS = () => typeof window !== 'undefined' && window.__pearPlatform === 'ios'

const openUrl = (url) => { try { call('shell:openUrl', { url }) } catch {} }

// List categories. The `kind` field on a list row (see listWire.js LIST_KINDS)
// drives its icon, color, and the Lists-page section it groups under. Array
// order is the section display order; the generic 'list' is the default + last.
//
// 'note' is the odd one out: it is not a checklist at all, it opens a NoteEditor
// instead of an item list (see noteText.js). Its colour is its own `c.note`
// token rather than a reused one - the 2026-07-13 c.accent audit found the
// palette's four list colours are all doing distinguishing work in a now
// five-way selector, so a fifth kind needs a fifth colour.
const CATEGORIES = [
  { key: 'grocery', label: 'Shopping', section: 'Shopping', Icon: ShoppingCart, color: c.success },
  { key: 'chore', label: 'Chores', section: 'Chores', Icon: Broom, color: c.warn },
  { key: 'todo', label: 'To-dos', section: 'To-dos', Icon: ListChecks, color: c.accent },
  { key: 'note', label: 'Note', section: 'Notes', Icon: Note, color: c.note },
  { key: 'list', label: 'List', section: 'Lists', Icon: ListBullets, color: c.text.muted },
]
const categoryOf = (kind) => CATEGORIES.find((x) => x.key === kind) || CATEGORIES[CATEGORIES.length - 1]

// Completion-notification modes (see listWire.js). When someone checks items on
// a list, its overseer (list.assignee) is notified per this mode. Absent ->
// derive: chore lists default to 'done', everything else to 'off'.
const NOTIFY_MODES = [
  { key: 'done', label: 'When all done', hint: 'One alert when the last item is checked' },
  { key: 'each', label: 'Every completion', hint: 'An alert each time an item is checked' },
  { key: 'off', label: 'Off', hint: 'No completion alerts' },
]
const notifyModeOf = (key) => NOTIFY_MODES.find((m) => m.key === key) || NOTIFY_MODES[0]
const effectiveNotifyMode = (list) => (['off', 'each', 'done'].includes(list?.notifyOnComplete) ? list.notifyOnComplete : (list?.kind === 'chore' ? 'done' : 'off'))

// Invite links. The raw invite is an opaque base64url blob (from the core
// encoder); we present it as a real https link so a plain text/QR share opens
// the app via the deep-link intent filter (see app.json). The blob rides in the
// URL fragment so it never reaches peerloomllc.com's server (it grants access).
const INVITE_URL_BASE = 'https://peerloomllc.com/pearlist/join'
function inviteUrl (key) { return key ? `${INVITE_URL_BASE}#${key}` : '' }
// One name for a linked device, used by the roster and by the Settings summary
// line so the two cannot disagree. `platform` is device-link's own fallback and
// is a bare string like "android"; `fallback` lets the rename field start EMPTY
// rather than pre-filled with a placeholder the user would have to clear first.
function deviceLabel (d, fallback = 'Unnamed device') {
  if (!d) return fallback
  return (d.nickname && String(d.nickname).trim()) || d.platform || fallback
}

function initialsFor (label) {
  const s = (label || '').trim()
  if (!s) return '?'
  const parts = s.split(/\s+/)
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : s.slice(0, 2)).toUpperCase()
}
// Cap for an animated (gif/webp) avatar kept as raw base64. Static photos are
// downscaled far below this. Base64 inflates ~4/3, so the worklet's stored-value
// cap must clear this * 1.4.
const AVATAR_MAX_BYTES = 2 * 1024 * 1024
function avatarSrc (avatar) {
  if (typeof avatar !== 'string' || !avatar) return null
  return avatar.startsWith('data:') ? avatar : 'data:image/jpeg;base64,' + avatar
}
function readFileDataUrl (file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(fr.result)
    fr.onerror = reject
    fr.readAsDataURL(file)
  })
}
// Downscale + re-encode to keep the avatar small (stored inline in the profile).
function compressToAvatar (dataUrl, max = 256, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height))
      const w = Math.round(img.width * scale); const h = Math.round(img.height * scale)
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h
      canvas.getContext('2d').drawImage(img, 0, 0, w, h)
      resolve(canvas.toDataURL('image/jpeg', quality))
    }
    img.onerror = reject
    img.src = dataUrl
  })
}

// A GIF or animated WebP without its hidden data, or null for a picture that does not
// move. That one is redrawn (compressToAvatar), which leaves hidden data out too.
async function animatedAvatar (file) {
  if (file.type !== 'image/gif' && file.type !== 'image/webp') return null
  const moving = movingPicture(new Uint8Array(await file.arrayBuffer()))
  return moving && new Blob([moving.bytes], { type: moving.type })
}

// Opening a picker from a WebView <input type="file"> takes us to another app, and
// the shell's freeze recovery reloads the WebView on a return after 20 s or more
// unless it knows an OS screen is open. A reload loses the picked file. Fire and
// forget, then click in the same tap: an await here could cost the user gesture
// the WebView needs before it will open a chooser.
function openFilePicker (ref) {
  try { const p = call('shell:osScreen', {}); if (p && p.catch) p.catch(() => {}) } catch {}
  ref.current?.click()
}

// Item photos (proposals/2026-09-23-item-photos.md). 1600 px at q0.85 keeps small
// print on a label readable at 2x zoom; the 192 px thumbnail is what the list row
// shows. JPEG everywhere: WKWebView cannot encode WebP and silently falls back to a
// much bigger PNG. Drawing an <img> applies EXIF orientation and re-encoding drops
// the EXIF itself, GPS location included.
const PHOTO_EDGE = 1600
const PHOTO_Q = 0.85
const THUMB_EDGE = 192
const THUMB_Q = 0.75
const PHOTO_MAX_BYTES = 1024 * 1024 // the worklet's cap
const dataUrlBytes = (u) => Math.floor((u.length - u.indexOf(',') - 1) * 3 / 4)
// An <img> first, since drawing one applies EXIF orientation everywhere we run.
// createImageBitmap as the fallback: picking a 12 MP shelf photo on the emulator
// failed to decode through <img> once in three tries and worked on the retry, and a
// user should not have to pick the photo twice.
function loadImageFile (file) {
  const viaImg = () => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')) }
    img.src = url
  })
  return viaImg().catch((err) => {
    if (typeof createImageBitmap !== 'function') throw err
    return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw err })
  })
}
function encodeImage (img, edge, quality) {
  const iw = img.naturalWidth || img.width; const ih = img.naturalHeight || img.height
  const scale = Math.min(1, edge / Math.max(iw, ih))
  const w = Math.max(1, Math.round(iw * scale)); const h = Math.max(1, Math.round(ih * scale))
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d'); ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  return { url: canvas.toDataURL('image/jpeg', quality), w, h }
}
// Decode once, encode twice. Decoding the 10-12 MP original is most of the cost
// (about 4 s on the emulator), so it must not happen per size.
async function prepareItemPhoto (file) {
  const img = await loadImageFile(file)
  let full = encodeImage(img, PHOTO_EDGE, PHOTO_Q)
  // A very busy photo can pass the cap at q0.85. Step the quality down before
  // giving up, rather than refusing a photo the user just took.
  for (const q of [0.75, 0.65]) { if (dataUrlBytes(full.url) <= PHOTO_MAX_BYTES) break; full = encodeImage(img, PHOTO_EDGE, q) }
  if (dataUrlBytes(full.url) > PHOTO_MAX_BYTES) throw new Error('That photo is too large.')
  const thumb = encodeImage(img, THUMB_EDGE, THUMB_Q)
  return { photo: full.url, thumb: thumb.url, w: full.w, h: full.h }
}

// Data URLs already loaded in this WebView, so a row that remounts, or the sheet
// opening on an item the row already showed, paints at once. Keyed hash:size.
const photoUrlCache = new Map()
function cachePhotoUrl (hash, size, url) {
  if (!hash || !url) return
  photoUrlCache.delete(hash + ':' + size); photoUrlCache.set(hash + ':' + size, url)
  while (photoUrlCache.size > 60) photoUrlCache.delete(photoUrlCache.keys().next().value)
}
// The photo for an item, or null until it is on this phone. The worklet answers
// at once and downloads in the background, so a null is retried for a minute.
function useItemPhoto (groupId, item, size) {
  const hash = item?.photo?.hash || null
  const [src, setSrc] = useState(() => (hash && photoUrlCache.get(hash + ':' + size)) || null)
  useEffect(() => {
    if (!hash || !groupId || !item) { setSrc(null); return }
    const cached = photoUrlCache.get(hash + ':' + size)
    if (cached) { setSrc(cached); return }
    setSrc(null)
    let live = true; let tries = 0; let t = null
    // A note's photo rides its list row, so it is asked for by hash (see NotePhotos).
    const ask = () => (item.note
      ? call('note:getPhoto', { groupId, listId: item.listId, hash, size })
      : call('item:getPhoto', { groupId, listId: item.listId, itemId: item.id, size }))
      .then((u) => { if (!live) return; if (u) { cachePhotoUrl(hash, size, u); setSrc(u) } else if (++tries < 20) t = setTimeout(ask, 3000) })
      .catch(() => {})
    ask()
    return () => { live = false; clearTimeout(t) }
  }, [groupId, hash, size, item?.id, item?.listId])
  return src
}

function PhotoThumb ({ groupId, item, size = 44, onClick, style }) {
  const src = useItemPhoto(groupId, item, 'thumb')
  return (
    <button onClick={(e) => { e.stopPropagation(); onClick?.() }} aria-label='View photo'
      style={{ width: size, height: size, flexShrink: 0, padding: 0, border: `1px solid ${c.edge}`, borderRadius: r.sm, background: c.surface.elevated, overflow: 'hidden', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.text.muted, ...style }}>
      {src ? <img src={src} alt='' style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} /> : <Camera size={Math.round(size * 0.5)} weight='regular' />}
    </button>
  )
}

// Full screen, for reading the label. Tap the photo to zoom in and drag to move
// around; tap again to fit. Shows the thumbnail until the full image is here.
function PhotoViewer ({ groupId, item, onClose }) {
  const full = useItemPhoto(groupId, item, 'full')
  const thumb = useItemPhoto(groupId, item, 'thumb')
  const [zoom, setZoom] = useState(false)
  useEffect(() => { setZoom(false) }, [item?.id])
  const box = useRef(null)
  useBackLayer(true, onClose, box)
  if (!item) return null
  const src = full || thumb
  return (
    <div ref={box} tabIndex={-1} role='dialog' aria-modal='true' aria-label='Photo' style={{ outline: 'none', position: 'fixed', inset: 0, zIndex: 1000, background: '#000', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: sp.md, padding: `calc(var(--pear-safe-top) + ${sp.sm}px) ${sp.base}px ${sp.sm}px` }}>
        <span style={{ ...TWO_LINES, flex: 1, color: '#fff', fontSize: 16, fontWeight: 300 }}>{item.text}</span>
        <button onClick={onClose} aria-label='Close photo' style={{ width: 40, height: 40, borderRadius: '50%', border: 'none', background: 'rgba(255,255,255,0.15)', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><X size={20} weight='bold' /></button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: zoom ? 'auto' : 'hidden', display: zoom ? 'block' : 'flex', alignItems: 'center', justifyContent: 'center', WebkitOverflowScrolling: 'touch' }}>
        {src
          ? <img src={src} alt={item.text} onClick={() => setZoom((z) => !z)}
              style={zoom ? { width: '250%', maxWidth: 'none', display: 'block' } : { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' }} />
          : <span style={{ color: 'rgba(255,255,255,0.7)', fontSize: 15, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: sp.sm }}><Camera size={40} weight='regular' />Waiting for photo</span>}
      </div>
      <div style={{ padding: `${sp.sm}px ${sp.base}px calc(var(--pear-safe-bottom) + ${sp.md}px)`, color: 'rgba(255,255,255,0.6)', fontSize: 12, textAlign: 'center' }}>
        {src ? (zoom ? 'Tap to fit' : 'Tap to zoom') : 'It arrives when a phone that has it is online.'}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Shared primitives (mirrors the suite: pill buttons radius 10, centered
// back-bar titles, bottom-sheet with grab handle + 280ms slide).
// ---------------------------------------------------------------------------

function Spinner ({ size = 22 }) {
  return <div style={{ width: size, height: size, border: `2px solid ${c.border}`, borderTopColor: c.primary, borderRadius: '50%', animation: 'pearlist-spin 0.7s linear infinite' }} />
}

// Haptics are applied globally by a delegated click listener (see App), so
// individual controls need no per-onClick wiring. `data-haptic` opts an element
// into a stronger cue ('warn' for destructive, 'success' for completing).
// Shown when the shell gives up on the worklet (code BACKEND_DOWN). Deliberately
// says the lists are still there: the failure is that nothing can READ them, and
// a user who thinks their lists are gone force-clears app storage, which is the
// one action that would actually lose them.
//
// The reason is on screen and copyable on purpose. It is already written to the
// Android log by bootLog, but nobody reporting this has adb, so the log may as
// well not exist. A tap that produces a pasteable line is the whole point.
function BackendDown ({ reason }) {
  const [copied, setCopied] = useState(false)
  const detail = 'PearList could not start its engine.\n' + String(reason || 'no reason reported')
  async function copyDetail () {
    try { await call('shell:clipboard', { text: detail }); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch {}
  }
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: sp.lg, padding: sp.xl, textAlign: 'center' }}>
      <div style={{ fontSize: 20, fontWeight: 500, color: c.text.primary }}>PearList could not start</div>
      <div style={{ fontSize: 15, lineHeight: 1.5, color: c.text.secondary }}>
        Your lists are still on this phone. The part of PearList that reads them did not start, so there is nothing to show yet.
      </div>
      <div style={{ fontSize: 15, lineHeight: 1.5, color: c.text.secondary }}>
        Close PearList completely and open it again. If that does not help, copy the details below and send them to us, and please do not clear the app's storage - that is the one thing that would lose your lists.
      </div>
      <div style={{ fontFamily: MONO, fontSize: 12, lineHeight: 1.45, color: c.text.muted, background: c.surface.card, border: `1px solid ${c.border}`, borderRadius: r.md, padding: sp.md, textAlign: 'left', whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text', WebkitUserSelect: 'text' }}>
        {detail}
      </div>
      <Button variant="secondary" onClick={copyDetail} data-haptic="success">{copied ? 'Copied' : 'Copy the details'}</Button>
    </div>
  )
}

// The data came from another phone, with a phone-to-phone move or a backup. Two phones
// writing as the same one would damage a shared list, so core does not open a copy
// (DEVICE_FILE). Starting on this phone sets it aside, nothing is deleted.
function CopiedData ({ onStart }) {
  const [busy, setBusy] = useState(false)
  const start = (openCopy) => async () => {
    setBusy(true)
    try { await onStart(openCopy) } catch (e) { fail('Could not start', e); setBusy(false) }
  }
  const line = { fontSize: 15, lineHeight: 1.5, color: c.text.secondary }
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: sp.lg, padding: sp.xl, textAlign: 'center' }}>
      <div style={{ fontSize: 20, fontWeight: 500, color: c.text.primary }}>Your PearList data was copied from another phone</div>
      <div style={line}>To keep your lists safe, this phone needs to start on its own. The copied data is kept on this phone, nothing is deleted.</div>
      <div style={line}>
        To get your lists here, open PearList on the old phone. Invite this phone to your spaces there, or save a copy in Settings under Backup &amp; storage and open it here. Someone who shares your spaces can invite this phone too.
      </div>
      <div>
        <Button disabled={busy} style={{ opacity: busy ? 0.6 : 1 }} onClick={start(false)}>Start on this phone</Button>
        <Button variant='secondary' disabled={busy} style={{ marginTop: sp.sm, opacity: busy ? 0.6 : 1 }} onClick={start(true)}>Open a saved copy</Button>
      </div>
    </div>
  )
}

function Button ({ variant = 'primary', children, style, ...rest }) {
  const base = { width: '100%', padding: '14px 16px', borderRadius: r.lg, fontSize: 16, fontWeight: 400, cursor: 'pointer', fontFamily: FONT }
  const variants = {
    primary: { background: c.primary, color: c.text.onPrimary, border: 'none' },
    secondary: { background: c.surface.input, color: c.text.primary, border: `1px solid ${c.text.muted}` },
    danger: { background: c.error, color: c.text.onPrimary, border: 'none' },
    // A destructive choice that should not compete with the main one beside it.
    dangerOutline: { background: 'transparent', color: c.error, border: `1px solid ${c.error}` },
  }
  return <button data-haptic={variant === 'danger' || variant === 'dangerOutline' ? 'warn' : undefined} style={{ ...base, ...variants[variant], ...style }} {...rest}>{children}</button>
}

function IconButton ({ children, label, style, ...rest }) {
  return <button aria-label={label} style={{ width: 44, height: 44, padding: 0, background: 'none', color: c.text.secondary, border: 'none', fontSize: 22, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', ...style }} {...rest}>{children}</button>
}

function TopBar ({ title, left, right }) {
  return (
    <header style={{ display: 'flex', alignItems: 'center', gap: sp.sm, padding: `calc(var(--pear-safe-top) + ${sp.sm}px) calc(var(--pear-safe-right) + ${sp.md}px) ${sp.sm}px calc(var(--pear-safe-left) + ${sp.md}px)`, borderBottom: `1px solid ${c.border}`, background: c.surface.base, position: 'sticky', top: 0, zIndex: 5 }}>
      <div style={{ width: 44, display: 'flex' }}>{left || null}</div>
      <h1 style={{ ...TWO_LINES, flex: 1, textAlign: 'center', fontSize: 20, fontWeight: 400, margin: 0, color: c.text.primary }}>{title}</h1>
      <div style={{ width: 44, display: 'flex', justifyContent: 'flex-end' }}>{right || null}</div>
    </header>
  )
}

function Field ({ value, onChange, placeholder, onEnter, autoFocus }) {
  return (
    <input
      value={value} placeholder={placeholder} autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) onEnter() }}
      style={{ width: '100%', padding: '12px 14px', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, outline: 'none' }}
    />
  )
}

// `z` lifts a sheet above the others. Every sheet shares zIndex 100, so without it
// the one later in the page wins, whichever opened first.
//
// Three ways out besides the Android back button: tap the backdrop, tap the X, or
// drag the sheet down. The drag only starts on a downward move while the sheet
// (and anything scrollable under the finger) is scrolled to the top, so it never
// fights scrolling. Listeners are native because React's touch handlers are
// passive and cannot preventDefault the page from scrolling along.
const SHEET_EASE = 'transform 280ms cubic-bezier(0.32,0.72,0,1)'
// Module-level back stack for sheets, dialogs, tour and scanner overlays so
// Android Back always dismisses the top-most overlay first.
const _backStack = []
const _backListeners = new Set()
function notifyBackStack () { for (const fn of _backListeners) { try { fn(_backStack.length) } catch {} } }
function popBackStack () {
  if (_backStack.length === 0) return false
  const top = _backStack[_backStack.length - 1]
  top.close()
  return true
}
// With `box`, the window also takes the focus so a screen reader announces it, keeps the
// Tab key inside, closes on Esc and gives the focus back. `from` had it before the
// window drew itself, when a field in it takes the focus on its own.
function useBackLayer (active, onClose, box, from) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!active) return
    const entry = { close: () => closeRef.current?.() }
    _backStack.push(entry)
    notifyBackStack()
    const el = box?.current
    const before = from?.current || document.activeElement
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
    const onKey = (e) => {
      if (_backStack[_backStack.length - 1] !== entry) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); entry.close() }
      if (e.key !== 'Tab') return
      const all = [...el.querySelectorAll('button:not(:disabled), input:not([type=file]):not(:disabled), textarea, select, a[href]')]
      const at = all.indexOf(document.activeElement)
      if (!all.length || (e.shiftKey ? at <= 0 : at === all.length - 1 || at < 0)) { e.preventDefault(); (e.shiftKey ? all[all.length - 1] : all[0])?.focus() }
    }
    if (el) window.addEventListener('keydown', onKey, true)
    return () => {
      const idx = _backStack.lastIndexOf(entry)
      if (idx !== -1) _backStack.splice(idx, 1)
      notifyBackStack()
      if (!el) return
      window.removeEventListener('keydown', onKey, true)
      const now = document.activeElement
      if (before?.isConnected && before !== document.body && (!now || now === document.body || el.contains(now))) before.focus({ preventScroll: true })
    }
  }, [active])
}

// Swipes and drags are off while two fingers zoom or the page is zoomed in: there one
// finger moves the page (`data-zoomed` in theme.js).
const zoomed = () => (window.visualViewport?.scale || 1) > 1.01
const pinching = (e) => e.touches.length > 1 || zoomed()
window.visualViewport?.addEventListener('resize', () => document.documentElement.toggleAttribute('data-zoomed', zoomed()))

// With the iPhone keyboard open the page does not get smaller, it moves up, and the top
// of a tall sheet or of a list ends up off the screen. The part still shown, or null
// when nothing covers the page.
function useShownArea () {
  const [area, setArea] = useState(null)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    // Zoomed in, the part shown is smaller too: that is no keyboard.
    const fit = () => { if (!zoomed()) setArea(document.documentElement.clientHeight - vv.height > 100 ? { top: vv.offsetTop, pageTop: vv.pageTop, height: vv.height } : null) }
    vv.addEventListener('resize', fit)
    vv.addEventListener('scroll', fit)
    window.addEventListener('scroll', fit)
    return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); window.removeEventListener('scroll', fit) }
  }, [])
  return area
}

function BottomSheet ({ open, onClose, title, label, children, z = 100 }) {
  const [render, setRender] = useState(open)
  const [shown, setShown] = useState(false)
  const sheetRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const fromRef = useRef(null)
  useBackLayer(open && render, () => onCloseRef.current?.(), sheetRef, fromRef)
  useEffect(() => {
    if (open) { fromRef.current = document.activeElement; setRender(true); const t = setTimeout(() => setShown(true), 20); return () => clearTimeout(t) }
    setShown(false); const t = setTimeout(() => setRender(false), 280); return () => clearTimeout(t)
  }, [open])
  useEffect(() => {
    const el = sheetRef.current
    if (!render || !el) return
    let start = null // { x, y, t, active, decided }
    let dy = 0
    const scrolledUnder = (node) => {
      for (let n = node; n && n !== el; n = n.parentElement) if (n.scrollTop > 0) return true
      return el.scrollTop > 0
    }
    const onStart = (e) => {
      const t = e.touches[0]
      if (start?.active) el.style.transform = 'translateY(0)' // a second finger came
      start = t && !pinching(e) ? { x: t.clientX, y: t.clientY, t: Date.now(), active: false, decided: false } : null
      dy = 0
    }
    const onMove = (e) => {
      const t = e.touches[0]
      if (!start || !t) return
      const mx = t.clientX - start.x
      const my = t.clientY - start.y
      if (!start.decided) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return
        start.decided = true
        start.active = my > 0 && my > Math.abs(mx) && !scrolledUnder(e.target)
        if (start.active) { start.y = t.clientY; start.t = Date.now(); el.style.transition = 'none' }
      }
      if (!start.active) return
      e.preventDefault()
      dy = Math.max(0, t.clientY - start.y)
      el.style.transform = `translateY(${dy}px)`
    }
    const onEnd = () => {
      if (start?.active) {
        const speed = dy / Math.max(1, Date.now() - start.t) // px per ms
        const dismiss = dy > Math.min(120, el.offsetHeight * 0.3) || (speed > 0.5 && dy > 24)
        el.style.transition = SHEET_EASE
        el.style.transform = dismiss ? 'translateY(100%)' : 'translateY(0)'
        if (dismiss) onCloseRef.current?.()
      }
      start = null
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [render])
  const area = useShownArea()
  // Once more when it stands still: on Android the sheet can still shrink after the first one.
  useEffect(() => {
    if (!area) return
    const show = () => document.activeElement?.scrollIntoView({ block: 'nearest' })
    show()
    const t = setTimeout(show, 300)
    return () => clearTimeout(t)
  }, [area?.height])
  if (!render) return null
  return (
    <div onClick={onClose} style={{ position: 'fixed', left: 0, right: 0, top: area ? area.top : 0, height: area ? area.height : '100%', zIndex: z, background: shown ? 'rgba(0,0,0,0.55)' : 'rgba(0,0,0,0)', transition: 'background 280ms ease', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div ref={sheetRef} tabIndex={-1} role='dialog' aria-modal='true' aria-label={title || label} onClick={(e) => e.stopPropagation()} style={{ outline: 'none', position: 'relative', width: '100%', maxWidth: 600, background: c.surface.card, borderRadius: `${r.sheet}px ${r.sheet}px 0 0`, maxHeight: area ? 'calc(100% - var(--pear-safe-top))' : '85dvh', overflowY: 'auto', overscrollBehavior: 'contain', transform: shown ? 'translateY(0)' : 'translateY(100%)', transition: SHEET_EASE, padding: `${sp.sm}px ${sp.lg}px ${area ? `${sp.xl}px` : `calc(var(--pear-safe-bottom) + ${sp.xl}px)`}` }}>
        <div style={{ position: 'sticky', top: sp.sm, height: 0, zIndex: 1 }}>
          <IconButton label='Close' onClick={onClose} style={{ position: 'absolute', top: -sp.sm, right: -sp.lg, color: c.text.muted, background: c.surface.card, borderRadius: r.full }}><X size={20} weight='regular' /></IconButton>
        </div>
        <div style={{ width: 36, height: 4, borderRadius: 2, background: c.text.muted, margin: '6px auto 14px' }} />
        {title ? <h2 style={{ textAlign: 'center', fontSize: 17, fontWeight: 400, margin: `0 0 ${sp.base}px`, padding: '0 32px', color: c.text.primary }}>{title}</h2> : null}
        {children}
      </div>
    </div>
  )
}

// --- reminder time pickers ---------------------------------------------------
// Ours, not the OS one. The system pickers cannot be themed, look different on
// each platform, and make you spin a wheel to say "tomorrow morning". These are
// plain buttons in the app's own type and colour, identical everywhere, and a
// screen reader reads them as what they are.
//
// The exact-time fallback is steppers rather than a rebuilt wheel: no drag
// gesture to tune, and every control is a labelled button. Time maths lives in
// src/reminderPresets.js, which is pure and unit-tested.

function PresetRow ({ label, detail, onClick, danger }) {
  return (
    <button onClick={onClick} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: sp.md, padding: '14px 16px', marginBottom: sp.sm, background: c.surface.input, border: `1px solid ${c.edge}`, borderRadius: r.md, cursor: 'pointer', textAlign: 'left', fontFamily: FONT }}>
      <span style={{ color: danger ? c.error : c.text.primary, fontSize: 16, fontWeight: 300 }}>{label}</span>
      {detail ? <span style={{ color: c.text.muted, fontSize: 13, flexShrink: 0 }}>{detail}</span> : null}
    </button>
  )
}

// One labelled value with a minus and a plus. Used for both the day and the time
// so they read as the same control.
function Stepper ({ label, value, onStep }) {
  const btn = { width: 44, height: 44, flexShrink: 0, borderRadius: r.md, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.text.primary, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: sp.md, marginBottom: sp.sm }}>
      <span style={{ color: c.text.secondary, fontSize: 13, width: 44, flexShrink: 0 }}>{label}</span>
      <button onClick={() => onStep(-1)} aria-label={`${label} earlier`} style={btn}><Minus size={18} weight='bold' /></button>
      <span style={{ flex: 1, textAlign: 'center', color: c.text.primary, fontSize: 17, fontFamily: MONO }}>{value}</span>
      <button onClick={() => onStep(1)} aria-label={`${label} later`} style={btn}><Plus size={18} weight='bold' /></button>
    </div>
  )
}

// When to remind, for a single item. `value` is epoch ms or null.
function WhenSheet ({ open, value, onClose, onPick, onClear }) {
  const [exact, setExact] = useState(null) // null = showing presets
  useEffect(() => { if (open) setExact(null) }, [open])
  if (!open) return null
  const now = Date.now()
  const current = describeWhen(value, now)
  const shown = describeWhen(exact, now)
  return (
    <BottomSheet open={open} onClose={onClose} title='Remind me'>
      {exact == null ? (
        <>
          {itemPresets(now).map((p) => {
            const d = describeWhen(p.at, now)
            return <PresetRow key={p.key} label={p.label} detail={`${d.day} ${d.time}`} onClick={() => { onPick(p.at); onClose() }} />
          })}
          <PresetRow label='Pick exact time' onClick={() => setExact(value && value > now ? value : defaultExact(now))} />
          {value ? <PresetRow label='Remove reminder' detail={current ? `${current.day} ${current.time}` : ''} danger onClick={() => { onClear(); onClose() }} /> : null}
        </>
      ) : (
        <>
          <div style={{ textAlign: 'center', color: c.text.primary, fontSize: 20, fontWeight: 300, margin: `0 0 ${sp.base}px` }}>
            {shown ? `${shown.day}, ${shown.time}` : ''}
          </div>
          <Stepper label='Day' value={shown ? shown.day : ''} onStep={(n) => setExact((v) => stepDays(v, n))} />
          <Stepper label='Time' value={shown ? shown.time : ''} onStep={(n) => setExact((v) => stepMinutes(v, n))} />
          {exact <= now
            ? <div style={{ color: c.error, fontSize: 12, margin: `${sp.xs}px 0 ${sp.sm}px` }}>That is in the past, so nothing would fire.</div>
            : null}
          <Button disabled={exact <= now} onClick={() => { onPick(exact); onClose() }} style={{ marginTop: sp.sm, opacity: exact <= now ? 0.5 : 1 }}>Set reminder</Button>
          <Button variant='secondary' style={{ marginTop: sp.sm }} onClick={() => setExact(null)}>Back</Button>
        </>
      )}
    </BottomSheet>
  )
}

// Time of day for the daily digest. No date, and no past-time filtering: it
// repeats, so a time earlier than now just means "starting tomorrow".
function TimeOfDaySheet ({ open, hour, minute, onClose, onPick }) {
  const [exact, setExact] = useState(null)
  useEffect(() => { if (open) setExact(null) }, [open])
  if (!open) return null
  // Steppers work in epoch ms, so borrow an arbitrary date and read the clock off it.
  const asMs = (h, m) => new Date(2026, 0, 1, h, m).getTime()
  const label = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return (
    <BottomSheet open={open} onClose={onClose} title='Remind me each day at'>
      {exact == null ? (
        <>
          {dailyPresets().map((p) => (
            <PresetRow key={p.key} label={p.label} detail={label(asMs(p.hour, p.minute))}
              onClick={() => { onPick(p.hour, p.minute); onClose() }} />
          ))}
          <PresetRow label='Pick exact time' onClick={() => setExact(asMs(hour ?? 18, minute ?? 0))} />
        </>
      ) : (
        <>
          {/* No summary line here, unlike WhenSheet: there is only one stepper, so
              a heading above it would just be the same value printed twice. */}
          <Stepper label='Time' value={label(exact)} onStep={(n) => setExact((v) => stepMinutes(v, n))} />
          <Button style={{ marginTop: sp.sm }} onClick={() => { const d = new Date(exact); onPick(d.getHours(), d.getMinutes()); onClose() }}>Set time</Button>
          <Button variant='secondary' style={{ marginTop: sp.sm }} onClick={() => setExact(null)}>Back</Button>
        </>
      )}
    </BottomSheet>
  )
}

function Toggle ({ on: isOn, onChange, disabled, label }) {
  return (
    <button onClick={() => { if (!disabled) onChange(!isOn) }} disabled={disabled} role='switch' aria-checked={!!isOn} aria-label={label} style={{ width: 44, height: 44, margin: '-8px 0', flexShrink: 0, border: 'none', background: 'none', display: 'flex', alignItems: 'center', cursor: disabled ? 'default' : 'pointer', padding: 0, opacity: disabled ? 0.4 : 1 }}>
      <span style={{ position: 'relative', width: 44, height: 26, borderRadius: r.full, background: isOn ? c.primary : c.surface.input, boxShadow: isOn ? 'none' : `inset 0 0 0 1px ${c.edge}`, transition: 'background 160ms' }}>
        <span style={{ position: 'absolute', top: 3, left: isOn ? 21 : 3, width: 20, height: 20, borderRadius: '50%', background: isOn ? c.text.onPrimary : c.edge, transition: 'left 160ms' }} />
      </span>
    </button>
  )
}

// Phone / Light / Dark as one segmented control. 'auto' follows the phone.
const THEME_CHOICES = [['auto', 'Phone'], ['light', 'Light'], ['dark', 'Dark']]
function ThemePicker ({ value, onChange }) {
  return (
    <div role='radiogroup' aria-label='Theme' style={{ display: 'flex', padding: 2, borderRadius: r.md, background: c.surface.input, border: `1px solid ${c.edge}`, flexShrink: 0 }}>
      {THEME_CHOICES.map(([key, label]) => (
        <button key={key} role='radio' aria-checked={value === key} onClick={() => onChange(key)}
          style={{ padding: '6px 12px', borderRadius: r.sm, border: 'none', background: value === key ? c.primary : 'none', color: value === key ? c.text.onPrimary : c.text.secondary, fontSize: 13, fontFamily: FONT, cursor: 'pointer' }}>{label}</button>
      ))}
    </div>
  )
}

// Assignee initial chip with a stable color from the suite avatar palette.
const AVATAR_COLORS = ['#6C9BF5', '#7FB77E', '#E8A87C', '#C38D9E', '#85CDCA', '#E27D60', '#B388EB', '#F0C987']
function AssigneeChip ({ name }) {
  if (!name) return null
  let h = 0; for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  const bg = AVATAR_COLORS[h % AVATAR_COLORS.length]
  return <span title={name} style={{ width: 22, height: 22, borderRadius: '50%', background: bg, color: '#0a1f23', fontSize: 12, fontWeight: 500, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{name.slice(0, 1).toUpperCase()}</span>
}

function Avatar ({ name, avatar, size: px = 40 }) {
  // A small one grows with the text, or its letters would not fit (--text-scale: app/index.tsx).
  const size = px < 40 ? `calc(${px}px * var(--text-scale, 1))` : px
  const src = avatarSrc(avatar)
  if (src) return <img src={src} alt='' style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
  return <div style={{ width: size, height: size, borderRadius: '50%', background: c.surface.elevated, color: c.text.secondary, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: Math.max(12, px * 0.42), fontWeight: 400, flexShrink: 0 }}>{initialsFor(name)}</div>
}

// Resolve an assignee pubkey to that member's avatar (or a neutral ? if the
// roster hasn't synced them yet).
// Resolve a stored assignee to the person it belongs to. `assignee` is a DEVICE
// key, and a person with two phones is one row covering both - so matching on the
// row's pubkey alone renders their other phone as "?".
function memberFor (members, pubkey) {
  return members.find((x) => x.pubkey === pubkey || (x.keys && x.keys.includes(pubkey)))
}
function AssigneeAvatar ({ pubkey, members, size = 24 }) {
  if (!pubkey) return null
  const m = memberFor(members, pubkey)
  return <Avatar name={m?.displayName || '?'} avatar={m?.avatar} size={size} />
}
function memberLabel (members, pubkey, selfPubkey) {
  if (!pubkey) return 'Nobody'
  const m = memberFor(members, pubkey)
  const base = m?.displayName || 'Unknown'
  // "(You)" must follow the PERSON, not the device: a list assigned to your other
  // phone is still assigned to you.
  return (pubkey === selfPubkey || isMyRow(m, selfPubkey)) ? base + ' (You)' : base
}

// Pick a household member (or nobody) to assign an item or list to.
function AssigneePickerSheet ({ open, onClose, members, selfPubkey, current, onPick }) {
  const Row = ({ pubkey, children }) => (
    <button onClick={() => { onPick(pubkey); onClose() }} style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 300 }}>
      {children}
      {current === pubkey ? <Check size={18} color={c.primary} weight='bold' /> : null}
    </button>
  )
  return (
    <BottomSheet open={open} onClose={onClose} title='Assign to'>
      <Row pubkey={null}>
        <div style={{ width: 32, height: 32, borderRadius: '50%', border: `1px dashed ${c.text.muted}`, flexShrink: 0 }} />
        <span style={{ flex: 1, textAlign: 'left' }}>Nobody</span>
      </Row>
      {members.map((m) => (
        <Row key={m.pubkey} pubkey={m.pubkey}>
          <Avatar name={m.displayName} avatar={m.avatar} size={32} />
          <span style={{ flex: 1, textAlign: 'left' }}>{isMyRow(m, selfPubkey) ? m.displayName + ' (You)' : m.displayName}</span>
        </Row>
      ))}
    </BottomSheet>
  )
}

// The keys in `selected` that belong to member `m`. A person can sit in the set
// under any of their phones' keys (an older assignment), and those must be kept as
// they are: swapping one for another key would remove that copy and make a new
// one, losing its tick.
function keysOf (m, selected) {
  const mine = new Set([m.pubkey, ...(m.keys || [])])
  return selected.filter((k) => mine.has(k))
}

// Pick any number of people for one item (GH #276). Saved groups sit on top and
// tick all their members at once; each person can still be unticked after.
function MultiAssigneePickerSheet ({ open, onClose, members, selfPubkey, current = [], crews = [], onDone }) {
  const [sel, setSel] = useState([])
  useEffect(() => { if (open) setSel(current) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const rowStyle = { display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 300 }
  const toggle = (m) => setSel((cur) => keysOf(m, cur).length ? cur.filter((k) => !keysOf(m, [k]).length) : [...cur, m.pubkey])
  const addGroup = (g) => setSel((cur) => {
    const next = [...cur]
    for (const k of g.members) {
      const m = memberFor(members, k)
      if (m && !keysOf(m, next).length) next.push(m.pubkey)
    }
    return next
  })
  const live = crews.map((g) => ({ ...g, people: g.members.map((k) => memberFor(members, k)).filter(Boolean) })).filter((g) => g.people.length)
  return (
    <BottomSheet open={open} onClose={onClose} title='Assign to' z={110}>
      {live.length ? (
        <>
          <div style={{ color: c.text.secondary, fontSize: 12, fontWeight: 500, textTransform: 'uppercase', letterSpacing: 0.6, padding: `${sp.xs}px ${sp.xs}px ${sp.sm}px` }}>Groups</div>
          {live.map((g) => (
            <button key={g.id} onClick={() => addGroup(g)} style={rowStyle}>
              <UsersThree size={24} color={c.text.secondary} weight='regular' style={{ width: 32, flexShrink: 0 }} />
              <span style={{ flex: 1, textAlign: 'left' }}>{g.name}</span>
              <AvatarStack keys={g.people.map((m) => m.pubkey)} members={members} />
            </button>
          ))}
          <div style={{ color: c.text.secondary, fontSize: 12, fontWeight: 500, textTransform: 'uppercase', letterSpacing: 0.6, padding: `${sp.lg}px ${sp.xs}px ${sp.sm}px` }}>People</div>
        </>
      ) : null}
      <button onClick={() => setSel([])} style={rowStyle}>
        <div style={{ width: 32, height: 32, borderRadius: '50%', border: `1px dashed ${c.text.muted}`, flexShrink: 0 }} />
        <span style={{ flex: 1, textAlign: 'left' }}>Nobody</span>
        {sel.length === 0 ? <Check size={18} color={c.primary} weight='bold' /> : null}
      </button>
      {members.map((m) => (
        <button key={m.pubkey} onClick={() => toggle(m)} role='checkbox' aria-checked={keysOf(m, sel).length > 0} style={rowStyle}>
          <Avatar name={m.displayName} avatar={m.avatar} size={32} />
          <span style={{ flex: 1, textAlign: 'left' }}>{isMyRow(m, selfPubkey) ? m.displayName + ' (You)' : m.displayName}</span>
          {keysOf(m, sel).length ? <Check size={18} color={c.primary} weight='bold' /> : null}
        </button>
      ))}
      <div style={{ marginTop: sp.base }}>
        <Button onClick={() => { onDone(sel); onClose() }}>Done</Button>
      </div>
    </BottomSheet>
  )
}

// Up to three overlapping avatars, then "+N".
function AvatarStack ({ keys, members, size = 24, done }) {
  const shown = keys.slice(0, 3)
  return (
    <span style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
      {shown.map((k, i) => (
        <span key={k + i} style={{ marginLeft: i ? -2 : 0, borderRadius: '50%', boxShadow: `0 0 0 2px ${c.surface.base}`, opacity: done && !done[i] ? 0.45 : 1, display: 'flex' }}>
          <AssigneeAvatar pubkey={k} members={members} size={size} />
        </span>
      ))}
      {keys.length > 3 ? <span style={{ marginLeft: 4, color: c.text.muted, fontSize: 12 }}>+{keys.length - 3}</span> : null}
    </span>
  )
}

// Pick a grocery aisle for an item (item detail -> Aisle row). Lists every known
// aisle, so an item can be filed into one that has no items yet - which drag
// cannot reach, since an empty aisle renders no drop target. Writes via the same
// synced ai:setCategory path as the drag.
// Generic group picker: grocery passes the built-in AISLES (noun 'aisle');
// user-defined sections pass no built-ins (noun 'section'). onPick(null) clears
// the item's group ("No aisle" / "No section"). New name creates a custom one.
function AislePickerSheet ({ open, onClose, current, onPick, custom = [], noun = 'aisle', builtins = aisles.AISLES }) {
  const [newName, setNewName] = useState('')
  useEffect(() => { if (open) setNewName('') }, [open])
  const clean = aisles.sanitizeCustomAisle(newName)
  const add = () => { if (clean) { onPick(clean); onClose() } }
  const rowStyle = { display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 300 }
  // Built-ins + the user's custom groups, sorted alphabetically for quick scanning
  // (case-insensitive), with the 'Other' catch-all pinned last for grocery. (The
  // grouped list keeps canonical shelf order; this is just the picker.)
  const hasFallback = builtins.includes(aisles.FALLBACK)
  const extra = custom.filter((a) => !builtins.includes(a))
  const options = [...builtins.filter((a) => a !== aisles.FALLBACK), ...extra]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .concat(hasFallback ? [aisles.FALLBACK] : [])
  return (
    <BottomSheet open={open} onClose={onClose} title={`Choose ${noun}`}>
      <button onClick={() => { onPick(null); onClose() }} style={{ ...rowStyle, color: c.text.secondary }}>
        <span style={{ flex: 1, textAlign: 'left' }}>No {noun}</span>
        {!current ? <Check size={18} color={c.primary} weight='bold' /> : null}
      </button>
      {options.map((a) => (
        <button key={a} onClick={() => { onPick(a); onClose() }} style={rowStyle}>
          <span style={{ flex: 1, textAlign: 'left' }}>{a}</span>
          {current === a ? <Check size={18} color={c.primary} weight='bold' /> : null}
        </button>
      ))}
      <div style={{ display: 'flex', gap: sp.sm, borderTop: `1px solid ${c.divider}`, paddingTop: sp.md, marginTop: sp.xs }}>
        <input value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add() }} placeholder={`New ${noun}`} maxLength={24} autoCapitalize='words'
          style={{ flex: 1, minWidth: 0, padding: '10px 12px', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, fontFamily: FONT, outline: 'none' }} />
        <button onClick={add} disabled={!clean} style={{ padding: '0 16px', borderRadius: r.md, border: 'none', background: clean ? c.primary : c.surface.input, color: clean ? c.text.onPrimary : c.text.muted, cursor: clean ? 'pointer' : 'default', fontSize: 14, fontWeight: 500 }}>Add</button>
      </div>
    </BottomSheet>
  )
}

// Accordion card matching the suite (rotating chevron, max-height body).
//
// `maxHeight` is the collapse animation's open bound, not a layout cap - the body
// is clipped at it. 600 is fine for prose, but a Settings section grows with its
// content: Linked devices gets taller with every phone paired, and Notifications
// with the daily-reminder controls expanded. A section that silently loses its last
// row at seven devices would be a very annoying bug to find, so callers with
// unbounded content pass their own. Same prop and default as PearCal's Collapsible,
// so the two stay recognisably one component.
function Collapsible ({ title, icon: Icon, open, onToggle, maxHeight = 600, children }) {
  return (
    <div style={{ background: c.surface.elevated, borderRadius: r.lg, overflow: 'hidden', marginBottom: sp.sm }}>
      <button onClick={onToggle} aria-expanded={!!open} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `${sp.base}px`, background: 'none', border: 'none', cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 400 }}>
        {/* `icon` is OPTIONAL and the prop name matches PearCal's and PearCircle's
            Collapsible, so the three stay recognisably one component. The About page
            passes none and is unchanged. */}
        <span style={{ display: 'flex', alignItems: 'center', gap: sp.sm, minWidth: 0 }}>
          {Icon ? <Icon size={20} weight='regular' color={c.text.secondary} style={{ flexShrink: 0 }} /> : null}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        </span>
        <CaretRight size={18} color={c.text.muted} weight='regular' style={{ flexShrink: 0, transition: 'transform 0.3s', transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }} />
      </button>
      <div style={{ maxHeight: open ? maxHeight : 0, visibility: open ? 'visible' : 'hidden', overflow: 'hidden', transition: 'max-height 0.35s cubic-bezier(0.4,0,0.2,1), visibility 0.35s' }}>
        <div style={{ padding: `0 ${sp.base}px ${sp.base}px` }}>{children}</div>
      </div>
    </div>
  )
}

// Full-screen slide-up panel with a centered back-bar (primary navigation).
// Inline panel for a bottom-nav section (Settings, About). Header + scrollable
// body; no back button - the bottom TabBar switches sections. Returns a fragment
// so its header + scroll slot in as flex children of the app shell, with the
// TabBar sitting below them.
function FullScreen ({ title, children }) {
  return (
    <>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: `calc(var(--pear-safe-top) + ${sp.md}px) ${sp.base}px ${sp.md}px`, borderBottom: `1px solid ${c.border}` }}>
        <h1 style={{ fontSize: 20, fontWeight: 400, margin: 0, color: c.text.primary }}>{title}</h1>
      </header>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: sp.base, maxWidth: 600, width: '100%', margin: '0 auto' }}>{children}</div>
    </>
  )
}

// Bottom navigation, suite-standard (mirrors PearGuard's TabBar): switches the
// top-level sections. Rendered as the shell's last flex child on top-level
// screens; hidden while a list is open (that is a drill-down).
function TabBar ({ active, onChange }) {
  const tabs = [
    { key: 'lists', label: 'Lists', Icon: House },
    { key: 'settings', label: 'Settings', Icon: GearSix },
    { key: 'about', label: 'About', Icon: Info },
  ]
  return (
    <div style={{ display: 'flex', borderTop: `1px solid ${c.border}`, background: c.surface.card, paddingBottom: 'var(--pear-safe-bottom)' }}>
      {tabs.map(({ key, label, Icon }) => {
        const on = active === key
        return (
          <button key={key} onClick={() => { haptic('light'); onChange(key) }} aria-label={label} aria-current={on ? 'page' : undefined} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, padding: `${sp.sm}px 0`, border: 'none', background: 'none', cursor: 'pointer' }}>
            <Icon size={22} weight={on ? 'fill' : 'regular'} color={on ? c.primary : c.text.muted} />
            <span style={{ fontSize: 12, fontWeight: on ? 500 : 400, color: on ? c.primary : c.text.muted }}>{label}</span>
          </button>
        )
      })}
    </div>
  )
}

// QR of the invite, always on a white quiet-zone box so it scans in dark mode.
function QrImage ({ text, size = 200 }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let alive = true
    QRCode.toString(text || '', { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      .then((svg) => { if (alive) setUrl('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)) }).catch(() => {})
    return () => { alive = false }
  }, [text])
  return (
    <div style={{ width: size, height: size, background: '#fff', borderRadius: r.md, padding: 8, boxSizing: 'content-box', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {url ? <img src={url} width={size} height={size} alt='Invite QR code' /> : null}
    </div>
  )
}

// In-WebView QR scanner: camera stream -> canvas frames -> jsQR decode. Works in
// a browser and in a WebView once the shell grants camera permission. (The suite
// uses a native scanner; this keeps scanning working before the shell exists.)
function ScannerView ({ open, onClose, onDecode, what = 'invite' }) {
  const box = useRef(null)
  useBackLayer(open, onClose, box)
  const videoRef = useRef(null)
  useEffect(() => {
    if (!open) return
    let stream = null; let raf = null; let cancelled = false
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const stop = () => { cancelled = true; if (raf) cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach((t) => t.stop()) }
    ;(async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return }
        const v = videoRef.current
        v.srcObject = stream; await v.play()
        const tick = () => {
          if (cancelled) return
          if (v.readyState >= 2 && v.videoWidth) {
            canvas.width = v.videoWidth; canvas.height = v.videoHeight
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
            let img = null
            try { img = ctx.getImageData(0, 0, canvas.width, canvas.height) } catch {}
            if (img) {
              const found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
              if (found?.data) { stop(); onDecode(found.data); return }
            }
          }
          raf = requestAnimationFrame(tick)
        }
        tick()
      } catch (e) {
        if (cancelled) return
        console.warn('[scanner] ' + (e?.message ?? e))
        onClose()
        if (e?.name === 'NotAllowedError') cameraBlocked(`You can also paste the ${what} link.`)
        else notify('The camera did not start', 'Close other apps that use the camera and try again.')
      }
    })()
    return stop
  }, [open])
  if (!open) return null
  return (
    <div ref={box} tabIndex={-1} role='dialog' aria-modal='true' aria-label='Scan a QR code' style={{ outline: 'none', position: 'fixed', inset: 0, zIndex: 120, background: '#000' }}>
      <video ref={videoRef} muted playsInline style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
        <div style={{ width: 240, height: 240, border: `3px solid ${c.primary}`, borderRadius: r.lg }} />
      </div>
      <button onClick={onClose} aria-label='Close scanner' style={{ position: 'absolute', top: `calc(var(--pear-safe-top) + ${sp.sm}px)`, right: sp.base, width: 44, height: 44, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.5)', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><X size={20} weight='regular' /></button>
      <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, textAlign: 'center', color: '#fff', fontSize: 14, padding: `${sp.xl}px ${sp.base}px`, background: 'linear-gradient(transparent, rgba(0,0,0,0.7))' }}>
        Point the camera at the {what} QR code
      </div>
    </div>
  )
}

// Two-week donation nudge (suite pattern). Shown once; gated off on iOS by the caller.
function DonationReminderModal ({ open, onDonate, onDismiss }) {
  if (!open) return null
  return <PopUp title='⚡ Enjoying PearList?' confirmLabel='Donate' onConfirm={onDonate} closeLabel='Not now' onClose={onDismiss}
    text="PearList is free and open source with no ads, accounts or subscriptions. If you've received value from it, consider returning value to support development." />
}

// What's new (../proposals/2026-12-22-whats-new.md in the suite folder): the
// notes since the last version this phone saw, once after an update, and every
// version from About. whats-new.json is written by scripts/release.sh,
// whatsNew.js decides what to show.
const WHATS_NEW_KEY = 'pearlist:whatsNewSeen'
function readWhatsNew () {
  if (isMock || SCREENSHOT_SCENE) return null
  try {
    const seen = localStorage.getItem(WHATS_NEW_KEY)
    const next = whatsNew(RELEASE_NOTES, { version: APP_VERSION, seen, used: hasFinishedFirstRun() })
    if (!next.sections && next.seen) localStorage.setItem(WHATS_NEW_KEY, next.seen)
    return next.sections
  } catch { return null }
}

function NoteSections ({ sections }) {
  return sections.map((s) => (
    <div key={s.title}>
      <h3 style={{ fontSize: 16, fontWeight: 400, textAlign: 'center', margin: `${sp.md}px 0 ${sp.sm}px`, color: c.primary }}>{s.title}</h3>
      <ul style={{ margin: 0, paddingLeft: 20, color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.5 }}>
        {s.items.map((item, i) => (
          <li key={i} style={{ marginBottom: sp.sm }}>
            {boldParts(item).map((p, j) => p.bold ? <span key={j} style={{ color: c.text.primary, fontWeight: 400 }}>{p.text}</span> : p.text)}
          </li>
        ))}
      </ul>
    </div>
  ))
}

function WhatsNewModal ({ sections, all = false, onClose }) {
  const card = useRef(null)
  useBackLayer(true, onClose, card)
  // Seen once it is on screen.
  useEffect(() => { try { localStorage.setItem(WHATS_NEW_KEY, APP_VERSION) } catch {} }, [])
  return (
    <div onClick={(e) => { if (e.target === e.currentTarget) onClose() }} style={{ position: 'fixed', inset: 0, zIndex: 110, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: sp.xl }}>
      <div ref={card} tabIndex={-1} role='dialog' aria-modal='true' aria-label="What's new in PearList" style={{ outline: 'none', background: c.surface.card, borderRadius: r.xl, padding: sp.xl, maxWidth: 360, width: '100%', maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
        <h2 style={{ fontSize: 20, fontWeight: 400, margin: 0, textAlign: 'center', color: c.text.primary }}>What's new in PearList</h2>
        <div style={{ overflowY: 'auto', minHeight: 0, margin: `${sp.sm}px 0 ${sp.lg}px` }}>
          {all
            ? RELEASE_NOTES.map((e) => (
              <div key={e.version} style={{ marginBottom: sp.lg }}>
                <h3 style={{ fontSize: 18, fontWeight: 400, textAlign: 'center', margin: `${sp.md}px 0 0`, color: c.text.primary }}>{e.version}</h3>
                <NoteSections sections={e.sections} />
              </div>
            ))
            : <NoteSections sections={sections} />}
        </div>
        <Button onClick={onClose}>OK</Button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Item row: the signature is the felt-tip marker strike that draws across the
// text when checked (in the accent green), like crossing it off a paper list.
// ---------------------------------------------------------------------------

// Swipe an item row left to delete it. `touch-action: pan-y` (theme.js) lets the browser
// keep vertical scrolling while we own the horizontal drag, so no preventDefault
// (and no passive-listener fight) is needed. Past the threshold it slides out
// and calls onDelete; short drags snap back.
function SwipeRow ({ children, onDelete, disabled }) {
  const start = useRef(null)
  const axis = useRef(null)
  const dxRef = useRef(0)
  const wrap = useRef(null)
  const [dx, setDxState] = useState(0)
  const [dragging, setDragging] = useState(false)
  const THRESHOLD = 88
  const setDx = (v) => { dxRef.current = v; setDxState(v) }
  const reset = () => { start.current = null; axis.current = null; setDragging(false); setDx(0) }
  const onStart = (e) => { if (pinching(e)) return reset(); if (disabled) return; const t = e.touches[0]; start.current = { x: t.clientX, y: t.clientY }; axis.current = null; setDragging(true) }
  const onMove = (e) => {
    if (!start.current) return
    if (pinching(e)) return reset()
    const t = e.touches[0]
    const ddx = t.clientX - start.current.x
    const ddy = t.clientY - start.current.y
    if (axis.current === null && (Math.abs(ddx) > 6 || Math.abs(ddy) > 6)) axis.current = Math.abs(ddx) > Math.abs(ddy) ? 'h' : 'v'
    if (axis.current === 'h') setDx(Math.max(-(window.innerWidth || 400), Math.min(0, ddx)))
  }
  const onEnd = () => {
    setDragging(false)
    if (dxRef.current <= -THRESHOLD) {
      haptic('warn')
      setDx(-(wrap.current?.offsetWidth || 400)) // slide the rest of the way out
      setTimeout(() => onDelete(), 190)
    } else setDx(0)
    start.current = null; axis.current = null
  }
  return (
    <div ref={wrap} style={{ position: 'relative', overflow: 'hidden' }}>
      <div aria-hidden='true' style={{ position: 'absolute', inset: '0 0 1px', background: c.error, display: disabled ? 'none' : 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingRight: 22, color: '#fff' }}><TrashIcon /></div>
      <div className='swipe-row' onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd} onTouchCancel={reset}
        style={{ transform: `translateX(${dx}px)`, transition: dragging ? 'none' : 'transform 200ms cubic-bezier(0.32,0.72,0,1)', background: c.surface.base, position: 'relative', willChange: 'transform' }}>
        {children}
      </div>
    </div>
  )
}

// Three quick pulses over a just-added item to pull the eye to where it landed
// after the list auto-scrolls to it. Overlays the row (pointer-events none) so it
// reads over the opaque row background. Keyed by the caller so it re-mounts and
// replays each time a new item is added.
function ItemFlash ({ on }) {
  if (!on) return null
  return <div style={{ position: 'absolute', inset: 0, zIndex: 3, pointerEvents: 'none', borderRadius: r.md, background: 'color-mix(in srgb, var(--color-primary) 32%, transparent)', animation: 'pearlist-flash 1.25s ease-in-out forwards' }} />
}

// The "Item deleted · Undo" bar, above the composer and under every sheet.
function UndoToast ({ count, onUndo }) {
  return (
    <div role='status' style={{ position: 'fixed', left: '50%', bottom: 'calc(var(--pear-safe-bottom) + 84px)', transform: 'translateX(-50%)', zIndex: 90, maxWidth: 560, width: 'calc(100% - 24px)', background: c.surface.elevated, color: c.text.primary, padding: '0 4px 0 16px', borderRadius: r.lg, fontSize: 14, display: 'flex', alignItems: 'center', gap: sp.sm, boxShadow: '0 6px 20px rgba(0,0,0,0.45)', border: `1px solid ${c.border}` }}>
      <span style={{ flex: 1 }}>{count === 1 ? 'Item deleted' : `${count} items deleted`}</span>
      <button onClick={onUndo} style={{ minWidth: 64, height: 48, background: 'none', border: 'none', color: c.primary, fontSize: 14, fontWeight: 500, fontFamily: FONT, cursor: 'pointer' }}>Undo</button>
    </div>
  )
}

// A name or a note: two lines, then "...".
const TWO_LINES = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', minWidth: 0, maxWidth: '100%' }

// The round tick. The button around it carries the tap area and the name.
function TickCircle ({ on, size = 24, style }) {
  return <span style={{ width: size, height: size, flexShrink: 0, borderRadius: '50%', border: `2px solid ${on ? c.primary : c.text.muted}`, background: on ? c.primary : 'transparent', color: c.text.onPrimary, display: 'flex', alignItems: 'center', justifyContent: 'center', ...style }}>{on ? <Check size={15} weight='bold' /> : null}</span>
}

function ItemRow ({ item, groupId, members, onToggle, onOpen, onPhoto, dragHandle }) {
  const checked = !!item.checked
  // The item's link field, or else the first link typed into its text or note.
  const link = item.url || firstLink(item.text, item.note)
  return (
    <div style={{ display: 'flex', alignItems: 'center', paddingRight: dragHandle ? 0 : sp.xs, borderBottom: `1px solid ${c.divider}` }}>
      {/* The tap area is the whole left end of the row. */}
      <button onClick={() => onToggle(item)} data-haptic={checked ? 'light' : 'success'} role='checkbox' aria-checked={checked} aria-label={item.text} style={{ alignSelf: 'stretch', flexShrink: 0, padding: `0 ${sp.md}px 0 ${sp.base}px`, border: 'none', background: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
        <TickCircle on={checked} style={{ animation: checked ? 'pearlist-pop 240ms ease' : 'none' }} />
      </button>
      <button onClick={() => onOpen(item)} style={{ alignSelf: 'stretch', flex: 1, minWidth: 0, textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', padding: `${sp.md}px ${link && !item.photo ? 0 : sp.md}px ${sp.md}px 0`, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start', gap: 2 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: sp.sm, maxWidth: '100%' }}>
          <span style={{ ...TWO_LINES, color: c.text.primary, fontSize: 16, fontWeight: 300, lineHeight: 1.36 }}>
            {/* A background, so that it runs through every line of a name. */}
            <span data-strike style={{ background: `linear-gradient(${c.primary}, ${c.primary}) 0 58% / ${checked ? '100%' : '0%'} 1px no-repeat`, transition: 'background-size 220ms cubic-bezier(0.32,0.72,0,1)' }}>{item.text}</span>
          </span>
          {item.qty > 1 ? <span style={{ fontFamily: MONO, fontSize: 12, color: c.text.secondary, background: c.surface.elevated, borderRadius: r.sm, padding: '1px 6px', flexShrink: 0 }}>×{item.qty}</span> : null}
        </span>
        {item.note ? <span style={{ ...TWO_LINES, color: c.text.muted, fontSize: 13, fontWeight: 300, lineHeight: 1.3 }}>{item.note}</span> : null}
        {/* A link typed into the text can be read there. The link field cannot. */}
        {item.url ? <span style={{ color: c.text.muted, fontSize: 13, fontWeight: 300, lineHeight: 1.3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>{siteName(item.url)}</span> : null}
        {item.crewRows ? <span style={{ color: c.text.muted, fontSize: 13, fontWeight: 300 }}>{`${item.crewDone} of ${item.crewRows.length} done`}</span> : null}
      </button>
      {item.photo ? <PhotoThumb groupId={groupId} item={item} onClick={() => onPhoto?.(item)} style={{ margin: `${sp.sm}px ${link ? 0 : sp.md}px ${sp.sm}px 0` }} /> : null}
      {link ? <button onClick={(e) => { e.stopPropagation(); openUrl(link) }} aria-label='Open link' style={{ width: 44, height: 44, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer', color: c.accent, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LinkIcon /></button> : null}
      {item.crewRows || item.assignee ? <span style={{ display: 'flex', flexShrink: 0, marginRight: dragHandle ? 0 : sp.md }}>
        {item.crewRows
          ? <AvatarStack keys={item.crewRows.map((r) => r.assignee)} done={item.crewRows.map((r) => !!r.checked)} members={members} size={24} />
          : <AssigneeAvatar pubkey={item.assignee} members={members} size={24} />}
      </span> : null}
      {dragHandle ? <button
        onTouchStart={(e) => { e.stopPropagation(); dragHandle.onTouchStart?.(e) }}
        onPointerDown={(e) => { e.stopPropagation(); dragHandle.onPointerDown?.(e) }}
        onClick={(e) => { e.stopPropagation(); dragHandle.onClick?.() }} aria-label={`Move ${item.text}`}
        data-drag style={{ flexShrink: 0, alignSelf: 'stretch', width: 44, minHeight: 44, padding: 0, background: 'none', border: 'none', color: c.text.muted, cursor: 'grab', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><DotsSixVertical size={20} weight='bold' /></button> : null}
    </div>
  )
}

// Where the user was: the space and, if any, the list they had open. Device-local
// and purely navigational.
//
// This matters more than it looks. The GrapheneOS/Vanadium freeze recovery
// (modules/webview-recovery) reloads the WebView on any resume after ~20s
// backgrounded, and a reload resets all in-memory UI state - so without this,
// glancing away mid-shop and coming back drops you at the lists overview, in
// whichever space happens to be first. Restoring is always best-effort: a saved
// id that no longer resolves (space left, list deleted) is simply ignored.
const PLACE_KEY = 'pearlist:place'
function loadPlace () { try { return JSON.parse(localStorage.getItem(PLACE_KEY) || '{}') || {} } catch { return {} } }
function savePlace (patch) { try { localStorage.setItem(PLACE_KEY, JSON.stringify({ ...loadPlace(), ...patch })) } catch {} }
// Snapshotted at load, which is exactly once per WebView load, so the restore
// reads where we WERE. Reading it inside the component instead would race the
// writer effect below, whose first run (openListId still null) would wipe the
// saved list a moment before we tried to restore it.
const BOOT_PLACE = loadPlace()
// After a screen that could not be shown: back to the same space, no list open.
export function forgetOpenList () { savePlace({ listId: null }); Object.assign(BOOT_PLACE, loadPlace()) }

// Device-local view preferences for a grocery list (collapsed aisles + custom
// order), stored in localStorage keyed by list id. Purely presentational, never
// synced (see 2026-07-11 hybrid decision: reorder/collapse are per-device).
const aisleViewKey = (listId) => `pearlist:aisleview:${listId}`
function loadAisleView (listId) { try { return JSON.parse(localStorage.getItem(aisleViewKey(listId)) || '{}') || {} } catch { return {} } }
function saveAisleView (listId, patch) { try { const v = { ...loadAisleView(listId), ...patch }; localStorage.setItem(aisleViewKey(listId), JSON.stringify(v)); return v } catch { return patch } }

// Device-local preference: close a group once every item in it is checked off
// (GH #90). Off by default, so an update never changes how anyone's list behaves
// until they ask for it. One switch for every list, not per list.
const AUTOCOLLAPSE_KEY = 'pearlist:autocollapse'
function loadAutoCollapse () { try { return localStorage.getItem(AUTOCOLLAPSE_KEY) === '1' } catch { return false } }
function saveAutoCollapse (on) { try { localStorage.setItem(AUTOCOLLAPSE_KEY, on ? '1' : '0') } catch {} }

// Device-local preference: an item leaves the list when it is checked off, instead
// of staying on with a line through it. Off by default, and read as off when the
// key is missing, so an update never starts deleting anyone's items unasked.
//
// Stored beside the other view preferences, but it is NOT one: the rule in
// src/clearOnChecked.js explains why a private setting is allowed to delete shared
// data here, and what it refuses to touch.
const CLEAR_ON_CHECKED_KEY = 'pearlist:clearonchecked'
function loadClearOnChecked () { try { return localStorage.getItem(CLEAR_ON_CHECKED_KEY) === '1' } catch { return false } }
function saveClearOnChecked (on) { try { localStorage.setItem(CLEAR_ON_CHECKED_KEY, on ? '1' : '0') } catch {} }

// Device-local preference: ticked items sit after the open ones (GH #249), in each
// aisle or section on a grouped list. On by default, asked for 2026-10-30, and read
// as on when the key is missing. The rule is in src/checkedLast.js.
const CHECKED_LAST_KEY = 'pearlist:checkedlast'
function loadCheckedLast () { try { return localStorage.getItem(CHECKED_LAST_KEY) !== '0' } catch { return true } }
function saveCheckedLast (on) { try { localStorage.setItem(CHECKED_LAST_KEY, on ? '1' : '0') } catch {} }

// Device-local preference: offer the "All done" sheet when the last item is
// checked (GH #248). On by default and read as on when the key is missing, so an
// update changes nothing until someone turns it off. Off, the list just stays as
// it is, and "Delete checked items" is still in the list's menu.
const ALL_DONE_KEY = 'pearlist:alldone'
function loadAllDone () { try { return localStorage.getItem(ALL_DONE_KEY) !== '0' } catch { return true } }
function saveAllDone (on) { try { localStorage.setItem(ALL_DONE_KEY, on ? '1' : '0') } catch {} }

// Device-local preference: the Lists page as cards or rows
// (proposals/2026-10-29-keep-style-notes.md). Cards unless this phone chose rows.
const LIST_VIEW_KEY = 'pearlist:listview'
function loadListView () { try { return localStorage.getItem(LIST_VIEW_KEY) === 'rows' ? 'rows' : 'cards' } catch { return 'cards' } }
function saveListView (v) { try { localStorage.setItem(LIST_VIEW_KEY, v) } catch {} }
// Card order per space, on this phone (src/cardOrder.js).
const CARD_ORDER_KEY = 'pearlist:cardorder:'
function loadCardOrder (gid) { try { const v = JSON.parse(localStorage.getItem(CARD_ORDER_KEY + gid) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }
function saveCardOrder (gid, ids) { try { localStorage.setItem(CARD_ORDER_KEY + gid, JSON.stringify(ids)) } catch {} }

// Device-local preference: ask "How many?" before a grocery item is added (GH #222).
// On by default and read as on when the key is missing, so an update never takes
// the step away from anyone who uses it. Off adds the item straight away with a
// quantity of 1, which the item sheet can still change.
const ASK_QTY_KEY = 'pearlist:askqty'
function loadAskQty () { try { return localStorage.getItem(ASK_QTY_KEY) !== '0' } catch { return true } }
function saveAskQty (on) { try { localStorage.setItem(ASK_QTY_KEY, on ? '1' : '0') } catch {} }

// Which Settings sections are expanded. Device-local and purely presentational,
// like the aisle view state above.
//
// ONE OPEN AT A TIME, like the About page's accordion. It was multi-open until
// 2026-10-31, when Tim asked for the About behaviour: opening a section closes the
// one before it, so the page never grows past a screen of headings plus one group.
//
// ALL CLOSED BY DEFAULT, which is the point of the change. Eight groups holding
// eleven rows did not fit on the TCL, so "Your devices" - pairing, the roster,
// removal - sat below the fold. Collapsed, the whole page is a short list of
// headings that fits without scrolling, and nothing is buried by position alone.
const SETTINGS_OPEN_KEY = 'pearlist:settingsOpen'
// Older builds stored several open keys. Keep only the first so an upgrade opens
// at most one section.
function loadSettingsOpen () {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_OPEN_KEY) || '{}') || {}
    const open = Object.keys(stored).find((k) => stored[k])
    return open ? { [open]: true } : {}
  } catch { return {} }
}
function saveSettingsOpen (next) { try { localStorage.setItem(SETTINGS_OPEN_KEY, JSON.stringify(next)) } catch {} }

// User-made aisle names remembered per space (device-local), so a custom aisle
// stays offered in the picker even after its last item leaves it (an empty aisle
// renders nothing). Purely a convenience list; the aisle itself lives on items.
const customAislesKey = (spaceId) => `pearlist:customaisles:${spaceId}`
function loadCustomAisles (spaceId) { try { return spaceId ? (JSON.parse(localStorage.getItem(customAislesKey(spaceId)) || '[]') || []) : [] } catch { return [] } }
function rememberCustomAisle (spaceId, name) { try { if (!spaceId || !name) return; const cur = loadCustomAisles(spaceId); if (!cur.includes(name)) localStorage.setItem(customAislesKey(spaceId), JSON.stringify([...cur, name].slice(-50))) } catch {} }

// Learn from manual aisle corrections: a device-local item-text -> aisle memory.
// When the user drags an item to another aisle or picks one by hand, remember it;
// next time an item with the same text is added it is pre-filed there (pinned,
// by:'user'), ahead of the keyword/LLM classifier. Device-local only (a personal
// shopping habit, not a household rule) - a synced version is a later option.
// Capped, most-recent-wins.
const OVERRIDES_KEY = 'pearlist:aisleOverrides'
const normItemText = (t) => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ')
function loadOverrides () { try { return JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}') || {} } catch { return {} } }
function rememberOverride (text, aisle) {
  try {
    const n = normItemText(text); if (!n || !aisle) return
    const m = loadOverrides(); if (m[n] === aisle) return
    delete m[n]; m[n] = aisle // re-insert so it counts as most-recently-used
    const keys = Object.keys(m); if (keys.length > 500) delete m[keys[0]]
    localStorage.setItem(OVERRIDES_KEY, JSON.stringify(m))
  } catch {}
}
// Restore learned aisles from a backup. MERGE, and this device wins: an entry it
// already holds is a correction the user made HERE, which is newer information
// than a file that has been sitting in Downloads. Same 500 cap as rememberOverride,
// oldest dropped first, so a big file cannot push out everything recent.
function mergeOverrides (incoming) {
  try {
    if (!incoming || typeof incoming !== 'object') return 0
    const m = loadOverrides()
    let added = 0
    for (const [text, aisle] of Object.entries(incoming)) {
      const n = normItemText(text)
      if (!n || !aisle || m[n]) continue
      m[n] = String(aisle)
      added++
    }
    const keys = Object.keys(m)
    if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete m[k]
    localStorage.setItem(OVERRIDES_KEY, JSON.stringify(m))
    return added
  } catch { return 0 }
}
function overrideFor (text) { try { return loadOverrides()[normItemText(text)] || null } catch { return null } }
function overrideCount () { try { return Object.keys(loadOverrides()).length } catch { return 0 } }
function clearOverrides () { try { localStorage.removeItem(OVERRIDES_KEY) } catch {} }

// Every question and error in the app is the same centered card (PopUp), instead of
// window.confirm and alert(), which an Android WebView titles "JavaScript".
// ConfirmHost registers the handler on mount and is rendered once, in main.jsx.
let _askConfirm = null
function askConfirm (opts) { return _askConfirm ? _askConfirm(opts) : Promise.resolve(true) }

// The same card with nothing to decide: one OK button.
function notify (title, message) {
  return askConfirm({ title, message, confirmLabel: 'OK', noCancel: true }).then(() => {})
}

// Something did not work: what, and why in plain words (userText.js). `more` is one
// extra sentence for the person.
function fail (title, err, more = '') {
  console.warn('[failed] ' + title + ': ' + (err?.message ?? String(err)))
  return notify(title, [plainReason(err), more].filter(Boolean).join(' '))
}

// The phone does not let the app do this, so the way out is the phone's settings.
async function askForSettings (title, message) {
  if (await askConfirm({ title, message, confirmLabel: 'Open Settings' })) call('shell:openSettings', {}).catch(() => {})
}
const cameraBlocked = (instead) => askForSettings('PearList cannot use the camera', `Allow the camera for PearList in your phone's settings. ${instead}`)
const PICK_INSTEAD = 'You can also choose a photo you already have.'
const notificationsBlocked = () => askForSettings('Notifications are off', "Allow notifications for PearList in your phone's settings.")

// A call the person is waiting for. The worklet can be gone or busy after the phone
// wakes up, and then `call` never answers.
const NO_ANSWER_MS = 15000
function ask (method, args) {
  let timer
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('no answer to ' + method), { code: 'NO_ANSWER' })), NO_ANSWER_MS)
  })
  return Promise.race([call(method, args), late]).finally(() => clearTimeout(timer))
}

// Runs an action and shows the pop-up when it fails. Answers whether it worked.
async function attempt (title, run) {
  try { await run(); return true } catch (e) { fail(title, e); return false }
}
const change = (run) => attempt('Could not save that change', run)

export function ConfirmHost () {
  // In a row: a second one waits until the first is answered.
  const [asked, setAsked] = useState([])
  useEffect(() => { _askConfirm = (opts) => new Promise((resolve) => setAsked((all) => [...all, { ...opts, resolve, key: Math.random() }])); return () => { _askConfirm = null } }, [])
  const now = asked[0]
  if (!now) return null
  const done = (v) => { setAsked((all) => all.filter((a) => a !== now)); now.resolve(v) }
  return now.noCancel
    ? <PopUp key={now.key} title={now.title} text={now.message} onClose={() => done(true)} closeLabel={now.confirmLabel} />
    : <PopUp key={now.key} title={now.title} text={now.message} confirmLabel={now.confirmLabel} danger={now.danger} onConfirm={() => done(true)} onClose={() => done(false)} />
}

// Long-press drag controller for the grouped grocery view. Coexists with the
// row swipe-to-delete: a horizontal move before the hold-timer cancels the drag
// (so swipe still works); holding still ~320ms activates a drag. Items reorder
// within their aisle or drop into another aisle to re-file (recategorize);
// headers reorder aisles. All device-local. Returns handlers + live drag state +
// a floating ghost to render. Pointer events (works in the WebView on touch).
const HOLD_MS = 130 // short: drags start from an explicit grip handle (touch-action:none),
const HOLD_TOL = 10 // px of finger movement allowed during the hold; within this we
// block the browser's native scroll so the long-press can complete (fixes the
// "scroll steals the gesture" conflict). Move past it and it's treated as a
// scroll/swipe and released. Elevation (lift look) is driven by React via the
// `lifted` state; the hook only ever sets `transform`/`pointerEvents` imperatively
// (never React-managed props like background), so it can't wipe a header's colour.
function useAisleDrag ({ items, aisleView, scrollRef, builtins, sinkChecked, onReorderItems, onReorderAisles, onRecategorize, onTap }) {
  const [dragOver, setDragOver] = useState(null) // { kind, aisle } - cross-aisle / header target highlight
  const [lifted, setLifted] = useState(null)     // { kind, id } - the elevated element (React renders the lift)
  // dragProps is useCallback([]) (stable handlers), which freezes begin/commit -
  // and the callbacks they close over - at first-render values (when no list was
  // open: gid=false, openListId=null). Keep the live items/view AND callbacks in
  // this per-render ref so the frozen commit always calls the CURRENT handlers.
  // Without this, cross-aisle recategorize silently no-ops (stale gid/openListId).
  const data = useRef({})
  data.current = { items, aisleView, builtins, sinkChecked, onReorderItems, onReorderAisles, onRecategorize, onTap }
  const S = useRef({})
  const justDragged = useRef(false)

  const clearImperative = () => {
    const s = S.current
    if (s.el) { s.el.style.transform = ''; s.el.style.transition = ''; s.el.style.pointerEvents = '' }
    ;(s.rows || []).forEach((row) => { if (row.el !== s.el) { row.el.style.transform = ''; row.el.style.transition = '' } })
  }
  const cleanup = () => {
    const s = S.current
    window.removeEventListener('touchmove', s.onTouchMove, { passive: false })
    window.removeEventListener('touchend', s.onEnd)
    window.removeEventListener('touchcancel', s.onEnd)
    window.removeEventListener('pointermove', s.onPointerMove)
    window.removeEventListener('pointerup', s.onEnd)
    if (s.timer) clearTimeout(s.timer)
    if (s.raf) cancelAnimationFrame(s.raf)
    clearImperative()
    S.current = {}
    setLifted(null); setDragOver(null)
  }

  const scrollDelta = (s) => (scrollRef?.current ? scrollRef.current.scrollTop - (s.scroll0 || 0) : 0)

  // Which aisle section is under a viewport y? Uses each [data-aisle] container's
  // LAYOUT rect rather than elementFromPoint. Reorder shifts sibling rows with
  // transforms (visual only, they don't reflow the container), and elementFromPoint
  // hit-tests those shifted rows - so near an aisle boundary it can report the
  // wrong section and flip-flop the target frame to frame. Layout rects don't move
  // under child transforms, so the boundary is stable. Header-height rect covers a
  // collapsed aisle too, so an item can be re-filed into one.
  const aisleAtPoint = (y) => {
    const root = scrollRef?.current || document
    for (const node of root.querySelectorAll('[data-aisle]')) {
      const rc = node.getBoundingClientRect()
      if (y >= rc.top && y <= rc.bottom) return node.getAttribute('data-aisle')
    }
    return null
  }

  const autoscroll = () => {
    const s = S.current
    const el = scrollRef?.current
    if (s.active && el) {
      const rc = el.getBoundingClientRect()
      let d = 0
      if (s.y < rc.top + 78) d = -10
      else if (s.y > rc.bottom - 100) d = 10
      if (d) { el.scrollTop += d; positionDrag() } // keep lift + gap synced while auto-scrolling
    }
    if (s.active) s.raf = requestAnimationFrame(autoscroll)
  }

  // Follow the finger + open the slot (items) or highlight the target (aisles).
  const positionDrag = () => {
    const s = S.current
    if (!s.active) return
    const sd = scrollDelta(s)
    const el = s.moved ? document.elementFromPoint(s.x, s.y) : null // s.el has pointer-events:none, so this sees beneath it
    if (s.kind === 'item') {
      s.el.style.transform = `translateY(${s.y - s.startY + sd}px) scale(1.02)`
      const overAisle = aisleAtPoint(s.y)
      if (overAisle && overAisle !== s.aisle) {
        s.targetAisle = overAisle
        s.rows.forEach((row) => { if (row.el !== s.el) row.el.style.transform = 'translateY(0px)' })
        setDragOver((d) => (d && d.aisle === overAisle) ? d : { kind: 'item', aisle: overAisle })
      } else {
        s.targetAisle = null
        setDragOver((d) => d ? null : d)
        const others = s.rows.filter((row) => row.id !== s.id)
        let insertAt = 0
        for (const row of others) { if (row.center - sd < s.y) insertAt++ }
        s.newIndex = insertAt
        for (let j = 0; j < others.length; j++) {
          const row = others[j]
          const finalJ = j < insertAt ? j : j + 1
          row.el.style.transition = 'transform 180ms cubic-bezier(0.2,0,0,1)'
          row.el.style.transform = `translateY(${(finalJ - s.rows.indexOf(row)) * s.rowH}px)`
        }
      }
    } else {
      s.el.style.transform = `translateY(${s.y - s.startY + sd}px)`
      const overHeader = el?.closest('[data-aisle-header]')?.getAttribute('data-aisle-header')
      if (overHeader) { s.targetAisle = overHeader; setDragOver((d) => (d && d.aisle === overHeader) ? d : { kind: 'aisle', aisle: overHeader }) }
    }
  }

  const activate = () => {
    const s = S.current
    if (!s.id) return
    s.active = true
    try { haptic('medium') } catch {}
    s.scroll0 = scrollRef?.current ? scrollRef.current.scrollTop : 0
    if (s.kind === 'item') {
      const container = s.el.closest('[data-aisle]')
      const els = container ? [...container.querySelectorAll(':scope [data-item-id]')] : [s.el]
      s.rows = els.map((el) => { const rc = el.getBoundingClientRect(); return { el, id: el.getAttribute('data-item-id'), center: rc.top + rc.height / 2, h: rc.height } })
      s.originIndex = s.rows.findIndex((row) => row.id === s.id)
      s.rowH = (s.rows[s.originIndex] && s.rows[s.originIndex].h) || 48
      s.newIndex = s.originIndex
    }
    s.el.style.transition = 'transform 120ms ease'
    setLifted({ kind: s.kind, id: s.id }) // React applies the elevated look
    positionDrag()
    s.raf = requestAnimationFrame(autoscroll)
  }

  const onMoveCommon = (x, y, preventDefault) => {
    const s = S.current
    if (!s.id) return
    s.x = x; s.y = y
    if (!s.active) {
      if (Math.hypot(x - s.startX, y - s.startY) <= HOLD_TOL) { preventDefault && preventDefault() } // hold: block scroll
      else cleanup() // moved out -> it's a scroll/swipe; release the gesture
      return
    }
    if (!s.moved && Math.hypot(x - s.startX, y - s.startY) > HOLD_TOL) {
      s.moved = true
      s.el.style.pointerEvents = 'none' // imperative (not React-managed) so hit-testing sees beneath
    }
    preventDefault && preventDefault()
    positionDrag()
  }

  const commit = (s) => {
    const { items: its, aisleView: av, builtins: bi, sinkChecked: sink, onReorderItems, onReorderAisles, onRecategorize } = data.current
    if (s.kind === 'aisle') {
      const present = [...new Set(its.map((it) => aisles.bucketOf(it.category)))]
      const ord = orderAisles(present, av.aisleOrder, bi).filter((a) => a !== s.id)
      const at = s.targetAisle && s.targetAisle !== s.id ? ord.indexOf(s.targetAisle) : ord.length
      ord.splice(at < 0 ? ord.length : at, 0, s.id)
      onReorderAisles(ord)
      return
    }
    if (s.targetAisle && s.targetAisle !== s.aisle) { onRecategorize(s.id, s.targetAisle); return }
    const buckets = new Map()
    for (const it of its) { const k = aisles.bucketOf(it.category); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(it) }
    // The same order as on screen, since newIndex is a position in what is shown.
    const shown = (rows) => sink ? checkedLast(orderRows(rows, av.itemOrder)) : orderRows(rows, av.itemOrder)
    const aisleIds = shown(buckets.get(s.aisle) || []).map((it) => it.id).filter((id) => id !== s.id)
    aisleIds.splice(Math.max(0, Math.min(s.newIndex ?? aisleIds.length, aisleIds.length)), 0, s.id)
    const flat = orderAisles([...buckets.keys()], av.aisleOrder, bi).flatMap((a) => a === s.aisle ? aisleIds : shown(buckets.get(a)).map((it) => it.id))
    onReorderItems(flat)
  }

  const begin = (kind, id, aisle, el, x, y, source) => {
    if (S.current && S.current.id) cleanup()
    const s = S.current = { kind, id, aisle, el, startX: x, startY: y, x, y, active: false }
    s.onEnd = () => {
      // Held but never moved: a slow tap, which the click after this answers.
      if (s.active && s.moved) { commit(s); justDragged.current = true; setTimeout(() => { justDragged.current = false }, 350) }
      cleanup()
    }
    if (source === 'touch') {
      s.onTouchMove = (ev) => { const t = ev.touches[0]; if (pinching(ev)) cleanup(); else if (t) onMoveCommon(t.clientX, t.clientY, () => { try { ev.preventDefault() } catch {} }) }
      window.addEventListener('touchmove', s.onTouchMove, { passive: false })
      window.addEventListener('touchend', s.onEnd)
      window.addEventListener('touchcancel', s.onEnd)
    } else {
      s.onPointerMove = (ev) => onMoveCommon(ev.clientX, ev.clientY, null)
      window.addEventListener('pointermove', s.onPointerMove)
      window.addEventListener('pointerup', s.onEnd)
    }
    s.timer = setTimeout(activate, HOLD_MS)
  }

  // The grip handle is inside the row/header; climb to the actual element to lift.
  const dragEl = (handle, kind) => handle.closest(kind === 'item' ? '[data-item-id]' : '[data-aisle-header]') || handle
  const dragProps = useCallback((kind, id, aisle) => ({
    onTouchStart: (e) => { const t = e.touches[0]; if (t && !pinching(e)) begin(kind, id, aisle, dragEl(e.currentTarget, kind), t.clientX, t.clientY, 'touch') },
    onPointerDown: (e) => { if (e.pointerType === 'touch') return; if (e.button != null && e.button !== 0) return; begin(kind, id, aisle, dragEl(e.currentTarget, kind), e.clientX, e.clientY, 'mouse') },
    onClick: () => { if (!justDragged.current) data.current.onTap(kind, id) },
  }), [])

  // Clean up any active drag listeners/timers/rAF if the component unmounts.
  useEffect(() => () => cleanup(), [])

  return { dragProps, dragOver, lifted, didDrag: () => justDragged.current }
}

// Order the present groups: any in the device-local order first (that sequence),
// then the remaining built-ins in canonical order, then custom (user-made) groups
// alphabetically, and the fallback ('Other'/'Ungrouped') always last. `builtins`
// is the fixed taxonomy (grocery aisles); for user-defined sections it is empty,
// so every group is "custom".
function orderAisles (present, aisleOrder, builtins = aisles.AISLES) {
  const set = new Set(present)
  const first = (aisleOrder || []).filter((a) => set.has(a))
  const used = new Set(first)
  const builtin = builtins.filter((a) => a !== aisles.FALLBACK && set.has(a) && !used.has(a))
  const custom = present.filter((a) => !builtins.includes(a) && a !== aisles.FALLBACK && !used.has(a)).sort()
  const other = (set.has(aisles.FALLBACK) && !used.has(aisles.FALLBACK)) ? [aisles.FALLBACK] : []
  return [...first, ...builtin, ...custom, ...other]
}
// Order items within an aisle: those in `itemOrder` first (that sequence), then
// the rest by createdAt (stable original order).
function orderRows (rows, itemOrder) {
  const idx = new Map((itemOrder || []).map((id, i) => [id, i]))
  return rows.slice().sort((a, b) => {
    const ia = idx.has(a.id) ? idx.get(a.id) : Infinity
    const ib = idx.has(b.id) ? idx.get(b.id) : Infinity
    if (ia !== ib) return ia - ib
    return (a.createdAt || 0) - (b.createdAt || 0)
  })
}

// The groups of a list and their rows, in the order shown.
function groupSections (items, { aisleOrder, itemOrder, sinkChecked, builtins }) {
  const buckets = new Map()
  for (const it of items) {
    // Keyword classification is synchronous, so an item's aisle is known the
    // moment it is added. Nothing is ever mid-flight, which is why there is no
    // longer a transient "Sorting…" group here.
    const key = aisles.bucketOf(it.category)
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(it)
  }
  return orderAisles([...buckets.keys()], aisleOrder, builtins).map((a) => {
    const rows = orderRows(buckets.get(a), itemOrder)
    return { aisle: a, items: sinkChecked ? checkedLast(rows) : rows }
  })
}

// Grocery lists render items grouped under aisle headers in device-local order.
// Headers collapse/expand (tap) and show an open/total count. Long-press an item
// or a header to drag: items reorder within their aisle, or drop into another
// aisle to re-file them there; headers reorder the aisles. All order is
// per-device (see the 2026-07-11 hybrid decision). `dragProps(kind,id,aisle)`
// wires the long-press handlers from the parent's drag controller.
// `onAddTo(aisle)` is the header "+": it aims the composer at that group, so an
// item can be filed as it is typed instead of being classified and then dragged.
// Smoothly grows/shrinks an aisle's rows on collapse toggle using the
// grid-template-rows 0fr<->1fr trick (animates auto height with no fixed cap).
// Overflow is clipped while collapsed or mid-animation, but set back to visible
// once fully expanded and idle - otherwise it would clip a cross-aisle drag lift
// (the lifted row translates outside the aisle box). Rows stay mounted while
// collapsed (just clipped to 0), so drag + the just-added scroll can still find
// them.
function CollapsibleRows ({ collapsed, children }) {
  const [clip, setClip] = useState(collapsed)
  useEffect(() => { if (collapsed) setClip(true) }, [collapsed]) // clip immediately when collapsing
  return (
    <div style={{ display: 'grid', gridTemplateRows: collapsed ? '0fr' : '1fr', transition: 'grid-template-rows 340ms cubic-bezier(0.4,0,0.2,1)' }}
      onTransitionEnd={(e) => { if (e.propertyName === 'grid-template-rows' && !collapsed) setClip(false) }}>
      {/* minWidth 0: a grid item otherwise widens to its content's longest unbroken
          line, so a long note pushed the whole row past the screen edge instead of
          being cut off with an ellipsis (user report 2026-10-28). */}
      <div style={{ overflow: clip ? 'hidden' : 'visible', visibility: collapsed ? 'hidden' : 'visible', transition: 'visibility 340ms', minHeight: 0, minWidth: 0 }}>{children}</div>
    </div>
  )
}

function AisleGroupedItems ({ items, renderRow, collapsed, onToggle, onAddTo, aisleOrder, itemOrder, sinkChecked, dragProps, dragOver, lifted, didDrag, flashId, builtins = aisles.AISLES, fallbackLabel = aisles.FALLBACK }) {
  const sections = groupSections(items, { aisleOrder, itemOrder, sinkChecked, builtins })
  return (
    <>
      {sections.map(({ aisle, items: rows }) => {
        const isCollapsed = !!collapsed?.has(aisle)
        const open = rows.filter((it) => !it.checked).length
        const aisleTarget = dragOver?.aisle === aisle && dragOver?.kind === 'item'
        const headerLifted = lifted?.kind === 'aisle' && lifted.id === aisle
        const label = aisle === aisles.FALLBACK ? fallbackLabel : aisle
        return (
          <div key={aisle} data-aisle={aisle} style={aisleTarget ? { background: 'color-mix(in srgb, var(--color-primary) 9%, transparent)' } : undefined}>
            <div
              data-aisle-header={aisle}
              style={{ top: 0, width: '100%', display: 'flex', alignItems: 'center', background: aisleTarget ? 'color-mix(in srgb, var(--color-primary) 22%, transparent)' : (dragOver?.kind === 'aisle' && dragOver?.aisle === aisle ? c.surface.input : c.surface.elevated), borderTop: `1px solid ${aisleTarget ? c.primary : c.divider}`, borderBottom: `1px solid ${aisleTarget ? c.primary : c.divider}`, padding: `0 ${dragProps ? 0 : onAddTo ? sp.xs : sp.base}px 0 ${sp.base}px`, position: headerLifted ? 'relative' : 'sticky', zIndex: headerLifted ? 50 : 1, boxShadow: headerLifted ? '0 10px 26px rgba(0,0,0,0.45)' : 'none' }}
            >
              <button onClick={() => { if (didDrag?.()) return; onToggle?.(aisle) }} aria-expanded={!isCollapsed} style={{ flex: 1, display: 'flex', alignItems: 'center', gap: sp.sm, background: 'none', border: 'none', padding: 0, cursor: 'pointer', minWidth: 0 }}>
                <CaretRight size={12} weight='bold' color={c.text.muted} style={{ flexShrink: 0, transform: isCollapsed ? 'none' : 'rotate(90deg)', transition: 'transform 180ms ease' }} />
                <span style={{ ...TWO_LINES, flex: 1, textAlign: 'left', fontSize: 12, fontWeight: 600, letterSpacing: 0.6, textTransform: 'uppercase', color: c.text.primary }}>{label}</span>
              </button>
              {aisleTarget
                ? <span style={{ fontSize: 12, fontWeight: 600, color: c.primary, flexShrink: 0, maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Move to {label}</span>
                : <span style={{ fontFamily: MONO, fontSize: 12, color: c.text.secondary, background: c.surface.input, borderRadius: r.sm, padding: '1px 7px', flexShrink: 0 }}>{open < rows.length ? `${open}/${rows.length}` : rows.length}</span>}
              {onAddTo ? <button onClick={(e) => { e.stopPropagation(); if (didDrag?.()) return; onAddTo(aisle) }} aria-label={`Add to ${label}`} style={{ flexShrink: 0, padding: 0, background: 'none', border: 'none', color: c.text.secondary, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Plus size={18} weight='bold' /></button> : null}
              {dragProps ? <button {...dragProps('aisle', aisle, aisle)} aria-label={`Move ${label}`} data-drag style={{ flexShrink: 0, width: 44, height: 44, padding: 0, background: 'none', border: 'none', color: c.text.muted, cursor: 'grab', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><DotsSixVertical size={18} weight='bold' /></button> : null}
            </div>
            <CollapsibleRows collapsed={isCollapsed}>
              {rows.map((it) => {
                const itemLifted = lifted?.kind === 'item' && lifted.id === it.id
                return (
                  <div key={it.id} data-item-id={it.id}
                    style={itemLifted ? { position: 'relative', zIndex: 50, background: c.surface.elevated, boxShadow: '0 10px 26px rgba(0,0,0,0.45)', borderRadius: r.md, overflow: 'hidden' } : { position: 'relative' }}>
                    {renderRow(it, dragProps ? dragProps('item', it.id, aisle) : undefined, itemLifted)}
                    <ItemFlash on={flashId === it.id} />
                  </div>
                )
              })}
            </CollapsibleRows>
          </div>
        )
      })}
    </>
  )
}

// A list without sections. With "Checked items last" on (GH #249) the ticked
// items follow a "Checked" divider that folds them away. Its fold state is kept
// with the list's other collapse state under the `chk:` key, which no aisle or
// section name can take.
const CHECKED_KEY = 'chk:'
function FlatItems ({ items, renderRow, sinkChecked, collapsed, onToggle, flashId }) {
  const row = (it) => (
    <div key={it.id} data-item-id={it.id} style={{ position: 'relative' }}>
      {renderRow(it)}
      <ItemFlash on={flashId === it.id} />
    </div>
  )
  if (!sinkChecked) return items.map(row)
  const open = items.filter((it) => !it.checked)
  const done = items.filter((it) => it.checked)
  if (!done.length) return open.map(row)
  const isCollapsed = !!collapsed?.has(CHECKED_KEY)
  return (
    <>
      {open.map(row)}
      <button onClick={() => onToggle?.(CHECKED_KEY)} aria-label={isCollapsed ? 'Show checked items' : 'Hide checked items'}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: sp.sm, background: c.surface.elevated, border: 'none', borderTop: `1px solid ${c.divider}`, borderBottom: `1px solid ${c.divider}`, padding: `${sp.sm}px ${sp.base}px`, cursor: 'pointer' }}>
        <CaretRight size={12} weight='bold' color={c.text.muted} style={{ flexShrink: 0, transform: isCollapsed ? 'none' : 'rotate(90deg)', transition: 'transform 180ms ease' }} />
        <span style={{ flex: 1, textAlign: 'left', fontSize: 12, fontWeight: 600, letterSpacing: 0.6, textTransform: 'uppercase', color: c.text.secondary }}>Checked</span>
        <span style={{ fontFamily: MONO, fontSize: 12, color: c.text.secondary, background: c.surface.input, borderRadius: r.sm, padding: '1px 7px', flexShrink: 0 }}>{done.length}</span>
      </button>
      <CollapsibleRows collapsed={isCollapsed}>{done.map(row)}</CollapsibleRows>
    </>
  )
}

// The "Group by reminder" view (asked for 2026-10-26): Today, This week, This
// month, Later, No reminder, with the bucketing in src/reminderGroups.js. A view
// only, so there is no drag and no "+" per group: moving an item between these
// groups would mean changing its reminder, which the item sheet already does.
// Collapse state shares the list's aisle prefs under a `rem:` prefix, so a user
// section called "Today" never collapses with the reminder group of that name.
function ReminderGroupedItems ({ items, renderRow, collapsed, onToggle, sinkChecked, flashId }) {
  return (
    <>
      {groupByReminder(items, Date.now()).map(({ group, items: groupRows }) => {
        const rows = sinkChecked ? checkedLast(groupRows) : groupRows
        const key = `rem:${group}`
        const isCollapsed = !!collapsed?.has(key)
        const open = rows.filter((it) => !it.checked).length
        return (
          <div key={key}>
            <div style={{ top: 0, position: 'sticky', zIndex: 1, display: 'flex', alignItems: 'center', gap: sp.sm, background: c.surface.elevated, borderTop: `1px solid ${c.divider}`, borderBottom: `1px solid ${c.divider}`, padding: `0 ${sp.base}px` }}>
              <button onClick={() => onToggle?.(key)} aria-expanded={!isCollapsed} style={{ flex: 1, display: 'flex', alignItems: 'center', gap: sp.sm, background: 'none', border: 'none', padding: 0, cursor: 'pointer', minWidth: 0 }}>
                <CaretRight size={12} weight='bold' color={c.text.muted} style={{ flexShrink: 0, transform: isCollapsed ? 'none' : 'rotate(90deg)', transition: 'transform 180ms ease' }} />
                <span style={{ flex: 1, textAlign: 'left', fontSize: 12, fontWeight: 600, letterSpacing: 0.6, textTransform: 'uppercase', color: c.text.primary }}>{group}</span>
              </button>
              <span style={{ fontFamily: MONO, fontSize: 12, color: c.text.secondary, background: c.surface.input, borderRadius: r.sm, padding: '1px 7px', flexShrink: 0 }}>{open < rows.length ? `${open}/${rows.length}` : rows.length}</span>
            </div>
            <CollapsibleRows collapsed={isCollapsed}>
              {rows.map((it) => (
                <div key={it.id} data-item-id={it.id} style={{ position: 'relative' }}>
                  {renderRow(it)}
                  <ItemFlash on={flashId === it.id} />
                </div>
              ))}
            </CollapsibleRows>
          </div>
        )
      })}
    </>
  )
}

// Three doors, not two, and they are peers on purpose. Restoring is not an
// advanced case: a replacement phone is one of the ordinary ways to arrive here,
// and it is the ONLY one of the three that needs no other device and no network -
// joining needs the other person's phone awake and connected at that moment.
//
// It also has to live here rather than in Settings, because during onboarding
// there IS no Settings: this screen returns before the tab bar renders. Without
// this button a backup file cannot be opened on a phone with no spaces, which is
// most of the point of having one. (Tim, 2026-07-28.)
// FOURTH DOOR, added 2026-07-29 and gated. Before it, a replacement or second
// phone had to Create a space or Join with an invite FIRST - i.e. become a
// separate person - and only then could it reach Settings to link. That made the
// feature close to undiscoverable and taught the wrong thing on the way: the
// device ends up with an identity it did not want.
//
// It renders only when device-link is switched on (device:status.enabled), so an
// ordinary build shows the same three doors it always did. When the flag is off
// the whole feature is dark, and a fourth button leading nowhere would be worse
// than no button.
//
// Wording avoids "link" as the first word because "Link" reads as "paste a URL"
// on a screen where the other three options are about spaces. What the user is
// actually doing is bringing their existing account onto this phone.
function Onboarding ({ onStart, onJoin, onRestore, onLink }) {
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: sp.xl, gap: sp.base, maxWidth: 460, margin: '0 auto' }}>
      <div style={{ textAlign: 'center', marginBottom: sp.lg }}>
        <img src={APP_ICON} alt='' width={64} height={64} style={{ marginBottom: sp.sm, borderRadius: r.xl }} />
        <h1 style={{ fontSize: 28, fontWeight: 400, margin: 0, color: c.text.primary }}>PearList</h1>
        <p style={{ color: c.text.secondary, fontSize: 15, fontWeight: 300, marginTop: sp.sm }}>Shared lists, one private space per group. No account. Nobody else can read your lists.</p>
      </div>
      <Button variant='primary' onClick={onStart}>Create a space</Button>
      <Button variant='secondary' onClick={onJoin}>Join with an invite</Button>
      <Button variant='secondary' onClick={onRestore}>Open a saved copy</Button>
      {onLink ? <Button variant='secondary' onClick={onLink}>I already use PearList on another phone</Button> : null}
      {isMock ? <p style={{ textAlign: 'center', color: c.text.muted, fontSize: 12, marginTop: sp.base }}>preview mode (no peer sync)</p> : null}
    </div>
  )
}

// First-run: set a display name (required) + optional photo before create/join,
// so peers can resolve who's who instead of a bare "Member".
//
// EXCEPT when you are linking an existing phone, which is what `onLink` is for.
// Naming yourself here is redundant then - your name is about to arrive from the
// other phone - and worse, it was BLOCKING: this screen gates the four doors, so a
// phone could not reach "I already use PearList on another phone" without first
// inventing a name, and that typed name then counted as a deliberate choice the
// linked profile was not allowed to overwrite. Which made the fresh-install case,
// the common one, come out wrong. Found on hardware 2026-07-29.
function NameSetup ({ profile, onDone, onLink }) {
  const fileRef = useRef(null)
  const [name, setName] = useState(profile?.displayName || '')
  const [avatar, setAvatar] = useState(profile?.avatar || null)
  const [busy, setBusy] = useState(false)

  async function onPickFile (e) {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    try {
      const animated = await animatedAvatar(file)
      if (animated) {
        if (animated.size > AVATAR_MAX_BYTES) { notify('That picture is too large', `Keep it under ${Math.round(AVATAR_MAX_BYTES / 1024 / 1024)} MB.`); return }
        setAvatar(await readFileDataUrl(animated))
      } else {
        setAvatar(await compressToAvatar(await readFileDataUrl(file)))
      }
    } catch { notify('Could not read that picture', 'Try another one.') }
  }
  async function cont () {
    const n = name.trim(); if (!n) return
    setBusy(true)
    try { await call('profile:set', { displayName: n, avatar: avatar || undefined }); onDone() }
    catch (e) { fail('Could not save your name', e); setBusy(false) }
  }
  const hasAvatar = !!avatarSrc(avatar)
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: sp.xl, gap: sp.base, maxWidth: 460, margin: '0 auto' }}>
      <div style={{ textAlign: 'center', marginBottom: sp.md }}>
        <img src={APP_ICON} alt='' width={64} height={64} style={{ marginBottom: sp.sm, borderRadius: r.xl }} />
        <h1 style={{ fontSize: 26, fontWeight: 400, margin: 0, color: c.text.primary }}>Welcome to PearList</h1>
        <p style={{ color: c.text.secondary, fontSize: 15, fontWeight: 300, marginTop: sp.sm }}>Set your name so the people you share with know who's who.</p>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: sp.sm }}>
        <button onClick={() => openFilePicker(fileRef)} aria-label={hasAvatar ? 'Change photo' : 'Add a photo'} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, borderRadius: '50%' }}>
          <Avatar name={name} avatar={avatar} size={96} />
        </button>
        <button onClick={() => openFilePicker(fileRef)} style={{ background: 'none', border: 'none', color: c.primary, fontSize: 14, cursor: 'pointer' }}>{hasAvatar ? 'Change photo' : 'Add a photo (optional)'}</button>
        <input ref={fileRef} type='file' accept='image/*' style={{ display: 'none' }} onChange={onPickFile} />
      </div>
      <input value={name} maxLength={64} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') cont() }} placeholder='Your name'
        style={{ padding: '14px 16px', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, outline: 'none', textAlign: 'center' }} />
      <Button variant='primary' disabled={busy || !name.trim()} style={{ opacity: busy || !name.trim() ? 0.6 : 1 }} onClick={cont}>Continue</Button>
      {/* Deliberately quieter than Continue: naming yourself is still the normal
          path, and this is the one case where it is the wrong question. */}
      {onLink
        ? <button onClick={onLink} style={{ background: 'none', border: 'none', color: c.text.secondary, fontSize: 14, cursor: 'pointer', padding: sp.sm, textDecoration: 'underline' }}>
            I already use PearList on another phone
          </button>
        : null}
    </div>
  )
}

// HAVE WE EVER FINISHED FIRST RUN? The tour key doubles as that flag: it is written
// once, when the tour is dismissed, and never cleared (replaying from Settings does
// not clear it). So its presence means "this phone has been through the front door".
//
// WHY THE QUESTION EXISTS. Being in no space used to mean the full-screen door,
// always. Tim deleted every space to test something and the app threw him back onto
// the onboarding page with no navbar, no Settings and no way out but to create or
// join - on a phone he had been using for weeks. First run needs that screen; a
// returning user needs their app back. See the empty Lists state below.
function hasFinishedFirstRun () {
  try { return !!localStorage.getItem(TOUR_KEY) } catch { return false }
}

// A brief once-only tour. On a first run it comes BEFORE the space exists (it is
// what explains what a space even is), so its last step is the create/join
// hand-off; onCreate/onJoin are passed only on that path. Returning users (a
// TOUR_KEY bump) and Settings → Replay get the same steps minus that hand-off,
// since they already have a space.
// Bump TOUR_KEY when the steps change materially so returning users see the new
// ones.
const TOUR_KEY = 'pearlist:tourSeen:v3' // v3: dropped the on-device AI step
const TOUR_STEPS = [
  { Icon: ListBullets, title: 'Lists live in a space', body: 'A space is a private place shared with your household. Every list in it, from Shopping to Chores to To-do, is shared with the people you invite.' },
  { Icon: CheckCircle, title: 'Tap a list to fill it', body: 'Open a list to add items, check them off, set quantities and assign an item to someone. Add a new list with the field at the bottom.' },
  { Icon: ShoppingCart, title: 'Shopping sorts itself', body: 'Items on a Shopping list land in supermarket aisles on their own. Drag one onto another aisle to re-file it and PearList remembers. Other lists can have sections you name yourself.' },
  { Icon: BellRinging, title: 'Know when things get done', body: 'PearList alerts you when someone assigns you an item, joins your space or checks items off a list you created. Every list has its own alert setting in its options menu.' },
  { Icon: ShareNetwork, title: 'Invite your people', body: 'Tap the share icon to invite others. They do not need an account. Anyone who has the link can join, so share it only with people you trust.' },
]
function GuidedTour ({ open, onDone, onCreate, onJoin, onRestore }) {
  const card = useRef(null)
  useBackLayer(open, onDone, card)
  const [i, setI] = useState(0)
  useEffect(() => { if (open) setI(0) }, [open])
  if (!open) return null
  // Background-sync expectations, tailored to the platform: iOS pauses background
  // apps (so an all-iPhone space only syncs when open), while Android can keep
  // syncing in the background.
  const bgStep = isIOS()
    ? { Icon: DeviceMobile, title: 'A note for iPhone', body: "iOS pauses apps in the background, so on iPhone PearList syncs and sends alerts mainly while it's open. If everyone in a space is on iPhone, updates only sync when someone has PearList open. For always-on sync, use PeerLoom Seeder on a computer that stays on." }
    : { Icon: ArrowsClockwise, title: 'Syncing in the background', body: "On Android, PearList can keep syncing while it's closed (Settings → Background Sync). Android 15 and newer stop this after about 6 hours, until you open PearList again. For always-on sync, use PeerLoom Seeder on a computer that stays on." }
  // First run only: the tour ends by handing off to create/join, so the space is
  // made with the tour's context behind it rather than before any of it.
  const handoff = onCreate && onJoin
  // The handoff offers the SAME three doors as the screen behind it. A tour that
  // ends on two of them quietly narrows the choice: someone who sat through it is
  // the least likely to go hunting for a third option they were never shown, and
  // the one arriving with a backup file is usually the one replacing a dead phone.
  const spaceStep = { Icon: UsersThree, title: 'Create or join a space', body: 'Start a space for your household, or join one with an invite someone sent you. You can be in more than one, so a family space and a roommate space can live side by side. Replacing a phone? Open a copy you saved from the old one.' }
  const steps = [...TOUR_STEPS, bgStep, ...(handoff ? [spaceStep] : [])]
  const step = steps[i]
  const last = i === steps.length - 1
  const onSpaceStep = handoff && last
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 105, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: sp.xl }}>
      <div ref={card} tabIndex={-1} role='dialog' aria-modal='true' aria-label='Tour' style={{ outline: 'none', background: c.surface.card, borderRadius: r.xl, padding: sp.xl, maxWidth: 360, width: '100%', maxHeight: '85dvh', overflowY: 'auto', textAlign: 'center' }}>
        <div style={{ width: 64, height: 64, margin: '0 auto', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: c.surface.elevated, color: c.primary }}>
          <step.Icon size={30} weight='regular' />
        </div>
        <div aria-live='polite'>
          <h2 style={{ fontSize: 20, fontWeight: 400, margin: `${sp.base}px 0 ${sp.sm}px`, color: c.text.primary }}>{step.title}</h2>
          <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.5, margin: `0 0 ${sp.lg}px`, minHeight: 105 }}>{step.body}</p>
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 6, marginBottom: sp.base }}>
          {steps.map((_, k) => <span key={k} style={{ width: 7, height: 7, borderRadius: '50%', background: k === i ? c.primary : c.edge }} />)}
        </div>
        {onSpaceStep ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: sp.sm }}>
            <Button variant='primary' onClick={onCreate}>Create a space</Button>
            <Button variant='secondary' onClick={onJoin}>Join with an invite</Button>
            {onRestore ? <Button variant='secondary' onClick={onRestore}>Open a saved copy</Button> : null}
          </div>
        ) : (
          <Button onClick={() => last ? onDone() : setI(i + 1)}>{last ? 'Get started' : 'Next'}</Button>
        )}
        {!last ? <button onClick={onDone} style={{ marginTop: sp.sm, background: 'none', border: 'none', color: c.text.muted, fontSize: 14, cursor: 'pointer' }}>Skip</button> : null}
      </div>
    </div>
  )
}

// Suite icons via Phosphor; thin wrappers keep the existing call sites.
function ShareIcon ({ size = 20 }) {
  return <ShareNetwork size={size} weight='regular' />
}

function TrashIcon ({ size = 18 }) {
  return <Trash size={size} weight='regular' />
}

function LinkIcon ({ size = 17 }) {
  return <Link size={size} weight='regular' />
}

// Overlapping member avatars on the space page; tap to see the full roster.
function MembersBar ({ members, onOpen }) {
  if (!members || members.length === 0) return null
  const shown = members.slice(0, 5)
  return (
    <button onClick={onOpen} aria-label='Members' style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.sm}px ${sp.base}px`, background: 'none', border: 'none', borderBottom: `1px solid ${c.divider}`, cursor: 'pointer' }}>
      <span style={{ display: 'flex' }}>
        {shown.map((m, i) => (
          <span key={m.pubkey} style={{ marginLeft: i ? -8 : 0, borderRadius: '50%', border: `2px solid ${c.surface.base}`, display: 'flex' }}>
            <Avatar name={m.displayName} avatar={m.avatar} size={26} />
          </span>
        ))}
      </span>
      <span style={{ color: c.text.secondary, fontSize: 13 }}>{members.length} {members.length === 1 ? 'member' : 'members'}</span>
      <span style={{ flex: 1 }} />
      <CaretRight size={16} color={c.text.muted} weight='regular' />
    </button>
  )
}

// Save / Open sit one above the other in the same column, so a fixed width keeps
// their right edges aligned. Padding alone does not: it sizes to the label, and
// two four-letter words still render a few pixels apart.
const BACKUP_BTN = {
  width: 92,
  padding: '8px 0',
  flexShrink: 0,
  textAlign: 'center',
  borderRadius: r.md,
  background: c.surface.input,
  fontSize: 14,
  fontFamily: FONT,
}

// The banner that explains an empty space. Copy + rule live in ../syncStatus.js
// so they are unit-tested rather than eyeballed.
function SyncBanner ({ status, retried = false, busy = false, onAction }) {
  const trouble = syncTrouble(status, retried)
  if (!trouble) return null
  // Waiting to connect or to be let in is normal, so it gets the app's spinner and
  // ordinary text. Only a space that will not open (the states with an action)
  // keeps the warning colour.
  const waiting = !trouble.action
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: `${sp.md}px ${sp.base}px`, borderBottom: `1px solid ${c.divider}`, background: c.surface.input }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: sp.sm, color: waiting ? c.text.primary : c.warn, fontSize: 14, fontWeight: 400 }}>
        {waiting ? <Spinner size={14} /> : null}
        {trouble.title}
      </span>
      <span style={{ color: c.text.secondary, fontSize: 13, lineHeight: 1.45 }}>{trouble.body}</span>
      {trouble.action && onAction ? (
        <button
          disabled={busy}
          onClick={() => onAction(trouble.action.kind)}
          data-haptic={trouble.action.kind === 'rebuild' ? 'warn' : undefined}
          style={{ alignSelf: 'flex-start', marginTop: sp.sm, padding: '8px 14px', borderRadius: r.lg, fontSize: 14, fontWeight: 400, cursor: 'pointer', opacity: busy ? 0.5 : 1, background: c.surface.elevated, color: c.text.primary, border: `1px solid ${c.text.muted}` }}
        >
          {busy ? 'Working…' : trouble.action.label}
        </button>
      ) : null}
    </div>
  )
}

function AwayLine ({ text }) {
  if (!text) return null
  return <div role='status' style={{ padding: `${sp.sm}px ${sp.base}px`, borderBottom: `1px solid ${c.divider}`, color: c.text.secondary, fontSize: 13, lineHeight: 1.45, textAlign: 'center', whiteSpace: 'pre-line' }}>{text}</div>
}

// Said once to someone who uses PearList alone (onlyOnThisPhone in ../syncStatus.js).
const ONLY_HERE_KEY = 'pearlist:onlyHereSeen'
function OnlyHereNote ({ onSave, onClose }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: `${sp.md}px ${sp.base}px`, borderBottom: `1px solid ${c.divider}`, background: c.surface.input }}>
      <span style={{ color: c.text.primary, fontSize: 14, fontWeight: 400 }}>These lists are only on this phone</span>
      <span style={{ color: c.text.secondary, fontSize: 13, lineHeight: 1.45 }}>If it is lost or broken, they are gone. Save a copy now and then, and always before you reset this phone.</span>
      <span style={{ display: 'flex', gap: sp.sm, marginTop: sp.sm }}>
        <button onClick={onSave} style={{ ...BACKUP_BTN, border: `1px solid ${c.text.muted}`, background: c.surface.elevated, color: c.text.primary, cursor: 'pointer' }}>Save a copy</button>
        <button onClick={onClose} style={{ ...BACKUP_BTN, border: 'none', background: 'none', color: c.text.secondary, cursor: 'pointer' }}>Got it</button>
      </span>
    </div>
  )
}

const CLOCK_TOLD_KEY = 'pearlist:clockTold' // see clockNotice in ../syncStatus.js

// "Open a saved copy" on the CopiedData page: the file is asked for after the name.
let openCopyNext = false

export default function App ({ onStartedOver }) {
  const [phase, setPhase] = useState('loading')
  // The reason the backend never came up, when it never came up. The shell sends
  // it with code BACKEND_DOWN in place of a reply once it has given up on the
  // worklet; before this the call simply never resolved and the app sat on the
  // spinner below forever, which is how a broken engine reached a user as "the
  // app opens to a black screen" with nothing attached to report.
  const [backendError, setBackendError] = useState(null)
  // Whether device-link is switched on in this build. `device:status` answers
  // `{ enabled: false }` cheaply when the flag is off, so this is safe to ask on
  // every launch. Needed at THIS level, not just in Settings, because onboarding
  // shows the link door and onboarding renders long before Settings exists.
  const [deviceLinkOn, setDeviceLinkOn] = useState(false)
  const [spaces, setSpaces] = useState([])
  // Mirrors `spaces` so loadMembers can read the CURRENT ownership flag without
  // taking `spaces` as a dependency. loadMembers is a useCallback with no deps on
  // purpose (it is called from effects and handlers all over), so closing over the
  // state directly would pin it to whatever the list was on first render.
  const spacesRef = useRef([])
  const [activeSpaceId, setActiveSpaceId] = useState(null)
  const [lists, setLists] = useState([])
  const [previews, setPreviews] = useState({})
  // Label pills picked above the Lists page, for this visit to this space only.
  const [labelFilter, setLabelFilter] = useState([])
  const [listView, setListViewState] = useState(loadListView)
  const setListView = useCallback((v) => { setListViewState(v); saveListView(v) }, [])
  const [openListId, setOpenListId] = useState(null)
  // Raw rows as stored. `items` (below, once members are known) is what this person
  // sees: a chore given to several people collapses to one row (src/crews.js).
  const [rawItems, setItems] = useState([])
  const [itemsListId, setItemsListId] = useState(null) // which list `items` belongs to
  // STATE, not a ref, and that is the whole trick. A ref would work on a cold start
  // (the rows arrive later, so the effect re-runs anyway) and silently do nothing
  // on a warm one: with the list already open and loaded, setting a ref changes no
  // dependency, so the effect below would never run and the tap would just sit
  // there. Caught before it shipped, 2026-09-10.
  const [pendingItem, setPendingItem] = useState(null) // { groupId, listId, itemId } from a reminder tap
  const [theme, setThemeMode] = useState('dark')
  const [systemScheme, setSystemSchemeState] = useState(null)
  const [sheet, setSheet] = useState(null) // 'start'|'join'|'invite'|'wallet'|'spaces'|'listOptions'|'renameList'|{type:'item',item}
  const [viewPhoto, setViewPhoto] = useState(null) // the item whose photo is open full screen
  const [view, setView] = useState(null) // full-screen: 'profile' | 'about'
  const [profile, setProfile] = useState(null)
  const [donateReminder, setDonateReminder] = useState(false)
  const [newNotes, setNewNotes] = useState(readWhatsNew) // the notes to show after an update, or null
  const [lnDetected, setLnDetected] = useState(false) // does the device have a Lightning wallet (drives the donation sheet)
  const [members, setMembers] = useState([])
  const [removedMembers, setRemovedMembers] = useState([]) // evicted; the owner can add them back
  // { writable, conns, members, lists } from space:status, or null before the
  // first read. Drives SyncBanner and the write block; see the method's comment
  // for why an empty space needs three different explanations.
  const [syncStatus, setSyncStatus] = useState(null)
  const [revoke, setRevoke] = useState(null)               // hard-revocation status for the active space
  const [selfPubkey, setSelfPubkey] = useState(null)
  const items = useMemo(() => collapseCrews(rawItems, new Set(myDeviceKeys(members, selfPubkey))), [rawItems, members, selfPubkey])
  // Saved groups ("the kids") for the open space, and whether I may change them.
  const [crews, setCrews] = useState({ crews: [], canEdit: false })
  const [banner, setBanner] = useState(null)     // transient toast (e.g. "Alex joined")
  const [shared, setShared] = useState(null)     // text or pictures shared in from another app
  const [navRequest, setNavRequest] = useState(null) // { groupId, listId } from a notification tap
  const [seeders, setSeeders] = useState(null)        // for onlyOnThisPhone; null until known
  const [onlyHereSeen, setOnlyHereSeen] = useState(() => { try { return !!localStorage.getItem(ONLY_HERE_KEY) } catch { return true } })
  const [showTour, setShowTour] = useState(false)     // brief once-only guided tour on first home
  const prevMembersRef = useRef({})              // groupId -> Set(pubkey) for join detection
  const [listPicker, setListPicker] = useState(null) // { listId, current } for assigning a whole list
  const [deleteTarget, setDeleteTarget] = useState(null) // space {groupId,name} pending delete confirm
  const [draft, setDraft] = useState('')       // add-item composer (list detail)
  const [pendingUndo, setPendingUndo] = useState(null) // the last delete: { ids, count, listId, uncheck }
  const [suggestions, setSuggestions] = useState([]) // item autocomplete from recents
  const [listDraft, setListDraft] = useState('') // add-list composer (lists overview)
  const composer = useRef(null)
  const listComposer = useRef(null)
  const navRef = useRef({}) // latest overlay state, for the shell's back handler
  const shotApplied = useRef(false) // screenshot mode: route applied once

  const gid = activeSpaceId
  const activeSpace = spaces.find((s) => s.groupId === activeSpaceId) || null

  const loadSpaces = useCallback(async () => {
    const sp = await call('spaces:list', {}).catch(() => [])
    spacesRef.current = sp
    setSpaces(sp)
    return sp
  }, [])

  const listsLoadSeqRef = useRef(0)
  const itemsLoadSeqRef = useRef(0)
  const membersLoadSeqRef = useRef(0)
  const syncStatusSeqRef = useRef(0)
  const activeGidRef = useRef(null)
  const activeListIdRef = useRef(null)
  activeGidRef.current = gid
  activeListIdRef.current = openListId

  const loadLists = useCallback(async (groupId) => {
    // A space whose base never opened throws 'unknown group' here. Before this
    // catch the rejection went unhandled, setLists never ran, `lists` kept its
    // previous value - [] on a cold start - and the space rendered as an ordinary
    // EMPTY one. That is what sends a user to clear app storage, which is the one
    // action that turns a recoverable space into a lost one. SyncBanner says what
    // actually happened; this just makes sure the failure is not silent.
    const seq = ++listsLoadSeqRef.current
    const ls = await call('list:getAll', { groupId }).catch((e) => {
      console.warn('[lists] ' + (e?.message ?? String(e)))
      return []
    })
    if (seq !== listsLoadSeqRef.current || activeGidRef.current !== groupId) return ls
    setLists(ls)
    // What the cards show. Its own catch: a card with no preview still opens.
    call('list:previews', { groupId }).then((p) => {
      if (seq === listsLoadSeqRef.current && activeGidRef.current === groupId) setPreviews(p || {})
    }).catch(() => {})
    // Stay on the overview by default; only keep a list open if it still exists.
    setOpenListId((cur) => (cur && ls.some(l => l.id === cur) ? cur : null))
    return ls
  }, [])

  // `itemsListId` records which list the rows in `items` actually came from. It
  // exists so "this item is not in the list" can be told apart from "the list has
  // not finished loading", which are the same thing to look at and mean opposite
  // things to a notification tap arriving on a cold start.
  const loadItems = useCallback(async (groupId, listId) => {
    const seq = ++itemsLoadSeqRef.current
    if (!groupId || !listId) { setItems([]); setItemsListId(null); return }
    const rows = await call('item:getAll', { groupId, listId }).catch(() => null)
    if (!rows || seq !== itemsLoadSeqRef.current || activeGidRef.current !== groupId || activeListIdRef.current !== listId) return
    setItems(rows)
    setItemsListId(listId)
  }, [])

  // Commit a note edit and hand the freshly stored rows back to the editor, so
  // it can adopt them as its new baseline.
  //
  // This deliberately CLOSES OVER the open list rather than reading it at call
  // time. Backing out of a note sets openListId to null and unmounts the editor
  // in the same render, and the editor's unmount flush is what commits the last
  // keystrokes - so it has to target the list that was open a moment ago, not
  // the null that replaced it.
  const saveNote = useCallback(async (baseline, lines) => {
    if (!gid || !openListId) return []
    const targetGid = gid
    const targetListId = openListId
    await call('note:save', { groupId: targetGid, listId: targetListId, baseline, lines })
    const fresh = await call('item:getAll', { groupId: targetGid, listId: targetListId })
    if (activeGidRef.current === targetGid && activeListIdRef.current === targetListId) {
      setItems(fresh)
    }
    return fresh
  }, [gid, openListId])

  // Refresh the household roster, and publish our own member row once we are a
  // writable member and not yet listed (so peers can resolve our assignee pubkey).
  const loadMembers = useCallback(async (groupId, self) => {
    const seq = ++membersLoadSeqRef.current
    const ms = await call('member:getAll', { groupId }).catch(() => [])
    const rm = await call('member:getRemoved', { groupId }).catch(() => [])
    const cr = await call('crew:list', { groupId }).catch(() => null)
    if (seq !== membersLoadSeqRef.current || activeGidRef.current !== groupId) return ms
    setMembers(ms)
    setRemovedMembers(rm)
    setCrews(cr && Array.isArray(cr.crews) ? cr : { crews: [], canEdit: false })
    // AND RE-READ THE SPACES LIST IF OWNERSHIP HAS MOVED UNDER US.
    //
    // `spaces[].owner` is what swaps trash for leave and gates Remove / Add back, and
    // it is only ever set by loadSpaces(), which nothing re-runs when a space ARMS or
    // when a pairing completes. So a phone that has just gained ownership goes on
    // showing "Leave" until the app is restarted.
    //
    // Watched on the clean rig 2026-07-31: the Pixel linked to the TCL, joined "Home",
    // and offered "Leave Home" through a roster refresh and a re-open of the sheet.
    // Force-stop and relaunch and it read "Delete Home". The ownership was real the
    // whole time. It nearly got reported as PR #170 failing, and it matters MORE since
    // #170: arming used to follow a tap, so the user was looking at the screen when it
    // changed. Now it happens by itself and nothing moves.
    //
    // The fresh answer is already in hand. `revoke:status.isOwner` is canActAsOwner -
    // the SAME predicate spaces:list uses for `owner` - so this compares the two and
    // re-reads only on a genuine disagreement, rather than refetching every space on
    // every roster tick.
    call('space:revocationStatus', { groupId }).then((st) => {
      if (seq !== membersLoadSeqRef.current || activeGidRef.current !== groupId) return
      setRevoke(st)
      if (!st || typeof st.isOwner !== 'boolean') return
      const row = spacesRef.current.find((s) => s.groupId === groupId)
      // The same for a new name (space:rename on the owner's phone).
      if (row && (!!row.owner !== st.isOwner || (st.name && st.name !== row.name))) loadSpaces()
    }).catch(() => {
      if (seq === membersLoadSeqRef.current && activeGidRef.current === groupId) setRevoke(null)
    })
    // Re-publish our roster row until it lands... but NOT if we were removed. An
    // evicted member is filtered out of `ms` forever, so without this guard the
    // "I'm missing, republish" retry would fire on every refresh tick and append a
    // member row each time, growing the log without bound (and never reappearing,
    // since only the owner can clear an eviction).
    const evictedSelf = !!self && rm.some((m) => m.pubkey === self)
    // MATCH ON EVERY DEVICE KEY OF A ROW, not just its pubkey. `ms` is COLLAPSED:
    // one person's phones are a single row carrying the representative device's
    // pubkey plus `keys` for the rest. Testing `pubkey === self` alone means the
    // phone that got collapsed away decides it is missing from the roster and
    // republishes on EVERY refresh tick - exactly the unbounded append the comment
    // above warns about, reintroduced by the collapse. Measured on hardware
    // 2026-07-29: ~1 append every 4 s, indefinitely.
    const hasKey = (m, k) => m.pubkey === k || (Array.isArray(m.keys) && m.keys.includes(k))
    const keysOf = (m) => (Array.isArray(m.keys) && m.keys.length) ? m.keys : [m.pubkey]
    if (self && !evictedSelf && !ms.some((m) => hasKey(m, self))) call('member:publish', { groupId }).catch(() => {})
    // "Someone joined" banner: fire only for a member that appears after we have
    // already seen this space's roster once (skips the initial load and self).
    //
    // Keyed on the whole key set for the same reason, and for a second one: which
    // device represents a collapsed row changes as rows are updated, so comparing
    // the representative pubkey alone reported the SAME person as newly joined
    // over and over. A person is new only when NONE of their device keys has been
    // seen - which also means linking your own second phone never announces a
    // housemate, because it is not one.
    const prev = prevMembersRef.current[groupId]
    if (prev) {
      const added = ms.find((m) => !keysOf(m).some((k) => prev.has(k)) && !hasKey(m, self))
      if (added) setBanner(`${added.displayName || 'Someone'} joined`)
    }
    prevMembersRef.current[groupId] = new Set(ms.flatMap(keysOf))
    return ms
    // `loadSpaces` is a useCallback with no deps of its own, so it is stable and this
    // stays a stable callback too. Named rather than omitted so the two cannot drift.
  }, [loadSpaces])

  // Whether this space is actually working, so an empty one can say WHY it is
  // empty. Rides the same refresh cycle as the roster (group:updated,
  // peer:connected, 15s backstop), because the two answers change together: a
  // device that has just been admitted becomes writable and gains a roster in the
  // same tick.
  const loadSyncStatus = useCallback(async (groupId) => {
    const seq = ++syncStatusSeqRef.current
    const st = await call('space:status', { groupId }).catch(() => null)
    if (seq === syncStatusSeqRef.current && activeGidRef.current === groupId) setSyncStatus(st)
  }, [])

  // Getting back a space that would not open.
  // proposals/2026-09-10-repairing-a-space-1.0.9-broke.md.
  //
  // TWO STEPS, and `repairRetried` is what separates them. A 15s mount timeout is
  // not proof of damage - a slow phone with a large store, or a cold start racing
  // its first connection, times out on a perfectly healthy space - so the first
  // offer is a retry that changes nothing, and the destructive rebuild only appears
  // once that retry has also failed. Reset per space, or a space that failed once
  // would offer a rebuild as the FIRST option on an unrelated space later.
  const [repairRetried, setRepairRetried] = useState(false)
  const [repairing, setRepairing] = useState(false)
  useEffect(() => { setRepairRetried(false); setRepairing(false) }, [gid])
  useEffect(() => { setLabelFilter([]) }, [gid])

  const repairSpace = useCallback(async (kind) => {
    if (!gid || repairing) return
    setRepairing(true)
    try {
      const res = await call('space:repair', { groupId: gid, rebuild: kind === 'rebuild' })
      if (res?.ok) {
        setRepairRetried(false)
        await loadLists(gid)
        await loadSyncStatus(gid)
        loadMembers(gid, selfPubkey)
        // A rebuild mounts but is NOT writable until an existing writer admits this
        // device's new key, which is the ordinary join path. Saying so here is the
        // difference between "it worked" and a user watching a space that looks
        // stuck; from the next render the existing "Waiting to be let in" banner
        // takes over and gives the same advice.
        setBanner(res.rebuilt && !res.writable
          ? 'Rebuilt. Keep PearList open on both phones while it catches up.'
          : 'That space is open again.')
      } else {
        // Still would not open. Now the rebuild is worth offering.
        setRepairRetried(true)
        await loadSyncStatus(gid)
      }
    } catch (e) {
      setRepairRetried(true)
      fail('Could not open that space', e)
    } finally { setRepairing(false) }
  }, [gid, repairing, selfPubkey, loadLists, loadSyncStatus, loadMembers])

  // Boot.
  useEffect(() => {
    setThemeMode(loadTheme())
    ;(async () => {
      await call('init', {})
      call('profile:get', {}).then(setProfile).catch(() => {})
      call('identity:get', {}).then((r) => setSelfPubkey(r?.pubkey || null)).catch(() => {})
      // Fire-and-forget: a build without the flag answers `{ enabled: false }`,
      // and a failure here must not hold up boot. Onboarding just shows its
      // original three doors until (and unless) this resolves true.
      call('device:status', {}).then((r) => setDeviceLinkOn(!!r?.enabled)).catch(() => {})
      const sp = await loadSpaces()
      if (sp.length) {
        // Reopen the space we were last in, if it is still one we are in.
        const saved = BOOT_PLACE.groupId
        setActiveSpaceId(sp.some((s) => s.groupId === saved) ? saved : sp[0].groupId)
        setPhase('home')
      } else setPhase(hasFinishedFirstRun() ? 'home' : 'onboarding')
    })().catch((e) => {
      console.error(e)
      // BACKEND_DOWN is not a failed operation, it is no backend at all: every
      // later call fails the same way, so rendering the app would only show empty
      // lists that are not actually empty. Say what happened instead.
      if (e?.code === 'DEVICE_FILE') { setPhase('copied-data'); return }
      if (e?.code === 'BACKEND_DOWN') { setBackendError(e.message || 'unknown'); setPhase('backend-down'); return }
      setPhase(hasFinishedFirstRun() ? 'home' : 'onboarding')
    })
  }, [loadSpaces])

  const maybeOnlyHere = !onlyHereSeen && onlyOnThisPhone({ members, lists, seeders: seeders || [] })
  useEffect(() => { if (maybeOnlyHere) call('seeder:list', {}).then(setSeeders).catch(() => {}) }, [maybeOnlyHere, gid])
  function closeOnlyHere () { try { localStorage.setItem(ONLY_HERE_KEY, '1') } catch {}; setOnlyHereSeen(true) }

  // Runs with every status refresh. Alone in a space, a wrong clock harms nobody.
  const [clockNote, setClockNote] = useState(null)
  useEffect(() => {
    if (phase !== 'home' || !syncStatus || members.length < 2) return
    let stale = false
    call('shell:clock:get', {}).then((r) => {
      if (stale) return
      let told = null
      try { told = JSON.parse(localStorage.getItem(CLOCK_TOLD_KEY)) } catch {}
      const next = clockNotice({ offset: r?.offset ?? null, gaps: syncStatus.clock || [], members, told: told || {} })
      try { localStorage.setItem(CLOCK_TOLD_KEY, JSON.stringify(next.told)) } catch {}
      if (next.notice) setClockNote(next.notice)
    }).catch(() => {})
    return () => { stale = true }
  }, [phase, syncStatus, members])

  // Remember where we are, so a reload (notably the WebView freeze recovery) can
  // put us back. Written on change rather than on unload: the recovery terminates
  // the render process outright, so there is no unload event to hook.
  useEffect(() => { if (activeSpaceId) savePlace({ groupId: activeSpaceId }) }, [activeSpaceId])

  // Reopen the list we had open, once its space's lists have arrived. Runs at
  // most once per load: `restoredPlace` latches immediately, so this can never
  // fight the user by yanking them back to an old list later in the session.
  const restoredPlace = useRef(false)
  useEffect(() => {
    if (restoredPlace.current || phase !== 'home' || !lists.length) return
    restoredPlace.current = true
    if (BOOT_PLACE.listId && lists.some((l) => l.id === BOOT_PLACE.listId)) setOpenListId(BOOT_PLACE.listId)
  }, [phase, lists])
  // Persist only AFTER the restore has had its chance, so the initial null does
  // not overwrite the list we are about to reopen.
  useEffect(() => { if (restoredPlace.current) savePlace({ listId: openListId }) }, [openListId])

  // Screenshot mode: once home and the active space's lists have loaded, route
  // to the scene's target screen (open a list by name, or open a sheet). Applied
  // once. No effect in production (SCREENSHOT_SCENE is null unless the shell
  // injected a scene from a pear://pearlist/screenshot/<N> launch deep link).
  useEffect(() => {
    if (SCREENSHOT_SCENE == null || shotApplied.current || phase !== 'home') return
    const route = SCREENSHOT_ROUTE || {}
    if (route.openList) {
      const l = lists.find((x) => x.name === route.openList)
      if (!l) return // lists not loaded yet; re-run when they are
      setOpenListId(l.id)
    }
    if (route.sheet) setSheet(route.sheet)
    if (route.view) setView(route.view)
    shotApplied.current = true
  }, [phase, lists])

  // Global haptics: one delegated listener buzzes on every tap of any button or
  // tappable (and any future one), so controls need no per-onClick wiring. Click
  // phase means it fires on a real tap, not on scroll/swipe. `data-haptic` opts
  // an element into a stronger cue ('warn' destructive, 'success' completing).
  useEffect(() => {
    const onTap = (e) => {
      const el = e.target?.closest?.('button, a, [role="button"], label, summary, input[type="checkbox"], input[type="radio"]')
      if (!el || el.disabled) return
      haptic(el.dataset?.haptic || 'light')
    }
    document.addEventListener('click', onTap, true)
    return () => document.removeEventListener('click', onTap, true)
  }, [])

  // Load the active space's lists whenever the space changes.
  useEffect(() => {
    if (phase !== 'home' || !gid) { setLists([]); setOpenListId(null); return }
    loadLists(gid)
  }, [phase, gid, loadLists])

  // Storage retention now runs in the worklet on a timer (roadmap #4 P2), so the
  // UI no longer schedules it. space:retain remains available for manual use.

  // Live updates: the worklet emits `group:updated` whenever the active space's
  // Autobase view changes (a local edit or a replicated remote change), so we
  // refetch on demand instead of polling. This covers lists + the open list's
  // items + the roster (all one base view). `peer:connected` forces an immediate
  // catch-up on (re)connect, and a slow backstop covers any missed event.
  useEffect(() => {
    if (phase !== 'home' || !gid) return
    const refresh = () => { loadLists(gid); loadItems(gid, openListId); loadMembers(gid, selfPubkey); loadSyncStatus(gid) }
    refresh()
    const offUpdated = on('group:updated', (d) => { if (!d || d.groupId === gid) refresh() })
    const offPeer = on('peer:connected', () => refresh())
    const offContact = on('space:contact', (d) => { if (d?.groupId === gid) loadSyncStatus(gid) })
    const backstop = setInterval(refresh, 15000)
    return () => { offUpdated(); offPeer(); offContact(); clearInterval(backstop) }
  }, [phase, gid, openListId, selfPubkey, loadItems, loadLists, loadMembers, loadSyncStatus])

  // In-app banner when a peer assigns me an item (foreground case). The OS
  // notification, if enabled, is raised separately by the shell.
  useEffect(() => on('notify:assigned', (d) => setBanner(
    d?.kind === 'list'
      ? `You were assigned the list "${d?.text || 'a list'}"`
      : `You were assigned "${d?.text || 'an item'}"`
  )), [])
  // In-app banner when someone completes an item on a list I created.
  useEffect(() => on('notify:completed', (d) => setBanner(
    d?.allDone
      ? `${d?.kind === 'chore' ? 'Chore list' : 'List'} "${d?.listName || 'a list'}" is all done`
      : `"${d?.item || 'an item'}" was completed in "${d?.listName || 'a list'}"`
  )), [])

  // Show the brief guided tour once. On a first run that is during onboarding,
  // once the name is set and before a space exists (the tour explains what a
  // space is, then hands off to create/join). Existing installs have no
  // onboarding phase left, so they pick it up on their next visit to home, which
  // is what a TOUR_KEY bump relies on.
  useEffect(() => {
    if (phase !== 'home' && !(phase === 'onboarding' && profile?.displayName)) return
    try { if (!localStorage.getItem(TOUR_KEY)) setShowTour(true) } catch {}
  }, [phase, profile?.displayName])
  function dismissTour () { try { localStorage.setItem(TOUR_KEY, '1') } catch {}; setShowTour(false) }
  // Replay from Settings: back to Lists so the tour lands over the screen it
  // describes, not over the Settings panel.
  function replayTour () { setOpenListId(null); setView(null); setShowTour(true) }

  // The worklet can change our profile without the UI asking: a freshly linked
  // phone adopts the name and avatar of the phone it linked to. Without this the
  // screen keeps showing the old (or empty) name until something else happens to
  // re-read it, which on the onboarding path is never.
  useEffect(() => on('profile:changed', () => { call('profile:get', {}).then(setProfile).catch(() => {}) }), [])
  // A space arrived from - or was left on - another of this person's phones. The
  // worklet mounts or unmounts it and says so; nothing else would tell the UI, and
  // without this the space is there but invisible until the next launch. Exactly the
  // shape of the pairing gap measured on hardware 2026-07-28: six spaces joined by
  // seedGroups and none on screen.
  //
  // AND MOVE OFF A SPACE THAT VANISHED UNDER US. Reloading the list is not enough:
  // `activeSpaceId` still points at the space that just went, so every refresh calls
  // member:getAll / list:getAll / space:status for a group the worklet no longer has,
  // each throws `unknown group`, and one escapes as an uncaught rejection in the
  // WebView. The screen then falls back to the empty-state door while the OTHER spaces
  // sit there untouched.
  //
  // (That sentence deliberately paraphrases the empty-state copy instead of quoting
  // it. test/noSpaceState.test.js locates that screen by searching the file for its
  // exact wording, so quoting it here made the pin find this comment instead of the
  // component - the same prose-versus-code fragility that let a stale pin pass in
  // test/removalCutsOff.test.js, just pointing the other way.)
  //
  // Found by Tim on hardware 2026-08-01, first run of this feature: he left "Back" on
  // the TCL and the Pixel "left me with no spaces at all, instead of leaving me with
  // just the Home space". The trace showed exactly ONE dl:spaceLeft, for the right
  // space - the leave was correct and the UI was pointed at a corpse.
  //
  // `space:deleted` has done this since it was written; a leave arriving from another
  // phone is the same event from the user's side and needed the same handling.
  // Checking membership rather than comparing ids covers the join case and any future
  // reason a space disappears, instead of only the one that bit us.
  useEffect(() => on('spaces:changed', () => {
    (async () => {
      const sp = await loadSpaces()
      setActiveSpaceId((cur) => {
        if (!cur || sp.some((s) => s.groupId === cur)) return cur
        // The space we were on is gone. Clearing the open list matters as much as
        // moving: a list id belongs to the space that held it, so carrying it into
        // the next one asks the worklet for a list that space has never had.
        setOpenListId(null)
        return sp[0]?.groupId || null
      })
      // Nowhere left to be. Same landing as space:deleted, and hasFinishedFirstRun
      // keeps a long-time user off the onboarding door they have already been through.
      if (sp.length === 0) setPhase(hasFinishedFirstRun() ? 'home' : 'onboarding')
    })()
  }), [loadSpaces])

  // Shared into PearList from another app (Android). Asked for once the UI is up,
  // then again whenever the shell says a new share arrived. The sheet waits until
  // there is a space to put it in.
  useEffect(() => {
    const take = (pageLoaded = false) => call('shell:share:take', { pageLoaded }).then((r) => {
      if (r && (String(r.text || '').trim() || (r.images || []).length)) setShared(r)
    }).catch(() => {})
    take(true)
    return on('shell:shared', () => take())
  }, [])
  useEffect(() => {
    if (shared && phase === 'home' && spaces.length && sheet !== 'shareIn') setSheet('shareIn')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared, phase, spaces.length])

  // Notification tap -> open the related space (and list, if any). Requested by
  // the shell (notify:open); applied once we are home and that space has loaded
  // (covers a cold start where the tap arrives before spaces are ready).
  useEffect(() => on('notify:open', (d) => { if (d?.groupId) setNavRequest(d) }), [])
  useEffect(() => {
    if (!navRequest || phase !== 'home') return
    if (!spaces.some((s) => s.groupId === navRequest.groupId)) return
    setActiveSpaceId(navRequest.groupId)
    setOpenListId(navRequest.listId || null)
    // A reminder tap names the ITEM. Opening the list is immediate; finding the row
    // is not, because on a cold start the list arrives before its items do. So the
    // target is parked here and the effect below picks it up when the rows land -
    // waiting on the data rather than on a timer, the same shape as the space check
    // one line above.
    setPendingItem(navRequest.itemId
      ? { groupId: navRequest.groupId, listId: navRequest.listId, itemId: navRequest.itemId }
      : null)
    setNavRequest(null)
  }, [navRequest, phase, spaces])

  // The reminder tap's second half: flash the item once its list has really loaded.
  // Reuses the just-added-item flash (setFlashId), which already scrolls the row
  // into view, expands a collapsed aisle to reach it and clears itself - so there
  // is one highlight mechanism here and not two.
  useEffect(() => {
    if (!pendingItem) return
    // Wait, rather than guess: until the rows on screen are THIS list's rows,
    // "absent" means nothing.
    if (gid !== pendingItem.groupId || itemsListId !== pendingItem.listId) return
    const { itemId } = pendingItem
    setPendingItem(null)
    if (items.some((i) => i.id === itemId)) { setFlashId(itemId); return }
    // Checked off or deleted by someone else between the reminder firing and the
    // tap. The list is already open, which is the useful part; say why there is
    // nothing highlighted rather than leaving it looking like a dud notification.
    setBanner('That reminder is for an item that is no longer on the list')
  }, [pendingItem, items, itemsListId, gid])

  // Two-week donation nudge: check once on reaching home, show only once ever
  // (mark shown as soon as it surfaces). Runs on iOS too now that the App Store
  // release has shipped and the donation UI is no longer platform-gated.
  useEffect(() => {
    if (phase !== 'home') return
    let done = false
    call('donation:status', {}).then((s) => {
      if (!done && s?.due) { setDonateReminder(true); call('donation:dismiss', {}).catch(() => {}) }
    }).catch(() => {})
    return () => { done = true }
  }, [phase])

  // A space we're in was deleted by its owner: forget it and move off it.
  useEffect(() => {
    const off = on('space:deleted', ({ groupId }) => {
      (async () => {
        await call('space:forget', { groupId }).catch(() => {})
        const sp = await loadSpaces()
        setOpenListId(null)
        setActiveSpaceId((cur) => (cur === groupId ? (sp[0]?.groupId || null) : cur))
        if (sp.length === 0) setPhase(hasFinishedFirstRun() ? 'home' : 'onboarding')
        setBanner('That space was deleted by its owner.')
      })()
    })
    return off
  }, [loadSpaces])

  // Invite deep link: the shell forwards the opened URL
  // (https://peerloomllc.com/pearlist/join#<blob> or pear://pearlist/join?...).
  // Nothing happens until the person agrees (JoinQuestion). The shell keeps the link
  // until it is answered, so a WebView reload asks again instead of losing it.
  const [inviteLink, setInviteLink] = useState(null)
  // Brought back from the recent apps, Android hands over the link of the first start
  // once more. That one must not move you out of the space you used last.
  const oldLink = useRef(false)
  useEffect(() => on('deeplink:invite', ({ url, start }) => {
    const key = findInvite(url)
    if (key) {
      const linkTo = inviteSpace(key)
      oldLink.current = !!start && BOOT_PLACE.linkTo === linkTo
      if (start) savePlace({ linkTo })
      setViewPhoto(null); setInviteLink(url); return
    }
    call('shell:inviteDone', {}).catch(() => {})
    notify('Could not join', 'That does not look like an invite link.')
  }), [])
  // A link to a space this phone is already in opens that space, once the spaces are
  // known. One that would not open still asks: joining again tries it once more.
  const known = inviteLink && spaces.find((s) => s.available !== false && s.groupId === inviteSpace(findInvite(inviteLink)))
  useEffect(() => {
    if (!known || phase !== 'home') return
    call('shell:inviteDone', {}).catch(() => {})
    setInviteLink(null)
    if (!oldLink.current && known.groupId !== activeSpaceId) { setActiveSpaceId(known.groupId); setOpenListId(null); setSheet(null); setView(null) }
  }, [known, phase, activeSpaceId])
  const joinQuestion = inviteLink && !known && phase !== 'loading'
    ? <JoinQuestion key={inviteLink} name={inviteName(findInvite(inviteLink))}
        onAnswer={() => call('shell:inviteDone', {}).catch(() => {})} onClose={() => setInviteLink(null)}
        onJoin={() => joinSpace(inviteLink).catch((e) => fail('Could not join', e))} />
    : null

  // Android back button / gesture: tell the shell whether there is an in-app
  // overlay to dismiss, so it consumes the press instead of exiting the app.
  const [backDepth, setBackDepth] = useState(() => _backStack.length)
  useEffect(() => {
    _backListeners.add(setBackDepth)
    return () => { _backListeners.delete(setBackDepth) }
  }, [])
  navRef.current = { viewPhoto, donateReminder, listPicker, sheet, view, openListId }
  useEffect(() => {
    const canBack = !!(backDepth > 0 || viewPhoto || donateReminder || listPicker || sheet || view || openListId)
    call('shell:navState', { canBack }).catch(() => {})
  }, [backDepth, viewPhoto, donateReminder, listPicker, sheet, view, openListId])

  // The shell forwards a hardware back press as a 'back' event when canBack was
  // true; close the top-most layer (registered once, reads latest via navRef).
  const goBack = () => {
    const n = navRef.current
    // The photo viewer sits above everything, including the item sheet it may
    // have been opened from, so it closes first.
    if (n.viewPhoto) setViewPhoto(null)
    else if (popBackStack()) return
    else if (n.donateReminder) setDonateReminder(false)
    else if (n.listPicker) setListPicker(null)
    else if (n.sheet) { setSheet(null); setDeleteTarget(null) }
    else if (n.view) setView(null)
    else if (n.openListId) setOpenListId(null)
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => on('back', goBack), [])

  // Linked, but the page was loaded again while it waited for the tap on the other
  // phone, so nothing here is waiting for linkThisDevice any more.
  const linkWaiting = useRef(false)
  const afterLinkRef = useRef(null)
  afterLinkRef.current = afterLink
  useEffect(() => on('paired', (d) => { if (d?.role === 'secondary' && !linkWaiting.current) afterLinkRef.current().catch(() => {}) }), [])

  // iPhone has no system back gesture for a WebView: a swipe right that starts at
  // the left edge does what Android's back does.
  useEffect(() => {
    if (!isIOS()) return
    let start = null
    const onStart = (e) => {
      const t = e.touches[0]
      start = !pinching(e) && t.clientX <= 24 ? { x: t.clientX, y: t.clientY } : null
    }
    const onEnd = (e) => {
      const t = e.changedTouches[0]
      const dx = start ? t.clientX - start.x : 0
      if (dx > 70 && dx > 2 * Math.abs(t.clientY - start.y)) goBack()
      start = null
    }
    const onCancel = () => { start = null }
    document.addEventListener('touchstart', onStart, { passive: true, capture: true })
    document.addEventListener('touchend', onEnd, { capture: true })
    document.addEventListener('touchcancel', onCancel, { capture: true })
    return () => {
      document.removeEventListener('touchstart', onStart, { capture: true })
      document.removeEventListener('touchend', onEnd, { capture: true })
      document.removeEventListener('touchcancel', onCancel, { capture: true })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-dismiss the transient banner.
  useEffect(() => {
    if (!banner) return
    const t = setTimeout(() => setBanner(null), 4000)
    return () => clearTimeout(t)
  }, [banner])

  // How long Undo is offered. Also cleared when leaving the list. src/photos.js keeps
  // the photo of a deleted item for longer than this (UNDO_KEEP_MS).
  useEffect(() => {
    if (!pendingUndo) return
    const t = setTimeout(() => setPendingUndo(null), 8000)
    return () => clearTimeout(t)
  }, [pendingUndo])
  useEffect(() => { setPendingUndo(null) }, [openListId])

  const openList = lists.find(l => l.id === openListId) || null
  const allLabels = spaceLabels(lists)
  // A picked label that no list carries any more drops out of the filter.
  const pickedLabels = labelFilter.filter((p) => allLabels.some((l) => l.toLowerCase() === p.toLowerCase()))
  const shownLists = lists.filter((l) => hasLabels(l, pickedLabels))
  const isNoteList = openList?.kind === 'note'

  // Grocery aisle categorization, step 1 (keyword pass): when a grocery list is
  // open with items lacking a category, ask the worklet to classify them with the
  // fast offline keyword classifier, then reload so they regroup under aisle
  // headers. No-ops once every item has a category, so it settles after one pass.
  useEffect(() => {
    if (openList?.kind !== 'grocery' || !gid || !openListId) return
    if (!items.some((i) => !i.category)) return
    let cancelled = false
    call('ai:categorizeList', { groupId: gid, listId: openListId })
      .then(() => { if (!cancelled) loadItems(gid, openListId) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [openList?.kind, gid, openListId, items, loadItems])

  // On-device AI status (consent + model download state), from the RN shell.
  // Device-local grocery view prefs (collapsed aisles + custom aisle/item order),
  // per list, persisted to localStorage. Tapping a header toggles collapse;
  // long-press drag reorders (see useAisleDrag).
  // `auto` is the subset of `collapsed` that the auto-collapse rule closed, so
  // unchecking reopens only those and never a group the user shut by hand.
  // `forList` marks which list the loaded prefs are for. Only the auto-collapse
  // effect reads it, to keep from acting on the previous list's state in the render
  // between opening a list and its prefs landing. Never persisted (state only).
  const [aisleView, setAisleViewState] = useState({ collapsed: [], auto: [], aisleOrder: [], itemOrder: [], forList: null })
  useEffect(() => { setAisleViewState({ collapsed: [], auto: [], aisleOrder: [], itemOrder: [], ...(openListId ? loadAisleView(openListId) : {}), forList: openListId }) }, [openListId])
  const patchAisleView = useCallback((patch) => {
    setAisleViewState((prev) => ({ ...prev, ...patch }))
    if (openListId) saveAisleView(openListId, patch)
  }, [openListId])
  const collapsedSet = new Set(aisleView.collapsed || [])
  const [autoCollapse, setAutoCollapseState] = useState(loadAutoCollapse)
  const setAutoCollapse = useCallback((on) => { setAutoCollapseState(!!on); saveAutoCollapse(on) }, [])
  const [clearOnChecked, setClearOnCheckedState] = useState(loadClearOnChecked)
  const setClearOnChecked = useCallback((on) => { setClearOnCheckedState(!!on); saveClearOnChecked(on) }, [])
  const [askQty, setAskQtyState] = useState(loadAskQty)
  const [allDonePrompt, setAllDonePromptState] = useState(loadAllDone)
  const setAllDonePrompt = useCallback((on) => { setAllDonePromptState(!!on); saveAllDone(on) }, [])
  const [sinkChecked, setSinkCheckedState] = useState(loadCheckedLast)
  const setSinkChecked = useCallback((on) => { setSinkCheckedState(!!on); saveCheckedLast(on) }, [])
  const setAskQty = useCallback((on) => { setAskQtyState(!!on); saveAskQty(on) }, [])
  // The group the header "+" aimed the composer at, or null for the ordinary
  // add bar. Device-local and momentary: it survives only until the next add or
  // until the user clears the chip, and never leaves this screen.
  const [addTo, setAddTo] = useState(null)
  useEffect(() => { setAddTo(null) }, [openListId])
  const toggleAisle = useCallback((aisle) => {
    const cur = aisleView.collapsed || []
    // Tapping a header is the user taking over: the group stops counting as
    // auto-collapsed, so the rule leaves it alone until it is finished afresh.
    patchAisleView({
      collapsed: cur.includes(aisle) ? cur.filter((a) => a !== aisle) : [...cur, aisle],
      auto: (aisleView.auto || []).filter((a) => a !== aisle),
    })
  }, [aisleView.collapsed, aisleView.auto, patchAisleView])

  // Header "+": aim the composer at one group. Expands it first if it is
  // collapsed, otherwise the item lands somewhere the user cannot see it.
  const startAddTo = useCallback((aisle) => {
    setAddTo(aisle)
    if ((aisleView.collapsed || []).includes(aisle)) toggleAisle(aisle)
    composer.current?.focus?.()
  }, [aisleView.collapsed, toggleAisle])

  // Grocery lists group by a fixed aisle taxonomy (+ AI); other lists group by
  // user-defined SECTIONS (same category field, no built-ins, no AI) once the
  // user makes one. Both reuse the same grouped view / drag / collapse machinery.
  const isGroceryList = openList?.kind === 'grocery'
  const groupBuiltins = isGroceryList ? aisles.AISLES : []
  const fallbackLabel = isGroceryList ? aisles.FALLBACK : 'Ungrouped'
  const groupNoun = isGroceryList ? 'aisle' : 'section'
  // Sections in use. Never for a note: its rows are lines of text, and a list
  // converted to a note can still carry stale aisle categories that would
  // otherwise light up the (unreachable) collapse-all option.
  const grouped = !isNoteList && (isGroceryList || items.some((i) => i.category))
  // "Group by reminder" replaces the aisle/section grouping on this list, on this
  // phone only (stored with the list's other view prefs).
  const byReminder = !isNoteList && !!aisleView.byReminder

  // Drag: reorder items/groups (device-local) or drop an item into another group
  // to re-file it (recategorize, which syncs via ai:setCategory).
  const listScrollRef = useRef(null)
  // The add box and the item just added both stay on screen above the keyboard.
  // Null where the page itself gets smaller, as on older Android. A margin, because with a
  // position TalkBack loses the places of a panel's buttons.
  const shownArea = useShownArea()
  const fitted = shownArea && openListId !== null ? { height: shownArea.height, margin: `${shownArea.pageTop}px auto 0` } : null
  const listsScrollRef = useRef(null)
  const recategorizeItem = useCallback((itemId, aisle) => {
    if (!gid || !openListId) return
    if (isGroceryList) rememberOverride(items.find((i) => i.id === itemId)?.text, aisle) // learn corrections (grocery classifier only)
    change(async () => {
      await ask('ai:setCategory', { groupId: gid, listId: openListId, itemId, category: aisle, by: 'user' })
      await loadItems(gid, openListId)
    })
  }, [gid, openListId, loadItems, items, isGroceryList])
  const { dragProps, dragOver, lifted, didDrag } = useAisleDrag({
    items, aisleView, scrollRef: listScrollRef, builtins: groupBuiltins, sinkChecked,
    onReorderItems: (order) => patchAisleView({ itemOrder: order }),
    onReorderAisles: (order) => patchAisleView({ aisleOrder: order }),
    onRecategorize: recategorizeItem,
    onTap: (kind, id) => setSheet({ type: 'move', kind, id }),
  })

  // What the move panel is about: its place among the ones it can change places with.
  const cardPeers = (id) => { const g = cardGroups(shownLists, lists, loadCardOrder(gid)); return [g.pinned, g.others].find((ls) => ls.some((l) => l.id === id)) || [] }
  const moving = (() => {
    if (sheet?.type !== 'move') return null
    const { kind, id } = sheet
    const about = (title, ids, place, onStep) => { const at = ids.indexOf(id); return at < 0 ? null : { kind, title, at, count: ids.length, place: place(at), onStep: (by) => onStep(ids, by) } }
    if (kind === 'card') {
      return about(lists.find((l) => l.id === id)?.name, cardPeers(id).map((l) => l.id), (at) => `Row ${Math.floor(at / 2) + 1}, ${at % 2 ? 'right' : 'left'}`, (ids, by) => {
        const all = cardGroups(shownLists, lists, loadCardOrder(gid)).fullOrder.map((l) => l.id)
        saveCardOrder(gid, moveStep(all, ids, id, by))
        setSheet({ ...sheet }) // the saved order is not state, so draw again
      })
    }
    const sections = groupSections(items, { ...aisleView, sinkChecked, builtins: groupBuiltins })
    const nameOf = (a) => a === aisles.FALLBACK ? fallbackLabel : a
    if (kind === 'aisle') return about(nameOf(id), sections.map((s) => s.aisle), (at) => `${at + 1} of ${sections.length}`, (ids, by) => patchAisleView({ aisleOrder: moveStep(ids, ids, id, by) }))
    const section = sections.find((s) => s.items.some((it) => it.id === id))
    const item = section?.items.find((it) => it.id === id)
    if (!item) return null
    // Ticked items stay behind the open ones, so each only moves among its own.
    const peers = section.items.filter((it) => !sinkChecked || !it.checked === !item.checked).map((it) => it.id)
    return about(item.text, peers, (at) => `${nameOf(section.aisle)}, ${at + 1} of ${peers.length}`, (ids, by) => patchAisleView({ itemOrder: moveStep(sections.flatMap((s) => s.items.map((it) => it.id)), ids, id, by) }))
  })()
  // Someone else deleted it meanwhile.
  useEffect(() => { if (sheet?.type === 'move' && !moving) setSheet(null) }, [sheet, !moving])
  // Keep what moves in sight above the panel.
  useEffect(() => {
    if (!moving || moving.kind === 'card') return
    const at = moving.kind === 'item' ? 'data-item-id' : 'data-aisle-header'
    listScrollRef.current?.querySelector(`[${at}="${CSS.escape(sheet.id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [moving?.place])

  // Just-added item: scroll it into view (it can land mid-list under its aisle,
  // or off-screen on a long list) and briefly flash it. Waits until no sheet is
  // open (groceries pop a quantity sheet on add) and the row has rendered.
  const [flashId, setFlashId] = useState(null)
  useEffect(() => {
    if (!flashId || sheet) return
    // If the new item landed in a collapsed aisle, expand it first (so the row is
    // actually visible), then let the effect re-run to scroll + flash it.
    const it = items.find((i) => i.id === flashId)
    if (it && grouped) {
      const aisle = aisles.bucketOf(it.category)
      if ((aisleView.collapsed || []).includes(aisle)) {
        patchAisleView({ collapsed: (aisleView.collapsed || []).filter((a) => a !== aisle) })
        return
      }
    }
    const el = listScrollRef.current?.querySelector(`[data-item-id="${(window.CSS && CSS.escape) ? CSS.escape(flashId) : flashId}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const t = setTimeout(() => setFlashId(null), 1600)
    return () => clearTimeout(t)
  }, [flashId, sheet, items, aisleView.collapsed, openList?.kind, patchAisleView])

  // Collapse/expand every aisle at once (grouped grocery view).
  const presentAisles = [...new Set(items.map((i) => aisles.bucketOf(i.category)))]
  const allCollapsed = presentAisles.length > 0 && presentAisles.every((a) => collapsedSet.has(a))
  const toggleCollapseAll = useCallback(() => {
    const present = [...new Set(items.map((i) => aisles.bucketOf(i.category)))]
    const collapsed = present.length > 0 && present.every((a) => (aisleView.collapsed || []).includes(a))
    patchAisleView({ collapsed: collapsed ? [] : present, auto: [] }) // a deliberate collapse-all, so nothing is the rule's to reopen
  }, [items, aisleView.collapsed, patchAisleView])

  // Auto-collapse a finished group (GH #90), when the "Tidy finished aisles"
  // setting is on. The decision itself lives in src/autoCollapse.js, which explains
  // why it is transition-based; `doneRef` is the baseline it needs. Reset when the
  // list changes or the setting flips, so switching it on acts on the list as it
  // stands rather than waiting for the next check-off.
  const doneRef = useRef(null)
  useEffect(() => { doneRef.current = null }, [openListId, autoCollapse])
  useEffect(() => {
    if (!autoCollapse || !grouped || !openListId) return
    // Both the prefs and the rows are loaded per list, a render apart from the
    // switch itself. Acting on either while it still holds the previous list's
    // data would write that list's aisles into this list's prefs.
    if (aisleView.forList !== openListId) return
    if (items.length && items[0].listId && items[0].listId !== openListId) return
    const next = nextCollapseState({ items, prevDone: doneRef.current, collapsed: aisleView.collapsed, auto: aisleView.auto })
    doneRef.current = next.done
    if (next.changed) patchAisleView({ collapsed: next.collapsed, auto: next.auto })
  }, [autoCollapse, grouped, openListId, items, aisleView.collapsed, aisleView.auto, aisleView.forList, patchAisleView])

  // There is no AI fallback any more (removed 2026-07-26): an item the keyword
  // pass cannot place simply rests in Other. Measured over 1702 calls, the model
  // placed 37% of those correctly at 4-6.5s each, so Other is both faster and more
  // honest. Correcting an item by hand still teaches this device (rememberOverride).

  async function createSpace (name) {
    const { groupId } = await call('group:create', { name })
    await call('space:init', { groupId, name }).catch(() => {}) // claim ownership before anyone joins
    call('member:publish', { groupId }).catch(() => {}) // owner is writable now
    // Tell this person's OTHER phones. Without it they never hear about a space made
    // after linking, and sending yourself an invite is the only way in - which reads
    // as absurd once the app has said the two phones are you.
    call('device:announceSpaces', {}).catch(() => {})
    await loadSpaces()
    setActiveSpaceId(groupId); setOpenListId(null)
    setPhase('home'); setSheet('invite')
  }
  async function joinSpace (inviteInput) {
    const inviteKey = findInvite(inviteInput)
    if (!inviteKey) throw new Error('That does not look like an invite link.')
    const { groupId } = await call('group:join', { inviteKey })
    await loadSpaces()
    setActiveSpaceId(groupId); setOpenListId(null); setPhase('home'); setSheet(null)
    call('member:publish', { groupId }).catch(() => {}) // retried on each refresh until writable
    call('device:announceSpaces', {}).catch(() => {}) // a space you JOIN follows you too
  }

  // Consume a pairing link: this phone adopts the identity shown on the other one
  // and is seeded with its spaces. Lives here rather than in Settings because
  // ONBOARDING needs it too - a replacement phone has no Settings to reach, which
  // is exactly the gap that made linking undiscoverable (see Onboarding).
  //
  // The spaces arrive through the group plugin's seedGroups, inside the WORKLET.
  // Nothing tells the UI about them, so without the reload the pairing looks like
  // it did nothing until the next launch - measured on hardware 2026-07-28, six
  // spaces joined and none on screen. Same shape as the restored-templates gap.
  // Poll rather than fire once: `device:announceSpaceWriters` returns
  // { why: 'not-writable' } until the other phone's addWriter has replicated back,
  // and that is the normal case immediately after pairing. Bounded, and it stops
  // the moment anything is announced - a phone with nothing to announce simply
  // exhausts the attempts quietly, which costs one no-op IPC call a second.
  function announceSpaceWriters (attempts = 8) {
    let left = attempts
    const tick = async () => {
      if (left-- <= 0) return
      const r = await call('device:announceSpaceWriters', {}).catch(() => null)
      if (r && r.ok) return
      setTimeout(tick, 1500)
    }
    setTimeout(tick, 1500)
  }

  async function linkThisDevice (url) {
    const problem = pairLinkProblem(url)
    if (problem) throw new Error(problem)
    // A PAIRING THAT NEVER FINISHED BLOCKS EVERY LATER ONE, and only until the app
    // is force-quit - which is not a recovery anyone should have to discover.
    // device-link keeps the session in worklet MEMORY and rejects a second consume
    // while it is set (peerloom-device-link src/personal.js:482). A scan that
    // starts a session and never completes therefore wedges this screen.
    //
    // `canStartOver` lets the sheet offer the way out. The wording stays here,
    // because this function is the only thing that knows which failure it was.
    linkWaiting.current = true
    try {
      const r = await call('device:consumePairLink', { url })
      if (r?.cancelled) return false
    } catch (e) {
      if (/another pair session in progress/i.test(e?.message || '')) {
        const err = new Error('A previous pairing attempt is still open on this phone. Start over to cancel it and try this link again.')
        err.canStartOver = true
        throw err
      }
      throw e
    } finally { linkWaiting.current = false }
    await afterLink()
  }

  async function afterLink () {
    // ANNOUNCE OUR PER-SPACE WRITER KEYS. Only matters for a phone that was
    // REMOVED and is coming back: its space writer key was revoked, and seedGroups
    // skips a space it never left, so nothing would ever re-grant it. It would land
    // in the space able to read and silently unable to write.
    //
    // Retried because it needs this device to be a writer on the PERSONAL base
    // first, which happens when the other phone's addWriter replicates back - a
    // moment after the handshake returns, not during it. Best-effort: a phone that
    // was never removed loses nothing if every attempt is a no-op.
    announceSpaceWriters()
    // BACKFILL, and this is the leg that makes it work in BOTH directions. Pairing
    // seeds the joiner with the primary's spaces, but the joiner's own spaces have
    // never been announced - it had no personal base to announce them to until now.
    // Without this, "your spaces follow you" would only ever be true one way.
    call('device:announceSpaces', {}).catch(() => {})
    const sp = await loadSpaces()
    setSheet(null)
    // Navigate ONLY from onboarding, where there is nowhere to be. A phone that
    // just linked has whatever the other one had, so landing in the first space
    // is the proof it worked - dropping the user on "no spaces yet" reads as a
    // failed pairing. From Settings the user is already somewhere they chose to
    // be, and yanking them into a space would be the app losing their place.
    const first = sp && sp[0]
    // `!activeSpaceId` as well as the door: a returning phone with no spaces now sits
    // on the normal interface rather than onboarding, and it is just as true there
    // that the user is nowhere and landing them in the linked space is the proof it
    // worked.
    if (first && (phase === 'onboarding' || !activeSpaceId)) { setActiveSpaceId(first.groupId); setOpenListId(null); setPhase('home') }
    setBanner(first
      ? 'Linked. This phone now shares your spaces.'
      : 'Linked. No spaces on the other phone yet, so there is nothing to show.')
  }
  // Export reads only, so it works on a space this device cannot write to - which
  // is exactly the space someone most needs to get their lists out of.
  // EVERY space on the phone, not the one on screen: "back up my lists" means the
  // phone. Reads only, so a space this device cannot sync is saved too - which is
  // the one somebody most needs a copy of.
  async function exportBackup () {
    try {
      // The worklet cannot read these: Learned Aisles and the hand-made aisle
      // names live in the WebView's localStorage. Collected per space by groupId,
      // because the import mints new ids and only the worklet knows the mapping.
      const customAisles = {}
      for (const sp of spaces) {
        const names = loadCustomAisles(sp.groupId)
        if (names.length) customAisles[sp.groupId] = names
      }
      const { json, filename, counts } = await call('backup:export', { learnedAisles: loadOverrides(), customAisles })
      const saved = await call('shell:saveFile', { filename, content: json })
      if (saved && saved.canceled) return // they backed out of the folder picker
      const parts = [
        `${counts.spaces} space${counts.spaces === 1 ? '' : 's'}`,
        `${counts.lists} list${counts.lists === 1 ? '' : 's'}`,
        `${counts.items} item${counts.items === 1 ? '' : 's'}`,
      ]
      // Only mentioned when there are some, so the common case stays short.
      if (counts.templates) parts.push(`${counts.templates} saved list${counts.templates === 1 ? '' : 's'}`)
      // Where it went matters as much as that it worked: a file nobody can find
      // again is not a backup.
      setBanner('Saved ' + parts.join(', ') + (saved && saved.where ? ` to ${saved.where}` : ''))
      return true
    } catch (e) {
      fail('Could not save a copy', e)
    }
  }
  // Always NEW spaces, never a merge (see backup:import). So the worst case of a
  // wrong file is a space you delete again, not a household list silently doubled.
  async function importBackup () {
    try {
      const picked = await call('shell:pickFile', {})
      if (!picked || picked.canceled) return
      if (!String(picked.content || '').trim()) throw new Error('That file is empty.')
      const { spaces, learnedAisles, counts } = await call('backup:import', { jsonString: picked.content })
      // The localStorage half, which only the UI can write. MERGE for the learned
      // aisles (an entry this device already has is a more recent correction than
      // one from a file), and per space for the aisle names, keyed by the id the
      // space was just given.
      mergeOverrides(learnedAisles)
      for (const sp of (spaces || [])) {
        for (const name of (sp.customAisles || [])) rememberCustomAisle(sp.groupId, name)
      }
      await loadSpaces()
      // Saved lists are loaded once at mount, so without this the restored ones
      // sit in localDb unseen until the next launch - which reads as "my saved
      // lists did not come back". Caught on-device 2026-07-28.
      await loadTemplates()
      // A notice, not a banner, because it asks the user to go and DO something,
      // and a banner they miss is the same as never having said it.
      //
      // Shown on every restore, not only when reminders were lost: we cannot tell
      // whether they had any, precisely because remindAt is dropped at export
      // time, so the file carries no trace of them. Saying it once to someone who
      // had none beats silently losing them for someone who did.
      await askConfirm({
        title: 'Your lists are back',
        message: `${counts.spaces} space${counts.spaces === 1 ? '' : 's'} and ${counts.items} item${counts.items === 1 ? '' : 's'} restored. Reminders are not kept in a saved copy, so any you had set on individual items need setting again, and the daily reminder is worth checking in Settings. Repeating chores kept their schedule.`,
        confirmLabel: 'Got it',
        noCancel: true,
      })
      // Land in the first restored space, so the import is visibly there rather
      // than something the user has to go looking for.
      const first = spaces && spaces[0]
      if (first) { setActiveSpaceId(first.groupId); setOpenListId(null); setPhase('home'); setSheet(null) }
    } catch (e) {
      fail('Could not open that file', e)
    }
  }
  function switchSpace (groupId) {
    setActiveSpaceId(groupId); setOpenListId(null); setSheet(null)
  }
  async function deleteSpace (targetId) {
    const id = targetId || activeSpaceId; if (!id) return
    setSheet(null); setDeleteTarget(null)
    try { await call('space:delete', { groupId: id }) } catch (e) { fail('Could not delete the space', e); return }
    const sp = await loadSpaces()
    // Only move off if we deleted the space we were viewing.
    if (!sp.some((s) => s.groupId === activeSpaceId)) { setOpenListId(null); setActiveSpaceId(sp[0]?.groupId || null) }
    if (sp.length === 0) setPhase(hasFinishedFirstRun() ? 'home' : 'onboarding')
    setBanner('Space deleted.')
  }
  // Owner-only: drop a member from the space (the stale-device case). Reversible
  // with a fresh invite, so the confirm says so. It does NOT revoke a device that
  // still holds the space, and the copy is careful not to imply otherwise.
  async function removeMember (m) {
    const name = m.displayName || 'this member'
    // SAY WHAT REMOVAL DOES *NOW*, on this space, before they tap it. Removing
    // someone only HIDES them until the space is armed, and a space arms itself only
    // once every member advertises support - a peer that does not understand a
    // revocation would keep accepting the removed device and fork the space, so it
    // cannot simply be on from the start. That is defensible. Saying nothing about it
    // is not.
    //
    // Tim, 2026-07-31, having removed a phone from an un-armed space: "it still had
    // read and write permissions (hidden from members list but could still create
    // lists, update lists, etc)." He had every reason to expect otherwise: the confirm
    // said "stops showing as a member" and then said nothing at all about editing.
    // Proven by test/removalCutsOff.test.js, which pins both halves - armed really
    // does cut them off, un-armed really does not.
    const hideOnly = !revoke?.armed
    const ok = await askConfirm({
      title: `Remove ${name}?`,
      // Honest: re-inviting them is NOT enough on its own, because only the owner
      // can clear an eviction. "Add back" on this screen is the way back.
      // IT STOPPED PROMISING A LOCK, because removal is not one and measurement
      // proved it. test/removalStaysRemoved.test.js: on an ARMED space, over a live
      // connection, the owner's own phone applies a FRESH admission for the writer it
      // just revoked, and the removed peer is writing again within seconds. Nobody
      // asked for that - it is the pair channel doing its job, which is to let in any
      // phone that says it cannot write. A thrown-out phone and a phone the owner just
      // added back make the identical request, and nothing on the wire tells them
      // apart.
      //
      // DECIDED, not a defect to hide (Tim, 2026-07-31): "I don't care about 'if they
      // lose their phone and need to revoke access' because they can just delete a
      // space and create a new one." So removal means "get them out of my list and
      // stop them touching things", not "lock them out", and the copy has to say the
      // weaker true thing rather than the stronger false one. See DECISIONS.md.
      //
      // The old sentence - "can no longer change anything here" - read as a security
      // guarantee. It is the exact shape of promise this file has already had to walk
      // back once (the un-armed hide-only case, 2026-07-31 that morning), and it would
      // have been walked back again the first time someone checked.
      message: hideOnly
        ? `${name} stops showing as a member, but can still change things here until everyone updates to the latest version. Their lists stay and you can add them back.`
        : `${name} stops showing as a member and stops being able to change things. This is not a lock: a phone they still have could get back in. To put a group beyond someone for good, make a new space without them. Their lists stay and you can add them back.`,
      confirmLabel: 'Remove',
      danger: true,
    })
    if (!ok) return
    let res
    try { res = await call('member:remove', { groupId: gid, pubkey: m.pubkey }) } catch (e) { fail(`Could not remove ${name}`, e); return }
    await loadMembers(gid, selfPubkey)
    // Be honest when we could only HIDE them. Cutting a device off needs its writer
    // binding, which only exists if it has been online since the space armed itself.
    // Without it the removal is hide-only, and saying otherwise would be a lie about
    // what just happened. (The full-strength case is not a lock either - see the
    // confirm above - but "we could not even revoke" is a different, sharper failure
    // and still worth its own sentence.)
    if (revoke?.armed && res && res.why === 'not-owner-device') {
      // A DIFFERENT REASON, so a different sentence. This phone can manage the space
      // because it is the owner's, but cutting a member's device off is still the
      // founding phone's job (see setEvicted). Telling them to wait for updates here
      // would send them to fix something that is not broken.
      notify(`${name} removed`, 'To cut their device off, use the phone that created this space.')
    } else if (revoke?.armed && res && res.revoked === false) {
      // NAMES A MOMENT, NOT A FEATURE, now that the feature has no name. "Since this
      // space was set up" is not right either, because a space can arm later than it
      // was made - the moment everyone finishes updating. "Has not been online
      // recently" is the honest version and is what the user can act on: open the app
      // on that phone, then remove it again.
      notify(`${name} removed`, 'Their device could not be cut off, because it has not been online recently enough. Open the app on that phone, then remove them again.')
    } else if (!revoke?.armed) {
      // The plain "X removed." that used to fire here was true and misleading at the
      // same time. It is the last thing the user sees, so it is where the limit has to
      // be repeated - a confirm dialog is read once and dismissed.
      notify(`${name} removed`, 'They can still change things here until everyone updates.')
    } else {
      setBanner(`${name} removed.`)
    }
  }
  // armRevocation() USED TO LIVE HERE. It asked the user to confirm a condition they
  // had no way to evaluate ("every member has updated"), under a name that described
  // the implementation rather than what they got. The space arms itself now, from
  // space:revocationStatus, the moment the gate passes - see
  // proposals/2026-07-31-arming-should-not-be-a-user-decision.md.
  //
  // `space:armRevocation` is deliberately KEPT on the IPC surface with no UI caller.
  // It is what the automatic path calls, it re-checks the gate itself, and the tests
  // drive it directly.
  async function restoreMember (m) {
    try { await call('member:restore', { groupId: gid, pubkey: m.pubkey }) } catch (e) { fail(`Could not add ${m.displayName || 'them'} back`, e); return }
    await loadMembers(gid, selfPubkey)
    setBanner(`${m.displayName || 'Member'} added back.`)
  }
  async function renameSpace (name) {
    if (!await attempt('Could not rename the space', () => ask('space:rename', { groupId: sheet.space.groupId, name }))) return
    await loadSpaces()
    setSheet('spaces')
  }
  // Anyone can leave a space they are in (the owner deletes it instead). Retires
  // our own roster row, then forgets the space locally.
  async function leaveSpace (space) {
    const ok = await askConfirm({
      title: `Leave ${space?.name || 'this space'}?`,
      message: 'You stop showing as a member and this space is removed from this device. Its lists stay for everyone else. You can rejoin with a new invite.',
      confirmLabel: 'Leave',
      danger: true,
    })
    if (!ok) return
    setSheet(null)
    try { await call('space:leave', { groupId: space.groupId }) } catch (e) { fail('Could not leave the space', e); return }
    const sp = await loadSpaces()
    if (!sp.some((s) => s.groupId === activeSpaceId)) { setOpenListId(null); setActiveSpaceId(sp[0]?.groupId || null) }
    if (sp.length === 0) setPhase(hasFinishedFirstRun() ? 'home' : 'onboarding')
    setBanner('You left the space.')
  }
  async function assignList (listId, assignee) {
    await change(() => ask('list:assign', { groupId: gid, listId, assignee }))
    await loadLists(gid)
  }
  async function addItemText (text) {
    const t = String(text || '').trim(); if (!t || !gid || !openListId) return
    const pin = addTo // the group the header "+" aimed at, if any
    setDraft(''); setSuggestions([]); setAddTo(null)
    // The keyboard stays open for the next item, unless the quantity sheet comes first.
    const grocery = openList?.kind === 'grocery'
    const { text: name, qty } = grocery ? typedQty(t) : { text: t }
    // Groceries: choose quantity FIRST, then actually add on confirm/dismiss. The
    // row is added only after the quantity sheet closes, so it is not inserted
    // underneath the sheet where the just-added flash would be missed. The pin
    // rides along on the sheet, since the add happens on the other side of it.
    if (grocery && askQty) {
      composer.current?.blur?.()
      setSheet({ type: 'qty', text: name, qty: qty || 1, typed: t, aisle: pin })
      return
    }
    await addNow(name, pin, grocery ? qty || 1 : undefined, t)
  }

  // The add itself, shared by the quantity sheet and a straight add. `qty` is set
  // only for groceries, which also pick up a learned aisle for the text. `typed` is what
  // stood in the box, quantity included.
  async function addNow (t, pin, qty, typed) {
    if (!t || !gid || !openListId) return
    let itemId = null
    try {
      ({ itemId } = await ask('item:add', { groupId: gid, listId: openListId, text: t, ...(qty ? { qty } : {}) }))
    } catch (e) {
      // Back into the box, unless something new is being typed there.
      const empty = activeListIdRef.current === openListId && !composer.current?.value.trim()
      if (empty) { setDraft(typed); setAddTo(pin || null) }
      fail(`Could not add "${t.length > 60 ? t.slice(0, 60) + '…' : t}"`, e, empty ? 'It is back in the box.' : '')
      return
    }
    const ov = qty ? overrideFor(t) : null
    if (itemId && (pin || ov)) await fileInto(itemId, t, pin, ov)
    await loadItems(gid, openListId)
    if (itemId) setFlashId(itemId) // scroll to + flash the new row
  }

  // File a just-added item into the group its "+" came from. Deliberately the
  // same signed ai:setCategory path a drag uses, `by: 'user'`, so the pin syncs
  // to every peer and the keyword classifier never re-sorts it afterwards.
  async function fileInto (itemId, text, aisle, override) {
    const cat = addCategory({ aisle, isGrocery: isGroceryList, override })
    if (!cat) return
    if (isGroceryList && aisle) rememberOverride(text, cat) // learn it, exactly as a drag does
    await change(() => ask('ai:setCategory', { groupId: gid, listId: openListId, itemId, category: cat, by: 'user' }))
  }
  const addItem = () => addItemText(draft)

  // Item autocomplete: suggest previously-added items as you type (device-local).
  useEffect(() => {
    const q = draft.trim()
    if (!openListId || !q) { setSuggestions([]); return }
    let live = true
    const t = setTimeout(() => {
      call('item:suggest', { prefix: q, limit: 4 })
        .then((s) => { if (live) setSuggestions((s || []).filter((x) => x.toLowerCase() !== q.toLowerCase()).slice(0, 4)) })
        .catch(() => {})
    }, 120)
    return () => { live = false; clearTimeout(t) }
  }, [draft, openListId])
  async function toggleItem (item) {
    // A chore given to several people: each person ticks their own copy, so the
    // shared row opens the sheet where each person's tick lives.
    if (item.crewRows) { setSheet({ type: 'item', item }); return }
    const nowChecked = !item.checked
    // "Clear when checked" (src/clearOnChecked.js). The rule lives there because it
    // is mostly exceptions; here we only act on it.
    const clearing = shouldClear({ on: clearOnChecked, checked: nowChecked, listKind: openList?.kind, crew: !!crewOf(item) })
    setItems((cur) => clearing ? cur.filter(i => i.id !== item.id) : cur.map(i => i.id === item.id ? { ...i, checked: nowChecked } : i)) // optimistic
    const ticked = await attempt(`Could not ${nowChecked ? 'check off' : 'uncheck'} that item`, () => ask('item:toggle', { groupId: gid, listId: openListId, itemId: item.id, checked: nowChecked }))
    // TOGGLE FIRST, THEN DELETE, rather than deleting outright. The check is what
    // the rest of the space is told about: "Every completion" alerts and the
    // list-creator's completed banner both hang off the toggle op, and skipping it
    // would make a cleared item vanish from other phones with nobody notified.
    //
    // Undo brings it back UNCHECKED: you cleared the wrong item, so what you want back
    // is something still to buy, not something already ticked off.
    if (ticked && clearing) { if (!await deleteItems([item], { uncheck: true })) return } else await loadItems(gid, openListId)
    if (!ticked) return
    // Checking this item just completed the list (every item now checked) ->
    // offer to delete it. `items` is the pre-toggle state, so this fires only on
    // the transition, when the LAST open item is checked. Skipped on chore lists:
    // those are a parent/child setup where a child finishing chores should not be
    // prompted to delete the (typically recurring, parent-owned) list.
    //
    // Still right with "Clear when checked" on, where the last tick leaves the list
    // EMPTY rather than fully checked: either way the shop is done and the offer to
    // put the list away is the same one.
    if (allDonePrompt && nowChecked && openList?.kind !== 'chore' && items.length > 0 && items.every(i => i.id === item.id || i.checked)) setSheet('listComplete')
  }
  // The one way items are deleted: the swipe, the item panel, "Clear when checked" and
  // "Delete checked items" all come here and offer the same Undo. The shared row of a
  // chore given to several people deletes every copy, and Undo brings every copy back.
  async function deleteItems (rows, { uncheck = false } = {}) {
    const listId = openListId
    const hidden = new Set(rows.flatMap((i) => i.crewRows ? i.crewRows.map((r) => r.id) : [i.id]))
    setItems((cur) => cur.filter((i) => !hidden.has(i.id))) // optimistic
    const ids = []
    let count = 0
    const ok = await attempt(rows.length === 1 ? 'Could not delete that item' : 'Could not delete all of them', async () => {
      for (const it of rows) {
        const res = await ask('item:delete', { groupId: gid, listId, itemId: it.id, ...(it.crewRows ? { all: true } : {}) })
        ids.push(...res.itemIds); count++
      }
    })
    if (count && activeListIdRef.current === listId) setPendingUndo({ ids, count, listId, uncheck })
    await loadItems(gid, listId)
    return ok
  }
  async function undoDelete () {
    const p = pendingUndo; if (!p) return
    setPendingUndo(null)
    if (!await attempt('Could not bring that back', () => ask('item:restore', { groupId: gid, listId: p.listId, itemIds: p.ids, uncheck: p.uncheck }))) setPendingUndo(p)
    await loadItems(gid, p.listId)
  }
  // Adding a list is two steps: submit the name (+ or Enter) opens the category
  // prompt; picking a category finalizes creation. The typed name stays in the
  // composer while the sheet is open, so dismissing the sheet cancels without
  // losing it.
  function beginAddList () {
    const name = listDraft.trim(); if (!name || !gid) return
    listComposer.current?.blur?.()   // dismiss the keyboard so the sheet is unobstructed
    setSheet('newListCategory')
  }
  async function createListWithKind (kind) {
    const name = listDraft.trim()
    if (!name || !gid) { setSheet(null); return }
    setSheet(null)
    if (!await attempt('Could not create the list', () => ask('list:create', { groupId: gid, name, kind }))) return // the name stays in the box
    setListDraft('')
    await loadLists(gid)               // new list appears in the overview; do not auto-open
  }
  // Saved list templates. Device-local by design (see
  // proposals/2026-07-23-saved-list-templates.md), so nothing here touches the
  // space and other members never see a template - only the list it produces.
  const [templates, setTemplates] = useState([])
  const loadTemplates = useCallback(async () => {
    try { const r = await call('template:list', {}); setTemplates(Array.isArray(r) ? r : []) } catch {}
  }, [])
  useEffect(() => { loadTemplates() }, [loadTemplates])
  async function saveOpenListAsTemplate () {
    if (!gid || !openListId) return
    try {
      await ask('template:save', { groupId: gid, listId: openListId })
      await loadTemplates()
      setSheet('templates')   // the saved template is now in the list: that IS the confirmation
    } catch (e) {
      setSheet(null)
      if (String(e?.message || e).includes('empty')) notify('Nothing to save yet', 'Add an item first.')
      else fail('Could not save that as a template', e)
    }
  }
  async function useTemplate (t) {
    if (!gid || !t) return
    setSheet(null)
    await attempt('Could not create the list', () => ask('template:apply', { groupId: gid, id: t.id }))
    await loadLists(gid)      // the new list appears in the overview; do not auto-open
  }
  async function deleteTemplate (t) {
    if (!t) return
    const ok = await askConfirm({ title: 'Forget this template?', message: `"${t.name}" is only on this phone, so this does not affect anyone else in the space.`, confirmLabel: 'Forget', danger: true })
    if (!ok) return
    await attempt('Could not forget that template', () => ask('template:delete', { id: t.id }))
    await loadTemplates()
  }
  async function setListKind (listId, kind) {
    if (!gid || !listId) return
    setSheet(null)
    await change(() => ask('list:setKind', { groupId: gid, listId, kind }))
    await loadLists(gid)
  }
  async function setListColor (listId, color) {
    if (!gid || !listId) return
    await change(() => ask('list:setColor', { groupId: gid, listId, color }))
    await loadLists(gid)
  }
  // Puts a share where the sheet said: a new note, the end of a note, or a new item
  // on a list (a link goes in the item's link field). Pictures become note photos or
  // item photos, prepared exactly as a picked file is.
  async function saveShared ({ groupId, target, kind }) {
    const s = shared
    setShared(null); setSheet(null)
    if (!s || !groupId) return
    try {
      const text = String(s.text || '').trim()
      const subject = String(s.subject || '').trim()
      const photos = []
      for (const u of (s.images || []).slice(0, 10)) {
        try { photos.push(await prepareItemPhoto(await (await fetch(u)).blob())) } catch {}
      }
      let listId = target
      if (target === 'new' || kind === 'note') {
        if (target === 'new') {
          const first = text.split('\n').map((l) => l.trim()).find(Boolean) || ''
          const name = (subject || first || 'Shared photo').slice(0, 60)
          listId = (await call('list:create', { groupId, name, kind: 'note' })).listId
        }
        if (text) {
          const rows = sortNoteRows(await call('item:getAll', { groupId, listId }).catch(() => []))
          const baseline = rows.map((r) => ({ id: r.id, text: String(r.text || '') }))
          const before = baseline.map((r) => r.text)
          const gap = before.length && before[before.length - 1].trim() ? [''] : []
          await call('note:save', { groupId, listId, baseline, lines: [...before, ...gap, ...splitLines(text)] })
        }
        for (const p of photos) await call('note:addPhoto', { groupId, listId, ...p }).catch(() => {})
      } else {
        const link = (text.match(/https?:\/\/\S+/) || [])[0] || ''
        const rest = text.replace(link, '').replace(/\s+/g, ' ').trim()
        const label = (subject || rest || (link ? link.replace(/^https?:\/\/(www\.)?/, '').split('/')[0] : '') || 'Photo').slice(0, 200)
        const queue = photos.slice()
        if (text || queue.length) {
          const { itemId } = await call('item:add', { groupId, listId, text: label })
          if (link) await call('item:edit', { groupId, listId, itemId, url: link })
          if (queue.length) await call('item:setPhoto', { groupId, listId, itemId, ...queue.shift() }).catch(() => {})
        }
        for (const p of queue) {
          const { itemId } = await call('item:add', { groupId, listId, text: subject || 'Photo' })
          await call('item:setPhoto', { groupId, listId, itemId, ...p }).catch(() => {})
        }
      }
      call('shell:share:done', {}).catch(() => {})
      try { localStorage.setItem('pearlist:sharelast', JSON.stringify({ groupId, listId: target === 'new' ? 'new' : listId })) } catch {}
      if (groupId === gid) await loadLists(gid)
      setNavRequest({ groupId, listId })
    } catch (e) {
      setShared(s) // the sheet comes back with it
      fail('Could not save what was shared', e)
    }
  }
  async function setListLabels (listId, labels) {
    if (!gid || !listId) return
    await change(() => ask('list:setLabels', { groupId: gid, listId, labels }))
    await loadLists(gid)
  }
  async function toggleListPin (list) {
    if (!gid || !list) return
    haptic('light')
    await change(() => ask('list:setPinned', { groupId: gid, listId: list.id, pinned: !isPinned(list) }))
    await loadLists(gid)
  }
  async function setNotifyMode (listId, mode) {
    if (!gid || !listId) return
    setSheet(null)
    await change(() => ask('list:setNotifyOnComplete', { groupId: gid, listId, mode }))
    await loadLists(gid)
  }
  async function renameList (name) {
    const n = (name || '').trim(); if (!n || !openListId) return
    if (!await attempt('Could not rename that', () => ask('list:rename', { groupId: gid, listId: openListId, name: n }))) return
    await loadLists(gid); setSheet(null)
  }
  async function deleteOpenList () {
    if (!openListId) return
    setSheet(null)
    if (!await attempt(openList?.kind === 'note' ? 'Could not delete that note' : 'Could not delete that list', () => ask('list:delete', { groupId: gid, listId: openListId }))) return
    setOpenListId(null); await loadLists(gid)
  }
  // Deleting from the options sheet asks first. An item delete is forgiving (it
  // leaves an Undo bar), but a list delete is not: it writes a shared tombstone,
  // so it is gone for everyone in the space, no-resurrection means it cannot come
  // back, and there is no undo. A note raises the stakes again, since one holds
  // typed prose rather than a few retypeable checkboxes.
  //
  // Deliberately NOT inside deleteOpenList: ListCompleteSheet ("All done - delete
  // the list?") is already a confirmation, and routing it through here too would
  // ask twice for one decision.
  async function confirmDeleteOpenList () {
    if (!openList) return
    const isNote = openList.kind === 'note'
    const ok = await askConfirm({
      title: `Delete "${openList.name || (isNote ? 'this note' : 'this list')}"?`,
      message: isNote
        ? 'This removes the note for everyone in the space, along with everything written in it. This cannot be undone.'
        : 'This removes the list for everyone in the space, along with its items. This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    await deleteOpenList()
  }
  // Reset a list: uncheck every checked item (the recurring-chore action - re-open
  // the list for a new round). Unchecks are shared item edits, so they replicate to
  // everyone, which is the point for a shared chore list.
  async function resetOpenList () {
    if (!gid || !openListId) return
    // Raw rows: every person's copy of a shared chore reopens, not just the ones
    // where everybody had finished.
    const checked = rawItems.filter((i) => i.checked)
    setSheet(null)
    if (!checked.length) return
    setItems((cur) => cur.map((i) => ({ ...i, checked: false }))) // optimistic
    await attempt('Could not uncheck everything', async () => {
      for (const it of checked) await ask('item:toggle', { groupId: gid, listId: openListId, itemId: it.id, checked: false })
    })
    await loadItems(gid, openListId)
  }
  // Delete every checked item at once (asked for 2026-10-19). Checked items stay
  // on the list by default because a tick tells the household it is done, so this
  // is the "tidy up afterwards" step. It takes several items from everyone at once, so
  // it asks first, and there is Undo afterwards. Not offered on chore lists, which reuse their items each round.
  // `confirmed` skips the ask when the caller was already a confirmation (the
  // "All done" sheet).
  async function deleteCheckedItems ({ confirmed = false } = {}) {
    if (!gid || !openListId) return
    const checked = items.filter((i) => i.checked)
    setSheet(null)
    if (!checked.length) return
    const n = checked.length
    const ok = confirmed || await askConfirm({
      title: `Delete ${n} checked item${n === 1 ? '' : 's'}?`,
      message: `This removes ${n === 1 ? 'it' : 'them'} for everyone in the space.`,
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    await deleteItems(checked)
  }
  async function applyTheme (mode) { setTheme(mode); setThemeMode(mode) }

  // The phone's light or dark setting, for the 'auto' theme. The shell answers
  // once and then sends an event whenever the phone switches.
  useEffect(() => {
    const take = (r) => { const s = r?.scheme === 'light' ? 'light' : r?.scheme === 'dark' ? 'dark' : null; if (s) { setSystemScheme(s); setSystemSchemeState(s) } }
    const off = on('shell:colorScheme', take)
    call('shell:colorScheme:get', {}).then(take).catch(() => {})
    return off
  }, [])

  // Dark status bar icons on the light theme, light ones on the dark (#247).
  useEffect(() => {
    // theme.js has already applied the resolved theme to the page.
    const t = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
    // `override` keeps the iOS keyboard on the app's theme. Match phone sends null.
    call('shell:statusBar:set', { style: t === 'light' ? 'dark' : 'light', override: theme === 'auto' ? null : t }).catch(() => {})
  }, [theme, systemScheme])
  // Bottom-nav tab switch: always leave any open list (the tab bar only shows on
  // top-level screens) and map the tab to the view state.
  const goTab = useCallback((key) => { setOpenListId(null); setView(key === 'settings' ? 'profile' : key === 'about' ? 'about' : null) }, [])

  if (phase === 'backend-down') {
    return <BackendDown reason={backendError} />
  }
  if (phase === 'copied-data') {
    return <CopiedData onStart={async (openCopy) => {
      await call('shell:startOver', {})
      // The page's own storage may have come along: this phone is new all the same.
      try { localStorage.removeItem(TOUR_KEY) } catch {}
      openCopyNext = openCopy
      onStartedOver()
    }} />
  }
  if (phase === 'loading') {
    return <div style={{ minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Spinner size={28} /></div>
  }
  if (phase === 'onboarding') {
    // First run: require a display name (+ optional photo) before create/join.
    if (!profile?.displayName) {
      // The link sheet has to be mounted HERE too, not only on the doors screen
      // below: this branch returns early, so a phone that has not been named yet
      // would otherwise have nowhere for "I already use PearList" to open.
      return (
        <>
          <NameSetup profile={profile} onDone={() => {
            const openCopy = openCopyNext; openCopyNext = false
            if (openCopy) dismissTour()
            call('profile:get', {}).then(setProfile).then(() => openCopy && importBackup()).catch(() => {})
          }}
            onLink={deviceLinkOn ? () => setSheet('link') : null} />
          <LinkDeviceSheet open={sheet === 'link'} onClose={() => setSheet(null)} onLink={linkThisDevice} />
        </>
      )
    }
    // The tour runs over this screen and ends on its create/join step, so those
    // buttons close the tour (it has been seen) and open the same sheets the
    // screen behind it would. Backing out of a sheet lands on that screen, which
    // offers the same two choices, so there is no dead end.
    return (
      <>
        <Onboarding onStart={() => setSheet('start')} onJoin={() => setSheet('join')} onRestore={importBackup}
          onLink={deviceLinkOn ? () => setSheet('link') : null} />
        <GuidedTour open={showTour} onDone={dismissTour}
          onCreate={() => { dismissTour(); setSheet('start') }}
          onJoin={() => { dismissTour(); setSheet('join') }}
          onRestore={() => { dismissTour(); importBackup() }} />
        <StartSheet open={sheet === 'start'} onClose={() => setSheet(null)} onCreate={createSpace} />
        <JoinSheet open={sheet === 'join'} onClose={() => setSheet(null)} onJoin={joinSpace} />
        <LinkDeviceSheet open={sheet === 'link'} onClose={() => setSheet(null)} onLink={linkThisDevice} />
        {joinQuestion}
      </>
    )
  }

  return (
    <div style={{ height: '100dvh', overflow: 'hidden', display: 'flex', flexDirection: 'column', maxWidth: 600, margin: '0 auto', ...fitted }}>
      {banner ? <Banner text={banner} onClose={() => setBanner(null)} /> : null}
      {openListId !== null ? (
        // ===== List detail: the items of the open list + add-item bar =====
        <>
          <DetailHeader title={openList?.name || 'List'} assignee={openList?.assignee} members={members} onBack={() => setOpenListId(null)} onOptions={() => setSheet('listOptions')} />
          {/* Also here, not just on the overview: inside a list is where someone
              meets the dead composer, so the reason has to be on the same screen. */}
          <SyncBanner status={syncStatus} retried={repairRetried} busy={repairing} onAction={repairSpace} />
          <AwayLine text={awayText(syncStatus, members, Date.now())} />
          {isNoteList ? (
            // A note is free text, not a checklist: the whole body is one editor,
            // so there is no item list, no add-item composer and no aisle UI.
            <>
              <NotePhotos groupId={gid} list={openList} onView={setViewPhoto} onChanged={() => loadLists(gid)} />
              <NoteEditor key={openListId} rows={items} onSave={saveNote} />
            </>
          ) : (
          <>
          {/* More room below while the move panel covers the last rows. */}
          <div ref={listScrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: moving ? '50vh' : 80 }}>
            {items.length === 0
              ? <div style={{ textAlign: 'center', color: c.text.muted, fontSize: 15, padding: `${sp.xxxl}px ${sp.xl}px` }}>Nothing here yet. Add the first thing below.</div>
              : (() => {
                const renderRow = (it, handleProps, dragging) => (
                  <SwipeRow key={it.id} onDelete={() => deleteItems([it])} disabled={dragging}>
                    <ItemRow item={it} groupId={gid} members={members} onToggle={toggleItem} onOpen={(item) => setSheet({ type: 'item', item })} onPhoto={(item) => setViewPhoto(item)} dragHandle={handleProps} />
                  </SwipeRow>
                )
                if (byReminder) return <ReminderGroupedItems items={items} renderRow={renderRow} collapsed={collapsedSet} onToggle={toggleAisle} sinkChecked={sinkChecked} flashId={flashId} />
                return grouped
                  ? <AisleGroupedItems items={items} renderRow={renderRow} collapsed={collapsedSet} onToggle={toggleAisle} onAddTo={startAddTo} aisleOrder={aisleView.aisleOrder} itemOrder={aisleView.itemOrder} sinkChecked={sinkChecked} dragProps={dragProps} dragOver={dragOver} lifted={lifted} didDrag={didDrag} flashId={flashId} builtins={groupBuiltins} fallbackLabel={fallbackLabel} />
                  : <FlatItems items={items} renderRow={renderRow} sinkChecked={sinkChecked} collapsed={collapsedSet} onToggle={toggleAisle} flashId={flashId} />
              })()}
          </div>
          {pendingUndo ? <UndoToast count={pendingUndo.count} onUndo={undoDelete} /> : null}
          {/* Stacking scale: section headers 1 < lifted drag rows 50 < composer 60
              < Undo bar 90 < overlays 100+ (sheets/fullscreen 100, tour 105, modal
              110, scanner 120, banner 130, pop-up 300). The composer must beat headers + lifted rows
              but stay under every overlay, so overlays live in the 100+ band. */}
          <div style={{ position: 'sticky', bottom: 0, zIndex: 60, background: c.surface.base }}>
            <ComposerBar inputRef={composer} value={draft} onChange={setDraft} onSubmit={addItem} placeholder={addTo ? `Add to ${addTo === aisles.FALLBACK ? fallbackLabel : addTo}` : 'Add an item'} disabled={!!syncTrouble(syncStatus)}
              into={addTo ? { label: addTo === aisles.FALLBACK ? fallbackLabel : addTo, onClear: () => setAddTo(null) } : null} />
          </div>
          </>
          )}
        </>
      ) : view === 'profile' ? (
        <ProfileView profile={profile} theme={theme} onTheme={applyTheme} autoCollapse={autoCollapse} onAutoCollapse={setAutoCollapse} sinkChecked={sinkChecked} onSinkChecked={setSinkChecked} clearOnChecked={clearOnChecked} onClearOnChecked={setClearOnChecked} allDonePrompt={allDonePrompt} onAllDonePrompt={setAllDonePrompt} askQty={askQty} onAskQty={setAskQty} onReplayTour={replayTour} onSaved={() => call('profile:get', {}).then(setProfile).catch(() => {})}
          spaceCount={spaces.length} onExport={exportBackup} onImport={importBackup} onSpacesChanged={loadSpaces}
          onLinkDevice={linkThisDevice} />
      ) : view === 'about' ? (
        <AboutView onWallet={(detected) => { setLnDetected(detected); setSheet('wallet') }} />
      ) : (
        // ===== Lists overview: all lists in the space + persistent add-list bar =====
        // NO SPACE AT ALL is its own screen now, and it is deliberately still THIS
        // screen: same TopBar, same TabBar, so Settings and About stay one tap away
        // and the app does not vanish out from under someone who just deleted their
        // last space. The full-screen door is reserved for a phone that has never
        // finished first run - see hasFinishedFirstRun.
        //
        // No MembersBar, no invite button and no composer: each of those acts on a
        // space, and offering a control that cannot work is worse than omitting it.
        !activeSpace ? (
          <>
            <TopBar title='PearList' />
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: `${sp.xl}px ${sp.xl}px 80px`, textAlign: 'center' }}>
              <div style={{ color: c.text.primary, fontSize: 17, marginBottom: sp.sm }}>You are not in a space yet</div>
              <p style={{ color: c.text.muted, fontSize: 14, fontWeight: 300, lineHeight: 1.5, margin: `0 0 ${sp.lg}px`, maxWidth: 320 }}>
                A space holds your shared lists. Create one, or join one you have been invited to.
              </p>
              <div style={{ width: '100%', maxWidth: 320 }}>
                <Button onClick={() => setSheet('start')}>Create a space</Button>
                <Button variant='secondary' style={{ marginTop: sp.sm }} onClick={() => setSheet('join')}>Join a space</Button>
              </div>
            </div>
          </>
        ) : (
        <>
          <TopBar
            title={<button onClick={() => { setSheet('spaces'); loadSpaces() }} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: c.text.primary, fontSize: 20, fontWeight: 400, fontFamily: FONT, maxWidth: '100%', verticalAlign: 'top' }}><span style={{ ...TWO_LINES,  }}>{activeSpace?.name || 'Space'}</span><CaretDown size={16} color={c.text.muted} weight='regular' /></button>}
            right={<IconButton label='Invite' onClick={() => setSheet('invite')}><ShareIcon /></IconButton>}
          />
          <MembersBar members={members} onOpen={() => setSheet('members')} />
          <SyncBanner status={syncStatus} retried={repairRetried} busy={repairing} onAction={repairSpace} />
          {!onlyHereSeen && onlyOnThisPhone({ members, lists, seeders })
            ? <OnlyHereNote onSave={async () => { if (await exportBackup()) closeOnlyHere() }} onClose={closeOnlyHere} />
            : null}
          <div ref={listsScrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 80 }}>
            {lists.length === 0
              ? <div style={{ textAlign: 'center', color: c.text.muted, fontSize: 15, padding: `${sp.xxxl}px ${sp.xl}px` }}>
                  {/* "Add one below" is an invitation, and the composer under it is
                      DISABLED whenever SyncBanner is up - a space that cannot be read
                      or written cannot take a new list. Saying it anyway contradicts
                      the banner directly above and reads as the app not knowing its
                      own state. The banner has already said why; this just stops
                      arguing with it. */}
                  {syncTrouble(syncStatus)
                    ? `Nothing to show for ${activeSpace?.name || 'this space'} right now.`
                    : `No lists in ${activeSpace?.name || 'this space'} yet. Add one below.`}
                </div>
              : <>
                  <ListViewSwitch view={listView} onChange={setListView}>
                    <LabelPills labels={allLabels} picked={pickedLabels} onChange={setLabelFilter} />
                  </ListViewSwitch>
                  {!shownLists.length
                    ? <div style={{ padding: `${sp.xl}px ${sp.base}px`, textAlign: 'center', color: c.text.muted, fontSize: 14 }}>No lists have {pickedLabels.length > 1 ? 'all of these labels' : 'this label'}.</div>
                    : listView === 'cards'
                      ? <ListCards lists={shownLists} allLists={lists} previews={previews} groupId={gid} members={members} onOpen={setOpenListId} scrollRef={listsScrollRef} />
                      : <GroupedLists lists={shownLists} members={members} onOpen={setOpenListId} />}
                </>}
          </div>
          {templates.length && !listDraft.trim() ? (
            <button onClick={() => setSheet('templates')} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%', padding: 0, background: 'none', border: 'none', cursor: 'pointer', color: c.primary, fontSize: 14, fontWeight: 300 }}>
              Start from a saved list
            </button>
          ) : null}
          <ComposerBar inputRef={listComposer} value={listDraft} onChange={setListDraft} onSubmit={beginAddList} placeholder='Add a list' disabled={!!syncTrouble(syncStatus)} overBar />
        </>
        )
      )}
      {openListId === null ? <TabBar active={view === 'profile' ? 'settings' : view === 'about' ? 'about' : 'lists'} onChange={goTab} /> : null}

      <InviteSheet open={sheet === 'invite'} onClose={() => setSheet(null)} inviteKey={activeSpace?.inviteKey} spaceName={activeSpace?.name} />
      <SpaceSwitcherSheet open={sheet === 'spaces'} onClose={() => setSheet(null)} spaces={spaces} activeId={activeSpaceId}
        onPick={switchSpace} onCreate={() => setSheet('start')} onJoin={() => setSheet('join')}
        onRename={(space) => setSheet({ type: 'renameSpace', space })}
        onDelete={(s) => { setDeleteTarget(s); setSheet('deleteSpace') }} onLeave={leaveSpace} />
      <RenameSheet open={sheet?.type === 'renameSpace'} title='Rename space' current={sheet?.space?.name} onClose={() => setSheet(null)} onSave={renameSpace}
        note='Everyone in the space sees the new name. Phones that have not updated PearList keep the old one until they do.' />
      <StartSheet open={sheet === 'start'} onClose={() => setSheet(null)} onCreate={createSpace} />
      <JoinSheet open={sheet === 'join'} onClose={() => setSheet(null)} onJoin={joinSpace} />
      <MoveSheet move={moving} onClose={() => setSheet(null)} />
      <ListOptionsSheet open={sheet === 'listOptions'} list={openList} members={members} selfPubkey={selfPubkey} canReset={items.some((i) => i.checked)} checkedCount={items.filter((i) => i.checked).length} onClose={() => setSheet(null)}
        grouped={!byReminder && grouped && presentAisles.length > 1} allCollapsed={allCollapsed} groupNoun={groupNoun}
        onToggleCollapseAll={() => { toggleCollapseAll(); setSheet(null) }}
        byReminder={byReminder} onToggleByReminder={() => { patchAisleView({ byReminder: !byReminder }); setSheet(null) }}
        onRename={() => setSheet('renameList')}
        onPin={() => { toggleListPin(openList); setSheet(null) }}
        onMove={listView === 'cards' && cardPeers(openListId).length > 1 ? () => setSheet({ type: 'move', kind: 'card', id: openListId }) : null}
        onColor={(color) => setListColor(openListId, color)}
        onLabels={() => setSheet('labels')}
        onCategory={() => setSheet('category')}
        onNotify={() => setSheet('notifyMode')}
        onAssign={() => { setSheet(null); setListPicker({ listId: openListId, current: openList?.assignee || null }) }}
        onReset={resetOpenList}
        onDeleteChecked={() => deleteCheckedItems()}
        onSaveTemplate={saveOpenListAsTemplate}
        onDelete={confirmDeleteOpenList} />
      <ShareInSheet open={sheet === 'shareIn'} shared={shared} spaces={spaces} activeId={activeSpaceId}
        onClose={() => { setShared(null); setSheet(null); call('shell:share:done', {}).catch(() => {}) }} onSave={saveShared} />
      <TemplatesSheet open={sheet === 'templates'} templates={templates} onClose={() => setSheet(null)} onUse={useTemplate} onDelete={deleteTemplate} />
      <LabelsSheet open={sheet === 'labels'} list={openList} allLabels={allLabels} onClose={() => setSheet('listOptions')} onSave={(labels) => setListLabels(openListId, labels)} />
      <RenameSheet open={sheet === 'renameList'} title='Rename' current={openList?.name} onClose={() => setSheet(null)} onSave={renameList} />
      <CategorySheet open={sheet === 'category'} current={openList?.kind} onClose={() => setSheet(null)} onSave={(kind) => setListKind(openListId, kind)} />
      <NotifySheet open={sheet === 'notifyMode'} current={effectiveNotifyMode(openList)} onClose={() => setSheet(null)} onSave={(mode) => setNotifyMode(openListId, mode)} />
      <ListCompleteSheet open={sheet === 'listComplete'} listName={openList?.name} onClose={() => setSheet(null)} onDeleteChecked={() => deleteCheckedItems({ confirmed: true })} onDelete={deleteOpenList} onKeep={() => setSheet(null)} onStopShowing={() => { setAllDonePrompt(false); setSheet(null) }} />
      <CategorySheet open={sheet === 'newListCategory'} title={`Category for "${listDraft.trim()}"`} current='list' onClose={() => setSheet(null)} onSave={createListWithKind} />
      <MembersSheet open={sheet === 'members'} onClose={() => setSheet(null)} members={members} selfPubkey={selfPubkey} spaceName={activeSpace?.name} isOwner={!!activeSpace?.owner} onRemove={removeMember} removed={removedMembers} onRestore={restoreMember} revoke={revoke}
        crews={crews.crews} canEditCrews={crews.canEdit}
        onSaveCrew={async (g) => await change(() => ask('crew:save', { groupId: gid, crewId: g.id, name: g.name, members: g.members })) && (await loadMembers(gid, selfPubkey), true)}
        onDeleteCrew={async (g) => await change(() => ask('crew:delete', { groupId: gid, crewId: g.id })) && (await loadMembers(gid, selfPubkey), true)} />
      <DeleteSpacePopUp open={sheet === 'deleteSpace'} onClose={() => { setSheet(null); setDeleteTarget(null) }} spaceName={deleteTarget?.name} onConfirm={() => deleteSpace(deleteTarget?.groupId)} />
      <LightningWalletModal open={sheet === 'wallet'} detected={lnDetected} onClose={() => setSheet(null)} />
      {/* Not over anything else that is open: it waits. */}
      {clockNote ? <PopUp title={clockNote.title} text={clockNote.text} onClose={() => setClockNote(null)} closeLabel='OK' /> : null}
      {newNotes && phase === 'home' && !showTour && !sheet && !view && !openListId && !viewPhoto && !listPicker && <WhatsNewModal sections={newNotes} onClose={() => setNewNotes(null)} />}
      <DonationReminderModal open={donateReminder && !newNotes} onDismiss={() => setDonateReminder(false)} onDonate={() => { setDonateReminder(false); goTab('about') }} />
      <GuidedTour open={showTour} onDone={dismissTour} />
      {joinQuestion}
      {/* The live row, not the snapshot taken on tap, so a photo a housemate
          replaces while it is open changes here too. */}
      {viewPhoto ? <PhotoViewer groupId={gid} item={items.find((i) => i.id === viewPhoto.id) || viewPhoto} onClose={() => setViewPhoto(null)} /> : null}
      <ItemSheet
        open={!!sheet && sheet.type === 'item'} item={sheet?.item} groupId={gid} onViewPhoto={(item) => setViewPhoto(item)}
        onPhotoChanged={() => loadItems(gid, openListId)} kind={openList?.kind} noun={groupNoun} builtins={groupBuiltins} members={members} selfPubkey={selfPubkey} onClose={() => setSheet(null)}
        mates={sheet?.type === 'item' && crewOf(sheet.item) ? rawItems.filter((r) => !r.deleted && crewOf(r) === crewOf(sheet.item)) : []}
        crews={crews.crews}
        onToggleCopy={async (row) => { await change(() => ask('item:toggle', { groupId: gid, listId: openListId, itemId: row.id, checked: !row.checked })); await loadItems(gid, openListId) }}
        customAisles={isGroceryList
          ? [...new Set([...items.map((i) => i.category).filter((cat) => cat && !aisles.AISLES.includes(cat)), ...loadCustomAisles(gid)])]
          : [...new Set(items.map((i) => i.category).filter(Boolean))]}
        onSave={async (patch) => {
          const at = { groupId: gid, listId: openListId, itemId: sheet.item.id }
          let reminderSet = true
          const saved = await change(async () => {
            await ask('item:edit', { ...at, text: patch.text, qty: patch.qty, note: patch.note, url: patch.url })
            // Repeat first: item:setReminder accepts a past time only on an item that
            // already repeats, so turning both on in one save needs this order.
            if (patch.repeatChanged) await ask('item:setRepeat', { ...at, repeat: patch.repeat || null, every: patch.every, days: patch.days })
            // Only write when it actually changed: item:setReminder rejects a past
            // time, and re-sending an untouched old reminder would fail the save for
            // no reason. A rejected reminder does not stop the rest of the save.
            const prevRemind = typeof sheet.item.remindAt === 'number' ? sheet.item.remindAt : null
            if ((patch.remindAt ?? null) !== prevRemind) {
              reminderSet = await attempt('Could not set that reminder', () => ask('item:setReminder', { ...at, remindAt: patch.remindAt ?? null }))
            }
            if (patch.catTouched) {
              const cat = patch.category || ''
              await ask('ai:setCategory', { ...at, category: cat, by: 'user' })
              if (cat && isGroceryList) { if (!aisles.AISLES.includes(cat)) rememberCustomAisle(gid, cat); rememberOverride(patch.text || sheet.item.text, cat) }
            }
            // Run item:assignMany LAST so newly created crew copies inherit the
            // updated repeat, reminder and category, and tombstoning the old row
            // cannot break those calls with 'item not found'.
            if (patch.assigneesChanged) await ask('item:assignMany', { ...at, assignees: patch.assignees })
          })
          await loadItems(gid, openListId)
          if (saved && reminderSet) setSheet(null) // else the panel stays, with what was typed
        }}
        onDelete={() => { setSheet(null); deleteItems([sheet.item]) }}
      />
      <QtySheet open={!!sheet && sheet.type === 'qty'} start={sheet?.qty}
        onCommit={async (qty) => {
          const { text, aisle, typed } = sheet
          setSheet(null)
          composer.current?.focus() // for the next item, within the tap, or an iPhone keeps the keyboard shut
          await addNow(text, aisle, qty, typed)
        }}
      />
      <AssigneePickerSheet open={!!listPicker} onClose={() => setListPicker(null)} members={members} selfPubkey={selfPubkey} current={listPicker?.current}
        onPick={(pk) => { if (listPicker) assignList(listPicker.listId, pk) }} />
    </div>
  )
}

// --- sheets ---------------------------------------------------------------

function StartSheet ({ open, onClose, onCreate }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(''); setBusy(false) } }, [open])
  const create = async () => {
    if (busy) return
    setBusy(true)
    await attempt('Could not create the space', () => onCreate(name.trim() || 'My space'))
    setBusy(false)
  }
  return (
    <BottomSheet open={open} onClose={onClose} title='Name your space'>
      <div style={{ display: 'flex', flexDirection: 'column', gap: sp.md }}>
        <Field value={name} onChange={setName} placeholder='e.g. Family, Party Crew, Roommates' autoFocus onEnter={create} />
        <Button disabled={busy} style={{ opacity: busy ? 0.5 : 1 }} onClick={create}>{busy ? 'Creating…' : 'Create space'}</Button>
      </div>
    </BottomSheet>
  )
}

// Switch between spaces (each a separate private group), or make/join another.
// Owner gets Delete (tears the space down for everyone); everyone else gets
// Leave (retires their roster row + forgets it here). Same slot, since they are
// the two ways out and exactly one applies to you.
function SpaceSwitcherSheet ({ open, onClose, spaces, activeId, onPick, onCreate, onJoin, onRename, onDelete, onLeave }) {
  return (
    <BottomSheet open={open} onClose={onClose} title='Spaces'>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginBottom: sp.base }}>
        {spaces.map((s) => {
          const active = s.groupId === activeId
          return (
            <div key={s.groupId} style={{ display: 'flex', alignItems: 'center', background: active ? c.surface.elevated : 'none', borderRadius: r.md }}>
              <button onClick={() => onPick(s.groupId)} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: sp.sm, padding: `${sp.md}px ${sp.sm}px`, background: 'none', border: 'none', borderRadius: r.md, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: active ? 400 : 300, textAlign: 'left' }}>
                <span style={{ ...TWO_LINES, flex: 1 }}>{s.name}</span>
                {active ? <Check size={18} color={c.primary} weight='bold' /> : null}
              </button>
              {s.owner && s.available !== false ? (
                <button onClick={() => onRename(s)} aria-label={`Rename ${s.name}`} style={{ width: 44, height: 44, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><PencilSimple size={17} weight='regular' /></button>
              ) : null}
              {s.owner ? (
                <button onClick={() => onDelete(s)} aria-label={`Delete ${s.name}`} style={{ width: 44, height: 44, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><TrashIcon size={17} /></button>
              ) : (
                <button onClick={() => onLeave(s)} aria-label={`Leave ${s.name}`} style={{ width: 44, height: 44, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><SignOut size={17} weight='regular' /></button>
              )}
            </div>
          )
        })}
      </div>
      <Button variant='secondary' onClick={onCreate}>Create a space</Button>
      <Button variant='secondary' style={{ marginTop: sp.sm }} onClick={onJoin}>Join a space</Button>
    </BottomSheet>
  )
}

// The linked-device roster. `device:setNickname` and `device:remove` had been
// implemented since slice 2 with NO way to reach them - which is how the rename
// method came to pass its arguments in the wrong order and nobody noticed
// (see listMethods.js). Reaching them is most of what this component is for.
//
// THE TWO ACTIONS ARE NOT SYMMETRIC, and the UI reflects that rather than hiding
// it behind a uniform row:
//
//   RENAME works on THIS phone only. deviceMeta is a self-attested row - the
//   merge rule drops a put whose author is not the device it describes - so
//   "rename my partner's phone" is not a thing that can work. Offering it would
//   be a control that silently does nothing.
//
//   REMOVE works on OTHER phones only. The engine refuses to delete its own row
//   (decideDeviceMetaDel returns self:true), so a Remove on this phone would be
//   the same silent no-op in the other direction.
//
// So: the row for this phone is editable, the rows for other phones are
// removable, and neither offers the control that would not work.
// One phone on the roster, inline in Settings rather than behind a Manage sheet.
//
// EDIT IS ONLY EVER ON YOUR OWN ROW, and that is a wire constraint, not a layout
// choice. deviceMeta is SELF-ATTESTED: decideDeviceMetaPut refuses any row whose
// writerKey is not the Autobase-attested author, and device-link's setDeviceNickname
// only ever writes `personalBase.local`. There is no API to rename another phone and
// there cannot be one without changing that rule. A pencil on a housemate's row would
// be a button that silently does nothing, so other rows get remove only.
function DeviceRow ({ device, isSelf, onRename, onRemove }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const label = deviceLabel(device)

  const start = () => { setName(deviceLabel(device, '')); setEditing(true) }
  const cancel = () => { setEditing(false); setName('') }
  const save = async () => {
    const v = name.trim()
    if (!v || v === deviceLabel(device, '')) return cancel()
    setBusy(true)
    try { await onRename(v) } catch (e) { fail('Could not rename this phone', e) }
    setBusy(false); setEditing(false)
  }

  if (editing) {
    return (
      <div style={{ display: 'flex', gap: sp.sm, alignItems: 'center', padding: `${sp.sm}px 0` }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Field value={name} onChange={setName} placeholder='Name this phone' />
        </div>
        <button onClick={save} disabled={busy || !name.trim()} aria-label='Save name'
          style={{ width: 40, height: 40, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: c.primary, opacity: busy || !name.trim() ? 0.4 : 1 }}>
          <Check size={20} weight='bold' />
        </button>
        <button onClick={cancel} disabled={busy} aria-label='Cancel rename'
          style={{ width: 40, height: 40, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted }}>
          <X size={18} weight='bold' />
        </button>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: sp.xs, padding: `${sp.xs}px 0` }}>
      <span style={{ flex: 1, minWidth: 0, color: c.text.primary, fontSize: 15, fontWeight: 300 }}>
        {label}{isSelf ? <span style={{ color: c.text.muted, fontSize: 13 }}> (this phone)</span> : null}
      </span>
      {isSelf ? (
        <button onClick={start} aria-label={`Rename ${label}`}
          style={{ width: 40, height: 40, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted }}>
          <PencilSimple size={18} weight='regular' />
        </button>
      ) : (
        <button onClick={() => onRemove(device)} aria-label={`Remove ${label}`}
          style={{ width: 40, height: 40, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted }}>
          <Trash size={18} weight='regular' />
        </button>
      )}
    </div>
  )
}
function JoinSheet ({ open, onClose, onJoin }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  useEffect(() => { if (open) { setCode(''); setBusy(false); setScanning(false) } }, [open])
  const join = async (value) => {
    const v = (value ?? code).trim(); if (!v) return
    setBusy(true)
    try { await onJoin(v) } catch (e) { setBusy(false); fail('Could not join', e) }
  }
  return (
    <>
      <BottomSheet open={open} onClose={onClose} title='Join a space'>
        <div style={{ display: 'flex', flexDirection: 'column', gap: sp.md }}>
          <Field value={code} onChange={setCode} placeholder='Paste the invite link or message' autoFocus />
          <Button disabled={busy || !code.trim()} style={{ opacity: busy || !code.trim() ? 0.5 : 1 }} onClick={() => join()}>{busy ? 'Joining…' : 'Join'}</Button>
          <Button variant='secondary' onClick={() => setScanning(true)}>Scan QR code</Button>
        </div>
      </BottomSheet>
      <ScannerView open={scanning} onClose={() => setScanning(false)} onDecode={(txt) => { setScanning(false); join(txt) }} />
    </>
  )
}

// Asked before a tapped invite does anything: nothing is joined, sent or saved until
// Join. Scanning or pasting in JoinSheet does not ask, the person started it there.
// The name comes from whoever made the link, so the text never says who that is.
function JoinQuestion ({ name, onAnswer, onJoin, onClose }) {
  const [busy, setBusy] = useState(false)
  const cancel = () => { if (busy) return; onAnswer(); onClose() }
  const join = async () => { setBusy(true); onAnswer(); await onJoin(); onClose() }
  const card = useRef(null)
  useBackLayer(true, cancel, card)
  const title = name ? `Join "${name}"?` : 'Join this space?'
  return (
    <div onClick={cancel} style={{ position: 'fixed', inset: 0, zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.6)', padding: sp.lg }}>
      <div ref={card} tabIndex={-1} role='alertdialog' aria-modal='true' aria-label={title} onClick={(e) => e.stopPropagation()} style={{ outline: 'none', background: c.surface.elevated, borderRadius: r.lg, padding: sp.lg, maxWidth: 400, width: '100%', border: `1px solid ${c.divider}`, textAlign: 'center' }}>
        <div style={{ color: c.text.primary, fontSize: 18, fontWeight: 400, marginBottom: sp.sm, overflowWrap: 'anywhere' }}>{title}</div>
        <div style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.5 }}>The people in it will see your name and photo. Only join if you know who sent this link.</div>
        <div style={{ display: 'flex', gap: sp.sm, marginTop: sp.lg }}>
          <Button variant='secondary' disabled={busy} style={{ flex: 1, opacity: busy ? 0.5 : 1 }} onClick={cancel}>Cancel</Button>
          <Button disabled={busy} style={{ flex: 1, opacity: busy ? 0.5 : 1 }} onClick={join}>{busy ? 'Joining…' : 'Join'}</Button>
        </div>
      </div>
    </div>
  )
}

function InviteSheet ({ open, onClose, inviteKey, spaceName }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (open) setCopied(false) }, [open])
  const link = inviteUrl(inviteKey)
  const copy = async () => {
    let ok = false
    try { const r = await call('shell:clipboard', { text: link }); ok = r?.ok !== false } catch {}
    if (!ok) { try { await navigator.clipboard.writeText(link); ok = true } catch {} }
    if (ok) setCopied(true)
  }
  const share = () => { try { call('shell:share', { title: 'PearList invite', text: `Join ${spaceName || 'my space'} on PearList:\n\n` + link }) } catch {} }
  return (
    <BottomSheet open={open} onClose={onClose} title={`Invite to ${spaceName || 'this space'}`}>
      <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, textAlign: 'center', margin: `0 0 ${sp.base}px` }}>Anyone with this link can join {spaceName || 'this space'} and edit its lists. They will not see your other spaces. Show the QR to scan, or copy or send the link.</p>
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: sp.base }}>
        {link ? <QrImage text={link} size={200} /> : null}
      </div>
      <div style={{ display: 'flex', gap: sp.sm }}>
        <Button variant='secondary' onClick={copy}>{copied ? 'Copied' : 'Copy link'}</Button>
        <Button onClick={share}>Share</Button>
      </div>
    </BottomSheet>
  )
}

// The pair link, shown on the phone you ALREADY use. Deliberately not styled like
// InviteSheet even though the mechanics rhyme: a space invite is safe to forward
// to a housemate, and this is the opposite - whoever holds it becomes you. The
// warning is the first thing in the sheet, and there is no Share button, because
// "send this to someone" is exactly the wrong instinct here.
function PairLinkSheet ({ open, url, onClose }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (open) setCopied(false) }, [open])
  const copy = async () => {
    let ok = false
    try { const r = await call('shell:clipboard', { text: url }); ok = r?.ok !== false } catch {}
    if (!ok) { try { await navigator.clipboard.writeText(url); ok = true } catch {} }
    if (ok) setCopied(true)
  }
  return (
    <BottomSheet open={open} onClose={onClose} title='Pair a device'>
      <p style={{ color: c.warn, fontSize: 14, fontWeight: 400, textAlign: 'center', margin: `0 0 ${sp.sm}px` }}>
        Only for a phone you own.
      </p>
      <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, textAlign: 'center', margin: `0 0 ${sp.base}px` }}>
        Scan it on your other phone, or copy it across. This phone then asks before it links, and both show the same number. The other phone becomes you, in every space you are in. The link works for 15 minutes.
      </p>
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: sp.base }}>
        {url ? <QrImage text={url} size={200} /> : null}
      </div>
      <Button variant='secondary' onClick={copy}>{copied ? 'Copied' : 'Copy link'}</Button>
    </BottomSheet>
  )
}

// The RECEIVING half of pairing, on the phone being added. Replaces a raw
// window.prompt() that rendered as a system dialog titled "JavaScript" asking the
// user to paste a link which hands over their identity - which is what a phishing
// screen looks like. Found by driving the flow on hardware, 2026-07-29.
//
// Shaped like JoinSheet (paste field, then scan) because the mechanics are the
// same and a second pattern for "put a link in" would be gratuitous. Worded like
// PairLinkSheet, because the stakes are not the same: joining a space gets you
// into ONE space that someone chose to share, and this makes this phone BECOME
// you, everywhere. The warning is the first thing in the sheet for that reason.
//
// Scan is offered before paste in the copy but rendered after the field, matching
// JoinSheet's order so the two screens do not feel arbitrarily different.
function LinkDeviceSheet ({ open, onClose, onLink }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState(null)
  // A pairing that never finished blocks every later one until the app is
  // force-quit. `stuck` turns that dead end into a button. `tried` is the value to
  // retry with - NOT `url`, because a scanned link never lands in the field.
  const [stuck, setStuck] = useState(false)
  const [tried, setTried] = useState('')
  useEffect(() => { if (open) { setUrl(''); setBusy(false); setScanning(false); setError(null); setStuck(false); setTried('') } }, [open])

  const link = async (value) => {
    const v = (value ?? url).trim(); if (!v) return
    setBusy(true); setError(null); setStuck(false); setTried(v)
    // Errors render INSIDE the sheet, not through alert(). An Android WebView
    // titles alert() "JavaScript" exactly as it does prompt(), so routing the
    // failure through it would reintroduce the thing this screen exists to fix -
    // caught on hardware 2026-07-29 after the prompt was already gone.
    // Inline is also simply better here: the message names what to do next, and
    // it belongs next to the field the user has to correct.
    //
    // onLink owns the wording: it is the only thing that knows whether this was
    // the wrong kind of link, an expired one, or a pairing that never completed.
    // false: cancelled on the "Almost done" pop-up (LinkConfirm).
    try { if (await onLink(v) === false) setBusy(false) } catch (e) {
      setBusy(false)
      setError(terminated(e.message || String(e)))
      setStuck(!!e?.canStartOver)
    }
  }

  // Cancel the half-open session and retry the same link. The expiry timer does
  // clear it eventually, but "wait about fifteen minutes" is not a recovery, and
  // "force-quit the app" is not one a user should have to guess at.
  const startOver = async () => {
    setBusy(true); setError(null); setStuck(false)
    await call('device:cancelPairing', {}).catch(() => {})
    await link(tried)
  }

  return (
    <>
      <BottomSheet open={open} onClose={onClose} title='Link this phone'>
        <p style={{ color: c.warn, fontSize: 14, fontWeight: 400, textAlign: 'center', margin: `0 0 ${sp.sm}px` }}>
          Only use a link from your own phone.
        </p>
        <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, textAlign: 'center', margin: `0 0 ${sp.base}px` }}>
          This phone will become you - it gets your spaces and can edit them. Open Settings on the phone you already use, tap Pair, and scan or paste what it shows.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: sp.md }}>
          <Field value={url} onChange={(v) => { setUrl(v); if (error) setError(null) }} placeholder='Paste the pairing link' autoFocus />
          {error ? <span role='alert' style={{ color: c.warn, fontSize: 13, fontWeight: 300, lineHeight: 1.45 }}>{error}</span> : null}
          {stuck
            ? <Button disabled={busy} style={{ opacity: busy ? 0.5 : 1 }} onClick={startOver}>{busy ? 'Linking…' : 'Start over'}</Button>
            : <Button disabled={busy || !url.trim()} style={{ opacity: busy || !url.trim() ? 0.5 : 1 }} onClick={() => link()}>{busy ? 'Linking…' : 'Link this phone'}</Button>}
          <Button variant='secondary' onClick={() => setScanning(true)}>Scan QR code</Button>
        </div>
      </BottomSheet>
      <ScannerView open={scanning} onClose={() => setScanning(false)} onDecode={(txt) => { setScanning(false); link(txt) }} what='pairing' />
    </>
  )
}

// Card backgrounds, one per name in listStyle.js. Tokens in theme.js, each with a
// light and a dark shade so text stays readable in both themes.
const CARD_BG = Object.fromEntries(LIST_COLORS.map((k) => [k, k === 'default' ? c.surface.card : `var(--card-${k})`]))

// The grays do not stand out enough on the colored cards, so one shade takes their place there.
const CARD_TEXT = { '--color-text-secondary': 'var(--card-text)', '--color-text-muted': 'var(--card-text)' }

// The colour row in a list's options sheet. Shared with the space.
function ColorSwatches ({ value, onChange }) {
  return (
    <div role='radiogroup' aria-label='Colour' style={{ borderTop: `1px solid ${c.divider}`, padding: `${sp.xs}px 0` }}>
      {/* 8 of 44 px next to each other, also on a phone 360 px wide. */}
      <div style={{ display: 'flex', justifyContent: 'space-between', margin: '0 max(-20px, min(-6px, 50% - 176px))' }}>
      {LIST_COLORS.map((k) => (
        <button key={k} role='radio' aria-checked={value === k} aria-label={k === 'default' ? 'No colour' : k} onClick={() => onChange?.(k)}
          style={{ padding: 0, cursor: 'pointer', background: 'none', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.text.primary }}>
          <span style={{ width: 32, height: 32, borderRadius: '50%', background: CARD_BG[k], border: value === k ? `2px solid ${c.primary}` : `1px solid ${c.edge}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{value === k ? <Check size={14} weight='bold' /> : null}</span>
        </button>
      ))}
      </div>
    </div>
  )
}

// A choice that is on or off. The tap area is taller than the pill.
function Choice ({ on, onClick, children }) {
  return (
    <button aria-pressed={on} onClick={onClick} style={{ flexShrink: 0, maxWidth: 180, padding: 0, border: 'none', background: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, maxWidth: '100%', padding: '4px 12px', borderRadius: 999, fontSize: 13, background: on ? c.primary : 'none', color: on ? c.text.onPrimary : c.text.secondary, border: `1px solid ${on ? c.primary : c.edge}` }}>
        {on ? <Check size={13} weight='bold' style={{ flexShrink: 0 }} /> : null}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{children}</span>
      </span>
    </button>
  )
}

// The labels used in this space as pills above the lists. Tapping one shows only
// the lists that carry it; with several picked, lists that carry all of them.
function LabelPills ({ labels, picked, onChange }) {
  if (!labels.length) return null
  const on = new Set(picked.map((s) => s.toLowerCase()))
  return (
    <div style={{ display: 'flex', gap: 6, overflowX: 'auto', scrollbarWidth: 'none' }}>
      {labels.map((l) => {
        const active = on.has(l.toLowerCase())
        return (
          <Choice key={l} on={active} onClick={() => onChange(active ? picked.filter((p) => p.toLowerCase() !== l.toLowerCase()) : [...picked, l])}>{l}</Choice>
        )
      })}
    </div>
  )
}

// Where a share from another app goes: a space (when there is more than one), then
// a new note or an existing note or list. The last choice is picked to start with.
function lastShareTarget () {
  try { return JSON.parse(localStorage.getItem('pearlist:sharelast') || 'null') } catch { return null }
}
function ShareInSheet ({ open, shared, spaces, activeId, onClose, onSave }) {
  const [groupId, setGroupId] = useState(null)
  const [lists, setLists] = useState([])
  const [target, setTarget] = useState('new')
  useEffect(() => {
    if (!open) return
    const last = lastShareTarget()
    setGroupId(last && spaces.some((s) => s.groupId === last.groupId) ? last.groupId : (activeId || spaces[0]?.groupId || null))
  }, [open])
  useEffect(() => {
    if (!open || !groupId) return
    let live = true
    call('list:getAll', { groupId }).catch(() => []).then((ls) => {
      if (!live) return
      const rank = (l) => CATEGORIES.findIndex((cat) => cat.key === categoryOf(l.kind).key)
      const sorted = (ls || []).filter((l) => !l.deleted).sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)))
      setLists(sorted)
      const last = lastShareTarget()
      setTarget(last && last.groupId === groupId && sorted.some((l) => l.id === last.listId) ? last.listId : 'new')
    })
    return () => { live = false }
  }, [open, groupId])
  if (!shared) return null
  const text = String(shared.text || '').trim()
  const images = shared.images || []
  const row = (id, label, Icon, color) => (
    <button key={id} onClick={() => setTarget(id)} aria-pressed={target === id}
      style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 300, textAlign: 'left' }}>
      <Icon size={18} color={color} weight='regular' />
      <span style={{ ...TWO_LINES, flex: 1 }}>{label}</span>
      {target === id ? <Check size={18} color={c.primary} weight='bold' /> : null}
    </button>
  )
  const picked = lists.find((l) => l.id === target)
  return (
    <BottomSheet open={open} onClose={onClose} title='Save to PearList'>
      {images.length ? (
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', marginBottom: sp.sm }}>
          {images.map((u, i) => <img key={i} src={u} alt='' style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: r.sm, flexShrink: 0 }} />)}
        </div>
      ) : null}
      {text ? <div style={{ color: c.text.secondary, fontSize: 14, lineHeight: 1.4, marginBottom: sp.sm, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>{text}</div> : null}
      {spaces.length > 1 ? (
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', padding: `${sp.xs}px 0 ${sp.sm}px` }}>
          {spaces.map((s) => {
            const on = s.groupId === groupId
            return <Choice key={s.groupId} on={on} onClick={() => setGroupId(s.groupId)}>{s.name}</Choice>
          })}
        </div>
      ) : null}
      <div style={{ maxHeight: '38vh', overflowY: 'auto', marginBottom: sp.md }}>
        {row('new', 'New note', Plus, c.primary)}
        {lists.map((l) => { const cat = categoryOf(l.kind); return row(l.id, l.name || 'List', cat.Icon, cat.color) })}
      </div>
      <Button onClick={() => onSave({ groupId, target, kind: picked ? picked.kind : 'note' })}>Save</Button>
    </BottomSheet>
  )
}

// Pick a list's labels from the ones used in this space, or type a new one.
// Every tap saves at once, so there is no Save button.
function LabelsSheet ({ open, list, allLabels, onClose, onSave }) {
  const [draft, setDraft] = useState('')
  useEffect(() => { if (open) setDraft('') }, [open])
  if (!list) return null
  const mine = normalizeLabels(list.labels)
  const has = (l) => mine.some((m) => m.toLowerCase() === l.toLowerCase())
  const full = mine.length >= LABELS_MAX
  const choices = [...allLabels]
  for (const m of mine) if (!choices.some((x) => x.toLowerCase() === m.toLowerCase())) choices.push(m)
  const toggle = (l) => onSave(has(l) ? mine.filter((m) => m.toLowerCase() !== l.toLowerCase()) : [...mine, l])
  const add = () => {
    const t = draft.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX_LEN)
    if (!t || full) return
    setDraft('')
    if (!has(t)) onSave([...mine, t])
  }
  return (
    <BottomSheet open={open} onClose={onClose} title='Labels'>
      <div style={{ display: 'flex', flexDirection: 'column', gap: sp.md }}>
        {choices.length ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {choices.map((l) => {
              const on = has(l)
              return (
                <button key={l} aria-pressed={on} disabled={!on && full} onClick={() => toggle(l)}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, maxWidth: '100%', padding: '6px 12px', borderRadius: 999, cursor: 'pointer', fontSize: 14, fontFamily: FONT, background: on ? c.primary : 'none', color: on ? c.text.onPrimary : c.text.secondary, border: `1px solid ${on ? c.primary : c.edge}`, opacity: !on && full ? 0.4 : 1 }}>
                  {on ? <Check size={14} weight='bold' /> : null}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l}</span>
                </button>
              )
            })}
          </div>
        ) : <p style={{ margin: 0, color: c.text.muted, fontSize: 14, textAlign: 'center' }}>Labels sort lists and notes. Everyone in the space sees them.</p>}
        {full
          ? <p style={{ margin: 0, color: c.text.muted, fontSize: 13, textAlign: 'center' }}>A list can have up to {LABELS_MAX} labels.</p>
          : <>
              <Field value={draft} onChange={(v) => setDraft(v.slice(0, LABEL_MAX_LEN))} placeholder='New label' onEnter={add} />
              <Button onClick={add}>Add label</Button>
            </>}
      </div>
    </BottomSheet>
  )
}

// Cards or rows, remembered on this phone.
function ListViewSwitch ({ view, onChange, children }) {
  const btn = (v, label, Icon) => (
    <button onClick={() => onChange(v)} aria-label={label} aria-pressed={view === v}
      style={{ padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', border: 'none', background: 'none', cursor: 'pointer', color: view === v ? c.text.primary : c.text.muted }}>
      <span style={{ width: 36, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: r.sm, background: view === v ? c.surface.elevated : 'none' }}><Icon size={18} weight={view === v ? 'fill' : 'regular'} /></span>
    </button>
  )
  return (
    <div style={{ display: 'flex', alignItems: 'center', padding: `0 ${sp.md}px ${sp.xs}px ${sp.base}px` }}>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
      {btn('cards', 'Show as cards', SquaresFour)}
      {btn('rows', 'Show as rows', Rows)}
    </div>
  )
}

function cardGroups (lists, allLists, saved) {
  const rank = (l) => CATEGORIES.findIndex((cat) => cat.key === categoryOf(l.kind).key)
  // The order covers every list, so dragging while a label filter hides some
  // does not move the hidden ones.
  const fullOrder = orderCards(allLists.slice().sort((a, b) => rank(a) - rank(b)), saved)
  const shown = new Set(lists.map((l) => l.id))
  const ordered = fullOrder.filter((l) => shown.has(l.id))
  return { fullOrder, pinned: ordered.filter(isPinned), others: ordered.filter((l) => !isPinned(l)) }
}

// The Lists page as cards in two columns, pinned ones first in their own group.
// Cards fill left to right, then down. Press and hold a card to drag it; the
// order is kept per space on this phone (src/cardOrder.js) and a card only moves
// within its own group.
function ListCards ({ lists, allLists = lists, previews, groupId, members, onOpen, scrollRef }) {
  const [saved, setSaved] = useState(() => loadCardOrder(groupId))
  useEffect(() => { setSaved(loadCardOrder(groupId)) }, [groupId])
  const { fullOrder, pinned, others } = cardGroups(lists, allLists, saved)
  const drag = useCardDrag({ scrollRef, onDrop: (id, targetId) => {
    const next = moveCard(fullOrder.map((l) => l.id), id, targetId)
    setSaved(next); saveCardOrder(groupId, next)
  } })
  const card = (l, group) => (
    <ListCard key={l.id} list={l} group={group} preview={previews?.[l.id]} groupId={groupId} members={members}
      lifted={drag.lifted === l.id} target={drag.target === l.id}
      onOpen={() => { if (drag.didDrag()) return; onOpen(l.id) }} dragProps={drag.props(l.id, group)} />
  )
  const grid = (ls, group) => (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: sp.sm, padding: `0 ${sp.sm}px` }}>
      {[0, 1].map((col) => (
        <div key={col} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: sp.sm }}>
          {ls.filter((_, i) => i % 2 === col).map((l) => card(l, group))}
        </div>
      ))}
    </div>
  )
  const label = (text) => <div style={{ padding: `${sp.md}px ${sp.base}px ${sp.xs}px`, color: c.text.secondary, fontSize: 12, fontWeight: 500, textTransform: 'uppercase', letterSpacing: 0.6 }}>{text}</div>
  return (
    <>
      {pinned.length ? <>{label('Pinned')}{grid(pinned, 'pinned')}</> : null}
      {pinned.length && others.length ? label('Others') : null}
      {others.length ? grid(others, 'others') : null}
    </>
  )
}

// Press-and-hold drag for the cards. No preventDefault while holding, so a swipe
// that starts on a card still scrolls the page: moving more than CARD_HOLD_TOL
// before the hold ends lets the gesture go. Once lifted, the card follows the
// finger, the card under it is the drop target and the page scrolls near the
// edges. Same shape as useAisleDrag, without the slot animation.
const CARD_HOLD_MS = 380
const CARD_HOLD_TOL = 10
function useCardDrag ({ scrollRef, onDrop }) {
  const [lifted, setLifted] = useState(null)
  const [target, setTarget] = useState(null)
  const S = useRef({})
  const justDragged = useRef(false)
  const live = useRef({})
  live.current = { onDrop }

  const cleanup = () => {
    const s = S.current
    window.removeEventListener('touchmove', s.onTouchMove, { passive: false })
    window.removeEventListener('touchend', s.onEnd)
    window.removeEventListener('touchcancel', s.onEnd)
    window.removeEventListener('pointermove', s.onPointerMove)
    window.removeEventListener('pointerup', s.onEnd)
    clearTimeout(s.timer)
    if (s.raf) cancelAnimationFrame(s.raf)
    if (s.el) { s.el.style.transform = ''; s.el.style.pointerEvents = ''; s.el.style.transition = '' }
    S.current = {}
    setLifted(null); setTarget(null)
  }
  const scrollDelta = (s) => (scrollRef?.current ? scrollRef.current.scrollTop - s.scroll0 : 0)
  const position = () => {
    const s = S.current
    if (!s.active) return
    s.el.style.transform = `translate(${s.x - s.startX}px, ${s.y - s.startY + scrollDelta(s)}px) scale(1.04)`
    const over = document.elementFromPoint(s.x, s.y)?.closest('[data-card-id]')
    const id = over && over.getAttribute('data-card-group') === s.group ? over.getAttribute('data-card-id') : null
    s.target = id && id !== s.id ? id : null
    setTarget((t) => (t === s.target ? t : s.target))
  }
  const autoscroll = () => {
    const s = S.current
    const el = scrollRef?.current
    if (s.active && el) {
      const rc = el.getBoundingClientRect()
      const d = s.y < rc.top + 70 ? -10 : s.y > rc.bottom - 90 ? 10 : 0
      if (d) { el.scrollTop += d; position() }
    }
    if (s.active) s.raf = requestAnimationFrame(autoscroll)
  }
  const activate = () => {
    const s = S.current
    if (!s.id) return
    s.active = true
    try { haptic('medium') } catch {}
    s.scroll0 = scrollRef?.current ? scrollRef.current.scrollTop : 0
    s.el.style.pointerEvents = 'none'
    s.el.style.transition = 'transform 80ms ease'
    setLifted(s.id)
    position()
    s.raf = requestAnimationFrame(autoscroll)
  }
  const onMove = (x, y, preventDefault) => {
    const s = S.current
    if (!s.id) return
    s.x = x; s.y = y
    if (!s.active) { if (Math.hypot(x - s.startX, y - s.startY) > CARD_HOLD_TOL) cleanup(); return }
    preventDefault && preventDefault()
    position()
  }
  const begin = (id, group, el, x, y, source) => {
    cleanup()
    const s = S.current = { id, group, el, startX: x, startY: y, x, y, active: false }
    s.onEnd = () => {
      if (s.active) {
        if (s.target) live.current.onDrop(s.id, s.target)
        justDragged.current = true; setTimeout(() => { justDragged.current = false }, 350)
      }
      cleanup()
    }
    if (source === 'touch') {
      s.onTouchMove = (ev) => { const t = ev.touches[0]; if (pinching(ev)) cleanup(); else if (t) onMove(t.clientX, t.clientY, () => { try { ev.preventDefault() } catch {} }) }
      window.addEventListener('touchmove', s.onTouchMove, { passive: false })
      window.addEventListener('touchend', s.onEnd)
      window.addEventListener('touchcancel', s.onEnd)
    } else {
      s.onPointerMove = (ev) => onMove(ev.clientX, ev.clientY, null)
      window.addEventListener('pointermove', s.onPointerMove)
      window.addEventListener('pointerup', s.onEnd)
    }
    s.timer = setTimeout(activate, CARD_HOLD_MS)
  }
  useEffect(() => () => cleanup(), [])
  const props = (id, group) => ({
    onTouchStart: (e) => { const t = e.touches[0]; if (pinching(e)) cleanup(); else if (t) begin(id, group, e.currentTarget, t.clientX, t.clientY, 'touch') },
    onPointerDown: (e) => { if (e.pointerType === 'touch') return; if (e.button != null && e.button !== 0) return; begin(id, group, e.currentTarget, e.clientX, e.clientY, 'mouse') },
  })
  return { props, lifted, target, didDrag: () => justDragged.current }
}

// One card: a note's photos, the name, then a note's first lines or a list's open
// items with a tick circle each.
const CARD_LINES = 6
const CARD_PHOTOS = 3

// One photo across the top of a card, or a row of up to three small ones with
// "+N" on the last when a note has more.
function CardPhotos ({ groupId, photos }) {
  if (!photos.length) return null
  if (photos.length === 1) return <CardPhoto groupId={groupId} item={photos[0]} style={{ width: '100%', maxHeight: 160 }} />
  const shown = photos.slice(0, CARD_PHOTOS)
  const extra = photos.length - shown.length
  return (
    <div style={{ display: 'flex', gap: 2 }}>
      {shown.map((p, i) => (
        <div key={p.id} style={{ flex: 1, minWidth: 0, aspectRatio: '1', position: 'relative', background: c.border }}>
          <CardPhoto groupId={groupId} item={p} style={{ width: '100%', height: '100%' }} />
          {extra > 0 && i === shown.length - 1 ? (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.45)', color: '#fff', fontSize: 15, fontWeight: 500 }}>+{extra}</div>
          ) : null}
        </div>
      ))}
    </div>
  )
}

function CardPhoto ({ groupId, item, style }) {
  const src = useItemPhoto(groupId, item, 'thumb')
  return src ? <img src={src} alt='' style={{ display: 'block', objectFit: 'cover', pointerEvents: 'none', ...style }} /> : null
}

function ListCard ({ list, group, preview, groupId, members, lifted, target, onOpen, dragProps }) {
  const cat = categoryOf(list.kind)
  const Icon = cat.Icon
  const isNote = list.kind === 'note'
  const lines = (preview?.lines || []).filter((x) => isNote ? x.text.trim() : !x.checked).slice(0, CARD_LINES)
  const open = preview?.open ?? 0
  const total = preview?.total ?? 0
  const more = isNote ? 0 : open - lines.length
  const done = total - open
  const color = normalizeColor(list.color)
  const labels = normalizeLabels(list.labels)
  return (
    <button data-card-id={list.id} data-card-group={group} onClick={onOpen} {...dragProps}
      onContextMenu={(e) => e.preventDefault()}
      style={{ ...(color === 'default' ? null : CARD_TEXT), display: 'block', width: '100%', padding: 0, textAlign: 'left', cursor: 'pointer', borderRadius: r.lg, overflow: 'hidden', background: CARD_BG[color], border: target ? `2px solid ${c.primary}` : `1px solid ${color === 'default' ? c.border : 'transparent'}`, color: c.text.primary, fontFamily: FONT, WebkitTouchCallout: 'none', userSelect: 'none', position: 'relative', zIndex: lifted ? 50 : 'auto', boxShadow: lifted ? '0 12px 28px rgba(0,0,0,0.45)' : 'none' }}>
      <CardPhotos groupId={groupId} photos={isNote ? (preview?.photos || []) : []} />
      <div style={{ padding: `${sp.md}px ${sp.md}px ${sp.sm}px` }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 500, lineHeight: 1.3, overflowWrap: 'anywhere' }}>{list.name}</span>
          {isPinned(list) ? <PushPin size={14} weight='fill' color={c.text.secondary} style={{ flexShrink: 0, marginTop: 2 }} /> : null}
        </div>
        {lines.length ? (
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {lines.map((x, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 300, lineHeight: 1.35, color: c.text.secondary }}>
                {isNote ? null : <span style={{ width: 11, height: 11, flexShrink: 0, borderRadius: '50%', border: `1.5px solid ${c.text.muted}` }} />}
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.text}</span>
              </div>
            ))}
          </div>
        ) : null}
        {more > 0 ? <div style={{ marginTop: 4, fontSize: 12, color: c.text.muted }}>+ {more} more</div> : null}
        {labels.length ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: sp.sm }}>
            {labels.map((x) => <span key={x} style={{ maxWidth: '100%', padding: '1px 8px', borderRadius: 999, border: `1px solid ${c.border}`, fontSize: 12, color: c.text.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x}</span>)}
          </div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: sp.sm }}>
          <Icon size={14} color={cat.color} weight='regular' />
          <span style={{ flex: 1, fontSize: 12, color: c.text.muted }}>{isNote ? '' : done ? `${done} checked` : (total ? '' : 'Empty')}</span>
          <AssigneeAvatar pubkey={list.assignee} members={members} />
        </div>
      </div>
    </button>
  )
}

// A list row on the space overview. Tapping opens the list's detail.
function ListRow ({ list, members, onOpen }) {
  const cat = categoryOf(list.kind)
  const Icon = cat.Icon
  return (
    <button onClick={onOpen} style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.base}px`, background: 'none', border: 'none', borderBottom: `1px solid ${c.divider}`, cursor: 'pointer', textAlign: 'left' }}>
      <Icon size={20} color={cat.color} weight='regular' />
      <span style={{ ...TWO_LINES, flex: 1, color: c.text.primary, fontSize: 17, fontWeight: 400 }}>{list.name}</span>
      <AssigneeAvatar pubkey={list.assignee} members={members} size={24} />
      <CaretRight size={18} color={c.text.muted} weight='regular' />
    </button>
  )
}

// The Lists overview, grouped into category sections (Shopping, Chores, ...)
// in CATEGORIES order. Section headers only show once more than one category is
// in use, so a space that never categorizes still reads as one flat list.
function GroupedLists ({ lists, members, onOpen }) {
  const groups = CATEGORIES
    .map((cat) => ({ cat, items: lists.filter((l) => categoryOf(l.kind).key === cat.key) }))
    .filter((g) => g.items.length > 0)
  const showHeaders = groups.length > 1
  return (
    <>
      {groups.map(({ cat, items }) => (
        <div key={cat.key}>
          {showHeaders ? <SectionHeader cat={cat} count={items.length} /> : null}
          {items.map((l) => <ListRow key={l.id} list={l} members={members} onOpen={() => onOpen(l.id)} />)}
        </div>
      ))}
    </>
  )
}

function SectionHeader ({ cat, count }) {
  const Icon = cat.Icon
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: sp.sm, padding: `${sp.md}px ${sp.base}px ${sp.xs}px` }}>
      <Icon size={15} color={cat.color} weight='regular' />
      <span style={{ flex: 1, color: c.text.secondary, fontSize: 12, fontWeight: 500, textTransform: 'uppercase', letterSpacing: 0.6 }}>{cat.section}</span>
      <span style={{ color: c.text.muted, fontSize: 12 }}>{count}</span>
    </div>
  )
}

// A note list's body: one plain textarea over the note's line rows.
//
// The rows are the source of truth and the textarea is a VIEW of them, so the
// two have to be reconciled carefully:
//
//   - While the user has unsaved typing (`dirty`) or a save is in flight, an
//     incoming `rows` prop must NOT re-hydrate the textarea. Otherwise a peer's
//     sync, or the ordinary refresh poll, yanks the cursor mid-sentence.
//   - A save sends the rows as we LOADED them (`baseline`) plus the current
//     lines, and note:save derives the edit from that pair. So a line a peer
//     added while we typed is untouched: it is not in our baseline, so nothing
//     in the plan refers to it. See planNoteSave in noteText.js.
//   - After a save we adopt the freshly stored rows as the new baseline, and
//     only re-render the textarea from them if the user has stopped typing -
//     which is also how a peer's edit finally becomes visible.
//
// Saves are debounced on idle and flushed on blur and on unmount, so leaving the
// note by any route (back, tab, space switch) commits it.
const NOTE_SAVE_DEBOUNCE_MS = 800
// Photos on a note, in a strip above its text (proposals/2026-10-29-keep-style-notes.md).
// They ride the note's list row, so everyone in the space sees them. Like an item
// photo, a change applies at once.
const NOTE_PHOTOS_MAX = 10
const notePhotoRef = (listId, p) => ({ id: p.hash, listId, photo: p, note: true })
function NotePhotoThumb ({ groupId, listId, photo, onClick }) {
  const src = useItemPhoto(groupId, notePhotoRef(listId, photo), 'thumb')
  return (
    <button onClick={onClick} aria-label='Photo options'
      style={{ width: 76, height: 76, flexShrink: 0, padding: 0, border: `1px solid ${c.border}`, borderRadius: r.md, background: c.surface.elevated, overflow: 'hidden', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.text.muted }}>
      {src ? <img src={src} alt='' style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} /> : <ImageIcon size={22} weight='regular' />}
    </button>
  )
}
function NotePhotos ({ groupId, list, onView, onChanged }) {
  const camRef = useRef(null)
  const libRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState(null)
  const [menu, setMenu] = useState(null) // 'add' | a photo
  if (!list) return null
  const photos = (Array.isArray(list.photos) ? list.photos : []).filter((p) => p && p.hash)
  const full = photos.length >= NOTE_PHOTOS_MAX

  async function takePhoto () {
    // Same two steps as ItemPhotoField: the camera permission first, then one more
    // tap if the prompt used up the gesture.
    let res = { camera: true }
    try { res = await call('shell:osScreen', { camera: true }) } catch {}
    if (res && res.camera === false) { cameraBlocked(PICK_INSTEAD); return }
    if (res && res.prompted) { setHint('Camera allowed. Tap Take photo again.'); return }
    setHint(null); setMenu(null)
    camRef.current?.click()
  }
  function choosePhoto () { setHint(null); setMenu(null); openFilePicker(libRef) }
  async function onFile (e) {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      const prepared = await prepareItemPhoto(file)
      const res = await call('note:addPhoto', { groupId, listId: list.id, ...prepared })
      cachePhotoUrl(res.photo.hash, 'full', prepared.photo)
      cachePhotoUrl(res.photo.hash, 'thumb', prepared.thumb)
      onChanged?.()
    } catch (err) { fail('Could not add that photo', err) }
    setBusy(false)
  }
  async function remove (p) {
    setMenu(null)
    const ok = await askConfirm({ title: 'Remove photo?', message: 'Everyone in this space will stop seeing it.', confirmLabel: 'Remove', danger: true })
    if (!ok) return
    setBusy(true)
    try { await call('note:removePhoto', { groupId, listId: list.id, hash: p.hash }); onChanged?.() }
    catch (err) { fail('Could not remove the photo', err) }
    setBusy(false)
  }

  const opt = { display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: '14px 4px', background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, color: c.text.primary, fontSize: 16, fontWeight: 300, fontFamily: FONT, cursor: 'pointer', textAlign: 'left' }
  const addTile = photos.length
    ? <button onClick={() => { if (!busy) { setHint(null); setMenu('add') } }} disabled={busy} aria-label='Add photo'
        style={{ width: 76, height: 76, flexShrink: 0, padding: 0, border: `1px dashed ${c.border}`, borderRadius: r.md, background: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.text.muted }}>
        {busy ? <Spinner size={20} /> : <Camera size={22} weight='regular' />}
      </button>
    : <button onClick={() => { if (!busy) { setHint(null); setMenu('add') } }} disabled={busy}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', border: `1px solid ${c.border}`, borderRadius: 999, background: 'none', cursor: 'pointer', color: c.text.secondary, fontSize: 13, fontFamily: FONT }}>
        {busy ? <Spinner size={14} /> : <Camera size={16} weight='regular' />}Add photo
      </button>
  return (
    <>
      <div style={{ display: 'flex', gap: sp.sm, overflowX: 'auto', padding: `${sp.sm}px ${sp.base}px`, flexShrink: 0 }}>
        {photos.map((p) => <NotePhotoThumb key={p.hash} groupId={groupId} listId={list.id} photo={p} onClick={() => setMenu(p)} />)}
        {full ? null : addTile}
      </div>
      <input ref={camRef} type='file' accept='image/*' capture='environment' style={{ display: 'none' }} onChange={onFile} />
      <input ref={libRef} type='file' accept='image/*' style={{ display: 'none' }} onChange={onFile} />
      <BottomSheet open={!!menu} onClose={() => setMenu(null)} title={menu === 'add' ? 'Add a photo' : 'Photo'}>
        {menu === 'add' ? (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <button onClick={takePhoto} style={{ ...opt, borderTop: 'none' }}><Camera size={20} weight='regular' />Take photo</button>
            {hint ? <span style={{ color: c.text.secondary, fontSize: 13, padding: '0 4px 10px 36px' }}>{hint}</span> : null}
            <button onClick={choosePhoto} style={opt}><ImageIcon size={20} weight='regular' />Choose photo</button>
          </div>
        ) : menu ? (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <button onClick={() => { const p = menu; setMenu(null); onView?.(notePhotoRef(list.id, p)) }} style={{ ...opt, borderTop: 'none' }}><ImageIcon size={20} weight='regular' />View full screen</button>
            <button onClick={() => remove(menu)} style={{ ...opt, color: c.error }}><Trash size={20} weight='regular' />Remove photo</button>
          </div>
        ) : null}
      </BottomSheet>
    </>
  )
}

// The note's text box and its read view must match exactly, so a tap lands on the
// same character in both.
const noteTextStyle = {
  minHeight: 0, width: '100%', boxSizing: 'border-box', margin: 0,
  background: c.surface.base, color: c.text.primary, fontFamily: FONT, fontSize: 16,
  fontWeight: 300, lineHeight: 1.6,
  padding: `${sp.base}px ${sp.base}px calc(var(--pear-safe-bottom) + ${sp.xxl}px)`,
}

// Where in the note's text a tap on the read view landed, as a character offset,
// so editing starts there. The view holds the same text as the box, split into
// text nodes around the links, so counting the characters before the tapped node
// gives the offset. Falls back to the end when the browser cannot say.
function noteOffsetAt (root, x, y, fallback) {
  let node = null, off = 0
  if (document.caretRangeFromPoint) {
    const rg = document.caretRangeFromPoint(x, y)
    if (rg) { node = rg.startContainer; off = rg.startOffset }
  } else if (document.caretPositionFromPoint) {
    const cp = document.caretPositionFromPoint(x, y)
    if (cp) { node = cp.offsetNode; off = cp.offset }
  }
  if (!node || node.nodeType !== 3 || !root.contains(node)) return fallback
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let n = 0
  while (walk.nextNode()) {
    if (walk.currentNode === node) return n + off
    n += walk.currentNode.length
  }
  return fallback
}

function NoteEditor ({ rows, onSave }) {
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  // Links in a text box cannot be tapped, so while the note is not being edited it
  // shows as text with its links live, laid over the box in the same font and
  // spacing. A tap anywhere else focuses the box underneath at the same spot.
  const [editing, setEditing] = useState(false)
  const boxRef = useRef(null)
  const viewRef = useRef(null)
  const textRef = useRef('')
  const baseRef = useRef([])
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const timerRef = useRef(null)
  const aliveRef = useRef(true)
  useEffect(() => () => { aliveRef.current = false }, [])

  const adopt = useCallback((fresh, retext) => {
    baseRef.current = sortNoteRows(fresh || []).map((r) => ({ id: r.id, text: String(r.text || '') }))
    if (!retext) return
    const next = joinLines(baseRef.current.map((b) => b.text))
    textRef.current = next
    setText(next)
  }, [])

  // Hydrate from the store, but only when there is nothing local to lose.
  useEffect(() => {
    if (dirtyRef.current || savingRef.current) return
    adopt(rows, true)
  }, [rows, adopt])

  const flush = useCallback(async () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
    if (!dirtyRef.current) return
    // A save is already in flight. Do NOT just drop this one: the keystrokes that
    // triggered it would then sit unsaved until the next keystroke or a blur. Come
    // back for them instead.
    if (savingRef.current) { timerRef.current = setTimeout(() => flushRef.current(), NOTE_SAVE_DEBOUNCE_MS); return }
    const sent = textRef.current
    savingRef.current = true
    if (aliveRef.current) setSaving(true)
    try {
      const fresh = await onSave(baseRef.current, splitLines(sent))
      // Clear the dirty flag only if nothing was typed while we were saving;
      // otherwise the next debounce picks the remainder up.
      const stillCurrent = textRef.current === sent
      if (stillCurrent) dirtyRef.current = false
      if (aliveRef.current) adopt(fresh, stillCurrent)
      else baseRef.current = []
    } catch {
      // Keep the text and stay dirty, so the next flush retries.
    } finally {
      savingRef.current = false
      if (aliveRef.current) setSaving(false)
    }
  }, [onSave, adopt])

  // Always flush the LATEST closure on unmount, without re-running the effect
  // (and firing a save) every time flush is rebuilt.
  const flushRef = useRef(flush)
  useEffect(() => { flushRef.current = flush })
  useEffect(() => () => { flushRef.current() }, [])

  // Also flush when the app goes to the background. An unmount flush is not
  // enough: the GrapheneOS freeze recovery TERMINATES the WebView's render
  // process on resume (see modules/webview-recovery), and a killed process does
  // not unmount anything - so a debounce still pending when the user backgrounds
  // mid-sentence would die with it. visibilitychange fires while the page is
  // still alive, which is the last safe moment to commit.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushRef.current() }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [])

  // When the keyboard makes the box smaller, the line with the cursor stays in view. A
  // text box does not tell where its cursor is, so a hidden copy of the text up to it does.
  useEffect(() => {
    const box = boxRef.current
    const watch = new ResizeObserver(() => {
      if (document.activeElement !== box) return
      const copy = document.createElement('div')
      copy.style.cssText = `${box.style.cssText};position:absolute;top:0;left:0;right:0;visibility:hidden;white-space:pre-wrap;overflow-wrap:anywhere`
      copy.textContent = box.value.slice(0, box.selectionEnd)
      const cursor = copy.appendChild(document.createElement('span'))
      cursor.textContent = '\u200b'
      box.after(copy)
      const bottom = cursor.offsetTop + cursor.offsetHeight + sp.base
      copy.remove()
      if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight
    })
    watch.observe(box)
    return () => watch.disconnect()
  }, [])

  const onChange = (v) => {
    textRef.current = v
    dirtyRef.current = true
    setText(v)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => flushRef.current(), NOTE_SAVE_DEBOUNCE_MS)
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <textarea
        ref={boxRef}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setEditing(true)}
        onBlur={() => { setEditing(false); flushRef.current() }}
        placeholder='Write anything here. It syncs to everyone in the space.'
        spellCheck
        style={{ ...noteTextStyle, flex: 1, resize: 'none', border: 'none', outline: 'none' }}
      />
      {!editing && text.trim() ? (
        <div
          ref={viewRef}
          data-note-view
          onClick={(e) => {
            const box = boxRef.current, view = viewRef.current
            if (!box || !view) return
            const at = noteOffsetAt(view, e.clientX, e.clientY, text.length)
            const top = view.scrollTop
            // Focus now, inside the tap, or iOS will not raise the keyboard.
            box.focus({ preventScroll: true })
            box.setSelectionRange(at, at)
            box.scrollTop = top
          }}
          style={{ ...noteTextStyle, position: 'absolute', inset: 0, overflowY: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', cursor: 'text' }}
        >
          {splitLinks(text).map((p, i) => p.href
            ? <a key={i} href={p.href} onClick={(e) => { e.preventDefault(); e.stopPropagation(); openUrl(p.href) }} style={{ color: c.accent, textDecoration: 'underline', textUnderlineOffset: 2 }}>{p.text}</a>
            : <span key={i}>{p.text}</span>)}
        </div>
      ) : null}
      {saving ? (
        <span style={{ position: 'absolute', right: sp.base, bottom: `calc(var(--pear-safe-bottom) + ${sp.sm}px)`, color: c.text.muted, fontSize: 12, fontWeight: 300, pointerEvents: 'none' }}>Saving…</span>
      ) : null}
    </div>
  )
}

// Tap-to-add chips of previously-added items, shown above the add-item bar. The
// bottom padding keeps a little buffer above the composer's divider line.
function SuggestionBar ({ items, onPick }) {
  return (
    <div style={{ display: 'flex', gap: sp.sm, overflowX: 'auto', padding: `${sp.sm}px ${sp.base}px ${sp.md}px`, WebkitOverflowScrolling: 'touch' }}>
      {items.map((t) => (
        <button key={t} onClick={() => onPick(t)} style={{ flexShrink: 0, padding: '7px 14px', borderRadius: r.full, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.text.secondary, fontSize: 14, fontWeight: 300, cursor: 'pointer', whiteSpace: 'nowrap' }}>{t}</button>
      ))}
    </div>
  )
}

// Sticky bottom input + add button, reused for the add-list (overview) and
// add-item (list detail) bars.
// `disabled` is the write block for a space this device cannot write to (see
// SyncBanner, which is on screen saying why whenever this is set). Typing a
// shopping list into a space that will never send it is worse than being stopped:
// the entry is lost with no error, which is precisely how the 2026-07-28 report
// read from the user's side.
// `into` is the group a header "+" aimed at: { label, onClear }. It shows as a
// dismissible chip above the input, so the composer says where the next item is
// going and the user can back out without adding anything.
// `overBar`: the bottom bar is right below and already leaves room for the home indicator.
function ComposerBar ({ value, onChange, onSubmit, placeholder, inputRef, disabled, into, overBar }) {
  return (
    <div style={{ position: 'sticky', bottom: 0, padding: `${sp.sm}px ${sp.base}px calc(${overBar ? '0px' : 'var(--pear-safe-bottom)'} + ${sp.sm}px)`, background: c.surface.base }}>
      {into ? (
        <button onClick={into.onClear} aria-label={`Stop adding to ${into.label}`} style={{ display: 'flex', alignItems: 'center', margin: `-${sp.sm}px 0 0`, padding: 0, background: 'none', border: 'none', cursor: 'pointer' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: sp.xs, padding: '3px 8px', background: c.surface.input, color: c.text.secondary, border: `1px solid ${c.edge}`, borderRadius: r.full, fontSize: 12 }}>
            Adding to {into.label}
            <X size={12} weight='bold' />
          </span>
        </button>
      ) : null}
      <div style={{ display: 'flex', gap: sp.sm }}>
        <input ref={inputRef} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !disabled) onSubmit() }} placeholder={placeholder} disabled={!!disabled} style={{ flex: 1, minWidth: 0, padding: '12px 14px', background: c.surface.input, color: disabled ? c.text.muted : c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, outline: 'none' }} />
        {/* Without this the tap takes the focus from the box, and the keyboard closes. */}
        <button onMouseDown={(e) => e.preventDefault()} onClick={onSubmit} disabled={!!disabled} aria-label='Add' style={{ width: 46, flexShrink: 0, borderRadius: r.md, border: 'none', background: disabled ? c.surface.input : c.primary, color: disabled ? c.text.muted : c.text.onPrimary, cursor: disabled ? 'default' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Plus size={22} weight='bold' /></button>
      </div>
    </div>
  )
}

// List-detail header: back to the overview, list name, and a list-options button.
function DetailHeader ({ title, assignee, members, onBack, onOptions }) {
  return (
    <header style={{ display: 'flex', alignItems: 'center', gap: sp.sm, padding: `calc(var(--pear-safe-top) + ${sp.sm}px) ${sp.md}px ${sp.sm}px`, borderBottom: `1px solid ${c.border}`, background: c.surface.base, position: 'sticky', top: 0, zIndex: 5 }}>
      <button onClick={onBack} aria-label='Back to lists' style={{ width: 44, height: 44, padding: 0, background: 'none', border: 'none', color: c.text.secondary, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><CaretLeft size={24} weight='regular' /></button>
      <h1 style={{ ...TWO_LINES, flex: 1, textAlign: 'center', fontSize: 20, fontWeight: 400, margin: 0, color: c.text.primary }}>{title}</h1>
      <span style={{ display: 'flex', alignItems: 'center', gap: sp.xs }}>
        <AssigneeAvatar pubkey={assignee} members={members} />
        <IconButton label='List options' onClick={onOptions}><DotsThree size={22} weight='bold' /></IconButton>
      </span>
    </header>
  )
}

// List options (rename / category / notify / assign / delete), opened from the
// detail header. The completion-notify row shows only on chore lists.
//
// Row copy stays GENERIC ("Rename", "Delete"), because this sheet also opens on
// a note, which is not a list. ListCompleteSheet still says "Delete list" and
// should: it only ever fires when every item on a list is checked, and a note's
// lines are never checked, so a note cannot reach it.
function ListOptionsSheet ({ open, list, members, selfPubkey, canReset, checkedCount = 0, onDeleteChecked, grouped, allCollapsed, groupNoun = 'aisle', onToggleCollapseAll, byReminder, onToggleByReminder, onClose, onRename, onPin, onMove, onColor, onLabels, onCategory, onNotify, onAssign, onReset, onSaveTemplate, onDelete }) {
  if (!list) return null
  const Row = ({ onClick, danger, children }) => (
    <button onClick={onClick} style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: danger ? c.error : c.text.primary, fontSize: 16, fontWeight: 300 }}>{children}</button>
  )
  const cat = categoryOf(list.kind)
  const CatIcon = cat.Icon
  // Chore lists are a parent/child setup: only the creator (owner) may delete
  // one, so a child cannot remove a parent-managed list. Other kinds keep the
  // egalitarian model (anyone may delete). Falls open if createdBy is missing.
  // A PERSON CREATED IT, not a phone. This compared createdBy to THIS device's key,
  // so a parent who made the chore list on their other phone could not delete it from
  // this one - the child rule applied to the parent.
  const canDelete = list.kind !== 'chore' || !list.createdBy ||
    isMine(members, selfPubkey, list.createdBy)
  return (
    <BottomSheet open={open} onClose={onClose} title={list.name}>
      <Row onClick={onRename}><span style={{ flex: 1, textAlign: 'left' }}>Rename</span></Row>
      <Row onClick={onPin}><span style={{ flex: 1, textAlign: 'left' }}>{isPinned(list) ? 'Unpin' : 'Pin to the top'}</span><PushPin size={18} color={c.text.secondary} weight={isPinned(list) ? 'fill' : 'regular'} /></Row>
      {onMove ? <Row onClick={onMove}><span style={{ flex: 1, textAlign: 'left' }}>Move card</span></Row> : null}
      <ColorSwatches value={normalizeColor(list.color)} onChange={onColor} />
      <Row onClick={onLabels}><span style={{ flex: 1, textAlign: 'left' }}>Labels</span><span style={{ color: c.text.secondary, fontSize: 14, maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{normalizeLabels(list.labels).join(', ') || 'None'}</span><Tag size={18} color={c.text.secondary} weight='regular' /></Row>
      <Row onClick={onCategory}><span style={{ flex: 1, textAlign: 'left' }}>Category</span><CatIcon size={18} color={cat.color} weight='regular' /><span style={{ color: c.text.secondary, fontSize: 14 }}>{cat.label}</span></Row>
      <Row onClick={onAssign}><span style={{ flex: 1, textAlign: 'left' }}>Assign to…</span><AssigneeAvatar pubkey={list.assignee} members={members} /></Row>
      {list.kind === 'chore' ? <Row onClick={onNotify}><span style={{ flex: 1, textAlign: 'left' }}>Notify when completed</span><span style={{ color: c.text.secondary, fontSize: 14 }}>{notifyModeOf(effectiveNotifyMode(list)).label}</span></Row> : null}
      {list.kind !== 'note' ? <Row onClick={onToggleByReminder}><span style={{ flex: 1, textAlign: 'left' }}>Group by reminder</span><span style={{ color: c.text.secondary, fontSize: 14 }}>{byReminder ? 'On' : 'Off'}</span></Row> : null}
      {grouped ? <Row onClick={onToggleCollapseAll}><span style={{ flex: 1, textAlign: 'left' }}>{allCollapsed ? `Expand all ${groupNoun}s` : `Collapse all ${groupNoun}s`}</span></Row> : null}
      {canReset ? <Row onClick={onReset}><span style={{ flex: 1, textAlign: 'left' }}>Uncheck all</span></Row> : null}
      {checkedCount > 0 && list.kind !== 'chore' ? <Row onClick={onDeleteChecked} danger><span style={{ flex: 1, textAlign: 'left' }}>Delete checked items</span><span style={{ color: c.text.secondary, fontSize: 14 }}>{checkedCount}</span></Row> : null}
      <Row onClick={onSaveTemplate}><span style={{ flex: 1, textAlign: 'left' }}>Save as template</span><span style={{ color: c.text.muted, fontSize: 13 }}>this phone</span></Row>
      {canDelete ? <Row onClick={onDelete} danger><span style={{ flex: 1, textAlign: 'left' }}>Delete</span></Row> : null}
    </BottomSheet>
  )
}

// Moving an item, a section or a card without dragging. It stays open for the next
// step and says the new place, also to a screen reader.
function MoveSheet ({ move, onClose }) {
  const kept = useRef(null) // still shown while the panel slides away
  if (move) kept.current = move
  const m = kept.current
  if (!m) return null
  // aria-disabled, not disabled: a disabled button would lose the focus at either end.
  const step = (label, by, end) => <Button variant='secondary' aria-disabled={end} onClick={() => { if (!end) m.onStep(by) }} style={{ marginTop: sp.sm, opacity: end ? 0.5 : 1 }}>{label}</Button>
  return (
    <BottomSheet open={!!move} onClose={onClose} title={m.title}>
      <div role='status' style={{ textAlign: 'center', color: c.text.secondary, fontSize: 14, marginBottom: sp.sm }}>{m.place}</div>
      {step(m.kind === 'card' ? 'Move earlier' : 'Move up', -1, m.at === 0)}
      {step(m.kind === 'card' ? 'Move later' : 'Move down', 1, m.at === m.count - 1)}
    </BottomSheet>
  )
}

// Saved lists ("templates"), kept on this phone only. Tapping one creates a NEW
// list in the current space from its items; the trash forgets it here and touches
// nothing anyone else can see. The copy leans on that distinction, because "saved
// on this phone" is exactly the thing a household app makes people guess about.
function TemplatesSheet ({ open, templates, onClose, onUse, onDelete }) {
  return (
    <BottomSheet open={open} onClose={onClose} title='Saved lists'>
      <p style={{ color: c.text.muted, fontSize: 13, textAlign: 'center', lineHeight: 1.45, margin: `0 0 ${sp.sm}px` }}>
        Saved on this phone only. Starting one creates a new list that everyone in the space can see.
      </p>
      {templates.length === 0 ? (
        <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, textAlign: 'center', lineHeight: 1.5, margin: `${sp.md}px 0` }}>
          Nothing saved yet. Open a list, tap its options and choose "Save as template".
        </p>
      ) : templates.map((t) => {
        const cat = categoryOf(t.kind)
        const CatIcon = cat.Icon
        return (
          <div key={t.id} style={{ display: 'flex', alignItems: 'center', borderTop: `1px solid ${c.divider}` }}>
            <button onClick={() => onUse(t)} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: sp.md, padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 300 }}>
              <CatIcon size={18} color={cat.color} weight='regular' />
              <span style={{ ...TWO_LINES, flex: 1, textAlign: 'left' }}>{t.name}</span>
              <span style={{ color: c.text.muted, fontSize: 13, flexShrink: 0 }}>{t.count} item{t.count === 1 ? '' : 's'}</span>
            </button>
            <button onClick={() => onDelete(t)} aria-label={`Forget ${t.name}`} style={{ width: 40, height: 40, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted }}>
              <Trash size={18} weight='regular' />
            </button>
          </div>
        )
      })}
    </BottomSheet>
  )
}

// Pick a chore list's completion-notify mode. The list's creator/owner is the
// notify target (not the assignee), so we say so.
function NotifySheet ({ open, current, onClose, onSave }) {
  return (
    <BottomSheet open={open} onClose={onClose} title='Notify when completed'>
      <p style={{ color: c.text.muted, fontSize: 13, textAlign: 'center', margin: `0 0 ${sp.sm}px` }}>Sent to whoever created this list.</p>
      {NOTIFY_MODES.map((m) => {
        const on = m.key === current
        return (
          <button key={m.key} onClick={() => onSave(m.key)} style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: on ? 400 : 300 }}>
            <span style={{ flex: 1, textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span>{m.label}</span>
              <span style={{ color: c.text.muted, fontSize: 13, fontWeight: 300 }}>{m.hint}</span>
            </span>
            {on ? <Check size={18} color={c.primary} weight='bold' /> : null}
          </button>
        )
      })}
    </BottomSheet>
  )
}

// Pick a list's category. Reuses the bottom-sheet pattern; the current kind is
// checked. Used both to change an existing list's category (onSave -> setKind)
// and as the create-time prompt (onSave -> create with the chosen kind).
function CategorySheet ({ open, current, title = 'Category', onClose, onSave }) {
  const cur = categoryOf(current).key
  return (
    <BottomSheet open={open} onClose={onClose} title={title}>
      {CATEGORIES.map((cat) => {
        const Icon = cat.Icon
        const on = cat.key === cur
        return (
          <button key={cat.key} onClick={() => onSave(cat.key)} style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: on ? 400 : 300 }}>
            <Icon size={20} color={cat.color} weight='regular' />
            <span style={{ flex: 1, textAlign: 'left' }}>{cat.label}</span>
            {on ? <Check size={18} color={c.primary} weight='bold' /> : null}
          </button>
        )
      })}
    </BottomSheet>
  )
}

// Rename copy stays GENERIC ("Rename", not "Rename list"). The sheet is opened
// from a list of any kind, including a note, which is not a list at all.
function RenameSheet ({ open, title, current, note, onClose, onSave }) {
  const [name, setName] = useState('')
  useEffect(() => { if (open) setName(current || '') }, [open, current])
  return (
    <BottomSheet open={open} onClose={onClose} title={title}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: sp.md }}>
        <Field value={name} onChange={setName} autoFocus onEnter={() => name.trim() && onSave(name.trim())} />
        {note ? <div style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.45 }}>{note}</div> : null}
        <Button onClick={() => name.trim() && onSave(name.trim())}>Save</Button>
      </div>
    </BottomSheet>
  )
}

// Transient toast (e.g. "Alex joined", "Space deleted"). Tap to dismiss.
// Sits just under the screen's header (Tim, 2026-10-15): at the very top it
// covered the Spaces drop-down for its 4 seconds. Headers differ in height from
// screen to screen, so it measures the one on screen rather than guessing.
function Banner ({ text, onClose }) {
  const [top, setTop] = useState(null)
  useLayoutEffect(() => {
    const h = document.querySelector('header')
    if (h) setTop(h.getBoundingClientRect().bottom + 8)
  }, [])
  return (
    <div onClick={onClose} style={{ position: 'fixed', top: top ?? 'calc(var(--pear-safe-top) + 64px)', left: '50%', transform: 'translateX(-50%)', zIndex: 130, maxWidth: 560, width: 'calc(100% - 24px)', background: c.primary, color: c.text.onPrimary, padding: '10px 16px', borderRadius: r.lg, fontSize: 14, fontWeight: 400, textAlign: 'center', boxShadow: '0 4px 16px rgba(0,0,0,0.4)', cursor: 'pointer' }}>{text}</div>
  )
}

// Who's in the space.
// The space's roster. The OWNER (and only the owner) can remove a member here:
// the stale-device case, where a wiped or replaced phone would otherwise sit in
// the roster forever with no way out. Removal hides them and is reversible with
// a fresh invite; it does not revoke a device that still holds the space, which
// is why the copy says "remove", never "block".
function MembersSheet ({ open, onClose, members, selfPubkey, spaceName, isOwner, onRemove, removed = [], onRestore, revoke, crews = [], canEditCrews, onSaveCrew, onDeleteCrew }) {
  const [editing, setEditing] = useState(null) // a group being edited, or { id: null } for a new one
  useEffect(() => { if (!open) setEditing(null) }, [open])
  const sectionLabel = { color: c.text.secondary, fontSize: 12, fontWeight: 500, textTransform: 'uppercase', letterSpacing: 0.6, padding: `${sp.lg}px ${sp.xs}px ${sp.xs}px` }
  return (
    <>
    <BottomSheet open={open} onClose={onClose} title={`In ${spaceName || 'this space'}`}>
      {members.length === 0
        ? <p style={{ color: c.text.muted, fontSize: 14, textAlign: 'center', padding: `${sp.base}px 0` }}>Just you so far.</p>
        : members.map((m) => {
            // isMyRow, not a key comparison: on a linked phone your own collapsed row
            // often carries your OTHER phone's key, and the sheet then offered YOU a
            // Remove button on yourself. Since PR #162 the owner's second phone can
            // actually carry that out, so this stopped being cosmetic.
            const isSelf = isMyRow(m, selfPubkey)
            return (
              <div key={m.pubkey} style={{ display: 'flex', alignItems: 'center', gap: sp.md, padding: `${sp.md}px ${sp.xs}px`, borderTop: `1px solid ${c.divider}` }}>
                <Avatar name={m.displayName} avatar={m.avatar} size={40} />
                <span style={{ ...TWO_LINES, flex: 1, color: c.text.primary, fontSize: 16 }}>{m.displayName || 'Member'}{isSelf ? ' (You)' : ''}</span>
                {isOwner && !isSelf ? (
                  <button onClick={() => onRemove(m)} aria-label={`Remove ${m.displayName || 'member'}`} style={{ width: 40, height: 40, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', cursor: 'pointer', color: c.text.muted }}><UserMinus size={20} weight='regular' /></button>
                ) : null}
              </div>
            )
          })}

      {/* Saved groups ("the kids") for assigning a chore to several people at once
          (GH #276). Everyone sees them; only the owner can change them, the same
          rule as every other field on the space row. */}
      {crews.length || canEditCrews ? (
        <>
          <div style={sectionLabel}>Groups</div>
          {crews.map((g) => {
            const people = g.members.map((k) => memberFor(members, k)).filter(Boolean)
            const Tag = canEditCrews ? 'button' : 'div'
            return (
              <Tag key={g.id} {...(canEditCrews ? { onClick: () => setEditing(g) } : {})} style={{ display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: canEditCrews ? 'pointer' : 'default', color: c.text.primary, fontSize: 16, fontWeight: 300 }}>
                <UsersThree size={24} color={c.text.secondary} weight='regular' style={{ width: 40, flexShrink: 0 }} />
                <span style={{ ...TWO_LINES, flex: 1, textAlign: 'left' }}>{g.name}</span>
                {people.length ? <AvatarStack keys={people.map((m) => m.pubkey)} members={members} /> : <span style={{ color: c.text.muted, fontSize: 13 }}>Nobody yet</span>}
                {canEditCrews ? <CaretRight size={16} color={c.text.muted} weight='regular' /> : null}
              </Tag>
            )
          })}
          {canEditCrews ? (
            <button onClick={() => setEditing({ id: null, name: '', members: [] })} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: sp.sm, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.primary, fontSize: 15 }}>
              <Plus size={18} weight='bold' /> New group
            </button>
          ) : null}
        </>
      ) : null}

      {/* Removed members, owner only. Restore MUST live here: an evicted pubkey stays
          evicted even if that device rejoins with a fresh invite (only the owner can
          write the `space` row), so without this the removal is one-way in practice. */}
      {isOwner && removed.length ? (
        <>
          <div style={{ color: c.text.secondary, fontSize: 12, fontWeight: 500, textTransform: 'uppercase', letterSpacing: 0.6, padding: `${sp.lg}px ${sp.xs}px ${sp.xs}px` }}>Removed</div>
          {removed.map((m) => (
            <div key={m.pubkey} style={{ display: 'flex', alignItems: 'center', gap: sp.md, padding: `${sp.md}px ${sp.xs}px`, borderTop: `1px solid ${c.divider}`, opacity: 0.65 }}>
              <Avatar name={m.displayName} avatar={m.avatar} size={40} />
              <span style={{ ...TWO_LINES, flex: 1, color: c.text.secondary, fontSize: 16 }}>{m.displayName || 'Member'}</span>
              <button onClick={() => onRestore(m)} style={{ flexShrink: 0, padding: '8px 14px', borderRadius: r.md, border: `1px solid ${c.text.muted}`, background: 'transparent', color: c.text.primary, fontSize: 14, cursor: 'pointer' }}>Add back</button>
            </div>
          ))}
        </>
      ) : null}

      {/* THE "Stronger removal / Turn on" CONTROL IS GONE. It turns itself on now, as
          soon as every member is on a build that understands it - see
          proposals/2026-07-31-arming-should-not-be-a-user-decision.md.

          It was never a decision the user could make. The safety condition is "every
          member runs a build that understands the new apply rules", which the code
          computes from replicated state and a person cannot evaluate. Worse, it was
          the hidden prerequisite for something it never mentioned: until a space is
          armed, your OWN other phone inherits none of your ownership.

          WHAT SURVIVES is the only part that was ever actionable: somebody has not
          updated. That is a fact about other people, it is not something arming can
          fix, and the roster is where you would look for it. When everyone HAS
          updated there is nothing to show, because by then it has already happened. */}
      {isOwner && revoke && !revoke.armed && !revoke.canArm ? (
        <div style={{ marginTop: sp.lg, paddingTop: sp.base, borderTop: `1px solid ${c.divider}` }}>
          <div style={{ color: c.text.primary, fontSize: 15, marginBottom: 4 }}>Waiting on updates</div>
          <p style={{ color: c.text.muted, fontSize: 13, fontWeight: 300, lineHeight: 1.45, margin: 0 }}>
            {`Until everyone is on the latest version, removing someone hides them but does not stop them changing things here (${revoke.ready} of ${revoke.total} updated${revoke.waitingOn?.length ? `, waiting on ${revoke.waitingOn.join(', ')}` : ''}).`}
          </p>
        </div>
      ) : null}
    </BottomSheet>
    <GroupEditSheet group={editing} members={members} selfPubkey={selfPubkey} onClose={() => setEditing(null)}
      onSave={async (g) => { if (await onSaveCrew(g)) setEditing(null) }}
      onDelete={async (g) => { if (await onDeleteCrew(g)) setEditing(null) }} />
    </>
  )
}

// Make or change one saved group: a name and who is in it. Owner only.
function GroupEditSheet ({ group, members, selfPubkey, onClose, onSave, onDelete }) {
  const [name, setName] = useState('')
  const [sel, setSel] = useState([])
  useEffect(() => { if (group) { setName(group.name || ''); setSel(group.members || []) } }, [group])
  const toggle = (m) => setSel((cur) => keysOf(m, cur).length ? cur.filter((k) => !keysOf(m, [k]).length) : [...cur, m.pubkey])
  const rowStyle = { display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: `${sp.md}px ${sp.xs}px`, background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 300 }
  // Members who have left are dropped when the group is saved.
  const kept = sel.filter((k) => memberFor(members, k))
  return (
    <BottomSheet open={!!group} onClose={onClose} title={group?.id ? 'Edit group' : 'New group'} z={110}>
      <Field value={name} onChange={setName} placeholder='Group name, like The kids' autoFocus={!group?.id} />
      <div style={{ height: sp.md }} />
      {members.map((m) => (
        <button key={m.pubkey} onClick={() => toggle(m)} role='checkbox' aria-checked={keysOf(m, sel).length > 0} style={rowStyle}>
          <Avatar name={m.displayName} avatar={m.avatar} size={32} />
          <span style={{ flex: 1, textAlign: 'left' }}>{isMyRow(m, selfPubkey) ? m.displayName + ' (You)' : m.displayName}</span>
          {keysOf(m, sel).length ? <Check size={18} color={c.primary} weight='bold' /> : null}
        </button>
      ))}
      <div style={{ display: 'flex', gap: sp.sm, marginTop: sp.base }}>
        {group?.id ? <Button variant='dangerOutline' style={{ flex: 1 }} onClick={() => onDelete(group)}>Delete</Button> : <Button variant='secondary' style={{ flex: 1 }} onClick={onClose}>Cancel</Button>}
        <Button style={{ flex: 1 }} disabled={!name.trim()} onClick={() => onSave({ id: group.id, name: name.trim(), members: kept })}>Save</Button>
      </div>
    </BottomSheet>
  )
}

function DeleteSpacePopUp ({ open, onClose, spaceName, onConfirm }) {
  if (!open) return null
  return <PopUp title={`Delete ${spaceName || 'space'}?`} text='This deletes the space and all its lists for everyone in it. This cannot be undone.' confirmLabel='Delete' danger onConfirm={onConfirm} onClose={onClose} />
}

// Offered when checking the last open item completes a list: clear the checked
// items, delete the whole list, or leave it. Clearing comes first because it is
// the common case (feedback 2026-10-26: "I never delete lists but I always want to
// delete all checked items"). Both deletes are shared and this sheet is their
// confirmation, so neither asks again.
function ListCompleteSheet ({ open, listName, onDeleteChecked, onDelete, onKeep, onStopShowing, onClose }) {
  return (
    <BottomSheet open={open} onClose={onClose} title='All done 🎉'>
      <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, textAlign: 'center', lineHeight: 1.5, margin: `0 0 ${sp.lg}px` }}>Every item on {listName ? `"${listName}"` : 'this list'} is checked off. Either delete removes it for everyone in the space.</p>
      <Button variant='danger' onClick={onDeleteChecked}>Delete checked items</Button>
      <Button variant='dangerOutline' style={{ marginTop: sp.sm }} onClick={onDelete}>Delete list</Button>
      <Button variant='secondary' style={{ marginTop: sp.sm }} onClick={onKeep}>Cancel</Button>
      <button onClick={onStopShowing} style={{ display: 'block', margin: `${sp.md}px auto 0`, padding: '8px 12px', background: 'none', border: 'none', color: c.text.muted, fontSize: 13, fontFamily: FONT, cursor: 'pointer' }}>Don't show this again</button>
    </BottomSheet>
  )
}


// MODULE SCOPE ON PURPOSE. These were defined inside ProfileView, which gave them
// a new component identity on every render - so React unmounted and rebuilt the
// entire settings subtree each time, destroying and recreating every DOM node in
// it. Harmless for text and toggles, fatal for a control that owns native UI: the
// reminder's <input type='time'> had its element replaced out from under the open
// Android time picker, which dismissed the picker before a time could be chosen.
// ProfileView re-renders every 5s (the relay:stats poll), so the picker never
// survived longer than that.
//
// alignTop pins the control to the TITLE's line instead of centring it over the
// whole row. Use it when `extra` is an interactive control of its own (the
// reminder's time picker): centred, the toggle floats between the two lines and
// reads as if it belongs to the picker rather than to the setting.
function photoStatsText (st) {
  if (!st) return 'Counting...'
  if (!st.count) return 'None yet.'
  const mb = st.bytes / (1024 * 1024)
  const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(st.bytes / 1024))} KB`
  return `${st.count} photo${st.count === 1 ? '' : 's'}, ${size}.`
}

function Setting ({ title, about, aboutLink, control, extra, first, alignTop, onAbout }) {
  return (
    <div style={{ display: 'flex', alignItems: alignTop ? 'flex-start' : 'center', justifyContent: 'space-between', gap: sp.base, padding: `${sp.md}px 0`, borderTop: first ? 'none' : `1px solid ${c.divider}` }}>
      <span style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, gap: sp.sm }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: sp.sm, minHeight: 28 }}>
          <span style={{ color: c.text.primary, fontSize: 16, fontWeight: 300 }}>{title}</span>
          {about ? <button onClick={() => onAbout?.({ title, body: about, link: aboutLink })} aria-label={`About ${title}`} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', margin: '-8px -14px', background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: c.text.muted }}><Info size={16} weight='regular' /></button> : null}
        </span>
        {extra}
      </span>
      {/* Matches the title line's minHeight so the control centres against the
          title, not against the top edge of the row. */}
      <span style={{ display: 'flex', alignItems: 'center', flexShrink: 0, ...(alignTop ? { minHeight: 28 } : {}) }}>{control}</span>
    </div>
  )
}

// The one centered pop-up of the app: a question with two buttons, a spinner while
// something runs, or a message with one button. Esc, Back and a tap beside it do the
// same as the Cancel or OK button. The keyboard focus stays inside until it closes.
function PopUp ({ title, text, extra = null, busy = false, confirmLabel, danger = false, onConfirm, onClose, closeLabel = 'Cancel' }) {
  const close = busy ? null : onClose
  const card = useRef(null)
  useBackLayer(true, close, card)
  // The narrow padding lets "Open Settings" fit on a small phone.
  const button = { minHeight: 48, padding: '12px 8px' }
  return (
    <div data-testid='pop-up' onClick={(e) => { if (e.target === e.currentTarget) close?.() }} style={{ position: 'fixed', inset: 0, zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.6)', padding: sp.lg }}>
      <div ref={card} tabIndex={-1} role='alertdialog' aria-modal='true' aria-label={title} aria-describedby='pop-up-text'
        style={{ background: c.surface.elevated, borderRadius: r.lg, padding: sp.lg, maxWidth: 400, width: '100%', maxHeight: '85dvh', overflowY: 'auto', border: `1px solid ${c.divider}`, textAlign: 'center', outline: 'none' }}>
        {busy && (
          <span data-testid='pop-up-spinner' style={{ width: 28, height: 28, borderRadius: '50%', display: 'inline-block', marginBottom: sp.md,
            border: `3px solid ${c.divider}`, borderTopColor: c.primary, animation: 'pearlist-spin 0.8s linear infinite' }} />
        )}
        <div style={{ color: c.text.primary, fontSize: 18, fontWeight: 400, marginBottom: text ? sp.sm : 0, overflowWrap: 'anywhere' }}>{title}</div>
        {text && <div id='pop-up-text' style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.5, overflowWrap: 'anywhere' }}>{text}</div>}
        {extra && <div style={{ marginTop: sp.md }}>{extra}</div>}
        {!busy && (onConfirm || onClose) && (
          <div style={{ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: 'minmax(0, 1fr)', gap: sp.sm, marginTop: sp.lg }}>
            {onClose && <Button variant={onConfirm ? 'secondary' : 'primary'} style={button} onClick={onClose}>{closeLabel}</Button>}
            {onConfirm && <Button variant={danger ? 'danger' : 'primary'} style={button} onClick={onConfirm}>{confirmLabel}</Button>}
          </div>
        )}
      </div>
    </div>
  )
}

// Linking another phone. The phone that already has the account asks before it hands
// anything over, and both phones show the same number. Rendered once in main.jsx: the
// question can come on any screen, and the page may have been loaded again since
// (device:pairingStatus).
const LINK_FAILED = {
  update: 'Update PearList on your other phone, then try again with a new code. Nothing was shared.',
  tries: 'That code was tried too many times, so it no longer works. Try again with a new code.',
  lost: 'The connection was lost. Try again with a new code.',
}
export function LinkConfirm () {
  const [ask, setAsk] = useState(null) // the phone with the account: { id, name, number }
  const [number, setNumber] = useState(null) // the new phone
  const [info, setInfo] = useState(null)
  useEffect(() => {
    call('device:pairingStatus').then((s) => { if (s?.confirm) setAsk(s.confirm); if (s?.number) setNumber(s.number) }).catch(() => {})
    const offs = [
      on('pairingConfirm', (q) => { haptic('light'); setInfo(null); setAsk(q) }),
      on('pairingConfirmGone', (d) => setAsk((a) => (a && a.id === d.id ? null : a))),
      on('pairingNumber', (d) => setNumber(d.number)),
      on('paired', (d) => { if (d?.role === 'primary') haptic('success') }),
      on('pairingFailed', (d) => { if (LINK_FAILED[d?.code]) setInfo({ title: 'Could not link', text: LINK_FAILED[d.code] }) }),
    ]
    return () => offs.forEach((off) => off())
  }, [])
  const answer = async (yes) => {
    const { id } = ask
    setAsk(null)
    const res = await call('device:answerPairing', { id, yes }).catch(() => null)
    if (!yes) setInfo({ title: 'Code closed', text: 'Nothing was shared. Someone else may have seen the code, so it no longer works. Tap Pair in Settings for a new one.' })
    else if (!res?.ok) setInfo({ title: 'Could not link', text: 'The other phone is no longer waiting. Try again.' })
  }
  const digits = (n) => <div data-testid='link-number' style={{ color: c.text.primary, fontSize: 34, fontWeight: 600, letterSpacing: 2, fontVariantNumeric: 'tabular-nums' }}>{n.slice(0, 3)} {n.slice(3)}</div>
  if (ask) return <PopUp title='Link this phone?' text={`${ask.name || 'Another phone'} wants to join your PearList. Only tap Link if it shows the same number:`} extra={digits(ask.number)} confirmLabel='Link' onConfirm={() => answer(true)} onClose={() => answer(false)} />
  if (number) return <PopUp title='Almost done' text='Check that your other phone shows the same number, then tap Link there.' extra={digits(number)} onClose={() => { setNumber(null); call('device:cancelPairing').catch(() => {}) }} />
  if (info) return <PopUp {...info} onClose={() => setInfo(null)} closeLabel='OK' />
  return null
}

// Backing spaces up to a seeder (src/seeders.js). Off until a seeder is paired.
// One scan or pasted link pairs it; every member then backs each space up to
// every seeder any member lists, so there is no per-space switch.
function SeederBackup ({ onAbout, about }) {
  const [list, setList] = useState([])
  const [link, setLink] = useState('')
  const [pasting, setPasting] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [modal, setModal] = useState(null) // PopUp props, or null
  const load = useCallback(async () => { setList(await call('seeder:list', {}).catch(() => [])) }, [])
  useEffect(() => { load() }, [load])
  const close = () => setModal(null)
  async function pair (text) {
    // Phone keyboards capitalise the first letter of a typed link.
    const clean = String(text || '').trim().replace(/^[a-z]+:/i, (m) => m.toLowerCase())
    if (!clean) return
    setBusy(true); setMsg('')
    setModal({ busy: true, title: 'Pairing...', text: 'This can take up to a minute.' })
    try {
      await call('seeder:pair', { link: clean })
      setLink(''); setPasting(false); close()
      setMsg('Paired. Your spaces are backing up to it.')
    } catch (e) {
      const m = e?.message || 'Could not pair'
      const t = /link|rendezvous|seeder key|invalid/i.test(m) && !/answer|reach|time/i.test(m)
        ? 'That is not a seeder pairing code.'
        : /time|answer|reach/i.test(m)
          ? 'Could not reach the seeder. Check that its dashboard still shows the code, then try again.'
          : m
      setModal({ title: 'Could not pair', text: t, onClose: close, closeLabel: 'OK' })
    }
    setBusy(false); load()
  }
  async function stop (seederKey) {
    setMsg('')
    setModal({ busy: true, title: 'Stopping...' })
    try {
      const res = await call('seeder:stop', { seederKey })
      await load()
      const kept = res?.kept || []
      if (kept.length) {
        setModal({ title: 'Stopped on this phone', text: `${kept.length === 1 ? 'This space still uses it' : 'These spaces still use it'}: ${kept.join(', ')}. Another member there paired with it.`, onClose: close, closeLabel: 'OK' })
      } else {
        close()
        setMsg('Stopped using this seeder.')
      }
    } catch (e) {
      await load()
      setModal({ title: 'Could not stop', text: e?.message || 'Try again in a moment.', onClose: close, closeLabel: 'OK' })
    }
  }
  const askStop = (seederKey) => setModal({
    title: 'Stop using this seeder?',
    text: 'Your spaces stop backing up to it, except where another member paired with it.',
    confirmLabel: 'Stop using', danger: true,
    onConfirm: () => stop(seederKey), onClose: close,
  })
  const linkBtn = { padding: 0, background: 'none', border: 'none', cursor: 'pointer', color: c.primary, fontSize: 13, fontFamily: FONT }
  const small = { color: c.text.muted, fontSize: 12, lineHeight: 1.35 }
  return (
    <Setting onAbout={onAbout} title='Seeder' about={about} alignTop
      extra={
        <span style={{ display: 'flex', flexDirection: 'column', gap: sp.sm }}>
          <span style={small}>An always-on computer that syncs your lists while your phones sleep. It stores them scrambled and cannot read them.</span>
          <Button onClick={() => setScanning(true)} disabled={busy} style={{ marginTop: sp.xs }}>Scan seeder QR</Button>
          {pasting && (
            <span style={{ display: 'flex', gap: sp.sm }}>
              <input value={link} onChange={(e) => setLink(e.target.value)} placeholder='Paste the seeder link' aria-label='Seeder pairing link'
                autoCapitalize='none' autoCorrect='off' spellCheck={false} autoFocus
                style={{ flex: 1, minWidth: 0, padding: '8px 10px', borderRadius: r.md, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.text.primary, fontSize: 16 }} />
              <button disabled={busy || !link.trim()} onClick={() => pair(link)}
                style={{ padding: '8px 16px', flexShrink: 0, borderRadius: r.md, border: `1px solid ${c.primary}`, background: 'transparent', color: c.primary, fontSize: 14, cursor: 'pointer', opacity: busy || !link.trim() ? 0.5 : 1 }}>Pair</button>
            </span>
          )}
          <span style={{ display: 'flex', justifyContent: 'space-between', gap: sp.sm }}>
            <button onClick={() => setPasting((v) => !v)} style={linkBtn}>{pasting ? 'Cancel' : 'Paste a link instead'}</button>
            <button onClick={() => openUrl('https://peerloomllc.com/seeder')} style={{ ...linkBtn, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              Get PeerLoom Seeder <ArrowSquareOut size={14} weight='regular' />
            </button>
          </span>
          {msg && <span style={small}>{msg}</span>}
          {list.map((s) => (
            <span key={s.seederKey} style={{ display: 'flex', alignItems: 'center', gap: sp.sm, padding: `${sp.sm}px 0`, borderTop: `1px solid ${c.divider}` }}>
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ color: c.text.primary, fontSize: 13, fontFamily: MONO, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.seederKey.slice(0, 16)}...</span>
                <span style={small}>
                  {s.spaces ? `Backs up ${(s.spaceNames || []).join(', ')}` : 'No spaces yet'}
                  {s.paired ? '' : '. Another member paired with it.'}
                </span>
              </span>
              {s.paired && (
                <button onClick={() => askStop(s.seederKey)}
                  style={{ padding: '6px 10px', flexShrink: 0, borderRadius: r.md, border: `1px solid ${c.error}`, background: 'transparent', color: c.error, fontSize: 12, cursor: 'pointer' }}>
                  Stop using
                </button>
              )}
            </span>
          ))}
          <ScannerView open={scanning} onClose={() => setScanning(false)} onDecode={(txt) => { setScanning(false); pair(txt) }} what='seeder' />
          {modal && createPortal(<PopUp {...modal} />, document.body)}
        </span>
      }
      control={null} />
  )
}

function ProfileView ({ profile, theme, onTheme, autoCollapse, onAutoCollapse, sinkChecked, onSinkChecked, clearOnChecked, onClearOnChecked, allDonePrompt, onAllDonePrompt, askQty, onAskQty, onReplayTour, onSaved, spaceCount, onExport, onImport, onSpacesChanged, onLinkDevice }) {
  // Linked devices (slice 2 of proposals/2026-07-28-device-linking.md). The whole
  // group is hidden unless the worklet says device-link is enabled, so an ordinary
  // build shows nothing new.
  const [dl, setDl] = useState(null)          // { enabled, devices, ... } | null
  const [pairUrl, setPairUrl] = useState(null)
  const [linking, setLinking] = useState(false)
  // Which sections are expanded, remembered across launches. See SETTINGS_OPEN_KEY.
  const [openSections, setOpenSections] = useState(loadSettingsOpen)
  const toggleSection = useCallback((key) => {
    setOpenSections((cur) => {
      const next = cur[key] ? {} : { [key]: true }
      saveSettingsOpen(next)
      return next
    })
  }, [])
  // Every group is the same three props, and getting one wrong means a section that
  // will not open or that toggles a different one - silent and easy to miss in a
  // page of eight. Spreading them keeps the call sites to a title and content.
  const sect = useCallback((key) => ({ open: !!openSections[key], onToggle: () => toggleSection(key) }), [openSections, toggleSection])
  const loadDevices = useCallback(async () => {
    const st = await call('device:status', {}).catch(() => null)
    setDl(st)
  }, [])
  useEffect(() => { loadDevices() }, [loadDevices])
  // Another phone used the link on screen, or it no longer works. LinkConfirm says
  // which, so the sheet closes, and the list follows once the phone is linked.
  useEffect(() => {
    const offs = [
      on('pairingConfirm', () => setPairUrl(null)),
      on('pairingFailed', () => setPairUrl(null)),
      on('linkedDevicesChanged', loadDevices),
    ]
    return () => offs.forEach((off) => off())
  }, [loadDevices])
  async function pairDevice () {
    try {
      const { url } = await call('device:startPairing', {})
      setPairUrl(url)
    } catch (e) { fail('Could not start pairing', e) }
  }
  // The link itself is handled at the app level (onLinkDevice), because
  // onboarding needs the same path and only the app knows where to land the user
  // afterwards. All this adds is refreshing the roster on THIS screen, which is
  // the only thing Settings owns that the pairing changes.
  //
  // Throws on purpose: LinkDeviceSheet catches and shows the message, so the
  // error surfaces on the sheet the user is looking at rather than behind it.
  async function linkThisDevice (url) {
    if (await onLinkDevice(url) === false) return false
    await loadDevices()
    // Pairing SEEDS the other phone's spaces onto this one, so the spaces list is
    // stale the moment this returns - same reason removeDevice re-reads it.
    await onSpacesChanged?.()
    setLinking(false)
  }

  // Renames THIS phone. No writerKey: deviceMeta is self-attested, so a device
  // can only name itself - see device:setNickname in listMethods.js.
  //
  // AND IT CAN LEGITIMATELY FAIL, which it used to do in silence. If this phone has
  // been removed from the account on another device, its writer key is revoked and
  // the rename is refused - correctly. But the sheet closed as though it had saved,
  // which is how it looked on hardware 2026-07-29: type a name, tap Save, nothing
  // happens, no reason given. Say what happened instead.
  async function renameThisDevice (nickname) {
    let res = null
    let err = null
    try { res = await call('device:setNickname', { nickname }) }
    catch (e) { err = e }
    await loadDevices()
    if (err || (res && !res.ok)) {
      notify('Could not rename this phone', res?.writable === false
        ? 'This phone was removed from your account on another phone, so it can no longer change it. Link it again to use it as yours.'
        : 'Try again in a moment.')
    }
  }

  // Takes another phone off the roster AND revokes its writer key on the personal
  // base.
  //
  // This can also be REFUSED, and used to be refused in silence: a phone that has
  // itself been removed cannot write to the personal base, so it cannot remove
  // anything either. Correct, but it needs saying.
  async function removeDevice (d) {
    const label = deviceLabel(d)
    // ASK THE WORKLET WHAT THIS WILL ACTUALLY DO before promising anything, because
    // how much a removal cuts off depends on which spaces are armed and ready.
    const preview = await call('device:removalPreview', { writerKey: d.writerKey }).catch(() => null)
    // The wording itself lives in src/removalText.js, derived and tested rather
    // than written here. It drifted out of step with the code twice in one day on
    // 2026-07-30, in opposite directions, which is what moved it out.
    const ok = await askConfirm({
      title: `Remove ${label}?`,
      message: deviceRemovalMessage(preview),
      confirmLabel: 'Remove',
      danger: true,
    })
    if (!ok) return
    let res
    try { res = await call('device:remove', { writerKey: d.writerKey }) } catch (e) { await fail('Could not remove that phone', e); return }
    await loadDevices()
    // AND RE-READ THE SPACES, because removal can change who OWNS one: if the phone
    // being removed owned a space, this device takes it over first (see
    // revokeDeviceFromSpaces). `spaces:list` computes each space's `owner` flag from
    // the applied view, and the Spaces sheet swaps its trash/leave icon on it - so
    // without this the row keeps offering "leave" a space this phone now owns.
    // Cost real confusion during the 2026-07-29 hardware run: the stale icon read
    // exactly like the ownership transfer having been rejected when it had applied.
    await onSpacesChanged?.()
    if (res && res.ok === false) {
      await notify('Could not remove that phone', res.self
        ? 'That is this phone. To sign this phone out, remove it from one of your other phones.'
        : 'This phone was removed from your account on another phone, so it can no longer change it.')
      return
    }
    // Say how far the shared-list part actually got. Removal is best-effort per
    // space - a space no one has finished updating cannot honour it yet - and
    // reporting a clean sweep when three of four worked is the kind of wrong that
    // matters most on a lost phone.
    const sp = res && res.spaces
    if (sp && (sp.revoked || (sp.blocked && sp.blocked.length))) {
      const blocked = (sp.blocked || []).length
      if (!blocked) {
        await notify(`${label} removed`, `Done. That phone can no longer edit your shared lists${sp.revoked > 1 ? ` (${sp.revoked} spaces)` : ''}.`)
      } else if ((sp.blocked || []).some((b) => b.why === 'sole-indexer')) {
        // ITS OWN MESSAGE, because "everyone has to update" is not just unhelpful
        // here - it is wrong, and following it would change nothing. Autobase will
        // not remove the last indexer of a space, and the phone that CREATED a space
        // is usually its only one. Nothing the user does to other people's phones
        // fixes that; the only way out is a new space.
        await notify('Still in your shared lists', 'That phone is off your account, but it keeps its shared lists: it is the only device that signs for one of your spaces, so removing it would leave that space with nobody able to keep it going. To cut it off for real you would have to move those lists to a new space.')
      } else if ((sp.blocked || []).some((b) => b.why === 'owner-transfer-failed')) {
        // Distinct message: the reason is not "update everyone", and sending someone
        // to fix that would waste their time on the wrong thing.
        await notify('Partly removed', 'That phone still runs one or more of your spaces and this phone could not take them over, so it keeps access to those - cutting it off would leave nobody able to manage them. Try again in a moment.')
      } else if (!sp.revoked) {
        await notify('Partly removed', 'That phone is off your account, but it can still edit your shared lists. Everyone in a space has to be on the latest version before it can be cut off there.')
      } else {
        await notify('Partly removed', `That phone was cut off from ${sp.revoked} of ${sp.revoked + blocked} spaces. In the rest, everyone has to be on the latest version first.`)
      }
    } else {
      // SAY SOMETHING. This branch used to be absent, so a removal that touched no
      // space at all reported NOTHING - no error, no confirmation - and the phone
      // carried on editing the household's lists. Watched on the TCL 2026-07-30,
      // and the silence was the only clue to what had gone wrong.
      //
      // Two ways to get here, and they are not the same news. `spaces` comes back
      // { revoked: 0, blocked: [] } either when there were no shared spaces to
      // touch, or when device:remove could not map this device to its member rows -
      // in which case it skipped every space without trying.
      await notify(res && res.appPubkey ? `${label} removed` : 'Only partly removed',
        res && res.appPubkey
          ? 'That phone is off your account. There were no shared lists to cut it off from.'
          : 'That phone is off your account, but this phone could not work out which member it is in your shared lists, so it may still be able to edit them. Open PearList on both phones for a moment and remove it again.')
    }
  }
  const fileRef = useRef(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [notif, setNotif] = useState(false)
  const [bgSync, setBgSync] = useState(false)
  const [bgSyncSupported, setBgSyncSupported] = useState(false)
  const [bgSyncLimited, setBgSyncLimited] = useState(false) // Android 15 and newer stop it after 6 hours
  useEffect(() => { setName(profile?.displayName || '') }, [profile])
  // Again when coming back to the app: the phone's own settings can have changed.
  useEffect(() => {
    const load = () => { call('shell:notifications:get', {}).then((r) => setNotif(!!r?.enabled)).catch(() => {}) }
    load()
    return on('shell:active', load)
  }, [])
  useEffect(() => { call('shell:bgsync:get', {}).then((r) => { setBgSyncSupported(!!r?.supported); setBgSyncLimited(!!r?.limited); setBgSync(!!r?.enabled) }).catch(() => {}) }, [])
  async function toggleNotif (v) {
    try {
      const r = await call('shell:notifications:set', { enabled: v })
      setNotif(!!r?.enabled)
      if (v && r?.permissionDenied) notificationsBlocked()
    } catch { setNotif(false) }
  }
  async function toggleBgSync (v) {
    try { const r = await call('shell:bgsync:set', { enabled: v }); setBgSync(!!r?.enabled) } catch { setBgSync(false) }
  }
  // Daily reminder: a once-a-day nudge about lists with open items. Off by
  // default. The time is stored as hour + minute and edited through
  // TimeOfDaySheet - ours, not the OS one, so it matches the item picker and
  // looks the same on both platforms.
  const [reminder, setReminder] = useState({ enabled: false, hour: 18, minute: 0 })
  useEffect(() => { call('shell:reminder:get', {}).then((r) => { if (r) setReminder({ enabled: !!r.enabled, hour: r.hour ?? 18, minute: r.minute ?? 0 }) }).catch(() => {}) }, [])
  async function saveReminder (next) {
    setReminder(next) // optimistic: the toggle should not lag the tap
    try {
      const r = await call('shell:reminder:set', next)
      if (r) setReminder({ enabled: !!r.enabled, hour: r.hour ?? next.hour, minute: r.minute ?? next.minute })
      if (next.enabled && r && r.notificationsEnabled === false) {
        notificationsBlocked()
      }
    } catch { setReminder((p) => ({ ...p, enabled: false })) }
  }
  const [pickTime, setPickTime] = useState(false)
  // Rendered for a person, not stored: the picker owns hour + minute. The old
  // native <input type='time'> displayed a 24h value in local format, which is
  // why "18:00" looked like "6:00 PM" and hid the fact this was still the OS one.
  const reminderTime = new Date(2026, 0, 1, reminder.hour, reminder.minute).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  // "Connect Anywhere" - the off-LAN relay backstop. Default on, so an unanswered
  // read shows on rather than flickering off and back.
  const [relayOn, setRelayOn] = useState(true)
  useEffect(() => { call('relay:get', {}).then((r) => setRelayOn(r?.useRelay !== false)).catch(() => {}) }, [])
  async function toggleRelay (v) {
    try { const r = await call('relay:set', { on: v }); setRelayOn(r?.useRelay !== false) } catch {}
  }
  // Whether the relay has actually carried anything. Without this a relayed
  // connection is indistinguishable from a direct one, which makes the off-LAN
  // behaviour untestable in the field. Polled while Settings is open.
  const [relayStats, setRelayStats] = useState(null)
  useEffect(() => {
    let live = true
    const poll = () => call('relay:stats', {}).then((r) => { if (live) setRelayStats(r) }).catch(() => {})
    poll()
    const t = setInterval(poll, 5000)
    return () => { live = false; clearInterval(t) }
  }, [])
  const [learned, setLearned] = useState(0)
  useEffect(() => { setLearned(overrideCount()) }, [])
  // Photos on items, counted from what this phone actually holds. Read once when
  // Settings opens; it only changes when a photo is added, arrives or is cleared.
  const [photoStats, setPhotoStats] = useState(null)
  useEffect(() => { call('photo:stats', {}).then(setPhotoStats).catch(() => {}) }, [])
  async function clearLearned () {
    if (!learned) return
    const ok = await askConfirm({ title: 'Clear learned aisles?', message: `Forget ${learned} learned aisle${learned > 1 ? 's' : ''}? New items will be sorted automatically again.`, confirmLabel: 'Clear', danger: true })
    if (!ok) return
    clearOverrides(); setLearned(0)
  }

  // Longer explanations, shown in a modal from each row's info dot (kept out of
  // the row so the settings list stays scannable).
  const [info, setInfo] = useState(null)
  const ABOUT = {
    Notifications: "Alerts you when someone assigns you an item or list, when someone joins one of your spaces and when items on a list you made are checked off. Alerts come from your phone itself, with no push server. With this off you still see banners while PearList is open.",
    'Background Sync': "PearList normally syncs only while it is open. With this on, changes from others also arrive while it is closed. Android shows an ongoing notification while it runs, and it uses a little more battery. Android 15 and newer stop it after about 6 hours, until you open PearList again. For always-on sync, use PeerLoom Seeder on a computer that stays on.",
    'Learned Aisles': "When you move an item to another aisle, PearList remembers it and puts that item there next time you add it. This stays on this phone. Clear it to forget every remembered aisle and let items sort themselves again.",
    'Seeder backup': "Run PeerLoom Seeder on a computer that stays on, like an Umbrel or a spare PC, and pair this phone with it. Everyone in your spaces then backs up to it. A new phone still needs a member's phone online to join a space.",
    'Connect Anywhere': "Your phones normally connect straight to each other. Some mobile networks block that, and then nothing syncs. With this on, PearList sends the scrambled data through a PeerLoom relay instead. The relay cannot read your lists and keeps nothing. It only sees that two devices are talking and how much data passed. With this off your phones only ever connect directly, so on those networks nothing syncs until they can.",
    'Tidy finished aisles': "When you check off the last item in an aisle or section, it folds away so only what is left stays on screen. Uncheck something and it comes back. Aisles you fold yourself are left alone. Only changes this phone.",
    'All done pop-up': "When you check off the last item on a list, PearList offers to delete the checked items or the whole list. With this off nothing pops up, and you can still delete checked items from the list's menu. Only changes this phone.",
    'Ask how many': "When you add something to a grocery list, PearList asks how many you need. With this off it goes on as one, and you can tap it later to change the number. Only changes this phone.",
    'Checked items last': "Checked items move to the bottom, so what is left stays together at the top. With aisles or sections they go to the bottom of their own aisle. On a plain list they go under a Checked divider you can fold away. Only changes this phone.",
    'Clear when checked': "Checked items leave the list straight away instead of staying with a line through them. This deletes the item for everyone in your space, with a few seconds to undo. Chore lists are left alone, since they are meant to be reset and done again.",
    'Daily reminder': "Once a day, at the time you pick, PearList reminds you about lists that still have things left to do. Shopping lists and notes are not counted. It stays quiet on days when everything is done. It arrives even when PearList is closed, and only on this phone.",
    'Replay the tour': "Shows the walkthrough from your first run again.",
    'Photos on this phone': "Photos added to items in your spaces. Each phone keeps its own copy, so a photo shows even when the phone that took it is off. Photos of deleted items or lists, or from a space you left, are removed within the hour. A photo that was replaced or removed is kept for 7 days in case someone's edit brings it back. \"Save a copy\" does not include photos.",
    'Save a copy': "Saves every space you are in, with all their lists, to one file in a place you pick. Your lists only live on your household's phones, so this file is your copy if one is lost or wiped. Before you reset an old phone, save a copy here or invite the new phone to your spaces. It holds the lists only, with no names, members or invites, so it cannot let anyone into your spaces.",
    'Open a saved copy': "Opens a file from \"Save a copy\" and adds everything in it as new spaces you own. It never changes a space you are already in. Invite your household to the new spaces afterwards.",
    'Your devices': "Pairing signs another phone or tablet in as you, with every space you are in. Only pair a device you own. This phone asks before it links, and both show the same number.",
    'Link this phone': "Use this on the new phone. Start pairing on a phone you already use, then paste the link it shows here. Both phones show a number: when it is the same, tap Link on the other phone.",
  }
  async function commitAvatar (value) {
    setBusy(true)
    try { await call('profile:set', { displayName: profile?.displayName || name.trim() || 'Me', avatar: value }); onSaved?.() }
    catch (e) { fail('Could not save your photo', e) } finally { setBusy(false) }
  }
  async function onPickFile (e) {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    // GIF / WebP can be animated: keep the file, without its hidden data, so the
    // motion survives (re-encoding through a canvas would flatten it to a single
    // frame). Cap the size since it is stored inline and replicated to every
    // member. Static images are downscaled + re-encoded to stay tiny.
    try {
      const animated = await animatedAvatar(file)
      if (animated) {
        if (animated.size > AVATAR_MAX_BYTES) { notify(`That ${file.type === 'image/gif' ? 'GIF' : 'picture'} is too large`, `Keep it under ${Math.round(AVATAR_MAX_BYTES / 1024 / 1024)} MB to keep the animation.`); return }
        await commitAvatar(await readFileDataUrl(animated))
      } else {
        await commitAvatar(await compressToAvatar(await readFileDataUrl(file)))
      }
    } catch { notify('Could not read that picture', 'Try another one.') }
  }
  async function saveName () {
    const trimmed = name.trim(); if (!trimmed) return
    setBusy(true)
    try { await call('profile:set', { displayName: trimmed }); onSaved?.() }
    catch (e) { fail('Could not save your name', e) } finally { setBusy(false) }
  }
  const hasAvatar = !!avatarSrc(profile?.avatar)
  const nameDirty = name.trim() && name.trim() !== profile?.displayName
  return (
    <FullScreen title='Settings'>
      {/* COMPACT PROFILE ROW. It used to be three stacked blocks - a 96px avatar
          centred, a full-width photo button under it, then a labelled name field on
          its own row - which came to roughly 40% of the TCL's screen before a single
          setting. Collapsing the sections helped; this is the other half, and the two
          together are what put every section on one screen.
          Side by side instead: a smaller avatar that IS the photo control, with the
          name beside it. Nothing is removed - Remove only ever appeared with a photo
          set, and still does. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: sp.base, marginBottom: sp.lg }}>
        {/* The avatar is the button. A photo is the obvious thing to tap on a photo,
            and it buys back the full-width button's height. The caption underneath
            carries the affordance for anyone who would not think to try. */}
        <button onClick={() => openFilePicker(fileRef)} disabled={busy} aria-label={hasAvatar ? 'Change photo' : 'Add photo'}
          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0, borderRadius: '50%' }}>
          <Avatar name={profile?.displayName || name} avatar={profile?.avatar} size={64} />
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: sp.sm }}>
            <input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} placeholder='Your name'
              style={{ flex: 1, minWidth: 0, padding: '10px 12px', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, outline: 'none' }} />
            <button onClick={saveName} disabled={busy || !nameDirty}
              style={{ padding: '0 16px', flexShrink: 0, borderRadius: r.md, border: 'none', background: c.primary, color: c.text.onPrimary, fontSize: 14, cursor: 'pointer', opacity: busy || !nameDirty ? 0.5 : 1 }}>Save</button>
          </div>
          <div style={{ display: 'flex', gap: sp.base, marginBottom: -sp.md }}>
            <button onClick={() => openFilePicker(fileRef)} disabled={busy}
              style={{ background: 'none', border: 'none', padding: 0, color: c.text.muted, fontSize: 12, cursor: 'pointer' }}>{hasAvatar ? 'Change photo' : 'Add photo'}</button>
            {hasAvatar ? <button onClick={() => commitAvatar(null)} disabled={busy}
              style={{ background: 'none', border: 'none', padding: 0, color: c.error, fontSize: 12, cursor: 'pointer' }}>Remove</button> : null}
          </div>
        </div>
        <input ref={fileRef} type='file' accept='image/*' style={{ display: 'none' }} onChange={onPickFile} />
      </div>

      {/* ORDER: most used first, set-once last (Tim, 2026-10-31). Notifications and
          the list rows are the ones people come back to change; theme and the tour
          now and then; backup, phone linking and the connection rarely. Lists and
          Aisles were one seven-row group and are split so each reads as one topic.
          Photo storage is a readout about this phone's disk, so it sits with Backup. */}
      <Collapsible title='Notifications' icon={BellRinging} {...sect('notifications')} maxHeight={900}>
        <Setting onAbout={setInfo} first title='Notifications' about={ABOUT.Notifications} control={<Toggle label='Notifications' on={notif} onChange={toggleNotif} />} />
        <Setting onAbout={setInfo} title='Daily reminder' about={ABOUT['Daily reminder']} alignTop
          extra={reminder.enabled
            // No "Every day at" label: the title already says daily, so the time
            // on its own is unambiguous (Tim's call).
            ? <button onClick={() => setPickTime(true)} aria-label='Daily reminder time'
                style={{ alignSelf: 'flex-start', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.sm, padding: '7px 14px', fontSize: 13, fontFamily: FONT, cursor: 'pointer' }}>{reminderTime}</button>
            : null}
          control={<Toggle label='Daily reminder' on={reminder.enabled} onChange={(v) => saveReminder({ ...reminder, enabled: v })} />} />
        {bgSyncSupported ? <Setting onAbout={setInfo} title='Background Sync' about={ABOUT['Background Sync']} alignTop={bgSync && bgSyncLimited}
          extra={bgSync && bgSyncLimited ? <span style={{ color: c.text.secondary, fontSize: 13, fontWeight: 300, lineHeight: 1.45 }}>Android stops this after about 6 hours unless you open PearList.</span> : null}
          control={<Toggle label='Background Sync' on={bgSync} onChange={toggleBgSync} />} /> : null}
      </Collapsible>
      <Collapsible title='Lists' icon={ListChecks} {...sect('lists')} maxHeight={900}>
        <Setting onAbout={setInfo} first title='Checked items last' about={ABOUT['Checked items last']}
          control={<Toggle label='Checked items last' on={sinkChecked !== false} onChange={(v) => onSinkChecked(v)} />} />
        <Setting onAbout={setInfo} title='Clear when checked' about={ABOUT['Clear when checked']}
          control={<Toggle label='Clear when checked' on={!!clearOnChecked} onChange={(v) => onClearOnChecked(v)} />} />
        <Setting onAbout={setInfo} title='Ask how many' about={ABOUT['Ask how many']}
          control={<Toggle label='Ask how many' on={askQty !== false} onChange={(v) => onAskQty(v)} />} />
        <Setting onAbout={setInfo} title='All done pop-up' about={ABOUT['All done pop-up']}
          control={<Toggle label='All done pop-up' on={allDonePrompt !== false} onChange={(v) => onAllDonePrompt(v)} />} />
      </Collapsible>
      <Collapsible title='Aisles' icon={ShoppingCart} {...sect('aisles')} maxHeight={900}>
        <Setting onAbout={setInfo} first title='Tidy finished aisles' about={ABOUT['Tidy finished aisles']}
          control={<Toggle label='Tidy finished aisles' on={!!autoCollapse} onChange={(v) => onAutoCollapse(v)} />} />
        <Setting onAbout={setInfo} title='Learned aisles' about={ABOUT['Learned Aisles']}
          extra={learned ? <span style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.35 }}>Remembering {learned} item{learned > 1 ? 's' : ''}.</span> : null}
          control={<button onClick={clearLearned} disabled={!learned} aria-label='Clear learned aisles' style={{ width: 40, height: 40, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: r.md, border: 'none', background: 'none', color: learned ? c.error : c.text.muted, cursor: learned ? 'pointer' : 'default', opacity: learned ? 1 : 0.4 }}><Trash size={20} weight='regular' /></button>} />
      </Collapsible>
      <Collapsible title='Appearance &amp; help' icon={Palette} {...sect('appearance')}>
        {/* One three-way choice. It used to be two switches, Match phone and Dark
            mode, where the second was greyed out whenever the first was on. */}
        <Setting first title='Theme' control={<ThemePicker value={theme} onChange={onTheme} />} />
        <Setting onAbout={setInfo} title='Replay the tour' about={ABOUT['Replay the tour']}
          control={<button onClick={onReplayTour} style={{ padding: '8px 16px', flexShrink: 0, borderRadius: r.md, border: `1px solid ${c.text.muted}`, background: c.surface.input, color: c.text.primary, fontSize: 14, cursor: 'pointer' }}>Replay</button>} />
      </Collapsible>
      {/* Everything here lives only on the household's phones, so a file is the
          only copy that survives all of them. Also the one way out of a space a
          device cannot sync (see SyncBanner). */}
      <Collapsible title='Backup &amp; storage' icon={Archive} {...sect('backup')}>
        <Setting onAbout={setInfo} first title='Save a copy' about={ABOUT['Save a copy']} alignTop
          extra={<span style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.35 }}>{spaceCount
            ? `Saves ${spaceCount === 1 ? 'all your lists' : `your ${spaceCount} spaces`} to one file.`
            : 'Nothing to save yet.'}</span>}
          control={<button onClick={onExport} disabled={!spaceCount} style={{ ...BACKUP_BTN, border: `1px solid ${spaceCount ? c.text.muted : c.border}`, color: spaceCount ? c.text.primary : c.text.muted, cursor: spaceCount ? 'pointer' : 'default' }}>Save</button>} />
        <Setting onAbout={setInfo} title='Open a saved copy' about={ABOUT['Open a saved copy']} alignTop
          extra={<span style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.35 }}>Adds it back as new spaces you own.</span>}
          control={<button onClick={onImport} style={{ ...BACKUP_BTN, border: `1px solid ${c.text.muted}`, color: c.text.primary, cursor: 'pointer' }}>Open</button>} />
        <Setting onAbout={setInfo} title='Photos on this phone' about={ABOUT['Photos on this phone']}
          extra={<span style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.35 }}>{photoStatsText(photoStats)}</span>} />
      </Collapsible>
      {/* THE ROSTER IS THE SECTION, rather than a count and a Manage button opening a
          sheet. Tim: "what if we have the devices listed in rows underneath the header,
          and then we have icons for edit/remove instead of under a separate Manage
          menu?" The sheet existed when this was a dark diagnostic; now that removal and
          renaming live here it was a second tap in front of the only place a stale
          device is visible at all.
          The per-row asymmetry is a WIRE constraint, not a layout choice - see
          DeviceRow: deviceMeta is self-attested, so only your own row can be renamed. */}
      {dl?.enabled ? (
        <Collapsible title='You &amp; your devices' icon={DeviceMobile} {...sect('devices')} maxHeight={1200}>
          <p style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.4, margin: `0 0 ${sp.sm}px` }}>
            Phones signed in as you. They share your spaces and can edit them.
          </p>
          {(dl.devices || []).length
            ? (dl.devices || []).map((d) => (
                <DeviceRow key={d.writerKey} device={d} isSelf={!!(d.self || d.isThisDevice)}
                  onRename={renameThisDevice} onRemove={removeDevice} />
              ))
            : <span style={{ color: c.text.muted, fontSize: 13, fontWeight: 300 }}>Only this phone so far.</span>}
        </Collapsible>
      ) : null}
      {/* PAIRING IS ITS OWN SECTION, per Tim. It is a different job from managing the
          phones you already have, and the two directions belong together: Pair shows a
          link on THIS phone for another to consume, Link consumes one shown elsewhere.
          They read as opposites and were previously split across two rows of a roster
          section, with Pair sitting beside a Manage button it has nothing to do with. */}
      {dl?.enabled ? (
        <Collapsible title='Add a phone' icon={Link} {...sect('addPhone')} maxHeight={900}>
          <Setting onAbout={setInfo} first title='Pair a phone' about={ABOUT['Your devices']} alignTop
            extra={<span style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.35 }}>Shows a link for the other phone to open.</span>}
            control={<button onClick={pairDevice} style={{ ...BACKUP_BTN, border: `1px solid ${c.text.muted}`, color: c.text.primary, cursor: 'pointer' }}>Pair</button>} />
          <Setting onAbout={setInfo} title='Link this phone' about={ABOUT['Link this phone']} alignTop
            extra={<span style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.35 }}>Paste the link from your other phone.</span>}
            control={<button onClick={() => setLinking(true)} style={{ ...BACKUP_BTN, border: `1px solid ${c.text.muted}`, color: c.text.primary, cursor: 'pointer' }}>Link</button>} />
        </Collapsible>
      ) : null}
      <Collapsible title='Connection' icon={Broadcast} {...sect('connection')}>
        <Setting onAbout={setInfo} first title='Connect Anywhere' about={ABOUT['Connect Anywhere']}
          extra={relayStats ? <span style={{ color: c.text.muted, fontSize: 12, lineHeight: 1.35 }}>{relaySummary(relayStats, relayOn)}</span> : null}
          control={<Toggle label='Connect Anywhere' on={relayOn} onChange={toggleRelay} />} />
        <SeederBackup onAbout={setInfo} about={ABOUT['Seeder backup']} />
      </Collapsible>
      {/* CLOSING THIS DOES NOT CANCEL THE PAIRING, and that is deliberate.
          It used to call device:cancelPairing here, which made "Copy link"
          almost useless: the only reason to copy a pair link is to send it from
          another app, and doing that means leaving this screen, which killed the
          session. Found the hard way 2026-07-29 - a link copied and pasted
          seconds later never completed, and the log stopped at
          dl:pairingStarted{role:secondary} with the other phone listening to a
          topic nobody was serving.
          The session is already time-bounded by its own `expires` (~15 min) and
          the LINK is the secret, so whether this sheet is on screen changes who
          can use it not at all. Cancelling on close bought no safety and cost the
          whole copy-and-send path. */}
      <PairLinkSheet open={!!pairUrl} url={pairUrl} onClose={() => { setPairUrl(null); loadDevices() }} />
      <LinkDeviceSheet open={linking} onClose={() => setLinking(false)} onLink={linkThisDevice} />
      <TimeOfDaySheet open={pickTime} hour={reminder.hour} minute={reminder.minute}
        onClose={() => setPickTime(false)}
        onPick={(h, m) => saveReminder({ ...reminder, hour: h, minute: m })} />
            <BottomSheet open={!!info} onClose={() => setInfo(null)} title={info?.title}>
        <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.55, margin: 0 }}>{info?.body}</p>
        {info?.link ? (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: sp.base }}>
            <button onClick={() => openUrl(info.link.url)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: c.primary, fontSize: 14, fontWeight: 400 }}>
              {info.link.label}<ArrowSquareOut size={16} weight='regular' />
            </button>
          </div>
        ) : null}
      </BottomSheet>
    </FullScreen>
  )
}

// The packages in the app with the full text of their licenses, one row per license.
function LicensesSheet ({ open, onClose }) {
  const [shown, setShown] = useState(null)
  useEffect(() => { if (!open) setShown(null) }, [open])
  return (
    <BottomSheet open={open} onClose={onClose} title='Open source licenses'>
      {LICENSES.map(({ license, texts }) => {
        const isOpen = shown === license
        return (
          <div key={license} style={{ borderTop: `1px solid ${c.border}` }}>
            <button onClick={() => setShown(isOpen ? null : license)} aria-expanded={isOpen} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: sp.sm, padding: `${sp.md}px 0`, background: 'none', border: 'none', cursor: 'pointer', color: c.text.primary, fontSize: 16, fontFamily: FONT, textAlign: 'left' }}>
              <span style={{ flex: 1 }}>{license}</span>
              <span style={{ color: c.text.secondary, fontSize: 14 }}>{texts.reduce((n, t) => n + t.packages.length, 0)}</span>
              <CaretRight size={18} color={c.text.muted} style={{ flexShrink: 0, transition: 'transform 0.3s', transform: isOpen ? 'rotate(90deg)' : 'none' }} />
            </button>
            {isOpen ? texts.map((t) => (
              <div key={t.packages[0]} style={{ color: c.text.secondary, fontSize: 13, fontWeight: 300, lineHeight: 1.5, whiteSpace: 'pre-line', overflowWrap: 'anywhere', paddingBottom: sp.lg }}>
                <div style={{ color: c.text.primary, paddingBottom: sp.sm }}>{t.packages.join('\n')}</div>
                {t.text}
              </div>
            )) : null}
          </div>
        )
      })}
    </BottomSheet>
  )
}

function AboutView ({ onWallet }) {
  const [section, setSection] = useState(null)
  const [allNotes, setAllNotes] = useState(false)
  const [licenses, setLicenses] = useState(false)
  const toggle = (id) => setSection((s) => s === id ? null : id)
  // BTC is a chooser, not an auto-fire: always open the sheet, passing whether a
  // Lightning wallet is installed so it can offer the one-tap hand-off. On iOS the
  // probe only works because `lightning` is declared in LSApplicationQueriesSchemes
  // (app.json); without that, canOpenURL silently returns false for every scheme.
  async function donateBTC () {
    let can = false
    try { const r = await call('shell:canOpenURL', { url: 'lightning:test' }); can = !!r?.can } catch {}
    onWallet(can)
  }
  const P = ({ children }) => <p style={{ color: c.text.secondary, fontSize: 14, fontWeight: 300, lineHeight: 1.5, margin: `0 0 ${sp.md}px` }}>{children}</p>
  const Pill = ({ onClick, children, primary }) => <button onClick={onClick} style={{ flex: 1, padding: '10px 12px', borderRadius: r.md, border: primary ? 'none' : `1px solid ${c.text.muted}`, background: primary ? c.primary : c.surface.input, color: primary ? c.text.onPrimary : c.text.primary, fontSize: 14, cursor: 'pointer' }}>{children}</button>
  return (
    <FullScreen title='About'>
      <div style={{ textAlign: 'center', marginBottom: sp.lg }}>
        <h2 style={{ fontSize: 22, fontWeight: 400, margin: 0, color: c.text.primary }}>PearList</h2>
        <p style={{ color: c.text.muted, fontSize: 14, marginTop: sp.xs }}>No account. Nobody else can read your lists.</p>
      </div>

      <Collapsible title='How it works' open={section === 'how'} onToggle={() => toggle('how')}>
        <P>Your lists and photos live on the phones in your space. The phones sync with each other, encrypted, using peer-to-peer technology powered by Hypercore Protocol. When two phones cannot connect directly, a PeerLoom relay can pass on the encrypted data. It cannot read it and keeps nothing. You can turn it off in Settings under Connect Anywhere. If someone in your space adds a PeerLoom Seeder, it keeps an encrypted copy that it cannot read. No accounts. No subscriptions. No data collection.</P>
        <div style={{ display: 'flex' }}><Pill onClick={() => openUrl('https://pears.com/')}>Learn about P2P ↗</Pill></div>
      </Collapsible>

      <Collapsible title='Support development' open={section === 'support'} onToggle={() => toggle('support')}>
        <P>PearList is free and open source. If you receive value from it, please consider returning value.</P>
        <div style={{ display: 'flex', gap: sp.sm }}>
          <Pill primary onClick={donateBTC}>⚡ BTC ⚡</Pill>
          <Pill onClick={() => openUrl(BUYMEACOFFEE_URL)}>$ USD $</Pill>
        </div>
      </Collapsible>

      <Collapsible title='Learn about Bitcoin' open={section === 'btc'} onToggle={() => toggle('btc')}>
        <P>New to Bitcoin? The Satoshi Nakamoto Institute has a free, concise crash course explaining how Bitcoin works and why it matters.</P>
        <div style={{ display: 'flex' }}><Pill onClick={() => openUrl('https://nakamotoinstitute.org/crash-course/')}>Bitcoin Crash Course ↗</Pill></div>
      </Collapsible>

      <Collapsible title='Share the app' open={section === 'share'} onToggle={() => toggle('share')}>
        <P>Know someone who'd want a private way to share lists with their household? Share PearList with them.</P>
        <div style={{ display: 'flex' }}><Pill onClick={() => call('shell:share', { title: 'PearList', text: 'Check out PearList, an app for shared lists. No account, and nobody else can read your lists.\n\nhttps://peerloomllc.com/pearlist/' })}>Share PearList</Pill></div>
      </Collapsible>

      <Collapsible title='Contact' open={section === 'contact'} onToggle={() => toggle('contact')}>
        <div style={{ display: 'flex', gap: sp.sm }}>
          <Pill onClick={() => openUrl('mailto:peerloomllc@proton.me?subject=%5BPearList%5D%20Feedback')}>Email</Pill>
          <Pill onClick={() => openUrl('https://github.com/peerloomllc/pearlist/issues')}>Issue</Pill>
        </div>
      </Collapsible>

      <button onClick={() => setLicenses(true)} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: sp.base, background: c.surface.elevated, border: 'none', borderRadius: r.lg, cursor: 'pointer', color: c.text.primary, fontSize: 16, fontWeight: 400, fontFamily: FONT }}>
        Open source licenses
        <CaretRight size={18} color={c.text.muted} style={{ flexShrink: 0 }} />
      </button>

      <p style={{ textAlign: 'center', color: c.text.muted, fontSize: 13, marginTop: sp.lg }}>
        v{APP_VERSION} · <button onClick={() => setAllNotes(true)} style={{ background: 'none', border: 'none', padding: '8px 4px', color: c.primary, fontSize: 13, fontFamily: FONT, cursor: 'pointer' }}>What's new</button>
      </p>
      {allNotes ? <WhatsNewModal all onClose={() => setAllNotes(false)} /> : null}
      <LicensesSheet open={licenses} onClose={() => setLicenses(false)} />
    </FullScreen>
  )
}

// Copyable address row: monospaced value + a Copy button that flashes "Copied".
// Copies route through the shell (shell:clipboard) because navigator.clipboard is
// unreliable in the about:blank WebView. Shared height keeps it aligned with the
// buttons and wallet rows in the donation sheet.
function CopyField ({ value, hint }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      const res = await call('shell:clipboard', { text: value })
      if (res?.ok !== false) {
        haptic('light')
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      }
    } catch {}
  }
  return (
    <div>
      <div style={{
        display: 'flex', alignItems: 'center', gap: sp.sm,
        background: c.surface.card, border: `1px solid ${c.border}`,
        borderRadius: r.lg, padding: `0 ${sp.md}px`,
        minHeight: DONATE_OPTION_MIN_H, boxSizing: 'border-box',
      }}>
        <span style={{
          flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          fontFamily: MONO, fontSize: 13, color: c.text.primary,
        }}>{value}</span>
        <button onClick={copy} style={{
          flexShrink: 0, background: 'transparent', border: 'none', cursor: 'pointer',
          fontFamily: FONT, fontSize: 13, fontWeight: 400,
          color: copied ? c.success : c.primary,
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
        }}>
          {copied ? <><CheckCircle size={14} weight='fill' /> Copied</> : 'Copy'}
        </button>
      </div>
      {hint && (
        <p style={{ fontSize: 13, fontWeight: 300, color: c.text.muted, margin: `${sp.xs}px 0 0`, lineHeight: 1.5, textAlign: 'center' }}>{hint}</p>
      )}
    </div>
  )
}

// BTC donation chooser. Reached from About -> Support development -> BTC. Always
// a chooser (never auto-fires): if a Lightning wallet is detected it offers a
// one-tap hand-off; otherwise the copy/QR alternatives plus a wallet-install
// list are the whole sheet. Fiat is the separate USD button, so this is BTC-only.
function LightningWalletModal ({ open, detected = false, onClose }) {
  const body = { fontSize: 14, fontWeight: 300, color: c.text.secondary, lineHeight: 1.7 }
  const secLabel = { fontSize: 13, fontWeight: 400, color: c.text.secondary, margin: `${sp.lg}px 0 ${sp.sm}px`, textAlign: 'center' }
  const caption = { fontSize: 13, fontWeight: 300, color: c.text.muted, lineHeight: 1.5, textAlign: 'center' }
  const primaryBtn = {
    width: '100%', padding: `${sp.md}px ${sp.base}px`,
    minHeight: DONATE_OPTION_MIN_H, boxSizing: 'border-box',
    background: c.primary, color: c.text.onPrimary,
    border: 'none', borderRadius: r.lg, cursor: 'pointer',
    fontFamily: FONT, fontSize: 15, fontWeight: 400,
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: sp.sm,
  }
  return (
    <BottomSheet open={open} onClose={onClose} label='Bitcoin Lightning'>
      <div style={{ fontSize: 18, fontWeight: 400, color: c.text.primary, marginBottom: sp.xs + 2, textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: sp.sm, fontFamily: FONT }}>
        <Lightning size={18} weight='thin' /> Bitcoin Lightning <Lightning size={18} weight='thin' />
      </div>
      <p style={{ ...body, marginBottom: sp.base, textAlign: 'center' }}>
        Support PearList with Bitcoin over Lightning (fast and
        low-fee){BTC_ONCHAIN_ADDRESS ? ' or on-chain' : ''}.
      </p>

      {detected && (
        <>
          <button onClick={() => { openUrl('lightning:' + LIGHTNING_ADDRESS); onClose() }} style={primaryBtn}>
            <Lightning size={16} weight='fill' /> Open in your Lightning wallet <Lightning size={16} weight='fill' />
          </button>
          <p style={{ ...body, textAlign: 'center', margin: `${sp.base}px 0 0` }}>or use another method:</p>
        </>
      )}

      <p style={{ ...secLabel, marginTop: detected ? sp.base : sp.md }}>Lightning address</p>
      <CopyField value={LIGHTNING_ADDRESS} hint='Paste into any Lightning, ecash or web wallet.' />

      <div style={{ marginTop: sp.base }}>
        <button onClick={() => { openUrl(STRIKE_TIP_URL); onClose() }} style={primaryBtn}>
          <Lightning size={16} weight='fill' /> Show a QR / pay in a browser <Lightning size={16} weight='fill' />
        </button>
        <p style={{ ...caption, margin: `${sp.xs}px 0 0` }}>Scan from another device or on desktop.</p>
      </div>

      {BTC_ONCHAIN_ADDRESS && (
        <>
          <p style={secLabel}>On-chain Bitcoin</p>
          <CopyField value={BTC_ONCHAIN_ADDRESS} hint='On-chain BTC. Higher fees, so Lightning is cheaper for small tips.' />
        </>
      )}

      {!detected && (
        <>
          <p style={{ ...body, textAlign: 'center', margin: `${sp.lg}px 0 ${sp.sm}px` }}>
            Don't have a Lightning wallet?
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: sp.sm + 2 }}>
            {LIGHTNING_WALLETS.map((w) => (
              <button key={w.name} onClick={() => openUrl(w.url)} style={{
                background: c.surface.card, border: `1px solid ${c.border}`,
                borderRadius: r.lg, padding: `${sp.sm + 2}px ${sp.base}px`,
                minHeight: DONATE_OPTION_MIN_H, boxSizing: 'border-box',
                display: 'flex', alignItems: 'center', gap: sp.md,
                cursor: 'pointer', width: '100%', textAlign: 'left',
                fontFamily: FONT,
              }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 400, color: c.text.primary }}>{w.name}</div>
                  <div style={{ fontSize: 12, fontWeight: 300, color: c.text.muted }}>{w.desc}</div>
                </div>
                <ArrowSquareOut size={14} weight='thin' color={c.text.muted} />
              </button>
            ))}
          </div>
          <p style={{ ...body, textAlign: 'center', marginTop: sp.base, marginBottom: 0 }}>
            After installing, return here and tap BTC again.
          </p>
        </>
      )}
    </BottomSheet>
  )
}

// Quick quantity stepper shown right after adding an item to a grocery list.
// Starts at the quantity that was typed ("milk x2"), or 1.
// Grocery quantity step. The item is added only when this closes - via Done OR a
// backdrop dismiss - both routed through a single guarded commit so the row is
// never added twice and always lands after the sheet is gone.
function QtySheet ({ open, start = 1, onCommit }) {
  const [qty, setQty] = useState(1)
  const committed = useRef(false)
  useEffect(() => { if (open) { setQty(start); committed.current = false } }, [open])
  const commit = () => { if (committed.current) return; committed.current = true; onCommit(qty) }
  const stepBtn = { width: 48, height: 48, borderRadius: r.md, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.text.primary, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }
  return (
    <BottomSheet open={open} onClose={commit} title='How many?'>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: sp.lg, margin: `${sp.sm}px 0 ${sp.lg}px` }}>
        <button onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label='Decrease' style={stepBtn}><Minus size={22} weight='bold' /></button>
        <span style={{ fontFamily: MONO, fontSize: 28, color: c.text.primary, minWidth: 56, textAlign: 'center' }}>{qty}</span>
        <button onClick={() => setQty((q) => q + 1)} aria-label='Increase' style={stepBtn}><Plus size={22} weight='bold' /></button>
      </div>
      <Button onClick={commit}>Done</Button>
    </BottomSheet>
  )
}

// Edit one item: its text, quantity, note, link, assignee and aisle/section.
// `noun` labels the grouping field for the list kind ('aisle' for groceries,
// 'section' otherwise); onSave commits, onDelete removes.
// Both label columns in the item sheet share this width, so "Remind" and
// "Repeats" - different lengths - still line their input boxes up on the same
// left edge.
const FIELD_LABEL_W = 74
const WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const REPEAT_STEP = { width: 44, height: 44, flexShrink: 0, borderRadius: '50%', border: `1px solid ${c.edge}`, background: c.surface.input, color: c.text.primary, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }

// The row stores an absolute epoch, and the picker deals in the same, so a
// reminder set by someone in another timezone fires at the same INSTANT
// everywhere - what a household wants, rather than a floating local time nobody
// asked for. This is only how that instant reads to a person.
function whenLabel (ms) {
  const d = describeWhen(ms, Date.now())
  return d ? `${d.day}, ${d.time}` : 'Never'
}

// The photo part of the item sheet. Changes apply at once, like an avatar, so a
// photo is never lost to closing the sheet without pressing Save.
function ItemPhotoField ({ groupId, item, onView, onChanged }) {
  const camRef = useRef(null)
  const libRef = useRef(null)
  const [photo, setPhoto] = useState(item?.photo || null)
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState(null)
  const [menu, setMenu] = useState(false)
  useEffect(() => { setPhoto(item?.photo || null); setBusy(false); setHint(null); setMenu(false) }, [item?.id, item?.photo?.hash])
  const shown = item ? { ...item, photo } : null
  const thumb = useItemPhoto(groupId, photo ? shown : null, 'thumb')

  async function takePhoto () {
    // On Android the WebView's camera input silently does nothing without the
    // CAMERA permission, so the shell asks for it first. Measured 2026-09-23.
    let r = { camera: true }
    try { r = await call('shell:osScreen', { camera: true }) } catch {}
    if (r && r.camera === false) { cameraBlocked(PICK_INSTEAD); return }
    // Right after the permission prompt the WebView will not open the camera: the
    // tap that started this has expired, and it opens a chooser only inside one.
    // Measured on the emulator 2026-09-23. Ask for one more tap instead of failing
    // silently.
    if (r && r.prompted) { setHint('Camera allowed. Tap Take photo again.'); return }
    setHint(null); setMenu(false)
    camRef.current?.click()
  }
  async function onFile (e) {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file || !item) return
    setBusy(true)
    try {
      const prepared = await prepareItemPhoto(file)
      const res = await call('item:setPhoto', { groupId, listId: item.listId, itemId: item.id, ...prepared })
      cachePhotoUrl(res.photo.hash, 'full', prepared.photo)
      cachePhotoUrl(res.photo.hash, 'thumb', prepared.thumb)
      setPhoto(res.photo)
      onChanged?.()
    } catch (err) { fail('Could not add that photo', err) }
    setBusy(false)
  }
  async function remove () {
    const ok = await askConfirm({ title: 'Remove photo?', message: 'Everyone in this space will stop seeing it.', confirmLabel: 'Remove', danger: true })
    if (!ok) return
    setBusy(true)
    try { await call('item:setPhoto', { groupId, listId: item.listId, itemId: item.id, photo: null }); setPhoto(null); onChanged?.() }
    catch (err) { fail('Could not remove the photo', err) }
    setBusy(false)
  }

  function choosePhoto () { setHint(null); setMenu(false); openFilePicker(libRef) }
  function view () { setMenu(false); onView?.(shown) }

  // Everything lives in a small menu so the sheet stays its old height: before this
  // the preview and its buttons pushed Save and Delete off the bottom of the TCL.
  const opt = { display: 'flex', alignItems: 'center', gap: sp.md, width: '100%', padding: '14px 4px', background: 'none', border: 'none', borderTop: `1px solid ${c.divider}`, color: c.text.primary, fontSize: 16, fontWeight: 300, fontFamily: FONT, cursor: 'pointer', textAlign: 'left' }
  return (
    <>
      <button onClick={() => { if (!busy) { setHint(null); setMenu(true) } }} disabled={busy} aria-label={photo ? 'Photo options' : 'Add photo'}
        style={{ width: 48, flexShrink: 0, alignSelf: 'stretch', padding: 0, border: `1px solid ${c.edge}`, borderRadius: r.md, background: c.surface.input, overflow: 'hidden', cursor: busy ? 'default' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.text.muted, opacity: busy ? 0.5 : 1 }}>
        {busy ? <Spinner size={20} />
          : photo ? (thumb ? <img src={thumb} alt='' style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} /> : <ImageIcon size={22} weight='regular' />)
          : <Camera size={22} weight='regular' />}
      </button>
      <input ref={camRef} type='file' accept='image/*' capture='environment' style={{ display: 'none' }} onChange={onFile} />
      <input ref={libRef} type='file' accept='image/*' style={{ display: 'none' }} onChange={onFile} />
      <BottomSheet open={menu} onClose={() => setMenu(false)} title={photo ? 'Photo' : 'Add a photo'}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {photo ? <button onClick={view} style={{ ...opt, borderTop: 'none' }}><ImageIcon size={20} weight='regular' />View full screen</button> : null}
          <button onClick={takePhoto} style={photo ? opt : { ...opt, borderTop: 'none' }}><Camera size={20} weight='regular' />{photo ? 'Retake' : 'Take photo'}</button>
          {hint ? <span style={{ color: c.text.secondary, fontSize: 13, padding: '0 4px 10px 36px' }}>{hint}</span> : null}
          <button onClick={choosePhoto} style={opt}><ImageIcon size={20} weight='regular' />{photo ? 'Replace from photos' : 'Choose photo'}</button>
          {photo ? <button onClick={() => { setMenu(false); remove() }} style={{ ...opt, color: c.error }}><Trash size={20} weight='regular' />Remove photo</button> : null}
        </div>
      </BottomSheet>
    </>
  )
}

function ItemSheet ({ open, item, groupId, onViewPhoto, onPhotoChanged, kind, noun = 'aisle', builtins = aisles.AISLES, customAisles, members, selfPubkey, onClose, onSave, onDelete, mates = [], crews = [], onToggleCopy }) {
  const [text, setText] = useState('')
  const [qty, setQty] = useState(1)
  // Everyone the item is given to (GH #276). One person is a plain assignment;
  // two or more make one copy each (src/crews.js).
  const [assignees, setAssignees] = useState([])
  const [startAssignees, setStartAssignees] = useState([])
  const [note, setNote] = useState('')
  const [url, setUrl] = useState('')
  const [category, setCategory] = useState(null)
  const [catTouched, setCatTouched] = useState(false)
  const [picking, setPicking] = useState(false)
  const [pickingAisle, setPickingAisle] = useState(false)
  const [remindAt, setRemindAt] = useState(null)
  // Repeats: `mode` is what the picker shows. 'every' and 'days' are the finer
  // schedules (proposals/2026-10-31-more-repeat-schedules.md); each is stored as a
  // plain repeat plus a refinement, see repeatPatch below.
  const [mode, setMode] = useState('')
  const [every, setEvery] = useState(2)
  const [unit, setUnit] = useState('weekly')
  const [days, setDays] = useState([1, 2, 3, 4, 5])
  const [pickWhen, setPickWhen] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (open && item) { setText(item.text || ''); setQty(item.qty || 1); { const a = mates.length > 1 ? mates.map((r) => r.assignee).filter(Boolean) : (item.assignee ? [item.assignee] : []); setAssignees(a); setStartAssignees(a) } setNote(item.note || ''); setUrl(item.url || ''); setCategory(item.category || null); setCatTouched(false); setPicking(false); setPickingAisle(false); setPickWhen(false); setSaving(false); setRemindAt(typeof item.remindAt === 'number' ? item.remindAt : null); loadRepeat(item) } }, [open, item])
  function loadRepeat (it) {
    const sched = scheduleOf(it)
    if (sched && sched.every > 1) { setMode('every'); setEvery(sched.every); setUnit(sched.kind) } else if (sched && sched.days) { setMode('days'); setDays(sched.days) } else setMode(sched ? sched.kind : '')
  }
  if (!item) return null
  const repeatPatch = mode === 'every' ? { repeat: unit, every }
    : mode === 'days' ? (days.length && days.length < 7 ? { repeat: 'daily', days } : { repeat: 'daily' })
      : { repeat: mode || null }
  const repeat = repeatPatch.repeat || ''
  const draftSched = repeat ? { kind: repeat, every: repeatPatch.every || 1, days: repeatPatch.days || null, from: 0 } : null
  const savedSched = scheduleOf(item)
  const sameSchedule = !!draftSched && !!savedSched && draftSched.kind === savedSched.kind &&
    draftSched.every === savedSched.every && String(draftSched.days) === String(savedSched.days)
  // A repeating reminder's stored time is its FIRST ring, which may be long past.
  // Show the next one instead (src/repeatTime.js).
  const shownAt = remindAt && draftSched ? (nextOccurrence(remindAt, draftSched, Date.now()) ?? remindAt) : remindAt
  const isGrocery = kind === 'grocery'
  const nounLabel = noun.charAt(0).toUpperCase() + noun.slice(1) // "Aisle" / "Section"
  return (
    <>
      <BottomSheet open={open} onClose={onClose} title='Edit item'>
        <div style={{ display: 'flex', flexDirection: 'column', gap: sp.md }}>
          <div style={{ display: 'flex', gap: sp.sm, alignItems: 'stretch' }}>
            {kind !== 'note' ? <ItemPhotoField groupId={groupId} item={item} onView={onViewPhoto} onChanged={onPhotoChanged} /> : null}
            <div style={{ flex: 1, minWidth: 0 }}><Field value={text} onChange={setText} placeholder='Item' /></div>
          </div>
          {/* Quantity is a grocery notion; chores/to-dos/generic lists have no use
              for it, so the stepper is grocery-only (the qty value is preserved). */}
          {isGrocery ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: sp.md }}>
              <span style={{ color: c.text.secondary, fontSize: 14, width: 70 }}>Quantity</span>
              <button onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label='Decrease' style={{ width: 44, height: 44, borderRadius: r.md, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.text.primary, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Minus size={18} weight='bold' /></button>
              <span style={{ fontFamily: MONO, fontSize: 16, color: c.text.primary, minWidth: 24, textAlign: 'center' }}>{qty}</span>
              <button onClick={() => setQty((q) => q + 1)} aria-label='Increase' style={{ width: 44, height: 44, borderRadius: r.md, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.text.primary, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Plus size={18} weight='bold' /></button>
            </div>
          ) : null}
          <button onClick={() => setPicking(true)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: sp.md, padding: '12px 14px', background: c.surface.input, border: `1px solid ${c.edge}`, borderRadius: r.md, cursor: 'pointer' }}>
            <span style={{ color: c.text.secondary, fontSize: 14 }}>Assigned to</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: sp.sm, color: c.text.primary, fontSize: 15 }}>
              {assignees.length ? <AvatarStack keys={assignees} members={members} /> : null}
              {assignees.length > 1 ? `${assignees.length} people` : memberLabel(members, assignees[0] || null, selfPubkey)}
              <CaretRight size={16} color={c.text.muted} weight='regular' />
            </span>
          </button>
          {/* Each person's own tick on a chore given to several people. */}
          {mates.length > 1 ? (
            <div style={{ display: 'flex', flexDirection: 'column', background: c.surface.input, border: `1px solid ${c.edge}`, borderRadius: r.md, padding: `0 ${sp.md}px` }}>
              {[...mates].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).map((row, i) => (
                <div key={row.id} style={{ display: 'flex', alignItems: 'center', gap: sp.md, padding: `${sp.sm}px 0`, borderTop: i ? `1px solid ${c.divider}` : 'none' }}>
                  <AssigneeAvatar pubkey={row.assignee} members={members} size={26} />
                  <span style={{ ...TWO_LINES, flex: 1, color: row.checked ? c.text.muted : c.text.primary, fontSize: 15, fontWeight: 300 }}>{memberLabel(members, row.assignee, selfPubkey)}</span>
                  <button onClick={() => onToggleCopy?.(row)} data-haptic={row.checked ? 'light' : 'success'} role='checkbox' aria-checked={!!row.checked} aria-label={memberLabel(members, row.assignee, selfPubkey)} style={{ margin: `-2px -${sp.md}px -2px 0`, padding: 0, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><TickCircle on={!!row.checked} size={26} /></button>
                </div>
              ))}
            </div>
          ) : null}
          <button onClick={() => setPickingAisle(true)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: sp.md, padding: '12px 14px', background: c.surface.input, border: `1px solid ${c.edge}`, borderRadius: r.md, cursor: 'pointer' }}>
            <span style={{ color: c.text.secondary, fontSize: 14 }}>{nounLabel}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: sp.sm, color: c.text.primary, fontSize: 15 }}>
              {category || (isGrocery ? aisles.FALLBACK : 'None')}
              <CaretRight size={16} color={c.text.muted} weight='regular' />
            </span>
          </button>
          {/* One reminder, one instant. No snooze: whoever the item is assigned to
              is who gets it (falling back to the list's assignee, then its
              creator), so exactly one phone rings. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: sp.sm }}>
            <span style={{ color: c.text.secondary, fontSize: 14, width: FIELD_LABEL_W, flexShrink: 0 }}>Remind</span>
            <button onClick={() => setPickWhen(true)} aria-label='Reminder time'
              style={{ flex: 1, minWidth: 0, padding: '10px 12px', textAlign: 'left', background: c.surface.input, color: remindAt ? c.text.primary : c.text.muted, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 15, fontWeight: 300, fontFamily: FONT, cursor: 'pointer' }}>
              {remindAt ? whenLabel(shownAt) : 'Never'}
            </button>
            {remindAt ? <button onClick={() => setRemindAt(null)} aria-label='Clear reminder' style={{ width: 46, flexShrink: 0, height: 42, borderRadius: r.md, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.error, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Trash size={18} weight='regular' /></button> : null}
          </div>
          {remindAt && !repeat && remindAt <= Date.now()
            ? <span style={{ color: c.error, fontSize: 12, marginTop: -6 }}>That time has already passed, so nothing would fire. Pick a later one.</span>
            : null}
          {/* A chore that comes back. Nothing resets it on a timer: checking it off
              records WHEN, and whether it is open now is worked out from that at
              read time (proposals/2026-07-27-recurring-chores.md). */}
          <div style={{ display: 'flex', alignItems: 'center', gap: sp.sm }}>
            <span style={{ color: c.text.secondary, fontSize: 14, width: FIELD_LABEL_W, flexShrink: 0 }}>Repeats</span>
            <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label='Repeats'
              style={{ flex: 1, minWidth: 0, padding: '10px 12px', background: c.surface.input, color: repeat ? c.text.primary : c.text.muted, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, fontWeight: 300, fontFamily: FONT, outline: 'none' }}>
              <option value=''>Never</option>
              <option value='daily'>Every day</option>
              <option value='weekly'>Every week</option>
              <option value='monthly'>Every month</option>
              <option value='every'>Every few days, weeks or months</option>
              <option value='days'>On certain days</option>
            </select>
          </div>
          {mode === 'every' ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: sp.sm, marginTop: -6 }}>
              <span style={{ color: c.text.secondary, fontSize: 14, width: FIELD_LABEL_W, flexShrink: 0 }}>Every</span>
              <button onClick={() => setEvery((n) => Math.max(2, n - 1))} aria-label='Fewer' style={REPEAT_STEP}><Minus size={16} weight='bold' /></button>
              <span style={{ minWidth: 22, textAlign: 'center', color: c.text.primary, fontSize: 15 }}>{every}</span>
              <button onClick={() => setEvery((n) => Math.min(99, n + 1))} aria-label='More' style={REPEAT_STEP}><Plus size={16} weight='bold' /></button>
              <select value={unit} onChange={(e) => setUnit(e.target.value)} aria-label='Repeat unit'
                style={{ flex: 1, minWidth: 0, padding: '8px 10px', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, fontFamily: FONT }}>
                <option value='daily'>days</option>
                <option value='weekly'>weeks</option>
                <option value='monthly'>months</option>
              </select>
            </div>
          ) : null}
          {mode === 'days' ? (
            <div role='group' aria-label='Repeat on' style={{ display: 'flex', justifyContent: 'space-between', gap: 2, marginTop: -6 }}>
              {WEEKDAY_LETTERS.map((letter, d) => {
                const on = days.includes(d)
                return (
                  <button key={d} aria-pressed={on} aria-label={WEEKDAY_NAMES[d]}
                    onClick={() => setDays((cur) => on ? cur.filter((x) => x !== d) : [...cur, d].sort((x, y) => x - y))}
                    style={{ width: 44, height: 44, flexShrink: 1, minWidth: 0, borderRadius: '50%', border: `1px solid ${on ? c.primary : c.edge}`, background: on ? c.primary : c.surface.input, color: on ? c.text.onPrimary : c.text.secondary, fontSize: 13, fontFamily: FONT, cursor: 'pointer', padding: 0 }}>{letter}</button>
                )
              })}
            </div>
          ) : null}
          {/* Only worth saying when it is closed: an open chore is due NOW. */}
          {sameSchedule && item.checked && item.nextDueAt
            ? <span style={{ color: c.text.muted, fontSize: 12, marginTop: -6 }}>Done for now. Back on {new Date(item.nextDueAt).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}.</span>
            : null}
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder='Notes (optional)' rows={2} maxLength={2000}
            style={{ width: '100%', padding: '12px 14px', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, fontWeight: 300, fontFamily: FONT, outline: 'none', resize: 'vertical', minHeight: 44 }} />
          <div style={{ display: 'flex', gap: sp.sm }}>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder='Link (optional, e.g. store page)' inputMode='url' autoCapitalize='none' autoCorrect='off'
              style={{ flex: 1, minWidth: 0, padding: '12px 14px', background: c.surface.input, color: c.text.primary, border: `1px solid ${c.edge}`, borderRadius: r.md, fontSize: 16, fontWeight: 300, fontFamily: FONT, outline: 'none' }} />
            {url.trim() ? <button onClick={() => openUrl(url.trim().match(/^https?:\/\//i) ? url.trim() : 'https://' + url.trim())} aria-label='Open link' style={{ width: 46, flexShrink: 0, borderRadius: r.md, border: `1px solid ${c.edge}`, background: c.surface.input, color: c.accent, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><LinkIcon /></button> : null}
          </div>
          <Button disabled={saving || !text.trim()} style={{ opacity: saving || !text.trim() ? 0.5 : 1 }} onClick={async () => {
            if (saving || !text.trim()) return
            setSaving(true)
            try {
              await onSave({ text: text.trim(), qty, assignees, assigneesChanged: [...assignees].sort().join() !== [...startAssignees].sort().join(), note: note.trim(), url: url.trim(), category, catTouched, remindAt, repeat, every: repeatPatch.every, days: repeatPatch.days, repeatChanged: !(sameSchedule || (!draftSched && !savedSched)) })
            } finally { setSaving(false) }
          }}>{saving ? 'Saving…' : 'Save'}</Button>
          <Button variant='danger' disabled={saving} style={{ opacity: saving ? 0.5 : 1 }} onClick={onDelete}>Delete item</Button>
        </div>
      </BottomSheet>
      <WhenSheet open={pickWhen} value={shownAt} onClose={() => setPickWhen(false)}
        onPick={(ms) => setRemindAt(ms)} onClear={() => setRemindAt(null)} />
      <MultiAssigneePickerSheet open={picking} onClose={() => setPicking(false)} members={members} selfPubkey={selfPubkey} current={assignees} crews={crews} onDone={setAssignees} />
      <AislePickerSheet open={pickingAisle} onClose={() => setPickingAisle(false)} noun={noun} builtins={builtins} current={category} custom={customAisles} onPick={(a) => { setCategory(a); setCatTouched(true) }} />
    </>
  )
}
