<script setup lang="ts">
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Save,
  Search,
  Send,
  X
} from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { createDefaultMeterAlertThreshold, createDefaultProviderAlertConfig, getQuotaBridge } from "../../shared/bridge";
import {
  formatDateTime,
  formatMeterUsage,
  formatMeterValueWithUnit,
  formatResetCountdown,
  meterAlertSeverity,
  meterRemainingPercent
} from "../../shared/format";
import type {
  MeterAlertThreshold,
  OfficialProviderInput,
  OfficialProviderPresetSummary,
  ProviderAlertConfig,
  ProviderInput,
  ProviderMode,
  QuotaMeter,
  QuotaProvider,
  QuotaSnapshot,
  RelayProviderInput,
  RelayProviderPresetSummary
} from "../../shared/types";

interface EditableThreshold {
  remainingBelow: number | "";
  criticalRemainingBelow: number | "";
  remainingPercentBelow: number | "";
  criticalPercentBelow: number | "";
}

const props = defineProps<{
  officialPresets: OfficialProviderPresetSummary[];
  relayPresets: RelayProviderPresetSummary[];
}>();

const emit = defineEmits<{
  saved: [provider: QuotaProvider];
  openChange: [isOpen: boolean];
}>();

const COOLDOWN_CHOICES = [
  { label: "沿用全局默认", value: "" },
  { label: "1 小时", value: 60 },
  { label: "4 小时", value: 240 },
  { label: "12 小时", value: 720 },
  { label: "24 小时", value: 1440 }
] as const;

const bridge = getQuotaBridge();
const isOpen = ref(false);
const saving = ref(false);
const showApiKey = ref(false);
const showSecondaryCredential = ref(false);
const errorMessage = ref("");
const isOptionalSettingsOpen = ref(false);
const isAlertConfigOpen = ref(false);
const testingRequest = ref(false);
const testSnapshot = ref<QuotaSnapshot | null>(null);
const testMessage = ref("");
const presetSearch = ref("");
const presetListContainer = ref<HTMLElement | null>(null);
const editingMeters = ref<QuotaMeter[]>([]);
const initialRelayPresetId = ref("");
const initialBaseUrl = ref("");
const initialAllowInsecureHttp = ref(false);

function createEmptyEditableThreshold(): EditableThreshold {
  return {
    remainingBelow: "",
    criticalRemainingBelow: "",
    remainingPercentBelow: "",
    criticalPercentBelow: ""
  };
}

function toEditableThreshold(rule?: MeterAlertThreshold | null): EditableThreshold {
  return {
    remainingBelow: rule?.remainingBelow ?? "",
    criticalRemainingBelow: rule?.criticalRemainingBelow ?? "",
    remainingPercentBelow: rule?.remainingPercentBelow ?? "",
    criticalPercentBelow: rule?.criticalPercentBelow ?? ""
  };
}

