"use strict";

const FLOATING_PREFS_FILE = "floating-prefs.json";
const FLOATING_DENSITY_DIMENSIONS = Object.freeze({
  expanded: Object.freeze({ width: 360, minHeight: 188, maxHeight: null, radius: 24 }),
  compact: Object.freeze({ width: 320, minHeight: 120, maxHeight: null, radius: 18 })
});
const FLOATING_WINDOW_WIDTH = FLOATING_DENSITY_DIMENSIONS.expanded.width;
const FLOATING_WINDOW_MIN_HEIGHT = FLOATING_DENSITY_DIMENSIONS.expanded.minHeight;
const FLOATING_WINDOW_FALLBACK_MAX_HEIGHT = 460;
const FLOATING_WINDOW_MAX_HEIGHT_RATIO = 0.7;
const FLOATING_BOUNDS_CAPTURE_INTERVAL = 2500;
const FLOATING_EDGE_MARGIN = 16;
const FLOATING_INITIAL_LAYOUT_TIMEOUT_MS = 650;
const FLOATING_LAYOUT_SCRIPT_TIMEOUT_MS = 1800;
const FLOATING_SHOW_FALLBACK_MS = 900;
const VALID_DENSITIES = new Set(["expanded", "compact"]);
const VALID_CORNERS = new Set(["top-left", "top-right", "bottom-left", "bottom-right"]);

const FLOATING_MEASURE_SCRIPT = `(() => {
  const shell = document.querySelector(".floating-shell");
  if (!shell) {
    return null;
  }

  const visibleChildren = (element) =>
    Array.from(element.children).filter((child) => window.getComputedStyle(child).display !== "none");
  const boxMetrics = (element) => {
    const style = window.getComputedStyle(element);
    const gap = Number.parseFloat(style.rowGap || style.gap) || 0;
    const padding =
      (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
    const border =
      (Number.parseFloat(style.borderTopWidth) || 0) +
      (Number.parseFloat(style.borderBottomWidth) || 0);
    return { gap, padding, border };
  };
  const naturalStackHeight = (element) => {
    const children = visibleChildren(element);
    const { gap, padding, border } = boxMetrics(element);
    const childHeight = children.reduce(
      (total, child) => total + child.getBoundingClientRect().height,
      0
    );
    return border + padding + childHeight + gap * Math.max(0, children.length - 1);
  };

  const shellChildren = visibleChildren(shell);
  const { gap, padding, border } = boxMetrics(shell);
  const contentHeight = shellChildren.reduce((total, child) => {
    const isFlexibleStack =
      child.classList.contains("floating-list") || child.classList.contains("floating-empty");
    return total + (isFlexibleStack ? naturalStackHeight(child) : child.getBoundingClientRect().height);
  }, 0);
  const screenInfo = window.screen || {};

  return {
    contentHeight: Math.ceil(border + padding + contentHeight + gap * Math.max(0, shellChildren.length - 1)),
    availableHeight: Number(screenInfo.availHeight),
    availableTop: Number(screenInfo.availTop),
    density: shell.dataset.density || undefined
  };
})()`;

const FLOATING_SYNC_SCRIPT = `(async () => {
  for (let attempt = 0; attempt < 12 && typeof window.__quotaSyncProviders !== "function"; attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 25));
  }
  if (typeof window.__quotaSyncProviders === "function") {
    await window.__quotaSyncProviders();
  }
  await Promise.race([
    new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))),
    new Promise((resolve) => window.setTimeout(resolve, 60))
  ]);
  return ${FLOATING_MEASURE_SCRIPT};
})()`;

function withTimeout(promise, timeoutMs, fallbackValue) {
  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => {
      timer = null;
      resolve(fallbackValue);
    }, timeoutMs);
    if (timer && typeof timer.unref === "function") {
      timer.unref();
    }
  });
  return Promise.race([
    Promise.resolve(promise).catch(() => fallbackValue),
    timeoutPromise
  ]).finally(() => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });
}

function finiteNumberOrNull(value) {
  if (value === undefined || value === null || typeof value === "boolean") {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeDensity(value, fallback) {
  const text = String(value || "").trim().toLowerCase();
  if (text === "collapsed") {
    return "compact";
  }
  if (VALID_DENSITIES.has(text)) {
    return text;
  }
  return fallback || "expanded";
}

function normalizeCorner(value, fallback) {
  const text = String(value || "").trim().toLowerCase();
  if (VALID_CORNERS.has(text)) {
    return text;
  }
  return fallback || "";
}

function clampOpacity(value) {
  const num = finiteNumberOrNull(value);
  if (num === null) {
    return 0.94;
  }
  return Math.round(Math.min(1, Math.max(0.45, num)) * 100) / 100;
}

function createDefaultFloatingPrefs() {
  return {
    x: null,
    y: null,
    displayId: null,
    density: "expanded",
    opacity: 0.94,
    alwaysOnTop: true,
    sortAlertsFirst: true,
    onlyAlerts: false
  };
}

function normalizeFloatingPrefs(raw) {
  const defaults = createDefaultFloatingPrefs();
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};

  return {
    x: finiteNumberOrNull(source.x),
    y: finiteNumberOrNull(source.y),
    displayId: source.displayId === undefined || source.displayId === null ? null : source.displayId,
    density: normalizeDensity(source.density, defaults.density),
    opacity: clampOpacity(source.opacity),
    alwaysOnTop: source.alwaysOnTop !== false,
    sortAlertsFirst: source.sortAlertsFirst !== false,
    onlyAlerts: Boolean(source.onlyAlerts)
  };
}

function getWorkArea(display) {
  const area = (display && (display.workArea || display.bounds)) || null;
  if (
    !area ||
    !Number.isFinite(Number(area.x)) ||
    !Number.isFinite(Number(area.y)) ||
    !Number.isFinite(Number(area.width)) ||
    !Number.isFinite(Number(area.height)) ||
    Number(area.width) <= 0 ||
    Number(area.height) <= 0
  ) {
    return null;
  }
  return {
    x: Math.round(Number(area.x)),
    y: Math.round(Number(area.y)),
    width: Math.round(Number(area.width)),
    height: Math.round(Number(area.height))
  };
}

function intersectionLength(aStart, aLen, bStart, bLen) {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aStart + aLen, bStart + bLen);
  return Math.max(0, end - start);
}

