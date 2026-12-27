<script setup lang="ts">
import { computed } from 'vue'
import { parseRichBlocks, type RichBlock } from '../../lib/richText'
import V4RichInline from './V4RichInline.vue'

const props = defineProps<{ text: string; inline?: boolean }>()

const blocks = computed<RichBlock[]>(() =>
  props.inline ? [{ type: 'p', text: props.text }] : parseRichBlocks(props.text),
)
</script>

<template>
  <span v-if="inline" class="v4-rt v4-rt--inline" lang="zh-CN"><V4RichInline :text="text" /></span>
  <div v-else class="v4-rt v4-rt--block" lang="zh-CN">
    <template v-for="(block, bi) in blocks" :key="bi">
      <blockquote v-if="block.type === 'quote'" class="v4-rt-quote">
        <V4RichInline :text="block.text" />
      </blockquote>
      <p v-else class="v4-rt-p">
        <V4RichInline :text="block.text" />
      </p>
    </template>
  </div>
</template>

<style scoped>
.v4-rt {
  white-space: normal;
  line-break: strict;
  overflow-wrap: break-word;
  word-break: normal;
}

.v4-rt--inline {
  white-space: pre-line;
  text-align: left;
}

.v4-rt-p {
  margin: 0;
  white-space: pre-line;
  text-align: left;
}

/* 简洁段落留白节奏 */
.v4-rt > * + * {
  margin-top: 0.75em;
}

.v4-rt-quote {
  margin: 0;
  padding: 0.6em 0.9em;
  border: 1px solid var(--white-08);
  border-radius: 8px;
  background: var(--white-03);
  color: var(--white-75);
  white-space: pre-line;
  line-height: 1.72;
}

.v4-rt > * + .v4-rt-quote,
.v4-rt > .v4-rt-quote + * {
  margin-top: 0.85em;
}
</style>
