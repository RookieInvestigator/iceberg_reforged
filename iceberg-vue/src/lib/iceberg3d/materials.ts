import * as THREE from 'three'
import { PALETTE } from './theme'
import { mulberry32 } from './prng'

/**
 * 材质系统：**哑光建筑板岩与霜雪块面 + 透明舞台合成**。
 *
 * - 块面采用烘焙的 `aRestPos` 与 `aRestNorm` 决定「向阳霜雪 / 冷灰板岩 / 浪蚀湿冰」分布，
 *   确保碎冰飞出并旋转悬浮时，岩石与霜雪肌理依然牢牢附着在冰块晶体自身表面；
 * - 配合 `uShatter (0..1)`：合拢态展示真实水下深度光吸收，碎裂态自动剥离深渊遮暗，
 *   让深海层级的碎片同样以极高雕塑感与明暗对比悬停在巨型底层标题之前；
 * - 零泛光、零星点、零棱线荧光。
 */

export interface BergUniforms {
  uTime: { value: number }
  uWaterTime: { value: number }
  uWaterOpacity: { value: number }
  uSubmerge: { value: number }
  uShatter: { value: number }
  uFrostOffset: { value: number }
  uFresnelPower: { value: number }
  uSubsurface: { value: number }
  uClearcoat: { value: number }
  uCaustics: { value: number }
  uKeyDirView: { value: THREE.Vector3 }
  uIceFrost: { value: THREE.Color }
  uIceBody: { value: THREE.Color }
  uIceSlate: { value: THREE.Color }
  uIceRim: { value: THREE.Color }
  uIceDeep: { value: THREE.Color }
  uAbsorb: { value: number }
  uSkyHorizon: { value: THREE.Color }
  uWater: { value: THREE.Color }
  uWaterDeep: { value: THREE.Color }
  uAccent: { value: THREE.Color }
  uFocusCat: { value: THREE.Color }
  uHoverCat: { value: THREE.Color }
  uFocusOpacity: { value: number }
  uMirrorPass: { value: number }
  uNoiseField: { value: THREE.Texture | null }
  uReflection: { value: THREE.Texture | null }
  uResolution: { value: THREE.Vector2 }
  uKeyDirWorld: { value: THREE.Vector3 }
  uKeyColor: { value: THREE.Color }
  uKeyIntensity: { value: number }
  uHemiIntensity: { value: number }
  uRimColor: { value: THREE.Color }
  uRimIntensity: { value: number }
  uUnderColor: { value: THREE.Color }
  uUnderIntensity: { value: number }
  uFogColor: { value: THREE.Color }
  uFogDensity: { value: number }
  uExposure: { value: number }
  uRoughness: { value: number }
  uMetalness: { value: number }
}

/**
 * 256×256 无缝随机噪声场纹理（Glacial Nocturne 核心纹理源）：
 * 使用 RGBAFormat 以兼容所有 WebGL1/2 驱动，供冰岩层理、裂隙、焦散脉络与海面多频波纹共同采样。
 */
export function createNoiseFieldTexture(): THREE.DataTexture {
  const size = 256
  const mask = size - 1
  const rand = mulberry32(19810907)
  const base = new Float32Array(size * size)
  const bytes = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const v = Math.floor(rand() * 256)
    base[i] = v
    const o = i * 4
    bytes[o] = v
    bytes[o + 3] = 255
  }
  // G 通道预烘焙无缝双频 fBM，B 通道预烘焙中高频细节，R 保持原值兼容全部现有着色器
  const samplePeriodic = (x: number, y: number): number => {
    const x0 = Math.floor(x)
    const y0 = Math.floor(y)
    const fx = x - x0
    const fy = y - y0
    const ix0 = x0 & mask
    const iy0 = y0 & mask
    const ix1 = (ix0 + 1) & mask
    const iy1 = (iy0 + 1) & mask
    const a = base[iy0 * size + ix0]
    const b = base[iy0 * size + ix1]
    const c = base[iy1 * size + ix0]
    const d = base[iy1 * size + ix1]
    const top = a + (b - a) * fx
    const bot = c + (d - c) * fx
    return top + (bot - top) * fy
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x
      const o = idx * 4
      const fbm2 = 0.64 * base[idx] + 0.36 * samplePeriodic(x * 2, y * 2)
      const fbmHi = 0.56 * samplePeriodic(x * 2, y * 2) + 0.44 * samplePeriodic(x * 4, y * 4)
      bytes[o + 1] = Math.max(0, Math.min(255, Math.round(fbm2)))
      bytes[o + 2] = Math.max(0, Math.min(255, Math.round(fbmHi)))
    }
  }
  const tex = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat)
  tex.colorSpace = THREE.NoColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

export function createBergUniforms(noiseField: THREE.Texture | null = null): BergUniforms {
  return {
    uTime: { value: 0 },
    uWaterTime: { value: 0 },
    uWaterOpacity: { value: 0.44 },
    uSubmerge: { value: 0 },
    uShatter: { value: 0 },
    uFrostOffset: { value: 0 },
    uFresnelPower: { value: 2.7 },
    uSubsurface: { value: 0.84 },
    uClearcoat: { value: 0.88 },
    uCaustics: { value: 0.68 },
    uKeyDirView: { value: new THREE.Vector3(0.48, 0.66, 0.58) },
    uIceFrost: { value: new THREE.Color('#F0F6FC') },
    uIceBody: { value: new THREE.Color('#81A3C2') },
    uIceSlate: { value: new THREE.Color('#1E3348') },
    uIceRim: { value: new THREE.Color('#D4ECFF') },
    uIceDeep: { value: new THREE.Color(PALETTE.iceDeep) },
    uAbsorb: { value: 0.0044 },
    uSkyHorizon: { value: new THREE.Color(PALETTE.skyHorizon) },
    uWater: { value: new THREE.Color(PALETTE.water) },
    uWaterDeep: { value: new THREE.Color(PALETTE.waterDeep) },
    uAccent: { value: new THREE.Color(PALETTE.accent) },
    uFocusCat: { value: new THREE.Color(PALETTE.accent) },
    uHoverCat: { value: new THREE.Color(PALETTE.iceRim) },
    uFocusOpacity: { value: 1 },
    uMirrorPass: { value: 0 },
    uNoiseField: { value: noiseField },
    uReflection: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uKeyDirWorld: { value: new THREE.Vector3(0.48, 0.66, 0.58).normalize() },
    uKeyColor: { value: new THREE.Color('#FFF0DF') },
    uKeyIntensity: { value: 1.85 },
    uHemiIntensity: { value: 0.92 },
    uRimColor: { value: new THREE.Color('#D4ECFF') },
    uRimIntensity: { value: 0.96 },
    uUnderColor: { value: new THREE.Color('#2B7EC4') },
    uUnderIntensity: { value: 0.45 },
    uFogColor: { value: new THREE.Color('#1f3246') },
    uFogDensity: { value: 0.00018 },
    uExposure: { value: 1.0 },
    uRoughness: { value: 0.34 },
    uMetalness: { value: 0.1 },
  }
}

export interface ProceduralIceMaps {
  roughnessMap: THREE.DataTexture
  normalMap: THREE.DataTexture
}

