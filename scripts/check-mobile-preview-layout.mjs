import assert from "node:assert/strict";

export async function checkLayout(page, origin, engine) {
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
