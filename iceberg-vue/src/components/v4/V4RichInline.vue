<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { hrefKind, segmentDesc, type DescSeg } from '../../lib/richText'

const props = defineProps<{ text: string }>()

const segs = computed<DescSeg[]>(() => segmentDesc(props.text))
</script>

<template>
  <template v-for="(seg, si) in segs" :key="si">
    <a
      v-if="seg.href && hrefKind(seg.href) === 'external'"
      :href="seg.href"
      target="_blank"
      rel="noopener noreferrer"
      class="v4-rt-link"
      :class="{ 'v4-rt-em': seg.em, 'v4-rt-i': seg.italic, 'v4-rt-b': seg.bold }"
    >{{ seg.text }}</a>
    <a
      v-else-if="seg.href && hrefKind(seg.href) === 'hash'"
      :href="seg.href"
      class="v4-rt-link"
      :class="{ 'v4-rt-em': seg.em, 'v4-rt-i': seg.italic, 'v4-rt-b': seg.bold }"
    >{{ seg.text }}</a>
    <RouterLink
      v-else-if="seg.href"
      :to="seg.href"
      class="v4-rt-link"
      :class="{ 'v4-rt-em': seg.em, 'v4-rt-i': seg.italic, 'v4-rt-b': seg.bold }"
    >{{ seg.text }}</RouterLink>
    <span
      v-else-if="seg.em || seg.italic || seg.bold"
      :class="{ 'v4-rt-em': seg.em, 'v4-rt-i': seg.italic, 'v4-rt-b': seg.bold }"
    >{{ seg.text }}</span>
    <template v-else>{{ seg.text }}</template>
  </template>
</template>

<style scoped>
.v4-rt-i { font-style: italic; }
.v4-rt-b { font-weight: 700; }

.v4-rt-em {
  color: inherit;
  background: color-mix(in srgb, var(--color-accent) 22%, transparent);
  border-radius: 3px;
  padding: 0.02em 0.22em;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.v4-rt-link {
  color: var(--color-accent-soft);
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-decoration-color: color-mix(in srgb, currentColor 46%, transparent);
  text-underline-offset: 0.24em;
  transition: color 0.15s, text-decoration-color 0.15s;
}
.v4-rt-link:hover {
  color: var(--color-accent-bright);
  text-decoration-color: currentColor;
}
</style>