export function createIceMaps(maxAnisotropy = 4): ProceduralIceMaps {
  const size = 192
  const rand = mulberry32(20260907)

  const roughData = new Uint8Array(size * size * 4)
  const heightField = new Float32Array(size * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x
      const strata = Math.sin(y * 0.14 + Math.sin(x * 0.06) * 2.1) * 0.5 + 0.5
      const drift = Math.sin(x * 0.11 - y * 0.08 + Math.cos(y * 0.12) * 1.2) * 0.5 + 0.5
      const grain = rand()
      const h = strata * 0.42 + drift * 0.36 + grain * 0.22
      heightField[idx] = h
      const rByte = Math.round((0.58 + h * 0.36) * 255)
      const o = idx * 4
      roughData[o] = rByte
      roughData[o + 1] = rByte
      roughData[o + 2] = rByte
      roughData[o + 3] = 255
    }
  }

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat)
  roughnessMap.colorSpace = THREE.NoColorSpace
  roughnessMap.wrapS = THREE.RepeatWrapping
  roughnessMap.wrapT = THREE.RepeatWrapping
  roughnessMap.repeat.set(4, 4)
  roughnessMap.anisotropy = Math.max(1, Math.min(8, maxAnisotropy))
  roughnessMap.needsUpdate = true

  const normData = new Uint8Array(size * size * 4)
  const strength = 1.9
  for (let y = 0; y < size; y++) {
    const yPrev = (y - 1 + size) % size
    const yNext = (y + 1) % size
    for (let x = 0; x < size; x++) {
      const xPrev = (x - 1 + size) % size
      const xNext = (x + 1) % size
      const dx = (heightField[y * size + xNext] - heightField[y * size + xPrev]) * strength
      const dy = (heightField[yNext * size + x] - heightField[yPrev * size + x]) * strength
      let nx = -dx
      let ny = -dy
      let nz = 1
      const len = Math.hypot(nx, ny, nz) || 1
      nx /= len
      ny /= len
      nz /= len
      const o = (y * size + x) * 4
      normData[o] = Math.round((nx * 0.5 + 0.5) * 255)
      normData[o + 1] = Math.round((ny * 0.5 + 0.5) * 255)
      normData[o + 2] = Math.round((nz * 0.5 + 0.5) * 255)
      normData[o + 3] = 255
    }
  }

  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat)
  normalMap.colorSpace = THREE.NoColorSpace
  normalMap.wrapS = THREE.RepeatWrapping
  normalMap.wrapT = THREE.RepeatWrapping
  normalMap.repeat.set(4, 4)
  normalMap.anisotropy = Math.max(1, Math.min(8, maxAnisotropy))
  normalMap.needsUpdate = true

  return { roughnessMap, normalMap }
}

export type BlockMaterialVariant = 'normal' | 'hover' | 'focus' | 'shard'

/**
 * 冰岩多面体块材质：物理清漆透晶 + 哑光建筑板岩双谱系平滑可调（normal / hover / focus / shard）。
 * 保留零泛光锐利晶体棱线，通过视角次表面内透射与浅海焦散呈现 Awwwards 级冰川量感。
 */
