import assert from "node:assert/strict";
import test from "node:test";
import { createUtoolsMock, projectedMeter, projectedProvider, require } from "./helpers.mjs";

const { createLocalStorage } = require("../../public/libs/local-storage.js");
const {
  FLOATING_DENSITY_DIMENSIONS,
  createFloatingWindowController
} = require("../../public/libs/floating-window-controller.js");
const {
  DYNAMIC_FEATURE_PREFIX,
  createUtoolsFeaturesSync,
  sanitizeCmdName
} = require("../../public/libs/utools-features-sync.js");

function createWindowMock(initialBounds, extra = {}) {
  let bounds = { ...initialBounds };
  let destroyed = false;
  let visible = false;
  let minimized = Boolean(extra.minimized);
  let alwaysOnTop = true;
  let showCount = 0;
  let showInactiveCount = 0;
  let focusCount = 0;
  let moveTopCount = 0;
  let restoreCount = 0;
  const shapes = [];
  const alwaysOnTopCalls = [];
  const sent = [];
  const win = {
    webContents: {
      id: extra.webContentsId ?? 42,
      ...(extra.omitWebContentsSend
        ? {}
        : {
            send(channel, ...args) {
              sent.push({ channel, args });
            }
          }),
      executeJavaScript:
        extra.executeJavaScript ||
        (async () => ({ contentHeight: bounds.height, availableHeight: 1000, availableTop: 0 }))
    },
    getBounds: () => ({ ...bounds }),
    ...(extra.omitSetBounds
      ? {}
      : {
          setBounds(next) {
            bounds = { ...next };
          }
        }),
    setPosition(x, y) {
      bounds = { ...bounds, x, y };
    },
    setSize(width, height) {
      bounds = { ...bounds, width, height };
    },
    getSize: () => [bounds.width, bounds.height],
    setShape(rects) {
      shapes.push(rects);
    },
    setAlwaysOnTop(flag, level) {
      if (extra.strictOneArgAlwaysOnTop && level !== undefined) {
        throw new TypeError("setAlwaysOnTop only accepts one argument");
      }
      alwaysOnTopCalls.push({ flag, level });
      alwaysOnTop = Boolean(flag);
    },
    isAlwaysOnTop: () => alwaysOnTop,
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    isMinimized: () => minimized,
    restore() {
      minimized = false;
      restoreCount += 1;
    },
    show() {
      visible = true;
      showCount += 1;
    },
    showInactive() {
      visible = true;
      showInactiveCount += 1;
    },
    focus() {
      focusCount += 1;
    },
    moveTop() {
      moveTopCount += 1;
    },
    close() {
      visible = false;
      destroyed = true;
    },
    destroy() {
      visible = false;
      destroyed = true;
    },
    _sent: sent,
    _shapes: shapes,
    _alwaysOnTopCalls: alwaysOnTopCalls,
    _stats: () => ({
      showCount,
      showInactiveCount,
      focusCount,
      moveTopCount,
      restoreCount,
      visible,
      minimized
    })
  };
  return win;
}

