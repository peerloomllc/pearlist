# Back up PearList's encrypted personal base to paired seeders

Status: **Approved by Tim (2027-01-01)** - implemented.

## Goal

Back up a user's encrypted personal Autobase to their paired PeerLoom Seeders so spaces created or left on one linked phone reach their other linked phone even when both phones are not online together.

## Tier

T2 (adds the encrypted personal Autobase to seeder replication; no wire format, schema or IPC break).

## Approved decisions (2027-01-01)

1. **Proposal approved:** Save this proposal locally and wait for a build slot before implementing.
2. **`seeder:stop` cleanup:** Include the personal-base `drop` call in `src/listMethods.js` so stopping a seeder also asks it to drop the uploaded personal base.
3. **Second-phone pairing:** Require both phones to be paired with the seeder (no `seeders` field added to the personal base).

## Exact changes

- **`src/seeders.js`:**
  - Import `b4a` and `currentDeviceLink` from `src/deviceLink.js` (`currentDeviceLink()` returns `null` when device linking has not started and never starts it).
  - Add `PERSONAL_PREFIX = 'personal:'` and a helper `personalEntry()` returning `[[PERSONAL_PREFIX + b4a.toString(dl.personalBase.key, 'hex'), dl.personalBase]]` only when `dl && dl.personalBase && dl.isEncrypted && !dl.personalBase.closing`, otherwise `[]`.
  - Pass `extraBases: () => personalEntry()` into `createSeeding(...)` (`@peerloom/core/src/seeding.js` already supports `extraBases`, merges it into each 5 s sweep and rebuilds peering automatically if the base rotates or closes).
  - Update `seedersFor` in `createSeeding(...)` so ids starting with `PERSONAL_PREFIX` return `pairedKeys(engine)` while space ids continue calling `seedersOfSpace(base)`.
- **`src/listMethods.js`:**
  - In `seeder:stop`, also call `s.drop(seederKey, b4a.toString(dl.personalBase.key, 'hex'))` when `dl && dl.personalBase` is present.
  - Keep `seeder:list` scoped to spaces so the personal base does not change the displayed space count.
- **Unchanged:** `DEVICE_LINK_ENABLED` (stays `false`), `src/deviceLink.js`, `@peerloom/core`, `@peerloom/device-link`, space wire format, invites and pairing.

## Encryption and privacy

- `space` records on the personal base store `groupId`, `groupKey`, `encryptionKey`, `bootstrap` and `name`.
- `@peerloom/device-link` 0.5.3 enables `encryptNewBases = true` by default and opens encrypted bases with `encryptionKey` plus a hashed DHT topic.
- Gating `extraBases` on `dl.isEncrypted` ensures an unencrypted legacy personal base is never sent to a seeder.
- `blind-peering` transmits only core keys, lengths and ciphertext blocks, never `encryptionKey` or the derived topic. The seeder cannot read records or join spaces.

## Backward compatibility

- `DEVICE_LINK_ENABLED` is `false` in all released builds, so `currentDeviceLink()` returns `null` and `extraBases()` returns `[]` for all current users.
- No PearList release shipped unencrypted personal bases, so no migration is required.
- Confirm 1.1.26 store status before merging once implemented (`RELEASE-PLAN.md` lists both sent and live).

## Rollback

- Revert the `src/seeders.js` and `src/listMethods.js` changes.
- No stored data format, key schema or protocol changes exist, so reverting stops personal-base registration cleanly on the next sweep or restart.

## Verification plan (when a build slot opens)

1. Add an in-process integration test in `test/seederBackup.test.js` against `../peerloom-seeder` over `@hyperswarm/testnet`:
   - A and B link and pair with the seeder; verify `extraBases` registers the personal base only when `dl.isEncrypted` is `true`.
   - B goes offline, A creates a space, A goes offline, B restarts with only the seeder running and joins the space.
   - Scan the seeder's stored raw blocks for the space name, `groupKey` and `encryptionKey` and assert 0 hits.
   - Rotate A's personal base and confirm the new `personal:<newKey>` id registers on the next sweep.
   - Stop the seeder on A and confirm the personal base is unregistered and dropped.
2. Run canonical verify under the memory cap:
   `systemd-run --user --scope -q -p MemoryMax=20G -p MemorySwapMax=0 npm run verify`
3. Before turning `DEVICE_LINK_ENABLED = true` later, run a two-peer device test against a real paired seeder in a separate hardware slot.
