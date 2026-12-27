import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const site = new URL("../../apps/public-site/", import.meta.url);
function renderHome(query = "") {
  const result = spawnSync(
    "php",
    [
      "-d",
      "display_errors=1",
      "-d",
      "error_reporting=-1",
      "-r",
      'parse_str($argv[1], $_GET); require "index.php";',
      "--",
      query,
    ],
    { cwd: site, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^<!doctype html>/u);
  return result.stdout;
}

const expectedScreenshots = [
  "voltura-air-host-custom-screens-dark.png",
  "voltura-air-host-custom-screens.png",
  "voltura-air-host-dark.png",
  "voltura-air-host.png",
  "voltura-air-files-dark.png",
  "voltura-air-files.png",
  "voltura-air-iphone-dark.png",
  "voltura-air-iphone-kodi-dark.png",
  "voltura-air-iphone.png",
  "voltura-air-screen-view.png",
  "voltura-air-split.png",
].sort();

const expectedSiteAssets = [
  ...expectedScreenshots,
  "voltura-air-iphone-kodi-dark-forum.png",
].sort();

const screenshotPattern = /voltura-air-(?:files|host|iphone|screen-view|split)[a-z-]*\.png/gu;

function extractScreenshots(contents) {
  return [...new Set(contents.match(screenshotPattern) ?? [])].sort();
}

test("the public demo has matching timed English and Swedish WebVTT tracks", async () => {
  const rules = await readFile(new URL(".htaccess", site), "utf8");
  assert.match(rules, /^AddType\s+text\/vtt\s+\.vtt\s*$/mu);
  const doc = new JSDOM(renderHome()).window.document;
  const tracks = [...doc.querySelectorAll('video track[kind="captions"]')];
  assert.deepEqual(
    tracks.map((track) => track.srclang),
    ["en", "sv"],
  );
  const cues = await Promise.all(
    tracks.map(async (track) => {
      const body = await readFile(new URL(track.getAttribute("src"), site), "utf8");
      const [header, ...blocks] = body.trim().split(/\r?\n\r?\n/u);
      assert.equal(header, "WEBVTT");
      assert.equal(blocks.length, 20);
      return blocks.map((block) => {
        const [timing, ...caption] = block.split(/\r?\n/u);
        assert.match(timing, /^\d\d:\d\d\.\d{3} --> \d\d:\d\d\.\d{3}$/u);
        assert.ok(caption.join("").trim());
        return timing;
      });
    }),
  );
  assert.deepEqual(cues[0], cues[1]);
});

test("both language pages expose the same links, artwork and video controls", async () => {
  const sitemap = await readFile(new URL("sitemap.xml", site), "utf8");
  const destinations = [];
  for (const lang of ["en", "sv"]) {
    const html = renderHome("lang=" + lang);
    const doc = new JSDOM(html).window.document;
    const canonical = "https://voltura.se/air/" + (lang === "sv" ? "?lang=sv" : "");
    assert.equal(doc.documentElement.lang, lang);
    assert.ok(sitemap.includes("<loc>" + canonical + "</loc>"));
    assert.equal(doc.querySelector('link[rel="canonical"]').href, canonical);
    assert.equal(doc.querySelector('meta[property="og:url"]').content, canonical);
    assert.equal(doc.querySelector(".language").hreflang, lang === "en" ? "sv" : "en");
    assert.match(
      doc.querySelector("h1").textContent,
      lang === "en" ? /Your PC\./u : /Din dator\./u,
    );
    assert.equal(doc.querySelectorAll("#features details").length, 15);
    assert.equal(doc.querySelectorAll("#faq details").length, 9);
    assert.equal(doc.querySelectorAll("#compare tbody tr").length, 21);
    assert.equal(doc.querySelectorAll(".screen-grid figure.screen-card").length, 7);
    assert.equal(doc.querySelectorAll(".screen-grid picture source").length, 4);
    assert.deepEqual(extractScreenshots(html), expectedScreenshots);
    assert.equal(doc.querySelector("video").preload, "none");
    assert.equal(doc.querySelector("video").hasAttribute("autoplay"), false);
    assert.equal(doc.querySelector("track[default]")?.srclang, lang === "sv" ? "sv" : undefined);
    const ld = JSON.parse(doc.querySelector('script[type="application/ld+json"]').textContent);
    assert.equal(ld["@type"], "VideoObject");
    assert.equal(ld.uploadDate, "2026-12-20T09:28:50Z");
    assert.equal(ld.contentUrl, new URL(doc.querySelector("video source").src, canonical).href);
    assert.equal(ld.thumbnailUrl, new URL(doc.querySelector("video").poster, canonical).href);
    for (const anchor of doc.querySelectorAll('a[href^="#"]')) {
      assert.ok(doc.getElementById(anchor.getAttribute("href").slice(1)), anchor.href);
    }
    const urls = [...doc.querySelectorAll("a[href]:not(.language)")].map((a) =>
      a.getAttribute("href"),
    );
    const destinationsSet = new Set(urls);
    assert.ok(destinationsSet.has("https://github.com/voltura/voltura-air/releases/latest"));
    assert.ok(destinationsSet.has("./screens/"));
    destinations.push(urls);
  }
  assert.deepEqual(...destinations);
});

test("unrecognized language input falls back to English without reflecting it", () => {
  const english = renderHome();
  assert.equal(renderHome("lang=../../other"), english);
  assert.equal(renderHome("lang[]=sv"), english);
});

test("public screenshot inventory stays curated and aligned", async () => {
  const [
    captureScript,
    hostProgram,
    hostScreenshot,
    wpfRenderer,
    runbook,
    readme,
    marketingPage,
    uiTokens,
    assetFiles,
  ] = await Promise.all([
    readFile(new URL("../../scripts/capture-site-screenshots.mjs", import.meta.url), "utf8"),
    readFile(new URL("../../apps/windows-host/Program.cs", import.meta.url), "utf8"),
    readFile(new URL("../../apps/windows-host/MainWindow.xaml.cs", import.meta.url), "utf8"),
    readFile(new URL("../../apps/windows-host/WpfPngRenderer.cs", import.meta.url), "utf8"),
    readFile(new URL("../../docs/screenshots.md", import.meta.url), "utf8"),
    readFile(new URL("../../README.md", import.meta.url), "utf8"),
    renderHome(),
    readFile(new URL("../../assets/ui-tokens.json", import.meta.url), "utf8"),
    readdir(new URL("../../apps/public-site/assets/", import.meta.url)),
  ]);

  assert.deepEqual(extractScreenshots(captureScript), expectedSiteAssets);
  assert.deepEqual(extractScreenshots(runbook), expectedSiteAssets);
  assert.deepEqual(extractScreenshots(assetFiles.join("\n")), expectedSiteAssets);

  assert.deepEqual(extractScreenshots(`${readme}\n${marketingPage}`), expectedScreenshots);
  assert.match(captureScript, /\.resize\(\{ width: 350 \}\)[\s\S]*outputs\.iphoneKodiDarkForum/u);
  assert.match(captureScript, /"bin",\s*"cli",\s*"Debug",\s*"net10\.0-windows"/u);
  assert.match(
    captureScript,
    /"--site-screenshot-mode"[\s\S]*"--site-screenshot-output"[\s\S]*"--isolated-test-mode"/u,
  );
  assert.match(
    hostProgram,
    /SetHighDpiMode\(Forms\.HighDpiMode\.PerMonitorV2\)[\s\S]*BeginIsolatedScope\(\)/u,
  );
  assert.match(
    hostProgram,
    /offscreenSiteScreenshot[\s\S]*if \(!offscreenSiteScreenshot\)[\s\S]*startupWindow\.Show\(\)/u,
  );
  assert.match(hostProgram, /RenderSiteScreenshotAsync\(args, siteScreenshotOutput\)/u);
  assert.match(
    hostScreenshot,
    /WpfPngRenderer\.SaveAsync\(WindowScrollViewer, Background, outputPath, size\)/u,
  );
  assert.match(wpfRenderer, /RenderTargetBitmap/u);
  assert.match(wpfRenderer, /VisualBrush\(visual\)/u);
  assert.match(wpfRenderer, /PngBitmapEncoder/u);
  assert.doesNotMatch(
    captureScript,
    /capture-window\.ps1|CopyFromScreen|DwmGetWindowAttribute|MainWindowHandle|SetForegroundWindow/u,
  );
  assert.match(captureScript, /waitForTrackpadVolume\(page\)[\s\S]*iphoneLight/u);
  assert.match(captureScript, /\.trackpad-mode \.volume-control/u);
  assert.match(captureScript, /getByRole\("button", \{ name: "Remote", exact: true \}\)/u);
  assert.match(captureScript, /mode: "kodi", startKodi: false/u);
  assert.match(
    captureScript,
    /getByText\("Switch modes from here\.", \{ exact: true \}\)[\s\S]*state: "visible"[\s\S]*state: "hidden"[\s\S]*page\.screenshot\(\{ path: outputs\.iphoneKodiDark \}\)/u,
  );
  assert.match(captureScript, /filesPreview=1[\s\S]*file-manager-workspace/u);
  assert.match(captureScript, /--screen-view-only/u);
  assert.match(captureScript, /screenPreview=1[\s\S]*screen-view-workspace/u);
  assert.match(captureScript, /voltura-air-screen-view\.png/u);
  assert.match(captureScript, /roundScreenshot\(desktop, 1280, 720, 18\)/u);
  assert.match(captureScript, /\{ input: framedDesktop, left: 160, top: 110 \}/u);
  assert.match(
    captureScript,
    /font-family="Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,&quot;Segoe UI&quot;,sans-serif" fill="\$\{accent\}" font-size="48" font-weight="800" letter-spacing="5\.76"><text x="70" y="76">WINDOWS 11 PC<\/text><text x="70" y="914">VIEW PC SCREEN ON PHONE<\/text><\/g><rect x="70" y="940"/u,
  );
  assert.match(
    captureScript,
    /uiTokensPath = path\.join\(repoRoot, "assets", "ui-tokens\.json"\)[\s\S]*hostDarkPalette = JSON\.parse\(await fs\.readFile\(uiTokensPath, "utf8"\)\)\.color\.dark/u,
  );
  for (const token of [
    "accent",
    "accentStrong",
    "bg",
    "border",
    "muted",
    "surface",
    "surfaceRaised",
    "text",
  ]) {
    assert.equal(typeof JSON.parse(uiTokens).color.dark[token], "string");
  }
  assert.match(
    captureScript,
    /finally \{\s*if \(!screenViewOnly\) await stopRunningHost\(\);\s*\}/u,
  );
  assert.match(
    captureScript,
    /const lightHost = await launchHost[\s\S]*try \{[\s\S]*filePreview = await launchFilePreview[\s\S]*finally \{[\s\S]*stopPreviewProcess[\s\S]*finally \{[\s\S]*stopProcess\(lightHost\.process\)/u,
  );
  assert.match(
    captureScript,
    /\[\s*\["light", outputs\.filesLight\],\s*\["dark", outputs\.filesDark\],?\s*\]/u,
  );
  assert.match(captureScript, /viewport: \{ width: 1180, height: 820 \}[\s\S]*hasTouch: true/u);
  assert.equal(marketingPage.match(/<figure class="screen-card/gu)?.length, 7);
  assert.equal(marketingPage.match(/<picture>/gu)?.length, 4);
  assert.equal(readme.match(/<picture>/gu)?.length, 4);
});

async function interactiveHome(t, { lang = "en", showing } = {}) {
  const dom = new JSDOM(renderHome("lang=" + lang), {
    url: "https://example.test/air/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const video = document.querySelector("video");
  const tracks = [...video.querySelectorAll("track")].map((element) => {
    const track = {
      language: element.srclang,
      mode: showing === element.srclang ? "showing" : "disabled",
    };
    Object.defineProperty(element, "track", { value: track });
    return track;
  });
  Object.defineProperty(video, "textTracks", { value: tracks });
  const dialog = document.querySelector("dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
    queueMicrotask(() => dialog.dispatchEvent(new dom.window.Event("close")));
  };
  dialog.getBoundingClientRect = () => ({ left: 10, top: 10, right: 220, bottom: 400 });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {} });
  dom.window.eval(await readFile(new URL("home/home.js", site), "utf8"));
  video.dispatchEvent(new dom.window.Event("loadedmetadata"));
  return {
    window: dom.window,
    document,
    dialog,
    tracks,
    links: [...document.querySelectorAll(".screen-grid a")],
  };
}

test("the Swedish trailer enables its default track when the player starts with all tracks off", async (t) => {
  const sv = await interactiveHome(t, { lang: "sv" });
  assert.deepEqual(
    sv.tracks.map((track) => track.mode),
    ["disabled", "showing"],
  );
  sv.tracks[1].mode = "disabled";
  sv.document.querySelector("video").dispatchEvent(new sv.window.Event("loadedmetadata"));
  assert.equal(sv.tracks[1].mode, "disabled");
  const en = await interactiveHome(t);
  assert.deepEqual(
    en.tracks.map((track) => track.mode),
    ["disabled", "disabled"],
  );
  const alternate = await interactiveHome(t, { lang: "sv", showing: "en" });
  assert.deepEqual(
    alternate.tracks.map((track) => track.mode),
    ["showing", "disabled"],
  );
});

test("the enlarged screenshot follows a theme change made on another page", async (t) => {
  const { window, dialog, links } = await interactiveHome(t);
  links[0].click();
  const first = links[0].href;
  window.dispatchEvent(
    new window.StorageEvent("storage", { key: "voltura-site-theme", newValue: "light" }),
  );
  assert.notEqual(links[0].href, first);
  assert.equal(dialog.querySelector("img").src, links[0].href);
});

test("clicking inside screenshot padding keeps the viewer open, clicking the backdrop closes it", async (t) => {
  const { window, dialog, links } = await interactiveHome(t);
  links[0].click();
  dialog.dispatchEvent(new window.MouseEvent("click", { clientX: 14, clientY: 100 }));
  assert.equal(dialog.open, true);
  dialog.dispatchEvent(new window.MouseEvent("click", { clientX: 8, clientY: 100 }));
  assert.equal(dialog.open, false);
});

test("a previous close event cannot clear a newly opened screenshot", async (t) => {
  const { dialog, links } = await interactiveHome(t);
  links[0].click();
  dialog.close();
  links[1].click();
  await Promise.resolve();
  assert.equal(dialog.querySelector("img")?.src, links[1].href);
});

test("the screenshot viewer restores focus if the browser leaves focus on the page body", async (t) => {
  const { dialog, links, document } = await interactiveHome(t);
  links[1].click();
  dialog.close();
  await Promise.resolve();
  assert.equal(document.activeElement, links[1]);
});
