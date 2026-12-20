<script setup lang="ts">
import { AlertTriangle, Keyboard, Loader2, Save, X } from "@lucide/vue";
import { onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { createDefaultGlobalAlertSettings, getQuotaBridge } from "../../shared/bridge";
import type { GlobalAlertSettings } from "../../shared/types";

const emit = defineEmits<{
  saved: [settings: GlobalAlertSettings];
  openChange: [isOpen: boolean];
}>();

const COOLDOWN_OPTIONS = [
  { label: "1 小时", value: 60 },
  { label: "4 小时（默认）", value: 240 },
  { label: "12 小时", value: 720 },
  { label: "24 小时", value: 1440 }
] as const;

const CRON_PRESETS = [
  { label: "每 15 分钟", value: "*/15 * * * *" },
  { label: "每 30 分钟（默认）", value: "*/30 * * * *" },
  { label: "每 1 小时", value: "0 * * * *" },
  { label: "每 2 小时", value: "0 */2 * * *" }
] as const;

const bridge = getQuotaBridge();
const isOpen = ref(false);
const loading = ref(false);
const saving = ref(false);
const errorMessage = ref("");
const backgroundScheduleSupported = ref(false);
const form = reactive<GlobalAlertSettings>(createDefaultGlobalAlertSettings());

function applySettings(settings: GlobalAlertSettings) {
  form.enabled = settings.enabled;
  form.notify = settings.notify;
  form.defaultRemainingPercentBelow = settings.defaultRemainingPercentBelow;
  form.defaultCooldownMinutes = settings.defaultCooldownMinutes;
  form.batchAggregate = settings.batchAggregate;
  form.quietHours.enabled = settings.quietHours.enabled;
  form.quietHours.start = settings.quietHours.start;
  form.quietHours.end = settings.quietHours.end;
  form.dynamicFeaturesEnabled = settings.dynamicFeaturesEnabled;
  form.backgroundScheduleEnabled = settings.backgroundScheduleEnabled;
  form.backgroundScheduleCron = settings.backgroundScheduleCron;
}

async function open() {
  isOpen.value = true;
  emit("openChange", true);
  errorMessage.value = "";
  loading.value = true;
  backgroundScheduleSupported.value = bridge.isBackgroundScheduleSupported();
  try {
    applySettings(await bridge.getAlertSettings());
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : "加载告警设置失败";
  } finally {
    loading.value = false;
  }
}

function close() {
  if (saving.value) {
    return;
  }
  isOpen.value = false;
  emit("openChange", false);
}

async function save() {
  saving.value = true;
  errorMessage.value = "";
  try {
    const saved = await bridge.saveAlertSettings({
      enabled: form.enabled,
      notify: form.notify,
      defaultRemainingPercentBelow: Number(form.defaultRemainingPercentBelow),
      defaultCooldownMinutes: Number(form.defaultCooldownMinutes),
      batchAggregate: form.batchAggregate,
      quietHours: {
        enabled: form.quietHours.enabled,
        start: form.quietHours.start,
        end: form.quietHours.end
      },
      dynamicFeaturesEnabled: form.dynamicFeaturesEnabled,
      backgroundScheduleEnabled: backgroundScheduleSupported.value ? form.backgroundScheduleEnabled : false,
      backgroundScheduleCron: form.backgroundScheduleCron
    });
    applySettings(saved);
    isOpen.value = false;
    emit("openChange", false);
    emit("saved", saved);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : "保存告警设置失败";
  } finally {
    saving.value = false;
  }
}

function openFloatingHotKeySetting() {
  bridge.redirectHotKeySetting("AI额度浮窗");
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

defineExpose({ open, close });
</script>

<template>
  <teleport to="body">
    <Transition name="modal-fade">
      <div v-if="isOpen" class="modal-layer" @click.self="close">
        <form
          class="modal-card alert-settings-modal glass-surface"
          role="dialog"
          aria-modal="true"
          aria-labelledby="alert-settings-title"
          @submit.prevent="save"
        >
          <div class="modal-heading">
            <div>
              <p class="eyebrow">Alerts &amp; Integration</p>
              <h2 id="alert-settings-title">提醒与 uTools 集成</h2>
            </div>
            <button class="icon-button" type="button" title="关闭" aria-label="关闭" @click="close">
              <X :size="18" />
            </button>
          </div>

          <div class="provider-modal-scroll">
            <div v-if="loading" class="empty-state" aria-live="polite">
              <Loader2 :size="20" class="spinning" />
              <span>正在加载设置</span>
            </div>

            <template v-else>
              <section class="settings-section">
                <span class="settings-section-title">低额度告警</span>

                <div class="alert-toggle-row">
                  <div class="alert-toggle-copy">
                    <strong>启用全局默认告警</strong>
                    <small>对所有有总额度/比例的站点启用默认低额度提醒（也可在单站点单独配置）</small>
                  </div>
                  <button
                    class="switch-button"
                    type="button"
                    role="switch"
                    :aria-checked="form.enabled"
                    aria-label="启用全局默认告警"
                    @click="form.enabled = !form.enabled"
                  ></button>
                </div>

                <div class="alert-toggle-row">
                  <div class="alert-toggle-copy">
                    <strong>桌面系统通知</strong>
                    <small>触发阈值时通过 uTools 系统通知推送提醒</small>
                  </div>
                  <button
                    class="switch-button"
                    type="button"
                    role="switch"
                    :aria-checked="form.notify"
                    aria-label="桌面系统通知"
                    @click="form.notify = !form.notify"
                  ></button>
                </div>

                <div class="alert-rule-grid">
                  <label class="field compact-field">
                    <span>默认剩余比例阈值 (%)</span>
                    <input
                      v-model.number="form.defaultRemainingPercentBelow"
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      required
                    />
                  </label>
                  <label class="field compact-field">
                    <span>默认提醒冷却</span>
                    <select v-model.number="form.defaultCooldownMinutes">
                      <option v-for="item in COOLDOWN_OPTIONS" :key="item.value" :value="item.value">
                        {{ item.label }}
                      </option>
                    </select>
                  </label>
                </div>

                <div class="alert-toggle-row">
                  <div class="alert-toggle-copy">
                    <strong>批量刷新合并通知</strong>
                    <small>一次全部刷新触发多个站点告警时，合并为单条汇总通知</small>
                  </div>
                  <button
                    class="switch-button"
                    type="button"
                    role="switch"
                    :aria-checked="form.batchAggregate"
                    aria-label="批量刷新合并通知"
                    @click="form.batchAggregate = !form.batchAggregate"
                  ></button>
                </div>
              </section>

              <section class="settings-section">
                <span class="settings-section-title">免打扰时段</span>

                <div class="alert-toggle-row">
                  <div class="alert-toggle-copy">
                    <strong>启用免打扰</strong>
                    <small>在指定时间段内静默系统通知（仍会在界面中标记告警）</small>
                  </div>
                  <button
                    class="switch-button"
                    type="button"
                    role="switch"
                    :aria-checked="form.quietHours.enabled"
                    aria-label="启用免打扰"
                    @click="form.quietHours.enabled = !form.quietHours.enabled"
                  ></button>
                </div>

                <div v-if="form.quietHours.enabled" class="quiet-hours-row">
                  <label class="field compact-field">
                    <span>开始时间</span>
                    <input v-model="form.quietHours.start" type="time" required />
                  </label>
                  <label class="field compact-field">
                    <span>结束时间</span>
                    <input v-model="form.quietHours.end" type="time" required />
                  </label>
                </div>
              </section>

              <section class="settings-section">
                <span class="settings-section-title">uTools 快捷集成</span>

                <div class="alert-toggle-row">
                  <div class="alert-toggle-copy">
                    <strong>同步站点动态指令</strong>
                    <small>自动为各站点注册 uTools 搜索框快捷指令，输入站点名即可直达并刷新</small>
                  </div>
                  <button
                    class="switch-button"
                    type="button"
                    role="switch"
                    :aria-checked="form.dynamicFeaturesEnabled"
                    aria-label="同步站点动态指令"
                    @click="form.dynamicFeaturesEnabled = !form.dynamicFeaturesEnabled"
                  ></button>
                </div>

                <template v-if="backgroundScheduleSupported">
                  <div class="alert-toggle-row">
                    <div class="alert-toggle-copy">
                      <strong>后台定时巡检（uTools v8）</strong>
                      <small>插件关闭时仍按周期在后台刷新到期站点并发送低额度通知</small>
                    </div>
                    <button
                      class="switch-button"
                      type="button"
                      role="switch"
                      :aria-checked="form.backgroundScheduleEnabled"
                      aria-label="后台定时巡检"
                      @click="form.backgroundScheduleEnabled = !form.backgroundScheduleEnabled"
                    ></button>
                  </div>

                  <label v-if="form.backgroundScheduleEnabled" class="field compact-field">
                    <span>后台巡检周期</span>
                    <select v-model="form.backgroundScheduleCron">
                      <option v-for="preset in CRON_PRESETS" :key="preset.value" :value="preset.value">
                        {{ preset.label }}
                      </option>
                    </select>
                  </label>
                </template>

                <div class="alert-toggle-row">
                  <div class="alert-toggle-copy">
                    <strong>桌面浮窗全局快捷键</strong>
                    <small>在 uTools 快捷键设置中为「AI额度浮窗」绑定一键显隐热键</small>
                  </div>
                  <button class="button button-ghost" type="button" @click="openFloatingHotKeySetting">
                    <Keyboard :size="15" />
                    <span>去设置</span>
                  </button>
                </div>
              </section>

              <p v-if="errorMessage" class="notice notice-error" role="alert" style="margin-top: 10px">
                <AlertTriangle :size="16" />
                {{ errorMessage }}
              </p>
            </template>
          </div>

          <div class="modal-actions">
            <button class="button button-ghost" type="button" :disabled="saving" @click="close">取消</button>
            <button class="button button-primary" type="submit" :disabled="saving || loading">
              <Loader2 v-if="saving" :size="16" class="spinning" />
              <Save v-else :size="16" />
              <span>保存设置</span>
            </button>
          </div>
        </form>
      </div>
    </Transition>
  </teleport>
</template>
