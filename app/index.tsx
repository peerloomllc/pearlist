// PearList shell: hosts the Bare worklet (P2P backend) and the WebView UI, and
// bridges IPC between them. No custom native code - the worklet and WebView are
// pure RN libraries. Mirrors PearCircle's shell minus the location stack; adds
// WebView camera permission for the in-WebView QR scanner.

import { useEffect, useRef, useState } from 'react'
import { View, Platform, Share, StatusBar, BackHandler, AppState, PermissionsAndroid, Appearance, PixelRatio, useWindowDimensions } from 'react-native'
import { WebView } from 'react-native-webview'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Worklet } from 'react-native-bare-kit'
import b4a from 'b4a'
import { Asset } from 'expo-asset'
import * as FileSystem from 'expo-file-system/legacy'
import * as Device from 'expo-device'
import * as Linking from 'expo-linking'
import * as Haptics from 'expo-haptics'
import * as Clipboard from 'expo-clipboard'
import * as DocumentPicker from 'expo-document-picker'
import * as Sharing from 'expo-sharing'
import * as SecureStore from 'expo-secure-store'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'
import { requestLocalNetworkPermission } from '../modules/local-network'
import { startBackgroundSync, stopBackgroundSync, bgSyncSupported, clockOffset } from '../modules/bg-sync'
import { terminateWebViewRenderer } from '../modules/webview-recovery'
import { saveTextFile, saveFileSupported } from '../modules/save-file'
import { takeShared, onShared } from '../modules/share-intent'
import { excludeFromBackup } from '../modules/backup-exclusion'
import { uuid } from 'expo-modules-core'

// --- local notifications (assignment + join + completion; ON by default) ----
// Policy: assignment + join + chore-completion, LOCAL (no server/push), ON by
// default (permission requested on first run; user can turn it off in Profile).
// The worklet emits notify:* when it applies a fresh peer change; the shell
// raises an OS notification if the user has it enabled.
//
// This handler decides what a notification does WHILE THE APP IS FOREGROUND. The
// two kinds need opposite answers:
//
// - Peer notifications (assigned / joined / completed) suppress the OS banner,
//   because the WebView draws its own in-app banner for them. Two banners for one
//   event is worse than one.
// - REMINDERS must show. Nothing draws an in-app banner for them, so suppressing
//   the OS one means the reminder is filed silently into Notification Center and
//   the user sees NOTHING. That is exactly what happened on the iPhone
//   (2026-07-27): the reminder fired correctly and was invisible because the app
//   happened to be open. It looked like "reminders do not work on iOS" and was
//   really this line. It passed on Android only because that test backgrounded
//   the app first.
//
// `data.reminder` is set by refreshDailyReminder and refreshItemReminders.
Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    const isReminder = (n?.request?.content?.data as any)?.reminder === true
    return {
      shouldShowBanner: isReminder,
      shouldShowList: true,
      shouldPlaySound: isReminder,
      shouldSetBadge: false,
    }
  },
})

// Bumped from 'reminder' when the importance went DEFAULT -> HIGH; see
// ensureNotifPermission for why that needs a new id rather than an edit.
const REMINDER_CHANNEL = 'reminders'
const NOTIF_KEY = 'pearlist:notifications'
let _notifEnabled = false
let _notifSetExplicitly = false
let _notifLoadPromise: Promise<boolean> | null = null
// _notifEnabled is what the person chose. The switch is only on while the phone allows
// notifications too, so it comes back by itself when they are allowed again.
const notifActive = async () => _notifEnabled && (await Notifications.getPermissionsAsync()).status === 'granted'
async function loadNotifEnabled () {
  if (_notifLoadPromise) return _notifLoadPromise
  _notifLoadPromise = (async () => {
    let stored: string | null = null
    try { stored = await AsyncStorage.getItem(NOTIF_KEY) } catch { stored = null }
    if (_notifSetExplicitly) return _notifEnabled
    if (stored === null) {
      // On by default: on first run request the OS permission. Persist the choice so
      // a later explicit toggle-off is honored and we never re-prompt on our own.
      try {
        await ensureNotifPermission()
        if (_notifSetExplicitly) return _notifEnabled
        _notifEnabled = true
        await AsyncStorage.setItem(NOTIF_KEY, '1')
      } catch { if (!_notifSetExplicitly) _notifEnabled = false }
    } else {
      _notifEnabled = stored === '1'
    }
    // The single most useful line when "reminders do not work": everything else in
    // the feature is gated on this, and a stored '0' from some long-past first run
    // is invisible and never re-prompts.
    try {
      const os = (await Notifications.getPermissionsAsync()).status
      remindLog(`notifications enabled=${_notifEnabled} (stored=${stored ?? 'unset'}, OS=${os})`)
    } catch {}
    return _notifEnabled
  })()
  return _notifLoadPromise
}
async function ensureNotifPermission () {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('assignment', {
      name: 'Item assignments', importance: Notifications.AndroidImportance.DEFAULT,
      description: 'When someone assigns you an item',
    })
    await Notifications.setNotificationChannelAsync('membership', {
      name: 'Space membership', importance: Notifications.AndroidImportance.DEFAULT,
      description: 'When someone joins a space',
    })
    await Notifications.setNotificationChannelAsync('completion', {
      name: 'Completed items', importance: Notifications.AndroidImportance.DEFAULT,
      description: 'When someone completes an item on a list you oversee',
    })
    // Its own channel so reminders can be muted without muting the alerts that
    // follow something a person actually did. Carries both the daily nudge and
    // per-item reminders: they are the same kind of interruption to a user.
    //
    // HIGH, not DEFAULT, and on a NEW id. A DEFAULT-importance channel posts to
    // the shade with no heads-up banner, so a reminder the user explicitly asked
    // for at 4:44 arrived silently and looked like it had not fired at all
    // (measured on the Pixel 2026-07-27: it posted, importance=3, no banner). A
    // reminder is a time-critical alert the user set themselves; it should
    // interrupt. The id changes because Android channels are IMMUTABLE once
    // created - setNotificationChannelAsync can LOWER an importance but never
    // raise it - so the old one is deleted and replaced rather than edited.
    await Notifications.deleteNotificationChannelAsync('reminder').catch(() => {})
    await Notifications.setNotificationChannelAsync(REMINDER_CHANNEL, {
      name: 'Reminders', importance: Notifications.AndroidImportance.HIGH,
      description: 'The daily nudge, and reminders you set on individual items',
    })
  }
  const s = await Notifications.getPermissionsAsync()
  if (s.status !== 'granted') await Notifications.requestPermissionsAsync()
}
// --- background sync opt-in (Android foreground service; default ON) --------
const BGSYNC_KEY = 'pearlist:bgsync'
async function bgSyncEnabled (): Promise<boolean> {
  if (!bgSyncSupported) return false
  try { const v = await AsyncStorage.getItem(BGSYNC_KEY); return v === null ? true : v === '1' } catch { return true }
}

function fireNotify (channelId: string, title: string, body: string, data?: any) {
  if (!_notifEnabled) return
  Notifications.scheduleNotificationAsync({
    content: { title, body, data: data || {}, ...(Platform.OS === 'android' ? { channelId } : {}) },
    trigger: null, // deliver now
  }).catch(() => {})
}

// Everything the reminder paths decide, on one greppable tag. These run rarely
// (launch, foreground, background, after a write), so the noise is negligible and
// the payoff is real: the whole feature is invisible when it misbehaves, and
// "scheduled / not scheduled / refused" is the only question worth answering.
// Reachable on a RELEASE build via `adb logcat` and
// `xcrun simctl spawn <udid> log stream`, which is the point.
const _remindLines: string[] = []
// Boot-path problems share the reminder log's file, because the question they
// answer is the same one: the app did something invisible and nobody can tell
// what. Pullable with scripts/pull-reminder-log.sh.
function bootLog (msg: string) { remindLog('BOOT ' + msg) }


