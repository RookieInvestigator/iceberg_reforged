import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js'

/**
 * 统一后处理链：cruise 与 dive 走**同一条链**、同一套色调。
 *
 *   RenderPass（线性 HDR） → [UnrealBloom：只吃高光/发光节点] → GradePass
 *
 * GradePass 一次性完成：ACES 色调映射 + 暗角 + sRGB 编码 + 极轻胶片颗粒。
 * 软件渲染降档时只摘掉 Bloom —— 色调映射/暗角/颗粒完全不变（不会整体变暗或变色）。
 */

/** 后处理分辨率上限：不超过 DPR 1.5（集显 60fps 预算） */
export const MAX_POST_PIXEL_RATIO = 1.5
/** 克制上限：Bloom 只让高光轻微溢出，颗粒与暗角只做极轻的收边 */
export const MAX_BLOOM_STRENGTH = 0.2
export const MAX_GRAIN = 0.022
export const MAX_VIGNETTE = 0.22

const GRADE_VERTEX = /* glsl */ `
  precision highp float;
  uniform mat4 modelViewMatrix;
  uniform mat4 projectionMatrix;
  attribute vec3 position;
  attribute vec2 uv;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const GRADE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform float uVignette;
  uniform float uGrain;
  uniform float uSeed;
  uniform vec2 uResolution;
  varying vec2 vUv;

  #include <tonemapping_pars_fragment>
  #include <colorspace_pars_fragment>

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec3 col = texture2D(tDiffuse, vUv).rgb;

    // 色调映射（曝光由 env.exposure 驱动；toneMappingExposure 由 chunk 声明）
    col = ACESFilmicToneMapping(col);

    // 暗角：按画幅归一，四角压暗、中心不动
    vec2 q = (vUv - 0.5) * vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
    float vig = smoothstep(0.95, 0.25, length(q));
    col *= mix(1.0 - uVignette, 1.0, vig);

    col = sRGBTransferOETF(vec4(col, 1.0)).rgb;

    // 极轻胶片颗粒（显示空间，减弱动效下种子冻结）
    float n = hash12(vUv * uResolution + uSeed) - 0.5;
    col += n * uGrain;

    gl_FragColor = vec4(col, 1.0);
  }
`

class GradePass extends Pass {
  readonly uniforms: {
    tDiffuse: { value: THREE.Texture | null }
    toneMappingExposure: { value: number }
    uVignette: { value: number }
    uGrain: { value: number }
    uSeed: { value: number }
    uResolution: { value: THREE.Vector2 }
  }
  private material: THREE.RawShaderMaterial
  private fsQuad: FullScreenQuad

  constructor() {
    super()
    this.uniforms = {
      tDiffuse: { value: null },
      toneMappingExposure: { value: 1 },
      uVignette: { value: 0.3 },
      uGrain: { value: 0.03 },
      uSeed: { value: 0 },
      uResolution: { value: new THREE.Vector2(1, 1) },
    }
    this.material = new THREE.RawShaderMaterial({
      name: 'BergGradePass',
      uniforms: this.uniforms,
      vertexShader: GRADE_VERTEX,
      fragmentShader: GRADE_FRAGMENT,
    })
    this.fsQuad = new FullScreenQuad(this.material)
  }

  render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.uniforms.tDiffuse.value = readBuffer.texture
    if (this.renderToScreen) {
      renderer.setRenderTarget(null)
      this.fsQuad.render(renderer)
    } else {
      renderer.setRenderTarget(writeBuffer)
      if (this.clear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil)
      this.fsQuad.render(renderer)
    }
  }

  dispose(): void {
    this.material.dispose()
    this.fsQuad.dispose()
  }
}

export interface PostChainOptions {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.Camera
  width: number
  height: number
  /** 后处理像素比（调用方负责钳制到 MAX_POST_PIXEL_RATIO） */
  pixelRatio: number
  /** 是否启用 Bloom（软件渲染降档时关闭，其余完全一致） */
  bloom: boolean
}

export interface PostChain {
  readonly bloomEnabled: boolean
  setSize(width: number, height: number): void
  /** 环境插值写入：Bloom 强度 / 暗角 / 颗粒 / 曝光 */
  setGrade(bloomStrength: number, vignette: number, grain: number, exposure: number): void
  /** 颗粒种子（减弱动效下保持不变） */
  setSeed(seed: number): void
  render(): void
  dispose(): void
}

export function createPostChain(opts: PostChainOptions): PostChain {
  const composer = new EffectComposer(opts.renderer)
  composer.setPixelRatio(opts.pixelRatio)
  composer.setSize(opts.width, opts.height)

  composer.addPass(new RenderPass(opts.scene, opts.camera))

  let bloomPass: UnrealBloomPass | null = null
  if (opts.bloom) {
    // 阈值高、半径小：只吃高光（冰体亮面 / 强调色环），不把整片画面糊成一片光
    bloomPass = new UnrealBloomPass(new THREE.Vector2(opts.width, opts.height), 0.16, 0.4, 0.9)
    composer.addPass(bloomPass)
  }

  const gradePass = new GradePass()
  composer.addPass(gradePass)

  const resolution = gradePass.uniforms.uResolution.value
  resolution.set(Math.max(1, opts.width), Math.max(1, opts.height))

  return {
    bloomEnabled: opts.bloom,
    setSize(width: number, height: number) {
      composer.setSize(width, height)
      resolution.set(Math.max(1, width), Math.max(1, height))
    },
    setGrade(bloomStrength: number, vignette: number, grain: number, exposure: number) {
      if (bloomPass) bloomPass.strength = Math.min(MAX_BLOOM_STRENGTH, Math.max(0, bloomStrength))
      gradePass.uniforms.uVignette.value = Math.min(MAX_VIGNETTE, Math.max(0, vignette))
      gradePass.uniforms.uGrain.value = Math.min(MAX_GRAIN, Math.max(0, grain))
      gradePass.uniforms.toneMappingExposure.value = exposure
    },
    setSeed(seed: number) {
      gradePass.uniforms.uSeed.value = seed
    },
    render() {
      composer.render()
    },
    dispose() {
      bloomPass?.dispose()
      gradePass.dispose()
      composer.dispose()
    },
  }
}
