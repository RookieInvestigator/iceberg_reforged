<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import GeoAvatar from '../modals/GeoAvatar.vue'
import { url } from '../../lib/baseUrl'

const props = withDefaults(
  defineProps<{
    author?: string
    avatar?: string
    size?: number
  }>(),
  {
    author: '',
    avatar: '',
    size: 24,
  },
)

const imgError = ref(false)
watch(() => props.avatar, () => {
  imgError.value = false
})

const hue = computed(() => {
  const s = props.author || 'iceberg'
  let h = 0
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0
  return Math.abs(h) % 360
})

const seed = computed(() => {
  const s = props.author || 'iceberg'
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
})

const sizePx = computed(() => `${props.size}px`)
const resolvedAvatar = computed(() => {
  const raw = props.avatar.trim()
  if (!raw) return ''
  return raw.startsWith('/') && !raw.startsWith('//') ? url(raw) : raw
})
const showImage = computed(() => Boolean(resolvedAvatar.value && !imgError.value))
</script>

<template>
  <span
    v-if="avatar || author"
    class="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white-15 bg-white-08 align-middle"
    :style="{ width: sizePx, height: sizePx }"
    aria-hidden="true"
  >
    <img
      v-if="showImage"
      :src="resolvedAvatar"
      :alt="author || '公告作者'"
      class="h-full w-full object-cover"
      loading="lazy"
      decoding="async"
      @error="imgError = true"
    />
    <GeoAvatar v-else class="!h-full !w-full" :seed="seed" :hue="hue" />
  </span>
</template>
