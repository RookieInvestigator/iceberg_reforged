import { SDF_BASELINE, SDF_BUFFER, SDF_CELL, SDF_FONT_SIZE, SDF_RADIUS } from './sdfCore'
import type { GradientLut, IconAtlas, SdfAtlasData } from './atlas'
import { computePuncAdjust, parseColorRgb, type V4ItemBox, type V4SoaLayout } from './soaLayout'
import { DEFAULT_V4_TUNING, type V4Tuning } from './tuning'
import type { V4PerfStats } from './keys'

// ── 实例化顶点布局（紧凑 Float32Array） ──
// Plate: 16 floats = 64 bytes
// [x, y, w, h,  r, g, b, gradRowV,  itemIdx, isMulti, radius, dx,  dy, 0, 0, 0]
const PLATE_FLOATS = 16
const PLATE_STRIDE = PLATE_FLOATS * 4

// Glyph: 16 floats = 64 bytes
// [x, y, w, h,  u0, v0, u1, v1,  r, g, b, gradRowV,  gradT, itemIdx, kind, dx]
// kind: 0 = SDF 字形, 1 = RGBA emoji, 2 = 可着色几何图标(色盲/收藏星标)
// 注意: 镜像字直接通过交换 u0/u1 实现（零额外纹理/零分支）
// 将 dy 编码进 kind 小数? 不，直接扩展到 17? 为保持 4-byte 对齐，将 dx/dy 合并或改 20 floats
const GLYPH_FLOATS = 20
const GLYPH_STRIDE = GLYPH_FLOATS * 4
// [x, y, w, h,  u0, v0, u1, v1,  r, g, b, gradRowV,  gradT, itemIdx, kind, isMulti,  dx, dy, scale, phase]

const PLATE_VS = `#version 300 es
precision highp float;

layout(location=0) in vec2 a_corner;
layout(location=1) in vec4 a_rect;     // x, y, w, h
layout(location=2) in vec4 a_color;    // rgb, gradRowV
layout(location=3) in vec4 a_meta;     // itemIdx, isMulti, radius, dx
layout(location=4) in vec4 a_extra;    // dy, 0, 0, 0

uniform vec2 u_view;
uniform float u_camTop;
uniform float u_stateW;
uniform float u_hoverIdx;
uniform float u_hoverT;
uniform float u_prevHoverIdx;
uniform float u_prevHoverT;
uniform float u_hoverScale;
uniform float u_detailModal;
uniform float u_colorblind;
uniform float u_showRead;
uniform float u_showNew;
uniform float u_floatOn;
uniform float u_hideFade;
uniform sampler2D u_stateTex;

out vec2 v_local;
out vec2 v_size;
out vec3 v_color;
out float v_gradRowV;
out float v_isMulti;
out float v_radius;
out float v_isNew;
out float v_hover;
out float v_read;
out float v_dim;

void main() {
  float idx = a_meta.x;
  vec4 st = texture(u_stateTex, vec2((idx + 0.5) / u_stateW, 0.5));
  float isRead = st.r * u_showRead;
  float isNew = st.b * u_showNew;
  float dimT = st.a;
  float hCur = step(abs(idx - u_hoverIdx), 0.25) * step(-0.5, u_hoverIdx) * u_hoverT;
  float hPrev = step(abs(idx - u_prevHoverIdx), 0.25) * step(-0.5, u_prevHoverIdx) * u_prevHoverT;
  float hoverT = max(hCur, hPrev) * (1.0 - u_detailModal);

  vec2 drift = vec2(a_meta.w, a_extra.x) * u_floatOn;
  float hideOff = (1.0 - u_hideFade) * 4.0;
  vec2 center = a_rect.xy + drift + a_rect.zw * 0.5;
  float sc = mix(1.0, u_hoverScale, hoverT);
  vec2 localCorner = (a_corner - 0.5) * a_rect.zw * sc;
  vec2 p = center + localCorner + vec2(0.0, dimT * 2.5 + hideOff - hoverT * 0.6);
  vec2 s = vec2(p.x, p.y - u_camTop);

  gl_Position = vec4(s.x / u_view.x * 2.0 - 1.0, 1.0 - s.y / u_view.y * 2.0, 0.0, 1.0);
  v_local = a_corner;
  v_size = a_rect.zw * sc;
  v_color = u_colorblind > 0.5 ? vec3(0.933, 0.945, 0.965) : a_color.rgb;
  v_gradRowV = u_colorblind > 0.5 ? 0.0 : a_color.w;
  v_isMulti = u_colorblind > 0.5 ? 0.0 : a_meta.y;
  v_radius = a_meta.z * sc;
  v_isNew = isNew;
  v_hover = hoverT;
  v_read = isRead;
  v_dim = dimT;
}
`

const PLATE_FS = `#version 300 es
precision highp float;

uniform sampler2D u_gradLut;
uniform float u_focusIdx;
uniform float u_hideFade;
uniform float u_newBgA;

in vec2 v_local;
in vec2 v_size;
in vec3 v_color;
in float v_gradRowV;
in float v_isMulti;
in float v_radius;
in float v_isNew;
in float v_hover;
in float v_read;
in float v_dim;

out vec4 outColor;

float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  if (v_isNew < 0.5 && v_hover <= 0.004) discard;
  vec2 px = (v_local - 0.5) * v_size;
  float r = min(v_radius, min(v_size.x, v_size.y) * 0.5);
  float d = sdRoundRect(px, v_size * 0.5, r);
  float alpha = 1.0 - smoothstep(-0.7, 0.7, d);
  if (alpha <= 0.002) discard;

  float baseOp = (v_read > 0.5) ? mix(0.35, 1.0, v_hover) : 1.0;
  float opacity = mix(baseOp, 0.13, v_dim) * mix(0.4, 1.0, u_hideFade);

  float bgA = v_isNew > 0.5 ? u_newBgA * alpha * opacity : 0.0;
  vec4 baseCol = vec4(vec3(bgA), bgA);

  if (v_hover > 0.004) {
    vec3 col = v_isMulti > 0.5
      ? texture(u_gradLut, vec2(clamp(v_local.x, 0.0, 1.0), v_gradRowV)).rgb
      : v_color;
    float ha = alpha * opacity * v_hover;
    vec4 hCol = vec4(col * ha, ha);
    outColor = hCol + baseCol * (1.0 - hCol.a);
    return;
  }

  outColor = baseCol;
}
`

const GLYPH_VS = `#version 300 es
precision highp float;

layout(location=0) in vec2 a_corner;
layout(location=1) in vec4 a_rect;     // x, y, w, h
layout(location=2) in vec4 a_uv;       // u0, v0, u1, v1
layout(location=3) in vec4 a_color;    // rgb, gradRowV
layout(location=4) in vec4 a_meta;     // gradT, itemIdx, kind, isMulti
layout(location=5) in vec4 a_extra;    // dx, dy, scale, phase

uniform vec2 u_view;
uniform float u_camTop;
uniform float u_stateW;
uniform float u_hoverIdx;
uniform float u_hoverT;
uniform vec2 u_hoverCenter;
uniform float u_prevHoverIdx;
uniform float u_prevHoverT;
uniform vec2 u_prevHoverCenter;
uniform float u_hoverScale;
uniform float u_detailModal;
uniform float u_colorblind;
uniform float u_showRead;
uniform float u_showFav;
uniform float u_showTags;
uniform float u_showNew;
uniform float u_floatOn;
uniform float u_time;
uniform float u_wave;
uniform float u_hideFade;
uniform sampler2D u_stateTex;

out vec2 v_uv;
out vec2 v_cellMin;
out vec2 v_cellMax;
out float v_flipX;
out vec3 v_color;
out float v_gradRowV;
out float v_gradT;
out float v_kind;
out float v_isMulti;
out float v_hover;
out float v_opacity;
out float v_scale;
out float v_isNew;
out vec2 v_worldPos;

void main() {
  float idx = a_meta.y;
  float kind = a_meta.z;
  vec4 st = texture(u_stateTex, vec2((idx + 0.5) / u_stateW, 0.5));
  float isRead = st.r * u_showRead;
  float isFav = st.g * u_showFav;
  float isNew = st.b * u_showNew;
  float dimT = st.a;
  float mCur = step(abs(idx - u_hoverIdx), 0.25) * step(-0.5, u_hoverIdx);
  float mPrev = step(abs(idx - u_prevHoverIdx), 0.25) * step(-0.5, u_prevHoverIdx);
  float hCur = mCur * u_hoverT;
  float hPrev = mPrev * u_prevHoverT;
  float hoverT = max(hCur, hPrev);

  // kind 3 = fav star, 隐藏非收藏项
  if (kind > 2.5 && isFav < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  // kind 1 = emoji 标签
  if (kind > 0.5 && kind < 1.5 && u_showTags < 0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  // 与 V3 保持静态错落漂浮偏移；悬浮与筛选时附加平滑缩放/沉降过渡
  vec2 drift = vec2(a_extra.x, a_extra.y) * u_floatOn;
  float hideOff = (1.0 - u_hideFade) * 4.0;
  float tipT = hoverT * (1.0 - u_detailModal);
  vec2 p = a_rect.xy + drift + a_corner * a_rect.zw;
  if (tipT > 0.002) {
    vec2 hCenter = (hCur >= hPrev ? u_hoverCenter : u_prevHoverCenter) + drift;
    float sc = mix(1.0, u_hoverScale, tipT);
    p = hCenter + (p - hCenter) * sc;
  }
  p += vec2(0.0, dimT * 2.5 + hideOff - tipT * 0.6);
  vec2 s = vec2(p.x, p.y - u_camTop);

  gl_Position = vec4(s.x / u_view.x * 2.0 - 1.0, 1.0 - s.y / u_view.y * 2.0, 0.0, 1.0);
  v_uv = mix(a_uv.xy, a_uv.zw, a_corner);
  v_cellMin = min(a_uv.xy, a_uv.zw);
  v_cellMax = max(a_uv.xy, a_uv.zw);
  v_flipX = step(a_uv.z, a_uv.x);
  v_color = (u_colorblind > 0.5 && kind < 0.5) ? vec3(0.933, 0.945, 0.965) : a_color.rgb;
  v_gradRowV = (u_colorblind > 0.5 && kind < 0.5) ? 0.0 : a_color.w;
  v_gradT = a_meta.x;
  v_kind = kind;
  v_isMulti = (u_colorblind > 0.5 && kind < 0.5) ? 0.0 : a_meta.w;
  v_hover = hoverT;
  v_scale = a_extra.z;
  v_isNew = isNew;

  float readOp = (isRead > 0.5) ? mix(0.35, 1.0, hoverT) : 1.0;
  float modalOp = mix(1.0, 0.8, hoverT * u_detailModal);
  v_opacity = mix(readOp * modalOp, 0.13, dimT) * mix(0.4, 1.0, u_hideFade);
}
`

