import * as THREE from 'three'

// Faithful Three.js WebGL2 (GLSL3) port of the Efecto block-glyph ASCII shader pipeline.
// Each cell is divided into 2x4 ink zones and matched against 31 geometric block/dither
// characters so glyphs follow silhouette edges as well as brightness.
//
// Performance & stability:
// - Passes 1-3 (cover fit, zone average, character picking) are cached and only re-run
//   when image, dimensions, cellSize, or invert changes — guaranteeing zero glyph flicker.
// - Per-frame entrance/exit animation only updates reveal/exit uniforms and executes the
//   single final draw pass.

const ASPECT = 0.5 // Width of a character compared to its height
const MAX_DRAWN_HEIGHT = 256

// Every way to fill the four quarters of a cell, then 15 even grays made of small squares
const ORDER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
const COUNT = 31

export interface AsciiEffectOptions {
  cellSize?: number // Height of a character in CSS pixels
  fill?: number // How much of the underlying cell tone shows behind characters (0-1)
  invert?: boolean // Dark characters on white paper
  color?: boolean // Preserve image hue inside glyphs
  darkAreas?: boolean // Restrict ASCII effect to dark regions (Efecto "Dark areas" mask)
  darkThreshold?: number // Luminance center for dark-area transition (0-1)
  darkSoftness?: number // Feather width of dark-area transition (0-1)
  revealProgress?: number // Entrance reveal progress (0 -> 1)
  exitProgress?: number // Exit dissolve progress (0 -> 1)
}

function drawCharacter(
  context: CanvasRenderingContext2D,
  index: number,
  width: number,
  height: number,
) {
  const fillRect = (x: number, y: number, w: number, h: number) => {
    const left = Math.round(x * width)
    const top = Math.round(y * height)
    context.fillRect(
      left,
      top,
      Math.round((x + w) * width) - left,
      Math.round((y + h) * height) - top,
    )
  }
  if (index < 16) {
    for (let bit = 0; bit < 4; bit++) {
      if (index & (1 << bit)) {
        fillRect((bit % 2) / 2, Math.floor(bit / 2) / 2, 0.5, 0.5)
      }
    }
    return
  }
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 4; x++) {
      if (ORDER[(y % 4) * 4 + x] < index - 15) {
        fillRect(x / 4, y / 8, 1 / 4, 1 / 8)
      }
    }
  }
}

/** Draws every character once, and measures how much ink it puts in each of the 8 zones */
function drawCharacters(height: number) {
  const width = Math.max(2, Math.round(height * ASPECT))
  const canvas = document.createElement('canvas')
  canvas.width = 16 * width
  canvas.height = Math.ceil(COUNT / 16) * height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = '#000'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = context.strokeStyle = '#fff'

  const ink = new Float32Array(COUNT * 8)
  const profile = new Array<number>(8).fill(0)
  let fullness = 0

  for (let i = 0; i < COUNT; i++) {
    const left = (i % 16) * width
    const top = Math.floor(i / 16) * height
    context.save()
    context.translate(left, top)
    context.beginPath()
    context.rect(0, 0, width, height)
    context.clip()
    drawCharacter(context, i, width, height)
    context.restore()

    const { data } = context.getImageData(left, top, width, height)
    const areas = new Array<number>(8).fill(0)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const zone = Math.floor((y * 4) / height) * 2 + Math.floor((x * 2) / width)
        areas[zone]++
        ink[i * 8 + zone] += data[(y * width + x) * 4] / 255
      }
    }
    let total = 0
    for (let zone = 0; zone < 8; zone++) {
      ink[i * 8 + zone] /= Math.max(1, areas[zone])
      total += ink[i * 8 + zone]
      profile[zone] += ink[i * 8 + zone]
    }
    fullness = Math.max(fullness, total / 8)
  }

  const average = Math.max(1e-6, profile.reduce((sum, value) => sum + value, 0) / 8)
  const safeFullness = Math.max(1e-6, fullness)

  return {
    canvas,
    width,
    height,
    fullness: safeFullness,
    ink: ink.map((value) => value / safeFullness),
    profile: profile.map((value) => value / average),
  }
}

const vertexShader = /* glsl */ `
  out vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

// Cover-fit the source poster image into inputTarget in sRGB space (exact CSS object-fit: cover).
// Composites a colossal, slowly rotating Three-Hares circular seal strictly inside the sky mask.
// Keeps poster RGB untouched and writes the seal silhouette purely into alpha so the sky never gets
// stained with black rectangular boxes.
const coverShader = /* glsl */ `
  uniform sampler2D sourceMap;
  uniform sampler2D skyMaskMap;
  uniform sampler2D sealMap;
  uniform bool hasSeal;
  uniform float sealAngle;
  uniform vec2 uvScale;
  uniform vec2 uvOffset;
  uniform float viewAspect;
  uniform float portraitT;
  in vec2 vUv;
  out vec4 fragColor;

  void main() {
    vec2 imgUv = (vUv - 0.5) * uvScale + 0.5 + uvOffset;
    vec3 posterRgb = texture(sourceMap, clamp(imgUv, vec2(0.0), vec2(1.0))).rgb;

    // On portrait viewports, gracefully extend sky zenith above imgUv.y=1 and deep ocean below imgUv.y=0
    // so the iceberg sits at a balanced scale without hard clamping streaks.
    if (portraitT > 0.001) {
      float topExt = smoothstep(0.98, 1.85, imgUv.y);
      vec3 zenithDusk = vec3(0.56, 0.52, 0.60);
      posterRgb = mix(posterRgb, zenithDusk, topExt * 0.42 * portraitT);

      // Light touch only below the poster edge on portrait; the vertical Pixel Sort pass replaces
      // the flat lower ocean extension with real downward reflection streaks before gentle depth fade.
      float botExt = smoothstep(0.02, -0.58, imgUv.y);
      vec3 deepOcean = vec3(0.04, 0.07, 0.13);
      posterRgb = mix(posterRgb, deepOcean, botExt * 0.25 * portraitT);
    }
    float maskedSeal = 0.0;

    if (hasSeal) {
      // Desktop keeps exact original celestial halo (1.24x height at y=0.58).
      // Portrait scales it smoothly in viewport width (88% of phone width at y=0.66) so the full
      // rotating ring crowns the open dusk sky above the iceberg peak.
      float sealCenterY = mix(0.58, 0.66, portraitT);
      float sealDiameter = mix(1.24, 0.88 * viewAspect, portraitT);
      vec2 p = vUv - vec2(0.50, sealCenterY);
      p.x *= viewAspect;
      float c = cos(sealAngle);
      float s = sin(sealAngle);
      vec2 rp = mat2(c, -s, s, c) * p;
      vec2 sealUv = rp / max(0.001, sealDiameter) + 0.5;
      float inBounds = step(0.0, sealUv.x) * step(sealUv.x, 1.0)
                     * step(0.0, sealUv.y) * step(sealUv.y, 1.0);
      float sealA = inBounds * texture(sealMap, clamp(sealUv, 0.0, 1.0)).a;
      // Extended sky above imgUv.y=1 clamps to white sky; below waterline clamps to black ocean.
      float skyA = smoothstep(0.28, 0.72, texture(skyMaskMap, clamp(imgUv, 0.0, 1.0)).r);
      maskedSeal = sealA * skyA;
    }

    fragColor = vec4(posterRgb, maskedSeal);
  }
