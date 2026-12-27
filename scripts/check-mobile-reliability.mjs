import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "@playwright/test";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../apps/mobile-web/", import.meta.url));
const server = await createServer({
  root,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0, open: false },
  plugins: [
    {
      name: "tools-layout-probe",
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.url === "/accent-preview") {
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                "/accent-preview",
                `
              <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
              <main id="root"></main><script type="module">
              import "/src/styles.css";
              import "/src/features/settings/settings.css";
              import {createElement as h} from "react";
              import {createRoot} from "react-dom/client";
              import {AccentColorSetting} from "/src/features/settings/AccentColorSetting.tsx";
              createRoot(document.getElementById("root")).render(h(AccentColorSetting, {
                accentColor:null,accentColorOverridden:false,setHostAccentColor:()=>{window.applied=true}
              }));
              </script>`,
              ),
            );
            return;
          }
          if (req.url === "/custom-trackpad-preview") {
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                "/custom-trackpad-preview",
                `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
                <main id="root" class="app-shell"></main><script type="module">
                import "/src/styles.css";
                import { createElement as h } from "react";
                import { createRoot } from "react-dom/client";
                import { CustomScreenWorkspace } from "/src/features/custom-screens/CustomScreenWorkspace.tsx";
                import { defaultTrackpadSettings } from "/src/foundation/input/gestures.ts";
                const section = {
                  id: "pointer", name: "Pointer", kind: "trackpad", widthColumns: 12, fillWeight: 1,
                  heightMode: "fill", initiallyExpanded: true, trackpadEnabled: true,
                  trackpadGyroControl: true, trackpadFullscreenControl: true,
                  trackpadLeftClick: true, trackpadRightClick: true, trackpadButtonSide: "right", buttons: []
                };
                const definition = { id:"example", revision:"demo", name:"Controls", sections:[section] };
                window.actions = [];
                createRoot(document.getElementById("root")).render(h(CustomScreenWorkspace, {
                  definition, state:"paired", pendingButtonIds:new Set(), trackpadSettings:defaultTrackpadSettings,
                  invoke:()=>{}, onBack:()=>{}, send:({type,button,action})=>window.actions.push([type,button,action]),
                }));
                </script>`,
              ),
            );
            return;
          }
          if (req.url?.startsWith("/remote-preview")) {
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                "/remote-preview",
                `
            <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module">
            import "/src/styles.css";
            import {createElement as h, useState} from "react";
            import {createRoot} from "react-dom/client";
            import {RemoteMode} from "/src/features/modes/remote/RemoteMode.tsx";
            import {defaultRemoteSettings} from "/src/foundation/settings/remoteSettings.ts";
            const noop=()=>{};
            function Preview(){
              const [open,setOpen]=useState(false);
              return h("main",{className:"app-shell remote-active"+(open?" remote-utility-open bottom-mode-navigation-hidden":" has-mode-navigation")},
                h("header",{style:{height:"44px"}},"Remote"),
                !open&&h("nav",{className:"tabs top-mode-tabs"},h("button",null,"Remote")),
                h(RemoteMode,{onUtilityPanelOpenChange:setOpen,
                  remoteSettings:{...defaultRemoteSettings,mode:location.search.includes("kodi")?"kodi":"standard",navigationRing:!location.search.includes("dpad")},
                  appLaunchActions:[{id:"sample",label:"Sample",kind:"browser"}], audioState:null, onPointerButtonClick:noop,onPointerMove:noop,onPowerAction:noop,onAppLaunch:noop,onUrlOpen:noop,
                  pendingUrlOpen:false,pendingAppLaunchId:null,pendingPowerAction:null,powerActionResult:null,
                  powerCapabilities:{lock:true,shutdown:true},urlOpenCapability:{canOpen:true},urlOpenResult:null,sendSpecial:noop}),
                !open&&h("nav",{className:"tabs bottom-mode-tabs"},h("button",null,"Remote")));
            }
            createRoot(document.getElementById("root")).render(h(Preview));
            </script>`,
              ),
            );
            return;
          }
          if (req.url !== "/tools-preview") return next();
          res.setHeader("Content-Type", "text/html");
          res.end(
            await vite.transformIndexHtml(
              "/tools-preview",
              `<!doctype html>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <dialog open class="settings-drawer control-depth">
          <div class="settings-drawer-panel"><div class="settings-drawer-scroll-region" id="tools"></div></div></dialog>
          <script type="module">
          import "/src/styles.css";
          import "/src/features/settings/settings.css";
          import {createElement} from "react";
          import {createRoot} from "react-dom/client";
          import {DrawerTools} from "/src/features/settings/DrawerTools.tsx";
          import {getModeTabs,getDrawerToolOptions} from "/src/app/appModeTabs.ts";
          const toolOptions=getDrawerToolOptions(getModeTabs("presentation",true,true,true),true,true,true);
          const settings={isOpen:true,activePc:{id:"local"},appsCapability:{},aiAssistantCapability:{canUse:true},phoneWebcamCapability:{},screenViewCapability:{},presentationAvailable:true,toolOptions};
          createRoot(document.getElementById("tools")).render(createElement(DrawerTools,{settings,closeThen:()=>{}}));
          </script>`,
            ),
          );
        });
      },
    },
  ],
});
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({ headless: true });
    try {
      const context = await browser.newContext({ acceptDownloads: true, hasTouch: true });
      await context.route(origin + "probe", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><main></main>",
        }),
      );
      // Windows WebKit advertises OPFS but cannot commit even a standalone test file.
      if (engine === chromium) {
        const page = await context.newPage();
        await page.goto(origin + "probe");
        await checkStorage(context, page, origin);
      }
      await checkQrPhoto(await context.newPage(), origin);
      await checkAccent(await context.newPage(), origin);
      await checkCustomTrackpad(await context.newPage(), origin);
      await checkRemote(await context.newPage(), origin);
      await checkLayout(await context.newPage(), origin, engine.name());
      console.log(engine.name(), "passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}

async function checkQrPhoto(page, origin) {
  await page.goto(origin + "probe");
  const results = await page.evaluate(async () => {
    const { decodeQrImage } = await import("/src/foundation/pairing/qrCode.ts");
    // A version 1 QR matrix encoding a fixed offline test label, one integer per row.
    const rows = [
      2081407, 1071937, 1526365, 1530205, 1525341, 1072961, 2086271, 1792, 2063274, 2039025, 585486,
      1577406, 222024, 5748, 2086786, 1065396, 1529152, 1531126, 1529156, 1073052, 2088786,
    ];
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 232;
    const context = canvas.getContext("2d");
    const result = [];
    for (const inverted of [false, true]) {
      context.fillStyle = inverted ? "black" : "white";
      context.fillRect(0, 0, 232, 232);
      context.fillStyle = inverted ? "white" : "black";
      rows.forEach((bits, y) => {
        for (let x = 0; x < 21; x++) {
          if (bits & (1 << (20 - x))) context.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8);
        }
      });
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      const decoded = await decodeQrImage(
        new File([blob], "test.png", { type: "image/png" }),
      ).catch(() => null);
      result.push(decoded === "Air offline test");
    }
    return result;
  });
  assert.deepEqual(
    results,
    [true, true],
    "Both normal and inverted QR photos must decode in the real worker",
  );
  await page.close();
}