function remindLog (msg: string) {
  const line = new Date().toISOString() + ' ' + msg
  console.warn('[reminders] ' + msg)
  // ALSO to a file. RN's console.warn does NOT reach os_log on a Release iOS
  // build, so on the one platform where this feature is hardest to observe the
  // console is useless. Same trick the pairing trace already uses; pull it with
  // scripts/pull-reminder-log.sh. Bounded, so it can never grow without limit.
  _remindLines.push(line)
  if (_remindLines.length > 200) _remindLines.splice(0, _remindLines.length - 200)
  FileSystem.writeAsStringAsync(FileSystem.documentDirectory + 'reminder-log.txt', _remindLines.join('\n') + '\n').catch(() => {})
}

// --- daily reminder (P1 of proposals/2026-07-27-reminder-notifications.md) ---
//
// Unlike every other notification here, this one is TIME-triggered: it is handed
// to the OS in advance and the OS delivers it whether or not our process exists.
// That is why it works on iOS, where the peer-driven notifications cannot (see
// DECISIONS 2026-07-07). Nothing crosses the wire, nothing wakes the worklet.
//
// Device-local like the notification and bg-sync toggles. NOT synced: syncing it
// would mean one member's 07:00 nudge waking the whole household.
const REMINDER_KEY = 'pearlist:dailyReminder'
const REMINDER_ID = 'pearlist:daily' // stable, so re-scheduling replaces rather than stacks
type ReminderPref = { enabled: boolean, hour: number, minute: number }
// OFF by default, deliberately NOT following the 2026-07-07 "notifications ON by
// default" reversal. Those fire because a person just did something; an
// unsolicited daily buzz nobody asked for is the classic uninstall trigger.
const REMINDER_DEFAULT: ReminderPref = { enabled: false, hour: 18, minute: 0 }

function clampHour (n: any) { return Math.min(23, Math.max(0, Math.trunc(Number(n)) || 0)) }
function clampMinute (n: any) { return Math.min(59, Math.max(0, Math.trunc(Number(n)) || 0)) }

async function loadReminderPref (): Promise<ReminderPref> {
  try {
    const raw = await AsyncStorage.getItem(REMINDER_KEY)
    if (!raw) return REMINDER_DEFAULT
    const p = JSON.parse(raw)
    return { enabled: !!p?.enabled, hour: clampHour(p?.hour), minute: clampMinute(p?.minute) }
  } catch { return REMINDER_DEFAULT }
}

// Re-derive the scheduled reminder from the current open counts. Idempotent, so
// calling it too often is free - which is what lets every trigger below just call
// it without reasoning about ordering.
//
// The bail-outs deliberately differ. "It should not exist" CANCELS; "I cannot
// tell right now" LEAVES WHAT IS SCHEDULED ALONE. Cancelling on a failed read
// would silently drop the reminder for the day.
async function refreshDailyReminder () {
  try {
    const pref = await loadReminderPref()
    if (!pref.enabled || !_notifEnabled) {
      await Notifications.cancelScheduledNotificationAsync(REMINDER_ID).catch(() => {})
      remindLog(`daily off (enabled=${pref.enabled} notifEnabled=${_notifEnabled})`)
      return
    }
    if (!_workletReady) { remindLog('daily skipped: worklet not ready'); return }
    // callRaw never rejects and never times out, so a wedged worklet would hang
    // here forever - and shell:reminder:set awaits this before replying, which
    // would freeze the Settings toggle. Bound it and keep the existing schedule.
    const wm: any = await callRawWithTimeout('list:openSummary', {}, 5000)
    if (wm === CALL_TIMED_OUT) return
    // Re-check after the async worklet read so turning notifications or the daily
    // reminder off mid-flight cannot be undone by a stale refresh.
    const latestPref = await loadReminderPref()
    if (!latestPref.enabled || !_notifEnabled) {
      await Notifications.cancelScheduledNotificationAsync(REMINDER_ID).catch(() => {})
      return
    }
    const digest = wm?.result?.digest
    // A null digest means nothing is open. Cancel rather than schedule a daily
    // "you have nothing to do", which is pure noise. The next launch, foreground
    // or backgrounding puts it back as soon as something is open again.
    if (!digest?.body) {
      await Notifications.cancelScheduledNotificationAsync(REMINDER_ID).catch(() => {})
      return
    }
    // Same identifier, so this REPLACES rather than stacking a second daily.
    await Notifications.scheduleNotificationAsync({
      identifier: REMINDER_ID,
      content: {
        title: digest.title, body: digest.body,
        // `reminder: true` tells the foreground handler above to SHOW this one.
        data: { groupId: digest.groupId, listId: digest.listId, reminder: true }, // tap -> open the top list
        ...(Platform.OS === 'android' ? { channelId: REMINDER_CHANNEL } : {}),
      },
      // channelId belongs on the TRIGGER for a scheduled notification. Android
      // ignores the one in `content` here and drops it on expo's fallback
      // channel instead, which silently breaks "mute reminders on their own".
      // Caught on the Pixel: the first one that fired landed on
      // expo_notifications_fallback_notification_channel.
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: pref.hour, minute: pref.minute, channelId: REMINDER_CHANNEL },
    })
    remindLog(`daily scheduled ${pref.hour}:${String(pref.minute).padStart(2, '0')}`)
  } catch (e: any) { remindLog('daily FAILED: ' + (e?.message ?? String(e))) }
}

// --- per-item reminders (P2 of the reminders proposal) ----------------------
//
// A RECONCILER, not a maybeNotify branch. maybeNotify deliberately ignores
// anything outside a 60s freshness window so catch-up sync does not replay
// history as alerts, and a reminder set last week is exactly the row it skips.
//
// So instead: ask the worklet what SHOULD be scheduled for this device, diff it
// against what the OS actually holds, and apply the delta. Idempotent, so calling
// it too often is free. Identifiers are the item key, so a cancel is exact and
// never guesses which pending notification belonged to which item.
const REMINDER_PREFIX = 'item:' // an identifier we own; anything else is left alone

async function refreshItemReminders () {
  try {
    if (!_workletReady) { remindLog('items skipped: worklet not ready'); return }
    const scheduled = await Notifications.getAllScheduledNotificationsAsync().catch(() => null)
    if (!scheduled) { remindLog('items skipped: could not read the OS schedule'); return }
    const have = new Map<string, any>()
    for (const n of scheduled) {
      if (typeof n.identifier === 'string' && n.identifier.startsWith(REMINDER_PREFIX)) have.set(n.identifier, n)
    }

    // Notifications off entirely: drop every item reminder we own and stop. Done
    // before the worklet read so turning them off takes effect even if it is slow.
    if (!_notifEnabled) {
      for (const id of have.keys()) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
      remindLog(`items cleared: notifications are OFF (dropped ${have.size})`)
      return
    }

    const wm: any = await callRawWithTimeout('reminder:pending', {}, 5000)
    // Could not read: leave what is scheduled alone rather than cancelling
    // everything on a slow worklet.
    if (wm === CALL_TIMED_OUT || !wm?.result) return
    if (!_notifEnabled) {
      for (const id of have.keys()) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
      return
    }
    const want: any[] = Array.isArray(wm.result.reminders) ? wm.result.reminders : []
    const dropped = Number(wm.result.dropped) || 0
    // Never silent about a cap: iOS drops past 64 pending notifications, so say
    // what was left out rather than letting it look like everything is scheduled.
    if (dropped > 0) console.warn(`[reminders] ${dropped} reminder(s) beyond the ${want.length}-slot cap are NOT scheduled`)

    const wantIds = new Set(want.map((r) => r.key))
    for (const id of have.keys()) {
      if (!wantIds.has(id)) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
    }
    for (const r of want) {
      // Re-schedule when the time moved; the identifier makes that a replace.
      const existing = have.get(r.key)
      const existingAt = existing?.trigger?.value ?? existing?.trigger?.timestamp ?? null
      if (existing && typeof existingAt === 'number' && Math.abs(existingAt - r.remindAt) < 1000) continue
      await Notifications.scheduleNotificationAsync({
        identifier: r.key,
        content: {
          title: 'Reminder',
          body: `"${r.text}" on ${r.listName}`,
          // `reminder: true` tells the foreground handler to SHOW this one.
          // itemId rides along so the tap can land on the ITEM, not just the list.
          // `r.key` is already the identifier above; `r.itemId` is the id the UI
          // renders rows under (data-item-id), which is what the WebView can find.
          data: { groupId: r.groupId, listId: r.listId, itemId: r.itemId, reminder: true }, // tap -> open the item
          ...(Platform.OS === 'android' ? { channelId: REMINDER_CHANNEL } : {}),
        },
        // channelId on the TRIGGER, not just the content - see refreshDailyReminder.
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: r.remindAt, channelId: REMINDER_CHANNEL },
      }).then(() => remindLog(`scheduled ${r.key} for ${new Date(r.remindAt).toISOString()}`))
        .catch((e: any) => remindLog(`FAILED to schedule ${r.key}: ${e?.message ?? String(e)}`))
    }
    if (!want.length) {
      const elsewhere = Number(wm.result.elsewhere) || 0
      // Name the difference explicitly: "nothing exists" and "they all belong to
      // another member" look identical from here, and confusing the two is what
      // made the iPhone look broken when it was behaving correctly.
      remindLog(elsewhere > 0
        ? `items: nothing for THIS device (${elsewhere} future reminder(s) target another member)`
        : 'items: nothing to schedule')
    }
  } catch (e: any) { remindLog('items FAILED: ' + (e?.message ?? String(e))) }
}

