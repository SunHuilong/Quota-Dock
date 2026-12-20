import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import Ajv from "ajv";
import ts from "typescript";
import { createUtoolsMock, projectedMeter, relayInput, require } from "./helpers.mjs";

const { createLocalStorage } = require("../../public/libs/local-storage.js");
const { decodeProviderDocument, encodeProviderDocument } = require("../../public/libs/provider-document.js");
const { PROVIDER_PREFIX } = require("../../public/libs/provider-store.js");
const { API_KEY_PREFIX, createQuotaService } = require("../../public/libs/quota-service.js");
const { createMcpHandlers } = require("../../public/libs/mcp-handlers.js");
const {
  executeOfficialProvider,
  parseOfficialProviderResponse,
  normalizeOfficialProviderInput
} = require("../../public/libs/official-provider-presets.js");

const RETIRED = [
  "siliconflow-cn",
  "siliconflow-global",
  "302ai",
  "openai-organization",
  "anthropic-organization"
];

test("DeepSeek keeps currency IDs and CNY primary through zero balances, reversed responses and reload", async () => {
  const utools = createUtoolsMock();
  const localStorage = createLocalStorage();
  const response = {
    is_available: false,
    balance_infos: [
      { currency: "USD", total_balance: "0" },
      { currency: "CNY", total_balance: "0" }
    ]
  };
  utools.database.forcePut({
    _id: `${PROVIDER_PREFIX}deepseek`,
    mode: "official",
    schemaVersion: 2,
    officialPresetId: "deepseek-api",
    name: "我的账户",
    currencyOverride: "EUR",
    snapshot: null,
    lastCheckedAt: null
  });
  utools.storage.setItem(`${API_KEY_PREFIX}deepseek`, "key");
  const options = { utools, localStorage, requestJson: async () => response };
  const service = createQuotaService(options);
  const first = await service.refreshProvider("deepseek");
  assert.equal(first.status, "ok");
  assert.equal(first.snapshot.primaryMeterId, "balance-cny");
  assert.deepEqual(
    first.snapshot.meters.map((m) => [m.id, m.unit, m.remaining]),
    [
      ["balance-cny", "CNY", 0],
      ["balance-usd", "USD", 0]
    ]
  );
  assert.equal(first.currencyOverride, "");
  response.balance_infos.reverse();
  const second = await service.refreshProvider("deepseek");
  assert.deepEqual(second.snapshot, first.snapshot);
  assert.deepEqual((await createQuotaService(options).getProvider("deepseek")).snapshot, first.snapshot);
  response.balance_infos.find((balance) => balance.currency === "USD").total_balance = "2.5";
  const fundedUsd = await service.refreshProvider("deepseek");
  assert.equal(fundedUsd.snapshot.primaryMeterId, "balance-cny");
  assert.deepEqual(
    fundedUsd.snapshot.meters.map((m) => m.remaining),
    [0, 2.5]
  );
  for (const currency of ["CNY", "USD"]) {
    const single = parseOfficialProviderResponse(
      "deepseek-api",
      {
        balance_infos: [{ currency, total_balance: "1" }]
      },
      { currencyOverride: "EUR" }
    );
    assert.equal(single.primaryMeterId, `balance-${currency.toLowerCase()}`);
    assert.equal(single.meters[0].unit, currency);
  }
  assert.throws(() => parseOfficialProviderResponse("deepseek-api", { balance_infos: [] }), /缺少/);
  assert.throws(
    () =>
      parseOfficialProviderResponse("deepseek-api", {
        balance_infos: [{ currency: "CNY", total_balance: "invalid" }]
      }),
    /有效数字/
  );
});

test("retired preset entry points reject input before making any request", async () => {
  let requests = 0;
  for (const officialPresetId of RETIRED) {
    assert.throws(() => normalizeOfficialProviderInput({ officialPresetId, apiKey: "key" }), /不可用/);
    assert.throws(() => parseOfficialProviderResponse(officialPresetId, {}), /不可用/);
    await assert.rejects(
      executeOfficialProvider(officialPresetId, "key", async () => {
        requests++;
      }),
      /不可用/
    );
  }
  assert.equal(requests, 0);
});

