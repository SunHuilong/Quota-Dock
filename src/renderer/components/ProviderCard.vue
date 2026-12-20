<script setup lang="ts">
import {
  AlertTriangle,
  BellOff,
  BellRing,
  ChevronDown,
  ChevronUp,
  Clock3,
  MonitorUp,
  Pencil,
  RefreshCw,
  Trash2,
  TrendingDown
} from "@lucide/vue";
import { computed, ref } from "vue";
import {
  formatDateTime,
  formatMeterDisplayAmount,
  formatMeterUsage,
  formatResetCountdown,
  formatRunwayDays,
  formatTime,
  formatUsageDelta,
  isNegativeBalanceMeter,
  isUsedOnlyMeter,
  meterAlertSeverity,
  meterRemainingPercent,
  primaryMeter,
  providerStatus,
  quotaRemainingPercent
} from "../../shared/format";
import type { QuotaMeter, QuotaProvider } from "../../shared/types";

const props = defineProps<{
  provider: QuotaProvider;
  refreshing: boolean;
  updatingFloatingVisibility: boolean;
  updatingSnooze?: boolean;
  focused?: boolean;
  nowMs: number;
}>();

defineEmits<{
  refresh: [];
  edit: [];
  delete: [];
  toggleFloating: [];
  snooze: [];
  clearSnooze: [];
}>();

const rootElement = ref<HTMLElement | null>(null);
const metersExpanded = ref(false);

const mainMeter = computed(() => primaryMeter(props.provider));
const mainUnit = computed(() => mainMeter.value?.unit || props.provider.defaultUnit || "USD");
const mainAmount = computed(() => formatMeterDisplayAmount(mainMeter.value, mainUnit.value));
const mainRemainingPercent = computed(() => quotaRemainingPercent(props.provider));
const mainBarSeverity = computed(() => meterAlertSeverity(mainMeter.value, props.provider.alerts));
const mainResetCountdown = computed(() =>
  mainMeter.value?.resetAt ? formatResetCountdown(mainMeter.value.resetAt, props.nowMs) : ""
);

const additionalMeters = computed(() =>
  (props.provider.snapshot?.meters || []).filter((meter) => meter.id !== mainMeter.value?.id)
);

const additionalPreviewText = computed(() => {
  if (!additionalMeters.value.length) {
    return "";
  }
  const previews = additionalMeters.value.slice(0, 2).map((meter) => {
    const shortLabel = meter.label
      .replace(/可用余额$/, "")
      .replace(/额度（([^）]+)）/, " $1")
      .trim();
    const val = formatMeterDisplayAmount(meter).text;
    const unit = String(meter.unit || "").trim().toUpperCase();
    if (!shortLabel || shortLabel.toUpperCase() === unit) {
      return val;
    }
    return `${shortLabel} ${val}`;
  });
  return previews.join(" · ");
});

const statusInfo = computed(() => providerStatus(props.provider));

const statusDotClass = computed(() => {
  if (props.provider.alertState === "critical") return "dot-critical";
  if (props.provider.alertState === "warning") return "dot-warning";
  return `dot-${statusInfo.value.tone}`;
});

const providerSubtitle = computed(() => {
  const presetName = (
    props.provider.mode === "official"
      ? props.provider.officialPresetName
      : props.provider.relayPresetName || "中转站"
  )?.trim() || "";
  if (!presetName) {
    return "";
  }
  const normalizedName = props.provider.name.trim().toLowerCase();
  const normalizedPreset = presetName.toLowerCase();
  // Avoid redundant subtitle when the site name already includes or matches the preset name.
  if (
    normalizedName === normalizedPreset ||
    normalizedName.startsWith(normalizedPreset.slice(0, Math.min(8, normalizedPreset.length)))
  ) {
    return "";
  }
  return presetName;
});

const canRefresh = computed(
  () => props.provider.officialPresetAvailable && props.provider.relayPresetAvailable
);

const canEdit = computed(
  () => props.provider.mode !== "official" || props.provider.officialPresetAvailable
);