test("floating controller fixes closable typo, applies thickFrame/setShape rounding, migrates legacy collapsed/dockEdge/hoverFullOpacity prefs, and anchors bottom/right resize", async () => {
  const localStorage = createLocalStorage();
  let createdOpts = null;
  let createdWin = null;
  const primaryDisplay = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };

  const utools = createUtoolsMock(undefined, undefined, {
    getAllDisplays: () => [primaryDisplay],
    getPrimaryDisplay: () => primaryDisplay,
    getDisplayMatching: () => primaryDisplay,
    createBrowserWindow(_url, opts, cb) {
      createdOpts = opts;
      createdWin = createWindowMock({
        x: opts.x ?? 100,
        y: opts.y ?? 100,
        width: opts.width,
        height: opts.height
      });
      if (typeof cb === "function") {
        // Intentionally fire synchronously before createBrowserWindow returns!
        void cb();
      }
      return createdWin;
    }
  });

  // Pre-seed legacy collapsed / hoverFullOpacity / dockEdge + unplugged monitor coords
  localStorage.writeJson("floating-prefs.json", {
    x: 3200,
    y: 400,
    displayId: 2,
    density: "collapsed",
    opacity: 0.85,
    hoverFullOpacity: false,
    alwaysOnTop: true,
    dockEdge: "bottom-left"
  });

  const controller = createFloatingWindowController(utools, {
    preloadPath: "/preload.js",
    localStorage
  });

  // Legacy "collapsed" migrates cleanly to "compact"; removed fields are dropped
  const initialPrefs = controller.getPrefs();
  assert.equal(initialPrefs.density, "compact");
  assert.equal(Object.hasOwn(initialPrefs, "hoverFullOpacity"), false);
  assert.equal(Object.hasOwn(initialPrefs, "dockEdge"), false);

  await controller.open();
  await new Promise((resolve) => setTimeout(resolve, 220));

  assert.equal(createdOpts.closable, true);
  assert.equal(createdOpts.thickFrame, false);
  assert.equal(createdOpts.roundedCorners, false);
  assert.equal(createdOpts.hasShadow, false);
  assert.equal(createdOpts.transparent, true);
  assert.equal(Object.hasOwn(createdOpts, "closeable"), false);
  assert.equal(Object.hasOwn(createdOpts, "opacity"), false);
  assert.equal(controller.getPrefs().opacity, 0.85);
  // Even when createBrowserWindow fires its ready callback synchronously, window MUST be shown and rounded.
  assert.equal(createdWin._stats().showCount, 1);
  assert.equal(createdWin._stats().visible, true);
  assert.ok(createdWin._shapes.length >= 1, "expected setShape rounded region to be applied on open");
  if (process.platform !== "darwin") {
    assert.ok(createdWin._alwaysOnTopCalls.every((call) => call.level === undefined));
  }
  const expectedTargetX = 1920 - FLOATING_DENSITY_DIMENSIONS.compact.width - 16;
  if (process.platform === "win32") {
    // Spawns off-screen while DWM flush runs, shows inactive off-screen, then reveals on-screen.
    assert.ok(createdOpts.x >= 1920 + 2400, "expected off-screen initial x on win32");
    assert.equal(createdWin._stats().showInactiveCount, 1);
    const flags = createdWin._alwaysOnTopCalls.map((call) => call.flag);
    const flipIndex = flags.indexOf(false);
    assert.ok(flipIndex > 0, "expected Windows DWM alwaysOnTop false flush transition");
    assert.equal(flags[flags.length - 1], true);
    assert.equal(createdWin.isAlwaysOnTop(), true);
    assert.equal(controller.getPrefs().alwaysOnTop, true);
  } else {
    assert.equal(createdOpts.x, expectedTargetX);
    assert.equal(createdOpts.y, 16);
  }
  // Final bounds & persisted prefs always reflect on-screen top-right, never off-screen staging coords.
  assert.equal(createdWin.getBounds().x, expectedTargetX);
  assert.equal(createdWin.getBounds().y, 16);
  assert.equal(controller.getPrefs().x, expectedTargetX);
  assert.equal(controller.getPrefs().y, 16);

  // One-shot move to bottom-right; ignores legacy "none"
  const ignoredNone = controller.dockToEdge("none");
  assert.equal(Object.hasOwn(ignoredNone, "dockEdge"), false);
  const movedBottomRight = controller.dockToEdge("bottom-right");
  assert.equal(Object.hasOwn(movedBottomRight, "dockEdge"), false);
  const bottomBefore = createdWin.getBounds().y + createdWin.getBounds().height;
  const rightBefore = createdWin.getBounds().x + createdWin.getBounds().width;

  // Toggle back to expanded and verify width/height + proximity-based bottom/right edge anchoring + re-shaped
  const shapesBeforeResize = createdWin._shapes.length;
  controller.updatePrefs({ density: "expanded" });
  controller.handleChildLayout({ contentHeight: 280, density: "expanded" });
  const afterExpanded = createdWin.getBounds();
  assert.equal(afterExpanded.width, FLOATING_DENSITY_DIMENSIONS.expanded.width);
  assert.equal(afterExpanded.height, 280);
  assert.equal(afterExpanded.y + afterExpanded.height, bottomBefore);
  assert.equal(afterExpanded.x + afterExpanded.width, rightBefore);
  assert.ok(createdWin._shapes.length > shapesBeforeResize);

  // Pin toggle
  controller.setAlwaysOnTop(false);
  assert.equal(createdWin.isAlwaysOnTop(), false);
  assert.equal(controller.getPrefs().alwaysOnTop, false);

  await controller.close();
  assert.equal(controller.isOpen(), false);
});

