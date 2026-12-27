import test from "node:test";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import * as catalogModule from "../../apps/public-site/feature-explorer/catalog.mjs";
import * as iconsModule from "../../apps/public-site/feature-explorer/icons.mjs";
import {
  features,
  devices,
  modes,
  goals,
  permissions,
  evaluate,
  getFeatures,
  cleanState,
  setupSteps,
  permissionState,
} from "../../apps/public-site/feature-explorer/catalog.mjs";
const feature = (id) => features.find((f) => f.id === id);
const state = (patch) => ({ ...cleanState(), ...patch });
test("Standard Local preserves useful tools but blocks secure browser APIs", () => {
  for (const id of ["screen", "trackpad", "files", "change", "upload", "photo", "terminal"])
    assert.notEqual(evaluate(feature(id), state({ mode: "local" })).status, "blocked", id);
  for (const id of ["gyro", "webcam", "microphone", "download", "screenshot", "recording"])
    assert.ok(
      evaluate(feature(id), state({ mode: "local" })).blockers.some((b) => b.code === "https"),
      id,
    );
});
test("Remote controls permissions remain separate from capabilities and optional access", () => {
  for (const id of ["trackpad", "apps", "presentation", "power"])
    assert.notEqual(evaluate(feature(id), state({ profile: "remote" })).status, "blocked", id);
  for (const id of ["screen", "files", "upload", "terminal", "webcam", "awake", "diagnostics"])
    assert.equal(evaluate(feature(id), state({ profile: "remote" })).status, "blocked", id);
  assert.equal(permissionState("screen", "remote"), "Blocked");
  assert.equal(permissionState("launch", "remote"), "Allowed");
});
test("Assistant requires exactly My device and local recording does not require file transfer", () => {
  for (const profile of ["custom", "remote"])
    assert.ok(
      evaluate(feature("assistant"), state({ profile })).blockers.some((b) => b.code === "profile"),
    );
  assert.deepEqual(feature("recording").permissions, ["screen"]);
  assert.deepEqual(feature("screenshot").permissions, ["screen", "transfer"]);
  assert.deepEqual(feature("upload").permissions, ["browse", "change", "transfer"]);
});
test("Device limitations and Custom permissions are expressed honestly", () => {
  assert.ok(
    evaluate(feature("gyro"), state({ device: "computer" })).blockers.some(
      (b) => b.code === "device",
    ),
  );
  assert.equal(evaluate(feature("desktop"), state({ device: "iphone" })).status, "conditional");
  assert.equal(evaluate(feature("screen"), state({ profile: "custom" })).status, "conditional");
  assert.equal(permissionState("screen", "custom"), "Check on PC");
});
test("Every combination has coherent results, permissions and a complete setup path", () => {
  let combinations = 0;
  for (const device of Object.keys(devices))
    for (const mode of Object.keys(modes))
      for (const profile of ["my", "remote", "custom"])
        for (const goal of goals) {
          const s = { device, mode, profile, goal: goal.id };
          const list = getFeatures(s);
          assert.ok(list.length);
          for (const f of list) {
            const r = evaluate(f, s);
            assert.ok(["available", "conditional", "blocked"].includes(r.status));
            assert.equal(r.status === "blocked", r.blockers.length > 0);
            assert.ok(setupSteps(f, s).length >= 5);
            for (const key of f.permissions) assert.ok(permissions[key]);
          }
          combinations++;
        }
  assert.equal(combinations, 360);
});
test("Search respects goal and matches permissions; malformed URLs reset safely", () => {
  assert.ok(getFeatures(state({ goal: "files" }), "photo").some((f) => f.id === "photo"));
  assert.equal(getFeatures(state({ goal: "camera" }), "PowerShell").length, 0);
  assert.ok(getFeatures(state(), "Transfer files").some((f) => f.id === "screenshot"));
  assert.ok(getFeatures(state(), "POINTER AND KEYBOARD").some((f) => f.id === "screen"));
  assert.deepEqual(
    cleanState({ device: "bogus", mode: "bogus", profile: "bogus", goal: "bogus" }),
    cleanState(),
  );
  assert.deepEqual(cleanState({ device: "__proto__", mode: "constructor" }), cleanState());
  assert.equal(new Set(features.map((f) => f.id)).size, features.length);
});

