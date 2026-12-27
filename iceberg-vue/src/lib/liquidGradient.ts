/**
 * LiquidGradient 片段着色器（WebGL2 优化版）：
 * - CPU 端预计算：PCG 哈希种子偏移 / 旋转矩阵 / exp(-distBias) / OKLab & LCh 色板
 * - 零冗余三角函数：applyContrastSaturation 直接缩放 lab.yz；softGamutMap 比例缩放色度
 * - 保留完整 u_colors[8] / u_colors_length 头部契约
 * 注意：fragment 含 uvec3 / precision highp int，必须 GLSL ES 3.0。
 */

export const fragmentShader = /* glsl */ `

// === CONSTANTS ===
const float TAU = 6.28318530;

// === COLOR SPACE UTILITIES ===
vec3 toSrgb(vec3 c) {
    return pow(clamp(c, 0.0, 1.0), vec3(0.4545));
}

vec3 linearToOklab(vec3 c) {
    vec3 lms = vec3(
        0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b,
        0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b,
        0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b
    );
    lms = pow(max(lms, vec3(0.0)), vec3(1.0 / 3.0));

    return vec3(
        0.2104542553 * lms.x + 0.7936177850 * lms.y - 0.0040720468 * lms.z,
        1.9779984951 * lms.x - 2.4285922050 * lms.y + 0.4505937099 * lms.z,
        0.0259040371 * lms.x + 0.7827717662 * lms.y - 0.8086757660 * lms.z
    );
}

vec3 oklabToLinear(vec3 c) {
    float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
    float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
    float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;

    l = l * l * l;
    m = m * m * m;
    s = s * s * s;

    return vec3(
        +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    );
}

vec3 mixLchPrecomputed(vec3 lch0, vec3 lch1, float t) {
    if (lch0.y < 0.05) lch0.z = lch1.z;
    if (lch1.y < 0.05) lch1.z = lch0.z;

    float dh = lch1.z - lch0.z;
    if (dh > 3.14159265) dh -= 6.28318530;
    if (dh < -3.14159265) dh += 6.28318530;

    float C = mix(lch0.y, lch1.y, t);
    float h = lch0.z + dh * t;
    return vec3(mix(lch0.x, lch1.x, t), C * cos(h), C * sin(h));
}

// === PALETTE SAMPLING (CPU 端已预计算 LCh 与 linear RGB，省掉 2× linearToOklab + atan) ===
vec3 getColor(int idx) {
    if (u_colors_length < 1) return vec3(0.0);
    int safeIdx = clamp(idx, 0, u_colors_length - 1);
    return u_colors[safeIdx].rgb;
}

vec3 paletteN(float t, int count) {
    if (count < 1) return vec3(0.0);
    if (count < 2) return getColor(0);

    t = clamp(t, 0.0, 1.0);
    if (t <= 0.0001) return getColor(0);
    if (t >= 0.9999) return getColor(count - 1);

    float scaled = t * float(count - 1);
    int idx = min(int(floor(scaled)), count - 2);
    float localT = clamp(scaled - float(idx), 0.0, 1.0);
    if (localT <= 0.0001) return getColor(idx);
    if (localT >= 0.9999) return getColor(idx + 1);

    return oklabToLinear(mixLchPrecomputed(u_colors_lch[idx], u_colors_lch[idx + 1], localT));
}

// === DITHER ===
float IGN(vec2 uv) {
    return fract(52.9829189 * fract(dot(uv, vec2(0.06711056, 0.00583715))));
}

float quickNoise(vec2 I) {
    return fract(sin(dot(I, vec2(12.9898, 78.233))) * 43758.5453);
}

// Dither Mode: 0=Off, 1=IGN, 2=quickNoise
float getDither(vec2 I, float mode) {
    if (mode < 0.5) return 0.5;
    if (mode < 1.5) return IGN(I);
    return quickNoise(I);
}

// === POST-PROCESS (无冗余 atan/cos/sin) ===
vec3 softGamutMap(vec3 linearRgb) {
    float maxC = max(linearRgb.r, max(linearRgb.g, linearRgb.b));
    float minC = min(linearRgb.r, min(linearRgb.g, linearRgb.b));

    if (minC >= 0.0 && maxC <= 1.0) return linearRgb;

    vec3 lab = linearToOklab(max(linearRgb, 0.0));
    float L = clamp(lab.x, 0.0, 1.0);
    float C = length(lab.yz);

    float dL = 2.0 * L - 1.0;
    float maxChroma = 0.4 * (1.0 - dL * dL);

    float knee = maxChroma * 0.7;
    if (C > knee) {
        float newC = knee + (maxChroma - knee) * tanh((C - knee) / (maxChroma - knee + 0.001));
        lab.yz *= (newC / max(C, 0.00001));
    }

    return clamp(oklabToLinear(vec3(L, lab.yz)), 0.0, 1.0);
}

vec3 applyContrastSaturation(vec3 linearRgb, float contrast, float saturation) {
    if (abs(contrast - 1.0) < 0.0001 && abs(saturation - 1.0) < 0.0001) return linearRgb;
    vec3 lab = linearToOklab(linearRgb);
    lab.x = clamp((lab.x - 0.5) * contrast + 0.5, 0.0, 1.0);
    // 在 OKLab 正交平面直接等比缩放色度，与转 LCh 后乘 saturation 完全等价，省掉 length/atan/cos/sin
    lab.yz *= saturation;
    return oklabToLinear(lab);
}

// === MAIN ===
void main() {
    int colorCount = u_colors_length;
    if (colorCount < 1) {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    vec2 r = u_resolution;
    vec2 fragCoord = v_uv * r;
    vec2 p = (fragCoord * 2.0 - r) / r.y;

    float t = u_time * 0.3;
    float t1 = t * u_speed;
    float t2Loop = 0.0;

    if (u_loop >= 0.5) {
        float phase = TAU * u_time / max(u_loop, 0.01);
        float radius = u_loop * u_speed * 0.3 / TAU;
        t1 = sin(phase) * radius;
        t2Loop = (1.0 - cos(phase)) * radius * 0.3;
    }

    // 种子偏移与旋转矩阵已在 CPU 端预计算，省掉每像素 2× PCG hash + cos/sin
    vec3 seedOffset = u_seedOffset;
    float seedOff2y = u_seedOffset2.y;
    float seedOff2z = u_seedOffset2.z;
    vec2 seedPhase = u_seedPhase;
    p = mat2(u_seedRot.x, -u_seedRot.y, u_seedRot.y, u_seedRot.x) * p;

    // === TURBULENCE ===
    // 跳过 i=0 恒零权重轮，i=1..3 权重分别为 0.5, 1.0, 0.5，总权重恒为 2.0
    float totalVal = 0.0;
    int turbIter = int(u_turbIter);
    float turbFreqSafe = max(u_turbFreq, 0.01);
    vec2 baseQ = p * u_scale;
    bool jellifyOn = u_jellify > 0.5;

    for (float i = 1.0; i < 4.0; i++) {
        vec2 q = baseQ;
        if (jellifyOn) {
            float eph = i * 0.25;
            q.yx *= mix(1.0, 0.5, 1.0 - exp(-(eph * eph)));
        }

        float a = seedPhase.x;
        float d = seedPhase.y;

        for (int j = 2; j < 13; j++) {
            if (j >= turbIter) break;
            float fj = float(j);
            q += u_turbAmp * sin(q.yx * (turbFreqSafe * fj) + t1 + vec2(a, d) + seedOffset.xy * fj) / fj;
            a += cos(fj + d * 1.2 + q.x * 2.0 - t1 + seedOff2z + t2Loop);
            d += sin(fj * q.y + a + seedOffset.z + t1 + seedOff2y + t2Loop);
        }

        float v = 0.5 + 0.5 * sin(length(q.yx + vec2(a, d) * 0.2) * u_waveFreq + i * i + seedOffset.x);
        float weight = (i > 1.5 && i < 2.5) ? 1.0 : 0.5;
        totalVal += v * weight;
    }

    float val = totalVal * 0.5;
    val = clamp((val - 0.3) / 0.4, 0.0, 1.0);
    val = clamp(val - u_darkShift, 0.0, 1.0);
    val = pow(val, u_distPow);
    if (u_ditherMode >= 0.5 && u_dither > 0.0) {
        float dither = getDither(floor(fragCoord / u_pixelRatio), u_ditherMode);
        val = clamp(val + (dither - 0.5) * u_dither, 0.0, 1.0);
    }

    vec3 col = paletteN(val, colorCount) * u_exposure;
    if (max(col.r, max(col.g, col.b)) <= 0.00001 && abs(u_contrast - 1.0) < 0.0001) {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }
    col = applyContrastSaturation(col, u_contrast, u_saturation);
    col = softGamutMap(col);
    col = toSrgb(col);

    fragColor = vec4(col, 1.0);
}

`;

