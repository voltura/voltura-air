import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  commandDescriptions,
  findStaleDescriptions,
  findUndocumentedCommands,
  formatCommandHelp,
} from "../../scripts/command-help.mjs";

const packageJson = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);
const mobilePackageJson = JSON.parse(
  readFileSync(new URL("../../apps/mobile-web/package.json", import.meta.url), "utf8"),
);
const releaseWorkflow = readFileSync(
  new URL("../../scripts/legacy/release.yml", import.meta.url),
  "utf8",
);
const packageWindowsScript = readFileSync(
  new URL("../../scripts/package-win.ps1", import.meta.url),
  "utf8",
);
const buildLibdatachannelScript = readFileSync(
  new URL("../../scripts/build-libdatachannel.ps1", import.meta.url),
  "utf8",
);
const verifyWindowsVersionScript = readFileSync(
  new URL("../../scripts/verify-windows-version.ps1", import.meta.url),
  "utf8",
);
const prepareReleaseScript = readFileSync(
  new URL("../../scripts/prepare-release.ps1", import.meta.url),
  "utf8",
);
const qualityWorkflow = readFileSync(
  new URL("../../scripts/legacy/quality.yml", import.meta.url),
  "utf8",
);
const devScript = readFileSync(new URL("../../scripts/dev.mjs", import.meta.url), "utf8");
const devHostScript = readFileSync(new URL("../../scripts/dev-host.mjs", import.meta.url), "utf8");
const hostProject = readFileSync(
  new URL("../../apps/windows-host/VolturaAir.Host.csproj", import.meta.url),
  "utf8",
);
const hostManifest = readFileSync(
  new URL("../../apps/windows-host/app.manifest", import.meta.url),
  "utf8",
);
const directoryBuildProps = readFileSync(
  new URL("../../Directory.Build.props", import.meta.url),
  "utf8",
);
const inboxPowerShell = '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"';

test("configured installer signing is preflighted and applied after compilation", () => {
  const preflight = packageWindowsScript.indexOf("-Path 'preflight.exe' -ValidateOnly");
  assert.ok(preflight > 0 && preflight < packageWindowsScript.indexOf("New-Item"));
  const signing = packageWindowsScript.lastIndexOf("-Path $installerPath");
  assert.ok(signing > packageWindowsScript.lastIndexOf("& $makensisPath"));
  assert.ok(packageWindowsScript.lastIndexOf("-Path $frameworkDependentInstallerPath") > signing);
  assert.match(packageWindowsScript, /if \(\$SigningConfig\)/u);
  const release = readFileSync(
    new URL("../../scripts/release-publish.mjs", import.meta.url),
    "utf8",
  );
  assert.ok(
    release.indexOf("scripts/sign-installer.ps1") < release.indexOf("preflightPublishRestores();"),
  );
  assert.match(release, /checked\("npm", \["run", "package:win"\]\)/u);
});

test("documentation coverage runs in the root and pull-request quality gates", () => {
  assert.equal(packageJson.scripts.test.split(" && ")[0], "npm run docs:check");
  assert.match(qualityWorkflow, /run: npm run docs:check/u);
});

test("the Windows host declares per-monitor v2 DPI awareness in its executable manifest", () => {
  assert.match(hostProject, /<ApplicationManifest>app\.manifest<\/ApplicationManifest>/u);
  assert.match(
    hostManifest,
    /<assemblyIdentity version="1\.0\.0\.0" name="VolturaAir\.Host\.app" \/>/u,
  );
  assert.match(hostManifest, /<supportedOS Id="\{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a\}" \/>/u);
  assert.match(hostManifest, /<application xmlns="urn:schemas-microsoft-com:asm\.v3">/u);
  assert.match(hostManifest, /<dpiAware[^>]*>true\/pm<\/dpiAware>/u);
  assert.match(hostManifest, /<dpiAwareness[^>]*>PerMonitorV2<\/dpiAwareness>/u);
  assert.match(
    hostProject,
    /<RuntimeHostConfigurationOption Include="Switch\.System\.Windows\.DoNotScaleForDpiChanges" Value="false" \/>/u,
  );
});

