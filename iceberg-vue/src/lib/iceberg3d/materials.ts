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
}

export function createBergUniforms(): BergUniforms {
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
  mat.customProgramCacheKey = () => `berg-block-crystal-${variant}-v7`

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
        `,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
          #include <project_vertex>
          vRestPos = aRestPos;
          vRestNorm = normalize(aRestNorm);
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
          uniform vec3 uShardCat;
          uniform float uVariant;
          varying vec3 vRestPos;
          varying vec3 vRestNorm;
        `,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
          #include <color_fragment>
          vec3 wN = normalize(vRestNorm);
          float wy = vRestPos.y;
          float frostY = wy - uFrostOffset;

          float snowSlope = smoothstep(0.20, 0.66, wN.y);
          float aboveHeight = smoothstep(-10.0, 32.0, frostY);
          float summitFrost = smoothstep(42.0, 98.0, frostY) * 0.48;
          float frostMask = clamp(snowSlope * aboveHeight + summitFrost * (0.4 + 0.6 * snowSlope), 0.0, 1.0);

          float strata = sin(wy * 0.14 + vRestPos.x * 0.045 - vRestPos.z * 0.035) * 0.5 + 0.5;
          float facetLight = clamp(dot(wN, normalize(vec3(0.55, 0.72, 0.42))) * 0.5 + 0.5, 0.0, 1.0);
          vec3 slateTone = mix(uIceSlate * 0.82, uIceBody * 1.12, 0.2 + 0.34 * strata + 0.46 * facetLight);
          vec3 aboveAlbedo = mix(slateTone, uIceFrost, frostMask);

          // 宽幅渐变潮湿冰带（-20..+14），带微透冷青折射光晕，消除水面锐利分割线
          float wetWave = sin(vRestPos.x * 0.07 + vRestPos.z * 0.06) * 2.2;
          float wetBand = exp(-pow((wy + 2.5 + wetWave) / 11.5, 2.0));
          vec3 glacialWet = mix(uIceSlate * 0.84, vec3(0.26, 0.54, 0.72), 0.44);
          aboveAlbedo = mix(aboveAlbedo, glacialWet, wetBand * 0.5);

          vec3 subSlate = mix(uIceSlate * 0.86, uIceBody * 0.96, 0.24 + 0.36 * strata + 0.4 * facetLight);
          float isSub = smoothstep(14.0, -34.0, wy);
          vec3 baseAlbedo = mix(aboveAlbedo, subSlate, isSub);

          // 碎裂悬浮态下对深渊块面略微提亮，确保在巨型标题前轮廓清晰雕塑感强
          baseAlbedo = mix(baseAlbedo, mix(uIceBody * 1.08, uIceFrost, 0.4 + 0.36 * strata), uShatter * isSub * 0.68);

          if (uVariant > 0.5 && uVariant < 1.5) {
            baseAlbedo = mix(baseAlbedo, uIceFrost, 0.28);
          } else if (uVariant > 1.5 && uVariant < 2.5) {
            baseAlbedo = mix(baseAlbedo, uIceFrost, 0.38);
          } else if (uVariant > 2.5) {
            baseAlbedo = mix(baseAlbedo, uIceFrost, 0.14);
          }

          diffuseColor.rgb *= baseAlbedo;
        `,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
          float ndv = saturate(abs(dot(geometryNormal, geometryViewDir)));
          float bergFres = pow(1.0 - ndv, clamp(uFresnelPower, 1.0, 8.0));
          float sharpRim = pow(bergFres, 1.38);
          float aboveMask = max(smoothstep(-28.0, 16.0, vRestPos.y), uShatter);

          // 1) 透光冰晶次表面内透射散射（无屏幕折射失真，完美保留三明治大字清晰度）
          float sssWeight = clamp(uSubsurface, 0.0, 1.5);
          if (sssWeight > 0.01) {
            vec3 backDir = normalize(uKeyDirView + geometryNormal * 0.46);
            float backDot = pow(saturate(dot(geometryViewDir, -backDir)), 2.35);
            float rimScatter = 0.28 + 0.72 * pow(1.0 - ndv, 1.45);
            vec3 shallowCyan = mix(uIceBody, vec3(0.32, 0.76, 0.96), 0.56);
            vec3 sssTint = mix(mix(uIceBody, uIceRim, 0.52), shallowCyan, smoothstep(14.0, -96.0, vRestPos.y) * (1.0 - uShatter));
            outgoingLight += sssTint * backDot * rimScatter * sssWeight * (0.48 + 0.16 * uShatter);
          }

          // 2) 锐利冷青晶棱轮廓高光与微弱色散边缘
          vec3 rimDisp = uIceRim + vec3(-0.04, 0.06, 0.14) * sharpRim * clamp(uClearcoat, 0.0, 1.5) * 0.45;
          outgoingLight += rimDisp * bergFres * (0.19 + 0.14 * clamp(uClearcoat, 0.0, 1.5)) * aboveMask;

          // 3) 浅海波纹双干涉程序化焦散（仅一幕水下浅海区亮起，进入碎裂舞台自动淡隐）
          float act1Mask = 1.0 - smoothstep(0.0, 0.52, uShatter);
          float causticZone = smoothstep(8.0, -7.0, vRestPos.y) * smoothstep(-215.0, -32.0, vRestPos.y);
          float causticAmt = clamp(uCaustics, 0.0, 1.5) * act1Mask * causticZone;
          if (causticAmt > 0.004) {
            vec2 p1 = vRestPos.xz * 0.052 + vec2(uTime * 0.19, -uTime * 0.14);
            vec2 p2 = vRestPos.xz * 0.041 - vec2(uTime * 0.13, uTime * 0.21) + vRestPos.y * 0.018;
            float w1 = abs(sin(p1.x + cos(p1.y * 1.35 + uTime * 0.42)) + cos(p1.y + sin(p1.x * 1.15 - uTime * 0.36)));
            float w2 = abs(sin(p2.x * 1.3 - cos(p2.y + uTime * 0.31)) + cos(p2.y * 1.2 + sin(p2.x - uTime * 0.27)));
            float causticNet = pow(clamp(1.0 - min(w1, w2) * 0.62, 0.0, 1.0), 3.1);
            float upFacing = saturate(vRestNorm.y * 0.52 + 0.54);
            vec3 causticCol = mix(vec3(0.32, 0.78, 0.96), uIceRim, 0.35);
            outgoingLight += causticCol * causticNet * upFacing * causticAmt * 0.54;
          }

          if (uVariant > 0.5 && uVariant < 1.5) {
            vec3 hoverRim = mix(uIceRim * 0.3, uHoverCat * 0.44 + uIceRim * 0.16, uShatter);
            outgoingLight += hoverRim * bergFres + uIceRim * 0.09;
          } else if (uVariant > 1.5 && uVariant < 2.5) {
            outgoingLight += uFocusCat * bergFres * 0.48 + uIceRim * 0.14;
          } else if (uVariant > 2.5) {
            outgoingLight += uShardCat * bergFres * 0.38;
          }

          // 水下深渊光吸收平缓渐深（带浅海透光缓冲），随 uShatter 平滑淡出
          float bergDepth = smoothstep(-2.0, 396.0, -vRestPos.y) * 396.0;
          float absorbRate = mix(uAbsorb * 0.82, uAbsorb * 1.0, uSubmerge);
          float transmit = mix(0.15 + 0.85 * exp(-bergDepth * absorbRate), 1.0, uShatter);
          outgoingLight = mix(uIceDeep, outgoingLight, transmit);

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
 * 极地微澜海面平面（穿越水面时自动随俯仰掠角轻雾消融，避免硬切穿屏；碎裂态淡出退场）。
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
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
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
      varying vec3 vWorld;

      void main() {
        if (uWaterOpacity < 0.005) discard;
        float stageFade = 1.0 - smoothstep(0.0, 0.65, uShatter);
        if (stageFade < 0.01) discard;

        // 相机靠近 y=0 掠过水面时柔和隐去薄海面切片感
        float camGrazing = smoothstep(2.0, 24.0, abs(cameraPosition.y));
        if (camGrazing < 0.01) discard;

        float r = length(vWorld.xz);
        float innerFeather = smoothstep(56.0, 118.0, r);
        float outerFade = 1.0 - smoothstep(210.0, 980.0, r);
        float radialMask = innerFeather * outerFade;
        if (radialMask < 0.002) discard;

        float swell1 = sin(vWorld.x * 0.032 + vWorld.z * 0.018 + uWaterTime * 0.28);
        float swell2 = cos(vWorld.x * 0.019 - vWorld.z * 0.036 - uWaterTime * 0.21);
        float ripple = (swell1 + swell2) * 0.5;

        vec3 aboveCol = mix(uWater, uSkyHorizon, 0.24 + 0.06 * ripple);
        vec3 belowCol = mix(uWaterDeep, uSkyHorizon, 0.34 + 0.08 * ripple);
        vec3 col = mix(aboveCol, belowCol, uSubmerge);

        float opacityScale = uWaterOpacity / 0.38;
        float baseAlpha = mix(uWaterOpacity, uWaterOpacity * 0.58, uSubmerge);
        float alpha = radialMask * stageFade * camGrazing * (baseAlpha - 0.1 * opacityScale * smoothstep(95.0, 260.0, r) * (1.0 - uSubmerge));
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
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
        float alpha = rays * vFade * fresEdge * amt * 0.068;
        if (alpha < 0.001) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  })
}
