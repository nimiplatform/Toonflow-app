<template>
  <div class="modelLoginGuide">
    <el-button v-if="nimiShell" type="primary" size="small" @click.stop="openModel">选择模型</el-button>
    <template v-else>
      <span>登录 Toonflow 后即可使用官方模型，无需手动配置 API Key。</span>
      <el-button type="primary" size="small" @click.stop="openLogin">前往登录</el-button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { inject } from "vue";
import { modelSlots, nimiShell } from "@/lib/nimiAi";

const props = defineProps<{ modelType?: keyof typeof modelSlots }>();

const emit = defineEmits<{ dismiss: [] }>();
const openSettingsPanel = inject<(id: string) => void>("openSettingsPanel");

function openModel() {
  emit("dismiss");
  nimiShell?.openModelDrawer(modelSlots[props.modelType ?? "text"]);
}

function openLogin() {
  emit("dismiss");
  openSettingsPanel?.("account");
}
</script>

<style lang="scss" scoped>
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
