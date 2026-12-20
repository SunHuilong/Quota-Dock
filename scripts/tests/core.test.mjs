import assert from "node:assert/strict";
import test from "node:test";
import { require } from "./helpers.mjs";

const core = require("../../public/libs/quota-core.js");

test("core normalizes URLs, modes, enforces default HTTPS for non-local hosts, and rejects invalid schemes or credentials", () => {
  assert.equal(core.normalizeBaseUrl("https://example.com///"), "https://example.com");
  assert.equal(core.normalizeBaseUrl("http://127.0.0.1:8080/sub?a=1#frag"), "http://127.0.0.1:8080/sub");
  assert.equal(core.normalizeBaseUrl("http://localhost:3000/"), "http://localhost:3000");
  assert.equal(core.normalizeBaseUrl("http://api.localhost:3000/"), "http://api.localhost:3000");
  assert.equal(core.normalizeBaseUrl("http://[::1]:8080/"), "http://[::1]:8080");
  assert.equal(core.isLoopbackHostname("localhost"), true);
  assert.equal(core.isLoopbackHostname("127.0.0.1"), true);
  assert.equal(core.isLoopbackHostname("[::1]"), true);
  assert.equal(core.isLoopbackHostname("localhost.evil.com"), false);
  assert.equal(core.isLoopbackHostname("127.0.0.1.evil.com"), false);
  assert.equal(core.isLoopbackHostname("192.168.1.10"), false);
  assert.equal(core.isNonLocalHttpUrl("http://192.168.1.10:3000"), true);
  assert.equal(core.isNonLocalHttpUrl("http://127.0.0.1:3000"), false);
  assert.equal(core.isNonLocalHttpUrl("https://192.168.1.10:3000"), false);
  assert.throws(() => core.normalizeBaseUrl("http://example.com"), /HTTPS/);
  assert.throws(() => core.normalizeBaseUrl("http://192.168.1.10:3000"), /HTTPS/);
  assert.throws(() => core.normalizeBaseUrl("http://localhost.evil.com"), /HTTPS/);
  assert.throws(() => core.normalizeBaseUrl("http://127.0.0.1.evil.com"), /HTTPS/);
  assert.equal(
    core.normalizeBaseUrl("http://192.168.1.10:3000/", { allowInsecureHttp: true }),
    "http://192.168.1.10:3000"
  );
  assert.throws(() => core.normalizeBaseUrl("file:///etc/passwd"), /http 或 https/);
  assert.throws(() => core.normalizeBaseUrl("https://user:pass@example.com"), /用户名或密码/);
  assert.equal(core.normalizeProviderMode(undefined), "relay");
  assert.equal(core.normalizeProviderMode("official"), "official");
  assert.throws(() => core.normalizeProviderMode("standard"), /relay 或 official/);
  assert.throws(() => core.normalizeProviderMode("advanced"), /relay 或 official/);
});

test("quota projection owns primary meter, derives secondary meters, and enforces remaining percentage rules", () => {
  const snapshot = core.normalizeQuotaSnapshot(
    {
      primaryMeterId: "quota",
      meters: [
        { id: "quota", remaining: null, used: 75, limit: 100, unit: "tokens", kind: "quota" },
        { id: "quota", remaining: 150, used: null, limit: 100, unit: "USD" },
        { id: "secondary-derived", remaining: null, used: 30, limit: 100, unit: "次", kind: "quota" }
      ]
    },
    { defaultUnit: "USD" }
  );
  assert.equal(snapshot.primaryMeterId, "quota");
  assert.equal(snapshot.meters[1].id, "quota-2");
  assert.equal(snapshot.meters[0].remaining, 25);
  assert.equal(snapshot.meters[1].used, 0);
  assert.equal(snapshot.meters[2].remaining, 70);

  const projected = core.projectQuotaSnapshot(snapshot, { defaultUnit: "USD" });
  assert.equal(projected.meters[0].remainingPercent, 25);
  assert.equal(projected.meters[1].remainingPercent, 100);
  assert.equal(projected.meters[2].remainingPercent, 70);
  assert.equal(core.meterRemainingPercent({ remaining: -2, used: null, limit: 10 }), 0);
  assert.equal(core.meterRemainingPercent({ remaining: null, used: 90, limit: 100 }), 10);
  assert.equal(core.meterRemainingPercent({ remaining: 1, used: null, limit: null }), null);
  assert.equal(core.getPrimaryQuotaMeter(projected).id, "quota");
});

test("provider status respects credentialConfigured, unavailable relay/official flags, and runtime precedence", () => {
  const configured = {
    mode: "relay",
    hasApiKey: true,
    officialPresetAvailable: true,
    relayPresetAvailable: true
  };
  assert.equal(core.getProviderStatus({ ...configured, lastCheckedAt: null, lastError: "" }), "pending");
  assert.equal(core.getProviderStatus({ ...configured, hasApiKey: false }), "unconfigured");
  assert.equal(
    core.getProviderStatus({ ...configured, hasApiKey: true, credentialConfigured: false }),
    "unconfigured"
  );
  assert.equal(core.getProviderStatus({ ...configured, lastCheckedAt: "2026-08-16", lastError: "boom" }), "error");
  assert.equal(core.getProviderStatus({ ...configured, lastCheckedAt: "2026-08-16", lastError: "" }), "ok");
  assert.equal(
    core.getProviderStatus({ ...configured, relayPresetAvailable: false }),
    "unavailable"
  );
  assert.equal(
    core.getProviderStatus({ ...configured, mode: "official", officialPresetAvailable: false }),
    "unavailable"
  );
});

test("getJsonPathValue blocks prototype traversal and handles array paths", () => {
  assert.equal(core.getJsonPathValue({ a: [{ b: 3 }] }, "a[0].b"), 3);
  assert.equal(core.getJsonPathValue({ a: 1 }, "toString"), undefined);
  assert.equal(core.getJsonPathValue({ a: 1 }, "constructor.name"), undefined);
  assert.equal(core.getJsonPathValue({ a: 1 }, "__proto__"), undefined);
});

test("strict numeric coercion rejects booleans and arrays across core helpers", () => {
  assert.throws(() => core.normalizeManualLimit(true), /大于 0/);
  assert.throws(() => core.normalizeManualLimit([]), /大于 0/);
  assert.throws(() => core.normalizePriceMultiplier(false), /大于 0/);
  assert.throws(() => core.normalizePriceMultiplier([1]), /大于 0/);
  assert.equal(core.clampRefreshInterval(false), core.DEFAULT_REFRESH_MINUTES);
  assert.equal(core.clampRefreshInterval([]), core.DEFAULT_REFRESH_MINUTES);
  const meter = core.normalizeQuotaMeter({ remaining: false, used: [], limit: true }, 0, "USD");
  assert.equal(meter.remaining, null);
  assert.equal(meter.used, null);
  assert.equal(meter.limit, null);
});

test("refresh due logic respects interval and failed checks", () => {
  const now = Date.parse("2026-08-16T02:00:00.000Z");
  assert.equal(core.shouldRefreshProvider({ lastCheckedAt: null, refreshIntervalMinutes: 30 }, now), true);
  assert.equal(
    core.shouldRefreshProvider(
      { lastCheckedAt: "2026-08-16T01:45:00.000Z", refreshIntervalMinutes: 30 },
      now
    ),
    false
  );
  assert.equal(
    core.shouldRefreshProvider(
      { lastCheckedAt: "2026-08-16T01:00:00.000Z", refreshIntervalMinutes: 30 },
      now
    ),
    true
  );
});
