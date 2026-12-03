# Clean Your Phone

**Your phone came full of software you did not choose. This removes it, in plain
English, without breaking anything — and puts it all back if you change your
mind.**

[![CI](https://github.com/unusdon/cleanyourphone/actions/workflows/ci.yml/badge.svg)](https://github.com/unusdon/cleanyourphone/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-337%20passing-3ec28f)](packages)
[![Coverage](https://img.shields.io/badge/coverage-99%25%20lines-3ec28f)](vitest.config.ts)
[![Node](https://img.shields.io/badge/node-26.3.0-5fa04e?logo=node.js&logoColor=white)](.nvmrc)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript&logoColor=white)](tsconfig.base.json)
[![Electron](https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white)](apps/desktop)
[![Platforms](https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-informational)](#installing)
[![Status](https://img.shields.io/badge/status-pre--release-e0a23c)](#what-is-not-finished)
[![Builds](https://img.shields.io/badge/builds-unsigned%20%C2%B7%20provenance%20attested-6b7383)](#what-is-not-finished)
[![No root required](https://img.shields.io/badge/root-not%20required-3ec28f)](#what-this-does-not-do)
[![Reversible](https://img.shields.io/badge/every%20change-reversible-3ec28f)](#how-undo-works)
[![Catalogue](https://img.shields.io/badge/catalogue-50%20entries-blue)](packages/catalog/data)
[![Protected](https://img.shields.io/badge/protected%20packages-42-6b7383)](packages/catalog/data/protected.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

---

## Why this exists when other debloaters already do

There are good debloaters already. Every one of them is built for enthusiasts:
you install adb yourself, you read package names like
`com.samsung.android.app.spage`, and you decide for yourself whether removing it
will break your phone. If you know what a shared user id is, those tools are
fine and you should use them.

This one is for the person whose phone shows adverts in the settings app and who
has no idea that is unusual. Three things follow from that:

**It tells you what things are, not what they are called.** You see "Samsung
Free news feed — the sponsored news and video page that opens when you swipe
right on the home screen." You never see a package name. That is enforced by a
test: a catalogue entry whose label contains a package name fails the build.

**It refuses to do dangerous things rather than warning you about them.** The
nearest equivalent tool's most-requested open issue is "add a safe removal
list", and its own *Recommended* list has an open bug report for bootlooping a
Samsung. Here, a removal that could stop your phone working is not a warning you
can click past — it is refused, and no flag, setting or expert mode will change
that. See [How it refuses](#how-it-refuses).

**It assumes you will change your mind.** A restore point is written to disk
*before* the first change, and undo works from that restore point alone. If the
phone stops responding mid-run, everything goes back automatically without
anyone being asked.

---

## What it does

- Finds your phone over USB and reads what is installed
- Groups it by **what it does to you** — adverts, tracking, apps you did not
  choose — rather than by who made it
- Pre-ticks **only adverts and tracking**. Anything you might actually use is
  left for you to tick yourself, after reading one sentence about it
- Tells you what you lose before you lose it, for anything with a consequence
- Removes what you chose, one item at a time, journaling each step
- Checks the phone is healthy as it goes and puts everything back if it is not
- Lets you undo the whole thing later, even after restarting your computer

Nothing is deleted. Removal uses Android's own per-user uninstall, which hides
the app and keeps its files on the phone, which is what makes undo work.

---

## Installing

### The desktop app

> **No release published yet.** Installers build and have been verified, but
> nothing has been tagged, so the Releases page is empty. See
> [What is not finished](#what-is-not-finished).

Download, open, plug in the phone. On first run the app fetches adb from Google
automatically — you install no Android tools by hand, and we do not
redistribute Google's. It needs an internet connection once, for that.

| Platform | Installer | Code-signed |
| --- | --- | --- |
| macOS 12+ (one universal download, Apple silicon and Intel) | `.dmg`, ~173 MB | No — see below |
| Windows 10 and 11 (x64, arm64) | `.exe` installer | No — see below |
| Linux (x64, arm64) | AppImage and `.deb` | Unsigned by convention |

To build them yourself:

```bash
pnpm install
pnpm --filter @cleanyourphone/desktop build
pnpm --filter @cleanyourphone/desktop dist
```


#### Your computer will warn you, and it is right to

**These builds are not code-signed, deliberately.** Code signing means keeping a
certificate somewhere an automated build system can read it. A leaked
certificate gets revoked along with everything ever signed by it, and this
project has chosen not to carry that risk — there are no signing credentials in
this repository at all.

The consequence is visible and we are not hiding it: your operating system does
not recognise the publisher and says so.

- **macOS:** "cannot be opened because the developer cannot be verified."
  Right-click the app, choose **Open**, then **Open** again.
- **Windows:** a blue SmartScreen panel. Choose **More info**, then **Run
  anyway**.

You should not click past those warnings because a README told you to.
**Verify the download instead.** Every released file carries signed build
provenance from GitHub Actions, proving it was built by this repository's
workflow from a specific commit — which an attacker cannot forge:

```bash
gh attestation verify "Clean Your Phone-0.1.0-universal.dmg" --repo unusdon/cleanyourphone
```

Checksums are published with every release in `SHA256SUMS-*.txt`.

This is a worse first run than a signed app would be, and it is on the
[list of things that are not finished](#what-is-not-finished).


#### Installing on Windows

Windows will show a blue SmartScreen panel saying the publisher is unknown.
That is accurate: these builds are not signed with a Windows code-signing
certificate, which is a commercial purchase we have not made. Nothing is wrong
with the download, but you should not take our word for it.

**Verify it instead.** Every released binary carries signed build provenance
generated by GitHub Actions, which proves it was built by this repository's
workflow from a specific commit — something an attacker cannot forge:

```bash
gh attestation verify "Clean Your Phone Setup 0.1.0.exe" --repo unusdon/cleanyourphone
```

You can also check the SHA-256 against the `SHA256SUMS-*.txt` published with
the release. Once verified, choose **More info** then **Run anyway**.

We would rather give you a way to check than ask you to trust a dialog box.
Signing Windows properly is on the list; see
[What is not finished](#what-is-not-finished).

### The command line (if you prefer a terminal)

Not published to npm yet. From a clone:

```bash
pnpm install && pnpm typecheck
node packages/cli/dist/main.js doctor
```

The CLI uses an `adb` already on your machine rather than fetching one. If you
do not have one, install
[Android platform-tools](https://developer.android.com/studio/releases/platform-tools)
or point us at a copy with `CLEANYOURPHONE_ADB`.

---

## Getting started

### 1. Let the computer talk to your phone

Android requires you to turn this on deliberately, which is a good thing. The
menu is in a different place on every make of phone, so the app shows the right
steps for yours. In short:

1. Settings → About phone → tap **Build number** seven times
2. Settings → Developer options → turn on **USB debugging**
3. Plug the phone in and tap **Allow** on the prompt

**Xiaomi, Redmi, POCO and vivo owners:** there is a second switch most guides
never mention. In Developer options, also turn on **USB debugging (Security
settings)**. Without it, removals appear to work and silently do nothing.

### 2. Check the connection

```bash
cleanyourphone doctor
```

```
Connection is working.

  Phone:    Samsung SM-A546B
  Android:  14 (API 34)
  Maker:    samsung
  Apps:     412 installed or retained
  Profiles: 0 (Owner)
```

### 3. See what is there, and why

```bash
cleanyourphone list
```

```
ADS AND PROMOTIONS
  These put adverts and sponsored suggestions on your phone.
  [x] Samsung Free news feed  (safe)
        The sponsored news and video page that opens when you swipe right
        on the home screen.

APPS YOU DIDN'T CHOOSE
  Apps the manufacturer installed for you. You can always reinstall them later.
  [blocked] Chrome browser  (caution)
        Blocked: This is the only web browser on the phone. Removing it would
        leave links with nothing to open them, so this tool will not do it.
```

### 4. Rehearse, then do it

```bash
cleanyourphone clean --dry-run   # every check, zero changes
cleanyourphone clean             # asks before it starts
```

### 5. Change your mind whenever

```bash
cleanyourphone undo
```

---

## How it refuses

Five independent gates sit between your choice and your phone. **Every one of
them is final.** There is no `--force`, and there will not be one.

| Gate | What it catches |
| --- | --- |
| **Protected list** | 42 named packages and 8 patterns that are never touched, each with a plain-English reason the app will show you. Includes government emergency alert delivery, refused on safety-of-life grounds alone. |
| **System process check** | Anything the phone runs below Android's app boundary — the framework itself, telephony, settings storage. On a reference device that is 23 packages, caught by the phone's own report rather than by a list we maintain. |
| **Shared identity check** | Anything sharing an identity with core system components. This is what catches System UI, which carries an ordinary app identity and would slip past the check above. Removing it is how phones get bricked. |
| **Last-one-standing check** | Your only home screen, your only keyboard, your only browser. Removing any of them leaves an inexperienced owner with no way out. |
| **Tier policy** | Entries needing judgement are shown unticked and require you to opt in explicitly after reading the consequence. |

**The phone always outranks our catalogue.** If our data says a package is safe
and your phone reports it as a system process, your phone wins and the removal
is refused. Catalogue data can be stale or wrong for an unusual ROM; the
device's own report of what it is running cannot.

### Risk tiers

| Tier | Means | Ticked for you? |
| --- | --- | --- |
| `safe` | Removing it loses only the named thing. Nothing depends on it, it is reversible, and no phone has been reported unstable without it. | Only if it is an advert or tracking |
| `caution` | Removing it breaks a specific, named feature you would notice. The phone stays fine. | Never |
| `expert` | Removal may have effects we cannot predict. | Never |
| `protected` | Never removable by this tool, at any setting. | Never — shown so we can explain why |

Note that `safe` is about breakage, not about preference. Removing YouTube breaks
nothing, so it is `safe` — and it is still never ticked for you, because having
it vanish would be an unpleasant surprise. The one-button path only ever ticks
adverts and tracking.

---

## Where adb comes from

The desktop app does not ship Google's `adb`. It downloads it on first run,
from `dl.google.com`, pinned to platform-tools **r37.0.3** and checked against
two independent checksums before a single file is written — the SHA-1 Google
publishes in its own repository manifest, and a SHA-256 we computed from those
same bytes. A mismatch aborts and installs nothing.

This is a licensing decision as much as a technical one. `adb`'s source is
Apache-2.0, but the prebuilt platform-tools bundle Google distributes carries
the Android SDK License Agreement, whose plain text forbids redistribution. The
open-source-components carve-out makes that ambiguous rather than clearly
permitted, so we do not redistribute it. The owner's own computer fetches it
from Google directly, and the owner still installs nothing by hand.

If you already have an `adb`, it is used and nothing is downloaded.

---

## How undo works

Android's `pm uninstall -k --user 0` removes an app **for one user** while
keeping its files on the phone. Nothing is deleted, so
`cmd package install-existing` brings it back exactly as it was. That is the
entire mechanism, and it is why this tool can promise undo at all.

Three things make it dependable:

**The restore point is written first.** Before a single change reaches your
phone, a full inventory is written to disk and flushed. A test asserts this
ordering by inspecting the filesystem at the moment of the first removal — if
that ordering ever broke, the build fails.

**The journal survives the process dying.** Every step is appended to a journal
and flushed before the action it describes. If the app is killed, the cable is
pulled or the battery dies, the next launch replays the journal and knows which
packages were removed, which were in flight, and which were never touched.

**Rollback is automatic, not offered.** If the phone stops answering, or if
something we never remove has vanished, everything goes back without anyone
being asked. A phone that has stopped responding is what a bootloop looks like
from this side of the cable, and that is not a moment to present someone with a
dialog.

### Where your restore points live

| Platform | Location |
| --- | --- |
| macOS | `~/Library/Application Support/CleanYourPhone/` |
| Windows | `%APPDATA%\CleanYourPhone\` |
| Linux | `~/.local/state/cleanyourphone/` |

Deliberately not a temporary directory. A restore point a reboot can delete is
worse than no restore point, because you would believe you had one.

---

## Which phones are covered, and how far we trust our own data

The tool works on **any** Android phone. What differs is how much we can tell
you about what is on it.

Every entry carries a verification status that the interface shows you, and
which decides whether it can be ticked for you:

| Status | What it means | Can be pre-ticked? |
| --- | --- | --- |
| **Checked on hardware** | A maintainer ran it on a named device and recorded the model, Android version and date | Yes, if it is also an advert or tracker |
| **Community-reported** | Documented in public sources and corroborated by our own analysis of what it does | Yes, on the same condition |
| **Unverified** | Present in the catalogue, but nobody has stood behind it | **Never**, and labelled as unverified |

<!-- verification-status:start -->

The catalogue has **50 entries**. This table is generated from the
catalogue data on every build, so it cannot drift out of date.

| Phones | Entries | Checked on hardware | Community-reported | Unverified |
| --- | ---: | ---: | ---: | ---: |
| Samsung (One UI) | 15 | 0 | 15 | 0 |
| Xiaomi, Redmi, POCO | 14 | 0 | 14 | 0 |
| Google, Pixel, AOSP | 13 | 1 | 12 | 0 |
| Third-party preinstalls | 8 | 0 | 8 | 0 |
| **Total** | **50** | **1** | **49** | **0** |

**Hardware this has actually been run on:**

- **Pixel 3a emulator** — Android 13 (1 entry)

<!-- verification-status:end -->

A `device-tested` claim is enforced, not trusted: the validator rejects one that
does not name the model and date, and a test rejects any device a maintainer has
not actually used. We would rather publish a small verified number next to a
large unverified one than round the second into the first.

**This is the gap that matters most**, and the only thing that closes it is
people with real phones. If you have five minutes and a Samsung or a Xiaomi,
[telling us what is on it](CONTRIBUTING.md) is worth more to this project than
any amount of code.

---

## When something goes wrong

The finished screen has a **Something went wrong** button. It writes a report
from that run — your phone model, Android version, which items were touched and
what each one returned — copies it to your clipboard and opens a pre-filled
issue.

It is built to be safe to paste in public. It contains no adb serial number, no
file paths, and nothing from inside your apps: no accounts, contacts, messages
or files. The report says so at the bottom, so you can see what you are sending
before you send it.

This exists because the usual outcome of a tool misbehaving is that someone
uninstalls it and says nothing, and we never find out. One click is a low
enough bar that we might.

---

## Honest limits

Read this section. It is the part most tools leave out.

**Most of the catalogue has not been tested on real hardware by us.** Of 50
entries, exactly one carries a `device-tested` claim, verified on a Pixel 3a
emulator running Android 13. Everything else is marked `community-reported`,
based on public documentation and analysis of what each package does, and the
interface says so. We have no Samsung or Xiaomi hardware to test on. A test
enforces this honesty: a `device-tested` claim must name the model and date, and
only devices a maintainer has actually used are permitted.

**The safety guards are tested thoroughly; the catalogue's judgement calls are
not.** The engine has 337 automated tests at 99% line coverage, and every parser
runs against verbatim output captured from a real device. That means the refusal
logic is reliable. It does not mean every tier we have assigned is the right
call on your particular ROM.

**It only removes software for one user profile.** If you have a work profile or
a second user, run it for each. It does not touch other profiles' copies.

**It cannot remove everything.** Some manufacturers refuse per-user uninstall
for their own apps. Those will fail with a reason rather than silently doing
nothing.

**Removals can come back.** A system update, or a factory reset, restores
everything. This is not a permanent modification, which is also why it is safe.

**The desktop app is large.** It bundles a browser engine, which is the real
cost of being installable by someone who will not open a terminal. It needs the
internet once more, on first run, to fetch adb from Google.

**The Xiaomi second switch is not something we can detect reliably.** If
removals fail on a Xiaomi or vivo phone, the missing "USB debugging (Security
settings)" toggle is the first thing to check.

---

## What is not finished

Stated plainly, because a half-finished thing described as finished is worse
than one described accurately.

**Nothing has been released yet.** Packaging works — macOS, Windows and Linux
installers build, and a test launches the packaged macOS app and verifies it
reaches the point of reading a phone — but no version has been tagged, so the
Releases page is empty.

**Nothing is code-signed, on either platform.** macOS and Windows both warn
that the publisher is unknown, and getting past it takes a deliberate
right-click or a click through a SmartScreen panel. For a tool whose whole
premise is being usable by someone who does not open terminals, that is a real
barrier, and build provenance does not fully substitute for it.

This is a deliberate trade rather than an oversight. Signing means a
certificate an automated system can read, and a leaked one is revoked along
with everything it ever signed. Published provenance and checksums keep a
download verifiable in the meantime. If the balance changes, the route back is
documented in [RELEASING.md](RELEASING.md).

**The CLI is not published to npm.** `npm install -g @cleanyourphone/cli` will
not work yet. Run it from a clone.

**Only one catalogue entry is hardware-verified.** See
[Honest limits](#honest-limits).

**No Samsung or Xiaomi device has ever run this.** The engine is verified
against an Android 13 emulator and against captured real-device output. The
manufacturer-specific catalogue entries are reasoned, cited and unverified.

---

## What this does not do

- **It does not need root, and will not use it.** Root is not required, not
  supported, and contributions adding it will be declined.
- **It does not unlock, bypass or circumvent anything.** No bootloader
  unlocking, no verified boot defeat, no FRP or MDM bypass. If you cannot
  already unlock and authorise the phone yourself, this tool cannot help you.
- **It is not for phones you do not own.** On a work phone, ask whoever manages
  it first.
- **It does not phone home.** No telemetry, no analytics, no network requests of
  any kind at runtime. The app's content security policy forbids outbound
  connections entirely.

---

## Configuration

Everything is optional. There are no API keys and no accounts.

| Variable | Used by | Default | What it does |
| --- | --- | --- | --- |
| `CLEANYOURPHONE_ADB` | both | the app's own fetched copy, then the Android SDK, then standard locations | Absolute path to an `adb` binary. Always wins over everything else. |
| `CLEANYOURPHONE_STATE_DIR` | both | per-platform, see above | Where journals, restore points and logs are written. |
| `ANDROID_SDK_ROOT` / `ANDROID_HOME` | CLI | unset | Consulted for `platform-tools/adb` if `CLEANYOURPHONE_ADB` is not set. |
| `XDG_STATE_HOME` | CLI, Linux | `~/.local/state` | Base for the state directory. |

### CLI options

| Option | Default | What it does |
| --- | --- | --- |
| `--dry-run` | off | Runs every check and journals a full run, changing nothing. |
| `--yes` / `-y` | off | Skips the confirmation prompt. |
| `--allow <tier>` | `safe` | Highest tier the run may touch: `safe`, `caution` or `expert`. |
| `--all` | off | Also shows packages we have no description for. Never ticked. |
| `--run <id>` | newest | Which earlier run to undo. |
| `--serial <serial>` | only device | Which phone, when more than one is connected. |
| `--json` | off | Machine-readable output, for scripting a fleet. |
| `--verbose` | off | Logs every adb command to stderr as well as the log file. |

### Logs

Structured, one JSON object per line, in `logs/` inside the state directory.
They contain package names, timestamps, your phone's model and the result of
each operation. They do not contain accounts, contacts, files, message content,
or any identifier beyond the model and the adb serial. Attaching one to a bug
report is safe and very helpful.

---

## Building from source

```bash
git clone https://github.com/unusdon/cleanyourphone.git
cd cleanyourphone
pnpm install
pnpm typecheck          # builds every package
pnpm test               # 337 tests, no phone required
pnpm test:coverage      # enforces the coverage floor
pnpm validate:catalog   # the catalogue gate CI runs
```

Node 26.3.0 is pinned in `.nvmrc`; pnpm 10 is pinned via `packageManager`.
Lockfile is committed and CI installs with `--frozen-lockfile`.

**You do not need an Android device to work on this.** The engine talks to a
`Transport` interface, and a mock scripts exact adb responses, so the entire
safety model is testable with nothing plugged in.

### Running the desktop app in development

```bash
pnpm --filter @cleanyourphone/desktop build
pnpm --filter @cleanyourphone/desktop start
```

pnpm 10 blocks dependency install scripts by default. Electron needs one to
download its binary, and it is listed in `onlyBuiltDependencies` in
`pnpm-workspace.yaml` — nothing else is permitted to run a script. If the first
install fails partway, clear `~/Library/Caches/electron` (or the equivalent) and
reinstall; a partial download leaves a corrupt binary.

### The end-to-end tests

```bash
pnpm --filter @cleanyourphone/desktop smoke
```

Boots real Electron, running the real main process, against a stub adb that
answers from the captured device fixtures. It reads the rendered window and
checks that the plan appeared, that the blocked browser is shown as blocked
with a reason, that exactly the advert and tracking entries are pre-ticked,
that no package name is visible anywhere, and that a rehearsal completes. On
Linux it needs a virtual display (`xvfb-run`).

```bash
pnpm --filter @cleanyourphone/desktop smoke:packaged "path/to/Clean Your Phone.app"
```

Verifies a *built* app rather than the source tree, by watching which adb
commands it issues. This exists because the test above structurally cannot
catch packaging mistakes: in a source tree every file is present whether or not
the packager was told to ship it. Leaving one out produced a window that
loaded, exposed its bridge, and then silently never progressed — which is
exactly what this catches.

---

## How it is put together

Four packages, each with one job:

**`@cleanyourphone/catalog`** is data and its validator, and knows nothing about
devices. Plain-English descriptions, risk tiers, stated consequences, cited
evidence, honest verification status, and the protected list.

**`@cleanyourphone/core`** is the engine: an adb transport with a mock twin, a
device inventory, the guard layer, journaled execution, restore points, health
checks and rollback.

**`@cleanyourphone/cli`** and **`@cleanyourphone/desktop`** are thin shells over
the engine. The desktop window has no access to Node, the filesystem or the
device; it sends a request over a sandboxed bridge and draws what comes back.

The guard layer is the only thing that decides what may be attempted. A user's
selection — from the window or the command line — is a request, not an
instruction.

---

## Contributing

The code is the easy part; the catalogue is the product. If you have a phone and
five minutes, [telling us what is on it](CONTRIBUTING.md) is worth more than a
pull request. You do not need to be a developer.

Captured `adb` output from a phone with a manufacturer skin is especially
valuable: every parser is tested against real device output forever after.

See [CONTRIBUTING.md](CONTRIBUTING.md), and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for how we behave.

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## Licence

[GNU General Public License v3.0 or later](LICENSE).

Copyleft is deliberate here. A tool that decides what is safe to remove from
someone's phone should not be forkable into a closed product whose safety
decisions nobody can inspect.

## Thanks

To the maintainers of the existing Android debloating projects, whose public
package lists and issue trackers are the reason anyone knows what these packages
do. In particular the
[Universal Android Debloater Next Generation](https://github.com/Universal-Debloater-Alliance/universal-android-debloater-next-generation)
community and [`android-debloat-list`](https://github.com/MuntashirAkon/android-debloat-list).
Every description in this catalogue was written from scratch, and their work is
cited as corroboration in the entries it supports.
