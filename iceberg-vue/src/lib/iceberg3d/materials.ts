import * as THREE from 'three'
import { PALETTE } from './theme'
import { WATER_Y } from './diveLayout'

/**
 * 统一材质语言（「同一座冰山，两种介质」）
 *
 * 冰体 / 词条节点（宝石）/ 水面 / 天空 / 水下光柱 / 浮游颗粒全部从同一套着色思路出发：
 *   菲涅尔边缘光  +  假次表面散射（包裹光照 + 逆光透射）  +  深度吸收（越深越蓝越暗）
 * 颜色只取 theme.PALETTE 的三族（深渊蓝黑 / 冰青白 / 琥珀强调），不引入第四族颜色。
 *
 * 所有材质共享同一组 uniform 引用（createBergUniforms），环境插值（env.ts）只需
 * 写一次就能同时驱动冰体、宝石、水面与光柱 —— 这正是「两种介质共用一套渲染」的实现基础。
 */

export interface BergUniforms {
  uTime: { value: number }
  /** 0 = 水上，1 = 水下（模式切换时连续插值） */
  uUnderwater: { value: number }
  uWaterY: { value: number }
  uSunDir: { value: THREE.Vector3 }
  uSunColor: { value: THREE.Color }
  uAmbient: { value: THREE.Color }
  uRimColor: { value: THREE.Color }
  uDeepColor: { value: THREE.Color }
  uAbsorb: { value: number }
  uWaterColor: { value: THREE.Color }
  uWaterDeep: { value: THREE.Color }
  uSkyTop: { value: THREE.Color }
  uSkyHorizon: { value: THREE.Color }
  uFogColorSky: { value: THREE.Color }
  uBeamColor: { value: THREE.Color }
  uBeamIntensity: { value: number }
  uParticles: { value: number }
}

export function createBergUniforms(): BergUniforms {
  return {
    uTime: { value: 0 },
    uUnderwater: { value: 0 },
    uWaterY: { value: WATER_Y },
    uSunDir: { value: new THREE.Vector3(0.42, 0.82, 0.38).normalize() },
    uSunColor: { value: new THREE.Color(PALETTE.ice) },
    uAmbient: { value: new THREE.Color(PALETTE.water) },
    uRimColor: { value: new THREE.Color(PALETTE.ice) },
    uDeepColor: { value: new THREE.Color(PALETTE.waterDeep) },
    uAbsorb: { value: 0.0045 },
    uWaterColor: { value: new THREE.Color(PALETTE.water) },
    uWaterDeep: { value: new THREE.Color(PALETTE.waterDeep) },
    uSkyTop: { value: new THREE.Color(PALETTE.abyss) },
    uSkyHorizon: { value: new THREE.Color(PALETTE.water) },
    uFogColorSky: { value: new THREE.Color(PALETTE.abyss) },
    uBeamColor: { value: new THREE.Color(PALETTE.beam) },
    uBeamIntensity: { value: 0 },
    uParticles: { value: 0 },
  }
}

/** 共享着色片段：三种介质（冰 / 宝石 / 水）共用的光学模型 */
const BERG_COMMON = /* glsl */ `
  uniform float uTime;
  uniform float uUnderwater;
  uniform float uWaterY;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uAmbient;
  uniform vec3 uRimColor;
  uniform vec3 uDeepColor;
  uniform float uAbsorb;

  // 菲涅尔边缘光
  float bergFresnel(vec3 N, vec3 V, float power) {
    return pow(1.0 - clamp(dot(N, V), 0.0, 1.0), power);
  }

  // 假次表面散射：包裹光照（光能漫进冰里一点）+ 逆光透射（朝着光看时边缘透亮）
  float bergSss(vec3 N, vec3 V, vec3 L) {
    float ndl = dot(N, L);
    float wrap = clamp((ndl + 0.45) / 1.45, 0.0, 1.0);
    float back = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0) * (1.0 - clamp(ndl, 0.0, 1.0));
    return wrap * 0.55 + back * 0.45;
  }

  // 深度吸收：越深越蓝越暗（红光先被水吃掉）
  vec3 bergAbsorb(vec3 color, float worldY) {
    float depth = max(0.0, uWaterY - worldY);
    float k = exp(-depth * uAbsorb);
    vec3 tint = mix(vec3(0.16, 0.42, 0.66), vec3(1.0), k);
    return mix(uDeepColor, color * tint, 0.22 + 0.78 * k);
  }
`

