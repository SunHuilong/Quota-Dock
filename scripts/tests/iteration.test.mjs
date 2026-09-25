import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import Ajv from "ajv";
import ts from "typescript";
import { createUtoolsMock, projectedMeter, relayInput, require } from "./helpers.mjs";

const { normalizeProviderInput, buildProviderRequestConfig } = require("../../public/libs/quota-core.js");
const { decodeProviderDocument, encodeProviderDocument } = require("../../public/libs/provider-document.js");
const { PROVIDER_PREFIX } = require("../../public/libs/provider-store.js");
const { API_KEY_PREFIX, createQuotaService } = require("../../public/libs/quota-service.js");
const { createMcpHandlers } = require("../../public/libs/mcp-handlers.js");
const {
  executeOfficialProvider, parseOfficialProviderResponse, normalizeOfficialProviderInput
} = require("../../public/libs/official-provider-presets.js");

const RETIRED = ["xai-billing", "openai-organization", "anthropic-organization", "openrouter-credits", "siliconflow-cn"];

test("DeepSeek keeps currency IDs and CNY primary through zero balances, reversed responses and reload", async () => {
  const utools = createUtoolsMock();
  const response = {
    is_available: false,
    balance_infos: [
      { currency: "USD", total_balance: "0" },
      { currency: "CNY", total_balance: "0" }
    ]
  };
  utools.database.forcePut({
    _id: `${PROVIDER_PREFIX}deepseek`, mode: "official", schemaVersion: 2,
    officialPresetId: "deepseek-api", name: "我的账户", currencyOverride: "EUR",
    snapshot: null, lastCheckedAt: null
  });
  utools.storage.setItem(`${API_KEY_PREFIX}deepseek`, "key");
  const options = { utools, requestJson: async () => response };
  const service = createQuotaService(options);
  const first = await service.refreshProvider("deepseek");
  assert.equal(first.status, "ok");
  assert.equal(first.snapshot.primaryMeterId, "balance-cny");
  assert.deepEqual(first.snapshot.meters.map((m) => [m.id, m.unit, m.remaining]), [
    ["balance-cny", "CNY", 0], ["balance-usd", "USD", 0]
  ]);
  assert.equal(first.currencyOverride, "");
  response.balance_infos.reverse();
  const second = await service.refreshProvider("deepseek");
  assert.deepEqual(second.snapshot, first.snapshot);
  assert.deepEqual((await createQuotaService(options).getProvider("deepseek")).snapshot, first.snapshot);
  response.balance_infos.find((balance) => balance.currency === "USD").total_balance = "2.5";
  const fundedUsd = await service.refreshProvider("deepseek");
  assert.equal(fundedUsd.snapshot.primaryMeterId, "balance-cny");
  assert.deepEqual(fundedUsd.snapshot.meters.map((m) => m.remaining), [0, 2.5]);
  for (const currency of ["CNY", "USD"]) {
    const single = parseOfficialProviderResponse("deepseek-api", {
      balance_infos: [{ currency, total_balance: "1" }]
    }, { currencyOverride: "EUR" });
    assert.equal(single.primaryMeterId, `balance-${currency.toLowerCase()}`);
    assert.equal(single.meters[0].unit, currency);
  }
  assert.throws(() => parseOfficialProviderResponse("deepseek-api", { balance_infos: [] }), /缺少/);
  assert.throws(() => parseOfficialProviderResponse("deepseek-api", {
    balance_infos: [{ currency: "CNY", total_balance: "invalid" }]
  }), /有效数字/);
});

test("retired preset entry points reject input before making any request", async () => {
  let requests = 0;
  for (const officialPresetId of RETIRED) {
    assert.throws(() => normalizeOfficialProviderInput({ officialPresetId, apiKey: "key" }), /不可用/);
    assert.throws(() => parseOfficialProviderResponse(officialPresetId, {}), /不可用/);
    await assert.rejects(executeOfficialProvider(officialPresetId, "key", async () => { requests++; }), /不可用/);
  }
  assert.equal(requests, 0);
});

