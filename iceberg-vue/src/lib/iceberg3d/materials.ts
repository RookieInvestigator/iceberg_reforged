import * as THREE from 'three'
import { PALETTE } from './theme'
import { WATER_Y } from './diveLayout'

/**
 * 材质语言：**单色 · 平面着色 · 发丝线**。
 *
 * 全场景只有两族颜色：冷白/石墨阶（PALETTE.ice / iceShade / iceDeep / ink / water）
 * 与唯一强调色（PALETTE.accent，只给「当前 / 锁定 / hover」）。
 * 没有次表面散射、没有内发光、没有体积光、没有颗粒 —— 明暗只来自
 *   ① 单色阶顶点色 × 单色光照（平面着色，切面干净利落）
 *   ② 极细的边缘亮线（菲涅尔 rim + 切面棱线）
 *   ③ 深度亮度衰减 + 场景雾（越深越暗）
 *
 * 所有材质共享同一组 uniform 引用（createBergUniforms）：环境插值（env.ts）写一次
 * 就能同时驱动冰体 / 天空 / 水面线 / 节点，这也是「两种介质共用一套渲染」的基础。
 */

export interface BergUniforms {
  uTime: { value: number }
  /** 0 = 水上，1 = 水下（由相机相对水面的高度连续驱动） */
  uUnderwater: { value: number }
  uWaterY: { value: number }
  uSunDir: { value: THREE.Vector3 }
  uSunColor: { value: THREE.Color }
  uAmbient: { value: THREE.Color }
  uRimColor: { value: THREE.Color }
  uDeepColor: { value: THREE.Color }
  /** 深度亮度衰减系数（1/世界单位） */
  uAbsorb: { value: number }
  /** 切面棱线强度（发丝线） */
  uEdge: { value: number }
  uSkyTop: { value: THREE.Color }
  uSkyHorizon: { value: THREE.Color }
  uFogColorSky: { value: THREE.Color }
  uWaterColor: { value: THREE.Color }
  uWaterDeep: { value: THREE.Color }
  /** 水面发丝线 */
  uLineColor: { value: THREE.Color }
  uLineAlpha: { value: number }
  /** 发丝线宽度（设备像素）：1 CSS px */
  uLinePx: { value: number }
  /** 节点：单色 + 唯一强调色 */
  uInk: { value: THREE.Color }
  uAccent: { value: THREE.Color }
  /** 1px 在 1 单位深度处对应的视空间尺寸（= 2·tan(fov/2) / 视口高度px） */
  uPixelScale: { value: number }
  /** 节点实心圆点半径（px） */
  uDotPx: { value: number }
  /** 节点包围盒半边长（px）：要盖住圆点 + hover 扩散环 */
  uQuadPx: { value: number }
  /** 相机投影逆矩阵 / 世界矩阵：水面线按像素解析求地平线 */
  uProjInv: { value: THREE.Matrix4 }
  uCamWorld: { value: THREE.Matrix4 }
}

export function createBergUniforms(): BergUniforms {
  return {
    uTime: { value: 0 },
    uUnderwater: { value: 0 },
    uWaterY: { value: WATER_Y },
    uSunDir: { value: new THREE.Vector3(0.46, 0.78, 0.42).normalize() },
    uSunColor: { value: new THREE.Color(PALETTE.ink) },
    uAmbient: { value: new THREE.Color(PALETTE.iceShade) },
    uRimColor: { value: new THREE.Color(PALETTE.ink) },
    uDeepColor: { value: new THREE.Color(PALETTE.waterDeep) },
    uAbsorb: { value: 0.0042 },
    uEdge: { value: 0.09 },
    uSkyTop: { value: new THREE.Color(PALETTE.bg) },
    uSkyHorizon: { value: new THREE.Color(PALETTE.bgSoft) },
    uFogColorSky: { value: new THREE.Color(PALETTE.bg) },
    uWaterColor: { value: new THREE.Color(PALETTE.water) },
    uWaterDeep: { value: new THREE.Color(PALETTE.waterDeep) },
    uLineColor: { value: new THREE.Color(PALETTE.ink) },
    uLineAlpha: { value: 0.34 },
    uLinePx: { value: 1 },
    uInk: { value: new THREE.Color(PALETTE.ink) },
    uAccent: { value: new THREE.Color(PALETTE.accent) },
    uPixelScale: { value: 0.001 },
    uDotPx: { value: 1.5 },
    uQuadPx: { value: 13 },
    uProjInv: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
  }
}

function withFog(shared: BergUniforms, own: Record<string, THREE.IUniform> = {}): Record<string, THREE.IUniform> {
  return { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...shared, ...own }
}

/** 深度亮度衰减（单色）：只压暗，不改色相；水面线以下立即压暗一档，越深越暗 */
const DEPTH_ATTENUATION = /* glsl */ `
  uniform float uWaterY;
  uniform vec3 uDeepColor;
  uniform float uAbsorb;
  vec3 bergDepthFade(vec3 color, float worldY) {
    float depth = max(0.0, uWaterY - worldY);
    float k = exp(-depth * uAbsorb);
    // 水面线之下立刻降一档亮度（与发丝线一起区分水上/水下）
    float under = smoothstep(0.0, 3.0, depth);
    return mix(uDeepColor, color, (0.1 + 0.9 * k) * mix(1.0, 0.62, under));
  }
`