test("retired accounts survive every refresh ingress unchanged and remain manageable", async () => {
  const utools = createUtoolsMock();
  let requests = 0;
  const service = createQuotaService({
    utools,
    requestJson: async () => {
      requests++;
      throw new Error("No upstream call is allowed for a retired account");
    }
  });
  for (const id of RETIRED) {
    utools.database.forcePut({
      _id: `${PROVIDER_PREFIX}${id}`,
      schemaVersion: 2,
      mode: "official",
      officialPresetId: id,
      name: `历史 ${id}`,
      currencyOverride: "USD",
      manualLimit: 100,
      snapshot: { primaryMeterId: "balance", meters: [projectedMeter()] },
      lastCheckedAt: "2026-07-01T00:00:00.000Z",
      lastError: "历史错误",
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z"
    });
    // Include an account without a local credential to check unavailable takes precedence.
    if (id !== "siliconflow-cn") utools.storage.setItem(`${API_KEY_PREFIX}${id}`, `secret-${id}`);
  }
  const original = structuredClone([...utools.database.docs]);
  const credentials = [...utools.storage.values];
  const sequence = utools.database.sequence;
  const providers = await service.listProviders();
  assert.ok(providers.every((p) => p.status === "unavailable" && p.officialPresetUnavailableReason));
  for (const provider of providers) {
    assert.deepEqual(await service.refreshProvider(provider.id), provider);
    const input = { id: provider.id, mode: "official", officialPresetId: provider.id, apiKey: "new-key" };
    await assert.rejects(service.testOfficialProvider(input), /不可用/);
    await assert.rejects(service.saveProvider(input), /不可用/);
    await assert.rejects(
      service.testRelayProvider(
        relayInput({
          id: provider.id,
          confirmedTarget: "relay:sub2api:https://relay.example.com"
        })
      ),
      /不是中转站模式/
    );
  }
  assert.deepEqual(await service.refreshAll(), providers);
  assert.deepEqual(await service.refreshDueProviders(), providers);
  const handlers = createMcpHandlers({ quotaService: service, floatingController: {} });
  const manifest = JSON.parse(readFileSync("public/plugin.json", "utf8"));
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, strict: true });
  for (const [name, input] of [
    ["quota_overview", {}],
    ["quota_health_check", {}],
    ["quota_refresh", { scope: "all" }],
    ["quota_refresh", { scope: "due" }],
    ["quota_refresh", { scope: "selected", providerIds: RETIRED }],
    ["quota_provider_detail", { providerId: RETIRED[0] }]
  ]) {
    const result = await handlers[name](input);
    const valid = ajv.compile(manifest.tools[name].outputSchema);
    assert.equal(valid(result), true, `${name}: ${ajv.errorsText(valid.errors)}`);
    const batch = result.refresh || result;
    assert.equal(
      batch.requestedCount,
      input.scope === "selected" ? RETIRED.length : name === "quota_provider_detail" ? 1 : 0
    );
    for (const outcome of batch.results) {
      assert.equal(outcome.success, false);
      assert.equal(outcome.error.code, "preset_unavailable");
    }
    if (name === "quota_overview") {
      assert.deepEqual(result.totalsByUnit, []);
      assert.equal(result.statusCounts.unavailable, RETIRED.length);
    }
    if (name === "quota_provider_detail") assert.equal(result.provider.meters[0].remaining, 25);
  }
  assert.equal(requests, 0);
  assert.equal(utools.database.sequence, sequence);
  assert.deepEqual([...utools.database.docs], original);
  assert.deepEqual([...utools.storage.values], credentials);

  await service.setProviderFloatingVisibility(RETIRED[0], false);
  const toggled = await service.getProvider(RETIRED[0]);
  assert.equal(toggled.showInFloatingWindow, false);
  assert.equal(toggled.status, "unavailable");
  assert.equal(toggled.lastCheckedAt, providers[0].lastCheckedAt);
  assert.deepEqual(toggled.snapshot, providers[0].snapshot);
  await service.deleteProvider(RETIRED[0]);
  assert.equal((await service.listProviders()).length, RETIRED.length - 1);
  assert.equal(utools.storage.getItem(`${API_KEY_PREFIX}${RETIRED[0]}`), null);
});

