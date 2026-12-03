# Releasing

Releases are built by GitHub Actions from a tagged commit, never from a
maintainer's laptop. The workflow produces a **draft** release; a human decides
when it goes public.

## Cutting a release

1. Update `CHANGELOG.md`: move everything under `## [Unreleased]` into a new
   version heading with today's date.
2. Bump the version in the root `package.json` and in each package that
   changed. Versions follow [semver](https://semver.org).
3. Commit, then tag:

   ```bash
   git tag -a v0.2.0 -m "v0.2.0"
   git push origin main --follow-tags
   ```

4. Actions builds macOS, Windows and Linux, verifies everything first
   (typecheck, catalogue gate, full test suite with coverage thresholds), and
   attaches the installers plus SHA-256 checksums to a draft release.
5. Download the macOS build and open it on a Mac that has never seen it
   before. Gatekeeper will warn, which is expected for an unsigned build;
   confirm that right-click → Open gets past it and that the app then finds a
   phone. If the release notes no longer explain that step, fix them before
   publishing.
6. Publish the draft.

## Signing: deliberately not done

**Releases are not code-signed on any platform, and this is a decision rather
than a gap.**

Signing in CI means a certificate that an automated build system can read. If
one leaks, Apple or the issuing authority revokes it — along with every build
it ever signed — and the damage lands on the maintainer personally. For a
project at this stage that is a worse risk than the warning dialog it removes,
so no signing credential exists in this repository and nothing in the workflow
can use one.

What users get instead, on every released file:

- **Signed build provenance** from GitHub Actions, proving the file was built
  by this repository's workflow from a named commit. An attacker cannot forge
  it, and `gh attestation verify` checks it in one command.
- **Published SHA-256 checksums** for everything.

Be honest with users about the cost: both macOS and Windows will say the
publisher is unknown, and getting past that takes a right-click → Open on macOS
or More info → Run anyway on Windows. The release notes say so plainly. Do not
quietly drop that wording.

### If that balance ever changes

Should the project grow to the point where the first-run warning costs more
than the certificate risk, the route back is short.

**macOS.** A paid Apple Developer membership gives a *Developer ID Application*
certificate. The safest version keeps it off CI entirely: let the workflow
build unsigned, then sign and notarise on your own machine and attach the
result to the draft release.

```bash
pnpm --filter @cleanyourphone/desktop build
pnpm --filter @cleanyourphone/desktop dist:mac
xcrun notarytool submit "apps/desktop/release/Clean Your Phone-<version>-universal.dmg" \
  --apple-id "<your apple id>" --team-id "<your team id>" \
  --password "<app-specific password>" --wait
xcrun stapler staple "apps/desktop/release/Clean Your Phone-<version>-universal.dmg"
```

Then replace the unsigned `.dmg` on the draft, update
`SHA256SUMS-macos-15.txt`, and publish. Use a *Developer ID Application*
certificate, not a *Mac App Store* one; the Mac App Store's terms genuinely do
conflict with the GPL, while Developer ID distribution does not and is how GPL
software such as VLC ships for macOS today.

**Windows.** Needs a code-signing certificate from a commercial CA, roughly
$200–400 a year, and an OV certificate accumulates SmartScreen reputation
slowly enough that warnings persist for a while after purchase.

**If you ever put a certificate into CI**, put it in a GitHub *environment*
with a required reviewer so no run can read it without a human approving that
specific run, and keep every action pinned to a commit SHA as they are now.

### Linux

AppImage and `.deb` are distributed unsigned by convention. The published
SHA-256 checksums and the build provenance are the verification mechanism.

## Verifying a build yourself

```bash
shasum -a 256 -c SHA256SUMS-macos-15.txt
```

And confirm the build really came from this repository:

```bash
gh attestation verify <file> --repo unusdon/cleanyourphone
```

That is the check worth telling users about. `spctl` and `codesign` will report
these builds as unsigned, which is expected and correct.

## Hardening, for whenever a credential does exist

None is needed today, because no release credential exists. The controls below
are already in place so that adding one later is a small change rather than a
risky one.

- The release workflow runs only on a tag push or a manual dispatch. It has no
  `pull_request` trigger, so no pull request from anyone can run it.
- `ci.yml`, which does run on pull requests from forks, references no secrets.
- Every action is pinned to a commit SHA rather than a tag. A tag can be moved
  if an action's repository or a maintainer's account is compromised, which is
  how the `tj-actions/changed-files` supply-chain attack worked. Dependabot
  keeps the pins current from the version comment beside each one.
- The workflow requests the narrowest permissions it can: `contents: write` to
  create the draft, plus `id-token` and `attestations` to mint provenance.

If a signing certificate is ever added, put it in a GitHub environment with a
required reviewer, so no run can read it without a human approving that run.

## What never goes in the repository

Certificates, `.p12` files, app-specific passwords, API keys. There are none in
this project today and that is the point — releases need no credential beyond
the token GitHub issues to the workflow itself. If one is ever added and then
committed by accident, revoke it first and rewrite history second, in that
order.