const heroMeterSubtitle = computed(() => {
  const label = (mainMeter.value?.label || "").trim();
  if (!label || label === "可用余额" || label === "可用额度") {
    return "";
  }
  const unit = mainUnit.value.trim().toUpperCase();
  if (unit && label.toUpperCase() === `${unit} 可用余额`) {
    return "";
  }
  return label;
});

const activeAlertBadge = computed(() => {
  if (props.provider.alertState === "critical") {
    return { text: "额度告急", tone: "critical" as const };
  }
  if (props.provider.alertState === "warning") {
    return { text: "余额偏低", tone: "warning" as const };
  }
  return null;
});

const alertTooltip = computed(() =>
  props.provider.alerts
    .map((alert) => `${alert.meterLabel ? `${alert.meterLabel}：` : ""}${alert.message}`)
    .join("\n")
);

const activeSnoozeUntil = computed(() => {
  const candidates = props.provider.alerts
    .map((alert) => alert.snoozedUntil)
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .filter((item) => Date.parse(item) > props.nowMs);
  if (!candidates.length) {
    return null;
  }
  candidates.sort();
  return candidates[candidates.length - 1] || null;
});

const conciseTrendText = computed(() => {
  const trend = props.provider.usageTrend;
  if (!trend || trend.sampleCount < 2) {
    return "";
  }
  const parts: string[] = [];
  const d24 = formatUsageDelta(trend.delta24h, trend.unit);
  if (d24) {
    parts.push(`今日 ${d24}`);
  } else {
    const d7 = formatUsageDelta(trend.delta7d, trend.unit);
    if (d7) {
      parts.push(`近7日 ${d7}`);
    }
  }
  const runway = formatRunwayDays(trend.estimatedRunwayDays);
  if (runway) {
    parts.push(runway);
  }
  return parts.join(" · ");
});

const fullTrendTooltip = computed(() => {
  const trend = props.provider.usageTrend;
  if (!trend || trend.sampleCount < 2) {
    return "";
  }
  const parts: string[] = [];
  const d24 = formatUsageDelta(trend.delta24h, trend.unit);
  const d7 = formatUsageDelta(trend.delta7d, trend.unit);
  const runway = formatRunwayDays(trend.estimatedRunwayDays);
  if (d24) parts.push(`今日消耗 ${d24}`);
  if (d7) parts.push(`近 7 日消耗 ${d7}`);
  if (runway) parts.push(runway);
  return parts.join(" ｜ ");
});

const hasMetaLine = computed(
  () => Boolean(mainMeter.value?.resetAt || conciseTrendText.value || activeAlertBadge.value)
);

function meterBarClass(meter: QuotaMeter) {
  const severity = meterAlertSeverity(meter, props.provider.alerts);
  return severity === "critical" ? "bar-critical" : severity === "warning" ? "bar-warning" : "";
}

function resetLabel(resetAt: string | null) {
  if (!resetAt) {
    return "";
  }
  const countdown = formatResetCountdown(resetAt, props.nowMs);
  const formatted = formatDateTime(resetAt);
  return countdown ? `${countdown} · ${formatted}` : `下次重置 ${formatted}`;
}

defineExpose({ rootElement });
</script>