`

// ── Portrait-only Efecto Pixel Sort extension (90° downward, 400px max, 20%-90% brightness, 1px cols) ──
const SORT_TOP_V = 0.36
const SORT_MAX_LEN_PX = 400

const sortInitShader = /* glsl */ `
  uniform sampler2D sourceMap;
  uniform vec2 uvScale;
  uniform vec2 uvOffset;
  uniform int sortCols;
  uniform int sortRows;
  uniform float sortTopV;
  uniform float maxStretchFrac;
  uniform bool isLabelPass;
  out vec4 fragColor;

  float colHash(int x, int seed) {
    uint n = uint(x) * 374761393u + uint(seed) * 668265263u;
    n = (n ^ (n >> 13u)) * 1274126177u;
    return float((n ^ (n >> 16u)) & 0x00ffffffu) / 16777216.0;
  }

  vec2 packLabel(int rowIdx) {
    return vec2(float(rowIdx & 255) / 255.0, float((rowIdx >> 8) & 255) / 255.0);
  }

  void main() {
    int col = int(gl_FragCoord.x);
    int row = int(gl_FragCoord.y);
    float u = (float(col) + 0.5) / float(max(1, sortCols));
    float v = (float(row) + 0.5) / float(max(1, sortRows)) * sortTopV;
    vec2 imgUv = (vec2(u, v) - 0.5) * uvScale + 0.5 + uvOffset;

    // Below imgUv.y = 0, triangle-mirror the real lower water reflection & ice floes so every
    // column down to the bottom edge carries rich sortable detail (zero flat seam).
    float srcY = imgUv.y;
    bool inExtension = srcY < 0.0;
    if (inExtension) {
      float period = 0.26;
      srcY = period - abs(mod(-srcY, period * 2.0) - period);
    }
    vec3 rgb = texture(sourceMap, clamp(vec2(imgUv.x, srcY), vec2(0.0), vec2(1.0))).rgb;

    if (!isLabelPass) {
      fragColor = vec4(rgb, 1.0);
      return;
    }

    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    bool inRange = inExtension || (lum >= 0.20 && lum <= 0.90);

    // Random per-column stretch length (40%-100% of 400px max) and starting offset so streaks never align.
    float hLen = colHash(col, 17);
    float hOff = colHash(col, 913);
    float maxRows = max(12.0, float(sortRows) * maxStretchFrac);
    float stretchLen = max(6.0, mix(0.40, 1.00, hLen) * maxRows);
    float offset = hOff * stretchLen;
    int stretchId = int(floor((float(row) + offset) / stretchLen));
    int prevStretchId = int(floor((float(max(0, row - 1)) + offset) / stretchLen));
    bool isStretchBreak = (row > 0) && (stretchId != prevStretchId);
    bool isBarrier = !inRange || isStretchBreak || (row == 0);

    // (R,G) = 16-bit barrier row index, B = sortable in-range flag, A = non-barrier propagation flag.
    fragColor = vec4(packLabel(isBarrier ? row : 0), inRange ? 1.0 : 0.0, isBarrier ? 0.0 : 1.0);
  }
`

const sortLabelShader = /* glsl */ `
  uniform sampler2D labelMap;
  uniform int sortRows;
  uniform int stepSize;
  out vec4 fragColor;

  int unpackLabel(vec2 rg) {
    return int(floor(rg.r * 255.0 + 0.5)) + int(floor(rg.g * 255.0 + 0.5)) * 256;
  }

  vec2 packLabel(int rowIdx) {
    return vec2(float(rowIdx & 255) / 255.0, float((rowIdx >> 8) & 255) / 255.0);
  }

  void main() {
    int col = int(gl_FragCoord.x);
    int row = int(gl_FragCoord.y);
    vec4 my = texelFetch(labelMap, ivec2(col, row), 0);
    if (my.a < 0.5) {
      fragColor = my;
      return;
    }

    int bestLabel = unpackLabel(my.rg);
    for (int k = 1; k < 8; k++) {
      int probeRow = row - k * stepSize;
      if (probeRow < 0) break;
      vec4 p = texelFetch(labelMap, ivec2(col, probeRow), 0);
      if (p.a < 0.5) {
        if (probeRow > bestLabel) bestLabel = probeRow;
        break;
      }
      int pLabel = unpackLabel(p.rg);
      if (pLabel > bestLabel) bestLabel = pLabel;
    }

    fragColor = vec4(packLabel(bestLabel), my.b, my.a);
  }
`

const sortBitonicShader = /* glsl */ `
  uniform sampler2D colorMap;
  uniform sampler2D labelMap;
  uniform int sortRows;
  uniform int bitonicK;
  uniform int bitonicJ;
  out vec4 fragColor;

  int unpackLabel(vec2 rg) {
    return int(floor(rg.r * 255.0 + 0.5)) + int(floor(rg.g * 255.0 + 0.5)) * 256;
  }

  void main() {
    int col = int(gl_FragCoord.x);
    int row = int(gl_FragCoord.y);
    vec4 myColor = texelFetch(colorMap, ivec2(col, row), 0);
    vec4 myLabel = texelFetch(labelMap, ivec2(col, row), 0);

    int partner = row ^ bitonicJ;
    if (partner < 0 || partner >= sortRows || myLabel.b < 0.5) {
      fragColor = myColor;
      return;
    }

    vec4 pLabel = texelFetch(labelMap, ivec2(col, partner), 0);
    if (pLabel.b < 0.5 || unpackLabel(myLabel.rg) != unpackLabel(pLabel.rg)) {
      fragColor = myColor;
      return;
    }

    vec4 pColor = texelFetch(colorMap, ivec2(col, partner), 0);
    float myLum = dot(myColor.rgb, vec3(0.299, 0.587, 0.114));
    float pLum = dot(pColor.rgb, vec3(0.299, 0.587, 0.114));

    // Ascending order from bottom (row=0, dark abyss) upward (row=N-1, bright ice-floe waterline).
    bool wantMax = (row > partner) == ((row & bitonicK) == 0);
    bool keepMine = wantMax ? (myLum >= pLum) : (myLum <= pLum);
    fragColor = keepMine ? myColor : pColor;
  }
