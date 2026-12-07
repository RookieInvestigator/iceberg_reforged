import * as THREE from 'three'
import { PALETTE, STAR } from './theme'

/**
 * 材质语言：**暗玻璃冰山 + 发光词条**。
 *
 * 冰体：体色接近背景（暗），只有两样东西发亮 —— 棱线（菲涅尔 + 特征棱发丝线）与
 * 掠射边缘（rim）。于是冰山读起来像一块被光勾出轮廓的玻璃，不抢词条的戏。
 *
 * 词条：屏幕空间恒定大小的光点（实例化四边形），按分类着色；
 * 关联丝线：一次 draw call 的线段（LineSegments + 自定义 shader，带每顶点 alpha）。
 *
 * 所有材质共享同一组 uniform（createBergUniforms）：相机度量与环境只写一次。
 */

export interface BergUniforms {
  uTime: { value: number }
  /** 冰体：棱线色 / 掠射边缘色 / 体色 / 深水色 */
  uIceEdge: { value: THREE.Color }
  uIceRim: { value: THREE.Color }
  uIceBody: { value: THREE.Color }
  uIceDeep: { value: THREE.Color }
  /** 冰体：主光方向 / 环境光 / 棱线强度 / 深度衰减系数 */
  uSunDir: { value: THREE.Vector3 }
  uAmbient: { value: number }
  uEdge: { value: number }
  uAbsorb: { value: number }
  /** 天空 / 水 */
  uSkyTop: { value: THREE.Color }
  uSkyHorizon: { value: THREE.Color }
  uWater: { value: THREE.Color }
  uWaterDeep: { value: THREE.Color }
  /** 水面线（一条发丝线） */
  uLineColor: { value: THREE.Color }
  uLineAlpha: { value: number }
  uLinePx: { value: number }
  /** 节点 */
  uStar: { value: THREE.Color }
  uAccent: { value: THREE.Color }
  /** 1px 在 1 单位深度处对应的视空间尺寸（= 2·tan(fov/2) / 视口高度 px） */
  uPixelScale: { value: number }
  /** 丝线 */
  uThread: { value: THREE.Color }
  /** 相机投影逆矩阵 / 世界矩阵：水面线按像素解析求地平线 */
  uProjInv: { value: THREE.Matrix4 }
  uCamWorld: { value: THREE.Matrix4 }
}

export function createBergUniforms(): BergUniforms {
  return {
    uTime: { value: 0 },
    uIceEdge: { value: new THREE.Color(PALETTE.iceEdge) },
    uIceRim: { value: new THREE.Color(PALETTE.iceRim) },
    uIceBody: { value: new THREE.Color(PALETTE.ice) },
    uIceDeep: { value: new THREE.Color(PALETTE.iceDeep) },
    uSunDir: { value: new THREE.Vector3(0.46, 0.78, 0.42).normalize() },
    uAmbient: { value: 0.5 },
    uEdge: { value: 0.9 },
    uAbsorb: { value: 0.0034 },
    uSkyTop: { value: new THREE.Color(PALETTE.skyTop) },
    uSkyHorizon: { value: new THREE.Color(PALETTE.skyHorizon) },
    uWater: { value: new THREE.Color(PALETTE.water) },
    uWaterDeep: { value: new THREE.Color(PALETTE.waterDeep) },
    uLineColor: { value: new THREE.Color(PALETTE.iceEdge) },
    uLineAlpha: { value: 0.32 },
    uLinePx: { value: 1 },
    uStar: { value: new THREE.Color(PALETTE.star) },
    uAccent: { value: new THREE.Color(PALETTE.accent) },
    uPixelScale: { value: 0.001 },
    uThread: { value: new THREE.Color(PALETTE.thread) },
    uProjInv: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
  }
}

/** 深度亮度衰减：只压暗，不改色相；越深越暗 */
const DEPTH_ATTENUATION = /* glsl */ `
  uniform float uAbsorb;
  uniform vec3 uIceDeep;
  vec3 bergDepthFade(vec3 color, float worldY) {
    float depth = max(0.0, -worldY);
    return mix(uIceDeep, color, 0.12 + 0.88 * exp(-depth * uAbsorb));
  }
`

/**
 * 冰体：暗玻璃多面体。
 * - 面法线取屏幕导数（天然低多边形，切面干净）
 * - 明暗：体色 ×（环境光 + 主光漫反射）—— 只到「读得出朝向」的程度
 * - 棱线：菲涅尔 rim（掠射边缘）+ 特征棱发丝线（1px 等效，屏幕空间恒定线宽）
 * - 深度：越深越暗
 */
