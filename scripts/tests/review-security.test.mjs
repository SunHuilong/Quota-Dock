import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createUtoolsMock, relayInput, require } from "./helpers.mjs";

const { requestJson } = require("../../public/libs/http-json-client.js");
const { createLocalStorage } = require("../../public/libs/local-storage.js");
const { createRefreshCache, REFRESH_CACHE_FILE } = require("../../public/libs/refresh-cache.js");
const { API_KEY_PREFIX, createQuotaService } = require("../../public/libs/quota-service.js");
const { PROVIDER_PREFIX } = require("../../public/libs/provider-store.js");
const {
  buildRelayTargetKey,
  executeRelayProvider,
  listRelayProviderPresets,
  parseRelayProviderResponse
} = require("../../public/libs/relay-provider-presets.js");
const { createUtoolsFeaturesSync } = require("../../public/libs/utools-features-sync.js");

function spyDatabaseWrites(utools) {
  let putCount = 0;
  let removeCount = 0;
  const origPut = utools.db.promises.put;
  const origRemove = utools.db.promises.remove;
  utools.db.promises.put = async (doc) => {
    putCount += 1;
    return origPut(doc);
  };
  utools.db.promises.remove = async (doc) => {
    removeCount += 1;
    return origRemove(doc);
  };
  return {
    counts: () => ({ putCount, removeCount }),
    reset() {
      putCount = 0;
      removeCount = 0;
    }
  };
}