test("public route is self-contained, indexable and linked from the site", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const directory = path.join(root, "apps/public-site/feature-explorer");
  const html = readFileSync(path.join(directory, "index.html"), "utf8");
  assert.match(
    html,
    /<link rel="canonical" href="https:\/\/voltura\.se\/air\/feature-explorer\/"/u,
  );
  assert.doesNotMatch(html, /noindex|chatgpt\.site|Sign in with ChatGPT/iu);
  assert.match(html, /<noscript\b/u);
  for (const [, target] of html.matchAll(/(?:src|href)="([^"#]+)"/gu)) {
    if (/^[a-z]+:/iu.test(target)) continue;
    assert.ok(existsSync(path.resolve(directory, target)), target);
  }
  const config = readFileSync(path.join(directory, ".htaccess"), "utf8");
  assert.match(config, /DirectoryIndex index\.html/u);
  assert.match(config, /AddType text\/javascript \.mjs/u);
  for (const file of ["index.php", "sitemap.php", "sitemap.xml", "llms.txt"]) {
    assert.ok(
      readFileSync(path.join(root, "apps/public-site", file), "utf8").includes("feature-explorer/"),
      file,
    );
  }
});

test("feature guide actions announce feedback within the open modal", () => {
  const directory = new URL("../../apps/public-site/feature-explorer/", import.meta.url);
  const html = readFileSync(new URL("index.html", directory), "utf8");
  const app = readFileSync(new URL("app.mjs", directory), "utf8");
  const dialog = html.match(/<dialog id="feature-dialog"[^>]*>([\s\S]*?)<\/dialog>/u)?.[1];
  assert.match(dialog, /id="feature-toast" role="status" aria-live="polite"/u);
  assert.match(app, /\$\("#feature-dialog"\)\.open \? \$\("#feature-toast"\) : \$\("#toast"\)/u);
  assert.match(app, /container\.querySelector\("\.copy-fallback"\)\?\.remove\(\);/u);
});

function loadExplorer(t, query) {
  const directory = new URL("../../apps/public-site/feature-explorer/", import.meta.url);
  const dom = new JSDOM(readFileSync(new URL("index.html", directory), "utf8"), {
    url: `https://example.test/feature-explorer/${query}`,
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  Object.assign(dom.window, { catalogModule, iconsModule });
  const { HTMLDialogElement, Event } = dom.window;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    queueMicrotask(() => this.dispatchEvent(new Event("close")));
  };
  const entry = readFileSync(new URL("app.mjs", directory), "utf8");
  dom.window.eval(
    entry.replace(
      /import \{([^}]+)\} from "\.\/(catalog|icons)\.mjs";/gu,
      (_statement, names, module) => `const {${names}} = globalThis.${module}Module;`,
    ),
  );
  return dom.window;
}

test("closing an in-app feature returns to its origin without stacking duplicate history", async (t) => {
  const window = loadExplorer(t, "?device=android#results");
  const { document, history, location } = window;
  const origin = location.href;
  const dialog = document.querySelector("#feature-dialog");
  for (let attempt = 0; attempt < 2; attempt++) {
    document.querySelector('[data-feature="gyro"]').click();
    assert.equal(new URL(location.href).searchParams.get("feature"), "gyro");
    const returned = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    dialog.querySelector(".close-dialog").click();
    await returned;
    assert.equal(location.href, origin);
    assert.equal(dialog.open, false);
  }
  assert.equal(history.length, 2);
});

test("closing a deep-linked feature stays on the explorer and keeps changed setup", (t) => {
  const { document, history, location } = loadExplorer(t, "?device=computer&feature=gyro");
  const dialog = document.querySelector("#feature-dialog");
  dialog.querySelector('[data-fix="device"]').click();
  dialog.querySelector(".close-dialog").click();
  const params = new URL(location.href).searchParams;
  assert.equal(params.get("device"), "iphone");
  assert.equal(params.has("feature"), false);
  assert.equal(dialog.open, false);
  assert.equal(history.length, 1);
});

test("Find the right guide by task, menu label or common name", () => {
  for (const [q, id] of [
    ["movie", "screen"],
    ["screen mirroring", "screen"],
    ["cloud relay", "screen"],
    ["Transfer   photo", "photo"],
    ["take photo", "photo"],
    ["PC to phone", "download"],
    ["file sharing", "upload"],
    ["phone as a webcam", "webcam"],
    ["PowerPoint remote", "presentation"],
    ["breaks", "presentation"],
    ["clicker", "presentation"],
    ["YouTube", "media"],
    ["Blender Numpad", "custom"],
    ["WYSIWYG", "custom"],
    ["Play flow", "diagnostics"],
    ["keep PC awake", "awake"],
  ]) {
    assert.ok(getFeatures(state(), q).includes(feature(id)), q);
  }
  assert.equal(getFeatures(state({ goal: "files" }), "PowerPoint remote").length, 0);
});

