import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

function findVisualStudio() {
  const vswhere = path.join(
    process.env["ProgramFiles(x86)"],
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  const visualStudio = execFileSync(
    vswhere,
    [
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-property",
      "installationPath",
    ],
    { encoding: "utf8", windowsHide: true },
  ).trim();
  assert.ok(visualStudio, "The supported MSVC toolchain is required.");
  return visualStudio;
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const nativeRoot = path.join(
  root,
  "apps",
  "windows-host",
  "Features",
  "PhoneWebcam",
  "Native",
  "VirtualCameraMediaSource",
);

function runNativeTest(name, run) {
  const outputRoot = path.join(root, "artifacts", "test", name);
  mkdirSync(outputRoot, { recursive: true });
  const output = mkdtempSync(path.join(outputRoot, "run-"));
  let failure;
  try {
    run(output, findVisualStudio());
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    assert.equal(path.dirname(output), outputRoot);
    assert.ok(path.basename(output).startsWith("run-"));
    // The Windows loader and build tools can hold files briefly after process exit.
    try {
      rmSync(output, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (cleanupError) {
      if (failure) {
        throw new AggregateError([failure, cleanupError], "Native test and cleanup failed");
      }
      throw cleanupError;
    }
  }
}

test(
  "native webcam reader reuses bounded buffers and preserves frame ownership",
  {
    skip: process.platform !== "win32",
    timeout: 150_000,
  },
  () =>
    runNativeTest("phone-webcam-frame-buffer", (output, visualStudio) => {
      for (const name of [
        "SimpleFrameGenerator.cpp",
        "SimpleFrameGenerator.h",
        "CameraFrameCadence.h",
      ]) {
        copyFileSync(path.join(nativeRoot, name), path.join(output, name));
      }
      copyFileSync(
        path.join(root, "tests", "native", "phone-webcam-frame-buffer.cpp"),
        path.join(output, "frame-buffer.cpp"),
      );
      copyFileSync(
        path.join(root, "tests", "native", "phone-webcam-frame-buffer-pch.h"),
        path.join(output, "pch.h"),
      );
      const build = path.join(output, "build.cmd");
      writeFileSync(
        build,
        [
          `@call "${path.join(visualStudio, "Common7", "Tools", "VsDevCmd.bat")}" -arch=x64 -host_arch=x64 >nul`,
          "@if errorlevel 1 exit /b 1",
          "@cl /nologo /std:c++20 /EHsc /O2 /W4 /WX /Fe:frame-buffer.exe /Fo:frame-buffer.obj frame-buffer.cpp /link mfplat.lib mfuuid.lib advapi32.lib ole32.lib",
          "@exit /b %errorlevel%",
          "",
        ].join("\r\n"),
      );
      execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", build], {
        cwd: output,
        stdio: "pipe",
        windowsHide: true,
        timeout: 120_000,
      });
      const result = execFileSync(path.join(output, "frame-buffer.exe"), [], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 20_000,
      });
      assert.match(result, /100 frames: two reusable native buffers/u);
      assert.match(result, /Native pipe cancellation and disconnect cleanup passed/u);
      assert.match(result, /Media Foundation sample buffers unlocked on success and rejection/u);
      process.stdout.write(result);
    }),
);

test(
  "native webcam activation, sample delivery and cleanup obey Media Foundation lifecycle",
  { skip: process.platform !== "win32", timeout: 270_000 },
  () =>
    runNativeTest("phone-webcam-media-source", (output, visualStudio) => {
      const dll = path.join(output, "out", "VirtualCameraMediaSource.dll");
      execFileSync(
        path.join(visualStudio, "MSBuild", "Current", "Bin", "MSBuild.exe"),
        [
          path.join(nativeRoot, "VirtualCameraMediaSource.vcxproj"),
          "/restore",
          "/nodeReuse:false",
          "/nologo",
          "/verbosity:quiet",
          "/p:RestorePackagesConfig=true",
          "/p:Configuration=Release",
          "/p:Platform=x64",
          `/p:OutDir=${path.join(output, "out")}/`,
          `/p:IntDir=${path.join(output, "obj")}/`,
        ],
        {
          env: { ...process.env, CL: "/DVOLTURA_AIR_ISOLATED_CAMERA_TEST" },
          windowsHide: true,
          timeout: 120_000,
        },
      );
      assert.ok(!readFileSync(dll).includes(Buffer.from("VolturaAirWebcam-v1", "utf16le")));
      copyFileSync(
        path.join(root, "tests", "native", "phone-webcam-media-source.cpp"),
        path.join(output, "media-source.cpp"),
      );
      const build = path.join(output, "build.cmd");
      writeFileSync(
        build,
        [
          `@call "${path.join(visualStudio, "Common7", "Tools", "VsDevCmd.bat")}" -arch=x64 -host_arch=x64 >nul`,
          "@if errorlevel 1 exit /b 1",
          "@cl /nologo /std:c++20 /EHsc /W4 /WX media-source.cpp /link mfplat.lib mfuuid.lib ole32.lib",
          "@exit /b %errorlevel%",
          "",
        ].join("\r\n"),
      );
      execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", build], {
        cwd: output,
        stdio: "pipe",
        windowsHide: true,
        timeout: 120_000,
      });
      const result = execFileSync(
        path.join(output, "media-source.exe"),
        [dll, "--isolated-test-mode"],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 10_000,
        },
      );
      assert.match(result, /Native webcam activation, failed start, detach and shutdown passed/u);
      process.stdout.write(result);
    }),
);