export function createBlockMaterial(
  shared: BergUniforms,
  maps?: ProceduralIceMaps,
  variant: BlockMaterialVariant = 'normal',
  shardColorHex?: string,
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: variant === 'normal' ? 0.34 : 0.24,
    metalness: 0.1,
    ior: 1.31,
    clearcoat: variant === 'normal' ? 0.56 : 0.76,
    clearcoatRoughness: 0.16,
    specularIntensity: 0.92,
    specularColor: new THREE.Color('#E8F4FF'),
    envMapIntensity: variant === 'normal' ? 0.56 : 0.74,
    flatShading: false,
    side: THREE.FrontSide,
    transparent: variant === 'focus',
    depthWrite: true,
    fog: true,
    roughnessMap: maps?.roughnessMap ?? null,
    normalMap: maps?.normalMap ?? null,
    normalScale: new THREE.Vector2(0.34, 0.34),
  })

  const modeVal =
    variant === 'shard' ? 3.0 : variant === 'focus' ? 2.0 : variant === 'hover' ? 1.0 : 0.0
  const shardColor = new THREE.Color(shardColorHex || PALETTE.iceRim)
  mat.customProgramCacheKey = () => `berg-block-crystal-${variant}-v8`

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = shared.uTime
    shader.uniforms.uIceFrost = shared.uIceFrost
    shader.uniforms.uIceBody = shared.uIceBody
    shader.uniforms.uIceSlate = shared.uIceSlate
    shader.uniforms.uIceRim = shared.uIceRim
    shader.uniforms.uIceDeep = shared.uIceDeep
    shader.uniforms.uAbsorb = shared.uAbsorb
    shader.uniforms.uSubmerge = shared.uSubmerge
    shader.uniforms.uShatter = shared.uShatter
    shader.uniforms.uFrostOffset = shared.uFrostOffset
    shader.uniforms.uFresnelPower = shared.uFresnelPower
    shader.uniforms.uSubsurface = shared.uSubsurface
    shader.uniforms.uClearcoat = shared.uClearcoat
    shader.uniforms.uCaustics = shared.uCaustics
    shader.uniforms.uKeyDirView = shared.uKeyDirView
    shader.uniforms.uAccent = shared.uAccent
    shader.uniforms.uFocusCat = shared.uFocusCat
    shader.uniforms.uHoverCat = shared.uHoverCat
    shader.uniforms.uFocusOpacity = shared.uFocusOpacity
    shader.uniforms.uMirrorPass = shared.uMirrorPass
    shader.uniforms.uNoiseField = shared.uNoiseField
    shader.uniforms.uSkyHorizon = shared.uSkyHorizon
    shader.uniforms.uShardCat = { value: shardColor }
    shader.uniforms.uVariant = { value: modeVal }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
          #include <common>
          attribute vec3 aRestPos;
          attribute vec3 aRestNorm;
          varying vec3 vRestPos;
          varying vec3 vRestNorm;
          varying float vWorldY;
        `,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
          #include <project_vertex>
          vRestPos = aRestPos;
          vRestNorm = normalize(aRestNorm);
          vWorldY = (modelMatrix * vec4(transformed, 1.0)).y;
        `,
      )

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
          #include <common>
          uniform float uTime;
          uniform vec3 uIceFrost;
          uniform vec3 uIceBody;
          uniform vec3 uIceSlate;
          uniform vec3 uIceRim;
          uniform vec3 uIceDeep;
          uniform vec3 uSkyHorizon;
          uniform float uAbsorb;
          uniform float uSubmerge;
          uniform float uShatter;
          uniform float uFrostOffset;
          uniform float uFresnelPower;
          uniform float uSubsurface;
          uniform float uClearcoat;
          uniform float uCaustics;
          uniform vec3 uKeyDirView;
          uniform vec3 uAccent;
          uniform vec3 uFocusCat;
          uniform vec3 uHoverCat;
          uniform float uFocusOpacity;
          uniform float uMirrorPass;
          uniform sampler2D uNoiseField;
          uniform vec3 uShardCat;
          uniform float uVariant;
          varying vec3 vRestPos;
          varying vec3 vRestNorm;
          varying float vWorldY;

          float gnNoise(vec2 a) {
            return texture2D(uNoiseField, a / 256.0).r;
          }
          float gnFbm(vec2 a) {
            return 0.50 * gnNoise(a)
                 + 0.26 * gnNoise(a * 2.12)
                 + 0.15 * gnNoise(a * 4.33)
                 + 0.09 * gnNoise(a * 9.00);
          }
          float gnGrain() {
            return (fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.005837)))) - 0.5) * 0.014;
          }
        `,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
          #include <color_fragment>
          // 平面镜反射 Pass 仅绘制水上实体（避免水下龙骨穿映至海面）
          if (uMirrorPass > 0.5 && vWorldY < -1.2) discard;

          vec3 wN = normalize(vRestNorm);
          float wy = vRestPos.y;
          float frostY = wy - uFrostOffset;

          // Glacial Nocturne 冰川层理 / 裂隙 / 矿物暗带噪声坐标（绑定在 aRestPos 上，碎冰旋转不滑移）
          vec2 gUv = vec2(
            vRestPos.x + vRestPos.z * 0.71,
            vRestPos.y + 0.12 * vRestPos.x - 0.08 * vRestPos.z
          ) * 0.14;
          float gnCut = gnFbm(gUv * vec2(0.28, 0.52));
          float gnLayer = gUv.y + gnCut * 0.78;
          float gnBand = gnNoise(vec2(gUv.x * 0.12, gnLayer * 9.0));
          float gnFrac = gnFbm(gUv * vec2(5.0, 0.46));
          float gnMineral = smoothstep(0.68, 0.79, gnNoise(vec2(gUv.x * 0.045, gnLayer * 1.4)))
                          * smoothstep(0.45, 0.64, gnCut);
          float gnRough = (gnBand - 0.5) * 0.09 + (gnFrac - 0.5) * 0.14 + (gnCut - 0.5) * 0.15 - gnMineral * 0.14;
          float gnShelf = 0.055 * (gnNoise(floor(gUv * vec2(1.4, 18.0))) - 0.5);

          float snowSlope = smoothstep(0.18, 0.64, wN.y);
          float aboveHeight = smoothstep(-10.0, 32.0, frostY);
          float summitFrost = smoothstep(38.0, 96.0, frostY) * 0.52;
          float frostMask = clamp(snowSlope * aboveHeight + summitFrost * (0.4 + 0.6 * snowSlope), 0.0, 1.0);

          float facetLight = clamp(dot(wN, normalize(vec3(0.55, 0.72, 0.42))) * 0.5 + 0.5, 0.0, 1.0);
          vec3 slateTone = mix(
            uIceSlate * 0.74,
            uIceBody * 1.12,
            clamp(0.22 + 0.34 * facetLight + gnRough * 2.1 + gnShelf * 1.8, 0.0, 1.0)
          );
          vec3 aboveAlbedo = mix(slateTone, uIceFrost, frostMask);
          aboveAlbedo += vec3(gnRough * 0.42 + gnShelf * 0.55);

          // Glacial Nocturne 深青湿润浪蚀浸润带：紧贴水线形成通透冰蓝过渡
          float wetSoak = exp(-max(0.0, wy) * 0.058) * (1.0 - smoothstep(-2.0, -34.0, wy)) * (1.0 - uShatter * 0.85);
          aboveAlbedo = mix(aboveAlbedo, vec3(0.035, 0.156, 0.197) + aboveAlbedo * 0.34, wetSoak * 0.86);

          vec3 subSlate = mix(
            uIceSlate * 0.78,
            uIceBody * 0.96,
            clamp(0.24 + 0.28 * facetLight + gnRough * 1.9 + gnShelf * 1.5, 0.0, 1.0)
          );
          float isSub = smoothstep(14.0, -34.0, wy);
          vec3 baseAlbedo = mix(aboveAlbedo, subSlate, isSub);

          // 碎裂悬浮态下对深渊块面略微提亮，确保在巨型标题前轮廓清晰雕塑感强
          baseAlbedo = mix(baseAlbedo, mix(uIceBody * 1.14, uIceFrost, clamp(0.42 + gnRough * 1.6 + 0.22 * facetLight, 0.0, 1.0)), uShatter * isSub * 0.72);

          if (uVariant > 0.5 && uVariant < 1.5) {
            baseAlbedo = mix(baseAlbedo, uIceFrost, 0.28);
          } else if (uVariant > 1.5 && uVariant < 2.5) {
            baseAlbedo = mix(baseAlbedo, uIceFrost, 0.38);
          } else if (uVariant > 2.5) {
            baseAlbedo = mix(baseAlbedo, uIceFrost, 0.14);
          }

          diffuseColor.rgb *= max(baseAlbedo, vec3(0.01));
        `,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
          // 结合锐利多面体几何折面法线（dFdx/dFdy）增强 Glacial Nocturne 级刀削晶体感
          vec3 flatN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
          vec3 crispN = normalize(mix(geometryNormal, flatN, 0.48));
          float ndv = saturate(abs(dot(crispN, geometryViewDir)));
          float bergFres = pow(1.0 - ndv, clamp(uFresnelPower, 1.0, 8.0));
          float sharpRim = pow(bergFres, 1.38);
          float aboveMask = max(smoothstep(-28.0, 16.0, vRestPos.y), uShatter);

          // 1) 透光冰晶次表面内透射散射
          float sssWeight = clamp(uSubsurface, 0.0, 1.5);
          if (sssWeight > 0.01) {
            vec3 backDir = normalize(uKeyDirView + crispN * 0.46);
            float backDot = pow(saturate(dot(geometryViewDir, -backDir)), 2.25);
            float rimScatter = 0.30 + 0.70 * pow(1.0 - ndv, 1.40);
            vec3 shallowCyan = mix(uIceBody, vec3(0.30, 0.51, 0.61), 0.62);
            vec3 sssTint = mix(mix(uIceBody, uIceRim, 0.56), shallowCyan, smoothstep(14.0, -96.0, vRestPos.y) * (1.0 - uShatter));
            outgoingLight += sssTint * backDot * rimScatter * sssWeight * (0.50 + 0.18 * uShatter);
          }

          // 2) Glacial Nocturne 锐利银青棱边高光 + 轻微破晓暖橙逆光冷暖对比
          float dawnKiss = pow(saturate(dot(-geometryViewDir, normalize(uKeyDirView))), 2.4) * smoothstep(-10.0, 48.0, vRestPos.y);
          vec3 edgeSilver = vec3(0.25, 0.30, 0.33) * (0.28 + max(0.0, dot(crispN, normalize(uKeyDirView)))) * 1.45;
          vec3 rimDisp = mix(uIceRim * 0.72 + edgeSilver + vec3(-0.04, 0.06, 0.14) * sharpRim * clamp(uClearcoat, 0.0, 1.5) * 0.5, vec3(1.0, 0.72, 0.46), dawnKiss * 0.42);
          outgoingLight += rimDisp * bergFres * (0.26 + 0.16 * clamp(uClearcoat, 0.0, 1.5)) * aboveMask;

          // 3) Glacial Nocturne 细脉焦散光丝（fBM 尖锐亮脊，替代正弦网格）
          float act1Mask = 1.0 - smoothstep(0.0, 0.52, uShatter);
          float causticZone = smoothstep(8.0, -8.0, vRestPos.y) * smoothstep(-240.0, -28.0, vRestPos.y);
          float causticAmt = clamp(uCaustics, 0.0, 1.5) * act1Mask * causticZone;
          if (causticAmt > 0.004) {
            vec2 cUv = vec2(
              vRestPos.x + vRestPos.z * 0.71,
              vRestPos.y + 0.12 * vRestPos.x - 0.08 * vRestPos.z
            ) * 0.14;
            float ca = gnFbm(cUv * 1.45 + vec2(uTime * 0.24, -uTime * 0.16));
            float vein = exp(-abs(ca - 0.53) * 52.0);
            float upFacing = saturate(vRestNorm.y * 0.48 + 0.56);
            outgoingLight += vec3(0.14, 0.34, 0.42) * vein * upFacing * causticAmt * 1.85;
          }

          if (uVariant > 0.5 && uVariant < 1.5) {
            vec3 hoverRim = mix(uIceRim * 0.3, uHoverCat * 0.44 + uIceRim * 0.16, uShatter);
            outgoingLight += hoverRim * bergFres + uIceRim * 0.09;
          } else if (uVariant > 1.5 && uVariant < 2.5) {
            outgoingLight += uFocusCat * bergFres * 0.48 + uIceRim * 0.14;
          } else if (uVariant > 2.5) {
            outgoingLight += uShardCat * bergFres * 0.38;
          }

          // 水下深渊光吸收平缓渐深，随 uShatter 平滑淡出
          float bergDepth = smoothstep(-2.0, 396.0, -vRestPos.y) * 396.0;
          float absorbRate = mix(uAbsorb * 0.80, uAbsorb * 1.0, uSubmerge);
          float transmit = mix(0.15 + 0.85 * exp(-bergDepth * absorbRate), 1.0, uShatter);
          outgoingLight = mix(uIceDeep, outgoingLight, transmit);

          // 贴合海平面的低层飘逸海雾（第一幕水上/水线交界柔和融入雾气）
          float mistFade = (1.0 - uShatter) * (1.0 - uMirrorPass);
          if (mistFade > 0.01) {
            float mistBand = exp(-abs(vWorldY) * 0.036);
            float mistWisp = 0.24 + 0.58 * gnFbm(vec2(vRestPos.x * 0.045 + uTime * 0.14, vRestPos.y * 0.18 + vRestPos.z * 0.025));
            float distFade = smoothstep(260.0, 920.0, length(vViewPosition));
            outgoingLight = mix(outgoingLight, mix(uSkyHorizon, vec3(0.27, 0.344, 0.409), 0.5), clamp(mistBand * mistWisp * (0.14 + 0.42 * distFade) * mistFade, 0.0, 0.58));
          }

          // 电影胶片微抖动彻底消除暗部色阶断层
          outgoingLight += gnGrain();

          if (uVariant > 1.5 && uVariant < 2.5) {
            if (uFocusOpacity < 0.01) discard;
            diffuseColor.a *= clamp(uFocusOpacity, 0.0, 1.0);
          }

          #include <opaque_fragment>
        `,
      )
  }

  return mat
}

/**
 * Glacial Nocturne 平面镜反射 + 多频 fBM 动态海面（水上真实倒影 + 菲涅尔波脊碎光；
 * 水下仰望 Snell 亮窗与 fBM 焦散波纹）。
 */
export function createWaterPlaneMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uWaterTime: shared.uWaterTime,
      uWaterOpacity: shared.uWaterOpacity,
      uSubmerge: shared.uSubmerge,
      uShatter: shared.uShatter,
      uSkyHorizon: shared.uSkyHorizon,
      uWater: shared.uWater,
      uWaterDeep: shared.uWaterDeep,
      uIceRim: shared.uIceRim,
      uNoiseField: shared.uNoiseField,
      uReflection: shared.uReflection,
      uResolution: shared.uResolution,
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uWaterTime;
      varying vec3 vWorld;
      varying vec3 vNormal;

      void main() {
        vec3 p = position;
        float r = length(p.xz);
        float ampFade = smoothstep(880.0, 150.0, r);
        float t = uWaterTime * 0.56;
        float w1 = sin(p.x * 0.024 + p.z * 0.018 + t * 1.1) * 0.95;
        float w2 = cos(p.x * 0.018 - p.z * 0.032 - t * 0.85) * 0.62;
        float w3 = sin(p.x * 0.058 + p.z * 0.044 + t * 1.45) * 0.24;
        p.y += (w1 + w2 + w3) * ampFade;

        float dx = (cos(p.x * 0.024 + p.z * 0.018 + t * 1.1) * 0.023
                  - sin(p.x * 0.018 - p.z * 0.032 - t * 0.85) * 0.011
                  + cos(p.x * 0.058 + p.z * 0.044 + t * 1.45) * 0.014) * ampFade;
        float dz = (cos(p.x * 0.024 + p.z * 0.018 + t * 1.1) * 0.017
                  + sin(p.x * 0.018 - p.z * 0.032 - t * 0.85) * 0.020
                  + cos(p.x * 0.058 + p.z * 0.044 + t * 1.45) * 0.011) * ampFade;

        vNormal = normalize(vec3(-dx, 1.0, -dz));
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uWaterTime;
      uniform float uWaterOpacity;
      uniform float uSubmerge;
      uniform float uShatter;
      uniform vec3 uSkyHorizon;
      uniform vec3 uWater;
      uniform vec3 uWaterDeep;
      uniform vec3 uIceRim;
      uniform sampler2D uNoiseField;
      uniform sampler2D uReflection;
      uniform vec2 uResolution;
      varying vec3 vWorld;
      varying vec3 vNormal;

      float wNoise(vec2 a) {
        return texture2D(uNoiseField, a / 256.0).r;
      }
      float wFbm(vec2 a) {
        vec2 s = a / 256.0;
        return 0.72 * texture2D(uNoiseField, s).g
             + 0.28 * texture2D(uNoiseField, s * 4.33).b;
      }
      float wGrain() {
        return (fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.005837)))) - 0.5) * 0.016;
      }

      void main() {
        if (uWaterOpacity < 0.005) discard;
        float stageFade = 1.0 - smoothstep(0.0, 0.62, uShatter);
        if (stageFade < 0.01) discard;

        float camGrazing = smoothstep(1.8, 18.0, abs(cameraPosition.y));
        if (camGrazing < 0.01) discard;

        float rDist = length(vWorld.xz);
        float innerFeather = smoothstep(46.0, 102.0, rDist);
        float outerFade = 1.0 - smoothstep(320.0, 1220.0, rDist);
        float radialMask = innerFeather * outerFade;
        if (radialMask < 0.002) discard;

        vec3 viewVec = vWorld - cameraPosition;
        float dist = max(1.0, length(viewVec));
        vec3 d = viewVec / dist;

        // Glacial Nocturne 多频风浪场（对齐 18x 世界比例）
        vec2 a = vWorld.xz * vec2(0.085, 0.30);
        float t = uWaterTime * 0.36;
        float w = wFbm(a + vec2(t, t * 0.6));
        float rWave = wFbm(a * 3.6 + vec2(-t, w * 2.6 + t));
        float b = wNoise(a * vec2(12.0, 15.0) + rWave * 3.5 + t);
        float slope = (w - 0.5) * 0.65 + (rWave - 0.5) * 0.55 + (b - 0.5) * 0.16;

        float opacityScale = clamp(uWaterOpacity / 0.44, 0.0, 2.2);

        if (gl_FrontFacing && cameraPosition.y >= 0.0) {
          float fres = pow(1.0 - clamp(abs(d.y), 0.0, 1.0), 3.6);
          vec2 uv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
          uv.y = 1.0 - uv.y;
          uv += vec2((rWave - 0.5) * 0.040, slope * 0.24) * min(1.0, 260.0 / dist);
          vec4 reflSample = texture2D(uReflection, clamp(uv, 0.001, 0.999));

          // 倒影为空白天空处平滑回退至极地薄暮银蓝天色，避免透明画布产生黑洞
          vec3 skyFallback = mix(vec3(0.06, 0.11, 0.17), mix(vec3(0.27, 0.344, 0.409), uIceRim * 0.62, 0.4), smoothstep(0.32, 0.0, abs(d.y)));
          vec3 reflCol = mix(skyFallback, reflSample.rgb, clamp(reflSample.a, 0.0, 1.0));

          vec3 sunDir = normalize(vec3(-0.62, 0.34, -0.71));
          vec3 n = normalize(vNormal + vec3((rWave - 0.5) * 0.14, 0.0, slope * 0.16));
          float sunRefl = max(0.0, dot(reflect(d, n), sunDir));
          reflCol += vec3(0.88, 0.72, 0.58) * pow(sunRefl, 12.0) * 0.36;
          reflCol += vec3(1.0, 0.90, 0.78) * pow(sunRefl, 96.0) * 0.72;

          vec3 baseCol = vec3(0.012, 0.035, 0.059) + reflCol * (0.34 + fres * 0.56 + clamp(slope, -0.15, 0.35) * 0.95);
          // Glacial Nocturne 波脊冷银高光碎纹
          baseCol += vec3(0.27, 0.357, 0.43) * smoothstep(0.165, 0.28, slope) * (0.38 + reflCol.r * 0.6);
          baseCol = mix(baseCol, mix(uSkyHorizon, vec3(0.27, 0.344, 0.409), 0.45), smoothstep(420.0, 1200.0, dist) * 0.68);
          baseCol += wGrain();

          float reflBoost = clamp(reflSample.a * 0.36, 0.0, 0.28);
          float alpha = radialMask * stageFade * camGrazing * clamp((0.36 + 0.44 * fres + reflBoost) * opacityScale, 0.0, 0.92);
          gl_FragColor = vec4(baseCol, alpha);
        } else {
          // 水下仰望 Snell 折射亮窗与 Glacial Nocturne fBM 焦散波纹
          float ndv = clamp(abs(dot(-normalize(vNormal), -d)), 0.0, 1.0);
          float snell = smoothstep(0.38, 0.88, ndv);
          vec3 abyssCol = mix(vec3(0.012, 0.033, 0.055), vec3(0.16, 0.32, 0.39), smoothstep(-0.31, 0.74, -d.y));
          vec3 underCol = abyssCol * (0.9 + w * 0.57) + vec3(0.13, 0.22, 0.26) * smoothstep(0.06, 0.26, slope);
          underCol += vec3(0.36, 0.74, 0.90) * pow(w, 2.6) * snell * 0.38;
          underCol += wGrain();

          float alpha = radialMask * stageFade * camGrazing * clamp((0.28 + 0.36 * snell) * opacityScale, 0.0, 0.74);
          gl_FragColor = vec4(underCol, alpha);
        }
      }
    `,
  })
}