const GLYPH_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_sdfAtlas;
uniform sampler2D u_iconAtlas;
uniform sampler2D u_gradLut;
uniform float u_dpr;
uniform float u_ultra;
uniform float u_detailModal;
uniform float u_colorblind;
uniform vec2 u_sdfTexSize;
uniform float u_strokeW;
uniform float u_strokeA;
uniform float u_newStrokeW;
uniform float u_newStrokeA;
uniform float u_newLumBoost;
uniform vec2 u_shadowOff;
uniform float u_shadowBlur;
uniform float u_shadowA;
uniform vec2 u_emojiShadowOff;
uniform float u_emojiShadowA;
uniform float u_sharpness;
uniform float u_weightBias;
uniform float u_debugMode;

in vec2 v_uv;
in vec2 v_cellMin;
in vec2 v_cellMax;
in float v_flipX;
in vec3 v_color;
in float v_gradRowV;
in float v_gradT;
in float v_kind;
in float v_isMulti;
in float v_hover;
in float v_opacity;
in float v_scale;
in float v_isNew;

out vec4 outColor;

const float SDF_R = ${SDF_RADIUS.toFixed(1)};

void main() {
  float op = v_opacity;

  // Emoji (kind == 1)：96×96 mipmap 清晰彩绘 + 可调斜向柔影（严格 clamp 在自身 cell 内）
  if (v_kind > 0.5 && v_kind < 1.5) {
    vec4 e = texture(u_iconAtlas, v_uv);
    float shadowA = 0.0;
    if (u_ultra < 0.5 && u_emojiShadowA > 0.002) {
      vec2 cellSpan = v_cellMax - v_cellMin;
      vec2 sUv = clamp(v_uv - vec2(cellSpan.x * u_emojiShadowOff.x, cellSpan.y * u_emojiShadowOff.y), v_cellMin, v_cellMax);
      shadowA = texture(u_iconAtlas, sUv).a * u_emojiShadowA;
    }
    float fgA = e.a * op;
    float bgA = shadowA * op;
    float outA = fgA + bgA * (1.0 - fgA);
    if (outA < 0.004) discard;
    outColor = vec4(e.rgb * op, outA);
    return;
  }

  // 色盲几何图标 (kind == 2) & 收藏星标 (kind == 3)
  if (v_kind > 1.5) {
    vec4 ic = texture(u_iconAtlas, v_uv);
    float a = ic.a * op;
    if (a < 0.004) discard;
    outColor = vec4(v_color * a, a);
    return;
  }

  // 正文 SDF 字形 (kind == 0)
  float edge = 0.75 - clamp(u_weightBias, -0.08, 0.08); // 1.0 - SDF_CUTOFF(0.25) ± 光学字重微调
  float sdfVal = texture(u_sdfAtlas, v_uv).r;
  float glyphScale = max(v_scale, 0.001);
  float pxScale = glyphScale * u_dpr;
  float d = (edge - sdfVal) * SDF_R * pxScale;

  float tipHover = v_hover * (1.0 - u_detailModal);
  float cbNewDark = (u_colorblind > 0.5 && v_isNew > 0.5) ? 1.0 : 0.0;
  float darkT = max(tipHover, cbNewDark);

  vec3 normalCol = v_isMulti > 0.5
    ? texture(u_gradLut, vec2(clamp(v_gradT, 0.0, 1.0), v_gradRowV)).rgb
    : v_color;
  vec3 darkInk = vec3(0.039, 0.047, 0.063);
  vec3 fillCol = mix(normalCol, darkInk, darkT);

  float baseAa = mix(0.28, 0.36, u_ultra);
  // 抗锯齿宽度同时参考固定基准与距离场在屏幕空间的导数，适配不同 DPR / 渲染尺度
  float derivativeAa = 0.5 * fwidth(d);
  float aa = clamp(max(baseAa, derivativeAa) / max(0.4, u_sharpness), 0.11, 0.68);
  float fc = clamp(0.5 - d / (aa * 2.0), 0.0, 1.0);
  if (darkT >= 0.996) {
    float a = fc * op;
    if (a < 0.004) discard;
    outColor = vec4(fillCol * a, a);
    return;
  }

  // 可调外描边；白底 NEW 依亮度微提一点描边权重
  float lum = dot(normalCol, vec3(0.299, 0.587, 0.114));
  float newBoost = smoothstep(0.48, 0.88, lum);
  float baseStrokeW = v_isNew > 0.5
    ? (u_newStrokeW + newBoost * u_newLumBoost)
    : (u_ultra > 0.5 ? u_strokeW * 0.88 : u_strokeW);
  float baseStrokeA = v_isNew > 0.5
    ? min(1.0, u_newStrokeA + newBoost * u_newLumBoost)
    : u_strokeA;
  // 描边宽度不得超过 SDF 图集在字形外侧可表达的最大距离，避免超大 stroke 采样触到 cell 边界产生方块
  float maxStrokeW = edge * SDF_R * pxScale * 0.92;
  float strokeW = min(baseStrokeW * u_dpr, maxStrokeW);
  float strokeA = baseStrokeA * (1.0 - darkT);
  // 描边只允许出现在字形外侧（d > 0），内侧门控为 0：
  // 旧实现 oc 在整个字形内部恒为 1，细笔画/低 sharpness 下 fc < 1 时背后的黑色描边会透进文字内部
  float outsideGate = smoothstep(0.0, max(0.01, aa), d);
  float oc = (strokeW > 0.01 && strokeA > 0.002)
    ? clamp(0.5 - (d - strokeW) / max(0.01, aa * 2.0), 0.0, 1.0) * outsideGate * strokeA
    : 0.0;

  // 可调投影：严格限制模糊半径在 SDF 可表达距离内并在 sVal→0 处归零，杜绝字框灰底
  float shadowA = 0.0;
  if (u_ultra < 0.5 && u_shadowA > 0.002) {
    float dirX = v_flipX > 0.5 ? -1.0 : 1.0;
    vec2 shift = vec2(u_shadowOff.x * dirX, u_shadowOff.y) / (glyphScale * u_sdfTexSize);
    vec2 sUv = clamp(v_uv - shift, v_cellMin, v_cellMax);
    float sVal = texture(u_sdfAtlas, sUv).r;
    float sd = (edge - sVal) * SDF_R * pxScale;
    float maxDist = edge * SDF_R * pxScale;
    float blurPx = min(max(0.2, u_shadowBlur) * u_dpr, maxDist * 0.92);
    float edgeFade = smoothstep(0.0, 0.12, sVal);
    // smoothstep 要求 edge0 < edge1：用 1 - smoothstep(内缘, 模糊半径) 表达反向渐变
    float shadowCoverage = 1.0 - smoothstep(-0.5 * u_dpr, blurPx, sd);
    // 投影同样只落在字形外侧，避免细笔画内部被投影灰化
    shadowA = shadowCoverage * edgeFade * outsideGate * u_shadowA * (1.0 - darkT);
  }

  float bgA = max(oc, shadowA);
  if (u_debugMode > 0.5) {
    if (u_debugMode < 1.5) { outColor = vec4(vec3(fc), 1.0); return; }
    if (u_debugMode < 2.5) { outColor = vec4(vec3(oc), 1.0); return; }
    if (u_debugMode < 3.5) { outColor = vec4(vec3(shadowA), 1.0); return; }
    outColor = vec4(vec3(bgA), 1.0);
    return;
  }
  vec4 fg = vec4(fillCol * fc, fc);
  vec4 col = fg + vec4(0.0, 0.0, 0.0, bgA) * (1.0 - fg.a);
  col *= op;
  if (col.a < 0.004) discard;
  outColor = col;
}
`

const PING_VS = `#version 300 es
precision highp float;