`

const mergeSortShader = /* glsl */ `
  uniform sampler2D coverMap;
  uniform sampler2D sortedColorMap;
  uniform sampler2D sortedLabelMap;
  uniform vec2 uvScale;
  uniform vec2 uvOffset;
  uniform float portraitT;
  uniform float sortTopV;
  in vec2 vUv;
  out vec4 fragColor;

  void main() {
    vec4 orig = texture(coverMap, vUv);
    if (portraitT <= 0.005 || vUv.y > sortTopV) {
      fragColor = orig;
      return;
    }

    float imgUvY = (vUv.y - 0.5) * uvScale.y + 0.5 + uvOffset.y;
    vec2 sortUv = vec2(vUv.x, clamp(vUv.y / sortTopV, 0.0, 1.0));
    vec3 sortedRgb = texture(sortedColorMap, sortUv).rgb;
    float inRange = texture(sortedLabelMap, sortUv).b;

    if (imgUvY >= 0.0) {
      // Inside real poster: out-of-range pixels keep full-resolution original untouched.
      if (inRange < 0.5) {
        fragColor = orig;
        return;
      }
      float topFeather = smoothstep(sortTopV, sortTopV - 0.032, vUv.y);
      fragColor = vec4(mix(orig.rgb, sortedRgb, topFeather * portraitT), orig.a);
      return;
    }

    // Extended lower ocean below imgUv.y=0: crisp sorted vertical streaks melting into deep arctic navy.
    float depthFade = smoothstep(0.0, 0.24, -imgUvY);
    vec3 abyss = vec3(0.035, 0.062, 0.115);
    vec3 extRgb = mix(sortedRgb, mix(sortedRgb * 0.42, abyss, 0.58), depthFade * 0.85);
    fragColor = vec4(mix(orig.rgb, extRgb, portraitT), orig.a);
  }
`

// Sample each 2x4 sub-zone of every character cell (RGB = sRGB color, A = sky-masked seal coverage).
const zoneShader = /* glsl */ `
  uniform sampler2D inputBuffer;
  uniform vec2 screenSize;
  uniform vec2 corner;
  uniform vec2 cellSize;
  out vec4 fragColor;

  void main() {
    vec2 zoneSize = cellSize / vec2(2.0, 4.0);
    vec2 zone = corner + (gl_FragCoord.xy - 0.5) * zoneSize;
    vec4 sum = vec4(0.0);
    for (int y = 0; y < 4; y++) {
      for (int x = 0; x < 4; x++) {
        vec2 at = (zone + (vec2(x, y) + 0.5) / 4.0 * zoneSize) / screenSize;
        sum += texture(inputBuffer, clamp(vec2(at.x, 1.0 - at.y), vec2(0.0), vec2(1.0)));
      }
    }
    fragColor = sum / 16.0;
  }
`

const pickShader = /* glsl */ `
  uniform sampler2D zones;
  uniform sampler2D ink;
  uniform int count;
  uniform bool invert;
  uniform bool isBraille;
  uniform float variety;
  uniform vec2 firstCell;
  uniform int calm;
  uniform float profile[8];
  out vec4 fragColor;

  float randomHash(uvec3 seed) {
    seed = seed * 1664525u + 1013904223u;
    seed.x += seed.y * seed.z;
    seed.y += seed.z * seed.x;
    seed.z += seed.x * seed.y;
    seed ^= seed >> 16u;
    seed.x += seed.y * seed.z;
    return float(seed.x >> 8u) / 16777216.0;
  }

  float bayer(vec2 a) {
    a = floor(a);
    return fract(a.x / 2.0 + a.y * a.y * 0.75);
  }

  void main() {
    ivec2 cell = ivec2(gl_FragCoord.xy) * ivec2(2, 4);
    float light[8];
    vec3 color = vec3(0.0);
    float weights = 0.0;
    float mean = 0.0;

    float maxSeal = 0.0;
    for (int i = 0; i < 8; i++) {
      vec4 z = texelFetch(zones, cell + ivec2(i % 2, i / 2), 0);
      maxSeal = max(maxSeal, z.a);
    }
    bool useSealShape = maxSeal > 0.06;

    for (int i = 0; i < 8; i++) {
      vec4 z = texelFetch(zones, cell + ivec2(i % 2, i / 2), 0);
      float value = useSealShape ? z.a : dot(z.rgb, vec3(0.299, 0.587, 0.114));
      if (!useSealShape && invert) value = 1.0 - value;
      light[i] = value;
      mean += value / 8.0;
      color += z.rgb * (value + 0.02);
      weights += value + 0.02;
    }
    color /= weights;

    int picked = 0;
    if (isBraille) {
      for (int i = 0; i < 8; i++) {
        vec2 dot_ = vec2(cell + ivec2(i % 2, i / 2));
        float limit = (bayer(dot_ * 0.25) * 0.25 + bayer(dot_ * 0.5)) * 0.25 + bayer(dot_) + 1.0 / 128.0;
        float value = mean + (light[i] - mean) * 1.5;
        if (value > limit * 0.94 + 0.05) picked |= 1 << i;
      }
    } else {
      vec4 top;
      vec4 bottom;
      for (int i = 0; i < 4; i++) {
        top[i] = clamp(mean + (light[i] - mean) * 1.8, 0.0, 1.2) * profile[i];
        bottom[i] = clamp(mean + (light[i + 4] - mean) * 1.8, 0.0, 1.2) * profile[i + 4];
      }
      float darkest = 1.0;
      float brightest = 0.0;
      for (int i = 0; i < 8; i++) {
        darkest = min(darkest, light[i]);
        brightest = max(brightest, light[i]);
      }
      bool isEven = calm > 0 && brightest - darkest < 0.12;
      float wanted = mean + (randomHash(uvec3(uvec2(gl_FragCoord.xy + firstCell), 0u)) - 0.5) * 0.16;
      float best = 1e9;
      int limitCount = isEven ? calm : count;
      for (int i = 0; i < limitCount; i++) {
        vec4 topDiff = texelFetch(ink, ivec2(0, i), 0) - top;
        vec4 bottomDiff = texelFetch(ink, ivec2(1, i), 0) - bottom;
        float tone = (dot(topDiff, vec4(1.0)) + dot(bottomDiff, vec4(1.0))) / 8.0;
        float inkiness = dot(texelFetch(ink, ivec2(0, i), 0) + texelFetch(ink, ivec2(1, i), 0), vec4(1.0)) / 8.0;
        float score = isEven
          ? abs(inkiness - wanted)
          : dot(topDiff, topDiff) + dot(bottomDiff, bottomDiff) + tone * tone * 24.0;
        if (!isEven) {
          score = (score + 0.02) * (1.0 + variety * randomHash(uvec3(uvec2(gl_FragCoord.xy + firstCell), uint(i))));
        }
        if (score < best) {
          best = score;
          picked = i;
        }
      }
    }

    fragColor = vec4(color, float(picked) / 255.0);
  }