/**
 * 水下轻量体积焦散光束层：沿浅海龙骨外围柔和向下投射微光帷幕，仅在水下第一幕激活。
 */
export function createCausticShaftMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uSubmerge: shared.uSubmerge,
      uShatter: shared.uShatter,
      uCaustics: shared.uCaustics,
      uIceRim: shared.uIceRim,
      uWater: shared.uWater,
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uSubmerge;
      uniform float uShatter;
      uniform float uCaustics;
      uniform vec3 uIceRim;
      uniform vec3 uWater;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      void main() {
        float act1Mask = 1.0 - smoothstep(0.0, 0.42, uShatter);
        float subMask = smoothstep(0.04, 0.48, uSubmerge);
        float amt = clamp(uCaustics, 0.0, 1.5) * act1Mask * subMask;
        if (amt < 0.005) discard;

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresEdge = pow(abs(dot(normalize(vWorldNormal), viewDir)), 1.6);

        float vFade = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.86, vUv.y);
        float ang = vUv.x * 6.2831853;
        float streak1 = sin(ang * 7.0 + uTime * 0.24) * 0.5 + 0.5;
        float streak2 = sin(ang * 11.0 - uTime * 0.19 + 1.4) * 0.5 + 0.5;
        float rays = pow(streak1 * 0.58 + streak2 * 0.42, 2.2);

        vec3 col = mix(vec3(0.24, 0.68, 0.92), uIceRim, 0.36);
        float alpha = rays * vFade * fresEdge * amt * 0.085;
        if (alpha < 0.001) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  })
}