test("floating controller reveals window even when layout executeJavaScript hangs or callback never fires, and supports uTools v7 APIs", async () => {
  const localStorage = createLocalStorage();
  const primaryDisplay = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const ipcSent = [];
  let createdWin = null;

  // Case 1: executeJavaScript hangs forever (simulating throttled rAF on hidden window) + v7 window APIs
  const utoolsV7 = createUtoolsMock(undefined, undefined, {
    getAllDisplays: () => [primaryDisplay],
    getPrimaryDisplay: () => primaryDisplay,
    getDisplayMatching: () => primaryDisplay,
    createBrowserWindow(_url, opts, cb) {
      createdWin = createWindowMock(
        { x: opts.x ?? 100, y: opts.y ?? 100, width: opts.width, height: opts.height },
        {
          omitSetBounds: true,
          omitWebContentsSend: true,
          strictOneArgAlwaysOnTop: true,
          webContentsId: 99,
          executeJavaScript: () => new Promise(() => {})
        }
      );
      setTimeout(() => cb?.(), 10);
      return createdWin;
    }
  });

  const controller = createFloatingWindowController(utoolsV7, {
    preloadPath: "/preload.js",
    localStorage,
    ipcRenderer: {
      sendTo(id, channel, ...args) {
        ipcSent.push({ id, channel, args });
      }
    }
  });

  await controller.open();
  await new Promise((resolve) => setTimeout(resolve, 920));
  assert.equal(createdWin._stats().showCount, 1);
  assert.equal(createdWin._stats().visible, true);
  assert.ok(createdWin.getBounds().x < 1920, "expected window moved onto primary display");
  assert.equal(createdWin.isAlwaysOnTop(), true);
  assert.ok(ipcSent.some((msg) => msg.id === 99 && msg.channel === "floating:prefs-updated"));

  // Docking falls back to setPosition + setSize when setBounds is absent (uTools v7)
  controller.dockToEdge("bottom-left");
  assert.equal(createdWin.getBounds().x, 16);

  // Re-opening while open reveals immediately without deadlocking on hung executeJavaScript
  await controller.open();
  assert.equal(createdWin._stats().showCount, 2);
  assert.equal(createdWin._stats().focusCount, 2);

  await controller.close();

  // Case 1b: manual setAlwaysOnTop(false) immediately after open cancels pending Windows DWM flush
  let cancelledWin = null;
  const utoolsCancel = createUtoolsMock(undefined, undefined, {
    getAllDisplays: () => [primaryDisplay],
    getPrimaryDisplay: () => primaryDisplay,
    createBrowserWindow(_url, opts, cb) {
      cancelledWin = createWindowMock({
        x: opts.x ?? 100,
        y: opts.y ?? 100,
        width: opts.width,
        height: opts.height
      });
      if (typeof cb === "function") {
        void cb();
      }
      return cancelledWin;
    }
  });
  const cancelStorage = createLocalStorage();
  const cancelController = createFloatingWindowController(utoolsCancel, {
    preloadPath: "/preload.js",
    localStorage: cancelStorage
  });
  await cancelController.open();
  cancelController.setAlwaysOnTop(false);
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(cancelledWin.isAlwaysOnTop(), false);
  assert.equal(cancelController.getPrefs().alwaysOnTop, false);
  assert.ok(cancelledWin.getBounds().x < 1920, "manual setAlwaysOnTop must also complete reveal on-screen");
  await cancelController.close();

  // Case 2: createBrowserWindow callback never fires -> fallback timer still shows window
  let silentWin = null;
  const utoolsSilentCb = createUtoolsMock(undefined, undefined, {
    getAllDisplays: () => [primaryDisplay],
    getPrimaryDisplay: () => primaryDisplay,
    createBrowserWindow(_url, opts) {
      silentWin = createWindowMock({
        x: opts.x ?? 100,
        y: opts.y ?? 100,
        width: opts.width,
        height: opts.height
      });
      return silentWin;
    }
  });
  const fallbackController = createFloatingWindowController(utoolsSilentCb, {
    preloadPath: "/preload.js",
    localStorage
  });
  await fallbackController.open();
  await new Promise((resolve) => setTimeout(resolve, 1150));
  assert.equal(silentWin._stats().showCount, 1);
  assert.equal(silentWin._stats().visible, true);
  assert.ok(silentWin.getBounds().x < 1920, "fallback reveal must move window on-screen");
  await fallbackController.close();
});

