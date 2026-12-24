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
  setForcedNearFairyId,
  getForcedNearFairyId,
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
  silenceAllContinuousTracks,
  playPilotStateChangeCue,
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
  playFactUnlockHint,
  playFinalDoorOpenSound,
  removeFairy as removeFairySound,
  isSoundUnlocked,
  setSoundBackgroundSuspended,
} from './sound.js';
import {
  createLocalWorldAuthority,
  SIM_SCALE_PRESETS,
  FIXED_SIM_STEP_SEC,
  FLOOR_CRUISE_OFFSET_M,
  DEFAULT_USE_NAVIGATION,
  DEFAULT_BEHAVIOR_DIVERSITY,
  WORLD_DISTANCE_SCALE,
  WORLD_DISTANCE_SCALE_MIN,
  WORLD_DISTANCE_SCALE_MAX,
  MAX_COLD_ASTAR_PER_FRAME,
  SIM_CONFIG,
  mapUsbStateToManagerState,
} from './worldAuthority.js';
import { createSimNavigationPlanner } from './nav/simNav.js';
import { createSimulationOverlayUI, formatSimEventText } from './simGui.js';
import { createStoryReaderUI } from './storyReader.js';
import { createClueBoardUI } from './clueBoard.js';
import { createNorthGateSystem } from './northGate.js';
import {
  STORIES_INDEX_PATH,
  buildStoryCorpus,
  createInvestigationTracker,
} from './investigation.js';
import {
  triggerDownloadSaveJson,
  migrateSaveRecord,
  readInvestigationFromIDB,
  probeStorageAvailability,
  writeInvestigationToIDB,
  clearInvestigationFromIDB,
} from './storage.js';
import { createDebugVisualizations } from './debugViz.js';
import { createIntroUI } from './intro.js';
import { createSettingsStore } from './settings.js';
import { showToast } from './toast.js';
import './panel.css';
import './mobile.css';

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

// 載入失敗後停止更新進度文字，避免並行中的下載進度蓋掉錯誤標題
let loadingFailed = false;
let introUI = null;

function setLoadingProgress(ratio, detailText) {
  if (loadingFailed) return;
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  if (elBarFill) elBarFill.style.width = `${pct}%`;
  introUI?.setProgress(pct);
  if (detailText && elDetail) elDetail.textContent = detailText;
}

function showFatalError(err) {
  // 完整錯誤與堆疊只寫到 console，畫面只顯示簡短中文
  console.error('[viewer] 載入失敗:', err);
  loadingFailed = true;
  if (elOverlay) elOverlay.classList.remove('hidden');
  if (elDetail) {
    elDetail.textContent = '世界資料載入失敗，請重新整理頁面';
    elDetail.style.fontWeight = '600';
    elDetail.style.color = '#18181b';
  }
  const barTrack = elOverlay?.querySelector('.bar-track');
  if (barTrack) barTrack.style.display = 'none';
  if (elError) {
    elError.style.display = 'block';
    elError.style.background = 'none';
    elError.style.border = 'none';
    elError.style.padding = '0';
    elError.style.marginTop = '4px';
    elError.style.color = '#71717a';
    elError.style.fontSize = '11.5px';
    elError.style.textAlign = 'center';
    elError.textContent = '若持續發生，請確認瀏覽器支援 WebGL';
  }
}

/**
 * WebGL 完全不可用（無 webgl2 也無 webgl，或建立渲染器失敗）時的簡短中文提示
 */
function showWebGLUnavailableNotice(err = null) {
  if (err) console.error('[viewer] WebGL 無法使用:', err);
  loadingFailed = true;
  if (elOverlay) elOverlay.classList.remove('hidden');
  const card = elOverlay?.querySelector('.loader-card');
  if (card) {
    card.innerHTML = `
      <div style="font-size:15px;font-weight:600;color:#18181b;text-align:center;">這個瀏覽器無法顯示 3D 世界</div>
      <div style="font-size:11.5px;color:#71717a;text-align:center;margin-top:6px;">請改用最新版 Chrome、Safari、Edge 或 Firefox，並開啟硬體加速</div>
    `;
  }
}

function isAnyWebGLAvailable() {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl'));
  } catch (_) {
    return false;
  }
}