export function createIceMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aBary;
      attribute vec3 aEdge;
      varying vec3 vBary;
      varying vec3 vEdge;
      varying vec3 vWorldPos;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vBary = aBary;
        vEdge = aEdge;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uAmbient;
      uniform vec3 uIceEdge;
      uniform vec3 uIceRim;
      uniform vec3 uIceBody;
      uniform float uEdge;
      varying vec3 vBary;
      varying vec3 vEdge;
      varying vec3 vWorldPos;
      ${DEPTH_ATTENUATION}

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        if (dot(N, V) < 0.0) N = -N;

        // 体色：暗玻璃 —— 只保留足够的明暗读出朝向（体色本身接近背景）
        float ndl = clamp(dot(N, uSunDir), 0.0, 1.0);
        float top = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 col = uIceBody * (uAmbient + 0.9 * ndl + 0.35 * top * top);

        // 掠射边缘：玻璃的边缘发亮
        float fres = 1.0 - clamp(dot(N, V), 0.0, 1.0);
        col += uIceRim * pow(fres, 3.0) * 0.3;
        col += uIceEdge * pow(fres, 8.0) * 0.45;

        // 特征棱发丝线：aEdge 标记该三角形的哪几条对边是特征棱（CPU 端按相邻面夹角判定），
        // 每条棱只由一侧三角形画 → 1px、不叠线；重心坐标 + fwidth → 屏幕空间恒定线宽
        vec3 fw = fwidth(vBary);
        vec3 d = smoothstep(vec3(0.0), fw * 1.25 + 1e-5, vBary);
        vec3 e = (1.0 - d) * vEdge;
        float edge = max(max(e.x, e.y), e.z);
        // 三角形缩到亚像素时淡出：否则整面都会被线填满
        edge *= 1.0 - smoothstep(0.4, 0.85, max(max(fw.x, fw.y), fw.z));
        col += uIceEdge * edge * uEdge;

        col = bergDepthFade(col, vWorldPos.y);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  })
}

/**
 * 天空穹顶：水上给天色渐变；地平线以下压暗成水的身体。
 * 画面最远的东西，不参与任何雾。
 */
export function createSkyMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared },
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
      uniform vec3 uWater;
      uniform vec3 uWaterDeep;
      varying vec3 vDir;

      void main() {
        float h = normalize(vDir).y;
        vec3 above = mix(uSkyHorizon, uSkyTop, smoothstep(0.0, 0.55, h));
        vec3 below = mix(uWater, uWaterDeep, 1.0 - smoothstep(-0.5, 0.0, h));
        gl_FragColor = vec4(h > 0.0 ? above : below, 1.0);
      }
    `,
  })
}

/**
 * 水面 = 一条发丝线。
 *
 * 不画水面几何：用一个覆盖全屏的三角形，按像素解析求出视线与水平面的夹角 g，
 * 在 |g| / fwidth(g) < 1px 处落一条 1px 等效的水平线 —— 线宽恒定、与相机高度无关。
 * 深度写到最远（0.999），因此会被冰体正确遮挡。
 */
export function createWaterLineMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared },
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
        float g = dir.y;
        // 极轻微起伏（减弱动效下 uTime 冻结 → 静止直线）
        g += sin(vNdc.x * 3.1 + uTime * 0.42) * 0.0009 + sin(vNdc.x * 7.3 - uTime * 0.27) * 0.0005;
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
 * 词条光点：屏幕空间恒定大小的实心光点（实例化四边形）。
 *
 * 片元里按像素距离画三样东西：
 *   ① 实心光点：按分类着色；关联度越高越亮、越大
 *   ② hover 扩散环：细环从光点向外扩散并淡出
 *   ③ 聚焦环：细环被「画出来」（stroke 0→1 的绘制动画），强调色
 * 强调色只出现在 hover / focus 上；其余一律是分类色。
 *
 * 实例属性（全部预分配，每帧零分配）：
 *   aPos   vec3  世界坐标
 *   aColor vec3  分类色（线性）
 *   aState vec4  (hover, focus, dim, ripple)
 *   aSize  float 关联权重 0..1
 */
export function createStarMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
      uRadiusMin: { value: STAR.radiusMin },
      uRadiusMax: { value: STAR.radiusMax },
      uHoverScale: { value: STAR.hoverScale },
      uFocusScale: { value: STAR.focusScale },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 aPos;
      attribute vec3 aColor;
      attribute vec4 aState;
      attribute float aSize;
      uniform float uPixelScale;
      uniform float uRadiusMin;
      uniform float uRadiusMax;
      uniform float uHoverScale;
      uniform float uFocusScale;
      varying vec2 vLocal;
      varying vec4 vState;
      varying vec3 vColor;
      varying float vRadius;

      void main() {
        vec4 mvPosition = viewMatrix * modelMatrix * vec4(aPos, 1.0);
        float depth = max(0.001, -mvPosition.z);
        float pxToView = uPixelScale * depth;
        // 光点半径（px）：关联度决定大小；hover / focus 放大
        float radius = mix(uRadiusMin, uRadiusMax, aSize)
          * (1.0 + (uHoverScale - 1.0) * aState.x + (uFocusScale - 1.0) * aState.y);
        // 四边形半边长要盖住光点 + 扩散环 + 聚焦环（half 是 GLSL 保留字，不能当变量名）
        float quadHalf = radius + 16.0;
        mvPosition.xy += position.xy * quadHalf * pxToView;
        vLocal = position.xy * quadHalf;
        vState = aState;
        vColor = aColor;
        vRadius = radius;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uStar;
      uniform vec3 uAccent;
      varying vec2 vLocal;
      varying vec4 vState;
      varying vec3 vColor;
      varying float vRadius;

      void main() {
        float d = length(vLocal);
        float hover = vState.x;
        float focus = vState.y;
        float dim = vState.z;
        float ripple = vState.w;

        // ① 实心光点：边缘 0.7px 抗锯齿 + 一圈极淡的辉光
        float core = 1.0 - smoothstep(vRadius - 0.7, vRadius + 0.7, d);
        float glow = exp(-d * d / (vRadius * vRadius * 5.0)) * 0.35;
        // 被隔离（非当前词条的邻域）时压暗
        float alpha = (core + glow * (1.0 - core)) * mix(1.0, 0.1, dim);

        // ② hover 扩散环
        float rr = vRadius + 2.5 + ripple * 9.0;
        float ringA = (1.0 - smoothstep(0.45, 1.25, abs(d - rr))) * (1.0 - ripple) * (1.0 - ripple) * hover;

        // ③ 聚焦环：细环被画出来（stroke 0→1）
        float fr = vRadius + 6.5;
        float frac = fract(atan(vLocal.y, vLocal.x) / 6.2831853 + 0.25);
        float drawn = 1.0 - smoothstep(focus - 0.05, focus, frac);
        float focusA = (1.0 - smoothstep(0.45, 1.25, abs(d - fr))) * drawn;

        float accentMix = clamp(max(hover * 0.9, focus), 0.0, 1.0);
        vec3 col = mix(mix(uStar, vColor, 0.72), uAccent, accentMix);
        float a = max(alpha, max(ringA * 0.85, focusA * 0.95));
        if (a < 0.004) discard;
        // 加法混合（three: SRC_ALPHA, ONE）→ 输出非预乘颜色，亮度只乘一次 alpha
        gl_FragColor = vec4(col, a);
      }
    `,
  })
}

