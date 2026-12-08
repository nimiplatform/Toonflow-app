<template>
  <header class="connectionBar" :class="{ desktop: !remote }" aria-label="Nimi">
    <strong v-if="remote">Toonflow</strong>
    <nimi-status-pill variant="pill" />
    <div class="slotPills" role="group" aria-label="AI models">
      <nimi-model-pill slot-id="main" />
      <nimi-model-pill slot-id="image" />
      <nimi-model-pill slot-id="video" />
      <nimi-model-pill slot-id="voice" />
      <nimi-model-pill slot-id="hand-pose" />
      <nimi-model-pill slot-id="normal-map" />
    </div>
  </header>
</template>
<script setup lang="ts">
import { onScopeDispose } from "vue";
import type { NimiShellElement } from "@nimiplatform/app-shell";
import { TOONFLOW_SLOT_BY_CONTRACT } from "../lib/nimiAi";

const { shell, remote } = defineProps<{ shell: NimiShellElement; remote: boolean }>();

function requestModels(event: Event) {
  const contract = (event as CustomEvent<string>).detail;
  const slotId = TOONFLOW_SLOT_BY_CONTRACT[contract] ?? "main";
  shell.openModelDrawer(slotId);
}

window.addEventListener("toonflow:open-models", requestModels);
onScopeDispose(() => {
  window.removeEventListener("toonflow:open-models", requestModels);
});
</script>
<style scoped>
:global(body.toonflowWeb) {
  margin: 0;
}
.connectionBar {
  box-sizing: border-box;
  min-height: 44px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--el-border-color-lighter, #e4e7ed);
}
.slotPills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