/**
 * 贴合真实水线轮廓的柔和泡沫与湿润浸润环带（随碎裂态柔和淡出）。
 */
export function createWaterlineFoamMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uWaterTime: shared.uWaterTime,
      uWaterOpacity: shared.uWaterOpacity,
      uShatter: shared.uShatter,
      uIceRim: shared.uIceRim,
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uWaterTime;
      uniform float uWaterOpacity;
      uniform float uShatter;
      uniform vec3 uIceRim;
      varying vec2 vUv;

      void main() {
        float stageFade = 1.0 - smoothstep(0.0, 0.45, uShatter);
        float opScale = clamp(uWaterOpacity / 0.44, 0.0, 1.6);
        if (stageFade * opScale < 0.005) discard;
        float ang = vUv.x * 6.2831853;
        float wave1 = sin(ang * 11.0 + uWaterTime * 0.6) * 0.5 + 0.5;
        float wave2 = cos(ang * 19.0 - uWaterTime * 0.45) * 0.5 + 0.5;
        float lace = smoothstep(0.28, 0.85, wave1 * 0.58 + wave2 * 0.42);
        float edge = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.22, vUv.y);
        float alpha = edge * (0.16 + 0.30 * lace) * stageFade * opScale;
        if (alpha < 0.002) discard;
        vec3 col = mix(uIceRim, vec3(1.0, 0.88, 0.78), 0.22 * wave1);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.65));
      }
    `,
  })
}

/**
 * Glacial Nocturne 飘浮碎海冰群材质（InstancedMesh 专用：逐实例微漂移、顶面霜雪、侧面暗青湿润浸润、碎裂态干净退场）。
 */
export function createFloeMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uSubmerge: shared.uSubmerge,
      uShatter: shared.uShatter,
      uMirrorPass: shared.uMirrorPass,
      uIceRim: shared.uIceRim,
    },
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying float vShade;

      void main() {
        vec4 q = vec4(position, 1.0);
        vec3 n = normal;
        vShade = 0.72 + 0.28 * fract(instanceMatrix[3].x * 3.413);
        float k = instanceMatrix[3].x * 0.13 + instanceMatrix[3].z * 0.09;
        q = instanceMatrix * q;
        q.y += 0.28 * sin(uTime * 0.72 + k);
        q.x += 1.45 * sin(uTime * 0.14 + k);
        q.z += 1.55 * cos(uTime * 0.17 + k);
        n = normalize(mat3(instanceMatrix) * n);
        vec4 wp = modelMatrix * q;
        vWorldPos = wp.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * n);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uSubmerge;
      uniform float uShatter;
      uniform float uMirrorPass;
      uniform vec3 uIceRim;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying float vShade;

      void main() {
        if (uMirrorPass > 0.5 && vWorldPos.y < -0.5) discard;
        float vis = (1.0 - smoothstep(0.0, 0.42, uShatter)) * (1.0 - smoothstep(0.25, 0.85, uSubmerge));
        if (vis < 0.01) discard;
        vec3 sunDir = normalize(vec3(-0.62, 0.52, -0.58));
        float key = max(0.0, dot(normalize(vWorldNorm), sunDir));
        float up = max(0.0, normalize(vWorldNorm).y);
        vec3 col = (vec3(0.058, 0.115, 0.15) + up * mix(vec3(0.42, 0.50, 0.56), uIceRim * 0.68, 0.35) + key * vec3(0.24, 0.28, 0.32)) * vShade;
        float distFade = 1.0 - smoothstep(320.0, 780.0, length(vWorldPos.xz));
        float alpha = vis * distFade;
        if (alpha < 0.02) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  })
}

/**
 * 极地远景雾化山脊剪影（第一幕衬托冰山宏伟纵深，带 fBM 飘雾与防色带微抖动，下潜或碎裂时干净退隐）。
 */
export function createPolarRidgeMaterial(
  shared: BergUniforms,
  baseColorHex: string,
  opacity: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uSubmerge: shared.uSubmerge,
      uShatter: shared.uShatter,
      uMirrorPass: shared.uMirrorPass,
      uNoiseField: shared.uNoiseField,
      uBaseColor: { value: new THREE.Color(baseColorHex) },
      uOpacity: { value: opacity },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aHeightFrac;
      varying float vH;
      varying vec3 vDir;
      varying vec3 vWorld;
      void main() {
        vH = aHeightFrac;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vDir = normalize(vec3(wp.x, 0.0, wp.z));
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uSubmerge;
      uniform float uShatter;
      uniform float uMirrorPass;
      uniform sampler2D uNoiseField;
      uniform vec3 uBaseColor;
      uniform float uOpacity;
      varying float vH;
      varying vec3 vDir;
      varying vec3 vWorld;

      float rGrain() {
        return (fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.005837)))) - 0.5) * 0.015;
      }

      void main() {
        float vis = (1.0 - smoothstep(0.0, 0.44, uSubmerge)) * (1.0 - smoothstep(0.0, 0.50, uShatter));
        if (vis < 0.005) discard;
        vec3 sunDir = normalize(vec3(-0.62, 0.0, -0.71));
        float sunKiss = pow(max(0.0, dot(vDir, sunDir)), 3.0);
        float ridgeStrata = texture2D(uNoiseField, vec2(atan(vDir.z, vDir.x) * 0.45 + uTime * 0.002, vH * 0.85)).r;
        vec3 col = mix(uBaseColor * 0.72, uBaseColor * (1.16 + 0.14 * (ridgeStrata - 0.5)), vH);
        col = mix(col, vec3(0.76, 0.62, 0.52), sunKiss * vH * 0.34);
        col += rGrain();
        float alpha = uOpacity * vis * smoothstep(0.0, 0.18, vH + 0.04) * (uMirrorPass > 0.5 ? 0.6 : 1.0);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  })
}

/**
 * 底层轻量统一冰川合批着色器（彻底取代 MeshPhysicalMaterial + PMREM + 多份碎片材质）：
 * - 顶点阶段通过 uBlockTex（RGBA32F, height=3, NearestFilter）按 aBlockId 读取位置/缩放/欧拉角/形态/染色/透明度；
 * - 单一着色程序覆盖常态、悬停、聚焦、碎裂四态与全部 3 幕（全冰山仅 2 次绘制调用，倒影仅 1 次水上绘制）；
 * - 内置解析极地天穹反射、Glacial Nocturne 冰川层理裂隙、深青湿润水线、细脉焦散、次表面内透射与轻量 ACES 色调映射。
 */
export function createUnifiedBergBatchMaterial(
  shared: BergUniforms,
  blockTex: THREE.DataTexture,
  blockTexWidth: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBlockTex: { value: blockTex },
      uBlockTexW: { value: Math.max(1, blockTexWidth) },
      uTime: shared.uTime,
      uSubmerge: shared.uSubmerge,
      uShatter: shared.uShatter,
      uFrostOffset: shared.uFrostOffset,
      uFresnelPower: shared.uFresnelPower,
      uSubsurface: shared.uSubsurface,
      uClearcoat: shared.uClearcoat,
      uCaustics: shared.uCaustics,
      uIceFrost: shared.uIceFrost,
      uIceBody: shared.uIceBody,
      uIceSlate: shared.uIceSlate,
      uIceRim: shared.uIceRim,
      uIceDeep: shared.uIceDeep,
      uAbsorb: shared.uAbsorb,
      uSkyHorizon: shared.uSkyHorizon,
      uMirrorPass: shared.uMirrorPass,
      uNoiseField: shared.uNoiseField,
      uKeyDirWorld: shared.uKeyDirWorld,
      uKeyColor: shared.uKeyColor,
      uKeyIntensity: shared.uKeyIntensity,
      uHemiIntensity: shared.uHemiIntensity,
      uRimColor: shared.uRimColor,
      uRimIntensity: shared.uRimIntensity,
      uUnderColor: shared.uUnderColor,
      uUnderIntensity: shared.uUnderIntensity,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
      uExposure: shared.uExposure,
      uRoughness: shared.uRoughness,
      uMetalness: shared.uMetalness,
    },
    transparent: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      attribute float aBlockId;
      attribute vec3 aRestPos;
      attribute vec3 aRestNorm;

      uniform sampler2D uBlockTex;
      uniform float uBlockTexW;

      varying vec3 vRestPos;
      varying vec3 vRestNorm;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying vec3 vCatCol;
      varying float vVariant;
      varying float vViewDist;

      void main() {
        float u = (aBlockId + 0.5) / uBlockTexW;
        vec4 r0 = texture2D(uBlockTex, vec2(u, 0.5 / 3.0));
        vec4 r2 = texture2D(uBlockTex, vec2(u, 2.5 / 3.0));

        float sc = r0.w;
        float op = r2.w;
        if (op < 0.008 || sc <= 0.0005) {
          vRestPos = vec3(0.0);
          vRestNorm = vec3(0.0, 1.0, 0.0);
          vWorldPos = vec3(0.0);
          vWorldNorm = vec3(0.0, 1.0, 0.0);
          vCatCol = vec3(0.0);
          vVariant = 0.0;
          vViewDist = 0.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        vec4 r1 = texture2D(uBlockTex, vec2(u, 1.5 / 3.0));
        vec3 p = position * sc;
        vec3 localP;
        vec3 localN;
        if (dot(r1.xyz, r1.xyz) > 1e-8) {
          float cx = cos(r1.x), sx = sin(r1.x);
          float cy = cos(r1.y), sy = sin(r1.y);
          float cz = cos(r1.z), sz = sin(r1.z);

          float px1 = p.x * cz - p.y * sz;
          float py1 = p.x * sz + p.y * cz;
          float px2 = px1 * cy + p.z * sy;
          float pz2 = -px1 * sy + p.z * cy;
          localP = vec3(px2, py1 * cx - pz2 * sx, py1 * sx + pz2 * cx) + r0.xyz;

          float nx1 = normal.x * cz - normal.y * sz;
          float ny1 = normal.x * sz + normal.y * cz;
          float nx2 = nx1 * cy + normal.z * sy;
          float nz2 = -nx1 * sy + normal.z * cy;
          localN = normalize(vec3(nx2, ny1 * cx - nz2 * sx, ny1 * sx + nz2 * cx));
        } else {
          localP = p + r0.xyz;
          localN = normalize(normal);
        }

        vec4 wp = modelMatrix * vec4(localP, 1.0);
        vec3 wn = normalize(mat3(modelMatrix) * localN);
        vec4 mv = viewMatrix * wp;

        vRestPos = aRestPos;
        vRestNorm = normalize(aRestNorm);
        vWorldPos = wp.xyz;
        vWorldNorm = wn;
        vCatCol = r2.rgb;
        vVariant = r1.w;
        vViewDist = length(mv.xyz);

        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uSubmerge;
      uniform float uShatter;
      uniform float uFrostOffset;
      uniform float uFresnelPower;
      uniform float uSubsurface;
      uniform float uClearcoat;
      uniform float uCaustics;
      uniform vec3 uIceFrost;
      uniform vec3 uIceBody;
      uniform vec3 uIceSlate;
      uniform vec3 uIceRim;
      uniform vec3 uIceDeep;
      uniform float uAbsorb;
      uniform vec3 uSkyHorizon;
      uniform float uMirrorPass;
      uniform sampler2D uNoiseField;
      uniform vec3 uKeyDirWorld;
      uniform vec3 uKeyColor;
      uniform float uKeyIntensity;
      uniform float uHemiIntensity;
      uniform vec3 uRimColor;
      uniform float uRimIntensity;
      uniform vec3 uUnderColor;
      uniform float uUnderIntensity;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uExposure;
      uniform float uRoughness;
      uniform float uMetalness;

      varying vec3 vRestPos;
      varying vec3 vRestNorm;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying vec3 vCatCol;
      varying float vVariant;
      varying float vViewDist;

      float gnNoise(vec2 a) {
        return texture2D(uNoiseField, a / 256.0).r;
      }
      // 复用预烘焙无缝双频 G/B 通道，将 4 次相关纹理读取压缩为 2 次
      float gnFbm(vec2 a) {
        vec2 s = a / 256.0;
        return 0.72 * texture2D(uNoiseField, s).g
             + 0.28 * texture2D(uNoiseField, s * 4.33).b;
      }
      float gnFbmFast(vec2 a) {
        return texture2D(uNoiseField, a / 256.0).g;
      }
      float gnGrain() {
        return (fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.005837)))) - 0.5) * 0.013;
      }
      vec3 acesFilm(vec3 x) {
        const float a = 2.51;
        const float b = 0.03;
        const float c = 2.43;
        const float d = 0.59;
        const float e = 0.14;
        return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
      }
      vec3 linearToSrgb(vec3 c) {
        return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
      }

      void main() {
        // 零 discard：完整启用硬件 Early-Z / Hi-Z 深度遮挡剔除

        vec3 wRestN = normalize(vRestNorm);
        float wy = vRestPos.y;
        float frostY = wy - uFrostOffset;

        // Glacial Nocturne 冰川层理 / 裂隙 / 矿物暗带（绑定 aRestPos，旋转悬浮绝不滑移）
        vec2 gUv = vec2(
          vRestPos.x + vRestPos.z * 0.71,
          vRestPos.y + 0.12 * vRestPos.x - 0.08 * vRestPos.z
        ) * 0.14;
        float gnRough = 0.0;
        float gnShelf = 0.0;
        if (uMirrorPass < 0.5) {
          float gnCut = gnFbmFast(gUv * vec2(0.28, 0.52));
          float gnLayer = gUv.y + gnCut * 0.78;
          float gnBand = gnNoise(vec2(gUv.x * 0.12, gnLayer * 9.0));
          float gnFrac = gnFbmFast(gUv * vec2(5.0, 0.46));
          float gnMineral = smoothstep(0.68, 0.79, gnBand) * smoothstep(0.45, 0.64, gnCut);
          gnRough = (gnBand - 0.5) * 0.09 + (gnFrac - 0.5) * 0.14 + (gnCut - 0.5) * 0.15 - gnMineral * 0.14;
          gnShelf = 0.055 * (gnBand - 0.5);
        }

        float snowSlope = smoothstep(0.18, 0.64, wRestN.y);
        float aboveHeight = smoothstep(-10.0, 32.0, frostY);
        float summitFrost = smoothstep(38.0, 96.0, frostY) * 0.52;
        float frostMask = clamp(snowSlope * aboveHeight + summitFrost * (0.4 + 0.6 * snowSlope), 0.0, 1.0);

        float facetLight = clamp(dot(wRestN, normalize(vec3(0.55, 0.72, 0.42))) * 0.5 + 0.5, 0.0, 1.0);
        vec3 slateTone = mix(
          uIceSlate * 0.74,
          uIceBody * 1.12,
          clamp(0.22 + 0.34 * facetLight + gnRough * 2.1 + gnShelf * 1.8, 0.0, 1.0)
        );
        vec3 aboveAlbedo = mix(slateTone, uIceFrost, frostMask);
        aboveAlbedo += vec3(gnRough * 0.42 + gnShelf * 0.55);

        // 深青湿润浪蚀浸润带
        float wetSoak = exp(-max(0.0, wy) * 0.058) * (1.0 - smoothstep(-2.0, -34.0, wy)) * (1.0 - uShatter * 0.85);
        aboveAlbedo = mix(aboveAlbedo, vec3(0.035, 0.156, 0.197) + aboveAlbedo * 0.34, wetSoak * 0.86);

        vec3 subSlate = mix(
          uIceSlate * 0.78,
          uIceBody * 0.96,
          clamp(0.24 + 0.28 * facetLight + gnRough * 1.9 + gnShelf * 1.5, 0.0, 1.0)
        );
        float isSub = smoothstep(14.0, -34.0, wy);
        vec3 albedo = mix(aboveAlbedo, subSlate, isSub);
        albedo = mix(albedo, mix(uIceBody * 1.14, uIceFrost, clamp(0.42 + gnRough * 1.6 + 0.22 * facetLight, 0.0, 1.0)), uShatter * isSub * 0.72);

        if (vVariant > 0.5 && vVariant < 1.5) {
          albedo = mix(albedo, uIceFrost, 0.26);
        } else if (vVariant > 1.5 && vVariant < 2.5) {
          albedo = mix(albedo, uIceFrost, 0.36);
        } else if (vVariant > 2.5) {
          albedo = mix(albedo, uIceFrost, 0.14);
        }
        albedo = max(albedo, vec3(0.01));

        // 结合几何折面法线强化刀削冰川棱角
        vec3 N = normalize(vWorldNorm);
        #ifdef GL_OES_standard_derivatives
        vec3 flatN = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        N = normalize(mix(N, flatN, 0.48));
        #else
        if (gl_FrontFacing == false) N = -N;
        #endif
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uKeyDirWorld);
        vec3 H = normalize(L + V);
        vec3 rimDir = normalize(vec3(-0.72, 0.38, -0.58));

        // 精简直接三灯 + 解析天穹高光（零 PMREM / 零 Clearcoat 双叶开销）
        float ndl = max(0.0, dot(N, L));
        float ndv = clamp(abs(dot(N, V)), 0.0, 1.0);
        float ndh = max(0.0, dot(N, H));
        float specPow = mix(92.0, 18.0, clamp(uRoughness, 0.05, 0.95));
        float spec = pow(ndh, specPow) * (0.35 + 0.75 * clamp(uClearcoat, 0.0, 1.5));

        vec3 hemiSky = mix(uIceSlate * 0.55, uIceRim * 0.85, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
        vec3 direct = albedo * (uKeyColor * ndl * uKeyIntensity * 0.62 + hemiSky * uHemiIntensity * 0.42);
        direct += albedo * (uRimColor * max(0.0, dot(N, rimDir)) * uRimIntensity * 0.24);
        direct += albedo * (uUnderColor * max(0.0, -N.y) * uUnderIntensity * 0.48);

        // 解析镜面高光与冰川金属光泽（替代双次 PMREM 环境反射）
        vec3 reflDir = reflect(-V, N);
        float skyBand = smoothstep(-0.25, 0.75, reflDir.y);
        vec3 envSpec = mix(uIceSlate * 0.4, mix(uSkyHorizon, uIceRim, 0.6), skyBand);
        float fresEnv = pow(1.0 - ndv, 3.2);
        vec3 lit = direct + (uKeyColor * spec * 0.72 + envSpec * fresEnv * (0.28 + uMetalness * 0.65)) * mix(1.0, 0.85, uRoughness);

        // 1) 次表面内透射
        float sssWeight = clamp(uSubsurface, 0.0, 1.5);
        if (sssWeight > 0.01) {
          vec3 backDir = normalize(L + N * 0.46);
          float backDot = pow(clamp(dot(V, -backDir), 0.0, 1.0), 2.25);
          float rimScatter = 0.30 + 0.70 * pow(1.0 - ndv, 1.40);
          vec3 shallowCyan = mix(uIceBody, vec3(0.30, 0.51, 0.61), 0.62);
          vec3 sssTint = mix(mix(uIceBody, uIceRim, 0.56), shallowCyan, smoothstep(14.0, -96.0, wy) * (1.0 - uShatter));
          lit += sssTint * backDot * rimScatter * sssWeight * (0.50 + 0.18 * uShatter);
        }

        // 2) 锐利银青棱边高光 + 轻微破晓暖橙逆光冷暖对比
        float bergFres = pow(1.0 - ndv, clamp(uFresnelPower, 1.0, 8.0));
        float sharpRim = pow(bergFres, 1.38);
        float aboveMask = max(smoothstep(-28.0, 16.0, wy), uShatter);
        float dawnKiss = pow(clamp(dot(-V, L), 0.0, 1.0), 2.4) * smoothstep(-10.0, 48.0, wy);
        vec3 edgeSilver = vec3(0.25, 0.30, 0.33) * (0.28 + max(0.0, dot(N, L))) * 1.45;
        vec3 rimDisp = mix(uIceRim * 0.72 + edgeSilver + vec3(-0.04, 0.06, 0.14) * sharpRim * clamp(uClearcoat, 0.0, 1.5) * 0.5, vec3(1.0, 0.72, 0.46), dawnKiss * 0.42);
        lit += rimDisp * bergFres * (0.26 + 0.16 * clamp(uClearcoat, 0.0, 1.5)) * aboveMask;

        // 3) 浅海 fBM 细脉焦散（区间守卫 + 双通道单次采样）
        float act1Mask = 1.0 - smoothstep(0.0, 0.52, uShatter);
        float causticZone = smoothstep(8.0, -8.0, wy) * smoothstep(-240.0, -28.0, wy);
        float causticAmt = clamp(uCaustics, 0.0, 1.5) * act1Mask * causticZone * (1.0 - uMirrorPass);
        if (causticAmt > 0.004) {
          float ca = gnFbmFast(gUv * 1.45 + vec2(uTime * 0.24, -uTime * 0.16));
          float vein = exp(-abs(ca - 0.53) * 52.0);
          float upFacing = clamp(wRestN.y * 0.48 + 0.56, 0.0, 1.0);
          lit += vec3(0.14, 0.34, 0.42) * vein * upFacing * causticAmt * 1.85;
        }

        // 4) 悬停 / 聚焦 / 关联碎片分类染色（零额外材质切换）
        if (vVariant > 0.5 && vVariant < 1.5) {
          vec3 hoverRim = mix(uIceRim * 0.3, vCatCol * 0.44 + uIceRim * 0.16, uShatter);
          lit += hoverRim * bergFres + uIceRim * 0.09;
        } else if (vVariant > 1.5 && vVariant < 2.5) {
          lit += vCatCol * bergFres * 0.48 + uIceRim * 0.14;
        } else if (vVariant > 2.5) {
          lit += vCatCol * bergFres * 0.38;
        }

        // 5) 水下深渊光吸收
        float bergDepth = smoothstep(-2.0, 396.0, -wy) * 396.0;
        float absorbRate = mix(uAbsorb * 0.80, uAbsorb * 1.0, uSubmerge);
        float transmit = mix(0.15 + 0.85 * exp(-bergDepth * absorbRate), 1.0, uShatter);
        lit = mix(uIceDeep, lit, transmit);

        // 6) 低层海雾（仅近海平面区间采样）
        float mistFade = (1.0 - uShatter) * (1.0 - uMirrorPass);
        if (mistFade > 0.01 && abs(vWorldPos.y) < 72.0) {
          float mistBand = exp(-abs(vWorldPos.y) * 0.036);
          float mistWisp = 0.24 + 0.58 * gnFbmFast(vec2(vRestPos.x * 0.045 + uTime * 0.14, vRestPos.y * 0.18 + vRestPos.z * 0.025));
          float distFade = smoothstep(260.0, 920.0, vViewDist);
          lit = mix(lit, mix(uSkyHorizon, vec3(0.27, 0.344, 0.409), 0.5), clamp(mistBand * mistWisp * (0.14 + 0.42 * distFade) * mistFade, 0.0, 0.58));
        }

        // 7) 指数场景雾 + ACES 色调映射 + sRGB 输出 + 微抖动防断层
        if (uFogDensity > 1e-6) {
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist);
          lit = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));
        }

        vec3 mapped = linearToSrgb(acesFilm(lit * max(0.2, uExposure))) + gnGrain();
        gl_FragColor = vec4(clamp(mapped, 0.0, 1.0), 1.0);
      }
    `,
  })
}