`

const drawShader = /* glsl */ `
  uniform sampler2D inputBuffer;
  uniform sampler2D cells;
  uniform sampler2D zones;
  uniform sampler2D sheet;
  uniform vec2 screenSize;
  uniform vec2 corner;
  uniform vec2 cellSize;
  uniform vec2 drawnSize;
  uniform bool invert;
  uniform bool colorMode;
  uniform float fill;
  uniform float lift;
  uniform bool smoothInk;
  uniform bool darkAreas;
  uniform float darkThreshold;
  uniform float darkSoftness;
  uniform float revealProgress;
  uniform float exitProgress;
  uniform sampler2D skyMaskMap;
  uniform bool hasSkyMask;
  uniform vec2 uvScale;
  uniform vec2 uvOffset;
  uniform float portraitT;
  uniform float twilightTime;
  in vec2 vUv;
  out vec4 fragColor;

  vec3 toLinear(vec3 color) {
    color = clamp(color, 0.0, 1.0);
    return mix(color / 12.92, pow((color + 0.055) / 1.055, vec3(2.4)), step(0.04045, color));
  }

  vec3 toSrgb(vec3 color) {
    color = clamp(color, 0.0, 1.0);
    return mix(color * 12.92, 1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
  }

  float cellHash(ivec2 cell) {
    uvec2 p = uvec2(cell + ivec2(17, 53));
    uint h = p.x * 1664525u + p.y * 1013904223u;
    h ^= h >> 15u;
    h *= 2246822519u;
    h ^= h >> 13u;
    return float(h & 0x00ffffffu) / 16777216.0;
  }

  void main() {
    vec2 pixel = floor(vec2(vUv.x, 1.0 - vUv.y) * screenSize) - corner;
    ivec2 cell = ivec2(floor(pixel / cellSize));
    ivec2 maxCell = textureSize(cells, 0) - ivec2(1);
    cell = clamp(cell, ivec2(0), maxCell);

    vec4 picked = texelFetch(cells, cell, 0);
    int character = int(picked.a * 255.0 + 0.5);
    vec2 inCell = (pixel + 0.5 - vec2(cell) * cellSize) * drawnSize / cellSize;
    vec2 inSheet = vec2(character % 16, character / 16) * drawnSize
      + clamp(inCell, vec2(0.5), drawnSize - 0.5);
    float coverage = textureLod(sheet, inSheet / vec2(textureSize(sheet, 0)), 0.0).r;

    vec3 behind = texture(zones, (pixel + 0.5) / (cellSize * vec2(textureSize(cells, 0)))).rgb;
    vec3 color = smoothInk ? behind : picked.rgb;
    float light = dot(color, vec3(0.299, 0.587, 0.114));
    float brightest = max(max(color.r, color.g), color.b);

    vec3 paper;
    vec3 ink;
    if (invert) {
      ink = colorMode ? color * mix(0.75, 0.45, light) : vec3(0.06);
      paper = mix(
        vec3(1.0),
        colorMode ? mix(behind, vec3(1.0), 0.35) : vec3(dot(behind, vec3(0.299, 0.587, 0.114))),
        fill
      );
    } else {
      vec3 vivid = color / max(brightest, 0.004);
      float level = mix(brightest, mix(0.5, 1.0, sqrt(brightest)), lift);
      ink = colorMode ? vivid * level : vec3(mix(light, mix(0.6, 1.0, light), lift));
      paper = (colorMode ? behind : vec3(dot(behind, vec3(0.299, 0.587, 0.114)))) * fill;
    }

    vec3 asciiLinear = mix(toLinear(paper), toLinear(ink), coverage);

    // Measure true cell-average luminance and max sky-seal coverage so whole glyphs animate cleanly.
    float cellLum = 0.0;
    float cellSeal = 0.0;
    ivec2 zBase = cell * ivec2(2, 4);
    ivec2 zMax = textureSize(zones, 0) - ivec2(1);
    for (int i = 0; i < 8; i++) {
      vec4 z = texelFetch(zones, clamp(zBase + ivec2(i % 2, i / 2), ivec2(0), zMax), 0);
      cellLum += dot(z.rgb, vec3(0.299, 0.587, 0.114)) / 8.0;
      cellSeal = max(cellSeal, z.a);
    }

    float sealMask = smoothstep(0.06, 0.36, cellSeal);
    // Lift the seal's reveal order so it materializes in harmony with the iceberg shadows.
    float effectiveLum = mix(cellLum, 0.28, sealMask * 0.72);

    // Cell-aligned UV so directional wipes reveal/peel ENTIRE ASCII glyphs cleanly (zero half-cuts).
    vec2 cellCount = max(vec2(1.0), vec2(textureSize(cells, 0)));
    vec2 cellUv = (vec2(cell) + 0.5) / cellCount;

    // Entrance: razor-clean diagonal left-to-right sweep (echoing the REFORGED slant angle).
    float revealCoord = cellUv.x * 0.86 + (1.0 - cellUv.y) * 0.14;
    float revealFront = mix(-0.08, 1.10, clamp(revealProgress, 0.0, 1.0));
    float revealGate = smoothstep(revealFront, revealFront - 0.045, revealCoord);
    float revealEdgeDist = abs(revealCoord - revealFront);
    float revealCrest = smoothstep(0.055, 0.0, revealEdgeDist)
                      * step(0.002, revealProgress)
                      * (1.0 - step(0.998, revealProgress));

    // Exit: crisp upward bottom-to-top peel lifting off toward the masthead.
    float exitT = clamp(exitProgress, 0.0, 1.0);
    float exitFront = mix(-0.08, 1.10, exitT);
    float exitKeep = smoothstep(exitFront - 0.055, exitFront, cellUv.y);
    float exitCrest = smoothstep(0.045, 0.0, abs(cellUv.y - exitFront))
                    * step(0.002, exitT)
                    * (1.0 - step(0.998, exitT));

    float darkMask = 1.0;
    if (darkAreas) {
      float soft = max(0.001, darkSoftness);
      darkMask = smoothstep(darkThreshold + soft, darkThreshold - soft, cellLum);
    }

    vec3 originalLinear = toLinear(texture(inputBuffer, vUv).rgb);
    vec3 skyBase = originalLinear;
    float twilightSheen = 0.0;

    // 0. Flowing orange sunset twilight strictly inside the extracted sky mask (never touches iceberg or water).
    if (hasSkyMask) {
      vec2 imgUv = (vUv - 0.5) * uvScale + 0.5 + uvOffset;
      float rawSky = texture(skyMaskMap, clamp(imgUv, vec2(0.0), vec2(1.0))).r;
      float skyFactor = smoothstep(0.08, 0.84, rawSky);
      if (skyFactor > 0.001) {
        // On portrait viewports, drive wave coordinates in viewport UV so twilight sweeps across the full extended sky.
        vec2 flowUv = mix(imgUv, vUv, portraitT);
        float t = twilightTime;
        // Faster counter-drifting warped currents so the orange dusk visibly flows across the sky
        float warp = sin(flowUv.y * 4.2 + t * 0.48) * 0.85 + cos(flowUv.x * 1.9 - t * 0.32) * 0.45;
        float waveA = sin(flowUv.x * 3.1 - t * 0.62 + warp);
        float waveB = cos(flowUv.x * 2.2 + flowUv.y * 2.6 + t * 0.46 - warp * 0.4);
        float bandSweep = 0.5 + 0.5 * sin(flowUv.x * 2.6 - flowUv.y * 1.5 - t * 0.78 + waveB * 0.75);

        float horizonMask = smoothstep(1.04, mix(0.36, 0.46, portraitT), flowUv.y);
        float zenithMask = smoothstep(0.45, 0.96, flowUv.y);
        float warmWave = pow(0.5 + 0.5 * waveA, 1.55);
        float ribbonSweep = pow(smoothstep(0.18, 0.96, bandSweep), 1.35);
        float troughCool = zenithMask * pow(0.5 + 0.5 * waveB, 1.4);
        twilightSheen = clamp(ribbonSweep * 0.75 + warmWave * 0.35, 0.0, 1.0) * skyFactor;

        vec3 emberOrange = toLinear(vec3(1.0, 0.44, 0.14));
        vec3 apricotGlow = toLinear(vec3(1.0, 0.64, 0.28));
        vec3 duskPlum = toLinear(vec3(0.52, 0.36, 0.58));

        // Gentle plum-shadow breathing in troughs makes the moving orange crests stand out clearly
        vec3 troughShift = skyBase * mix(vec3(1.0), vec3(0.86, 0.80, 0.96), troughCool * 0.55);
        skyBase = mix(skyBase, troughShift, skyFactor);

        // Luminous orange twilight ribbons sweeping visibly across the sky & behind the iceberg peak
        vec3 warmLift = emberOrange * warmWave * horizonMask * 0.34
                      + apricotGlow * ribbonSweep * (0.45 + 0.55 * horizonMask) * 0.30
                      + duskPlum * troughCool * 0.06;
        skyBase += warmLift * skyFactor * (1.0 - skyBase * 0.30);
      }
    }

    float crestPulse = max(revealCrest * 0.55, exitCrest * 0.42);

    // 1. Dark-area Efecto ASCII on mountains, crevices, and deep water (crisp fill=0 obsidian blocks).
    float darkFinal = darkMask * revealGate * exitKeep;
    vec3 asciiGlinted = asciiLinear * (1.0 + crestPulse * coverage);
    vec3 result = mix(skyBase, asciiGlinted, darkFinal);

    // 2. Giant sky-masked Three-Hares ASCII seal: refined embossed twilight-slate ink warmed subtly
    // as the orange dusk ribbons drift behind it (zero black rectangular holes).
    float sealAlpha = sealMask * (1.0 - darkMask * 0.85) * coverage * revealGate * exitKeep;
    vec3 sealInkLinear = toLinear(mix(vec3(0.22, 0.19, 0.27), vec3(0.46, 0.24, 0.16), twilightSheen * 0.72));
    result = mix(result, sealInkLinear * (1.0 + crestPulse * 0.45), sealAlpha * 0.56);

    fragColor = vec4(toSrgb(result), 1.0);
  }
`

function createMaterial(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
}

function createTarget(filter: THREE.MagnificationTextureFilter) {
  return new THREE.WebGLRenderTarget(1, 1, {
    minFilter: filter,
    magFilter: filter,
    depthBuffer: false,
    stencilBuffer: false,
    type: THREE.UnsignedByteType,
  })
}

const SOFTWARE_RENDERER_RE = /SwiftShader|llvmpipe|softpipe|Software|Microsoft Basic Render/i

function detectSoftwareGl(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext()
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const raw = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '')
    return SOFTWARE_RENDERER_RE.test(raw)
  } catch {
    return false
  }
}

export class AsciiBackdropRenderer {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quad: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private inputTarget = createTarget(THREE.LinearFilter)
  private coverRawTarget = createTarget(THREE.LinearFilter)
  private sortColorA = createTarget(THREE.NearestFilter)
  private sortColorB = createTarget(THREE.NearestFilter)
  private sortLabelA = createTarget(THREE.NearestFilter)
  private sortLabelB = createTarget(THREE.NearestFilter)
  private sortedColorTarget: THREE.WebGLRenderTarget = this.sortColorA
  private sortedLabelTarget: THREE.WebGLRenderTarget = this.sortLabelA
  private zonesTarget = createTarget(THREE.LinearFilter)
  private cellsTarget = createTarget(THREE.NearestFilter)
  private sortActive = false
  private sourceTex: THREE.Texture | null = null
  private skyMaskTex: THREE.Texture | null = null
  private sealTex: THREE.Texture | null = null
  private sheet: THREE.CanvasTexture | null = null
  private ink: THREE.DataTexture | null = null
  private drawnHeight = 0
  private width = 1
  private height = 1
  private imageAspect = 16 / 9
  private cacheDirty = true
  private contextLost = false
  private disposed = false
  private twilightOrigin = typeof performance !== 'undefined' ? performance.now() : 0

  private onContextLost = (event: Event) => {
    event.preventDefault()
    this.contextLost = true
  }

  private onContextRestored = () => {
    this.contextLost = false
    this.drawnHeight = 0
    this.cacheDirty = true
    this.render()
  }

  private shared: Record<string, THREE.IUniform> = {
    inputBuffer: { value: this.inputTarget.texture },
    screenSize: { value: new THREE.Vector2(1, 1) },
    corner: { value: new THREE.Vector2(0, 0) },
    cellSize: { value: new THREE.Vector2(1, 1) },
    invert: { value: false },
  }

  private coverMaterial = createMaterial(coverShader, {
    sourceMap: { value: null },
    skyMaskMap: { value: null },
    sealMap: { value: null },
    hasSeal: { value: false },
    sealAngle: { value: 0 },
    uvScale: { value: new THREE.Vector2(1, 1) },
    uvOffset: { value: new THREE.Vector2(0, 0) },
    viewAspect: { value: 16 / 9 },
    portraitT: { value: 0 },
  })

  private sortInitMaterial = createMaterial(sortInitShader, {
    sourceMap: { value: null },
    uvScale: { value: new THREE.Vector2(1, 1) },
    uvOffset: { value: new THREE.Vector2(0, 0) },
    sortCols: { value: 1 },
    sortRows: { value: 64 },
    sortTopV: { value: SORT_TOP_V },
    maxStretchFrac: { value: 1 },
    isLabelPass: { value: false },
  })

  private sortLabelMaterial = createMaterial(sortLabelShader, {
    labelMap: { value: null },
    sortRows: { value: 64 },
    stepSize: { value: 1 },
  })

  private sortBitonicMaterial = createMaterial(sortBitonicShader, {
    colorMap: { value: null },
    labelMap: { value: null },
    sortRows: { value: 64 },
    bitonicK: { value: 2 },
    bitonicJ: { value: 1 },
  })

  private mergeSortMaterial = createMaterial(mergeSortShader, {
    coverMap: { value: this.coverRawTarget.texture },
    sortedColorMap: { value: this.sortColorA.texture },
    sortedLabelMap: { value: this.sortLabelA.texture },
    uvScale: { value: new THREE.Vector2(1, 1) },
    uvOffset: { value: new THREE.Vector2(0, 0) },
    portraitT: { value: 0 },
    sortTopV: { value: SORT_TOP_V },
  })

  private zoneMaterial = createMaterial(zoneShader, this.shared)

  private pickMaterial = createMaterial(pickShader, {
    ...this.shared,
    zones: { value: this.zonesTarget.texture },
    ink: { value: null },
    count: { value: COUNT },
    isBraille: { value: false },
    variety: { value: 0 },
    firstCell: { value: new THREE.Vector2(0, 0) },
    calm: { value: 0 },
    profile: { value: new Array<number>(8).fill(1) },
  })

  private drawMaterial = createMaterial(drawShader, {
    ...this.shared,
    cells: { value: this.cellsTarget.texture },
    zones: { value: this.zonesTarget.texture },
    sheet: { value: null },
    drawnSize: { value: new THREE.Vector2(1, 1) },
    colorMode: { value: true },
    fill: { value: 0 },
    lift: { value: 1 },
    smoothInk: { value: false },
    darkAreas: { value: true },
    darkThreshold: { value: 0.46 },
    darkSoftness: { value: 0.14 },
    revealProgress: { value: 1 },
    exitProgress: { value: 0 },
    skyMaskMap: { value: null },
    hasSkyMask: { value: false },
    uvScale: { value: new THREE.Vector2(1, 1) },
    uvOffset: { value: new THREE.Vector2(0, 0) },
    portraitT: { value: 0 },
    twilightTime: { value: 0 },
  })

  private options: Required<AsciiEffectOptions>
  readonly isSoftwareGl: boolean

  constructor(container: HTMLElement, options: AsciiEffectOptions = {}) {
    this.options = {
      cellSize: options.cellSize ?? 19,
      fill: options.fill ?? 0,
      invert: options.invert ?? false,
      color: options.color ?? true,
      darkAreas: options.darkAreas ?? true,
      darkThreshold: options.darkThreshold ?? 0.46,
      darkSoftness: options.darkSoftness ?? 0.14,
      revealProgress: options.revealProgress ?? 1,
      exitProgress: options.exitProgress ?? 0,
    }

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    })
    this.isSoftwareGl = detectSoftwareGl(this.renderer)
    this.renderer.toneMapping = THREE.NoToneMapping
    this.renderer.setClearColor(0x000000, 1)
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.renderer.domElement.setAttribute('aria-hidden', 'true')
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored)
    container.appendChild(this.renderer.domElement)

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    )
    this.quad = new THREE.Mesh(geometry, this.drawMaterial)
    this.quad.frustumCulled = false
    this.scene.add(this.quad)
  }

  getPixelRatio(): number {
    return this.renderer.getPixelRatio()
  }

  setImage(image: HTMLImageElement) {
    if (this.disposed) return
    this.sourceTex?.dispose()
    const tex = new THREE.Texture(image)
    tex.colorSpace = THREE.NoColorSpace // Keep exact sRGB bytes for faithful cover/ASCII color matching
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.flipY = true
    tex.needsUpdate = true
    this.sourceTex = tex
    this.imageAspect = image.naturalWidth / Math.max(1, image.naturalHeight)
    this.coverMaterial.uniforms.sourceMap.value = tex
    this.cacheDirty = true
  }

  setSkyMaskImage(image: HTMLImageElement) {
    if (this.disposed) return
    this.skyMaskTex?.dispose()
    const tex = new THREE.Texture(image)
    tex.colorSpace = THREE.NoColorSpace
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.flipY = true
    tex.needsUpdate = true
    this.skyMaskTex = tex
    this.coverMaterial.uniforms.skyMaskMap.value = tex
    this.coverMaterial.uniforms.hasSeal.value = Boolean(this.skyMaskTex && this.sealTex)
    this.drawMaterial.uniforms.skyMaskMap.value = tex
    this.drawMaterial.uniforms.hasSkyMask.value = true
    this.cacheDirty = true
  }

  setSealImage(image: HTMLImageElement) {
    if (this.disposed) return
    this.sealTex?.dispose()
    // Rasterize SVG into a square canvas for rock-solid WebGL upload across all browsers.
    const size = 1024
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.clearRect(0, 0, size, size)
      ctx.drawImage(image, 0, 0, size, size)
    }
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.NoColorSpace
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.flipY = true
    tex.needsUpdate = true
    this.sealTex = tex
    this.coverMaterial.uniforms.sealMap.value = tex
    this.coverMaterial.uniforms.hasSeal.value = Boolean(this.skyMaskTex && this.sealTex)
    this.cacheDirty = true
  }

  setSize(cssWidth: number, cssHeight: number) {
    if (this.disposed) return
    const nextW = Math.max(1, Math.round(cssWidth))
    const nextH = Math.max(1, Math.round(cssHeight))
    if (nextW === this.width && nextH === this.height) return
    this.width = nextW
    this.height = nextH
    this.renderer.setSize(this.width, this.height, false)
    this.cacheDirty = true
  }

  updateOptions(options: Partial<AsciiEffectOptions>) {
    if (
      (options.cellSize !== undefined && options.cellSize !== this.options.cellSize)
      || (options.invert !== undefined && options.invert !== this.options.invert)
    ) {
      this.cacheDirty = true
    }
    Object.assign(this.options, options)
  }

  /** Fast path for entrance/exit animations: updates draw uniforms (and optionally rotates seal). */
  setProgress(revealProgress: number, exitProgress = 0, sealAngle?: number): boolean {
    if (this.disposed || this.contextLost || !this.sourceTex) return false
    this.options.revealProgress = revealProgress
    this.options.exitProgress = exitProgress
    let angleChanged = false
    if (sealAngle !== undefined && Math.abs(sealAngle - (this.coverMaterial.uniforms.sealAngle.value as number)) > 0.0002) {
      this.coverMaterial.uniforms.sealAngle.value = sealAngle
      angleChanged = true
    }
    if (this.cacheDirty) {
      return this.render()
    }
    if (angleChanged && this.coverMaterial.uniforms.hasSeal.value) {
      if (this.sortActive) {
        this.drawPass(this.coverMaterial, this.coverRawTarget)
        this.drawPass(this.mergeSortMaterial, this.inputTarget)
      } else {
        this.drawPass(this.coverMaterial, this.inputTarget)
      }
      this.drawPass(this.zoneMaterial, this.zonesTarget)
      this.drawPass(this.pickMaterial, this.cellsTarget)
    }
    this.drawMaterial.uniforms.revealProgress.value = revealProgress
    this.drawMaterial.uniforms.exitProgress.value = exitProgress
    this.drawMaterial.uniforms.twilightTime.value = (performance.now() - this.twilightOrigin) * 0.001
    this.drawPass(this.drawMaterial, null)
    return true
  }

  private updateCharacters(drawnHeight: number) {
    if (this.drawnHeight === drawnHeight) return
    this.drawnHeight = drawnHeight
    this.sheet?.dispose()
    this.ink?.dispose()

    const { canvas, width, height, ink, profile, fullness } = drawCharacters(drawnHeight)
    this.sheet = new THREE.CanvasTexture(canvas)
    this.sheet.flipY = false
    this.sheet.generateMipmaps = false
    // NearestFilter locks glyph edges sharply to physical pixels at 1:1 scale (zero shimmer/blur)
    this.sheet.minFilter = THREE.NearestFilter
    this.sheet.magFilter = THREE.NearestFilter
    this.sheet.needsUpdate = true

    this.ink = new THREE.DataTexture(ink, 2, COUNT, THREE.RGBAFormat, THREE.FloatType)
    this.ink.minFilter = THREE.NearestFilter
    this.ink.magFilter = THREE.NearestFilter
    this.ink.generateMipmaps = false
    this.ink.needsUpdate = true

    this.pickMaterial.uniforms.ink.value = this.ink
    this.pickMaterial.uniforms.profile.value = profile
    this.drawMaterial.uniforms.sheet.value = this.sheet
    this.drawMaterial.uniforms.drawnSize.value.set(width, height)
    this.drawMaterial.uniforms.lift.value = Math.min(1, 1.4 - fullness)
  }

  private drawPass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = material
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  /**
   * Cached portrait-only Pixel Sort pass (90° downward, 400px max staggered stretches,
   * 20%-90% brightness range, 1px columns, 8x jump-flood labeling + bitonic network).
   */
  private runPixelSort(bufW: number, bufH: number, dpr: number, uvScaleX: number, uvScaleY: number, uvOffsetY: number) {
    const sortCols = Math.max(1, bufW)
    const sortRows = this.isSoftwareGl ? 64 : 128
    const stripPxH = Math.max(1, bufH * SORT_TOP_V)
    const maxStretchFrac = Math.min(1, (SORT_MAX_LEN_PX * dpr) / stripPxH)

    this.sortColorA.setSize(sortCols, sortRows)
    this.sortColorB.setSize(sortCols, sortRows)
    this.sortLabelA.setSize(sortCols, sortRows)
    this.sortLabelB.setSize(sortCols, sortRows)

    this.sortInitMaterial.uniforms.sourceMap.value = this.sourceTex
    this.sortInitMaterial.uniforms.uvScale.value.set(uvScaleX, uvScaleY)
    this.sortInitMaterial.uniforms.uvOffset.value.set(0, uvOffsetY)
    this.sortInitMaterial.uniforms.sortCols.value = sortCols
    this.sortInitMaterial.uniforms.sortRows.value = sortRows
    this.sortInitMaterial.uniforms.maxStretchFrac.value = maxStretchFrac

    this.sortInitMaterial.uniforms.isLabelPass.value = false
    this.drawPass(this.sortInitMaterial, this.sortColorA)

    this.sortInitMaterial.uniforms.isLabelPass.value = true
    this.drawPass(this.sortInitMaterial, this.sortLabelA)

    // 8x jump-flood label propagation (1, 8, 64 covers up to 512 rows exactly in 3 passes).
    this.sortLabelMaterial.uniforms.sortRows.value = sortRows
    let srcLabel = this.sortLabelA
    let dstLabel = this.sortLabelB
    for (let stepSize = 1; stepSize < sortRows; stepSize *= 8) {
      this.sortLabelMaterial.uniforms.labelMap.value = srcLabel.texture
      this.sortLabelMaterial.uniforms.stepSize.value = stepSize
      this.drawPass(this.sortLabelMaterial, dstLabel)
      const tmp = srcLabel
      srcLabel = dstLabel
      dstLabel = tmp
    }
    this.sortedLabelTarget = srcLabel

    // Bitonic compare-and-swap network along vertical columns, pinned by matching run labels.
    this.sortBitonicMaterial.uniforms.labelMap.value = this.sortedLabelTarget.texture
    this.sortBitonicMaterial.uniforms.sortRows.value = sortRows
    let srcColor = this.sortColorA
    let dstColor = this.sortColorB
    for (let k = 2; k <= sortRows; k <<= 1) {
      for (let j = k >> 1; j > 0; j >>= 1) {
        this.sortBitonicMaterial.uniforms.colorMap.value = srcColor.texture
        this.sortBitonicMaterial.uniforms.bitonicK.value = k
        this.sortBitonicMaterial.uniforms.bitonicJ.value = j
        this.drawPass(this.sortBitonicMaterial, dstColor)
        const tmp = srcColor
        srcColor = dstColor
        dstColor = tmp
      }
    }
    this.sortedColorTarget = srcColor

    this.mergeSortMaterial.uniforms.sortedColorMap.value = this.sortedColorTarget.texture
    this.mergeSortMaterial.uniforms.sortedLabelMap.value = this.sortedLabelTarget.texture
    this.mergeSortMaterial.uniforms.uvScale.value.set(uvScaleX, uvScaleY)
    this.mergeSortMaterial.uniforms.uvOffset.value.set(0, uvOffsetY)
  }

  render(): boolean {
    if (this.disposed || this.contextLost || !this.sourceTex) return false

    const dpr = this.renderer.getPixelRatio()
    const bufW = Math.max(1, Math.round(this.width * dpr))
    const bufH = Math.max(1, Math.round(this.height * dpr))

    if (this.cacheDirty) {
      const viewAspect = bufW / bufH
      const portraitT = Math.max(0, Math.min(1, (1.0 - viewAspect) / 0.54))
      let uvScaleX = 1
      let uvScaleY = 1
      let uvOffsetY = 0
      if (viewAspect > this.imageAspect) {
        uvScaleY = this.imageAspect / viewAspect
      } else {
        const rawCoverX = viewAspect / this.imageAspect
        // On portrait phones, widen visible width smoothly so the whole iceberg fits with sky & water breathing room.
        const portraitTargetX = Math.max(rawCoverX, 0.68)
        uvScaleX = rawCoverX + (portraitTargetX - rawCoverX) * portraitT
        uvScaleY = uvScaleX * (this.imageAspect / viewAspect)
        // Lower the poster slightly on portrait (positive imgUv offset moves poster content downward on screen)
        // so the upper sky dome holds the giant rotating seal comfortably above the iceberg crest.
        uvOffsetY = 0.22 * portraitT
      }
      this.coverMaterial.uniforms.uvScale.value.set(uvScaleX, uvScaleY)
      this.coverMaterial.uniforms.uvOffset.value.set(0, uvOffsetY)
      this.coverMaterial.uniforms.viewAspect.value = viewAspect
      this.coverMaterial.uniforms.portraitT.value = portraitT
      this.drawMaterial.uniforms.uvScale.value.set(uvScaleX, uvScaleY)
      this.drawMaterial.uniforms.uvOffset.value.set(0, uvOffsetY)
      this.drawMaterial.uniforms.portraitT.value = portraitT

      const cellH = Math.max(5, Math.round(this.options.cellSize * dpr))
      const cellW = Math.max(2, Math.round(cellH * ASPECT))
      this.updateCharacters(Math.min(cellH, MAX_DRAWN_HEIGHT))

      const columns = Math.max(1, Math.ceil(bufW / cellW))
      const rows = Math.max(1, Math.ceil(bufH / cellH))

      this.inputTarget.setSize(bufW, bufH)
      this.zonesTarget.setSize(columns * 2, rows * 4)
      this.cellsTarget.setSize(columns, rows)

      this.shared.screenSize.value.set(bufW, bufH)
      this.shared.cellSize.value.set(cellW, cellH)
      this.shared.invert.value = this.options.invert

      this.sortActive = portraitT > 0.01
      if (this.sortActive) {
        this.coverRawTarget.setSize(bufW, bufH)
        this.mergeSortMaterial.uniforms.portraitT.value = portraitT
        this.runPixelSort(bufW, bufH, dpr, uvScaleX, uvScaleY, uvOffsetY)
        this.drawPass(this.coverMaterial, this.coverRawTarget)
        this.drawPass(this.mergeSortMaterial, this.inputTarget)
      } else {
        this.drawPass(this.coverMaterial, this.inputTarget)
      }
      this.drawPass(this.zoneMaterial, this.zonesTarget)
      this.drawPass(this.pickMaterial, this.cellsTarget)
      this.cacheDirty = false
    }

    this.drawMaterial.uniforms.fill.value = this.options.fill
    this.drawMaterial.uniforms.colorMode.value = this.options.color
    this.drawMaterial.uniforms.darkAreas.value = this.options.darkAreas
    this.drawMaterial.uniforms.darkThreshold.value = this.options.darkThreshold
    this.drawMaterial.uniforms.darkSoftness.value = this.options.darkSoftness
    this.drawMaterial.uniforms.revealProgress.value = this.options.revealProgress
    this.drawMaterial.uniforms.exitProgress.value = this.options.exitProgress
    this.drawMaterial.uniforms.twilightTime.value = (performance.now() - this.twilightOrigin) * 0.001

    this.drawPass(this.drawMaterial, null)
    return true
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.sourceTex?.dispose()
    this.skyMaskTex?.dispose()
    this.sealTex?.dispose()
    this.sheet?.dispose()
    this.ink?.dispose()
    this.inputTarget.dispose()
    this.coverRawTarget.dispose()
    this.sortColorA.dispose()
    this.sortColorB.dispose()
    this.sortLabelA.dispose()
    this.sortLabelB.dispose()
    this.zonesTarget.dispose()
    this.cellsTarget.dispose()
    this.coverMaterial.dispose()
    this.sortInitMaterial.dispose()
    this.sortLabelMaterial.dispose()
    this.sortBitonicMaterial.dispose()
    this.mergeSortMaterial.dispose()
    this.zoneMaterial.dispose()
    this.pickMaterial.dispose()
    this.drawMaterial.dispose()
    this.quad.geometry.dispose()
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