// 儲存空間不可用時的一次性淡色提示（5 秒後淡出；可用時完全不顯示）
let storageHintShown = false;
function showStorageUnavailableHint() {
  if (storageHintShown) return;
  storageHintShown = true;
  showToast('此模式無法儲存進度，重新整理後會重頭開始', 5000);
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
  // 啟動時即開始偵測儲存空間（不阻擋載入），遊戲畫面出現後再決定是否提示
  const storageProbePromise = probeStorageAvailability().catch(() => ({ allAvailable: false }));

  if (!isAnyWebGLAvailable()) {
    showWebGLUnavailableNotice();
    return;
  }
  if (!checkWebGL2Support()) {
    showWebGL2UnsupportedNotice();
    return;
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    showWebGLUnavailableNotice(err);
    return;
  }
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.info.autoReset = false;
  // iOS Safari 會忽略 viewport 的縮放限制，雙指手勢另外擋下（場景縮放由 OrbitControls 處理）
  document.addEventListener('gesturestart', (e) => e.preventDefault());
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

  const userSettings = createSettingsStore();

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

  // 規則模擬設定（除錯線 showSelectedPath 預設關閉）
  const simSettings = {
    enabled: true,
    useNavigation: DEFAULT_USE_NAVIGATION,
    diversityStrength: DEFAULT_BEHAVIOR_DIVERSITY,
    showHeatmap: false,
    showSelectedPath: false,
    syncSkyWithSim: true,
    preset: userSettings.get('worldSize'),
    seed: 20261221,
    spreadInitialAges: true,
    worldDistanceScale: WORLD_DISTANCE_SCALE,
    initialFairyCount: SIM_SCALE_PRESETS[userSettings.get('worldSize')].initialFairyCount,
    activeDeskCount: SIM_SCALE_PRESETS[userSettings.get('worldSize')].activeDeskCount,
    maxFairies: SIM_SCALE_PRESETS[userSettings.get('worldSize')].maxFairies,
  };

  // 第 5 項：解謎模式設定（預設關閉，持久化於本機存檔與 localStorage）
  const PUZZLE_STORAGE_KEY = 'aera_puzzle_mode_v1';
  const puzzleSettings = {
    enabled: false,
    speedMultiplier: 3.0,
    directReadEnabled: true,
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
  let storyReader = null;
  // 開場畫面／主選單狀態：worldEntered 之前的世界只是背景，不存檔
  const introState = {
    worldEntered: false,
    pendingSave: null,
    pausedBeforeMenu: false,
    savedCamera: null,
    camAngle: Math.atan2(CAMERA_VIEWS.birdseye.pos[0], CAMERA_VIEWS.birdseye.pos[2]),
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? { matches: false },
    markEntered: null,
  };
  const firstEntryPromise = new Promise((resolve) => {
    introState.markEntered = resolve;
  });
  let clueBoard = null;
  let northGate = null;
  let investigation = null;
  const urlParams = new URLSearchParams(window.location.search);
  const disableAutoSaveByUrl = urlParams.get('nosave') === '1';
  if (!disableAutoSaveByUrl) {
    try {
      const rawPuz = window.localStorage?.getItem(PUZZLE_STORAGE_KEY);
      if (rawPuz) {
        const parsedPuz = JSON.parse(rawPuz);
        if (parsedPuz && typeof parsedPuz === 'object') {
          if (typeof parsedPuz.enabled === 'boolean') puzzleSettings.enabled = parsedPuz.enabled;
          if (Number.isFinite(Number(parsedPuz.speedMultiplier))) {
            puzzleSettings.speedMultiplier = THREE.MathUtils.clamp(Number(parsedPuz.speedMultiplier), 1.0, 6.0);
          }
          if (typeof parsedPuz.directReadEnabled === 'boolean') {
            puzzleSettings.directReadEnabled = parsedPuz.directReadEnabled;
          }
        }
      }
    } catch (_) {}
  }

  function persistPuzzleSettingsLocal() {
    if (disableAutoSaveByUrl) return;
    try {
      window.localStorage?.setItem(PUZZLE_STORAGE_KEY, JSON.stringify(puzzleSettings));
    } catch (_) {}
  }

  function isFullBlockingModalOpen() {
    return Boolean(
      clueBoard?.isOpen?.() ||
        northGate?.isKeypadOpen?.() ||
        introUI?.isOpen()
    );
  }

  function isCameraLockedByModal() {
    return Boolean(storyReader?.isOpen?.() || isFullBlockingModalOpen());
  }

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
  // 套用已儲存的畫質；沒有儲存時桌面依裝置自動判斷，觸控裝置為「低」（關閉泛光與陰影）
  function applyQualityChoice(choice) {
    if (QUALITY_PRESETS[choice]) quality.applyPreset(choice, { source: 'manual' });
    else quality.setAutoQuality(true);
  }
  quality.applyCurrentSettings();
  if (userSettings.get('quality') !== 'auto') applyQualityChoice(userSettings.get('quality'));

  // 聲音設定跨世界保留（M 鍵、面板滑桿與開場畫面都經由同一個通知寫回）
  SoundEngine.setSoundMuted(userSettings.get('muted'));
  SoundEngine.setMasterSoundVolume(userSettings.get('volume'));
  SoundEngine.onSoundStateChange(() => {
    userSettings.update({
      muted: SoundEngine.isSoundMuted(),
      volume: SoundEngine.getMasterSoundVolume(),
    });
  });

  // 畫布與相機比例同步。必須在載入世界之前註冊：載入期間改變視窗大小（關閉開發者工具、進出全螢幕）
  // 若漏掉事件，畫布會停在舊寬度，右側留白。每幀另外比對一次，涵蓋沒有發出 resize 的情況（如像素比改變）。
  const viewportSeen = { w: 0, h: 0, dpr: 0 };
  function syncViewport() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = window.devicePixelRatio;
    if (w === viewportSeen.w && h === viewportSeen.h && dpr === viewportSeen.dpr) return;
    if (w < 1 || h < 1) return;
    Object.assign(viewportSeen, { w, h, dpr });
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    quality.syncViewportSize();
  }
  syncViewport();
  window.addEventListener('resize', syncViewport);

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

  // 畫質與聲音狀態就緒後立刻蓋上開場畫面，使用者可在世界載入期間先看故事
  introUI = createIntroUI({
    onEnter: (choice) => enterFromIntro(choice),
    onContinue: () => continueFromIntro(),
    onSettingChange: (key, value) => {
      if (key === 'quality') applyQualityChoice(value);
      if (key === 'muted') SoundEngine.setSoundMuted(value);
      userSettings.update({ [key]: value });
    },
    getStatus: () => getIntroStatus(),
  });
  introUI.showFirst();
  elOverlay?.classList.add('hidden');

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

  // 操控一隻精靈（Pilot Mode）鏡頭與操作狀態（預設第三人稱跟隨，V 鍵切換第一人稱；C 鍵僅於觀察模式進入操控）
  // 精靈顯示高度約 0.8 m（10 cm × 8），5.7 m 處約佔畫面高度 15%
  const PILOT_CAM_DIST = { initial: 5.7, min: 0.4, max: 12.0 };
  // 手機直向時精靈中心在畫面上的位置（0 = 頂端，1 = 底端）
  const PORTRAIT_FAIRY_SCREEN_Y = 0.66;

  const pilotState = {
    active: false,
    fairyId: null,
    viewMode: 'third_person', // 'third_person' | 'first_person'
    markedDeskId: null,
    proximityReaderDeskId: null,
    camYaw: 0,
    camPitch: -0.22,
    camDist: PILOT_CAM_DIST.initial,
    lastLookMs: -1e9, // 使用者上次手動轉視角的時間，之後短時間內不自動轉鏡頭
    openYawTarget: null,
    lastOpenYawCheckMs: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    smoothedTarget: new THREE.Vector3(),
    hasTarget: false,
    // 0.6s 進入拉近與放開返回原自由相機座標紀錄
    savedFreeCamPos: new THREE.Vector3(),
    savedFreeCamTarget: new THREE.Vector3(),
    hasSavedFreeCam: false,
    enterStartPos: new THREE.Vector3(),
    enterStartTarget: new THREE.Vector3(),
    enterElapsed: 0.6,
    enterDuration: 0.6,
    lastEffectiveCamDist: PILOT_CAM_DIST.initial,
  };

  const touchMoveState = {
    joyX: 0,
    joyZ: 0,
    vertY: 0,
    active: false,
  };

  // 操控模式單次門檻提示音邊緣狀態（僅於向下跨越 25% / 10% / 0% 時播放一次，絕不重複逼逼響）
  const pilotCueState = {
    fairyId: null,
    warned25: false,
    warned10: false,
    warnedZero: false,
  };

  function exitPlayerControl({ silent = false, skipSimRelease = false } = {}) {
    if (!pilotState.active && (!sim || sim.getControlledFairyId() === null)) return;
    const prevId = pilotState.fairyId ?? sim?.getControlledFairyId();
    pilotState.active = false;
    pilotState.fairyId = null;
    pilotState.dragging = false;
    pilotState.hasTarget = false;
    pilotState.proximityReaderDeskId = null;
    touchMoveState.joyX = 0;
    touchMoveState.joyZ = 0;
    touchMoveState.vertY = 0;
    touchMoveState.active = false;

    setFirstPersonHiddenFairyId(null);
    setForcedNearFairyId(null);
    if (!skipSimRelease) {
      sim?.releaseController(prevId);
    }

    camera.up.set(0, 1, 0);
    orbitControls.enabled = appState.controlMode === 'orbit';
    appState.currentViewKey = 'orbit_observe';
    appState.currentViewLabel = '觀察模式';

    // 0.6 秒內平滑回到原本的自由相機位置與目標
    if (pilotState.hasSavedFreeCam) {
      startCameraTween(
        pilotState.savedFreeCamPos.clone(),
        pilotState.savedFreeCamTarget.clone(),
        { duration: 0.60 }
      );
      pilotState.hasSavedFreeCam = false;
    } else {
      const rig = prevId ? getFairyCameraRigPose(prevId) : null;
      const tgtVec = rig ? rig.chestPos.clone() : orbitControls.target.clone();
      const backAzim = pilotState.camYaw + Math.PI;
      const endCam = new THREE.Vector3(
        tgtVec.x + Math.sin(backAzim) * 1.45,
        Math.max(0.25, tgtVec.y + 0.55),
        tgtVec.z + Math.cos(backAzim) * 1.45
      );
      startCameraTween(endCam, tgtVec, { duration: 0.60 });
    }
    if (!silent) {
      simOverlayUI?.render(performance.now(), true);
    }
  }

  function enterPlayerControl(fairyId) {
    if (!sim) return { ok: false };
    const wasAlreadyPiloting = pilotState.active;
    if (!wasAlreadyPiloting) {
      pilotState.savedFreeCamPos.copy(camera.position);
      pilotState.savedFreeCamTarget.copy(orbitControls.target);
      pilotState.hasSavedFreeCam = true;
    }

    const res = sim.setController(fairyId, 'local');
    if (!res?.ok) return res;

    if (appState.controlMode === 'fly') {
      setControlMode('orbit');
    }
    setCameraTrackMode('orbit');
    camTween.active = false;
    orbitControls.enabled = false;

    const detail = sim.getFairyDetail(res.fairyId);
    const rig = getFairyCameraRigPose(res.fairyId);
    pilotState.enterStartPos.copy(camera.position);
    pilotState.enterStartTarget.copy(orbitControls.target);
    pilotState.enterElapsed = 0.0;
    pilotState.enterDuration = 0.60;

    pilotState.active = true;
    pilotState.fairyId = res.fairyId;
    pilotState.viewMode = 'third_person';
    pilotState.camYaw = rig ? rig.displayYaw : (detail?.facingYaw ?? 0);
    pilotState.camPitch = -0.22;
    pilotState.camDist = PILOT_CAM_DIST.initial;
    pilotState.lastLookMs = -1e9;
    pilotState.openYawTarget = null;
    // 剛生成時背後常是桌機或牆，直接從最近的開闊方向取景
    if (rig) pilotState.camYaw = findOpenCamYaw(rig.chestPos, pilotState.camYaw);
    pilotState.dragging = false;
    pilotState.hasTarget = false;
    pilotState.proximityReaderDeskId = null;
    const initCharge = Number(detail?.charge ?? 100);
    pilotCueState.fairyId = res.fairyId;
    pilotCueState.warned25 = initCharge < 25.0;
    pilotCueState.warned10 = initCharge < 10.0;
    pilotCueState.warnedZero = initCharge <= 0.0001;
    silenceAllContinuousTracks();
    setFirstPersonHiddenFairyId(null);
    setForcedNearFairyId(res.fairyId);

    appState.currentViewKey = 'pilot_fairy';
    appState.currentViewLabel = `操控 Aera #${res.fairyId}`;

    if (simOverlayUI && simOverlayUI.getSelectedFairyId() !== res.fairyId) {
      simOverlayUI.selectFairyById(res.fairyId);
    }
    if (res.speedClamped) {
      simOverlayUI?.showPilotToast?.(
        `已進入操控模式，時間速度由 ${res.previousSpeed}× 自動降至 ${res.newSpeed}×`
      );
    }
    simOverlayUI?.render(performance.now(), true);
    return res;
  }

  function zoomPilotCamera(factor) {
    if (!pilotState.active || pilotState.viewMode !== 'third_person' || isCameraLockedByModal()) return;
    pilotState.camDist = THREE.MathUtils.clamp(
      pilotState.camDist * factor,
      PILOT_CAM_DIST.min,
      PILOT_CAM_DIST.max
    );
  }

  /** 計算第三人稱鏡頭在指定方位的理想位置，並回傳避開牆體後的結果 */
  function resolvePilotCamera(target, yaw, out) {
    const elev = THREE.MathUtils.clamp(-pilotState.camPitch, -0.35, 1.15);
    const horizBack = pilotState.camDist * Math.cos(elev);
    out.set(
      target.x - Math.sin(yaw) * horizBack,
      Math.max(0.14, target.y + pilotState.camDist * Math.sin(elev) + 0.12),
      target.z - Math.cos(yaw) * horizBack
    );
    return sim?.resolveCameraPosition3D?.(target, out, { minCamDist: 0.24, camMarginM: 0.11 }) ?? null;
  }

  const _probeCamPos = new THREE.Vector3();
  /** 由目前方位往兩側找第一個退得夠遠的方位；都不夠時取能退最遠的 */
  function findOpenCamYaw(target, yaw) {
    let bestYaw = yaw;
    let bestDist = 0;
    for (const deg of [0, 25, -25, 50, -50, 75, -75, 100, -100, 125, -125, 150, -150, 180]) {
      const y = yaw + THREE.MathUtils.degToRad(deg);
      const dist = resolvePilotCamera(target, y, _probeCamPos)?.distM ?? pilotState.camDist;
      if (dist >= pilotState.camDist * 0.85) return y;
      if (dist > bestDist + 0.25) {
        bestDist = dist;
        bestYaw = y;
      }
    }
    return bestYaw;
  }

  /** 自動飛行時鏡頭跟在後方；停下且被牆擠近時緩慢轉到開闊方向。手動轉視角或手動飛行時不介入 */
  function autoAdjustPilotYaw(dt, rig) {
    const now = performance.now();
    if (now - pilotState.lastLookMs < 2500) {
      pilotState.openYawTarget = null;
      return;
    }
    const autoMoving = sim.isControlledAutoFlyActive() || sim.isControlledAutoReturnActive();
    const manualMoving =
      touchMoveState.active || ['KeyW', 'KeyA', 'KeyS', 'KeyD'].some((k) => pressedKeys.has(k));
    if (autoMoving) {
      pilotState.openYawTarget = rig.displayYaw;
    } else if (manualMoving) {
      pilotState.openYawTarget = null;
    } else if (now - pilotState.lastOpenYawCheckMs > 500) {
      pilotState.lastOpenYawCheckMs = now;
      if (pilotState.lastEffectiveCamDist < pilotState.camDist * 0.7) {
        pilotState.openYawTarget = findOpenCamYaw(rig.chestPos, pilotState.openYawTarget ?? pilotState.camYaw);
      }
    }
    if (pilotState.openYawTarget === null) return;
    const diff = pilotState.openYawTarget - pilotState.camYaw;
    pilotState.camYaw += Math.atan2(Math.sin(diff), Math.cos(diff)) * (1 - Math.exp(-dt * 2.6));
  }

  /** 手機直向：鏡頭略微上仰，讓精靈落在畫面下方三分之一 */
  function applyPortraitFraming(weight = 1) {
    if (camera.aspect >= 1) return;
    const ndc = (PORTRAIT_FAIRY_SCREEN_Y - 0.5) * 2;
    camera.rotateX(Math.atan(ndc * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * weight);
  }

  function togglePilotViewMode() {
    if (!pilotState.active || !pilotState.fairyId) return;
    pilotState.viewMode =
      pilotState.viewMode === 'third_person' ? 'first_person' : 'third_person';
    setFirstPersonHiddenFairyId(
      pilotState.viewMode === 'first_person' ? pilotState.fairyId : null
    );
    appState.currentViewLabel =
      pilotState.viewMode === 'first_person'
        ? `操控 Aera #${pilotState.fairyId} (第一人稱)`
        : `操控 Aera #${pilotState.fairyId}`;
    simOverlayUI?.render(performance.now(), true);
  }

  function clearSimManagedEntities() {
    if (pilotState.active) {
      exitPlayerControl({ silent: true });
    }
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
    userSettings.update({ worldSize: presetKey });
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
    if (isCameraLockedByModal()) return;
    if (pilotState.active && (e.button === 0 || e.button === 2)) {
      pilotState.dragging = true;
      pilotState.lastX = e.clientX;
      pilotState.lastY = e.clientY;
      return;
    }
    if (appState.controlMode === 'fly' && e.button === 0) {
      flyDragging = true;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
    }
  });
  window.addEventListener('pointerup', () => {
    flyDragging = false;
    pilotState.dragging = false;
  });
  window.addEventListener('pointermove', (e) => {
    if (isCameraLockedByModal()) return;
    if (pilotState.active && pilotState.dragging) {
      const dx = e.clientX - pilotState.lastX;
      const dy = e.clientY - pilotState.lastY;
      pilotState.lastX = e.clientX;
      pilotState.lastY = e.clientY;
      pilotState.lastLookMs = performance.now();
      pilotState.camYaw -= dx * 0.0045;
      pilotState.camPitch = THREE.MathUtils.clamp(
        pilotState.camPitch - dy * 0.0038,
        -1.15,
        0.55
      );
      return;
    }
    if (appState.controlMode !== 'fly' || !flyDragging) return;
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    flyEuler.y -= dx * 0.003;
    flyEuler.x = THREE.MathUtils.clamp(flyEuler.x - dy * 0.003, -Math.PI * 0.48, Math.PI * 0.48);
    camera.quaternion.setFromEuler(flyEuler);
  });
  renderer.domElement.addEventListener(
    'wheel',
    (e) => {
      if (isCameraLockedByModal()) return;
      if (!pilotState.active || pilotState.viewMode !== 'third_person') return;
      e.preventDefault();
      zoomPilotCamera(e.deltaY > 0 ? 1.1 : 1 / 1.1);
    },
    { passive: false }
  );

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    // 開場畫面開啟時只處理 Esc，其餘按鍵交給畫面內的按鈕與選項
    if (introUI?.isOpen()) {
      if (e.code === 'Escape') introUI.handleEscape();
      return;
    }

    // ? 鍵呼叫／關閉鍵盤快捷鍵說明
    if (e.key === '?' || (e.code === 'Slash' && e.shiftKey)) {
      e.preventDefault();
      simOverlayUI?.toggleHelpModal();
      return;
    }
    if (e.repeat) return;

    if (e.code === 'Escape') {
      if (northGate?.isKeypadOpen?.()) {
        northGate.closeKeypad();
      } else if (clueBoard?.handleEscape?.()) {
        // 已由線索板／結語／二次確認視窗處理
      } else if (storyReader?.isOpen?.()) {
        storyReader.closeDesk();
      } else if (simOverlayUI?.isHelpVisible()) {
        simOverlayUI.setHelpVisible(false);
      } else if (pilotState.active && sim?.isControlledAutoFlyActive?.()) {
        sim.cancelControlledAutoFly();
        simOverlayUI?.showPilotToast?.('已取消自動飛行，恢復手動操控');
        simOverlayUI?.render(performance.now(), true);
      } else if (pilotState.active && sim?.isControlledAutoReturnActive()) {
        sim.cancelControlledAutoReturn();
        simOverlayUI?.showPilotToast?.('已取消自動返家，恢復手動操控');
        simOverlayUI?.render(performance.now(), true);
      } else if (pilotState.active) {
        exitPlayerControl();
      } else if (camTrackState.trackMode !== 'orbit') {
        setCameraTrackMode('orbit');
        simOverlayUI?.render(performance.now(), true);
      } else if (simOverlayUI?.getSelection()) {
        simOverlayUI.clearSelection();
      }
      return;
    }

    // J 鍵隨時切換全螢幕調查線索板（若桌機閱讀器開啟中則切換過去）
    if (e.code === 'KeyJ') {
      e.preventDefault();
      if (storyReader?.isOpen?.()) {
        storyReader.closeDesk();
      }
      clueBoard?.toggle();
      return;
    }

    // 線索板、北門密碼面板或啟動讀檔詢問開啟時，鎖定移動與快捷鍵
    if (isFullBlockingModalOpen()) {
      return;
    }

    // 操控精靈模式專屬快捷鍵（E 依優先順序互動、R 閱讀桌機螢幕、V 切換視角、C 不做事、WASD/Space/Shift(Q) 飛行）
    if (pilotState.active) {
      // C 在操控中明確不做事（C 僅限未操控且已選取精靈時進入操控）
      if (e.code === 'KeyC') {
        e.preventDefault();
        return;
      }
      if (e.code === 'KeyV') {
        if (!storyReader?.isOpen?.()) {
          e.preventDefault();
          togglePilotViewMode();
        }
        return;
      }
      if (e.code === 'KeyR') {
        const pStatus = sim?.getPlayerControlStatus();
        if (pStatus?.nearbyScreenDesk?.deskId) {
          e.preventDefault();
          pilotState.proximityReaderDeskId = pStatus.nearbyScreenDesk.deskId;
          storyReader?.openDesk(pStatus.nearbyScreenDesk.deskId);
        }
        return;
      }
      if (e.code === 'KeyH') {
        if (!storyReader?.isOpen?.()) {
          e.preventDefault();
          const r = sim?.startControlledAutoReturn();
          if (r?.ok) {
            simOverlayUI?.showPilotToast?.('已啟動自動返家導航（按 Esc 可隨時取消）');
            simOverlayUI?.render(performance.now(), true);
          }
        }
        return;
      }
      if (e.code === 'KeyE') {
        e.preventDefault();
        if (storyReader?.isOpen?.()) {
          storyReader.closeDesk();
          return;
        }
        const pStatus = sim?.getPlayerControlStatus();
        // 1) 北門維修埠優先：門前 (<= 1.2m) 一律由北門處理；條件全滿足且 <= 1.02m 時插上並開啟六格面板，
        //    否則以提示說明第一個未滿足的原因（舊版條件不滿足時 E 靜默落空，玩家只覺得「插不上去」）
        const ngRes = pStatus?.pos
          ? northGate?.tryInteractKey({ pos: pStatus.pos, hasControlledFairy: true })
          : null;
        if (ngRes?.handled) {
          if (ngRes.action === 'plug' && ngRes.result?.ok && pilotState.fairyId !== null) {
            updateFairy(pilotState.fairyId, { yaw: Math.PI, state: 'plugging_in' });
          } else if (ngRes.action === 'blocked') {
            simOverlayUI?.showPilotToast?.(ngRes.text);
          }
          simOverlayUI?.render(performance.now(), true);
          return;
        }
        // 2) 自己桌機 USB 插孔 (<= 0.55m) 或已在 RESTING 優先插上／拔出
        if (pStatus?.canPlugInUsb || pStatus?.canUnplugUsb) {
          sim?.triggerControlledUsbInteract();
          simOverlayUI?.render(performance.now(), true);
          return;
        }
        // 3) 其餘 <= 1.00m 桌機螢幕區域直接開啟閱讀介面
        if (pStatus?.nearbyScreenDesk?.deskId) {
          pilotState.proximityReaderDeskId = pStatus.nearbyScreenDesk.deskId;
          storyReader?.openDesk(pStatus.nearbyScreenDesk.deskId);
          return;
        }
        return;
      }
      if (e.code === 'KeyX' && !storyReader?.isOpen?.()) {
        toggleFairyXray();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        pressedKeys.add('Space');
        return;
      }
      pressedKeys.add(e.code);
      return;
    }

    // 觀察模式下若桌機閱讀器開啟中，鎖定觀察相機快捷鍵
    if (isCameraLockedByModal()) {
      return;
    }

    // C 鍵：僅在「已選取一隻精靈且目前未在操控」時進入操控這隻
    if (e.code === 'KeyC') {
      const selFid = simOverlayUI?.getSelectedFairyId();
      if (selFid !== null && selFid !== undefined) {
        e.preventDefault();
        enterPlayerControl(selFid);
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

  async function loadMergedStoriesCorpus() {
    const fetchJsonSimple = async (relPath) => {
      const r = await fetch(resolvePublicUrl(relPath));
      if (!r.ok) throw new Error(`載入故事檔失敗: ${relPath} (HTTP ${r.status})`);
      return await r.json();
    };
    const indexJson = await fetchJsonSimple(STORIES_INDEX_PATH);
    const factsRelPath = indexJson?.facts || 'stories/facts.json';
    const batchRelPaths = Array.isArray(indexJson?.batches) ? indexJson.batches : [];
    const [factsJson, ...batchJsons] = await Promise.all([
      fetchJsonSimple(factsRelPath),
      ...batchRelPaths.map((p) => fetchJsonSimple(p)),
    ]);
    return buildStoryCorpus(factsJson, batchJsons);
  }

  const [loadedWorld, navJson, storyCorpus, savedInvestigation] = await Promise.all([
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
    loadMergedStoriesCorpus(),
    disableAutoSaveByUrl ? Promise.resolve(null) : readInvestigationFromIDB(),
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

  sim = createLocalWorldAuthority({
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
        if (evt.wasPlayerControlled || (pilotState.active && pilotState.fairyId === evt.fairyId)) {
          exitPlayerControl({ silent: true, skipSimRelease: true });
          simOverlayUI?.render(performance.now(), true);
        }
      } else if (isSoundUnlocked()) {
        // 第 1 項：操控模式中保留被控精靈自身之插上／拔出等一次性事件音，過濾背景 AI 重複插拔／故障雜音
        if (pilotState.active) {
          if (evt.type === 'plugIn' && evt.fairyId === pilotState.fairyId) {
            const usbPos = getUsbWorldPosition(evt.deskId) || evt.position;
            playPlugIn(usbPos, evt.deskId, evt.fairyId);
          } else if (evt.type === 'unplug' && evt.fairyId === pilotState.fairyId) {
            const usbPos = getUsbWorldPosition(evt.deskId) || evt.position;
            playUnplug(usbPos, evt.deskId, evt.fairyId);
          }
        } else if (evt.type === 'birth') {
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
  sim.setPuzzleMode(puzzleSettings.enabled);
  sim.setPuzzleSpeedMultiplier(puzzleSettings.speedMultiplier);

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
    const gHit = northGate?.pickByRay(ray, 260) || null;

    let bestWorldHit = dHit ? { type: 'desk', id: dHit.deskId, distance: dHit.distance } : null;
    if (gHit && (!bestWorldHit || gHit.distance < bestWorldHit.distance)) {
      bestWorldHit = { type: 'north_gate', id: 1, distance: gHit.distance };
    }

    if (fHit && bestWorldHit) {
      if (fHit.distance <= bestWorldHit.distance + 0.36) {
        return { type: 'fairy', id: fHit.fairyId, distance: fHit.distance, tier: fHit.tier };
      }
      return bestWorldHit;
    }
    if (fHit) {
      return { type: 'fairy', id: fHit.fairyId, distance: fHit.distance, tier: fHit.tier };
    }
    return bestWorldHit;
  }

  function resolveMarkedDeskInfo(deskId) {
    if (!deskId) return null;
    const rec = getDeskRecord(deskId);
    if (!rec) return null;
    return {
      deskId: rec.deskId ?? rec.id ?? Number(deskId),
      lobe: rec.lobe,
      floor: rec.floor,
      room: rec.room,
      pos: { x: rec.usbPosition.x, y: rec.usbPosition.y, z: rec.usbPosition.z },
    };
  }

  function syncOrbitLockForModals() {
    if (isCameraLockedByModal()) {
      orbitControls.enabled = false;
      pressedKeys.clear();
    } else if (!pilotState.active && appState.controlMode === 'orbit' && camTrackState.trackMode !== 'first_person') {
      orbitControls.enabled = true;
    }
  }

  function collectSaveExtraContext() {
    return {
      controlledFairyId: pilotState.active ? pilotState.fairyId : null,
      pilotViewMode: pilotState.viewMode,
      markedDeskId: pilotState.markedDeskId,
      settings: {
        qualityPreset: quality.state.preset,
        autoQuality: quality.state.autoQuality,
        displayScale: fairySettings.displayScale,
        glassOpacity: quality.state.glassOpacity,
        colorTempK: lightingSettings.colorTempK,
        warmthStrength: lightingSettings.warmthStrength,
        masterVolume: SoundEngine.getMasterSoundVolume?.() ?? 0.35,
        soundMuted: SoundEngine.isSoundMuted?.() ?? false,
        autoReturnAssist: sim?.isAutoReturnAssistEnabled?.() ?? true,
        disableNaturalization: fairySettings.disableNaturalization,
        smoothTime: fairySettings.smoothTime,
        tiltStrength: fairySettings.tiltStrength,
        swayStrength: fairySettings.swayStrength,
        wingResponseStrength: fairySettings.wingResponseStrength,
        showSelectedPath: simSettings.showSelectedPath,
        puzzleModeEnabled: puzzleSettings.enabled,
        puzzleSpeedMultiplier: puzzleSettings.speedMultiplier,
        puzzleDirectReadEnabled: puzzleSettings.directReadEnabled,
      },
    };
  }

  async function performLocalSave({ silent = false } = {}) {
    // 尚未從開場畫面進入世界前不寫檔，避免背景展示用的世界覆蓋上次的進度
    if (!sim || !simSettings.enabled || !introState.worldEntered) return null;
    try {
      // 主選單開啟時的暫停只是暫時的，不寫進存檔（saveToLocal 會同步取得快照）
      const menuPaused = introUI?.isOpen() && !introState.pausedBeforeMenu;
      if (menuPaused) sim.setPaused(false);
      const pendingSave = sim.saveToLocal(collectSaveExtraContext());
      if (menuPaused) sim.setPaused(true);
      const saved = await pendingSave;
      if (!silent) {
        simOverlayUI?.showPilotToast?.('已儲存本機世界進度');
      }
      simOverlayUI?.render(performance.now(), true);
      return saved;
    } catch (err) {
      console.warn('[save] 本機存檔失敗:', err);
      if (!silent) {
        simOverlayUI?.showPilotToast?.(`存檔失敗：${err?.message || err}`);
      }
      return null;
    }
  }

  function applyRestoredSaveRecord(rawRecord) {
    if (!sim) return null;
    const valid = migrateSaveRecord(rawRecord);
    for (const cid of activeCrowdIds) removeFairy(cid);
    activeCrowdIds.clear();
    clearSimManagedEntities();

    const restored = sim.applySavePayload(valid);
    const st = sim.getState();
    simSettings.enabled = true;
    simSettings.preset = st.preset;
    simSettings.seed = st.seed;
    simSettings.useNavigation = st.config.useNavigation;
    simSettings.diversityStrength = st.config.diversityStrength;
    simSettings.initialFairyCount = st.config.initialFairyCount;
    simSettings.activeDeskCount = st.config.activeDeskCount;
    simSettings.maxFairies = st.config.maxFairies;
    simSettings.spreadInitialAges = st.config.spreadInitialAges;
    simSettings.worldDistanceScale = st.config.worldDistanceScale;

    const s = restored.settings || {};
    // 畫質與聲音以 aerae.settings 為準；只有尚未儲存過時才沿用舊存檔內的值
    const useSavedQuality = !userSettings.has('quality') && !userSettings.lite;
    if (useSavedQuality && s.qualityPreset && QUALITY_PRESETS[s.qualityPreset]) {
      quality.applyPreset(s.qualityPreset, { source: s.autoQuality === false ? 'manual' : 'auto' });
    }
    if (useSavedQuality && typeof s.autoQuality === 'boolean') {
      quality.setAutoQuality(s.autoQuality);
    }
    if (Number.isFinite(Number(s.glassOpacity))) {
      quality.state.glassOpacity = Number(s.glassOpacity);
      worldData.setGlassOpacity(quality.state.glassOpacity);
    }
    if (Number.isFinite(Number(s.colorTempK)) || Number.isFinite(Number(s.warmthStrength))) {
      if (Number.isFinite(Number(s.colorTempK))) lightingSettings.colorTempK = Number(s.colorTempK);
      if (Number.isFinite(Number(s.warmthStrength))) lightingSettings.warmthStrength = Number(s.warmthStrength);
      applyLightingStyle();
    }
    const fPatch = {};
    if (Number.isFinite(Number(s.displayScale))) fPatch.displayScale = Number(s.displayScale);
    if (typeof s.disableNaturalization === 'boolean') fPatch.disableNaturalization = s.disableNaturalization;
    if (Number.isFinite(Number(s.smoothTime))) fPatch.smoothTime = Number(s.smoothTime);
    if (Number.isFinite(Number(s.tiltStrength))) fPatch.tiltStrength = Number(s.tiltStrength);
    if (Number.isFinite(Number(s.swayStrength))) fPatch.swayStrength = Number(s.swayStrength);
    if (Number.isFinite(Number(s.wingResponseStrength))) fPatch.wingResponseStrength = Number(s.wingResponseStrength);
    if (Object.keys(fPatch).length > 0) {
      Object.assign(fairySettings, fPatch);
      setFairyManagerVisualConfig(fPatch);
    }
    if (!userSettings.has('volume') && Number.isFinite(Number(s.masterVolume))) {
      SoundEngine.setMasterSoundVolume?.(Number(s.masterVolume));
    }
    if (!userSettings.has('muted') && typeof s.soundMuted === 'boolean' && SoundEngine.isSoundMuted?.() !== s.soundMuted) {
      SoundEngine.toggleSoundMute?.();
    }
    if (typeof s.autoReturnAssist === 'boolean') {
      sim.setAutoReturnAssistEnabled(s.autoReturnAssist);
    }
    if (typeof s.showSelectedPath === 'boolean') {
      simSettings.showSelectedPath = s.showSelectedPath;
    }
    if (typeof s.puzzleModeEnabled === 'boolean') {
      puzzleSettings.enabled = s.puzzleModeEnabled;
    }
    if (Number.isFinite(Number(s.puzzleSpeedMultiplier))) {
      puzzleSettings.speedMultiplier = THREE.MathUtils.clamp(Number(s.puzzleSpeedMultiplier), 1.0, 6.0);
    }
    if (typeof s.puzzleDirectReadEnabled === 'boolean') {
      puzzleSettings.directReadEnabled = s.puzzleDirectReadEnabled;
    }
    sim.setPuzzleMode(puzzleSettings.enabled);
    sim.setPuzzleSpeedMultiplier(puzzleSettings.speedMultiplier);
    persistPuzzleSettingsLocal();

    syncSimStateToVisuals(performance.now() * 0.001, { recordStepSnapshot: true });
    pilotState.markedDeskId = restored.markedDeskId || null;
    if (restored.controlledFairyId !== null && sim.getFairyDetail(restored.controlledFairyId)) {
      enterPlayerControl(restored.controlledFairyId);
      if (restored.pilotViewMode === 'first_person' && pilotState.viewMode !== 'first_person') {
        togglePilotViewMode();
      }
    }

    syncOrbitLockForModals();
    simOverlayUI?.render(performance.now(), true);
    return restored;
  }

  // ==================== 開場畫面／主選單 ====================
  function getIntroStatus() {
    const puzzle = introState.worldEntered && puzzleSettings.enabled;
    return {
      worldEntered: introState.worldEntered,
      hasSave: Boolean(introState.pendingSave),
      mode: !introState.worldEntered
        ? // 桌面固定預選「附身探索」；觸控裝置預選「解謎」或上次的選擇
          userSettings.lite ? userSettings.get('mode') : 'explore'
        : !pilotState.active ? 'observe' : puzzle ? 'puzzle' : 'explore',
      worldSize: simSettings.preset,
      quality: quality.state.preset,
      autoQuality: quality.state.autoQuality,
      muted: SoundEngine.isSoundMuted(),
    };
  }

  function openMainMenu({ settings = false } = {}) {
    if (introUI.isOpen()) return;
    if (storyReader?.isOpen?.()) storyReader.closeDesk();
    simOverlayUI?.resetTouchInputs();
    introState.pausedBeforeMenu = sim.isPaused();
    introState.savedCamera = {
      pos: camera.position.clone(),
      quat: camera.quaternion.clone(),
    };
    sim.setPaused(true);
    introUI.showMenu({ settings });
    syncOrbitLockForModals();
  }

  /** 關閉開場畫面並還原鏡頭與暫停狀態 */
  function leaveIntro() {
    SoundEngine.unlockAudioSystem();
    introUI.close();
    camera.up.set(0, 1, 0);
    if (introState.savedCamera) {
      camera.position.copy(introState.savedCamera.pos);
      camera.quaternion.copy(introState.savedCamera.quat);
      introState.savedCamera = null;
      sim.setPaused(introState.pausedBeforeMenu);
    } else {
      applyCameraView('lobe1_sim', { immediate: true });
    }
    // 開場期間固定 30 FPS，不列入自動畫質判斷
    quality.notifyResumeGrace(4);
    syncOrbitLockForModals();
    introState.markEntered();
  }

  function enterFromIntro(choice) {
    leaveIntro();
    userSettings.update({ mode: choice.mode });
    if (!introState.worldEntered && introState.pendingSave) {
      introState.pendingSave = null;
      sim.clearLocalSave();
      pilotState.markedDeskId = null;
    }
    introState.worldEntered = true;
    if (choice.worldSize && choice.worldSize !== simSettings.preset) {
      selectScalePresetAndReset(choice.worldSize);
    }
    sim.setPaused(false);
    applyPuzzleModeChange(choice.mode === 'puzzle');
    if (choice.mode === 'observe') {
      exitPlayerControl({ silent: true });
    } else if (!pilotState.active) {
      triggerSpawnAndPilot();
    }
    simOverlayUI.render(performance.now(), true);
  }

  function continueFromIntro() {
    leaveIntro();
    if (!introState.worldEntered) {
      const record = introState.pendingSave;
      try {
        applyRestoredSaveRecord(record);
      } catch (err) {
        // 還原失敗時退回選單並保留原存檔，不讓新世界覆蓋它
        console.warn('[save] 還原存檔失敗:', err);
        introUI.showMenu();
        introUI.showNotice('上次的進度無法讀取，存檔仍保留。');
        syncOrbitLockForModals();
        return;
      }
      introState.pendingSave = null;
      introState.worldEntered = true;
      simOverlayUI.showPilotToast(
        `已繼續上次的世界（第 ${Number(record.simSnapshot.simClock.worldDays).toFixed(2)} 日）`
      );
    }
    simOverlayUI.render(performance.now(), true);
  }

  // 建立玩家調查追蹤器（獨立存於 IndexedDB "investigation" store，不隨精靈死亡或桌機損壞清除）
  investigation = createInvestigationTracker(storyCorpus, savedInvestigation, {
    onSave: (rec) => {
      if (!disableAutoSaveByUrl) {
        writeInvestigationToIDB(rec).catch((err) => console.warn('[investigation] 存檔失敗:', err));
      }
    },
    onFactUnlocked: (factObj) => {
      if (factObj?.title) showToast(`事實解鎖：${factObj.title}`, 3000);
      playFactUnlockHint();
    },
    onStateChanged: (snap) => {
      northGate?.syncFromInvestigationSnapshot(snap);
      simOverlayUI?.render(performance.now(), true);
    },
  });

  northGate = createNorthGateSystem({
    scene,
    navPlanner,
    getInvestigation: () => investigation,
    onPlayUsbPlugSound: (portPos) => {
      playPlugIn(portPos, null, '__test_north_port__');
    },
    onPlayGateOpenSound: () => {
      playFinalDoorOpenSound();
    },
    onTriggerEpilogue: () => {
      clueBoard?.showEpilogueModal();
    },
    onModalStateChange: () => {
      syncOrbitLockForModals();
      simOverlayUI?.render(performance.now(), true);
    },
    onCollisionStateChange: (st) => {
      sim?.setNorthGateCollisionState(st);
    },
  });
  northGate.syncFromInvestigationSnapshot(investigation.getSnapshot(), { initialRestore: true });

  function focusNorthGateSmoothly({ immediate = false } = {}) {
    if (pilotState.active) {
      exitPlayerControl({ silent: true });
    }
    setCameraTrackMode('orbit');
    setControlMode('orbit');
    appState.currentViewKey = 'north_gate';
    appState.currentViewLabel = '北側維修門';
    startCameraTween(
      new THREE.Vector3(
        northGate.coords.cameraFocusPos.x,
        northGate.coords.cameraFocusPos.y,
        northGate.coords.cameraFocusPos.z
      ),
      new THREE.Vector3(
        northGate.coords.cameraFocusTarget.x,
        northGate.coords.cameraFocusTarget.y,
        northGate.coords.cameraFocusTarget.z
      ),
      { duration: 0.72, immediate }
    );
    simOverlayUI?.render(performance.now(), true);
  }

  function dockAnyFairyAndPlugNorthGate() {
    if (!northGate?.isRevealed()) return { ok: false };
    // 若正在操控精靈：必須由被操控的精靈親自飛抵北門維修埠前（<= 1.02m）才可插上
    if (pilotState.active && sim) {
      const pStatus = sim.getPlayerControlStatus();
      const ngProx = pStatus?.pos ? northGate.getProximityStatus(pStatus.pos) : null;
      if (!ngProx?.inInteractRange) {
        simOverlayUI?.showPilotToast?.(ngProx?.hintText || '再靠近一點');
        return { ok: false, reason: 'too_far_from_port' };
      }
      if (!ngProx.canPlugIn && !ngProx.alreadyOpened) {
        simOverlayUI?.showPilotToast?.(ngProx.hintText);
        return { ok: false, reason: ngProx.reasonCode };
      }
      if (pilotState.fairyId !== null) {
        updateFairy(pilotState.fairyId, {
          yaw: Math.PI,
          state: 'plugging_in',
        });
      }
      return northGate.plugIntoMaintenancePort();
    }

    // 備援邏輯：若目前未操控任何精靈，取選取中或場上任一存活精靈於北門維修埠前插上並對準鏡頭
    if (sim) {
      const selFid = simOverlayUI?.getSelectedFairyId();
      const st = sim.getState();
      const targetFairy =
        st.fairies.find((f) => !f.isDead && f.id === selFid) ||
        st.fairies.find((f) => !f.isDead) ||
        null;
      if (targetFairy) {
        updateFairy(targetFairy.id, {
          position: [
            northGate.coords.dockSpotWorld.x,
            northGate.coords.dockSpotWorld.y,
            northGate.coords.dockSpotWorld.z,
          ],
          yaw: Math.PI,
          state: 'plugging_in',
        });
      }
      focusNorthGateSmoothly();
    }
    return northGate.plugIntoMaintenancePort();
  }

  // 第 3 項與第 5 項：「生成並操控一隻」與解謎模式自動導航輔助函式
  function triggerSpawnAndPilot({ pendingAutoFlyDeskId = null } = {}) {
    if (!sim) return { ok: false, reason: 'no_sim' };
    if (!simSettings.enabled) {
      applyAndResetSimulation();
    }
    const res = sim.spawnAndControlFairy(
      { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      'local'
    );
    if (!res?.ok) {
      simOverlayUI?.showSpawnLimitPrompt?.({
        message: res?.message || '目前精靈已達上限',
        nearestFairyId: res?.nearestFairyId ?? null,
        pendingDeskId: pendingAutoFlyDeskId,
      });
      return res;
    }
    syncSimStateToVisuals(performance.now() * 0.001, { recordStepSnapshot: true });
    enterPlayerControl(res.fairyId);
    if (pendingAutoFlyDeskId !== null && pendingAutoFlyDeskId !== undefined) {
      const af = sim.startControlledAutoFlyToDesk(pendingAutoFlyDeskId);
      if (af?.ok) {
        simOverlayUI?.showPilotToast?.(
          `已生成 Aera #${res.fairyId} 並自動飛往桌機 #${pendingAutoFlyDeskId}`
        );
      }
    } else {
      simOverlayUI?.showPilotToast?.(
        `已於桌機 #${res.deskId} 前方生成 Aera #${res.fairyId} 並進入操控`
      );
    }
    simOverlayUI?.render(performance.now(), true);
    return res;
  }

  function fallbackPilotNearest(nearestFairyId, pendingDeskId = null) {
    if (!sim || nearestFairyId === null || nearestFairyId === undefined) return { ok: false };
    const entered = enterPlayerControl(nearestFairyId);
    if (entered?.ok && pendingDeskId !== null && pendingDeskId !== undefined) {
      const af = sim.startControlledAutoFlyToDesk(pendingDeskId);
      if (af?.ok) {
        simOverlayUI?.showPilotToast?.(
          `已改操控 Aera #${nearestFairyId} 並自動飛往桌機 #${pendingDeskId}`
        );
      }
    }
    simOverlayUI?.render(performance.now(), true);
    return entered;
  }

  function applyPuzzleModeChange(nextEnabled) {
    puzzleSettings.enabled = Boolean(nextEnabled);
    sim?.setPuzzleMode(puzzleSettings.enabled);
    sim?.setPuzzleSpeedMultiplier(puzzleSettings.speedMultiplier);
    persistPuzzleSettingsLocal();
    clueBoard?.renderContent?.();
    simOverlayUI?.render(performance.now(), true);
  }

  function applyPuzzleSpeedChange(nextMult) {
    puzzleSettings.speedMultiplier = THREE.MathUtils.clamp(Number(nextMult) || 3.0, 1.0, 6.0);
    sim?.setPuzzleSpeedMultiplier(puzzleSettings.speedMultiplier);
    persistPuzzleSettingsLocal();
    simOverlayUI?.render(performance.now(), true);
  }

  function applyPuzzleDirectReadChange(nextDirect) {
    puzzleSettings.directReadEnabled = Boolean(nextDirect);
    persistPuzzleSettingsLocal();
    clueBoard?.renderContent?.();
    simOverlayUI?.render(performance.now(), true);
  }

  function triggerPuzzleAutoFlyToDesk(deskId) {
    if (!sim) return { ok: false };
    if (!pilotState.active) {
      return triggerSpawnAndPilot({ pendingAutoFlyDeskId: deskId });
    }
    const r = sim.startControlledAutoFlyToDesk(deskId);
    if (r?.ok) {
      if (userSettings.lite) simOverlayUI?.setExpanded(false, { persist: false });
      simOverlayUI?.showPilotToast?.(`正在自動飛往桌機 #${deskId}（按任意移動鍵或 Esc 取消）`);
    }
    simOverlayUI?.render(performance.now(), true);
    return r;
  }

  function triggerPuzzleAutoFlyToNorthGate() {
    if (!sim || !northGate?.isRevealed()) return { ok: false, reason: 'not_revealed' };
    if (!pilotState.active) {
      const sp = triggerSpawnAndPilot();
      if (!sp?.ok) return sp;
    }
    const r = sim.startControlledAutoFlyToNorthGate();
    if (r?.ok) {
      simOverlayUI?.showPilotToast?.('正在自動飛往北側維修門（按任意移動鍵或 Esc 取消）');
    }
    simOverlayUI?.render(performance.now(), true);
    return r;
  }

  clueBoard = createClueBoardUI({
    getInvestigation: () => investigation,
    onOpenFileInReader: (deskId, fileId) => {
      storyReader?.openDesk(deskId, { preferredFileId: fileId });
    },
    onResetInvestigationConfirmed: async () => {
      await clearInvestigationFromIDB();
      investigation.resetInvestigation();
      simOverlayUI?.showPilotToast?.('已重設調查進度');
    },
    onOpenStateChange: () => {
      syncOrbitLockForModals();
      simOverlayUI?.render(performance.now(), true);
    },
    getPuzzleState: () => ({ ...puzzleSettings }),
    onAutoFlyToDesk: (deskId) => {
      triggerPuzzleAutoFlyToDesk(deskId);
    },
    onAutoFlyToNorthGate: () => {
      triggerPuzzleAutoFlyToNorthGate();
    },
    onChangePuzzleSpeed: (val) => {
      applyPuzzleSpeedChange(val);
    },
    onTogglePuzzleDirectRead: (flag) => {
      applyPuzzleDirectReadChange(flag);
    },
  });

  storyReader = createStoryReaderUI({
    getAuthority: () => sim,
    getInvestigation: () => investigation,
    deskRecords,
    onOpenClueBoard: () => {
      clueBoard?.setOpen(true, 'board');
    },
    onOpenStateChange: () => {
      syncOrbitLockForModals();
      simOverlayUI?.render(performance.now(), true);
    },
    onFocusDeskInWorld: (deskId) => {
      const rec = getDeskRecord(deskId);
      if (pilotState.active) {
        pilotState.markedDeskId = deskId;
        if (rec) {
          simOverlayUI?.showPilotToast?.(
            `已標記桌機 #${deskId}（屋 ${rec.lobe} · ${rec.floor}F 第 ${rec.room} 室）`
          );
        }
        simOverlayUI?.render(performance.now(), true);
      } else {
        simOverlayUI?.selectDeskById(deskId);
        if (rec) {
          focusCameraSmoothlyOnPosition(rec.usbPosition, { kind: 'desk', id: deskId });
        }
      }
    },
  });

  simOverlayUI = createSimulationOverlayUI({
    getAuthority: () => sim,
    getSim: () => sim,
    camera,
    rendererDom: renderer.domElement,
    pickEntityAtRay,
    isInputBlocked: () => isCameraLockedByModal(),
    onSelectChange: (sel) => {
      // 操控模式中點選空白處不強制中斷操控（須按 Esc 或「離開操控」才離開）
      if (pilotState.active) return;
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
      applyQualityChoice(qKey);
      userSettings.update({ quality: qKey });
    },
    onToggleAutoQuality: (enabled) => {
      quality.setAutoQuality(Boolean(enabled));
      userSettings.update({ quality: enabled ? 'auto' : quality.state.preset });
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
    onOpenMainMenu: (opts) => openMainMenu(opts),
    isLiteDevice: userSettings.lite,
    onPilotZoom: (factor) => zoomPilotCamera(factor),
    // 串接操控精靈回呼
    onEnterPilotMode: (fid) => enterPlayerControl(fid),
    onExitPilotMode: () => exitPlayerControl(),
    onTogglePilotViewMode: () => togglePilotViewMode(),
    getPilotModeState: () => ({
      active: pilotState.active,
      fairyId: pilotState.fairyId,
      viewMode: pilotState.viewMode,
      markedDesk: resolveMarkedDeskInfo(pilotState.markedDeskId),
    }),
    onTriggerPilotUsb: () => {
      sim?.triggerControlledUsbInteract();
    },
    onTriggerPilotAutoReturn: () => {
      const r = sim?.startControlledAutoReturn();
      if (r?.ok) simOverlayUI?.showPilotToast?.('已啟動自動返家導航（按 Esc 可隨時取消）');
    },
    onCancelPilotAutoReturn: () => {
      sim?.cancelControlledAutoReturn();
    },
    onCancelPilotAutoFly: () => {
      sim?.cancelControlledAutoFly();
    },
    onSpawnAndPilot: () => triggerSpawnAndPilot(),
    onFallbackPilotNearest: (fid, pendingDeskId) => fallbackPilotNearest(fid, pendingDeskId),
    getPuzzleState: () => ({ ...puzzleSettings }),
    onTogglePuzzleMode: (flag) => applyPuzzleModeChange(flag),
    onChangePuzzleSpeed: (val) => applyPuzzleSpeedChange(val),
    onTogglePuzzleDirectRead: (flag) => applyPuzzleDirectReadChange(flag),
    onOpenPuzzleDeskDirectory: () => {
      if (storyReader?.isOpen?.()) storyReader.closeDesk();
      clueBoard?.setOpen(true, 'desks');
    },
    onAutoFlyToNorthGate: () => triggerPuzzleAutoFlyToNorthGate(),
    onHandOffPilotToAiHome: () => {
      if (!sim || !pilotState.active) return;
      const fid = pilotState.fairyId;
      const r = sim.handOffControlledToAiGoingHome(fid);
      exitPlayerControl({ silent: true, skipSimRelease: true });
      if (r?.ok) {
        simOverlayUI?.showPilotToast?.(`已將 Aera #${fid} 交還 AI 自動飛回桌機 #${r.deskId}`);
      }
    },
    onTouchMoveControl: (mv) => {
      touchMoveState.joyX = Number(mv?.joyX) || 0;
      touchMoveState.joyZ = Number(mv?.joyZ) || 0;
      touchMoveState.vertY = Number(mv?.vertY) || 0;
      touchMoveState.active = Boolean(mv?.active);
    },
    onTouchLookDelta: ({ dx = 0, dy = 0 } = {}) => {
      if (!pilotState.active || isFullBlockingModalOpen()) return;
      pilotState.lastLookMs = performance.now();
      pilotState.camYaw -= Number(dx) * 0.0052;
      pilotState.camPitch = THREE.MathUtils.clamp(
        pilotState.camPitch - Number(dy) * 0.0042,
        -1.15,
        0.45
      );
    },
    isModalBlockingPilotHud: () =>
      Boolean(storyReader?.isOpen?.() || clueBoard?.isOpen?.() || northGate?.isKeypadOpen?.()),
    onToggleNorthGateDiag: (flag) => {
      northGate?.setDiagnosticsVisible(Boolean(flag));
    },
    onToggleAutoReturnAssist: (flag) => {
      sim?.setAutoReturnAssistEnabled(flag);
    },
    onPilotAnotherFairy: () => {
      const deadId = sim?.getPlayerControlStatus()?.deathNotice?.fairyId ?? null;
      sim?.acknowledgeControlledDeathNotice();
      const nextId = sim?.pickAnotherLivingFairyId(deadId);
      if (nextId !== null && nextId !== undefined) {
        enterPlayerControl(nextId);
      } else {
        simOverlayUI?.showPilotToast?.('目前場上無其他可操控的 Aera');
      }
    },
    onDismissPilotDeathNotice: () => {
      sim?.acknowledgeControlledDeathNotice();
    },
    onOpenDeskScreen: (deskId) => {
      if (pilotState.active) {
        pilotState.proximityReaderDeskId = deskId;
      }
      storyReader?.openDesk(deskId);
    },
    onToggleClueBoard: () => {
      if (storyReader?.isOpen?.()) storyReader.closeDesk();
      clueBoard?.toggle();
    },
    onRequestResetInvestigation: () => {
      clueBoard?.setOpen(true, 'board');
      document.getElementById('cb-btn-reset')?.click();
    },
    getNorthGateStatus: () => {
      const snap = investigation?.getSnapshot();
      const pStatus = pilotState.active ? sim?.getPlayerControlStatus() : null;
      return {
        isRevealed: Boolean(northGate?.isRevealed()),
        isOpened: Boolean(northGate?.isOpened()),
        canInteractFinalDoor: Boolean(snap?.canInteractFinalDoor),
        proximity: pStatus?.pos ? northGate?.getProximityStatus(pStatus.pos) : null,
      };
    },
    onPlugNorthGate: () => {
      dockAnyFairyAndPlugNorthGate();
    },
    onFocusNorthGate: () => {
      focusNorthGateSmoothly();
    },
    onClearMarkedDesk: () => {
      pilotState.markedDeskId = null;
    },
    onManualSave: () => {
      performLocalSave({ silent: false });
    },
    onExportSaveJson: () => {
      if (!sim) return;
      const payload = sim.buildSavePayload(collectSaveExtraContext());
      const res = triggerDownloadSaveJson(payload);
      simOverlayUI?.showPilotToast?.(`已匯出存檔 ${res.filename}`);
    },
    onImportSaveJsonFile: async (file) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const restored = applyRestoredSaveRecord(parsed);
        if (restored && !disableAutoSaveByUrl) {
          await performLocalSave({ silent: true });
        }
        simOverlayUI?.showPilotToast?.(
          `已匯入存檔（第 ${Number(restored.simSnapshot.simClock.worldDays).toFixed(2)} 日）`
        );
      } catch (err) {
        console.warn('[save] 匯入 JSON 失敗:', err);
        simOverlayUI?.showPilotToast?.(`匯入存檔失敗：${err?.message || err}`);
      }
    },
  });

  for (const id of ['dwell-heatmap-hud', 'ng-diag-panel', 'snapshot-panel']) {
    simOverlayUI.mountAdvanced(document.getElementById(id));
  }

  syncSimStateToVisuals(0);
  syncShowcaseFairiesPresence();
  applyCameraView('lobe1_sim', { immediate: true });
  simOverlayUI.render(performance.now(), true);

  // 偵測 IndexedDB 本機存檔：若有，開場畫面會顯示「繼續上次的進度」（?nosave=1 時略過）
  if (!disableAutoSaveByUrl) {
    introState.pendingSave = await sim.checkLocalSave();

    // 每 60 秒與離開頁面時自動寫入本機存檔（進入世界前由 performLocalSave 擋下）
    setInterval(() => performLocalSave({ silent: true }), 60000);
    window.addEventListener('pagehide', () => performLocalSave({ silent: true }));
  }

  perf.setWorldLoadStats(worldData.loadStats);
  if (worldData.warnings.length > 0) {
    console.warn('[viewer] 載入期間捕捉到的警告:', worldData.warnings);
  }

  introUI.setReady();

  // 儲存空間提示等進入世界後才顯示，避免被開場畫面蓋住
  Promise.all([storageProbePromise, firstEntryPromise]).then(([res]) => {
    if (!res?.allAvailable) {
      console.warn('[storage] 儲存空間不可用：', res);
      showStorageUnavailableHint();
    }
  });

  const _audioPerfWindow = { sumMs: 0, maxMs: 0, frames: 0, lastAvgMs: 0, lastMaxMs: 0, lastDispOnlyMs: 0 };

  function syncSimContinuousAudio() {
    let listenerOverridePos = null;
    if (pilotState.active && pilotState.fairyId !== null) {
      const pRig = getFairyCameraRigPose(pilotState.fairyId);
      if (pRig?.chestPos) {
        listenerOverridePos = pRig.chestPos;
      }
    }
    updateSoundListener(camera, fairySettings.nearDistance, listenerOverridePos);
    const nearEntries = getNearTierAudioEntries(pilotState.active ? pilotState.fairyId : null);

    if (simSettings.enabled && sim) {
      syncDestroyedDesksAndMutedFairies(_destroyedDesksSet, _mutedFairiesSet);
    }

    updateSoundNearFairies(nearEntries);
    if (!isSoundUnlocked()) return;

    // 第 1 項：操控模式中一律關閉所有持續性／重複性振盪與帶通音軌，僅於低電量狀態跨過門檻時播放單次輕音
    if (pilotState.active && pilotState.fairyId !== null) {
      silenceAllContinuousTracks();
      if (simSettings.enabled && sim) {
        const pSt = sim.getPlayerControlStatus();
        if (pSt?.active && !pSt.puzzleModeEnabled) {
          if (pilotCueState.fairyId !== pSt.fairyId) {
            pilotCueState.fairyId = pSt.fairyId;
            pilotCueState.warned25 = pSt.charge < 25.0;
            pilotCueState.warned10 = pSt.charge < 10.0;
            pilotCueState.warnedZero = pSt.charge <= 0.0001;
          } else {
            if (pSt.charge >= 26.0) pilotCueState.warned25 = false;
            if (pSt.charge >= 11.0) pilotCueState.warned10 = false;
            if (pSt.charge >= 1.0) pilotCueState.warnedZero = false;

            if (!pilotCueState.warnedZero && pSt.charge <= 0.0001) {
              pilotCueState.warnedZero = true;
              pilotCueState.warned10 = true;
              pilotCueState.warned25 = true;
              playPilotStateChangeCue('zero_0');
            } else if (!pilotCueState.warned10 && pSt.charge < 10.0) {
              pilotCueState.warned10 = true;
              pilotCueState.warned25 = true;
              playPilotStateChangeCue('low_10');
            } else if (!pilotCueState.warned25 && pSt.charge < 25.0) {
              pilotCueState.warned25 = true;
              playPilotStateChangeCue('low_25');
            }
          }
        }
      }
      return;
    }

    if (nearEntries.length === 0) return;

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
      if (!disableAutoSaveByUrl) {
        performLocalSave({ silent: true });
      }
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

  const _fpLookPt = new THREE.Vector3();
  const _pilotSafeCamVec = new THREE.Vector3();
  const _pilotEnterLookVec = new THREE.Vector3();

  // 開場背景：沿鳥瞰視角繞穹頂緩慢旋轉（約 5 分鐘一圈）；直向螢幕拉遠以容納整座穹頂
  function updateIntroCamera(dt) {
    const { pos, tgt } = CAMERA_VIEWS.birdseye;
    if (!introState.reducedMotion.matches) introState.camAngle += dt * 0.021;
    const dist = Math.min(1.9, Math.max(1, 1.25 / camera.aspect));
    const radius = Math.hypot(pos[0], pos[2]) * dist;
    camera.up.set(0, 1, 0);
    camera.position.set(
      Math.sin(introState.camAngle) * radius,
      pos[1] * dist,
      Math.cos(introState.camAngle) * radius
    );
    camera.lookAt(tgt[0], tgt[1], tgt[2]);
  }

  function updateCameraTrackingAndTween(dt) {
    if (introUI.isOpen()) {
      updateIntroCamera(dt);
      return;
    }
    // 全螢幕遮罩開啟時鎖定鏡頭；操控模式下開啟閱讀視窗時仍固定視角但允許移動遠離自動關閉
    if (isCameraLockedByModal()) {
      return;
    }

    // 0. 操控精靈模式（預設第三人稱球座標跟隨，V 鍵切換第一人稱；含 0.6s 進入平滑拉近與相機防穿牆）
    if (pilotState.active && pilotState.fairyId !== null) {
      const rig = getFairyCameraRigPose(pilotState.fairyId);
      if (!rig) {
        exitPlayerControl();
        return;
      }

      if (pilotState.viewMode === 'first_person') {
        const posAlpha = pilotState.hasTarget ? 1.0 - Math.exp(-dt * 28.0) : 1.0;
        camera.position.lerp(rig.eyePos, posAlpha);
        pilotState.hasTarget = true;
        const cosP = Math.cos(pilotState.camPitch);
        const sinP = Math.sin(pilotState.camPitch);
        _fpLookPt.set(
          camera.position.x + Math.sin(pilotState.camYaw) * cosP,
          camera.position.y + sinP,
          camera.position.z + Math.cos(pilotState.camYaw) * cosP
        );
        camera.up.set(0, 1, 0);
        camera.lookAt(_fpLookPt);
        return;
      }

      if (!pilotState.hasTarget) {
        pilotState.smoothedTarget.copy(rig.chestPos);
        pilotState.hasTarget = true;
      } else {
        const tAlpha = 1.0 - Math.exp(-dt * 18.0);
        pilotState.smoothedTarget.lerp(rig.chestPos, tAlpha);
      }

      autoAdjustPilotYaw(dt, rig);

      // 相機防穿牆：以碰撞空間網格檢測胸腔至理想相機線段，遇牆體／桌機／樓板自動縮短距離
      const safeCam = resolvePilotCamera(pilotState.smoothedTarget, pilotState.camYaw, _desiredCamPos);
      if (safeCam) {
        _pilotSafeCamVec.set(safeCam.x, safeCam.y, safeCam.z);
        pilotState.lastEffectiveCamDist = safeCam.distM;
      } else {
        _pilotSafeCamVec.copy(_desiredCamPos);
        pilotState.lastEffectiveCamDist = pilotState.camDist;
      }

      // 進入操控前 0.6 秒：由原自由相機座標平滑過渡拉近至跟隨位姿
      if (pilotState.enterElapsed < pilotState.enterDuration) {
        pilotState.enterElapsed = Math.min(pilotState.enterDuration, pilotState.enterElapsed + dt);
        const u = pilotState.enterElapsed / Math.max(0.05, pilotState.enterDuration);
        const e = easeInOutCubic(u);
        camera.position.lerpVectors(pilotState.enterStartPos, _pilotSafeCamVec, e);
        _pilotEnterLookVec.lerpVectors(pilotState.enterStartTarget, pilotState.smoothedTarget, e);
        camera.up.set(0, 1, 0);
        camera.lookAt(_pilotEnterLookVec);
        applyPortraitFraming(e);
        orbitControls.target.copy(_pilotEnterLookVec);
        return;
      }

      const cAlpha = safeCam?.clamped ? 1.0 - Math.exp(-dt * 34.0) : 1.0 - Math.exp(-dt * 16.0);
      camera.position.lerp(_pilotSafeCamVec, cAlpha);
      camera.up.set(0, 1, 0);
      camera.lookAt(pilotState.smoothedTarget);
      applyPortraitFraming();
      orbitControls.target.copy(pilotState.smoothedTarget);
      return;
    }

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

  let lastNorthGateHudMs = 0;
  function animate(now) {
    requestAnimationFrame(animate);
    if (isTabHidden || document.hidden) {
      prevTime = now;
      return;
    }
    // 開場畫面開啟時限制約 30 FPS 以降低負擔（留 4 ms 容差配合螢幕更新節奏）
    if (introUI.isOpen() && now - prevTime < 1000 / 30 - 4) return;
    const dt = Math.min((now - prevTime) / 1000, 0.1);
    prevTime = now;
    syncViewport();

    // 飛行模式 WASD + QE 移動（螢幕視窗開啟鎖定鏡頭時停用）
    if (appState.controlMode === 'fly' && !isCameraLockedByModal()) {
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

    // 0b. 操控精靈模式：合併鍵盤 WASD/Space/Shift(Q) 與觸控搖桿／升降按鈕向量，並處理遠離桌機自動關閉閱讀器
    if (pilotState.active && sim) {
      const activeTag = document.activeElement?.tagName;
      const typingInInput = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';
      if (isFullBlockingModalOpen() || typingInInput) {
        sim.setPlayerMoveInput({ dx: 0, dy: 0, dz: 0, firstPersonYaw: null });
      } else {
        const kbFwd = (pressedKeys.has('KeyW') ? 1 : 0) - (pressedKeys.has('KeyS') ? 1 : 0);
        const kbRight = (pressedKeys.has('KeyD') ? 1 : 0) - (pressedKeys.has('KeyA') ? 1 : 0);
        const upPressed = pressedKeys.has('Space') ? 1 : 0;
        const dnPressed =
          pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight') || pressedKeys.has('KeyQ')
            ? 1
            : 0;
        const kbUp = upPressed - dnPressed;

        const mf = THREE.MathUtils.clamp(kbFwd + touchMoveState.joyZ, -1, 1);
        const mr = THREE.MathUtils.clamp(kbRight + touchMoveState.joyX, -1, 1);
        const mu = THREE.MathUtils.clamp(kbUp + touchMoveState.vertY, -1, 1);

        // 若精靈正插於桌機 RESTING 且玩家推動方向鍵／搖桿，自動觸發拔出
        if (Math.hypot(mf, mr, mu) > 0.35) {
          const curP = sim.getPlayerControlStatus();
          if (curP?.canUnplugUsb) {
            sim.triggerControlledUsbInteract();
          }
        }

        // 鏡頭水平前向 (sin(camYaw), cos(camYaw)) 與水平右向 (-cos(camYaw), sin(camYaw))
        const fwdX = Math.sin(pilotState.camYaw);
        const fwdZ = Math.cos(pilotState.camYaw);
        const rightX = -fwdZ;
        const rightZ = fwdX;
        const worldDx = fwdX * mf + rightX * mr;
        const worldDz = fwdZ * mf + rightZ * mr;

        sim.setPlayerMoveInput({
          dx: worldDx,
          dy: mu,
          dz: worldDz,
          firstPersonYaw: pilotState.viewMode === 'first_person' ? pilotState.camYaw : null,
        });
      }

      // 操控模式下開啟桌機閱讀介面時：若飛離該桌機螢幕超過 1.18 m（含遲滯緩衝），自動關閉閱讀介面
      if (storyReader?.isOpen?.() && pilotState.proximityReaderDeskId !== null) {
        const pStatusNow = sim.getPlayerControlStatus();
        const recOpen = getDeskRecord(pilotState.proximityReaderDeskId);
        if (pStatusNow?.pos && recOpen?.position) {
          const dAway = Math.hypot(
            recOpen.position.x - pStatusNow.pos.x,
            recOpen.position.y + 1.0 - pStatusNow.pos.y,
            recOpen.position.z - pStatusNow.pos.z
          );
          if (dAway > 1.18) {
            pilotState.proximityReaderDeskId = null;
            storyReader.closeDesk();
          }
        }
      } else if (!storyReader?.isOpen?.()) {
        pilotState.proximityReaderDeskId = null;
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
      storyReader?.tickRefresh(now);
    }
    northGate?.update(dt, now * 0.001);
    // 門前「為什麼不能插上」提示列與北門診斷（約 10 Hz 節流）
    if (northGate && now - lastNorthGateHudMs >= 100) {
      lastNorthGateHudMs = now;
      const ngPilot = pilotState.active ? sim?.getPlayerControlStatus() : null;
      const ngCtrlId = ngPilot?.active ? ngPilot.fairyId : null;
      northGate.updateHud({
        controlledFairyId: ngCtrlId,
        pos: ngPilot?.pos || null,
        cameraPos: camera.position,
        // 操控中由下方操控提示列顯示同一段原因文字，避免重複
        showHintLine: ngCtrlId === null,
      });
    }

    const selDeskId = simOverlayUI?.getSelectedDeskId();
    debugViz.update(now * 0.001, simSettings.enabled ? sim : null, simOverlayUI?.getSelectedFairyId(), {
      selectedDeskRecord: selDeskId ? getDeskRecord(selDeskId) : null,
      showHeatmap: simSettings.showHeatmap,
      showSelectedPath: simSettings.showSelectedPath,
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
    if (!introUI.isOpen()) quality.tickAutoQuality(dt, perf.latest.fps);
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
    authority: sim,
    sim,
    investigation,
    storyReader,
    clueBoard,
    northGate,
    focusNorthGateSmoothly,
    dockAnyFairyAndPlugNorthGate,
    performLocalSave,
    applyRestoredSaveRecord,
    exportSaveObject: () => sim.buildSavePayload(collectSaveExtraContext()),
    navPlanner,
    debugViz,
    simSettings,
    simOverlayUI,
    pilotState,
    puzzleSettings,
    introUI,
    introState,
    openMainMenu,
    enterPlayerControl,
    exitPlayerControl,
    triggerSpawnAndPilot,
    fallbackPilotNearest,
    applyPuzzleModeChange,
    applyPuzzleSpeedChange,
    applyPuzzleDirectReadChange,
    triggerPuzzleAutoFlyToDesk,
    triggerPuzzleAutoFlyToNorthGate,
    togglePilotViewMode,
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
      setForcedNearFairyId,
      getForcedNearFairyId,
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
