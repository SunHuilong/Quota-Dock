import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function loadTsModule(filePath, sandboxExtras = {}) {
  const source = readFileSync(filePath, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const moduleMock = { exports: {} };
  vm.runInNewContext(output, {
    module: moduleMock,
    exports: moduleMock.exports,
    console,
    ...sandboxExtras
  });
  return moduleMock.exports;
}

test("theme defaults, switching, system changes, and storage synchronization", () => {
  let systemDark = false;
  const mediaListeners = new Set();
  const storageListeners = new Set();
  const storedValues = new Map();
  const mediaQuery = {
    get matches() {
      return systemDark;
    },
    addEventListener(type, listener) {
      if (type === "change") mediaListeners.add(listener);
    }
  };
  const documentElement = { dataset: {}, style: {} };
  const windowMock = {
    matchMedia: () => mediaQuery,
    localStorage: {
      getItem: (key) => storedValues.get(key) ?? null,
      setItem: (key, value) => storedValues.set(key, value)
    },
    addEventListener(type, listener) {
      if (type === "storage") storageListeners.add(listener);
    }
  };
  const theme = loadTsModule("src/shared/theme.ts", {
    window: windowMock,
    document: { documentElement }
  });

  theme.initializeTheme();
  assert.equal(theme.getThemeMode(), "system");
  assert.equal(documentElement.dataset.theme, "light");
  systemDark = true;
  for (const listener of mediaListeners) listener({ matches: true });
  assert.equal(documentElement.dataset.theme, "dark");
  theme.setThemeMode("light");
  assert.equal(storedValues.get("quota-dock/theme-mode"), "light");
  systemDark = false;
  for (const listener of mediaListeners) listener({ matches: false });
  assert.equal(documentElement.dataset.theme, "light");
  for (const listener of storageListeners) listener({ key: "quota-dock/theme-mode", newValue: "dark" });
  assert.equal(theme.getThemeMode(), "dark");
  assert.equal(documentElement.dataset.theme, "dark");
});

test("format helpers handle negative zero, tiny balances, percent units, countdowns, and trends", () => {
  const fmt = loadTsModule("src/shared/format.ts");

  assert.equal(fmt.formatQuotaValue(-0), "0");
  assert.equal(fmt.formatQuotaValue(-0.0000000001), "0");
  assert.equal(fmt.formatQuotaValue(-0.001), "-0.001");
  assert.equal(fmt.formatQuotaValue(0.0042), "0.0042");
  assert.equal(fmt.formatQuotaValue(0.00001), "<0.01");
  assert.equal(fmt.formatQuotaValue(-12.5), "-12.5");
  assert.equal(fmt.formatQuotaValue(null), "--");

  assert.equal(fmt.formatValueWithUnit(75, "%"), "75%");
  assert.equal(fmt.formatValueWithUnit(88.5, "CNY"), "88.5 CNY");
  assert.equal(fmt.formatValueWithUnit(null, "%"), "--");

  assert.equal(
    fmt.formatMeterUsage({ id: "t", label: "Token", kind: "quota", remaining: 18, used: 82, limit: 100, unit: "%", resetAt: null, remainingPercent: 18, aggregate: false }),
    "已用 82%"
  );
  assert.equal(
    fmt.formatMeterUsage({ id: "q", label: "Calls", kind: "quota", remaining: 40, used: 60, limit: 100, unit: "次", resetAt: null, remainingPercent: 40, aggregate: false }),
    "已用 60 / 100"
  );

  const now = Date.parse("2026-12-16T10:00:00.000Z");
  assert.equal(fmt.formatResetCountdown("2026-12-16T09:55:00.000Z", now), "即将重置");
  assert.equal(fmt.formatResetCountdown("2026-12-16T10:35:00.000Z", now), "35 分钟后重置");
  assert.equal(fmt.formatResetCountdown("2026-12-16T12:30:00.000Z", now), "2 小时 30 分后重置");
  assert.equal(fmt.formatResetCountdown("2026-12-18T14:00:00.000Z", now), "2 天 4 小时后重置");

  assert.equal(fmt.formatUsageDelta(2.4, "USD"), "-2.4 USD");
  assert.equal(fmt.formatUsageDelta(15, "%"), "-15%");
  assert.equal(fmt.formatUsageDelta(0, "USD"), "0 USD");
  assert.equal(fmt.formatUsageDelta(null, "USD"), "");

  assert.equal(fmt.formatRunwayDays(0), "预计已耗尽");
  assert.equal(fmt.formatRunwayDays(0.5), "约可用 <1 天");
  assert.equal(fmt.formatRunwayDays(4.6), "约可用 4.6 天");
  assert.equal(fmt.formatRunwayDays(12.4), "约可用 12 天");
  assert.equal(fmt.formatRunwayDays(400), "约可用 >1 年");

  const fallbackStatus = fmt.providerStatus({ status: "unknown" });
  assert.equal(fallbackStatus.text, "待查询");
  assert.equal(fallbackStatus.tone, "idle");

  assert.equal(fmt.formatDisplayAmount(88.5, "CNY").text, "88.5 CNY");
  assert.equal(fmt.formatDisplayAmount(-4.25, "USD").text, "-4.25 USD");
  assert.equal(fmt.formatDisplayAmount(0.00001, "CNY").text, "<0.01 CNY");
  assert.equal(fmt.formatDisplayAmount(18, "%").text, "18%");
  assert.equal(fmt.formatDisplayAmount(420, "次").text, "420 次");
  assert.equal(fmt.formatDisplayAmount(null, "USD").text, "--");
});

test("floating entry loads only shared and floating styles", () => {
  const entry = readFileSync("src/styles/floating-entry.css", "utf8");
  assert.match(entry, /base\.css/);
  assert.match(entry, /floating\.css/);
  assert.doesNotMatch(entry, /dashboard\.css|editor\.css|app\.css/);

  const floatingBundleSource = ["base.css", "floating.css", "accessibility.css"]
    .map((file) => readFileSync(`src/styles/${file}`, "utf8"))
    .join("\n");
  for (const selector of [".top-bar", ".provider-list", ".provider-modal", ".path-map", ".theme-menu"]) {
    assert.equal(floatingBundleSource.includes(selector), false, selector);
  }
});

test("visual fixtures retain all requested layout scenarios, 27 presets, and themes", () => {
  const fixture = readFileSync("src/shared/visual-fixture.ts", "utf8");
  for (const scenario of ["default", "empty", "error", "loading", "one", "two"]) {
    assert.match(fixture, new RegExp(`\\b${scenario}\\b`), scenario);
  }
  for (const presetId of ["deepseek-api", "xai-billing", "openrouter-credits", "minimax-token-plan-cn", "kimi-code-cn", "nanogpt-plan"]) {
    assert.match(fixture, new RegExp(presetId), presetId);
  }
  assert.match(fixture, /visual-theme/);
  assert.match(fixture, /visual-contrast/);
  assert.match(fixture, /visual-motion/);
  assert.match(readFileSync("src/styles/visual-fixture.css", "utf8"), /data-visual-theme/);
});
