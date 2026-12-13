<script setup lang="ts">
/**
 * 3D 冰山 · 极简极地天幕着色器（WebGL2 GLSL，z-index: 1）。
 *
 * 保持极简纯粹：
 *  - 沿用站点主视觉极地拱弧色谱（余烬暖橙 → 冰川天蓝 → 深海墨蓝 → 纯黑），
 *    在第一幕下潜、第一幕 ↔ 第二幕切换、以及第二幕不同层级词条切换时，
 *    通过指数阻尼对色深与明暗遮罩做平滑连续过渡；
 *  - 移除一切噪点折纹与类别光斑，仅保留克制的慢速呼吸潮汐、微弱视差与柔顺暗角，
 *    配合 IGN（Interleaved Gradient Noise）防色带抖动消除暗部断层；
 *  - 不支持 WebGL2 时静默回退至 CSS 径向渐层。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { prefersReducedMotion } from '../../lib/motion'
import { createShaderCanvas, prepareFragmentShader, type ShaderCanvas } from '../../lib/shaderCanvas'

const props = withDefaults(
  defineProps<{
    offset: number
    span: number
    veilAlpha: number
    shatterMix: number
    flowSpeed: number
    vignetteScale: number
    pointerX: number
    pointerY: number
  }>(),
  {
    offset: 0,
    span: 0.96,
    veilAlpha: 0,
    shatterMix: 0,
    flowSpeed: 1,
    vignetteScale: 1,
    pointerX: 0,
    pointerY: 0,
  },
)

const containerRef = ref<HTMLDivElement>()
const useCssFallback = ref(false)

let shader: ShaderCanvas | null = null
let rafId = 0
let disposed = false
let paused = false
let lastTs = 0

// ── 指数阻尼当前态（第一幕 ↔ 第二幕与不同层级切换时丝滑流转） ──
let curOffset = props.offset
let curSpan = props.span
let curVeil = props.veilAlpha
let curShatter = props.shatterMix
let curVignette = props.vignetteScale
let curPointer: [number, number] = [props.pointerX, props.pointerY]
let flowPhase = 0

const UNIFORM_HEADER = /* glsl */ `
  in vec2 v_uv;
  out vec4 fragColor;
  uniform vec2 u_resolution;
  uniform float u_time;
  uniform float u_offset;
  uniform float u_span;
  uniform float u_veil;
  uniform float u_shatter;
  uniform float u_flowPhase;
  uniform float u_vignette;
  uniform vec2 u_pointer;
`

const FRAGMENT_BODY = /* glsl */ `
  // 严格对齐站点主视觉 9 阶色谱（纯橙红 -> 冰川天蓝 -> 深蓝 -> 纯黑）
  vec3 sampleSiteRamp(float p) {
    float k = clamp(p, 0.0, 1.0);
    const vec3 c0 = vec3(1.000, 0.165, 0.000); // #ff2a00 @ 0.00
    const vec3 c1 = vec3(1.000, 0.349, 0.000); // #ff5900 @ 0.07
    const vec3 c2 = vec3(0.886, 0.404, 0.082); // #e26715 @ 0.14
    const vec3 c3 = vec3(0.478, 0.678, 0.867); // #7aaddd @ 0.26
    const vec3 c4 = vec3(0.251, 0.463, 0.714); // #4076b6 @ 0.36
    const vec3 c5 = vec3(0.118, 0.282, 0.471); // #1e4878 @ 0.48
    const vec3 c6 = vec3(0.039, 0.102, 0.188); // #0a1a30 @ 0.62
    const vec3 c7 = vec3(0.016, 0.047, 0.094); // #040c18 @ 0.78
    const vec3 c8 = vec3(0.000, 0.000, 0.000); // #000000 @ 0.95

    if (k <= 0.07) return mix(c0, c1, k / 0.07);
    if (k <= 0.14) return mix(c1, c2, (k - 0.07) / 0.07);
    if (k <= 0.26) return mix(c2, c3, (k - 0.14) / 0.12);
    if (k <= 0.36) return mix(c3, c4, (k - 0.26) / 0.10);
    if (k <= 0.48) return mix(c4, c5, (k - 0.36) / 0.12);
    if (k <= 0.62) return mix(c5, c6, (k - 0.48) / 0.14);
    if (k <= 0.78) return mix(c6, c7, (k - 0.62) / 0.16);
    if (k <= 0.95) return mix(c7, c8, (k - 0.78) / 0.17);
    return c8;
  }

  // Interleaved Gradient Noise —— 消除 8-bit 暗部色阶断层
  float ign(vec2 px) {
    vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
    return fract(magic.z * fract(dot(px, magic.xy)));
  }

  void main() {
    vec2 uv = v_uv;

    // 极简低频潮汐呼吸 + 轻量指针视差（无噪点折纹）
    float tideY = sin(u_flowPhase * 0.26) * 0.016;
    float tideX = cos(u_flowPhase * 0.19) * 0.012;
    vec2 archCenter = vec2(
      0.5 + u_pointer.x * 0.016 + tideX,
      -0.02 + u_pointer.y * 0.010 + tideY * (0.4 + 0.6 * u_shatter)
    );

    // 第二幕略舒展拱弧视域，呈现开阔平稳的景深底幕
    float archW = 1.65 + u_shatter * 0.18;
    float archH = 1.00 + u_shatter * 0.08;
    vec2 archDelta = vec2((uv.x - archCenter.x) / archW, (uv.y - archCenter.y) / archH);
    float archR = clamp(length(archDelta), 0.0, 1.0);

    float depth = u_offset + (1.0 - archR) * u_span;
    vec3 col = sampleSiteRamp(depth);

    // 柔顺暗角轻纱（第二/三幕收敛画面明暗对比，保持极简纯净）
    vec2 vigDelta = (uv - 0.5) * vec2(1.02, 1.06);
    float vigR = clamp(length(vigDelta) * 1.32, 0.0, 1.0);
    float vigCurve = mix(0.76, 1.0, smoothstep(0.0, 1.0, vigR));
    float veilAmount = clamp(u_veil * vigCurve * u_vignette, 0.0, 0.92);
    vec3 veilCol = mix(vec3(0.008, 0.024, 0.055), vec3(0.0), vigR * 0.8);
    col = mix(col, veilCol, veilAmount);

    float dither = (ign(gl_FragCoord.xy) - 0.5) / 255.0;
    fragColor = vec4(clamp(col + dither, 0.0, 1.0), 1.0);
  }
`

