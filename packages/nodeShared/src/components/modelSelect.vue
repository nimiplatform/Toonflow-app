<template>
  <component v-if="managed" :is="modelLoginGuide" :modelType="modelType"
    :class="$attrs.class" :choice="models[0]?.label" :reselect="!$attrs.modelValue"
    :disabled="!!$attrs.disabled" @adopt="emit('update:modelValue', getNodeModelKey(models[0]))" />
  <el-select v-else ref="selectRef" v-bind="$attrs" @update:modelValue="emit('update:modelValue', $event)">
    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps">
      <slot :name="slotName" v-bind="slotProps ?? {}" />
    </template>
    <template v-if="!models.length && !$attrs.loading && modelLoginGuide && !$slots.empty" #empty>
      <component :is="modelLoginGuide" :modelType="modelType" @dismiss="selectRef?.blur()" />
    </template>
  </el-select>
</template>

<script setup lang="ts">
import { inject, ref, type Component, type ComputedRef } from "vue";
import { ElSelect } from "element-plus";
import { getNodeModelKey } from "@toonflow/nodes-scaffold/nodeAi";

defineOptions({ inheritAttrs: false });
defineProps<{ models: readonly { providerId: string; modelId: string; label: string }[]; modelType: "text" | "image" | "video" | "audio" }>();
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const managed = inject("nimiNodeAi", undefined) !== undefined;
defineSlots<InstanceType<typeof ElSelect>["$slots"]>();
const selectRef = ref<InstanceType<typeof ElSelect>>();
const modelLoginGuide = inject<ComputedRef<Component | undefined> | undefined>("modelLoginGuide", undefined);
</script>
