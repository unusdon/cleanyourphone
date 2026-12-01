# Captured device output

These files are verbatim output from a real device, not hand-written examples.
Every parser in `src/adb/client.ts` is asserted against them, so if an OEM or an
Android release changes a format, a test fails here instead of a parser silently
mis-reading a package list on someone's phone.

Captured 2026-12-01 from:

- **Pixel 3a emulator**, `sdk_gphone64_arm64`, Android 13 (API 33), Google APIs image
- adb 1.0.41 / 33.0.2

The four short `uninstall-*` and `install-existing-*` files record the exact
strings that device produced for the success and failure paths of
`pm uninstall -k --user 0` and `cmd package install-existing`.

Contributions adding fixtures from other OEMs are welcome and are the most
useful thing you can send: see `CONTRIBUTING.md`.
