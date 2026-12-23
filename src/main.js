import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { loadAlbaWorld, resolvePublicUrl, fetchJsonWithProgress } from './world.js';
import { createSkySystem } from './sky.js';
import { createQualityManager, QUALITY_PRESETS } from './quality.js';
import { createPerfMonitor } from './perf.js';
import {
  deskIndex,
  deskRecords,
  setDeskLedColor,
  setDeskVisible,
  setDeskState,
  getDeskWorldPosition,
  getUsbWorldPosition,
  getDeskRecord,
  pickDeskByRay,
} from './desks.js';
import {
  initFairyManager,
  initFairyMotionColliders,
  recordSimStepForFairy,
  setFairyManagerVisualConfig,
  getFairyManagerStats,
  getAllFairyIds,
  spawnFairy,
  updateFairy,
  removeFairy,
  getFairyCount,
  getFairyPosition,
  getFairyDisplayPosition,
  getFairyMotionTelemetry,
  pickFairyByRay,
  getFairyCameraRigPose,
  setFirstPersonHiddenFairyId,
  getNearTierAudioEntries,
  tickFairies,
} from './fairyManager.js';
import { DEFAULT_FLIGHT_STYLE } from './fairyMotion.js';
import SoundEngine, {
  initSoundSystemListeners,
  updateSoundListener,
  updateSoundNearFairies,
  setDeskDestroyedMuteState,
  syncDestroyedDesksAndMutedFairies,
  resetSoundSimState,
  wingUpdate,
  chargeUpdate,
  restUpdate,
  playPlugIn,
  playUnplug,
  playDeath,
  playDeskFault,
  playDeskDestroyed,
  playBond,
  playBirth,
  removeFairy as removeFairySound,
  isSoundUnlocked,
  setSoundBackgroundSuspended,
} from './sound.js';
import {
  createSimulation,
  SIM_SCALE_PRESETS,
  FIXED_SIM_STEP_SEC,
  FLOOR_CRUISE_OFFSET_M,
  DEFAULT_USE_NAVIGATION,
  DEFAULT_BEHAVIOR_DIVERSITY,
  WORLD_DISTANCE_SCALE,
  WORLD_DISTANCE_SCALE_MIN,
  WORLD_DISTANCE_SCALE_MAX,
  MAX_COLD_ASTAR_PER_FRAME,
  CONFIG as SIM_CONFIG,
  mapUsbStateToManagerState,
} from './sim/index.js';
import { createSimNavigationPlanner } from './nav/simNav.js';
import { createSimulationOverlayUI, formatSimEventText } from './simGui.js';
import { createDebugVisualizations } from './debugViz.js';

// 手動檢視與壓力測試用編號
const ID_CENTER_INSPECT_FAIRY = 9001;
const ID_DESK1_SCALE_FAIRY = 9002;
const CROWD_BASE_ID = 10001;
const INSPECT_FAIRY_POS = new THREE.Vector3(0.0, 1.20, 0.0);

export const CAMERA_VIEWS = {
  birdseye: {
    key: 'birdseye',
    label: '罩外 45° 鳥瞰',
    pos: [-142.0, 156.0, 168.0],
    tgt: [0.0, 8.0, -4.0],
  },
  hub: {
    key: 'hub',
    label: '大廳廣場 1.6 m',
    pos: [-7.5, 1.6, 26.0],
    tgt: [3.5, 9.0, -20.0],
  },
  lobe1_sim: {
    key: 'lobe1_sim',
    label: '屋 1 模擬區',
    pos: [35.5, 2.45, -60.5],
    tgt: [46.0, 0.95, -77.5],
  },
  notch_garden: {
    key: 'notch_garden',
    label: '凹口花園 45°',
    pos: [34.0, 42.0, -133.0],
    tgt: [-1.5, 2.0, -85.0],
  },
  courtyard_to_ring: {
    key: 'courtyard_to_ring',
    label: '平台望向環城步道',
    pos: [1.85, 6.1, -91.8],
    tgt: [0.0, 1.35, -116.5],
  },
  ring_walk: {
    key: 'ring_walk',
    label: '環城步道 1.6 m',
    pos: [108.33, 1.6, -45.55],
    tgt: [116.11, 1.65, -17.35],
  },
  fairy: {
    key: 'fairy',
    label: '精靈視角 0.1 m',
    pos: [-2.0, 0.1, 17.5],
    tgt: [2.5, 4.8, -16.0],
  },
  fairy_closeup: {
    key: 'fairy_closeup',
    label: '精靈特寫',
    pos: [0.0, 1.62, 1.28],
    tgt: [0.0, 1.56, 0.0],
  },
  fairy_desk_scale: {
    key: 'fairy_desk_scale',
    label: '桌機比例對照 (usb_1)',
    pos: [59.88, 1.18, -84.82],
    tgt: [61.20, 1.03, -85.72],
  },
};

const elOverlay = document.getElementById('loading-overlay');
const elDetail = document.getElementById('loading-detail');
const elBarFill = document.getElementById('loading-bar-fill');
const elError = document.getElementById('loading-error');

function setLoadingProgress(ratio, detailText) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  if (elBarFill) elBarFill.style.width = `${pct}%`;
  if (detailText && elDetail) elDetail.textContent = detailText;
}

function showFatalError(err) {
  console.error('[viewer] 載入失敗:', err);
  if (elOverlay) elOverlay.classList.remove('hidden');
  if (elDetail) elDetail.textContent = '載入世界資料時發生錯誤';
  if (elError) {
    elError.style.display = 'block';
    elError.textContent = err instanceof Error ? `${err.message}\n${err.stack || ''}` : String(err);
  }
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function checkWebGL2Support() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('webgl2') === '0' || params.get('nowebgl2') === '1') {
      return false;
    }
    const testCanvas = document.createElement('canvas');
    const gl2 = testCanvas.getContext('webgl2');
    return Boolean(gl2);
  } catch (_) {
    return false;
  }
}

function showWebGL2UnsupportedNotice() {
  if (elOverlay) elOverlay.classList.remove('hidden');
  const card = elOverlay?.querySelector('.loader-card');
  if (card) {
    card.style.width = 'min(420px, 90vw)';
    card.style.padding = '22px 24px';
    card.innerHTML = `
      <div style="font-size:15px;font-weight:600;color:#18181b;margin-bottom:8px;text-align:center;">
        目前瀏覽器或裝置未啟用 WebGL 2.0
      </div>
      <div style="font-size:12.5px;color:#52525b;line-height:1.65;margin-bottom:12px;">
        此 3D 場景需要 WebGL 2.0 才能繪製建築幾何與實例化群體。請嘗試以下方式後重新整理頁面：
      </div>
      <ul style="margin:0;padding-left:18px;font-size:12px;color:#3f3f46;line-height:1.65;">
        <li>開啟瀏覽器設定中的「使用硬體加速模式」。</li>
        <li>將 Chrome、Safari、Edge 或 Firefox 更新至最新版本。</li>
        <li>若使用遠端桌面或省電限制模式，請確認顯示卡驅動與 WebGL 已啟用。</li>
      </ul>
    `;
  }
}

