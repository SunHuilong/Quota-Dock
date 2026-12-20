import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createUtoolsMock, projectedMeter, projectedProvider, relayInput, require } from "./helpers.mjs";

const { createLocalStorage, resolveLocalDataDir } = require("../../public/libs/local-storage.js");
const {
  createAlertTracker,
  evaluateProviderAlerts,
  isWithinQuietHours
} = require("../../public/libs/quota-alerts.js");
const { createQuotaService } = require("../../public/libs/quota-service.js");

test("local-storage supports uTools v8 getPluginLocalDataPath and v7 getPath fallback", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "quota-dock-test-"));
  try {
    const v8Dir = resolveLocalDataDir({
      getPluginLocalDataPath: () => join(tmpDir, "v8-data"),
      getPath: () => join(tmpDir, "v7-userData")
    });
    assert.equal(v8Dir, join(tmpDir, "v8-data"));

    const v7Dir = resolveLocalDataDir({
      getPath: (name) => (name === "userData" ? join(tmpDir, "v7-userData") : "")
    });
    assert.equal(v7Dir, join(tmpDir, "v7-userData", "quota-dock-local"));

    const storage = createLocalStorage({ baseDir: join(tmpDir, "store") });
    assert.equal(storage.isPersistent, true);
    assert.deepEqual(storage.readJson("missing.json", { ok: false }), { ok: false });
    assert.equal(storage.writeJson("state.json", { count: 3 }), true);
    assert.deepEqual(storage.readJson("state.json", {}), { count: 3 });
    assert.equal(storage.removeFile("state.json"), true);
    assert.deepEqual(storage.readJson("state.json", { empty: true }), { empty: true });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("heterogeneous-unit safety: defaultRule.remainingBelow only applies to matching-unit meters and never coerces null", () => {
  const provider = projectedProvider({
    id: "multi-unit",
    name: "DeepSeek",
    alertConfig: {
      enabled: true,
      notify: true,
      cooldownMinutes: 240,
      alertOnError: false,
      defaultRule: {
        remainingBelow: 10,
        criticalRemainingBelow: 2,
        remainingPercentBelow: null,
        criticalPercentBelow: null
      },
      meterRules: {
        "balance-usd": {
          remainingBelow: 3,
          criticalRemainingBelow: 1,
          remainingPercentBelow: null,
          criticalPercentBelow: null
        }
      }
    },
    snapshot: {
      primaryMeterId: "balance-cny",
      meters: [
        projectedMeter({ id: "balance-cny", remaining: 8, limit: null, remainingPercent: null, unit: "CNY" }),
        projectedMeter({ id: "balance-usd", remaining: 5, limit: null, remainingPercent: null, unit: "USD" }),
        projectedMeter({ id: "tokens-null", remaining: null, used: 100, limit: null, remainingPercent: null, unit: "次", kind: "quota" })
      ]
    }
  });

  const evaluated = evaluateProviderAlerts(provider, { nowMs: Date.parse("2026-12-16T10:00:00Z") });
  assert.equal(evaluated.alertState, "warning");
  assert.equal(evaluated.activeAlertCount, 1);
  assert.equal(evaluated.alerts[0].meterId, "balance-cny");
  assert.equal(evaluated.alerts[0].code, "low_balance");

  // Even without meterRules["balance-usd"], a different unit (USD vs primary CNY) must NOT inherit 10 CNY!
  const withoutUsdRule = projectedProvider({
    ...provider,
    alertConfig: { ...provider.alertConfig, meterRules: {} }
  });
  const eval2 = evaluateProviderAlerts(withoutUsdRule, { nowMs: Date.parse("2026-12-16T10:00:00Z") });
  assert.equal(eval2.activeAlertCount, 1);
  assert.equal(eval2.alerts[0].meterId, "balance-cny");
});

test("cooldown, critical escalation bypass, 5% hysteresis, reset auto-rearm, snooze, and quiet hours", () => {
  const localStorage = createLocalStorage();
  let nowMs = Date.parse("2026-12-16T10:00:00Z");
  const tracker = createAlertTracker({ localStorage, now: () => nowMs });
  const globalSettings = {
    enabled: false,
    notify: true,
    defaultCooldownMinutes: 240,
    batchAggregate: true,
    quietHours: { enabled: false, start: "23:00", end: "08:00" }
  };

  function makeProvider(remaining, resetAt = "2026-12-16T15:00:00Z") {
    return projectedProvider({
      id: "p1",
      name: "Test API",
      alertConfig: {
        enabled: true,
        notify: true,
        cooldownMinutes: 240,
        alertOnError: false,
        defaultRule: {
          remainingBelow: 10,
          criticalRemainingBelow: 2,
          remainingPercentBelow: null,
          criticalPercentBelow: null
        },
        meterRules: {}
      },
      snapshot: {
        primaryMeterId: "balance",
        meters: [projectedMeter({ id: "balance", remaining, limit: null, remainingPercent: null, unit: "USD", resetAt })]
      }
    });
  }

  // 1. Initial breach -> notifies warning
  let res = tracker.processBatchAlerts([makeProvider(8)], globalSettings);
  assert.equal(res.notifications.length, 1);
  assert.equal(res.notifications[0].severity, "warning");
  assert.match(res.messages[0], /Test API/);

  // 2. Within cooldown (30 min later, still warning) -> suppressed
  nowMs += 30 * 60 * 1000;
  res = tracker.processBatchAlerts([makeProvider(6)], globalSettings);
  assert.equal(res.notifications.length, 0);

  // 3. Escalation to critical -> bypasses cooldown immediately!
  nowMs += 10 * 60 * 1000;
  res = tracker.processBatchAlerts([makeProvider(1.5)], globalSettings);
  assert.equal(res.notifications.length, 1);
  assert.equal(res.notifications[0].severity, "critical");

  // 4. Recovery below 5% hysteresis (10.2 < 10 * 1.05 = 10.5) does NOT clear cooldown
  nowMs += 10 * 60 * 1000;
  tracker.processBatchAlerts([makeProvider(10.2)], globalSettings);
  res = tracker.processBatchAlerts([makeProvider(8)], globalSettings);
  assert.equal(res.notifications.length, 0);

  // 5. Recovery past 5% hysteresis (12 >= 10.5) re-arms alerting!
  nowMs += 10 * 60 * 1000;
  tracker.processBatchAlerts([makeProvider(12)], globalSettings);
  res = tracker.processBatchAlerts([makeProvider(8)], globalSettings);
  assert.equal(res.notifications.length, 1);

  // 6. Reset window rollover auto-rearms even within cooldown!
  nowMs += 10 * 60 * 1000;
  res = tracker.processBatchAlerts([makeProvider(8, "2026-12-16T20:00:00Z")], globalSettings);
  assert.equal(res.notifications.length, 1);

  // 7. Snooze 24h suppresses notification even on critical escalation
  tracker.snoozeProvider("p1", 24);
  nowMs += 10 * 60 * 1000;
  res = tracker.processBatchAlerts([makeProvider(0.5, "2026-12-17T01:00:00Z")], globalSettings);
  assert.equal(res.notifications.length, 0);

  // Clear snooze re-enables
  tracker.clearProviderSnooze("p1");
  nowMs += 250 * 60 * 1000;
  res = tracker.processBatchAlerts([makeProvider(0.5, "2026-12-17T06:00:00Z")], globalSettings);
  assert.equal(res.notifications.length, 1);

  // 8. Quiet hours overnight check (23:00 -> 08:00)
  const lateNight = new Date(2026, 11, 16, 23, 30, 0).getTime();
  const earlyMorning = new Date(2026, 11, 17, 7, 15, 0).getTime();
  const midday = new Date(2026, 11, 17, 12, 0, 0).getTime();
  assert.equal(isWithinQuietHours({ enabled: true, start: "23:00", end: "08:00" }, lateNight), true);
  assert.equal(isWithinQuietHours({ enabled: true, start: "23:00", end: "08:00" }, earlyMorning), true);
  assert.equal(isWithinQuietHours({ enabled: true, start: "23:00", end: "08:00" }, midday), false);
});

test("refreshBatch consolidates multiple simultaneous low-quota alerts into 1 OS notification", async () => {
  const utools = createUtoolsMock();
  const localStorage = createLocalStorage();
  let nextId = 1;
  const service = createQuotaService({
    utools,
    localStorage,
    createId: () => `batch-p-${nextId++}`,
    requestJson: async () => ({ data: { balance: 3, used: 97, limit: 100, unit: "USD" } })
  });

  await service.saveProvider(
    relayInput({
      name: "Site A",
      alertConfig: { enabled: true, notify: true, defaultRule: { remainingBelow: 10 } }
    })
  );
  await service.saveProvider(
    relayInput({
      name: "Site B",
      alertConfig: { enabled: true, notify: true, defaultRule: { remainingBelow: 10 } }
    })
  );

  await service.refreshAll();
  assert.equal(utools.notifications.length, 1);
  assert.equal(utools.notifications[0].clickFeatureCode, "quota-inquiry");
  assert.match(utools.notifications[0].body, /2 项/);
  assert.match(utools.notifications[0].body, /Site A/);
  assert.match(utools.notifications[0].body, /Site B/);

  // Focus intent written for clicking notification
  const intent = service.consumeFocusIntent();
  assert.equal(intent.filter, "alerts");
  assert.equal(service.consumeFocusIntent(), null);
});
