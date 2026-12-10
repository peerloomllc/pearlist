# 2026-12-10 - One chore for several people

**Status:** DRAFT, waiting for Tim. Asked for in issue #276.

**Goal**

A parent can give one chore, such as "Pack lunch", to several people at once, and
each of them has to do it. Today an item has one `assignee`, so the only way is to
make a copy for each child by hand. The issue also asks for a group ("the kids")
to assign to.

**Tier**

T2. One optional field on the `item:` row plus UI. No new namespace, no wire
framing, no pairing, no migration. Same argument as
proposals/2026-10-31-more-repeat-schedules.md: `rowApplyDecision` checks only
pubkey / updatedAt / sig / namespace, rows are stored as written, and every write
path is a read-modify-write, so an old build keeps the new field.

---

## Why not a list of assignees on one item

Each person needs their own done mark. An item row is last-writer-wins as a whole,
so if two kids tick the same row at nearly the same time, one tick is lost. Done
marks in their own rows (`done:{listId}:{itemId}:{person}`) would fix that, but a
new key namespace makes old peers skip the op while new peers store it, so the
views diverge (listWire.js, MEMBERSHIP REMOVAL notes). That would be T3 and would
need every member on the new version first.

## Design: linked copies

Assigning a chore to several people writes one ordinary item per person, each with
its own `assignee`, and a shared `crew` id on all of them:

```
item:{listId}:{itemId}  -> { ...existing fields, assignee, crew?: '<random id>' }
```

Everything that already works per item keeps working per copy, unchanged:

- each person ticks only their own copy, so no tick is lost
- repeats: each copy has its own `lastDoneAt`, so Sam doing it today does not close
  it for Alex
- reminders ring on each person's own phones (reminderTargetOf resolves to the
  copy's assignee)
- "assigned to you" fires once per person
- the parent's "each" and "done" completion notifications count copies as items,
  so "done" fires when every child has done it

**What people see**

- **The assignee** sees only their own copy, like any chore assigned to them.
- **Everyone else** sees one row: "Pack lunch", the assignees' avatars, and "1 of 3
  done". Each avatar shows that person's tick. Tapping the row opens the detail
  sheet with one line per person, each tickable (so a parent can tick for a child,
  same as today).
- **Assign picker** becomes multi-select. Picking a second person turns a plain item
  into a crew: the item gets a `crew` id and a copy is written for the new person.
  Unpicking someone deletes their copy. Down to one person, the `crew` id stays and
  it shows as a normal item.

**Edits fan out.** Changing text, repeat, reminder time, category or photo on a crew
row writes the same change to every copy. Ticking never fans out. Deleting the row
deletes every copy.

**Old builds** see separate items, one per child, each with its own assignee. That
is exactly today's workaround, so nothing breaks: they can tick, edit or delete one
copy, and the new build shows the result. A text edit on an old build changes one
copy only; the new build groups by `crew`, so the row still holds together, and the
detail sheet shows the differing text per person.

## Groups ("the kids")

Option A, in this proposal: an "Everyone" choice at the top of the picker that
picks every current member except me. No storage.

Option B, later and separate: named groups saved for the space. That needs a place
every member can read. The `space` row is owner-only and a new namespace is the T3
problem above, so it would most likely live in a field on the `space` row, editable
by the owner only. Left out unless Tim wants it now.

## Tests

- listWire: copies with a shared `crew` resolve reminders, assignment and completion
  notifications per copy; "done" mode fires only after the last copy is ticked.
- listMethods: assign with two people writes two rows with one `crew`; unassign
  deletes the right copy; edits fan out and ticks do not; delete removes all copies.
- Old-build check: a row with `crew` round-trips through the current apply rules
  unchanged.
- UI on the emulator: crew row, "1 of 3 done", detail sheet ticks, kid's view shows
  only their copy.

## Open questions for Tim

1. Groups: "Everyone" now and named groups later (A), or named groups now (B)?
2. Should the assignee also see the others' progress ("2 of 3 done"), or only their
   own copy?