async function checkAccent(page, origin) {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(origin + "accent-preview");
  await page.getByRole("button", { name: "Theme default" }).click();
  const hex = page.getByRole("textbox", { name: "Hex color" });
  const apply = page.getByRole("button", { name: "Apply" });
  await hex.selectText();
  await page.keyboard.insertText("#12345678");
  await apply.click();
  assert.equal(
    await page.evaluate(() => Boolean(window.applied)),
    false,
    "An invalid accent must not be silently truncated and applied",
  );
  assert.equal(await hex.getAttribute("aria-invalid"), "true");
  await hex.selectText();
  await page.keyboard.insertText("#123456");
  await apply.click();
  assert.equal(await page.evaluate(() => Boolean(window.applied)), true);
  await page.close();
}

async function checkRemote(page, origin) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  for (const mode of ["standard", "dpad", "kodi", "kodi-dpad"]) {
    await page.goto(origin + "remote-preview?" + mode);
    for (const [width, height] of [
      [320, 568],
      [375, 667],
      [390, 844],
      [768, 1024],
      [800, 600],
      [844, 390],
    ]) {
      await page.setViewportSize({ width, height });
      for (const action of ["Fn", "Main"]) {
        await button(action).waitFor({ state: "visible", timeout: 5000 });
        const issue = await page.locator(".remote-mode").evaluate((root) => {
          const nav = root.querySelector(".remote-navigation-section");
          const bounds = (
            getComputedStyle(nav).display === "contents" ? root : nav
          ).getBoundingClientRect();
          for (const el of nav.querySelectorAll("button, [role=button]")) {
            const box = el.getBoundingClientRect();
            if (!box.width) continue;
            if (
              box.top < bounds.top - 1 ||
              box.bottom > bounds.bottom + 1 ||
              !el.contains(
                document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
              )
            ) {
              return el.getAttribute("aria-label") || "unreachable navigation control";
            }
          }
          const label = root.querySelector('button[aria-label="Open URL"] span');
          return label.scrollWidth > label.clientWidth + 1 ? "cropped Open URL" : null;
        });
        assert.equal(issue, null, `${mode} ${width} × ${height} ${action} — ${issue}`);
        await button(action).tap({ timeout: 5000 });
      }
      await button("Fn").waitFor({ state: "visible", timeout: 5000 });
    }
  }
  await page.close();
}

