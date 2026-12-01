# Contributing

The most valuable thing you can contribute is **what happened on your actual
phone**. The code is the easy part. The catalogue — knowing that
`com.samsung.android.app.spage` is the sponsored news panel and that removing it
costs you nothing — is the part that cannot be written from a desk.

To put a number on it: of the entries in the catalogue, exactly **one** has been
run on real hardware by a maintainer. The
[verification table in the README](../README.md#which-phones-are-covered-and-how-far-we-trust-our-own-data)
is generated from the data and shows the split. Every entry you verify moves a
row from "community-reported" to "checked on hardware", and that is the single
thing holding this project back.

You do not need to be a developer to help. The two sections below are for two
different kinds of people.

---

## If you just want to report what is on your phone

Open an [Add or correct a package](https://github.com/unusdon/cleanyourphone/issues/new?template=add-a-package.yml)
issue. You need to tell us four things:

1. Your phone's make and model, as Settings shows it
2. Your Android version and skin (for example "Android 14, One UI 6.1")
3. The package names involved
4. What happened when you removed it — including "nothing at all", which is a
   genuinely useful answer

To get the package names without reading anything technical:

```bash
cleanyourphone list --all --json > my-phone.json
```

Attach that file. It contains package names, your phone model and Android
version. It contains no accounts, contacts, files or messages.

**Please only do this for a phone you own.**

---

## If you want to add catalogue entries yourself

### Where things live

Catalogue data is JSON under `packages/catalog/data`. One file per source:
`google.json`, `thirdparty.json`, and one file per manufacturer under
`data/oem/`. The never-touch list is `data/protected.json`. Add your
manufacturer's file if it does not exist yet.

### The shape of an entry

```json
{
  "id": "com.example.adservice",
  "label": "Example ad service",
  "publisher": "Example Corp",
  "summary": "The service behind the adverts that appear in the settings app.",
  "category": "ads",
  "tier": "safe",
  "appliesTo": { "oems": ["example"], "androidMin": 11 },
  "removal": "uninstall-user",
  "evidence": [
    {
      "kind": "device-test",
      "note": "Removed on my own phone; adverts stopped and nothing else changed.",
      "date": "2026-12-01"
    }
  ],
  "verification": {
    "status": "device-tested",
    "devices": [
      {
        "model": "Example Phone 5",
        "modelCode": "EX-5000",
        "android": 14,
        "skin": "ExampleUI 7",
        "result": "clean",
        "date": "2026-12-01"
      }
    ]
  }
}
```

### Four rules the validator enforces, so you cannot get them wrong by accident

1. **`label` and `summary` must be plain English with no package names in them.**
   Somebody's parent is going to read this. `"Samsung Free news feed"` is right;
   `"com.samsung.android.app.spage"` is rejected.
2. **Anything not tier `safe` must state its `consequence` in full.** This is
   the sentence shown to the owner before they decide. Write what they lose, not
   what the package is. "The weather widget disappears from your home screen"
   is right. "Breaks weather" is rejected as too short to be useful.
3. **Every entry needs at least one `evidence` item.** A community report must
   cite a URL. An analysis must say what it establishes, not restate the label.
4. **`verification.status` must be honest.** Use `device-tested` only if you
   tested it on hardware you have, and name the model, the Android version and
   the date. `community-reported` and `unverified` are respectable answers and
   are never preselected for anyone.

Run the gate before opening a pull request:

```bash
pnpm validate:catalog
```

### What tier to choose

| Tier | Means | Example |
| --- | --- | --- |
| `safe` | Removing it loses only the named thing. Nothing else depends on it, it is reversible, and no phone has ever been reported unstable without it. | An advertising service |
| `caution` | Removing it breaks a specific, named feature the owner would notice. The phone stays fine. | Samsung Cloud backup |
| `expert` | Removal may have effects we cannot predict. Never preselected; requires an explicit opt-in. | The manufacturer's app store, which also delivers security updates |
| `protected` | Never removable by this tool, at any setting. | System UI, telephony, emergency alerts |

When in doubt, choose the more cautious tier. Nobody has ever been upset that a
tool was too careful with their phone.

### What will get a pull request rejected

- A `device-tested` claim for hardware you do not have
- A package name or jargon in the `label`, `summary` or `consequence`
- Adding something to the catalogue that belongs on the protected list
- Anything that lets a removal happen without a restore point being written
  first, or that lets the guard layer be bypassed
- Anything requiring root

### Captured device output is especially welcome

`packages/core/test/fixtures` holds verbatim output from real devices, and every
parser is tested against it. Right now there is one device in there. If you send
us the output of these commands from a phone with a manufacturer skin, every
parser gets tested against your phone forever:

```bash
adb shell pm list users
adb shell pm list packages --user 0 -U
adb shell pm list packages --user 0 -s
adb shell dumpsys package packages > dumpsys.txt
```

Check `dumpsys.txt` for anything personal before attaching it. It is long, and
on a real phone it lists installed third-party apps.

---

## Working on the code

### Getting set up

```bash
pnpm install
pnpm typecheck      # builds every package
pnpm test           # 237 tests, no phone required
pnpm test:coverage  # enforces the coverage floor
```

You do not need an Android device to work on this. The engine talks to a
`Transport` interface, and `MockTransport` scripts exact adb responses, so the
whole safety model is testable from a laptop with nothing plugged in.

### The architecture, in one paragraph

`@cleanyourphone/catalog` is data plus its validator and knows nothing about
devices. `@cleanyourphone/core` is the engine: an adb transport, a device
inventory, the guard layer, journaled execution, restore points and health
checks. `@cleanyourphone/cli` and the desktop app are thin shells over the
engine. The guard layer is the only thing that decides what may be attempted; a
user's selection is a request, not an instruction.

### Non-negotiables in the engine

- A restore point is written and flushed to disk **before** the first change
  reaches a phone. There is no code path around this.
- Every removal uses `pm uninstall -k --user 0`. The `-k` is what keeps the
  removal reversible. A change that drops it will be rejected.
- Refusals are final. There is no `--force`, and there will not be one.
- The live device outranks the catalogue on every safety question.

### Tests

New behaviour needs tests, including its failure path. If you are touching the
guard layer or the executor, a test that proves the *unsafe* thing does not
happen is worth more than one that proves the safe thing does.
