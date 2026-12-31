# 🍐✅ PearList

**Shared household lists for Android and iOS.**

PearList keeps a household's shared lists in sync across everyone's phones - groceries, to-dos, chores and notes. No account and no subscription. Nobody else can read your lists.

It also **sorts your groceries into store aisles as you type them**, entirely on the phone, so you shop one aisle at a time without a single cloud call.

Part of the [PeerLoom](https://peerloomllc.com) suite of account-free, peer-to-peer apps.

[App Store](https://apps.apple.com/us/app/pearlist/id6787974942) · [Zapstore (Android)](https://zapstore.dev/apps/com.pearlist) · [Product page](https://peerloomllc.com/pearlist/)

---

## Features

- **Shared lists per household** - one space holds many lists; anyone in it can add, check off, rename, assign and delete items, and every change syncs to everyone
- **Multiple spaces** - one identity, many private groups (family, roommates, a trip crew); switch between them, and no one sees your other spaces
- **Assign items and lists** - assign an item or a whole list to a person, so any list doubles as a shared chore board
- **Quantities, notes, links and photos** - set a quantity or add a note, a store link or a photo to any item. Photos sync to everyone in the space, like the rest of your lists
- **Check off like paper** - checked items get a felt-tip marker strike; swipe a row to delete with a quick undo
- **Join by QR or link** - scan a code or tap an invite to join a space; no account, no email
- **Grocery aisles and sections** - a grocery list groups itself by store aisle so you shop one aisle at a time; other lists take sections you name yourself. Drag to reorder either, and optionally let an aisle fold away once you have everything in it
- **Saved lists** - save a list you shop again and again, then start a fresh one from it instead of retyping the weekly shop
- **Instant aisle sorting, fully offline** - a new grocery item lands in the right aisle the moment you add it, decided on the phone with no network call. Correct one by hand and PearList remembers your choice for next time
- **Local notifications** - get a heads-up when someone assigns you an item or joins your space. PearList asks for permission the first time you open it, and you can turn them off in Settings
- **No accounts** - your identity is a cryptographic key pair generated on your device; nothing is tied to an email or phone number
- **No data collection** - only the people in a space can read its lists

---

## How It Works

PearList uses **peer-to-peer technology** powered by [Hypercore Protocol](https://hypercore-protocol.org) to sync your lists directly between the devices in your household.

### No server that stores your lists
Most shared-list apps route your lists through a central server. The app company can read your data, sell it, get hacked, go down or shut down. PearList has no such server. Your lists and photos are stored on the phones in your space. If someone in it adds a [PeerLoom Seeder](https://peerloomllc.com/seeder/support), that keeps an encrypted copy, which it cannot read.

### How sync works
When devices in the same space are online at the same time - whether on the same Wi-Fi network or anywhere on the internet - they find each other using a distributed hash table (DHT), a technology similar to how BitTorrent works. Once connected, they sync directly, device to device. On networks where a direct connection cannot be made, PearList can fall back to the PeerLoom relay, which passes on the encrypted traffic without being able to read it and keeps nothing. You can turn that off in Settings under Connect Anywhere.

### Encrypted and signed
All sync traffic is encrypted in transit. Every change to a list is cryptographically signed by the device that made it. Other members only apply changes they can verify came from someone in the space.

### Aisle sorting
A new grocery item is filed into a store aisle on the device, instantly, by a
hand-written matcher covering the common groceries and a few hundred brand
names. No network call, no API key, no account and nothing sent anywhere.

Anything it cannot place rests in "Other", where you can drag it to the right
aisle. That correction is remembered on your own phone ("Learned Aisles" in
Settings), so the same item lands correctly next time.

PearList used to fall back to a small language model on the phone for the items
the matcher missed. It was removed in 1.0.3: it placed only ~37% of those items
correctly, cost several seconds each and needed a 0.8 GB download. The matcher
measured better on its own. See DECISIONS.md.

### Pairing
You join a space with an invite link or QR code. The link holds the keys of the space and does not expire. Anyone who has the link can join, so share it only with people you trust. After joining, every device in the space remembers every other one and can sync directly.

---

## Privacy

- No accounts or sign-up required
- No analytics, tracking or telemetry
- No advertising or attribution SDKs. The only third-party code that touches the network at all is the peer-to-peer stack itself
- All sync traffic is encrypted end-to-end
- Your lists and photos stay on the phones in your spaces, plus an encrypted copy on a seeder if someone adds one

See the [full privacy policy](https://peerloomllc.com/pearlist/privacy) and a [plain-language explainer](https://peerloomllc.com/pearlist/docs/privacy-p2p) of how the peer-to-peer design protects your data.

---

## Permissions

- **Camera** - used to scan codes, such as the invite to a space, and to take photos for items, notes and your profile. Those photos sync with your space like the rest of your lists. Scanned codes are not kept.
- **Notifications** - used for alerts on your phone, such as an item assigned to you or a new member joining, and for your reminders. PearList asks the first time you open it, and you can turn them off in Settings. Notification data never leaves the device.
- **Network and local network** - used for connections between the phones in your space, including directly over your Wi-Fi, and for the relay described above. No server stores your lists. On iOS, the first-launch Local Network prompt lets same-Wi-Fi peers connect directly.

---

## Known Limitations

- **Both devices must be online at the same time** to sync in real time - you can always read and edit your own copy offline, and changes replicate the next time members' devices can reach each other
- **Background sync depends on the OS** - on Android, PearList can keep syncing while closed (a foreground service, on by default, see Background Sync in Settings), but Android 15 and newer stop it after about 6 hours, until you open PearList again. iOS pauses apps in the background, so an all-iPhone space only syncs when someone has PearList open. For always-on sync, add a [PeerLoom Seeder](https://peerloomllc.com/seeder/support) on a computer that stays on (Mac, Windows, Linux, Umbrel or StartOS)
- **No web dashboard or desktop client** - you read and edit lists on phones only, because there is no server to back a web view. To keep a copy on a computer that stays on, use a [PeerLoom Seeder](https://peerloomllc.com/seeder/support): it keeps the space in sync while phones sleep but holds the lists encrypted, so it cannot show or edit them
- **Aisle sorting only knows the words it ships with** - an unusual or misspelt item rests in "Other" until you drag it to an aisle, which PearList then remembers for that item

---

## License

[MIT](LICENSE) © 2026 PeerLoom LLC

---

## Feedback & Bug Reports

Please open an [issue](../../issues) on GitHub. Include your platform (Android or iOS), OS version and a description of what happened.
