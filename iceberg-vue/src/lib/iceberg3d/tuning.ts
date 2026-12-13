import { PALETTE, POST } from './theme'

export type BergParamGroup =
  | 'morphology'
  | 'surface'
  | 'light'
  | 'atmosphere'
  | 'camera'
  | 'kinetics'

export interface BergTuningParams {
  // 1. 冰山形态 (Morphology - 10)
  bergWidthScale: number
  bergHeightScale: number
  seamGap: number
  bergTiltX: number
  bergTiltZ: number
  peakHeight: number
  topRadius: number
  keelMaxRadius: number
  spireLean: number
  cleavageDepth: number

  // 2. 冰岩材质 (Surface - 11)
  frostColor: string
  bodyColor: string
  slateColor: string
  rimColor: string
  roughness: number
  metalness: number
  normalStrength: number
  frostLineOffset: number
  fresnelPower: number
  subsurfaceStrength: number
  clearcoatGloss: number

  // 3. 极地光影 (Light - 8)
  exposure: number
  keyIntensity: number
  keyAzimuth: number
  keyElevation: number
  rimIntensity: number
  hemiIntensity: number
  underFillIntensity: number
  envIntensity: number

  // 4. 水雾与天幕 (Atmosphere - 11)
  waterColor: string
  waterDeepColor: string
  absorbRate: number
  waterOpacity: number
  waveSpeed: number
  causticsIntensity: number
  fogDensity: number
  particleOpacity: number
  backdropEmber: number
  backdropFlowSpeed: number
  backdropAura: number

  // 5. 摄影与镜质 (Camera - 7)
  fovOffset: number
  parallaxAmount: number
  bankAmount: number
  orbitDamping: number
  autoDriftSpeed: number
  stageDistance: number
  grainOpacity: number

  // 6. 碎裂动力学 (Kinetics - 6)
  shatterRadius: number
  shatterStiffness: number
  assembleStiffness: number
  floatAmplitude: number
  floatSpeed: number
  hoverLift: number
}

export type BergParamKey = keyof BergTuningParams

export interface BergNumberParamSpec {
  key: BergParamKey
  group: BergParamGroup
  type: 'number'
  labelKey: string
  min: number
  max: number
  step: number
  decimals: number
  unit?: string
}

export interface BergColorParamSpec {
  key: BergParamKey
  group: BergParamGroup
  type: 'color'
  labelKey: string
}

export type BergParamSpec = BergNumberParamSpec | BergColorParamSpec

export const DEFAULT_BERG_PARAMS: BergTuningParams = {
  // Morphology (10)
  bergWidthScale: 1.0,
  bergHeightScale: 1.0,
  seamGap: 1.0,
  bergTiltX: 0.0,
  bergTiltZ: 0.0,
  peakHeight: 158,
  topRadius: 88,
  keelMaxRadius: 122,
  spireLean: 13.4,
  cleavageDepth: 1.0,

  // Surface (11) — 默认即「寒冰透晶」质感：温和次表面散射 + 晶面清漆高光
  frostColor: '#F0F6FC',
  bodyColor: '#81A3C2',
  slateColor: '#1E3348',
  rimColor: '#D4ECFF',
  roughness: 0.34,
  metalness: 0.1,
  normalStrength: 0.34,
  frostLineOffset: 0.0,
  fresnelPower: 2.7,
  subsurfaceStrength: 0.84,
  clearcoatGloss: 0.88,

  // Light (8)
  exposure: 1.05,
  keyIntensity: 2.74,
  keyAzimuth: 38,
  keyElevation: 42,
  rimIntensity: 1.38,
  hemiIntensity: 0.84,
  underFillIntensity: 0.9,
  envIntensity: 0.56,

  // Atmosphere (11)
  waterColor: PALETTE.water,
  waterDeepColor: PALETTE.waterDeep,
  absorbRate: 0.0044,
  waterOpacity: 0.44,
  waveSpeed: 1.0,
  causticsIntensity: 0.68,
  fogDensity: 0.85,
  particleOpacity: 1.0,
  backdropEmber: 1.0,
  backdropFlowSpeed: 1.0,
  backdropAura: 1.0,

  // Camera (7)
  fovOffset: 0.0,
  parallaxAmount: 1.0,
  bankAmount: 1.0,
  orbitDamping: 0.055,
  autoDriftSpeed: 0.0,
  stageDistance: 140,
  grainOpacity: 0.036,

  // Kinetics (6)
  shatterRadius: 1.0,
  shatterStiffness: 152,
  assembleStiffness: 96,
  floatAmplitude: 1.0,
  floatSpeed: 1.0,
  hoverLift: 4.5,
}