// Both reminder surfaces refresh together: they share the same triggers, the same
// permission gate and the same "the counts just changed" moments.
function refreshReminders () {
  refreshDailyReminder()
  refreshItemReminders()
}

// Debounced, because a single Save fires several worklet writes in a row
// (item:edit, item:assign, item:setReminder) and each one would otherwise kick a
// full reconcile. Without this trigger a reminder set while the app stays
// foregrounded is not handed to the OS until the next background/foreground,
// so one set for ten minutes' time would simply never arrive.
let _remindersRefreshTimer: any = null
function scheduleRemindersRefresh (delay = 1200) {
  if (_remindersRefreshTimer) clearTimeout(_remindersRefreshTimer)
  _remindersRefreshTimer = setTimeout(() => { _remindersRefreshTimer = null; refreshReminders() }, delay)
}
// Methods that can change what should be scheduled: a reminder, an assignee (who
// rings), a check/delete (cancel), or a list's kind (the digest's counts).
const REMINDER_DIRTYING = /^(item|list|note):/

// How long the app must have been backgrounded before a resume terminates the
// WebView's render process (GrapheneOS/Vanadium freeze recovery; see the AppState
// effect below). The recovery costs a WebView reload, roughly 1-2s and a scroll
// reset, so this gate keeps quick app-switches free. Raise it if that reload
// starts feeling too eager.
const WEBVIEW_RECOVERY_MIN_BG_MS = 20_000

// How long to wait for the worklet's init reply before giving up and rendering
// the UI anyway. Generous: a cold start on a slow device with a large Corestore
// is legitimately slow, and a false timeout costs a degraded session. What it
// buys is that "the backend is broken" can never again present as a blank screen.
const WORKLET_INIT_TIMEOUT_MS = 25_000

// How long the WebView gets to report its first load before we assume the render
// process is never going to paint, and recover it the same way the resume-freeze
// does (see the boot-watchdog effect). Generous for the same reason as the init
// timeout: an old, slow device parsing a 1.4 MB inline bundle is legitimately
// slow, and a false trip costs one reload rather than a broken app.
const WEBVIEW_FIRST_LOAD_TIMEOUT_MS = 15_000

// --- the device-link mnemonic, and why the SHELL owns it -------------------
// A BIP39 seed phrase is the whole identity, so it belongs in the OS keystore
// (Android Keystore / iOS Keychain), not in the worklet's localDb where it would
// sit in plaintext on disk.
//
// The worklet cannot reach secure storage - that is a shell capability, and this
// app's IPC only runs shell -> worklet. Rather than build a whole RPC direction
// for one string, this uses the two directions that already exist: the shell
// hands the phrase IN at boot (device:provisionMnemonic) and the worklet hands a
// freshly minted one OUT as an event (deviceLink:mnemonic), which lands here.
//
// Failures are swallowed on purpose. Secure storage can be unavailable (no
// screen lock on some devices, a keystore reset after a restore), and device-link
// is off by default - a phone that cannot store a phrase must still start.
const MNEMONIC_STORE_KEY = 'pearlist.deviceLink.mnemonic'

// "NOTHING STORED" AND "CANNOT READ THE STORE" ARE NOT THE SAME ANSWER, and
// collapsing them into null was a real bug. device-link treats "no phrase" as
// "fresh device" and MINTS a new identity - so a phone that merely could not read
// its keystore this boot silently became a different person, losing its place in
// every space it was in, and reappearing to the household as a stranger.
//
// Not hypothetical: an unsigned iOS Simulator build cannot reach the Keychain at
// all (error -34018) and re-minted on EVERY launch, which is what made two linked
// devices show up as two people for half a day on 2026-07-31. The cases named
// above - no screen lock, a keystore reset after a restore - do the same thing on
// real hardware.
//
// So the read reports which of the two it is, and the worklet refuses to mint when
// the answer is "cannot tell".
async function loadStoredMnemonic (): Promise<{ readable: boolean, mnemonic: string | null }> {
  try {
    return { readable: true, mnemonic: await SecureStore.getItemAsync(MNEMONIC_STORE_KEY) }
  } catch (e: any) {
    // LOUD, like the write failure beside it. This used to be a bare `return null`,
    // which is why it went unnoticed for as long as it did.
    bootLog('mnemonic not readable: ' + (e?.message ?? String(e)))
    return { readable: false, mnemonic: null }
  }
}
async function storeMnemonic (mnemonic: string) {
  try {
    await SecureStore.setItemAsync(MNEMONIC_STORE_KEY, mnemonic, {
      // Available after the first unlock, so a background start can still read
      // it, but never leaves the device in an iCloud/Android backup.
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    })
  } catch (e: any) {
    bootLog('mnemonic not stored: ' + (e?.message ?? String(e)))
  }
}

// --- worklet + IPC (module-scoped so it survives remounts) -----------------
let _worklet: any = null
// WHY THE BOOT FAILURE IS KEPT, not just logged. If the worklet never comes up,
// callRaw neither rejects nor times out, so every UI call sits in _pending
// forever and the UI stays on its loading spinner with nothing to say. Holding
// the reason here lets onMessage answer those calls with it instead, which is
// the difference between "PearList does not open" and a report with a cause in
// it. Reported on GrapheneOS against 1.0.9, 2026-09-10.
let _workletReady = false
let _workletStartPromise: Promise<void> | null = null
let _workletError: string | null = null
// 'DEVICE_FILE' when the lists on this phone were copied from another one.
let _workletErrorCode: string | null = null
let _webViewRef: { current: any } | null = null
const _pending = new Map<number, (msg: any) => void>()
let _nextId = 1
const CALL_TIMED_OUT = Symbol('call-timeout')

let _shared: ReturnType<typeof takeShared> = null

function sendToWorklet (msg: object) {
  _worklet?.IPC.write(b4a.from(JSON.stringify(msg) + '\n'))
}
function callRaw (method: string, args: any = {}): Promise<any> {
  return new Promise((resolve) => {
    const id = _nextId++
    _pending.set(id, (msg) => resolve(msg))
    sendToWorklet({ id, method, args })
  })
}
function callRawWithTimeout (method: string, args: any, timeoutMs: number): Promise<any> {
  return new Promise((resolve) => {
    const id = _nextId++
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      _pending.delete(id)
      resolve(CALL_TIMED_OUT)
    }, timeoutMs)
    _pending.set(id, (msg) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(msg)
    })
    sendToWorklet({ id, method, args })
  })
}
// This phone's model, for the question on the other phone while linking.
function deviceModel (): string {
  const model = Platform.OS === 'android' ? [Device.manufacturer, Device.modelName].filter(Boolean).join(' ') : Device.modelName
  return model ? model.charAt(0).toUpperCase() + model.slice(1) : ''
}
function emitEvent (event: string, data?: any) {
  _webViewRef?.current?.injectJavaScript(`window.__pearEvent(${JSON.stringify(event)}, ${JSON.stringify(data ?? null)}); true;`)
}

