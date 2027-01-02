# PearList Decisions

Append-only, newest on top. See Constitution §4.

## 2027-01-01 - Back up the encrypted personal base to paired seeders
Tier: T2. Proposal approved by Tim 2027-01-01 (`proposals/2027-01-01-seeder-personal-base-backup.md`).
Context: `createSeeding` in `src/seeders.js` backed up shared spaces only, not device-link's personal base. A space created or left on one linked phone reached the user's other phone only when both phones were online together.
Decision: pass `extraBases: () => personalEntry()` into `createSeeding` in `src/seeders.js`. `personalEntry` returns `[['personal:' + baseKeyHex, dl.personalBase]]` only when device-link is already running, `dl.isEncrypted` is true and the base is not closing. `seedersFor` returns `pairedKeys(engine)` for `personal:` ids and keeps `seedersOfSpace(base)` for shared spaces. `seeder:stop` in `src/listMethods.js` also asks the seeder to drop the personal base while keeping `seeder:list` scoped to spaces.
Consequences: both linked phones must be paired with the seeder to catch up while the other phone is offline. An unencrypted legacy personal base is never sent to a seeder. `DEVICE_LINK_ENABLED` remains false, so released builds see no change until linking is turned on.

## 2026-12-30 - Which entry counts no longer depends on the reading phone's clock
Tier: T3. Proposal approved by Tim 2026-12-30.
Context: a row dated more than 5 minutes ahead was refused, judged by the clock of the
phone that read it. So one phone could take a row that another refused, and a change made
on a phone that runs behind lost against what it was written over.
Decision: `src/rowDates.js`, the rule PearCare has. A row carries `after`, the date of the
row it was written over, and counts as later than that one. Otherwise the later
`updatedAt` counts, and on a tie the higher signature. No row is refused for its date;
dates past 2100 count as 2100. Deleted stays deleted. Written over a row up to 4 minutes
ahead, the new one is dated just after it, so versions up to 1.1.25 take it too.
Where `after` comes from: the row the caller read and spread, never a second read while
saving. With a second read, arming a space wrote its older copy over a group that was
saved in between, and that copy counted as the later one.
No capability flag: old versions store `after` and do not use it. Checked with 1.1.25: the
same list with clocks up to 3 minutes apart; 20 minutes apart a 1.1.25 phone keeps its old
answer until it is updated.
Not solved: two people change the same row without seeing each other's change and one
clock is wrong. The later date wins, the same on every phone.

## 2026-12-30 - Linking a phone asks first and shows the same number on both
Tier: T3. Proposal approved by Tim 2026-12-29.
Context: device linking is still switched off (`DEVICE_LINK_ENABLED`). This is the
way it links once it is on.
Decision: device-link runs with `confirmLink: true` (0.5.1). The phone that already has
the account asks "Link this phone?" with the other phone's model, both show the same six
digits, and only a tap on Link hands anything over. Cancel closes the link for good. The
link carries `v=2`; a phone or a link without it is refused with what to update.
`LinkConfirm` is rendered in main.jsx, outside App, because the question can come on any
screen, also before the app has a space.
Consequences: linking waits for a person, so `device:consumePairLink` can take the full 15
minutes of the link. No release had linking on, so there are no older phones to link with.

## 2026-12-29 - Leaving a space removes its data and keys from this phone
Tier: T2. Proposal approved by Tim 2026-12-29.
Context: closing a space only stops it. Its cores and its row in localDb's history
stayed on the phone, while the app says the space is removed.
Decision: `src/eraseSpace.js`. After the 5 second grace it purges the cores of the
space, writes localDb's current rows again, clears the older blocks and compacts the
store. A note in localDb lets the next start finish it if the app closes first.
Which cores: Autobase marks those with signed content with `referrer`, the space's
key. The cores of its unsigned view have no mark and are found by their signers or by
the hash in their manifest. If those stay, joining the same space again does not open
it: 5 of 5 runs with two real engines failed without that step, 0 of 6 with it.
Consequences: spaces left before this version stay on the phone. So do photos (own
rule, src/photos.js) and a copy set aside by "Start on this phone". Joining the same
space in the moment its cores are being removed is not guarded.
Nothing in the file is PearList's, so peerloom-core can take it over. Its note that
`core.purge()` is broken is out of date with hypercore 11.43.2.

## 2026-12-29 - A member row has a writer key only if the block says so
Tier: T3. Proposal approved by Tim 2026-12-29.
Decision: an armed space still stores the key of the block the row came in with. A
space that is not armed now stores no `_w`, also if the row came with one. Removing
someone skips a key that is this phone's own or is on the row of someone who stays,
and then reports "not cut off", as it does for a member without a key.
NO CAPABILITY FLAG: v1.0.0 to v1.1.25 never send `_w` in a space that is not armed,
so old and new peers store the same rows in normal use.
Consequences: keep `{ ...op.value, _w: w }` in that order. The stored bytes depend on
the order of the fields.

## 2026-12-29 - A row counts only under its own key and in its own space
Tier: T3. Proposal approved by Tim 2026-12-29.
Context: every phone decides by itself whether a row counts, so all of them need the
same rule for where a row belongs.
Decision: `rowFitsKey` in listWire.js. A list or item row must name the ids in its
key, a member row carries no list, item or owner fields and a `space` row must name
an owner. `space` and member rows also get `gid`, the space they were written for:
another `gid` never counts, and once the stored `space` row has one, a row without
it does not count either. putRow and publishMember add it. The owner's phone adds it
to an older space once, in `spaces:list`.
NO CAPABILITY FLAG, unlike revokeV1. The rows of v1.0.0 to v1.1.25 all fit, so old
and new peers store the same data in normal use (three real Autobase peers, each on
v1.1.25 or the new rules, with 120 more items and a restart). The rule applies as
soon as a phone updates.
Consequences: a new build must keep writing the space row by spreading the stored
one, or `gid` is lost and the write is dropped. If device linking is ever switched
on, an owner's second phone on a version before this one could write a space row
without `gid` that updated peers drop: require this version first.
Also: `_w` must be 64 hex characters before it is used as a writer key, and names
and texts from other devices leave the worklet as strings of limited length
(shownText.js), with the stored rows unchanged.

## 2026-12-10 - One chore for several people as linked copies
Tier: T2. Proposal: proposals/2026-12-10-chores-for-several-people.md (approved by
Tim 2026-12-10). Issue #276.
Context: a parent wants "Pack lunch" given to every child, each of whom must do it.
Decision: one ordinary item per person joined by an optional `crew` id, so each
person's tick is its own row and cannot be lost to last-writer-wins. Edits fan out
to every copy; ticks never do; delete fans out only from the shared row. Saved
groups ("the kids") live on the owner-only `space` row as `crews`; picking one only
ticks its members. The assignee sees only their own copy; everyone else sees one
row with "N of M done". No new namespace, so old builds see separate items.

