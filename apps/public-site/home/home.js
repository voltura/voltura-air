// The Air home page and the Voltura AB home page share one explicit theme choice.
const themeKey = "voltura-site-theme";
const root = document.documentElement;
const toggle = document.querySelector(".theme-toggle");
const color = document.querySelector('meta[name="theme-color"]');
const dialog = document.querySelector("dialog");
const picture = dialog.querySelector(".enlarged");
let pictureLink;

function applyTheme(value) {
  const light = value === "light";
  root.dataset.theme = light ? "light" : "dark";
  toggle.setAttribute("aria-checked", String(!light));
  color.content = getComputedStyle(root).getPropertyValue("--bg").trim();
  for (const source of document.querySelectorAll(".screen-grid source")) {
    source.media = light ? "not all" : "all";
    const link = source.closest("a");
    link.href = light ? link.querySelector("img").src : source.srcset;
    if (dialog.open && link === pictureLink && picture.firstElementChild)
      picture.firstElementChild.src = link.href;
  }
}

applyTheme(root.dataset.theme);
toggle.hidden = false;
toggle.addEventListener("click", () => {
  const next = root.dataset.theme === "light" ? "dark" : "light";
  applyTheme(next);
  try {
    localStorage.setItem(themeKey, next);
  } catch {
    // The current page still reflects the selection when storage is disabled.
  }
});
addEventListener("storage", (event) => {
  if (event.key === themeKey) applyTheme(event.newValue);
});
addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  try {
    applyTheme(localStorage.getItem(themeKey));
  } catch {
    // Keep the current selection on return from history.
  }
});

const menu = document.querySelector(".nav-menu");
const summary = menu.querySelector("summary");
document.addEventListener("click", (event) => {
  if (menu.open && (!menu.contains(event.target) || event.target.closest("a"))) menu.open = false;
});
document.addEventListener("focusin", (event) => {
  if (!menu.contains(event.target)) menu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !menu.open) return;
  menu.open = false;
  summary.focus();
});
const language = document.querySelector(".language");
function keepSection() {
  const target = new URL(language.href);
  target.hash = location.hash;
  language.href = target.href;
}
keepSection();
addEventListener("hashchange", keepSection);

// Keep native controls and the MP4 link usable if playback is blocked.
const video = document.querySelector(".player video");
const play = document.querySelector(".play");
// Some players leave even the page's default captions disabled.
const captions = video.querySelector('track[kind="captions"][default]')?.track;
if (captions) {
  // Wait for the player to finish selecting its tracks. Respect subsequent user choices.
  const selectDefault = () => {
    if (!Array.from(video.textTracks).some((track) => track.mode === "showing"))
      captions.mode = "showing";
  };
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) selectDefault();
  else video.addEventListener("loadedmetadata", selectDefault, { once: true });
}
if (video.paused && !video.error) {
  video.controls = false;
  play.hidden = false;
}
function nativeControls() {
  play.hidden = true;
  video.controls = true;
}
play.addEventListener("click", async () => {
  nativeControls();
  video.focus({ preventScroll: true });
  try {
    await video.play();
  } catch {
    // The browser's native controls and MP4 link remain available.
  }
});
video.addEventListener("play", nativeControls);
video.addEventListener("error", nativeControls);

if (typeof dialog.showModal === "function") {
  document.querySelector(".screen-grid").addEventListener("click", (event) => {
    const link = event.target.closest("a");
    if (!link || event.metaKey || event.shiftKey || event.ctrlKey || event.altKey || event.button)
      return;
    event.preventDefault();
    const img = link.querySelector("img").cloneNode();
    img.src = link.href;
    img.loading = "eager";
    dialog.querySelector("strong").textContent = link
      .closest("figure")
      .querySelector("figcaption").textContent;
    pictureLink = link;
    picture.replaceChildren(img);
    dialog.showModal();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    picture.replaceChildren();
    if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
      pictureLink?.focus({ preventScroll: true });
    }
    pictureLink = undefined;
  });
}

// Match the damped background light on the Voltura AB site.
const light = document.querySelector(".page-light");
if (light) {
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
  let frame = 0;
  let lastFrameTime = 0;
  let lastPointerMoveTime = 0;
  let active = false;
  let pointerX = 0;
  let pointerY = 0;
  let lightX = 0;
  let lightY = 0;
  let velocityX = 0;
  let velocityY = 0;

  const paintLight = () => {
    // Move one composited layer without invalidating every descendant of main.
    light.style.transform = `translate3d(${lightX}px, ${lightY}px, 0) translate(-50%, -50%)`;
  };

  const moveLight = () => {
    const now = performance.now();
    const elapsed = Math.min((now - lastFrameTime) / 1000, 0.032);
    lastFrameTime = now;

    // Let the beam coast, then gradually soften the pull back to the idle pointer.
    const returnProgress = Math.min(1, Math.max(0, (now - lastPointerMoveTime - 45) / 110));
    const springStiffness = 430 - 210 * returnProgress;
    const springDamping = 17 + 3 * returnProgress;
    const friction = Math.exp(-springDamping * elapsed);
    velocityX = (velocityX + (pointerX - lightX) * springStiffness * elapsed) * friction;
    velocityY = (velocityY + (pointerY - lightY) * springStiffness * elapsed) * friction;
    lightX += velocityX * elapsed;
    lightY += velocityY * elapsed;

    const distance = Math.hypot(pointerX - lightX, pointerY - lightY);
    const speed = Math.hypot(velocityX, velocityY);
    if (distance < 0.5 && speed < 8) {
      lightX = pointerX;
      lightY = pointerY;
      velocityX = 0;
      velocityY = 0;
      frame = 0;
    } else {
      frame = requestAnimationFrame(moveLight);
    }
    paintLight();
  };

  const clear = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    active = false;
    velocityX = 0;
    velocityY = 0;
    light.hidden = true;
  };
  addEventListener(
    "pointermove",
    (event) => {
      if (!finePointer.matches) return;
      if (event.pointerType !== "mouse") {
        clear();
        return;
      }
      if (active && pointerX === event.clientX && pointerY === event.clientY) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      lastPointerMoveTime = performance.now();
      if (!active) {
        active = true;
        lightX = pointerX;
        lightY = pointerY;
        paintLight();
        light.hidden = false;
        return;
      }

      if (frame) return;
      lastFrameTime = lastPointerMoveTime;
      frame = requestAnimationFrame(moveLight);
    },
    { passive: true },
  );
  document.documentElement.addEventListener("pointerleave", clear);
  addEventListener("pointercancel", clear);
  addEventListener("blur", clear);
  finePointer.addEventListener("change", clear);
}