// ONE-TIME RECLAIM for anyone who enabled the on-device AI before it was removed.
// The model was ~0.8 GB in the SDK's own store under Documents/.qvac, and removing
// the feature does not remove the bytes - leaving them would silently keep that
// space for a feature the app no longer has. Deleted directly rather than through
// the SDK, because the whole point is that nothing imports @qvac any more. The
// AsyncStorage flags go too, so a stale "model ready" cannot outlive the model.
// Runs once, guarded by a flag; harmless on a device that never enabled it.
const AI_PURGED_KEY = 'pearlist:aiPurged'
async function purgeRemovedAiModel () {
  try {
    if ((await AsyncStorage.getItem(AI_PURGED_KEY)) === '1') return
    // FLAG FIRST, DELETE SECOND. The old order wrote the flag only after the
    // delete finished, and the delete is up to ~0.8 GB. If the user force-quits
    // part way - which is exactly what someone does when the app looks hung -
    // nothing is recorded, so the next launch starts the whole delete again.
    // Black screen on every launch, forever, self-perpetuating. That is the best
    // fit we have for the Android 12 report of "1.0.4 opens to a black screen and
    // never loads": 1.0.4 is the version that added this.
    //
    // The cost of this order is leaked disk if the delete is interrupted. The cost
    // of the other order was an unusable app. Easy trade.
    await AsyncStorage.setItem(AI_PURGED_KEY, '1')
    await AsyncStorage.multiRemove(['qvac:consent', 'qvac:modelReady']).catch(() => {})
    await FileSystem.deleteAsync(FileSystem.documentDirectory + '.qvac', { idempotent: true }).catch(() => {})
  } catch {}
}

// Diagnostic: tee the worklet's pairing trace to Documents/pair-trace.log so we
// can pull it off an iOS device (worklet console.warn does not reach a remote
// shell there). The worklet re-ships the full buffer each mark, so we overwrite
// (not append) to keep the file to the latest complete trace. Fire-and-forget.
function writePairTrace (lines?: string[]) {
  if (!Array.isArray(lines)) return
  const path = FileSystem.documentDirectory + 'pair-trace.log'
  FileSystem.writeAsStringAsync(path, lines.join('\n') + '\n').catch(() => {})
}

