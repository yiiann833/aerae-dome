import { isTouchPrimaryDevice } from './settings.js';

// 觸控裝置像素比上限；低畫質再收緊
const MOBILE_PIXEL_RATIO_CAP = 2;
const MOBILE_LOW_PIXEL_RATIO_CAP = 1.5;

export const QUALITY_PRESETS = {
  low: {
    key: 'low',
    label: '低',
    maxPixelRatio: 1.0,
    shadows: false,
    shadowMapSize: 1024,
    bloom: false,
    lightPoolCount: 4,
  },
  medium: {
    key: 'medium',
    label: '中',
    maxPixelRatio: 1.5,
    shadows: true,
    shadowMapSize: 2048,
    bloom: true,
    lightPoolCount: 8,
  },
  high: {
    key: 'high',
    label: '高',
    maxPixelRatio: 2.0,
    shadows: true,
    shadowMapSize: 4096,
    bloom: true,
    lightPoolCount: 8,
  },
};

const TIER_ORDER = ['low', 'medium', 'high'];

export function detectMobileTouchDevice() {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mobile') === '1') return true;
    if (params.get('mobile') === '0') return false;
  } catch (_) {}

  const hasTouch =
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
    'ontouchstart' in window ||
    Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const minSide = Math.min(window.innerWidth || 1440, window.innerHeight || 900);
  const smallScreen = minSide <= 820 || (window.innerWidth || 1440) <= 900;
  return Boolean(hasTouch && smallScreen);
}