test("Match separately gated controls and the names in Windows Devices", () => {
  assert.equal(permissions.webcam, "Use phone as webcam");
  assert.equal(permissions.presentation, "Presentation control");
  assert.equal(permissions.volume, "Volume control");
  assert.ok(feature("screen").optional.volume);
  assert.ok(feature("media").optional.web);
  assert.ok(feature("power").optional.saver);
  assert.equal(permissionState("saver", "remote"), "Allowed");
  for (const key of ["web", "signout", "displays"]) {
    assert.equal(permissionState(key, "remote"), "Blocked");
    assert.equal(permissionState(key, "custom"), "Check on PC");
  }
});

test("Guides distinguish live dictation, phone toggles and Windows reports", () => {
  const steps = (id) =>
    setupSteps(feature(id), state())
      .map((s) => s.text)
      .join(" ");
  assert.match(steps("text"), /Listen.*Pause.*Send text to PC/u);
  assert.match(steps("awake"), /Remote → Power.*Preferences → Keep awake/u);
  assert.match(steps("photo"), /Files on PC.*Transfer → Take photo/u);
  assert.match(steps("presentation"), /Start break.*Resume presentation.*Presentations/u);
  assert.match(steps("custom"), /Browse library.*import.*assign/u);
});

test("Direct links offer the corresponding video segment and community library", (t) => {
  for (const [id, seconds] of Object.entries({
    screen: 0,
    photo: 9,
    webcam: 18,
    presentation: 26,
    custom: 41,
    diagnostics: 46,
  })) {
    const { document } = loadExplorer(t, "?feature=" + id);
    const links = new Set([...document.querySelectorAll(".guide-actions a")].map((a) => a.href));
    assert.ok(links.has("https://youtu.be/J4OQqpruCrg?t=" + seconds), id);
    assert.equal(links.has("https://voltura.se/air/screens/"), id === "custom");
  }
});

test("changing setup retires the previous manual link and pending clipboard result", async (t) => {
  const window = loadExplorer(t, "");
  const { document } = window;
  const button = document.querySelector("#copy-config");
  button.click();
  await Promise.resolve();
  assert.ok(document.querySelector("#results .copy-fallback"));
  document.querySelector('[data-family="Tablet"]').click();
  assert.equal(document.querySelector("#results .copy-fallback"), null);
  let reject;
  Object.defineProperty(window.navigator, "clipboard", {
    value: {
      writeText: () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    },
  });
  button.click();
  const search = document.querySelector("#search");
  search.value = "mouse";
  search.dispatchEvent(new window.Event("input"));
  reject(new Error("Unavailable"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.querySelector("#results .copy-fallback"), null);
});

test("Back through setup history retires an open connection comparison", async (t) => {
  const window = loadExplorer(t, "");
  const { document } = window;
  document.querySelector('[data-mode="local"]').click();
  document.querySelector("#compare").click();
  const back = new Promise((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );
  window.history.back();
  await back;
  assert.equal(document.querySelector("#compare-dialog").open, false);
  assert.equal(
    document.querySelector('[data-mode="enhanced"]').getAttribute("aria-pressed"),
    "true",
  );
});

test("new comparison and guide openings start at their headings", async (t) => {
  const { document } = loadExplorer(t, "");
  for (const [selector, dialog] of [
    ["#compare", "#compare-dialog"],
    ['[data-feature="gyro"]', "#feature-dialog"],
  ]) {
    const body = document.querySelector(dialog + " .dialog-body");
    body.scrollTop = 500;
    document.querySelector(selector).click();
    assert.equal(body.scrollTop, 0);
    document.querySelector(dialog + " .close-dialog").click();
  }
});

test("a guide revisited via Forward still returns focus to its matching card", async (t) => {
  const window = loadExplorer(t, "");
  const { document } = window;
  const step = async (direction) => {
    const returned = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    window.history[direction]();
    await returned;
    await Promise.resolve();
  };
  document.querySelector('[data-feature="gyro"]').click();
  await step("back");
  await step("forward");
  await step("back");
  assert.equal(document.activeElement, document.querySelector('[data-feature="gyro"]'));
});

test("the toolbar color reflects the selected light theme", (t) => {
  const window = loadExplorer(t, "");
  const { document } = window;
  window.requestAnimationFrame = (callback) => callback(0);
  document.documentElement.style.setProperty("--bg", "#f6f8fa");
  document.querySelector("#theme").click();
  assert.equal(document.documentElement.dataset.theme, "light");
  assert.equal(document.querySelector('meta[name="theme-color"]').content, "#f6f8fa");
});