/** 官方 wrapFragment 注入的完整头部：varying → in/out + 全量 uniform 声明 */
export const fragmentHeader = /* glsl */ `
in vec2 v_uv;
out vec4 fragColor;

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_pixelRatio;
uniform vec4 u_colors[8];
uniform vec3 u_colors_lab[8];
uniform vec3 u_colors_lch[8];
uniform int u_colors_length;
uniform vec3 u_seedOffset;
uniform vec3 u_seedOffset2;
uniform vec2 u_seedPhase;
uniform vec2 u_seedRot;
uniform float u_distPow;
uniform float u_angle;
uniform float u_bend;
uniform float u_blendAmount;
uniform float u_contour;
uniform float u_contrast;
uniform float u_darkShift;
uniform float u_dither;
uniform float u_ditherMode;
uniform float u_dispersionStrength;
uniform float u_distBias;
uniform float u_edgeDisp;
uniform float u_edgeDispersion;
uniform float u_ephemeralAmp;
uniform float u_exposure;
uniform float u_jellify;
uniform float u_lensRadius;
uniform float u_lensScale;
uniform float u_lensSpacing;
uniform float u_lensSpacingX;
uniform float u_lensSpacingY;
uniform float u_loop;
uniform float u_maskSoftness;
uniform float u_motionMode;
uniform float u_mouseHover;
uniform float u_mousePointerDown;
uniform vec4 u_mousePosition;
uniform float u_pushAmount;
uniform float u_pushRadius;
uniform float u_ringRadius;
uniform float u_ringSpacing;
uniform float u_ringWarp;
uniform float u_saturation;
uniform float u_scale;
uniform float u_seed;
uniform float u_speed;
uniform float u_turbAmp;
uniform float u_turbFreq;
uniform float u_turbIter;
uniform float u_waveAmplitude;
uniform float u_waveAngle;
uniform float u_waveFreq;
uniform float u_waveFreqX;
uniform float u_waveFreqY;
uniform float u_waveSpeed;
uniform vec4 u_colorBack;
uniform sampler2D u_image_heightmap;
`;

