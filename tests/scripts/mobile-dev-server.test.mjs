import assert from "node:assert/strict";
import test from "node:test";

test("loading mobile Vite settings leaves process error handling to the active server", async (t) => {
  const originalEnv = process.env.NODE_ENV;
  t.after(() => {
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });
  process.env.NODE_ENV = "development";
  const prior = process.listeners("uncaughtException");
  const config = await import("../../apps/mobile-web/vite.config.ts");
  assert.deepEqual(process.listeners("uncaughtException"), prior);
  const plugin = config.default.plugins.find((item) => item?.name === "mobile-dev-socket-resets");
  assert.equal(plugin.apply, "serve");
  for (let cycle = 0; cycle < 2; cycle++) {
    try {
      plugin.configureServer();
      const added = process
        .listeners("uncaughtException")
        .filter((listener) => !prior.includes(listener));
      assert.equal(added.length, 1);
      const warning = t.mock.method(console, "warn", () => {});
      added[0]({ code: "ECONNRESET", syscall: "read" });
      assert.equal(warning.mock.callCount(), 1);
      const failure = new Error("unrelated");
      assert.throws(
        () => added[0](failure),
        (error) => error === failure,
      );
      warning.mock.restore();
    } finally {
      plugin.closeBundle();
    }
    assert.deepEqual(process.listeners("uncaughtException"), prior);
  }
  process.env.NODE_ENV = "production";
  plugin.configureServer();
  assert.deepEqual(process.listeners("uncaughtException"), prior);
  plugin.closeBundle();
});