test("utools-features-sync handles sync onMainPush, alerted-first sorting, onSelect routing, and dynamic feature sync", async () => {
  const utools = createUtoolsMock();
  let floatingOpened = false;
  let capturedIntent = null;

  const featuresSync = createUtoolsFeaturesSync({
    utools,
    floatingController: {
      async open() {
        floatingOpened = true;
      }
    },
    setFocusIntent(intent) {
      capturedIntent = intent;
    },
    now: () => Date.parse("2026-12-16T12:00:00Z")
  });

  const providers = [
    projectedProvider({
      id: "normal-p",
      name: "OpenRouter",
      alertState: "none",
      lastCheckedAt: "2026-12-16T11:55:00Z",
      snapshot: { primaryMeterId: "balance", meters: [projectedMeter({ remaining: 42, unit: "USD" })] }
    }),
    projectedProvider({
      id: "alert-p",
      name: "DeepSeek: Prod/Main",
      alertState: "critical",
      lastCheckedAt: "2026-12-16T11:58:00Z",
      snapshot: { primaryMeterId: "balance", meters: [projectedMeter({ remaining: 1.2, limit: null, remainingPercent: null, unit: "CNY" })] }
    })
  ];

  featuresSync.updateCache(providers, { dynamicFeaturesEnabled: true });

  // Dynamic feature sync sanitizes illegal characters (: and /)
  assert.equal(sanitizeCmdName("DeepSeek: Prod/Main"), "DeepSeek Prod Main");
  const syncRes = featuresSync.syncDynamicFeatures(providers, { dynamicFeaturesEnabled: true });
  assert.equal(syncRes.synced, 2);
  assert.ok(utools.dynamicFeatures.has(`${DYNAMIC_FEATURE_PREFIX}alert-p`));
  assert.equal(utools.dynamicFeatures.get(`${DYNAMIC_FEATURE_PREFIX}alert-p`).mainPush, true);

  // Turning off dynamic features cleans up all provider:* features
  const offRes = featuresSync.syncDynamicFeatures(providers, { dynamicFeaturesEnabled: false });
  assert.equal(offRes.removed, 2);
  assert.equal(utools.dynamicFeatures.size, 0);

  // Synchronous onMainPush puts alerted provider FIRST
  const results = featuresSync.handleMainPush({ code: "quota-quick-peek", type: "text", payload: "余额" });
  assert.equal(results.length, 3); // 2 providers + floating action
  assert.match(results[0].text, /DeepSeek/);
  assert.match(results[0].text, /1\.2 CNY/);
  assert.match(results[1].text, /OpenRouter/);

  // Selecting floating action returns false (no main window flash) and opens floating window
  const openFloatingReturn = featuresSync.handleMainPushSelect({ option: { text: results[2].text } });
  assert.equal(openFloatingReturn, false);
  assert.equal(floatingOpened, true);

  // Selecting provider item sets focus intent and returns true (enters main panel)
  const selectProviderReturn = featuresSync.handleMainPushSelect({ option: { text: results[0].text } });
  assert.equal(selectProviderReturn, true);
  assert.equal(capturedIntent.providerId, "alert-p");
  assert.equal(capturedIntent.triggerRefresh, true);

  // Background schedule is v8-gated
  assert.equal(featuresSync.isBackgroundScheduleSupported(), true);
  await featuresSync.syncBackgroundSchedule({ backgroundScheduleEnabled: true, backgroundScheduleCron: "*/15 * * * *" });
  assert.equal(utools.schedules.size, 1);
  await featuresSync.syncBackgroundSchedule({ backgroundScheduleEnabled: false });
  assert.equal(utools.schedules.size, 0);
});
