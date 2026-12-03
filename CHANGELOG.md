# Changelog

All notable changes to this project are recorded here. This project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The catalogue has its own compatibility promise: `schemaVersion` in each data
file is bumped only in a major release, and the tool refuses to read a
`schemaVersion` it does not understand rather than guessing.

## [Unreleased]

Nothing yet.

## [0.1.0] - 2026-12-03

First release. Not yet run on a Samsung or a Xiaomi by anyone; see the
verification table in the README for exactly how much of the catalogue has
been confirmed on real hardware, which is one entry of fifty.

### Added

- **Safety guard layer.** Every removal is judged before it happens, against
  both the catalogue and the live device. Refusals cannot be overridden by any
  flag or setting. The device always wins over the catalogue: a package the
  catalogue calls safe is still refused if the phone reports it with a system
  uid or a critical shared user id.
- **Protected list.** 42 packages and 8 patterns that are never touched, each
  with a plain-English reason the interface can show. Includes government
  emergency alert delivery, refused on safety-of-life grounds.
- **Journaled transactions.** Every run writes an append-only journal, flushed
  before each change reaches the phone. An interrupted run can be replayed to
  determine exactly which packages were removed, which were in flight and which
  were never touched.
- **Restore points.** A full package inventory is written to disk and flushed
  *before* the first change. Undo works from the restore point alone and needs
  no journal.
- **Health-checked automatic rollback.** The phone is checked periodically
  during a run, not only at the end. If it stops answering, or if something we
  never remove has vanished, everything is put back automatically rather than
  offered as a choice.
- **Package catalogue** with 50 entries across Samsung, Xiaomi, Google and
  universal third-party preinstalls. Every entry carries plain-English text,
  a risk tier, a stated consequence, cited evidence and an honest verification
  status.
- **Catalogue validator**, run in CI, which rejects an entry whose label or
  summary contains a package name, whose non-safe tier has no stated
  consequence, which cites no evidence, or which claims a device test without
  naming the device and date.
- **Command line interface** with `doctor`, `list`, `clean`, `undo` and `runs`,
  a `--dry-run` that journals a full run and changes nothing, and machine-
  readable `--json` output.

- **First-run adb provisioning.** The desktop app fetches adb from Google on
  first launch, pinned to platform-tools r37.0.3 and verified against both
  Google's published SHA-1 and a SHA-256 of our own before anything is written.
  We do not redistribute Google's prebuilt bundle, because its licence forbids
  it; the owner's machine fetches it directly and the owner still installs
  nothing by hand. An `adb` already on the machine is used instead, and nothing
  is downloaded.

- **Installers for macOS, Windows and Linux**, built by GitHub Actions from a
  tagged commit into a draft release, with SHA-256 checksums for every file.
  macOS is a single universal download covering Apple silicon and Intel.
  Nothing is code-signed, deliberately: signing means a certificate an
  automated system can read, and a leaked one is revoked along with everything
  it ever signed. Both macOS and Windows will warn that the publisher is
  unknown, and the release notes say exactly that and how to verify instead.
- **A test that verifies the packaged app**, not just the source tree, by
  launching the built bundle against a stub device and watching which adb
  commands it issues.

- **A generated verification table.** How much of the catalogue anyone has
  actually checked on hardware is computed from the data and published in the
  README, and CI fails if the published table no longer matches. The project
  cannot quietly overstate its own coverage.
- **Signed build provenance on every released binary**, so a download can be
  verified as having come from this repository's workflow. This is the
  mitigation for Windows installers being unsigned; it does not remove the
  SmartScreen warning, but it gives users something an attacker cannot forge.

- **A "Something went wrong" button** on the finished screen. It builds a
  report from the run, copies it to the clipboard and opens a pre-filled issue.
  The report carries no adb serial, no file paths and nothing from inside any
  app, and says so in its own text; tests assert each of those.

### Changed

- **Electron 33 → 45.** The old major carried fourteen high-severity
  advisories, including a context isolation bypass — and context isolation is
  one of this application's primary security controls. Also fixes an install
  failure on Node 26, where the postinstall silently produced a corrupt binary.
- **vitest 3 → 5**, clearing two critical advisories in its worker pool. The
  test runner executes untrusted code from pull requests in CI, so a
  prototype-pollution-to-RCE there is worth taking seriously even though it
  never ships.
- **The dependency gate now fails on production dependencies only**, with a
  separate non-blocking report for build and test tooling. A gate that fails
  every pull request over an advisory in a transitive build dependency gets
  switched off, and then nothing is checked at all.

### Security

- Forced `tar` to 8.x through a pnpm override. `electron-builder` pulls it in
  transitively at a version carrying eighteen high-severity advisories,
  including one where unpacking never completes. It is build tooling rather
  than shipped code, so the production audit was clean either way, but a
  packager that handles archives is not where to leave a known archive bug.
  Verified by building and launching a packaged application afterwards, not
  only by re-running the audit.

### Fixed

- The packaged app shipped without `dist/shared`, so the window loaded, exposed
  its bridge and then silently never progressed. Found by the new packaged-app
  test, which fails with five errors when that directory is missing.
- `import.meta.url` is empty once the main process is bundled to CommonJS, so
  the preload path, the window's HTML path and the catalogue lookup all
  resolved to the wrong place in a packaged build.
- `app.getAppPath()` follows however Electron was launched and pointed at the
  wrong directory when given a script path; paths now derive from the bundle's
  own location.
- The window's sticky action bar covered the last item's text, so a
  consequence an owner needs to read before deciding was unreachable.
- The window footer showed Electron's version instead of the application's.
- The generated verification table was reported as out of date on Windows,
  because a CRLF checkout could never match an LF-generated block. Added a
  `.gitattributes` that normalises line endings, and the check now compares
  content rather than line endings.

### Notes on this release

Nothing in the catalogue is marked `device-tested` except where it genuinely
was: one entry, verified on a Pixel 3a emulator running Android 13. Everything
else ships as `community-reported` and is labelled as such in the interface.
Contributions from real hardware are the single most useful thing this project
can receive.

[Unreleased]: https://github.com/unusdon/cleanyourphone/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/unusdon/cleanyourphone/releases/tag/v0.1.0
