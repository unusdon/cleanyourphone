## What this changes

<!-- One or two sentences. -->

## If this touches the package catalogue

- [ ] Every new entry has a plain-English `label` and `summary` with no package names in them
- [ ] Anything not tier `safe` states its `consequence` in full
- [ ] Every entry cites at least one piece of `evidence`
- [ ] `verification.status` is honest — `device-tested` only if it was actually tested on hardware you have, with the model and date recorded
- [ ] `pnpm validate:catalog` passes

## If this touches the engine

- [ ] Tests cover the new behaviour, including the failure path
- [ ] No new way for a removal to happen without a restore point being written first
- [ ] Nothing new can bypass the guard layer
- [ ] `pnpm test:coverage` passes

## Tested on

<!-- Which phone, which Android version. "Emulator only" is a fine answer; say so. -->
