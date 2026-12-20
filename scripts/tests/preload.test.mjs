import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  CryptoStorageMock,
  RevisionDbMock,
  createUtoolsMock,
  deferred,
  relayInput,
  require
} from "./helpers.mjs";

const { createQuotaService } = require("../../public/libs/quota-service.js");
const { MCP_TOOL_NAMES } = require("../../public/libs/quota-mcp.js");

test("runtime synchronizes floating state once per mutation and once per batch", async () => {
  const db = new RevisionDbMock();
  const storage = new CryptoStorageMock();
  const utools = createUtoolsMock(db, storage);
  let now = Date.parse("2026-08-16T01:00:00Z");
  let syncCount = 0;
  let requestCount = 0;
  let nextId = 1;
  const service = createQuotaService({
    utools,
    now: () => now,
    createId: () => `provider-${nextId++}`,
    onProvidersChanged: async () => {
      syncCount += 1;
    },
    requestJson: async () => {
      requestCount += 1;
      return { data: { balance: 80, used: 20, limit: 100, unit: "USD" } };
    }
  });
  const first = await service.saveProvider(relayInput({ name: "First" }));
  await service.saveProvider(relayInput({ name: "Second" }));

  syncCount = 0;
  await service.refreshProvider(first.id);
  assert.equal(syncCount, 1, "single refresh");

  now += 31 * 60 * 1000;
  syncCount = 0;
  requestCount = 0;
  await service.refreshDueProviders();
  assert.equal(syncCount, 1, "due batch");
  assert.equal(requestCount, 2);

  syncCount = 0;
  requestCount = 0;
  await service.refreshAll();
  assert.equal(syncCount, 1, "all batch");
  assert.equal(requestCount, 2);

  syncCount = 0;
  requestCount = 0;
  await service.refreshBatch("selected", [first.id], { sendProgress: async () => {} });
  assert.equal(syncCount, 1, "MCP batch");
  assert.equal(requestCount, 1);

  syncCount = 0;
  await service.setProviderFloatingVisibility(first.id, false);
  assert.equal(syncCount, 1, "visibility write");

  syncCount = 0;
  await service.deleteProvider(first.id);
  assert.equal(syncCount, 1, "delete");
});

test("single-flight refresh performs one request for concurrent callers", async () => {
  const db = new RevisionDbMock();
  const storage = new CryptoStorageMock();
  const utools = createUtoolsMock(db, storage);
  const response = deferred();
  let requestCount = 0;
  let syncCount = 0;
  const service = createQuotaService({
    utools,
    createId: () => "single-flight",
    onProvidersChanged: async () => {
      syncCount += 1;
    },
    requestJson: () => {
      requestCount += 1;
      return response.promise;
    }
  });
  await service.saveProvider(relayInput());
  syncCount = 0;
  const first = service.refreshProvider("single-flight");
  const second = service.refreshProvider("single-flight");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requestCount, 1);
  response.resolve({ data: { balance: 50, used: 50, limit: 100, unit: "USD" } });
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.deepEqual(firstResult.snapshot, secondResult.snapshot);
  assert.equal(syncCount, 1);
});

function executePreload(pathname) {
  const preloadPath = resolve("public/preload.js");
  const preloadRequire = createRequire(preloadPath);
  const utools = createUtoolsMock();
  const window = { location: { pathname }, utools, close() {} };
  const context = {
    window,
    console,
    require: preloadRequire,
    __dirname: resolve("public"),
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(readFileSync(preloadPath, "utf8"), context, { filename: preloadPath });
  return { window, utools };
}

test("main preload exposes the v3 bridge, registers MCP tools, and wires uTools lifecycle hooks", async () => {
  const { window, utools } = executePreload("/index.html");
  assert.equal(window.__quotaPreloadReady, true);
  assert.equal(window.__quotaPreloadError, null);
  assert.deepEqual([...utools.registeredTools.keys()], [...MCP_TOOL_NAMES]);
  assert.equal(typeof window.quotaBridge.listProviderTemplates, "undefined");
  assert.equal(typeof window.quotaBridge.testProviderRequest, "undefined");
  assert.equal(typeof window.quotaBridge.listRelayProviderPresets, "function");
  assert.equal(typeof window.quotaBridge.testRelayProvider, "function");
  assert.equal(typeof window.quotaBridge.syncFloatingWindow, "undefined");
  assert.equal(typeof window.quotaBridge.getAlertSettings, "function");
  assert.equal(typeof window.quotaBridge.saveAlertSettings, "function");
  assert.equal(typeof window.quotaBridge.snoozeProviderAlert, "function");
  assert.equal(typeof window.quotaBridge.setSubInput, "function");
  assert.equal(typeof window.quotaBridge.consumeFocusIntent, "function");
  assert.equal(typeof window.floatingBridge.openMainPanel, "function");
  assert.ok(utools.hooks.onMainPush);
  assert.ok(utools.hooks.onPluginEnter);
  assert.ok(utools.hooks.onDbPull);
  assert.ok(utools.hooks.onScheduleTrigger);

  const presets = window.quotaBridge.listOfficialProviderPresets();
  assert.equal(typeof presets.then, "function");
  const list = await presets;
  assert.ok(list.length >= 20, `expected >=20 active presets, got ${list.length}`);
  assert.ok(list.every((item) => item.credentialFieldCount === 1 || item.credentialFieldCount === 2));

  const relayList = await window.quotaBridge.listRelayProviderPresets();
  assert.deepEqual(
    relayList.map((item) => item.id),
    ["sub2api", "new-api-token", "new-api-user", "openai-billing", "litellm-key"]
  );
  assert.ok(relayList.every((item) => item.credentialFieldCount === 1 || item.credentialFieldCount === 2));
});

test("floating preload exposes floatingBridge without registering MCP tools or mainPush", () => {
  const { window, utools } = executePreload("C:/plugin/floating.html");
  assert.equal(window.__quotaPreloadReady, true);
  assert.equal(typeof window.quotaBridge.refreshDueProviders, "function");
  assert.equal(typeof window.floatingBridge.reportFloatingLayout, "function");
  assert.equal(typeof window.floatingBridge.openMainPanel, "function");
  assert.equal(typeof window.floatingBridge.dockFloatingWindow, "function");
  assert.equal(utools.registeredTools.size, 0);
  assert.equal(utools.hooks.onMainPush, null);

  window.floatingBridge.openMainPanel({ focusProviderId: "p-1", triggerRefresh: true });
  assert.equal(utools.redirects.length, 1);
  assert.deepEqual([...utools.redirects[0].label], ["Quota Dock - AI额度看板", "Quota Dock"]);
  assert.equal(utools.sentToParent[0].channel, "floating:focus-main");
});
