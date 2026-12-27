import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const json = (path) => JSON.parse(read(path));

test("repository toolchains are pinned to supported stable releases", () => {
  const root = json("package.json");
  const dotnet = json("global.json");
  const dockerfile = read("services/relay/Dockerfile");
  const manifest = json("scripts/toolchain.json");
  const node = manifest.tools.node.minimum;
  const npm = manifest.tools.npm.minimum;

  assert.equal(root.packageManager, `npm@${npm}`);
  assert.deepEqual(root.engines, { node: `>=${node} <27`, npm: `>=${npm} <12.3` });
  assert.deepEqual(dotnet.sdk, {
    version: manifest.tools.dotnet.minimum,
    rollForward: "disable",
    allowPrerelease: false,
  });
  const toolchainCheck = read("scripts/check-toolchain.mjs");
  assert.equal(manifest.tools.dotnet.policy, "exact");
  assert.equal(manifest.tools.powershell.policy, "patch-line");
  assert.equal(manifest.tools.php.policy, "patch-line");
  for (const project of [
    "SetupHelper/SetupHelper.vcxproj",
    "VirtualCameraMediaSource/VirtualCameraMediaSource.vcxproj",
  ]) {
    const xml = read(`apps/windows-host/Features/PhoneWebcam/Native/${project}`);
    assert.ok(
      xml.includes(`<PlatformToolset>${manifest.visualStudio.platformToolset}</PlatformToolset>`),
    );
    assert.ok(
      xml.includes(
        `<WindowsTargetPlatformVersion>${manifest.visualStudio.windowsSdk}</WindowsTargetPlatformVersion>`,
      ),
    );
  }
  assert.match(toolchainCheck, /process\.env\.npm_execpath/u);
  assert.equal(manifest.tools.visualStudio.minimum, "18.9.0");
  assert.match(manifest.relayNodeImageDigest, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(
    dockerfile.split(/\r?\n/u, 1)[0],
    `FROM node:${node}-alpine@${manifest.relayNodeImageDigest} AS build`,
  );
  assert.ok(dockerfile.includes(`npm install --global npm@${npm}`));
  assert.match(dockerfile, /npm ci --omit=dev --workspace/u);
  assert.ok(json("services/relay/package.json").dependencies.tsx);
});

test("language toolchains retain their intentional compatibility boundaries", () => {
  const mobile = json("apps/mobile-web/package.json");
  const cursorBuild = read("scripts/build-cursor-watchdog.ps1");
  const compatibility = json("scripts/powershell-compatibility.json");
  const hostPreflight = read("scripts/host-preflight.ps1");

  assert.equal(mobile.devDependencies.typescript, "7.1.2");
  assert.equal(json("services/relay/package.json").devDependencies.typescript, "7.1.2");
  assert.equal(json("package.json").devDependencies.typescript, "7.1.2");
  const packages = json("package-lock.json").packages;
  assert.equal(packages["node_modules/typescript"].version, "7.1.2");
  assert.equal(packages["scripts/lint/node_modules/typescript"].version, "6.0.3");
  assert.match(cursorBuild, /\/std:c17 \/analyze \/O2 \/MT \/W4 \/WX/u);
  assert.doesNotMatch(cursorBuild, /\/std:clatest|\/std:c23/u);
  assert.ok(compatibility.windowsPowerShell51.includes("build-cursor-watchdog.ps1"));
  assert.ok(compatibility.powerShell76.includes("package-win.ps1"));
  assert.match(hostPreflight, /Refusing to stop VolturaAir\.Host process/u);
  assert.match(hostPreflight, /Wait-Process -Id \$hostProcess\.Id -Timeout 10/u);
});

test("self-hosted images use reviewed version tags", () => {
  const composition = read("services/relay/self-host/compose.yml");
  assert.match(composition, /coturn\/coturn:4\.19\.2-r0/u);
  assert.match(composition, /nginx:1\.30\.9-alpine/u);
  assert.match(composition, /duckdns:5347c8b7-ls103@sha256:[a-f0-9]{64}/u);
  assert.equal((composition.match(/@sha256:[a-f0-9]{64}/gu) ?? []).length, 3);
  assert.doesNotMatch(composition, /:latest/u);
  assert.doesNotMatch(composition, /--(?:allow|no)-loopback-peers\b/u);
  assert.doesNotMatch(composition, /nginx:1\.29|coturn\/coturn:4\.7/u);
});