async function checkStorage(context, page, origin) {
  const bytes = 128 * 1024 * 1024 + 17;
  await page.evaluate(async (size) => {
    const storage = await import("/src/foundation/file-transfer/fileTransferDeviceStorage.ts");
    const staged = await storage.prepareDeviceFileStorage(size, "probe");
    const chunk = new Uint8Array(64 * 1024);
    for (let index = 0; index < size; index += chunk.length) {
      chunk.fill((index / chunk.length) % 251);
      await staged.writable.write(chunk.subarray(0, size - index));
    }
    await staged.writable.close();
    const file = await staged.handle.getFile();
    if (file.size !== size) throw new Error("Truncated staging file");
    const save = document.createElement("button");
    save.innerText = "Download";
    save.onclick = () => storage.saveOrShareDeviceFile(file, "probe.bin");
    document.body.append(save);
  }, bytes);
  const other = await context.newPage();
  await other.goto(origin + "probe");
  const sweep = () =>
    other.evaluate(async () => {
      const storage = await import("/src/foundation/file-transfer/fileTransferDeviceStorage.ts");
      await storage.ensureDeviceFileStorageInitialized();
      const root = await navigator.storage.getDirectory();
      const transfers = await root.getDirectoryHandle("voltura-air-transfers");
      const names = [];
      for await (const name of transfers.keys()) names.push(name);
      return names.length;
    });
  assert.equal(await sweep(), 1, "active tab lost its staged file");
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    page.getByRole("button", { name: "Download" }).click(),
  ]);
  assert.equal(download.suggestedFilename(), "probe.bin");
  let position = 0;
  for await (const part of createReadStream(await download.path(), { highWaterMark: 65536 })) {
    const expected = Buffer.alloc(part.length);
    for (let i = 0; i < part.length; i++) expected[i] = Math.floor((position + i) / 65536) % 251;
    assert.ok(part.equals(expected), "downloaded data mismatch");
    position += part.length;
  }
  assert.equal(position, bytes);
  await download.delete();
  await page.close();
  await other.reload();
  assert.equal(await sweep(), 0, "abandoned file not reclaimed");
  await other.close();
  console.log("Verified", bytes, "download bytes and cross-tab cleanup");
}

