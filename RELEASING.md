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
5. Download the macOS build and open it on a Mac that has never seen it before.
   If Gatekeeper complains, notarisation did not work — fix that before
   publishing, because that warning is exactly what the tool exists to avoid
   inflicting on inexperienced users.
6. Publish the draft.

## Signing

### macOS — fully solvable, and worth solving

Without signing and notarisation, macOS tells the user the app "cannot be
opened because the developer cannot be verified". For a tool aimed at people
who do not open terminals, that is fatal.

You need a paid **Apple Developer Program** membership. Then add these four
repository secrets under *Settings → Secrets and variables → Actions*:

| Secret | What it is | How to get it |
| --- | --- | --- |
| `APPLE_CERTIFICATE_P12_BASE64` | Your **Developer ID Application** certificate, exported as `.p12`, then base64-encoded | Xcode → Settings → Accounts → Manage Certificates → create a *Developer ID Application* certificate. Export it from Keychain Access as `.p12`, then `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The password you set when exporting the `.p12` | You choose it at export time |
| `APPLE_ID` | The Apple ID email of the developer account | — |
| `APPLE_APP_SPECIFIC_PASSWORD` | An app-specific password, **not** your Apple ID password | [appleid.apple.com](https://appleid.apple.com) → Sign-In and Security → App-Specific Passwords |
| `APPLE_TEAM_ID` | Your 10-character team identifier | [developer.apple.com/account](https://developer.apple.com/account) → Membership |

Use a **Developer ID Application** certificate, not a *Mac App Store* one.

This is the normal, supported way to ship a Mac app from your own site, and it
is what the overwhelming majority of notarised macOS software uses. Notarisation
is an automated malware scan — it does not inspect licences — and signing
open-source software this way, GPL included, is routine. VLC is GPL and ships
as a signed, notarised Mac app to this day.

The one thing to avoid is the *Mac App Store*, whose terms genuinely do
conflict with the GPL; that is what got VLC pulled from the iOS App Store in
2011. We are not affected, and cannot be by accident: the build produces `dmg`
and `zip` only, and there is no `mas` target anywhere in this project. Nothing
here submits anything to Apple for review, and your developer account is not
exposed to any licence question by signing these builds.

The workflow signs and notarises only when `CSC_LINK` and `APPLE_ID` are both
present, so a fork without secrets still produces a working unsigned build
rather than a failed job.

### Windows — not solved

Windows SmartScreen warns that the publisher is unknown. Fixing it needs a
Windows code-signing certificate from a commercial CA, which is a separate
purchase from anything Apple sells and costs roughly $200–400 a year. An
OV certificate also builds reputation slowly, so warnings persist for a while
even after you buy one; an EV certificate avoids that and costs more.

Until then the release notes tell users what they will see and why. That is
honest, but it is a real barrier for the exact audience this tool is for, and
it should not stay unsolved forever.

### Linux — nothing to do

AppImage and `.deb` are distributed unsigned by convention. The published
SHA-256 checksums are the verification mechanism.

## Verifying a build yourself

```bash
shasum -a 256 -c SHA256SUMS-macos-latest.txt
```

On macOS you can also confirm the signature and the notarisation ticket:

```bash
codesign -dv --verbose=4 "/Applications/Clean Your Phone.app"
spctl -a -vv "/Applications/Clean Your Phone.app"
```

`spctl` should say `accepted` and `source=Notarized Developer ID`.

## Keeping the signing certificate safe

A Developer ID certificate is worth protecting. If one leaks, an attacker can
sign malware with your name on it; Apple's response is to revoke the
certificate, which also invalidates everything you signed with it. So the
question is not "is Apple going to object to my licence" — it is "who can read
this certificate".

What is already true of this repository:

- **The workflow holding the secrets runs only on a tag push or a manual
  dispatch.** It has no `pull_request` trigger, so no pull request from anyone
  — stranger or collaborator — can run the job that can read them.
- **`ci.yml`, which does run on pull requests from forks, references no secrets
  at all.** There is nothing for a malicious pull request to read.
- **The credentials are set on the single macOS packaging step**, not on the
  job, so dependency installation never runs with them in its environment.
- **Every action is pinned to a commit SHA, not a tag.** A tag can be moved if
  an action's repository or a maintainer's account is compromised, which is
  precisely how the `tj-actions/changed-files` supply-chain attack worked.
  Dependabot keeps the pins current using the version comment beside each one.

What you should do:

1. **Add a required reviewer** to the `release` environment in
   *Settings → Environments*. Until you do, any tag push can reach the
   certificate; afterwards, a run has to be approved before it can.
2. **Enable two-factor authentication** on your Apple ID and your GitHub
   account, if it is not on already.
3. **Use an app-specific password**, never your Apple ID password. It is scoped
   to notarisation and can be revoked on its own from appleid.apple.com without
   touching anything else.
4. **Revoke rather than investigate.** If you ever suspect exposure, revoke the
   certificate in the Apple Developer portal and the app-specific password in
   your Apple ID settings, then issue new ones. Both are cheap to replace. A
   signature you are unsure about is not.

### If you would rather the certificate never left your machine

This is a legitimate choice, and it costs one manual step per release.

1. Let CI build everything unsigned. With no `CSC_LINK` secret present, the
   workflow already does exactly this and the release still gets its Linux and
   Windows installers, checksums and build provenance.
2. Download the macOS `.dmg` from the draft release and sign it on your own Mac:

   ```bash
   # Signs and notarises locally; the certificate never leaves this machine.
   pnpm --filter @cleanyourphone/desktop build
   pnpm --filter @cleanyourphone/desktop dist:mac
   xcrun notarytool submit "apps/desktop/release/Clean Your Phone-<version>-universal.dmg" \
     --apple-id "<your apple id>" --team-id "<your team id>" \
     --password "<app-specific password>" --wait
   xcrun stapler staple "apps/desktop/release/Clean Your Phone-<version>-universal.dmg"
   ```

3. Replace the unsigned `.dmg` on the draft release with the signed one, update
   `SHA256SUMS-macos-latest.txt`, and publish.

The trade is one manual step against your certificate never being readable by
any automated system. For a project this size that is a perfectly reasonable
trade, and nothing in the repository depends on which way you go.

## What never goes in the repository

Certificates, `.p12` files, app-specific passwords, API keys. All of it lives
in Actions secrets. If one is ever committed, revoke it first and rewrite
history second — in that order.