test("every root npm command has a current human-readable description", () => {
  assert.equal(packageJson.scripts.help, "node scripts/command-help.mjs");
  assert.equal(packageJson.scripts["ai:create-shortcut"], undefined);
  assert.equal(
    packageJson.scripts["ai:init"],
    "npm run ai:update && npm run ai:schedule:create && npm run ai:shortcut:create",
  );
  assert.equal(packageJson.scripts["ai:schedule"], undefined);
  assert.equal(packageJson.scripts["ai:schedule:create"], "node scripts/ai-schedule.mjs");
  assert.equal(
    packageJson.scripts["ai:schedule:remove"],
    `${inboxPowerShell} -NoProfile -ExecutionPolicy Bypass -File scripts/remove-chatgpt-codex-schedule.ps1`,
  );
  assert.equal(
    packageJson.scripts["ai:shortcut:create"],
    `${inboxPowerShell} -NoProfile -ExecutionPolicy Bypass -File scripts/create-chatgpt-codex-shortcut.ps1`,
  );
  assert.equal(
    packageJson.scripts["ai:shortcut:remove"],
    `${inboxPowerShell} -NoProfile -ExecutionPolicy Bypass -File scripts/remove-chatgpt-codex-shortcut.ps1`,
  );
  assert.equal(
    packageJson.scripts["ai:update"],
    `${inboxPowerShell} -NoProfile -ExecutionPolicy Bypass -File scripts/update-chatgpt-codex.ps1`,
  );
  assert.match(commandDescriptions["ai:schedule:create"], /--time HH:mm:ss/u);
  assert.match(commandDescriptions["ai:update"], /ChatGPT\/Codex/u);
  assert.deepEqual(findUndocumentedCommands(packageJson.scripts), []);
  assert.deepEqual(findStaleDescriptions(packageJson.scripts), []);
  assert.match(commandDescriptions.dev, /development loop/u);
  assert.equal(packageJson.scripts["tools:check"], "node scripts/check-toolchain.mjs");
  assert.equal(packageJson.scripts["deps:check"], "node scripts/check-dependencies.mjs");
  assert.match(packageJson.scripts.test, /npm run deps:check/);
  assert.equal(
    packageJson.scripts["powershell:check"],
    "pwsh -NoProfile -File scripts/check-powershell.ps1",
  );
  assert.equal(packageJson.scripts["site:check"], "pwsh -NoProfile -File scripts/check-site.ps1");
});

test("GitHub Actions stay archived but can be restored deliberately", () => {
  assert.equal(packageJson.scripts["actions:restore"], "node scripts/restore-github-actions.mjs");
  assert.equal(packageJson.scripts["release:draft"], "node scripts/release-publish.mjs");
  assert.equal(
    packageJson.scripts["release:full"],
    "node scripts/release-publish.mjs --publish-latest",
  );
  assert.equal(packageJson.scripts["publish:site:prepared"], undefined);
  assert.equal(
    packageJson.scripts["release:sync-release-notes"],
    "node scripts/sync-release-notes.mjs",
  );
  assert.equal(existsSync(new URL("../../.github/workflows/release.yml", import.meta.url)), false);
  assert.equal(existsSync(new URL("../../.github/workflows/quality.yml", import.meta.url)), false);
});

test("help filters root npm commands by a case-insensitive name fragment", () => {
  const aiHelp = formatCommandHelp(packageJson.scripts, "ai:");
  const checkHelp = formatCommandHelp(packageJson.scripts, "check");

  assert.match(aiHelp, /ai:update/u);
  assert.match(aiHelp, /Purpose:/u);
  assert.match(aiHelp, /Runs:/u);
  assert.doesNotMatch(aiHelp, /branch:sync/u);
  assert.match(checkHelp, /size:check/u);
  assert.match(checkHelp, /ui:tokens:check/u);
  assert.doesNotMatch(checkHelp, /branch:sync/u);
});

