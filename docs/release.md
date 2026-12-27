# Release

Every published build uses a new semantic version. This public procedure prepares,
verifies, packages, and publishes the Windows/GitHub release. Voltura-operated Relay
and website deployment is owned by the private `voltura-air-service` repository.

## Complete release

Prepare and commit the target section in
[release notes](release-notes.md), then start from a clean, synchronized `main`.
Run `npm run release:check-dependabot` before release validation to surface open
Dependabot pull requests targeting `main`. Both release commands repeat the check
and stop with links to unresolved PRs. A failed GitHub lookup also stops release.

Publish a stable release as GitHub Latest:

```powershell
npm run release:full
npm run release:full -- 0.8.0
```

Run the same release gate but leave GitHub in draft:

```powershell
npm run release:draft
npm run release:draft -- 0.8.0
```

The command validates prerequisites and repository state, prepares the version,
regenerates the hosted app, catalog preview, and statistics, commits the prepared
sources locally, packages and audits all artifacts once from that exact commit,
then pushes and creates/resumes the matching release. `release:full` publishes the
audited GitHub draft as Latest; neither public command deploys hosted infrastructure.
Prerelease versions remain drafts. Set `NO_COLOR` to disable colored output.

Before release validation, run `pwsh -NoProfile -File scripts/host-preflight.ps1`
to stop any verified installed or repository Air host, then allow its cursor
recovery watchdog to exit. Keep Air closed throughout validation: its session-wide
cursor recovery mutex otherwise prevents the desktop acceptance tests from starting
their isolated recovery processes.

Run the full build and aggregate test gate when product changes are made, before
pushing `main`. Release commands package and publish that already validated code;
they do not rerun the development test suite or recapture screenshots.

Standalone releases regenerate the catalog preview, hosted PWA and statistics
before committing. The private production commands also support scoped releases.
Quick retains the last statistics snapshot. Standard counts repository automation
test declarations without executing those tests for statistics and caches counts
by source and counter content under `artifacts/statistics`. Both modes rely on
the locked restores in each publish. A channels-only upload omits the unchanged
catalog preview. The private release guide owns mode selection and deployment.

Packaging runs the mobile and native builds together, then publishes the two
Windows variants with separate NuGet assets, intermediates and assembly outputs.
The native component revision and embedded resources retain their timestamps
when unchanged. The native verification still runs. Both LZMA installers and
the portable ZIP compress concurrently. Each group waits for every worker and
fails before signing if any worker fails. Partial files belong to the package
output directory and are rebuilt on retry. Only a verified release checkpoint
permits reuse. A successful release leaves the Git working tree clean.

Standalone tool, publish-lock, GitHub/push, and NSIS
preflights run before source generation. If a later step
fails, the command restores tracked release changes and records an ignored local
checkpoint tied to the exact release commit. Rerun the same command: it reuses
only artifact results whose commit, filenames, sizes, SHA-256 hashes, release title,
and release-body hash still match, or resumes an audited GitHub draft, instead of repeating completed
long-running work. A standalone successful publication removes the checkpoint so
the next parameterless release advances normally. The private production workflow
uses `npm run release:publish-audited` after its production gates. That strict path
re-audits and publishes only the existing exact draft; it cannot create or repair a
release or upload assets. The private workflow then removes the checkpoint only
after final published-release verification succeeds.

## Prerequisites

