<template>
  <div :class="nimiShell ? 'nimiModel' : 'modelLoginGuide'">
    <template v-if="nimiShell">
      <el-button v-if="choice && reselect" size="small" :disabled="disabled" @click.stop="emit('adopt')">改用当前模型</el-button>
      <el-button text :disabled="disabled" :title="choice" @click.stop="openModel">
        <span class="modelLabel">{{ choice || '选择模型' }}</span>
        <span v-if="choice"> · 更改</span>
      </el-button>
    </template>
    <template v-else>
      <span>登录 Toonflow 后即可使用官方模型，无需手动配置 API Key。</span>
      <el-button type="primary" size="small" @click.stop="openLogin">前往登录</el-button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { inject } from "vue";
import { modelSlots, nimiShell } from "@/lib/nimiAi";

const props = defineProps<{ modelType: keyof typeof modelSlots; choice?: string; reselect?: boolean; disabled?: boolean }>();

const emit = defineEmits<{ dismiss: []; adopt: [] }>();
const openSettingsPanel = inject<(id: string) => void>("openSettingsPanel");

function openModel() {
  emit("dismiss");
  nimiShell?.openCenter({ section: "models", slotId: modelSlots[props.modelType] });
}

function openLogin() {
  emit("dismiss");
  openSettingsPanel?.("account");
}
</script>

<style lang="scss" scoped>
.nimiModel {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  .el-button { min-width: 0; padding: 0 6px; }
  :deep(.el-button > span) { min-width: 0; }
  .modelLabel { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}
.modelLoginGuide {
  display: grid;
  justify-items: center;
  gap: 12px;
  padding: 16px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
  white-space: normal;
}
</style>