test("Must-Fix #1: refresh operations and background schedule never write to uTools sync db and cache to local storage", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "quota-dock-cache-"));
  try {
    const utools = createUtoolsMock();
    const spy = spyDatabaseWrites(utools);
    const localStorage = createLocalStorage({ baseDir: tmpDir });
    const refreshCache = createRefreshCache({ localStorage });
    let nowMs = Date.parse("2026-12-18T10:00:00.000Z");
    let fetchCount = 0;

    const service = createQuotaService({
      utools,
      localStorage,
      refreshCache,
      now: () => nowMs,
      createId: () => "relay-sub2",
      requestJson: async () => {
        fetchCount += 1;
        return {
          remaining: 42.5,
          used: 7.5,
          total: 50,
          unit: "USD"
        };
      }
    });

    // 1. User saves config -> writes pure config to sync DB (no snapshot/lastCheckedAt/lastError).
    await service.saveProvider(
      relayInput({
        name: "My Sub2API",
        relayPresetId: "sub2api",
        baseUrl: "https://relay.example.com",
        apiKey: "sk-sub-secret",
        refreshIntervalMinutes: 30
      })
    );
    assert.equal(spy.counts().putCount, 1);

    const syncedDocBefore = await utools.database.get(`${PROVIDER_PREFIX}relay-sub2`);
    assert.equal(syncedDocBefore.relayPresetId, "sub2api");
    assert.equal(Object.hasOwn(syncedDocBefore, "snapshot"), false);
    assert.equal(Object.hasOwn(syncedDocBefore, "lastCheckedAt"), false);
    assert.equal(Object.hasOwn(syncedDocBefore, "lastError"), false);

    // 2. Refresh all, due, selected, single -> ZERO sync DB writes!
    spy.reset();
    await service.refreshProvider("relay-sub2");
    await service.refreshAll();
    await service.refreshBatch("selected", ["relay-sub2"]);
    assert.deepEqual(spy.counts(), { putCount: 0, removeCount: 0 });
    assert.equal(fetchCount, 3);

    // Local cache file on disk holds the refreshed snapshot & lastCheckedAt!
    const cacheFile = localStorage.readJson(REFRESH_CACHE_FILE, {});
    assert.equal(cacheFile.providers["relay-sub2"].snapshot.meters[0].remaining, 42.5);
    assert.equal(cacheFile.providers["relay-sub2"].lastCheckedAt, "2026-12-18T10:00:00.000Z");

    // Sync DB document remained completely untouched!
    assert.deepEqual(await utools.database.get(`${PROVIDER_PREFIX}relay-sub2`), syncedDocBefore);

    // 3. shouldRefreshProvider uses local cache timestamp: calling due 5m later skips fetch and 0 sync writes!
    nowMs += 5 * 60 * 1000;
    fetchCount = 0;
    await service.refreshDueProviders();
    assert.equal(fetchCount, 0);
    assert.deepEqual(spy.counts(), { putCount: 0, removeCount: 0 });

    // 4. Advance past 30m -> refreshDueProviders fetches again, still 0 sync writes!
    nowMs += 30 * 60 * 1000;
    fetchCount = 0;
    const dueList = await service.refreshDueProviders();
    assert.equal(fetchCount, 1);
    assert.equal(dueList[0].snapshot.meters[0].remaining, 42.5);
    assert.equal(dueList[0].lastCheckedAt, "2026-12-18T10:35:00.000Z");
    assert.deepEqual(spy.counts(), { putCount: 0, removeCount: 0 });

    // 5. Cold-start mainPush hydration merges sync DB config with local refresh-cache.json!
    const featuresSync = createUtoolsFeaturesSync({
      utools,
      localStorage,
      refreshCache,
      now: () => nowMs
    });
    const hydrated = featuresSync.hydrateFromSyncDb();
    assert.equal(hydrated.length, 1);
    assert.equal(hydrated[0].snapshot.meters[0].remaining, 42.5);
    const pushResults = featuresSync.handleMainPush({ code: "quota-quick-peek", payload: "余额 My Sub2API" });
    assert.match(pushResults[0].text, /42\.5 USD/);

    // 6. deleteProvider cleans up local refresh-cache.json too.
    await service.deleteProvider("relay-sub2");
    assert.equal(localStorage.readJson(REFRESH_CACHE_FILE, {}).providers["relay-sub2"], undefined);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Must-Fix #1 in preload VM: onScheduleTrigger and renderer refresh never write to utools.db.promises.put", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "quota-dock-preload-"));
  try {
    const preloadPath = resolve("public/preload.js");
    const preloadRequire = createRequire(preloadPath);
    const utools = createUtoolsMock();
    utools.getPluginLocalDataPath = () => tmpDir;
    const spy = spyDatabaseWrites(utools);

    const window = { location: { pathname: "/index.html" }, utools, close() {} };
    vm.runInNewContext(
      readFileSync(preloadPath, "utf8"),
      {
        window,
        console,
        require: preloadRequire,
        __dirname: resolve("public"),
        setInterval,
        clearInterval,
        setTimeout,
        clearTimeout
      },
      { filename: preloadPath }
    );

    assert.equal(window.__quotaPreloadReady, true);
    assert.equal(window.quotaBridge.testProviderRequest, undefined);

    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ remaining: 19.8, used: 0.2, total: 20, unit: "USD" }));
    });
    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      await window.quotaBridge.saveProvider({
        mode: "relay",
        relayPresetId: "sub2api",
        name: "Local Relay",
        baseUrl,
        apiKey: "sk-local-key",
        manualLimit: null,
        currencyOverride: "",
        priceMultiplier: 1,
        refreshIntervalMinutes: 30
      });
      spy.reset();

      // Trigger uTools background schedule directly
      await utools.hooks.onScheduleTrigger({ code: "quota-alert-poll" });
      assert.deepEqual(spy.counts(), { putCount: 0, removeCount: 0 });

      // Trigger panel due/all refresh
      const refreshed = await window.quotaBridge.refreshAll();
      assert.equal(refreshed[0].snapshot.meters[0].remaining, 19.8);
      assert.deepEqual(spy.counts(), { putCount: 0, removeCount: 0 });
    } finally {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("all 5 named relay templates build fixed requests and parse schemas cleanly", async () => {
  const summaries = listRelayProviderPresets();
  assert.deepEqual(
    summaries.map((item) => item.id),
    ["sub2api", "new-api-token", "new-api-user", "openai-billing", "litellm-key"]
  );

  // 1. Sub2API: wallet + daily/weekly/monthly subscriptions + rate_limit window + priceMultiplier
  const sub2Reqs = [];
  const sub2Snapshot = await executeRelayProvider(
    "sub2api",
    "https://sub2.example.com/",
    "sk-sub2",
    async (config) => {
      sub2Reqs.push(config);
      return {
        is_active: true,
        sub2api: {
          wallet_balance_usd: 10,
          daily_limit_usd: 30,
          daily_used_usd: 12,
          daily_remaining_usd: 18,
          reset_at: 1783440000
        },
        subscription: {
          weekly_usage_usd: 20,
          weekly_limit_usd: 100
        },
        rate_limit: {
          primary_window: { used_percent: 25, reset_at: 1783440000 }
        }
      };
    },
    { priceMultiplier: 2 }
  );
  assert.equal(sub2Reqs.length, 1);
  assert.equal(sub2Reqs[0].method, "GET");
  assert.equal(sub2Reqs[0].url, "https://sub2.example.com/v1/usage");
  assert.equal(sub2Reqs[0].headers.Authorization, "Bearer sk-sub2");
  assert.equal(sub2Snapshot.primaryMeterId, "balance");
  assert.equal(sub2Snapshot.meters[0].remaining, 20);
  assert.equal(sub2Snapshot.meters[1].remaining, 36);
  assert.equal(sub2Snapshot.meters[2].remaining, 160);
  // Percent window is NOT scaled by priceMultiplier!
  assert.equal(sub2Snapshot.meters[3].remaining, 75);
  assert.equal(sub2Snapshot.meters[3].unit, "%");

  // 2. New API / One API Token (/api/usage/token) + unlimited_quota
  const newTokenReqs = [];
  const newTokenSnapshot = await executeRelayProvider(
    "new-api-token",
    "https://one.example.com",
    "sk-token",
    async (config) => {
      newTokenReqs.push(config);
      return {
        code: true,
        data: {
          total_granted: 1000000,
          total_used: 250000,
          total_available: 750000,
          unlimited_quota: false,
          expires_at: 1783440000
        }
      };
    },
    { priceMultiplier: 1 }
  );
  assert.equal(newTokenReqs[0].url, "https://one.example.com/api/usage/token");
  assert.deepEqual(
    [newTokenSnapshot.meters[0].remaining, newTokenSnapshot.meters[0].used, newTokenSnapshot.meters[0].limit],
    [1.5, 0.5, 2]
  );

  const unlimitedToken = parseRelayProviderResponse("new-api-token", {
    code: true,
    data: { total_used: 500000, unlimited_quota: true }
  });
  assert.equal(unlimitedToken.meters[0].remaining, null);
  assert.equal(unlimitedToken.meters[0].used, 1);

  // 3. New API / One API User (/api/user/self) with optional User ID header & CRLF injection block
  const newUserReqs = [];
  const newUserSnapshot = await executeRelayProvider(
    "new-api-user",
    "https://new.example.com",
    { primary: "sys-token", secondary: "42" },
    async (config) => {
      newUserReqs.push(config);
      return {
        success: true,
        data: { id: 42, quota: 2500000, used_quota: 500000 }
      };
    }
  );
  assert.equal(newUserReqs[0].url, "https://new.example.com/api/user/self");
  assert.equal(newUserReqs[0].headers["New-Api-User"], "42");
  assert.equal(newUserReqs[0].headers["Rix-Api-User"], "42");
  assert.equal(newUserReqs[0].headers["Veloera-User"], "42");
  assert.equal(newUserSnapshot.meters[0].remaining, 5);
  assert.equal(newUserSnapshot.meters[0].used, 1);
  await assert.rejects(
    executeRelayProvider("new-api-user", "https://new.example.com", {
      primary: "sys-token",
      secondary: "1\r\nX-Injected: bad"
    }, async () => ({})),
    /格式不正确/
  );

  // 4. OpenAI Billing compatible: subscription + usage cents / 100 + 404 fallback
  const oaiReqs = [];
  const oaiSnapshot = await executeRelayProvider(
    "openai-billing",
    "https://oai.example.com",
    "sk-oai",
    async (config) => {
      oaiReqs.push(config.url);
      if (config.url.endsWith("/subscription")) {
        return { hard_limit_usd: 100, access_until: 1783440000 };
      }
      return { total_usage: 2550 }; // $25.50
    }
  );
  assert.equal(oaiReqs.length, 2);
  assert.deepEqual(
    [oaiSnapshot.meters[0].remaining, oaiSnapshot.meters[0].used, oaiSnapshot.meters[0].limit],
    [74.5, 25.5, 100]
  );

  const oaiSubOnly = await executeRelayProvider(
    "openai-billing",
    "https://oai.example.com",
    "sk-oai",
    async (config) => {
      if (config.url.endsWith("/subscription")) {
        return { hard_limit_usd: 50 };
      }
      throw Object.assign(new Error("not found"), { statusCode: 404 });
    }
  );
  assert.equal(oaiSubOnly.meters[0].remaining, 50);

  // 5. LiteLLM Proxy (/key/info): bounded budget and unlimited spend-only
  const litellmReqs = [];
  const litellmBounded = await executeRelayProvider(
    "litellm-key",
    "http://127.0.0.1:4000",
    "sk-lite",
    async (config) => {
      litellmReqs.push(config);
      return { info: { spend: 12.25, max_budget: 50, budget_reset_at: "2027-01-01T00:00:00Z" } };
    }
  );
  assert.equal(litellmReqs[0].url, "http://127.0.0.1:4000/key/info");
  assert.deepEqual(
    [litellmBounded.meters[0].remaining, litellmBounded.meters[0].used, litellmBounded.meters[0].limit],
    [37.75, 12.25, 50]
  );

  const litellmSpendOnly = parseRelayProviderResponse("litellm-key", { spend: 8.5, max_budget: null });
  assert.equal(litellmSpendOnly.meters[0].kind, "spend");
  assert.equal(litellmSpendOnly.meters[0].remaining, null);
  assert.equal(litellmSpendOnly.meters[0].used, 8.5);
});

test("Must-Fix #2: testRelayProvider ignores arbitrary request overrides, returns parsed snapshot only, sanitizes HTTP errors, and binds credentials to target", async (t) => {
  const seenRequests = [];
  const server = createServer((req, res) => {
    seenRequests.push({
      url: req.url,
      method: req.method,
      authorization: req.headers.authorization || "",
      injected: req.headers["x-evil-header"] || ""
    });
    if (req.url === "/v1/usage" && req.headers.authorization === "Bearer sk-err") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ secret_upstream_leak: "TOP_SECRET_LEAK" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        remaining: 66.5,
        used: 33.5,
        total: 100,
        unit: "USD",
        internalRawField: "MUST_NOT_REACH_FRONTEND"
      })
    );
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));

  const port = server.address().port;
  const originA = `http://127.0.0.1:${port}`;
  const originB = `http://localhost:${port}`;

  const utools = createUtoolsMock();
  const localStorage = createLocalStorage();
  const service = createQuotaService({
    utools,
    localStorage,
    createId: () => "target-bound-relay",
    requestJson: (config, timeout, opts) => requestJson(config, timeout, opts)
  });

  // 1. Missing or mismatched confirmedTarget is rejected with 0 HTTP requests.
  await assert.rejects(
    service.testRelayProvider({
      mode: "relay",
      relayPresetId: "sub2api",
      name: "Test",
      baseUrl: originA,
      apiKey: "sk-1",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30,
      confirmedTarget: "relay:sub2api:https://other.example.com"
    }),
    /确认/
  );
  assert.equal(seenRequests.length, 0);

  // 2. Injecting arbitrary requestPath / requestMethod / requestHeaders / requestBody is ignored,
  //    test returns ONLY parsed QuotaSnapshot without raw fields!
  const snapshot = await service.testRelayProvider({
    mode: "relay",
    relayPresetId: "sub2api",
    name: "Test",
    baseUrl: originA,
    apiKey: "sk-good",
    requestPath: "/evil-ssrf-path",
    requestMethod: "POST",
    requestHeaders: '{"X-Evil-Header":"injected","Authorization":"Bearer override"}',
    requestBody: '{"steal":true}',
    manualLimit: null,
    currencyOverride: "",
    priceMultiplier: 1,
    refreshIntervalMinutes: 30,
    confirmedTarget: buildRelayTargetKey("sub2api", originA)
  });
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].url, "/v1/usage");
  assert.equal(seenRequests[0].method, "GET");
  assert.equal(seenRequests[0].authorization, "Bearer sk-good");
  assert.equal(seenRequests[0].injected, "");
  assert.equal(JSON.stringify(snapshot).includes("MUST_NOT_REACH_FRONTEND"), false);
  assert.equal(snapshot.meters[0].remaining, 66.5);

  // 3. HTTP error messages are sanitized (no upstream response body leakage).
  await assert.rejects(
    service.testRelayProvider({
      mode: "relay",
      relayPresetId: "sub2api",
      name: "Test",
      baseUrl: originA,
      apiKey: "sk-err",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30,
      confirmedTarget: buildRelayTargetKey("sub2api", originA)
    }),
    (err) => {
      assert.match(err.message, /HTTP 403/);
      assert.equal(err.message.includes("TOP_SECRET_LEAK"), false);
      return true;
    }
  );

  // 4. Save provider bound to originA + sub2api -> secret envelope records boundTarget.
  await service.saveProvider({
    mode: "relay",
    relayPresetId: "sub2api",
    name: "Bound Relay",
    baseUrl: originA,
    apiKey: "sk-saved-A",
    manualLimit: null,
    currencyOverride: "",
    priceMultiplier: 1,
    refreshIntervalMinutes: 30
  });
  const storedCred = utools.storage.getItem(`${API_KEY_PREFIX}target-bound-relay`);
  assert.equal(storedCred.boundTarget, buildRelayTargetKey("sub2api", originA));

  // Same target edit without re-entering apiKey still works for test & save.
  seenRequests.length = 0;
  await service.testRelayProvider({
    id: "target-bound-relay",
    mode: "relay",
    relayPresetId: "sub2api",
    name: "Bound Relay Renamed",
    baseUrl: `${originA}/`,
    apiKey: "",
    manualLimit: null,
    currencyOverride: "",
    priceMultiplier: 1,
    refreshIntervalMinutes: 15,
    confirmedTarget: buildRelayTargetKey("sub2api", originA)
  });
  assert.equal(seenRequests[0].authorization, "Bearer sk-saved-A");

  // 5. Changing baseUrl OR relayPresetId FORBIDS reusing saved key on both test & save!
  seenRequests.length = 0;
  await assert.rejects(
    service.testRelayProvider({
      id: "target-bound-relay",
      mode: "relay",
      relayPresetId: "sub2api",
      name: "Bound Relay",
      baseUrl: originB,
      apiKey: "",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30,
      confirmedTarget: buildRelayTargetKey("sub2api", originB)
    }),
    /重新填写 API Key/
  );
  await assert.rejects(
    service.testRelayProvider({
      id: "target-bound-relay",
      mode: "relay",
      relayPresetId: "new-api-token",
      name: "Bound Relay",
      baseUrl: originA,
      apiKey: "",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30,
      confirmedTarget: buildRelayTargetKey("new-api-token", originA)
    }),
    /重新填写 API Key/
  );
  await assert.rejects(
    service.saveProvider({
      id: "target-bound-relay",
      mode: "relay",
      relayPresetId: "sub2api",
      name: "Bound Relay",
      baseUrl: originB,
      apiKey: "",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30
    }),
    /重新填写 API Key/
  );
  assert.equal(seenRequests.length, 0, "Zero HTTP requests allowed when key reuse is blocked");

  // 6. Updating baseUrl WITH a new key replaces stored credential & boundTarget cleanly.
  await service.saveProvider({
    id: "target-bound-relay",
    mode: "relay",
    relayPresetId: "sub2api",
    name: "Bound Relay",
    baseUrl: originB,
    apiKey: "sk-saved-B",
    manualLimit: null,
    currencyOverride: "",
    priceMultiplier: 1,
    refreshIntervalMinutes: 30
  });
  const updatedCred = utools.storage.getItem(`${API_KEY_PREFIX}target-bound-relay`);
  assert.equal(updatedCred.primary, "sk-saved-B");
  assert.equal(updatedCred.boundTarget, buildRelayTargetKey("sub2api", originB));

  // 7. If stored boundTarget mismatches document target (tampered DB/storage), refresh refuses to send secret!
  utools.storage.setItem(`${API_KEY_PREFIX}target-bound-relay`, {
    v: 3,
    primary: "sk-stolen-check",
    secondary: "",
    boundTarget: "relay:sub2api:https://other.example.com"
  });
  seenRequests.length = 0;
  const blockedRefresh = await service.refreshProvider("target-bound-relay");
  assert.equal(seenRequests.length, 0);
  assert.equal(blockedRefresh.status, "unconfigured");
  assert.equal(blockedRefresh.credentialConfigured, false);
  assert.match(blockedRefresh.lastError, /目标与已绑定凭据不一致/);
});

