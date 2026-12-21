<template>
  <SideDrawer
    v-model="open"
    size="lg"
    :min-width="520"
    storage-key="skill-manager"
    title="技能管理"
    description="按环节启停、挂载与导入技能，所有修改保存后自动生效。"
  >
    <SkillManagerPanel embedded :focus-surface="focusSurface" @done="open = false" />
  </SideDrawer>
</template>

<script setup lang="ts">
import type { SkillSurface } from '~/composables/useSkills';

const open = defineModel<boolean>({ required: true });
defineProps<{ focusSurface?: SkillSurface }>();
</script>