function withFog(shared: BergUniforms, own: Record<string, THREE.IUniform> = {}): Record<string, THREE.IUniform> {
  return { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...shared, ...own }
}

/**
 * 低多边形冰体材质：面法线（屏幕导数，天然低多边形）+ 统一光学模型 + 场景雾。
 * 顶点色由几何体提供（峰顶冰白 → 水线冰青 → 深渊蓝黑）。
 */
export function createIceMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared),
    vertexColors: true,
    // 冰体由噪声位移生成，三角形绕序不保证一致：双面 + 屏幕导数法线（按视线翻转）最稳
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vColor;
      #include <fog_pars_vertex>

      void main() {
        vec3 transformed = position;
        #ifdef USE_INSTANCING
          // 碎冰用 InstancedMesh：必须显式应用实例矩阵，否则所有实例叠在原点
          transformed = (instanceMatrix * vec4(position, 1.0)).xyz;
        #endif
        vec4 worldPos = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = worldPos.xyz;
        vColor = color;
        vec4 mvPosition = viewMatrix * worldPos;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      ${BERG_COMMON}
      varying vec3 vWorldPos;
      varying vec3 vColor;
      #include <fog_pars_fragment>

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        // 面法线：低多边形的棱面感，不依赖顶点法线是否被噪声打乱
        vec3 N = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        if (dot(N, V) < 0.0) N = -N;

        float sss = bergSss(N, V, uSunDir);
        vec3 col = vColor * (uAmbient + uSunColor * sss);
        col += uRimColor * bergFresnel(N, V, 3.0) * 0.3;
        col = bergAbsorb(col, vWorldPos.y);

        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
      }
    `,
    fog: true,
  })
}

/**
 * 词条节点（宝石）材质：与冰体同一套光学模型，额外带自发光编码。
 *
 * 颜色编码约定（复用 instanceColor，不增加 attribute）：
 *   普通实例 0–1，最近修改（NEW）+1，Hover/Focus +2。
 * 自定义 Shader 必须显式应用 instanceMatrix，并通过 varying 把 instanceColor
 * 从顶点阶段传入片元阶段，否则所有实例会叠在原点或无法通过 Shader 编译。
 */
export function createGemMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared, {
      uCoreGlow: { value: 0.45 },
      uFresnelPower: { value: 3.2 },
      uFresnelStrength: { value: 0.28 },
    }),
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec3 vInstanceColor;
      #include <fog_pars_vertex>

      void main() {
        vec3 transformed = position;
        vec3 objectNormal = normal;
        vInstanceColor = vec3(1.0);

        #ifdef USE_INSTANCING
          transformed = (instanceMatrix * vec4(position, 1.0)).xyz;
          // 实例采用非均匀缩放；用 three 内置 instancing 法线修正方式保留正确明暗面。
          mat3 instanceMat = mat3(instanceMatrix);
          objectNormal /= vec3(
            dot(instanceMat[0], instanceMat[0]),
            dot(instanceMat[1], instanceMat[1]),
            dot(instanceMat[2], instanceMat[2])
          );
          objectNormal = instanceMat * objectNormal;
        #endif

        #ifdef USE_INSTANCING_COLOR
          vInstanceColor = instanceColor;
        #endif

        vec4 worldPos = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = worldPos.xyz;
        vNormal = normalize(mat3(modelMatrix) * objectNormal);
        vec4 mvPosition = viewMatrix * worldPos;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      ${BERG_COMMON}
      uniform float uCoreGlow;
      uniform float uFresnelPower;
      uniform float uFresnelStrength;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec3 vInstanceColor;
      #include <fog_pars_fragment>

      void main() {
        float enc = max(vInstanceColor.r, max(vInstanceColor.g, vInstanceColor.b));
        float hoverMask = step(2.5, enc);
        float newMask = step(1.5, enc) * (1.0 - hoverMask);
        vec3 baseColor = vInstanceColor - vec3(hoverMask * 2.0 + newMask * 1.0);

        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float sss = bergSss(N, V, uSunDir);
        vec3 lit = baseColor * (uAmbient + uSunColor * sss);
        lit += uRimColor * bergFresnel(N, V, uFresnelPower) * uFresnelStrength;

        // 自发光用类别色本身：普通词条极克制，最近修改词条常态发光，Hover/Focus 最强。
        float glowFactor = mix(0.12, 1.3, newMask);
        glowFactor = mix(glowFactor, 1.8, hoverMask);
        vec3 glow = baseColor * uCoreGlow * glowFactor;
        vec3 normalColor = lit + glow;
        vec3 hoverColor = baseColor * (0.95 + sss * 0.15) + glow * 1.6;
        vec3 color = mix(normalColor, hoverColor, hoverMask);

        color = bergAbsorb(color, vWorldPos.y);
        gl_FragColor = vec4(color, 1.0);
        #include <fog_fragment>
      }
    `,
    fog: true,
  })
}