export interface LiquidGradientUniforms {
  colorA: string
  colorB: string
  colorC: string
  colorD: string
  colorE: string
  seed: number
  speed: number
  loop: number
  scale: number
  turbAmp: number
  turbFreq: number
  turbIter: number
  waveFreq: number
  distBias: number
  jellify: boolean
  ditherMode: number
  dither: number
  exposure: number
  contrast: number
  saturation: number
  /** [项目扩展] 0 = 官方行为；越大则色板采样越向深色端偏移（黑色占比越大） */
  darkShift: number
}

const GOLDEN_ANGLE = 2.3999632
const TAU = 6.2831853
const _f32 = new Float32Array(1)
const _u32 = new Uint32Array(_f32.buffer)

function floatBitsToUint(x: number): number {
  _f32[0] = x
  return _u32[0]
}

function pcgHash3(x: number, y: number, z: number): [number, number, number] {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0
  y = (Math.imul(y, 1664525) + 1013904223) >>> 0
  z = (Math.imul(z, 1664525) + 1013904223) >>> 0
  x = (x + Math.imul(y, z)) >>> 0
  y = (y + Math.imul(z, x)) >>> 0
  z = (z + Math.imul(x, y)) >>> 0
  x = (x ^ (x >>> 16)) >>> 0
  y = (y ^ (y >>> 16)) >>> 0
  z = (z ^ (z >>> 16)) >>> 0
  x = (x + Math.imul(y, z)) >>> 0
  y = (y + Math.imul(z, x)) >>> 0
  z = (z + Math.imul(x, y)) >>> 0
  return [x / 0xffffffff, y / 0xffffffff, z / 0xffffffff]
}

function seedRandomCpu(seedVal: number): [number, number, number] {
  return pcgHash3(
    floatBitsToUint(seedVal),
    floatBitsToUint(seedVal * 1.5 + 7.31),
    floatBitsToUint(seedVal * 2.7 + 13.37),
  )
}

/** 组件 props → shader uniform 值表（颜色以字符串数组传入，引擎同步上传 OKLab/LCh 预计算色板） */
export function buildUniforms(p: LiquidGradientUniforms): Record<string, unknown> {
  const seedOffset = seedRandomCpu(p.seed)
  const seedOffset2 = seedRandomCpu(p.seed + 100.0)
  const seedAngle = p.seed * GOLDEN_ANGLE
  return {
    u_colors: [p.colorA, p.colorB, p.colorC, p.colorD, p.colorE],
    u_seed: p.seed,
    u_seedOffset: seedOffset,
    u_seedOffset2: seedOffset2,
    u_seedPhase: [(seedOffset2[0] - 0.5) * TAU, (seedOffset2[1] - 0.5) * TAU],
    u_seedRot: [Math.cos(seedAngle), Math.sin(seedAngle)],
    u_distPow: Math.exp(-p.distBias),
    u_speed: p.speed,
    u_loop: p.loop,
    u_scale: p.scale,
    u_turbAmp: p.turbAmp,
    u_turbFreq: p.turbFreq,
    u_turbIter: p.turbIter,
    u_waveFreq: p.waveFreq,
    u_distBias: p.distBias,
    u_jellify: p.jellify,
    u_ditherMode: p.ditherMode,
    u_dither: p.dither,
    u_exposure: p.exposure,
    u_contrast: p.contrast,
    u_saturation: p.saturation,
    u_darkShift: p.darkShift,
  }
}