/**
 * 纯显卡运算水下几何轮廓气泡材质：
 * 彻底移除每帧 CPU 循环与 4 路动态缓冲上传，所有上升周期、轨道摆动、欧拉->四元数自转、相机视窗渐隐全在顶点着色器完成。
 */
export function createGpuBubbleMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    uniforms: {
      uTime: shared.uTime,
      uShatter: shared.uShatter,
      uSubmerge: shared.uSubmerge,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
      uFocusY: { value: 0 },
      uWindowRadius: { value: 210 },
      uReduced: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aRange;     // startY, endY, orbitR, ang0
      attribute vec4 aMotion;    // orbitSpeed, riseRate, risePhase, baseScale
      attribute vec4 aRot0Op;    // rot0.xyz, maxOpacity
      attribute vec4 aRotSpdIdx; // rotSpeed.xyz, idxOffset
      attribute vec3 aColor;

      uniform float uTime;
      uniform float uShatter;
      uniform float uSubmerge;
      uniform float uFocusY;
      uniform float uWindowRadius;
      uniform float uReduced;

      varying vec3 vColor;
      varying float vAlpha;
      varying float vFogDist;
      varying float vWorldY;

      vec3 applyEulerXYZ(vec3 v, vec3 r) {
        float cx = cos(r.x), sx = sin(r.x);
        float cy = cos(r.y), sy = sin(r.y);
        float cz = cos(r.z), sz = sin(r.z);
        float x1 = v.x * cz - v.y * sz;
        float y1 = v.x * sz + v.y * cz;
        float z1 = v.z;
        float x2 = x1 * cy + z1 * sy;
        float y2 = y1;
        float z2 = -x1 * sy + z1 * cy;
        return vec3(x2, y2 * cx - z2 * sx, y2 * sx + z2 * cx);
      }

      void main() {
        float act1Mask = 1.0 - smoothstep(0.0, 0.32, uShatter);
        float submergeGate = smoothstep(0.12, 0.45, uSubmerge);
        float cycle = uReduced > 0.5 ? 0.5 : fract(aMotion.z + uTime * aMotion.y);
        float risePulse = sin(cycle * 3.14159265);
        float worldY = aRange.x + cycle * (aRange.y - aRange.x);
        float distY = abs(worldY - uFocusY);
        float camWindow = 1.0 - smoothstep(uWindowRadius * 0.25, uWindowRadius, distY);
        float opacity = aRot0Op.w * risePulse * camWindow * submergeGate * act1Mask;

        vAlpha = opacity;
        vColor = aColor;
        if (opacity < 0.004 || worldY >= -2.0) {
          vFogDist = 0.0;
          vWorldY = 0.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        float ang = aRange.w + (uReduced > 0.5 ? 0.0 : uTime * aMotion.x);
        float swayR = uReduced > 0.5 ? 0.0 : sin(uTime * 0.8 + aRotSpdIdx.w) * 3.8;
        float r = aRange.z + swayR;
        vec3 offset = vec3(cos(ang) * r, worldY, sin(ang) * r);

        vec3 rot = aRot0Op.xyz + (uReduced > 0.5 ? vec3(0.0) : aRotSpdIdx.xyz * uTime);
        float sc = aMotion.w * (uReduced > 0.5 ? 1.0 : 0.48 + 0.52 * risePulse);
        vec3 worldPos = applyEulerXYZ(position * sc, rot) + offset;

        vWorldY = worldPos.y;
        vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
        vFogDist = length(mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vFogDist;
      varying float vWorldY;

      void main() {
        float underwaterClip = smoothstep(-2.0, -14.0, vWorldY);
        float alpha = vAlpha * underwaterClip;
        if (alpha < 0.005) discard;
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDist * vFogDist);
        vec3 finalCol = mix(vColor, uFogColor, clamp(fogFactor * 0.85, 0.0, 1.0));
        gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.42));
      }
    `,
  })
}
