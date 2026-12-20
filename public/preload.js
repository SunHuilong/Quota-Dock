"use strict";

(function initQuotaPreload() {
  const root = typeof window !== "undefined" ? window : globalThis;
  const MAIN_PLUGIN_NAME = "Quota Dock - AI额度看板";
  const MAIN_PLUGIN_CMD = "Quota Dock";

  function exposePreloadError(error) {
    const message = error && error.message ? error.message : String(error || "未知 preload 错误");
    root.__quotaPreloadError = {
      message,
      stack: error && error.stack ? error.stack : ""
    };

    if (typeof console !== "undefined" && console.error) {
      console.error("[quota-dock] preload 初始化失败", error);
    }
  }

  function isFloatingEntry(utoolsApi) {
    const location = root && root.location;
    const pathname = String((location && location.pathname) || "").replace(/\\/g, "/");
    const href = String((location && location.href) || "").replace(/\\/g, "/");
    if (
      /(?:^|\/)floating\.html(?:$|[?#])/i.test(pathname) ||
      /\/floating\.html(?:$|[?#])/i.test(href)
    ) {
      return true;
    }
    try {
      if (utoolsApi && typeof utoolsApi.getWindowType === "function" && utoolsApi.getWindowType() === "custom") {
        return true;
      }
    } catch {
      // Ignore getWindowType errors.
    }
    return false;
  }

  function getElectronIpcRenderer() {
    try {
      const electron = require("electron");
      return electron && electron.ipcRenderer ? electron.ipcRenderer : null;
    } catch {
      return null;
    }
  }

  try {
    const path = require("path");
    const { createFloatingWindowController } = require("./libs/floating-window-controller.js");
    const { requestJson } = require("./libs/http-json-client.js");
    const { createLocalStorage } = require("./libs/local-storage.js");
    const { createMcpHandlers, registerMcpHandlers } = require("./libs/mcp-handlers.js");
    const { createQuotaService } = require("./libs/quota-service.js");
    const { createRefreshCache } = require("./libs/refresh-cache.js");
    const {
      BACKGROUND_SCHEDULE_CODE,
      DYNAMIC_FEATURE_PREFIX,
      createUtoolsFeaturesSync
    } = require("./libs/utools-features-sync.js");

    const utoolsApi = typeof utools !== "undefined" ? utools : root.utools;
    const ipcRenderer = getElectronIpcRenderer();
    const floatingEntry = isFloatingEntry(utoolsApi);
    const localStorage = createLocalStorage({ utools: utoolsApi });
    const refreshCache = createRefreshCache({ localStorage });

    const providersUpdatedListeners = new Set();
    const focusIntentListeners = new Set();
    const floatingPrefsListeners = new Set();
    const floatingSyncListeners = new Set();

    function emitTo(set, payload) {
      for (const listener of set) {
        try {
          listener(payload);
        } catch (error) {
          console.warn("[quota-dock] 事件监听回调异常", error);
        }
      }
    }

    function subscribe(set, listener) {
      if (typeof listener !== "function") {
        return () => {};
      }
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    }

    const floatingController = createFloatingWindowController(utoolsApi, {
      preloadPath: path.join(__dirname, "preload.js"),
      localStorage,
      ipcRenderer
    });

    let featuresSync = null;

    async function refreshMainCachesAndFeatures() {
      if (floatingEntry || !featuresSync) {
        return;
      }
      try {
        const [providers, alertSettings] = await Promise.all([
          quotaService.listProviders(),
          quotaService.getAlertSettings()
        ]);
        featuresSync.updateCache(providers, alertSettings);
        featuresSync.syncDynamicFeatures(providers, alertSettings);
      } catch (error) {
        console.warn("[quota-dock] 同步搜索缓存或动态指令失败", error);
      }
    }

    const quotaService = createQuotaService({
      utools: utoolsApi,
      requestJson,
      localStorage,
      refreshCache,
      onProvidersChanged: async () => {
        if (floatingEntry) {
          try {
            utoolsApi?.sendToParent?.("floating:providers-updated");
          } catch {
            // Parent window may have auto-exited after 3 minutes idle.
          }
          return;
        }
        await floatingController.sync();
        emitTo(providersUpdatedListeners);
        void refreshMainCachesAndFeatures();
      },
      onAlertSettingsChanged: async (nextSettings) => {
        if (floatingEntry || !featuresSync) {
          return;
        }
        try {
          const providers = await quotaService.listProviders();
          featuresSync.updateCache(providers, nextSettings);
          featuresSync.syncDynamicFeatures(providers, nextSettings);
          await featuresSync.syncBackgroundSchedule(nextSettings);
        } catch (error) {
          console.warn("[quota-dock] 同步后台调度或动态指令失败", error);
        }
      }
    });

    featuresSync = createUtoolsFeaturesSync({
      utools: utoolsApi,
      floatingController,
      localStorage,
      refreshCache,
      setFocusIntent: quotaService.setFocusIntent
    });

    function safeSendToParent(channel, payload) {
      try {
        if (utoolsApi && typeof utoolsApi.sendToParent === "function") {
          utoolsApi.sendToParent(channel, payload);
          return true;
        }
      } catch {
        // Parent window may have auto-exited after 3 minutes idle.
      }
      return false;
    }

    root.quotaBridge = {
      getSyncState: quotaService.getSyncState,
      listOfficialProviderPresets: quotaService.listOfficialProviderPresets,
      listRelayProviderPresets: quotaService.listRelayProviderPresets,
      listProviders: quotaService.listProviders,
      saveProvider: quotaService.saveProvider,
      setProviderFloatingVisibility: quotaService.setProviderFloatingVisibility,
      testRelayProvider: quotaService.testRelayProvider,
      testOfficialProvider: quotaService.testOfficialProvider,
      deleteProvider: quotaService.deleteProvider,
      refreshProvider: quotaService.refreshProvider,
      refreshDueProviders: quotaService.refreshDueProviders,
      refreshAll: quotaService.refreshAll,
      openFloatingWindow: floatingController.open,
      closeFloatingWindow: floatingController.close,
      getAlertSettings: quotaService.getAlertSettings,
      saveAlertSettings: quotaService.saveAlertSettings,
      updateProviderAlertConfig: quotaService.updateProviderAlertConfig,
      snoozeProviderAlert: quotaService.snoozeProviderAlert,
      clearProviderAlertSnooze: quotaService.clearProviderAlertSnooze,
      getUsageHistory: async (id) => quotaService.getUsageHistory(id),
      isBackgroundScheduleSupported: () => featuresSync.isBackgroundScheduleSupported(),
      getFocusIntent: () => quotaService.getFocusIntent(),
      consumeFocusIntent: () => quotaService.consumeFocusIntent(),
      setSubInput: (onChange, placeholder, isFocus) => {
        if (utoolsApi && typeof utoolsApi.setSubInput === "function") {
          return utoolsApi.setSubInput(onChange, placeholder, isFocus);
        }
        return false;
      },
      removeSubInput: () => {
        if (utoolsApi && typeof utoolsApi.removeSubInput === "function") {
          return utoolsApi.removeSubInput();
        }
        return false;
      },
      setSubInputValue: (text) => {
        if (utoolsApi && typeof utoolsApi.setSubInputValue === "function") {
          return utoolsApi.setSubInputValue(text);
        }
        return false;
      },
      redirectHotKeySetting: (cmdLabel) => {
        if (utoolsApi && typeof utoolsApi.redirectHotKeySetting === "function") {
          utoolsApi.redirectHotKeySetting(cmdLabel);
        }
      },
      onProvidersUpdated: (listener) => subscribe(providersUpdatedListeners, listener),
      onFocusIntent: (listener) => subscribe(focusIntentListeners, listener)
    };

    root.floatingBridge = {
      getFloatingPrefs: () => floatingController.getPrefs(),
      updateFloatingPrefs: (patch) => {
        const updated = floatingController.updatePrefs(patch);
        if (floatingEntry) {
          safeSendToParent("floating:prefs-patch", patch);
        }
        emitTo(floatingPrefsListeners, updated);
        return updated;
      },
      reportFloatingLayout: (metrics) => {
        if (floatingEntry) {
          return safeSendToParent("floating:layout", metrics);
        }
        return floatingController.handleChildLayout(metrics);
      },
      openMainPanel: (options) => {
        const intent = options && typeof options === "object" ? options : null;
        if (intent && (intent.focusProviderId || intent.providerId || intent.filter)) {
          quotaService.setFocusIntent({
            providerId: intent.focusProviderId || intent.providerId || null,
            filter: intent.filter || null,
            triggerRefresh: Boolean(intent.triggerRefresh),
            source: "floating"
          });
        }
        if (floatingEntry) {
          safeSendToParent("floating:focus-main", intent || {});
        }
        if (utoolsApi && typeof utoolsApi.redirect === "function") {
          return utoolsApi.redirect([MAIN_PLUGIN_NAME, MAIN_PLUGIN_CMD]);
        }
        return false;
      },
      setFloatingAlwaysOnTop: (flag) => {
        const updated = floatingController.setAlwaysOnTop(flag);
        if (floatingEntry) {
          safeSendToParent("floating:set-always-on-top", Boolean(flag));
        }
        emitTo(floatingPrefsListeners, updated);
        return updated;
      },
      dockFloatingWindow: (edge) => {
        const updated = floatingController.dockToEdge(edge);
        if (floatingEntry) {
          safeSendToParent("floating:dock", edge);
        }
        emitTo(floatingPrefsListeners, updated);
        return updated;
      },
      notifyProvidersUpdated: () => safeSendToParent("floating:providers-updated"),
      closeFloatingWindow: () => {
        if (floatingEntry) {
          safeSendToParent("floating:closed");
          if (typeof root.close === "function") {
            root.close();
          }
          return true;
        }
        return floatingController.close();
      },
      onFloatingPrefsUpdated: (listener) => subscribe(floatingPrefsListeners, listener),
      onFloatingSyncRequested: (listener) => subscribe(floatingSyncListeners, listener)
    };

    if (!floatingEntry) {
      registerMcpHandlers(
        utoolsApi,
        createMcpHandlers({ quotaService, floatingController })
      );

      // Hydrate synchronous mainPush cache on startup.
      featuresSync.hydrateFromSyncDb();

      if (utoolsApi && typeof utoolsApi.onMainPush === "function") {
        utoolsApi.onMainPush(featuresSync.handleMainPush, featuresSync.handleMainPushSelect);
      }

      if (utoolsApi && typeof utoolsApi.onPluginEnter === "function") {
        utoolsApi.onPluginEnter(async (action) => {
          const code = String((action && action.code) || "");
          const from = String((action && action.from) || "main");

          if (code === "quota-floating-toggle") {
            if (floatingController.isOpen()) {
              await floatingController.close();
            } else {
              await floatingController.open();
            }
            if (from !== "main" && typeof utoolsApi.outPlugin === "function") {
              utoolsApi.outPlugin();
            }
            return;
          }

          if (code === "quota-refresh-all") {
            try {
              const batch = await quotaService.refreshBatch("all");
              if (typeof utoolsApi.showNotification === "function") {
                utoolsApi.showNotification(
                  `Quota Dock 已刷新 ${batch.requestedCount} 个站点（成功 ${batch.successCount}，失败 ${batch.failureCount}）`,
                  "quota-inquiry"
                );
              }
            } catch (error) {
              if (typeof utoolsApi.showNotification === "function") {
                utoolsApi.showNotification(`Quota Dock 刷新失败：${error.message || error}`, "quota-inquiry");
              }
            }
            if (from !== "main" && typeof utoolsApi.outPlugin === "function") {
              utoolsApi.outPlugin();
            }
            return;
          }

          if (code.startsWith(DYNAMIC_FEATURE_PREFIX)) {
            const providerId = code.slice(DYNAMIC_FEATURE_PREFIX.length);
            const intent = quotaService.setFocusIntent({
              providerId,
              triggerRefresh: true,
              source: "dynamicFeature"
            });
            emitTo(focusIntentListeners, intent);
            return;
          }

          const pendingIntent = quotaService.getFocusIntent();
          if (pendingIntent) {
            emitTo(focusIntentListeners, pendingIntent);
          }
          emitTo(providersUpdatedListeners);
          void refreshMainCachesAndFeatures();
        });
      }

      if (utoolsApi && typeof utoolsApi.onDbPull === "function") {
        utoolsApi.onDbPull(() => {
          featuresSync.hydrateFromSyncDb();
          void refreshMainCachesAndFeatures();
          void floatingController.sync();
          emitTo(providersUpdatedListeners);
        });
      }

      if (utoolsApi && typeof utoolsApi.onScheduleTrigger === "function") {
        utoolsApi.onScheduleTrigger(async (action) => {
          if (action && action.code === BACKGROUND_SCHEDULE_CODE) {
            try {
              await quotaService.refreshDueProviders();
            } catch (error) {
              console.warn("[quota-dock] 后台定时巡检失败", error);
            }
          }
        });
      }

      if (ipcRenderer && typeof ipcRenderer.on === "function") {
        ipcRenderer.on("floating:layout", (_event, metrics) => {
          floatingController.handleChildLayout(metrics);
        });
        ipcRenderer.on("floating:prefs-patch", (_event, patch) => {
          floatingController.updatePrefs(patch);
        });
        ipcRenderer.on("floating:set-always-on-top", (_event, flag) => {
          floatingController.setAlwaysOnTop(flag);
        });
        ipcRenderer.on("floating:dock", (_event, edge) => {
          floatingController.dockToEdge(edge);
        });
        ipcRenderer.on("floating:providers-updated", () => {
          emitTo(providersUpdatedListeners);
          void refreshMainCachesAndFeatures();
        });
        ipcRenderer.on("floating:focus-main", (_event, intent) => {
          if (intent && (intent.focusProviderId || intent.providerId || intent.filter)) {
            const stored = quotaService.setFocusIntent({
              providerId: intent.focusProviderId || intent.providerId || null,
              filter: intent.filter || null,
              triggerRefresh: Boolean(intent.triggerRefresh),
              source: "floating"
            });
            emitTo(focusIntentListeners, stored);
          }
        });
        ipcRenderer.on("floating:closed", () => {
          floatingController.handleChildClosed();
        });
      }
    } else {
      root.__quotaApplyFloatingPrefs = (nextPrefs) => {
        emitTo(floatingPrefsListeners, nextPrefs);
      };
      if (typeof root.addEventListener === "function") {
        root.addEventListener("beforeunload", () => {
          safeSendToParent("floating:closed");
        });
      }
      if (ipcRenderer && typeof ipcRenderer.on === "function") {
        ipcRenderer.on("floating:sync-providers", () => {
          emitTo(floatingSyncListeners);
          if (typeof root.__quotaSyncProviders === "function") {
            void root.__quotaSyncProviders();
          }
        });
        ipcRenderer.on("floating:prefs-updated", (_event, prefs) => {
          emitTo(floatingPrefsListeners, prefs);
        });
      }
    }

    root.__quotaPreloadReady = true;
    root.__quotaPreloadError = null;
  } catch (error) {
    exposePreloadError(error);
  }
})();