/**
 * 水面：同一平面在两种介质里呈现两种样子。
 *  - 水上俯视：菲涅尔反射天色，掠射角近乎不透明，陡视角能隐约看到水下的巨大躯干；
 *  - 水下仰视：临界角内是明亮的「斯涅尔窗」，之外全反射成深色。
 */
export function createWaterMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      #include <fog_pars_vertex>

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vec4 mvPosition = viewMatrix * worldPos;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      ${BERG_COMMON}
      uniform vec3 uWaterColor;
      uniform vec3 uWaterDeep;
      uniform vec3 uSkyTop;
      uniform vec3 uSkyHorizon;
      uniform vec3 uBeamColor;
      varying vec3 vWorldPos;
      #include <fog_pars_fragment>

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec2 p = vWorldPos.xz;
        float t = uTime;
        // 涟漪法线（减弱动效下 uTime 冻结，水面静止）
        vec2 ripple = vec2(
          sin(p.x * 0.045 + t * 0.7) + 0.6 * sin(p.y * 0.08 - t * 0.5),
          sin(p.y * 0.05 + t * 0.6) + 0.6 * sin(p.x * 0.07 + t * 0.4)
        ) * 0.035;
        vec3 N = normalize(vec3(ripple.x, 1.0, ripple.y));

        vec3 col;
        float alpha;
        if (cameraPosition.y > uWaterY) {
          float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
          col = mix(uWaterColor, uSkyHorizon * 1.6, fres * 0.85);
          col += uRimColor * bergFresnel(N, V, 6.0) * 0.08;
          alpha = mix(0.4, 0.95, fres);
        } else {
          // 从水下仰视：cosT 越大越接近正上方
          float cosT = clamp(dot(-N, V), 0.0, 1.0);
          float window = smoothstep(0.62, 0.92, cosT);
          col = mix(uWaterDeep * 0.85, uSkyTop * 1.4 + uBeamColor * 0.5, window);
          alpha = mix(0.93, 0.62, window);
        }

        gl_FragColor = vec4(col, alpha);
        #include <fog_fragment>
      }
    `,
    fog: true,
  })
}

/**
 * 天空穹顶：水上给天色渐变（地平线融入雾色，与被雾吞没的水面无缝衔接），
 * 水面以下恒为雾色（深海）。不参与场景雾（自己就是「最远的东西」）。
 */
export function createSkyMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared),
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSkyTop;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColorSky;
      varying vec3 vDir;

      void main() {
        float h = normalize(vDir).y;
        vec3 col = uFogColorSky;
        if (h > 0.0) {
          col = mix(uSkyHorizon, uSkyTop, smoothstep(0.0, 0.55, h));
          col = mix(uFogColorSky, col, smoothstep(0.0, 0.1, h));
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  })
}

/**
 * 水下体积光柱：加法混合的窄条，从水面斜射向深处。
 * 强度 = env.beamIntensity × uUnderwater（水上恒为 0），并按雾衰减，避免远处叠出亮斑。
 */
export function createBeamMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aPhase;
      varying vec2 vUv;
      varying float vPhase;
      #include <fog_pars_vertex>

      void main() {
        vUv = uv;
        vPhase = aPhase;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uUnderwater;
      uniform vec3 uBeamColor;
      uniform float uBeamIntensity;
      varying vec2 vUv;
      varying float vPhase;
      #include <fog_pars_fragment>

      void main() {
        float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
        float along = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.5);
        float shimmer = 0.72 + 0.28 * sin(uTime * 0.8 + vPhase * 6.2831);
        float a = across * across * along * shimmer * uBeamIntensity * uUnderwater;
        #if defined(USE_FOG) && defined(FOG_EXP2)
          float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          a *= 1.0 - fogFactor;
        #endif
        if (a < 0.002) discard;
        gl_FragColor = vec4(uBeamColor * a, a);
      }
    `,
    fog: true,
  })
}

