# Release and update policy

Release candidates stay in drafts until the maintainer verifies each artifact. A public source commit does not authorize publishing a download. Use GitHub Releases in FerroxLabs/Hearth-Studio. The version in package.json and the lockfile must match the source commit and the tag.

## Channels

| Channel | Version example | GitHub state after approval | Required update metadata |
|---|---|---|---|
| Beta | 2.0.0-beta.1 | Prerelease | beta-mac.yml, beta.yml, beta-linux.yml |
| Stable | 2.0.0 | Release | latest-mac.yml, latest.yml, latest-linux.yml |

Use tags with the leading v. The installed version determines the channel. A beta can advance to a newer beta or stable version. Stable installations refuse prereleases. Never reuse a published version. Publish a corrected higher version for rollback after a bad release.

## Build

Start from a reviewed source commit. Use an isolated build user without test credentials. Run `npm ci`, `npm run check` and `npm test -- --maxWorkers=1`. Build natively on each platform with `npm run package:release`. This uses electron-builder with automatic publishing disabled. Check the build log and generated files. Ordinary development packages do not qualify for distribution.

### Apple silicon Mac

Use a valid Ferrox Labs Developer ID Application certificate. Set APPLE_KEYCHAIN_PROFILE to an authorized notarytool profile on the build machine. The signed application and pairing helper need hardened runtime and a valid timestamp. Require acceptance by Apple. Validate the ticket on the extracted app and the DMG. Verify the code signature, Gatekeeper assessment and clean launch on a separate Mac. A successful build without an accepted notarization ticket is a staging artifact only.

Keep the ZIP and DMG, their blockmaps and matching channel metadata together. The updater needs the ZIP. If the application changes during stapling or repacking, regenerate and verify the metadata before uploading.

### Windows x64

Build the NSIS installer using the configured Microsoft Artifact Signing account and certificate profile from an authorized Windows signing environment. Verify Authenticode signatures and timestamps on the application and installer. Require the expected Ferrox Labs publisher. Keep the installer, blockmap and channel metadata together. Never put signing credentials in the repository or application.

### Linux x64

Build the AppImage. Run `sh /absolute/path/to/scripts/sign-linux.sh` from the output directory using the authorized release key. Include SHA256SUMS-linux-x64.txt and its detached .asc signature alongside the AppImage and Linux channel metadata. Verify the manifest using the pinned public key under resources. The application checks the signed digest before offering to install. No private signing key belongs in a build or source snapshot.

## Before leaving draft

1. Match each asset to its filename, version, architecture and the source commit. Verify sizes and SHA-512 digests in the update metadata against the final bytes. Keep release notes and checksums together.
2. From a separate test account, install the previous signed build. Exercise offline startup, a failed check, opt-in and opt-out, postponement, an unsaved draft, a cancelled close, update, relaunch and recovery. Confirm that stable builds do not take beta updates.
3. Test damaged metadata, refusal of an invalid signature, loss of connectivity and a supported manual rollback on disposable copies. Confirm the previous package remains available. Test the full update path on each target before promising support.
4. Review the issue tracker for unresolved data loss or disclosure. Stop on a failed gate. Obtain explicit approval before making a release visible.
