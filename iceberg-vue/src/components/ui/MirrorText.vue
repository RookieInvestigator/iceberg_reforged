<script setup lang="ts">
/**
 * 按字镜像渲染一段文本：「廻戮戈」这三个字逐字左右翻转，其余原样。
 *
 * 用法与纯文本一致：`<MirrorText :text="item.title" />`。
 * 逐字翻转而不是整串翻转 —— 整串 scaleX(-1) 会把字序倒过来。
 */
import { computed } from 'vue'
import { splitRenderTokens } from '../../lib/iceberg/mirror'

const props = defineProps<{ text: string; squeeze?: boolean }>()

const tokens = computed(() => splitRenderTokens(props.text, props.squeeze))
</script>

<template>
  <template v-for="(seg, si) in tokens" :key="si">
    <span v-if="seg.mirror" class="mir-seq"><span v-for="(ch, ci) in seg.text" :key="ci" class="mir">{{ ch }}</span></span>
    <span v-else-if="seg.squeeze" class="pz" :class="`pz-${seg.squeeze}`">{{ seg.text }}</span>
    <template v-else>{{ seg.text }}</template>
  </template>
</template>

<style scoped>
/* inline 元素上 transform 不生效，必须 inline-block */
.mir {
  display: inline-block;
  transform: scaleX(-1);
}

.pz {
  display: inline-block;
  font-feature-settings: normal;
}

.pz-open {
  margin-left: -0.36em;
  margin-right: -0.04em;
}

.pz-close {
  margin-left: -0.04em;
  margin-right: -0.36em;
}

.pz-mid {
  margin-inline: -0.2em;
}
</style>
