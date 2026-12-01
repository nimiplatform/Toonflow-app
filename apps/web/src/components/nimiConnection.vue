<template>
  <aside class="nimiConnection" aria-label="Nimi">
    <span aria-live="polite">{{ status }}</span>
    <button v-if="state.identity.status === 'unavailable'" :disabled="busy" @click="act(() => session.recheck())">重新检查连接</button>
    <button v-else-if="state.identity.status !== 'signed-in'" :disabled="busy || state.identity.status === 'checking'" @click="act(account)">
      登录 Nimi
    </button>
    <button
      v-else-if="!connected"
      :disabled="busy || state.runtime.status === 'connecting' || state.runtime.status === 'recovering'"
      @click="act(() => session.connectRuntime())">
      连接主电脑
    </button>
    <button v-if="connected" @click="act(showModels)">模型配置</button>
    <button v-if="remote && connected" @click="session.disconnectRuntime()">断开连接</button>
    <button v-if="remote && state.identity.status === 'signed-in'" :disabled="busy" @click="act(account)">退出账号</button>
    <span v-if="error || state.issue" role="alert">
      {{ error || (state.issue?.reasonCode === "runtime-service-unavailable" ? "请确认 Nimi Home 的 Runtime 正在运行。" : state.issue?.message) }}
    </span>
    <dialog ref="dialog" @close="error = ''">
      <h2>模型配置</h2>
      <label>
        配置记录
        <select v-model="selected" @change="act(readSelected)">
          <option v-for="record in records" :key="record.configRef" :value="record.configRef">{{ record.name }}</option>
        </select>
      </label>
      <ul>
        <li v-for="slot in slots" :key="slot.capabilityContract">{{ slot.capabilityContract }} · {{ slot.state }}</li>
      </ul>
      <span v-if="error" role="alert">{{ error }}</span>
      <footer>
        <button :disabled="busy || !selected || !connected" @click="act(save)">设为默认</button>
        <button @click="dialog?.close()">关闭</button>
      </footer>
    </dialog>
  </aside>
</template>

<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import type { NimiAppSession } from "@nimiplatform/kit/core/app-session";
import type { NimiAIConfigSnapshot } from "@nimiplatform/kit/core/sdk-contract";

const { session, configure } = defineProps<{ session: NimiAppSession; configure?: () => Promise<void> }>();
const state = shallowRef(session.getSnapshot());
onScopeDispose(
  session.subscribe(() => {
    state.value = session.getSnapshot();
  }),
);
const connected = computed(() => state.value.runtime.status === "connected");
const remote = session.account.kind === "app-session";
const status = computed(() => {
  if (state.value.identity.status === "checking") return "正在检查连接";
  if (state.value.identity.status === "signed-out") return "尚未登录 Nimi";
  return {
    connected: "已连接 Nimi",
    connecting: "正在连接主电脑",
    recovering: "正在恢复连接",
    unavailable: "Nimi 暂不可用",
    disconnected: "未连接主电脑",
  }[state.value.runtime.status];
});
const error = ref("");
const busy = ref(false);
const dialog = ref<HTMLDialogElement>();
const snapshot = shallowRef<NimiAIConfigSnapshot>();
const records = computed(() => snapshot.value?.records ?? []);
const slots = computed(() => snapshot.value?.effectiveSelections ?? []);
const selected = ref("");
function account() {
  if (session.account.kind === "home-managed") return session.account.openAccountOwner();
  return state.value.identity.status === "signed-in" ? session.account.signOut() : session.account.signIn();
}
async function act(action: () => Promise<void>) {
  busy.value = true;
  error.value = "";
  try {
    await action();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}
async function readSelected() {
  const runtime = session.getSnapshot().runtime;
  if (runtime.status !== "connected") throw new Error("请先连接主电脑");
  const result = await runtime.scope.client.aiConfig.get({ includeRecords: true, ...(selected.value ? { configRef: selected.value } : {}) });
  runtime.scope.signal.throwIfAborted();
  snapshot.value = result;
  selected.value = result.record?.configRef ?? "";
}
async function showModels() {
  if (configure) return configure();
  selected.value = "";
  await readSelected();
  dialog.value?.showModal();
}
async function save() {
  const runtime = session.getSnapshot().runtime;
  if (runtime.status !== "connected" || !snapshot.value) throw new Error("请先连接主电脑");
  const result = await runtime.scope.client.aiConfig.overwrite({
    record: { action: "make-default", configRef: selected.value },
    expectedRevision: snapshot.value.revision,
    capabilities: [],
  });
  runtime.scope.signal.throwIfAborted();
  await readSelected();
  if (result.outcome === "conflict") throw new Error("模型配置已更新，请重新选择");
  dialog.value?.close();
}
</script>

<style scoped>
.nimiConnection {
  position: fixed;
  z-index: 1000;
  right: 12px;
  bottom: 10px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  max-width: calc(100vw - 24px);
  padding: 6px 10px;
  border: 1px solid #7778;
  border-radius: 8px;
  background: Canvas;
  color: CanvasText;
  font:
    13px system-ui,
    sans-serif;
}
.nimiConnection button,
.nimiConnection select {
  font: inherit;
}
.nimiConnection dialog {
  width: min(420px, 85vw);
  max-height: 75vh;
  border: 1px solid #777;
  border-radius: 8px;
  padding: 18px;
  color: CanvasText;
  background: Canvas;
}
.nimiConnection dialog ul {
  max-height: 42vh;
  overflow-y: auto;
  padding-inline-start: 20px;
}
.nimiConnection dialog select {
  max-width: 100%;
}
.nimiConnection footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