layout(location=0) in vec2 a_corner;

uniform vec2 u_view;
uniform float u_camTop;
uniform vec2 u_pingCenter;
uniform vec2 u_pingQuadHalf;

out vec2 v_px;

void main() {
  vec2 offset = (a_corner - 0.5) * 2.0;
  vec2 px = offset * u_pingQuadHalf;
  vec2 p = u_pingCenter + px;
  vec2 s = vec2(p.x, p.y - u_camTop);
  gl_Position = vec4(s.x / u_view.x * 2.0 - 1.0, 1.0 - s.y / u_view.y * 2.0, 0.0, 1.0);
  v_px = px;
}
`

const PING_FS = `#version 300 es
precision highp float;

uniform float u_pingT;
uniform float u_pingMode;
uniform vec2 u_pingBoxHalf;
uniform vec3 u_pingColor;

in vec2 v_px;
out vec4 outColor;

void main() {
  float t = clamp(u_pingT, 0.0, 1.0);
  float r = length(v_px);
  vec2 ap = abs(v_px);

  // 基础声呐双波纹（locate & show 共享）
  float maxWave = max(max(u_pingBoxHalf.x, u_pingBoxHalf.y) + 92.0, 138.0);
  float ease1 = 1.0 - pow(1.0 - t, 2.6);
  float waveR1 = mix(8.0, maxWave, ease1);
  float ring1D = (r - waveR1) * 0.145;
  float ring1 = exp(-ring1D * ring1D) * (1.0 - smoothstep(0.42, 1.0, t));

  float p2 = clamp((t - 0.14) / 0.86, 0.0, 1.0);
  float ease2 = 1.0 - pow(1.0 - p2, 2.2);
  float waveR2 = mix(4.0, maxWave * 0.78, ease2);
  float ring2D = (r - waveR2) * 0.18;
  float ring2 = exp(-ring2D * ring2D) * step(0.14, t) * (1.0 - smoothstep(0.42, 1.0, p2)) * 0.62;

  float haloRadius = max(u_pingBoxHalf.x + 28.0, 56.0);
  float haloDist = length(v_px / vec2(1.4, 0.95));
  float halo = (1.0 - smoothstep(0.0, haloRadius, haloDist))
    * (1.0 - smoothstep(0.0, 0.55, t)) * 0.22;

  float alpha = ring1 * 0.78 + ring2 + halo;
  vec3 tint = mix(u_pingColor, vec3(0.55, 0.88, 1.0), 0.4);

  // 演出随机专属：精准收束四角锁定框 + 细准星刻度 + 锁定瞬间高亮脉冲
  if (u_pingMode > 0.5) {
    float snap = 1.0 - pow(1.0 - clamp(t / 0.34, 0.0, 1.0), 3.4);
    float fadeIn = smoothstep(0.0, 0.10, t);
    float fadeOut = 1.0 - smoothstep(0.76, 1.0, t);
    float retVis = fadeIn * fadeOut;

    vec2 pad = mix(vec2(34.0, 26.0), vec2(9.0, 7.0), snap);
    vec2 box = u_pingBoxHalf + pad;

    // 轻微过冲呼吸感：锁定到位时轻轻“咔”一下
    float settleD = (t - 0.34) * 14.0;
    float settle = exp(-settleD * settleD);
    box -= vec2(settle * 2.5, settle * 2.0);

    float strokeW = 1.75;
    float cornerLenX = clamp(min(box.x * 0.46, 20.0), 10.0, 22.0);
    float cornerLenY = clamp(min(box.y * 0.58, 13.0), 7.0, 14.0);

    float distH = abs(ap.y - box.y);
    float distV = abs(ap.x - box.x);

    float inH = step(box.x - cornerLenX, ap.x) * step(ap.x, box.x + strokeW * 0.65);
    float inV = step(box.y - cornerLenY, ap.y) * step(ap.y, box.y + strokeW * 0.65);

    float bracketH = (1.0 - smoothstep(strokeW * 0.35, strokeW * 1.15, distH)) * inH;
    float bracketV = (1.0 - smoothstep(strokeW * 0.35, strokeW * 1.15, distV)) * inV;
    float bracket = max(bracketH, bracketV) * retVis;

    // 细长矩形扫描内框
    float frameBox = max(
      (1.0 - smoothstep(0.45, 1.25, abs(ap.y - box.y))) * step(ap.x, box.x),
      (1.0 - smoothstep(0.45, 1.25, abs(ap.x - box.x))) * step(ap.y, box.y)
    ) * 0.18 * retVis;

    // 四向极细准星刻度线（向框外延伸，锁定时更清晰）
    float tickLen = mix(10.0, 26.0, snap) * (1.0 - smoothstep(0.55, 0.98, t));
    float tickH = (1.0 - smoothstep(0.45, 1.15, ap.y))
      * step(box.x + 5.0, ap.x) * step(ap.x, box.x + 5.0 + tickLen);
    float tickV = (1.0 - smoothstep(0.45, 1.15, ap.x))
      * step(box.y + 4.0, ap.y) * step(ap.y, box.y + 4.0 + tickLen * 0.68);
    float ticks = max(tickH, tickV) * 0.55 * retVis;

    // 锁定瞬间的柔和内发光
    float inside = (1.0 - smoothstep(box.x - 2.0, box.x + 2.0, ap.x))
      * (1.0 - smoothstep(box.y - 2.0, box.y + 2.0, ap.y));
    float flash = settle * inside * 0.24;

    float glowHD = distH * 0.22;
    float glowVD = distV * 0.22;
    float bracketGlow = (exp(-glowHD * glowHD) * inH + exp(-glowVD * glowVD) * inV)
      * 0.22 * retVis;

    alpha = clamp(alpha * 0.72 + bracket * 0.98 + frameBox + ticks + flash + bracketGlow, 0.0, 1.0);
    tint = mix(tint, vec3(1.0, 0.96, 0.9), clamp(bracket * 0.55 + flash * 1.4, 0.0, 0.85));
  }

  alpha = clamp(alpha, 0.0, 1.0);
  if (alpha < 0.004) discard;
  outColor = vec4(tint * alpha, alpha);
}
`

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)
  if (!sh) throw new Error('无法创建 WebGL 着色器')
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'unknown shader error'
    gl.deleteShader(sh)
    throw new Error(info)
  }
  return sh
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc)
  const prog = gl.createProgram()
  if (!prog) throw new Error('无法创建 WebGL 程序')
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'unknown link error'
    gl.deleteProgram(prog)
    throw new Error(info)
  }
  const cache = new Map<string, WebGLUniformLocation | null>()
  return {
    prog,
    u(name: string) {
      if (!cache.has(name)) cache.set(name, gl.getUniformLocation(prog, name))
      return cache.get(name) ?? null
    },
  }
}

export interface V4RenderFlags {
  detailModal: boolean
  colorblind: boolean
  showRead: boolean
  showFav: boolean
  showTags: boolean
  showNew: boolean
  floatOn: boolean
  ultra: boolean
  reducedMotion: boolean
}

export interface V4WebGLHostOptions {
  canvas: HTMLCanvasElement
  overscanRatio?: number
  onStats?: (stats: Partial<V4PerfStats>) => void
  onContextLost?: () => void
}

interface BandSlice {
  start: number
  end: number
}

const CULL_BAND_H = 512

export class V4WebGLWallEngine {
  readonly gl: WebGL2RenderingContext
  private canvas: HTMLCanvasElement
  private overscanRatio: number
  private onStats?: (stats: Partial<V4PerfStats>) => void
  private onContextLost?: () => void

  private plateProg: ReturnType<typeof linkProgram>
  private glyphProg: ReturnType<typeof linkProgram>
  private pingProg: ReturnType<typeof linkProgram>
  private quadBuf: WebGLBuffer
  private plateBuf: WebGLBuffer
  private glyphBuf: WebGLBuffer
  private plateVao: WebGLVertexArrayObject
  private glyphVao: WebGLVertexArrayObject
  private pingVao: WebGLVertexArrayObject

  private sdfTex: WebGLTexture
  private iconTex: WebGLTexture
  private gradTex: WebGLTexture
  private stateTex: WebGLTexture

  private sdfData: SdfAtlasData | null = null
  private iconData: IconAtlas | null = null
  private gradData: GradientLut | null = null
  private stateBytes: Uint8Array = new Uint8Array(4)
  private stateDimCur: Float32Array = new Float32Array(1)
  private stateDimTarget: Float32Array = new Float32Array(1)
  private stateCapacity = 1
  private animatingDim = false
  private hideFade = 1.0
  private animatingHideFade = false
  private stateInitialized = false

  private plateData: Float32Array = new Float32Array(0)
  private glyphData: Float32Array = new Float32Array(0)
  private plateBands: BandSlice[] = []
  private glyphBands: BandSlice[] = []
  private plateCount = 0
  private glyphCount = 0

  private vw = 1280
  private vh = 720
  private ch = 1024
  private worldH = 0
  private camTop = -1
  private overscan = 160
  private dpr = 1
  private maxViewportDim = 4096
  private renderScale = 1.0
  private forcedDpr: number | null = null
  private debugMode = 0
  private governorEnabled = true
  private slowTicks = 0
  private fastTicks = 0
  private fpsWinStart = 0
  private fpsFrames = 0
  private frameMsSum = 0
  private lastDrawCalls = 0
  private lastEmitTime = 0
  private lastRafTime = 0
  private elapsedTime = 0
  private waveWeight = 0

  private hoverItemIdx = -1
  private hoverCurT = 0
  private prevHoverItemIdx = -1
  private prevHoverT = 0
  private animatingHover = false
  private itemCenters: Float32Array = new Float32Array(0)
  private itemColors: Float32Array = new Float32Array(0)
  private layoutRef: V4SoaLayout | null = null
  private tuning: V4Tuning = { ...DEFAULT_V4_TUNING }

  private animatingPing = false
  private pingT = 0
  private pingDuration = 0.82
  private pingMode = 0
  private pingCenterX = 0
  private pingCenterY = 0
  private pingBoxHalfW = 48
  private pingBoxHalfH = 16
  private pingQuadHalfW = 160
  private pingQuadHalfH = 140
  private pingColor: [number, number, number] = [0.22, 0.74, 0.97]

  private flags: V4RenderFlags = {
    detailModal: false,
    colorblind: false,
    showRead: true,
    showFav: true,
    showTags: true,
    showNew: true,
    floatOn: true,
    ultra: false,
    reducedMotion: false,
  }

  private dirty = true
  private paused = false
  private destroyed = false
  private contextLost = false
  private rafId = 0
  private scrollTopGetter: () => number = () => 0

  constructor(opts: V4WebGLHostOptions) {
    this.canvas = opts.canvas
    this.overscanRatio = opts.overscanRatio ?? 0.22
    this.onStats = opts.onStats
    this.onContextLost = opts.onContextLost

    // 渲染调试参数：?glDpr=0.75|1|1.5|2|3 强制逻辑 DPR；?glScale=1 固定 renderScale；
    // ?glGovernor=0 关闭动态分辨率稳压；?glDebug=fill|stroke|shadow|combined 输出通道
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search)
      const rawDpr = sp.get('glDpr')
      if (rawDpr !== null && Number.isFinite(Number(rawDpr))) {
        this.forcedDpr = Number(rawDpr)
        this.governorEnabled = false
      }
      const rawScale = sp.get('glScale')
      if (rawScale !== null && Number.isFinite(Number(rawScale))) {
        this.renderScale = Math.max(0.5, Math.min(1.5, Number(rawScale)))
        this.governorEnabled = false
      }
      if (sp.get('glGovernor') === '0') this.governorEnabled = false
      const dbg = (sp.get('glDebug') || '').toLowerCase()
      this.debugMode = dbg === 'fill' ? 1 : dbg === 'stroke' ? 2 : dbg === 'shadow' ? 3 : dbg === 'combined' ? 4 : 0
    }

    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    })
    if (!gl) throw new Error('WebGL2 unavailable')
    this.gl = gl
    const maxDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | number[] | null
    if (maxDims && maxDims.length >= 2) {
      this.maxViewportDim = Math.max(2048, Math.min(maxDims[0], maxDims[1]))
    }

    this.plateProg = linkProgram(gl, PLATE_VS, PLATE_FS)
    this.glyphProg = linkProgram(gl, GLYPH_VS, GLYPH_FS)
    this.pingProg = linkProgram(gl, PING_VS, PING_FS)

    this.quadBuf = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)

    this.plateBuf = gl.createBuffer()!
    this.glyphBuf = gl.createBuffer()!

    this.plateVao = gl.createVertexArray()!
    gl.bindVertexArray(this.plateVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.plateBuf)
    for (let loc = 1; loc <= 4; loc++) {
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribDivisor(loc, 1)
    }
    gl.bindVertexArray(null)

    this.glyphVao = gl.createVertexArray()!
    gl.bindVertexArray(this.glyphVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf)
    for (let loc = 1; loc <= 5; loc++) {
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribDivisor(loc, 1)
    }
    gl.bindVertexArray(null)

    this.pingVao = gl.createVertexArray()!
    gl.bindVertexArray(this.pingVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)

    this.sdfTex = this.createTex(gl.LINEAR, gl.CLAMP_TO_EDGE)
    this.iconTex = this.createTex(gl.LINEAR, gl.CLAMP_TO_EDGE)
    this.gradTex = this.createTex(gl.LINEAR, gl.CLAMP_TO_EDGE)
    this.stateTex = this.createTex(gl.NEAREST, gl.CLAMP_TO_EDGE)

    // 初始化 1×1 状态纹理
    gl.bindTexture(gl.TEXTURE_2D, this.stateTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.stateBytes)

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost)
    this.fpsWinStart = performance.now()
    this.lastRafTime = this.fpsWinStart
  }

  private createTex(filter: number, wrap: number): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
    return t
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault()
    this.contextLost = true
    this.onContextLost?.()
  }

  setScrollTopGetter(fn: () => number) {
    this.scrollTopGetter = fn
  }

  /** 由 scroll 事件同步调用，确保画布位移与原生滚动同一帧提交 */
  syncScroll(scrollTop: number) {
    if (this.destroyed || this.paused || this.contextLost) return
    const maxCam = Math.max(0, this.worldH - this.ch)
    // 保留亚像素精度，避免滚动时整像素跳动带来的「一格一格」黏滞感
    const nextCam = Math.max(0, Math.min(maxCam, scrollTop - this.overscan))
    if (nextCam !== this.camTop) {
      this.camTop = nextCam
      this.canvas.style.transform = `translate3d(0, ${nextCam}px, 0)`
      this.markDirty()
    }
  }

  uploadSdfAtlas(atlas: SdfAtlasData) {
    this.sdfData = atlas
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.sdfTex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      atlas.width,
      atlas.height,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      atlas.data,
    )
    this.markDirty()
  }

  patchSdfCells(cellIndices: number[], cellPixels: Uint8Array) {
    const atlas = this.sdfData
    if (!atlas || this.contextLost) return
    const gl = this.gl
    const area = SDF_CELL * SDF_CELL
    gl.bindTexture(gl.TEXTURE_2D, this.sdfTex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    for (let i = 0; i < cellIndices.length; i++) {
      const idx = cellIndices[i]
      const col = idx % atlas.cols
      const row = Math.floor(idx / atlas.cols)
      const slice = cellPixels.subarray(i * area, (i + 1) * area)
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        col * SDF_CELL,
        row * SDF_CELL,
        SDF_CELL,
        SDF_CELL,
        gl.RED,
        gl.UNSIGNED_BYTE,
        slice,
      )
    }
    this.markDirty()
  }

  uploadIconAtlas(icons: IconAtlas) {
    this.iconData = icons
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.iconTex)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, icons.canvas)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.generateMipmap(gl.TEXTURE_2D)
    this.markDirty()
  }

  uploadGradientLut(lut: GradientLut) {
    this.gradData = lut
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.gradTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, lut.canvas)
    this.markDirty()
  }

  /** 初始化 / 批量写入 N×1 GPU Entry-State Texture（仅 ~8KB） */
  initEntryStates(count: number) {
    const cap = Math.max(1, count)
    if (cap !== this.stateCapacity) {
      this.stateCapacity = cap
      this.stateBytes = new Uint8Array(cap * 4)
      this.stateDimCur = new Float32Array(cap)
      this.stateDimTarget = new Float32Array(cap)
      this.stateInitialized = false
    }
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.stateTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cap, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.stateBytes)
    this.markDirty()
  }

  triggerFilterReveal() {
    if (this.flags.ultra || this.flags.reducedMotion) return
    this.hideFade = 0.0
    this.animatingHideFade = true
    this.lastRafTime = performance.now()
    this.markDirty()
  }

  uploadAllEntryStates(
    count: number,
    isReadFn: (idx: number) => boolean,
    isFavFn: (idx: number) => boolean,
    isNewFn: (idx: number) => boolean,
    isDimFn: (idx: number) => boolean,
  ) {
    const cap = Math.max(1, count)
    const resized = cap !== this.stateCapacity
    if (resized) {
      this.stateCapacity = cap
      this.stateBytes = new Uint8Array(cap * 4)
      this.stateDimCur = new Float32Array(cap)
      this.stateDimTarget = new Float32Array(cap)
      this.stateInitialized = false
    }
    const animate = this.stateInitialized && !this.flags.ultra && !this.flags.reducedMotion
    const bytes = this.stateBytes
    let changedDim = false
    for (let i = 0; i < count; i++) {
      const o = i * 4
      bytes[o] = isReadFn(i) ? 255 : 0
      bytes[o + 1] = isFavFn(i) ? 255 : 0
      bytes[o + 2] = isNewFn(i) ? 255 : 0
      const target = isDimFn(i) ? 1 : 0
      this.stateDimTarget[i] = target
      if (animate) {
        if (Math.abs(this.stateDimCur[i] - target) > 0.005) changedDim = true
        bytes[o + 3] = Math.round(this.stateDimCur[i] * 255)
      } else {
        this.stateDimCur[i] = target
        bytes[o + 3] = target ? 255 : 0
      }
    }
    this.stateInitialized = true
    if (changedDim) {
      this.animatingDim = true
      this.lastRafTime = performance.now()
    } else if (!animate) {
      this.animatingDim = false
    }
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.stateTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cap, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
    this.markDirty()
  }

  /** O(1) 单条状态就地补丁：只向 GPU 传 4 字节！ */
  patchEntryState(itemIdx: number, isRead: boolean, isFav: boolean, isNew: boolean, isDim: boolean) {
    if (itemIdx < 0 || itemIdx >= this.stateCapacity || this.contextLost) return
    const o = itemIdx * 4
    const nr = isRead ? 255 : 0
    const ng = isFav ? 255 : 0
    const nb = isNew ? 255 : 0
    const na = isDim ? 255 : 0
    if (
      this.stateBytes[o] === nr
      && this.stateBytes[o + 1] === ng
      && this.stateBytes[o + 2] === nb
      && this.stateBytes[o + 3] === na
    ) {
      return
    }
    this.stateBytes[o] = nr
    this.stateBytes[o + 1] = ng
    this.stateBytes[o + 2] = nb
    this.stateBytes[o + 3] = na
    const dimVal = isDim ? 1 : 0
    this.stateDimCur[itemIdx] = dimVal
    this.stateDimTarget[itemIdx] = dimVal
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.stateTex)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, itemIdx, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.stateBytes.subarray(o, o + 4))
    this.markDirty()
  }

  setTuning(next: V4Tuning) {
    const prevClarity = this.tuning.renderClarity
    this.tuning = { ...next }
    if (Math.abs((next.renderClarity || 1) - (prevClarity || 1)) > 0.005) {
      this.resize(this.vw, this.vh)
    }
    this.markDirty()
  }

  triggerPing(
    itemIdx: number,
    opts?: { centerX?: number; centerY?: number; halfW?: number; halfH?: number; mode?: 'locate' | 'show' },
  ) {
    if (this.flags.ultra || this.flags.reducedMotion || this.contextLost) return
    if (itemIdx < 0 || itemIdx * 2 + 1 >= this.itemCenters.length) return
    this.pingCenterX = opts?.centerX ?? this.itemCenters[itemIdx * 2]
    this.pingCenterY = opts?.centerY ?? this.itemCenters[itemIdx * 2 + 1]
    const hw = Math.max(18, Math.min(680, opts?.halfW ?? 48))
    const hh = Math.max(12, Math.min(180, opts?.halfH ?? 16))
    const theatrical = opts?.mode === 'show'
    this.pingMode = theatrical ? 1 : 0
    this.pingDuration = theatrical ? 0.96 : 0.78
    this.pingBoxHalfW = hw
    this.pingBoxHalfH = hh
    const pad = theatrical ? 112 : 96
    this.pingQuadHalfW = Math.max(hw + pad, 168)
    this.pingQuadHalfH = Math.max(hh + pad, 148)
    if (itemIdx * 3 + 2 < this.itemColors.length) {
      this.pingColor = [
        this.itemColors[itemIdx * 3],
        this.itemColors[itemIdx * 3 + 1],
        this.itemColors[itemIdx * 3 + 2],
      ]
    }
    this.pingT = 0
    this.animatingPing = true
    this.lastRafTime = performance.now()
    this.markDirty()
  }

  renderSnapshotSlice(
    destCtx: CanvasRenderingContext2D,
    viewW: number,
    viewH: number,
    scrollTopInStage: number,
  ): boolean {
    if (this.contextLost || this.destroyed || !this.sdfData) return false
    const stageOffsetY = Math.max(0, -scrollTopInStage)
    const srcStageStart = Math.max(0, scrollTopInStage)
    const srcStageEnd = Math.min(this.worldH, scrollTopInStage + viewH)
    if (srcStageEnd <= srcStageStart) return false

    const maxCam = Math.max(0, this.worldH - this.ch)
    const desiredCam = Math.max(0, Math.min(maxCam, srcStageStart - this.overscan))
    if (desiredCam !== this.camTop) {
      this.camTop = desiredCam
      this.canvas.style.transform = `translate3d(0, ${desiredCam}px, 0)`
    }
    this.paintFrame()

    const srcCssY = Math.max(0, srcStageStart - this.camTop)
    const visCssH = Math.min(this.ch - srcCssY, srcStageEnd - srcStageStart)
    if (visCssH <= 0) return false
    const destScale = destCtx.canvas.width / Math.max(1, viewW)
    destCtx.drawImage(
      this.canvas,
      0,
      srcCssY * this.dpr,
      this.vw * this.dpr,
      visCssH * this.dpr,
      0,
      stageOffsetY * destScale,
      viewW * destScale,
      visCssH * destScale,
    )
    return true
  }

  setHoverItem(itemIdx: number) {
    if (this.hoverItemIdx === itemIdx) return
    const instant = this.flags.ultra || this.flags.reducedMotion
    if (instant) {
      this.hoverItemIdx = itemIdx
      this.hoverCurT = itemIdx >= 0 ? 1 : 0
      this.prevHoverItemIdx = -1
      this.prevHoverT = 0
      this.animatingHover = false
      this.markDirty()
      return
    }
    const hadHover = this.hoverItemIdx >= 0 && this.hoverCurT > 0.01
    if (hadHover) {
      this.prevHoverItemIdx = this.hoverItemIdx
      this.prevHoverT = this.hoverCurT
    }
    this.hoverItemIdx = itemIdx
    this.hoverCurT = itemIdx >= 0 && itemIdx === this.prevHoverItemIdx ? this.prevHoverT : 0
    if (itemIdx === this.prevHoverItemIdx) {
      this.prevHoverItemIdx = -1
      this.prevHoverT = 0
    }
    if (itemIdx < 0 && this.prevHoverItemIdx < 0) {
      this.animatingHover = false
      this.markDirty()
      return
    }
    this.animatingHover = true
    this.lastRafTime = performance.now()
    this.markDirty()
  }

  setFlags(next: Partial<V4RenderFlags>) {
    let changed = false
    for (const [k, v] of Object.entries(next)) {
      const key = k as keyof V4RenderFlags
      if (this.flags[key] !== v) {
        ;(this.flags[key] as boolean) = Boolean(v)
        changed = true
      }
    }
    if (changed) {
      if (this.flags.ultra) this.renderScale = Math.min(this.renderScale, 1.0)
      if (this.layoutRef) this.uploadLayout(this.layoutRef)
      this.resize(this.vw, this.vh)
      this.markDirty()
    }
  }

  resize(vw: number, vh: number) {
    this.vw = Math.max(1, Math.round(vw))
    this.vh = Math.max(1, Math.round(vh))
    const rawClarity = Math.max(0.65, Math.min(2.0, this.tuning.renderClarity || 1))
    const rawDpr = window.devicePixelRatio || 1
    const clarity = this.flags.ultra
      ? Math.min(1.0, rawClarity)
      : (rawDpr < 1.5 && rawClarity >= 0.99 ? Math.max(rawClarity, 1.18) : rawClarity)
    const maxDpr = this.flags.ultra ? 1.5 : 3.0
    const baseDpr = Math.min(rawDpr * clarity, maxDpr) * this.renderScale
    this.overscan = Math.round(this.vh * this.overscanRatio)
    this.ch = Math.max(1, Math.min(this.vh + this.overscan * 2, Math.max(this.worldH, this.vh)))
    const safeLimit = Math.max(1024, this.maxViewportDim)
    const maxFitDpr = Math.min(safeLimit / this.vw, safeLimit / this.ch)
    const autoDpr = Math.max(0.5, Math.min(baseDpr, maxFitDpr))
    // 强制 DPR 同时作用于 canvas backing store 与 shader 的 u_dpr，保证二者一致
    this.dpr = this.forcedDpr !== null
      ? Math.max(0.5, Math.min(this.forcedDpr, maxFitDpr))
      : autoDpr

    const targetW = Math.max(1, Math.round(this.vw * this.dpr))
    const targetH = Math.max(1, Math.round(this.ch * this.dpr))
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW
      this.canvas.height = targetH
      this.canvas.style.width = `${this.vw}px`
      this.canvas.style.height = `${this.ch}px`
    }
    this.camTop = -1
    this.markDirty()
  }

  /** 按 Y 轴排序构建双实例化缓冲 + 垂直裁剪区间表 */
  uploadLayout(layout: V4SoaLayout) {
    const sdf = this.sdfData
    const icons = this.iconData
    const grad = this.gradData
    this.layoutRef = layout
    this.worldH = layout.worldH

    const sortedBoxes = [...layout.boxes].sort((a, b) => a.y - b.y)
    const numBands = Math.max(1, Math.ceil((layout.worldH + CULL_BAND_H) / CULL_BAND_H))
    const plateItems: Array<{ band: number; vals: number[] }> = []
    const glyphItems: Array<{ band: number; vals: number[] }> = []

    const gradH = grad ? grad.height : 2
    const sdfCols = sdf ? sdf.cols : 1
    const sdfRows = sdf ? sdf.rows : 1
    const iconCols = icons ? icons.cols : 1
    const iconRows = icons ? icons.rows : 1
    const fallbackCell = sdf?.charToCell.get('?') ?? sdf?.charToCell.get('□') ?? 0

    const pushGlyph = (
      band: number,
      x: number, y: number, w: number, h: number,
      u0: number, v0: number, u1: number, v1: number,
      r: number, g: number, b: number, gradRowV: number,
      gradT: number, itemIdx: number, kind: number, isMulti: number,
      dx: number, dy: number, scale: number, phase: number,
    ) => {
      glyphItems.push({
        band,
        vals: [x, y, w, h, u0, v0, u1, v1, r, g, b, gradRowV, gradT, itemIdx, kind, isMulti, dx, dy, scale, phase],
      })
    }

    const maxItemIdx = layout.itemIdxToBoxIdx.length
    if (this.itemCenters.length < maxItemIdx * 2) {
      this.itemCenters = new Float32Array(Math.max(2, maxItemIdx * 2))
    }
    if (this.itemColors.length < maxItemIdx * 3) {
      this.itemColors = new Float32Array(Math.max(3, maxItemIdx * 3))
    }

    for (let bi = 0; bi < sortedBoxes.length; bi++) {
      const b: V4ItemBox = sortedBoxes[bi]
      const [cr, cg, cb] = parseColorRgb(b.item.categoryColor || '#e9eee9')
      if (b.itemIdx >= 0 && b.itemIdx * 2 + 1 < this.itemCenters.length) {
        // 与着色器实际绘制位置（a_rect + drift * u_floatOn）保持一致，
        // 否则演出定位 / 声呐锁定会落在未含随机错落偏移的原始格子中心。
        const driftOn = this.flags.floatOn && !this.flags.ultra
        this.itemCenters[b.itemIdx * 2] = b.cx + (driftOn ? b.dx : 0)
        this.itemCenters[b.itemIdx * 2 + 1] = b.cy + (driftOn ? b.dy : 0)
      }
      if (b.itemIdx >= 0 && b.itemIdx * 3 + 2 < this.itemColors.length) {
        this.itemColors[b.itemIdx * 3] = cr
        this.itemColors[b.itemIdx * 3 + 1] = cg
        this.itemColors[b.itemIdx * 3 + 2] = cb
      }
      const band = Math.max(0, Math.min(numBands - 1, Math.floor((b.y + b.dy) / CULL_BAND_H)))
      const gradRowV = b.isMulti && b.gradRow > 0 ? (b.gradRow + 0.5) / gradH : 0

      plateItems.push({
        band,
        vals: [
          b.x, b.y, b.w, b.h,
          cr, cg, cb, gradRowV,
          b.itemIdx, b.isMulti ? 1 : 0, Math.min(b.h * 0.5, 999), b.dx,
          b.dy, 0, 0, 0,
        ],
      })

      // 收藏星标（左上角，GPU 按 stateTex.g 自动显隐）
      if (icons) {
        const sc = icons.starCell
        const u0 = (sc % iconCols) / iconCols
        const v0 = Math.floor(sc / iconCols) / iconRows
        const starS = b.fontSize * 0.58
        pushGlyph(
          band,
          b.x + b.padX * 0.25,
          b.y + b.padY * 0.15,
          starS,
          starS,
          u0,
          v0,
          u0 + 1 / iconCols,
          v0 + 1 / iconRows,
          1.0, 0.84, 0.0, 0,
          0, b.itemIdx, 3, 0,
          b.dx, b.dy, 1, b.phase,
        )
      }

      // 色盲几何标记（若启用）
      let textOffsetX = b.padX
      if (icons && b.catShapes.length > 0) {
        const ms = Math.max(7, b.fontSize * 0.5)
        const mg = b.fontSize * 0.22
        let mx = b.x + b.padX
        const my = b.y + (b.h - ms) * 0.5
        for (let si = 0; si < b.catShapes.length; si++) {
          const cell = icons.shapeStartCell + (b.catShapes[si] % 16)
          const u0 = (cell % iconCols) / iconCols
          const v0 = Math.floor(cell / iconCols) / iconRows
          const [mr, mgc, mb] = parseColorRgb(b.catColors[si] || b.item.categoryColor)
          pushGlyph(
            band,
            mx, my, ms, ms,
            u0, v0, u0 + 1 / iconCols, v0 + 1 / iconRows,
            mr, mgc, mb, 0,
            0, b.itemIdx, 2, 0,
            b.dx, b.dy, 1, b.phase,
          )
          mx += ms + mg
        }
        textOffsetX += b.marksW
      }

      // 文本字形（含逐字镜像 UV 翻转 & 多分类渐变归一化进度 t）
      if (sdf) {
        const scale = b.fontSize / SDF_FONT_SIZE
        const cellW = SDF_CELL * scale
        const padL = SDF_BUFFER * scale
        const baseOff = SDF_BASELINE * scale
        const textMaxW = Math.max(1, b.titleW)

        for (let li = 0; li < b.lines.length; li++) {
          const line = b.lines[li]
          const mirLine = b.mirrorFlags[li]
          const lw = b.lineWidths[li]
          const alignOff = Math.max(0, (b.titleW - lw) * 0.5)
          let penX = b.x + textOffsetX + (b.lines.length > 1 ? alignOff : 0)
          const lineTop = b.y + b.padY + li * b.lineHeight
          const baseline = lineTop + (b.lineHeight - b.fontSize) * 0.5 + b.fontSize * 0.86

          for (let ci = 0; ci < line.length; ci++) {
            const ch = line[ci]
            const prevCh = ci > 0 ? line[ci - 1] : ''
            const nextCh = ci + 1 < line.length ? line[ci + 1] : ''
            const pk = computePuncAdjust(prevCh, ch, nextCh)
            const cellIdx = sdf.charToCell.get(ch) ?? fallbackCell
            const rawAdv = (sdf.advances[cellIdx] ?? 1.0) * b.fontSize + b.fontSize * layout.letterGap
            const adv = Math.max(b.fontSize * 0.22, rawAdv - (pk.shiftLeftEm + pk.trimRightEm) * b.fontSize)
            const drawX = penX - pk.shiftLeftEm * b.fontSize
            const col = cellIdx % sdfCols
            const row = Math.floor(cellIdx / sdfCols)
            let u0 = col / sdfCols
            let u1 = (col + 1) / sdfCols
            if (mirLine[ci]) {
              // 「廻戮戈」逐字水平镜像：仅交换该字形的左右 UV
              const tmp = u0
              u0 = u1
              u1 = tmp
            }
            const v0 = row / sdfRows
            const v1 = (row + 1) / sdfRows
            const gradT = Math.max(0, Math.min(1, (penX - (b.x + textOffsetX) + adv * 0.5) / textMaxW))

            pushGlyph(
              band,
              drawX - padL,
              baseline - baseOff,
              cellW,
              cellW,
              u0, v0, u1, v1,
              cr, cg, cb, gradRowV,
              gradT, b.itemIdx, 0, b.isMulti ? 1 : 0,
              b.dx, b.dy, scale, b.phase,
            )
            penX += adv
          }
        }
      }

      // Emoji 标签尾标（与文字首行光学上对齐，多行标题也不再悬空在中间）
      if (icons && b.tagsW > 0 && b.item.emojis?.length) {
        const mobileEmojiFactor = layout.worldW <= 640 ? Math.max(0.5, layout.emojiScale * 0.923) : layout.emojiScale
        const es = b.fontSize * mobileEmojiFactor
        const lead = b.fontSize * layout.emojiLead
        const eg = b.fontSize * layout.emojiGap
        let ex = b.x + textOffsetX + b.titleW + lead
        const firstLineTop = b.y + b.padY + (b.lineHeight - b.fontSize) * 0.5
        const ey = firstLineTop - es * 0.08
        for (let ei = 0; ei < b.item.emojis.length; ei++) {
          const cell = icons.emojiToCell.get(b.item.emojis[ei])
          if (cell === undefined) continue
          const u0 = (cell % iconCols) / iconCols
          const v0 = Math.floor(cell / iconCols) / iconRows
          pushGlyph(
            band,
            ex, ey, es, es,
            u0, v0, u0 + 1 / iconCols, v0 + 1 / iconRows,
            1, 1, 1, 0,
            0, b.itemIdx, 1, 0,
            b.dx, b.dy, 1, b.phase,
          )
          ex += es + eg
        }
      }
    }

    // 打包并记录每个 Y 轴 band 的连续实例区间 [start, end)
    this.plateCount = plateItems.length
    this.plateData = new Float32Array(this.plateCount * PLATE_FLOATS)
    this.plateBands = Array.from({ length: numBands }, () => ({ start: 0, end: 0 }))
    plateItems.sort((a, b) => a.band - b.band)
    for (let i = 0; i < plateItems.length; i++) {
      this.plateData.set(plateItems[i].vals, i * PLATE_FLOATS)
      const bn = plateItems[i].band
      if (this.plateBands[bn].end === 0) this.plateBands[bn].start = i
      this.plateBands[bn].end = i + 1
    }

    this.glyphCount = glyphItems.length
    this.glyphData = new Float32Array(this.glyphCount * GLYPH_FLOATS)
    this.glyphBands = Array.from({ length: numBands }, () => ({ start: 0, end: 0 }))
    glyphItems.sort((a, b) => a.band - b.band)
    for (let i = 0; i < glyphItems.length; i++) {
      this.glyphData.set(glyphItems[i].vals, i * GLYPH_FLOATS)
      const bn = glyphItems[i].band
      if (this.glyphBands[bn].end === 0) this.glyphBands[bn].start = i
      this.glyphBands[bn].end = i + 1
    }

    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.plateBuf)
    gl.bufferData(gl.ARRAY_BUFFER, this.plateData, gl.DYNAMIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf)
    gl.bufferData(gl.ARRAY_BUFFER, this.glyphData, gl.DYNAMIC_DRAW)

    this.resize(this.vw, this.vh)
    this.markDirty()
  }

  private bandRange(bands: BandSlice[], minY: number, maxY: number): [number, number] {
    if (bands.length === 0) return [0, 0]
    const b0 = Math.max(0, Math.min(bands.length - 1, Math.floor(minY / CULL_BAND_H)))
    const b1 = Math.max(0, Math.min(bands.length - 1, Math.floor(maxY / CULL_BAND_H)))
    let start = Infinity
    let end = 0
    for (let i = b0; i <= b1; i++) {
      const s = bands[i]
      if (s.end > s.start) {
        if (s.start < start) start = s.start
        if (s.end > end) end = s.end
      }
    }
    if (start === Infinity || end <= start) return [0, 0]
    return [start, end]
  }

  private bindPlateAttribs(baseInst: number) {
    const gl = this.gl
    const base = baseInst * PLATE_STRIDE
    gl.bindBuffer(gl.ARRAY_BUFFER, this.plateBuf)
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, PLATE_STRIDE, base)
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, PLATE_STRIDE, base + 16)
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, PLATE_STRIDE, base + 32)
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, PLATE_STRIDE, base + 48)
  }

  private bindGlyphAttribs(baseInst: number) {
    const gl = this.gl
    const base = baseInst * GLYPH_STRIDE
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf)
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, GLYPH_STRIDE, base)
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, GLYPH_STRIDE, base + 16)
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, GLYPH_STRIDE, base + 32)
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, GLYPH_STRIDE, base + 48)
    gl.vertexAttribPointer(5, 4, gl.FLOAT, false, GLYPH_STRIDE, base + 64)
  }

  markDirty() {
    this.dirty = true
    this.schedule()
  }

  setPaused(paused: boolean) {
    this.paused = paused
    if (!paused) {
      this.lastRafTime = performance.now()
      this.dirty = true
      this.schedule()
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
  }

  private needsContinuousLoop(): boolean {
    // 1:1 复刻 V3：词条采用静态错落漂浮偏移，无需空转 60fps 持续重绘
    return false
  }

  private schedule() {
    if (this.destroyed || this.paused || this.rafId || this.contextLost) return
    this.rafId = requestAnimationFrame(this.tick)
  }

  private tick = (now: number) => {
    this.rafId = 0
    if (this.destroyed || this.paused || this.contextLost || document.hidden) return

    const dt = Math.min(0.1, Math.max(0, (now - this.lastRafTime) / 1000))
    this.lastRafTime = now
    this.elapsedTime += dt
    this.waveWeight = 0

    // 平滑驱动筛选暗化/沉降过渡，收敛后立即停止请求下一帧（零空转）
    if (this.animatingDim) {
      const k = 1 - Math.exp(-this.tuning.filterSpeed * Math.max(0.008, dt))
      let stillMoving = false
      const bytes = this.stateBytes
      const cur = this.stateDimCur
      const tgt = this.stateDimTarget
      for (let i = 0; i < this.stateCapacity; i++) {
        const diff = tgt[i] - cur[i]
        if (Math.abs(diff) <= 0.004) {
          cur[i] = tgt[i]
        } else {
          cur[i] += diff * k
          stillMoving = true
        }
        bytes[i * 4 + 3] = Math.round(cur[i] * 255)
      }
      const gl = this.gl
      gl.bindTexture(gl.TEXTURE_2D, this.stateTex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.stateCapacity, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
      this.animatingDim = stillMoving
      this.dirty = true
    }

    // 平滑驱动悬浮底衬与反色过渡（双槽位无缝交接，收敛即停）
    if (this.animatingHover) {
      const hk = 1 - Math.exp(-this.tuning.hoverSpeed * Math.max(0.008, dt))
      let moving = false
      if (this.hoverItemIdx >= 0) {
        const d = 1 - this.hoverCurT
        if (d <= 0.006) this.hoverCurT = 1
        else { this.hoverCurT += d * hk; moving = true }
      } else {
        this.hoverCurT = 0
      }
      if (this.prevHoverItemIdx >= 0) {
        if (this.prevHoverT <= 0.006) {
          this.prevHoverT = 0
          this.prevHoverItemIdx = -1
        } else {
          this.prevHoverT -= this.prevHoverT * hk
          moving = true
        }
      }
      this.animatingHover = moving
      this.dirty = true
    }

    if (this.animatingHideFade) {
      const k = 1 - Math.exp(-Math.max(4, this.tuning.filterSpeed * 0.8) * Math.max(0.008, dt))
      const diff = 1 - this.hideFade
      if (diff <= 0.006) {
        this.hideFade = 1
        this.animatingHideFade = false
      } else {
        this.hideFade += diff * k
      }
      this.dirty = true
    }

    if (this.animatingPing) {
      this.pingT += Math.max(0.008, dt) / this.pingDuration
      if (this.pingT >= 1.0) {
        this.pingT = 1.0
        this.animatingPing = false
      }
      this.dirty = true
    }

    const scrollTop = Math.max(0, this.scrollTopGetter())
    const maxCam = Math.max(0, this.worldH - this.ch)
    const nextCam = Math.max(0, Math.min(maxCam, scrollTop - this.overscan))
    if (nextCam !== this.camTop) {
      this.camTop = nextCam
      this.canvas.style.transform = `translate3d(0, ${nextCam}px, 0)`
      this.dirty = true
    }

    if (this.dirty) {
      this.dirty = false
      const t0 = performance.now()
      const visGlyphs = this.paintFrame()
      const frameCost = performance.now() - t0
      this.frameMsSum += frameCost
      this.fpsFrames++
      const continuous = this.needsContinuousLoop()
      const elapsed = now - this.fpsWinStart
      if (elapsed >= 500 || (!continuous && now - this.lastEmitTime >= 160)) {
        const avgMs = this.fpsFrames > 0 ? this.frameMsSum / this.fpsFrames : frameCost
        const rawFps = elapsed > 0 ? Math.round((this.fpsFrames * 1000) / elapsed) : 60
        const fps = continuous ? Math.min(144, rawFps) : Math.max(0, Math.min(144, Math.round(1000 / Math.max(1, avgMs))))
        this.fpsFrames = 0
        this.frameMsSum = 0
        this.fpsWinStart = now
        this.lastEmitTime = now
        if (continuous) this.updateGovernor(fps)
        const baseNativeDpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5))
        this.onStats?.({
          backend: 'webgl2',
          fps,
          renderScale: Number((this.dpr / baseNativeDpr).toFixed(2)),
          visibleGlyphs: visGlyphs,
          totalGlyphs: this.glyphCount,
          frameMs: Number(avgMs.toFixed(2)),
          drawCalls: this.lastDrawCalls,
          onDemand: !continuous,
        })
      }
    }

    if (
      this.dirty
      || this.animatingDim
      || this.animatingHideFade
      || this.animatingHover
      || this.animatingPing
    ) {
      this.schedule()
    }
  }

  /** 双向迟滞稳压器：掉帧时下降保流畅，稳定富余时平滑回升清晰度 */
  private updateGovernor(fps: number) {
    if (this.flags.ultra || !this.governorEnabled) return
    if (fps < 44 && this.renderScale > 0.65) {
      this.fastTicks = 0
      if (++this.slowTicks >= 3) {
        this.slowTicks = 0
        this.renderScale = Math.max(0.65, this.renderScale * 0.86)
        this.resize(this.vw, this.vh)
      }
    } else if (fps >= 56 && this.renderScale < 1.0) {
      this.slowTicks = 0
      if (++this.fastTicks >= 8) {
        this.fastTicks = 0
        this.renderScale = Math.min(1.0, this.renderScale * 1.12)
        this.resize(this.vw, this.vh)
      }
    } else {
      this.slowTicks = 0
      this.fastTicks = 0
    }
  }

  private paintFrame(): number {
    const gl = this.gl
    const camMin = this.camTop - 16
    const camMax = this.camTop + this.ch + 16

    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    let drawCalls = 0

    const t = this.tuning
    const hCx = this.hoverItemIdx >= 0 && this.hoverItemIdx * 2 + 1 < this.itemCenters.length
      ? this.itemCenters[this.hoverItemIdx * 2] : 0
    const hCy = this.hoverItemIdx >= 0 && this.hoverItemIdx * 2 + 1 < this.itemCenters.length
      ? this.itemCenters[this.hoverItemIdx * 2 + 1] : 0
    const pCx = this.prevHoverItemIdx >= 0 && this.prevHoverItemIdx * 2 + 1 < this.itemCenters.length
      ? this.itemCenters[this.prevHoverItemIdx * 2] : 0
    const pCy = this.prevHoverItemIdx >= 0 && this.prevHoverItemIdx * 2 + 1 < this.itemCenters.length
      ? this.itemCenters[this.prevHoverItemIdx * 2 + 1] : 0

    // Pass 1: 底衬（NEW 胶囊 / 悬停渐变反色底衬）
    const [pStart, pEnd] = this.bandRange(this.plateBands, camMin, camMax)
    if (pEnd > pStart) {
      const pp = this.plateProg
      gl.useProgram(pp.prog)
      gl.uniform2f(pp.u('u_view'), this.vw, this.ch)
      gl.uniform1f(pp.u('u_camTop'), this.camTop)
      gl.uniform1f(pp.u('u_stateW'), this.stateCapacity)
      gl.uniform1f(pp.u('u_hoverIdx'), this.hoverItemIdx)
      gl.uniform1f(pp.u('u_hoverT'), this.hoverCurT)
      gl.uniform1f(pp.u('u_prevHoverIdx'), this.prevHoverItemIdx)
      gl.uniform1f(pp.u('u_prevHoverT'), this.prevHoverT)
      gl.uniform1f(pp.u('u_hoverScale'), t.hoverScale)
      gl.uniform1f(pp.u('u_detailModal'), this.flags.detailModal ? 1 : 0)
      gl.uniform1f(pp.u('u_colorblind'), this.flags.colorblind ? 1 : 0)
      gl.uniform1f(pp.u('u_showRead'), this.flags.showRead ? 1 : 0)
      gl.uniform1f(pp.u('u_showNew'), this.flags.showNew ? 1 : 0)
      gl.uniform1f(pp.u('u_floatOn'), this.flags.floatOn && !this.flags.ultra ? 1 : 0)
      gl.uniform1f(pp.u('u_hideFade'), this.hideFade)
      gl.uniform1f(pp.u('u_newBgA'), t.newBgA)

      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.stateTex)
      gl.uniform1i(pp.u('u_stateTex'), 0)

      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, this.gradTex)
      gl.uniform1i(pp.u('u_gradLut'), 1)

      gl.bindVertexArray(this.plateVao)
      this.bindPlateAttribs(pStart)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, pEnd - pStart)
      drawCalls++
    }

    // Pass 2: SDF 字形 + 镜像字 + Emoji + 15色盲标 + 收藏星标
    const [gStart, gEnd] = this.bandRange(this.glyphBands, camMin, camMax)
    if (gEnd > gStart && this.sdfData) {
      const gp = this.glyphProg
      gl.useProgram(gp.prog)
      gl.uniform2f(gp.u('u_view'), this.vw, this.ch)
      gl.uniform1f(gp.u('u_camTop'), this.camTop)
      gl.uniform1f(gp.u('u_stateW'), this.stateCapacity)
      gl.uniform1f(gp.u('u_hoverIdx'), this.hoverItemIdx)
      gl.uniform1f(gp.u('u_hoverT'), this.hoverCurT)
      gl.uniform2f(gp.u('u_hoverCenter'), hCx, hCy)
      gl.uniform1f(gp.u('u_prevHoverIdx'), this.prevHoverItemIdx)
      gl.uniform1f(gp.u('u_prevHoverT'), this.prevHoverT)
      gl.uniform2f(gp.u('u_prevHoverCenter'), pCx, pCy)
      gl.uniform1f(gp.u('u_hoverScale'), t.hoverScale)
      gl.uniform1f(gp.u('u_detailModal'), this.flags.detailModal ? 1 : 0)
      gl.uniform1f(gp.u('u_colorblind'), this.flags.colorblind ? 1 : 0)
      gl.uniform1f(gp.u('u_showRead'), this.flags.showRead ? 1 : 0)
      gl.uniform1f(gp.u('u_showFav'), this.flags.showFav ? 1 : 0)
      gl.uniform1f(gp.u('u_showTags'), this.flags.showTags ? 1 : 0)
      gl.uniform1f(gp.u('u_showNew'), this.flags.showNew ? 1 : 0)
      gl.uniform1f(gp.u('u_floatOn'), this.flags.floatOn && !this.flags.ultra ? 1 : 0)
      gl.uniform1f(gp.u('u_time'), this.elapsedTime)
      gl.uniform1f(gp.u('u_wave'), this.waveWeight)
      gl.uniform1f(gp.u('u_hideFade'), this.hideFade)
      gl.uniform1f(gp.u('u_dpr'), this.dpr)
      gl.uniform1f(gp.u('u_ultra'), this.flags.ultra ? 1 : 0)
      gl.uniform2f(gp.u('u_sdfTexSize'), this.sdfData.width, this.sdfData.height)
      gl.uniform1f(gp.u('u_strokeW'), t.strokeW)
      gl.uniform1f(gp.u('u_strokeA'), t.strokeA)
      gl.uniform1f(gp.u('u_newStrokeW'), t.newStrokeW)
      gl.uniform1f(gp.u('u_newStrokeA'), t.newStrokeA)
      gl.uniform1f(gp.u('u_newLumBoost'), t.newLumBoost)
      gl.uniform2f(gp.u('u_shadowOff'), t.shadowX, t.shadowY)
      gl.uniform1f(gp.u('u_shadowBlur'), t.shadowBlur)
      gl.uniform1f(gp.u('u_shadowA'), t.shadowA)
      gl.uniform2f(gp.u('u_emojiShadowOff'), t.emojiShadowX, t.emojiShadowY)
      gl.uniform1f(gp.u('u_emojiShadowA'), t.emojiShadowA)
      gl.uniform1f(gp.u('u_sharpness'), Math.max(0.4, Math.min(2.5, t.fontSharpness || 1)))
      gl.uniform1f(gp.u('u_weightBias'), Math.max(-0.08, Math.min(0.08, t.fontWeightBias || 0)))
      gl.uniform1f(gp.u('u_debugMode'), this.debugMode)

      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.stateTex)
      gl.uniform1i(gp.u('u_stateTex'), 0)

      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, this.sdfTex)
      gl.uniform1i(gp.u('u_sdfAtlas'), 1)

      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(gl.TEXTURE_2D, this.iconTex)
      gl.uniform1i(gp.u('u_iconAtlas'), 2)

      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, this.gradTex)
      gl.uniform1i(gp.u('u_gradLut'), 3)

      gl.bindVertexArray(this.glyphVao)
      this.bindGlyphAttribs(gStart)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, gEnd - gStart)
      drawCalls++
    }

    // Pass 3: GPU 声呐锁定脉冲与四角准星框（仅锁定动画期间绘制，静止零开销）
    if (this.animatingPing && this.pingCenterY + this.pingQuadHalfH >= camMin && this.pingCenterY - this.pingQuadHalfH <= camMax) {
      const sp = this.pingProg
      gl.useProgram(sp.prog)
      gl.uniform2f(sp.u('u_view'), this.vw, this.ch)
      gl.uniform1f(sp.u('u_camTop'), this.camTop)
      gl.uniform2f(sp.u('u_pingCenter'), this.pingCenterX, this.pingCenterY)
      gl.uniform2f(sp.u('u_pingQuadHalf'), this.pingQuadHalfW, this.pingQuadHalfH)
      gl.uniform2f(sp.u('u_pingBoxHalf'), this.pingBoxHalfW, this.pingBoxHalfH)
      gl.uniform1f(sp.u('u_pingMode'), this.pingMode)
      gl.uniform1f(sp.u('u_pingT'), this.pingT)
      gl.uniform3f(sp.u('u_pingColor'), this.pingColor[0], this.pingColor[1], this.pingColor[2])
      gl.bindVertexArray(this.pingVao)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      drawCalls++
    }

    this.lastDrawCalls = drawCalls
    return gEnd - gStart
  }

  destroy() {
    this.destroyed = true
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    const gl = this.gl
    gl.deleteBuffer(this.quadBuf)
    gl.deleteBuffer(this.plateBuf)
    gl.deleteBuffer(this.glyphBuf)
    gl.deleteVertexArray(this.plateVao)
    gl.deleteVertexArray(this.glyphVao)
    gl.deleteVertexArray(this.pingVao)
    gl.deleteTexture(this.sdfTex)
    gl.deleteTexture(this.iconTex)
    gl.deleteTexture(this.gradTex)
    gl.deleteTexture(this.stateTex)
    gl.deleteProgram(this.plateProg.prog)
    gl.deleteProgram(this.glyphProg.prog)
    gl.deleteProgram(this.pingProg.prog)
  }
}