function toNumberOrNull(value: number | "" | null | undefined): number | null {
  if (value === "" || value === null || value === undefined) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function fromEditableThreshold(editable: EditableThreshold): MeterAlertThreshold {
  return {
    remainingBelow: toNumberOrNull(editable.remainingBelow),
    criticalRemainingBelow: toNumberOrNull(editable.criticalRemainingBelow),
    remainingPercentBelow: toNumberOrNull(editable.remainingPercentBelow),
    criticalPercentBelow: toNumberOrNull(editable.criticalPercentBelow)
  };
}

function hasAnyEditableThreshold(rule: MeterAlertThreshold): boolean {
  return (
    rule.remainingBelow !== null ||
    rule.criticalRemainingBelow !== null ||
    rule.remainingPercentBelow !== null ||
    rule.criticalPercentBelow !== null
  );
}

function isLoopbackHostname(rawHostname: string): boolean {
  const host = String(rawHostname || "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
  if (!host) {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  if (host === "[::1]" || host === "::1") {
    return true;
  }
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return host
      .split(".")
      .map(Number)
      .every((octet) => octet >= 0 && octet <= 255);
  }
  return false;
}

function isNonLocalHttpUrlValue(rawValue: string): boolean {
  const trimmed = String(rawValue || "").trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" && Boolean(parsed.hostname) && !isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function normalizeComparableBaseUrl(rawValue: string): string {
  const trimmed = String(rawValue || "").trim();
  if (!trimmed) {
    return "";
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return trimmed.replace(/\/+$/, "");
    }
    parsed.hash = "";
    parsed.search = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

function normalizeStrictRelayBaseUrl(rawValue: string, allowInsecureHttp = false): string {
  const trimmed = String(rawValue || "").trim();
  if (!trimmed) {
    throw new Error("请填写站点地址");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("站点地址格式不正确");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("站点地址仅支持 http 或 https");
  }
  if (!parsed.hostname) {
    throw new Error("站点地址缺少域名");
  }
  if (parsed.username || parsed.password) {
    throw new Error("站点地址不能包含用户名或密码");
  }
  if (parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname) && !allowInsecureHttp) {
    throw new Error("非本机站点默认要求使用 HTTPS；如确需访问局域网 HTTP 服务，请在可选设置中开启「允许非本机 HTTP」");
  }
  parsed.hash = "";
  parsed.search = "";
  return parsed.toString().replace(/\/+$/, "");
}

const form = reactive({
  id: "",
  mode: "official" as ProviderMode,
  name: "",
  officialPresetId: "",
  relayPresetId: "",
  baseUrl: "",
  allowInsecureHttp: false,
  apiKey: "",
  secondaryCredential: "",
  clearSecondaryCredential: false,
  hasSecondaryCredential: false,
  manualLimit: "" as number | "",
  currencyOverride: "",
  priceMultiplier: 1,
  refreshIntervalMinutes: 30
});

const alertForm = reactive({
  enabled: false,
  notify: true,
  cooldownMinutes: "" as number | "",
  alertOnError: false,
  defaultRule: createEmptyEditableThreshold(),
  meterRules: {} as Record<string, EditableThreshold>
});

const isEditing = computed(() => Boolean(form.id));
const selectedOfficialPreset = computed(
  () => props.officialPresets.find((preset) => preset.id === form.officialPresetId) || null
);
const selectedRelayPreset = computed(
  () => props.relayPresets.find((preset) => preset.id === form.relayPresetId) || null
);
const activePreset = computed(() =>
  form.mode === "official" ? selectedOfficialPreset.value : selectedRelayPreset.value
);
const secondarySpec = computed(() => activePreset.value?.secondaryCredential || null);

const isLegacyRelayMigration = computed(
  () => isEditing.value && form.mode === "relay" && !initialRelayPresetId.value
);

const isNonLocalHttpUrl = computed(
  () => form.mode === "relay" && isNonLocalHttpUrlValue(form.baseUrl)
);

const isLegacyInsecureHttpOptInRequired = computed(
  () =>
    isEditing.value &&
    form.mode === "relay" &&
    Boolean(initialRelayPresetId.value) &&
    isNonLocalHttpUrlValue(initialBaseUrl.value) &&
    !initialAllowInsecureHttp.value
);

const isRelayTargetChanged = computed(() => {
  if (!isEditing.value || form.mode !== "relay") {
    return false;
  }
  if (!initialRelayPresetId.value || isLegacyInsecureHttpOptInRequired.value) {
    return true;
  }
  return (
    form.relayPresetId !== initialRelayPresetId.value ||
    normalizeComparableBaseUrl(form.baseUrl) !== initialBaseUrl.value
  );
});

const isCredentialRequired = computed(() => !isEditing.value || isRelayTargetChanged.value);

const isSecondaryRequired = computed(() => {
  if (!secondarySpec.value?.required) {
    return false;
  }
  if (!isEditing.value || isRelayTargetChanged.value) {
    return true;
  }
  return !form.hasSecondaryCredential || form.clearSecondaryCredential;
});

const canClearSavedSecondary = computed(
  () =>
    isEditing.value &&
    !isRelayTargetChanged.value &&
    form.hasSecondaryCredential &&
    Boolean(secondarySpec.value) &&
    !secondarySpec.value?.required
);

const filteredOfficialPresets = computed(() => {
  const query = presetSearch.value.trim().toLowerCase();
  if (!query) {
    return props.officialPresets;
  }
  return props.officialPresets.filter((preset) => {
    const haystack = `${preset.name} ${preset.id} ${preset.categoryLabel} ${preset.defaultUnit}`.toLowerCase();
    return haystack.includes(query);
  });
});

const officialPresetGroups = computed(() => {
  const groups = new Map<string, OfficialProviderPresetSummary[]>();
  for (const preset of filteredOfficialPresets.value) {
    const items = groups.get(preset.categoryLabel) || [];
    items.push(preset);
    groups.set(preset.categoryLabel, items);
  }
  return [...groups.entries()].map(([label, items]) => ({ label, items }));
});

function resetTestResult() {
  testSnapshot.value = null;
  testMessage.value = "";
}

function resetAlertForm(config?: ProviderAlertConfig | null, meters: QuotaMeter[] = []) {
  const base = config || createDefaultProviderAlertConfig();
  alertForm.enabled = Boolean(base.enabled);
  alertForm.notify = base.notify !== false;
  alertForm.cooldownMinutes = base.cooldownMinutes ?? "";
  alertForm.alertOnError = Boolean(base.alertOnError);
  Object.assign(alertForm.defaultRule, toEditableThreshold(base.defaultRule || createDefaultMeterAlertThreshold()));

  for (const key of Object.keys(alertForm.meterRules)) {
    delete alertForm.meterRules[key];
  }
  for (const meter of meters) {
    alertForm.meterRules[meter.id] = toEditableThreshold(base.meterRules?.[meter.id]);
  }
}

function resetForm(mode: ProviderMode = "official") {
  isOptionalSettingsOpen.value = false;
  isAlertConfigOpen.value = false;
  presetSearch.value = "";
  editingMeters.value = [];
  initialRelayPresetId.value = "";
  initialBaseUrl.value = "";
  initialAllowInsecureHttp.value = false;
  form.id = "";
  form.mode = mode;
  form.name = "";
  form.officialPresetId = mode === "official" ? props.officialPresets[0]?.id || "" : "";
  form.relayPresetId = mode === "relay" ? props.relayPresets[0]?.id || "" : "";
  form.baseUrl = "";
  form.allowInsecureHttp = false;
  form.apiKey = "";
  form.secondaryCredential = "";
  form.clearSecondaryCredential = false;
  form.hasSecondaryCredential = false;
  form.priceMultiplier = 1;
  form.manualLimit = "";
  form.currencyOverride = "";
  form.refreshIntervalMinutes = 30;
  showApiKey.value = false;
  showSecondaryCredential.value = false;
  errorMessage.value = "";
  resetAlertForm();
  resetTestResult();
}

function openCreate() {
  resetForm("official");
  isOpen.value = true;
  emit("openChange", true);
}

function switchCreateMode(mode: ProviderMode) {
  if (!isEditing.value && form.mode !== mode) {
    resetForm(mode);
  }
}

function close() {
  if (saving.value) {
    return;
  }
  isOpen.value = false;
  emit("openChange", false);
  resetForm();
}

function edit(provider: QuotaProvider) {
  if (provider.mode === "official" && !provider.officialPresetAvailable) return;
  isOptionalSettingsOpen.value = false;
  isAlertConfigOpen.value = Boolean(provider.alertConfig?.enabled);
  presetSearch.value = "";
  const meters = provider.snapshot?.meters || [];
  editingMeters.value = meters;
  initialRelayPresetId.value = provider.mode === "relay" ? provider.relayPresetId || "" : "";
  initialBaseUrl.value = provider.mode === "relay" ? normalizeComparableBaseUrl(provider.baseUrl) : "";
  initialAllowInsecureHttp.value = provider.mode === "relay" ? Boolean(provider.allowInsecureHttp) : false;
  form.id = provider.id;
  form.mode = provider.mode;
  form.name = provider.name;
  form.officialPresetId = provider.officialPresetId || "";
  form.relayPresetId =
    provider.mode === "relay"
      ? provider.relayPresetId || props.relayPresets[0]?.id || ""
      : "";
  form.baseUrl = provider.baseUrl;
  form.allowInsecureHttp = provider.mode === "relay" ? Boolean(provider.allowInsecureHttp) : false;
  form.apiKey = "";
  form.secondaryCredential = "";
  form.clearSecondaryCredential = false;
  form.hasSecondaryCredential = Boolean(provider.hasSecondaryCredential);
  form.manualLimit = provider.manualLimit ?? "";
  form.currencyOverride = provider.currencyOverride || "";
  form.priceMultiplier = provider.priceMultiplier ?? 1;
  form.refreshIntervalMinutes = provider.refreshIntervalMinutes;
  showApiKey.value = false;
  showSecondaryCredential.value = false;
  errorMessage.value = "";
  resetAlertForm(provider.alertConfig, meters);
  resetTestResult();
  isOpen.value = true;
  emit("openChange", true);
  void nextTick(() => {
    const activeEl = presetListContainer.value?.querySelector<HTMLElement>(".preset-option.active");
    activeEl?.scrollIntoView({ block: "nearest" });
  });
}

function closeIfEditing(providerId: string) {
  if (form.id === providerId) {
    isOpen.value = false;
    emit("openChange", false);
    resetForm();
  }
}

function selectOfficialPreset(presetId: string) {
  if (form.officialPresetId !== presetId) {
    form.officialPresetId = presetId;
    form.manualLimit = "";
    form.currencyOverride = "";
    form.secondaryCredential = "";
    form.clearSecondaryCredential = false;
    showSecondaryCredential.value = false;
    resetTestResult();
  }
}

function selectRelayPreset(presetId: string) {
  if (form.relayPresetId !== presetId) {
    form.relayPresetId = presetId;
    form.secondaryCredential = "";
    form.clearSecondaryCredential = false;
    showSecondaryCredential.value = false;
    resetTestResult();
  }
}

function handleRelayBaseUrlInput() {
  resetTestResult();
}

function toggleAllowInsecureHttp() {
  form.allowInsecureHttp = !form.allowInsecureHttp;
  resetTestResult();
}

function buildAlertConfig(): ProviderAlertConfig {
  const meterRules: Record<string, MeterAlertThreshold> = {};
  for (const [meterId, editable] of Object.entries(alertForm.meterRules)) {
    const converted = fromEditableThreshold(editable);
    if (hasAnyEditableThreshold(converted)) {
      meterRules[meterId] = converted;
    }
  }
  return {
    enabled: alertForm.enabled,
    notify: alertForm.notify,
    cooldownMinutes: toNumberOrNull(alertForm.cooldownMinutes),
    alertOnError: alertForm.alertOnError,
    defaultRule: fromEditableThreshold(alertForm.defaultRule),
    meterRules
  };
}

function buildProviderInput(): ProviderInput {
  const common = {
    id: form.id || undefined,
    name: form.name,
    apiKey: form.apiKey,
    secondaryCredential:
      form.clearSecondaryCredential && !isRelayTargetChanged.value ? "" : form.secondaryCredential,
    clearSecondaryCredential:
      form.clearSecondaryCredential && !isRelayTargetChanged.value ? true : undefined,
    manualLimit: form.manualLimit === "" ? null : form.manualLimit,
    refreshIntervalMinutes: form.refreshIntervalMinutes,
    alertConfig: buildAlertConfig()
  };

  if (form.mode === "official") {
    return {
      ...common,
      mode: "official",
      officialPresetId: form.officialPresetId,
      currencyOverride: form.currencyOverride
    } satisfies OfficialProviderInput;
  }

  return {
    ...common,
    mode: "relay",
    relayPresetId: form.relayPresetId,
    baseUrl: form.baseUrl,
    allowInsecureHttp: form.allowInsecureHttp,
    currencyOverride: form.currencyOverride,
    priceMultiplier: form.priceMultiplier
  } satisfies RelayProviderInput;
}

function setError(error: unknown, fallback: string) {
  errorMessage.value = error instanceof Error ? error.message : fallback;
}

async function saveProvider() {
  saving.value = true;
  errorMessage.value = "";
  try {
    const savedProvider = await bridge.saveProvider(buildProviderInput());
    isOpen.value = false;
    emit("openChange", false);
    resetForm();
    emit("saved", savedProvider);
  } catch (error) {
    setError(error, "保存失败");
  } finally {
    saving.value = false;
  }
}

async function sendTestRequest() {
  testingRequest.value = true;
  errorMessage.value = "";
  testMessage.value = "";
  try {
    const input = buildProviderInput();
    if (input.mode === "official") {
      testSnapshot.value = await bridge.testOfficialProvider(input);
      testMessage.value = "额度查询成功";
    } else {
      const normalizedBaseUrl = normalizeStrictRelayBaseUrl(input.baseUrl, Boolean(input.allowInsecureHttp));
      if (!input.relayPresetId) {
        throw new Error("请选择中转站类型");
      }
      testSnapshot.value = await bridge.testRelayProvider({
        ...input,
        baseUrl: normalizedBaseUrl,
        confirmedTarget: `relay:${input.relayPresetId}:${normalizedBaseUrl}`
      });
      testMessage.value = "额度查询成功";
    }
  } catch (error) {
    testSnapshot.value = null;
    setError(error, "测试失败");
  } finally {
    testingRequest.value = false;
  }
}

function handleClearSecondaryChange() {
  if (form.clearSecondaryCredential) {
    form.secondaryCredential = "";
  }
}

function testMeterBarClass(meter: QuotaMeter) {
  const sev = meterAlertSeverity(meter);
  return sev === "critical" ? "bar-critical" : sev === "warning" ? "bar-warning" : "";
}

function handleKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && isOpen.value) {
    close();
  }
}

