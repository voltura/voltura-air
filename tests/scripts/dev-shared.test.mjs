import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assertVitePortAvailable,
  readPreferredClientPort,
  stopChild,
  stopExistingHost,
  waitForWindowsProcessExit,
} from "../../scripts/dev-shared.mjs";

const devSharedSource = readFileSync(
  new URL("../../scripts/dev-shared.mjs", import.meta.url),
  "utf8",
);

test("preferred client port accepts only complete numeric port values", (t) => {
  const key = "VOLTURA_AIR_CLIENT_PORT";
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  for (const invalid of ["  ", "0", "5174.5", "5174suffix", "-1", "65536"]) {
    process.env[key] = invalid;
    assert.equal(readPreferredClientPort(), 5173);
  }
  process.env[key] = " 65535 ";
  assert.equal(readPreferredClientPort(), 65535);
});

test("Vite checks only its configured port and leaves all listeners running", () => {
  const calls = [];
  const run = (command) => {
    calls.push(command);
    return {
      status: 0,
      stdout: [
        "TCP 127.0.0.1:5174 0.0.0.0:0 LISTENING 41",
        "TCP [::]:5174 [::]:0 LISTENING 41",
        "TCP 127.0.0.1:5173 127.0.0.1:8080 ESTABLISHED 42",
      ].join("\n"),
    };
  };
  const options = { platform: "win32", run };
  assertVitePortAvailable(5173, options);
  assert.throws(() => assertVitePortAvailable(5174, options), /port 5174 .*41/u);
  assert.deepEqual(calls, ["netstat", "netstat"]);
  assert.throws(
    () => assertVitePortAvailable(5173, { platform: "win32", run: () => ({ status: 1 }) }),
    /Could not check/u,
  );
});

test("teardown skips processes which never started or exited by signal", () => {
  const terminate = () => assert.fail("A dead child must not be terminated again");
  stopChild({ exitCode: null, signalCode: null, kill: terminate }, "SIGTERM");
  stopChild({ pid: 2147483647, exitCode: null, signalCode: "SIGTERM", kill: terminate }, "SIGTERM");
});

test("stops and waits only for the host", () => {
  const operations = [];
  const run = (command, args) => {
    operations.push({ command, args });
    return { stdout: "" };
  };

  stopExistingHost({
    platform: "win32",
    run,
    listHostProcesses: () => [
      {
        pid: 123,
        executablePath: new URL(
          "../../apps/windows-host/bin/Debug/net10.0-windows/VolturaAir.Host.exe",
          import.meta.url,
        ).pathname.slice(1),
      },
    ],
    waitForProcessExit: (imageName, options) => {
      operations.push({ waitFor: imageName, run: options.run });
      return true;
    },
  });

  assert.deepEqual(operations[0], {
    command: "taskkill",
    args: ["/PID", "123", "/T", "/F"],
  });
  assert.equal(operations[1].waitFor, "VolturaAir.Host.exe");
  assert.equal(operations[1].run, run);
  assert.equal(operations.length, 2);
  assert.doesNotMatch(devSharedSource, /watchdog|cursor recovery/iu);
});

test("refuses to continue when the existing host does not exit", () => {
  assert.throws(
    () =>
      stopExistingHost({
        platform: "win32",
        run: () => ({ stdout: "" }),
        listHostProcesses: () => [],
        waitForProcessExit: (imageName) => imageName !== "VolturaAir.Host.exe",
      }),
    /existing Voltura Air host/i,
  );
});

test("accepts a host that exits before taskkill completes", () => {
  let inventories = 0;
  let waited = false;

  stopExistingHost({
    platform: "win32",
    run: () => ({ status: 128, stdout: "" }),
    listHostProcesses: () =>
      inventories++ === 0
        ? [
            {
              pid: 123,
              executablePath: new URL(
                "../../apps/windows-host/bin/Debug/net10.0-windows/VolturaAir.Host.exe",
                import.meta.url,
              ).pathname.slice(1),
            },
          ]
        : [],
    waitForProcessExit: () => {
      waited = true;
      return true;
    },
  });

  assert.equal(inventories, 2);
  assert.equal(waited, true);
});

test("reports a taskkill failure while the verified host is still running", () => {
  const process = {
    pid: 123,
    executablePath: new URL(
      "../../apps/windows-host/bin/Debug/net10.0-windows/VolturaAir.Host.exe",
      import.meta.url,
    ).pathname.slice(1),
  };

  assert.throws(
    () =>
      stopExistingHost({
        platform: "win32",
        run: () => ({ status: 1, stdout: "" }),
        listHostProcesses: () => [process],
        waitForProcessExit: () => assert.fail("A failed stop must not continue to waiting"),
      }),
    /Could not stop the verified Voltura Air host process 123/u,
  );
});

test("refuses to stop a same-named executable outside verified Voltura Air locations", () => {
  assert.throws(
    () =>
      stopExistingHost({
        platform: "win32",
        run: () => assert.fail("An unverified process must not be terminated"),
        listHostProcesses: () => [{ pid: 999, executablePath: "C:\\Temp\\VolturaAir.Host.exe" }],
      }),
    /unverified VolturaAir\.Host\.exe/u,
  );
});

test("waits until the named Windows process exits", () => {
  let checks = 0;
  const sleeps = [];
  const exited = waitForWindowsProcessExit("VolturaAir.Host.exe", {
    run: () => ({
      stdout:
        checks++ < 2
          ? '"VolturaAir.Host.exe","123","Console","1","1,000 K"'
          : "INFO: No tasks are running which match the specified criteria.",
    }),
    now: () => 0,
    sleep: (milliseconds) => sleeps.push(milliseconds),
    timeoutMs: 100,
    pollIntervalMs: 10,
  });

  assert.equal(exited, true);
  assert.deepEqual(sleeps, [10, 10]);
});

test("treats an absent process as already stopped", () => {
  let checks = 0;
  const exited = waitForWindowsProcessExit("VolturaAir.Host.exe", {
    run: () => {
      checks += 1;
      return { stdout: "INFO: No tasks are running which match the specified criteria." };
    },
    sleep: () => assert.fail("An absent process must not be waited on"),
  });

  assert.equal(exited, true);
  assert.equal(checks, 1);
});

test("does not treat a failed process inventory as an absent host", () => {
  for (const failure of [
    { status: 1, stdout: "" },
    { signal: "SIGTERM", stdout: "" },
  ]) {
    assert.throws(
      () => waitForWindowsProcessExit("VolturaAir.Host.exe", { run: () => failure }),
      /Could not inspect/u,
    );
  }
});

test("process exit polling sleeps only for the remaining deadline", () => {
  let now = 0;
  const exited = waitForWindowsProcessExit("VolturaAir.Host.exe", {
    run: () => ({ stdout: '"VolturaAir.Host.exe","123","Console","1","1,000 K"' }),
    now: () => now,
    sleep: (milliseconds) => (now += milliseconds),
    timeoutMs: 12,
    pollIntervalMs: 50,
  });
  assert.equal(exited, false);
  assert.equal(now, 12);
});
