import assert from "node:assert/strict";
import test from "node:test";
import { require } from "./helpers.mjs";

const {
  INVALID_SNAPSHOT_MESSAGE,
  LEGACY_INVALID_MESSAGE,
  PROVIDER_SCHEMA_VERSION,
  decodeProviderDocument,
  encodeProviderDocument
} = require("../../public/libs/provider-document.js");

const LEGACY_FIELDS = [
  "lastPrimaryMeterId",
  "lastMeters",
  "lastBalance",
  "lastUsed",
  "lastLimit",
  "lastResetAt",
  "lastUnit",
  "lastIsValid",
  "isValid",
  "requestPath",
  "requestMethod",
  "authPlacement",
  "requestHeaders",
  "requestBody",
  "jsonPaths",
  "templateId"
];

test("v0 scalar documents migrate lazily to v3 without mirror or arbitrary request fields", () => {
  const decoded = decodeProviderDocument({
    _id: "quota-provider/v0",
    _rev: "1-old",
    mode: "standard",
    name: "Legacy relay",
    baseUrl: "https://relay.example.com",
    lastBalance: 66,
    lastUsed: 34,
    lastLimit: 100,
    lastUnit: "CNY",
    lastResetAt: "2026-08-17T00:00:00Z",
    lastIsValid: false,
    createdAt: "2026-01-01T00:00:00Z"
  });

  assert.equal(decoded.schemaVersion, 3);
  assert.equal(decoded.mode, "relay");
  assert.equal(decoded.relayPresetId, "");
  assert.equal(decoded.snapshot.meters[0].remaining, 66);
  assert.equal(decoded.snapshot.meters[0].unit, "CNY");
  assert.equal(decoded.alertConfig.enabled, false);
  assert.match(decoded.lastError, new RegExp(LEGACY_INVALID_MESSAGE));

  const encoded = encodeProviderDocument(decoded, { includeRuntimeCache: true });
  assert.equal(encoded.schemaVersion, PROVIDER_SCHEMA_VERSION);
  assert.equal(encoded.snapshot.meters[0].remaining, 66);
  for (const field of LEGACY_FIELDS) {
    assert.equal(Object.hasOwn(encoded, field), false, field);
  }
});

test("v2/v3 relay documents decode relayPresetId cleanly and default encoding excludes runtime cache", () => {
  const decoded = decodeProviderDocument({
    _id: "quota-provider/v2-relay",
    _rev: "2-sync",
    schemaVersion: 2,
    mode: "relay",
    relayPresetId: "sub2api",
    name: "Sub2API Relay",
    baseUrl: "https://relay.example.com",
    snapshot: {
      primaryMeterId: "balance",
      meters: [{ id: "balance", label: "可用额度", kind: "balance", remaining: 18, used: null, limit: null, unit: "USD", resetAt: null, aggregate: true }]
    },
    lastCheckedAt: "2026-08-16T00:00:00Z",
    createdAt: "2026-08-01T00:00:00Z"
  });

  assert.equal(decoded.schemaVersion, 3);
  assert.equal(decoded.relayPresetId, "sub2api");
  assert.equal(decoded.alertConfig.enabled, false);
  assert.equal(decoded.sortOrder, null);
  assert.equal(decoded.group, "");

  // Default encoding writes pure configuration only (no snapshot/lastCheckedAt/lastError).
  const encodedPure = encodeProviderDocument(decoded);
  assert.equal(encodedPure.schemaVersion, 3);
  assert.equal(encodedPure.relayPresetId, "sub2api");
  assert.equal(Object.hasOwn(encodedPure, "snapshot"), false);
  assert.equal(Object.hasOwn(encodedPure, "lastCheckedAt"), false);
  assert.equal(Object.hasOwn(encodedPure, "lastError"), false);
});

test("total decoder handles corrupt manualLimit, priceMultiplier, and non-numeric booleans without throwing", () => {
  const corrupt = decodeProviderDocument({
    _id: "quota-provider/corrupt",
    schemaVersion: 3,
    mode: "relay",
    manualLimit: -5,
    priceMultiplier: false,
    sortOrder: true
  });
  assert.equal(corrupt.relayPresetId, "");
  assert.equal(corrupt.manualLimit, null);
  assert.equal(corrupt.priceMultiplier, 1);
  assert.equal(corrupt.sortOrder, null);
});

test("advanced maps to relay while v1 meters remain authoritative", () => {
  const decoded = decodeProviderDocument({
    _id: "quota-provider/v1",
    mode: "advanced",
    name: "Advanced legacy",
    baseUrl: "https://relay.example.com",
    lastPrimaryMeterId: "tokens",
    lastMeters: [
      { id: "tokens", label: "Tokens", kind: "quota", remaining: 40, used: 60, limit: 100, unit: "Tokens" }
    ],
    lastBalance: 999,
    lastLimit: 1000,
    lastUnit: "USD"
  });
  assert.equal(decoded.mode, "relay");
  assert.equal(decoded.relayPresetId, "");
  assert.equal(decoded.snapshot.primaryMeterId, "tokens");
  assert.equal(decoded.snapshot.meters[0].remaining, 40);
});

