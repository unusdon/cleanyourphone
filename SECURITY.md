# Security policy

## Reporting a vulnerability

Please report security problems **privately**. Do not open a public issue.

- Preferred: [open a private security advisory](https://github.com/unusdon/cleanyourphone/security/advisories/new)
- Or email **unusdon@gmail.com** with `cleanyourphone security` in the subject

Please include what you found, how to reproduce it, and what an attacker could
achieve with it. If you have a proof of concept, a minimal one is more useful
than a weaponised one.

**Response:** an acknowledgement within 72 hours, an assessment within 7 days,
and a fix released as soon as it is ready and tested. You will be credited in
the release notes unless you would rather not be.

## Supported versions

Only the latest released minor version receives security fixes. This project is
pre-1.0; versions below 1.0 carry no support commitment beyond the current
release.

## What this tool can do, which is what makes it worth attacking

Clean Your Phone connects to an Android device over adb and can **uninstall
packages for the current user**. That is a privileged operation on someone's
personal phone. The threats worth taking seriously:

| Threat | What stops it |
| --- | --- |
| A malicious catalogue entry naming a critical package | The guard layer refuses on the live device's own uid and shared-user id, which the catalogue cannot influence. The protected list cannot be overridden by any flag or setting. |
| A tampered catalogue file shipped to users | Catalogue data is validated on every build and in CI; releases are built from a tagged commit by GitHub Actions, and every binary carries signed build provenance. |
| Command injection through a package name | Arguments are passed to `adb` as an argument vector, never through a shell. Package names from a device are never interpolated into a command string. |
| A substituted `adb` binary | The desktop app fetches adb from `dl.google.com` over HTTPS, pinned by version and byte length and verified against two independent checksums (Google's published SHA-1 and a SHA-256 of our own) before anything is written to disk. A mismatch aborts and installs nothing. Resolution order is `CLEANYOURPHONE_ADB`, then our fetched copy, then the Android SDK environment variables, then standard locations, so an explicit choice always wins. |
| Logs leaking personal data | Logs contain package names, timestamps, device model and results. They do not contain accounts, contacts, files, message content or any device identifier beyond the model and adb serial. |

## What is explicitly out of scope

- **Anything requiring root.** This tool does not root phones, does not use
  root if it is available, and will not accept contributions that do.
- **Bypassing device security.** Nothing here unlocks bootloaders, defeats
  verified boot, circumvents FRP or MDM, or works on a phone you cannot already
  unlock and authorise yourself.
- **Phones you do not own.** Removing software from someone else's phone
  without their informed consent is not a use case we support. On a
  company-managed device, ask whoever manages it first.

## Verifying a release

Releases are built only by GitHub Actions, from a tagged commit, and every
binary carries [build provenance](https://docs.github.com/actions/security-guides/using-artifact-attestations-to-establish-provenance-for-builds)
signed by GitHub. You can confirm a download came from this repository's
workflow rather than from somebody else:

```bash
gh attestation verify <file> --repo unusdon/cleanyourphone
```

**No release is code-signed, on any platform.** That is deliberate: signing
requires a certificate an automated build system can read, and a leaked
certificate is revoked along with everything it ever signed. We would rather
not hold that risk, so no signing credential exists in this repository.

Provenance is not a substitute for code signing. It does not stop your
operating system warning you, and it does not prove the software is good — only
that the file you hold is the one this repository's workflow built, from a
commit you can go and read. That is the guarantee on offer, and it is worth
more than a dialog box you clicked through.

## No secrets in this repository

This project needs no API keys, tokens or credentials to build, test or run.
If you ever find a committed secret, report it through the private channel
above.