export const BERG_PARAM_GROUPS: ReadonlyArray<{ id: BergParamGroup; labelKey: string }> = [
  { id: 'morphology', labelKey: 'berg3dGroupMorphology' },
  { id: 'surface', labelKey: 'berg3dGroupSurface' },
  { id: 'light', labelKey: 'berg3dGroupLight' },
  { id: 'atmosphere', labelKey: 'berg3dGroupAtmosphere' },
  { id: 'camera', labelKey: 'berg3dGroupCamera' },
  { id: 'kinetics', labelKey: 'berg3dGroupKinetics' },
]

export const BERG_PARAM_SPECS: ReadonlyArray<BergParamSpec> = [
  // Morphology (10)
  { key: 'bergWidthScale', group: 'morphology', type: 'number', labelKey: 'berg3dParamBergWidthScale', min: 0.65, max: 1.45, step: 0.02, decimals: 2, unit: '×' },
  { key: 'bergHeightScale', group: 'morphology', type: 'number', labelKey: 'berg3dParamBergHeightScale', min: 0.65, max: 1.45, step: 0.02, decimals: 2, unit: '×' },
  { key: 'seamGap', group: 'morphology', type: 'number', labelKey: 'berg3dParamSeamGap', min: 0.72, max: 1.04, step: 0.01, decimals: 2, unit: '×' },
  { key: 'bergTiltX', group: 'morphology', type: 'number', labelKey: 'berg3dParamBergTiltX', min: -16, max: 16, step: 0.5, decimals: 1, unit: '°' },
  { key: 'bergTiltZ', group: 'morphology', type: 'number', labelKey: 'berg3dParamBergTiltZ', min: -16, max: 16, step: 0.5, decimals: 1, unit: '°' },
  { key: 'peakHeight', group: 'morphology', type: 'number', labelKey: 'berg3dParamPeakHeight', min: 108, max: 224, step: 2, decimals: 0 },
  { key: 'topRadius', group: 'morphology', type: 'number', labelKey: 'berg3dParamTopRadius', min: 64, max: 118, step: 1, decimals: 0 },
  { key: 'keelMaxRadius', group: 'morphology', type: 'number', labelKey: 'berg3dParamKeelMaxRadius', min: 88, max: 162, step: 1, decimals: 0 },
  { key: 'spireLean', group: 'morphology', type: 'number', labelKey: 'berg3dParamSpireLean', min: 0, max: 25, step: 0.5, decimals: 1, unit: '°' },
  { key: 'cleavageDepth', group: 'morphology', type: 'number', labelKey: 'berg3dParamCleavageDepth', min: 0.35, max: 1.75, step: 0.05, decimals: 2, unit: '×' },

  // Surface (11)
  { key: 'frostColor', group: 'surface', type: 'color', labelKey: 'berg3dParamFrostColor' },
  { key: 'bodyColor', group: 'surface', type: 'color', labelKey: 'berg3dParamBodyColor' },
  { key: 'slateColor', group: 'surface', type: 'color', labelKey: 'berg3dParamSlateColor' },
  { key: 'rimColor', group: 'surface', type: 'color', labelKey: 'berg3dParamRimColor' },
  { key: 'roughness', group: 'surface', type: 'number', labelKey: 'berg3dParamRoughness', min: 0.1, max: 1.0, step: 0.01, decimals: 2 },
  { key: 'metalness', group: 'surface', type: 'number', labelKey: 'berg3dParamMetalness', min: 0.0, max: 0.65, step: 0.01, decimals: 2 },
  { key: 'normalStrength', group: 'surface', type: 'number', labelKey: 'berg3dParamNormalStrength', min: 0.0, max: 1.2, step: 0.02, decimals: 2 },
  { key: 'frostLineOffset', group: 'surface', type: 'number', labelKey: 'berg3dParamFrostLineOffset', min: -38, max: 46, step: 1, decimals: 0 },
  { key: 'fresnelPower', group: 'surface', type: 'number', labelKey: 'berg3dParamFresnelPower', min: 1.2, max: 7.5, step: 0.1, decimals: 1 },
  { key: 'subsurfaceStrength', group: 'surface', type: 'number', labelKey: 'berg3dParamSubsurfaceStrength', min: 0.0, max: 1.5, step: 0.02, decimals: 2 },
  { key: 'clearcoatGloss', group: 'surface', type: 'number', labelKey: 'berg3dParamClearcoatGloss', min: 0.0, max: 1.5, step: 0.02, decimals: 2 },

  // Light (8)
  { key: 'exposure', group: 'light', type: 'number', labelKey: 'berg3dParamExposure', min: 0.45, max: 1.8, step: 0.02, decimals: 2 },
  { key: 'keyIntensity', group: 'light', type: 'number', labelKey: 'berg3dParamKeyIntensity', min: 0.2, max: 4.5, step: 0.05, decimals: 2 },
  { key: 'keyAzimuth', group: 'light', type: 'number', labelKey: 'berg3dParamKeyAzimuth', min: -180, max: 180, step: 1, decimals: 0, unit: '°' },
  { key: 'keyElevation', group: 'light', type: 'number', labelKey: 'berg3dParamKeyElevation', min: -20, max: 85, step: 1, decimals: 0, unit: '°' },
  { key: 'rimIntensity', group: 'light', type: 'number', labelKey: 'berg3dParamRimIntensity', min: 0.0, max: 2.6, step: 0.05, decimals: 2 },
  { key: 'hemiIntensity', group: 'light', type: 'number', labelKey: 'berg3dParamHemiIntensity', min: 0.0, max: 2.2, step: 0.04, decimals: 2 },
  { key: 'underFillIntensity', group: 'light', type: 'number', labelKey: 'berg3dParamUnderFillIntensity', min: 0.0, max: 2.2, step: 0.04, decimals: 2 },
  { key: 'envIntensity', group: 'light', type: 'number', labelKey: 'berg3dParamEnvIntensity', min: 0.0, max: 1.2, step: 0.02, decimals: 2 },

  // Atmosphere (11)
  { key: 'waterColor', group: 'atmosphere', type: 'color', labelKey: 'berg3dParamWaterColor' },
  { key: 'waterDeepColor', group: 'atmosphere', type: 'color', labelKey: 'berg3dParamWaterDeepColor' },
  { key: 'absorbRate', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamAbsorbRate', min: 0.0005, max: 0.012, step: 0.0002, decimals: 4 },
  { key: 'waterOpacity', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamWaterOpacity', min: 0.0, max: 1.0, step: 0.02, decimals: 2 },
  { key: 'waveSpeed', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamWaveSpeed', min: 0.0, max: 2.5, step: 0.05, decimals: 2, unit: '×' },
  { key: 'causticsIntensity', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamCausticsIntensity', min: 0.0, max: 1.5, step: 0.02, decimals: 2 },
  { key: 'fogDensity', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamFogDensity', min: 0.0, max: 1.5, step: 0.02, decimals: 2 },
  { key: 'particleOpacity', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamParticleOpacity', min: 0.0, max: 1.5, step: 0.02, decimals: 2 },
  { key: 'backdropEmber', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamBackdropEmber', min: 0.0, max: 1.8, step: 0.04, decimals: 2 },
  { key: 'backdropFlowSpeed', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamBackdropFlowSpeed', min: 0.0, max: 2.5, step: 0.05, decimals: 2, unit: '×' },
  { key: 'backdropAura', group: 'atmosphere', type: 'number', labelKey: 'berg3dParamBackdropAura', min: 0.0, max: 2.0, step: 0.05, decimals: 2, unit: '×' },

  // Camera (7)
  { key: 'fovOffset', group: 'camera', type: 'number', labelKey: 'berg3dParamFovOffset', min: -12, max: 16, step: 0.5, decimals: 1, unit: '°' },
  { key: 'parallaxAmount', group: 'camera', type: 'number', labelKey: 'berg3dParamParallaxAmount', min: 0.0, max: 2.5, step: 0.05, decimals: 2, unit: '×' },
  { key: 'bankAmount', group: 'camera', type: 'number', labelKey: 'berg3dParamBankAmount', min: 0.0, max: 2.5, step: 0.05, decimals: 2, unit: '×' },
  { key: 'orbitDamping', group: 'camera', type: 'number', labelKey: 'berg3dParamOrbitDamping', min: 0.015, max: 0.16, step: 0.005, decimals: 3 },
  { key: 'autoDriftSpeed', group: 'camera', type: 'number', labelKey: 'berg3dParamAutoDriftSpeed', min: -1.5, max: 1.5, step: 0.05, decimals: 2 },
  { key: 'stageDistance', group: 'camera', type: 'number', labelKey: 'berg3dParamStageDistance', min: 96, max: 204, step: 2, decimals: 0 },
  { key: 'grainOpacity', group: 'camera', type: 'number', labelKey: 'berg3dParamGrainOpacity', min: 0.0, max: 0.14, step: 0.004, decimals: 3 },

  // Kinetics (6)
  { key: 'shatterRadius', group: 'kinetics', type: 'number', labelKey: 'berg3dParamShatterRadius', min: 0.5, max: 1.8, step: 0.04, decimals: 2, unit: '×' },
  { key: 'shatterStiffness', group: 'kinetics', type: 'number', labelKey: 'berg3dParamShatterStiffness', min: 60, max: 280, step: 4, decimals: 0 },
  { key: 'assembleStiffness', group: 'kinetics', type: 'number', labelKey: 'berg3dParamAssembleStiffness', min: 40, max: 200, step: 4, decimals: 0 },
  { key: 'floatAmplitude', group: 'kinetics', type: 'number', labelKey: 'berg3dParamFloatAmplitude', min: 0.0, max: 2.5, step: 0.05, decimals: 2, unit: '×' },
  { key: 'floatSpeed', group: 'kinetics', type: 'number', labelKey: 'berg3dParamFloatSpeed', min: 0.0, max: 2.5, step: 0.05, decimals: 2, unit: '×' },
  { key: 'hoverLift', group: 'kinetics', type: 'number', labelKey: 'berg3dParamHoverLift', min: 0.0, max: 12.0, step: 0.5, decimals: 1 },
]

export interface BergPreset {
  id: string
  labelKey: string
  params: BergTuningParams
}

export const BERG_PRESETS: ReadonlyArray<BergPreset> = [
  {
    id: 'crystal',
    labelKey: 'berg3dPresetCrystal',
    params: { ...DEFAULT_BERG_PARAMS },
  },
  {
    id: 'slate',
    labelKey: 'berg3dPresetDefault',
    params: {
      ...DEFAULT_BERG_PARAMS,
      frostColor: PALETTE.iceFrost,
      bodyColor: PALETTE.ice,
      slateColor: PALETTE.iceSlate,
      rimColor: PALETTE.iceRim,
      roughness: 0.7,
      metalness: 0.04,
      normalStrength: 0.26,
      fresnelPower: 3.3,
      subsurfaceStrength: 0.08,
      clearcoatGloss: 0.08,
      exposure: POST.exposure,
      keyIntensity: 2.66,
      keyAzimuth: 40,
      keyElevation: 41,
      rimIntensity: 1.08,
      hemiIntensity: 0.78,
      underFillIntensity: 0.78,
      envIntensity: 0.34,
      absorbRate: 0.0046,
      waterOpacity: 0.38,
      causticsIntensity: 0.26,
      fogDensity: 0.65,
    },
  },
  {
    id: 'obsidian',
    labelKey: 'berg3dPresetObsidian',
    params: {
      ...DEFAULT_BERG_PARAMS,
      cleavageDepth: 1.28,
      frostColor: '#CED8E3',
      bodyColor: '#243140',
      slateColor: '#0A1018',
      rimColor: '#FF9A4D',
      roughness: 0.18,
      metalness: 0.24,
      normalStrength: 0.42,
      frostLineOffset: 10,
      fresnelPower: 2.1,
      subsurfaceStrength: 0.36,
      clearcoatGloss: 1.32,
      exposure: 1.08,
      keyIntensity: 2.4,
      keyAzimuth: 28,
      keyElevation: 34,
      rimIntensity: 1.88,
      hemiIntensity: 0.54,
      underFillIntensity: 0.96,
      envIntensity: 0.84,
      waterOpacity: 0.48,
      causticsIntensity: 0.52,
      fogDensity: 0.96,
      backdropEmber: 1.24,
      backdropAura: 1.32,
    },
  },
  {
    id: 'ember',
    labelKey: 'berg3dPresetEmber',
    params: {
      ...DEFAULT_BERG_PARAMS,
      topRadius: 96,
      peakHeight: 168,
      spireLean: 16.5,
      frostColor: '#F2E4D8',
      bodyColor: '#8B94A8',
      slateColor: '#2C3042',
      rimColor: '#FFC8A0',
      roughness: 0.54,
      frostLineOffset: -6,
      subsurfaceStrength: 0.56,
      clearcoatGloss: 0.5,
      exposure: 1.08,
      keyIntensity: 3.1,
      keyAzimuth: 24,
      keyElevation: 28,
      rimIntensity: 1.65,
      causticsIntensity: 0.42,
      fogDensity: 0.72,
      backdropEmber: 1.48,
      backdropAura: 1.35,
      waveSpeed: 0.85,
    },
  },
  {
    id: 'abyssal',
    labelKey: 'berg3dPresetAbyssal',
    params: {
      ...DEFAULT_BERG_PARAMS,
      keelMaxRadius: 142,
      cleavageDepth: 1.35,
      bergHeightScale: 1.08,
      frostColor: '#C4D9EE',
      bodyColor: '#4E7296',
      slateColor: '#16273A',
      rimColor: '#76B5E8',
      roughness: 0.42,
      fresnelPower: 2.5,
      subsurfaceStrength: 1.02,
      clearcoatGloss: 0.72,
      exposure: 0.96,
      keyIntensity: 2.25,
      keyAzimuth: -52,
      keyElevation: 56,
      rimIntensity: 1.48,
      underFillIntensity: 1.28,
      waterColor: '#071B2E',
      waterDeepColor: '#010409',
      absorbRate: 0.0074,
      causticsIntensity: 0.98,
      fogDensity: 1.25,
      particleOpacity: 1.32,
      backdropEmber: 0.36,
      backdropFlowSpeed: 0.75,
    },
  },
]

const SPEC_BY_KEY = new Map<BergParamKey, BergParamSpec>(BERG_PARAM_SPECS.map((s) => [s.key, s]))

export function cloneBergParams(src: BergTuningParams = DEFAULT_BERG_PARAMS): BergTuningParams {
  return { ...src }
}

export function clampBergParams(
  partial: Partial<BergTuningParams>,
  base: BergTuningParams = DEFAULT_BERG_PARAMS,
): BergTuningParams {
  const next: BergTuningParams = { ...base }
  for (const spec of BERG_PARAM_SPECS) {
    const raw = partial[spec.key]
    if (raw === undefined) continue
    if (spec.type === 'color') {
      if (typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.trim())) {
        ;(next[spec.key] as string) = raw.trim().toUpperCase()
      }
    } else {
      const n = Number(raw)
      if (Number.isFinite(n)) {
        ;(next[spec.key] as number) = Math.max(spec.min, Math.min(spec.max, n))
      }
    }
  }
  return next
}

export function isParamModified(params: BergTuningParams, key: BergParamKey): boolean {
  const spec = SPEC_BY_KEY.get(key)
  if (!spec) return false
  if (spec.type === 'color') {
    return String(params[key]).toUpperCase() !== String(DEFAULT_BERG_PARAMS[key]).toUpperCase()
  }
  return Math.abs(Number(params[key]) - Number(DEFAULT_BERG_PARAMS[key])) > spec.step * 0.25
}

export function countModifiedParams(params: BergTuningParams): number {
  let count = 0
  for (const spec of BERG_PARAM_SPECS) {
    if (isParamModified(params, spec.key)) count++
  }
  return count
}
