import type { AlertState, ProviderAlertEvaluation, QuotaMeter, QuotaProvider } from "./types";

const SMALL_VALUE_THRESHOLD = 0.01;
const ZERO_EPSILON = 1e-9;

export function primaryMeter(provider: QuotaProvider): QuotaMeter | null {
  if (!provider.snapshot?.meters.length) {
    return null;
  }
  return (
    provider.snapshot.meters.find((meter) => meter.id === provider.snapshot?.primaryMeterId) ||
    provider.snapshot.meters[0]
  );
}

export function isPercentUnit(unit: string | null | undefined): boolean {
  return String(unit || "").trim() === "%";
}

export function isUsedOnlyMeter(meter: QuotaMeter | null | undefined): boolean {
  return Boolean(meter && meter.remaining === null && meter.used !== null);
}

export function isNegativeBalanceMeter(meter: QuotaMeter | null | undefined): boolean {
  return Boolean(
    meter &&
      meter.kind === "balance" &&
      meter.remaining !== null &&
      Number.isFinite(meter.remaining) &&
      meter.remaining < -ZERO_EPSILON
  );
}

export function meterDisplayValue(meter: QuotaMeter | null): number | null {
  if (!meter) {
    return null;
  }
  return meter.remaining ?? meter.used;
}

export function formatMeterValue(meter: QuotaMeter | null): string {
  return formatQuotaValue(meterDisplayValue(meter));
}

export function formatValueWithUnit(value: number | null | undefined, unit: string | null | undefined): string {
  const formatted = formatQuotaValue(value);
  const cleanUnit = String(unit || "").trim();
  if (formatted === "--" || !cleanUnit) {
    return formatted;
  }
  if (cleanUnit === "%") {
    return `${formatted}%`;
  }
  return `${formatted} ${cleanUnit}`;
}

export function formatMeterValueWithUnit(meter: QuotaMeter | null): string {
  if (!meter) {
    return "--";
  }
  return formatValueWithUnit(meterDisplayValue(meter), meter.unit);
}

export function formatBalance(provider: QuotaProvider): string {
  return formatMeterValue(primaryMeter(provider));
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return "未查询";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "时间异常";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export function formatTime(value: string | null | undefined): string {
  if (!value) {
    return "未查询";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "时间异常";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export function formatQuotaValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }

  const abs = Math.abs(value);
  if (abs < ZERO_EPSILON) {
    return "0";
  }

  // Tiny non-zero values (< 0.01) keep up to 4 decimals so small balances/spend do not round to "0" or "-0".
  if (abs < SMALL_VALUE_THRESHOLD) {
    const rounded4 = Math.round(value * 10000) / 10000;
    if (Math.abs(rounded4) < ZERO_EPSILON) {
      return value > 0 ? "<0.01" : ">-0.01";
    }
    return new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 4
    }).format(Object.is(rounded4, -0) ? 0 : rounded4);
  }

  const rounded2 = Math.round(value * 100) / 100;
  const safeValue = Object.is(rounded2, -0) ? 0 : rounded2;

  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  }).format(safeValue);
}

export function meterRemainingPercent(meter: QuotaMeter | null): number | null {
  if (!meter || meter.remainingPercent === null || meter.remainingPercent === undefined) {
    return null;
  }
  if (!Number.isFinite(meter.remainingPercent)) {
    return null;
  }
  return Math.max(0, Math.min(100, meter.remainingPercent));
}

export function meterProgress(meter: QuotaMeter | null): number | null {
  const remaining = meterRemainingPercent(meter);
  return remaining === null ? null : Math.max(0, Math.min(100, 100 - remaining));
}

export function quotaProgress(provider: QuotaProvider): number | null {
  return meterProgress(primaryMeter(provider));
}

export function quotaRemainingPercent(provider: QuotaProvider): number | null {
  return meterRemainingPercent(primaryMeter(provider));
}

export function formatMeterUsage(meter: QuotaMeter | null | undefined): string {
  if (!meter) {
    return "";
  }
  if (isPercentUnit(meter.unit)) {
    if (meter.used !== null && Number.isFinite(meter.used)) {
      return `已用 ${formatQuotaValue(meter.used)}%`;
    }
    if (meter.remaining !== null && Number.isFinite(meter.remaining)) {
      return `剩余 ${formatQuotaValue(meter.remaining)}%`;
    }
    return "";
  }
  if (meter.limit !== null && meter.used !== null) {
    return `已用 ${formatQuotaValue(meter.used)} / ${formatQuotaValue(meter.limit)}`;
  }
  if (meter.limit !== null && meter.remaining !== null) {
    return `剩余 ${formatQuotaValue(meter.remaining)} / ${formatQuotaValue(meter.limit)}`;
  }
  if (meter.used !== null && meter.remaining === null) {
    return `已用 ${formatQuotaValue(meter.used)}`;
  }
  return "";
}

export function meterAlertSeverity(
  meter: QuotaMeter | null | undefined,
  alerts?: ProviderAlertEvaluation[]
): AlertState {
  if (!meter) {
    return "none";
  }
  if (Array.isArray(alerts) && alerts.length) {
    let highest: AlertState = "none";
    for (const alert of alerts) {
      if (alert.meterId !== meter.id) {
        continue;
      }
      if (alert.severity === "critical") {
        return "critical";
      }
      if (alert.severity === "warning") {
        highest = "warning";
      }
    }
    if (highest !== "none") {
      return highest;
    }
  }
  if (isNegativeBalanceMeter(meter)) {
    return "critical";
  }
  const remainingPct = meterRemainingPercent(meter);
  if (remainingPct !== null) {
    if (remainingPct <= 10) {
      return "critical";
    }
    if (remainingPct <= 25) {
      return "warning";
    }
  }
  return "none";
}

