import assert from "node:assert/strict";
import test from "node:test";
import { createUtoolsMock, projectedMeter, projectedProvider, relayInput, require } from "./helpers.mjs";

const { createLocalStorage } = require("../../public/libs/local-storage.js");
const { createUsageHistoryStore } = require("../../public/libs/usage-history.js");
const { createQuotaService } = require("../../public/libs/quota-service.js");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

test("usage-history computes recharge-safe 24h/7d delta, burn rate, runway, and prunes >30d samples", () => {
  const localStorage = createLocalStorage();
  const start = Date.parse("2026-11-01T00:00:00Z");
  let currentMs = start;
  const history = createUsageHistoryStore({ localStorage, now: () => currentMs });

  const makeBalance = (remaining) =>
    projectedProvider({
      id: "deepseek",
      status: "ok",
      snapshot: {
        primaryMeterId: "balance",
        meters: [projectedMeter({ id: "balance", kind: "balance", remaining, used: null, limit: null, unit: "CNY" })]
      }
    });

  // Old sample 35 days before final timestamp (should be pruned)
  history.recordProviderSnapshot(makeBalance(200), start);

  // Move to Dec 10 (39 days later) -> prunes Nov 1 sample
  const t0 = start + 39 * DAY_MS;
  history.recordProviderSnapshot(makeBalance(100), t0);
  // Day 1: spend 10 CNY (100 -> 90)
  history.recordProviderSnapshot(makeBalance(90), t0 + 1 * DAY_MS);
  // Day 2: user RECHARGES +50 CNY (90 -> 140) -> MUST count as 0 spend!
  history.recordProviderSnapshot(makeBalance(140), t0 + 2 * DAY_MS);
  // Day 3: spend 10 CNY (140 -> 130)
  history.recordProviderSnapshot(makeBalance(130), t0 + 3 * DAY_MS);
  // Day 4: spend 20 CNY (130 -> 110)
  currentMs = t0 + 4 * DAY_MS;
  const trend = history.recordProviderSnapshot(makeBalance(110), currentMs);

  // Old Nov 1 sample was pruned; 5 samples remain
  assert.equal(history.getProviderSamples("deepseek").length, 5);
  assert.equal(trend.unit, "CNY");
  assert.equal(trend.delta24h, 20);
  // 4-day total consumption = 10 + 0 (recharge ignored!) + 10 + 20 = 40 CNY
  assert.equal(trend.delta7d, 40);
  // Burn rate = 40 / 4 days = 10 CNY/day
  assert.equal(trend.dailyBurnRate, 10);
  // Runway = 110 / 10 = 11 days
  assert.equal(trend.estimatedRunwayDays, 11);
});

test("usage-history handles quota reset window rollovers cleanly", () => {
  const localStorage = createLocalStorage();
  const t0 = Date.parse("2026-12-15T00:00:00Z");
  const history = createUsageHistoryStore({ localStorage, now: () => t0 + 12 * HOUR_MS });

  const makePlan = (used, resetAt) =>
    projectedProvider({
      id: "plan-1",
      status: "ok",
      snapshot: {
        primaryMeterId: "quota-5h",
        meters: [
          projectedMeter({
            id: "quota-5h",
            kind: "quota",
            remaining: 100 - used,
            used,
            limit: 100,
            unit: "%",
            resetAt
          })
        ]
      }
    });

  history.recordProviderSnapshot(makePlan(20, "2026-12-15T05:00:00Z"), t0);
  history.recordProviderSnapshot(makePlan(60, "2026-12-15T05:00:00Z"), t0 + 4 * HOUR_MS); // +40
  // Window resets, then uses 15% in new window -> +15 (total 55 in 12h)
  const trend = history.recordProviderSnapshot(makePlan(15, "2026-12-15T10:00:00Z"), t0 + 12 * HOUR_MS);

  assert.equal(trend.delta24h, 55);
  assert.equal(trend.dailyBurnRate, 110);
  assert.equal(trend.estimatedRunwayDays, 0.8);
});

test("quotaService records local usage history on refresh and cleans it up on delete (never written to synced db)", async () => {
  const utools = createUtoolsMock();
  const localStorage = createLocalStorage();
  let nowMs = Date.parse("2026-12-15T00:00:00Z");
  let balance = 50;

  const service = createQuotaService({
    utools,
    localStorage,
    now: () => nowMs,
    createId: () => "trend-site",
    requestJson: async () => ({ data: { balance, unit: "USD" } })
  });

  await service.saveProvider(relayInput({ name: "Trend Site" }));
  await service.refreshProvider("trend-site");

  nowMs += 12 * HOUR_MS;
  balance = 45;
  const second = await service.refreshProvider("trend-site");
  assert.ok(second.usageTrend);
  assert.equal(second.usageTrend.delta24h, 5);
  assert.equal(second.usageTrend.dailyBurnRate, 10);
  assert.equal(second.usageTrend.estimatedRunwayDays, 4.5);

  // Synced CouchDB doc MUST NOT contain usageTrend or samples
  const rawDoc = await utools.database.get("quota-provider/trend-site");
  assert.equal(Object.hasOwn(rawDoc, "usageTrend"), false);

  await service.deleteProvider("trend-site");
  assert.deepEqual(service.getUsageHistory("trend-site"), []);
});