const fallbackStyle = computed(() => {
  const c0 = '#040c18'
  const c1 = '#0a1a30'
  const c2 = '#1e4878'
  const c3 = '#4076b6'
  const ember = props.offset < 0.25 ? '#e26715' : '#1e4878'
  return {
    background: [
      `radial-gradient(ellipse 96% 92% at 50% 50%, rgba(2, 6, 14, ${(props.veilAlpha * 0.78).toFixed(3)}) 0%, rgba(0, 0, 0, ${props.veilAlpha.toFixed(3)}) 100%)`,
      `radial-gradient(165% 100% at 50% 102%, ${c0} 0%, ${c1} 35%, ${c2} 66%, ${c3} 86%, ${ember} 100%)`,
    ].join(', '),
  }
})

function uploadUniforms() {
  if (!shader) return
  shader.setUniforms({
    u_offset: curOffset,
    u_span: curSpan,
    u_veil: curVeil,
    u_shatter: curShatter,
    u_flowPhase: flowPhase,
    u_vignette: curVignette,
    u_pointer: curPointer,
  })
}

function tick(now: number) {
  rafId = 0
  if (disposed || paused) return
  const dt = lastTs > 0 ? Math.min(0.08, Math.max(0.001, (now - lastTs) * 0.001)) : 0.016
  lastTs = now

  const reduced = prefersReducedMotion()
  const k = reduced ? 1 : 1 - Math.exp(-dt * 2.8)

  curOffset += (props.offset - curOffset) * k
  curSpan += (props.span - curSpan) * k
  curVeil += (props.veilAlpha - curVeil) * k
  curShatter += (props.shatterMix - curShatter) * k
  curVignette += (props.vignetteScale - curVignette) * k
  curPointer = [
    curPointer[0] + (props.pointerX - curPointer[0]) * (1 - Math.exp(-dt * 4.5)),
    curPointer[1] + (props.pointerY - curPointer[1]) * (1 - Math.exp(-dt * 4.5)),
  ]

  if (!reduced) {
    flowPhase += dt * props.flowSpeed
  }

  uploadUniforms()
  rafId = requestAnimationFrame(tick)
}

function startLoop() {
  if (disposed || paused || rafId || useCssFallback.value) return
  lastTs = 0
  rafId = requestAnimationFrame(tick)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function pause() {
  paused = true
  stopLoop()
  shader?.pause()
}

function resume() {
  if (disposed) return
  paused = false
  shader?.resume()
  startLoop()
}

defineExpose({ pause, resume })

onMounted(() => {
  const el = containerRef.value
  if (!el) return
  try {
    shader = createShaderCanvas(el, {
      fragmentShader: prepareFragmentShader(FRAGMENT_BODY, UNIFORM_HEADER),
      resolutionScale: 1,
      fps: 60,
      uniforms: {
        u_offset: curOffset,
        u_span: curSpan,
        u_veil: curVeil,
        u_shatter: curShatter,
        u_flowPhase: flowPhase,
        u_vignette: curVignette,
        u_pointer: curPointer,
      },
    })
    startLoop()
  } catch {
    useCssFallback.value = true
  }
})

onBeforeUnmount(() => {
  disposed = true
  stopLoop()
  shader?.dispose()
  shader = null
})
</script>

<template>
  <div
    ref="containerRef"
    class="berg-backdrop"
    :style="useCssFallback ? fallbackStyle : undefined"
    aria-hidden="true"
  />
</template>

<style scoped>
.berg-backdrop {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background-color: #000000;
}
</style>
