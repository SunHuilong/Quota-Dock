"use strict";

const { getPrimaryQuotaMeter } = require("./quota-core.js");

const USAGE_HISTORY_FILE = "usage-history.json";
const USAGE_HISTORY_VERSION = 1;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DEDUPE_INTERVAL_MS = 5 * 60 * 1000;
const MAX_SAMPLES_PER_PROVIDER = 1000;
const MAX_RUNWAY_DAYS = 3650;

function finiteNumberOrNull(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return null;
  }
  if (typeof value === "string" && !value.trim()) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function roundTo(value, decimals) {
  if (!Number.isFinite(value)) {
    return null;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeUnit(value) {
  return String(value || "USD").trim().toUpperCase() || "USD";
}

function stepConsumption(prev, curr, kind) {
  if (!prev || !curr || curr.t <= prev.t) {
    return 0;
  }

  // Balance meters: remaining drop = consumption; remaining jump = recharge/grant (ignored!).
  if (kind === "balance" && prev.r !== null && curr.r !== null) {
    return curr.r < prev.r ? prev.r - curr.r : 0;
  }

  // Quota / spend meters: prefer monotonic `used` counter, handling reset window rollovers cleanly.
  if (prev.u !== null && curr.u !== null) {
    const resetChanged = Boolean(curr.rst && prev.rst && curr.rst !== prev.rst);
    if (resetChanged) {
      return curr.u > 0 ? curr.u : 0;
    }
    if (curr.u >= prev.u) {
      return curr.u - prev.u;
    }
    // Counter dropped without explicit resetAt change (silent window reset or adjustment).
    return curr.u > 0 ? curr.u : 0;
  }

  // Fallback to remaining drop (still recharge/reset-safe).
  if (prev.r !== null && curr.r !== null) {
    return curr.r < prev.r ? prev.r - curr.r : 0;
  }

  return 0;
}

function computeWindowDelta(samples, kind, windowStartMs) {
  if (!Array.isArray(samples) || samples.length < 2) {
    return { delta: null, spanMs: 0, pairCount: 0 };
  }

  // Include the last sample strictly before windowStartMs as baseline anchor if available.
  let startIndex = samples.findIndex((sample) => sample.t >= windowStartMs);
  if (startIndex === -1) {
    return { delta: null, spanMs: 0, pairCount: 0 };
  }
  if (startIndex > 0) {
    startIndex -= 1;
  }

  const slice = samples.slice(startIndex);
  if (slice.length < 2) {
    return { delta: null, spanMs: 0, pairCount: 0 };
  }

  let total = 0;
  let pairCount = 0;
  for (let i = 1; i < slice.length; i += 1) {
    const prev = slice[i - 1];
    const curr = slice[i];
    if (curr.t < windowStartMs) {
      continue;
    }
    const step = stepConsumption(prev, curr, kind);
    if (prev.t < windowStartMs && curr.t > prev.t) {
      // Prorate only the portion inside [windowStartMs, curr.t].
      const overlapRatio = (curr.t - windowStartMs) / (curr.t - prev.t);
      total += step * Math.max(0, Math.min(1, overlapRatio));
    } else {
      total += step;
    }
    pairCount += 1;
  }

  const effectiveStart = Math.max(windowStartMs, slice[0].t);
  const effectiveEnd = slice[slice.length - 1].t;
  const spanMs = Math.max(0, effectiveEnd - effectiveStart);

  return {
    delta: pairCount > 0 ? roundTo(total, 4) : null,
    spanMs,
    pairCount
  };
}

function computeSeriesTrend(series, currentMeter, nowMs) {
  if (!series || !Array.isArray(series.samples) || !series.samples.length) {
    return null;
  }

  const meter = currentMeter || null;
  const currentUnit = meter ? normalizeUnit(meter.unit) : normalizeUnit(series.unit);
  if (meter && (series.meterId !== meter.id || normalizeUnit(series.unit) !== currentUnit)) {
    return null;
  }

  const cutoff = nowMs - RETENTION_MS;
  const samples = series.samples
    .filter((sample) => sample && Number.isFinite(sample.t) && sample.t >= cutoff && sample.t <= nowMs + 60_000)
    .sort((a, b) => a.t - b.t);

  if (!samples.length) {
    return null;
  }

  const kind = series.kind || (meter && meter.kind) || "balance";
  const latest = samples[samples.length - 1];
  const win24 = computeWindowDelta(samples, kind, nowMs - DAY_MS);
  const win7d = computeWindowDelta(samples, kind, nowMs - 7 * DAY_MS);

  let dailyBurnRate = null;
  if (win7d.delta !== null && win7d.spanMs >= DAY_MS) {
    dailyBurnRate = roundTo(win7d.delta / (win7d.spanMs / DAY_MS), 4);
  } else if (win24.delta !== null && win24.spanMs >= HOUR_MS) {
    dailyBurnRate = roundTo((win24.delta / win24.spanMs) * DAY_MS, 4);
  } else if (win7d.delta !== null && win7d.spanMs >= HOUR_MS) {
    dailyBurnRate = roundTo((win7d.delta / win7d.spanMs) * DAY_MS, 4);
  }

  const currentRemaining =
    meter && finiteNumberOrNull(meter.remaining) !== null
      ? finiteNumberOrNull(meter.remaining)
      : latest.r;

  let estimatedRunwayDays = null;
  if (currentRemaining !== null && dailyBurnRate !== null && dailyBurnRate > 0) {
    estimatedRunwayDays =
      currentRemaining <= 0
        ? 0
        : Math.min(MAX_RUNWAY_DAYS, roundTo(currentRemaining / dailyBurnRate, 1));
  }

  return {
    delta24h: win24.delta,
    delta7d: win7d.delta,
    dailyBurnRate,
    estimatedRunwayDays,
    unit: currentUnit,
    sampleCount: samples.length,
    updatedAt: new Date(latest.t).toISOString()
  };
}

function createUsageHistoryStore(options) {
  const settings = options || {};
  const localStorage = settings.localStorage;
  const now = typeof settings.now === "function" ? settings.now : () => Date.now();

  function emptyStore() {
    return { version: USAGE_HISTORY_VERSION, providers: {} };
  }

  function readStore() {
    if (!localStorage) {
      return emptyStore();
    }
    const raw = localStorage.readJson(USAGE_HISTORY_FILE, emptyStore());
    if (!raw || typeof raw !== "object" || !raw.providers || typeof raw.providers !== "object") {
      return emptyStore();
    }
    return raw;
  }

  function writeStore(data) {
    if (localStorage) {
      localStorage.writeJson(USAGE_HISTORY_FILE, data);
    }
  }

  function recordProviderSnapshot(provider, timestampMs) {
    if (!provider || !provider.id || provider.status !== "ok" || !provider.snapshot) {
      return null;
    }

    const primary = getPrimaryQuotaMeter(provider.snapshot);
    if (!primary) {
      return null;
    }

    const r = finiteNumberOrNull(primary.remaining);
    const u = finiteNumberOrNull(primary.used);
    const l = finiteNumberOrNull(primary.limit);
    if (r === null && u === null) {
      return null;
    }

    const currentMs = Number.isFinite(Number(timestampMs)) ? Number(timestampMs) : now();
    const unit = normalizeUnit(primary.unit);
    const kind = primary.kind || "balance";
    const rst = primary.resetAt ? String(primary.resetAt) : null;

    const store = readStore();
    let series = store.providers[provider.id];

    if (!series || series.meterId !== primary.id || normalizeUnit(series.unit) !== unit) {
      series = {
        meterId: primary.id,
        unit,
        kind,
        samples: []
      };
    }

    const cutoff = currentMs - RETENTION_MS;
    const pruned = (Array.isArray(series.samples) ? series.samples : []).filter(
      (sample) => sample && Number.isFinite(sample.t) && sample.t >= cutoff
    );

    const last = pruned[pruned.length - 1];
    const isDuplicateBurst =
      last &&
      currentMs >= last.t &&
      currentMs - last.t < DEDUPE_INTERVAL_MS &&
      last.r === r &&
      last.u === u &&
      last.l === l &&
      last.rst === rst;

    if (isDuplicateBurst) {
      last.t = currentMs;
    } else if (!last || currentMs >= last.t) {
      pruned.push({ t: currentMs, r, u, l, rst });
    }

    if (pruned.length > MAX_SAMPLES_PER_PROVIDER) {
      pruned.splice(0, pruned.length - MAX_SAMPLES_PER_PROVIDER);
    }

    series.kind = kind;
    series.samples = pruned;
    store.providers[provider.id] = series;
    writeStore(store);

    return computeSeriesTrend(series, primary, currentMs);
  }

  function getUsageTrend(provider, timestampMs) {
    if (!provider || !provider.id || provider.status === "unavailable") {
      return null;
    }
    const primary = provider.snapshot ? getPrimaryQuotaMeter(provider.snapshot) : null;
    if (!primary) {
      return null;
    }
    const store = readStore();
    const series = store.providers[provider.id];
    if (!series) {
      return null;
    }
    const currentMs = Number.isFinite(Number(timestampMs)) ? Number(timestampMs) : now();
    return computeSeriesTrend(series, primary, currentMs);
  }

  function getProviderSamples(providerId) {
    const store = readStore();
    const series = store.providers[String(providerId || "").trim()];
    return series && Array.isArray(series.samples) ? series.samples : [];
  }

  function deleteProviderHistory(providerId) {
    const id = String(providerId || "").trim();
    if (!id) {
      return false;
    }
    const store = readStore();
    if (!Object.prototype.hasOwnProperty.call(store.providers, id)) {
      return false;
    }
    delete store.providers[id];
    writeStore(store);
    return true;
  }

  return {
    recordProviderSnapshot,
    getUsageTrend,
    getProviderSamples,
    deleteProviderHistory
  };
}

module.exports = {
  USAGE_HISTORY_FILE,
  RETENTION_MS,
  stepConsumption,
  computeSeriesTrend,
  createUsageHistoryStore
};