function computeDockPosition(workArea, edge, width, height) {
  const margin = FLOATING_EDGE_MARGIN;
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - width - margin);
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - height - margin);
  const minX = workArea.x + margin;
  const minY = workArea.y + margin;

  switch (edge) {
    case "top-left":
      return { x: Math.min(minX, maxX), y: Math.min(minY, maxY) };
    case "bottom-left":
      return { x: Math.min(minX, maxX), y: maxY };
    case "bottom-right":
      return { x: maxX, y: maxY };
    case "top-right":
    default:
      return { x: maxX, y: Math.min(minY, maxY) };
  }
}

function createFloatingWindowController(utoolsApi, options) {
  const settings = options || {};
  const localStorage = settings.localStorage || null;
  const ipcRenderer = settings.ipcRenderer || null;
  let floatingWindow = null;
  let floatingLayoutTask = null;
  let boundsCaptureTimer = null;
  let showFallbackTimer = null;
  let postShowMeasureTimer = null;
  let surfaceRefreshTimer = null;
  let surfaceRestoreTimer = null;
  let surfaceRevealTimer = null;
  let alwaysOnTopVersion = 0;
  let stagingOffScreen = false;
  let stagedTargetPos = null;
  let cachedPrefs = normalizeFloatingPrefs(
    localStorage ? localStorage.readJson(FLOATING_PREFS_FILE, createDefaultFloatingPrefs()) : null
  );

  function loadPrefs() {
    if (localStorage) {
      cachedPrefs = normalizeFloatingPrefs(
        localStorage.readJson(FLOATING_PREFS_FILE, createDefaultFloatingPrefs())
      );
    }
    return { ...cachedPrefs };
  }

  function persistPrefs(next) {
    cachedPrefs = normalizeFloatingPrefs(next);
    if (localStorage) {
      localStorage.writeJson(FLOATING_PREFS_FILE, cachedPrefs);
    }
    return { ...cachedPrefs };
  }

  function getDisplays() {
    const displays = [];
    if (utoolsApi && typeof utoolsApi.getAllDisplays === "function") {
      try {
        const list = utoolsApi.getAllDisplays();
        if (Array.isArray(list)) {
          displays.push(...list.filter(Boolean));
        }
      } catch {
        // Fallback below.
      }
    }
    if (!displays.length && utoolsApi && typeof utoolsApi.getPrimaryDisplay === "function") {
      try {
        const primary = utoolsApi.getPrimaryDisplay();
        if (primary) {
          displays.push(primary);
        }
      } catch {
        // Ignore.
      }
    }
    return displays;
  }

  function getPrimaryDisplay() {
    if (utoolsApi && typeof utoolsApi.getPrimaryDisplay === "function") {
      try {
        const primary = utoolsApi.getPrimaryDisplay();
        if (primary) {
          return primary;
        }
      } catch {
        // Fallback.
      }
    }
    return getDisplays()[0] || null;
  }

  function resolveDisplayForRect(rect) {
    if (rect && utoolsApi && typeof utoolsApi.getDisplayMatching === "function") {
      try {
        const matched = utoolsApi.getDisplayMatching(rect);
        if (matched && getWorkArea(matched)) {
          return matched;
        }
      } catch {
        // Fallback.
      }
    }
    if (rect && utoolsApi && typeof utoolsApi.getDisplayNearestPoint === "function") {
      try {
        const nearest = utoolsApi.getDisplayNearestPoint({ x: rect.x, y: rect.y });
        if (nearest && getWorkArea(nearest)) {
          return nearest;
        }
      } catch {
        // Fallback.
      }
    }
    return getPrimaryDisplay();
  }

  function resolveInitialPosition(prefs, width, height) {
    const displays = getDisplays();
    const primary = getPrimaryDisplay();

    if (prefs.x !== null && prefs.y !== null) {
      if (!displays.length) {
        return { x: Math.round(prefs.x), y: Math.round(prefs.y), displayId: prefs.displayId };
      }

      const matching = displays.find((display) => {
        const area = getWorkArea(display);
        if (!area) {
          return false;
        }
        return (
          intersectionLength(prefs.x, width, area.x, area.width) >= 60 &&
          intersectionLength(prefs.y, height, area.y, area.height) >= 40
        );
      });

      if (matching) {
        const area = getWorkArea(matching);
        return {
          x: Math.round(Math.min(Math.max(prefs.x, area.x), Math.max(area.x, area.x + area.width - width))),
          y: Math.round(Math.min(Math.max(prefs.y, area.y), Math.max(area.y, area.y + area.height - height))),
          displayId: matching.id ?? null
        };
      }
    }

    const primaryArea = getWorkArea(primary);
    if (primaryArea) {
      return {
        ...computeDockPosition(primaryArea, "top-right", width, height),
        displayId: primary.id ?? null
      };
    }

    return null;
  }

  function createRoundedWindowShape(width, height, radiusValue) {
    const w = Math.max(1, Math.round(Number(width) || FLOATING_WINDOW_WIDTH));
    const h = Math.max(1, Math.round(Number(height) || FLOATING_WINDOW_MIN_HEIGHT));
    const rawRadius = Number.isFinite(Number(radiusValue))
      ? Math.round(Number(radiusValue))
      : FLOATING_DENSITY_DIMENSIONS.expanded.radius;
    const radius = Math.max(0, Math.min(rawRadius, Math.floor(w / 2), Math.floor(h / 2)));
    if (radius <= 0) {
      return [{ x: 0, y: 0, width: w, height: h }];
    }

    const shape = [
      {
        x: 0,
        y: radius,
        width: w,
        height: Math.max(0, h - radius * 2)
      }
    ];

    for (let y = 0; y < radius; y += 1) {
      const distanceFromCenter = radius - y - 0.5;
      const inset = Math.ceil(radius - Math.sqrt(radius * radius - distanceFromCenter * distanceFromCenter));
      const rowWidth = Math.max(0, w - inset * 2);
      shape.push({ x: inset, y, width: rowWidth, height: 1 });
      shape.push({ x: inset, y: h - y - 1, width: rowWidth, height: 1 });
    }

    return shape;
  }

  function applyFloatingWindowShape(targetWindow, width, height, radius) {
    if (!targetWindow || typeof targetWindow.setShape !== "function") {
      return false;
    }

    try {
      targetWindow.setShape(createRoundedWindowShape(width, height, radius));
      return true;
    } catch (error) {
      console.warn("[quota-dock] 系统窗口圆角不可用，已使用 CSS 圆角降级", error);
      return false;
    }
  }

  function applyFloatingWindowSurface(targetWindow, width, height, radius) {
    if (!targetWindow) {
      return;
    }

    try {
      if (typeof targetWindow.setBackgroundColor === "function") {
        targetWindow.setBackgroundColor("#00000000");
      }
      if (typeof targetWindow.setHasShadow === "function") {
        targetWindow.setHasShadow(false);
      }
      if (
        Number.isFinite(Number(width)) &&
        Number(width) > 0 &&
        Number.isFinite(Number(height)) &&
        Number(height) > 0
      ) {
        applyFloatingWindowShape(targetWindow, width, height, radius);
      }
    } catch (error) {
      console.warn("[quota-dock] 浮窗透明圆角设置失败，已使用 CSS 圆角降级", error);
    }
  }

  function cancelSurfaceRefreshTimers() {
    if (surfaceRefreshTimer) {
      clearTimeout(surfaceRefreshTimer);
      surfaceRefreshTimer = null;
    }
    if (surfaceRestoreTimer) {
      clearTimeout(surfaceRestoreTimer);
      surfaceRestoreTimer = null;
    }
    if (surfaceRevealTimer) {
      clearTimeout(surfaceRevealTimer);
      surfaceRevealTimer = null;
    }
  }

  function resetStagingState() {
    stagingOffScreen = false;
    stagedTargetPos = null;
  }

  function computeOffScreenPosition(displays) {
    if (!Array.isArray(displays) || !displays.length) {
      return null;
    }
    const rects = displays
      .map((display) => {
        const raw = (display && (display.bounds || display.workArea)) || null;
        if (
          !raw ||
          !Number.isFinite(Number(raw.x)) ||
          !Number.isFinite(Number(raw.y)) ||
          !Number.isFinite(Number(raw.width)) ||
          !Number.isFinite(Number(raw.height)) ||
          Number(raw.width) <= 0 ||
          Number(raw.height) <= 0
        ) {
          return null;
        }
        return {
          x: Math.round(Number(raw.x)),
          y: Math.round(Number(raw.y)),
          width: Math.round(Number(raw.width)),
          height: Math.round(Number(raw.height))
        };
      })
      .filter(Boolean);
    if (!rects.length) {
      return null;
    }
    const maxRight = Math.max(...rects.map((rect) => rect.x + rect.width));
    const primary = getPrimaryDisplay();
    const primaryArea = getWorkArea(primary);
    return {
      x: maxRight + 2400,
      y: primaryArea ? primaryArea.y : rects[0].y
    };
  }

  function clearLifecycleTimers() {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    if (postShowMeasureTimer) {
      clearTimeout(postShowMeasureTimer);
      postShowMeasureTimer = null;
    }
    cancelSurfaceRefreshTimers();
  }

  function stopBoundsCaptureMonitor() {
    if (boundsCaptureTimer) {
      clearInterval(boundsCaptureTimer);
      boundsCaptureTimer = null;
    }
  }

  function safeGetBounds(targetWindow) {
    if (!targetWindow || typeof targetWindow.getBounds !== "function") {
      return null;
    }
    try {
      const bounds = targetWindow.getBounds();
      if (
        !bounds ||
        !Number.isFinite(Number(bounds.x)) ||
        !Number.isFinite(Number(bounds.y)) ||
        !Number.isFinite(Number(bounds.width)) ||
        !Number.isFinite(Number(bounds.height)) ||
        Number(bounds.width) <= 0 ||
        Number(bounds.height) <= 0
      ) {
        return null;
      }
      return {
        x: Math.round(Number(bounds.x)),
        y: Math.round(Number(bounds.y)),
        width: Math.round(Number(bounds.width)),
        height: Math.round(Number(bounds.height))
      };
    } catch {
      return null;
    }
  }

  function applyWindowBounds(targetWindow, bounds) {
    if (!targetWindow || !bounds) {
      return false;
    }
    const x = Math.round(Number(bounds.x));
    const y = Math.round(Number(bounds.y));
    const width = Math.max(100, Math.round(Number(bounds.width)));
    const height = Math.max(40, Math.round(Number(bounds.height)));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
      return false;
    }

    if (typeof targetWindow.setBounds === "function") {
      try {
        targetWindow.setBounds({ x, y, width, height });
        return true;
      } catch {
        // Fallback to setPosition + setSize below.
      }
    }

    let applied = false;
    try {
      if (typeof targetWindow.setSize === "function") {
        targetWindow.setSize(width, height);
        applied = true;
      }
      if (typeof targetWindow.setPosition === "function") {
        targetWindow.setPosition(x, y);
        applied = true;
      }
    } catch {
      return applied;
    }
    return applied;
  }

  function applyAlwaysOnTop(targetWindow, flag) {
    if (!targetWindow || typeof targetWindow.setAlwaysOnTop !== "function") {
      return;
    }
    const pinned = Boolean(flag);
    const isMac = typeof process !== "undefined" && process.platform === "darwin";
    try {
      if (isMac) {
        if (pinned) {
          targetWindow.setAlwaysOnTop(true, "floating");
        } else {
          targetWindow.setAlwaysOnTop(false);
        }
      } else {
        targetWindow.setAlwaysOnTop(pinned);
      }
    } catch {
      try {
        targetWindow.setAlwaysOnTop(pinned);
      } catch {
        // Ignore platform-specific level errors.
      }
    }
  }

  function ensureWindowOnScreen(targetWindow) {
    const bounds = safeGetBounds(targetWindow);
    const displays = getDisplays();
    if (!bounds || !displays.length) {
      return;
    }
    const visibleOnAnyDisplay = displays.some((display) => {
      const area = getWorkArea(display);
      if (!area) {
        return false;
      }
      return (
        intersectionLength(bounds.x, bounds.width, area.x, area.width) >= 48 &&
        intersectionLength(bounds.y, bounds.height, area.y, area.height) >= 32
      );
    });
    if (visibleOnAnyDisplay) {
      return;
    }
    const primary = getPrimaryDisplay();
    const area = getWorkArea(primary);
    if (!area) {
      return;
    }
    const safePos = computeDockPosition(area, "top-right", bounds.width, bounds.height);
    applyWindowBounds(targetWindow, {
      x: safePos.x,
      y: safePos.y,
      width: bounds.width,
      height: bounds.height
    });
  }

  function revealWindow(targetWindow, prefs, shouldFocus) {
    if (!targetWindow || floatingWindow !== targetWindow || !isOpen()) {
      return false;
    }
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    try {
      if (typeof targetWindow.isMinimized === "function" && targetWindow.isMinimized()) {
        targetWindow.restore?.();
      }
    } catch {
      // Ignore.
    }
    ensureWindowOnScreen(targetWindow);
    const dims =
      FLOATING_DENSITY_DIMENSIONS[normalizeDensity(prefs && prefs.density, "expanded")];
    const preBounds = safeGetBounds(targetWindow);
    const preWidth = preBounds ? preBounds.width : dims.width;
    const preHeight = preBounds ? preBounds.height : dims.minHeight;
    applyFloatingWindowSurface(targetWindow, preWidth, preHeight, dims.radius);

    try {
      targetWindow.show?.();
    } catch (error) {
      console.warn("[quota-dock] 显示浮窗失败", error);
    }
    try {
      targetWindow.moveTop?.();
    } catch {
      // Ignore.
    }
    if (shouldFocus) {
      try {
        targetWindow.focus?.();
      } catch {
        // Ignore.
      }
    }
    applyAlwaysOnTop(targetWindow, prefs ? prefs.alwaysOnTop : true);
    return true;
  }

  function completeOffScreenReveal(targetWindow, shouldFocus) {
    if (!targetWindow || floatingWindow !== targetWindow || !isOpen()) {
      return false;
    }
    cancelSurfaceRefreshTimers();
    const latestPrefs = loadPrefs();
    const density = normalizeDensity(latestPrefs.density, "expanded");
    const dims = FLOATING_DENSITY_DIMENSIONS[density];
    const currentBounds = safeGetBounds(targetWindow);
    const width = currentBounds ? currentBounds.width : dims.width;
    const height = currentBounds ? currentBounds.height : dims.minHeight;
    const targetPos = stagedTargetPos
      ? { ...stagedTargetPos }
      : resolveInitialPosition(latestPrefs, width, height);
    resetStagingState();

    if (targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)) {
      let nextX = Math.round(targetPos.x);
      let nextY = Math.round(targetPos.y);
      const display = resolveDisplayForRect({ x: nextX, y: nextY, width, height });
      const area = getWorkArea(display);
      if (area) {
        nextX = Math.min(Math.max(nextX, area.x), Math.max(area.x, area.x + area.width - width));
        nextY = Math.min(Math.max(nextY, area.y), Math.max(area.y, area.y + area.height - height));
      }
      applyWindowBounds(targetWindow, { x: nextX, y: nextY, width, height });
    }

    applyFloatingWindowShape(targetWindow, width, height, dims.radius);
    ensureWindowOnScreen(targetWindow);
    try {
      targetWindow.show?.();
    } catch (error) {
      console.warn("[quota-dock] 显示浮窗失败", error);
    }
    try {
      targetWindow.moveTop?.();
    } catch {
      // Ignore.
    }
    if (shouldFocus) {
      try {
        targetWindow.focus?.();
      } catch {
        // Ignore.
      }
    }
    startBoundsCaptureMonitor();
    captureCurrentBoundsToPrefs();
    return true;
  }

  function sendToChild(targetWindow, channel, ...args) {
    if (!targetWindow || !targetWindow.webContents) {
      return false;
    }
    try {
      if (typeof targetWindow.webContents.send === "function") {
        targetWindow.webContents.send(channel, ...args);
        return true;
      }
    } catch {
      // Fallback below.
    }
    try {
      if (
        ipcRenderer &&
        typeof ipcRenderer.sendTo === "function" &&
        Number.isFinite(Number(targetWindow.webContents.id))
      ) {
        ipcRenderer.sendTo(Number(targetWindow.webContents.id), channel, ...args);
        return true;
      }
    } catch {
      // Ignore send errors.
    }
    return false;
  }

  function isOpen() {
    if (!floatingWindow) {
      return false;
    }

    try {
      const alive = typeof floatingWindow.isDestroyed !== "function" || !floatingWindow.isDestroyed();
      if (!alive) {
        clearLifecycleTimers();
        stopBoundsCaptureMonitor();
        resetStagingState();
        floatingWindow = null;
        floatingLayoutTask = null;
      }
      return alive;
    } catch {
      clearLifecycleTimers();
      stopBoundsCaptureMonitor();
      resetStagingState();
      floatingWindow = null;
      floatingLayoutTask = null;
      return false;
    }
  }

  function captureCurrentBoundsToPrefs() {
    if (!isOpen() || stagingOffScreen) {
      return null;
    }
    try {
      if (typeof floatingWindow.isVisible === "function" && !floatingWindow.isVisible()) {
        return null;
      }
    } catch {
      // Continue best-effort capture.
    }
    const bounds = safeGetBounds(floatingWindow);
    if (!bounds) {
      return null;
    }
    try {
      const display = resolveDisplayForRect(bounds);
      const nextDisplayId = display && display.id !== undefined ? display.id : cachedPrefs.displayId;
      const moved = bounds.x !== cachedPrefs.x || bounds.y !== cachedPrefs.y || nextDisplayId !== cachedPrefs.displayId;
      if (moved) {
        persistPrefs({
          ...cachedPrefs,
          x: bounds.x,
          y: bounds.y,
          displayId: nextDisplayId
        });
      }
      return bounds;
    } catch {
      return null;
    }
  }

  function startBoundsCaptureMonitor() {
    stopBoundsCaptureMonitor();
    boundsCaptureTimer = setInterval(() => {
      if (!isOpen()) {
        stopBoundsCaptureMonitor();
        return;
      }
      captureCurrentBoundsToPrefs();
    }, FLOATING_BOUNDS_CAPTURE_INTERVAL);
    if (boundsCaptureTimer && typeof boundsCaptureTimer.unref === "function") {
      boundsCaptureTimer.unref();
    }
  }

  function pushPrefsToChild(prefs) {
    if (!isOpen()) {
      return false;
    }
    if (sendToChild(floatingWindow, "floating:prefs-updated", prefs)) {
      return true;
    }
    try {
      if (
        floatingWindow.webContents &&
        typeof floatingWindow.webContents.executeJavaScript === "function"
      ) {
        const serialized = JSON.stringify(prefs);
        void floatingWindow.webContents
          .executeJavaScript(
            `(() => { if (typeof window.__quotaApplyFloatingPrefs === "function") { window.__quotaApplyFloatingPrefs(${serialized}); } })()`
          )
          .catch(() => null);
        return true;
      }
    } catch {
      // Ignore fallback errors.
    }
    return false;
  }

  function resize(layout) {
    if (!isOpen() || !layout) {
      return false;
    }

    const prefs = loadPrefs();
    const density = normalizeDensity(layout.density || prefs.density, prefs.density);
    const dims = FLOATING_DENSITY_DIMENSIONS[density];
    const targetWidth = dims.width;

    const rawHeight = finiteNumberOrNull(layout.contentHeight);
    if (rawHeight === null || rawHeight <= 0) {
      return false;
    }

    try {
      const canSetBounds =
        typeof floatingWindow.setBounds === "function" ||
        (typeof floatingWindow.setPosition === "function" && typeof floatingWindow.setSize === "function");
      const currentBounds = canSetBounds ? safeGetBounds(floatingWindow) : null;
      const stagedRect =
        stagingOffScreen && stagedTargetPos
          ? { x: stagedTargetPos.x, y: stagedTargetPos.y, width: targetWidth, height: dims.minHeight }
          : null;
      const display = stagingOffScreen
        ? (stagedRect ? resolveDisplayForRect(stagedRect) : getPrimaryDisplay())
        : resolveDisplayForRect(currentBounds);
      const workArea = getWorkArea(display);

      const availableHeight = workArea ? workArea.height : finiteNumberOrNull(layout.availableHeight);
      const availableTop = workArea ? workArea.y : finiteNumberOrNull(layout.availableTop);
      const availableLeft = workArea ? workArea.x : null;
      const availableWidth = workArea ? workArea.width : null;

      const computedMaxHeight =
        dims.maxHeight !== null
          ? dims.maxHeight
          : availableHeight && availableHeight > 0
            ? Math.max(dims.minHeight, Math.floor(availableHeight * FLOATING_WINDOW_MAX_HEIGHT_RATIO))
            : FLOATING_WINDOW_FALLBACK_MAX_HEIGHT;
      const targetHeight = Math.min(computedMaxHeight, Math.max(dims.minHeight, Math.ceil(rawHeight)));

      let changed = false;
      if (stagingOffScreen) {
        if (currentBounds) {
          changed = targetWidth !== currentBounds.width || targetHeight !== currentBounds.height;
          if (changed) {
            applyWindowBounds(floatingWindow, {
              x: currentBounds.x,
              y: currentBounds.y,
              width: targetWidth,
              height: targetHeight
            });
            applyFloatingWindowShape(floatingWindow, targetWidth, targetHeight, dims.radius);
          }
        } else if (typeof floatingWindow.setSize === "function") {
          const actualSize = typeof floatingWindow.getSize === "function" ? floatingWindow.getSize() : null;
          changed =
            !Array.isArray(actualSize) ||
            actualSize[0] !== targetWidth ||
            actualSize[1] !== targetHeight;
          if (changed) {
            floatingWindow.setSize(targetWidth, targetHeight);
            applyFloatingWindowShape(floatingWindow, targetWidth, targetHeight, dims.radius);
          }
        } else {
          return false;
        }

        if (stagedTargetPos && workArea) {
          stagedTargetPos = {
            ...stagedTargetPos,
            x: Math.round(
              Math.min(
                Math.max(stagedTargetPos.x, workArea.x),
                Math.max(workArea.x, workArea.x + workArea.width - targetWidth)
              )
            ),
            y: Math.round(
              Math.min(
                Math.max(stagedTargetPos.y, workArea.y),
                Math.max(workArea.y, workArea.y + workArea.height - targetHeight)
              )
            )
          };
        }
        return true;
      }

      if (currentBounds) {
        const nextBounds = {
          x: currentBounds.x,
          y: currentBounds.y,
          width: targetWidth,
          height: targetHeight
        };

        const workAreaBottom =
          availableTop !== null && availableHeight !== null ? availableTop + availableHeight : null;
        const workAreaRight =
          availableLeft !== null && availableWidth !== null ? availableLeft + availableWidth : null;

        // Keep right edge anchored when close to the right screen edge.
        const currentRight = currentBounds.x + currentBounds.width;
        const shouldAnchorRight = workAreaRight !== null && workAreaRight - currentRight <= 32;
        if (shouldAnchorRight && targetWidth !== currentBounds.width) {
          nextBounds.x = currentRight - targetWidth;
        }

        // Bottom-anchor growth when near bottom edge so expansion grows upward.
        const currentBottom = currentBounds.y + currentBounds.height;
        const shouldAnchorBottom = workAreaBottom !== null && workAreaBottom - currentBottom <= 32;
        if (shouldAnchorBottom && targetHeight !== currentBounds.height) {
          nextBounds.y = currentBottom - targetHeight;
        }

        if (availableLeft !== null && workAreaRight !== null) {
          nextBounds.x = Math.min(
            Math.max(nextBounds.x, availableLeft),
            Math.max(availableLeft, workAreaRight - targetWidth)
          );
        }
        if (availableTop !== null && workAreaBottom !== null) {
          nextBounds.y = Math.min(
            Math.max(nextBounds.y, availableTop),
            Math.max(availableTop, workAreaBottom - targetHeight)
          );
        }

        nextBounds.x = Math.round(nextBounds.x);
        nextBounds.y = Math.round(nextBounds.y);

        changed =
          nextBounds.x !== currentBounds.x ||
          nextBounds.y !== currentBounds.y ||
          nextBounds.width !== currentBounds.width ||
          nextBounds.height !== currentBounds.height;
        if (changed) {
          applyWindowBounds(floatingWindow, nextBounds);
          applyFloatingWindowShape(floatingWindow, nextBounds.width, nextBounds.height, dims.radius);
          const isVisible =
            typeof floatingWindow.isVisible !== "function" || floatingWindow.isVisible();
          if (isVisible) {
            persistPrefs({
              ...prefs,
              x: nextBounds.x,
              y: nextBounds.y,
              displayId: display && display.id !== undefined ? display.id : prefs.displayId
            });
          }
        }
      } else if (typeof floatingWindow.setSize === "function") {
        const actualSize = typeof floatingWindow.getSize === "function" ? floatingWindow.getSize() : null;
        changed =
          !Array.isArray(actualSize) ||
          actualSize[0] !== targetWidth ||
          actualSize[1] !== targetHeight;
        if (changed) {
          floatingWindow.setSize(targetWidth, targetHeight);
          applyFloatingWindowShape(floatingWindow, targetWidth, targetHeight, dims.radius);
        }
      } else {
        return false;
      }

      return true;
    } catch (error) {
      console.warn("[quota-dock] 同步浮窗尺寸失败", error);
      return false;
    }
  }

  async function updateLayout(script, timeoutMs) {
    if (floatingLayoutTask) {
      await withTimeout(floatingLayoutTask, FLOATING_LAYOUT_SCRIPT_TIMEOUT_MS, null);
    }

    const effectiveTimeout =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
        ? Number(timeoutMs)
        : FLOATING_LAYOUT_SCRIPT_TIMEOUT_MS;

    const task = (async () => {
      if (
        !isOpen() ||
        !floatingWindow.webContents ||
        typeof floatingWindow.webContents.executeJavaScript !== "function"
      ) {
        return null;
      }

      try {
        const layout = await withTimeout(
          floatingWindow.webContents.executeJavaScript(script),
          effectiveTimeout,
          null
        );
        if (layout) {
          resize(layout);
        }
        return layout;
      } catch (error) {
        console.warn("[quota-dock] 读取浮窗布局失败", error);
        return null;
      }
    })();

    floatingLayoutTask = task;
    try {
      return await task;
    } finally {
      if (floatingLayoutTask === task) {
        floatingLayoutTask = null;
      }
    }
  }

  function handleChildLayout(metrics) {
    if (!isOpen()) {
      return false;
    }
    captureCurrentBoundsToPrefs();
    return resize(metrics);
  }

  function handleChildClosed() {
    captureCurrentBoundsToPrefs();
    clearLifecycleTimers();
    stopBoundsCaptureMonitor();
    resetStagingState();
    floatingLayoutTask = null;
    floatingWindow = null;
  }

  function getPrefs() {
    return loadPrefs();
  }

  function setAlwaysOnTop(flag) {
    alwaysOnTopVersion += 1;
    const nextPinned = Boolean(flag);
    const updated = persistPrefs({ ...loadPrefs(), alwaysOnTop: nextPinned });
    if (isOpen()) {
      if (stagingOffScreen) {
        applyAlwaysOnTop(floatingWindow, nextPinned);
        completeOffScreenReveal(floatingWindow, true);
      } else {
        cancelSurfaceRefreshTimers();
        applyAlwaysOnTop(floatingWindow, nextPinned);
      }
    } else {
      cancelSurfaceRefreshTimers();
    }
    pushPrefsToChild(updated);
    return updated;
  }

  function dockToEdge(edge) {
    const normalizedCorner = normalizeCorner(edge, "");
    const prefs = loadPrefs();
    if (!normalizedCorner) {
      return prefs;
    }

    const dims = FLOATING_DENSITY_DIMENSIONS[normalizeDensity(prefs.density, "expanded")];
    const currentBounds = isOpen() ? safeGetBounds(floatingWindow) : null;
    const width = currentBounds ? currentBounds.width : dims.width;
    const height = currentBounds ? currentBounds.height : dims.minHeight;
    const display = isOpen() && stagingOffScreen
      ? resolveDisplayForRect(
          stagedTargetPos ? { x: stagedTargetPos.x, y: stagedTargetPos.y, width, height } : null
        )
      : resolveDisplayForRect(currentBounds);
    const area = getWorkArea(display);

    let nextX = prefs.x;
    let nextY = prefs.y;
    if (area) {
      const pos = computeDockPosition(area, normalizedCorner, width, height);
      nextX = pos.x;
      nextY = pos.y;
      if (isOpen() && stagingOffScreen) {
        stagedTargetPos = {
          x: pos.x,
          y: pos.y,
          displayId: display && display.id !== undefined ? display.id : prefs.displayId
        };
      } else if (isOpen()) {
        applyWindowBounds(floatingWindow, { x: pos.x, y: pos.y, width, height });
        applyFloatingWindowShape(floatingWindow, width, height, dims.radius);
      }
    }

    const updated = persistPrefs({
      ...prefs,
      x: nextX,
      y: nextY,
      displayId: display && display.id !== undefined ? display.id : prefs.displayId
    });
    pushPrefsToChild(updated);
    return updated;
  }

  function updatePrefs(patch) {
    const current = loadPrefs();
    const source = patch && typeof patch === "object" ? patch : {};
    const next = persistPrefs({ ...current, ...source });

    if (isOpen()) {
      if (Object.prototype.hasOwnProperty.call(source, "alwaysOnTop")) {
        alwaysOnTopVersion += 1;
        if (stagingOffScreen) {
          applyAlwaysOnTop(floatingWindow, next.alwaysOnTop);
          completeOffScreenReveal(floatingWindow, true);
        } else {
          cancelSurfaceRefreshTimers();
          applyAlwaysOnTop(floatingWindow, next.alwaysOnTop);
        }
      }
      if (Object.prototype.hasOwnProperty.call(source, "density")) {
        const dims = FLOATING_DENSITY_DIMENSIONS[next.density];
        const currentBounds = safeGetBounds(floatingWindow);
        if (
          next.density !== current.density ||
          !currentBounds ||
          currentBounds.width !== dims.width
        ) {
          resize({ contentHeight: dims.minHeight, density: next.density });
          const updatedBounds = safeGetBounds(floatingWindow);
          applyFloatingWindowShape(
            floatingWindow,
            updatedBounds ? updatedBounds.width : dims.width,
            updatedBounds ? updatedBounds.height : dims.minHeight,
            dims.radius
          );
        }
      }
      pushPrefsToChild(next);
    }

    return next;
  }

  async function sync() {
    if (!isOpen()) {
      return;
    }
    if (sendToChild(floatingWindow, "floating:sync-providers")) {
      return;
    }
    await updateLayout(FLOATING_SYNC_SCRIPT);
  }

  async function open(openOptions) {
    if (!utoolsApi || typeof utoolsApi.createBrowserWindow !== "function") {
      throw new Error("当前 uTools 环境不支持创建浮窗");
    }

    const req = openOptions && typeof openOptions === "object" ? openOptions : {};
    let prefs = loadPrefs();
    if (req.density) {
      const requestedDensity = String(req.density).trim().toLowerCase();
      if (VALID_DENSITIES.has(requestedDensity) || requestedDensity === "collapsed") {
        prefs = persistPrefs({ ...prefs, density: normalizeDensity(requestedDensity, prefs.density) });
      }
    }

    if (isOpen()) {
      if (stagingOffScreen) {
        completeOffScreenReveal(floatingWindow, true);
      } else {
        revealWindow(floatingWindow, prefs, true);
        startBoundsCaptureMonitor();
      }
      pushPrefsToChild(prefs);
      void sync();
      return true;
    }

    const dims = FLOATING_DENSITY_DIMENSIONS[prefs.density];
    const initialPos = resolveInitialPosition(prefs, dims.width, dims.minHeight);
    const isWin32 = typeof process !== "undefined" && process.platform === "win32";
    const offScreenPos = isWin32 && initialPos ? computeOffScreenPosition(getDisplays()) : null;
    const useOffScreenStaging = Boolean(offScreenPos);

    clearLifecycleTimers();
    stopBoundsCaptureMonitor();
    resetStagingState();
    floatingWindow = null;
    floatingLayoutTask = null;
    stagingOffScreen = useOffScreenStaging;
    stagedTargetPos = useOffScreenStaging ? { ...initialPos } : null;

    let createdWindow = null;
    let readyCallbackQueued = false;
    let revealed = false;

    const spawnPos = useOffScreenStaging ? offScreenPos : initialPos;

    // Do NOT pass native `opacity` alongside `transparent: true`: on Windows Electron,
    // SetLayeredWindowAttributes(LWA_ALPHA) conflicts with DWM per-pixel alpha and can
    // render the window completely invisible. Setting `thickFrame: false` avoids Win32 DWM
    // outer rectangular resize borders/corners on frameless transparent windows. On Windows,
    // newly created windows stage off-screen until the DWM alwaysOnTop flush completes so
    // users never see an initial opaque white square flash before rounded transparency activates.
    const windowOptions = {
      width: dims.width,
      height: dims.minHeight,
      ...(spawnPos && Number.isFinite(spawnPos.x) && Number.isFinite(spawnPos.y)
        ? { x: Math.round(spawnPos.x), y: Math.round(spawnPos.y) }
        : {}),
      title: "AI 额度浮窗",
      frame: false,
      thickFrame: false,
      resizable: false,
      closable: true,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: prefs.alwaysOnTop,
      autoHideMenuBar: true,
      show: false,
      transparent: true,
      hasShadow: false,
      roundedCorners: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: settings.preloadPath
      }
    };

    const schedulePostShowSurfaceRefresh = (targetWindow) => {
      cancelSurfaceRefreshTimers();
      if (!isWin32) {
        return;
      }
      const expectedVersion = alwaysOnTopVersion;
      surfaceRefreshTimer = setTimeout(() => {
        surfaceRefreshTimer = null;
        if (floatingWindow !== targetWindow || !isOpen()) {
          return;
        }
        if (alwaysOnTopVersion !== expectedVersion) {
          if (stagingOffScreen) {
            completeOffScreenReveal(targetWindow, true);
          }
          return;
        }
        const latestPinned = loadPrefs().alwaysOnTop;
        applyAlwaysOnTop(targetWindow, !latestPinned);
        surfaceRestoreTimer = setTimeout(() => {
          surfaceRestoreTimer = null;
          if (floatingWindow !== targetWindow || !isOpen()) {
            return;
          }
          if (alwaysOnTopVersion !== expectedVersion) {
            if (stagingOffScreen) {
              completeOffScreenReveal(targetWindow, true);
            }
            return;
          }
          applyAlwaysOnTop(targetWindow, loadPrefs().alwaysOnTop);
          if (stagingOffScreen) {
            surfaceRevealTimer = setTimeout(() => {
              surfaceRevealTimer = null;
              completeOffScreenReveal(targetWindow, true);
            }, 20);
            if (surfaceRevealTimer && typeof surfaceRevealTimer.unref === "function") {
              surfaceRevealTimer.unref();
            }
          }
        }, 60);
        if (surfaceRestoreTimer && typeof surfaceRestoreTimer.unref === "function") {
          surfaceRestoreTimer.unref();
        }
      }, 60);
      if (surfaceRefreshTimer && typeof surfaceRefreshTimer.unref === "function") {
        surfaceRefreshTimer.unref();
      }
    };

    const revealStagedOffScreen = (targetWindow) => {
      if (!targetWindow || floatingWindow !== targetWindow || !isOpen()) {
        return false;
      }
      if (showFallbackTimer) {
        clearTimeout(showFallbackTimer);
        showFallbackTimer = null;
      }
      const latestPrefs = loadPrefs();
      const activeDims =
        FLOATING_DENSITY_DIMENSIONS[normalizeDensity(latestPrefs.density, "expanded")];
      const currentBounds = safeGetBounds(targetWindow);
      const width = currentBounds ? currentBounds.width : activeDims.width;
      const height = currentBounds ? currentBounds.height : activeDims.minHeight;
      applyFloatingWindowSurface(targetWindow, width, height, activeDims.radius);

      try {
        if (typeof targetWindow.showInactive === "function") {
          targetWindow.showInactive();
        } else {
          targetWindow.show?.();
        }
      } catch (error) {
        console.warn("[quota-dock] 预热显示浮窗失败", error);
      }
      applyAlwaysOnTop(targetWindow, latestPrefs.alwaysOnTop);
      schedulePostShowSurfaceRefresh(targetWindow);
      return true;
    };

    const schedulePostShowMeasure = (targetWindow) => {
      if (postShowMeasureTimer) {
        clearTimeout(postShowMeasureTimer);
      }
      postShowMeasureTimer = setTimeout(() => {
        postShowMeasureTimer = null;
        if (floatingWindow === targetWindow && isOpen()) {
          void updateLayout(FLOATING_MEASURE_SCRIPT);
        }
      }, 180);
      if (postShowMeasureTimer && typeof postShowMeasureTimer.unref === "function") {
        postShowMeasureTimer.unref();
      }
    };

    const handleWindowReady = async () => {
      if (!createdWindow || floatingWindow !== createdWindow || !isOpen()) {
        return;
      }
      let layout = null;
      try {
        applyFloatingWindowSurface(createdWindow, dims.width, dims.minHeight, dims.radius);
        pushPrefsToChild(prefs);
        layout = await updateLayout(FLOATING_SYNC_SCRIPT, FLOATING_INITIAL_LAYOUT_TIMEOUT_MS);
      } catch (error) {
        console.warn("[quota-dock] 浮窗初始化布局失败，直接显示浮窗", error);
      } finally {
        if (floatingWindow === createdWindow && isOpen()) {
          revealed = true;
          if (useOffScreenStaging) {
            revealStagedOffScreen(createdWindow);
          } else {
            startBoundsCaptureMonitor();
            revealWindow(createdWindow, prefs, true);
            schedulePostShowSurfaceRefresh(createdWindow);
            captureCurrentBoundsToPrefs();
          }
          if (!layout) {
            schedulePostShowMeasure(createdWindow);
          }
        }
      }
    };

    createdWindow = utoolsApi.createBrowserWindow("floating.html", windowOptions, () => {
      if (!createdWindow) {
        readyCallbackQueued = true;
        return;
      }
      void handleWindowReady();
    });

    if (!createdWindow) {
      resetStagingState();
      throw new Error("创建桌面浮窗失败，uTools 未返回窗口实例");
    }

    floatingWindow = createdWindow;

    if (readyCallbackQueued) {
      readyCallbackQueued = false;
      void handleWindowReady();
    } else {
      showFallbackTimer = setTimeout(() => {
        showFallbackTimer = null;
        if (!revealed && floatingWindow === createdWindow && isOpen()) {
          revealed = true;
          if (useOffScreenStaging) {
            applyFloatingWindowSurface(createdWindow, dims.width, dims.minHeight, dims.radius);
            pushPrefsToChild(prefs);
            revealStagedOffScreen(createdWindow);
            void updateLayout(FLOATING_SYNC_SCRIPT);
          } else {
            applyFloatingWindowSurface(createdWindow, dims.width, dims.minHeight, dims.radius);
            pushPrefsToChild(prefs);
            startBoundsCaptureMonitor();
            revealWindow(createdWindow, prefs, true);
            schedulePostShowSurfaceRefresh(createdWindow);
            captureCurrentBoundsToPrefs();
            void updateLayout(FLOATING_SYNC_SCRIPT);
          }
        }
      }, FLOATING_SHOW_FALLBACK_MS);
      if (showFallbackTimer && typeof showFallbackTimer.unref === "function") {
        showFallbackTimer.unref();
      }
    }

    return true;
  }

  async function close() {
    captureCurrentBoundsToPrefs();
    clearLifecycleTimers();
    stopBoundsCaptureMonitor();
    resetStagingState();

    if (!isOpen()) {
      floatingWindow = null;
      floatingLayoutTask = null;
      return true;
    }

    const targetWindow = floatingWindow;
    floatingWindow = null;
    floatingLayoutTask = null;

    if (typeof targetWindow.close === "function") {
      await Promise.resolve(targetWindow.close());
    } else if (typeof targetWindow.destroy === "function") {
      await Promise.resolve(targetWindow.destroy());
    }
    return true;
  }

  return {
    isOpen,
    open,
    close,
    sync,
    resize,
    getPrefs,
    updatePrefs,
    setAlwaysOnTop,
    dockToEdge,
    handleChildLayout,
    handleChildClosed
  };
}

module.exports = {
  FLOATING_PREFS_FILE,
  FLOATING_DENSITY_DIMENSIONS,
  FLOATING_WINDOW_WIDTH,
  FLOATING_WINDOW_MIN_HEIGHT,
  FLOATING_MEASURE_SCRIPT,
  FLOATING_SYNC_SCRIPT,
  createDefaultFloatingPrefs,
  normalizeFloatingPrefs,
  createFloatingWindowController
};