async function initApp() {
  if (!checkWebGL2Support()) {
    showWebGL2UnsupportedNotice();
    return;
  }

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.info.autoReset = false;
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.015, 1800);

  const orbitControls = new OrbitControls(camera, renderer.domElement);
  orbitControls.enableDamping = true;
  orbitControls.dampingFactor = 0.08;
  orbitControls.minDistance = 0.06;
  orbitControls.maxDistance = 600;

  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.26,
    0.35,
    0.88
  );
  const outputPass = new OutputPass();
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);

  const sky = createSkySystem(scene);

  const appState = {
    currentViewKey: 'lobe1_sim',
    currentViewLabel: CAMERA_VIEWS.lobe1_sim.label,
    controlMode: 'orbit', // 'orbit' | 'fly'
    flySpeed: 22,
  };

  // 鏡頭追蹤與平滑緩動狀態（支援 orbit / follow / first_person）
  const camTrackState = {
    trackMode: 'orbit',     // 'orbit' | 'follow' | 'first_person'
    targetFairyId: null,
    followDistance: 0.80,   // 預設 0.80 m（位於 0.6–1.0 m 範圍內）
    followHeight: 0.28,     // 預設略高於精靈 +0.28 m
    followAzimuthOffset: 0, // 允許使用者在跟隨模式下水平繞看
    smoothedTarget: new THREE.Vector3(),
    hasSmoothedTarget: false,
    fpInitialized: false,
    fpQuat: new THREE.Quaternion(),
  };

  const camTween = {
    active: false,
    elapsed: 0,
    duration: 0.72,
    startPos: new THREE.Vector3(),
    endPos: new THREE.Vector3(),
    startTgt: new THREE.Vector3(),
    endTgt: new THREE.Vector3(),
  };

  function startCameraTween(endPos, endTgt, { duration = 0.72, immediate = false } = {}) {
    if (immediate || duration <= 0.001) {
      camTween.active = false;
      camera.position.copy(endPos);
      camera.up.set(0, 1, 0);
      orbitControls.target.copy(endTgt);
      camera.lookAt(endTgt);
      if (orbitControls.enabled) orbitControls.update();
      return;
    }
    camera.up.set(0, 1, 0);
    camTween.active = true;
    camTween.elapsed = 0;
    camTween.duration = duration;
    camTween.startPos.copy(camera.position);
    camTween.endPos.copy(endPos);
    camTween.startTgt.copy(orbitControls.target);
    camTween.endTgt.copy(endTgt);
  }

  // 當使用者手動拖曳或滾輪操作軌道相機時，自動中止緩動動畫以免搶鏡頭
  let userDraggingOrbit = false;
  orbitControls.addEventListener('start', () => {
    userDraggingOrbit = true;
    camTween.active = false;
  });
  orbitControls.addEventListener('end', () => {
    userDraggingOrbit = false;
    if (camTrackState.trackMode === 'follow' && camTrackState.hasSmoothedTarget) {
      // 記錄使用者手動旋轉後的相對方位與距離
      const dx = camera.position.x - orbitControls.target.x;
      const dy = camera.position.y - orbitControls.target.y;
      const dz = camera.position.z - orbitControls.target.z;
      const rig = camTrackState.targetFairyId ? getFairyCameraRigPose(camTrackState.targetFairyId) : null;
      const baseYaw = rig ? rig.displayYaw : 0;
      camTrackState.followAzimuthOffset = Math.atan2(dx, dz) - (baseYaw + Math.PI);
      camTrackState.followDistance = THREE.MathUtils.clamp(Math.hypot(dx, dz), 0.30, 2.50);
      camTrackState.followHeight = THREE.MathUtils.clamp(dy, -0.10, 1.20);
    }
  });

  // 規則模擬設定
  const simSettings = {
    enabled: true,
    useNavigation: DEFAULT_USE_NAVIGATION,
    diversityStrength: DEFAULT_BEHAVIOR_DIVERSITY,
    showHeatmap: false,
    showSelectedPath: true,
    syncSkyWithSim: true,
    preset: 'small',
    seed: 20261221,
    spreadInitialAges: true,
    worldDistanceScale: WORLD_DISTANCE_SCALE,
    initialFairyCount: SIM_SCALE_PRESETS.small.initialFairyCount,
    activeDeskCount: SIM_SCALE_PRESETS.small.activeDeskCount,
    maxFairies: SIM_SCALE_PRESETS.small.maxFairies,
  };

  // 精靈管理器、三級分級與飛行自然化設定
  const fairySettings = {
    tierSummary: '近 0 / 中 0 / 遠 0 (共 0)',
    crowdSpawnCount: 200,
    nearDistance: 5.0,
    midDistance: 30.0,
    displayScale: 8.0,
    xray: false,
    hue: 215,
    charge: 100,
    health: 1.0,
    flapSpeed: 1.0,
    showCenterFairy: false,
    showDeskFairy: false,
    emptySceneInspect: false,
    disableNaturalization: DEFAULT_FLIGHT_STYLE.disableNaturalization,
    smoothTime: DEFAULT_FLIGHT_STYLE.smoothTime,
    tiltStrength: DEFAULT_FLIGHT_STYLE.tiltStrength,
    swayStrength: DEFAULT_FLIGHT_STYLE.swayStrength,
    wingResponseStrength: DEFAULT_FLIGHT_STYLE.wingResponseStrength,
  };

  // 中性白光色溫與暖色強度設定
  const lightingSettings = {
    colorTempK: 6300,
    warmthStrength: 0.0,
  };

  let simOverlayUI = null;

  const quality = createQualityManager({
    renderer,
    composer,
    bloomPass,
    sunLight: sky.sunLight,
    onQualityChanged: () => {
      simOverlayUI?.render(performance.now(), true);
    },
    onAutoQualityStep: () => {
      simOverlayUI?.render(performance.now(), true);
    },
  });
  // 依裝置自動套用初始品質（桌機預設「中」，觸控行動螢幕預設「低」且關閉泛光與陰影）
  quality.applyCurrentSettings();

  const perf = createPerfMonitor({
    renderer,
    scene,
    camera,
    composer,
    bloomPass,
    sunLight: sky.sunLight,
    getContextInfo: () => ({
      viewKey: appState.currentViewKey,
      viewLabel: appState.currentViewLabel + (fairySettings.xray ? ' [X透視]' : ''),
      controlMode: appState.controlMode,
      qualityPreset: quality.state.preset,
      maxPixelRatio: quality.state.maxPixelRatio,
      shadows: quality.state.shadows,
      shadowMapSize: quality.state.shadowMapSize,
      globalShadow: quality.state.globalShadow,
      bloom: quality.state.bloom,
      lightPoolCount: quality.state.lightPoolCount,
      fairyTiers: getFairyManagerStats(),
    }),
  });

  const flyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  let flyDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  const pressedKeys = new Set();

  let worldData = null;
  let sim = null;
  let simSubTickAccumSec = 0;
  let deskFairyPlacement = { pos: [61.0, 0.755, -85.4], yaw: 0 };
  const activeCrowdIds = new Set();
  const syncedSimFairyIds = new Set();
  const lastRecordedSimPos = new Map();
  const deskVisualCache = new Map();
  const COLOR_FAULT_DIM = new THREE.Color(0.08, 0.015, 0.01);
  const COLOR_REPLACE_FLASH = new THREE.Color(1.0, 1.0, 1.0);

  function setCameraTrackMode(nextMode, fairyId = null) {
    const validMode =
      nextMode === 'follow' || nextMode === 'first_person' ? nextMode : 'orbit';

    if (validMode === 'orbit' || !fairyId) {
      if (camTrackState.trackMode === 'first_person') {
        // 從第一人稱退回軌道時，將鏡頭退後 0.8m 並恢復顯示該精靈
        setFirstPersonHiddenFairyId(null);
        const rig = camTrackState.targetFairyId
          ? getFairyCameraRigPose(camTrackState.targetFairyId)
          : null;
        camera.up.set(0, 1, 0);
        if (rig) {
          const backPos = rig.chestPos
            .clone()
            .addScaledVector(rig.eyeForward, -camTrackState.followDistance)
            .add(new THREE.Vector3(0, camTrackState.followHeight, 0));
          camera.position.copy(backPos);
          orbitControls.target.copy(rig.chestPos);
        }
      } else {
        setFirstPersonHiddenFairyId(null);
      }
      camTrackState.trackMode = 'orbit';
      camTrackState.targetFairyId = null;
      camTrackState.hasSmoothedTarget = false;
      camTrackState.fpInitialized = false;
      if (appState.controlMode === 'orbit') {
        orbitControls.enabled = true;
      }
      return;
    }

    // 切換至跟隨或第一人稱時確保離開 WASD 飛行模式
    if (appState.controlMode === 'fly') {
      setControlMode('orbit');
    }
    camTween.active = false;
    camTrackState.targetFairyId = Math.trunc(Number(fairyId));

    if (validMode === 'follow') {
      setFirstPersonHiddenFairyId(null);
      camTrackState.trackMode = 'follow';
      camTrackState.followAzimuthOffset = 0;
      camTrackState.hasSmoothedTarget = false;
      camTrackState.fpInitialized = false;
      orbitControls.enabled = true;
      appState.currentViewKey = 'follow_fairy';
      appState.currentViewLabel = `跟隨精靈 #${camTrackState.targetFairyId}`;
    } else if (validMode === 'first_person') {
      setFirstPersonHiddenFairyId(camTrackState.targetFairyId);
      camTrackState.trackMode = 'first_person';
      camTrackState.fpInitialized = false;
      orbitControls.enabled = false;
      appState.currentViewKey = 'first_person_fairy';
      appState.currentViewLabel = `第一人稱 #${camTrackState.targetFairyId}`;
    }
  }

  function clearSimManagedEntities() {
    setCameraTrackMode('orbit');
    for (const fid of syncedSimFairyIds) {
      removeFairy(fid);
      removeFairySound(fid);
    }
    resetSoundSimState();
    syncedSimFairyIds.clear();
    lastRecordedSimPos.clear();
    simSubTickAccumSec = 0;
    for (const [deskId] of deskVisualCache) {
      setDeskState(deskId, 'ok');
    }
    deskVisualCache.clear();
  }

  function buildSimMotionMeta(f, simDesksById) {
    const deskInfo = simDesksById.get(f.homeDeskId) || null;
    const handoffY = simSettings.useNavigation ? f.floorY + FLOOR_CRUISE_OFFSET_M : f.floorY;
    const hoverY = deskInfo
      ? deskInfo.usbPosition.y + SIM_CONFIG.usbHoverClearanceCm / 100.0
      : f.floorY + 1.325;
    let climbMode = null;
    let climbS = 0;
    if (f.usbState === 'GOING_HOME' && f.goingHomePhase === 'CLIMB') {
      climbMode = 'GOING_HOME_CLIMB';
      climbS = f.climbProgress || 0;
    } else if (f.usbState === 'UNPLUGGING' && f.unplugPhase === 'DESCEND') {
      climbMode = 'UNPLUG_DESCEND';
      climbS = 1.0 - (f.climbProgress || 0);
    }
    return {
      pos: f.pos,
      navActiveRoute: f.navActiveRoute || null,
      navSegIndex: f.navSegIndex || 0,
      homeDeskId: f.homeDeskId || 0,
      deskInfo,
      climbMode,
      climbS,
      handoffY,
      hoverY,
    };
  }

  const _destroyedDesksSet = new Set();
  const _mutedFairiesSet = new Set();
  const _simFairyLookup = new Map();
  let _cachedSimDaytime = true;

  function syncSimStateToVisuals(realNowSec, { recordStepSnapshot = false } = {}) {
    if (!sim || !simSettings.enabled) return;
    const st = sim.getState();
    _cachedSimDaytime = Boolean(st.clock.isDaytime);

    _destroyedDesksSet.clear();
    const simDesksById = new Map();
    for (const d of st.desks) {
      simDesksById.set(d.id, d);
      if (d.deskState === 'DESTROYED') {
        _destroyedDesksSet.add(d.id);
      }
    }

    _mutedFairiesSet.clear();
    _simFairyLookup.clear();
    const aliveOrCorpseIds = new Set();
    for (const f of st.fairies) {
      aliveOrCorpseIds.add(f.id);
      _simFairyLookup.set(f.id, f);
      if (_destroyedDesksSet.has(f.homeDeskId)) {
        _mutedFairiesSet.add(f.id);
      }
      const mgrState = mapUsbStateToManagerState(f.usbState);
      const health01 = f.isDead ? 0 : f.health / 100.0;
      const chargePct = f.isDead ? 0 : f.charge;

      const isNew = !syncedSimFairyIds.has(f.id);
      if (isNew) {
        spawnFairy(f.id, {
          hue: f.currentHue,
          charge: chargePct,
          health: health01,
          position: f.pos,
          yaw: f.facingYaw,
          wingSpeed: f.wingSpeed,
          state: mgrState,
          personality: f.personality || null,
        });
        syncedSimFairyIds.add(f.id);
        const meta = buildSimMotionMeta(f, simDesksById);
        recordSimStepForFairy(f.id, meta);
        recordSimStepForFairy(f.id, meta);
        lastRecordedSimPos.set(f.id, { x: f.pos.x, y: f.pos.y, z: f.pos.z });
      } else {
        updateFairy(f.id, {
          hue: f.currentHue,
          charge: chargePct,
          health: health01,
          position: f.pos,
          yaw: f.facingYaw,
          wingSpeed: f.wingSpeed,
          state: mgrState,
          personality: f.personality || null,
        });
        const prevRec = lastRecordedSimPos.get(f.id);
        const posMovedExternally =
          !prevRec ||
          Math.abs(prevRec.x - f.pos.x) > 1e-6 ||
          Math.abs(prevRec.y - f.pos.y) > 1e-6 ||
          Math.abs(prevRec.z - f.pos.z) > 1e-6;
        if (recordStepSnapshot || posMovedExternally) {
          recordSimStepForFairy(f.id, buildSimMotionMeta(f, simDesksById));
          lastRecordedSimPos.set(f.id, { x: f.pos.x, y: f.pos.y, z: f.pos.z });
        }
      }
    }

    for (const oldId of Array.from(syncedSimFairyIds)) {
      if (!aliveOrCorpseIds.has(oldId)) {
        if (camTrackState.targetFairyId === oldId) {
          setCameraTrackMode('orbit');
        }
        removeFairy(oldId);
        removeFairySound(oldId);
        syncedSimFairyIds.delete(oldId);
        lastRecordedSimPos.delete(oldId);
      }
    }

    // 同步桌機狀態與 LED 指示燈
    const blinkPeriod = SIM_CONFIG.deskFaultBlinkPeriodSec || 0.8;
    const faultBlinkOn = (realNowSec % blinkPeriod) < blinkPeriod * 0.5;
    const activeDeskIds = new Set();

    for (const d of st.desks) {
      activeDeskIds.add(d.id);
      let sig = d.deskState;
      if (d.replaceFlashTimer > 0) {
        sig = 'FLASH';
      } else if (d.deskState === 'FAULTY') {
        sig = faultBlinkOn ? 'FAULT_ON' : 'FAULT_DIM';
      }

      if (deskVisualCache.get(d.id) !== sig) {
        deskVisualCache.set(d.id, sig);
        if (sig === 'FLASH') {
          setDeskState(d.id, 'ok');
          setDeskLedColor(d.id, COLOR_REPLACE_FLASH);
        } else if (sig === 'OK') {
          setDeskState(d.id, 'ok');
        } else if (sig === 'FAULT_ON') {
          setDeskState(d.id, 'fault');
        } else if (sig === 'FAULT_DIM') {
          setDeskLedColor(d.id, COLOR_FAULT_DIM);
        } else if (sig === 'DESTROYED') {
          setDeskState(d.id, 'destroyed');
        }
      }
    }

    for (const deskId of deskRecords.keys()) {
      if (!activeDeskIds.has(deskId) && deskVisualCache.get(deskId) !== 'INACTIVE') {
        deskVisualCache.set(deskId, 'INACTIVE');
        setDeskState(deskId, 'inactive');
      }
    }

    // 程序天空太陽仰角平滑對應模擬日夜相位
    if (simSettings.syncSkyWithSim) {
      const ph = st.clock.phase;
      const dayFrac = SIM_CONFIG.dayFraction;
      let targetElev;
      if (ph < dayFrac) {
        const u = ph / dayFrac;
        targetElev = 4.0 + Math.sin(u * Math.PI) * 44.0;
      } else {
        const u = (ph - dayFrac) / (1.0 - dayFrac);
        targetElev = -Math.sin(u * Math.PI) * 20.0;
      }
      if (Math.abs(sky.state.elevationDeg - targetElev) > 0.25) {
        sky.state.elevationDeg = targetElev;
        sky.state.mode = st.clock.isDaytime ? 'day' : 'night';
        sky.updateSkyFromAngles();
      }
    }
  }

  function selectScalePresetAndReset(presetKey) {
    const p = SIM_SCALE_PRESETS[presetKey];
    if (!p) return;
    simSettings.preset = presetKey;
    simSettings.initialFairyCount = p.initialFairyCount;
    simSettings.activeDeskCount = p.activeDeskCount;
    simSettings.maxFairies = p.maxFairies;
    applyAndResetSimulation(presetKey);
  }

  function applyAndResetSimulation(explicitPreset = undefined) {
    if (!sim) return;
    for (const cid of activeCrowdIds) removeFairy(cid);
    activeCrowdIds.clear();
    clearSimManagedEntities();

    simSettings.enabled = true;
    simOverlayUI?.setVisible(true);
    simOverlayUI?.clearSelection();

    sim.resetSimulation({
      preset: explicitPreset,
      seed: simSettings.seed,
      useNavigation: simSettings.useNavigation,
      diversityStrength: simSettings.diversityStrength,
      initialFairyCount: simSettings.initialFairyCount,
      activeDeskCount: simSettings.activeDeskCount,
      maxFairies: simSettings.maxFairies,
      spreadInitialAges: simSettings.spreadInitialAges,
      worldDistanceScale: simSettings.worldDistanceScale,
    });
    simSettings.preset = sim.getState().preset;
    syncSimStateToVisuals(performance.now() * 0.001);
    simOverlayUI?.render(performance.now(), true);
  }

  function focusCameraSmoothlyOnPosition(posObj, { kind = 'point', id = null, deskId = null, immediate = false } = {}) {
    if (!posObj) return;
    setCameraTrackMode('orbit');
    setControlMode('orbit');

    const s = fairySettings.displayScale;
    let tgt = new THREE.Vector3(posObj.x, posObj.y, posObj.z);
    let camEnd = new THREE.Vector3();

    if (kind === 'fairy') {
      const disp = (id && getFairyDisplayPosition(id)) || posObj;
      tgt.set(disp.x, disp.y + 0.052 * s, disp.z);
      const dist = Math.max(0.55, 0.22 * s);
      const curDir = new THREE.Vector3().subVectors(camera.position, orbitControls.target);
      curDir.y = 0;
      if (curDir.lengthSq() < 1e-4) curDir.set(0.55, 0, 0.85);
      curDir.normalize();
      camEnd.copy(tgt).addScaledVector(curDir, dist).add(new THREE.Vector3(0, dist * 0.34, 0));
      appState.currentViewKey = 'custom_fairy';
      appState.currentViewLabel = `檢視精靈 #${id}`;
    } else if (kind === 'desk') {
      const rec = id ? getDeskRecord(id) : null;
      if (rec) {
        tgt.copy(rec.usbPosition);
        tgt.y = rec.position.y + 0.96;
        camEnd.copy(tgt).addScaledVector(rec.facingDirection, 2.25).add(new THREE.Vector3(0, 0.52, 0));
      } else {
        tgt.y += 0.45;
        camEnd.set(tgt.x + 2.2, tgt.y + 1.1, tgt.z + 2.2);
      }
      appState.currentViewKey = 'custom_desk';
      appState.currentViewLabel = `檢視桌機 #${id}`;
    } else {
      // 事件座標定位：若關聯特定桌機則由室內正面無遮擋角度取景；否則沿開闊方向靠近
      const rec = deskId ? getDeskRecord(deskId) : null;
      if (rec) {
        tgt.copy(rec.usbPosition);
        tgt.y = rec.position.y + 0.96;
        camEnd.copy(tgt).addScaledVector(rec.facingDirection, 2.55).add(new THREE.Vector3(0, 0.68, 0));
      } else {
        tgt.set(posObj.x, posObj.y + 0.45, posObj.z);
        const curHoriz = new THREE.Vector3(
          camera.position.x - orbitControls.target.x,
          0,
          camera.position.z - orbitControls.target.z
        );
        if (curHoriz.lengthSq() < 1e-4) curHoriz.set(0.6, 0, 0.8);
        curHoriz.normalize();
        camEnd.copy(tgt).addScaledVector(curHoriz, 4.2).add(new THREE.Vector3(0, 1.85, 0));
      }
      appState.currentViewKey = 'event_focus';
      appState.currentViewLabel = '事件位置檢視';
    }

    startCameraTween(camEnd, tgt, { duration: 0.72, immediate });
    simOverlayUI?.render(performance.now(), true);
  }

  function syncShowcaseFairiesPresence() {
    if (fairySettings.showCenterFairy) {
      spawnFairy(ID_CENTER_INSPECT_FAIRY, {
        hue: fairySettings.hue,
        charge: fairySettings.charge,
        health: fairySettings.health,
        position: INSPECT_FAIRY_POS,
        yaw: 0,
        wingSpeed: fairySettings.flapSpeed,
        state: 'outside',
      });
    } else {
      removeFairy(ID_CENTER_INSPECT_FAIRY);
    }

    if (fairySettings.showDeskFairy && !fairySettings.emptySceneInspect) {
      spawnFairy(ID_DESK1_SCALE_FAIRY, {
        hue: fairySettings.hue,
        charge: fairySettings.charge,
        health: fairySettings.health,
        position: deskFairyPlacement.pos,
        yaw: deskFairyPlacement.yaw,
        wingSpeed: fairySettings.flapSpeed,
        state: 'resting',
      });
    } else {
      removeFairy(ID_DESK1_SCALE_FAIRY);
    }

    if (worldData?.worldRoot) {
      worldData.worldRoot.visible = !fairySettings.emptySceneInspect;
    }
  }

  function applyAppearanceToManagedFairies({ updateHueOnShowcaseOnly = true } = {}) {
    setFairyManagerVisualConfig({
      nearDistance: fairySettings.nearDistance,
      midDistance: fairySettings.midDistance,
      displayScale: fairySettings.displayScale,
      xray: fairySettings.xray,
    });

    for (const fid of getAllFairyIds()) {
      if (syncedSimFairyIds.has(fid)) continue;
      const isShowcase = fid === ID_CENTER_INSPECT_FAIRY || fid === ID_DESK1_SCALE_FAIRY;
      updateFairy(fid, {
        ...(isShowcase || !updateHueOnShowcaseOnly ? { hue: fairySettings.hue } : {}),
        charge: fairySettings.charge,
        health: fairySettings.health,
        wingSpeed: fairySettings.flapSpeed,
      });
    }
  }

  function spawnRandomFairies(countN, { includeShowcase = false } = {}) {
    if (simSettings.enabled) {
      simSettings.enabled = false;
      clearSimManagedEntities();
    }

    for (const cid of activeCrowdIds) {
      removeFairy(cid);
    }
    activeCrowdIds.clear();

    if (!includeShowcase) {
      removeFairy(ID_CENTER_INSPECT_FAIRY);
      removeFairy(ID_DESK1_SCALE_FAIRY);
      fairySettings.showCenterFairy = false;
      fairySettings.showDeskFairy = false;
    }

    const totalN = THREE.MathUtils.clamp(Math.round(Number(countN) || 0), 0, 300);
    let seed = (Date.now() ^ 0x9e3779b9) >>> 0;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296.0;
    };

    for (let i = 0; i < totalN; i++) {
      const fid = CROWD_BASE_ID + i;
      const inHub = i % 2 === 0;
      let px = 0;
      let py = 0;
      let pz = 0;

      if (inHub) {
        const r = 3.5 + Math.sqrt(rand()) * 36.5;
        const phi = rand() * Math.PI * 2.0;
        px = r * Math.sin(phi);
        pz = -r * Math.cos(phi);
        py = 0.18 + rand() * 3.2;
      } else {
        const r = 115.8 + rand() * 3.4;
        const phi = rand() * Math.PI * 2.0;
        px = r * Math.sin(phi);
        pz = -r * Math.cos(phi);
        py = 0.20 + rand() * 2.3;
      }

      spawnFairy(fid, {
        hue: Math.floor(rand() * 360),
        charge: fairySettings.charge,
        health: fairySettings.health,
        position: [px, py, pz],
        yaw: rand() * Math.PI * 2.0,
        wingSpeed: fairySettings.flapSpeed * (0.82 + rand() * 0.36),
        state: 'outside',
      });
      activeCrowdIds.add(fid);
    }
    simOverlayUI?.render(performance.now(), true);
  }

  function clearAllManagedFairies() {
    if (simSettings.enabled) {
      simSettings.enabled = false;
    }
    clearSimManagedEntities();
    for (const fid of getAllFairyIds()) {
      removeFairy(fid);
      removeFairySound(fid);
    }
    activeCrowdIds.clear();
    fairySettings.showCenterFairy = false;
    fairySettings.showDeskFairy = false;
    simOverlayUI?.render(performance.now(), true);
  }

  function toggleFairyXray(explicitVal = undefined) {
    fairySettings.xray = explicitVal !== undefined ? Boolean(explicitVal) : !fairySettings.xray;
    setFairyManagerVisualConfig({ xray: fairySettings.xray });
    perf.renderHud();
    simOverlayUI?.render(performance.now(), true);
  }

  function setControlMode(mode) {
    appState.controlMode = mode === 'fly' ? 'fly' : 'orbit';
    if (appState.controlMode === 'fly') {
      setCameraTrackMode('orbit');
      camTween.active = false;
      camera.up.set(0, 1, 0);
      orbitControls.enabled = false;
      flyEuler.setFromQuaternion(camera.quaternion, 'YXZ');
    } else if (camTrackState.trackMode !== 'first_person') {
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      orbitControls.target.copy(camera.position).addScaledVector(forward, 18);
      orbitControls.enabled = true;
      orbitControls.update();
    }
    simOverlayUI?.render(performance.now(), true);
  }

  function applyCameraView(viewKey, { immediate = false } = {}) {
    const v = CAMERA_VIEWS[viewKey];
    if (!v) return;
    setCameraTrackMode('orbit');
    if (appState.controlMode === 'fly') {
      appState.controlMode = 'orbit';
      orbitControls.enabled = true;
    }

    appState.currentViewKey = v.key;
    appState.currentViewLabel = v.label;

    if (viewKey === 'fairy_closeup') {
      if (simSettings.enabled && sim) {
        const selId = simOverlayUI?.getSelectedFairyId();
        const st = sim.getState();
        const targetId = selId || st.fairies.find((f) => !f.isDead)?.id || st.fairies[0]?.id;
        const det = targetId ? sim.getFairyDetail(targetId) : null;
        if (det) {
          const disp = getFairyDisplayPosition(det.id) || det.pos;
          const s = fairySettings.displayScale;
          const tgt = new THREE.Vector3(disp.x, disp.y + 0.052 * s, disp.z);
          const dist = Math.max(0.42, 0.22 * s);
          const endPos = new THREE.Vector3(disp.x + dist * 0.52, tgt.y + dist * 0.30, disp.z + dist * 0.85);
          startCameraTween(endPos, tgt, { duration: 0.72, immediate });
          simOverlayUI?.render(performance.now(), true);
          return;
        }
      }
      if (!fairySettings.showCenterFairy && getFairyCount() === 0) {
        fairySettings.showCenterFairy = true;
        syncShowcaseFairiesPresence();
      }
      const s = fairySettings.displayScale;
      const centerH = INSPECT_FAIRY_POS.y + 0.052 * s;
      const dist = Math.max(0.18, 0.165 * s);
      startCameraTween(
        new THREE.Vector3(INSPECT_FAIRY_POS.x + dist * 0.14, centerH + 0.012 * s, INSPECT_FAIRY_POS.z + dist),
        new THREE.Vector3(INSPECT_FAIRY_POS.x, centerH, INSPECT_FAIRY_POS.z),
        { duration: 0.72, immediate }
      );
    } else {
      startCameraTween(
        new THREE.Vector3(v.pos[0], v.pos[1], v.pos[2]),
        new THREE.Vector3(v.tgt[0], v.tgt[1], v.tgt[2]),
        { duration: 0.72, immediate }
      );
    }

    simOverlayUI?.render(performance.now(), true);
  }

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (appState.controlMode === 'fly' && e.button === 0) {
      flyDragging = true;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
    }
  });
  window.addEventListener('pointerup', () => {
    flyDragging = false;
  });
  window.addEventListener('pointermove', (e) => {
    if (appState.controlMode !== 'fly' || !flyDragging) return;
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    flyEuler.y -= dx * 0.003;
    flyEuler.x = THREE.MathUtils.clamp(flyEuler.x - dy * 0.003, -Math.PI * 0.48, Math.PI * 0.48);
    camera.quaternion.setFromEuler(flyEuler);
  });

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    // ? 鍵呼叫／關閉鍵盤快捷鍵說明
    if (e.key === '?' || (e.code === 'Slash' && e.shiftKey)) {
      e.preventDefault();
      simOverlayUI?.toggleHelpModal();
      return;
    }
    if (e.repeat) return;

    if (e.code === 'Escape') {
      if (simOverlayUI?.isHelpVisible()) {
        simOverlayUI.setHelpVisible(false);
      } else if (camTrackState.trackMode !== 'orbit') {
        setCameraTrackMode('orbit');
        simOverlayUI?.render(performance.now(), true);
      } else if (simOverlayUI?.getSelection()) {
        simOverlayUI.clearSelection();
      }
      return;
    }

    // D 鍵開關除錯面板（飛行模式中除外，避免與 WASD 右移衝突；或於軌道模式下單鍵 D 觸發）
    if (e.code === 'KeyD' && appState.controlMode !== 'fly') {
      simOverlayUI?.toggleDebugPanel();
      return;
    }
    if (e.code === 'KeyF') {
      setControlMode(appState.controlMode === 'orbit' ? 'fly' : 'orbit');
      return;
    }
    if (e.code === 'KeyX') {
      toggleFairyXray();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (sim) {
        sim.setPaused(!sim.isPaused());
        simOverlayUI?.render(performance.now(), true);
      }
      return;
    }

    // 1–5 預設視角與 0 精靈視角 0.1m（緩動切換）
    if (e.code === 'Digit1') { applyCameraView('birdseye'); return; }
    if (e.code === 'Digit2') { applyCameraView('hub'); return; }
    if (e.code === 'Digit3') { applyCameraView('notch_garden'); return; }
    if (e.code === 'Digit4') { applyCameraView('ring_walk'); return; }
    if (e.code === 'Digit5') { applyCameraView('fairy_closeup'); return; }
    if (e.code === 'Digit0') { applyCameraView('fairy'); return; }

    pressedKeys.add(e.code);
  });

  window.addEventListener('keyup', (e) => {
    pressedKeys.delete(e.code);
  });
  window.addEventListener('blur', () => pressedKeys.clear());

  function applyLightingStyle() {
    sky.setLightingStyle({
      colorTempK: lightingSettings.colorTempK,
      warmthStrength: lightingSettings.warmthStrength,
    });
    worldData?.setWorldLightingStyle({
      colorTempK: lightingSettings.colorTempK,
      warmthStrength: lightingSettings.warmthStrength,
    });
  }

  // 同步追蹤 world.glb + world_markers.json + trees.json + nav.json 實際下載位元組進度（佔總進度 0%–84%）
  let worldProgRatio = 0;
  let navProgRatio = 0;
  const syncAssetLoadingBar = (msg) => {
    const combined = worldProgRatio * 0.90 + navProgRatio * 0.10;
    setLoadingProgress(combined * 0.84, msg);
  };

  const [loadedWorld, navJson] = await Promise.all([
    loadAlbaWorld(scene, {
      onProgress: (ratio, msg) => {
        worldProgRatio = Math.max(worldProgRatio, ratio);
        syncAssetLoadingBar(msg);
      },
    }),
    fetchJsonWithProgress(resolvePublicUrl('nav.json'), 558512, (loaded, tot) => {
      navProgRatio = Math.min(1.0, loaded / Math.max(1, tot));
      syncAssetLoadingBar('正在下載導航網格資料...');
    }),
  ]);
  worldData = loadedWorld;
  worldData.setGlassOpacity(quality.state.glassOpacity);
  applyLightingStyle();

  initFairyMotionColliders(worldData.markersStore.rawColliders, navJson?.floors || [0, 4.5, 9.0, 13.5]);

  const navPlanner = createSimNavigationPlanner(
    navJson,
    worldData.markersStore.rawColliders,
    {
      prewarmOnInit: false,
      maxColdAstarPerFrame: MAX_COLD_ASTAR_PER_FRAME,
      ringProps: worldData.markersStore.ringProps,
      courtProps: worldData.markersStore.courtProps,
    }
  );
  if (navPlanner) {
    setLoadingProgress(0.85, '正在預熱導航路徑快取...');
    await navPlanner.prewarmCoreRoutesAsync({
      budgetMsPerSlice: 12,
      onProgress: (ratio, done, total) => {
        setLoadingProgress(
          0.84 + ratio * 0.16,
          `正在準備導航路徑快取 (${done} / ${total})...`
        );
      },
    });
  }

  initFairyManager(scene, {
    nearDistance: fairySettings.nearDistance,
    midDistance: fairySettings.midDistance,
    maxNearCount: quality.state.recommendedNearFairyCap,
    displayScale: fairySettings.displayScale,
    xray: fairySettings.xray,
    disableNaturalization: fairySettings.disableNaturalization,
    smoothTime: fairySettings.smoothTime,
    tiltStrength: fairySettings.tiltStrength,
    swayStrength: fairySettings.swayStrength,
    wingResponseStrength: fairySettings.wingResponseStrength,
  });

  const usb1Pos = getUsbWorldPosition(1) || new THREE.Vector3(61.312, 1.185, -85.628);
  const desk1Rec = getDeskRecord(1);
  if (desk1Rec) {
    const rightTangent = new THREE.Vector3()
      .crossVectors(desk1Rec.facingDirection, new THREE.Vector3(0, 1, 0))
      .normalize();
    const dPos = usb1Pos
      .clone()
      .addScaledVector(rightTangent, 0.40)
      .addScaledVector(desk1Rec.facingDirection, 0.04);
    dPos.y = 0.755;
    const dYaw = Math.atan2(desk1Rec.facingDirection.x, desk1Rec.facingDirection.z);
    deskFairyPlacement = { pos: [dPos.x, dPos.y, dPos.z], yaw: dYaw };

    const midFocus = usb1Pos.clone().addScaledVector(rightTangent, 0.18);
    midFocus.y = 0.96;
    const camStand = midFocus.clone().addScaledVector(desk1Rec.facingDirection, 1.05);
    camStand.y = 1.06;
    CAMERA_VIEWS.fairy_desk_scale.pos = [camStand.x, camStand.y, camStand.z];
    CAMERA_VIEWS.fairy_desk_scale.tgt = [midFocus.x, midFocus.y, midFocus.z];
  }

  initSoundSystemListeners();
  window.__ALBA_AUDIO__ = SoundEngine;
  updateSoundListener(camera, fairySettings.nearDistance);

  function resolveFairySpeakerWorldPos(fairyId, fallbackPos = null) {
    const rig = fairyId !== null && fairyId !== undefined ? getFairyCameraRigPose(fairyId) : null;
    if (rig?.chestPos) {
      return { x: rig.chestPos.x, y: rig.chestPos.y, z: rig.chestPos.z };
    }
    if (fallbackPos) {
      return {
        x: fallbackPos.x,
        y: fallbackPos.y + 0.044 * fairySettings.displayScale,
        z: fallbackPos.z,
      };
    }
    return { x: 0, y: 0, z: 0 };
  }

  sim = createSimulation({
    preset: simSettings.preset,
    seed: simSettings.seed,
    desks: deskRecords,
    navData: navJson,
    navPlanner,
    colliders: worldData.markersStore.rawColliders,
    ringProps: worldData.markersStore.ringProps,
    courtProps: worldData.markersStore.courtProps,
    useNavigation: simSettings.useNavigation,
    diversityStrength: simSettings.diversityStrength,
    initialFairyCount: simSettings.initialFairyCount,
    activeDeskCount: simSettings.activeDeskCount,
    maxFairies: simSettings.maxFairies,
    spreadInitialAges: simSettings.spreadInitialAges,
    worldDistanceScale: simSettings.worldDistanceScale,
    onEvent: (evt) => {
      // 串接模擬事件至 SoundEngine（birth / death / bond / plugIn / unplug / deskFault / deskDestroyed / deskRestored）
      if (evt.type === 'deskDestroyed') {
        const usbPos = isSoundUnlocked() ? getUsbWorldPosition(evt.deskId) || evt.position : evt.position;
        playDeskDestroyed(usbPos, evt.deskId, evt.ownerId);
      } else if (evt.type === 'deskRestored') {
        setDeskDestroyedMuteState(evt.deskId, false, evt.ownerId);
      } else if (evt.type === 'death') {
        const spPos = isSoundUnlocked() ? resolveFairySpeakerWorldPos(evt.fairyId, evt.position) : evt.position;
        playDeath(spPos, evt.fairyId, evt.deskId);
      } else if (isSoundUnlocked()) {
        if (evt.type === 'birth') {
          const usbPos = getUsbWorldPosition(evt.deskId) || evt.position;
          playBirth(usbPos, evt.deskId);
        } else if (evt.type === 'bond') {
          const fa = _simFairyLookup.get(evt.fairyAId);
          const fb = _simFairyLookup.get(evt.fairyBId);
          const pA = resolveFairySpeakerWorldPos(evt.fairyAId, fa?.pos || evt.position);
          const pB = fb ? resolveFairySpeakerWorldPos(evt.fairyBId, fb.pos) : null;
          const bondKey = `${Math.min(evt.fairyAId, evt.fairyBId)}-${Math.max(evt.fairyAId, evt.fairyBId)}`;
          playBond(pA, pB, bondKey, evt.fairyAId, evt.fairyBId);
        } else if (evt.type === 'plugIn') {
          const usbPos = getUsbWorldPosition(evt.deskId) || evt.position;
          playPlugIn(usbPos, evt.deskId, evt.fairyId);
        } else if (evt.type === 'unplug') {
          const usbPos = getUsbWorldPosition(evt.deskId) || evt.position;
          playUnplug(usbPos, evt.deskId, evt.fairyId);
        } else if (evt.type === 'deskFault') {
          const usbPos = getUsbWorldPosition(evt.deskId) || evt.position;
          playDeskFault(usbPos, evt.deskId);
        }
      }

      const isPlugEvt = evt.type === 'plugIn' || evt.type === 'unplug';
      if (!isPlugEvt && sim.getSpeedMultiplier() <= 20) {
        console.info(`[sim:${evt.type}] D${evt.day.toFixed(2)} ${formatSimEventText(evt)}`);
      }
    },
  });

  const debugViz = createDebugVisualizations(scene, {
    onJumpTopDown: () => {
      setCameraTrackMode('orbit');
      setControlMode('orbit');
      startCameraTween(
        new THREE.Vector3(0.0, 275.0, 42.0),
        new THREE.Vector3(0.0, 0.0, -4.0),
        { duration: 0.75 }
      );
      appState.currentViewKey = 'topdown_heatmap';
      appState.currentViewLabel = '俯視停留熱度圖';
    },
    onClearHeatmap: () => {
      sim?.clearDwellHeatmap?.();
      debugViz.forceRefreshHeatmap(sim);
    },
  });

  function pickEntityAtRay(ray, viewportHeightPx) {
    const fHit = pickFairyByRay(ray, camera, viewportHeightPx);
    const dHit = pickDeskByRay(ray, 260);
    if (fHit && dHit) {
      // 若精靈位於桌機前方或正插於該桌機上，點擊精靈模型優先選中精靈；點擊桌面或螢幕則選中桌機
      if (fHit.distance <= dHit.distance + 0.36) {
        return { type: 'fairy', id: fHit.fairyId, distance: fHit.distance, tier: fHit.tier };
      }
      return { type: 'desk', id: dHit.deskId, distance: dHit.distance };
    }
    if (fHit) {
      return { type: 'fairy', id: fHit.fairyId, distance: fHit.distance, tier: fHit.tier };
    }
    if (dHit) {
      return { type: 'desk', id: dHit.deskId, distance: dHit.distance };
    }
    return null;
  }

  simOverlayUI = createSimulationOverlayUI({
    getSim: () => sim,
    camera,
    rendererDom: renderer.domElement,
    pickEntityAtRay,
    onSelectChange: (sel) => {
      // 取消選取或改選桌機時，自動結束精靈跟隨／第一人稱鏡頭
      if (!sel || sel.type !== 'fairy') {
        if (camTrackState.trackMode !== 'orbit') {
          setCameraTrackMode('orbit');
        }
      } else if (
        (camTrackState.trackMode === 'follow' || camTrackState.trackMode === 'first_person') &&
        camTrackState.targetFairyId !== sel.id
      ) {
        setCameraTrackMode(camTrackState.trackMode, sel.id);
      }
    },
    onFocusPosition: (pos, meta) => focusCameraSmoothlyOnPosition(pos, meta),
    onSetCameraMode: (mode, fid) => setCameraTrackMode(mode, fid),
    getCameraModeState: () => ({
      trackMode: camTrackState.trackMode,
      targetFairyId: camTrackState.targetFairyId,
      followDistance: camTrackState.followDistance,
      followHeight: camTrackState.followHeight,
    }),
    onUpdateFollowParams: ({ distance, heightOffset }) => {
      if (Number.isFinite(distance)) {
        camTrackState.followDistance = THREE.MathUtils.clamp(distance, 0.30, 2.50);
      }
      if (Number.isFinite(heightOffset)) {
        camTrackState.followHeight = THREE.MathUtils.clamp(heightOffset, -0.10, 1.20);
      }
    },
    onTriggerPresetView: (viewKey) => applyCameraView(viewKey),
    onToggleFlyMode: () => setControlMode(appState.controlMode === 'orbit' ? 'fly' : 'orbit'),
    getControlMode: () => appState.controlMode,
    getAppSettings: () => ({
      currentViewKey: appState.currentViewKey,
      qualityPreset: quality.state.preset,
      autoQuality: quality.state.autoQuality,
      isMobileDevice: quality.state.isMobileDevice,
      nearFairyCap: quality.state.recommendedNearFairyCap,
      displayScale: fairySettings.displayScale,
      glassOpacity: quality.state.glassOpacity,
      colorTempK: lightingSettings.colorTempK,
      warmthStrength: lightingSettings.warmthStrength,
      diversityStrength: simSettings.diversityStrength,
      xray: fairySettings.xray,
      showHeatmap: simSettings.showHeatmap,
      showSelectedPath: simSettings.showSelectedPath,
      initialFairyCount: simSettings.initialFairyCount,
      activeDeskCount: simSettings.activeDeskCount,
      maxFairies: simSettings.maxFairies,
      seed: simSettings.seed,
    }),
    onUpdateQuality: (qKey) => {
      quality.applyPreset(qKey, { source: 'manual' });
    },
    onToggleAutoQuality: (enabled) => {
      quality.setAutoQuality(Boolean(enabled));
    },
    onUpdateFairyVisuals: (patch) => {
      Object.assign(fairySettings, patch);
      setFairyManagerVisualConfig(patch);
    },
    onUpdateGlassOpacity: (op) => {
      quality.state.glassOpacity = op;
      worldData.setGlassOpacity(op);
    },
    onUpdateLighting: (patch) => {
      Object.assign(lightingSettings, patch);
      applyLightingStyle();
    },
    onUpdateDiversityStrength: (divVal) => {
      simSettings.diversityStrength = THREE.MathUtils.clamp(Number(divVal) || 0, 0, 1);
      applyAndResetSimulation();
    },
    onUpdateFlightStyle: (patch) => {
      Object.assign(fairySettings, patch);
      setFairyManagerVisualConfig(patch);
    },
    onSelectScalePreset: selectScalePresetAndReset,
    onApplyCustomSimReset: ({ initialFairyCount, activeDeskCount, maxFairies, seed }) => {
      simSettings.initialFairyCount = initialFairyCount;
      simSettings.activeDeskCount = activeDeskCount;
      simSettings.maxFairies = maxFairies;
      simSettings.seed = seed;
      applyAndResetSimulation();
    },
    onToggleNavigation: (checked) => {
      simSettings.useNavigation = Boolean(checked);
      sim?.setUseNavigation(simSettings.useNavigation);
      simOverlayUI?.render(performance.now(), true);
    },
    onToggleSpreadInitialAges: (checked) => {
      simSettings.spreadInitialAges = Boolean(checked);
      applyAndResetSimulation();
    },
    onChangeWorldDistanceScale: (scaleVal) => {
      simSettings.worldDistanceScale = THREE.MathUtils.clamp(
        Number(scaleVal) || WORLD_DISTANCE_SCALE,
        WORLD_DISTANCE_SCALE_MIN,
        WORLD_DISTANCE_SCALE_MAX
      );
      applyAndResetSimulation();
    },
    onToggleHeatmap: (checked) => {
      simSettings.showHeatmap = Boolean(checked);
      if (checked) debugViz.forceRefreshHeatmap(sim);
    },
    onToggleSelectedPath: (checked) => {
      simSettings.showSelectedPath = Boolean(checked);
    },
    onToggleXray: (checked) => toggleFairyXray(checked),
    onCaptureSnapshot: () => perf.captureSnapshot(),
    onSpawnStressCrowd: (n) => spawnRandomFairies(n, { includeShowcase: false }),
    onClearAllFairies: () => clearAllManagedFairies(),
    onUpdateAdvancedRender: (patch) => {
      if (patch.syncSkyWithSim !== undefined) simSettings.syncSkyWithSim = patch.syncSkyWithSim;
      if (patch.bloom !== undefined) {
        quality.state.bloom = patch.bloom;
        quality.syncBloom();
      }
      if (patch.fogEnabled !== undefined) {
        sky.setFogEnabled(patch.fogEnabled);
      }
      if (patch.globalShadow !== undefined) {
        quality.state.globalShadow = patch.globalShadow;
      }
    },
  });

  syncSimStateToVisuals(0);
  syncShowcaseFairiesPresence();
  applyCameraView('lobe1_sim', { immediate: true });
  simOverlayUI.render(performance.now(), true);

  perf.setWorldLoadStats(worldData.loadStats);
  if (worldData.warnings.length > 0) {
    console.warn('[viewer] 載入期間捕捉到的警告:', worldData.warnings);
  }

  if (elOverlay) {
    elOverlay.classList.add('hidden');
  }

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    quality.syncViewportSize();
  });

  const _audioPerfWindow = { sumMs: 0, maxMs: 0, frames: 0, lastAvgMs: 0, lastMaxMs: 0, lastDispOnlyMs: 0 };

  function syncSimContinuousAudio() {
    updateSoundListener(camera, fairySettings.nearDistance);
    const nearEntries = getNearTierAudioEntries();

    if (simSettings.enabled && sim) {
      syncDestroyedDesksAndMutedFairies(_destroyedDesksSet, _mutedFairiesSet);
    }

    updateSoundNearFairies(nearEntries);
    if (!isSoundUnlocked() || nearEntries.length === 0) return;

    const isSimActive = Boolean(simSettings.enabled && sim);
    const isPaused = isSimActive ? sim.isPaused() : false;
    const isDaytime = isSimActive ? _cachedSimDaytime : true;

    for (let i = 0; i < nearEntries.length; i++) {
      const e = nearEntries[i];
      const sf = isSimActive ? _simFairyLookup.get(e.id) : null;
      if (sf && sf.isDead) {
        removeFairySound(e.id);
        continue;
      }

      const deskId = sf ? sf.homeDeskId : null;
      if (e.state === 'resting') {
        restUpdate(e.id, e.speakerPos, !isPaused, deskId);
        wingUpdate(e.id, e.speakerPos, 0.22, 0, isPaused ? 'off' : 'standby', e.wingClock);
        chargeUpdate(e.id, e.speakerPos, 0);
      } else {
        restUpdate(e.id, e.speakerPos, false, deskId);
        const flapRate = 0.36 * Math.max(0.35, e.dynamicWingSpeed || 1.0);
        const mappedSpeed = isPaused ? 0 : e.speedMps * 2.1;
        wingUpdate(e.id, e.speakerPos, flapRate, mappedSpeed, isPaused ? 'standby' : 'fly', e.wingClock);

        const isSunCharging = Boolean(
          !isPaused &&
            sf &&
            !sf.isDead &&
            sf.usbState === 'OUTSIDE' &&
            isDaytime &&
            sf._isOutdoor &&
            sf.charge < sf.health - 1e-4
        );
        chargeUpdate(e.id, e.speakerPos, isSunCharging ? SIM_CONFIG.sunlightChargePerSecond : 0);
      }
    }
  }
  const moveFwd = new THREE.Vector3();
  const moveRight = new THREE.Vector3();
  const moveVec = new THREE.Vector3();
  const _desiredCamPos = new THREE.Vector3();
  const _lookMat = new THREE.Matrix4();
  const _targetQuat = new THREE.Quaternion();
  let prevTime = performance.now();
  let isTabHidden = Boolean(typeof document !== 'undefined' && document.hidden);
  const tabVisibilityStats = {
    hideCount: 0,
    resumeCount: 0,
    lastHiddenDurationMs: 0,
    hiddenAtMs: 0,
    stepsOnFirstResumeFrame: null,
  };
  let awaitingFirstResumeFrame = false;

  function handleTabVisibilityChange(hiddenFlag) {
    const nextHidden = Boolean(hiddenFlag);
    if (nextHidden === isTabHidden) return;
    isTabHidden = nextHidden;

    if (isTabHidden) {
      tabVisibilityStats.hideCount += 1;
      tabVisibilityStats.hiddenAtMs = performance.now();
      pressedKeys.clear();
      simSubTickAccumSec = 0;
      sim?.clearAccumulator?.();
      setSoundBackgroundSuspended(true);
    } else {
      const now = performance.now();
      if (tabVisibilityStats.hiddenAtMs > 0) {
        tabVisibilityStats.lastHiddenDurationMs = Number((now - tabVisibilityStats.hiddenAtMs).toFixed(1));
      }
      tabVisibilityStats.resumeCount += 1;
      prevTime = now;
      simSubTickAccumSec = 0;
      sim?.clearAccumulator?.();
      perf.notifyResumeFromBackground();
      quality.notifyResumeGrace(2.5);
      setSoundBackgroundSuspended(false);
      awaitingFirstResumeFrame = true;
    }
  }

  document.addEventListener('visibilitychange', () => {
    handleTabVisibilityChange(document.hidden);
  });

  function updateCameraTrackingAndTween(dt) {
    // A. 第一人稱視角：從精靈雙眼位置看出去，平滑跟隨精靈朝向與俯仰
    if (camTrackState.trackMode === 'first_person' && camTrackState.targetFairyId !== null) {
      const rig = getFairyCameraRigPose(camTrackState.targetFairyId);
      if (!rig) {
        setCameraTrackMode('orbit');
      } else {
        const posAlpha = camTrackState.fpInitialized ? 1.0 - Math.exp(-dt * 22.0) : 1.0;
        const rotAlpha = camTrackState.fpInitialized ? 1.0 - Math.exp(-dt * 16.0) : 1.0;
        camera.position.lerp(rig.eyePos, posAlpha);
        _lookMat.lookAt(rig.eyePos, rig.eyeLookAt, rig.eyeUp);
        _targetQuat.setFromRotationMatrix(_lookMat);
        camTrackState.fpQuat.slerp(_targetQuat, rotAlpha);
        if (!camTrackState.fpInitialized) {
          camTrackState.fpQuat.copy(_targetQuat);
          camTrackState.fpInitialized = true;
        }
        camera.quaternion.copy(camTrackState.fpQuat);
        return;
      }
    }

    // B. 跟隨視角：平滑跟隨選取精靈，預設 0.80m 外、略高於精靈 (+0.28m)，距離與高度可調
    if (camTrackState.trackMode === 'follow' && camTrackState.targetFairyId !== null) {
      const rig = getFairyCameraRigPose(camTrackState.targetFairyId);
      if (!rig) {
        setCameraTrackMode('orbit');
      } else {
        if (!camTrackState.hasSmoothedTarget) {
          camTrackState.smoothedTarget.copy(rig.chestPos);
          camTrackState.hasSmoothedTarget = true;
        } else {
          const tgtAlpha = 1.0 - Math.exp(-dt * 10.5);
          camTrackState.smoothedTarget.lerp(rig.chestPos, tgtAlpha);
        }

        if (userDraggingOrbit) {
          // 使用者正拖曳旋轉時，僅同步平移相機與軌道目標，不搶旋轉角度
          const delta = _desiredCamPos.subVectors(camTrackState.smoothedTarget, orbitControls.target);
          camera.position.add(delta);
          orbitControls.target.copy(camTrackState.smoothedTarget);
          orbitControls.update();
        } else {
          const azim = rig.displayYaw + Math.PI + camTrackState.followAzimuthOffset;
          _desiredCamPos.set(
            camTrackState.smoothedTarget.x + Math.sin(azim) * camTrackState.followDistance,
            camTrackState.smoothedTarget.y + camTrackState.followHeight,
            camTrackState.smoothedTarget.z + Math.cos(azim) * camTrackState.followDistance
          );
          const camAlpha = 1.0 - Math.exp(-dt * 7.5);
          camera.position.lerp(_desiredCamPos, camAlpha);
          orbitControls.target.copy(camTrackState.smoothedTarget);
          orbitControls.update();
        }
        return;
      }
    }

    // C. 鏡頭緩動切換（預設視角 1–5、點擊事件、定位精靈／桌機）
    if (camTween.active) {
      camTween.elapsed += dt;
      const u = Math.min(1.0, camTween.elapsed / Math.max(0.05, camTween.duration));
      const e = easeInOutCubic(u);
      camera.position.lerpVectors(camTween.startPos, camTween.endPos, e);
      orbitControls.target.lerpVectors(camTween.startTgt, camTween.endTgt, e);
      if (orbitControls.enabled) {
        orbitControls.update();
      } else {
        camera.lookAt(orbitControls.target);
      }
      if (u >= 1.0) {
        camTween.active = false;
      }
      return;
    }

    if (orbitControls.enabled) {
      orbitControls.update();
    }
  }

  function animate(now) {
    requestAnimationFrame(animate);
    if (isTabHidden || document.hidden) {
      prevTime = now;
      return;
    }
    const dt = Math.min((now - prevTime) / 1000, 0.1);
    prevTime = now;

    // 飛行模式 WASD + QE 移動
    if (appState.controlMode === 'fly') {
      const mf = (pressedKeys.has('KeyW') ? 1 : 0) - (pressedKeys.has('KeyS') ? 1 : 0);
      const mr = (pressedKeys.has('KeyD') ? 1 : 0) - (pressedKeys.has('KeyA') ? 1 : 0);
      const mu = (pressedKeys.has('KeyE') ? 1 : 0) - (pressedKeys.has('KeyQ') ? 1 : 0);

      if (mf !== 0 || mr !== 0 || mu !== 0) {
        const sprint = pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight') ? 3.0 : 1.0;
        const spd = appState.flySpeed * sprint * dt;
        camera.getWorldDirection(moveFwd);
        moveRight.crossVectors(moveFwd, camera.up).normalize();
        moveVec
          .set(0, 0, 0)
          .addScaledVector(moveFwd, mf * spd)
          .addScaledVector(moveRight, mr * spd)
          .addScaledVector(camera.up, mu * spd);
        camera.position.add(moveVec);
      }
    }

    // 1. 固定步長推進規則模擬
    let simTickMs = 0;
    let stepsRun = 0;
    if (simSettings.enabled && sim) {
      if (!sim.isPaused()) {
        simSubTickAccumSec += Math.min(dt, 0.034) * sim.getSpeedMultiplier();
      }
      const tSim0 = performance.now();
      stepsRun = sim.stepSimulation(dt);
      simTickMs = performance.now() - tSim0;
      if (awaitingFirstResumeFrame) {
        tabVisibilityStats.stepsOnFirstResumeFrame = stepsRun;
        awaitingFirstResumeFrame = false;
      }
      if (stepsRun > 0) {
        simSubTickAccumSec = Math.max(0, simSubTickAccumSec - stepsRun * FIXED_SIM_STEP_SEC);
        if (simSubTickAccumSec > FIXED_SIM_STEP_SEC * 2.0) {
          simSubTickAccumSec %= FIXED_SIM_STEP_SEC;
        }
      }
    }

    // 2. 同步模擬狀態至顯示層、更新顯示姿態與距離分級切換
    const tDisp0 = performance.now();
    if (simSettings.enabled && sim) {
      syncSimStateToVisuals(now * 0.001, { recordStepSnapshot: stepsRun > 0 });
    }
    const subTickAlpha =
      simSettings.enabled && sim && !sim.isPaused()
        ? Math.min(1.0, simSubTickAccumSec / FIXED_SIM_STEP_SEC)
        : 1.0;
    tickFairies(dt, camera, {
      subTickAlpha,
      simSpeedMultiplier: simSettings.enabled && sim ? sim.getSpeedMultiplier() : 1.0,
      isSimDriven: Boolean(simSettings.enabled && sim),
    });
    const dispUpdateMs = performance.now() - tDisp0;

    // 3. 更新平滑鏡頭緩動、跟隨鏡頭或第一人稱眼睛視角（緊接在精靈最新顯示位置更新之後，零延遲抖動）
    updateCameraTrackingAndTween(dt);

    // 4. 更新 3D 相機聆聽者與近級精靈（最多 8 隻）持續合成音
    const tAudio0 = performance.now();
    syncSimContinuousAudio();
    const audioUpdateMs = performance.now() - tAudio0;
    _audioPerfWindow.sumMs += audioUpdateMs;
    if (audioUpdateMs > _audioPerfWindow.maxMs) _audioPerfWindow.maxMs = audioUpdateMs;
    _audioPerfWindow.frames += 1;
    _audioPerfWindow.lastDispOnlyMs = dispUpdateMs;
    if (_audioPerfWindow.frames >= 30) {
      _audioPerfWindow.lastAvgMs = _audioPerfWindow.sumMs / _audioPerfWindow.frames;
      _audioPerfWindow.lastMaxMs = _audioPerfWindow.maxMs;
      _audioPerfWindow.sumMs = 0;
      _audioPerfWindow.maxMs = 0;
      _audioPerfWindow.frames = 0;
    }

    if (simSettings.enabled && sim) {
      simOverlayUI.render(now, false);
    }

    const selDeskId = simOverlayUI?.getSelectedDeskId();
    debugViz.update(now * 0.001, simSettings.enabled ? sim : null, simOverlayUI?.getSelectedFairyId(), {
      selectedDeskRecord: selDeskId ? getDeskRecord(selDeskId) : null,
      showHeatmap: simSettings.showHeatmap,
      showSelectedPath: simSettings.showSelectedPath && camTrackState.trackMode === 'orbit',
      displayScale: fairySettings.displayScale,
      getFairyDisplayPos: getFairyDisplayPosition,
    });

    sky.syncToCamera(camera, { globalShadow: quality.state.globalShadow });
    worldData.updateTransparentSortOrder(camera.position);
    worldData.updateLightPool(camera.position, quality.state.lightPoolCount, sky.state.nightFactor);

    renderer.info.reset();
    if (quality.state.bloom) {
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
    perf.endFrame(now, simTickMs, dispUpdateMs + audioUpdateMs);
    quality.tickAutoQuality(dt, perf.latest.fps);
  }

  requestAnimationFrame(animate);

  window.__ALBA_BENCH__ = {
    soundEngine: SoundEngine,
    qualityManager: quality,
    simulateTabVisibility: handleTabVisibilityChange,
    getTabVisibilityStats: () => ({ ...tabVisibilityStats, isTabHidden }),
    getAudioTimingStats: () => ({
      audioAvgMs: Number(_audioPerfWindow.lastAvgMs.toFixed(3)),
      audioMaxMs: Number(_audioPerfWindow.lastMaxMs.toFixed(3)),
      dispOnlyMs: Number(_audioPerfWindow.lastDispOnlyMs.toFixed(3)),
    }),
    views: CAMERA_VIEWS,
    qualities: QUALITY_PRESETS,
    scalePresets: SIM_SCALE_PRESETS,
    scene,
    camera,
    orbitControls,
    sim,
    navPlanner,
    debugViz,
    simSettings,
    simOverlayUI,
    camTrackState,
    setCameraTrackMode,
    focusCameraSmoothlyOnPosition,
    pickEntityAtRay,
    selectScalePresetAndReset,
    applyAndResetSimulation,
    fairySettings,
    lightingSettings,
    sky,
    applySkyPreset: (modeKey) => {
      simSettings.syncSkyWithSim = false;
      sky.applyPreset(modeKey);
      simOverlayUI?.render(performance.now(), true);
    },
    setLightingStyle: (patch = {}) => {
      Object.assign(lightingSettings, patch);
      applyLightingStyle();
      simOverlayUI?.render(performance.now(), true);
    },
    setFlightStyle: (patch = {}) => {
      Object.assign(fairySettings, patch);
      setFairyManagerVisualConfig(patch);
      simOverlayUI?.render(performance.now(), true);
    },
    fairyManagerApi: {
      spawnFairy,
      updateFairy,
      removeFairy,
      getFairyCount,
      getFairyPosition,
      getFairyDisplayPosition,
      getFairyMotionTelemetry,
      pickFairyByRay,
      getFairyCameraRigPose,
      tickFairies,
      getFairyManagerStats,
      setFairyManagerVisualConfig,
    },
    spawnRandomFairies,
    clearAllManagedFairies,
    syncShowcaseFairiesPresence,
    setFairySettings: (patch) => {
      Object.assign(fairySettings, patch);
      setFairyManagerVisualConfig(patch);
      applyAppearanceToManagedFairies({ updateHueOnShowcaseOnly: true });
      simOverlayUI?.render(performance.now(), true);
    },
    toggleFairyXray,
    applyView: (viewKey, opts) => applyCameraView(viewKey, opts),
    applyQuality: (qKey, opts = { source: 'manual' }) => {
      quality.applyPreset(qKey, opts);
      simOverlayUI?.render(performance.now(), true);
    },
    setGlassOpacity: (op) => {
      quality.state.glassOpacity = op;
      worldData.setGlassOpacity(op);
      simOverlayUI?.render(performance.now(), true);
    },
    setGlobalShadow: (flag) => {
      quality.state.globalShadow = Boolean(flag);
      simOverlayUI?.render(performance.now(), true);
    },
    desksApi: {
      deskIndex,
      deskRecords,
      setDeskLedColor,
      setDeskVisible,
      setDeskState,
      getDeskWorldPosition,
      getUsbWorldPosition,
      getDeskRecord,
      pickDeskByRay,
    },
    markersStore: worldData.markersStore,
    captureSnapshot: () => perf.captureSnapshot(),
    analyzeCategories: () => perf.analyzeDrawCallsByCategory(),
    getMemoryBreakdown: () => perf.getGpuAndHeapBreakdown(),
    getLoadStats: () => worldData.loadStats,
    getWarnings: () => worldData.warnings,
  };
}

initApp().catch((err) => {
  showFatalError(err);
});
