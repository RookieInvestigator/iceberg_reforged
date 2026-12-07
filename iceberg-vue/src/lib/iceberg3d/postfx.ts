import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'

/**
 * 后处理链（全部复用 three 自带 Pass，不自写色调映射）：
 *
 *   RenderPass（线性 HDR） → UnrealBloomPass（只吃光点 / 冰棱高光） → OutputPass（色调映射 + sRGB）
 *
 * 软件渲染降档时只摘掉 Bloom —— 色调映射与曝光完全不变（不会整体变暗或变色）。
 */

/** 后处理分辨率上限：不超过 DPR 1.5（集显 60fps 预算） */
export const MAX_POST_PIXEL_RATIO = 1.5

export interface PostChainOptions {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.Camera
  width: number
  height: number
  /** 后处理像素比（调用方负责钳制到 MAX_POST_PIXEL_RATIO） */
  pixelRatio: number
  bloom: boolean
  bloomStrength: number
  bloomRadius: number
  bloomThreshold: number
}

export interface PostChain {
  readonly bloomEnabled: boolean
  setSize(width: number, height: number): void
  /** Bloom 强度（0 = 关闭高光溢出） */
  setBloomStrength(strength: number): void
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
    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(opts.width, opts.height),
      opts.bloomStrength,
      opts.bloomRadius,
      opts.bloomThreshold,
    )
    composer.addPass(bloomPass)
  }

  const outputPass = new OutputPass()
  composer.addPass(outputPass)

  return {
    bloomEnabled: opts.bloom,
    setSize(width: number, height: number) {
      composer.setSize(width, height)
    },
    setBloomStrength(strength: number) {
      if (bloomPass) bloomPass.strength = Math.max(0, strength)
    },
    render() {
      composer.render()
    },
    dispose() {
      bloomPass?.dispose()
      outputPass.dispose()
      composer.dispose()
    },
  }
}
