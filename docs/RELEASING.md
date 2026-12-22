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

## Maintainer signing workflow

[Sign and stage draft](https://github.com/FerroxLabs/Hearth-Studio/actions/workflows/sign-draft.yml) runs only by manual dispatch on the main branch. It never creates or publishes a release. Review the source and package lock first. Configure the **hearth-release** environment with required reviewers and restrict it to the protected main branch. Use the organization's approved credential management process. Never put credentials in a GitHub issue, repository file or chat.

| Target | Environment secret names |
|---|---|
| macOS | `MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`, `APPLE_API_KEY_P8_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID` |
| Windows | No password. The protected environment holds the variables `HEARTH_AZURE_TENANT_ID` and `HEARTH_AZURE_CLIENT_ID`. |
| Linux | `RELEASE_GPG_PRIVATE_KEY`, `RELEASE_GPG_PASSPHRASE` if required |

The Mac runner needs the approved Developer ID Application certificate and an App Store Connect API key authorized for notarization. The Windows job uses a dedicated Microsoft Entra identity federated to the immutable GitHub repository subject and the hearth-release environment. Its only signing role belongs on the configured Microsoft Artifact Signing certificate profile. Keep the environment restricted to main and require owner review. The Linux signing key must match the public fingerprint `C90576F59F4B171A42B8E748A7B7C89D9F8EDDA0`.

Create the matching draft before dispatch. Use a prerelease draft for a beta tag and a normal draft for stable. Keep main fixed until all approved platforms have been staged from the same commit. Run each platform separately. Verify the draft asset list and checksums against the approved commit after each job. The workflow refuses to replace an existing asset. If a job stops partway through, inspect the draft before removing any incomplete artifacts.

The Mac updater uses the notarized application ZIP. The workflow notarizes and staples the DMG separately and removes its pre-staple entry from the updater metadata. The final DMG is for manual installation. The only automatic step after signing is attaching verified outputs to the existing draft. The owner makes the publication decision after reviewing the upgrade and rollback evidence.