// The page's own storage, on iPhone. The folder is made when the page first loads, so
// this runs then too.
function excludePageFromBackup () {
  const documents = FileSystem.documentDirectory!.replace(/^file:\/\//, '').replace(/\/$/, '')
  return excludeFromBackup(documents.replace(/\/Documents$/, '/Library/WebKit'))
}

// startOver: only after the person tapped "Start on this phone" (shell:startOver). Core
// then sets data copied from another phone aside and starts empty.
async function startWorklet ({ startOver = false } = {}) {
  if (_workletReady) return
  if (_workletStartPromise) return _workletStartPromise
  _workletStartPromise = (async () => {
    let nextWorklet: Worklet | null = null
    try {
      const asset = Asset.fromModule(
        Platform.OS === 'ios' ? require('../assets/bare-ios.bundle') : require('../assets/bare-universal.bundle')
      )
      await asset.downloadAsync()
      const bundle = await FileSystem.readAsStringAsync(asset.localUri!, { encoding: FileSystem.EncodingType.Base64 })

      nextWorklet = new Worklet()
      _worklet = nextWorklet
      await nextWorklet.start('/app.bundle', b4a.from(bundle, 'base64'))

      // Frame newline-delimited JSON on raw bytes BEFORE UTF-8 decoding so a
      // multi-byte character (emoji / non-ASCII) straddling a chunk boundary is
      // never corrupted into U+FFFD.
      let bufBytes: Uint8Array = b4a.alloc(0)
      nextWorklet.IPC.on('data', (chunk: any) => {
        const piece = typeof chunk === 'string' ? b4a.from(chunk, 'utf8') : b4a.from(chunk)
        bufBytes = bufBytes.byteLength ? b4a.concat([bufBytes, piece]) : piece
        let nl
        while ((nl = b4a.indexOf(bufBytes, 0x0a)) !== -1) {
          const lineBytes = bufBytes.subarray(0, nl)
          bufBytes = bufBytes.subarray(nl + 1)
          if (!lineBytes.byteLength) continue
          const line = b4a.toString(lineBytes, 'utf8')
          try {
            const msg = JSON.parse(line)
            if (msg.id != null && _pending.has(msg.id)) { _pending.get(msg.id)!(msg); _pending.delete(msg.id) }
            else if (msg.event === 'pair:trace') writePairTrace(msg.data?.lines)
            // device-link minted a fresh phrase. This event is the ONLY way it leaves
            // the worklet, and the keystore is the only place it comes to rest.
            else if (msg.event === 'deviceLink:mnemonic') {
              if (typeof msg.data?.mnemonic === 'string') storeMnemonic(msg.data.mnemonic)
            }
            else if (msg.event === 'notify:assigned') {
              const isList = msg.data?.kind === 'list'
              const text = msg.data?.text ?? (isList ? 'a list' : 'an item')
              fireNotify('assignment',
                isList ? 'List assigned to you' : 'Assigned to you',
                isList ? `You were assigned the list "${text}"` : `You were assigned "${text}"`,
                { groupId: msg.data?.groupId, listId: msg.data?.listId }) // tap -> open the list
              emitEvent('notify:assigned', msg.data) // WebView shows an in-app banner too
            }
            else if (msg.event === 'notify:joined') {
              fireNotify('membership', 'Someone joined', `${msg.data?.name ?? 'Someone'} joined a space`,
                { groupId: msg.data?.groupId }) // tap -> open the space
              // join already surfaces in-app via the roster diff; no WebView forward
            }
            else if (msg.event === 'notify:completed') {
              const allDone = !!msg.data?.allDone
              const listLabel = msg.data?.kind === 'chore' ? 'Chore list' : 'List'
              const listName = msg.data?.listName ?? 'a list'
              fireNotify('completion',
                allDone ? 'All done' : 'Item completed',
                allDone
                  ? `${listLabel} "${listName}" is all done`
                  : `"${msg.data?.item ?? 'an item'}" was completed in "${listName}"`,
                { groupId: msg.data?.groupId, listId: msg.data?.listId }) // tap -> open the list
              emitEvent('notify:completed', msg.data) // WebView shows an in-app banner too
            }
            else if (msg.event) emitEvent(msg.event, msg.data)
          } catch {}
        }
      })

      // Corestore lives under the app's document directory (file:// stripped).
      const dataDir = FileSystem.documentDirectory!.replace(/^file:\/\//, '').replace(/\/$/, '')
      // Keep it out of iCloud Backup (Android: plugins/with-android-backup-exclusion.js).
      // Created here so the flag is set before anything is stored in it.
      try { await FileSystem.makeDirectoryAsync(FileSystem.documentDirectory + 'pearlist', { intermediates: true }) } catch {}
      await excludeFromBackup(dataDir + '/pearlist')
      await excludePageFromBackup()
      // BOUNDED. callRawWithTimeout cleans up _pending on timeout so a wedged
      // worklet never hangs boot on a black screen or leaks pending entries.
      const res = await callRawWithTimeout('init', { dataDir, startOver }, WORKLET_INIT_TIMEOUT_MS)
      if (res === CALL_TIMED_OUT) throw new Error(`worklet init did not reply within ${WORKLET_INIT_TIMEOUT_MS}ms`)
      if (res && typeof res === 'object' && (res as any).error != null) {
        throw Object.assign(new Error(`worklet init failed: ${(res as any).error}`), { code: (res as any).code })
      }

      // Hand the worklet whatever the keystore holds, before anything can touch
      // device-link. Bounded so a stalled worklet cannot hang boot.
      try {
        const stored = await loadStoredMnemonic()
        const prov = await callRawWithTimeout('device:provisionMnemonic', { mnemonic: stored.mnemonic, storeReadable: stored.readable }, 5000)
        if (prov === CALL_TIMED_OUT) bootLog('mnemonic provision timed out')
        else if (prov && typeof prov === 'object' && (prov as any).error != null) bootLog('mnemonic not provisioned: ' + (prov as any).error)
      } catch (e: any) {
        bootLog('mnemonic not provisioned: ' + (e?.message ?? String(e)))
      }

      _workletReady = true
      _workletError = null
      _workletErrorCode = null
    } catch (e) {
      _workletReady = false
      if (nextWorklet) { try { (nextWorklet as any).terminate?.() } catch {} }
      if (_worklet === nextWorklet) _worklet = null
      throw e
    } finally {
      _workletStartPromise = null
    }
  })()
  return _workletStartPromise
}
export async function ensureBackendStarted () { await startWorklet() }

// Screenshot capture: the store-screenshot scripts cold-launch the app with a
// pear://pearlist/screenshot/<N> deep link. Parse the scene number so the shell
// can inject it into the WebView before the UI bundle runs (see buildHtml). No
// effect in normal use - only the capture scripts ever send that URL.
function parseScreenshotScene (url: string | null): number | null {
  if (!url) return null
  const m = url.match(/^pear:\/\/pearlist\/screenshot\/(\d+)/i) || url.match(/[?&]__screenshotScene=(\d+)/)
  return m ? parseInt(m[1], 10) : null
}

// iOS screenshot delivery: the driver writes the scene number into the app's
// Documents dir before launching (simctl openurl on a custom scheme shows an
// "Open in ...?" confirmation that would cover the frame, so we avoid it). No
// effect in normal use - the file only exists during a capture run.
async function readScreenshotSceneFile (): Promise<number | null> {
  try {
    const txt = await FileSystem.readAsStringAsync(FileSystem.documentDirectory + 'screenshot-scene')
    const n = parseInt(String(txt).trim(), 10)
    return Number.isInteger(n) ? n : null
  } catch { return null }
}

// The WebView only ever shows the app's own page (from PearNote). Android reports a
// message's sender as an origin, with no trailing slash.
const PAGE_URL = 'https://localhost/'
const isOwnPage = (url: any) => url === 'about:blank' || /^https:\/\/localhost(\/|$)/.test(String(url))
// A web link opens in the phone's browser; anything else is dropped.
const onShouldStartLoad = (req: any) => {
  if (isOwnPage(req.url)) return true
  if (req.isTopFrame !== false && /^(https?|mailto):/i.test(req.url)) Linking.openURL(req.url).catch(() => {})
  return false
}

// The phone's text size, from 100 to 140 percent (DESIGN-RULES.md). Android scales the
// text with textZoom, iPhone with -webkit-text-size-adjust.
const MAX_TEXT = 1.4
const textPercent = (fontScale: number) => Math.round(Math.min(Math.max(fontScale, 1), MAX_TEXT) * 100)

// --- UI html ---------------------------------------------------------------
function buildHtml (jsBundle: string, screenshotScene?: number | null) {
  const platform = JSON.stringify(Platform.OS)
  const debug = JSON.stringify(__DEV__)
  const shot = screenshotScene != null ? `window.__PEARLIST_SCREENSHOT_SCENE=${JSON.stringify(screenshotScene)};` : ''
  // Only these two scripts run, and the page loads nothing from the internet. `data:`
  // under connect-src: photos shared into the app are read that way (ShareSheet).
  const nonce = uuid.v4()
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src data:; base-uri 'none'; form-action 'none'`
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="${csp}" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" /><style>:root{--text-scale:${textPercent(PixelRatio.getFontScale()) / 100}}html,body,#root{height:100%;margin:0;padding:0;background:#0d0d0d}body{-webkit-text-size-adjust:${Platform.OS === 'ios' ? textPercent(PixelRatio.getFontScale()) : 100}%;-webkit-tap-highlight-color:transparent;overscroll-behavior:none}</style><script nonce="${nonce}">window.__pearPlatform=${platform};window.__pearDebug=${debug};${shot}</script></head><body><div id="root"></div><script nonce="${nonce}">${jsBundle}</script></body></html>`
}
async function loadUiHtml (screenshotScene?: number | null) {
  const asset = Asset.fromModule(require('../assets/app-ui.bundle'))
  await asset.downloadAsync()
  const js = await FileSystem.readAsStringAsync(asset.localUri!, { encoding: FileSystem.EncodingType.UTF8 })
  return buildHtml(js, screenshotScene)
}

// The invite payload rides in the URL fragment (#) or, as a fallback, a query
// (?). Match either so a fragment-only link is still recognized and forwarded.
const INVITE_RE = /^(pear:\/\/pearlist\/join|https:\/\/peerloomllc\.com\/pearlist\/join)\/?[?#]/

export default function Shell () {
  const webViewRef = useRef<any>(null)
  const [html, setHtml] = useState<string | null>(null)
  const [webViewGen, setWebViewGen] = useState(0) // counting up mounts a new WebView
  const [statusBarStyle, setStatusBarStyle] = useState<'light-content' | 'dark-content'>('light-content')
  const webViewLoaded = useRef(false)
  const pendingDeeplink = useRef<{ url: string, start: boolean } | null>(null)
  const pendingNotifNav = useRef<any>(null) // notification-tap target, buffered until the WebView mounts
  const canBackRef = useRef(false) // set by shell:navState; drives the back button
  // Set immediately before we hand off to an OS screen (share sheet, file
  // picker), cleared by the resume it causes. See the WebView recovery effect.
  const osUiActive = useRef(false)
  const insets = useSafeAreaInsets()
  const textSize = textPercent(useWindowDimensions().fontScale)
  useEffect(() => {
    if (!webViewLoaded.current) return
    webViewRef.current?.injectJavaScript(`document.documentElement.style.setProperty('--text-scale',${textSize / 100});${Platform.OS === 'ios' ? `document.body.style.webkitTextSizeAdjust='${textSize}%';` : ''}true;`)
  }, [textSize])

  useEffect(() => { _webViewRef = webViewRef })

  // Feed the real device safe-area insets to the WebView as CSS vars. Android
  // WebView reports env(safe-area-inset-*) as 0, so without this the top bar
  // hides under the status bar / notch.
  const injectInsets = () => {
    webViewRef.current?.injectJavaScript(
      `(function(){var d=document.documentElement.style;` +
      `d.setProperty('--pear-safe-top','${insets.top}px');` +
      `d.setProperty('--pear-safe-bottom','${insets.bottom}px');` +
      `d.setProperty('--pear-safe-left','${insets.left}px');` +
      `d.setProperty('--pear-safe-right','${insets.right}px');})(); true;`
    )
  }
  useEffect(() => { if (webViewLoaded.current) injectInsets() }, [insets.top, insets.bottom, insets.left, insets.right])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      // Screenshot capture: if launched via pear://pearlist/screenshot/<N>, the
      // UI runs from fixtures (see src/ui/screenshot-fixtures.js). Skip the
      // worklet and every permission prompt, which would otherwise cover the
      // captured frame (iOS Local Network, notifications, etc.).
      const initialUrl = await Linking.getInitialURL().catch(() => null)
      const scene = (await readScreenshotSceneFile()) ?? parseScreenshotScene(initialUrl)
      if (scene != null) {
        if (!cancelled) setHtml(await loadUiHtml(scene))
        return
      }
      // Nudge iOS to show the Local Network prompt so same-WiFi peers connect
      // directly (see modules/local-network). Fire-and-forget; no-op off iOS.
      requestLocalNetworkPermission()
      // Notifications are ON by default, so this can raise an OS permission
      // prompt on first run. NOT AWAITED, and that matters: requestPermissionsAsync
      // does not resolve until the user answers, and everything below used to sit
      // behind it - no worklet, no setHtml, so a prompt left unanswered meant a
      // PERMANENT BLACK SCREEN with no error anywhere. Found on the iOS Simulator,
      // where the prompt cannot be tapped from a headless session and the app
      // never loaded behind it.
      //
      // bgsync still chains off it rather than racing it, because the foreground
      // service needs the notification permission to show its own notification.
      const notifReady = loadNotifEnabled().catch(() => false)
      notifReady.then(() => bgSyncEnabled()).then((on) => { if (on) ensureNotifPermission().finally(startBackgroundSync) }).catch(() => {})
      // The worklet starts BEFORE the WebView so the UI's first calls have
      // somewhere to land. But a failure here must never stop the UI rendering:
      // this used to be a bare await, so anything that hung or threw left a black
      // screen with no error at all. Better a visible app whose data is missing
      // than nothing on screen.
      try {
        await startWorklet()
      } catch (e: any) {
        _workletError = e?.message ?? String(e)
        _workletErrorCode = e?.code ?? null
        bootLog('worklet did not start: ' + _workletError)
      }
      if (!cancelled) setHtml(await loadUiHtml())
      // Re-derive both reminder surfaces from the current state. Waits on the
      // permission answer, because _notifEnabled gates them, but the UI is already
      // up by now either way.
      notifReady.then(() => refreshReminders()).catch(() => {})
      // AFTER the UI is up, never before. This deletes up to ~0.8 GB and used to
      // run at the top of boot, competing with worklet init for the same storage
      // on the same slow device - so the app showed nothing while it ground away.
      // Nothing depends on it, so there is no reason for it to be in front of
      // anything the user can see.
      purgeRemovedAiModel() // reclaim the removed AI model's bytes, once
    })().catch((e) => {
      bootLog('boot failed: ' + (e?.message ?? String(e)))
      // LAST RESORT. Whatever went wrong above, render something. A user staring
      // at a black screen cannot report anything useful and cannot even reach
      // Settings; a rendered app can at least fail visibly.
      loadUiHtml().then((h) => { if (!cancelled) setHtml(h) }).catch(() => {})
    })
    return () => { cancelled = true }
  }, [])

  // Keep the daily reminder's copy honest. Its body is frozen when it is
  // scheduled, so refresh it at the two moments the counts are known to be
  // current: when we come back to the foreground, and when we are about to lose
  // the ability to update it at all.
  //
  // Backgrounding is the important one on iOS. There the app may not run again
  // before the reminder fires, so whatever we schedule on the way out is what the
  // user sees. Cross-platform on purpose, unlike the Android-only WebView
  // recovery effect below.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' || state === 'background') refreshReminders()
      if (state === 'active') emitEvent('shell:active')
    })
    // A reminder someone ELSE sets on my chore arrives as a synced row, and there
    // is no applied-change event to hang off, so a slow poll is what makes it land
    // while the app is open. One worklet read and a diff, so cheap enough to leave
    // running; everything else is event-driven.
    const t = setInterval(refreshItemReminders, 120000)
    return () => { sub.remove(); clearInterval(t) }
  }, [])

  // Android hardware back / gesture: if the WebView reported an open overlay
  // (sheet, full-screen view, list detail), forward a 'back' event for it to
  // dismiss and consume the press; otherwise let the OS exit the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canBackRef.current) { emitEvent('back'); return true }
      return false
    })
    return () => sub.remove()
  }, [])

  // Deep-link invite delivery. Kept until the UI says it was answered
  // (shell:inviteDone): a WebView reload in between asks again.
  useEffect(() => {
    const deliver = (url: string, start = false) => {
      pendingDeeplink.current = { url, start }
      if (webViewLoaded.current) emitEvent('deeplink:invite', { url, start })
    }
    // `start`: Android may hand this one over again later, see the UI.
    Linking.getInitialURL().then((url) => { if (url && INVITE_RE.test(url)) deliver(url, Platform.OS === 'android') })
    const sub = Linking.addEventListener('url', ({ url }) => { if (INVITE_RE.test(url)) deliver(url) })
    return () => sub.remove()
  }, [])

  // Notification tap -> open the related space/list. Buffer until the WebView has
  // mounted (covers cold start via getLastNotificationResponseAsync).
  useEffect(() => {
    const deliverNav = (data: any) => {
      if (!data || !data.groupId) return
      const nav = { groupId: data.groupId, listId: data.listId ?? null, itemId: data.itemId ?? null }
      if (webViewLoaded.current) emitEvent('notify:open', nav)
      else pendingNotifNav.current = nav
    }
    Notifications.getLastNotificationResponseAsync()
      .then((resp) => { if (resp) deliverNav(resp.notification.request.content.data) })
      .catch(() => {})
    const sub = Notifications.addNotificationResponseReceivedListener(
      (resp) => deliverNav(resp.notification.request.content.data)
    )
    return () => sub.remove()
  }, [])

  // Response shape matches the UI bridge (src/ui/ipc.js): __pearResponse(msg).
  const reply = (id: number, result: any) =>
    webViewRef.current?.injectJavaScript(`window.__pearResponse(${JSON.stringify({ id, result: result ?? null })}); true;`)
  const replyError = (id: number, error: any, code?: string) =>
    webViewRef.current?.injectJavaScript(`window.__pearResponse(${JSON.stringify({ id, error: String(error), ...(code ? { code } : {}) })}); true;`)

  const onMessage = async (e: any) => {
    if (!isOwnPage(e.nativeEvent.url)) return
    let msg: any
    try { msg = JSON.parse(e.nativeEvent.data) } catch { return }
    const { id, method, args } = msg
    try {
      switch (method) {
        case 'shell:share': {
          osUiActive.current = true
          try {
            const res = await Share.share({ message: args?.text ?? '', title: args?.title ?? '' })
            return reply(id, { ok: res.action !== Share.dismissedAction })
          } catch (err) {
            osUiActive.current = false
            throw err
          }
        }
        case 'shell:startOver': {
          if (_workletErrorCode !== 'DEVICE_FILE') return replyError(id, 'nothing to start over')
          await startWorklet({ startOver: true })
          refreshReminders() // none of the old phone's
          return reply(id, { ok: true })
        }
        case 'shell:openUrl': {
          if (!/^(https?|mailto|lightning):/i.test(String(args?.url))) return replyError(id, 'This link cannot be opened.')
          await Linking.openURL(args.url); return reply(id, { ok: true })
        }
        // This app's page in the phone's settings, where a refused camera or
        // notification permission can be allowed again.
        case 'shell:openSettings': {
          await Linking.openSettings()
          return reply(id, { ok: true })
        }
        case 'shell:canOpenURL': {
          const can = await Linking.canOpenURL(args?.url ?? '').catch(() => false)
          return reply(id, { ok: true, can: !!can })
        }
        // Space export / import (src/spaceBackup.js). The worklet owns the format;
        // the shell only moves bytes to and from a file the user can see, because
        // only the shell has the OS file pickers.
        //
        // Share sheet rather than a direct write on BOTH platforms. PearGuard has
        // a native Downloads module for the Android path; PearList has no custom
        // native code and the share sheet is the same two taps, so this stays
        // dependency-light and identical on iOS and Android.
        case 'shell:saveFile': {
          const filename = args?.filename
          const content = args?.content
          if (typeof filename !== 'string' || !filename || typeof content !== 'string') {
            return replyError(id, 'filename and content are required')
          }
          // ANDROID: the system SAVE dialog (modules/save-file), not the share
          // sheet. Two routes were tried and measured on 2026-07-28 before this
          // one, and both fail at exactly the moment a backup matters:
          //
          //   The share sheet only offers APPS, and which apps can put a file into
          //   storage varies by device. On GrapheneOS there is no "save to
          //   Downloads" target at all, so the file had nowhere to go - the report
          //   that started this.
          //
          //   SAF directory permissions cannot be granted on Downloads OR on the
          //   storage root: the picker says "Can't use this folder - To protect
          //   your privacy, choose another folder" with the confirm disabled. That
          //   is an OS rule since Android 11, reproduced on the stock-Android TCL,
          //   so it is not a GrapheneOS quirk to work around.
          if (Platform.OS === 'android') {
            if (!saveFileSupported) return replyError(id, 'saving files is not supported on this device')
            osUiActive.current = true // an OS screen: see the WebView recovery effect
            try {
              const res = await saveTextFile(filename, content)
              if (res.canceled) return reply(id, { canceled: true })
              return reply(id, { ok: true, uri: res.uri, where: res.name })
            } catch (err) {
              osUiActive.current = false
              throw err
            }
          }
          // iOS: the share sheet IS the file picker here - "Save to Files" leads to
          // the same choose-a-folder flow, and there is no SAF to use instead.
          //
          // cacheDirectory, not documentDirectory: once it has been shared the copy
          // here is dead weight, and the OS reclaims the cache on its own.
          const uri = (FileSystem.cacheDirectory || '') + filename
          await FileSystem.writeAsStringAsync(uri, content, { encoding: FileSystem.EncodingType.UTF8 })
          if (!(await Sharing.isAvailableAsync())) return replyError(id, 'this device cannot share files')
          osUiActive.current = true
          try {
            await Sharing.shareAsync(uri, { mimeType: 'application/json', dialogTitle: 'Save ' + filename, UTI: 'public.json' })
            return reply(id, { ok: true, uri })
          } catch (err) {
            osUiActive.current = false
            throw err
          }
        }
        case 'shell:pickFile': {
          // '*/*' is in the type list deliberately: a .json arriving via a chat app
          // or a cloud drive is often typed as octet-stream, and a picker that
          // cannot see the file is indistinguishable from a broken export.
          osUiActive.current = true
          let res: any
          try {
            res = await DocumentPicker.getDocumentAsync({
              type: ['application/json', 'text/plain', '*/*'],
              copyToCacheDirectory: true,
              multiple: false,
            })
          } catch (err) {
            osUiActive.current = false
            throw err
          }
          if (res.canceled) return reply(id, { canceled: true })
          const asset = res.assets && res.assets[0]
          if (!asset) return replyError(id, 'no file selected')
          const content = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.UTF8 })
          return reply(id, { canceled: false, content, name: asset.name })
        }
        case 'shell:clipboard': {
          // Copy to the OS clipboard. navigator.clipboard is unreliable in the
          // about:blank WebView, so the donation sheet routes copies through here.
          const text = args?.text
          if (typeof text !== 'string' || text.length === 0) {
            return reply(id, { ok: false, error: 'text must be a non-empty string' })
          }
          try {
            await Clipboard.setStringAsync(text)
            return reply(id, { ok: true })
          } catch (err: any) {
            return reply(id, { ok: false, error: err?.message ?? String(err) })
          }
        }
        case 'shell:osScreen': {
          // The UI is about to open the camera or the photo picker from a WebView
          // <input type="file">. Mark it like the shell's own pickers, or a return
          // after 20 s runs the freeze recovery and the reload loses the file.
          //
          // With `camera`, also make sure Android's CAMERA permission is granted:
          // react-native-webview's camera input logs "there is no Camera
          // permission" and silently does nothing without it (measured on the
          // emulator 2026-09-23). The flag is set AFTER the prompt: the prompt is
          // its own screen, and returning from it would use the flag up.
          // `prompted` tells the UI the system dialog was shown: the tap that asked
          // has expired by now, so the WebView will not open the camera for it.
          let camera = true
          let prompted = false
          if (args?.camera && Platform.OS === 'android') {
            try {
              const perm = PermissionsAndroid.PERMISSIONS.CAMERA
              if (!(await PermissionsAndroid.check(perm))) {
                prompted = true
                camera = (await PermissionsAndroid.request(perm)) === PermissionsAndroid.RESULTS.GRANTED
              }
            } catch { camera = false }
          }
          if (camera && !prompted) osUiActive.current = true
          return reply(id, { ok: true, camera, prompted })
        }
        case 'shell:haptic': {
          const k = args?.kind
          try {
            if (k === 'light') await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
            else if (k === 'medium') await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
            else if (k === 'heavy') await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)
            else if (k === 'success') await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
            else if (k === 'warn') await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
          } catch {}
          return reply(id, { ok: true })
        }
        case 'shell:theme:get': {
          const raw = await AsyncStorage.getItem('pearlist:theme')
          return reply(id, { theme: raw === 'light' ? 'light' : 'dark' })
        }
        case 'shell:clock:get': return reply(id, { offset: clockOffset() })
        case 'shell:bgsync:get': {
          return reply(id, { supported: bgSyncSupported, limited: Platform.OS === 'android' && Platform.Version >= 35, enabled: await bgSyncEnabled() })
        }
        case 'shell:bgsync:set': {
          const on = !!args?.enabled
          await AsyncStorage.setItem(BGSYNC_KEY, on ? '1' : '0')
          if (on) { await ensureNotifPermission(); startBackgroundSync() } else stopBackgroundSync()
          return reply(id, { supported: bgSyncSupported, enabled: on })
        }
        case 'shell:notifications:get': {
          if (_notifLoadPromise) await _notifLoadPromise.catch(() => {})
          return reply(id, { enabled: await notifActive() })
        }
        case 'shell:notifications:set': {
          _notifSetExplicitly = true
          const enabled = !!args?.enabled
          if (enabled) await ensureNotifPermission()
          _notifEnabled = enabled
          await AsyncStorage.setItem(NOTIF_KEY, _notifEnabled ? '1' : '0')
          // The master toggle gates the daily reminder too, so turning it off must
          // cancel a scheduled one rather than leave it to fire from the OS.
          refreshReminders()
          const active = await notifActive()
          return reply(id, { enabled: active, permissionDenied: enabled && !active })
        }
        case 'shell:reminder:get': {
          return reply(id, await loadReminderPref())
        }
        case 'shell:reminder:set': {
          const pref: ReminderPref = {
            enabled: !!args?.enabled, hour: clampHour(args?.hour), minute: clampMinute(args?.minute),
          }
          // Make sure the 'reminder' Android channel exists before anything is
          // scheduled onto it. Only when notifications are actually on: prompting
          // the OS for a permission we would not use is noise, and the reply below
          // already tells the UI why nothing was scheduled.
          if (pref.enabled && _notifEnabled) await ensureNotifPermission()
          await AsyncStorage.setItem(REMINDER_KEY, JSON.stringify(pref))
          await refreshDailyReminder()
          // Report what actually happened: enabled but not notificationsEnabled means the
          // OS permission was declined, and the UI says so rather than lying.
          return reply(id, { ...pref, notificationsEnabled: await notifActive() })
        }
        case 'shell:theme:set': {
          const t = args?.theme
          if (t !== 'dark' && t !== 'light') return replyError(id, "theme must be 'dark' or 'light'")
          await AsyncStorage.setItem('pearlist:theme', t); return reply(id, { ok: true })
        }
        case 'shell:inviteDone': {
          pendingDeeplink.current = null
          return reply(id, { ok: true })
        }
        case 'shell:navState': {
          canBackRef.current = !!args?.canBack
          return reply(id, { ok: true })
        }
        // The on-device AI was removed in 1.0.4 (see DECISIONS). Measured over 1702
        // calls it placed 37% of the items that reached it correctly, at 4-6.5s each,
        // for a 0.8 GB download and 2 GB resident - so unknown items now simply rest
        // in Other, where the keyword pass leaves them. Nothing here imports @qvac.
        // The phone's light or dark setting, for the UI's 'Match phone' theme.
        // Changes arrive as the 'shell:colorScheme' event (see the effect below).
        // Something shared into PearList from another app (Android). The UI asks
        // once it is ready and again on each 'shell:shared'. The module hands a share
        // over once, so it is kept here until the UI says it was saved or cancelled:
        // the page may be loaded again in between (see onRenderProcessGone), and then
        // asks with pageLoaded.
        case 'shell:share:take': {
          const fresh = takeShared()
          if (fresh) _shared = fresh
          return reply(id, fresh ?? (args?.pageLoaded ? _shared : null))
        }
        case 'shell:share:done': {
          _shared = null
          return reply(id, { ok: true })
        }
        case 'shell:colorScheme:get': {
          return reply(id, { scheme: Appearance.getColorScheme() === 'light' ? 'light' : 'dark' })
        }
        case 'shell:statusBar:set': {
          if (args?.style === 'dark') setStatusBarStyle('dark-content')
          else if (args?.style === 'light') setStatusBarStyle('light-content')
          // iOS: pin the keyboard and other native UI to the app's theme, or with
          // null let them follow the phone. While pinned, Appearance reports the
          // pinned scheme, and clearing it sends the phone's real one as a change.
          // Not on Android, where it sets the night mode and can recreate the
          // activity, and the keyboard follows the phone whatever we do.
          if (Platform.OS === 'ios' && args && 'override' in args) {
            Appearance.setColorScheme(args.override === 'light' || args.override === 'dark' ? args.override : null)
          }
          return reply(id, { ok: true })
        }
        default: {
          // The worklet is not coming. Answer rather than forward: callRaw would
          // hang forever (by design - see its comment), and a hung call is what
          // put the UI on an endless spinner in the first place. The shell:* cases
          // above still work, so the error screen can still copy itself out.
          if (_workletError) return replyError(id, _workletError, _workletErrorCode === 'DEVICE_FILE' ? 'DEVICE_FILE' : 'BACKEND_DOWN')
          // Everything else goes to the worklet.
          const wm = await callRaw(method, method === 'device:consumePairLink' ? { ...args, phoneName: deviceModel() } : args)
          // A write that can change what should be scheduled: reconcile shortly
          // after, so a reminder set without ever leaving the app still lands.
          if (typeof method === 'string' && REMINDER_DIRTYING.test(method) && !(wm && wm.error != null)) scheduleRemindersRefresh()
          if (wm && wm.error != null) return replyError(id, wm.error)
          return reply(id, wm ? wm.result : null)
        }
      }
    } catch (err: any) {
      replyError(id, err?.message ?? String(err))
    }
  }

  // GrapheneOS/Vanadium resume-freeze recovery, Android only. See
  // modules/webview-recovery and WEBVIEW_FREEZE_FIX_PORT.md.
  //
  // The cached-app freezer freezes the WebView's out-of-process renderer while we
  // are backgrounded; since Vanadium 151 (2026-07-19) it comes back thawed but
  // never re-attaches its compositor to the new window surface, so the UI is
  // frozen even though JS and touch still work. Terminating the renderer on
  // resume forces a fresh one, and onRenderProcessGone below reloads into it.
  //
  // Gated on a minimum background duration: a quick app-switch never hit the
  // freezer, so reloading then would cost a visible reload for nothing.
  const backgroundedAt = useRef(0)
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') {
        if (backgroundedAt.current === 0) backgroundedAt.current = Date.now()
        return
      }
      if (state !== 'active') return
      const backgroundedFor = backgroundedAt.current ? Date.now() - backgroundedAt.current : 0
      backgroundedAt.current = 0
      // NOT after an OS screen WE opened. A file picker or a share sheet is
      // another activity, so it backgrounds us and easily takes more than 20s -
      // and the WebView is not frozen behind it, it is simply covered.
      //
      // Recovering there is actively destructive: the reload throws away the JS
      // context holding the pending request, so the reply lands on a page that no
      // longer has __pearResponse and the whole operation is silently lost.
      // Measured on the TCL 2026-07-28 picking a file to import - `Renderer
      // process crash detected` followed by three `window.__pearResponse is not a
      // function`, and an import that simply never happened.
      if (osUiActive.current) { osUiActive.current = false } else if (backgroundedFor >= WEBVIEW_RECOVERY_MIN_BG_MS) terminateWebViewRenderer()
      // Android 15+ allows only 6h of dataSync foreground service per 24h. When
      // that runs out the service stops itself (see BgSyncService.onTimeout), and
      // the allowance resets precisely when the app is foregrounded - here. Re-arm
      // so background sync resumes instead of staying dead until the next launch.
      // startBackgroundSync is a no-op if it is already running and never throws.
      bgSyncEnabled().then((on) => { if (on) startBackgroundSync() })
    })
    return () => sub.remove()
  }, [])

  // Boot watchdog: a WebView that mounts and never loads is a black screen.
  //
  // The rest of the boot path now fails open (worklet init is bounded, every
  // failure still renders), so the one remaining way to show nothing is the
  // WebView itself: the render process is bound but never paints, and nothing
  // above this line can tell. That is the same failure the GrapheneOS/Vanadium
  // freeze produces on resume, and it has the same cure - a FRESH render process,
  // not a remount - so this reuses that mechanism at boot instead of inventing a
  // second one.
  //
  // Deliberately not conditioned on a diagnosis. We have an unreproduced report of
  // a permanent black screen on Android 12 (see TODO.md) and four dead theories;
  // this does not explain it, it survives it. Whatever stops the first paint, the
  // user gets one automatic retry rather than an app that is simply dead.
  //
  // ONCE. A renderer that dies again on the reload is a real, reproducible failure
  // and a retry loop would hide it behind an endless flicker.
  const bootRecoveryTried = useRef(false)
  useEffect(() => {
    if (!html || bootRecoveryTried.current) return
    const t = setTimeout(() => {
      if (webViewLoaded.current) return // painted; nothing to do
      bootRecoveryTried.current = true
      bootLog(`webview did not load within ${WEBVIEW_FIRST_LOAD_TIMEOUT_MS}ms -> recovering`)
      terminateWebViewRenderer().then((killed) => {
        // 0 means there was no renderer to kill (iOS, or the API declined), so
        // onRenderProcessGone will never fire and nothing would reload us.
        if (killed !== 0) return
        if (Platform.OS === 'ios') newWebView()
        else webViewRef.current?.reload()
      })
    }, WEBVIEW_FIRST_LOAD_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [html])

  // iPhone: reload() would ask for PAGE_URL itself, which never loads, so a new WebView
  // gets the page again (as in PearPetal).
  const newWebView = () => {
    webViewLoaded.current = false
    setWebViewGen((n) => n + 1)
  }

  const onLoad = () => {
    webViewLoaded.current = true
    excludePageFromBackup()
    injectInsets()
    if (pendingDeeplink.current) {
      emitEvent('deeplink:invite', pendingDeeplink.current)
    }
    if (pendingNotifNav.current) {
      emitEvent('notify:open', pendingNotifNav.current)
      pendingNotifNav.current = null
    }
  }

  useEffect(() => onShared(() => emitEvent('shell:shared')), [])

  useEffect(() => {
    const sub = Appearance.addChangeListener(({ colorScheme }) => {
      emitEvent('shell:colorScheme', { scheme: colorScheme === 'light' ? 'light' : 'dark' })
    })
    return () => sub.remove()
  }, [])

  if (!html) return <View style={{ flex: 1, backgroundColor: '#0d0d0d' }} />
  return (
    <>
      <StatusBar barStyle={statusBarStyle} translucent backgroundColor='transparent' />
      <WebView
        key={webViewGen}
        ref={webViewRef}
        source={{ html, baseUrl: PAGE_URL }}
        onShouldStartLoadWithRequest={onShouldStartLoad}
        setSupportMultipleWindows={false}
        textZoom={textSize}
        onMessage={onMessage}
        onLoad={onLoad}
        // The other half of BOTH recoveries above (resume-freeze and boot
        // watchdog): reload into the fresh render process, whichever one asked for
        // it. didCrash=false is our own deliberate terminate;
        // didCrash=true is a real renderer crash, and reloading is the right
        // response to both. webViewLoaded is reset so queued IPC waits for the
        // reloaded UI rather than being injected into a dead page.
        onRenderProcessGone={(e: any) => {
          console.warn('[webview] render process gone, didCrash=' + e?.nativeEvent?.didCrash + ' -> reload')
          webViewLoaded.current = false
          webViewRef.current?.reload()
        }}
        // The same on iPhone: iOS ends the page's process while the app waits in the
        // background, and without this the screen stays black (#309).
        onContentProcessDidTerminate={() => {
          console.warn('[webview] content process ended -> new WebView')
          newWebView()
        }}
        style={{ flex: 1, backgroundColor: '#0d0d0d' }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        // iPhone: lets the page open the keyboard itself, for the next item after the
        // quantity sheet.
        keyboardDisplayRequiresUserAction={false}
        // In-WebView camera for the QR scanner (getUserMedia). Not in PearCircle
        // (it scans natively); the https://localhost/ baseUrl gives the secure
        // context getUserMedia requires.
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        // iOS: only this page. Android passes on only what the app itself may use,
        // and that is the camera (app.json blocks the microphone).
        mediaCapturePermissionGrantType='grantIfSameHostElseDeny'
      />
    </>
  )
}