Use `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1`
to install and verify the public development machine. For a Voltura-operated
release, run the equivalent entry point in `voltura-air-service` to additionally
configure and check production access and the existing update signing key.
See [machine setup](setup.md#windows-machine-setup).

- Windows, Node.js 26 LTS (26.15.1 or newer within 26.x), npm 12.2.3 or a newer
  12.2 patch, .NET SDK 10.0.405, PowerShell 7.6.9 LTS or a newer 7.6 patch, Git,
  and NSIS 3.13 or newer.
- Visual Studio 2026 18.9 or newer with the Desktop development with C++ workload,
  v143 toolset, Windows SDK 10.0.26100.0, and bundled CMake.
- PHP 8.5.13 or newer on the 8.5 line for the public-site validation gate.
- Authenticated GitHub CLI with write access to `voltura/voltura-air`.
- Clean `main`, no merge/rebase, and no divergence from `origin/main`.
- No workflow YAML under `.github/workflows`.
- One committed non-empty target section in `docs/release-notes.md`.

Installed .NET runtimes may advance from 10.0.16 within the 10.0 patch line;
PSScriptAnalyzer may advance within 1.25.x. Preview versions are not accepted.
`scripts/toolchain.json` owns the release machine policy. Update its SDK pin and
`global.json` together with both installer restores because SDK patches can
change the single-file linker's resolved version. Keep the Node and npm policy
aligned with both repositories' manifests and with the digest-pinned Relay image.

The root `package-lock.json` owns the npm workspace graph. Keep its lifecycle
script approvals in `package.json` scoped to the installed versions. The root,
mobile and Relay builds use TypeScript 7. The private `scripts/lint` workspace
isolates the TypeScript 6 API required by the React Web API lint plugin. Verify
dependency changes with `npm ci --strict-peer-deps` and `npm ls --all`.

NuGet versions are managed in `Directory.Packages.props`. Refresh affected project
locks, including both Windows publish variants if their graph changes, and
verify the locked restores. Update [Third-party notices](../THIRD-PARTY-NOTICES.md)
for changed shipped dependencies and run `npm run third-party:generate` to refresh
the PWA's generated notice file. Check both runtime graphs with `npm run deps:check`.

Outputs are under `artifacts/publish`; the command prints SHA-256 hashes for the
ZIP and both installers.
The release also generates a deterministic `VolturaAir-Update-<version>.json` and raw RSA-PSS signature after both installers are final. The authorized release PC supplies the encrypted private key path through `VOLTURA_AIR_UPDATE_SIGNING_KEY_PATH` and either sets `VOLTURA_AIR_UPDATE_SIGNING_PASSPHRASE` before starting the release or enters the passphrase at the interactive prompt without echo. Do not store or log the passphrase; whitespace-only values are rejected. The public key is the only key material in this repository. All five assets are checkpointed and uploaded as one exact set.

## Version preparation

Prepare an explicit semantic version:

```powershell
npm run release -- 0.8.0
```

Advance the stable one-digit minor/patch odometer:

```powershell
npm run release:bump
```

For example, `0.8.9` advances to `0.9.0`. Use an explicit version for other
semver forms, including prereleases. Numeric components must fit Windows version
resources.

Preparation synchronizes:

- root/mobile `package.json` and `package-lock.json`;
- host `Version`, `AssemblyVersion`, `FileVersion`, and
  `InformationalVersion`.

Vite, host assemblies, packaging, NSIS, filenames, and displayed versions read
those values. Standalone preparation and the complete release share one release
lock. Preparation calculates all target text before writing, stages files beside
their targets, and journals target/original/staged hashes under Git metadata.
Retry completes only recognized transaction-owned states; unexpected content is
left untouched for manual inspection. Review the diff; preparation does not
commit or publish.

## Standalone package checks

When `VOLTURA_AIR_INSTALLER_SIGNING_CONFIG` (or packaging's `-SigningConfig`) names
a JSON file with `certificateThumbprint`, `timestampUrl`, and `allowSelfSigned`,
both installers are Authenticode-signed after NSIS compilation and before release
hashing/update-manifest signing. Packaging requires that certificate and its private
key in `Cert:\CurrentUser\My`, plus Windows SDK SignTool. No private key is stored
in this repository. Signing uses SHA-256 and an
RFC 3161 timestamp. Verification checks the pinned signer, timestamp, and Windows
Authenticode validation, allowing only the expected untrusted-root result for this
self-signed certificate. Signing or timestamp failures stop packaging.

This embeds the Voltura AB publisher identity, but does not establish public
certificate trust or SmartScreen reputation. Display depends on Windows policy and
certificate trust; an untrusted computer may still report an unknown publisher.
The portable ZIP and installed payload are not Authenticode-signed by this step.
Public development packaging without signing configuration remains unsigned.
The private `voltura-air-service` release and machine-setup commands supply the
required Voltura AB configuration; its release documentation owns certificate
backup/restore. Configured release commands preflight the signing tools/key.

The complete release already runs these gates. For independent verification:

```powershell
pwsh -NoProfile -File scripts/host-preflight.ps1
npm run build
npm test
npm run package:win
```

Installer iteration:

```powershell
npm run package:win:small
npm run package:win:test
npm run package:win:test -- -SkipBuild
```

`npm run package:win -- -OutputDirectory artifacts/setup-check` builds the normal
compressed packages in a dedicated verification directory. Custom output must
remain beneath this checkout's `artifacts` directory and cannot be combined with
uncompressed installer mode. The default release output remains `artifacts/publish`.

`package:win:test` writes uncompressed test installers under `artifacts/test`;
never publish them. Releasable names are:

```text
artifacts/publish/VolturaAir-<version>-win-x64.zip
artifacts/publish/VolturaAir-Setup-<version>-win-x64.exe
artifacts/publish/VolturaAir-Setup-<version>-win-x64-full.exe
```

Every Windows artifact includes `datachannel.dll`, `opus.dll`, and one copy of
`WebView2Loader.dll` beside the host executable,
the PWA's `third-party-notices.txt`, and the complete native and managed runtime
notices under `ThirdPartyNotices`. The self-contained ZIP/full installer also
includes the .NET redistribution license and third-party notices copied from
the exact SDK used to build it. Native WPF libraries ship beside the full host
so the runtime does not extract them on first launch. Packaging validation must reject an artifact
that omits any required notice. The component inventory, source links, and
native build provenance are owned by `THIRD-PARTY-NOTICES.md` and
`ThirdPartyNotices/libdatachannel/SOURCE.txt`; update both whenever the native
binary, its source, or a production dependency changes. Rebuild each DLL using
its pinned script, `scripts/build-libdatachannel.ps1` or `scripts/build-libopus.ps1`.
Review the ABI and dependencies, run Screen-view and Phone webcam audio tests,
and update the affected hash and notices before packaging.

For explicit script options:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/package-win.ps1 -Version <version> -Runtime win-x64
powershell -ExecutionPolicy Bypass -File scripts/package-win.ps1 -Version <version> -Runtime win-x64 -SkipBuild
```

## Publication boundary

Releases run locally. `.github/workflows` must be empty; the release command
refuses competing workflow files. `npm run actions:restore` copies the
checked-in workflow definitions for deliberate review and refuses overwrite;
review triggers and GitHub state before committing them.

Never delete, replace, or overwrite an existing release/tag asset. Prepare a new
version. Manual publication, when required:

```powershell
$version = "<version>"
gh release create "v$version" `
  --repo voltura/voltura-air `
  --target main `
  --title "Voltura Air v$version" `
  --notes-file "<prepared-notes-file>" `
  "artifacts/publish/VolturaAir-$version-win-x64.zip" `
  "artifacts/publish/VolturaAir-Setup-$version-win-x64.exe" `
  "artifacts/publish/VolturaAir-Setup-$version-win-x64-full.exe"
```

Add `--prerelease` for a prerelease version.

## Release notes

Maintain `docs/release-notes.md` newest first with one `## v<version>` section
of concise user-visible capabilities, fixes, setup/compatibility notes, or known
limitations. Omit refactors, tests, tooling, dependency maintenance, and other
internal work. Keep its General notices synchronized with the canonical notices
in `scripts/release-tools.mjs` when distribution policy changes.

The release command validates the section and builds the GitHub body. After a
manual GitHub edit/publish, import the marked editorial block with:

```powershell
npm run release:sync-release-notes
npm run release:sync-release-notes -- 0.8.0
```

The sync requires a clean worktree and updates only the matching local notes
section; review and commit its diff. Security-sensitive notes state practical
impact without implying encrypted internet transport.

## Release-specific verification

The full release gate is mandatory. Add focused manual checks when the release
touches pairing, WebSockets, protocol, input, power/session actions, or recovery.
Validate actual affected production paths,
including failure and reconnect/cleanup.

Before announcement, confirm:

- expected version diff and all automated gates;
- ZIP plus both installers and their SHA-256 hashes;
- Windows file/product and host/mobile displayed versions;
- fresh QR pairing and reconnect;
- when Screen viewing changes: short-QR scan at normal camera distance,
  authenticated first frame, muted-by-default PC sound, local Sound toggle,
  live High/Standard/Low changes without renegotiation or video/control loss,
  output-device change or audio failure without video/control loss, display
  switch, relative input responsiveness, tray indicator/Stop,
  revocation/disconnect/lock cleanup, slow-client behavior, and no command-channel
  degradation over a real phone and Wi-Fi;
- public copy, links, package labels, and screenshots.

### When to test installers

Skip installer acceptance tests and Windows Sandbox by default. Compare the
release with the last published version. Run an installation test only when
you can identify a change that could affect the installation or maintenance
path being tested. A version bump, a rebuilt executable, or changes confined
to screen sharing, webcam processing, audio, or UI do not qualify on their own.

- For changes to runtime detection or downloads, test the standard installer
  on a clean profile without the required runtime.
- For changes to self-contained runtime bundling, test the full installer.
- For changes to shared setup logic, packaged dependencies, file layout, or
  installed startup requirements, test both variants if both are affected.
- For changes to upgrade, rollback, uninstall, permissions, or Phone Webcam
  component maintenance, start from the relevant installed state and exercise
  the affected operation.

Use Windows Sandbox only when the affected scenario needs a clean or isolated
Windows environment. A requested local installation does not trigger additional
installer tests. Keep the aggregate automated gate, release packaging, signing,
and artifact verification in the normal release workflow.

Installer choices and requirements are owned by the
[README](../README.md#download-and-install).

Both installers verify a generated SHA-256 payload manifest in a unique sibling
staging directory before stopping the path-verified installed host. Promotion,
isolated health check, registration, rollback, and cleanup use one journal outside
the install directory. Uninstall removes Phone Webcam first, then journals and
renames the verified installation; a recovery uninstaller remains registered until
the exact owned removal completes. The per-user uninstaller starts without elevation
and requests UAC only when the protected Phone Webcam component must be removed. Its
windowless helper stops the Windows camera services before removing the in-use media
source, without opening a terminal window.
Installer maintenance uses the newly packaged helper for this cleanup, so an
upgrade does not depend on the behavior of the previously installed helper. The
uninstaller likewise runs a temporary packaged copy, allowing the protected helper
and its directory to be removed immediately.
The packaged helper also compares the installed component's deterministic native
source revision and embedded media-source payload before maintenance. An unchanged,
healthy Phone Webcam component is retained without UAC; a changed revision,
incomplete state, or failed integrity check uses the existing remove/install
transaction and rollback behavior.
