document.addEventListener("change", (event) => {
  const select = event.target.closest?.(".screen-preview-device");
  if (!select) return;
  updatePreviewSize(select.closest(".screen-preview"), true);
});

for (const query of document.querySelectorAll("[data-catalog-query]")) {
  const input = query.querySelector("input");
  const clear = query.querySelector(".catalog-query-clear");
  if (!input || !clear) continue;
  const update = () => {
    clear.hidden = input.value.length === 0;
  };
  update();
  input.addEventListener("input", update);
  window.addEventListener("pageshow", update);
  clear.addEventListener("click", () => {
    input.value = "";
    update();
    input.focus();
  });
}

for (const sort of document.querySelectorAll("[data-catalog-sort]")) {
  const select = sort.querySelector("select");
  const trigger = sort.querySelector(".catalog-sort-trigger");
  const options = sort.querySelector(".catalog-sort-options");
  if (!select || !trigger || !options) continue;
  const items = [...options.querySelectorAll("[role=option]")];
  for (const item of items) item.tabIndex = -1;
  sort.classList.add("is-enhanced");

  const syncSelection = () => {
    const current = items.find((item) => item.dataset.sortValue === select.value);
    if (current) {
      trigger.querySelector("span").textContent = current.textContent;
      trigger.setAttribute("aria-label", `Sort screens: ${current.textContent}`);
    }
    for (const item of items) item.setAttribute("aria-selected", String(item === current));
    return current;
  };
  syncSelection();
  window.addEventListener("pageshow", syncSelection);

  const close = (restoreFocus = false) => {
    trigger.setAttribute("aria-expanded", "false");
    options.hidden = true;
    if (restoreFocus) trigger.focus();
  };

  const open = (fallback) => {
    options.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    (syncSelection() ?? fallback ?? items[0])?.focus();
  };

  const choose = (option) => {
    select.value = option.dataset.sortValue;
    syncSelection();
    close(true);
  };

  trigger.addEventListener("click", () => {
    if (options.hidden) open();
    else close(true);
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      open(event.key === "ArrowUp" ? items.at(-1) : items[0]);
    } else if (event.key === "Escape" && !options.hidden) {
      event.preventDefault();
      close(true);
    }
  });
  options.addEventListener("click", (event) => {
    const option = event.target.closest?.("[role=option]");
    if (option) choose(option);
  });
  options.addEventListener("keydown", (event) => {
    const option = event.target.closest?.("[role=option]");
    if (!option) return;
    const index = items.indexOf(option);
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      items[index + 1]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[index - 1]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? items[0] : items.at(-1))?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(option);
    }
  });
  sort.addEventListener("focusout", (event) => {
    if (!sort.contains(event.relatedTarget)) close();
  });
  document.addEventListener("click", (event) => {
    if (!sort.contains(event.target)) close();
  });
}

document.addEventListener("click", (event) => {
  const ratingOpen = event.target.closest?.("[data-rating-dialog-open]");
  if (ratingOpen) {
    document.querySelector(".catalog-rating-dialog")?.showModal();
    return;
  }
  const deleteOpen = event.target.closest?.("[data-delete-dialog-open]");
  if (deleteOpen) {
    const deleteDialog =
      deleteOpen.closest("article")?.querySelector(".catalog-delete-dialog") ??
      document.querySelector(".catalog-delete-dialog");
    deleteDialog?.showModal();
    return;
  }
  const deleteClose = event.target.closest?.("[data-delete-dialog-close]");
  if (deleteClose) {
    deleteClose.closest("dialog")?.close();
    return;
  }
  const removeRejectedOpen = event.target.closest?.("[data-remove-rejected-dialog-open]");
  if (removeRejectedOpen) {
    document.querySelector(".catalog-remove-rejected-dialog")?.showModal();
    return;
  }
  const removeRejectedClose = event.target.closest?.("[data-remove-rejected-dialog-close]");
  if (removeRejectedClose) {
    removeRejectedClose.closest("dialog")?.close();
    return;
  }
  const rotate = event.target.closest?.(".screen-preview-rotate");
  if (!rotate) return;
  const preview = rotate.closest(".screen-preview");
  if (!preview) return;
  preview.dataset.orientation =
    preview.dataset.orientation === "portrait" ? "landscape" : "portrait";
  updatePreviewSize(preview, true);
});

document.addEventListener("pointerover", (event) =>
  updateRatingHero(event.target.closest?.("[data-rating-value]")?.dataset.ratingValue),
);
document.addEventListener("focusin", (event) =>
  updateRatingHero(event.target.closest?.('.star-picker input[type="radio"]')?.value),
);