test("strong source-size warnings require current reviews in pull-request quality", () => {
  assert.equal(packageJson.scripts["size:check"], "node scripts/report-source-sizes.mjs --check");
  assert.match(qualityWorkflow, /run: npm run size:check/u);
});

test("host partial ownership runs in root and pull-request quality gates", () => {
  assert.equal(
    packageJson.scripts["host:ownership:check"],
    "node scripts/check-host-partial-ownership.mjs",
  );
  assert.match(packageJson.scripts.test, /npm run host:ownership:check/u);
  assert.match(qualityWorkflow, /run: npm run host:ownership:check/u);
});

test("root validation includes the portable relay without deploying it", () => {
  assert.equal(packageJson.scripts["relay:health"], undefined);
  assert.match(packageJson.scripts.test, /npm run relay:check/u);
  assert.doesNotMatch(packageJson.scripts.test, /relay:deploy|relay:health/u);
});

test("release metadata validation prefers the DLL from the actual publish directory", () => {
  const candidates =
    verifyWindowsVersionScript.match(
      /\$hostDllCandidates = @\(([\s\S]*?)\) \| Select-Object -Unique/u,
    )?.[1] ?? "";
  assert.ok(candidates.indexOf("$resolvedPublishDir") >= 0);
  assert.ok(
    candidates.indexOf("$resolvedPublishDir") <
      candidates.indexOf("apps\\windows-host\\bin\\Release"),
  );
});

test("public relay workspace cannot deploy the Voltura-operated service", () => {
  const relayPackage = JSON.parse(
    readFileSync(new URL("../../services/relay/package.json", import.meta.url), "utf8"),
  );
  assert.equal(relayPackage.scripts.deploy, undefined);
  assert.equal(relayPackage.scripts["deploy:dry-run"], undefined);
});

test("the production mobile build enforces its measured JavaScript budget", () => {
  assert.match(mobilePackageJson.scripts.build, /vite build && npm run bundle:check/u);
  assert.equal(
    mobilePackageJson.scripts["bundle:check"],
    "node ../../scripts/check-mobile-bundle-size.mjs",
  );
});