/**
 * 关联丝线：一次 draw call 的线段。
 *
 * 每条边两个顶点，各带 (自己这一端的序号, 另一端的序号, 边权重)。片元里按「当前高亮的节点序号」
 * 判断这条边是否属于邻域：属于 → 强调色高亮；否则保持极淡的底网。
 * 高亮判定放在 GPU 上做（uniform 传一组高亮序号），CPU 每帧零分配。
 *
 * 顶点属性：
 *   position vec3 本端位置
 *   aSelf   float 本端的节点序号
 *   aOther  float 另一端的节点序号
 *   aWeight float 边权重（0..1 归一化）
 */
export function createThreadMaterial(shared: BergUniforms): THREE.ShaderMaterial {
  const MAX_HIGHLIGHT = 24
  return new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
      uWebAlpha: { value: 0.05 },
      uFocusAlpha: { value: 0.85 },
      uFocusOn: { value: 0 },
      uHighlight: { value: new Float32Array(MAX_HIGHLIGHT).fill(-1) },
      uHighlightCount: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aOther;
      attribute float aWeight;
      attribute float aSelf;
      uniform float uFocusOn;
      uniform float uHighlight[${MAX_HIGHLIGHT}];
      uniform float uHighlightCount;
      uniform float uWebAlpha;
      uniform float uFocusAlpha;
      varying float vAlpha;
      varying float vIsFocus;

      void main() {
        // 这条边是否有一端在当前邻域里
        float hot = 0.0;
        for (int i = 0; i < ${MAX_HIGHLIGHT}; i++) {
          if (float(i) >= uHighlightCount) break;
          float h = uHighlight[i];
          if (abs(h - aSelf) < 0.5 || abs(h - aOther) < 0.5) hot = 1.0;
        }
        vIsFocus = hot;
        // 底网：无高亮时按权重给一点层次（强关联更亮）；
        //       有高亮时整体压到 0.25 —— 邻域丝线必须和底网拉开一个数量级才读得出「谁和谁有关」
        float web = uWebAlpha * (0.4 + 0.6 * aWeight) * mix(1.0, 0.25, uFocusOn);
        vAlpha = mix(web, uFocusAlpha * (0.45 + 0.55 * aWeight), hot);
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uThread;
      uniform vec3 uAccent;
      varying float vAlpha;
      varying float vIsFocus;

      void main() {
        vec3 col = mix(uThread, uAccent, vIsFocus * 0.85);
        // 加法混合（three: SRC_ALPHA, ONE）→ 输出非预乘颜色
        gl_FragColor = vec4(col, vAlpha);
      }
    `,
  })
}