async function checkLayout(page, origin, engine) {
  await page.addInitScript(() => {
    Object.defineProperty(window, "isSecureContext", { value: false });
    Object.defineProperty(window, "FileSystemFileHandle", { value: undefined });
  });
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [1024, 768],
  ]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.goto(origin + "tools-preview");
      const search = page.getByRole("searchbox");
      await search.fill("typing");
      assert.equal(await page.getByRole("button", { name: "Keyboard", exact: true }).count(), 1);
      await page.getByRole("button", { name: "Clear tool search" }).click();
      assert.equal(await search.inputValue(), "");
      assert.equal(
        await page.locator(".drawer-tool-list button:not(.requirement-info)").count(),
        28,
      );
      await checkRequirement(page, "Phone webcam");
      await checkRequirement(page, "Gyro mouse");
      assert.ok(await page.getByRole("button", { name: "Gyro mouse", exact: true }).isDisabled());
      if (width === 390) {
        await page.getByRole("button", { name: "Favorite Keyboard" }).click();
        await page.reload();
        await page
          .getByRole("button", { name: "Favorite Keyboard", pressed: true })
          .waitFor({ timeout: 5000 });
        const star = page
          .getByRole("button", { name: "Favorite Keyboard", pressed: true })
          .locator("svg");
        const background = await star.evaluate(
          (icon) => getComputedStyle(icon.parentElement).backgroundColor,
        );
        const [r, g, b] = background.match(/\d+/g).map((value) => {
          const channel = Number(value) / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        assert.ok(1.05 / (luminance + 0.05) >= 3, "White favorite star needs 3:1 contrast");
        assert.deepEqual(
          await star.evaluate((icon) => [
            getComputedStyle(icon).fill,
            getComputedStyle(icon).stroke,
          ]),
          ["rgb(255, 255, 255)", "rgb(255, 255, 255)"],
        );
        await page.screenshot({
          path: "artifacts/test/reliability/" + engine + "-" + colorScheme + "-tools.png",
        });
        await page.getByRole("button", { name: "Favorite Keyboard" }).click();
      }
      if (width === 320) {
        await page.screenshot({
          path: "artifacts/test/reliability/" + engine + "-small-tools.png",
        });
      }
      const invalid = await page.locator(".drawer-tool-list button").evaluateAll((buttons) =>
        buttons
          .filter((button) => {
            const bounds = button.getBoundingClientRect();
            if (!bounds.width && button.matches(".requirement-info")) return false;
            const label = button.querySelector("span");
            return (
              bounds.width < 44 ||
              bounds.height < 44 ||
              bounds.right > innerWidth ||
              (label && label.scrollWidth > label.clientWidth + 1)
            );
          })
          .map((button) => button.textContent),
      );
      assert.deepEqual(
        invalid,
        [],
        "Small or clipped tools at " + width + "px: " + invalid.join(", "),
      );
      for (const [query, target] of [
        ["filesPreview=1", ".file-manager-panels"],
        ["screenPreview=1", "video.screen-view-video"],
      ]) {
        await page.goto(origin + "?" + query);
        await page.locator(target).waitFor({ state: "attached", timeout: 10000 });
        if (query === "filesPreview=1") {
          const sizes = page.locator(".file-row[data-properties-entry] > span:first-of-type");
          await sizes.first().waitFor({ state: "attached", timeout: 10000 });
          assert.ok(
            await sizes.evaluateAll(
              (cells) =>
                cells.length > 0 &&
                cells.every(
                  (cell) =>
                    cell.scrollWidth <= cell.clientWidth + 1 &&
                    cell.scrollHeight <= cell.clientHeight + 1 &&
                    cell.clientHeight <= cell.parentElement.clientHeight,
                ),
            ),
            "File sizes must fit in the virtualized rows",
          );
        }
        const result = await page.locator(target).evaluate(async (el) => {
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const rect = el.getBoundingClientRect();
          return {
            width: rect.width,
            height: rect.height,
            overflow: document.documentElement.scrollWidth - innerWidth,
            ms: Math.round(performance.now()),
          };
        });
        assert.ok(
          result.width > 0 && result.height > 0 && result.overflow <= 1,
          JSON.stringify({ query, width, height, colorScheme, result }),
        );
        if (width === 390) {
          await page.screenshot({
            path:
              "artifacts/test/reliability/" +
              engine +
              "-" +
              colorScheme +
              "-" +
              query.split("=")[0] +
              ".png",
          });
        }
        if (query === "filesPreview=1") {
          await page
            .getByRole("button", { name: "Transfer", exact: true })
            .click({ timeout: 5000 });
          await checkRequirement(page, "Save to this device");
          if (width <= 390) {
            await page.screenshot({
              path: "artifacts/test/reliability/" + engine + "-" + width + "-transfer.png",
            });
          }
        }
        console.log(query, width, height, colorScheme, result.ms, "ms to preview layout");
      }
    }
  }
}

async function checkRequirement(page, label) {
  const info = page.getByLabel("Requirements for " + label, { exact: true });
  await info.waitFor({ state: "attached", timeout: 5000 });
  const message = info.locator("..").locator("small");
  const compact = await info.isVisible();
  const width = page.viewportSize().width;
  if (width === 320 || width === 390) assert.equal(compact, width === 320);
  if (compact) {
    assert.equal(await message.isVisible(), false);
    await info.tap({ timeout: 5000 });
  }
  assert.equal(await message.isVisible(), true);
  assert.equal(await message.innerText(), "Requires a secure connection.");
  assert.ok(await message.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  if (compact) await info.tap({ timeout: 5000 });
}

async function checkCustomTrackpad(page, origin) {
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "custom-trackpad-preview");
    const tap = (name) => page.getByRole("button", { name, exact: true }).tap({ timeout: 5000 });
    await tap("Touch");
    await tap("Expand Pointer");
    await tap("Right click");
    await tap("Left click");
    await tap("Restore Pointer");
    assert.deepEqual(await page.evaluate(() => window.actions), [
      ["pointer.button", "right", "down"],
      ["pointer.button", "right", "up"],
      ["pointer.button", "left", "down"],
      ["pointer.button", "left", "up"],
    ]);
    await page.getByRole("application", { name: "Pointer" }).tap({ timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.actions.slice(4)), [
      ["pointer.button", "left", "click"],
    ]);
    console.log("Custom trackpad touch controls and the underlying surface are independent.");
  } finally {
    await page.close();
  }
}