test("relay endpoints require HTTPS for non-local hosts by default and honor explicit allowInsecureHttp opt-in", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "quota-dock-https-"));
  try {
    const utools = createUtoolsMock();
    const localStorage = createLocalStorage({ baseDir: tmpDir });
    const refreshCache = createRefreshCache({ localStorage });
    const outboundCalls = [];

    const service = createQuotaService({
      utools,
      localStorage,
      refreshCache,
      requestJson: async (config) => {
        outboundCalls.push(config);
        return {
          isValid: true,
          remaining: 42,
          planName: "LAN Gateway",
          unit: "USD"
        };
      },
      now: () => Date.parse("2026-12-19T10:30:00.000Z"),
      createId: () => "lan-http-relay"
    });

    // 1. Default (allowInsecureHttp omitted/false) rejects non-local HTTP on both test & save with 0 requests.
    await assert.rejects(
      service.testRelayProvider({
        mode: "relay",
        relayPresetId: "sub2api",
        name: "LAN Relay",
        baseUrl: "http://192.168.1.50:3000",
        apiKey: "sk-lan-secret",
        manualLimit: null,
        currencyOverride: "",
        priceMultiplier: 1,
        refreshIntervalMinutes: 30,
        confirmedTarget: "relay:sub2api:http://192.168.1.50:3000"
      }),
      /HTTPS/
    );
    await assert.rejects(
      service.saveProvider({
        mode: "relay",
        relayPresetId: "sub2api",
        name: "LAN Relay",
        baseUrl: "http://192.168.1.50:3000",
        apiKey: "sk-lan-secret",
        manualLimit: null,
        currencyOverride: "",
        priceMultiplier: 1,
        refreshIntervalMinutes: 30
      }),
      /HTTPS/
    );
    assert.equal(outboundCalls.length, 0);

    // 2. Explicit allowInsecureHttp: true allows testing, saving, and refreshing LAN HTTP relays.
    const testResult = await service.testRelayProvider({
      mode: "relay",
      relayPresetId: "sub2api",
      name: "LAN Relay",
      baseUrl: "http://192.168.1.50:3000",
      allowInsecureHttp: true,
      apiKey: "sk-lan-secret",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30,
      confirmedTarget: buildRelayTargetKey("sub2api", "http://192.168.1.50:3000", { allowInsecureHttp: true })
    });
    assert.equal(testResult.meters[0].remaining, 42);
    assert.equal(outboundCalls.length, 1);

    const savedLan = await service.saveProvider({
      mode: "relay",
      relayPresetId: "sub2api",
      name: "LAN Relay",
      baseUrl: "http://192.168.1.50:3000",
      allowInsecureHttp: true,
      apiKey: "sk-lan-secret",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30
    });
    assert.equal(savedLan.allowInsecureHttp, true);

    outboundCalls.length = 0;
    const refreshedLan = await service.refreshProvider("lan-http-relay");
    assert.equal(refreshedLan.status, "ok");
    assert.equal(outboundCalls.length, 1);

    // 3. Switching to HTTPS automatically clears allowInsecureHttp to false even if input left it true.
    const upgradedHttps = await service.saveProvider({
      id: "lan-http-relay",
      mode: "relay",
      relayPresetId: "sub2api",
      name: "LAN Relay HTTPS",
      baseUrl: "https://relay.example.com",
      allowInsecureHttp: true,
      apiKey: "sk-https-secret",
      manualLimit: null,
      currencyOverride: "",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30
    });
    assert.equal(upgradedHttps.allowInsecureHttp, false);
    const syncedDoc = await utools.db.promises.get(`${PROVIDER_PREFIX}lan-http-relay`);
    assert.equal(syncedDoc.allowInsecureHttp, false);

    // 4. Legacy/tampered synced doc with non-local HTTP and allowInsecureHttp=false refuses to send key on refresh.
    await utools.db.promises.put({
      _id: `${PROVIDER_PREFIX}legacy-http-relay`,
      schemaVersion: 3,
      mode: "relay",
      name: "Legacy HTTP Relay",
      relayPresetId: "sub2api",
      baseUrl: "http://192.168.1.99:8080",
      allowInsecureHttp: false,
      manualLimit: null,
      currencyOverride: "",
      defaultUnit: "USD",
      priceMultiplier: 1,
      refreshIntervalMinutes: 30,
      showInFloatingWindow: true,
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z"
    });
    utools.storage.setItem(`${API_KEY_PREFIX}legacy-http-relay`, {
      v: 3,
      primary: "sk-legacy-plain",
      secondary: "",
      boundTarget: "relay:sub2api:http://192.168.1.99:8080"
    });
    outboundCalls.length = 0;
    const blockedLegacy = await service.refreshProvider("legacy-http-relay");
    assert.equal(outboundCalls.length, 0);
    assert.equal(blockedLegacy.status, "error");
    assert.match(blockedLegacy.lastError, /HTTPS/);

    // Editing that legacy HTTP provider to enable allowInsecureHttp requires re-entering API key (cannot reuse silently).
    await assert.rejects(
      service.saveProvider({
        id: "legacy-http-relay",
        mode: "relay",
        relayPresetId: "sub2api",
        name: "Legacy HTTP Relay",
        baseUrl: "http://192.168.1.99:8080",
        allowInsecureHttp: true,
        apiKey: "",
        manualLimit: null,
        currencyOverride: "",
        priceMultiplier: 1,
        refreshIntervalMinutes: 30
      }),
      /重新填写 API Key/
    );
    assert.equal(outboundCalls.length, 0);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