onMounted(() => {
  document.addEventListener("keydown", handleKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", handleKeyDown);
});

defineExpose({ openCreate, edit, closeIfEditing });
</script>

<template>
  <teleport to="body">
    <Transition name="modal-fade">
      <div v-if="isOpen" class="modal-layer" @click.self="close">
        <form
          class="modal-card provider-modal glass-surface"
          role="dialog"
          aria-modal="true"
          aria-labelledby="provider-modal-title"
          @submit.prevent="saveProvider"
        >
          <div class="modal-heading">
            <div>
              <p class="eyebrow">{{ form.mode === "official" ? "Official Preset" : "Relay Gateway" }}</p>
              <h2 id="provider-modal-title">{{ isEditing ? "编辑站点" : "添加站点" }}</h2>
            </div>
            <button class="icon-button" type="button" title="关闭" aria-label="关闭" @click="close">
              <X :size="18" />
            </button>
          </div>

          <div class="provider-modal-scroll">
            <div class="segmented-control create-mode-tabs" role="tablist" aria-label="站点类型">
              <button
                v-for="mode in (['official', 'relay'] as const)"
                :key="mode"
                class="segment-button"
                :class="{ active: form.mode === mode }"
                type="button"
                role="tab"
                :aria-selected="form.mode === mode"
                :disabled="isEditing"
                @click="switchCreateMode(mode)"
              >
                {{ mode === "official" ? "官方" : "中转站" }}
              </button>
            </div>

            <section v-if="form.mode === 'official'" class="official-preset-picker" aria-labelledby="official-preset-label">
              <div class="official-preset-head">
                <span id="official-preset-label">提供商</span>
                <span class="official-preset-count">
                  {{ presetSearch.trim() ? `匹配 ${filteredOfficialPresets.length} / ${officialPresets.length}` : `${officialPresets.length} 个平台` }}
                </span>
              </div>
              <div v-if="!isEditing && officialPresets.length > 6" class="preset-search-row">
                <div class="preset-search-input">
                  <Search :size="14" />
                  <input
                    v-model="presetSearch"
                    type="search"
                    autocomplete="off"
                    placeholder="搜索平台名称、ID 或单位（如 DeepSeek、xAI、GLM、USD）"
                    aria-label="筛选官方平台"
                  />
                </div>
              </div>
              <div ref="presetListContainer" class="official-preset-groups" role="radiogroup" aria-labelledby="official-preset-label">
                <div v-if="form.officialPresetId && !selectedOfficialPreset" class="preset-group">
                  <div class="preset-option-list">
                    <button class="preset-option active" type="button" role="radio" aria-checked="true" disabled>
                      <span>预设不可用</span>
                      <AlertTriangle :size="15" />
                    </button>
                  </div>
                </div>
                <p v-else-if="!officialPresetGroups.length" class="preset-empty-hint">
                  未找到匹配的官方平台，请尝试其他关键词或切换至「中转站」。
                </p>
                <section v-for="group in officialPresetGroups" :key="group.label" class="preset-group">
                  <h3>{{ group.label }} ({{ group.items.length }})</h3>
                  <div class="preset-option-list">
                    <button
                      v-for="preset in group.items"
                      :key="preset.id"
                      class="preset-option"
                      :class="{ active: form.officialPresetId === preset.id }"
                      type="button"
                      role="radio"
                      :title="preset.name"
                      :aria-checked="form.officialPresetId === preset.id"
                      :disabled="isEditing"
                      @click="selectOfficialPreset(preset.id)"
                    >
                      <span>{{ preset.name }}</span>
                      <CheckCircle2 v-if="form.officialPresetId === preset.id" :size="15" />
                    </button>
                  </div>
                </section>
              </div>
            </section>

            <section v-else class="official-preset-picker" aria-labelledby="relay-preset-label">
              <div class="official-preset-head">
                <span id="relay-preset-label">中转站类型</span>
                <span class="official-preset-count">{{ relayPresets.length }} 个标准模板</span>
              </div>
              <div class="relay-preset-list" role="radiogroup" aria-labelledby="relay-preset-label">
                <button
                  v-for="preset in relayPresets"
                  :key="preset.id"
                  class="relay-preset-option"
                  :class="{ active: form.relayPresetId === preset.id }"
                  type="button"
                  role="radio"
                  :title="preset.description"
                  :aria-checked="form.relayPresetId === preset.id"
                  @click="selectRelayPreset(preset.id)"
                >
                  <div class="relay-preset-copy">
                    <strong>{{ preset.name }}</strong>
                    <small>{{ preset.description }}</small>
                  </div>
                  <CheckCircle2 v-if="form.relayPresetId === preset.id" :size="15" />
                </button>
              </div>
            </section>

            <label v-if="form.mode === 'relay'" class="field">
              <span>Base URL</span>
              <input
                v-model.trim="form.baseUrl"
                autocomplete="off"
                placeholder="https://api.example.com"
                required
                @input="handleRelayBaseUrlInput"
              />
              <small class="field-help">
                非本机地址默认要求 HTTPS；本机地址（localhost / 127.0.0.1 / [::1]）可直接填写 HTTP。
              </small>
            </label>

            <p v-if="isNonLocalHttpUrl" class="relay-target-notice" role="status">
              <AlertTriangle :size="14" />
              <span>
                {{
                  form.allowInsecureHttp
                    ? "已开启「允许非本机 HTTP」，API Key 将通过明文 HTTP 发送，请确认仅用于可信内网环境。"
                    : "检测到非本机 HTTP 地址：为避免明文传输 API Key，默认要求 HTTPS。如确需访问可信局域网服务，请展开下方「可选设置」开启「允许非本机 HTTP」。"
                }}
              </span>
            </p>

            <p v-if="isRelayTargetChanged" class="relay-target-notice" role="status">
              <AlertTriangle :size="14" />
              <span>
                {{
                  isLegacyRelayMigration
                    ? "旧版自由自定义接口已升级为中转站标准模板，请选择类型并重新填写密钥完成迁移。"
                    : isLegacyInsecureHttpOptInRequired
                      ? "该站点此前使用非本机 HTTP 地址，升级为 HTTPS 或开启「允许非本机 HTTP」后需重新填写密钥。"
                      : "中转站类型或站点地址已变更，请重新填写密钥（出于安全限制不会沿用旧密钥）。"
                }}
              </span>
            </p>

            <label class="field">
              <span>{{ activePreset?.credentialLabel || "API Key" }}</span>
              <div class="secret-input">
                <input
                  v-model.trim="form.apiKey"
                  :type="showApiKey ? 'text' : 'password'"
                  autocomplete="off"
                  :placeholder="isEditing && !isRelayTargetChanged ? '留空则保持原 Key' : activePreset?.credentialPlaceholder || 'sk-...'"
                  :required="isCredentialRequired"
                />
                <button class="icon-button" type="button" title="显示或隐藏 API Key" aria-label="显示或隐藏 API Key" @click="showApiKey = !showApiKey">
                  <EyeOff v-if="showApiKey" :size="18" />
                  <Eye v-else :size="18" />
                </button>
              </div>
              <small v-if="activePreset?.credentialHelp" class="field-help">
                {{ activePreset.credentialHelp }}
              </small>
            </label>

            <div v-if="secondarySpec" class="field">
              <label class="field-label" for="secondary-credential-input">
                {{ secondarySpec.label }}
                <template v-if="!secondarySpec.required && !secondarySpec.label.includes('可选')">（可选）</template>
              </label>
              <div class="secret-input">
                <input
                  id="secondary-credential-input"
                  v-model.trim="form.secondaryCredential"
                  :type="secondarySpec.sensitive ? (showSecondaryCredential ? 'text' : 'password') : 'text'"
                  autocomplete="off"
                  :disabled="canClearSavedSecondary && form.clearSecondaryCredential"
                  :placeholder="isEditing && !isRelayTargetChanged && form.hasSecondaryCredential ? '留空则保持原配置' : secondarySpec.placeholder || ''"
                  :required="isSecondaryRequired"
                />
                <button
                  v-if="secondarySpec.sensitive"
                  class="icon-button"
                  type="button"
                  title="显示或隐藏辅助凭证"
                  aria-label="显示或隐藏辅助凭证"
                  :disabled="canClearSavedSecondary && form.clearSecondaryCredential"
                  @click="showSecondaryCredential = !showSecondaryCredential"
                >
                  <EyeOff v-if="showSecondaryCredential" :size="18" />
                  <Eye v-else :size="18" />
                </button>
              </div>
              <label v-if="canClearSavedSecondary" class="secondary-clear-row">
                <input
                  v-model="form.clearSecondaryCredential"
                  type="checkbox"
                  @change="handleClearSecondaryChange"
                />
                <span>清除已保存的{{ secondarySpec.label }}</span>
              </label>
              <small v-if="secondarySpec.help" class="field-help">{{ secondarySpec.help }}</small>
            </div>

            <section
              class="template-config official-options"
              :class="{ collapsed: !isOptionalSettingsOpen }"
            >
              <button
                class="template-config-toggle"
                type="button"
                :aria-expanded="isOptionalSettingsOpen"
                title="展开或收起可选设置"
                @click="isOptionalSettingsOpen = !isOptionalSettingsOpen"
              >
                <span>可选设置</span>
                <ChevronDown v-if="isOptionalSettingsOpen" :size="17" />
                <ChevronRight v-else :size="17" />
              </button>
              <div v-if="isOptionalSettingsOpen" class="template-config-body">
                <label class="field">
                  <span>别名</span>
                  <input v-model.trim="form.name" autocomplete="off" :placeholder="activePreset?.name || '使用平台名称'" />
                </label>
                <div class="form-row two-columns official-option-grid">
                  <label v-if="activePreset?.supportsManualLimit !== false" class="field compact-field">
                    <span>总额度</span>
                    <input v-model.number="form.manualLimit" type="number" min="0" step="any" autocomplete="off" placeholder="选填" />
                  </label>
                  <label v-if="activePreset?.supportsCurrencyOverride !== false" class="field compact-field">
                    <span>货币</span>
                    <input v-model.trim="form.currencyOverride" autocomplete="off" :placeholder="activePreset?.defaultUnit || 'USD'" />
                  </label>
                  <label
                    v-if="form.mode === 'relay' && selectedRelayPreset?.supportsPriceMultiplier !== false"
                    class="field compact-field"
                  >
                    <span>价格倍率</span>
                    <input v-model.number="form.priceMultiplier" type="number" min="0" step="any" autocomplete="off" placeholder="1" required />
                  </label>
                  <label class="field compact-field">
                    <span>更新间隔</span>
                    <div class="interval-row">
                      <input v-model.number="form.refreshIntervalMinutes" type="number" min="1" max="1440" required />
                      <span>分钟</span>
                    </div>
                  </label>
                </div>
                <div v-if="form.mode === 'relay'" class="alert-toggle-row relay-http-toggle">
                  <div class="alert-toggle-copy">
                    <strong>允许非本机 HTTP（明文传输风险）</strong>
                    <small>默认要求非本机地址使用 HTTPS；仅在访问可信局域网 HTTP 中转站时开启</small>
                  </div>
                  <button
                    class="switch-button"
                    type="button"
                    role="switch"
                    :aria-checked="form.allowInsecureHttp"
                    aria-label="允许非本机 HTTP（明文传输风险）"
                    @click="toggleAllowInsecureHttp"
                  ></button>
                </div>
              </div>
            </section>

            <section v-if="testSnapshot" class="official-test-result">
              <div class="json-result-head">
                <strong>查询结果</strong>
                <span>{{ testSnapshot.meters.length }} 项额度</span>
              </div>
              <div class="official-test-meter-list">
                <div v-for="meter in testSnapshot.meters" :key="meter.id" class="official-test-meter">
                  <div class="additional-meter-head">
                    <span :title="meter.label">{{ meter.label }}</span>
                    <strong>{{ formatMeterValueWithUnit(meter) }}</strong>
                  </div>
                  <div v-if="meterRemainingPercent(meter) !== null" class="quota-progress compact-meter-progress">
                    <div class="quota-progress-text">
                      <span>{{ formatMeterUsage(meter) }}</span>
                      <strong>剩余 {{ meterRemainingPercent(meter)?.toFixed(1) }}%</strong>
                    </div>
                    <div class="quota-progress-track">
                      <span
                        :class="testMeterBarClass(meter)"
                        :style="{ width: `${meterRemainingPercent(meter)}%` }"
                      ></span>
                    </div>
                  </div>
                  <span v-else-if="formatMeterUsage(meter)" class="meter-usage-only">{{ formatMeterUsage(meter) }}</span>
                  <span v-if="meter.resetAt" class="quota-reset-text">
                    {{ formatResetCountdown(meter.resetAt) }} · {{ formatDateTime(meter.resetAt) }}
                  </span>
                </div>
              </div>
            </section>

            <section class="template-config" :class="{ collapsed: !isAlertConfigOpen }">
              <button
                class="template-config-toggle"
                type="button"
                :aria-expanded="isAlertConfigOpen"
                title="展开或收起低额度提醒配置"
                @click="isAlertConfigOpen = !isAlertConfigOpen"
              >
                <span style="display: inline-flex; align-items: center; gap: 6px">
                  <Bell :size="14" />
                  低额度提醒{{ alertForm.enabled ? "（已启用）" : "" }}
                </span>
                <ChevronDown v-if="isAlertConfigOpen" :size="17" />
                <ChevronRight v-else :size="17" />
              </button>

              <div v-if="isAlertConfigOpen" class="template-config-body">
                <div class="alert-toggle-row">
                  <div class="alert-toggle-copy">
                    <strong>启用此站点低额度提醒</strong>
                    <small>低于阈值时在主面板与浮窗高亮并触发系统通知</small>
                  </div>
                  <button
                    class="switch-button"
                    type="button"
                    role="switch"
                    :aria-checked="alertForm.enabled"
                    aria-label="启用此站点低额度提醒"
                    @click="alertForm.enabled = !alertForm.enabled"
                  ></button>
                </div>

                <template v-if="alertForm.enabled">
                  <div class="alert-toggle-row">
                    <div class="alert-toggle-copy">
                      <strong>推送系统通知</strong>
                      <small>关闭后仅在卡片和浮窗高亮，不弹出系统通知</small>
                    </div>
                    <button
                      class="switch-button"
                      type="button"
                      role="switch"
                      :aria-checked="alertForm.notify"
                      aria-label="推送系统通知"
                      @click="alertForm.notify = !alertForm.notify"
                    ></button>
                  </div>

                  <div class="alert-toggle-row">
                    <div class="alert-toggle-copy">
                      <strong>连续刷新失败提醒</strong>
                      <small>连续 2 次查询失败时发出异常提醒</small>
                    </div>
                    <button
                      class="switch-button"
                      type="button"
                      role="switch"
                      :aria-checked="alertForm.alertOnError"
                      aria-label="连续刷新失败提醒"
                      @click="alertForm.alertOnError = !alertForm.alertOnError"
                    ></button>
                  </div>

                  <label class="field compact-field">
                    <span>提醒冷却时间</span>
                    <select v-model="alertForm.cooldownMinutes">
                      <option v-for="item in COOLDOWN_CHOICES" :key="String(item.value)" :value="item.value">
                        {{ item.label }}
                      </option>
                    </select>
                  </label>

                  <div class="alert-rule-grid">
                    <label class="field compact-field">
                      <span>警告：剩余低于（{{ activePreset?.defaultUnit || "主单位" }}）</span>
                      <input v-model.number="alertForm.defaultRule.remainingBelow" type="number" min="0" step="any" placeholder="选填" />
                    </label>
                    <label class="field compact-field">
                      <span>告急：剩余低于</span>
                      <input v-model.number="alertForm.defaultRule.criticalRemainingBelow" type="number" min="0" step="any" placeholder="选填" />
                    </label>
                    <label class="field compact-field">
                      <span>警告：剩余比例低于 (%)</span>
                      <input v-model.number="alertForm.defaultRule.remainingPercentBelow" type="number" min="0" max="100" step="1" placeholder="留空沿用全局" />
                    </label>
                    <label class="field compact-field">
                      <span>告急：剩余比例低于 (%)</span>
                      <input v-model.number="alertForm.defaultRule.criticalPercentBelow" type="number" min="0" max="100" step="1" placeholder="选填" />
                    </label>
                  </div>

                  <div v-if="isEditing && editingMeters.length > 1" class="meter-rule-list">
                    <span class="settings-section-title">分项额度单独阈值（选填）</span>
                    <div v-for="meter in editingMeters" :key="meter.id" class="meter-rule-card">
                      <div class="meter-rule-head">
                        <span>{{ meter.label }}</span>
                        <small>{{ meter.unit }}</small>
                      </div>
                      <div v-if="alertForm.meterRules[meter.id]" class="alert-rule-grid">
                        <label class="field compact-field">
                          <span>警告低于 ({{ meter.unit }})</span>
                          <input
                            v-model.number="alertForm.meterRules[meter.id].remainingBelow"
                            type="number"
                            min="0"
                            step="any"
                            placeholder="选填"
                          />
                        </label>
                        <label class="field compact-field">
                          <span>告急低于 ({{ meter.unit }})</span>
                          <input
                            v-model.number="alertForm.meterRules[meter.id].criticalRemainingBelow"
                            type="number"
                            min="0"
                            step="any"
                            placeholder="选填"
                          />
                        </label>
                        <label v-if="meter.limit !== null" class="field compact-field">
                          <span>警告比例低于 (%)</span>
                          <input
                            v-model.number="alertForm.meterRules[meter.id].remainingPercentBelow"
                            type="number"
                            min="0"
                            max="100"
                            step="1"
                            placeholder="选填"
                          />
                        </label>
                        <label v-if="meter.limit !== null" class="field compact-field">
                          <span>告急比例低于 (%)</span>
                          <input
                            v-model.number="alertForm.meterRules[meter.id].criticalPercentBelow"
                            type="number"
                            min="0"
                            max="100"
                            step="1"
                            placeholder="选填"
                          />
                        </label>
                      </div>
                    </div>
                  </div>
                </template>
              </div>
            </section>

            <p v-if="errorMessage" class="notice notice-error" role="alert">
              <AlertTriangle :size="16" />
              {{ errorMessage }}
            </p>
          </div>

          <div class="modal-actions provider-modal-actions">
            <div class="test-request-row">
              <button class="button button-ghost" type="button" :disabled="testingRequest" @click="sendTestRequest">
                <Loader2 v-if="testingRequest" :size="16" class="spinning" />
                <Send v-else :size="16" />
                测试
              </button>
              <span v-if="testMessage" class="test-message">{{ testMessage }}</span>
            </div>
            <div class="modal-action-group">
              <button class="button button-ghost" type="button" :disabled="saving" @click="close">取消</button>
              <button class="button button-primary" type="submit" :disabled="saving">
                <Loader2 v-if="saving" :size="16" class="spinning" />
                <Save v-else-if="isEditing" :size="16" />
                <Plus v-else :size="16" />
                {{ isEditing ? "保存" : "添加" }}
              </button>
            </div>
          </div>
        </form>
      </div>
    </Transition>
  </teleport>
</template>