export function createQualityManager({
  renderer,
  composer,
  bloomPass,
  sunLight,
  onQualityChanged,
  onAutoQualityStep,
}) {
  const isMobileDevice = detectMobileTouchDevice() || isTouchPrimaryDevice();
  const pixelRatioFor = (preset) => {
    if (!isMobileDevice) return preset.maxPixelRatio;
    return preset.key === 'low'
      ? MOBILE_LOW_PIXEL_RATIO_CAP
      : Math.min(MOBILE_PIXEL_RATIO_CAP, preset.maxPixelRatio);
  };
  const initialPresetKey = isMobileDevice ? 'low' : 'medium';
  const initPreset = QUALITY_PRESETS[initialPresetKey];

  const state = {
    preset: initPreset.key,
    isMobileDevice,
    mobilePixelRatioCap: MOBILE_PIXEL_RATIO_CAP,
    recommendedNearFairyCap: isMobileDevice ? 3 : 8,
    autoQuality: true,                 // 預設開啟自動品質；使用者手動切換品質後自動關閉
    autoMaxCeiling: isMobileDevice ? 'low' : 'high', // 行動裝置最高維持省電檔，桌機最高可達「高」且防震盪鎖定
    maxPixelRatio: pixelRatioFor(initPreset),
    shadows: isMobileDevice ? false : initPreset.shadows,
    shadowMapSize: initPreset.shadowMapSize,
    globalShadow: false, // false = 跟隨相機約 80m 動態陰影；true = 全域 ±142m 陰影
    glassOpacity: 0.5,
    bloom: isMobileDevice ? false : initPreset.bloom,
    bloomStrength: 0.26,
    bloomThreshold: 0.88,
    bloomRadius: 0.35,
    lightPoolCount: initPreset.lightPoolCount,
  };

  // 自動品質狀態機：連續 5 秒 < 40 FPS 降一級；連續 20 秒 > 58 FPS 且非上限時升一級；含冷卻與防震盪鎖定
  const autoCtrl = {
    lowFpsThreshold: 40.0,
    downgradeHoldSec: 5.0,
    highFpsThreshold: 58.0,
    upgradeHoldSec: 20.0,
    cooldownSec: 12.0,
    graceRemainSec: 3.0,
    cooldownRemainSec: 0.0,
    lowAccumSec: 0.0,
    highAccumSec: 0.0,
    lastUpgradeTimeMs: 0,
    history: [],
  };

  function syncViewportSize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const hardCap = state.isMobileDevice
      ? Math.min(state.mobilePixelRatioCap, state.maxPixelRatio)
      : state.maxPixelRatio;
    const pr = Math.min(window.devicePixelRatio || 1, hardCap);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h);
    composer.setPixelRatio(pr);
    composer.setSize(w, h);
    bloomPass.setSize(w, h);
  }

  function syncShadows() {
    const enable = Boolean(state.shadows);
    const mapSize = Number(state.shadowMapSize) || 2048;

    const mapChanged =
      sunLight.shadow.mapSize.x !== mapSize ||
      sunLight.shadow.mapSize.y !== mapSize;

    renderer.shadowMap.enabled = enable;
    sunLight.castShadow = enable;

    if (mapChanged) {
      sunLight.shadow.mapSize.set(mapSize, mapSize);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
    }
    renderer.shadowMap.needsUpdate = true;
  }

  function syncBloom() {
    bloomPass.enabled = Boolean(state.bloom);
    bloomPass.strength = state.bloomStrength;
    bloomPass.threshold = state.bloomThreshold;
    bloomPass.radius = state.bloomRadius;
  }

  function applyCurrentSettings() {
    syncViewportSize();
    syncShadows();
    syncBloom();
    if (onQualityChanged) {
      onQualityChanged(state);
    }
  }

  function applyPreset(presetKey, { source = 'manual' } = {}) {
    const p = QUALITY_PRESETS[presetKey] || QUALITY_PRESETS.medium;
    state.preset = p.key;
    state.maxPixelRatio = pixelRatioFor(p);
    state.shadows = p.shadows;
    state.shadowMapSize = p.shadowMapSize;
    state.bloom = p.bloom;
    state.lightPoolCount = p.lightPoolCount;

    if (source === 'manual') {
      // 使用者手動選擇品質後，自動關閉自動品質
      state.autoQuality = false;
      autoCtrl.lowAccumSec = 0;
      autoCtrl.highAccumSec = 0;
    }

    applyCurrentSettings();
  }

  function setAutoQuality(enabled) {
    state.autoQuality = Boolean(enabled);
    autoCtrl.lowAccumSec = 0;
    autoCtrl.highAccumSec = 0;
    autoCtrl.cooldownRemainSec = 0;
    if (state.autoQuality) {
      state.autoMaxCeiling = state.isMobileDevice ? 'low' : 'high';
    }
    if (onQualityChanged) onQualityChanged(state);
  }

  function notifyResumeGrace(graceSec = 2.5) {
    autoCtrl.graceRemainSec = Math.max(autoCtrl.graceRemainSec, graceSec);
    autoCtrl.lowAccumSec = 0;
    autoCtrl.highAccumSec = 0;
  }

  function tickAutoQuality(dtSec, currentFps) {
    if (!state.autoQuality) return null;
    const dt = Math.min(Math.max(0, Number(dtSec) || 0), 0.25);
    if (dt <= 0) return null;

    if (autoCtrl.graceRemainSec > 0) {
      autoCtrl.graceRemainSec = Math.max(0, autoCtrl.graceRemainSec - dt);
      return null;
    }
    if (autoCtrl.cooldownRemainSec > 0) {
      autoCtrl.cooldownRemainSec = Math.max(0, autoCtrl.cooldownRemainSec - dt);
      autoCtrl.lowAccumSec = 0;
      autoCtrl.highAccumSec = 0;
      return null;
    }

    if (!Number.isFinite(currentFps) || currentFps <= 0.5) return null;

    const curIdx = TIER_ORDER.indexOf(state.preset);
    const ceilIdx = TIER_ORDER.indexOf(state.autoMaxCeiling);

    // 1. 連續 5 秒 FPS < 40 -> 降一級（高 -> 中 -> 低）
    if (currentFps < autoCtrl.lowFpsThreshold) {
      autoCtrl.lowAccumSec += dt;
      autoCtrl.highAccumSec = Math.max(0, autoCtrl.highAccumSec - dt * 2.0);
      if (autoCtrl.lowAccumSec >= autoCtrl.downgradeHoldSec && curIdx > 0) {
        const fromPreset = state.preset;
        const toPreset = TIER_ORDER[curIdx - 1];
        // 若剛在 45 秒內自動升級過又掉回 <40 FPS，鎖定上限於降級後檔位，徹底防止來回跳動
        if (performance.now() - autoCtrl.lastUpgradeTimeMs < 45000) {
          state.autoMaxCeiling = toPreset;
        }
        autoCtrl.lowAccumSec = 0;
        autoCtrl.highAccumSec = 0;
        autoCtrl.cooldownRemainSec = autoCtrl.cooldownSec;
        applyPreset(toPreset, { source: 'auto' });

        const evt = {
          action: 'downgrade',
          from: fromPreset,
          to: toPreset,
          fps: Number(currentFps.toFixed(1)),
          ceiling: state.autoMaxCeiling,
          timestampSec: Number((performance.now() * 0.001).toFixed(2)),
        };
        if (autoCtrl.history.length >= 40) autoCtrl.history.shift();
        autoCtrl.history.push(evt);
        console.info(`[quality:auto] 連續 5s FPS < 40 (${evt.fps} FPS)，自動降級：${fromPreset} -> ${toPreset}`);
        onAutoQualityStep?.(evt);
        return evt;
      }
      return null;
    } else {
      autoCtrl.lowAccumSec = Math.max(0, autoCtrl.lowAccumSec - dt * 1.5);
    }

    // 2. 連續 20 秒 FPS > 58 且目前低於允許上限 -> 升一級
    if (currentFps > autoCtrl.highFpsThreshold && curIdx >= 0 && curIdx < ceilIdx) {
      autoCtrl.highAccumSec += dt;
      if (autoCtrl.highAccumSec >= autoCtrl.upgradeHoldSec) {
        const fromPreset = state.preset;
        const toPreset = TIER_ORDER[curIdx + 1];
        autoCtrl.lowAccumSec = 0;
        autoCtrl.highAccumSec = 0;
        autoCtrl.cooldownRemainSec = autoCtrl.cooldownSec;
        autoCtrl.lastUpgradeTimeMs = performance.now();
        applyPreset(toPreset, { source: 'auto' });

        const evt = {
          action: 'upgrade',
          from: fromPreset,
          to: toPreset,
          fps: Number(currentFps.toFixed(1)),
          ceiling: state.autoMaxCeiling,
          timestampSec: Number((performance.now() * 0.001).toFixed(2)),
        };
        if (autoCtrl.history.length >= 40) autoCtrl.history.shift();
        autoCtrl.history.push(evt);
        console.info(`[quality:auto] 連續 20s FPS > 58 (${evt.fps} FPS)，自動升級：${fromPreset} -> ${toPreset}`);
        onAutoQualityStep?.(evt);
        return evt;
      }
    } else {
      autoCtrl.highAccumSec = Math.max(0, autoCtrl.highAccumSec - dt * 1.5);
    }

    return null;
  }

  function getAutoQualityStatus() {
    return {
      enabled: state.autoQuality,
      preset: state.preset,
      isMobileDevice: state.isMobileDevice,
      ceiling: state.autoMaxCeiling,
      lowAccumSec: Number(autoCtrl.lowAccumSec.toFixed(2)),
      highAccumSec: Number(autoCtrl.highAccumSec.toFixed(2)),
      cooldownRemainSec: Number(autoCtrl.cooldownRemainSec.toFixed(2)),
      graceRemainSec: Number(autoCtrl.graceRemainSec.toFixed(2)),
      history: [...autoCtrl.history],
    };
  }

  return {
    state,
    applyPreset,
    setAutoQuality,
    tickAutoQuality,
    notifyResumeGrace,
    getAutoQualityStatus,
    applyCurrentSettings,
    syncViewportSize,
    syncShadows,
    syncBloom,
  };
}