test("damaged v1 meters recover from scalars but damaged v2/v3 snapshots never do", () => {
  const damagedV1 = decodeProviderDocument({
    _id: "quota-provider/damaged-v1",
    mode: "relay",
    lastMeters: [{ id: "broken", remaining: null, used: null, limit: 100 }],
    lastBalance: 12,
    lastLimit: 20,
    lastUnit: "USD"
  });
  assert.equal(damagedV1.snapshot.meters[0].remaining, 12);

  for (const version of [2, 3]) {
    const damaged = decodeProviderDocument({
      _id: `quota-provider/damaged-v${version}`,
      schemaVersion: version,
      mode: "relay",
      snapshot: { primaryMeterId: "broken", meters: [{ id: "broken", remaining: null, used: null }] },
      lastBalance: 99,
      lastLimit: 100,
      lastUnit: "USD"
    });
    assert.equal(damaged.snapshot, null);
    assert.match(damaged.lastError, new RegExp(INVALID_SNAPSHOT_MESSAGE));
  }
});

test("unknown official presets and historical snapshots survive repeated migration when preserving cache", () => {
  const decoded = decodeProviderDocument({
    _id: "quota-provider/unknown-official",
    _rev: "4-cloud",
    mode: "official",
    officialPresetId: "retired-provider",
    name: "Retired provider",
    currencyOverride: "EUR",
    lastMeters: [
      { id: "balance", label: "Balance", kind: "balance", remaining: 5, used: null, limit: null, unit: "EUR" }
    ],
    lastPrimaryMeterId: "balance",
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z"
  });
  const firstWrite = encodeProviderDocument(decoded, { includeRuntimeCache: true });
  const secondWrite = encodeProviderDocument(decodeProviderDocument(firstWrite), { includeRuntimeCache: true });

  assert.equal(firstWrite.officialPresetId, "retired-provider");
  assert.equal(decoded.lastError, "");
  assert.equal(firstWrite.snapshot.meters[0].remaining, 5);
  assert.equal(firstWrite._id, "quota-provider/unknown-official");
  assert.equal(firstWrite._rev, "4-cloud");
  assert.deepEqual(secondWrite, firstWrite);
});

test("v3 encoder whitelists pure config fields and strips secrets, runtime telemetry, and legacy custom request fields", () => {
  const encoded = encodeProviderDocument({
    _id: "quota-provider/new",
    schemaVersion: 3,
    mode: "relay",
    relayPresetId: "sub2api",
    name: "New",
    baseUrl: "https://relay.example.com",
    currencyOverride: "cny",
    defaultUnit: "USD",
    priceMultiplier: 1,
    refreshIntervalMinutes: 30,
    showInFloatingWindow: true,
    sortOrder: 2,
    group: "工作",
    alertConfig: {
      enabled: true,
      notify: true,
      cooldownMinutes: 120,
      defaultRule: { remainingBelow: 5, remainingPercentBelow: 15 }
    },
    snapshot: { primaryMeterId: "balance", meters: [{ id: "balance", remaining: 5 }] },
    lastCheckedAt: "2026-08-16T00:00:00Z",
    lastError: "old error",
    createdAt: "2026-08-16T00:00:00Z",
    updatedAt: "2026-08-16T00:00:00Z",
    apiKey: "must-not-persist",
    secondaryCredential: "must-not-persist-2",
    credentials: { primary: "nope", secondary: "nope" },
    requestConfig: { secret: true },
    requestHeaders: '{"Authorization":"Bearer sk"}',
    requestBody: '{"token":"sk"}',
    requestPath: "/custom",
    requestMethod: "POST",
    authPlacement: "header",
    jsonPaths: { balance: "data.balance" },
    usageTrend: { delta24h: 1 },
    alerts: [{ code: "low_balance" }],
    lastBalance: 10
  });
  assert.equal(encoded.schemaVersion, 3);
  assert.equal(encoded.relayPresetId, "sub2api");
  assert.equal(encoded.currencyOverride, "CNY");
  assert.equal(encoded.sortOrder, 2);
  assert.equal(encoded.group, "工作");
  assert.equal(encoded.alertConfig.enabled, true);
  assert.equal(encoded.alertConfig.defaultRule.remainingBelow, 5);
  for (const forbidden of [
    "apiKey",
    "secondaryCredential",
    "credentials",
    "requestConfig",
    "requestHeaders",
    "requestBody",
    "requestPath",
    "requestMethod",
    "authPlacement",
    "jsonPaths",
    "usageTrend",
    "alerts",
    "lastBalance",
    "snapshot",
    "lastCheckedAt",
    "lastError"
  ]) {
    assert.equal(Object.hasOwn(encoded, forbidden), false, forbidden);
  }
});