const starPicker = document.querySelector(".star-picker");
starPicker?.addEventListener("pointerleave", () => {
  const focused = starPicker.querySelector('input[type="radio"]:focus');
  if (focused) updateRatingHero(focused.value);
  else restoreRatingHero();
});
starPicker?.addEventListener("focusout", (event) => {
  if (!starPicker.contains(event.relatedTarget)) restoreRatingHero();
});

function updateRatingHero(value) {
  if (!value) return;
  const hero = document.querySelector(".catalog-rating-hero");
  if (hero) hero.querySelector("strong").textContent = value;
}

function restoreRatingHero() {
  const hero = document.querySelector(".catalog-rating-hero");
  if (hero) hero.querySelector("strong").textContent = hero.dataset.currentRating || "?";
}

document.addEventListener("click", (event) => {
  const dialog = event.target.closest?.(
    ".catalog-rating-dialog, .catalog-delete-dialog, .catalog-remove-rejected-dialog",
  );
  if (!dialog || event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  ) {
    dialog.close();
  }
});

function updatePreviewSize(preview, resetScroll = false) {
  const selected = preview?.querySelector(".screen-preview-device")?.selectedOptions[0];
  if (!selected) return;
  const realDevice = preview.classList.contains("real-device-preview");
  if (!realDevice) preview.dataset.device = selected.value;
  const landscape = preview.dataset.orientation === "landscape";
  const portraitWidth = Number(selected.dataset.width);
  const portraitHeight = Number(selected.dataset.height);
  const width = landscape ? portraitHeight : portraitWidth;
  const height = landscape ? portraitWidth : portraitHeight;
  const caption = preview.querySelector(".screen-preview-size");
  const dimensions = `${width} × ${height}`;
  if (caption && caption.textContent !== dimensions) caption.textContent = dimensions;
  if (resetScroll) preview.querySelector(".screen-preview-viewport")?.scrollTo({ top: 0, left: 0 });
  if (realDevice) sizeRealDevicePreview(preview, width, height);
}

function sizeRealDevicePreview(preview, width, height) {
  const stage = preview.querySelector(".screen-preview-stage");
  const frame = preview.querySelector(".screen-preview-frame");
  const iframe = frame?.querySelector("iframe");
  if (!stage || !frame || !iframe) return;
  const availableWidth = Math.max(1, stage.clientWidth - 28);
  const availableHeight = Math.max(1, stage.clientHeight - 28);
  const scale = Math.min(1, availableWidth / width, availableHeight / height);
  frame.style.width = `${Math.round(width * scale)}px`;
  frame.style.height = `${Math.round(height * scale)}px`;
  iframe.style.width = `${width}px`;
  iframe.style.height = `${height}px`;
  iframe.style.transform = `scale(${scale})`;
}

for (const preview of document.querySelectorAll(".real-device-preview")) {
  updatePreviewSize(preview);
}
const previewStages = document.querySelectorAll(".real-device-preview .screen-preview-stage");
if (previewStages.length > 0) {
  const previewObserver = new ResizeObserver((entries) => {
    for (const { target } of entries) updatePreviewSize(target.closest(".real-device-preview"));
  });
  for (const stage of previewStages) previewObserver.observe(stage);
}

const toast = document.querySelector(".catalog-toast");
if (toast) {
  const url = new URL(window.location.href);
  url.searchParams.delete("submitted");
  url.searchParams.delete("rated");
  url.searchParams.delete("ratingRemoved");
  url.searchParams.delete("deleted");
  url.searchParams.delete("reported");
  url.searchParams.delete("rejectedRemoved");
  url.searchParams.delete("officialImported");
  history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  setTimeout(() => {
    toast.classList.add("dismissed");
    setTimeout(() => toast.remove(), 180);
  }, 2400);
}

for (const form of document.querySelectorAll("form[data-loading-label]")) {
  const status = form.querySelector("[data-submit-status]");
  const disabledDuringSubmit = new Set();
  form.addEventListener("submit", (event) => {
    if (event.defaultPrevented) return;
    if (status) {
      status.textContent = form.dataset.loadingLabel;
      status.hidden = false;
    }
    for (const button of form.querySelectorAll(
      "button[type='submit']:enabled, input[type='submit']:enabled",
    )) {
      button.disabled = true;
      disabledDuringSubmit.add(button);
    }
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || disabledDuringSubmit.size === 0) return;
    for (const button of disabledDuringSubmit) button.disabled = false;
    disabledDuringSubmit.clear();
    if (status) {
      status.textContent = "";
      status.hidden = true;
    }
  });
}