<template>
  <article
    ref="rootElement"
    class="provider-item glass-surface"
    :class="{
      'alert-warning': provider.alertState === 'warning',
      'alert-critical': provider.alertState === 'critical',
      'is-unavailable': provider.status === 'unavailable',
      'is-focused': focused
    }"
    data-glass-reactive
  >
    <!-- Row 1: Clean Title + Semantic Dot + Urgent Badge Only -->
    <header class="card-header">
      <div class="card-title-group">
        <span class="status-dot" :class="statusDotClass" :title="statusInfo.text" aria-hidden="true"></span>
        <h3 :title="provider.name">{{ provider.name }}</h3>
        <span v-if="providerSubtitle" class="card-subtitle" :title="providerSubtitle">
          {{ providerSubtitle }}
        </span>
      </div>

      <div class="card-badges">
        <span
          v-if="activeAlertBadge"
          class="alert-pill"
          :class="`tone-${activeAlertBadge.tone}`"
          :title="alertTooltip"
        >
          <BellRing :size="11" />
          {{ activeAlertBadge.text }}
          <template v-if="provider.activeAlertCount > 1">({{ provider.activeAlertCount }})</template>
        </span>
        <span
          v-else-if="provider.status !== 'ok'"
          class="status-pill"
          :class="`tone-${statusInfo.tone}`"
        >
          <AlertTriangle v-if="statusInfo.tone === 'error'" :size="11" />
          <Clock3 v-else :size="11" />
          {{ statusInfo.text }}
        </span>
      </div>
    </header>

    <!-- Row 2: Top Hero Balance + Hover-Revealed Glass Action Dock -->
    <div class="card-hero">
      <div class="card-hero-value">
        <div class="hero-number-line">
          <strong class="hero-figure" :class="{ 'is-negative': isNegativeBalanceMeter(mainMeter) }">
            <span v-if="mainAmount.sign">{{ mainAmount.sign }}</span><span v-if="mainAmount.prefix" class="amount-prefix">{{ mainAmount.prefix }}</span><span>{{ mainAmount.number }}</span><span v-if="mainAmount.suffix" :class="mainAmount.isPercent ? 'amount-percent' : 'amount-suffix'">{{ mainAmount.suffix }}</span>
          </strong>
          <span v-if="isUsedOnlyMeter(mainMeter)" class="used-only-tag">已用</span>
        </div>
        <span v-if="heroMeterSubtitle" class="hero-meter-label" :title="heroMeterSubtitle">
          {{ heroMeterSubtitle }}
        </span>
      </div>

      <div class="card-hero-right">
        <div class="card-quiet-meta">
          <span
            v-if="provider.showInFloatingWindow"
            class="quiet-floating-mark"
            title="已在桌面浮窗展示"
          >
            <MonitorUp :size="11" />
          </span>
          <span class="quiet-time" :title="`最近检查 ${formatDateTime(provider.lastCheckedAt)}`">
            {{ formatTime(provider.lastCheckedAt) }}
          </span>
        </div>

        <div class="card-action-dock" role="toolbar" :aria-label="`${provider.name} 操作`">
          <button
            class="dock-btn"
            type="button"
            title="刷新额度"
            aria-label="刷新额度"
            :disabled="refreshing || !canRefresh"
            @click="$emit('refresh')"
          >
            <RefreshCw :size="13" :class="{ spinning: refreshing }" />
          </button>
          <button
            class="dock-btn"
            :class="{ 'is-active': provider.showInFloatingWindow }"
            type="button"
            role="switch"
            :aria-checked="provider.showInFloatingWindow"
            :aria-label="provider.showInFloatingWindow ? '从浮窗隐藏' : '在浮窗展示'"
            :title="provider.showInFloatingWindow ? '已在浮窗展示（点击隐藏）' : '点击在浮窗展示'"
            :disabled="updatingFloatingVisibility"
            @click="$emit('toggleFloating')"
          >
            <MonitorUp :size="13" />
          </button>
          <button
            class="dock-btn"
            type="button"
            :title="provider.relayPresetAvailable ? '编辑站点' : '编辑并升级中转站模板'"
            aria-label="编辑"
            :disabled="!canEdit"
            @click="$emit('edit')"
          >
            <Pencil :size="13" />
          </button>
          <button
            class="dock-btn danger"
            type="button"
            title="删除站点"
            aria-label="删除"
            @click="$emit('delete')"
          >
            <Trash2 :size="13" />
          </button>
        </div>
      </div>
    </div>

    <!-- Row 3: Error / Unavailable Reason -->
    <p v-if="provider.officialPresetUnavailableReason || provider.relayPresetUnavailableReason || provider.lastError" class="provider-error">
      <AlertTriangle :size="13" />
      <span>{{ provider.officialPresetUnavailableReason || provider.relayPresetUnavailableReason || provider.lastError }}</span>
    </p>

    <!-- Row 4: Primary Recessed Liquid Glass Progress Bar -->
    <div v-if="mainRemainingPercent !== null" class="quota-progress card-primary-progress" aria-label="额度使用进度">
      <div class="quota-progress-text">
        <span>{{ formatMeterUsage(mainMeter) }}</span>
        <strong
          :class="{
            'tone-warning': mainBarSeverity === 'warning',
            'tone-critical': mainBarSeverity === 'critical'
          }"
        >
          剩余 {{ mainRemainingPercent.toFixed(1) }}%
        </strong>
      </div>
      <div class="quota-progress-row">
        <div class="quota-progress-track">
          <span
            :class="{
              'bar-warning': mainBarSeverity === 'warning',
              'bar-critical': mainBarSeverity === 'critical'
            }"
            :style="{ width: `${mainRemainingPercent}%` }"
          ></span>
        </div>
      </div>
    </div>

    <!-- Row 5: Single Concise Micro-Meta Line (Countdown · D5 Trend · Inline Snooze) -->
    <div v-if="hasMetaLine" class="card-meta-line">
      <span
        v-if="mainMeter?.resetAt"
        class="meta-item"
        :title="`重置时间 ${formatDateTime(mainMeter.resetAt)}`"
      >
        <Clock3 :size="11" />
        <span>{{ mainResetCountdown || formatDateTime(mainMeter.resetAt) }}</span>
      </span>

      <span
        v-if="conciseTrendText"
        class="meta-item meta-trend"
        :title="fullTrendTooltip"
      >
        <TrendingDown :size="11" />
        <span>{{ conciseTrendText }}</span>
      </span>

      <div v-if="activeAlertBadge" class="meta-snooze-wrap">
        <button
          v-if="activeSnoozeUntil"
          class="provider-snooze-button is-snoozed"
          type="button"
          :title="`已静音至 ${formatDateTime(activeSnoozeUntil)}，点击恢复通知`"
          :disabled="updatingSnooze"
          @click="$emit('clearSnooze')"
        >
          <BellOff :size="10" />
          <span>至 {{ formatTime(activeSnoozeUntil) }} · 取消</span>
        </button>
        <button
          v-else
          class="provider-snooze-button"
          type="button"
          title="静音该站点低额度系统通知 24 小时"
          :disabled="updatingSnooze"
          @click="$emit('snooze')"
        >
          <BellOff :size="10" />
          <span>静音 24h</span>
        </button>
      </div>
    </div>

    <!-- Row 6: Progressive Disclosure for Additional Meters -->
    <div v-if="additionalMeters.length" class="card-disclosure">
      <button
        class="meter-expand-button"
        type="button"
        :aria-expanded="metersExpanded"
        @click="metersExpanded = !metersExpanded"
      >
        <span class="meter-expand-summary">
          <strong>+{{ additionalMeters.length }} 项额度</strong>
          <span v-if="!metersExpanded && additionalPreviewText" class="meter-expand-preview">
            · {{ additionalPreviewText }}
          </span>
        </span>
        <ChevronUp v-if="metersExpanded" :size="13" />
        <ChevronDown v-else :size="13" />
      </button>

      <div v-if="metersExpanded" class="additional-meter-list">
        <div v-for="meter in additionalMeters" :key="meter.id" class="additional-meter">
          <div class="additional-meter-head">
            <span :title="meter.label">{{ meter.label }}</span>
            <strong :class="{ 'is-negative': isNegativeBalanceMeter(meter) }">
              {{ formatMeterDisplayAmount(meter).text }}
            </strong>
          </div>
          <div v-if="meterRemainingPercent(meter) !== null" class="quota-progress compact-meter-progress">
            <div class="quota-progress-text">
              <span>{{ formatMeterUsage(meter) }}</span>
              <strong>剩余 {{ meterRemainingPercent(meter)?.toFixed(1) }}%</strong>
            </div>
            <div class="quota-progress-track">
              <span
                :class="meterBarClass(meter)"
                :style="{ width: `${meterRemainingPercent(meter)}%` }"
              ></span>
            </div>
          </div>
          <span v-else-if="formatMeterUsage(meter)" class="meter-usage-only">{{ formatMeterUsage(meter) }}</span>
          <span v-if="meter.resetAt" class="quota-reset-text" :title="`重置时间 ${formatDateTime(meter.resetAt)}`">
            {{ resetLabel(meter.resetAt) }}
          </span>
        </div>
      </div>
    </div>
  </article>
</template>