/**
 * 浮游颗粒（水下）/ 冰尘（水上）：以相机为中心取模环绕，任何位置都有颗粒；
 * 漂移由 uTime 驱动（减弱动效下冻结）。不透明度来自 env.particles（水上为 0）。
 */
export function createParticleMaterial(
  shared: BergUniforms,
  opts: { color: string; size: number; box: number; aboveWater: boolean },
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared, {
      uColor: { value: new THREE.Color(opts.color) },
      uSize: { value: opts.size },
      uBox: { value: opts.box },
      uPixelScale: { value: 400 },
      uAboveWater: { value: opts.aboveWater ? 1 : 0 },
    }),
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uSize;
      uniform float uBox;
      uniform float uPixelScale;
      varying float vAlpha;

      void main() {
        vec3 p = position;
        p.y -= uTime * 0.35;
        p.x += sin(uTime * 0.21 + position.y * 0.37) * 1.2;
        p.z += cos(uTime * 0.17 + position.x * 0.29) * 1.2;
        vec3 rel = mod(p - cameraPosition + uBox * 0.5, uBox) - uBox * 0.5;
        vec4 mv = viewMatrix * vec4(cameraPosition + rel, 1.0);
        gl_Position = projectionMatrix * mv;
        float dist = max(0.1, -mv.z);
        gl_PointSize = clamp(uSize * uPixelScale / dist, 0.0, 24.0);
        vAlpha = smoothstep(uBox * 0.5, uBox * 0.22, length(rel)) * smoothstep(0.6, 3.5, dist);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uParticles;
      uniform float uUnderwater;
      uniform float uAboveWater;
      varying float vAlpha;

      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.12, d) * vAlpha;
        // 水下颗粒跟随 env.particles（水上为 0）；水上冰尘在入水后淡出
        float medium = mix(uParticles, 1.0 - uUnderwater, uAboveWater);
        a *= medium * 0.55;
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  })
}

/** 强调色（琥珀）不透明/半透明线条材质：聚焦环与声呐脉冲共用 */
export function createAccentMaterial(opts: { opacity?: number; additive?: boolean; depthTest?: boolean } = {}): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: new THREE.Color(PALETTE.amber),
    transparent: true,
    opacity: opts.opacity ?? 0.95,
    depthTest: opts.depthTest ?? false,
    depthWrite: false,
    fog: false,
    blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  })
}