export function formatResetCountdown(resetAt: string | null | undefined, nowMs = Date.now()): string {
  if (!resetAt) {
    return "";
  }
  const targetMs = Date.parse(resetAt);
  if (!Number.isFinite(targetMs)) {
    return "";
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return "即将重置";
  }
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) {
    return "1 分钟内重置";
  }
  if (totalMinutes < 60) {
    return `${totalMinutes} 分钟后重置`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const remainMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remainMinutes > 0 ? `${totalHours} 小时 ${remainMinutes} 分后重置` : `${totalHours} 小时后重置`;
  }
  const days = Math.floor(totalHours / 24);
  const remainHours = totalHours % 24;
  return remainHours > 0 ? `${days} 天 ${remainHours} 小时后重置` : `${days} 天后重置`;
}

export function formatUsageDelta(delta: number | null | undefined, unit: string): string {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) {
    return "";
  }
  const cleanUnit = String(unit || "").trim();
  const abs = Math.abs(delta);
  if (abs < ZERO_EPSILON) {
    return cleanUnit === "%" ? "0%" : cleanUnit ? `0 ${cleanUnit}` : "0";
  }
  // Usage deltas represent positive consumption; display with leading "-" to indicate burn.
  const sign = delta > 0 ? "-" : "+";
  const amount = formatQuotaValue(abs);
  if (cleanUnit === "%") {
    return `${sign}${amount}%`;
  }
  return cleanUnit ? `${sign}${amount} ${cleanUnit}` : `${sign}${amount}`;
}

export function formatRunwayDays(days: number | null | undefined): string {
  if (days === null || days === undefined || !Number.isFinite(days)) {
    return "";
  }
  if (days <= 0) {
    return "预计已耗尽";
  }
  if (days < 1) {
    return "约可用 <1 天";
  }
  if (days >= 365) {
    return "约可用 >1 年";
  }
  const formatted = days < 10 ? Number(days.toFixed(1)) : Math.round(days);
  return `约可用 ${formatted} 天`;
}

export function providerStatus(provider: QuotaProvider): { text: string; tone: "ok" | "warn" | "error" | "idle" } {
  if (provider.status === "unavailable") {
    return {
      text: provider.mode === "relay" ? "需升级模板" : "预设不可用",
      tone: "error"
    };
  }
  const map = {
    ok: { text: "可用", tone: "ok" },
    error: { text: "异常", tone: "error" },
    unconfigured: { text: "未配置", tone: "warn" },
    pending: { text: "待查询", tone: "idle" }
  } as const;
  return map[provider.status] || { text: "待查询", tone: "idle" };
}

export interface BalanceTotal {
  unit: string;
  total: number;
}

export interface DisplayAmountParts {
  sign: string;
  prefix: string;
  number: string;
  suffix: string;
  isPercent: boolean;
  text: string;
}

export function formatDisplayAmount(
  value: number | null | undefined,
  unit: string | null | undefined
): DisplayAmountParts {
  const cleanUnit = String(unit || "").trim();
  const percent = isPercentUnit(cleanUnit);

  if (value === null || value === undefined || !Number.isFinite(value)) {
    return {
      sign: "",
      prefix: "",
      number: "--",
      suffix: "",
      isPercent: percent,
      text: "--"
    };
  }

  const normalized = Math.abs(value) < ZERO_EPSILON ? 0 : value;
  const sign = normalized < 0 ? "-" : "";
  const formattedAbs = formatQuotaValue(Math.abs(normalized));

  if (percent) {
    return {
      sign,
      prefix: "",
      number: formattedAbs,
      suffix: "%",
      isPercent: true,
      text: `${sign}${formattedAbs}%`
    };
  }

  return {
    sign,
    prefix: "",
    number: formattedAbs,
    suffix: cleanUnit,
    isPercent: false,
    text: cleanUnit ? `${sign}${formattedAbs} ${cleanUnit}` : `${sign}${formattedAbs}`
  };
}

export function formatMeterDisplayAmount(
  meter: QuotaMeter | null | undefined,
  fallbackUnit = "USD"
): DisplayAmountParts {
  const unit = meter?.unit || fallbackUnit;
  const value = meter ? (meter.remaining !== null ? meter.remaining : meter.used) : null;
  return formatDisplayAmount(value, unit);
}

export function sumBalancesByUnit(providers: QuotaProvider[]): BalanceTotal[] {
  const totals = new Map<string, number>();

  for (const provider of providers) {
    if (provider.status === "unavailable") {
      continue;
    }
    for (const meter of provider.snapshot?.meters || []) {
      if (meter.kind !== "balance" || !meter.aggregate || meter.remaining === null || !Number.isFinite(meter.remaining)) {
        continue;
      }
      const unit = String(meter.unit || "USD").trim().toUpperCase() || "USD";
      totals.set(unit, (totals.get(unit) || 0) + meter.remaining);
    }
  }

  return [...totals.entries()]
    .map(([unit, total]) => ({ unit, total: Math.abs(total) < ZERO_EPSILON ? 0 : total }))
    .sort((a, b) => a.unit.localeCompare(b.unit));
}
