<script setup lang="ts">
import { url } from '../../lib/baseUrl'

defineProps<{
  alt?: string
}>()

const wideLogoUrl = url('/assets/typede.svg')
const topLogoUrl = url('/assets/typede-top.svg')
const bottomLogoUrl = url('/assets/typede-bottom.svg')
</script>

<template>
  <span class="v4-tmark">
    <img
      :src="wideLogoUrl"
      :alt="alt ?? ''"
      class="v4-tmark-img v4-tmark-wide"
      decoding="sync"
      draggable="false"
    >
    <span class="v4-tmark-stack" aria-hidden="true">
      <img
        :src="topLogoUrl"
        alt=""
        class="v4-tmark-img v4-tmark-top"
        decoding="sync"
        draggable="false"
      >
      <img
        :src="bottomLogoUrl"
        alt=""
        class="v4-tmark-img v4-tmark-bottom"
        decoding="sync"
        draggable="false"
      >
    </span>
  </span>
</template>

<style scoped>
.v4-tmark {
  display: block;
  width: 100%;
  line-height: 0;
}
.v4-tmark-img {
  display: block;
  width: 100%;
  height: auto;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}
.v4-tmark-wide {
  aspect-ratio: 1620 / 301;
}
.v4-tmark-stack {
  display: none;
  flex-direction: column;
  align-items: center;
  width: 100%;
}
.v4-tmark-top {
  aspect-ratio: 1001 / 301;
}
.v4-tmark-bottom {
  width: 62%;
  margin-top: 3.6%;
  aspect-ratio: 620 / 301;
}

@media (max-width: 760px), (max-aspect-ratio: 92/100) {
  .v4-tmark-wide {
    display: none;
  }
  .v4-tmark-stack {
    display: flex;
  }
}
</style>