## 2026-11-29 - Take device-link 0.2.0; republish the profile only, never spaces
Tier: T3 in the library (peerloom-device-link DECISIONS 2026-11-29, PR #19),
consumed here with Tim's approval 2026-11-29.
Context: Autobase fast-forwarded a newly linked phone past older personal-base
entries and skipped apply for them, so the phone could miss the profile and space
records written before it joined. Device-link 0.2.0 opens personal bases with
`fastForward: false` and adds `republishRecordsOnce` for phones linked before it.
Choice:
- `autobase` pinned to exactly `7.28.1`, as device-link requires.
- Once device-link is already running with a personal base (after start, `paired`
  or `personalBaseRotated`), PearList calls `republishRecordsOnce` with types
  `['profile']` and a list holding only the profile as `profileRecordOf` builds
  it. Same rule as putProfileRecord: it never starts device-link, it is gated on
  `DEVICE_LINK_ENABLED` and it never throws.
- PROFILE ONLY. The profile mirror keeps the newest by `updatedAt`
  (`decideProfileMirror` drops an equal or older one), so a stale copy cannot
  overwrite a newer name. A `space` record has no such rule: a republished one
  would make the other phone rejoin a space the person left.
Consequences: a phone that missed a space record before 0.2.0 is not repaired by
the republish. Linking is still off (`DEVICE_LINK_ENABLED` false), so no shipped
phone is in that state. test/fastForwardRepublish.test.js: a phone linked after
170 record ops holds every space and the newest name with no fast-forward (with
fast-forward turned back on it held 25 of 91 spaces).

## 2026-10-31 - A lost phone's offline edits may merge once, and that is accepted
Tier: record only, moved from TODO.md in the 2026-10-31 audit because it was never
open work. Measured in PR #133.
**A LOST PHONE'S OFFLINE EDITS MAY MERGE ONCE (LOW, 2026-07-30).** Measured
in PR #133. If someone has your lost phone and uses it while it is offline,
then it reconnects, that burst of edits MAY land in your lists. It is a race
(4 of 6 runs, then 3 of 6 in the three-peer case), not a rule.
REFINED SAME DAY, and it is better than the first write-up said: it is
ALL-OR-NOTHING AND NOBODY EVER SPLITS. A follow-up probe checked the REVOKED
phone's own view too, which the first pass never did - 5 runs, self-after and
owner-accepted matched every time (3/3, 0/0, 3/3, 3/3, 0/0). So when the
batch is discarded the removed phone DISCARDS IT FROM ITS OWN VIEW TOO. Seen
on hardware: Tim's offline item never reached the TCL and had vanished from
the iPhone by the time he looked.
NOT A BUG TO FIX, filed so it is not re-discovered as one: the writes are
CONCURRENT with the revocation - the phone could not have known - so no
design short of a synchronous revoke can reject them, and P2P has no such
thing. The phone can write nothing after it learns, and the items are
deletable like any other.
IF IT EVER MATTERS, the shape would be a client-side rule: ignore rows whose
writer is evicted and whose updatedAt is after the eviction `at`. That is a
VIEW change, so it is fork-inducing and needs its own capability gate. Not
worth it on this evidence.

## 2026-10-30 - iOS share-in goes through a Share Extension and an App Group
Tier: T2. Proposal: proposals/2026-10-29-keep-style-notes.md part 6, which left iOS to
follow Android (PR #259).
Context: iOS only lists an app in the share menu through an app extension, a separate
program that runs without the app or its worklet.
Choice: a minimal native extension (plugins/ios-share-extension, added to the
generated Xcode project by plugins/with-ios-share-extension.js) saves the share to the
App Group `group.<bundle id>` and opens pear://pearlist/share. modules/share-intent's
iOS half reads and deletes it and returns the Android shape, so the shell and the
"Save to PearList" sheet are shared. Opening the app goes through the Objective-C
runtime, since Xcode refuses UIApplication.open in an extension; if iOS ever refuses
it, the share waits and the app picks it up when it next comes to the front.
Alternatives: expo-share-intent (a dependency duplicating PR #259's Android module);
a React Native UI inside the extension (heavy, and the extension's memory cap is low);
filing the share inside the extension (it has no access to the sync engine).
Consequences: a second app ID, `<bundle id>.share`, with the App Group on both IDs and
its own distribution profile (IOS_SHARE_PROVISIONING_PROFILE). The App Group has to be
created on the Apple developer site; the API cannot.

## 2026-10-30 - Keep-style cards: colour and pin are shared fields on the list row
Tier: T2. Proposal: proposals/2026-10-29-keep-style-notes.md (PR #246), approved by
Tim 2026-10-30 with cards built first.
Context: a PearOffice tester wants a Google Keep replacement and found PearList "text
only".
Choice: `color` (one of eight names) and `pinned: true` ride the existing `list:` row,
set by list:setColor and list:setPinned, read through src/listStyle.js. Default and
unpinned are written as absent. The Lists page shows cards by default, with rows one
tap away, remembered per device. Cards are dragged into order with press and hold,
kept per space on this phone like aisle order. list:previews feeds the cards.
Alternatives: device-local pins and colours (Tim chose shared); a new namespace (old
peers drop it and the view forks, listWire.js top).
Consequences: additive. Older builds keep both fields when they change a list and do
not show them. Saved copies carry them. Labels, note photos and Android share follow
in later PRs.

## 2026-10-12 - Spaces can back up to a blind seeder, listed on member rows
Tier: T2
Context: suite proposals/2026-10-12-generic-seeder.md, phase 2. An all-iPhone
household only syncs while someone has the app open; a seeder keeps the encrypted
space available.
Choice: each device lists the seeders it paired with in a `seeders` field on its own
signed member row, and every member registers the space with every seeder a visible
member lists (src/seeders.js, on @peerloom/core's seeding). Off until a device pairs.
Stopping takes the seeder off the row and asks it to drop each space no other member
still lists.
Alternatives: a new `seeder:` namespace (old peers drop unknown namespaces and the view
forks, listWire.js top); only the paired device registering (other members' writes
would wait for it to come online).
Consequences: an added field, stored as is by older versions. A seeder cannot admit a
new phone; joining still needs a member online. Device-link stays off, so the personal
base is not involved.

## 2026-09-10 - Repair is OFFERED to everyone, because we cannot know who it will help
Tier: T3 (it re-runs the pairing flow). Proposal: PR #188. Implementation: PR #189.

THE QUESTION the proposal left open: should Repair be hidden when this phone might
be the only writer the space ever had? Rebuilding mints a new writer key, and a new
writer is admitted by an EXISTING writer. If nobody else ever had the space, nobody
can admit it, so the button cannot work and offering it is a promise we break.

CHOICE: offer it anyway, bound it, and report honestly.

WHY, and it is not a preference: we cannot tell. The writer set lives in the base's
view, and the base is exactly what will not open. Core's persistMembership writes
the SAME record shape for a space you created and one you joined, so there is no
local marker either. A flag added today would not help the phones this feature
exists for, because they were damaged before it existed.

So the alternatives were: guess and sometimes hide a button that would have worked,
or offer it and sometimes have it fail. Hiding it is worse - a user whose space
CAN be repaired and who is shown no way to do it has no route at all, while a user
whose space cannot be repaired gets a bounded 30s answer and copy that already told
them it needs another phone.

CONSEQUENCES:
- `space:repair` is bounded at SPACE_REPAIR_TIMEOUT_MS (30s) and returns
  `{ ok: false, why: 'did-not-open' }` rather than hanging. An unbounded call here
  would reproduce the exact hang the whole line of work exists to remove.
- The rebuild copy states the precondition BEFORE the tap ("It can be rebuilt from
  another phone in your household that still has the space") and the cost
  ("Anything you added on this phone that never reached anyone else will not come
  back").
- A rebuild that mounts but is not admitted lands in the EXISTING "Waiting to be
  let in" state, which already gives the right advice. No new copy for it.
- If we later want the check, the durable fix is core recording founder-vs-joiner
  in the membership record. Worth doing for future damage, worthless for today's.

ALSO DECIDED, smaller: a retry is offered before a rebuild, and the rebuild is
unreachable until the retry has failed. A 15s mount timeout is not proof of damage -
a slow phone with a large store times out on a healthy space - and a one-tap rebuild
there would throw away a good local writer for nothing.

## 2026-07-31 - Removing someone from a space is a ROSTER action, not a lock
Tier: T2 (it changes what a shipped security control promises). No wire change.
This records a deliberate trade, so nobody rebuilds removal on the assumption it
is a boundary - and so nobody "fixes" the re-admission back out without knowing
what it costs.

WHAT WAS MEASURED. peerloom-core#19 made a revoked writer keep asking to be let
back in, and made the admitter stop refusing forever. That was to fix a real
complaint: "Add back" reported success while the restored member silently still
could not write, until they force-quit the app. The roster said one thing and the
truth was another.

The side effect, measured in test/removalStaysRemoved.test.js against real
Autobase peers over a real pair channel: on an ARMED space, the owner's own phone
applies a FRESH admission for the writer it just revoked, within seconds, with
nobody asking. Admissions for that writer went 2 -> 3 and the removed peer was
writing again. A CONTROL with the pair channel removed shows the same removal
taking effect and staying, so the removal itself is sound - the connection undoes
it.

IT IS A REGRESSION, NOT A PRE-EXISTING HOLE, and that was checked rather than
assumed: the same test run against the previous engine finds no re-admission,
because a revoked device used to stop asking. It was first reported to Tim the
other way round, as "widening an existing hole", and corrected once measured.

WHY THE TWO CANNOT BE TOLD APART. A phone that was thrown out and a phone the
owner just added back make the IDENTICAL request: "I cannot write, let me in."
Nothing on the wire distinguishes them. Spaces keep no denylist, deliberately -
test/readmission.test.js pins that as the choice that makes recovering from an
accidental removal possible at all. So supporting Add back over a live connection
and refusing a thrown-out phone over the same connection are the same code path.

THE DECISION (Tim): "What I want is this: If a user pairs a device both devices
become like one person with all the same permissions for a space so that a user
can do all the same things on either device. I don't care about 'if they lose
their phone and need to revoke access' because they can just delete a space and
create a new one."

So: keep the fix. Removal means "get them off my list and stop them touching
things", and deleting the space is the answer for getting someone out for good.

WHAT CHANGED AS A RESULT. The removal confirm stopped promising a lock. It said
"can no longer change anything here", which is false while the removed phone is
connected. It now says removal is not a lock and points at making a new space.
That is the second time this dialog has had to walk back a promise it could not
keep (the un-armed hide-only case, earlier the same day), and the pattern is
worth naming: every sentence here should describe what the code does, never what
the feature is called.

NOT DONE, deliberately: the arming and capability machinery stays. It is built,
tested, shipping and harmless, and ripping it out on the back of this would be a
large change justified by a small one. If removal is ever wanted as a real lock,
the engine already has the `authorizeWriter` hook for it - what is missing is a
replicated record of who was deliberately revoked, which is a T3 with a proposal.

## 2026-07-30 - promote1 ships WITH device linking, not after it
Tier: T3 (it decides when a consensus rule reaches users). No code change:
`armRevocation` already sets revokeV1, revokeV2 and promoteV1 in a single write
whenever every member advertises support, so "ship all three" is what the code
does today. This records WHY that is now deliberate rather than incidental.

THE QUESTION. promote1 is the THIRD capability gate, on top of revoke1 and
revoke2. Each one is a rule every peer must apply identically: a peer that does
not understand it computes a different indexer set or a different view, and the
space SILENTLY FORKS. That is why each stays dormant until every member
advertises it and the owner arms it. Shipping three such rules in one release
has a bigger tail than shipping two, and promote1 rides on device linking, which
has not shipped at all. The open question was whether to hold it back.

WHAT DECIDED IT: THERE ARE NO ARMED SPACES IN THE FIELD. 1.0.4 is the last
release (2026-07-26/27); every one of the removal, revocation and promotion PRs
landed 2026-07-29/30, after it. So no user has ever armed a space, and nothing
out there can be forked by adding a rule.

That inverts the usual caution. Holding promote1 back does not avoid the risk -
it creates the harder version of it: spaces armed WITHOUT promote1 would then
need the flag added underneath them later, through the catch-up path at
listMethods.js:884. That path exists precisely because an armed space otherwise
never picks up a capability added afterwards, and it has never run in the field
either. Deferring therefore trades one unproven mechanism for two.

AND THE TRAP IS USER-VISIBLE MEANWHILE. Without promote1 the phone that created a
space is its only indexer, Autobase will not remove the last indexer, and a button
labelled "remove this phone" locks its own user out - watched on hardware
2026-07-29. Shipping two gates means shipping that.

WHAT THIS DOES NOT CLAIM. The rollout-tail argument against three-at-once is
sound and is not being dismissed; it is outweighed only because the field is
empty. If device linking slips until after a release that arms spaces, THIS
DECISION MUST BE REVISITED - the premise is a date-sensitive fact, not a
principle.

EVIDENCE IT WORKS: hardware-proven 2026-07-30 on the TCL + an iPhone Simulator,
in both arming orders (arm-then-link and link-then-arm), with both peers
promoting the same key. See DONE.md of that date.

## 2026-07-31 - 'Invalid checkout' is an upstream silent skip, not a PearList bug
Tier: T1 for the code (a test only), but recorded here because the earlier
diagnosis in TODO.md was WRONG and a wrong diagnosis that stays on file gets
retried.

WHAT IT IS. `ERR_ASSERTION: Invalid checkout 16 for batch, length is 0` is three
lines in two upstream libraries:

  hypercore/lib/copy-prologue.js:17
    if (src.length < prologue.length || prologue.length === 0) return
  autobase/index.js:1570 (_migrateView) and :1522 (_applyFastForwardMigration)
    const batch = next.session({ name: 'batch', overwrite: true, checkout: N })
  hypercore/index.js:420
    if (checkout > this.state.length) throw ASSERTION(...)

copyPrologue copies nothing when the source is shorter than the prologue, and
says nothing about it - no throw, no warning, no return value. Autobase then
checks the fresh core out to N anyway. Nothing was copied, so its length is 0,
and N > 0.

The fast-forward caller is the worse of the two. It wraps the copy in
`try {} catch {}` commented "we might be missing some nodes for this, just
ignore, only an optimisation", and the very next line makes it mandatory.

WHY IT LOOKED LIKE A PAIRING BUG. A view migration triggers it; an indexer-set
change triggers a view migration; and `addWriter` with `indexer: true` is an
indexer-set change. `ctx.append(groupId, {type:'addWriter'})` was the messenger,
not the cause. The FIRST diagnosis - apply-context reentrancy - was wrong, and
deferring the append could never have helped.

WHY THE NUMBER MOVED 15 -> 16. It is the view length being migrated to, so it
tracks the space's state. Not a race. It is NOT the fast-forward minimum, which
is also 16 (autobase/lib/fast-forward.js:8) and is a coincidence worth naming
because it invites exactly the wrong conclusion.

WHY IT TOOK THE APP DOWN RATHER THAN FAILING THE PAIRING. Measured, and it is the
part that matters most: the assertion escapes TWICE. `ready()` rejects, AND the
same error surfaces again outside that promise. A caller that awaits in a
try/catch and reports cleanly still dies. So no try/catch at any call site could
have saved the app - only the Bare-level guard added in PR #147, which is now
load-bearing rather than belt-and-braces.

RULED OUT, measured rather than reasoned:
  - Retention pruning. `clear()` leaves the Merkle tree intact and drops only
    block data, and copyPrologue reads straight through it. PearList prunes every
    30 minutes, so this was the obvious suspect and it is not the cause.
  - Ordinary replication lag. A peer whose system core is at 91 and whose view is
    at 41 migrates safely, because it only ever migrates to what IT has indexed.

STILL OPEN. Which app-level sequence puts a peer into the precondition - a local
view core behind the length being migrated to. Four in-process Autobase harnesses
failed to produce it, because in-process peers replicate fully and instantly and
so never fast-forward. The remaining suspect is the fast-forward path, the one
place a system is adopted from a remote peer WITHOUT the matching view blocks and
the one place the missing-node error is deliberately swallowed.

THE MITIGATION NOT TAKEN. Passing `fastForward: false` to Autobase would remove
that path outright. Not done: it is a T2 call that trades catch-up speed for it,
on a suspicion rather than a reproduction. Decide it if the fast-forward repro
lands.

## 2026-07-28 - Recovery phrases are English only, and the other eleven wordlists
## are dropped from the bundle
Tier: T2. The size change is mechanical, but it narrows what a restore will
accept, which is a product limit rather than a build detail and so is written down
here rather than left in a commit message.

WHAT CHANGED. `bare-pack` now runs with `--imports scripts/bare-imports.js`, which
substitutes `bip39-mnemonic`'s `wordlist` module for `src/vendor/bip39-wordlist.js`
at bundle time. Only `loadWordlist` and `detectLanguage` are replaced; every line
of BIP39 arithmetic stays upstream's, so there is no fork of the cryptography.

WHY. The worklet bundle is not tree-shaken, so a reachable-but-unused `require`
costs its full weight - the same lesson as the tinyld table dropped in PR #82.
bip39-mnemonic ships twelve wordlists plus a 578 KB reverse lookup table whose
only job is guessing which language a phrase is written in. All thirteen files were
landing in the bundle: 841 KB for a feature we never use.

THE LIMIT, stated plainly because it is the part a user could hit. PearList only
ever MINTS English phrases - device-link's `generateMnemonic` takes bip39's
`english` default and never passes a language - so it only ever needs to READ
English. A phrase generated by some OTHER app in another language will not
validate here. It is REJECTED rather than misread: `detectLanguage` returns null,
`mnemonicToEntropy` throws, and `validateMnemonic` returns false. Whatever slice 3
puts on screen for a failed restore has to be honest about this, because "that
phrase is not valid" would be wrong - it is valid, we just do not read that
language. If cross-app restore ever becomes a real requirement, reverting is one
line in scripts/bare-imports.js.

WHY THE OVERRIDE RATHER THAN FIXING IT AT THE SOURCE. bip39-mnemonic is a
Holepunch package and the wordlists are required by BOTH device-link's identity
module and keet-identity-key's keychain, so no change on our side of the import
reaches them. A package.json `imports` entry would, but Bare's arbitrary-specifier
keys are invalid in Node and would break device-link's own test run. The bundler
override touches neither package and is confined to this app's build.

PINNED BY TESTS, because it fails silently both ways. The map is GLOBAL - a key
matches that specifier anywhere in the graph - so it could grow a second consumer
and hijack an unrelated package, or stop matching and quietly regrow the bundle
with nothing failing. test/bundleTrim.test.js asserts the override has exactly one
consumer, that no upstream wordlist survives in either bundle, that our vendored
copy still equals the installed one, and that English phrases produce identical
results through both wordlist modules.

MEASURED: worklet bundle 6,471,771 -> 5,630,319 bytes and the arm64 debug APK
72,581,873 -> 71,740,397. The delta is 841 KB in both, 1:1, because RN leaves the
bundle asset uncompressed in the APK so it can be memory-mapped.

WHAT THIS DOES NOT FIX. It is 841 KB of device-link's +2.6 MB, not the whole
thing. The rest is `@peerloom/device-link` carrying its own nested copies of
hypercore, autobase, hyperbee, sodium-native and friends alongside the copies
`@peerloom/core` already brought: 1,377 KB of it byte-for-byte identical to
core's, verified by hashing every pair. That also means the two engines get
SEPARATE module instances of Hypercore and Autobase while sharing one Corestore,
which is worth thinking about on its own terms and not as a size question. Left
open in TODO.md.

## 2026-07-28 - Ownership recovery: WON'T BUILD, export/import supersedes it
Tier: would have been T3 (who is trusted to write the `space` row). Proposal
PR #114, proposals/2026-07-28-space-ownership-recovery.md. Decided against on
2026-07-28 by Tim, after the backup shipped in the same session.

Context: a user reinstalled, which destroyed the identity his space was owned by.
The proposal recommended a pre-designated successor plus shrinking what ownership
gates, and that was accepted the same afternoon - then reversed once the backup
was actually in and its consequences were followed through.

WHY NOT. Ownership gates exactly four things: rename, delete, evict/restore, and
arming revocation. Export/import now covers or beats every one of them.

The decisive one is EVICTION, because it is the only reason anyone actually wants
owner powers back. member:remove only HIDES a member - our own comment says the
device stays an admitted writer and keeps reading - and revocation stops writes,
not reads. proposals/2026-07-13-writer-revocation.md already stated the answer:
"Cutting off reads means re-keying... it means a NEW space. That already works
today with zero new code... If the goal ever becomes 'they must not see our
lists', build nothing here - do that instead."

That was written when recreate-and-re-invite meant retyping every list by hand.
Export/import IS that path, now costing one file and a few invites - so for the
case people actually care about it is STRONGER than either eviction or revocation,
because a new space has new keys and the removed person genuinely cannot read it.

What ownership recovery would still have bought: keeping the same space id and not
re-sending invites. Against a T3 trust change, a capability-gate rollout requiring
every member to update, fork risk on apply, and a "recover this space" button that
in a two-person household is indistinguishable from "take this space from my
partner" - in an app for couples. Not worth it.

DOES NOT APPLY TO the user who prompted it. His device was never ADMITTED as a
writer, and admission does not involve the owner at all (PearList passes no
mintAddWriter and no authorizeWriter, so any writer admits). Ownership recovery
would have left him exactly where he was.

Recorded here rather than left as a TODO so it does not come back on intuition.
If it ever does return, the thing that would change the answer is a case where
keeping the SAME space id matters more than removing someone - and none has been
seen yet.

## 2026-07-27 - Daily reminder: which lists count, and USE_EXACT_ALARM
Tier: T1 (app-local policy + one Android permission; no wire, pairing or data
change). PR #105, P1 of proposals/2026-07-27-reminder-notifications.md.

Context: the first real daily digest to fire on a phone named a SHOPPING list,
and the time picker could not be used at all (a React remount bug, see DONE.md).
Testing on a device produced both; the green gate produced neither.

Choice 1 - which lists count. Chores, to-dos and untyped lists count. GROCERY
lists never do (Tim): a shopping list is a thing you carry to a shop when you
happen to go, not work that is overdue, so a daily "you still have milk on the
list" is noise. Untyped lists DO count (Tim): an untyped list is usually a
checklist of things to do, and it is the default kind for a list created by just
typing a name. Notes never count for a separate and harder reason: a note stores
one item row per LINE (2026-07-20 note lists) and those rows are never checked,
so counting them reports a two-paragraph note as ~20 open tasks.
Implemented as an ALLOWLIST (`DIGEST_KINDS`), not a denylist, so a kind invented
later has to opt in rather than start nagging by accident.

Choice 2 - exact alarms. `android.permission.USE_EXACT_ALARM` is now declared in
app.json. Measured before: expo-notifications scheduled the reminder INEXACTLY
(`dumpsys alarm` showed `window=+2m11s`; one set for 15:05:00 was still pending at
15:05:43). expo-notifications already calls `setExactAndAllowWhileIdle` whenever
`alarmManager.canScheduleExactAlarms()` is true, so declaring the permission was
the whole fix - no code change. Verified after: `window=0
exactAllowReason=policy_permission`, and the permission is `granted=true` with NO
user prompt.
Chosen over SCHEDULE_EXACT_ALARM, which on Android 13+ needs an explicit user
grant through a Settings screen and would leave the feature silently inexact for
anyone who never went there. Chosen over accepting the drift because nobody had
measured how far it slips under Doze overnight, which is precisely when a morning
reminder sits.
KNOWN COST: USE_EXACT_ALARM is a Google Play policy-restricted permission,
intended for apps whose core function is alarms, timers or calendar reminders.
PearList is a shared-list app WITH reminders, so this is arguable at review rather
than clearly in bounds. Tim's call, made with that flagged. If Play pushes back,
the fallback is SCHEDULE_EXACT_ALARM plus a Settings deep link, accepting that
users who skip it get the old inexact behaviour.

## 2026-07-26 - A vendored native addon outlives the dependency that brought it
Tier: T1 (build-script guard; no wire, pairing or data change). PR #99.
Context: PearList's QVAC dependency was removed, `npm run verify` was green,
`expo config --type prebuild` resolved clean and the Android APK contained no ggml
library anywhere. The iPhone IPA still shipped ELEVEN qvac frameworks - 40 MB of
68 MB. The archive succeeded and the app ran, so nothing reported a problem.
Cause: `react-native-bare-kit.podspec` vendors `ios/addons/*.xcframework` BY GLOB,
and that directory is a cache INSIDE node_modules that only ever grows. `expo
prebuild` writes addons into it, `npm install` does not clean files a plugin wrote
into an already-installed package, and every rsync to a build host excludes
node_modules. No step on the normal path removes an addon once it lands.
Choice: prune stale qvac addons before `pod install` in both iOS scripts, via
scripts/prune-stale-bare-addons.sh. Safe unconditionally - this repo has no QVAC
dependency, so any qvac addon is stale by definition.
Duplicate addon VERSIONS are warned about and NOT deleted (bare-fs 4.7.2 beside
4.7.3, rocksdb-native 3.17.0 beside 3.17.2). Choosing which copy to drop needs the
version the worklet bundle was built against, and dropping the wrong one turns a
size problem into ADDON_NOT_FOUND at init - null localDb, every worklet method
failing, iOS only. Warning is the safe half of the fix.
THE GENERAL LESSON, which is why this is a decision and not a bug fix: removing a
dependency from package.json does NOT remove what it wrote into node_modules, and
a glob in someone else's podspec will keep shipping it. Verify, config resolution
and the Android build were all green and all blind to it. The only thing that
caught it was building the artifact and reading what was inside. Treat "the
dependency is gone" as a claim about source, never about the shipped binary.
Consequences: IPA 68.5 -> 39.7 MiB. `bare-ffmpeg` (12 MB, the largest single item
left) is vendored by the same glob and PearList has no obvious use for it - filed
in TODO rather than removed here, because unlike qvac it cannot be shown stale by
inspection alone.

## 2026-07-26 - The on-device model is REMOVED, keyword-only aisles stand alone
Tier: T2. No proposal: this retires a shipped feature rather than adding one, and the
measurements below were the deciding artifact. Reverses the follow-through promised in
the 2026-07-11 entry below. PRs #98 (features) and this one (the dependency).
Context: PearList shipped a QVAC-hosted small language model as the fallback for
grocery items the keyword pass could not place, plus a recipe -> items expander. A day
of benchmarking on both platforms (metadata/bench/) measured what it actually bought:
  37%  of the items that reached it placed correctly (1702 calls, two hosts), with 36
       of 70 wrong in EVERY prompt variant tried
  4.0s per item at best, 6.5s as shipped - per item, so a batch is a minute of spinner
  0.8GB downloaded, ~2GB resident: unusable on a 3GB iPhone, and the TCL killed other
       apps to fit it
  0    users could have benefited on iOS since 1.0.2 anyway - it could not start there
       at all (PR #94) and nobody noticed for five weeks, which is its own verdict on
       how much the feature was carrying
Meanwhile the keyword pass places 23 of 26 realistically-written items instantly, and
gained 346 brand names the same day (PR #95).
Choice: remove it outright rather than keep it behind the off-by-default toggle. A
coin-flip that costs four seconds and 0.8GB is worse than the thing it was protecting
against, which is an item resting in "Other" until you drag it - one gesture, and
Learned Aisles then remembers it. Keeping it "just in case" would preserve the
download, the RAM ceiling, the ~half of the binary its native backends occupied and a
second classifier path to reason about, in exchange for a fallback we would not
recommend anyone enable.
KEPT: `classifyItem` in listMethods.js stays as the seam, and `ai:categorize` /
`ai:categorizeList` / `ai:setCategory` keep their names and wire shape. The methods are
load-bearing for user drags and Learned Aisles overrides, and renaming them off "ai:"
would be a wire change (T3) bought with nothing but tidiness. Also KEPT: Learned
Aisles itself, which is device-local text -> aisle memory read by the KEYWORD
classifier and never needed the model.
Bytes, not just code: removing a feature does not remove what it downloaded, so launch
does a one-time purge of Documents/.qvac and the AsyncStorage flags, via
expo-file-system rather than the SDK - the whole point is that nothing imports @qvac.
Consequences: no QVAC dependency, no llamacpp/ggml native libs, no expo config plugin,
no generated worker bundle to hand-sync to the Mac before an archive (the hard gate in
ios-appstore.sh and scripts/sync-qvac-worker.sh both go), and no Metro resolver shim
for langdetect (PR #82's 2MB trim is moot). The bench data stays in metadata/bench/ so
this is not re-proposed from intuition. If a classifier ever earns its place again, the
seam is where it plugs in - and the bar is now measured, not assumed.

## 2026-07-23 - The off-LAN backstop is a relay POLICY, not a relay MECHANISM
Tier: T2. Proposal: 2026-07-23-blind-relay-adoption (the T3 design and the node are
PearTune's, ../peartune/proposals/2026-07-23-blind-relay.md).
Context: PearList is phone-to-phone, so both ends can be on a carrier CGNAT - the
hardest hole-punch case - and there is NO blind seeder for PearList to bridge them.
A pair that cannot punch has no path at all today, not a slow one.
Choice: point the swarm at the shared PeerLoom blind relay. Three things fell out of
reading the source before writing code, and each removed work the draft assumed:
- HYPERSWARM ALREADY DOES THE ESCALATION. 4.17.0 accepts `relayThrough` and sets
  `forceRelaying` after HOLEPUNCH_ABORTED / DOUBLE_RANDOMIZED_NATS /
  REMOTE_NOT_HOLEPUNCHABLE. We supply a policy function, not a fallback path. No raw
  `dht.connect`, no second transport, no per-peer bookkeeping.
- THE REMOTE PEER NEEDS NOTHING. hyperdht 6.32 relays on `payload.relayThrough` alone
  (connect.js:518, server.js:401), so one end escalating is sufficient. No coordinated
  rollout: a new peer and an old peer still connect.
- NO CORE CHANGE. Core's `createSwarm` seam already exists, so PearList attaches
  `relayThrough` itself. Considered pushing a `relayThrough` option into
  @peerloom/core so every core app inherits it, and deferred: it costs a second repo
  and a merge-order dependency for a knob only one app currently wants. Revisit when
  a second core app needs it, at which point the policy module moves, not the wiring.
`relayThrough` is a FUNCTION rather than the key itself, which is what makes the
privacy toggle live: the next dial after the user flips it already obeys, with no
reconnect. Its cache starts UNHYDRATED and relays nothing until the stored preference
is read, so opting out cannot be defeated by the startup window; a read that throws
falls back to ON, so a database hiccup cannot silently disable the backstop.
Honesty constraint on the copy: the relay sees which two device keys talk and how many
bytes, and the Settings explainer says so. "It cannot read your lists" is true;
"it sees nothing" would not be.

## 2026-07-20 - A note is one row PER LINE, not one body field
Tier: T2. Proposal: 2026-07-20-note-lists (APPROVED, PR #72).
Context: a user asked for "somewhere to put notes that aren't a check list". Items
already carry a per-item `note` field, so the gap is text not attached to an item -
today you invent a fake checklist item to hang it on.
Choice: a fifth list `kind`, 'note', whose body is one ordinary `item:` row per LINE,
each carrying a new optional `ord` fractional index. Three parts:
- LINES, NOT A BLOB. The cheap build is a `body` string on the list row. Rejected:
  every row is last-writer-wins (rowApplyDecision), so one blob makes the unit of
  conflict the ENTIRE document and the later of two concurrent saves silently erases
  the other's paragraphs. A shared household note is exactly what two people type
  into at once. One row per line keeps LWW but shrinks the conflict unit to a line -
  the same exposure a checklist item already has. Only a same-line collision can now
  lose text.
- THE `item:` NAMESPACE, NOT A NEW ONE. applyListOp drops keys outside NAMESPACES, so
  a `para:` prefix would make an old peer SKIP the op while a new peer put()s it.
  Divergent views, and Autobase indexers sign the view, so a released space forks.
  Same reasoning as the 2026-07-13 eviction entry below.
- `ord` IS A FRACTIONAL INDEX, and it is SHARED, unlike itemOrder. An integer position
  renumbered on insert would rewrite every row in the note on every insert, which is
  the whole-document clobber the line split exists to avoid. A fractional index makes
  an insert touch ONE row.
Saving is a THREE-WAY MERGE, not an overwrite: the editor sends the rows as it LOADED
them plus the current lines, and note:save re-reads the stored rows and applies
baseline -> lines against them. A line a peer added mid-edit is not in the baseline,
so nothing in the plan refers to it and the save cannot tombstone it.
Consequences: a stale editor's save does NOT resurrect a line someone else deleted
(its baseline and its text agree nothing changed, so it plans nothing and the deleter
wins) - the alternative is that anyone with the note open silently undoes everyone
else's deletions. planNoteSave re-derives the baseline's order from the stored ords
rather than trusting the caller, because an out-of-order baseline would silently
degenerate into delete-everything-then-reinsert. Compat: an old peer stores a
kind:'note' row verbatim and renders it as a generic checklist; `ord` is additive and
ignored there, so a mid-note insert can look out of order until it upgrades. Cosmetic,
self-correcting, no fork, no migration.

## 2026-07-13 - Writer revocation: gated, one-way, and it stops WRITES only
Tier: T3 (Autobase writer membership is consensus state). Proposal:
2026-07-13-writer-revocation (APPROVED). Phase 2 of the eviction work.
Context: PR #68 HIDES an evicted member. Their device stays an admitted writer and
can still change the space.
Choice: an owner-signed `revokeWriter` op -> base.removeWriter, behind a capability
gate. Three parts, all forced by measurement, not taste:
- SCOPE: it stops WRITES, never READS. Core has no peer blocklist (swarm connection
  -> store.replicate unconditionally), so an evicted device keeps the topic + key and
  replicates forever. Cutting off reads means re-keying = a NEW space, which already
  works (everyone leaves, one recreates). The UI says "stronger removal", never
  "block".
- THE GATE IS MANDATORY, not an optimisation. A spike (now peerloom-core
  test/writer-revocation.test.js) showed an old-code BYSTANDER that ignores a revoke
  op keeps accepting the revoked writer's blocks and SILENTLY forks the space -
  nothing throws. So revocation stays dormant until the owner ARMS it (space.revokeV1),
  which they may only do once every member EXCEPT the target advertises `caps`. The
  target is excluded on purpose: the stale device we want gone is exactly the one that
  will never advertise, so requiring it would mean the gate never opens.
- THE BINDING MUST COME FROM node.from.key. removeWriter needs the Autobase WRITER
  CORE key; the roster is keyed by IDENTITY pubkey; nothing maps between them. A
  self-declared mapping lets a member claim a VICTIM's writer key and have the owner
  revoke the victim. The only unforgeable source is which core actually appended the
  block. Recording it changes the view, so it is gated too.
Alternatives: block reads (IMPOSSIBLE without re-keying, see scope); admit writers as
indexers (kept for existing spaces; once armed, new writers are admitted as
NON-indexers so revocation never touches the indexer set - liveness checked: with the
owner offline members still collaborate, and the signed frontier stalls the same as
today).
Consequences: ONE WAY (no un-arming). A device that has NOT been online since arming
has no binding and can only be HIDDEN, never cut off - so arm EARLY; the UI says so
rather than pretending. Suite-wide: the engine hooks (authorizeRevoke, admitWriter)
live in @peerloom/core and default to today's behaviour, so PearCal/PearGuard are
unchanged until they opt in.

## 2026-07-13 - Member removal rides existing rows, NOT a new namespace
Tier: T2 (additive fields on two existing rows; no new key type, no pairing or
crypto change). Proposal: 2026-07-13-space-member-eviction (APPROVED).
Context: there was no way to remove a member. A wiped or replaced device sat in
the roster forever (MembersBar, member count, assignee picker) with no exit, and
`member:{pubkey}` rows are owner-scoped so only that device could ever retract
its own row - precisely the device we no longer have.
Choice: the owner evicts by adding the pubkey to an `evicted` map on the EXISTING
`space` singleton, which is already owner-gated in applyListOp (only the
established owner's signed update is accepted), so eviction needed no new trust
gate. A member leaves by setting `left: true` on their OWN roster row, which the
owner-scoped rule already permits. member:getAll filters `evicted`, `left` and
(latent bug, fixed) `deleted`, so every membership surface is fixed at once.
Alternatives:
- A new `evict:{pubkey}` NAMESPACE (the obvious design, REJECTED). applyListOp
  drops keys outside NAMESPACES, so an old peer would skip the op while a new peer
  put()s it. The two then compute different Hyperbee views from the same op log,
  and Autobase indexers SIGN the view: that is a fork, not a cosmetic difference.
  It was survivable when `member:` itself landed as a new namespace (2026-06-30,
  pre-v1.0.0, no old peers). It is not survivable now that v1.0.0 is in three
  stores. Additive FIELDS on existing rows are stored verbatim by view.put, so old
  peers store byte-identical values and merely fail to interpret them (they keep
  showing the member; cosmetic, no divergence).
- A member-row TOMBSTONE (REJECTED): rowApplyDecision enforces no-resurrection, so
  it would strand a re-invited member as permanently unrosterable. Both flags are
  revocable for exactly this reason, which is what makes member:restore possible.
Consequences: removal HIDES, it does not revoke. An evicted device stays an
admitted Autobase writer and can still read the space it already has, so the UI
says "remove", never "block". Real revocation (base.removeWriter, which exists in
Autobase 7.28.1) is consensus state and forks old peers, so it needs a capability
gate and is a separate T3. Restore MUST be reachable from the UI (a "Removed"
section, owner only): an evicted pubkey stays evicted even if that device rejoins
with a fresh invite, since only the owner can clear it. A stale OWNER is still a
dead end (open question: owner hand-off). Suite-wide gap; promote to
@peerloom/core if the shape holds.

## 2026-07-12 - Manual user-defined sections for non-grocery lists
Tier: T1 (reuses the existing `category` field + loosened validation; no new key
type, pairing, or encryption change).
Context: grouping like grocery aisles was requested for other list types. Aisle
grouping only works for groceries because store aisles are a universal, stable,
externally-defined taxonomy; chores/to-dos/generic lists have none. So AI grouping
there is low value + inconsistent (see the cat/dog-food 1B-model wobble). Manual
sections give the structure without a model.
Choice: non-grocery lists (chore/todo/list) get user-defined SECTIONS, which are
just the same `category` string on items (already synced) - no built-in taxonomy,
no classifier, no AI. The grocery grouping stack was generalized (orderAisles /
AisleGroupedItems / useAisleDrag / the picker take a `builtins` taxonomy + a
fallback label + a noun) so both paths share one code path. A list renders flat
until the first section exists, then switches to the grouped view (collapse +
drag reused). Ungrouped items sit under an "Ungrouped" header. ai:setCategory now
also CLEARS the category (empty/null on the user path) for a "No section"/"No
aisle" option. Sections are per-list (derived from that list's items); no synced
section registry (same lightweight call as custom aisles).
Rejected: AI-driven grouping for non-grocery lists (low value, inconsistent); a
synced section registry (more surface than the need). AI-for-lists (e.g. recipe
-> grocery items) is tracked separately as a later exploration.

## 2026-07-12 - Custom aisles + 3 new built-ins + pin user choices
Tier: T1 (additive/loosened validation on the existing `category` field + `catBy`
marker; no new key type, pairing, topic, or encryption change).
Context: users need to (a) file an item by hand into any aisle - including one with
no items, which drag can't reach - (b) keep an item where they put it (the AI kept
re-sorting anything under 'Other', inconsistently), and (c) make their own aisles
(e.g. "Sushi").
Choice:
- `catBy:'user'` marks a hand-chosen aisle (picker or drag); the AI fallback skips
  catBy:'user' items, so a choice sticks on every peer and an item can rest under
  'Other' on purpose. AI write path omits `by`, so auto-classify never pins. (PR #53.)
- Custom aisles are just user-authored `category` strings, NOT a new synced
  registry. `ai:setCategory` accepts a sanitizeCustomAisle() string only on the
  user path (by:'user'); the classifier stays locked to the built-in AISLES enum
  (keyword rules + the QVAC grammar). Grouping treats any non-empty label as its
  own section (bucketOf); old app versions degrade by showing unknown labels under
  'Other'. An empty custom aisle disappears (no items = no section); the picker
  re-offers recently made names from a device-local per-space list.
- Added built-in aisles Baking, Condiments, Alcohol (aisles.js AISLES + keyword
  rules + app/qvac.ts enum kept in sync). Moved flour/sugar/bisquick/crisco ->
  Baking, ketchup/mustard/mayo/heinz/hellmann -> Condiments, beer/wine -> Alcohol.
Rejected: a synced custom-aisle registry with rename/delete + per-space/per-list
scope. More surface (new key type, merge rules, T2 proposal) than the need; the
string-on-item approach already syncs and satisfies "create an aisle". Revisit if
rename/delete or persistent empty aisles are wanted.

## 2026-07-11 - Grocery aisle categorization (category field + grouped UI)
Tier: T1 (additive field + new read-only-ish methods; no pairing/topic/encryption
change).
Context: PearList's backlogged "categories/aisles" feature - group a grocery list
by supermarket aisle so it maps to how you shop.
Choice: add an optional `category` aisle label to the item row, written by new
`ai:categorize` / `ai:categorizeList` / `ai:setCategory` worklet methods, and
group grocery lists by aisle in the UI (collapsible sections + long-press
drag-reorder). Classification goes through a single seam (`classifyItem` in
listMethods.js -> `classifyAisle` in aisles.js), backed by a pure offline keyword
classifier - instant, deterministic, works on every device, no dependencies.
`category` is additive: old peers accept + ignore it, non-grocery lists never show
it, so no merge rule changes. Aisle order + collapsed state are device-local
(localStorage), NOT synced; dragging an item onto another aisle recategorizes it
(via ai:setCategory, which does sync).
Alternatives: compute categories per-device as presentation only (rejected -
categorize once and sync the result so low-end/AI-less devices still see aisles).
Consequences: the `classifyItem` seam is the swap point for a smarter classifier
(an on-device LLM is layered in a separate follow-up branch, keeping the keyword
pass as the always-available baseline).

## 2026-07-07 - @peerloom/core stays one package with subpath exports (split CLOSED)
Tier: T0 (design decision + documentation; no code change). Resolves the open
question in proposals/2026-06-30-pearlist-core-extraction.md and the "core package
split" backlog item.
Context: the extraction proposal left open whether to keep a single @peerloom/core
with subpath exports or split into @peerloom/core + @peerloom/seeder +
@peerloom/device-link. Backlog carried "single package for v1, split once proven."
Findings: core is 828 LOC across 7 files and ALREADY ships subpath exports
(identity, records, swarm, ids, pairing, engine), so fine-grained imports exist
without multiple packages. It is tightly coupled around engine.js (493 LOC), which
requires identity/swarm/ids/pairing; records requires identity. Both consumers
(pearlist and pearpetal) use the engine, so nobody wants an engine-less subset. The
optional Tier-3 modules the split targeted (seeder, device-link, invite-kit) were
never built, so there is nothing optional to carve out. Splitting the base
substrate would fragment an interdependent unit and worsen the existing cross-app
native-version lockstep (see core's rocksdb-native pin) for zero functional gain.
Decision: keep @peerloom/core as a single package with subpath exports. Close the
split question and the backlog item.
Reopen trigger: only when an actually-optional, independently-useful module
(blind-seeder, device-link, invite-kit) is BUILT and an app wants it WITHOUT the
engine. Then extract that one module into its own package. Do not split the base
substrate speculatively.

## 2026-07-07 - Background-while-killed notifications: Android best-effort, iOS impossible serverlessly (WON'T-FIX)
Tier: T0 (design decision + documentation; no code change).
Context: the backlog asked for notifications delivered when the app is
backgrounded or killed. Notifications are LOCAL: the worklet's maybeNotify
computes them when it applies a synced peer change, so the process must be alive
(receiving P2P traffic and running code) for one to fire. "While killed" means it
is not.
Decision:
- Android: already the best achievable. The bg-sync foreground service (DECISIONS
  2026-07-05, default ON) keeps the process alive and connected while backgrounded,
  so notifications fire. A user force-stop or an aggressive OEM battery-killer
  stops it; START_STICKY + onTaskRemoved AlarmManager re-arm + the boot receiver
  resume it. That residual gap is inherent to Android and accepted.
- iOS: NOT possible under the no-server constraint. iOS suspends the app seconds
  after backgrounding and forbids the long-lived background networking Hyperswarm
  needs. BGTaskScheduler runs too rarely and briefly to coincide with a peer being
  online in a serverless mesh (near-useless). The only mechanism that wakes a
  killed iOS app is a push server (APNs), a centralized dependency the suite
  rejects. iPhones therefore stay "open-to-sync" (notify only while running),
  matching the suite pattern (PearGuard's Android foreground-service backbone; iOS
  has no background).
Rejected: an APNs/FCM push relay, even a content-blind or E2E-encrypted one. It is
still a server to run, against the no-server principle.
Deferred (serverless, not built): an on-open "while you were away" in-app catch-up
digest (not a notification). It would need a since-last-seen watermark separate
from maybeNotify's 60s freshness window, which deliberately suppresses the
catch-up burst to avoid replay spam.
Status: backlog item CLOSED as as-designed. Reopen only if the no-server principle
is ever revisited.

## 2026-07-07 - Completion notifications (P2) + notifications ON by default
Tier: T2 (additive app-local schema + notification policy). Second phase of
proposals/2026-07-07-list-categories-completion-notify.md; builds on the kind
field below.
Context: the notify loop was one-directional (assign -> notify:assigned to the
assignee, already shipped) but completing work fired nothing. A chore board wants
the return leg: when someone checks items, tell the person who oversees the list.
Choice (P2): the worklet's maybeNotify (listWire.js) gained a completion branch.
When a peer's item goes checked false->true and I am the list's CREATOR/owner
(list.createdBy === my key) and it was not my own change, my device emits
notify:completed per the list's mode. New optional list field `notifyOnComplete`
(`off | each | done`), additive + LWW like `kind`; absent -> derived default
(chore lists -> 'done', else 'off'), so existing chore lists get all-done alerts
with no migration. 'each' fires per completion; 'done' scans the list's items and
fires once when the last open one is checked (the just-checked item is already in
the view). maybeNotify is now async (reads the list row + item range) and awaited
in applyListOp inside try/catch so a read error never breaks apply. New IPC
list:setNotifyOnComplete; UI exposes it on chore lists (list options -> "Notify
when completed"). Shell (app/index.tsx) raises the OS notification on a new
'completion' channel and forwards an in-app banner; the all-done copy reads
"Chore list \"X\" is all done" (kind-aware).
RECIPIENT REVISED (per Tim, during on-device review): originally the proposal
picked the overseer (list.assignee). Changed to the list CREATOR (list.createdBy):
in the parent/kid model the parent creates a chore list and assigns it to the kid
(who gets notify:assigned = "this list is yours"); the parent, as creator, is who
should hear it got done. So assignment and completion now target different people
by design, which is the intuitive split.
Choice (policy reversal): notifications are now ON by default. loadNotifEnabled
requests the OS permission on first run and enables if granted, persisted so a
later explicit toggle-off is honored and we never re-prompt. This REVERSES the
2026-06-30 "opt-in, OFF by default" decision (per Tim). Watch: App Store review
may question a cold-start notification prompt; the Profile toggle still lets users
turn it off, and permission is only requested once.
Verified: `npm run verify` green (40 tests incl. 7 completion-branch unit tests +
setNotifyOnComplete round-trip; all builds). PENDING: on-device check of the
end-to-end assign->complete->notify loop across two phones.
Alternatives: per-item only or all-done only (rejected - shipped both via the
per-list toggle, Tim's call); notifying the assignee/overseer (rejected on review
in favor of the creator - see RECIPIENT REVISED above).

## 2026-07-07 - List categories (kind) + planned completion notifications
Tier: T2 (additive, app-local). Adds an optional `kind` field to the `list:`
record and new notification semantics later; touches only PearList's own
listWire.js / listMethods.js / UI, NOT @peerloom/core, the wire framing, or
pairing. Proposal: proposals/2026-07-07-list-categories-completion-notify.md.
Context: every list looked and behaved the same, and the notify loop was one-way
(assign fires notify:assigned, completion fired nothing). A chore board wants the
return leg: child completes -> overseer notified.
Choice (P1, this branch): lists carry a category `kind` enum
(grocery | chore | todo | list), chosen from a UI selector and NEVER inferred
from the list name. `kind` is optional and additive so old peers accept-and-ignore
it and old/absent lists default to the generic 'list' (rowApplyDecision only
validates pubkey/updatedAt/sig/namespace, LWW as usual - no migration). Drives a
per-list icon + color and groups the Lists page into category sections (headers
only show once more than one category is in use). New IPC: list:create gains an
optional `kind`; list:setKind changes it. Verified: engine round-trip test for
kind default/normalize/setKind + full `npm run verify` green (32 tests, all
builds).
Decisions (per Tim, for P2 - NOT yet built): completion notifications target the
list overseer (`list.assignee`) only (no createdBy fallback); granularity is a
per-list user choice (`notifyOnComplete: off | each | done`, default `done` for
chore lists). P2 also inherits the background-delivery limit (fires only while
the recipient's app runs; Android bg-sync covers it, iOS does not) - tie to
backlog #4.
Alternatives: keying behavior off the free-text list name (rejected - brittle);
user-defined category labels (deferred - fixed enum for v1 so behavior can key
off it safely, free-text tags can layer on later); notifying item createdBy
(rejected in favor of overseer-only per Tim).

## 2026-07-05 - Android background sync via a foreground service (default ON)
Tier: T1 (device-local infra; no wire/schema/cross-peer change - a background-
syncing peer talks to any peer normally).
Context: notifications only fired while the app was running, because Android
suspends the process when backgrounded and drops the Hyperswarm connection. For a
serverless P2P app, a periodic wake (15 min) rarely coincides with a peer being
online, so nothing syncs. A persistent foreground service keeps at least the
Android device continuously connected as a reliable sync/relay backbone; iOS has
no equivalent (App Store restrictions), so iPhones stay open-to-sync.
Choice: added an Android-only Expo local module `modules/bg-sync` (ported and
simplified from PearGuard's ParentConnectionService): a foreground Service
(startForeground + persistent notification + START_STICKY + onTaskRemoved
AlarmManager restart + wakeHost via the launcher intent), a BgSyncBootReceiver
(resumes on reboot if opted in, persisted in SharedPreferences), and a
BgSyncModule (start/stop). Setting `pearlist:bgsync`, default ON on Android;
toggle "Keep syncing in background" in Profile (hidden off Android). foreground
ServiceType=dataSync; FOREGROUND_SERVICE(+_DATA_SYNC) + RECEIVE_BOOT_COMPLETED.
Decisions (per Tim): default ON + boot restart. Verified: Kotlin compiles, service
+ receiver + permissions merge into the release manifest, verify/tsc green.
PENDING: on-device runtime validation of actual background sync + boot/kill
recovery (OEM-dependent; only Tim can confirm on real devices).
Alternatives: periodic background task (rejected - peers rarely online together);
Android foreground service was chosen over it for reliable continuous sync.

## 2026-07-02 - Strip aps-environment so expo-notifications signs with the wildcard profile
Tier: T1 (build/signing config; no runtime behavior change).
Context: expo-notifications ships its OWN config plugin (runs on prebuild even when
not listed in app.json) that adds the aps-environment entitlement + Push
Notifications capability. iOS archive then FAILS ("provisioning profile ... doesn't
include the Push Notifications capability / aps-environment") because PearList signs
with Xcode's wildcard team profile + empty entitlements (2026-07-01 bring-up
decision, no Apple-portal trip). We use LOCAL notifications only - no APNs - so the
entitlement is unwanted.
Choice: added plugins/with-strip-aps.js (withEntitlementsPlist deletes
aps-environment), listed LAST in app.json plugins so it runs after
expo-notifications. Entitlements regenerate empty; wildcard signing works. Also
removed the redundant explicit "expo-notifications" plugin entry (the package
auto-applies its plugin; POST_NOTIFICATIONS is set directly via android.permissions).
Alternatives: enable Push in the Apple portal + a real profile (rejected - we do
not use push and want to keep zero-portal wildcard signing).
Consequences: run `expo prebuild -p ios` after touching notifications; the strip
plugin keeps it durable. Also recorded the "npm install on the Mac after adding a
dep" gotcha in the devices memory.

## 2026-07-02 - Notifications implemented: assignment + join, opt-in, local
Tier: T1 (local plumbing; no wire/schema/cross-peer change). Implements the
2026-06-30 notifications policy (assignment-only, opt-in, off by default) and adds
join alerts per request.
Choice: detection lives in the worklet apply (listWire maybeNotify), so it fires
exactly when a peer's change is synced and reaches the RN shell even if the
WebView is backgrounded. It emits notify:assigned {text,by} when someone ELSE
assigns me an item (using core's new apply-ctx selfKey, core PR #11) and
notify:joined {name} for a never-seen member row. A 60s freshness window skips the
historical burst applied during an initial catch-up sync (no alert spam on
join/reopen); own-change and already-mine-item are also filtered. The shell
(expo-notifications ~0.32.17) raises a local OS notification if the user opted in
(shell:notifications:get/set, AsyncStorage, OFF by default; toggle in Profile),
with Android channels assignment/membership. setNotificationHandler suppresses the
banner while foreground (the WebView shows an in-app banner for assignment; join
already shows via the roster diff); the OS shows it when backgrounded.
Scope: NO background sync, so this fires while the app runs (foreground + brief
background window). Background delivery stays deferred (policy). Verified: 6 unit
tests on the detection logic (fresh/historical/self/already-mine/join), verify
green. On-device OS delivery needs a permission grant + two-device assignment test.
Alternatives: detect in the UI (misses backgrounded WebView, duplicates logic);
notify on every change (rejected by policy, spammy).

## 2026-07-02 - Live view-change events replace the 2.5s poll
Tier: T1 (additive local worklet->UI event; no wire/schema/cross-peer change).
Context: the UI polled list:getAll + item:getAll + member:getAll every 2.5s so a
peer's changes would surface. Wasteful and up to 2.5s stale.
Choice: @peerloom/core now emits `group:updated { groupId }` whenever a mounted
base's Autobase view updates (local edit or replicated-then-applied remote
change), trailing-debounced 120ms (core PR #10, engine mountBase). The UI
subscribes and refetches the active space on that event instead of the interval.
Kept: an immediate refresh on mount + on peer:connected, plus a slow 15s backstop
so a missed event self-heals (worst case 15s, not broken sync - never worse than
before). member:publish still retries on each refresh until writable.
Alternatives: emit on every 'update' undebounced (IPC flood during fast-forward);
debounce in the UI (still floods IPC); keep polling (the status quo).
Consequences: near-instant cross-peer updates, far less churn. New core event is
additive so old/new peers interoperate. Two-peer integration test added in core
(remote change -> group:updated on receiver, ~430ms), gate 39/39.

## 2026-07-01 - Reused-connection pairing fix VALIDATED / SHIPPED
Tier: T3 (writer-admission pairing in @peerloom/core).
Context: on-device re-trace was the last open item on
proposals/2026-07-01-pairing-reused-connection.md (the mux.pair lazy-open fix,
core aa83311).
Choice: accept the fix as shipped. All three devices (iPhone, Pixel, TCL) run it.
Validation trace (pearlist scripts/pull-pair-trace.sh): iPhone joined a new space
TraceTest2 (4-_t6dJN) over the connection it already had with the Pixel (single
peer:connected, never dropped) and went pair:remote-open -> onopen -> hello-sent
-> became-writable in ~5s, no 3rd-peer dependency. Pre-fix that channel got no
onopen and closed ~100ms later.
Consequences: multi-space writer admission now works over reused connections.
Proposal Status -> VALIDATED/SHIPPED. reviews/2026-07-01-pairing-reused-connection.md
added (Constitution §6). Candidate merges: core feature/pairing-trace-hook,
pearlist feature/ios-bring-up. Separate slow first-connect (DHT discovery) stays
open - see TODO and DECISIONS below.

## 2026-07-01 - iOS Local Network permission force-prompt module
Tier: T1 (device-local permission trigger; no wire-format, IPC, Hyperbee key, or
Hyperswarm-topic change - old and new peers still talk, LAN or relay).
Context: PearList never appeared under iOS Settings -> PearList -> Local Network
and never prompted, even though app.json/Info.plist correctly declare
NSLocalNetworkUsageDescription + NSBonjourServices. Root cause: iOS only surfaces
the prompt/toggle after the app first actually touches the LAN, and modern
Hyperswarm (hyperdht, DHT + UDP holepunch, no Bonjour) apparently never attempts
a direct same-subnet connection on first launch. Suspected cause of the
unconfirmed ~147s cold first-connect (peers falling back to the relayed path).
Choice: added an iOS-only Expo local module `modules/local-network`
(LocalNetworkModule.swift) that, at app boot, advertises + browses a throwaway
Bonjour service `_pearlistlan._tcp` (added to NSBonjourServices) via the Network
framework. Browsing makes iOS evaluate LAN access and show the prompt; once
granted, the whole app process (including the Bare sockets) may reach LAN peers
directly. Called fire-and-forget from app/index.tsx boot effect
(requestLocalNetworkPermission), no-op off iOS via requireOptionalNativeModule.
Probe tears itself down after ~8s. ios/ regenerated via prebuild so the new
Bonjour type ships.
Alternatives: reuse the inert `_hyperswarm._udp` type (rejected - UDP NWListener
advertising is finicky and mismatches a TCP listener); browse-only with no
advertise (less reliable trigger across iOS versions); a native AppDelegate hook
via config plugin (more brittle than an autolinked local module).
Consequences: first PearList native module. Verify green (25/25), tsc clean,
autolinking resolves podName LocalNetwork. Pending on-device confirmation that
the prompt appears + the toggle shows, then whether it actually cuts same-WiFi
connect latency (the real motivation).

## 2026-07-01 - iOS bring-up (first iPhone build)
Tier: T1 (build/infra; no wire-format or app-behavior change).
Context: iOS was the last unproven leg of the three-layer stack. Android deploy
was already live; the iPhone had never run the app.
Choice:
- **Native project**: generated with `expo prebuild -p ios` (NOT committed - ios/
  stays gitignored per the existing "regenerate native from app.json + plugins"
  convention). app.json already carried the iOS bits (bundleId com.pearlist, and
  the P2P-critical Info.plist keys NSLocalNetworkUsageDescription +
  NSBonjourServices `_hyperswarm._udp` + NSCameraUsageDescription for QR scan).
  Generated entitlements are empty (`<dict/>`) so Xcode's cached wildcard team
  profile covers com.pearlist with no Apple-portal trip - same approach as
  PearCircle.
- **Pipeline**: `scripts/ios-dev-install.sh`, ported from PearCircle's proven
  dev-install (rsync -> pod install -> Release archive -> export dev IPA ->
  install + launch via `xcrun devicectl`). Same Mac mini host, team G79ALD29NA,
  and paired iPhone SE. Made self-contained: it runs prebuild if ios/ is absent.
- **One-time Mac setup** (rsync excludes node_modules; pod install resolves
  expo/react-native from it, and PearList's `file:../peerloom-core` dep needs the
  sibling present): rsync peerloom-core to the Mac + `npm install` in pearlist.
  Documented in the script header; node_modules then survives future rsync runs.
Consequences: first iOS build installed + launched on the iPhone SE. Still open:
the cross-platform sync smoke (iPhone joins a Pixel/TCL space) to prove iOS
local-network P2P end to end.

## 2026-07-01 - Item notes + hyperlink
Tier: T1 (additive item fields; no wire-format break - item rows already carry
arbitrary signed fields).
Context: user wants a per-item note and the ability to link an item to an
external product page (Shipt-style), tappable to open in the browser.
Choice:
- **note**: optional free-text on an item, capped at 2000 chars. Rendered as
  small muted text directly under the item text in the list row, and editable in
  the item detail sheet. In item:edit, `note: undefined` leaves it untouched,
  `''` clears it.
- **url**: optional link, sanitized by cleanUrl() in the worklet: full http(s)
  kept as-is, a bare domain (kroger.com/p/x) upgraded to https://, anything else
  (javascript:, data:, ...) dropped to ''. Shown as a link icon on the row and
  in the editor; tapping opens it externally via the existing shell:openUrl.
- Deferred the live price/catalog half of the Shipt idea: that needs a
  centralized/third-party store API and cuts against the no-server ethos. This
  ships the hyperlink half only (see [[project_pearlist_feature_backlog]]).

## 2026-07-01 - Invite links, wallet detection, haptics, back gesture
Tier: T2 (invite presentation + new shell bridges); no wire-format change.
Context: four polish items for the shell/UX.
Choice:
- **Invite as a URL**: the raw invite stays an opaque base64url blob (core
  encoder), but the UI now presents it as
  `https://peerloomllc.com/pearlist/join#<blob>`. The blob rides in the URL
  FRAGMENT so it never reaches the peerloomllc.com server (it grants access).
  QR, copy, and share all emit the URL; parseInvite() accepts a bare blob, a
  #fragment, an ?i= query, or a post-/join tail, so paste/scan/deep-link all
  work. The shell forwards opened invite URLs as a `deeplink:invite` event and
  the UI auto-joins. NB: tapping an https link auto-opens the app only once
  peerloomllc.com hosts /.well-known/assetlinks.json (domain verification);
  until then the reliable paths are copy-link/paste and scan-QR (both shipped).
- **Early-event buffer**: events delivered before React mounts (a cold-start
  deep link fires at WebView onLoad, before the app's on() listeners register)
  were lost. ipc.js now buffers events with no listener and replays them when a
  listener subscribes. Fixes deep-link-on-cold-start; harmless for live events.
- **Lightning wallet detection**: Android 11+ hides external handlers unless
  declared. New config plugin plugins/with-android-queries.js adds a <queries>
  block for lightning:, bitcoin:, https:, and mailto: so canOpenURL/openURL
  work (the BTC donate flow can detect an installed wallet).
- **Haptics**: shell:haptic already existed; the UI now calls it. Shared Button
  (light; danger buzzes 'warn') and IconButton wrap their onClick via tap();
  the item checkbox ('success' on check), Toggle, and the add (+) buttons buzz.
- **Back gesture**: the UI reports canBack (any open sheet / full-screen view /
  list detail / modal) via shell:navState; the shell's BackHandler forwards a
  'back' event to dismiss the top layer and consumes the press, else lets the OS
  exit. New shell bridge: shell:navState.

## 2026-07-01 - Menu tidy, contrast, animated avatars
Tier: T1 (UI) plus a stored-value cap bump (mildly wire-relevant).
Context: on-device UX pass. Four asks.
Choice:
- **Delete space** moved from the Profile bottomsheet to the **Spaces switcher**:
  a trash affordance per row, shown only for spaces this device owns
  (`space.owner`). deleteSpace(groupId) now targets any owned space, not just
  the active one; a joiner sees no trash. Reasoning: delete belongs with the
  space list, not personal settings.
- **Invite peers** removed from the Profile bottomsheet: redundant with the
  share button already on the Space page. Menu is now profile + About only.
- **Contrast** bumped in both themes (border, divider, text-muted) and the
  Toggle gained a dedicated `--color-track` off-state + knob shadow, so the
  dark-mode switch is legible in light mode (was near-invisible white-on-white).
- **Animated avatars**: gif/webp are stored as their raw base64 data URL (no
  canvas re-encode, which flattened them to one frame); static images still
  downscale + re-encode to jpeg. Cap the raw file at 2 MB; the worklet's
  profile.avatar stored-value cap rises 400 KB -> 3 MB chars to clear a 2 MB
  file's base64. Cost: an animated avatar replicates inline in each member row
  across every joined group. Acceptable behind the 2 MB cap; revisit if member
  rows get heavy (a blob-core for avatars is the later fix).

## 2026-07-01 - Space delete (owner-only) + members view + join banner
Tier: T3 (new `space` singleton wire key) for delete; T1 for the UI-only bits.
Context: owner should be able to delete a space and notify members; users want to
see who is in a space and get told when someone joins.
Choice:
- **Owner** = whoever claimed the space's signed `space` owner record first.
  On create the founder calls space:init, which writes a signed
  `space` = { owner:<self pubkey>, name, createdAt }. applyListOp accepts the
  FIRST `space` write only if owner === signer, and every LATER write only from
  that owner (v.pubkey === existing.owner). spaces:list derives its `owner` flag
  by reading space.owner from the view.
  NB: an earlier draft tied ownership to the Autobase bootstrap writer
  (base.local.key === base.key). Rejected: that identity is only stable right
  after create and flips after a remount, so Delete vanished on-device. The
  signed record is durable across remounts.
- **Delete**: owner writes a signed `space` tombstone ({ ...meta, deleted,
  deletedAt }). Only the owner's signed update is accepted (see above). On a
  fresh delete the apply emits `space:deleted`; each member's UI calls
  space:forget (drops groups:joined) and moves off it. The owner also forgets
  locally on delete. New methods: space:init, space:delete, space:forget.
- **Members view**: lives on the Space page as a MembersBar (overlapping avatars
  + count) that opens the members sheet, NOT in the Profile bottomsheet (moved
  there for discoverability). Lists member:getAll (already synced).
- **Join notification**: v1 is an IN-APP banner ("X joined"), detected by diffing
  the roster in the poll (skips initial load + self). True OS/push notifications
  need expo-notifications + background sync - deferred (see notifications policy).
Alternatives: per-member ACL for delete (rejected, single-owner rule is simpler);
real OS notifications now (deferred, bigger).
Consequences: base stays mounted in-memory after delete until app restart (minor;
groups:joined removal stops it next launch). Non-owner delete throws.

## 2026-06-30 - Model: multiple "spaces", not one household
Tier: T2 (app model + new method; no wire-format change)
Context: users need lists shared with different people (family vs a friend group)
kept fully separate. Per-list ACLs inside one group are NOT real privacy - every
group member replicates the whole Autobase, so hiding is cosmetic.
Choice: each sharing circle is its own space = its own group / Autobase (own
encryption key + swarm topic + members + invite). A device can be in many; the
@peerloom/core engine already supports multiple groups, and every list/item/
member method already takes groupId. UI reframed from "household" to "spaces"
with a top-level space switcher; "household:get" became "spaces:list". Segregation
is cryptographic: a friend-space peer never replicates family-space data.
Alternatives: one group + per-list visibility flags (rejected, not real privacy);
one Autobase per LIST (rejected, re-invite the same people for every list).
Consequences: onboarding creates/joins a space; invite is per-space; members and
assignment are per-space. Existing single-group data is just a space of one.

## 2026-06-30 - Member roster + member-based assignment (items and lists)
Tier: T3 (new wire namespace + persisted field)
Context: assignment was free-text with no notion of who is in the household.
Choice: add a shared member roster. Each device publishes its profile as a
`member:{pubkey}` row (signed { pubkey, displayName, avatar?, updatedAt }),
owner-scoped: rowApplyDecision requires the key's pubkey segment to equal the
signed value's pubkey, so nobody can spoof another member's entry. Assignment is
by pubkey: item.assignee and list.assignee hold a member pubkey (or null). The UI
resolves pubkeys to name+avatar via the roster and offers a tap-to-pick member
sheet. Lists are assignable too (a "responsible person"). New methods:
identity:get, member:publish, member:getAll, list:assign.
Alternatives: free-text names (rejected, no identity, can't drive notifications);
storing name/avatar on each item (rejected, denormalized + stale on rename).
Consequences: unblocks the assignment notification from the notifications
decision. member:publish is retried by the UI poll until the base is writable.

## 2026-06-30 - Notifications: minimal, assignment-only, off by default (v1)
Tier: T1 (product policy, no wire change)
Context: deciding whether and what to notify in a shared-list app.
Choice: keep notifications minimal. The ONLY notification is "someone assigned an
item to you" (accountability), opt-in and OFF by default. No notifications for
item add / check / edit - too frequent, the surest way to get an app muted or
deleted. A quiet once-a-day digest is a possible later opt-in, not in v1.
Notifications are LOCAL (no server, no push): generated on-device when the worklet
syncs a change, same as the suite's background sync. First release may ship with
notifications OFF entirely and add assignment alerts in a follow-up.
Alternatives: notify on every change (rejected, spammy); none ever (viable, but
assignment alerts add real value once assignees map to members).
Consequences: the assignee feature should carry enough context to raise a local
notification later; assignees are free-text today, so member-mapped assignees are
a prerequisite. Revisit when the shell + background sync exist.

## 2026-06-30 - Items use shared content-keyed rows, not writer-scoped rows
Tier: T3
Context: the original proposal sketched items as item:{listId}:{pubkey}:{seqPad}
(writer-scoped, like PearCircle trips). That would let only the author edit or
check an item. A shared shopping/chore list needs ANY household member to check
or edit ANY item.
Choice: items are keyed item:{listId}:{itemId} (itemId = newEntityId). Any
admitted writer may write any item; the value's `pubkey` records the LAST editor
and the signature proves it; concurrent edits resolve last-writer-wins by
updatedAt with a signature tie-break. Same shape for list:{listId} rows. Delete
is a { deleted: true } tombstone with no-resurrection. Implemented in
src/listWire.js (rowApplyDecision) + src/listMethods.js.
Alternatives: writer-scoped item keys (rejected, blocks shared check-off);
CRDT per-field merge (overkill for a list).
Consequences: no per-writer integrity on rows, which is fine inside a trusted
admitted-writer household. Supersedes the item-key shape in proposal
2026-06-30-pearlist-core-extraction.md.

## 2026-06-30 - PearList is the @peerloom/core extraction vehicle
Tier: T3
Context: suite needs a reusable P2P core; substrate already proven by three
shipped apps (PearCal, PearGuard, PearCircle), so the next build's job is reuse,
not de-risking. PearList is the cheapest low-stakes app to extract against.
Choice: build PearList on a new `@peerloom/core` package extracted from
PearCircle (the modular donor). Leave the three shipped apps on copy-fork for
now; migrate them later in a separate proposal.
Alternatives: copy-fork PearList too (rejected, defers the extraction with no
gain); build PearCare first (rejected, do not refactor shared infra under a
live sensitive app).
Consequences: see proposal 2026-06-30-pearlist-core-extraction.md.

## 2026-06-30 - Standardize on PearCircle's IPC envelope and topic model
Tier: T3
Context: PearCircle and PearCal diverge on two substrate choices the core must
unify.
Choice: (1) IPC envelope = PearCircle's object-args handler-map with
`{ id, result }` responses; PearCal's reverse-RPC `nativeRequest` becomes an
optional opt-in. (2) Swarm topic = `blake2b(groupKey)` with a separate block
encryption key (PearCircle), NOT PearCal's key=topic, so blind seeders stay
possible later.
Alternatives: PearCal's positional-args switch + key=topic (rejected, less
extractable and forecloses blind seeders).
Consequences: `@peerloom/core` freezes this in its v1 API.