test("retired accounts survive every refresh ingress unchanged and remain manageable", async () => {
  const utools = createUtoolsMock();
  let requests = 0;
  const service = createQuotaService({ utools, requestJson: async () => {
    requests++;
    throw new Error("No upstream call is allowed for a retired account");
  } });
  for (const id of RETIRED) {
    utools.database.forcePut({
      _id: `${PROVIDER_PREFIX}${id}`, schemaVersion: 2, mode: "official", officialPresetId: id,
      name: `历史 ${id}`, currencyOverride: "USD", manualLimit: 100,
      snapshot: { primaryMeterId: "balance", meters: [projectedMeter()] },
      lastCheckedAt: "2026-07-01T00:00:00.000Z", lastError: "历史错误",
      createdAt: "2026-06-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z"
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
    await assert.rejects(service.testProviderRequest(relayInput({ id: provider.id })), /不是专业模式/);
  }
  assert.deepEqual(await service.refreshAll(), providers);
  assert.deepEqual(await service.refreshDueProviders(), providers);
  const handlers = createMcpHandlers({ quotaService: service, floatingController: {} });
  const manifest = JSON.parse(readFileSync("public/plugin.json", "utf8"));
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, strict: true });
  for (const [name, input] of [
    ["quota_overview", {}], ["quota_health_check", {}],
    ["quota_refresh", { scope: "all" }], ["quota_refresh", { scope: "due" }],
    ["quota_refresh", { scope: "selected", providerIds: RETIRED }],
    ["quota_provider_detail", { providerId: RETIRED[0] }]
  ]) {
    const result = await handlers[name](input);
    const valid = ajv.compile(manifest.tools[name].outputSchema);
    assert.equal(valid(result), true, `${name}: ${ajv.errorsText(valid.errors)}`);
    const batch = result.refresh || result;
    assert.equal(batch.requestedCount, input.scope === "selected" ? RETIRED.length : name === "quota_provider_detail" ? 1 : 0);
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
    _id: `${PROVIDER_PREFIX}retired`, mode: "official", officialPresetId: "openrouter-credits",
    schemaVersion: 2, snapshot: { primaryMeterId: "balance", meters: [projectedMeter({ remaining: 999 })] }
  });
  let requests = 0;
  const service = createQuotaService({ utools, createId: () => "active", requestJson: async () => {
    requests++;
    return { data: { balance: 7, used: 3, limit: 10, unit: "USD" } };
  } });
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

test("legacy professional defaults materialize without replacing saved mappings or request settings", () => {
  for (const [templateId, expectedUsed] of [
    ["openai-usage", "subscription.daily_usage_usd"], ["rate-limits", "rate_limits[0].used"],
    ["custom", ""], ["unknown-template", ""]
  ]) {
    const raw = {
      _id: `${PROVIDER_PREFIX}${templateId}`, mode: "relay", templateId,
      name: "用户的站点名", baseUrl: "https://relay.example.com", requestPath: "/my/quota",
      requestMethod: "POST", authPlacement: "body", requestHeaders: '{"X-Key":"{{token}}"}',
      requestBody: '{"nested":{"token":"{{token}}"}}',
      jsonPaths: { balance: "account.balance", limit: "" }, defaultUnit: "CNY", priceMultiplier: 2,
      snapshot: { primaryMeterId: "balance", meters: [projectedMeter()] }
    };
    const decoded = decodeProviderDocument(raw);
    assert.equal(decoded.jsonPaths.used, expectedUsed);
    assert.equal(decoded.jsonPaths.balance, "account.balance");
    assert.equal(decoded.jsonPaths.limit, "", "an explicit empty path must not receive a template default");
    assert.equal(decoded.lastError, "");
    for (const key of ["name", "requestPath", "requestMethod", "authPlacement", "requestHeaders", "requestBody", "defaultUnit", "priceMultiplier"]) {
      assert.equal(decoded[key], raw[key], key);
    }
    const saved = encodeProviderDocument(decoded);
    assert.equal(saved.templateId, "custom");
    assert.equal(saved.schemaVersion, 2);
    assert.deepEqual(decodeProviderDocument(saved), decoded);
    assert.deepEqual(encodeProviderDocument(saved), saved);
  }
  const legacy = decodeProviderDocument({ mode: "standard", baseUrl: "https://legacy.example.com" });
  assert.equal(legacy.requestPath, "/v1/usage");
  assert.equal(legacy.jsonPaths.limit, "subscription.daily_limit_usd");
  assert.deepEqual(JSON.parse(legacy.requestHeaders), { Authorization: "Bearer {{token}}", Accept: "application/json" });
  assert.equal(decodeProviderDocument({ mode: "advanced" }).jsonPaths.used, "");
});

test("legacy relay list is read-only and save, refresh, reload retain effective configuration", async () => {
  const utools = createUtoolsMock();
  const raw = utools.database.forcePut({
    _id: `${PROVIDER_PREFIX}legacy`, mode: "relay", templateId: "rate-limits", name: "旧站点",
    baseUrl: "https://legacy.example.com", lastBalance: 4, lastUnit: "USD"
  });
  utools.storage.setItem(`${API_KEY_PREFIX}legacy`, "legacy-key");
  const requests = [];
  const settings = { utools, requestJson: async (config) => {
    requests.push(config);
    return { rate_limits: [{ remaining: 8, used: 2, limit: 10, reset_at: "2026-09-30T00:00:00Z" }] };
  } };
  const service = createQuotaService(settings);
  const [old] = await service.listProviders();
  assert.equal(Object.hasOwn(old, "templateId"), false);
  assert.deepEqual(await utools.database.get(raw._id), raw);
  await service.saveProvider({ ...old, apiKey: "" });
  await service.refreshProvider("legacy");
  const reloaded = await createQuotaService(settings).getProvider("legacy");
  assert.deepEqual(reloaded.jsonPaths, old.jsonPaths);
  assert.equal(reloaded.name, "旧站点");
  assert.equal(reloaded.snapshot.meters[0].remaining, 8);
  assert.equal(requests[0].url, "https://legacy.example.com/v1/usage");
  assert.equal(requests[0].headers.Authorization, "Bearer legacy-key");
  assert.equal((await utools.database.get(raw._id)).templateId, "custom");
  assert.equal(utools.storage.getItem(`${API_KEY_PREFIX}legacy`), "legacy-key");
});

test("new professional configuration never takes defaults from a retired template", () => {
  const input = { name: "New", baseUrl: "https://new.example.com", apiKey: "key", templateId: "rate-limits" };
  assert.throws(() => normalizeProviderInput(input), /字段路径/);
  const config = normalizeProviderInput(input, { requireJsonPaths: false });
  assert.deepEqual(config.jsonPaths, { balance: "", used: "", limit: "", resetAt: "", unit: "" });
  assert.equal(Object.hasOwn(config, "templateId"), false);
  assert.equal(config.requestMethod, "GET");
  assert.equal(config.requestPath, "/v1/usage");
  assert.equal(config.defaultUnit, "USD");
  assert.equal(config.priceMultiplier, 1);
  assert.equal(config.refreshIntervalMinutes, 30);
  assert.equal(config.requestBody, "");
  assert.equal(buildProviderRequestConfig(config, "key").headers.Authorization, "Bearer key");
});