test("quick development rebuilds the host-served client without validation", () => {
  assert.equal(packageJson.scripts["dev:quick"], "node scripts/dev.mjs --quick");
  assert.equal(
    mobilePackageJson.scripts["build:quick"],
    "node ../../scripts/build-mobile-quick.mjs",
  );
  assert.match(devScript, /process\.argv\.includes\("--quick"\)/u);
  assert.match(devScript, /childEnv\.VOLTURA_AIR_USE_VITE_CLIENT = "0"/u);
  assert.doesNotMatch(devScript, /SKIP_CURSOR_WATCHDOG/u);
  assert.match(devScript, /delete childEnv\.VOLTURA_AIR_CLIENT_URL/u);
  assert.match(devScript, /getMobileQuickBuildPaths/u);
  assert.match(devScript, /readGeneratedWebBuildId/u);
  assert.match(devScript, /if \(quickStart\)[\s\S]*runCommand\("npm", \["run", "build:quick"/u);
  assert.match(devScript, /quickProgress\.start\(\s*"Building mobile client"/u);
  assert.match(devScript, /if \(!quickStart\) \{\s*assertVitePortAvailable\(clientPort\);/u);
  assert.equal(devScript.match(/assertVitePortAvailable\(/gu)?.length, 1);
  assert.doesNotMatch(devScript, /Stopping stale Node listeners|Preparing development ports/u);
  assert.match(devScript, /quickProgress\.start\(\s*"Starting Windows host"/u);
  assert.doesNotMatch(
    devScript,
    /if \(quickStart\)[\s\S]*spawnCommand\("npm", \["run", "build:quick"/u,
  );
  assert.match(
    devScript,
    /persistentChildren\.push\(spawnCommand\(\s*"npm", \["run", "dev:host"\]/u,
  );
  assert.match(devScript, /if \(!quickStart\)[\s\S]*vite\.js/u);
  assert.match(devHostScript, /if \(useViteClient\)[\s\S]*else \{\s*await waitForClientFiles\(\)/u);
  assert.doesNotMatch(devHostScript, /SKIP_CURSOR_WATCHDOG|SkipCursorWatchdogBuild/u);
  assert.match(devHostScript, /stopExistingHost\(\)[\s\S]*buildHost\(\)[\s\S]*startHost\(\)/u);
  assert.match(devHostScript, /spawnSync\("dotnet", \["build", hostProjectPath\]/u);
  assert.match(devHostScript, /spawn\(hostExecutablePath, args/u);
  assert.doesNotMatch(devHostScript, /\["run", "--project"/u);
  assert.doesNotMatch(devHostScript, /--isolated-test-mode/u);
  assert.doesNotMatch(devHostScript, /IntermediateOutputPath/u);
  assert.match(
    directoryBuildProps,
    /Condition="'\$\(DesignTimeBuild\)' != 'true' AND '\$\(BuildingInsideVisualStudio\)' != 'true' AND '\$\(Configuration\)' != 'Release'"/u,
  );
  assert.match(
    directoryBuildProps,
    /<Configuration Condition="'\$\(Configuration\)' == ''">Debug<\/Configuration>/u,
  );
  assert.match(directoryBuildProps, /<OutputPath>bin\\cli\\\$\(Configuration\)\\<\/OutputPath>/u);
  assert.match(
    directoryBuildProps,
    /<IntermediateOutputPath>obj\\cli\\\$\(Configuration\)\\<\/IntermediateOutputPath>/u,
  );
  assert.match(
    releaseWorkflow,
    /npm run package:win -- -Version \$env:RELEASE_VERSION -Runtime \$env:RUNTIME/u,
  );
  assert.match(hostProject, /!\$\(MSBuildProjectFile\.EndsWith\('_wpftmp\.csproj'\)\)/u);
  assert.doesNotMatch(hostProject, /SkipCursorWatchdogBuild/u);
});

test("cursor watchdog development payload uses incremental build inputs", () => {
  const target =
    hostProject.match(/<Target Name="BuildCursorWatchdog"[\s\S]*?<\/Target>/u)?.[0] ?? "";

  assert.match(
    target,
    /Inputs="[^"]*build-cursor-watchdog\.ps1;[^"]*VolturaAir\.CursorWatchdog\.c;[^"]*\$\(MSBuildProjectFullPath\);[^"]*VolturaAir\.ico"/u,
  );
  assert.match(target, /Outputs="\$\(OutDir\)VolturaAir\.CursorWatchdog\.exe"/u);
});

test("full maintenance stops the host before deleting locked build outputs", () => {
  assert.equal(packageJson.scripts.clean, undefined);

  const steps = packageJson.scripts["maintenance:full"].split(" && ");

  assert.equal(steps[0], "npm run cache:purge");
  assert.ok(steps.indexOf("npm run cache:purge") < steps.indexOf("npm run clean:temp"));
  assert.ok(steps.indexOf("npm run clean:temp") < steps.indexOf("npm run clean:git"));
  assert.ok(steps.indexOf("npm run clean:git") < steps.indexOf("npm run deps:update"));
});

test("release publication rejects existing tags and asset replacement", () => {
  assert.match(releaseWorkflow, /Reject an existing release tag/u);
  assert.match(releaseWorkflow, /"release", "create"/u);
  assert.match(releaseWorkflow, /--prerelease/u);
  assert.doesNotMatch(releaseWorkflow, /force-with-lease|tag --force|--clobber|release upload/u);
});

test("release publication derives its inputs from the root package version", () => {
  assert.match(releaseWorkflow, /workflow_dispatch:\s*\n\s+push:/u);
  assert.match(releaseWorkflow, /paths:\s*\n\s+- package\.json/u);
  assert.match(releaseWorkflow, /previousVersion -eq \$version/u);
  assert.match(releaseWorkflow, /should_publish/u);
  assert.match(releaseWorkflow, /tag = "v\$version"/u);
  assert.match(releaseWorkflow, /runtime=win-x64/u);
  assert.match(releaseWorkflow, /group: release-\$\{\{ needs\.resolve-release\.outputs\.tag \}\}/u);
  assert.doesNotMatch(releaseWorkflow, /inputs\.(release_tag|version|runtime)/u);
  assert.doesNotMatch(releaseWorkflow, /workflow_dispatch:\s*\n\s+inputs:/u);
});

test("release packaging retains the standard Release build outputs", () => {
  assert.equal(
    packageWindowsScript.match(/dotnet publish apps\/windows-host\/VolturaAir\.Host\.csproj/gu)
      ?.length,
    2,
  );
  assert.equal(packageWindowsScript.match(/-p:RestoreLockedMode=true/gu)?.length, 2);
  assert.equal(
    packageWindowsScript.match(
      /-p:NuGetLockFilePath=packages\.(?:self-contained|framework-dependent)\.lock\.json/gu,
    )?.length,
    2,
  );
  assert.equal(packageWindowsScript.match(/-c Release/gu)?.length, 2);
  assert.match(packageWindowsScript, /-o \$publishDir/u);
  assert.match(packageWindowsScript, /-o \$frameworkDependentPublishDir/u);
  assert.match(verifyWindowsVersionScript, /apps\\windows-host\\bin\\Release/u);
  assert.match(directoryBuildProps, /'\$\(Configuration\)' != 'Release'/u);
});

test("release packaging defaults to the prepared root version without npm argument forwarding", () => {
  assert.match(
    packageWindowsScript,
    /IsNullOrWhiteSpace\(\$Version\)[\s\S]*Get-Content \$packageJsonPath -Raw/u,
  );
  assert.match(packageJson.scripts["package:win"], /scripts\/package-win\.ps1$/u);
});

test("release packaging stops immediately when a build command fails", () => {
  assert.match(packageWindowsScript, /package-workers\.ps1/u);
  assert.match(
    readFileSync(new URL("../../scripts/package-workers.ps1", import.meta.url), "utf8"),
    /function Assert-LastExitCode/u,
  );
  assert.match(
    packageWindowsScript,
    /npm run build --workspace apps\/mobile-web\s+Assert-LastExitCode "Mobile web build"/u,
  );
  assert.match(
    packageWindowsScript,
    /-o \$publishDir\s+Assert-LastExitCode "Self-contained host publish"/u,
  );
  assert.match(
    packageWindowsScript,
    /-o \$frameworkDependentPublishDir\s+Assert-LastExitCode "Framework-dependent host publish"/u,
  );
});

test("release packaging requires all runtime notices and the native Screen WebRTC source record", () => {
  assert.match(packageWindowsScript, /function Assert-ScreenWebRtcPayload/u);
  assert.match(packageWindowsScript, /datachannel\.dll/u);
  assert.match(packageWindowsScript, /opus\.dll/u);
  assert.match(packageWindowsScript, /WebView2Loader\.dll/u);
  assert.match(packageWindowsScript, /wpfgfx_cor3\.dll/u);
  assert.match(packageWindowsScript, /PresentationNative_cor3\.dll/u);
  assert.match(packageWindowsScript, /-p:IncludeNativeLibrariesForSelfExtract=false/u);
  assert.equal(
    packageWindowsScript.match(/-p:WebView2NeverCopyLoaderDllToOutputDirectory=true/gu)?.length,
    2,
  );
  assert.match(packageWindowsScript, /libopus-LICENSE\.txt/u);
  assert.match(packageWindowsScript, /ThirdPartyNotices\\README\.txt/u);
  assert.match(packageWindowsScript, /libdatachannel-LICENSE\.txt/u);
  assert.match(packageWindowsScript, /openssl-LICENSE\.txt/u);
  assert.match(packageWindowsScript, /libdatachannel\\SOURCE\.txt/u);
  assert.match(packageWindowsScript, /Microsoft\.Web\.WebView2-NOTICE\.txt/u);
  assert.match(packageWindowsScript, /Markdig-LICENSE\.txt/u);
  assert.match(packageWindowsScript, /QRCoder-LICENSE\.txt/u);
  assert.match(packageWindowsScript, /Vortice-SharpGen-LICENSE\.txt/u);
  assert.match(packageWindowsScript, /wwwroot\\third-party-notices\.txt/u);
  assert.match(packageWindowsScript, /Copy-DotNetRuntimeNotices -PublishDirectory \$publishDir/u);
  assert.match(
    packageWindowsScript,
    /Assert-ScreenWebRtcPayload -PublishDirectory \$publishDir -RequireDotNetRuntimeNotices/u,
  );
  assert.match(
    packageWindowsScript,
    /Assert-ScreenWebRtcPayload -PublishDirectory \$frameworkDependentPublishDir/u,
  );
});

test("the native Screen WebRTC rebuild recipe pins source, submodules, OpenSSL, and static dependencies", () => {
  assert.match(buildLibdatachannelScript, /af4d275e6a61ba3da7ed83dec8d2edb63f51a2bc/u);
  assert.match(buildLibdatachannelScript, /d7d5eee2611cd25a114e65ac4d148738f206be81/u);
  for (const [module, revision] of Object.entries({
    json: "55f93686c01528224f448c19128836e7df245f72",
    libjuice: "9924b454794e00237192c799b7d07d9c7b00af2e",
    libsrtp: "d33b8ffb1491a0b4b58a206889f09800cf7310ab",
    plog: "94899e0b926ac1b0f4750bfbd495167b4a6ae9ef",
    usrsctp: "6a768c4618ca2442cfda21064075f84ff94c1863",
  })) {
    assert.ok(buildLibdatachannelScript.includes(`"deps/${module}" = "${revision}"`));
  }
  assert.match(buildLibdatachannelScript, /openssl"; version = "3\.5\.10"; "port-version" = 0/u);
  assert.match(buildLibdatachannelScript, /Visual Studio 18 2026/u);
  assert.match(buildLibdatachannelScript, /-DBUILD_SHARED_DEPS_LIBS=OFF/u);
  assert.match(buildLibdatachannelScript, /-DOPENSSL_USE_STATIC_LIBS=TRUE/u);
  assert.match(buildLibdatachannelScript, /CMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded/u);
  assert.match(
    buildLibdatachannelScript,
    /Review the ABI, dependency list, tests, hash, licenses, and SOURCE\.txt/u,
  );
});

test("release preparation synchronizes version-bearing files without editing the workflow", () => {
  assert.match(prepareReleaseScript, /\$rootPackagePath = 'package\.json'/u);
  assert.match(prepareReleaseScript, /\$mobilePackagePath = 'apps\\mobile-web\\package\.json'/u);
  assert.match(prepareReleaseScript, /\$relayPackagePath = 'services\\relay\\package\.json'/u);
  assert.match(prepareReleaseScript, /\$packageLockPath = 'package-lock\.json'/u);
  assert.match(
    prepareReleaseScript,
    /\$hostProjectPath = 'apps\\windows-host\\VolturaAir\.Host\.csproj'/u,
  );
  assert.doesNotMatch(prepareReleaseScript, /releaseWorkflowPath|release\.yml/u);
});

test(
  "packaging joins workers and rejects a failed sibling before signing",
  { skip: process.platform !== "win32" },
  () => {
    const helper = readFileSync(
      new URL("../../scripts/package-workers.ps1", import.meta.url),
      "utf8",
    );
    const script =
      helper +
      [
        "$ErrorActionPreference = 'Stop'",
        "$env:VOLTURA_AIR_TIMING_DIR = $null",
        "$state = [hashtable]::Synchronized(@{})",
        "try {",
        "  Invoke-PackageGroup -Inputs $state -Tasks @{",
        "    failed = { throw 'injected worker failure' }",
        "    other = { param($shared) Start-Sleep -Milliseconds 100; $shared.finished = $true }",
        "  }",
        "  throw 'worker failure was ignored'",
        "} catch { if ($_.Exception.Message -notlike '*worker did not complete*') { throw } }",
        "if (!$state.finished -or (Get-Job)) { throw 'sibling was not joined and cleaned up' }",
      ].join("\n");
    execFileSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: "pipe",
      timeout: 30000,
    });
  },
);
