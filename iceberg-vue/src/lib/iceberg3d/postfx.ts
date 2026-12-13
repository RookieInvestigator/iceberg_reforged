import * as THREE from 'three'

/**
 * 极简锐利渲染管线：直接走原生 WebGL MSAA + ACESFilmicToneMapping。
 * 彻底移除全屏 Bloom 模糊泛光，保留冰岩雕塑棱角与极细标点的锐度。
 */

export const MAX_POST_PIXEL_RATIO = 2

export interface PostChainOptions {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.Camera
  width: number
  height: number
  pixelRatio: number
  bloom?: boolean
  bloomStrength?: number
  bloomRadius?: number
  bloomThreshold?: number
}

export interface PostChain {
  readonly bloomEnabled: boolean
  setSize(width: number, height: number): void
  setBloomStrength(strength: number): void
  render(): void
  dispose(): void
}

export function createPostChain(opts: PostChainOptions): PostChain {
  return {
    bloomEnabled: false,
    setSize(_width: number, _height: number) {
      // renderer.setSize 已由调用方同步
    },
    setBloomStrength(_strength: number) {
      // 无 Bloom Pass
    },
    render() {
      opts.renderer.render(opts.scene, opts.camera)
    },
    dispose() {
      // 零额外离屏缓冲释放
    },
  }
}