/**
 * 冰体：建筑感多面体。
 * - 平面着色：面法线取屏幕导数（天然低多边形，切面干净，不依赖顶点法线）
 * - 明暗：单色阶顶点色 × （环境光 + 单向主光）
 * - 发丝线：菲涅尔 rim + 重心坐标棱线（1px 等效，强度 uEdge）
 * - 深度：越深越暗 + 场景雾
 */
export function createIceMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared),
    vertexColors: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aBary;
      varying vec3 vBary;
      varying vec3 vWorldPos;
      varying vec3 vColor;
      #include <fog_pars_vertex>

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vColor = color;
        vBary = aBary;
        vec4 mvPosition = viewMatrix * worldPos;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uAmbient;
      uniform vec3 uRimColor;
      uniform float uEdge;
      varying vec3 vBary;
      varying vec3 vWorldPos;
      varying vec3 vColor;
      #include <fog_pars_fragment>
      ${DEPTH_ATTENUATION}

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        // 面法线：低多边形的棱面感
        vec3 N = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        if (dot(N, V) < 0.0) N = -N;

        // 单色阶明暗：主光 + 一点环境光，不做彩色散射
        float ndl = clamp(dot(N, uSunDir), 0.0, 1.0);
        vec3 col = vColor * (uAmbient + uSunColor * (0.16 + 0.84 * ndl));

        // 边缘亮线（rim）：只勾出掠射的切面
        float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
        col += uRimColor * rim * 0.2;

        // 切面棱线：1px 等效发丝线
        vec3 fw = fwidth(vBary);
        vec3 a3 = smoothstep(vec3(0.0), fw * 1.25 + 1e-5, vBary);
        float edge = 1.0 - min(min(a3.x, a3.y), a3.z);
        col += uRimColor * edge * uEdge;

        col = bergDepthFade(col, vWorldPos.y);
        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
      }
    `,
    fog: true,
  })
}

/**
 * 天空穹顶：水上给天色渐变；地平线以下（水的身体）压暗；
 * 水下整体并入雾色。不参与场景雾（它自己就是「最远的东西」）。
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
      uniform vec3 uWaterColor;
      uniform vec3 uWaterDeep;
      uniform float uUnderwater;
      varying vec3 vDir;

      void main() {
        float h = normalize(vDir).y;
        vec3 above = mix(uSkyHorizon, uSkyTop, smoothstep(0.0, 0.6, h));
        above = mix(uFogColorSky, above, smoothstep(0.0, 0.08, h));
        // 水的身体：地平线以下只做亮度衰减（越往下越暗）
        vec3 below = mix(uWaterColor, uWaterDeep, 1.0 - smoothstep(-0.45, 0.0, h));
        vec3 col = h > 0.0 ? above : below;
        // 水下：整个穹顶并入雾色
        col = mix(col, uFogColorSky, uUnderwater * 0.9);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  })
}

/**
 * 水面 = 一条发丝线。
 *
 * 不画水面几何：用一个覆盖全屏的三角形，按像素解析求出视线与水平面的夹角 g，
 * 在 |g| / fwidth(g) < 1px 处落一条 1px 等效的水平线 —— 也就是水面的地平线。
 * 好处：线宽恒为 1px、与相机高度无关、穿水时自然从画面中划过；
 * 深度写到最远（0.999），因此会被冰体正确遮挡。没有波浪、泡沫、焦散。
 */
export function createWaterLineMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared),
    transparent: true,
    depthWrite: false,
    depthTest: true,
    vertexShader: /* glsl */ `
      varying vec2 vNdc;
      void main() {
        vNdc = position.xy;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform mat4 uProjInv;
      uniform mat4 uCamWorld;
      uniform float uTime;
      uniform vec3 uLineColor;
      uniform float uLineAlpha;
      uniform float uLinePx;
      varying vec2 vNdc;

      void main() {
        vec3 viewRay = (uProjInv * vec4(vNdc, 1.0, 1.0)).xyz;
        vec3 dir = normalize(mat3(uCamWorld) * viewRay);
        // 视线与水平面的夹角正弦：0 = 地平线
        float g = dir.y;
        // 极轻微起伏（减弱动效下 uTime 冻结 → 静止直线）
        g += sin(vNdc.x * 3.1 + uTime * 0.42) * 0.0011 + sin(vNdc.x * 7.3 - uTime * 0.27) * 0.0006;
        float fw = fwidth(g) * uLinePx;
        float px = fw > 1e-7 ? abs(g) / fw : 0.0;
        float a = (1.0 - smoothstep(0.55, 1.5, px)) * uLineAlpha;
        if (a < 0.004) discard;
        gl_FragDepth = 0.999;
        gl_FragColor = vec4(uLineColor, a);
      }
    `,
  })
}

/**
 * 词条节点：极小的实心圆点（等效 2–4px）。
 *
 * 一个实例 = 一个屏幕空间四边形（像素尺寸恒定，不随距离缩小成不可见的碎屑）。
 * 片元里按像素距离画三样东西：
 *   ① 实心圆点：默认几乎隐形（低透明度），focus isolation 时更淡
 *   ② hover 扩散环：细环从圆点向外扩散并淡出（ripple 0→1）
 *   ③ 聚焦环：细环被「画出来」（stroke 0→1 的绘制动画）
 * 强调色只出现在 hover / focus 上；其余一律单色。
 *
 * 实例属性（全部预分配，每帧零分配）：
 *   aPos   vec3  基准位置（冰体组局部坐标）
 *   aState vec4  (hover, focus, dim, ripple)
 *   aPull  vec3  磁性吸附位移（世界单位）
 *   aSize  float 圆点尺寸倍数
 */
export function createNodeMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared),
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec3 aPos;
      attribute vec4 aState;
      attribute vec3 aPull;
      attribute float aSize;
      uniform float uPixelScale;
      uniform float uQuadPx;
      varying vec2 vLocal;
      varying vec4 vState;
      varying float vSize;
      #include <fog_pars_vertex>

      void main() {
        vec4 mvPosition = viewMatrix * modelMatrix * vec4(aPos + aPull, 1.0);
        float depth = max(0.001, -mvPosition.z);
        // 像素 → 视空间：保证圆点与环的屏幕尺寸恒定
        float pxToView = uPixelScale * depth;
        mvPosition.xy += position.xy * uQuadPx * pxToView;
        vLocal = position.xy * uQuadPx;
        vState = aState;
        vSize = aSize;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uInk;
      uniform vec3 uAccent;
      uniform float uDotPx;
      varying vec2 vLocal;
      varying vec4 vState;
      varying float vSize;
      #include <fog_pars_fragment>

      void main() {
        float d = length(vLocal);
        float hover = vState.x;
        float focus = vState.y;
        float dim = vState.z;
        float ripple = vState.w;

        float rDot = uDotPx * vSize * (1.0 + 0.35 * hover + 0.45 * focus);
        float dotA = 1.0 - smoothstep(rDot - 0.7, rDot + 0.7, d);
        // 默认几乎隐形（低透明度）；被隔离（非当前词条）时更淡
        float alpha = dotA * mix(0.2, 0.05, dim);

        // hover：一圈细环从圆点向外扩散
        float rr = rDot + 2.5 + ripple * 8.5;
        float ringA = (1.0 - smoothstep(0.45, 1.25, abs(d - rr))) * (1.0 - ripple) * (1.0 - ripple) * hover;

        // focus：细环被画出来（stroke 0→1）
        float fr = rDot + 6.5;
        float frac = fract(atan(vLocal.y, vLocal.x) / 6.2831853 + 0.25);
        float drawn = 1.0 - smoothstep(focus - 0.05, focus, frac);
        float focusA = (1.0 - smoothstep(0.45, 1.25, abs(d - fr))) * drawn;

        float accentMix = clamp(max(hover, focus), 0.0, 1.0);
        vec3 col = mix(uInk, uAccent, accentMix);
        float a = max(alpha, max(ringA * 0.85, focusA * 0.95));

        #if defined(USE_FOG) && defined(FOG_EXP2)
          float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          a *= 1.0 - fogFactor * 0.92;
        #endif
        if (a < 0.004) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
    fog: true,
  })
}

/**
 * 声呐脉冲：单个屏幕空间四边形（像素尺寸恒定）。
 * uProgress 0→1：细环从锁定目标向外扩散并淡出（只出现在「锁定」上，用强调色）。
 */
export function createPingMaterial(
  shared: BergUniforms,
  opts: { radiusPx: number; widthPx?: number } = { radiusPx: 24 },
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: withFog(shared, {
      uProgress: { value: 0 },
      uRadiusPx: { value: opts.radiusPx },
      uWidthPx: { value: opts.widthPx ?? 1.1 },
    }),
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uPixelScale;
      uniform float uRadiusPx;
      varying vec2 vLocal;

      void main() {
        vec4 mvPosition = viewMatrix * modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float depth = max(0.001, -mvPosition.z);
        float half = uRadiusPx * 2.2 + 4.0;
        mvPosition.xy += position.xy * half * uPixelScale * depth;
        vLocal = position.xy * half;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uAccent;
      uniform float uProgress;
      uniform float uRadiusPx;
      uniform float uWidthPx;
      varying vec2 vLocal;

      void main() {
        float d = length(vLocal);
        // 半径随进度扩散（ease-out），透明度随之衰减
        float eased = 1.0 - (1.0 - uProgress) * (1.0 - uProgress);
        float radius = uRadiusPx * (0.3 + 1.7 * eased);
        float fade = (1.0 - uProgress) * (1.0 - uProgress);
        float band = 1.0 - smoothstep(uWidthPx * 0.5, uWidthPx * 0.5 + 1.0, abs(d - radius));
        float a = band * fade;
        if (a < 0.004) discard;
        gl_FragColor = vec4(uAccent, a);
      }
    `,
    fog: false,
  })
}