test("mixed active and retired accounts refresh and sum consistently in renderer and MCP", async () => {
  const utools = createUtoolsMock();
  utools.database.forcePut({
    _id: `${PROVIDER_PREFIX}retired`,
    mode: "official",
    officialPresetId: "siliconflow-global",
    schemaVersion: 2,
    snapshot: { primaryMeterId: "balance", meters: [projectedMeter({ remaining: 999 })] }
  });
  let requests = 0;
  const service = createQuotaService({
    utools,
    createId: () => "active",
    requestJson: async () => {
      requests++;
      return { data: { balance: 7, used: 3, limit: 10, unit: "USD" } };
    }
  });
  await service.saveProvider(relayInput());
  const batch = await service.refreshBatch("all");
  assert.equal(batch.requestedCount, 1);
  assert.equal(batch.successCount, 1);
  assert.equal(requests, 1);
  const providers = await service.listProviders();
  const output = ts.transpileModule(readFileSync("src/shared/format.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const exports = {};
  vm.runInNewContext(output, { exports });
  const rendererTotals = JSON.parse(JSON.stringify(exports.sumBalancesByUnit(providers)));
  assert.deepEqual(rendererTotals, [{ unit: "USD", total: 7 }]);
  const handlers = createMcpHandlers({ quotaService: service, floatingController: {} });
  assert.deepEqual((await handlers.quota_overview({})).totalsByUnit, rendererTotals);
  await assert.rejects(handlers.quota_supported_platforms({ category: "admin" }), /api 或 plan/);
  const tool = JSON.parse(readFileSync("public/plugin.json", "utf8")).tools.quota_supported_platforms;
  assert.equal(new Ajv({ strict: true }).compile(tool.inputSchema)({ category: "admin" }), false);
});

test("2-field official preset (xai-billing) persists credentials atomically and never leaks secrets", async () => {
  const utools = createUtoolsMock();
  const urls = [];
  const service = createQuotaService({
    utools,
    createId: () => "xai-1",
    requestJson: async (config) => {
      urls.push(config.url);
      if (config.url.includes("/prepaid/balance")) {
        return { total: { val: "-2433" } };
      }
      if (config.url.includes("/postpaid/invoice/preview")) {
        return { coreInvoice: { totalWithCorr: { val: "500" } } };
      }
      throw new Error(`Unexpected URL: ${config.url}`);
    }
  });

  const saved = await service.saveProvider({
    mode: "official",
    officialPresetId: "xai-billing",
    name: "xAI Team",
    apiKey: "xai-mgmt-secret",
    secondaryCredential: "team-secret-123",
    manualLimit: null,
    currencyOverride: "",
    refreshIntervalMinutes: 30
  });
  assert.equal(saved.hasApiKey, true);
  assert.equal(saved.hasSecondaryCredential, true);
  assert.equal(saved.credentialConfigured, true);

  // Verify CouchDB document contains ZERO secrets
  const storedDoc = await utools.database.get(`${PROVIDER_PREFIX}xai-1`);
  assert.equal(storedDoc.schemaVersion, 3);
  const docJson = JSON.stringify(storedDoc);
  assert.equal(docJson.includes("xai-mgmt-secret"), false);
  assert.equal(docJson.includes("team-secret-123"), false);

  // Refresh directly uses Team ID without calling /validation
  const refreshed = await service.refreshProvider("xai-1");
  assert.equal(refreshed.status, "ok");
  assert.equal(urls.some((u) => u.includes("team-secret-123/prepaid/balance")), true);
  assert.equal(urls.some((u) => u.includes("/validation")), false);
  assert.equal(refreshed.snapshot.meters[0].remaining, 24.33);

  // Edit with blank credentials preserves both primary and secondary
  await service.saveProvider({
    id: "xai-1",
    mode: "official",
    officialPresetId: "xai-billing",
    name: "xAI Renamed",
    apiKey: "",
    secondaryCredential: "",
    manualLimit: null,
    currencyOverride: "",
    refreshIntervalMinutes: 15
  });
  const afterEdit = await service.getProvider("xai-1");
  assert.equal(afterEdit.name, "xAI Renamed");
  assert.equal(afterEdit.hasApiKey, true);
  assert.equal(afterEdit.hasSecondaryCredential, true);

  // MCP detail redacts both primary & secondary secrets
  const handlers = createMcpHandlers({ quotaService: service, floatingController: {} });
  const detail = await handlers.quota_provider_detail({ providerId: "xai-1" });
  const mcpJson = JSON.stringify(detail);
  assert.equal(mcpJson.includes("xai-mgmt-secret"), false);
  assert.equal(mcpJson.includes("team-secret-123"), false);
  assert.equal(detail.provider.credentialConfigured, true);
});

test("legacy custom relay stays unavailable read-only and requires choosing a preset + new key to migrate", async () => {
  const utools = createUtoolsMock();
  const localStorage = createLocalStorage();
  const raw = utools.database.forcePut({
    _id: `${PROVIDER_PREFIX}legacy`,
    mode: "relay",
    templateId: "rate-limits",
    name: "旧站点",
    baseUrl: "https://legacy.example.com",
    lastBalance: 4,
    lastUnit: "USD",
    snapshot: { primaryMeterId: "balance", meters: [projectedMeter({ remaining: 4 })] },
    lastCheckedAt: "2026-07-01T00:00:00.000Z"
  });
  utools.storage.setItem(`${API_KEY_PREFIX}legacy`, "legacy-key");
  const requests = [];
  const settings = {
    utools,
    localStorage,
    requestJson: async (config) => {
      requests.push(config);
      return { remaining: 8, used: 2, total: 10, unit: "USD" };
    }
  };
  const service = createQuotaService(settings);
  const [old] = await service.listProviders();
  assert.equal(old.status, "unavailable");
  assert.equal(old.relayPresetAvailable, false);
  assert.ok(old.relayPresetUnavailableReason);
  assert.equal(old.snapshot.meters[0].remaining, 4);

  // Refreshing or batch-refreshing legacy relay makes zero upstream requests and retains historical snapshot.
  assert.deepEqual(await service.refreshProvider("legacy"), old);
  assert.deepEqual(await service.refreshAll(), [old]);
  assert.equal(requests.length, 0);

  // Toggling floating visibility preserves historical snapshot in CouchDB.
  await service.setProviderFloatingVisibility("legacy", false);
  const toggledStored = await utools.database.get(raw._id);
  assert.equal(toggledStored.snapshot.meters[0].remaining, 4);

  // Attempting to test or save with a template WITHOUT re-entering apiKey MUST reject reusing legacy key!
  await assert.rejects(
    service.testRelayProvider(
      relayInput({
        id: "legacy",
        baseUrl: "https://legacy.example.com",
        apiKey: "",
        confirmedTarget: "relay:sub2api:https://legacy.example.com"
      })
    ),
    /重新填写 API Key/
  );
  await assert.rejects(
    service.saveProvider(
      relayInput({
        id: "legacy",
        baseUrl: "https://legacy.example.com",
        apiKey: ""
      })
    ),
    /重新填写 API Key/
  );
  assert.equal(requests.length, 0);

  // Migrating with a chosen relay template AND newly supplied key succeeds and rebinds target!
  await service.saveProvider(
    relayInput({
      id: "legacy",
      name: "旧站点",
      relayPresetId: "sub2api",
      baseUrl: "https://legacy.example.com",
      apiKey: "new-bound-key"
    })
  );
  const refreshed = await service.refreshProvider("legacy");
  assert.equal(refreshed.status, "ok");
  assert.equal(refreshed.snapshot.meters[0].remaining, 8);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://legacy.example.com/v1/usage");
  assert.equal(requests[0].headers.Authorization, "Bearer new-bound-key");
  const migratedStored = await utools.database.get(raw._id);
  assert.equal(migratedStored.relayPresetId, "sub2api");
  assert.equal(Object.hasOwn(migratedStored, "snapshot"), false);
  assert.equal(Object.hasOwn(migratedStored, "templateId"), false);
});
