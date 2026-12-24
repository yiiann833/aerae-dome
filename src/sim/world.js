// ==================== src/sim/world.js：純 JS 模擬狀態機（精靈、桌機、三組規模預設、固定步長時鐘、事件與序列化） ====================
// 不依賴 Three.js 與 DOM，可同時於瀏覽器與 Node (npm run sim:test / npm run sim:long) 執行。

import {
  CONFIG,
  USB_STATES,
  clamp,
  lerpNum,
  createMulberry32,
  sdfFlower2D,
  getLobeCenterXZ,
  getLobeOutdoorSunSpotXZ,
  computeDayNightPhase,
  isDaytimeAt,
  advanceClockPure,
  formatLogDayLabel,
  getHealthTierInfo,
  getHealthBaseSpeedMultiplier,
  isFairyStopped,
  getEffectiveMoveSpeedMultiplier,
  getChargeDrainMultiplier,
  appendDeskLogPure,
  readFairyMemoryLog,
  markFairyDeadPure,
  stepFairyBatteryPure,
  applyWalkCostPure,
  getBondKey,
  clearBondsForOwnerPure,
  stepSocialBondsPure,
  computeOffspringGeneticsPure,
  checkPairReproductionConditionsPure,
  prepareDeskMemoryForNewOwnerPure,
  resolveDeskLegacyDecisionPure,
  transitionDeskToFaultyPure,
  transitionDeskToDestroyedPure,
  transitionDeskToOkPure,
  stepDesksPure,
} from './rules.js';
import {
  WORLD_DISTANCE_SCALE,
  WORLD_DISTANCE_SCALE_MIN,
  WORLD_DISTANCE_SCALE_MAX,
  DEFAULT_USE_NAVIGATION,
  USB_FRONT_HOVER_OFFSET_M,
  SUN_BOUNDARY_OUT_MIN_M,
  SUN_BOUNDARY_OUT_MAX_M,
  FLOOR_CRUISE_OFFSET_M,
  OUTDOOR_LEISURE_GROUND_VISIT_CHANCE,
  BALCONY_SOCIAL_RADIUS_M,
  BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG,
  MAX_COLD_ASTAR_PER_FRAME,
  DEFAULT_BEHAVIOR_DIVERSITY,
  ROUTE_VARIANT_COUNT,
  HEATMAP_GRID_RES,
  HEATMAP_HALF_EXTENT_M,
} from './config.js';
import {
  PERSONALITY_TRAIT_KEYS,
  createFirstGenPersonalityPure,
  computeOffspringPersonalityPure,
  sampleDailyPunctualitySchedulePure,
  formatPlaceKeyLabel,
} from './personality.js';
import {
  createSimNavigationPlanner,
  estimateRouteCostForFairy,
} from '../nav/simNav.js';
import { createPlayerPhysicsEngine } from '../nav/playerPhysics.js';

export const FIXED_SIM_STEP_SEC = 0.1; // 固定模擬時間步長 0.1 秒，與繪圖幀率完全分離
const MAX_RECENT_EVENTS = 30;
const MAX_PENDING_EVENTS = 512;
const CM_PER_METER = 100.0;
const DOME_RADIUS_M = 125.0;

// ==================== 預先建構花形建築零等值線 (sdfFlower2D = 0) 樣本表，加速最近戶外陽光邊界查詢 ====================
function evalSdfUnitGrad(x, z) {
  const eps = 0.01;
  const gx = (sdfFlower2D(x + eps, z) - sdfFlower2D(x - eps, z)) / (2 * eps);
  const gz = (sdfFlower2D(x, z + eps) - sdfFlower2D(x, z - eps)) / (2 * eps);
  const len = Math.hypot(gx, gz) || 1.0;
  return { nx: gx / len, nz: gz / len };
}

const BUILDING_BOUNDARY_SAMPLES = (() => {
  const samples = [];
  const step = 1.5;
  for (let x = -116.0; x <= 116.0; x += step) {
    for (let z = -116.0; z <= 116.0; z += step) {
      const d0 = sdfFlower2D(x, z);
      if (Math.abs(d0) <= step * 0.85) {
        let px = x;
        let pz = z;
        for (let k = 0; k < 4; k++) {
          const d = sdfFlower2D(px, pz);
          const g = evalSdfUnitGrad(px, pz);
          px -= d * g.nx;
          pz -= d * g.nz;
        }
        if (Math.abs(sdfFlower2D(px, pz)) < 1e-4 && Math.hypot(px, pz) <= DOME_RADIUS_M - 4.0) {
          const g = evalSdfUnitGrad(px, pz);
          samples.push(Object.freeze({ x: px, z: pz, nx: g.nx, nz: g.nz }));
        }
      }
    }
  }
  return Object.freeze(samples);
})();

/**
 * 查詢離任意水平座標 (xMeters, zMeters) 最近的花形建築戶外邊界點 (sdfFlower2D = 0) 與朝外單位法向量 (nx, nz)
 */
export function findNearestSunBoundaryPointXZ(xMeters, zMeters) {
  const qx = Number(xMeters) || 0;
  const qz = Number(zMeters) || 0;
  let best = BUILDING_BOUNDARY_SAMPLES[0];
  let bestDistSq = Infinity;

  for (let i = 0; i < BUILDING_BOUNDARY_SAMPLES.length; i++) {
    const s = BUILDING_BOUNDARY_SAMPLES[i];
    const dx = s.x - qx;
    const dz = s.z - qz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = s;
    }
  }

  // 對最近等值線點做 2 次局部切向投影＋法向牛頓修正，使最近邊界點精確至毫米級
  let bx = best.x;
  let bz = best.z;
  let nx = best.nx;
  let nz = best.nz;
  for (let iter = 0; iter < 2; iter++) {
    const tx = -nz;
    const tz = nx;
    const tangStep = clamp((qx - bx) * tx + (qz - bz) * tz, -0.75, 0.75);
    bx += tx * tangStep;
    bz += tz * tangStep;
    const d = sdfFlower2D(bx, bz);
    const g = evalSdfUnitGrad(bx, bz);
    bx -= d * g.nx;
    bz -= d * g.nz;
    const g2 = evalSdfUnitGrad(bx, bz);
    nx = g2.nx;
    nz = g2.nz;
  }

  return {
    bx,
    bz,
    nx,
    nz,
    distToBoundaryM: Math.hypot(bx - qx, bz - qz),
  };
}

// 三組規模預設（桌機皆依桌號 1..N 固定順序啟用）
export const SIM_SCALE_PRESETS = Object.freeze({
  small: Object.freeze({
    key: 'small',
    label: 'Small (初始2 / 8桌 / 上限6)',
    initialFairyCount: 2,
    activeDeskCount: 8,
    maxFairies: 6,
  }),
  medium: Object.freeze({
    key: 'medium',
    label: 'Medium (初始6 / 48桌 / 上限40)',
    initialFairyCount: 6,
    activeDeskCount: 48,
    maxFairies: 40,
  }),
  large: Object.freeze({
    key: 'large',
    label: 'Large (初始12 / 192桌 / 上限150)',
    initialFairyCount: 12,
    activeDeskCount: 192,
    maxFairies: 150,
  }),
});

function cloneVec3(v, fallback = { x: 0, y: 0, z: 0 }) {
  if (Array.isArray(v)) {
    return {
      x: Number(v[0]) || 0,
      y: Number(v[1]) || 0,
      z: Number(v[2]) || 0,
    };
  }
  if (v && typeof v === 'object') {
    return {
      x: Number(v.x) || 0,
      y: Number(v.y) || 0,
      z: Number(v.z) || 0,
    };
  }
  return { ...fallback };
}

function normalizeDeskInput(raw, fallbackId) {
  const id = Number(raw?.deskId ?? raw?.id ?? fallbackId);
  const lobe = Number(raw?.lobe ?? (Math.floor((id - 1) / 32) + 1));
  const floor = Number(raw?.floor ?? (Math.floor(((id - 1) % 32) / 8) + 1));
  const room = Number(raw?.room ?? (((id - 1) % 8) + 1));

  const pos = cloneVec3(raw?.position ?? raw?.desk, { x: 43.5, y: 0, z: -75.3442 });
  const usb = cloneVec3(raw?.usbPosition ?? raw?.usb, { x: pos.x, y: pos.y + 1.1853, z: pos.z });
  const front = cloneVec3(raw?.frontPosition ?? raw?.front, { x: pos.x, y: pos.y, z: pos.z + 0.45 });

  // 計算桌機與螢幕朝向正前方的水平單位向量 (fx, fz)
  let fx = Number(raw?.facingDirection?.x);
  let fz = Number(raw?.facingDirection?.z);
  if (!Number.isFinite(fx) || !Number.isFinite(fz) || Math.hypot(fx, fz) < 1e-5) {
    fx = front.x - pos.x;
    fz = front.z - pos.z;
    if (Math.hypot(fx, fz) < 1e-5) {
      fx = pos.x - usb.x;
      fz = pos.z - usb.z;
    }
  }
  const fLen = Math.hypot(fx, fz);
  if (fLen > 1e-6) {
    fx /= fLen;
    fz /= fLen;
  } else {
    fx = 0;
    fz = 1;
  }

  const facingYaw = Math.atan2(fx, fz);
  const usbFrontGroundPos = {
    x: usb.x + fx * USB_FRONT_HOVER_OFFSET_M,
    y: pos.y,
    z: usb.z + fz * USB_FRONT_HOVER_OFFSET_M,
  };

  return {
    id,
    lobe,
    floor,
    room,
    zone: raw?.zone ?? `屋 ${lobe}・${floor}F`,
    position: pos,
    usbPosition: usb,
    frontPosition: front,
    forwardDirection: { x: fx, y: 0, z: fz },
    facingYaw,
    usbFrontGroundPos,
  };
}

function buildFallbackDesks(count = 192) {
  const list = [];
  for (let i = 0; i < count; i++) {
    const id = i + 1;
    const lobe = Math.floor(i / 32) + 1;
    const floor = Math.floor((i % 32) / 8) + 1;
    const room = (i % 8) + 1;
    const c = getLobeCenterXZ(lobe);
    const ang = ((Math.PI * 2) / 8) * (room - 1);
    const r = 18.5;
    const fy = (floor - 1) * 4.5;
    const dx = c.x + Math.sin(ang) * r;
    const dz = c.z - Math.cos(ang) * r;
    list.push({
      deskId: id,
      lobe,
      floor,
      room,
      position: { x: dx, y: fy, z: dz },
      usbPosition: { x: dx, y: fy + 1.1853, z: dz },
      frontPosition: { x: c.x + Math.sin(ang) * (r - 1.2), y: fy, z: c.z - Math.cos(ang) * (r - 1.2) },
    });
  }
  return list;
}

function syncFairyZoneFlags(fairy) {
  const x = fairy.pos.x;
  const z = fairy.pos.z;
  if (fairy._cachedX === x && fairy._cachedZ === z) return;
  fairy._cachedX = x;
  fairy._cachedZ = z;
  const sdf = sdfFlower2D(x, z);
  fairy._isIndoor = sdf <= 0.0;
  fairy._isOutdoor = sdf > 0.0 && Math.hypot(x, z) <= DOME_RADIUS_M;
}

export function mapUsbStateToManagerState(usbState) {
  switch (usbState) {
    case USB_STATES.GOING_HOME:
      return 'going_home';
    case USB_STATES.PLUGGING_IN:
      return 'plugging_in';
    case USB_STATES.RESTING:
      return 'resting';
    case USB_STATES.UNPLUGGING:
      return 'unplugging';
    case USB_STATES.OUTSIDE:
    default:
      return 'outside';
  }
}

export function createSimulationWorld({
  preset = 'small',
  seed = 20261221,
  desks = [],
  navData = null,
  navPlanner: externalNavPlanner = null,
  colliders = [],
  ringProps = [],
  courtProps = [],
  useNavigation = DEFAULT_USE_NAVIGATION,
  diversityStrength = DEFAULT_BEHAVIOR_DIVERSITY,
  initialFairyCount,
  activeDeskCount,
  maxFairies,
  spreadInitialAges = true,
  worldDistanceScale = WORLD_DISTANCE_SCALE,
  onEvent = null,
} = {}) {
  const listeners = new Set();
  if (typeof onEvent === 'function') listeners.add(onEvent);

  const navPlanner =
    externalNavPlanner ||
    (navData
      ? createSimNavigationPlanner(navData, colliders, {
          ringProps,
          courtProps,
        })
      : null);
  let cfgUseNavigation = Boolean(useNavigation) && Boolean(navPlanner);
  let cfgDiversityStrength = clamp(
    Number.isFinite(Number(diversityStrength)) ? Number(diversityStrength) : DEFAULT_BEHAVIOR_DIVERSITY,
    0,
    1
  );

  const rawDesksArray = Array.isArray(desks)
    ? desks
    : (desks instanceof Map ? Array.from(desks.values()) : []);

  const catalogSource = rawDesksArray.length > 0 ? rawDesksArray : buildFallbackDesks(192);
  // 固定依桌號 1..192 排序
  const allDeskTemplates = catalogSource
    .map((d, idx) => normalizeDeskInput(d, idx + 1))
    .sort((a, b) => a.id - b.id);

  const presetBase = SIM_SCALE_PRESETS[preset] || SIM_SCALE_PRESETS.small;
  let currentPresetKey = SIM_SCALE_PRESETS[preset] ? preset : 'custom';
  let currentSeed = Number(seed) >>> 0;
  let rng = createMulberry32(currentSeed);

  let cfgInitialFairyCount = clamp(
    Math.round(Number(initialFairyCount ?? presetBase.initialFairyCount)),
    0,
    allDeskTemplates.length
  );
  let cfgActiveDeskCount = clamp(
    Math.max(cfgInitialFairyCount, Math.round(Number(activeDeskCount ?? presetBase.activeDeskCount))),
    1,
    allDeskTemplates.length
  );
  let cfgMaxFairies = clamp(
    Math.max(cfgInitialFairyCount, Math.round(Number(maxFairies ?? presetBase.maxFairies))),
    1,
    allDeskTemplates.length
  );
  let cfgSpreadInitialAges = spreadInitialAges !== undefined ? Boolean(spreadInitialAges) : true;
  let cfgWorldDistanceScale = clamp(
    Number.isFinite(Number(worldDistanceScale)) ? Number(worldDistanceScale) : WORLD_DISTANCE_SCALE,
    WORLD_DISTANCE_SCALE_MIN,
    WORLD_DISTANCE_SCALE_MAX
  );

  // 模擬內部狀態
  let simClock = {
    worldDays: 0,
    dayPhaseOffset: 0,
    phase: 0,
    isDaytime: true,
    enteredNewDaytime: false,
  };
  let simAccumulatorSec = 0;
  let speedMultiplier = 1;
  let paused = false;
  let forceNextMutation = false;
  let deskFaultProb10x = false;
  let enableAcceleratedAging = CONFIG.enableAcceleratedAging;

  // ==================== 玩家操控單隻精靈（Aera）狀態（預設關閉，對無操控批次測試零影響） ====================
  let playerPhysics = null;
  function ensurePlayerPhysics() {
    if (!playerPhysics) {
      playerPhysics = createPlayerPhysicsEngine(colliders, navData);
    }
    return playerPhysics;
  }

  let controlledFairyId = null;
  let autoReturnActive = false;
  let autoReturnAssistEnabled = true;
  let puzzleModeEnabled = false;
  let puzzleSpeedMultiplier = 3.0;
  let controlledAutoFlyState = null;
  let playerImpactPauseSec = 0;
  let lastPlayerCollision = { worldDays: -1, colliderName: null };
  let lastControlledDeathNotice = null;
  const playerMoveInput = {
    dx: 0,
    dy: 0,
    dz: 0,
    hasInput: false,
    firstPersonYaw: null,
  };
  const cachedHomeAssistEst = {
    fairyId: null,
    atTick: -999,
    posX: NaN,
    posY: NaN,
    posZ: NaN,
    drainPct: 2.5,
    timeSec: 12.0,
  };

  function isExternallyControlledFairy(f) {
    return Boolean(
      f &&
        !f.isDead &&
        (f.controlledBy || (controlledFairyId !== null && f.id === controlledFairyId))
    );
  }

  function computeControlledSpeedMultiplier(fairy, { forAutoFly = false } = {}) {
    if (!fairy || fairy.isDead) return 0;
    if (puzzleModeEnabled) {
      // 解謎模式：手動與自動飛行共用同一 1×–6× 滑桿（預設 3×），且不受 0% 電量緩速影響
      const baseMult = Math.max(0.7, getHealthBaseSpeedMultiplier(fairy, CONFIG));
      return baseMult * puzzleSpeedMultiplier;
    }
    let mult;
    if (fairy.charge <= CONFIG.minValue) {
      // 第 2 項：被外部控制的精靈於電量 0% 時不死，水平與垂直移動速度皆降為正常的 15%
      mult = getHealthBaseSpeedMultiplier(fairy, CONFIG) * 0.15;
    } else {
      mult = getEffectiveMoveSpeedMultiplier(fairy, CONFIG);
    }
    if (forAutoFly) {
      mult *= puzzleSpeedMultiplier;
    }
    return mult;
  }

  /**
   * 僅作用於外部控制中精靈的電池與老化步進（不修改 rules.js，不影響任何其他精靈與未啟用操控之模擬）：
   * - 解謎模式開啟時：不耗電、不老化、不會因電量或老化死亡。
   * - 一般操控模式時：電量 0% 不會觸發電量死亡（含 charge_exhausted）；老死（age >= 壽命、health <= 0）照常發生。
   */
  function stepControlledFairyBatteryAndAging(fairy, desk, simDtSec) {
    if (!fairy) return { newlyDead: false, reason: '' };
    if (fairy.isDead) {
      fairy.charge = 0;
      return { newlyDead: false, reason: '' };
    }

    if (puzzleModeEnabled) {
      return { newlyDead: false, reason: '' };
    }

    const deltaDays = Math.max(0, Number(simDtSec) || 0) / CONFIG.gameDayRealSeconds;
    fairy.gameDays += deltaDays;

    let healthDrop = deltaDays * CONFIG.baseAgingPerGameDay;
    if (enableAcceleratedAging && fairy.charge < CONFIG.acceleratedAgingChargeThreshold) {
      healthDrop += simDtSec * CONFIG.acceleratedAgingPerSecond;
    }

    fairy.health = Math.max(CONFIG.minValue, fairy.health - healthDrop);
    if (fairy.health < 1e-4) fairy.health = 0;
    fairy.charge = Math.min(fairy.charge, fairy.health);

    if (!fairy.isResting) {
      const drainMult = getChargeDrainMultiplier(fairy, CONFIG);
      const netRatePerSec =
        simClock.isDaytime && fairy._isOutdoor
          ? CONFIG.sunlightChargePerSecond
          : fairy.charge > 0
            ? -(CONFIG.idleDrainPerSecond * drainMult)
            : 0;
      fairy.charge = clamp(
        fairy.charge + netRatePerSec * simDtSec,
        CONFIG.minValue,
        fairy.health
      );
      if (fairy.charge < 1e-4) fairy.charge = 0;
    }

    const lifespanDays =
      CONFIG.baseAgingPerGameDay > 0
        ? CONFIG.initialHealth / CONFIG.baseAgingPerGameDay
        : 500;
    if (fairy.health <= CONFIG.minValue || fairy.gameDays >= lifespanDays - 1e-9) {
      fairy.health = 0;
      return markFairyDeadPure(fairy, desk, simClock.worldDays, null, CONFIG);
    }

    return { newlyDead: false, reason: '' };
  }

  function buildCustomRouteEndingAt(baseRoute, stopPos, toKeyLabel) {
    const rawPts =
      baseRoute && Array.isArray(baseRoute.points3D) && baseRoute.points3D.length > 0
        ? baseRoute.points3D.map((p) => ({ x: p.x, y: p.y, z: p.z }))
        : [];
    if (rawPts.length === 0) {
      rawPts.push({ x: stopPos.x, y: stopPos.y, z: stopPos.z });
    } else if (rawPts.length === 1) {
      rawPts.push({ x: stopPos.x, y: stopPos.y, z: stopPos.z });
    } else {
      rawPts[rawPts.length - 1] = { x: stopPos.x, y: stopPos.y, z: stopPos.z };
    }
    const nSeg = Math.max(0, rawPts.length - 1);
    const segLen = new Array(nSeg);
    const segHoriz = new Array(nSeg);
    const segVert = new Array(nSeg);
    const segIsClimb = new Array(nSeg);
    let totalM = 0;
    let horizM = 0;
    let vertM = 0;
    for (let i = 0; i < nSeg; i++) {
      const a = rawPts[i];
      const b = rawPts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const l3 = Math.hypot(dx, dy, dz);
      const lxz = Math.hypot(dx, dz);
      const ly = Math.abs(dy);
      segLen[i] = l3;
      segHoriz[i] = lxz;
      segVert[i] = ly;
      segIsClimb[i] = ly > 0.35 * Math.max(1e-5, l3) && ly > 0.28 ? 1 : 0;
      totalM += l3;
      horizM += lxz;
      vertM += ly;
    }
    return {
      cacheKey: `autofly:${toKeyLabel}`,
      fromKey: baseRoute?.fromKey || 'player_pos',
      toKey: toKeyLabel,
      variantId: 0,
      points3D: rawPts,
      segLen,
      segHoriz,
      segVert,
      segIsClimb,
      pathLengthM: Number(totalM.toFixed(3)),
      horizontalLengthM: Number(horizM.toFixed(3)),
      verticalLengthM: Number(vertM.toFixed(3)),
    };
  }

  function findNearestLivingFairyId(refPos, excludeId = null) {
    const rx = Number(refPos?.x) || 0;
    const ry = Number(refPos?.y) || 0;
    const rz = Number(refPos?.z) || 0;
    let bestId = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < simFairies.length; i++) {
      const f = simFairies[i];
      if (!f || f.isDead || f.id === excludeId) continue;
      const d2 =
        (f.pos.x - rx) ** 2 + (f.pos.y - ry) ** 2 + (f.pos.z - rz) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestId = f.id;
      }
    }
    return bestId;
  }

  let nextFairyId = 1;
  let nextEventSeq = 1;
  let simDesks = [];
  const desksById = new Map();
  let simFairies = [];
  const fairiesById = new Map();

  let bondsMap = {};
  let bondMilestonesMap = {};
  let bondedPairsSet = new Set();
  let reproductionApplications = {};
  let sortedAppKeys = [];
  let appKeysDirty = false;

  let pendingEvents = [];
  let recentEvents = [];
  let importantEvents = [];
  const IMPORTANT_EVENT_TYPES = new Set([
    'birth',
    'death',
    'bond',
    'deskFault',
    'deskDestroyed',
    'deskRestored',
  ]);
  let cumulativeCounters = {
    births: 0,
    deaths: 0,
    old_age: 0,
    charge_exhausted: 0,
    deathsOldAge: 0,
    deathsDepleted: 0,
    deathsForced: 0,
    rawDeathsOldAge: 0,
    rawDeathsDepleted: 0,
    bonds: 0,
    plugIns: 0,
    unplugs: 0,
    deskFaults: 0,
    deskDestroyeds: 0,
    deskRestoreds: 0,
  };

  function createEmptyTelemetry() {
    const mkBucket = () => ({
      attempts: 0,
      beforeDusk: 0,
      lateNight: 0,
      failedStopOrDead: 0,
    });
    const mkDeathBucket = () => ({ total: 0, old_age: 0, charge_exhausted: 0 });
    return {
      tickCounter: 0,
      singleTrips: {
        count: 0,
        sumTimeSec: 0,
        maxTimeSec: 0,
        sumDrainPct: 0,
        maxDrainPct: 0,
      },
      deathsByFloor: { 1: mkDeathBucket(), 2: mkDeathBucket(), 3: mkDeathBucket(), 4: mkDeathBucket() },
      socialByFloor: {
        bondsFormedByFloor: { 1: 0, 2: 0, 3: 0, 4: 0, crossFloor: 0 },
        birthsByParentFloor: { 1: 0, 2: 0, 3: 0, 4: 0, crossFloor: 0 },
        birthsByChildFloor: { 1: 0, 2: 0, 3: 0, 4: 0 },
      },
      eveningByFloor: { 1: mkBucket(), 2: mkBucket(), 3: mkBucket(), 4: mkBucket() },
      eveningByAge: { '0-100': mkBucket(), '100-300': mkBucket(), '300-500': mkBucket() },
      eveningByFloorAndAge: {},
      eveningTotal: mkBucket(),
      latestSuccessBeforeDusk: null,
      latestLateArrival: null,
      latestHardFailure: null,
      failureSamples: [],
      frozen: {
        uniqueTotalFairyIds: new Set(),
        uniqueIndoorFairyIds: new Set(),
        uniqueMidRouteFairyIds: new Set(),
        totalFreezeEvents: 0,
        indoorFreezeEvents: 0,
        midRouteFreezeEvents: 0,
        samples: [],
      },
      overlap: {
        samplesCount: 0,
        sumSameBalconyPairs15cm: 0,
        maxSameBalconyPairs15cm: 0,
        sumPhysicalPairs15cm: 0,
        maxPhysicalPairs15cm: 0,
        sumVisualPairs65cm: 0,
        maxVisualPairs65cm: 0,
        byZoneVisual65cm: { social_balcony: 0, courtyard_2f: 0, shaft_or_bridge: 0, other: 0 },
      },
      diversity: {
        routeVariantsByPair: new Map(), // basePairKey -> Set<variantId>
        variantUsageCounts: new Array(ROUTE_VARIANT_COUNT).fill(0),
        shaftAnglesUsed: new Set(),
        cancelledUnsafeTrips: 0,
        partnerPairFlights: 0,
        circleOrbitsStarted: 0,
        alongObjectChains: 0,
        dailyPlaceTypeSamples: [], // 近期上限 4096 筆環形緩衝
        dailyPlaceTypeStats: { count: 0, sum: 0, min: Infinity, max: 0, dist: {} },
        categoryVisitCounts: {},
        dawnDepartureStats: {
          count: 0,
          sum: 0,
          sumSq: 0,
          min: Infinity,
          max: -Infinity,
          bins: { '0-5s': 0, '5-10s': 0, '10-15s': 0, '15-20s': 0, '20-25s': 0, '25s+': 0 },
        },
        eveningDepartureStats: {
          count: 0,
          sum: 0,
          sumSq: 0,
          min: Infinity,
          max: -Infinity,
          bins: { '<296s': 0, '296-304s': 0, '304-311s': 0, '311-315s': 0, '315-322s': 0, '322-330s': 0, '330s+': 0 },
        },
        traitsByGeneration: new Map(), // gen -> { count, sums, sumSqs }
        dwellHeatmapGrid: new Uint32Array(HEATMAP_GRID_RES * HEATMAP_GRID_RES),
        dwellHeatmapSamples: 0,
        dwellByZone: {
          sun_slot: 0,
          balcony: 0,
          window: 0,
          glass_bridge: 0,
          notch_garden: 0,
          ring_walk: 0,
          other: 0,
        },
      },
    };
  }

  let navTelemetry = createEmptyTelemetry();

  function getAgeBucketKey(ageDays) {
    if (ageDays < 100) return '0-100';
    if (ageDays < 300) return '100-300';
    return '300-500';
  }

  function lerpAngleRad(fromRad, toRad, t) {
    let diff = ((toRad - fromRad + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return fromRad + diff * clamp(t, 0, 1);
  }

  function emitSimEvent(type, payload = {}) {
    if (type === 'birth') {
      cumulativeCounters.births += 1;
      const childDesk = desksById.get(payload.deskId);
      if (childDesk && navTelemetry.socialByFloor.birthsByChildFloor[childDesk.floor] !== undefined) {
        navTelemetry.socialByFloor.birthsByChildFloor[childDesk.floor] += 1;
      }
      if (Array.isArray(payload.parentIds) && payload.parentIds.length >= 2) {
        const pA = fairiesById.get(payload.parentIds[0]);
        const pB = fairiesById.get(payload.parentIds[1]);
        const fA = pA ? desksById.get(pA.homeDeskId)?.floor : null;
        const fB = pB ? desksById.get(pB.homeDeskId)?.floor : null;
        if (fA && fB) {
          if (fA === fB && navTelemetry.socialByFloor.birthsByParentFloor[fA] !== undefined) {
            navTelemetry.socialByFloor.birthsByParentFloor[fA] += 1;
          } else {
            navTelemetry.socialByFloor.birthsByParentFloor.crossFloor += 1;
          }
        }
      }
    } else if (type === 'death') {
      const deadEntity = fairiesById.get(Number(payload.fairyId));
      const wasExternallyControlled =
        Boolean(deadEntity?.controlledBy) ||
        (controlledFairyId !== null && Number(payload.fairyId) === controlledFairyId);
      if (deadEntity) {
        deadEntity.controlledBy = null;
      }
      if (wasExternallyControlled) {
        payload.wasPlayerControlled = true;
        lastControlledDeathNotice = {
          fairyId: Number(payload.fairyId),
          deskId: payload.deskId,
          cause: payload.cause,
          rawCause: payload.rawCause,
          day: Number(simClock.worldDays.toFixed(2)),
          position: cloneVec3(payload.position),
        };
        if (controlledFairyId === Number(payload.fairyId)) {
          controlledFairyId = null;
          autoReturnActive = false;
          controlledAutoFlyState = null;
          playerImpactPauseSec = 0;
          playerMoveInput.dx = 0;
          playerMoveInput.dy = 0;
          playerMoveInput.dz = 0;
          playerMoveInput.hasInput = false;
        }
      }
      cumulativeCounters.deaths += 1;
      const deadDesk = desksById.get(payload.deskId);
      const dBucket = deadDesk ? navTelemetry.deathsByFloor[deadDesk.floor] : null;
      if (dBucket) dBucket.total += 1;
      if (payload.cause === 'old_age') {
        cumulativeCounters.old_age += 1;
        cumulativeCounters.deathsOldAge += 1;
        if (dBucket) dBucket.old_age += 1;
      } else if (payload.cause === 'charge_exhausted') {
        cumulativeCounters.charge_exhausted += 1;
        cumulativeCounters.deathsDepleted += 1;
        if (dBucket) dBucket.charge_exhausted += 1;
      } else {
        cumulativeCounters.deathsForced += 1;
      }
      const raw = payload.rawCause ?? payload.reason;
      if (raw === '電池老化') cumulativeCounters.rawDeathsOldAge += 1;
      else if (raw === '電量耗盡') cumulativeCounters.rawDeathsDepleted += 1;
    } else if (type === 'bond') {
      cumulativeCounters.bonds += 1;
      const fa = fairiesById.get(payload.fairyAId);
      const fb = fairiesById.get(payload.fairyBId);
      const flA = fa ? desksById.get(fa.homeDeskId)?.floor : null;
      const flB = fb ? desksById.get(fb.homeDeskId)?.floor : null;
      if (flA && flB) {
        if (flA === flB && navTelemetry.socialByFloor.bondsFormedByFloor[flA] !== undefined) {
          navTelemetry.socialByFloor.bondsFormedByFloor[flA] += 1;
        } else {
          navTelemetry.socialByFloor.bondsFormedByFloor.crossFloor += 1;
        }
      }
    }
    else if (type === 'plugIn') cumulativeCounters.plugIns += 1;
    else if (type === 'unplug') cumulativeCounters.unplugs += 1;
    else if (type === 'deskFault') cumulativeCounters.deskFaults += 1;
    else if (type === 'deskDestroyed') cumulativeCounters.deskDestroyeds += 1;
    else if (type === 'deskRestored') cumulativeCounters.deskRestoreds += 1;

    const evt = {
      seq: nextEventSeq++,
      type,
      day: Number(simClock.worldDays.toFixed(3)),
      isDaytime: simClock.isDaytime,
      ...payload,
    };

    if (pendingEvents.length >= MAX_PENDING_EVENTS) {
      pendingEvents.shift();
    }
    pendingEvents.push(evt);

    recentEvents.unshift(evt);
    if (recentEvents.length > MAX_RECENT_EVENTS) {
      recentEvents.length = MAX_RECENT_EVENTS;
    }

    if (IMPORTANT_EVENT_TYPES.has(type)) {
      importantEvents.unshift(evt);
      if (importantEvents.length > 60) {
        importantEvents.length = 60;
      }
    }

    // 同步記錄至相關精靈的個人最近事件緩衝（上限 12 筆，供選取精靈面板顯示最近 10 筆事件）
    const relIds = new Set();
    if (Number.isFinite(payload.fairyId)) relIds.add(Number(payload.fairyId));
    if (Number.isFinite(payload.fairyAId)) relIds.add(Number(payload.fairyAId));
    if (Number.isFinite(payload.fairyBId)) relIds.add(Number(payload.fairyBId));
    if (Number.isFinite(payload.ownerId)) relIds.add(Number(payload.ownerId));
    for (const fid of relIds) {
      const targetFairy = fairiesById.get(fid);
      if (targetFairy) {
        if (!Array.isArray(targetFairy._recentEvents)) targetFairy._recentEvents = [];
        targetFairy._recentEvents.unshift(evt);
        if (targetFairy._recentEvents.length > 12) {
          targetFairy._recentEvents.length = 12;
        }
      }
    }

    for (const cb of listeners) {
      cb(evt);
    }
    return evt;
  }

  function buildSimDeskFromTemplate(tpl) {
    return {
      id: tpl.id,
      lobe: tpl.lobe,
      floor: tpl.floor,
      room: tpl.room,
      zone: tpl.zone,
      position: cloneVec3(tpl.position),
      usbPosition: cloneVec3(tpl.usbPosition),
      frontPosition: cloneVec3(tpl.frontPosition),
      forwardDirection: cloneVec3(tpl.forwardDirection, { x: 0, y: 0, z: 1 }),
      facingYaw: Number(tpl.facingYaw) || 0,
      usbFrontGroundPos: cloneVec3(tpl.usbFrontGroundPos, tpl.frontPosition),
      ownerId: null,
      previousOwners: [],
      deskState: 'OK',
      stateDaysElapsed: 0,
      lastRollDay: 0,
      replaceFlashTimer: 0,
      memoryLog: [],
      pendingDecision: false,
      decisionTimerSec: 0,
    };
  }

  /**
   * 桌機垂直升降軌跡（s=0 為 usbPos 正前方 0.5m 地面點，s=1 為 usbPos 正上方懸停點）：
   * 在 usbPos 正前方 0.5m 垂直升降，並於經過 0.75m 桌面邊緣時平滑外讓 0.21m 避免 8× 長袍穿模。
   */
  function evalUsbVerticalPathPos(desk, floorY, hoverY, sRaw) {
    const s = clamp(sRaw, 0, 1);
    const usb = desk.usbPosition;
    const fx = desk.forwardDirection.x;
    const fz = desk.forwardDirection.z;
    const vertDistM = Math.max(0.05, hoverY - floorY);
    const horizDistM = USB_FRONT_HOVER_OFFSET_M;
    const totalLenM = vertDistM + horizDistM;
    const vFrac = vertDistM / totalLenM;

    const lipClearAtY = (yRel) => 0.21 * Math.exp(-(((yRel - 0.73) / 0.20) ** 2));
    const topOffset = horizDistM + lipClearAtY(vertDistM);

    let y;
    let fwdOffset;
    if (s <= vFrac) {
      const u = s / Math.max(1e-6, vFrac);
      y = lerpNum(floorY, hoverY, u);
      fwdOffset = horizDistM + lipClearAtY(y - floorY);
    } else {
      const u = (s - vFrac) / Math.max(1e-6, 1.0 - vFrac);
      y = hoverY;
      fwdOffset = lerpNum(topOffset, 0.0, u);
    }

    return {
      x: usb.x + fx * fwdOffset,
      y,
      z: usb.z + fz * fwdOffset,
    };
  }

  function recordTraitGenerationSample(personality) {
    if (!personality) return;
    const gen = Math.max(1, Math.trunc(Number(personality.generation) || 1));
    let bucket = navTelemetry.diversity.traitsByGeneration.get(gen);
    if (!bucket) {
      bucket = {
        generation: gen,
        count: 0,
        sums: { wanderlust: 0, sociability: 0, punctuality: 0, heightPref: 0, routeStyle: 0 },
        sumSqs: { wanderlust: 0, sociability: 0, punctuality: 0, heightPref: 0, routeStyle: 0 },
      };
      navTelemetry.diversity.traitsByGeneration.set(gen, bucket);
    }
    bucket.count += 1;
    for (const k of PERSONALITY_TRAIT_KEYS) {
      const v = Number(personality[k]) || 0;
      bucket.sums[k] += v;
      bucket.sumSqs[k] += v * v;
    }
  }

  function recordDawnDepartureSec(secOfDay) {
    const st = navTelemetry.diversity.dawnDepartureStats;
    st.count += 1;
    st.sum += secOfDay;
    st.sumSq += secOfDay * secOfDay;
    if (secOfDay < st.min) st.min = secOfDay;
    if (secOfDay > st.max) st.max = secOfDay;
    if (secOfDay < 5) st.bins['0-5s'] += 1;
    else if (secOfDay < 10) st.bins['5-10s'] += 1;
    else if (secOfDay < 15) st.bins['10-15s'] += 1;
    else if (secOfDay < 20) st.bins['15-20s'] += 1;
    else if (secOfDay < 25) st.bins['20-25s'] += 1;
    else st.bins['25s+'] += 1;
  }

  function recordEveningDepartureSec(secOfDay) {
    const st = navTelemetry.diversity.eveningDepartureStats;
    st.count += 1;
    st.sum += secOfDay;
    st.sumSq += secOfDay * secOfDay;
    if (secOfDay < st.min) st.min = secOfDay;
    if (secOfDay > st.max) st.max = secOfDay;
    if (secOfDay < 296) st.bins['<296s'] += 1;
    else if (secOfDay < 304) st.bins['296-304s'] += 1;
    else if (secOfDay < 311) st.bins['304-311s'] += 1;
    else if (secOfDay < 315) st.bins['311-315s'] += 1;
    else if (secOfDay < 322) st.bins['315-322s'] += 1;
    else if (secOfDay < 330) st.bins['322-330s'] += 1;
    else st.bins['330s+'] += 1;
  }

  function appendFairyTodayTrailPoint(fairy, force = false) {
    if (!fairy._todayTrail) fairy._todayTrail = [];
    const trail = fairy._todayTrail;
    const p = fairy.pos;
    if (!force && trail.length > 0) {
      const last = trail[trail.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) < 0.85) return;
    }
    if (trail.length >= 240) {
      // 保留起點並均勻抽稀前段，確保全天軌跡完整不截斷
      const next = [trail[0]];
      for (let i = 2; i < trail.length; i += 2) next.push(trail[i]);
      fairy._todayTrail = next;
    }
    fairy._todayTrail.push({
      x: Number(p.x.toFixed(3)),
      y: Number(p.y.toFixed(3)),
      z: Number(p.z.toFixed(3)),
    });
  }

  function recordFairyPlaceVisit(fairy, anchorKey) {
    if (!anchorKey || anchorKey.startsWith('desk:')) return;
    const anc = navPlanner?.getAnchor(anchorKey);
    const cat = anc?.category || anc?.kind || 'other';
    if (!Array.isArray(fairy.visitedPlaceKeysToday)) fairy.visitedPlaceKeysToday = [];
    if (!Array.isArray(fairy.visitedCategoriesToday)) fairy.visitedCategoriesToday = [];
    if (!fairy.visitedPlaceKeysToday.includes(anchorKey)) {
      fairy.visitedPlaceKeysToday.push(anchorKey);
    }
    if (!fairy.visitedCategoriesToday.includes(cat)) {
      fairy.visitedCategoriesToday.push(cat);
    }
    navTelemetry.diversity.categoryVisitCounts[cat] =
      (navTelemetry.diversity.categoryVisitCounts[cat] || 0) + 1;

    if (!fairy._todayVisitedStops) fairy._todayVisitedStops = [];
    if (fairy._todayVisitedStops.length < 32) {
      const lastStop = fairy._todayVisitedStops[fairy._todayVisitedStops.length - 1];
      if (!lastStop || lastStop.key !== anchorKey) {
        fairy._todayVisitedStops.push({
          key: anchorKey,
          category: cat,
          label: formatPlaceKeyLabel(anchorKey),
          pos: anc ? cloneVec3(anc.pos) : cloneVec3(fairy.pos),
          secOfDay: Number((simClock.phase * CONFIG.gameDayRealSeconds).toFixed(1)),
        });
      }
    }
  }

  function createFairyEntity({
    id,
    desk,
    initialHue = null,
    initialAgeDays = 0,
    parentIds = [],
    isMutant = false,
    startInResting = false,
    personality = null,
    rngOverride = null,
    skipTraitTelemetry = false,
  }) {
    const activeRng = rngOverride || rng;
    // 出生位置：桌機 USB 位置（對應 getUsbWorldPosition）
    const usb = desk.usbPosition;
    const floorY = desk.position.y;
    const hoverClearanceM = CONFIG.usbHoverClearanceCm / CM_PER_METER;
    const vertDistM = Math.max(0.05, usb.y + hoverClearanceM - floorY);
    const defaultClimbTotalM = vertDistM + USB_FRONT_HOVER_OFFSET_M;

    const isOriginal = initialHue === null || initialHue === undefined;
    const hue = isOriginal ? CONFIG.originalColorHue : Math.round(((Number(initialHue) % 360) + 360) % 360) % 360;

    const ageDays = Math.max(0, Number(initialAgeDays) || 0);
    const agedHealth = Math.max(
      CONFIG.minValue,
      CONFIG.initialHealth - ageDays * CONFIG.baseAgingPerGameDay
    );
    const initCharge = Math.min(CONFIG.initialCharge, agedHealth);

    const candidatePool = navPlanner ? navPlanner.getFavoriteCandidatePool() : [];
    const resolvedPersonality =
      personality ||
      createFirstGenPersonalityPure(activeRng, {
        lobe: desk.lobe,
        floor: desk.floor,
        candidatePool,
      });
    const dailySchedule = sampleDailyPunctualitySchedulePure(
      resolvedPersonality,
      cfgDiversityStrength,
      agedHealth,
      activeRng
    );
    if (!skipTraitTelemetry) {
      recordTraitGenerationSample(resolvedPersonality);
    }

    const entity = {
      id,
      birthDeskId: desk.id,
      homeDeskId: desk.id,
      lobe: desk.lobe,
      floorY,
      parentIds: Array.isArray(parentIds) ? [...parentIds] : [],
      isMutant: Boolean(isMutant),
      currentHue: hue,
      isUsingOriginalColor: isOriginal,
      personality: resolvedPersonality,
      dailySchedule,

      health: agedHealth,
      charge: initCharge,
      gameDays: ageDays,
      isDead: false,
      isResting: Boolean(startInResting),
      isAmnesic: desk.deskState === 'FAULTY' || desk.deskState === 'DESTROYED',
      controlledBy: null, // 多人預留欄位：playerId (本機為 'local') | null
      diedOnGameDay: null,
      deathCause: null,
      deathRawCause: null,
      corpseTimer: 0,

      // USB 5 狀態機：OUTSIDE -> GOING_HOME -> PLUGGING_IN -> RESTING -> UNPLUGGING
      usbState: startInResting ? USB_STATES.RESTING : USB_STATES.UNPLUGGING,
      goingHomePhase: 'HORIZONTAL', // 'HORIZONTAL' | 'CLIMB'
      unplugPhase: 'PULL',          // 'PULL' | 'DESCEND'（自 USB 孔垂直拔出後再於正前方 0.5m 垂直下降）
      stateProgress: 0,
      climbStartPos: { x: usb.x, y: usb.y + hoverClearanceM, z: usb.z },
      climbEndPos: cloneVec3(desk.usbFrontGroundPos),
      climbTotalDistM: defaultClimbTotalM,
      climbProgress: 0,

      pos: { x: usb.x, y: usb.y, z: usb.z },
      facingYaw: desk.facingYaw,
      wingSpeed: startInResting ? CONFIG.restWingSpeedRatio : 1.0,

      // 日常活動、個性排程與 A* 分層導航狀態（皆為純資料，支援完整 serialize/deserialize）
      targetPos: null,
      pendingGoalKey: null,
      pendingGoalMode: null,
      navCurrentAnchor: startInResting ? `desk:${desk.id}` : null,
      navActiveRoute: null,
      navSegIndex: 0,
      routeReport: {
        pathLengthM: 0,
        horizontalLengthM: 0,
        verticalLengthM: 0,
        estimatedTimeSec: 0,
        estimatedDrainPct: 0,
      },
      aiWaitTimer: 0,
      subBehavior: null,
      companionPartnerId: null,
      visitedOutdoorToday: false,
      visitedLeisureToday: false,
      wanderStopsDoneToday: 0,
      visitedPlaceKeysToday: [],
      visitedCategoriesToday: [],
      outdoorStaySimSec: 0,
      socialStaySimSec: 0,
      aiActivityMode: 'CHARGE_OUTDOOR', // 'CHARGE_OUTDOOR' | 'EXPLORE_WANDER' | 'SOCIAL_INDOOR'

      _cachedX: NaN,
      _cachedZ: NaN,
      _isIndoor: true,
      _isOutdoor: false,
      _tripTracker: null,
      _eveningAttempt: null,
      _wasStoppedLogged: false,
      _todayTrail: [{ x: Number(usb.x.toFixed(3)), y: Number(usb.y.toFixed(3)), z: Number(usb.z.toFixed(3)) }],
      _todayVisitedStops: [],
      _recentEvents:
        parentIds && parentIds.length > 0
          ? []
          : [
              {
                seq: 0,
                type: 'birth',
                day: 0,
                isDaytime: true,
                fairyId: id,
                deskId: desk.id,
                parentIds: [],
                hue,
                isMutant: Boolean(isMutant),
                position: cloneVec3(usb),
              },
            ],
    };
    syncFairyZoneFlags(entity);
    return entity;
  }

  function transitionFairyState(fairy, desk, nextState) {
    if (fairy.usbState === nextState) return;
    fairy.usbState = nextState;
    fairy.isResting = nextState === USB_STATES.RESTING;

    if (nextState === USB_STATES.PLUGGING_IN) {
      fairy.stateProgress = 0;
      fairy.facingYaw = desk.facingYaw;
      emitSimEvent('plugIn', {
        fairyId: fairy.id,
        deskId: desk.id,
        deskState: desk.deskState,
        position: cloneVec3(desk.usbPosition),
      });
    } else if (nextState === USB_STATES.UNPLUGGING) {
      fairy.stateProgress = 0;
      fairy.unplugPhase = 'PULL';
      fairy.facingYaw = desk.facingYaw;
      emitSimEvent('unplug', {
        fairyId: fairy.id,
        deskId: desk.id,
        deskState: desk.deskState,
        position: cloneVec3(desk.usbPosition),
      });
    }
  }

  function recordCompletedEveningAttempt(fairy, desk, outcomeType) {
    const att = fairy._eveningAttempt;
    if (!att) return;
    fairy._eveningAttempt = null;

    const fBucket = navTelemetry.eveningByFloor[att.floor];
    const aBucket = navTelemetry.eveningByAge[att.ageBucket];
    const faKey = `${att.floor}F_${att.ageBucket}`;
    if (!navTelemetry.eveningByFloorAndAge[faKey]) {
      navTelemetry.eveningByFloorAndAge[faKey] = {
        attempts: 0,
        beforeDusk: 0,
        lateNight: 0,
        failedStopOrDead: 0,
      };
    }
    const faBucket = navTelemetry.eveningByFloorAndAge[faKey];

    const elapsedSec = Math.max(0, (simClock.worldDays - att.startWorldDays) * CONFIG.gameDayRealSeconds);
    const secOfDay = att.startSecOfDay + elapsedSec;
    const duskSec = CONFIG.dayFraction * CONFIG.gameDayRealSeconds; // 360.0s

    if (outcomeType === 'plugged_in') {
      if (secOfDay <= duskSec + 1e-4) {
        navTelemetry.eveningTotal.beforeDusk += 1;
        if (fBucket) fBucket.beforeDusk += 1;
        if (aBucket) aBucket.beforeDusk += 1;
        faBucket.beforeDusk += 1;

        if (
          !navTelemetry.latestSuccessBeforeDusk ||
          secOfDay > navTelemetry.latestSuccessBeforeDusk.secOfDay
        ) {
          navTelemetry.latestSuccessBeforeDusk = {
            day: Number(simClock.worldDays.toFixed(3)),
            secOfDay: Number(secOfDay.toFixed(2)),
            secBeforeDusk: Number((duskSec - secOfDay).toFixed(2)),
            travelSec: Number(elapsedSec.toFixed(2)),
            fairyId: fairy.id,
            deskId: desk.id,
            floor: att.floor,
            ageDays: Number(att.ageDays.toFixed(1)),
            charge: Number(fairy.charge.toFixed(2)),
            health: Number(fairy.health.toFixed(2)),
          };
        }
      } else {
        navTelemetry.eveningTotal.lateNight += 1;
        if (fBucket) fBucket.lateNight += 1;
        if (aBucket) aBucket.lateNight += 1;
        faBucket.lateNight += 1;

        const detail = {
          outcome: 'late_after_dusk',
          day: Number(simClock.worldDays.toFixed(3)),
          secOfDay: Number(secOfDay.toFixed(2)),
          secAfterDusk: Number((secOfDay - duskSec).toFixed(2)),
          travelSec: Number(elapsedSec.toFixed(2)),
          fairyId: fairy.id,
          deskId: desk.id,
          floor: att.floor,
          ageDays: Number(att.ageDays.toFixed(1)),
          startCharge: Number(att.startCharge.toFixed(2)),
          endCharge: Number(fairy.charge.toFixed(2)),
          health: Number(fairy.health.toFixed(2)),
          routeLengthM: att.routeLengthM,
          position: cloneVec3(fairy.pos),
          isIndoor: fairy._isIndoor,
        };
        if (!navTelemetry.latestLateArrival || secOfDay > navTelemetry.latestLateArrival.secOfDay) {
          navTelemetry.latestLateArrival = detail;
        }
        if (navTelemetry.failureSamples.length < 24) {
          navTelemetry.failureSamples.push(detail);
        }
      }
      return;
    }

    // 失敗：半路電量歸零停機、死亡或天亮仍未抵達
    navTelemetry.eveningTotal.failedStopOrDead += 1;
    if (fBucket) fBucket.failedStopOrDead += 1;
    if (aBucket) aBucket.failedStopOrDead += 1;
    faBucket.failedStopOrDead += 1;

    const usb = desk.usbPosition;
    const distToUsbM = Math.hypot(fairy.pos.x - usb.x, fairy.pos.y - usb.y, fairy.pos.z - usb.z);
    const failDetail = {
      outcome: outcomeType,
      day: Number(simClock.worldDays.toFixed(3)),
      secOfDay: Number(secOfDay.toFixed(2)),
      secAfterDusk: Number((secOfDay - duskSec).toFixed(2)),
      travelSec: Number(elapsedSec.toFixed(2)),
      fairyId: fairy.id,
      deskId: desk.id,
      floor: att.floor,
      ageDays: Number(att.ageDays.toFixed(1)),
      startCharge: Number(att.startCharge.toFixed(2)),
      charge: Number(fairy.charge.toFixed(2)),
      health: Number(fairy.health.toFixed(2)),
      routeLengthM: att.routeLengthM,
      distToUsbM: Number(distToUsbM.toFixed(2)),
      position: cloneVec3(fairy.pos),
      isIndoor: fairy._isIndoor,
    };
    if (!navTelemetry.latestHardFailure || secOfDay > navTelemetry.latestHardFailure.secOfDay) {
      navTelemetry.latestHardFailure = failDetail;
    }
    if (navTelemetry.failureSamples.length < 24) {
      navTelemetry.failureSamples.push(failDetail);
    }
  }

  function startTrackingRouteOnFairy(fairy, route, distScale) {
    fairy.navActiveRoute = route;
    fairy.navSegIndex = 0;
    fairy.subBehavior = null;
    if (route) {
      fairy.routeReport = estimateRouteCostForFairy(route, fairy, distScale, CONFIG);
      fairy._tripTracker = {
        startWorldDays: simClock.worldDays,
        grossDrainPct: 0,
      };
      // 記錄路線變體多樣性指標（同一條起終點路線實際使用的不同路徑變體數）
      const vId = clamp(Math.trunc(Number(route.variantId) || 0), 0, ROUTE_VARIANT_COUNT - 1);
      navTelemetry.diversity.variantUsageCounts[vId] =
        (navTelemetry.diversity.variantUsageCounts[vId] || 0) + 1;
      if (route.basePairKey) {
        let vSet = navTelemetry.diversity.routeVariantsByPair.get(route.basePairKey);
        if (!vSet) {
          if (navTelemetry.diversity.routeVariantsByPair.size >= 8192) {
            const oldestPair = navTelemetry.diversity.routeVariantsByPair.keys().next().value;
            if (oldestPair !== undefined) navTelemetry.diversity.routeVariantsByPair.delete(oldestPair);
          }
          vSet = new Set();
          navTelemetry.diversity.routeVariantsByPair.set(route.basePairKey, vSet);
        }
        vSet.add(vId);
      }
      if (route.shaftAngleDeg !== null && route.shaftAngleDeg !== undefined) {
        navTelemetry.diversity.shaftAnglesUsed.add(route.shaftAngleDeg);
      }
    } else {
      fairy.routeReport = {
        pathLengthM: 0,
        horizontalLengthM: 0,
        verticalLengthM: 0,
        estimatedTimeSec: 0,
        estimatedDrainPct: 0,
      };
      fairy._tripTracker = null;
    }
  }

  function finalizeTripTracker(fairy) {
    if (!fairy._tripTracker) return;
    const dtSec = Math.max(0, (simClock.worldDays - fairy._tripTracker.startWorldDays) * CONFIG.gameDayRealSeconds);
    const drain = fairy._tripTracker.grossDrainPct;
    fairy._tripTracker = null;
    if (dtSec > 0.05) {
      navTelemetry.singleTrips.count += 1;
      navTelemetry.singleTrips.sumTimeSec += dtSec;
      if (dtSec > navTelemetry.singleTrips.maxTimeSec) {
        navTelemetry.singleTrips.maxTimeSec = dtSec;
      }
      navTelemetry.singleTrips.sumDrainPct += drain;
      if (drain > navTelemetry.singleTrips.maxDrainPct) {
        navTelemetry.singleTrips.maxDrainPct = drain;
      }
    }
  }

  function chooseStraightLineFallbackTarget(fairy) {
    // 直線飛行對照模式（僅於 GUI 關閉 A* 導航時啟用）
    const daytime = simClock.isDaytime;
    const lobeIdx = fairy.lobe || 1;

    if (daytime && fairy.aiActivityMode === 'CHARGE_OUTDOOR') {
      const nb = findNearestSunBoundaryPointXZ(fairy.pos.x, fairy.pos.z);
      const outDistM = rng.range(SUN_BOUNDARY_OUT_MIN_M, SUN_BOUNDARY_OUT_MAX_M);
      const jitterR = rng.range(0.2, 2.2);
      const jitterAng = rng.range(0, Math.PI * 2);

      let tx = nb.bx + nb.nx * outDistM + Math.cos(jitterAng) * jitterR;
      let tz = nb.bz + nb.nz * outDistM + Math.sin(jitterAng) * jitterR;

      const sdfVal = sdfFlower2D(tx, tz);
      if (sdfVal < 1.5) {
        const pushOut = 1.5 - sdfVal;
        tx += nb.nx * pushOut;
        tz += nb.nz * pushOut;
      }
      const rad = Math.hypot(tx, tz);
      if (rad > DOME_RADIUS_M - 2.0) {
        const scaleR = (DOME_RADIUS_M - 2.0) / rad;
        tx *= scaleR;
        tz *= scaleR;
      }

      return { x: tx, y: fairy.floorY, z: tz };
    }

    // 對齊選項 B.1：每座屋每層環形陽台社交點
    const desk = desksById.get(fairy.homeDeskId);
    const floorIdx = Math.max(0, Math.min(3, (desk?.floor ?? 1) - 1));
    const deg = BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG[floorIdx] ?? 0;
    const center = getLobeCenterXZ(lobeIdx);
    const sPhi = center.phiRad + (deg * Math.PI) / 180.0;
    const hubX = center.x + BALCONY_SOCIAL_RADIUS_M * Math.sin(sPhi);
    const hubZ = center.z - BALCONY_SOCIAL_RADIUS_M * Math.cos(sPhi);
    const radiusM = rng.range(0.14, 0.28);
    const ang = rng.range(0, Math.PI * 2);
    return {
      x: hubX + Math.cos(ang) * radiusM,
      y: fairy.floorY,
      z: hubZ + Math.sin(ang) * radiusM,
    };
  }

  // 每步重設的 O(1) 錨點佔用查表，避免 150 隻精靈每步掃描全體造成 O(N^2) 開銷
  const tickOccupiedAnchorOwner = new Map();

  function rebuildTickOccupiedMap() {
    tickOccupiedAnchorOwner.clear();
    for (let i = 0; i < simFairies.length; i++) {
      const f = simFairies[i];
      if (!f || f.isDead || f.usbState !== USB_STATES.OUTSIDE) continue;
      if (f.navCurrentAnchor && !tickOccupiedAnchorOwner.has(f.navCurrentAnchor)) {
        tickOccupiedAnchorOwner.set(f.navCurrentAnchor, f.id);
      }
      if (f.pendingGoalKey && !tickOccupiedAnchorOwner.has(f.pendingGoalKey)) {
        tickOccupiedAnchorOwner.set(f.pendingGoalKey, f.id);
      }
      const rk = f.navActiveRoute?.toKey;
      if (rk && !tickOccupiedAnchorOwner.has(rk)) {
        tickOccupiedAnchorOwner.set(rk, f.id);
      }
    }
  }

  function isAnchorOccupiedByOtherFairy(anchorKey, selfFairyId) {
    if (!anchorKey) return false;
    const owner = tickOccupiedAnchorOwner.get(anchorKey);
    return owner !== undefined && owner !== selfFairyId;
  }

  function markAnchorClaimedInTick(anchorKey, selfFairyId) {
    if (anchorKey) {
      tickOccupiedAnchorOwner.set(anchorKey, selfFairyId);
    }
  }

  function findPreferredBuddyForFairy(fairy, desk) {
    if (!fairy || fairy.isAmnesic) return null;
    // 1. 優先尋找已結伴或共處時數最高的同屋／同層夥伴
    let bestBuddy = null;
    let bestScore = -1;
    for (let i = 0; i < simFairies.length; i++) {
      const other = simFairies[i];
      if (!other || other.id === fairy.id || other.isDead || other.usbState !== USB_STATES.OUTSIDE) {
        continue;
      }
      const otherDesk = desksById.get(other.homeDeskId);
      if (!otherDesk || otherDesk.lobe !== desk.lobe) continue;

      const bKey = getBondKey(fairy.id, other.id);
      const hours = bondsMap[bKey] || 0;
      const isBonded = bondedPairsSet.has(bKey);
      const sameFloor = otherDesk.floor === desk.floor;
      const roomDiff = Math.abs((otherDesk.room || 1) - (desk.room || 1));
      const isCloseNeighbor = sameFloor && (roomDiff <= 2 || roomDiff >= 6);

      if (!isBonded && hours < 10 && !isCloseNeighbor) continue;
      const score = (isBonded ? 200 : 0) + hours + (sameFloor ? 25 : 0) + (isCloseNeighbor ? 12 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestBuddy = other;
      }
    }
    return bestBuddy;
  }

  /**
   * 預估由精靈當前狀態返回自家桌機並完成插電所需的時間與耗電（優先使用預熱快取）
   */
  function estimateSafeHomeReturnFromCurrent(fairy, desk, distScale) {
    const dKey = `desk:${desk.id}`;
    let refRoute = null;
    if (navPlanner) {
      const curAncKey =
        fairy.navCurrentAnchor ||
        fairy.navActiveRoute?.toKey ||
        fairy.navActiveRoute?.fromKey ||
        null;
      const curBase = curAncKey ? (navPlanner.getAnchor(curAncKey)?.groupBaseKey || curAncKey) : null;
      if (curBase && navPlanner.getAnchor(curBase)) {
        refRoute = navPlanner.planAnchorToAnchor(curBase, dKey, desk.id, true, 0);
      }
    }
    if (refRoute) {
      const est = estimateRouteCostForFairy(refRoute, fairy, distScale, CONFIG);
      return {
        timeSec: est.estimatedTimeSec + 1.35,
        drainPct: est.estimatedDrainPct + 0.55,
      };
    }

    // 備援保守估算
    const speedMult = Math.max(0.25, getEffectiveMoveSpeedMultiplier(fairy, CONFIG) || 1.0);
    const drainMult = getChargeDrainMultiplier(fairy, CONFIG);
    const hSpd = ((CONFIG.moveSpeed / CM_PER_METER) * speedMult) / distScale;
    const vSpd = ((CONFIG.climbSpeed / CM_PER_METER) * speedMult) / distScale;
    const horizEst = Math.hypot(fairy.pos.x - desk.position.x, fairy.pos.z - desk.position.z) * 1.55 + 6.0;
    const vertEst = Math.abs(fairy.pos.y - desk.position.y) + 2.5;
    const tSec = horizEst / hSpd + vertEst / vSpd + 1.5;
    const drPct =
      ((horizEst + vertEst * CONFIG.climbCostMultiplier) * distScale * CM_PER_METER * CONFIG.walkCostPerUnit +
        tSec * CONFIG.idleDrainPerSecond) *
        drainMult +
      0.6;
    return { timeSec: tSec, drainPct: drPct };
  }

  /**
   * 【三.4】任何可選行程出發前，使用導航快取檢查「去程 + 預計停留 + 回桌機」的耗電與時間餘裕：
   * - 回傳 'SAFE' | 'QUEUED' | 'UNSAFE'
   * - 若冷快取達到單幀 3 筆上限則回傳 'QUEUED' 等下一幀再檢，絕不跳過檢查也不造成幀時間尖峰
   */
  function verifyExcursionRoundTripSafety(fairy, desk, goalKey, plannedDwellSec, distScale, secOfDay) {
    if (!navPlanner || !goalKey) return 'UNSAFE';
    const isLowCharge = fairy.charge < fairy.health * CONFIG.lowChargeRatioThreshold;
    const isSeniorDegraded = fairy.health < CONFIG.tierAgingMin;
    if (isLowCharge || isSeniorDegraded) return 'UNSAFE';

    const goalAnc = navPlanner.getAnchor(goalKey);
    if (!goalAnc) return 'UNSAFE';

    const dKey = `desk:${desk.id}`;
    const goalBase = goalAnc.groupBaseKey || goalKey;
    const curKey = fairy.navCurrentAnchor || dKey;
    const curBase = navPlanner.getAnchor(curKey)?.groupBaseKey || curKey;

    const routeThere =
      curBase === goalBase
        ? null
        : navPlanner.planAnchorToAnchor(curBase, goalBase, desk.id, false, 0);
    if (curBase !== goalBase && !routeThere) {
      return navPlanner.wasLastRequestQueued() ? 'QUEUED' : 'UNSAFE';
    }

    const routeHome = navPlanner.planAnchorToAnchor(goalBase, dKey, desk.id, false, 0);
    if (!routeHome) {
      return navPlanner.wasLastRequestQueued() ? 'QUEUED' : 'UNSAFE';
    }

    const costThere = routeThere
      ? estimateRouteCostForFairy(routeThere, fairy, distScale, CONFIG)
      : { estimatedTimeSec: 0.5, estimatedDrainPct: 0.1 };
    const costHome = estimateRouteCostForFairy(routeHome, fairy, distScale, CONFIG);

    const isGoalIndoor = sdfFlower2D(goalAnc.pos.x, goalAnc.pos.z) <= 0.0;
    const drainMult = getChargeDrainMultiplier(fairy, CONFIG);
    const dwellDrain = isGoalIndoor
      ? plannedDwellSec * CONFIG.idleDrainPerSecond * drainMult
      : 0;

    // 保留安全電量餘裕：確保返抵桌機後仍高於 0.36 × health（遠離 0.30 × health 低電量減速門檻）
    const safetyReservePct = Math.max(5.5, fairy.health * (CONFIG.lowChargeRatioThreshold + 0.07));
    // 將可能選用的非最短路線變體上限 (1.30×) 一併納入安全預算
    const totalDrainRequired =
      costThere.estimatedDrainPct * 1.30 +
      dwellDrain +
      costHome.estimatedDrainPct * 1.30 +
      0.85;

    if (fairy.charge - totalDrainRequired < safetyReservePct) {
      return 'UNSAFE';
    }

    const duskSec = CONFIG.dayFraction * CONFIG.gameDayRealSeconds; // 360.0s
    const totalTimeRequired =
      costThere.estimatedTimeSec * 1.30 +
      plannedDwellSec +
      costHome.estimatedTimeSec * 1.42 +
      11.0;

    if (secOfDay + totalTimeRequired > duskSec) {
      return 'UNSAFE';
    }

    return 'SAFE';
  }

  function initArrivalSubBehavior(fairy, arrivedAnchorKey) {
    fairy.subBehavior = null;
    if (cfgDiversityStrength <= 1e-3 || !arrivedAnchorKey || !navPlanner) return;

    const anc = navPlanner.getAnchor(arrivedAnchorKey);
    if (!anc) return;
    const cat = anc.category || anc.kind;
    const p = fairy.personality || {};
    const wl = Number(p.wanderlust ?? 0.5);

    // 雕塑、花槽、花園設施與花圃：有機會觸發「繞小圈 (CIRCLE_ORBIT)」
    const canOrbitCat =
      cat === 'ring_sculpture' ||
      cat === 'ring_planter' ||
      cat === 'court_prop' ||
      cat === 'court_garden' ||
      cat === 'ring_walk';
    if (canOrbitCat && rng.next() < (0.28 + 0.42 * wl) * cfgDiversityStrength) {
      const rad = rng.range(0.22, 0.36);
      const initAng = rng.range(0, Math.PI * 2);
      const loops = rng.next() < 0.45 ? 2.0 : 1.0;
      const dir = rng.next() < 0.5 ? 1 : -1;
      fairy.subBehavior = {
        type: 'CIRCLE_ORBIT',
        centerX: fairy.pos.x,
        centerZ: fairy.pos.z,
        baseY: fairy.pos.y,
        floorIndex: anc.floorIndex ?? 0,
        radiusM: rad,
        angleRad: initAng,
        dirSign: dir,
        sweptRad: 0,
        targetSweepRad: Math.PI * 2 * loops,
      };
      navTelemetry.diversity.circleOrbitsStarted += 1;
      return;
    }

    // 其餘停留點：啟動「懸停四處張望 / 面向小圈圓心 / 面向窗外」
    let baseYaw = fairy.facingYaw;
    let maxTurnSpan = 1.25;
    if (anc.clusterCenter) {
      const dx = anc.clusterCenter.x - fairy.pos.x;
      const dz = anc.clusterCenter.z - fairy.pos.z;
      if (Math.hypot(dx, dz) > 0.04) {
        baseYaw = Math.atan2(dx, dz);
        maxTurnSpan = 0.42; // 聚成小圈時主要面向圓心與左右同伴微轉交流
      }
    } else if (anc.lookYaw !== undefined) {
      baseYaw = anc.lookYaw;
      maxTurnSpan = 0.48; // 窗邊主要面向窗外風景張望
    }

    fairy.subBehavior = {
      type: 'HOVER_LOOK',
      baseYaw,
      maxTurnSpan,
      lookYaw: baseYaw + rng.range(-maxTurnSpan * 0.6, maxTurnSpan * 0.6),
      nextLookInSec: rng.range(1.4, 3.0),
    };
  }

  function stepLocalSubBehavior(fairy, simDtSec, walkSpeedMps, deductMovementCost) {
    const sb = fairy.subBehavior;
    if (!sb) return { movedHorizM: 0 };

    if (sb.type === 'CIRCLE_ORBIT') {
      const r = Math.max(0.16, Number(sb.radiusM) || 0.26);
      const orbitSpeedMps = Math.min(walkSpeedMps * 0.42, 1.35);
      const dAng = (orbitSpeedMps * simDtSec) / r;
      const nextAng = sb.angleRad + sb.dirSign * dAng;
      const nx = sb.centerX + Math.cos(nextAng) * r;
      const nz = sb.centerZ + Math.sin(nextAng) * r;
      const nextPt = { x: nx, y: sb.baseY, z: nz };

      // 嚴格驗證繞小圈軌跡不碰觸任何碰撞體
      let safe = true;
      if (navPlanner?.navRuntime) {
        const cols = navPlanner.navRuntime.collidersByFloor[sb.floorIndex || 0] || [];
        const fRad = navPlanner.navRuntime.meta?.fairyRadiusM ?? 0.15;
        for (let i = 0; i < cols.length; i++) {
          const c = cols[i];
          if (Math.hypot(nx - c.cx, nz - c.cz) <= c.boundRadiusXZ + fRad + 0.05) {
            safe = false;
            break;
          }
        }
      }

      if (!safe) {
        fairy.subBehavior = {
          type: 'HOVER_LOOK',
          baseYaw: fairy.facingYaw,
          maxTurnSpan: 1.0,
          lookYaw: fairy.facingYaw + rng.range(-0.8, 0.8),
          nextLookInSec: 2.0,
        };
        return { movedHorizM: 0 };
      }

      const dx = nx - fairy.pos.x;
      const dz = nz - fairy.pos.z;
      const chordM = Math.hypot(dx, dz);
      fairy.pos.x = nx;
      fairy.pos.y = sb.baseY;
      fairy.pos.z = nz;
      if (chordM > 1e-5) {
        fairy.facingYaw = lerpAngleRad(fairy.facingYaw, Math.atan2(dx, dz), Math.min(1, simDtSec * 10.0));
      }
      sb.angleRad = nextAng;
      sb.sweptRad += dAng;
      if (sb.sweptRad >= sb.targetSweepRad) {
        fairy.subBehavior = {
          type: 'HOVER_LOOK',
          baseYaw: fairy.facingYaw,
          maxTurnSpan: 0.9,
          lookYaw: fairy.facingYaw,
          nextLookInSec: 1.8,
        };
      }
      if (chordM > 0) {
        deductMovementCost(chordM, 0);
      }
      return { movedHorizM: chordM };
    }

    if (sb.type === 'HOVER_LOOK') {
      sb.nextLookInSec -= simDtSec;
      if (sb.nextLookInSec <= 0) {
        sb.nextLookInSec = rng.range(1.5, 3.4);
        sb.lookYaw = sb.baseYaw + rng.range(-sb.maxTurnSpan, sb.maxTurnSpan);
      }
      fairy.facingYaw = lerpAngleRad(fairy.facingYaw, sb.lookYaw, Math.min(1, simDtSec * 3.8));
    }
    return { movedHorizM: 0 };
  }

  function moveHorizontallyStraightFallback(fairy, goalX, goalZ, maxStepM) {
    // 直線飛行對照模式水平位移
    const dx = goalX - fairy.pos.x;
    const dz = goalZ - fairy.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 1e-5 || maxStepM <= 0) {
      return { movedM: 0, remainingM: dist };
    }
    const step = Math.min(maxStepM, dist);
    fairy.pos.x += (dx / dist) * step;
    fairy.pos.z += (dz / dist) * step;
    fairy.pos.y = fairy.floorY;
    fairy.facingYaw = Math.atan2(dx, dz);
    return { movedM: step, remainingM: dist - step };
  }

  function advanceFairyAlongNavRoute(fairy, simDtSec, walkSpeedMps, climbSpeedMps) {
    const route = fairy.navActiveRoute;
    if (!route || !Array.isArray(route.points3D) || route.points3D.length === 0) {
      return { horizMovedM: 0, climbMovedM: 0, finished: true };
    }
    const pts = route.points3D;
    if (pts.length === 1) {
      fairy.pos.x = pts[0].x;
      fairy.pos.y = pts[0].y;
      fairy.pos.z = pts[0].z;
      fairy.navCurrentAnchor = route.toKey || null;
      fairy.navActiveRoute = null;
      fairy.navSegIndex = 0;
      finalizeTripTracker(fairy);
      return { horizMovedM: 0, climbMovedM: 0, finished: true };
    }

    let remDt = simDtSec;
    let horizMovedM = 0;
    let climbMovedM = 0;

    while (remDt > 1e-7 && fairy.navSegIndex < pts.length - 1) {
      const idx = fairy.navSegIndex;
      const nxt = pts[idx + 1];
      const isClimb = route.segIsClimb?.[idx] === 1;
      const spd = Math.max(1e-4, isClimb ? climbSpeedMps : walkSpeedMps);

      const dx = nxt.x - fairy.pos.x;
      const dy = nxt.y - fairy.pos.y;
      const dz = nxt.z - fairy.pos.z;
      const dist = Math.hypot(dx, dy, dz);

      if (dist <= 1e-6) {
        fairy.navSegIndex += 1;
        continue;
      }

      const horizLen = Math.hypot(dx, dz);
      if (horizLen > 1e-4) {
        const targetYaw = Math.atan2(dx, dz);
        fairy.facingYaw = lerpAngleRad(fairy.facingYaw, targetYaw, Math.min(1, simDtSec * 12.0));
      }

      const maxMove = spd * remDt;
      if (maxMove >= dist) {
        fairy.pos.x = nxt.x;
        fairy.pos.y = nxt.y;
        fairy.pos.z = nxt.z;
        if (isClimb) climbMovedM += dist;
        else horizMovedM += dist;
        remDt -= dist / spd;
        fairy.navSegIndex += 1;
      } else {
        const t = maxMove / dist;
        fairy.pos.x += dx * t;
        fairy.pos.y += dy * t;
        fairy.pos.z += dz * t;
        if (isClimb) climbMovedM += maxMove;
        else horizMovedM += maxMove;
        remDt = 0;
      }
    }

    fairy.navCurrentAnchor = null;

    if (fairy.navSegIndex >= pts.length - 1) {
      const endPt = pts[pts.length - 1];
      fairy.pos.x = endPt.x;
      fairy.pos.y = endPt.y;
      fairy.pos.z = endPt.z;
      fairy.navCurrentAnchor = route.toKey || null;
      fairy.navActiveRoute = null;
      fairy.navSegIndex = 0;
      if (fairy._fromPlayerFreePos) fairy._fromPlayerFreePos = false;
      finalizeTripTracker(fairy);
      return { horizMovedM, climbMovedM, finished: true };
    }

    return { horizMovedM, climbMovedM, finished: false };
  }

  /**
   * 規劃並啟動外部控制精靈前往指定桌機或北側維修門的 A* 自動飛行路線（支援任意房間內出發與跨花瓣屋跨樓層 1F 中樞轉接）
   */
  function planPlayerRouteToGoalAnchor(fairy, goalAnchorKey, goalDeskId, goalLobe) {
    navPlanner.beginFrame(32);

    // 若精靈目前位於某間桌機房內（距某台桌機 <= 5.2m 且同樓層高度），先取該桌機錨點沿 0.10m 細網格出房門，避免粗網格隔牆
    let nearRoomDesk = null;
    let bestRoomDist = 5.2;
    for (let i = 0; i < allDeskTemplates.length; i++) {
      const dt = allDeskTemplates[i];
      if (Math.abs(fairy.pos.y - (dt.position.y + 0.96)) > 1.45) continue;
      const dHoriz = Math.hypot(fairy.pos.x - dt.position.x, fairy.pos.z - dt.position.z);
      if (dHoriz < bestRoomDist) {
        bestRoomDist = dHoriz;
        nearRoomDesk = dt;
      }
    }

    const planDirectFrom = (fromFairyOrAnchorKey, effDeskId) => {
      navPlanner.beginFrame(32);
      if (typeof fromFairyOrAnchorKey === 'string') {
        return navPlanner.planAnchorToAnchor(fromFairyOrAnchorKey, goalAnchorKey, effDeskId, true, 0);
      }
      fromFairyOrAnchorKey._fromPlayerFreePos = true;
      return navPlanner.planFromCurrentStateToAnchor(
        fromFairyOrAnchorKey,
        goalAnchorKey,
        effDeskId,
        0,
        { fallbackToV0IfQueued: true }
      );
    };

    // 1) 若在房間內，先嘗試由 `desk:${nearRoomDesk.id}` 出發
    if (nearRoomDesk) {
      if (`desk:${nearRoomDesk.id}` === goalAnchorKey) {
        return { points3D: [cloneVec3(fairy.pos)], fromKey: `desk:${nearRoomDesk.id}` };
      }
      const directFromDesk = navPlanner.planAnchorToAnchor(
        `desk:${nearRoomDesk.id}`,
        goalAnchorKey,
        nearRoomDesk.id,
        true,
        0
      );
      if (directFromDesk && Array.isArray(directFromDesk.points3D)) {
        return {
          points3D: [cloneVec3(fairy.pos), ...directFromDesk.points3D],
          fromKey: `desk:${nearRoomDesk.id}`,
        };
      }
      // 跨屋跨高樓層轉接：desk:A -> social:lobeA_1_0 (下井至 1F) -> social:goalLobe_1_0 (穿越大廳) -> goalAnchorKey (上井進房)
      const sHubKey = `social:${nearRoomDesk.lobe}_1_0`;
      const gHubKey = `social:${goalLobe || 1}_1_0`;
      const leg1 = navPlanner.planAnchorToAnchor(`desk:${nearRoomDesk.id}`, sHubKey, nearRoomDesk.id, true, 0);
      const leg2 =
        sHubKey === gHubKey
          ? { points3D: [] }
          : navPlanner.planAnchorToAnchor(sHubKey, gHubKey, 0, true, 0);
      const leg3 = navPlanner.planAnchorToAnchor(gHubKey, goalAnchorKey, goalDeskId || 0, true, 0);
      if (leg1 && leg2 && leg3) {
        return {
          points3D: [
            cloneVec3(fairy.pos),
            ...leg1.points3D,
            ...leg2.points3D,
            ...leg3.points3D,
          ],
          fromKey: `desk:${nearRoomDesk.id}`,
        };
      }
    }

    // 2) 由任意自由世界座標直接規劃
    const directFree = planDirectFrom(fairy, goalDeskId || fairy.homeDeskId || 0);
    if (directFree) return directFree;

    // 3) 自由座標位於某棟高樓層走廊／陽台時，經由該棟 1F 社交中樞轉接至目標屋
    let startLobe = fairy.lobe || 1;
    let bestLD = Infinity;
    for (let lk = 1; lk <= 6; lk++) {
      const lc = getLobeCenterXZ(lk);
      const dL = Math.hypot(fairy.pos.x - lc.x, fairy.pos.z - lc.z);
      if (dL < bestLD) {
        bestLD = dL;
        startLobe = lk;
      }
    }
    const sHubKey = `social:${startLobe}_1_0`;
    const gHubKey = `social:${goalLobe || 1}_1_0`;
    fairy._fromPlayerFreePos = true;
    navPlanner.beginFrame(32);
    const freeToHub = navPlanner.planFromCurrentStateToAnchor(
      fairy,
      sHubKey,
      fairy.homeDeskId || 0,
      0,
      { fallbackToV0IfQueued: true }
    );
    const hubToHub =
      sHubKey === gHubKey
        ? { points3D: [] }
        : navPlanner.planAnchorToAnchor(sHubKey, gHubKey, 0, true, 0);
    const hubToGoal = navPlanner.planAnchorToAnchor(gHubKey, goalAnchorKey, goalDeskId || 0, true, 0);
    if (freeToHub && hubToHub && hubToGoal) {
      return {
        points3D: [
          ...freeToHub.points3D,
          ...hubToHub.points3D,
          ...hubToGoal.points3D,
        ],
        fromKey: 'free_relay',
      };
    }
    return null;
  }

  function activatePendingControlledAutoFlyRoute(fairy) {
    if (!controlledAutoFlyState || !fairy || fairy.isDead) return false;
    if (!navPlanner || !cfgUseNavigation) return false;

    if (controlledAutoFlyState.type === 'desk') {
      const targetDeskId = controlledAutoFlyState.targetDeskId;
      const tpl = allDeskTemplates.find((t) => t.id === targetDeskId);
      if (!tpl) {
        controlledAutoFlyState = null;
        return false;
      }
      const stopPos = controlledAutoFlyState.stopPos;
      const distNow = Math.hypot(
        stopPos.x - fairy.pos.x,
        stopPos.y - fairy.pos.y,
        stopPos.z - fairy.pos.z
      );
      let route;
      if (distNow <= 1.25 && Math.abs(fairy.pos.y - stopPos.y) <= 1.2) {
        route = buildCustomRouteEndingAt(
          { points3D: [cloneVec3(fairy.pos), cloneVec3(stopPos)], fromKey: 'near' },
          stopPos,
          `desk:${targetDeskId}`
        );
      } else {
        const baseR = planPlayerRouteToGoalAnchor(
          fairy,
          `desk:${targetDeskId}`,
          targetDeskId,
          tpl.lobe
        );
        if (!baseR) {
          controlledAutoFlyState = null;
          return false;
        }
        route = buildCustomRouteEndingAt(baseR, stopPos, `desk:${targetDeskId}`);
      }
      controlledAutoFlyState.route = route;
      controlledAutoFlyState.pendingAfterUnplug = false;
      fairy.navActiveRoute = route;
      fairy.navSegIndex = 0;
      return true;
    }

    if (controlledAutoFlyState.type === 'north_gate') {
      const anc = navPlanner.getAnchor('north_gate:port');
      if (!anc) {
        controlledAutoFlyState = null;
        return false;
      }
      const stopPos = controlledAutoFlyState.stopPos || cloneVec3(anc.pos);
      const baseR = planPlayerRouteToGoalAnchor(
        fairy,
        'north_gate:port',
        fairy.homeDeskId || 0,
        6
      );
      if (!baseR) {
        controlledAutoFlyState = null;
        return false;
      }
      const route = buildCustomRouteEndingAt(baseR, stopPos, 'north_gate:port');
      controlledAutoFlyState.route = route;
      controlledAutoFlyState.pendingAfterUnplug = false;
      fairy.navActiveRoute = route;
      fairy.navSegIndex = 0;
      return true;
    }

    return false;
  }

  /**
   * 玩家操控中之精靈每步狀態機與碰撞物理更新（完全不消耗共用 rng，規則充放電與老化照常生效）
   */
  function stepControlledFairyMovementAndState(fairy, desk, simDtSec) {
    if (!fairy || fairy.isDead) {
      if (fairy) fairy.wingSpeed = 0;
      return;
    }

    const navActive = Boolean(cfgUseNavigation && navPlanner);
    const distScale = cfgWorldDistanceScale;
    const isAutoFlyMoving = Boolean(
      controlledAutoFlyState && !controlledAutoFlyState.pendingAfterUnplug && !playerMoveInput.hasInput
    );
    const speedMult = computeControlledSpeedMultiplier(fairy, { forAutoFly: isAutoFlyMoving });
    if (speedMult <= 0) {
      fairy.wingSpeed = 0;
      return;
    }
    const walkSpeedMps = ((CONFIG.moveSpeed / CM_PER_METER) * speedMult) / distScale;
    const climbSpeedMps = ((CONFIG.climbSpeed / CM_PER_METER) * speedMult) / distScale;
    const hoverClearanceM = CONFIG.usbHoverClearanceCm / CM_PER_METER;
    const usb = desk.usbPosition;
    const homeFloorY = desk.position.y;
    const handoffY = navActive ? homeFloorY + FLOOR_CRUISE_OFFSET_M : homeFloorY;
    const usbFrontGround = {
      x: desk.usbFrontGroundPos.x,
      y: handoffY,
      z: desk.usbFrontGroundPos.z,
    };

    const deductPlayerMoveCost = (horizM, climbM) => {
      if (puzzleModeEnabled) return false;
      if (fairy.isDead || fairy.isResting || fairy.charge <= CONFIG.minValue) {
        return false;
      }
      const equivMeters = horizM + climbM * CONFIG.climbCostMultiplier;
      if (equivMeters <= 0) return false;
      syncFairyZoneFlags(fairy);
      const drainMult = getChargeDrainMultiplier(fairy, CONFIG);
      const cost = equivMeters * distScale * CM_PER_METER * CONFIG.walkCostPerUnit * drainMult;
      fairy.charge = Math.max(CONFIG.minValue, fairy.charge - cost);
      if (fairy.charge < 1e-4) fairy.charge = 0;
      // 第 2 項：被外部控制的精靈於電量 0% 時不會因電量耗盡死亡
      return false;
    };

    if (playerImpactPauseSec > 0) {
      playerImpactPauseSec = Math.max(0, playerImpactPauseSec - simDtSec);
    }

    switch (fairy.usbState) {
      case USB_STATES.OUTSIDE: {
        // 若正在執行「快速前往」自動飛行，玩家按下任何移動鍵時立即取消自動飛行並交還手動操控
        if (controlledAutoFlyState && playerMoveInput.hasInput) {
          controlledAutoFlyState = null;
          fairy.navActiveRoute = null;
          fairy.navSegIndex = 0;
          fairy._fromPlayerFreePos = true;
        }

        if (controlledAutoFlyState) {
          if (!fairy.navActiveRoute) {
            if (!activatePendingControlledAutoFlyRoute(fairy)) {
              controlledAutoFlyState = null;
            }
          }
          if (controlledAutoFlyState && fairy.navActiveRoute) {
            const afRes = advanceFairyAlongNavRoute(fairy, simDtSec, walkSpeedMps, climbSpeedMps);
            syncFairyZoneFlags(fairy);
            let nearestLobe = fairy.lobe;
            let bestLD = Infinity;
            for (let lk = 1; lk <= 6; lk++) {
              const lc = getLobeCenterXZ(lk);
              const dL = Math.hypot(fairy.pos.x - lc.x, fairy.pos.z - lc.z);
              if (dL < bestLD) {
                bestLD = dL;
                nearestLobe = lk;
              }
            }
            if (bestLD < 34.0) fairy.lobe = nearestLobe;
            fairy.floorY = clamp(Math.round(fairy.pos.y / 4.5), 0, 3) * 4.5;

            if (afRes.horizMovedM + afRes.climbMovedM > 1e-5) {
              appendFairyTodayTrailPoint(fairy, false);
              if (simClock.isDaytime && fairy._isOutdoor) {
                fairy.visitedOutdoorToday = true;
              }
              deductPlayerMoveCost(afRes.horizMovedM, afRes.climbMovedM);
            }
            fairy.wingSpeed = 1.30;

            if (afRes.finished) {
              const fin = controlledAutoFlyState;
              controlledAutoFlyState = null;
              if (fin?.stopPos) {
                fairy.pos.x = fin.stopPos.x;
                fairy.pos.y = fin.stopPos.y;
                fairy.pos.z = fin.stopPos.z;
              }
              if (Number.isFinite(fin?.stopFacingYaw)) {
                fairy.facingYaw = fin.stopFacingYaw;
              }
              fairy._fromPlayerFreePos = true;
              fairy.navActiveRoute = null;
              fairy.navSegIndex = 0;
              syncFairyZoneFlags(fairy);
              fairy.wingSpeed = 0.82;
            }
            break;
          }
        }

        // 手動飛行操控（WASD 水平 + Space 上升 + Shift/Q 下降）
        const inp = playerMoveInput;
        let ix = inp.dx;
        let iz = inp.dz;
        const hLen = Math.hypot(ix, iz);
        if (hLen > 1.0) {
          ix /= hLen;
          iz /= hLen;
        }
        const iy = clamp(inp.dy, -1, 1);

        // 撞擊障礙後的輕微停頓衰減（0.14 秒內降速緩衝，不卡死）
        const pauseScale = playerImpactPauseSec > 0 ? 0.18 : 1.0;
        const stepDx = ix * walkSpeedMps * simDtSec * pauseScale;
        const stepDy = iy * climbSpeedMps * simDtSec * pauseScale;
        const stepDz = iz * walkSpeedMps * simDtSec * pauseScale;

        let movedAny = false;
        if (Math.abs(stepDx) > 1e-6 || Math.abs(stepDy) > 1e-6 || Math.abs(stepDz) > 1e-6) {
          const phys = ensurePlayerPhysics();
          const res = phys.resolvePlayerMove3D(fairy.pos, { x: stepDx, y: stepDy, z: stepDz });
          const actualDx = res.pos.x - fairy.pos.x;
          const actualDz = res.pos.z - fairy.pos.z;
          fairy.pos.x = res.pos.x;
          fairy.pos.y = res.pos.y;
          fairy.pos.z = res.pos.z;
          fairy.navCurrentAnchor = null;
          fairy._fromPlayerFreePos = true;
          syncFairyZoneFlags(fairy);

          // 同步更新目前所在圓形屋與樓層高度，確保室內共處結伴判定準確
          let nearestLobe = fairy.lobe;
          let bestLD = Infinity;
          for (let lk = 1; lk <= 6; lk++) {
            const lc = getLobeCenterXZ(lk);
            const dL = Math.hypot(fairy.pos.x - lc.x, fairy.pos.z - lc.z);
            if (dL < bestLD) {
              bestLD = dL;
              nearestLobe = lk;
            }
          }
          if (bestLD < 34.0) fairy.lobe = nearestLobe;
          const flIndex = clamp(Math.round(fairy.pos.y / 4.5), 0, 3);
          fairy.floorY = flIndex * 4.5;

          const actualHoriz = Math.hypot(actualDx, actualDz);
          if (actualHoriz > 1e-4) {
            fairy.facingYaw = Math.atan2(actualDx, actualDz);
          } else if (hLen > 0.1) {
            fairy.facingYaw = Math.atan2(ix, iz);
          }

          if (res.hitObstacle && playerImpactPauseSec <= 0.01) {
            // 若輸入方向顯著受阻，觸發輕微撞擊停頓
            const wantedLen = Math.hypot(stepDx, stepDy, stepDz);
            const gotLen = Math.hypot(res.horizMovedM, res.climbMovedM);
            if (gotLen < wantedLen * 0.55) {
              playerImpactPauseSec = 0.14;
              lastPlayerCollision = {
                worldDays: simClock.worldDays,
                colliderName: res.hitColliderName,
              };
            }
          }

          movedAny = res.horizMovedM + res.climbMovedM > 1e-5;
          if (movedAny) {
            appendFairyTodayTrailPoint(fairy, false);
            if (simClock.isDaytime && fairy._isOutdoor) {
              fairy.visitedOutdoorToday = true;
            }
            if (deductPlayerMoveCost(res.horizMovedM, res.climbMovedM)) break;
          }
        } else if (Number.isFinite(inp.firstPersonYaw)) {
          // 第一人稱懸停轉頭時同步精靈朝向
          fairy.facingYaw = inp.firstPersonYaw;
        }

        fairy.wingSpeed = movedAny ? 1.05 + 0.30 * speedMult : 0.82;
        break;
      }

      case USB_STATES.GOING_HOME: {
        // 支援兩種進入途徑：(A) H 鍵自動返家導航 (HORIZONTAL -> CLIMB)；(B) 近距離按 E 直接對準插入 (_manualShortClimb)
        const hoverY = usb.y + hoverClearanceM;
        if (fairy.goingHomePhase === 'HORIZONTAL') {
          if (navActive && fairy.navActiveRoute) {
            const res = advanceFairyAlongNavRoute(fairy, simDtSec, walkSpeedMps, climbSpeedMps);
            if (res.horizMovedM + res.climbMovedM > 1e-5) {
              appendFairyTodayTrailPoint(fairy, false);
            }
            fairy.wingSpeed = 1.25;
            if (deductPlayerMoveCost(res.horizMovedM, res.climbMovedM)) break;
            if (!res.finished) break;
          } else {
            const dx = usbFrontGround.x - fairy.pos.x;
            const dy = handoffY - fairy.pos.y;
            const dz = usbFrontGround.z - fairy.pos.z;
            const dist3 = Math.hypot(dx, dy, dz);
            const maxStep = walkSpeedMps * simDtSec;
            if (dist3 > maxStep && dist3 > 0.08) {
              const r = maxStep / dist3;
              const prevX = fairy.pos.x;
              const prevY = fairy.pos.y;
              const prevZ = fairy.pos.z;
              fairy.pos.x += dx * r;
              fairy.pos.y += dy * r;
              fairy.pos.z += dz * r;
              fairy.facingYaw = Math.atan2(dx, dz);
              fairy.wingSpeed = 1.25;
              const hm = Math.hypot(fairy.pos.x - prevX, fairy.pos.z - prevZ);
              const cm = Math.abs(fairy.pos.y - prevY);
              if (deductPlayerMoveCost(hm, cm)) break;
              break;
            }
          }

          fairy.pos.x = usbFrontGround.x;
          fairy.pos.y = handoffY;
          fairy.pos.z = usbFrontGround.z;
          fairy.floorY = homeFloorY;
          fairy.lobe = desk.lobe;
          fairy.navCurrentAnchor = `desk:${desk.id}`;
          fairy._fromPlayerFreePos = false;
          syncFairyZoneFlags(fairy);
          fairy.goingHomePhase = 'CLIMB';
          fairy._manualShortClimb = false;
          fairy.climbStartPos = cloneVec3(fairy.pos);
          fairy.climbEndPos = { x: usb.x, y: hoverY, z: usb.z };
          fairy.climbTotalDistM = Math.max(0.05, hoverY - handoffY) + USB_FRONT_HOVER_OFFSET_M;
          fairy.climbProgress = 0;
          break;
        }

        // CLIMB 階段
        const prevX = fairy.pos.x;
        const prevY = fairy.pos.y;
        const prevZ = fairy.pos.z;
        const deltaP = (climbSpeedMps * simDtSec) / Math.max(0.08, fairy.climbTotalDistM);
        fairy.climbProgress = Math.min(1, fairy.climbProgress + deltaP);

        if (fairy._manualShortClimb) {
          const u = fairy.climbProgress * fairy.climbProgress * (3 - 2 * fairy.climbProgress);
          fairy.pos.x = lerpNum(fairy.climbStartPos.x, usb.x, u);
          fairy.pos.y = lerpNum(fairy.climbStartPos.y, hoverY, u);
          fairy.pos.z = lerpNum(fairy.climbStartPos.z, usb.z, u);
        } else {
          const nextPt = evalUsbVerticalPathPos(desk, handoffY, hoverY, fairy.climbProgress);
          fairy.pos.x = nextPt.x;
          fairy.pos.y = nextPt.y;
          fairy.pos.z = nextPt.z;
        }
        fairy.facingYaw = desk.facingYaw;
        fairy.wingSpeed = 1.50;
        syncFairyZoneFlags(fairy);

        const climbDistM = Math.hypot(fairy.pos.x - prevX, fairy.pos.y - prevY, fairy.pos.z - prevZ);
        if (climbDistM > 0 && deductPlayerMoveCost(0, climbDistM)) break;

        if (fairy.climbProgress >= 1 - 1e-5) {
          fairy.pos.x = usb.x;
          fairy.pos.y = hoverY;
          fairy.pos.z = usb.z;
          fairy.floorY = homeFloorY;
          fairy.lobe = desk.lobe;
          fairy._manualShortClimb = false;
          autoReturnActive = false;
          syncFairyZoneFlags(fairy);
          transitionFairyState(fairy, desk, USB_STATES.PLUGGING_IN);
        }
        break;
      }

      case USB_STATES.PLUGGING_IN: {
        const startY = usb.y + hoverClearanceM;
        const pluggedY = usb.y;
        fairy.stateProgress = Math.min(
          1,
          fairy.stateProgress + simDtSec / Math.max(0.05, CONFIG.plugInDurationSec)
        );
        const ease = 1 - Math.pow(1 - fairy.stateProgress, 2);
        fairy.pos.x = usb.x;
        fairy.pos.z = usb.z;
        fairy.pos.y = lerpNum(startY, pluggedY, ease);
        fairy.facingYaw = desk.facingYaw;
        fairy.wingSpeed = lerpNum(1.1, CONFIG.restWingSpeedRatio, ease);
        syncFairyZoneFlags(fairy);

        if (fairy.stateProgress >= 1 - 1e-5) {
          fairy.pos.y = pluggedY;
          fairy.floorY = homeFloorY;
          fairy.lobe = desk.lobe;
          autoReturnActive = false;
          appendFairyTodayTrailPoint(fairy, true);
          transitionFairyState(fairy, desk, USB_STATES.RESTING);
        }
        break;
      }

      case USB_STATES.RESTING: {
        // 操控中休息時不自動於清晨拔出；待玩家按 E 或輸入移動方向鍵時拔出
        fairy.pos.x = usb.x;
        fairy.pos.y = usb.y;
        fairy.pos.z = usb.z;
        fairy.facingYaw = desk.facingYaw;
        fairy.wingSpeed = CONFIG.restWingSpeedRatio;
        syncFairyZoneFlags(fairy);
        if (playerMoveInput.hasInput) {
          transitionFairyState(fairy, desk, USB_STATES.UNPLUGGING);
        }
        break;
      }

      case USB_STATES.UNPLUGGING: {
        const hoverY = usb.y + hoverClearanceM;
        if (fairy.unplugPhase === 'PULL') {
          const pluggedY = usb.y;
          fairy.stateProgress = Math.min(
            1,
            fairy.stateProgress + simDtSec / Math.max(0.05, CONFIG.unplugDurationSec)
          );
          const ease = fairy.stateProgress * fairy.stateProgress * (3 - 2 * fairy.stateProgress);
          fairy.pos.x = usb.x;
          fairy.pos.z = usb.z;
          fairy.pos.y = lerpNum(pluggedY, hoverY, ease);
          fairy.facingYaw = desk.facingYaw;
          fairy.wingSpeed = lerpNum(CONFIG.restWingSpeedRatio, 1.35, ease);
          syncFairyZoneFlags(fairy);

          if (fairy.stateProgress >= 1 - 1e-5) {
            fairy.pos.y = hoverY;
            fairy.unplugPhase = 'DESCEND';
            fairy.climbStartPos = { x: usb.x, y: hoverY, z: usb.z };
            fairy.climbEndPos = cloneVec3(usbFrontGround);
            fairy.climbTotalDistM = Math.max(0.05, hoverY - handoffY) + USB_FRONT_HOVER_OFFSET_M;
            fairy.climbProgress = 0;
          }
        } else {
          const prevX = fairy.pos.x;
          const prevY = fairy.pos.y;
          const prevZ = fairy.pos.z;
          const deltaP = (climbSpeedMps * simDtSec) / fairy.climbTotalDistM;
          fairy.climbProgress = Math.min(1, fairy.climbProgress + deltaP);
          const nextPt = evalUsbVerticalPathPos(desk, handoffY, hoverY, 1.0 - fairy.climbProgress);
          fairy.pos.x = nextPt.x;
          fairy.pos.y = nextPt.y;
          fairy.pos.z = nextPt.z;
          fairy.facingYaw = desk.facingYaw;
          fairy.wingSpeed = 1.45;
          syncFairyZoneFlags(fairy);

          const climbDistM = Math.hypot(fairy.pos.x - prevX, fairy.pos.y - prevY, fairy.pos.z - prevZ);
          if (climbDistM > 0 && deductPlayerMoveCost(0, climbDistM)) break;

          if (fairy.climbProgress >= 1 - 1e-5) {
            fairy.pos.x = usbFrontGround.x;
            fairy.pos.y = handoffY;
            fairy.pos.z = usbFrontGround.z;
            fairy.floorY = homeFloorY;
            fairy.lobe = desk.lobe;
            fairy.navCurrentAnchor = `desk:${desk.id}`;
            fairy.navActiveRoute = null;
            fairy.navSegIndex = 0;
            fairy._fromPlayerFreePos = false;
            syncFairyZoneFlags(fairy);
            transitionFairyState(fairy, desk, USB_STATES.OUTSIDE);
            if (controlledAutoFlyState?.pendingAfterUnplug) {
              activatePendingControlledAutoFlyRoute(fairy);
            }
          }
        }
        break;
      }
    }
  }

  function stepSingleFairyMovementAndState(fairy, simDtSec) {
    const desk = desksById.get(fairy.homeDeskId);
    if (!desk) return;

    if (fairy.controlledBy || (controlledFairyId !== null && fairy.id === controlledFairyId)) {
      // 若為本機操控者則處理玩家輸入；若為未來其他外部 playerId stub 亦暫停 AI 路徑規劃與導航佇列
      if (controlledFairyId !== null && fairy.id === controlledFairyId) {
        stepControlledFairyMovementAndState(fairy, desk, simDtSec);
      }
      return;
    }

    const stopped = isFairyStopped(fairy, CONFIG);
    if (stopped) {
      fairy.wingSpeed = 0;
      if (!fairy.isDead && !fairy._wasStoppedLogged) {
        fairy._wasStoppedLogged = true;
        navTelemetry.frozen.uniqueTotalFairyIds.add(fairy.id);
        navTelemetry.frozen.totalFreezeEvents += 1;
        if (fairy._isIndoor) {
          navTelemetry.frozen.uniqueIndoorFairyIds.add(fairy.id);
          navTelemetry.frozen.indoorFreezeEvents += 1;
        }
        if (fairy.navActiveRoute || fairy.usbState === USB_STATES.GOING_HOME) {
          navTelemetry.frozen.uniqueMidRouteFairyIds.add(fairy.id);
          navTelemetry.frozen.midRouteFreezeEvents += 1;
        }
        if (navTelemetry.frozen.samples.length < 24) {
          navTelemetry.frozen.samples.push({
            day: Number(simClock.worldDays.toFixed(3)),
            fairyId: fairy.id,
            deskId: desk.id,
            floor: desk.floor,
            ageDays: Number(fairy.gameDays.toFixed(1)),
            health: Number(fairy.health.toFixed(2)),
            charge: Number(fairy.charge.toFixed(2)),
            routeLengthM: fairy.routeReport?.pathLengthM || 0,
            usbState: fairy.usbState,
            isIndoor: fairy._isIndoor,
            position: cloneVec3(fairy.pos),
          });
        }
      }
      if (fairy._eveningAttempt) {
        recordCompletedEveningAttempt(
          fairy,
          desk,
          fairy.isDead ? 'died_en_route' : (fairy._isIndoor ? 'frozen_indoor' : 'frozen_outdoor')
        );
      }
      return;
    }
    fairy._wasStoppedLogged = false;

    const navActive = Boolean(cfgUseNavigation && navPlanner);
    const daytime = simClock.isDaytime;
    const phase = simClock.phase;
    const distScale = cfgWorldDistanceScale;
    const speedMult = getEffectiveMoveSpeedMultiplier(fairy, CONFIG);
    // 僅在移動層套用 WORLD_DISTANCE_SCALE：視覺飛行速度 = 規則速度 / distScale
    const walkSpeedMps = ((CONFIG.moveSpeed / CM_PER_METER) * speedMult) / distScale;
    const climbSpeedMps = ((CONFIG.climbSpeed / CM_PER_METER) * speedMult) / distScale;
    const hoverClearanceM = CONFIG.usbHoverClearanceCm / CM_PER_METER;
    const arriveM = CONFIG.homeFrontArriveCm / CM_PER_METER;
    const waypointM = CONFIG.waypointReachCm / CM_PER_METER;
    const usb = desk.usbPosition;
    const handoffY = navActive ? fairy.floorY + FLOOR_CRUISE_OFFSET_M : fairy.floorY;
    const usbFrontGround = {
      x: desk.usbFrontGroundPos.x,
      y: handoffY,
      z: desk.usbFrontGroundPos.z,
    };

    const deductMovementCost = (horizM, climbM) => {
      const equivMeters = horizM + climbM * CONFIG.climbCostMultiplier;
      if (equivMeters <= 0) return false;
      syncFairyZoneFlags(fairy);
      const chargeBefore = fairy.charge;
      const deathCheck = applyWalkCostPure(
        fairy,
        desk,
        equivMeters * distScale * CM_PER_METER,
        simClock.worldDays,
        CONFIG
      );
      if (fairy._tripTracker) {
        const idleRate = (!daytime || !fairy._isOutdoor)
          ? CONFIG.idleDrainPerSecond * getChargeDrainMultiplier(fairy, CONFIG)
          : 0;
        fairy._tripTracker.grossDrainPct += Math.max(0, chargeBefore - fairy.charge) + idleRate * simDtSec;
      }
      if (deathCheck.newlyDead) {
        if (fairy._eveningAttempt) {
          recordCompletedEveningAttempt(fairy, desk, 'died_en_route');
        }
        emitSimEvent('death', {
          fairyId: fairy.id,
          deskId: desk.id,
          cause: deathCheck.cause,
          rawCause: deathCheck.rawCause,
          reason: deathCheck.reason,
          position: cloneVec3(fairy.pos),
        });
        return true;
      }
      return false;
    };

    switch (fairy.usbState) {
      case USB_STATES.OUTSIDE: {
        if (!navActive) {
          fairy.pos.y = fairy.floorY;
        }
        const secOfDay = phase * CONFIG.gameDayRealSeconds;
        const duskSec = CONFIG.dayFraction * CONFIG.gameDayRealSeconds; // 360.0s
        const baseGoHomeSec = (CONFIG.dayFraction - CONFIG.homeLeadFraction) * CONFIG.gameDayRealSeconds; // 312.0s

        // 【三.3】傍晚返家時間依 punctuality 抖動，並強制受「返家路徑時間×1.42 + 9s」與電量安全餘裕保護
        // （上午與正午 secOfDay < 195s 距離返家尚有 >80s 餘裕，免去每 tick 重複查詢返家路徑）
        const puncOffset =
          daytime && cfgDiversityStrength > 1e-3 && navActive
            ? Number(fairy.dailySchedule?.eveningOffsetSec) || 0
            : 0;
        let effectiveGoHomeSec = baseGoHomeSec + puncOffset;
        let emergencyBatteryHome = false;
        if (daytime && secOfDay >= 195 && cfgDiversityStrength > 1e-3 && navActive) {
          const estHome = estimateSafeHomeReturnFromCurrent(fairy, desk, distScale);
          const latestSafeSec = duskSec - Math.max(14.0, estHome.timeSec * 1.42 + 9.0);
          effectiveGoHomeSec = Math.min(baseGoHomeSec + puncOffset, latestSafeSec);

          // 若下午在室內且電量接近返家安全保留線，若無足夠時間去補電則提前安全返家
          const reserveNeed = Math.max(4.5, fairy.health * (CONFIG.lowChargeRatioThreshold + 0.04));
          if (secOfDay >= 230 && !fairy._isOutdoor && fairy.charge <= estHome.drainPct * 1.35 + reserveNeed) {
            if (duskSec - secOfDay < 55) {
              emergencyBatteryHome = true;
            }
          }
        }

        const shouldGoHome = !daytime || secOfDay >= effectiveGoHomeSec || emergencyBatteryHome;
        if (shouldGoHome) {
          if (daytime) {
            recordEveningDepartureSec(secOfDay);
          }
          fairy.targetPos = null;
          fairy.pendingGoalKey = null;
          fairy.pendingGoalMode = null;
          fairy.subBehavior = null;
          fairy.companionPartnerId = null;
          fairy.goingHomePhase = 'HORIZONTAL';
          if (navActive) {
            const isUrgent = fairy.health < CONFIG.tierAgingMin || fairy.charge < fairy.health * 0.42 || secOfDay > 322;
            const vId = navPlanner.selectVariantForFairy(fairy, rng, cfgDiversityStrength, {
              preferShortest: isUrgent,
            });
            let homeRoute = navPlanner.planReturnHomeFromCurrentState(fairy, desk.id, vId);
            if (homeRoute && !isUrgent) {
              homeRoute = navPlanner.applyPersonalCruiseHeightToRoute(homeRoute, fairy, cfgDiversityStrength, rng);
            }
            startTrackingRouteOnFairy(fairy, homeRoute, distScale);
          } else {
            fairy.navActiveRoute = null;
          }

          // 記錄傍晚返家嘗試指標（分樓層與年齡層）
          const ageB = getAgeBucketKey(fairy.gameDays);
          const faKey = `${desk.floor}F_${ageB}`;
          navTelemetry.eveningTotal.attempts += 1;
          if (navTelemetry.eveningByFloor[desk.floor]) navTelemetry.eveningByFloor[desk.floor].attempts += 1;
          if (navTelemetry.eveningByAge[ageB]) navTelemetry.eveningByAge[ageB].attempts += 1;
          if (!navTelemetry.eveningByFloorAndAge[faKey]) {
            navTelemetry.eveningByFloorAndAge[faKey] = {
              attempts: 0,
              beforeDusk: 0,
              lateNight: 0,
              failedStopOrDead: 0,
            };
          }
          navTelemetry.eveningByFloorAndAge[faKey].attempts += 1;

          fairy._eveningAttempt = {
            startWorldDays: simClock.worldDays,
            startSecOfDay: secOfDay,
            floor: desk.floor,
            ageBucket: ageB,
            ageDays: fairy.gameDays,
            startCharge: fairy.charge,
            routeLengthM: fairy.routeReport?.pathLengthM || 0,
          };

          transitionFairyState(fairy, desk, USB_STATES.GOING_HOME);
          break;
        }

        // 【三.4】規則一律優先：低電量 (charge < 0.30 × health) 或高齡 (health < 40%) 時不閒晃，直接去最近陽光區／同層陽台
        const isLowCharge = fairy.charge < fairy.health * CONFIG.lowChargeRatioThreshold;
        const isSeniorDegraded = fairy.health < CONFIG.tierAgingMin;
        const isRestrictedFairy = isLowCharge || isSeniorDegraded;
        const secUntilGoHome = Math.max(0, effectiveGoHomeSec - secOfDay);

        if (isRestrictedFairy && navActive) {
          fairy.subBehavior = null;
          fairy.companionPartnerId = null;
          if (fairy.aiActivityMode === 'EXPLORE_WANDER') {
            fairy.aiActivityMode = daytime ? 'CHARGE_OUTDOOR' : 'SOCIAL_INDOOR';
          }
          const toStr = String(fairy.navActiveRoute?.toKey || '');
          const curStr = String(fairy.navCurrentAnchor || '');
          const isFarAnchor = (s) =>
            s.startsWith('garden:') ||
            s.startsWith('ring') ||
            s.startsWith('court_') ||
            s.startsWith('window:') ||
            s.startsWith('bridge:');
          if (isFarAnchor(toStr)) {
            fairy.navActiveRoute = null;
            fairy.pendingGoalKey = null;
          }
          if (isFarAnchor(curStr)) {
            fairy.aiActivityMode = daytime ? 'CHARGE_OUTDOOR' : 'SOCIAL_INDOOR';
            fairy.aiWaitTimer = 0;
          }
        }

        const p = fairy.personality || {};
        const wl = clamp(Number(p.wanderlust ?? 0.5), 0, 1);
        const soc = clamp(Number(p.sociability ?? 0.5), 0, 1);
        const maxDailyWanderStops = cfgDiversityStrength > 1e-3
          ? Math.max(1, Math.round((1.0 + 2.6 * wl) * cfgDiversityStrength))
          : 0;

        if (daytime) {
          if (!fairy.visitedOutdoorToday || fairy.charge < fairy.health * CONFIG.aiChargeSeekRatio) {
            if (fairy.aiActivityMode !== 'CHARGE_OUTDOOR') {
              fairy.aiActivityMode = 'CHARGE_OUTDOOR';
              fairy.targetPos = null;
              fairy.pendingGoalKey = null;
              fairy.subBehavior = null;
              if (navActive && fairy.navActiveRoute && !String(fairy.navActiveRoute.toKey).startsWith('sun_')) {
                fairy.navActiveRoute = null;
              }
            }
          } else if (
            isSeniorDegraded &&
            navActive &&
            fairy.aiActivityMode === 'SOCIAL_INDOOR' &&
            secUntilGoHome > 30 &&
            secUntilGoHome <= 75 &&
            fairy.charge < fairy.health * 0.96
          ) {
            const drainMult = getChargeDrainMultiplier(fairy, CONFIG);
            const idleBeforeHome = secUntilGoHome * CONFIG.idleDrainPerSecond * drainMult;
            const socBase = `social:${desk.lobe}_${desk.floor}_0`;
            const dKey = `desk:${desk.id}`;
            const socToDeskR = navPlanner.planAnchorToAnchor(socBase, dKey, desk.id, true, 0);
            const socToDeskDrain = estimateRouteCostForFairy(socToDeskR, fairy, distScale, CONFIG).estimatedDrainPct;
            const stayEndCharge = fairy.charge - idleBeforeHome - socToDeskDrain;

            const nearSunKey = navPlanner.pickSunAnchorForFairy(desk, fairy, rng, { preferNearestOnly: true });
            const sunToDeskR = nearSunKey ? navPlanner.planAnchorToAnchor(nearSunKey, dKey, desk.id, true, 0) : null;
            const sunEndCharge =
              fairy.health - estimateRouteCostForFairy(sunToDeskR, fairy, distScale, CONFIG).estimatedDrainPct;

            if (sunEndCharge > stayEndCharge + 1.5 && fairy.charge > socToDeskDrain + 2.5) {
              fairy.aiActivityMode = 'CHARGE_OUTDOOR';
              fairy.targetPos = null;
              fairy.pendingGoalKey = null;
              fairy.navActiveRoute = null;
              fairy.aiWaitTimer = 0;
            }
          }

          if (fairy.aiActivityMode === 'CHARGE_OUTDOOR' && fairy._isOutdoor) {
            fairy.outdoorStaySimSec += simDtSec;
            if (
              fairy.outdoorStaySimSec >= 10 &&
              fairy.charge >= fairy.health * CONFIG.aiChargeFullRatio - 0.25
            ) {
              fairy.visitedOutdoorToday = true;

              let canLeaveSun = true;
              if (isSeniorDegraded && navActive) {
                if (secUntilGoHome < 80) {
                  canLeaveSun = false;
                } else {
                  const socBase = `social:${desk.lobe}_${desk.floor}_0`;
                  const curSunBase =
                    navPlanner.getAnchor(fairy.navCurrentAnchor)?.groupBaseKey ||
                    navPlanner.pickSunAnchorForFairy(desk, fairy, rng, { preferNearestOnly: true });
                  const sunSocR = curSunBase
                    ? navPlanner.planAnchorToAnchor(curSunBase, socBase, 0, true, 0)
                    : null;
                  const roundTripDrain =
                    estimateRouteCostForFairy(sunSocR, fairy, distScale, CONFIG).estimatedDrainPct * 2.0;
                  if (fairy.charge - roundTripDrain < fairy.health * CONFIG.lowChargeRatioThreshold) {
                    canLeaveSun = false;
                  }
                }
              }

              if (canLeaveSun) {
                // 健康且電量充足時，在「出去充電」與「社交」之間依好奇心加入多樣化閒晃與停留
                const wantsExplore =
                  !isRestrictedFairy &&
                  cfgDiversityStrength > 1e-3 &&
                  fairy.wanderStopsDoneToday < maxDailyWanderStops &&
                  secUntilGoHome > 68 &&
                  rng.next() < clamp((0.45 + 0.52 * wl - 0.18 * soc) * cfgDiversityStrength + 0.18, 0, 0.96);

                fairy.aiActivityMode = wantsExplore ? 'EXPLORE_WANDER' : 'SOCIAL_INDOOR';
                fairy.targetPos = null;
                fairy.pendingGoalKey = null;
                fairy.subBehavior = null;
                if (navActive && fairy.navActiveRoute && String(fairy.navActiveRoute.toKey).startsWith('sun_')) {
                  fairy.navActiveRoute = null;
                }
                fairy.aiWaitTimer = 0;
              } else {
                fairy.aiWaitTimer = Math.max(fairy.aiWaitTimer, 4.0);
              }
            }
          }
        } else {
          fairy.aiActivityMode = 'SOCIAL_INDOOR';
        }

        if (navActive) {
          let movedAny = false;
          if (fairy.navActiveRoute) {
            const res = advanceFairyAlongNavRoute(fairy, simDtSec, walkSpeedMps, climbSpeedMps);
            movedAny = res.horizMovedM + res.climbMovedM > 1e-5;
            if (movedAny) {
              appendFairyTodayTrailPoint(fairy, false);
            }
            if (res.finished) {
              appendFairyTodayTrailPoint(fairy, true);
              recordFairyPlaceVisit(fairy, fairy.navCurrentAnchor);
              initArrivalSubBehavior(fairy, fairy.navCurrentAnchor);
              fairy.companionPartnerId = null;

              if (fairy.aiActivityMode === 'EXPLORE_WANDER') {
                fairy.wanderStopsDoneToday = (fairy.wanderStopsDoneToday || 0) + 1;
                fairy.aiWaitTimer = rng.range(3.6, 8.5) * (0.75 + 0.5 * (1.0 - wl));
              } else if (fairy.aiActivityMode === 'CHARGE_OUTDOOR') {
                fairy.aiWaitTimer = rng.range(CONFIG.aiRestMin * 2.0, CONFIG.aiRestMax * 2.5);
              } else {
                fairy.aiWaitTimer = rng.range(CONFIG.aiRestMin * 2.4, CONFIG.aiRestMax * 3.4) * (0.8 + 0.5 * soc);
              }
            }
            if (deductMovementCost(res.horizMovedM, res.climbMovedM)) break;
          } else if (fairy.aiWaitTimer > 0) {
            fairy.aiWaitTimer = Math.max(0, fairy.aiWaitTimer - simDtSec);
            if (fairy.aiActivityMode === 'SOCIAL_INDOOR' && fairy._isIndoor) {
              fairy.socialStaySimSec = (fairy.socialStaySimSec || 0) + simDtSec;
            }
            const subRes = stepLocalSubBehavior(fairy, simDtSec, walkSpeedMps, deductMovementCost);
            if (subRes.movedHorizM > 1e-5) {
              movedAny = true;
              appendFairyTodayTrailPoint(fairy, false);
            }
            if (fairy.isDead) break;
          } else {
            fairy.subBehavior = null;
            const checkOccupied = (k) => isAnchorOccupiedByOtherFairy(k, fairy.id);
            let goalKey = fairy.pendingGoalKey || null;
            let isOptionalExcursionGoal = fairy.pendingGoalMode === 'OPTIONAL';

            if (!goalKey) {
              if (daytime && fairy.aiActivityMode === 'CHARGE_OUTDOOR') {
                if (fairy.navCurrentAnchor && fairy.navCurrentAnchor.startsWith('sun_') && fairy._isOutdoor) {
                  recordFairyPlaceVisit(fairy, fairy.navCurrentAnchor);
                  initArrivalSubBehavior(fairy, fairy.navCurrentAnchor);
                  fairy.aiWaitTimer = rng.range(2.5, 5.0);
                } else {
                  goalKey = navPlanner.pickSunAnchorForFairy(desk, fairy, rng, {
                    preferNearestOnly: isRestrictedFairy,
                    isSlotOccupied: checkOccupied,
                    diversityStrength: cfgDiversityStrength,
                  });
                  isOptionalExcursionGoal = false;
                }
              } else if (daytime && fairy.aiActivityMode === 'EXPLORE_WANDER' && !isRestrictedFairy && cfgDiversityStrength > 1e-3) {
                isOptionalExcursionGoal = true;
                // 若剛完成一站停留且好奇心高、時間充裕，可「沿著感興趣的物件移動」至鄰近設施，否則回同層社交
                if (fairy.wanderStopsDoneToday >= maxDailyWanderStops || secUntilGoHome < 62) {
                  fairy.aiActivityMode = 'SOCIAL_INDOOR';
                  isOptionalExcursionGoal = false;
                } else {
                  // 1) 嘗試與伴侶／親密同層鄰居並肩飛行 (PARTNER_PAIR_FLY)
                  const buddy = findPreferredBuddyForFairy(fairy, desk);
                  const buddyGoal = buddy?.navActiveRoute?.toKey || null;
                  if (
                    buddy &&
                    buddyGoal &&
                    !buddyGoal.startsWith('desk:') &&
                    !buddyGoal.startsWith('social:') &&
                    rng.next() < (0.25 + 0.55 * soc) * cfgDiversityStrength
                  ) {
                    const nearBuddyLinks = navPlanner.getNearbyAlongObjectAnchors(buddyGoal);
                    goalKey = nearBuddyLinks.length > 0 && checkOccupied(buddyGoal)
                      ? nearBuddyLinks[0]
                      : buddyGoal;
                    fairy.companionPartnerId = buddy.id;
                    navTelemetry.diversity.partnerPairFlights += 1;
                  }

                  // 2) 若目前已在興趣點旁，有機會沿著步道／花圃連續移動到下一個鄰近標記 (ALONG_OBJECT)
                  if (!goalKey && fairy.navCurrentAnchor && !fairy.navCurrentAnchor.startsWith('sun_') && !fairy.navCurrentAnchor.startsWith('social:')) {
                    const alongList = navPlanner.getNearbyAlongObjectAnchors(fairy.navCurrentAnchor);
                    const unvisitedAlong = alongList.filter((k) => !(fairy.visitedPlaceKeysToday || []).includes(k));
                    const poolAlong = unvisitedAlong.length > 0 ? unvisitedAlong : alongList;
                    if (poolAlong.length > 0 && rng.next() < (0.42 + 0.38 * wl) * cfgDiversityStrength) {
                      goalKey = poolAlong[Math.floor(rng.next() * poolAlong.length) % poolAlong.length];
                      navTelemetry.diversity.alongObjectChains += 1;
                    }
                  }

                  // 3) 依個性特質與偏愛地點加權選擇目標
                  if (!goalKey) {
                    goalKey = navPlanner.pickDiversifiedActivityAnchor(desk, fairy, rng, cfgDiversityStrength, {
                      isSlotOccupied: checkOccupied,
                    });
                  }
                }
              }

              // SOCIAL_INDOOR（或對照組 diversity=0 時的基準行為）
              if (!goalKey && fairy.aiActivityMode !== 'CHARGE_OUTDOOR') {
                if (cfgDiversityStrength <= 1e-3) {
                  // 行為多樣化強度 = 0：完全維持原有對照行為
                  const plentyOfDayLeft = daytime && phase < CONFIG.dayFraction - CONFIG.homeLeadFraction - 0.12;
                  const plentyOfCharge = fairy.charge >= fairy.health * (CONFIG.aiChargeSeekRatio + 0.10);
                  if (
                    !isRestrictedFairy &&
                    !fairy.visitedLeisureToday &&
                    plentyOfDayLeft &&
                    plentyOfCharge &&
                    rng.next() < OUTDOOR_LEISURE_GROUND_VISIT_CHANCE * 0.35
                  ) {
                    fairy.visitedLeisureToday = true;
                    goalKey = navPlanner.pickOutdoorGroundLeisureAnchor(fairy.lobe, rng);
                  } else {
                    const ownSocialPrefix = `social:${desk.lobe}_${desk.floor}_`;
                    if (
                      fairy.navCurrentAnchor &&
                      fairy.navCurrentAnchor.startsWith(ownSocialPrefix) &&
                      !checkOccupied(fairy.navCurrentAnchor) &&
                      rng.next() < 0.72
                    ) {
                      goalKey = fairy.navCurrentAnchor;
                    } else {
                      goalKey = navPlanner.pickSocialAnchorForDeskFloor(desk.lobe, desk.floor, rng, checkOccupied);
                    }
                  }
                  isOptionalExcursionGoal = false;
                } else {
                  // 已在陽台社交滿一段時間、電量與時間充裕且好奇心高者，可再次出門去窗邊／步橋／偏愛地點走走
                  const canDoAfternoonStroll =
                    daytime &&
                    !isRestrictedFairy &&
                    fairy.socialStaySimSec >= 28 &&
                    fairy.wanderStopsDoneToday < maxDailyWanderStops &&
                    secUntilGoHome > 82 &&
                    fairy.charge >= fairy.health * 0.88 &&
                    rng.next() < wl * (1.0 - 0.45 * soc) * cfgDiversityStrength * 0.48;

                  if (canDoAfternoonStroll) {
                    fairy.aiActivityMode = 'EXPLORE_WANDER';
                    fairy.socialStaySimSec = 0;
                    goalKey = navPlanner.pickDiversifiedActivityAnchor(desk, fairy, rng, cfgDiversityStrength, {
                      isSlotOccupied: checkOccupied,
                    });
                    isOptionalExcursionGoal = true;
                  } else {
                    const ownSocialPrefix = `social:${desk.lobe}_${desk.floor}_`;
                    const buddy = soc > 0.25 ? findPreferredBuddyForFairy(fairy, desk) : null;
                    const buddyOnSameBalcony =
                      buddy &&
                      String(buddy.navCurrentAnchor || '').startsWith(ownSocialPrefix)
                        ? buddy.pos
                        : null;

                    if (
                      fairy.navCurrentAnchor &&
                      fairy.navCurrentAnchor.startsWith(ownSocialPrefix) &&
                      !checkOccupied(fairy.navCurrentAnchor) &&
                      rng.next() < 0.65 + 0.22 * soc
                    ) {
                      goalKey = fairy.navCurrentAnchor;
                    } else {
                      goalKey = navPlanner.pickSocialAnchorForDeskFloor(
                        desk.lobe,
                        desk.floor,
                        rng,
                        checkOccupied,
                        buddyOnSameBalcony
                      );
                    }
                    isOptionalExcursionGoal = false;
                  }
                }
              }
            }

            if (goalKey) {
              // 【三.4】對所有可選閒晃行程，在出發前強制以導航快取驗證「去程 + 回桌機」耗電與時間餘裕
              if (isOptionalExcursionGoal && daytime) {
                const safetyStatus = verifyExcursionRoundTripSafety(
                  fairy,
                  desk,
                  goalKey,
                  7.0,
                  distScale,
                  secOfDay
                );
                if (safetyStatus === 'QUEUED') {
                  fairy.pendingGoalKey = goalKey;
                  fairy.pendingGoalMode = 'OPTIONAL';
                  fairy.aiWaitTimer = 0;
                  markAnchorClaimedInTick(goalKey, fairy.id);
                  goalKey = null;
                } else if (safetyStatus === 'UNSAFE') {
                  // 餘裕不足立即取消可選行程，退回安全社交或補電
                  navTelemetry.diversity.cancelledUnsafeTrips += 1;
                  fairy.pendingGoalKey = null;
                  fairy.pendingGoalMode = null;
                  fairy.companionPartnerId = null;
                  fairy.aiActivityMode = fairy.charge < fairy.health * 0.90 ? 'CHARGE_OUTDOOR' : 'SOCIAL_INDOOR';
                  goalKey = fairy.aiActivityMode === 'CHARGE_OUTDOOR'
                    ? navPlanner.pickSunAnchorForFairy(desk, fairy, rng, { preferNearestOnly: true })
                    : navPlanner.pickSocialAnchorForDeskFloor(desk.lobe, desk.floor, rng, checkOccupied);
                  isOptionalExcursionGoal = false;
                }
              }
            }

            if (goalKey) {
              markAnchorClaimedInTick(goalKey, fairy.id);
              if (fairy.navCurrentAnchor === goalKey) {
                fairy.pendingGoalKey = null;
                fairy.pendingGoalMode = null;
                recordFairyPlaceVisit(fairy, goalKey);
                initArrivalSubBehavior(fairy, goalKey);
                fairy.aiWaitTimer = rng.range(CONFIG.aiRestMin * 1.8, CONFIG.aiRestMax * 2.8);
              } else {
                // 若為與伴侶並肩飛行，挑選互補車道變體 (V1 左車道 vs V2 右車道) 呈現並肩同行
                let vId = navPlanner.selectVariantForFairy(fairy, rng, cfgDiversityStrength, {
                  preferShortest: isRestrictedFairy,
                });
                if (fairy.companionPartnerId && !isRestrictedFairy && cfgDiversityStrength > 0.1) {
                  vId = fairy.id < fairy.companionPartnerId ? 1 : 2;
                }

                let nextRoute = navPlanner.planFromCurrentStateToAnchor(fairy, goalKey, desk.id, vId);
                if (nextRoute) {
                  if (!isRestrictedFairy) {
                    nextRoute = navPlanner.applyPersonalCruiseHeightToRoute(
                      nextRoute,
                      fairy,
                      cfgDiversityStrength,
                      rng
                    );
                  }
                  fairy.pendingGoalKey = null;
                  fairy.pendingGoalMode = null;
                  startTrackingRouteOnFairy(fairy, nextRoute, distScale);
                  const res = advanceFairyAlongNavRoute(fairy, simDtSec, walkSpeedMps, climbSpeedMps);
                  movedAny = res.horizMovedM + res.climbMovedM > 1e-5;
                  if (movedAny) appendFairyTodayTrailPoint(fairy, false);
                  if (res.finished) {
                    appendFairyTodayTrailPoint(fairy, true);
                    recordFairyPlaceVisit(fairy, fairy.navCurrentAnchor);
                    initArrivalSubBehavior(fairy, fairy.navCurrentAnchor);
                    fairy.aiWaitTimer = fairy.aiActivityMode === 'CHARGE_OUTDOOR'
                      ? rng.range(CONFIG.aiRestMin * 2.0, CONFIG.aiRestMax * 2.5)
                      : rng.range(CONFIG.aiRestMin * 2.4, CONFIG.aiRestMax * 3.2);
                  }
                  if (deductMovementCost(res.horizMovedM, res.climbMovedM)) break;
                } else if (navPlanner.wasLastRequestQueued()) {
                  fairy.pendingGoalKey = goalKey;
                  fairy.pendingGoalMode = isOptionalExcursionGoal ? 'OPTIONAL' : 'CORE';
                  fairy.aiWaitTimer = 0;
                } else {
                  fairy.pendingGoalKey = null;
                  fairy.pendingGoalMode = null;
                  fairy.aiWaitTimer = 1.0;
                }
              }
            }
          }
          fairy.wingSpeed = movedAny ? 1.0 + 0.25 * speedMult : 0.85;
          break;
        }

        // 直線飛行對照模式（GUI 關閉導航時）
        let movedM = 0;
        if (fairy.targetPos) {
          const res = moveHorizontallyStraightFallback(
            fairy,
            fairy.targetPos.x,
            fairy.targetPos.z,
            walkSpeedMps * simDtSec
          );
          movedM = res.movedM;
          if (res.remainingM <= waypointM) {
            fairy.targetPos = null;
            fairy.aiWaitTimer = fairy.aiActivityMode === 'CHARGE_OUTDOOR'
              ? rng.range(CONFIG.aiRestMin, CONFIG.aiRestMax)
              : rng.range(CONFIG.aiRestMin * 1.4, CONFIG.aiRestMax * 1.8);
          }
        } else if (fairy.aiWaitTimer > 0) {
          fairy.aiWaitTimer = Math.max(0, fairy.aiWaitTimer - simDtSec);
        } else {
          fairy.targetPos = chooseStraightLineFallbackTarget(fairy);
          const res = moveHorizontallyStraightFallback(
            fairy,
            fairy.targetPos.x,
            fairy.targetPos.z,
            walkSpeedMps * simDtSec
          );
          movedM = res.movedM;
        }

        if (movedM > 0) {
          if (deductMovementCost(movedM, 0)) break;
        }
        fairy.wingSpeed = movedM > 1e-4 ? 1.0 + 0.25 * speedMult : 0.85;
        break;
      }

      case USB_STATES.GOING_HOME: {
        // 若隔天早上仍未到家（例如夜間低電量緩行跨過午夜），於天亮紀錄遲到結算並照常接續插電／拔出
        if (fairy._eveningAttempt && simClock.enteredNewDaytime) {
          recordCompletedEveningAttempt(fairy, desk, 'missed_entire_night');
        }

        const hoverY = usb.y + hoverClearanceM;
        if (fairy.goingHomePhase === 'HORIZONTAL') {
          if (navActive) {
            if (!fairy.navActiveRoute) {
              const distToFront = Math.hypot(
                fairy.pos.x - usbFrontGround.x,
                fairy.pos.z - usbFrontGround.z
              );
              if (distToFront > arriveM * 2.0) {
                const retry = navPlanner.planReturnHomeFromCurrentState(fairy, desk.id);
                if (retry) startTrackingRouteOnFairy(fairy, retry, distScale);
              }
            }

            if (fairy.navActiveRoute) {
              const res = advanceFairyAlongNavRoute(fairy, simDtSec, walkSpeedMps, climbSpeedMps);
              if (res.horizMovedM + res.climbMovedM > 1e-5) {
                appendFairyTodayTrailPoint(fairy, false);
              }
              fairy.wingSpeed = 1.25;
              if (deductMovementCost(res.horizMovedM, res.climbMovedM)) break;
              if (!res.finished) break;
            }

            fairy.pos.x = usbFrontGround.x;
            fairy.pos.y = handoffY;
            fairy.pos.z = usbFrontGround.z;
            fairy.navCurrentAnchor = `desk:${desk.id}`;
            syncFairyZoneFlags(fairy);
            fairy.goingHomePhase = 'CLIMB';
            fairy.climbStartPos = cloneVec3(fairy.pos);
            fairy.climbEndPos = { x: usb.x, y: hoverY, z: usb.z };
            fairy.climbTotalDistM = Math.max(0.05, hoverY - handoffY) + USB_FRONT_HOVER_OFFSET_M;
            fairy.climbProgress = 0;
            break;
          }

          const res = moveHorizontallyStraightFallback(
            fairy,
            usbFrontGround.x,
            usbFrontGround.z,
            walkSpeedMps * simDtSec
          );
          if (res.movedM > 0) {
            if (deductMovementCost(res.movedM, 0)) break;
          }
          fairy.wingSpeed = 1.25;
          if (res.remainingM <= arriveM) {
            fairy.pos.x = usbFrontGround.x;
            fairy.pos.z = usbFrontGround.z;
            fairy.pos.y = handoffY;
            syncFairyZoneFlags(fairy);
            fairy.goingHomePhase = 'CLIMB';
            fairy.climbStartPos = cloneVec3(fairy.pos);
            fairy.climbEndPos = { x: usb.x, y: hoverY, z: usb.z };
            fairy.climbTotalDistM = Math.max(0.05, hoverY - handoffY) + USB_FRONT_HOVER_OFFSET_M;
            fairy.climbProgress = 0;
          }
        } else {
          const prevX = fairy.pos.x;
          const prevY = fairy.pos.y;
          const prevZ = fairy.pos.z;

          const deltaP = (climbSpeedMps * simDtSec) / fairy.climbTotalDistM;
          fairy.climbProgress = Math.min(1, fairy.climbProgress + deltaP);
          const nextPt = evalUsbVerticalPathPos(desk, handoffY, hoverY, fairy.climbProgress);
          fairy.pos.x = nextPt.x;
          fairy.pos.y = nextPt.y;
          fairy.pos.z = nextPt.z;
          fairy.facingYaw = desk.facingYaw;
          fairy.wingSpeed = 1.55;

          const climbDistM = Math.hypot(fairy.pos.x - prevX, fairy.pos.y - prevY, fairy.pos.z - prevZ);
          if (climbDistM > 0) {
            if (deductMovementCost(0, climbDistM)) break;
          }

          if (fairy.climbProgress >= 1 - 1e-5) {
            fairy.pos.x = usb.x;
            fairy.pos.y = hoverY;
            fairy.pos.z = usb.z;
            syncFairyZoneFlags(fairy);
            recordCompletedEveningAttempt(fairy, desk, 'plugged_in');
            transitionFairyState(fairy, desk, USB_STATES.PLUGGING_IN);
          }
        }
        break;
      }

      case USB_STATES.PLUGGING_IN: {
        const startY = usb.y + hoverClearanceM;
        const pluggedY = usb.y;
        fairy.stateProgress = Math.min(
          1,
          fairy.stateProgress + simDtSec / Math.max(0.05, CONFIG.plugInDurationSec)
        );
        const ease = 1 - Math.pow(1 - fairy.stateProgress, 2);
        fairy.pos.x = usb.x;
        fairy.pos.z = usb.z;
        fairy.pos.y = lerpNum(startY, pluggedY, ease);
        fairy.facingYaw = desk.facingYaw;
        fairy.wingSpeed = lerpNum(1.1, CONFIG.restWingSpeedRatio, ease);
        syncFairyZoneFlags(fairy);

        if (fairy.stateProgress >= 1 - 1e-5) {
          fairy.pos.y = pluggedY;
          appendFairyTodayTrailPoint(fairy, true);
          if (Array.isArray(fairy.visitedCategoriesToday) && fairy.visitedCategoriesToday.length > 0) {
            const catCount = fairy.visitedCategoriesToday.length;
            const dpSt = navTelemetry.diversity.dailyPlaceTypeStats;
            dpSt.count += 1;
            dpSt.sum += catCount;
            if (catCount < dpSt.min) dpSt.min = catCount;
            if (catCount > dpSt.max) dpSt.max = catCount;
            dpSt.dist[catCount] = (dpSt.dist[catCount] || 0) + 1;

            const dpArr = navTelemetry.diversity.dailyPlaceTypeSamples;
            if (dpArr.length >= 4096) dpArr.shift();
            dpArr.push(catCount);
          }
          // 入夜插上 USB 休息時，預先抽樣隔天清晨拔出與傍晚返家的守時時間偏移
          fairy.dailySchedule = sampleDailyPunctualitySchedulePure(
            fairy.personality,
            cfgDiversityStrength,
            fairy.health,
            rng
          );
          transitionFairyState(fairy, desk, USB_STATES.RESTING);
        }
        break;
      }

      case USB_STATES.RESTING: {
        fairy.pos.x = usb.x;
        fairy.pos.y = usb.y;
        fairy.pos.z = usb.z;
        fairy.facingYaw = desk.facingYaw;
        fairy.wingSpeed = CONFIG.restWingSpeedRatio;
        syncFairyZoneFlags(fairy);

        const secOfDay = phase * CONFIG.gameDayRealSeconds;
        const dawnDelaySec = cfgDiversityStrength > 1e-3
          ? Math.max(0, Number(fairy.dailySchedule?.dawnDelaySec) || 0)
          : 0;
        const wakeUpForMorning =
          daytime &&
          phase < CONFIG.dayFraction - CONFIG.homeLeadFraction &&
          secOfDay >= dawnDelaySec;

        if (wakeUpForMorning) {
          recordDawnDepartureSec(secOfDay);
          transitionFairyState(fairy, desk, USB_STATES.UNPLUGGING);
        }
        break;
      }

      case USB_STATES.UNPLUGGING: {
        const hoverY = usb.y + hoverClearanceM;
        if (fairy.unplugPhase === 'PULL') {
          const pluggedY = usb.y;
          fairy.stateProgress = Math.min(
            1,
            fairy.stateProgress + simDtSec / Math.max(0.05, CONFIG.unplugDurationSec)
          );
          const ease = fairy.stateProgress * fairy.stateProgress * (3 - 2 * fairy.stateProgress);
          fairy.pos.x = usb.x;
          fairy.pos.z = usb.z;
          fairy.pos.y = lerpNum(pluggedY, hoverY, ease);
          fairy.facingYaw = desk.facingYaw;
          fairy.wingSpeed = lerpNum(CONFIG.restWingSpeedRatio, 1.35, ease);
          syncFairyZoneFlags(fairy);

          if (fairy.stateProgress >= 1 - 1e-5) {
            fairy.pos.y = hoverY;
            fairy.unplugPhase = 'DESCEND';
            fairy.climbStartPos = { x: usb.x, y: hoverY, z: usb.z };
            fairy.climbEndPos = cloneVec3(usbFrontGround);
            fairy.climbTotalDistM = Math.max(0.05, hoverY - handoffY) + USB_FRONT_HOVER_OFFSET_M;
            fairy.climbProgress = 0;
          }
        } else {
          const prevX = fairy.pos.x;
          const prevY = fairy.pos.y;
          const prevZ = fairy.pos.z;

          const deltaP = (climbSpeedMps * simDtSec) / fairy.climbTotalDistM;
          fairy.climbProgress = Math.min(1, fairy.climbProgress + deltaP);
          const nextPt = evalUsbVerticalPathPos(desk, handoffY, hoverY, 1.0 - fairy.climbProgress);
          fairy.pos.x = nextPt.x;
          fairy.pos.y = nextPt.y;
          fairy.pos.z = nextPt.z;
          fairy.facingYaw = desk.facingYaw;
          fairy.wingSpeed = 1.45;
          syncFairyZoneFlags(fairy);

          const climbDistM = Math.hypot(fairy.pos.x - prevX, fairy.pos.y - prevY, fairy.pos.z - prevZ);
          if (climbDistM > 0) {
            if (deductMovementCost(0, climbDistM)) break;
          }

          if (fairy.climbProgress >= 1 - 1e-5) {
            fairy.pos.x = usbFrontGround.x;
            fairy.pos.y = handoffY;
            fairy.pos.z = usbFrontGround.z;
            fairy.navCurrentAnchor = `desk:${desk.id}`;
            fairy.navActiveRoute = null;
            fairy.navSegIndex = 0;
            syncFairyZoneFlags(fairy);
            fairy.visitedOutdoorToday = false;
            fairy.visitedLeisureToday = false;
            fairy.wanderStopsDoneToday = 0;
            fairy.visitedPlaceKeysToday = [];
            fairy.visitedCategoriesToday = [];
            fairy.outdoorStaySimSec = 0;
            fairy.socialStaySimSec = 0;
            fairy.subBehavior = null;
            fairy.companionPartnerId = null;
            fairy.aiActivityMode = 'CHARGE_OUTDOOR';
            fairy.targetPos = null;
            fairy.pendingGoalKey = null;
            fairy.pendingGoalMode = null;
            fairy._todayTrail = [
              { x: Number(usb.x.toFixed(3)), y: Number(usb.y.toFixed(3)), z: Number(usb.z.toFixed(3)) },
              { x: Number(fairy.pos.x.toFixed(3)), y: Number(fairy.pos.y.toFixed(3)), z: Number(fairy.pos.z.toFixed(3)) },
            ];
            fairy._todayVisitedStops = [];
            transitionFairyState(fairy, desk, USB_STATES.OUTSIDE);
          }
        }
        break;
      }
    }
  }

  function spawnOffspringOnDesk(emptyDesk, genetics, parentA, parentB) {
    const babyId = nextFairyId++;
    emptyDesk.ownerId = babyId;

    const inNightWindow =
      !simClock.isDaytime ||
      simClock.phase >= CONFIG.dayFraction - CONFIG.homeLeadFraction;

    const candidatePool = navPlanner ? navPlanner.getFavoriteCandidatePool() : [];
    const childPersonality = computeOffspringPersonalityPure(parentA, parentB, rng, {
      lobe: emptyDesk.lobe,
      floor: emptyDesk.floor,
      candidatePool,
    });

    const baby = createFairyEntity({
      id: babyId,
      desk: emptyDesk,
      initialHue: genetics.hue,
      parentIds: genetics.parentIds,
      isMutant: genetics.isMutant,
      startInResting: inNightWindow,
      personality: childPersonality,
    });
    simFairies.push(baby);
    fairiesById.set(baby.id, baby);

    prepareDeskMemoryForNewOwnerPure(emptyDesk, baby, simFairies, simClock.worldDays, CONFIG);

    const dayN = formatLogDayLabel(simClock.worldDays);
    if (parentA && parentB) {
      const deskA = desksById.get(parentA.homeDeskId);
      const deskB = desksById.get(parentB.homeDeskId);
      if (deskA) appendDeskLogPure(deskA, simClock.worldDays, 'REPRODUCE', `第 ${dayN} 日，與 #${parentB.id} 生下 #${baby.id}`, CONFIG);
      if (deskB) appendDeskLogPure(deskB, simClock.worldDays, 'REPRODUCE', `第 ${dayN} 日，與 #${parentA.id} 生下 #${baby.id}`, CONFIG);
    }

    emitSimEvent('birth', {
      fairyId: baby.id,
      deskId: emptyDesk.id,
      parentIds: [...baby.parentIds],
      hue: baby.currentHue,
      meanHue: genetics.meanHue,
      isMutant: baby.isMutant,
      position: cloneVec3(emptyDesk.usbPosition),
    });

    return baby;
  }

  function stepReproduction(simDtSec) {
    const reservedDeskIds = new Set();
    let processedOneCompletionThisTick = false;

    if (appKeysDirty) {
      sortedAppKeys = Object.keys(reproductionApplications).sort();
      appKeysDirty = false;
    }

    if (sortedAppKeys.length > 0) {
      for (let kIdx = 0; kIdx < sortedAppKeys.length; kIdx++) {
        const key = sortedAppKeys[kIdx];
        const app = reproductionApplications[key];
        if (!app) continue;
        const parentA = fairiesById.get(app.parentAId);
        const parentB = fairiesById.get(app.parentBId);

        if (!checkPairReproductionConditionsPure(parentA, parentB, desksById, bondsMap, CONFIG)) {
          delete reproductionApplications[key];
          appKeysDirty = true;
          continue;
        }

        app.elapsedSec += simDtSec;
        if (app.elapsedSec < CONFIG.applicationSeconds) {
          app.status = 'APPLYING';
          continue;
        }

        if (processedOneCompletionThisTick) {
          app.status = 'WAITING_DESK';
          continue;
        }
        processedOneCompletionThisTick = true;

        const canSpawnMore = simFairies.length < cfgMaxFairies;
        const emptyDesk = canSpawnMore
          ? simDesks.find((d) => d.ownerId === null && !reservedDeskIds.has(d.id))
          : null;

        if (emptyDesk) {
          reservedDeskIds.add(emptyDesk.id);
          bondsMap[key] = Math.max(0, (bondsMap[key] || 0) - CONFIG.reproductionCostHours);
          const interval = CONFIG.bondMilestoneIntervalHours || 25;
          bondMilestonesMap[key] = Math.floor(bondsMap[key] / interval) * interval;
          delete reproductionApplications[key];
          appKeysDirty = true;

          const useForceMut = forceNextMutation;
          if (forceNextMutation) forceNextMutation = false;
          const genetics = computeOffspringGeneticsPure(parentA, parentB, rng, useForceMut, CONFIG);
          spawnOffspringOnDesk(emptyDesk, genetics, parentA, parentB);
        } else {
          app.status = 'WAITING_DESK';
        }
      }

      if (appKeysDirty) {
        sortedAppKeys = Object.keys(reproductionApplications).sort();
        appKeysDirty = false;
      }
    }

    if (simFairies.length >= cfgMaxFairies) return;

    // 只有當至少兩隻精靈處於 RESTING 時才可能新成立繁殖申請（與原規則 100% 等價）
    let restingCount = 0;
    for (let i = 0; i < simFairies.length; i++) {
      if (simFairies[i].usbState === USB_STATES.RESTING && !simFairies[i].isDead) {
        restingCount += 1;
        if (restingCount >= 2) break;
      }
    }
    if (restingCount < 2 || bondedPairsSet.size === 0) return;

    // 僅遍歷已達成 100h 伴侶關係之配對（與雙迴圈掃描全體 100% 等價，省去每步上萬次字串配置）
    const bondedAdj = new Map();
    for (const pairKey of bondedPairsSet) {
      const dash = pairKey.indexOf('-');
      if (dash <= 0) continue;
      const idA = Number(pairKey.slice(0, dash));
      const idB = Number(pairKey.slice(dash + 1));
      if (!bondedAdj.has(idA)) bondedAdj.set(idA, new Set());
      if (!bondedAdj.has(idB)) bondedAdj.set(idB, new Set());
      bondedAdj.get(idA).add(idB);
      bondedAdj.get(idB).add(idA);
    }

    for (let i = 0; i < simFairies.length; i++) {
      const a = simFairies[i];
      if (a.usbState !== USB_STATES.RESTING || a.isDead || a.isAmnesic || a.health < CONFIG.minHealthToReproduce) {
        continue;
      }
      const partnersOfA = bondedAdj.get(a.id);
      if (!partnersOfA || partnersOfA.size === 0) continue;

      for (let j = i + 1; j < simFairies.length; j++) {
        const b = simFairies[j];
        if (!partnersOfA.has(b.id)) continue;
        if (b.usbState !== USB_STATES.RESTING || b.isDead || b.isAmnesic || b.health < CONFIG.minHealthToReproduce) {
          continue;
        }
        const key = getBondKey(a.id, b.id);
        if (reproductionApplications[key]) continue;
        if (checkPairReproductionConditionsPure(a, b, desksById, bondsMap, CONFIG)) {
          reproductionApplications[key] = {
            key,
            parentAId: Math.min(a.id, b.id),
            parentBId: Math.max(a.id, b.id),
            status: 'APPLYING',
            elapsedSec: 0,
          };
          appKeysDirty = true;
        }
      }
    }
  }

  function stepDeadFairiesAndReleaseDesks(simDtSec) {
    for (let i = simFairies.length - 1; i >= 0; i--) {
      const fairy = simFairies[i];
      if (!fairy || !fairy.isDead) continue;

      if (fairy.diedOnGameDay === null || fairy.diedOnGameDay === undefined) {
        fairy.diedOnGameDay = simClock.worldDays;
      }

      const hasOtherLiving = simFairies.some((other) => other !== fairy && !other.isDead);
      if (!hasOtherLiving) {
        const maxBeforeFade = Math.max(0, CONFIG.corpseLingerSeconds - CONFIG.corpseFadeSeconds);
        fairy.corpseTimer = Math.min(fairy.corpseTimer || 0, maxBeforeFade);
        continue;
      }

      fairy.corpseTimer = (fairy.corpseTimer || 0) + simDtSec;
      if (fairy.corpseTimer >= CONFIG.corpseLingerSeconds) {
        const desk = desksById.get(fairy.homeDeskId);
        if (desk) {
          if (desk.ownerId === fairy.id) desk.ownerId = null;
          if (desk.previousOwners.length >= 60) {
            desk.previousOwners.shift();
          }
          desk.previousOwners.push({
            fairyId: fairy.id,
            diedOnGameDay: Number(fairy.diedOnGameDay.toFixed(2)),
          });
        }
        clearBondsForOwnerPure(fairy.id, bondsMap, bondMilestonesMap, bondedPairsSet);
        fairiesById.delete(fairy.id);
        simFairies.splice(i, 1);
      }
    }
  }

  function advanceOneFixedStep(stepSec = FIXED_SIM_STEP_SEC) {
    // 1. 推進世界時鐘
    simClock = advanceClockPure(simClock, stepSec, CONFIG);

    // 2. 推進桌機隨機故障／修復／更換硬碟與遺物自動保留
    const deskEvts = stepDesksPure({
      deskList: simDesks,
      fairyList: simFairies,
      fairiesById,
      bondsMap,
      bondMilestonesMap,
      bondedPairsSet,
      simDtSec: stepSec,
      worldDays: simClock.worldDays,
      rng,
      deskFaultProb10x,
      cfg: CONFIG,
    });
    for (const de of deskEvts) {
      const d = desksById.get(de.deskId);
      emitSimEvent(de.type, {
        ...de,
        position: d ? cloneVec3(d.usbPosition) : { x: 0, y: 0, z: 0 },
      });
    }

    // 3. 更新每隻精靈健康老化、日照充放電與移動狀態機
    rebuildTickOccupiedMap();
    for (let i = 0; i < simFairies.length; i++) {
      const f = simFairies[i];
      syncFairyZoneFlags(f);
      const d = desksById.get(f.homeDeskId);
      const batRes = isExternallyControlledFairy(f)
        ? stepControlledFairyBatteryAndAging(f, d, stepSec)
        : stepFairyBatteryPure(
            f,
            d,
            stepSec,
            simClock.worldDays,
            simClock.isDaytime,
            f._isOutdoor,
            enableAcceleratedAging,
            CONFIG
          );
      if (batRes.newlyDead) {
        emitSimEvent('death', {
          fairyId: f.id,
          deskId: f.homeDeskId,
          cause: batRes.cause,
          rawCause: batRes.rawCause,
          reason: batRes.reason,
          position: cloneVec3(f.pos),
        });
      }
      stepSingleFairyMovementAndState(f, stepSec);
    }

    // 3b. 每 10 ticks (1.0 秒模擬時間) 記錄精靈俯視停留位置熱度圖（排除插在桌機 RESTING 狀態，呈現日常活動與停留分佈）
    if (navTelemetry.tickCounter % 10 === 0) {
      const gridArr = navTelemetry.diversity.dwellHeatmapGrid;
      const cellSpan = (HEATMAP_HALF_EXTENT_M * 2.0) / HEATMAP_GRID_RES;
      for (let i = 0; i < simFairies.length; i++) {
        const f = simFairies[i];
        if (!f || f.isDead || f.usbState !== USB_STATES.OUTSIDE) continue;
        // 以停駐等待或局部微動作為主（移動中也以較低權重或僅記錄停駐點：題目要求「停留位置的分佈」）
        if (f.navActiveRoute) continue;
        const gx = Math.floor((f.pos.x + HEATMAP_HALF_EXTENT_M) / cellSpan);
        const gz = Math.floor((f.pos.z + HEATMAP_HALF_EXTENT_M) / cellSpan);
        if (gx >= 0 && gx < HEATMAP_GRID_RES && gz >= 0 && gz < HEATMAP_GRID_RES) {
          gridArr[gz * HEATMAP_GRID_RES + gx] += 1;
          navTelemetry.diversity.dwellHeatmapSamples += 1;
        }
        const curAnc = f.navCurrentAnchor ? navPlanner?.getAnchor(f.navCurrentAnchor) : null;
        const cat = curAnc?.category || '';
        if (cat === 'sun_slot') navTelemetry.diversity.dwellByZone.sun_slot += 1;
        else if (cat === 'balcony') navTelemetry.diversity.dwellByZone.balcony += 1;
        else if (cat === 'window') navTelemetry.diversity.dwellByZone.window += 1;
        else if (cat === 'glass_bridge') navTelemetry.diversity.dwellByZone.glass_bridge += 1;
        else if (cat === 'court_garden' || cat === 'court_prop') navTelemetry.diversity.dwellByZone.notch_garden += 1;
        else if (cat.startsWith('ring_')) navTelemetry.diversity.dwellByZone.ring_walk += 1;
        else navTelemetry.diversity.dwellByZone.other += 1;
      }
    }

    // 4. 更新室內共處時數與伴侶事件（增加垂直高度 <= 0.90m 檢查，確保不同樓層精靈不會隔空累積共處）
    const bondEvts = stepSocialBondsPure({
      fairyList: simFairies,
      desksById,
      bondsMap,
      bondMilestonesMap,
      bondedPairsSet,
      simDtSec: stepSec,
      worldDays: simClock.worldDays,
      isIndoorFn: null,
      distanceScaleToCm: CM_PER_METER,
      cfg: CONFIG,
    });
    for (const be of bondEvts) {
      const fa = fairiesById.get(be.fairyAId);
      emitSimEvent('bond', {
        fairyAId: be.fairyAId,
        fairyBId: be.fairyBId,
        hours: Number(be.hours.toFixed(2)),
        position: fa ? cloneVec3(fa.pos) : { x: 0, y: 0, z: 0 },
      });
    }

    // 4b. 每 60 ticks (6.0 秒模擬時間) 抽樣精靈兩兩重疊／穿插統計（含同一座陽台距離 < 0.15 m 對數）
    navTelemetry.tickCounter += 1;
    if (navTelemetry.tickCounter % 60 === 0 && simFairies.length >= 2) {
      let sameBalc15 = 0;
      let phys15 = 0;
      let vis65 = 0;
      for (let i = 0; i < simFairies.length; i++) {
        const a = simFairies[i];
        if (a.isDead || a.usbState === USB_STATES.RESTING) continue;
        for (let j = i + 1; j < simFairies.length; j++) {
          const b = simFairies[j];
          if (b.isDead || b.usbState === USB_STATES.RESTING) continue;
          const dx = a.pos.x - b.pos.x;
          if (dx > 0.65 || dx < -0.65) continue;
          const dy = a.pos.y - b.pos.y;
          if (dy > 0.65 || dy < -0.65) continue;
          const dz = a.pos.z - b.pos.z;
          if (dz > 0.65 || dz < -0.65) continue;
          const d3 = Math.hypot(dx, dy, dz);
          if (d3 < 0.65) {
            vis65 += 1;
            if (d3 < 0.15) {
              phys15 += 1;
              if (a._isIndoor && b._isIndoor && a.lobe === b.lobe && Math.abs(a.floorY - b.floorY) < 1.0) {
                const lc = getLobeCenterXZ(a.lobe);
                const rLobe = Math.hypot(a.pos.x - lc.x, a.pos.z - lc.z);
                if (rLobe >= 9.6 && rLobe <= 13.0) {
                  sameBalc15 += 1;
                }
              }
            }
            if (a._isIndoor) {
              navTelemetry.overlap.byZoneVisual65cm.social_balcony += 1;
            } else if (a._isOutdoor && Math.abs(a.pos.y - 4.85) < 0.8) {
              navTelemetry.overlap.byZoneVisual65cm.courtyard_2f += 1;
            } else if (a.pos.y > 1.2) {
              navTelemetry.overlap.byZoneVisual65cm.shaft_or_bridge += 1;
            } else {
              navTelemetry.overlap.byZoneVisual65cm.other += 1;
            }
          }
        }
      }
      navTelemetry.overlap.samplesCount += 1;
      navTelemetry.overlap.sumSameBalconyPairs15cm += sameBalc15;
      if (sameBalc15 > navTelemetry.overlap.maxSameBalconyPairs15cm) {
        navTelemetry.overlap.maxSameBalconyPairs15cm = sameBalc15;
      }
      navTelemetry.overlap.sumPhysicalPairs15cm += phys15;
      if (phys15 > navTelemetry.overlap.maxPhysicalPairs15cm) {
        navTelemetry.overlap.maxPhysicalPairs15cm = phys15;
      }
      navTelemetry.overlap.sumVisualPairs65cm += vis65;
      if (vis65 > navTelemetry.overlap.maxVisualPairs65cm) {
        navTelemetry.overlap.maxVisualPairs65cm = vis65;
      }
    }

    // 5. 屍體釋出桌機與繁殖系統
    stepDeadFairiesAndReleaseDesks(stepSec);
    stepReproduction(stepSec);
  }

  function resetSimulation({
    preset: nextPreset,
    seed: newSeed = currentSeed,
    useNavigation: newUseNav,
    diversityStrength: newDiversityStrength,
    initialFairyCount: newInitFairies,
    activeDeskCount: newActiveDesks,
    maxFairies: newMaxFairies,
    spreadInitialAges: newSpreadAges,
    worldDistanceScale: newWorldDistScale,
  } = {}) {
    currentSeed = Number(newSeed) >>> 0;
    rng = createMulberry32(currentSeed);
    if (newUseNav !== undefined) {
      cfgUseNavigation = Boolean(newUseNav) && Boolean(navPlanner);
    }
    if (newDiversityStrength !== undefined && Number.isFinite(Number(newDiversityStrength))) {
      cfgDiversityStrength = clamp(Number(newDiversityStrength), 0, 1);
    }
    if (newSpreadAges !== undefined) {
      cfgSpreadInitialAges = Boolean(newSpreadAges);
    }
    if (newWorldDistScale !== undefined && Number.isFinite(Number(newWorldDistScale))) {
      cfgWorldDistanceScale = clamp(
        Number(newWorldDistScale),
        WORLD_DISTANCE_SCALE_MIN,
        WORLD_DISTANCE_SCALE_MAX
      );
    }

    if (nextPreset && SIM_SCALE_PRESETS[nextPreset]) {
      currentPresetKey = nextPreset;
      const p = SIM_SCALE_PRESETS[nextPreset];
      cfgInitialFairyCount = clamp(Number(newInitFairies ?? p.initialFairyCount), 0, allDeskTemplates.length);
      cfgActiveDeskCount = clamp(
        Math.max(cfgInitialFairyCount, Number(newActiveDesks ?? p.activeDeskCount)),
        1,
        allDeskTemplates.length
      );
      cfgMaxFairies = clamp(
        Math.max(cfgInitialFairyCount, Number(newMaxFairies ?? p.maxFairies)),
        1,
        allDeskTemplates.length
      );
    } else {
      cfgInitialFairyCount = clamp(
        Math.round(Number(newInitFairies ?? cfgInitialFairyCount)),
        0,
        allDeskTemplates.length
      );
      cfgActiveDeskCount = clamp(
        Math.max(cfgInitialFairyCount, Math.round(Number(newActiveDesks ?? cfgActiveDeskCount))),
        1,
        allDeskTemplates.length
      );
      cfgMaxFairies = clamp(
        Math.max(cfgInitialFairyCount, Math.round(Number(newMaxFairies ?? cfgMaxFairies))),
        1,
        allDeskTemplates.length
      );
      // 比對是否吻合標準預設
      const matched = Object.values(SIM_SCALE_PRESETS).find(
        (p) =>
          p.initialFairyCount === cfgInitialFairyCount &&
          p.activeDeskCount === cfgActiveDeskCount &&
          p.maxFairies === cfgMaxFairies
      );
      currentPresetKey = matched ? matched.key : 'custom';
    }

    simClock = {
      worldDays: 0,
      dayPhaseOffset: 0,
      phase: 0,
      isDaytime: true,
      enteredNewDaytime: false,
    };
    simAccumulatorSec = 0;
    nextFairyId = 1;
    nextEventSeq = 1;
    controlledFairyId = null;
    autoReturnActive = false;
    controlledAutoFlyState = null;
    playerImpactPauseSec = 0;
    lastControlledDeathNotice = null;
    playerMoveInput.dx = 0;
    playerMoveInput.dy = 0;
    playerMoveInput.dz = 0;
    playerMoveInput.hasInput = false;

    // 依桌號 1..cfgActiveDeskCount 固定順序啟用桌機
    simDesks = allDeskTemplates.slice(0, cfgActiveDeskCount).map(buildSimDeskFromTemplate);
    desksById.clear();
    for (const d of simDesks) {
      desksById.set(d.id, d);
    }

    simFairies = [];
    fairiesById.clear();
    bondsMap = {};
    bondMilestonesMap = {};
    bondedPairsSet = new Set();
    reproductionApplications = {};
    sortedAppKeys = [];
    appKeysDirty = false;
    pendingEvents = [];
    recentEvents = [];
    importantEvents = [];
    cumulativeCounters = {
      births: 0,
      deaths: 0,
      old_age: 0,
      charge_exhausted: 0,
      deathsOldAge: 0,
      deathsDepleted: 0,
      deathsForced: 0,
      rawDeathsOldAge: 0,
      rawDeathsDepleted: 0,
      bonds: 0,
      plugIns: 0,
      unplugs: 0,
      deskFaults: 0,
      deskDestroyeds: 0,
      deskRestoreds: 0,
    };
    navTelemetry = createEmptyTelemetry();

    const dayN = formatLogDayLabel(0);
    for (let i = 0; i < cfgInitialFairyCount; i++) {
      const desk = simDesks[i];
      if (!desk) break;
      const fid = nextFairyId++;
      desk.ownerId = fid;

      let initHue = null;
      if (i === 1) initHue = CONFIG.secondFairyHue;
      else if (i >= 2) initHue = Math.round(rng.range(0, 360)) % 360;

      const initAgeDays = cfgSpreadInitialAges ? rng.range(0, 250) : 0;

      const fairy = createFairyEntity({
        id: fid,
        desk,
        initialHue: initHue,
        initialAgeDays: initAgeDays,
        parentIds: [],
        isMutant: false,
        startInResting: false,
      });
      simFairies.push(fairy);
      fairiesById.set(fairy.id, fairy);

      const colorDesc = initHue === null ? '原色銀白' : `色相 ${fairy.currentHue}°`;
      appendDeskLogPure(desk, 0, 'BIRTH', `第 ${dayN} 日，在此誕生，初代誕生，${colorDesc}`, CONFIG);
    }
  }

  // 初始化模擬
  resetSimulation({ preset: currentPresetKey === 'custom' ? undefined : currentPresetKey, seed: currentSeed, initialFairyCount: cfgInitialFairyCount, activeDeskCount: cfgActiveDeskCount, maxFairies: cfgMaxFairies });

  // ==================== 對外公開介面 ====================
  function stepSimulation(realDtSec) {
    if (paused) return 0;
    const clampedRealDt = clamp(Number(realDtSec) || 0, 0, 0.034);
    simAccumulatorSec += clampedRealDt * speedMultiplier;

    // 【選項 D.1】每繪圖幀重置單幀冷快取 A* 上限 (3 筆) 並優先消化佇列
    if (cfgUseNavigation && navPlanner) {
      navPlanner.beginFrame(MAX_COLD_ASTAR_PER_FRAME);
    }

    let stepsRun = 0;
    const maxStepsPerCall = 34;
    while (simAccumulatorSec >= FIXED_SIM_STEP_SEC - 1e-12 && stepsRun < maxStepsPerCall) {
      simAccumulatorSec = Math.max(0, simAccumulatorSec - FIXED_SIM_STEP_SEC);
      advanceOneFixedStep(FIXED_SIM_STEP_SEC);
      stepsRun += 1;
    }
    return stepsRun;
  }

  function stepFixedTicks(tickCount = 1) {
    const n = Math.max(0, Math.trunc(Number(tickCount) || 0));
    for (let i = 0; i < n; i++) {
      // 在無畫面批次模擬中，每 16 ticks (約等於 100× 單幀 1.6s) 重置一次單幀冷算 A* 上限並消化佇列
      if (cfgUseNavigation && navPlanner && navTelemetry.tickCounter % 16 === 0) {
        navPlanner.beginFrame(MAX_COLD_ASTAR_PER_FRAME);
      }
      advanceOneFixedStep(FIXED_SIM_STEP_SEC);
    }
    return n;
  }

  function computeSummaryMetrics() {
    let aliveCount = 0;
    let restingCount = 0;
    let sumCharge = 0;
    let sumHealth = 0;
    let sumAgeDays = 0;

    for (let i = 0; i < simFairies.length; i++) {
      const f = simFairies[i];
      if (f.isDead) continue;
      aliveCount += 1;
      if (f.usbState === USB_STATES.RESTING) restingCount += 1;
      sumCharge += f.charge;
      sumHealth += f.health;
      sumAgeDays += f.gameDays;
    }

    const avgCharge = aliveCount > 0 ? sumCharge / aliveCount : 0;
    const avgHealth = aliveCount > 0 ? sumHealth / aliveCount : 0;
    const avgAgeDays = aliveCount > 0 ? sumAgeDays / aliveCount : 0;
    const avgRemainingDays = avgHealth / CONFIG.baseAgingPerGameDay;

    let waitingDeskPairs = 0;
    for (const k of Object.keys(reproductionApplications)) {
      if (reproductionApplications[k]?.status === 'WAITING_DESK') waitingDeskPairs += 1;
    }

    let desksOk = 0;
    let desksFaulty = 0;
    let desksDestroyed = 0;
    for (let i = 0; i < simDesks.length; i++) {
      const ds = simDesks[i].deskState;
      if (ds === 'FAULTY') desksFaulty += 1;
      else if (ds === 'DESTROYED') desksDestroyed += 1;
      else desksOk += 1;
    }
    const totalDesksWorld = allDeskTemplates.length;
    const desksInactive = Math.max(0, totalDesksWorld - simDesks.length);

    return {
      preset: currentPresetKey,
      livingFairyCount: aliveCount,
      restingFairyCount: restingCount,
      waitingDeskPairs,
      totalEntityCount: simFairies.length,
      avgCharge: Number(avgCharge.toFixed(2)),
      avgHealth: Number(avgHealth.toFixed(2)),
      avgAgeDays: Number(avgAgeDays.toFixed(2)),
      avgRemainingLifespanDays: Number(avgRemainingDays.toFixed(1)),
      bondedPairCount: bondedPairsSet.size,
      activeDeskCount: simDesks.length,
      maxFairies: cfgMaxFairies,
      deskCounts: {
        ok: desksOk,
        faulty: desksFaulty,
        destroyed: desksDestroyed,
        inactive: desksInactive,
        total: totalDesksWorld,
      },
    };
  }

  function getRelatedPartnersForFairy(fairyId) {
    const id = Number(fairyId);
    const list = [];
    for (const key of Object.keys(bondsMap)) {
      const [a, b] = key.split('-').map(Number);
      if (a === id || b === id) {
        const partnerId = a === id ? b : a;
        list.push({
          partnerId,
          key,
          hours: Number((bondsMap[key] || 0).toFixed(2)),
          isBonded: bondedPairsSet.has(key),
        });
      }
    }
    list.sort((x, y) => y.hours - x.hours || x.partnerId - y.partnerId);
    return list;
  }

  function getFairyDetail(fairyId) {
    const f = simFairies.find((x) => x.id === Number(fairyId));
    if (!f) return null;
    const desk = desksById.get(f.homeDeskId) || null;
    const activeGoalKey =
      f.navActiveRoute?.toKey ||
      f.pendingGoalKey ||
      (f.usbState === USB_STATES.GOING_HOME && desk ? `desk:${desk.id}` : f.navCurrentAnchor) ||
      null;
    const goalAnc = activeGoalKey && navPlanner ? navPlanner.getAnchor(activeGoalKey) : null;
    return {
      ...f,
      pos: cloneVec3(f.pos),
      managerState: mapUsbStateToManagerState(f.usbState),
      healthTier: getHealthTierInfo(f, CONFIG),
      partners: getRelatedPartnersForFairy(f.id),
      deskState: desk ? desk.deskState : 'OK',
      memoryLog: readFairyMemoryLog(f, desk),
      favoritePlaceLabels: (f.personality?.favoritePlaces || []).map(formatPlaceKeyLabel),
      currentGoalInfo: {
        key: activeGoalKey,
        label: formatPlaceKeyLabel(activeGoalKey),
        pos: goalAnc ? cloneVec3(goalAnc.pos) : (f.targetPos ? cloneVec3(f.targetPos) : null),
        variantId: f.navActiveRoute?.variantId ?? 0,
      },
      todayTrail: (f._todayTrail || []).map((p) => ({ ...p })),
      todayVisitedStops: (f._todayVisitedStops || []).map((s) => ({ ...s, pos: cloneVec3(s.pos) })),
      birthDeskId: f.birthDeskId ?? f.homeDeskId,
      recentEvents: (f._recentEvents || []).slice(0, 10),
    };
  }

  function getDeskDetail(deskId) {
    const idNum = Math.trunc(Number(deskId));
    if (!Number.isFinite(idNum) || idNum < 1) return null;

    const activeDesk = desksById.get(idNum);
    if (activeDesk) {
      let remainingRepairDays = null;
      let totalRepairDays = null;
      let stateLabel = '正常';
      if (activeDesk.deskState === 'FAULTY') {
        stateLabel = '故障';
        totalRepairDays = CONFIG.deskRepairDays;
        remainingRepairDays = Number(
          Math.max(0, CONFIG.deskRepairDays - (activeDesk.stateDaysElapsed || 0)).toFixed(2)
        );
      } else if (activeDesk.deskState === 'DESTROYED') {
        stateLabel = '損毀';
        totalRepairDays = CONFIG.deskReplaceDays;
        remainingRepairDays = Number(
          Math.max(0, CONFIG.deskReplaceDays - (activeDesk.stateDaysElapsed || 0)).toFixed(2)
        );
      }

      const ownerFairy = activeDesk.ownerId !== null ? fairiesById.get(activeDesk.ownerId) : null;
      return {
        id: activeDesk.id,
        lobe: activeDesk.lobe,
        floor: activeDesk.floor,
        room: activeDesk.room,
        zone: activeDesk.zone,
        isActive: true,
        deskState: activeDesk.deskState,
        stateLabel,
        stateDaysElapsed: Number((activeDesk.stateDaysElapsed || 0).toFixed(2)),
        remainingRepairDays,
        totalRepairDays,
        ownerId: activeDesk.ownerId,
        ownerSummary: ownerFairy
          ? {
              id: ownerFairy.id,
              isDead: ownerFairy.isDead,
              usbState: ownerFairy.usbState,
              charge: Number(ownerFairy.charge.toFixed(1)),
              health: Number(ownerFairy.health.toFixed(1)),
              gameDays: Number(ownerFairy.gameDays.toFixed(2)),
            }
          : null,
        previousOwners: Array.isArray(activeDesk.previousOwners)
          ? activeDesk.previousOwners.map((po) => ({ ...po }))
          : [],
        memoryLog: Array.isArray(activeDesk.memoryLog)
          ? activeDesk.memoryLog.map((m) => ({ ...m }))
          : [],
        position: cloneVec3(activeDesk.position),
        usbPosition: cloneVec3(activeDesk.usbPosition),
        frontPosition: cloneVec3(activeDesk.frontPosition),
        facingYaw: activeDesk.facingYaw,
      };
    }

    const tpl = allDeskTemplates.find((t) => t.id === idNum);
    if (!tpl) return null;
    return {
      id: tpl.id,
      lobe: tpl.lobe,
      floor: tpl.floor,
      room: tpl.room,
      zone: tpl.zone,
      isActive: false,
      deskState: 'INACTIVE',
      stateLabel: '未啟用',
      stateDaysElapsed: 0,
      remainingRepairDays: null,
      totalRepairDays: null,
      ownerId: null,
      ownerSummary: null,
      previousOwners: [],
      memoryLog: [],
      position: cloneVec3(tpl.position),
      usbPosition: cloneVec3(tpl.usbPosition),
      frontPosition: cloneVec3(tpl.frontPosition),
      facingYaw: Number(tpl.facingYaw) || 0,
    };
  }

  function getState() {
    return {
      preset: currentPresetKey,
      seed: currentSeed,
      speedMultiplier,
      paused,
      clock: { ...simClock },
      summary: computeSummaryMetrics(),
      counters: { ...cumulativeCounters },
      fairies: simFairies,
      desks: simDesks,
      bonds: { ...bondsMap },
      bondedPairs: Array.from(bondedPairsSet),
      reproductionApplications: { ...reproductionApplications },
      recentEvents: [...recentEvents],
      importantEvents: [...importantEvents],
      config: {
        preset: currentPresetKey,
        useNavigation: Boolean(cfgUseNavigation && navPlanner),
        hasNavigationData: Boolean(navPlanner),
        diversityStrength: cfgDiversityStrength,
        initialFairyCount: cfgInitialFairyCount,
        activeDeskCount: cfgActiveDeskCount,
        maxFairies: cfgMaxFairies,
        spreadInitialAges: cfgSpreadInitialAges,
        worldDistanceScale: cfgWorldDistanceScale,
      },
    };
  }

  function serialize() {
    return {
      version: 1,
      preset: currentPresetKey,
      seed: currentSeed,
      rngState: rng.getState(),
      simAccumulatorSec,
      speedMultiplier,
      paused,
      forceNextMutation,
      deskFaultProb10x,
      enableAcceleratedAging,
      cfgUseNavigation,
      cfgDiversityStrength,
      cfgInitialFairyCount,
      cfgActiveDeskCount,
      cfgMaxFairies,
      cfgSpreadInitialAges,
      cfgWorldDistanceScale,
      controlledFairyId,
      autoReturnActive,
      autoReturnAssistEnabled,
      nextFairyId,
      nextEventSeq,
      tickCounter: navTelemetry.tickCounter,
      navCacheState: navPlanner ? navPlanner.serializeCacheState() : null,
      simClock: { ...simClock },
      cumulativeCounters: { ...cumulativeCounters },
      bondsMap: { ...bondsMap },
      bondMilestonesMap: { ...bondMilestonesMap },
      bondedPairs: Array.from(bondedPairsSet),
      reproductionApplications: JSON.parse(JSON.stringify(reproductionApplications)),
      simDesks: JSON.parse(JSON.stringify(simDesks)),
      simFairies: JSON.parse(
        JSON.stringify(
          simFairies.map(
            ({
              _cachedX,
              _cachedZ,
              _isIndoor,
              _isOutdoor,
              _tripTracker,
              _eveningAttempt,
              _wasStoppedLogged,
              _todayTrail,
              _todayVisitedStops,
              _recentEvents,
              ...rest
            }) => rest
          )
        )
      ),
      recentEvents: JSON.parse(JSON.stringify(recentEvents)),
      importantEvents: JSON.parse(JSON.stringify(importantEvents)),
    };
  }

  function deserialize(snapshot) {
    if (!snapshot || snapshot.version !== 1) {
      throw new Error('Invalid simulation snapshot');
    }
    currentPresetKey = snapshot.preset || 'custom';
    currentSeed = Number(snapshot.seed) >>> 0;
    rng = createMulberry32(currentSeed);
    rng.setState(snapshot.rngState);

    simAccumulatorSec = Number(snapshot.simAccumulatorSec) || 0;
    speedMultiplier = Number(snapshot.speedMultiplier) || 1;
    paused = Boolean(snapshot.paused);
    forceNextMutation = Boolean(snapshot.forceNextMutation);
    deskFaultProb10x = Boolean(snapshot.deskFaultProb10x);
    enableAcceleratedAging = Boolean(snapshot.enableAcceleratedAging);
    cfgUseNavigation =
      snapshot.cfgUseNavigation !== undefined
        ? Boolean(snapshot.cfgUseNavigation) && Boolean(navPlanner)
        : Boolean(navPlanner);
    cfgDiversityStrength = clamp(
      Number.isFinite(Number(snapshot.cfgDiversityStrength))
        ? Number(snapshot.cfgDiversityStrength)
        : DEFAULT_BEHAVIOR_DIVERSITY,
      0,
      1
    );
    cfgInitialFairyCount = Number(snapshot.cfgInitialFairyCount) || 2;
    cfgActiveDeskCount = Number(snapshot.cfgActiveDeskCount) || 8;
    cfgMaxFairies = Number(snapshot.cfgMaxFairies) || 6;
    cfgSpreadInitialAges = snapshot.cfgSpreadInitialAges !== undefined ? Boolean(snapshot.cfgSpreadInitialAges) : true;
    cfgWorldDistanceScale = clamp(
      Number.isFinite(Number(snapshot.cfgWorldDistanceScale)) ? Number(snapshot.cfgWorldDistanceScale) : WORLD_DISTANCE_SCALE,
      WORLD_DISTANCE_SCALE_MIN,
      WORLD_DISTANCE_SCALE_MAX
    );
    nextFairyId = Number(snapshot.nextFairyId) || 1;
    nextEventSeq = Number(snapshot.nextEventSeq) || 1;
    navTelemetry.tickCounter = Number(snapshot.tickCounter) || 0;
    if (navPlanner && snapshot.navCacheState) {
      navPlanner.restoreCacheState(snapshot.navCacheState);
    }

    simClock = { ...snapshot.simClock };
    cumulativeCounters = { ...snapshot.cumulativeCounters };
    bondsMap = { ...snapshot.bondsMap };
    bondMilestonesMap = { ...snapshot.bondMilestonesMap };
    bondedPairsSet = new Set(snapshot.bondedPairs || []);
    reproductionApplications = JSON.parse(JSON.stringify(snapshot.reproductionApplications || {}));
    sortedAppKeys = Object.keys(reproductionApplications).sort();
    appKeysDirty = false;
    simDesks = JSON.parse(JSON.stringify(snapshot.simDesks || []));
    desksById.clear();
    for (const d of simDesks) desksById.set(d.id, d);
    simFairies = JSON.parse(JSON.stringify(snapshot.simFairies || []));
    fairiesById.clear();
    for (const f of simFairies) {
      f._cachedX = NaN;
      f._cachedZ = NaN;
      f.controlledBy = typeof f.controlledBy === 'string' && f.controlledBy ? f.controlledBy : null;
      f._todayTrail = f._todayTrail || [{ x: Number(f.pos.x.toFixed(3)), y: Number(f.pos.y.toFixed(3)), z: Number(f.pos.z.toFixed(3)) }];
      f._todayVisitedStops = f._todayVisitedStops || [];
      f._recentEvents = f._recentEvents || [];
      syncFairyZoneFlags(f);
      fairiesById.set(f.id, f);
    }
    recentEvents = JSON.parse(JSON.stringify(snapshot.recentEvents || []));
    importantEvents = snapshot.importantEvents
      ? JSON.parse(JSON.stringify(snapshot.importantEvents))
      : recentEvents.filter((e) => IMPORTANT_EVENT_TYPES.has(e.type));
    pendingEvents = [];

    autoReturnAssistEnabled =
      snapshot.autoReturnAssistEnabled !== undefined ? Boolean(snapshot.autoReturnAssistEnabled) : true;
    const restoredCtrlId =
      snapshot.controlledFairyId !== null && snapshot.controlledFairyId !== undefined
        ? Math.trunc(Number(snapshot.controlledFairyId))
        : null;
    if (restoredCtrlId !== null && fairiesById.has(restoredCtrlId) && !fairiesById.get(restoredCtrlId).isDead) {
      ensurePlayerPhysics();
      controlledFairyId = restoredCtrlId;
      const cf = fairiesById.get(restoredCtrlId);
      if (cf && !cf.controlledBy) cf.controlledBy = 'local';
      autoReturnActive = Boolean(snapshot.autoReturnActive);
    } else {
      controlledFairyId = null;
      autoReturnActive = false;
    }
    controlledAutoFlyState = null;
    playerImpactPauseSec = 0;
    lastControlledDeathNotice = null;
  }

  // ==================== 除錯與互動控制方法 ====================
  function triggerDeskFault(deskId) {
    const desk = desksById.get(Number(deskId));
    if (!desk) return false;
    const ok = transitionDeskToFaultyPure(desk, simFairies, simClock.worldDays, CONFIG);
    if (ok) {
      emitSimEvent('deskFault', {
        deskId: desk.id,
        ownerId: desk.ownerId,
        position: cloneVec3(desk.usbPosition),
      });
    }
    return ok;
  }

  function triggerDeskDestroyed(deskId) {
    const desk = desksById.get(Number(deskId));
    if (!desk) return false;
    const prevOwner = desk.ownerId;
    const ok = transitionDeskToDestroyedPure(
      desk,
      simFairies,
      bondsMap,
      bondMilestonesMap,
      bondedPairsSet,
      simClock.worldDays,
      CONFIG
    );
    if (ok) {
      emitSimEvent('deskDestroyed', {
        deskId: desk.id,
        ownerId: prevOwner,
        position: cloneVec3(desk.usbPosition),
      });
    }
    return ok;
  }

  function triggerDeskRestored(deskId) {
    const desk = desksById.get(Number(deskId));
    if (!desk) return false;
    const res = transitionDeskToOkPure(
      desk,
      simFairies,
      simClock.worldDays,
      desk.deskState === 'DESTROYED',
      CONFIG
    );
    if (res) {
      emitSimEvent('deskRestored', {
        deskId: desk.id,
        ownerId: desk.ownerId,
        ...res,
        position: cloneVec3(desk.usbPosition),
      });
      return true;
    }
    return false;
  }

  function forceKillFairy(fairyId) {
    const f = simFairies.find((x) => x.id === Number(fairyId));
    if (!f || f.isDead) return false;
    f.health = 0;
    const desk = desksById.get(f.homeDeskId);
    const res = markFairyDeadPure(f, desk, simClock.worldDays, '強制死亡（除錯）', CONFIG);
    if (res.newlyDead) {
      emitSimEvent('death', {
        fairyId: f.id,
        deskId: f.homeDeskId,
        cause: res.cause,
        rawCause: res.rawCause,
        reason: res.reason,
        position: cloneVec3(f.pos),
      });
    }
    return true;
  }

  function forceReproduction(preferredFairyId = null) {
    const living = simFairies.filter((f) => !f.isDead);
    if (living.length < 2) return null;

    const emptyDesk = simDesks.find((d) => d.ownerId === null);
    if (!emptyDesk) return null;

    let parentA = living.find((f) => f.id === Number(preferredFairyId)) || living[0];
    let parentB = living
      .filter((f) => f.id !== parentA.id)
      .sort((a, b) => {
        const hb = bondsMap[getBondKey(parentA.id, b.id)] || 0;
        const ha = bondsMap[getBondKey(parentA.id, a.id)] || 0;
        return hb - ha || a.id - b.id;
      })[0];

    if (!parentB) return null;

    const key = getBondKey(parentA.id, parentB.id);
    if (!bondedPairsSet.has(key)) {
      bondsMap[key] = Math.max(bondsMap[key] || 0, CONFIG.reproductionHoursRequired);
      bondedPairsSet.add(key);
      emitSimEvent('bond', {
        fairyAId: Math.min(parentA.id, parentB.id),
        fairyBId: Math.max(parentA.id, parentB.id),
        hours: bondsMap[key],
        position: cloneVec3(parentA.pos),
      });
    }

    const useForceMut = forceNextMutation;
    if (forceNextMutation) forceNextMutation = false;
    const genetics = computeOffspringGeneticsPure(parentA, parentB, rng, useForceMut, CONFIG);
    bondsMap[key] = Math.max(0, (bondsMap[key] || 0) - CONFIG.reproductionCostHours);
    if (simFairies.length >= cfgMaxFairies) {
      cfgMaxFairies = Math.min(simDesks.length, simFairies.length + 1);
    }
    return spawnOffspringOnDesk(emptyDesk, genetics, parentA, parentB);
  }

  return {
    stepSimulation,
    stepFixedTicks,
    getState,
    getFairyDetail,
    getDeskDetail,
    getFairyMemoryLog: (fairyId) => {
      const f = simFairies.find((x) => x.id === Number(fairyId));
      if (!f) return [];
      return readFairyMemoryLog(f, desksById.get(f.homeDeskId));
    },
    serialize,
    deserialize,
    onEvent(cb) {
      if (typeof cb === 'function') listeners.add(cb);
      return () => listeners.delete(cb);
    },
    drainEvents() {
      const out = pendingEvents;
      pendingEvents = [];
      return out;
    },
    getRecentEvents: () => [...recentEvents],
    setSpeedMultiplier(mult) {
      const m = Number(mult) || 1;
      if (controlledFairyId !== null) {
        speedMultiplier = clamp(m, 1, 5);
      } else {
        speedMultiplier = clamp(m, 0.1, 200);
      }
    },
    getSpeedMultiplier: () => speedMultiplier,

    // ==================== 玩家操控精靈（Pilot Mode）與多人預留介面 ====================
    setController(fairyId, playerId = 'local') {
      const pid = String(playerId || 'local').trim() || 'local';
      const targetId = Math.trunc(Number(fairyId));
      const f = fairiesById.get(targetId);
      if (!f || f.isDead) {
        return { ok: false, reason: 'not_found_or_dead' };
      }

      // 一次一個 playerId 只操控一隻：若原本該 playerId 已操控另一隻，先放開原本那隻
      for (let i = 0; i < simFairies.length; i++) {
        const other = simFairies[i];
        if (other && other.id !== targetId && other.controlledBy === pid) {
          this.releaseController(other.id);
        }
      }
      if (pid === 'local' && controlledFairyId !== null && controlledFairyId !== targetId) {
        this.releaseController(controlledFairyId);
      }

      ensurePlayerPhysics();
      f.controlledBy = pid;

      if (pid === 'local') {
        controlledFairyId = targetId;
        autoReturnActive = false;
        controlledAutoFlyState = null;
        playerImpactPauseSec = 0;
        lastControlledDeathNotice = null;
        playerMoveInput.dx = 0;
        playerMoveInput.dy = 0;
        playerMoveInput.dz = 0;
        playerMoveInput.hasInput = false;
      }

      // 停止 AI 對該精靈的路徑規劃與行為決策（不進入 A* 導航請求佇列）
      f.navActiveRoute = null;
      f.navSegIndex = 0;
      f.pendingGoalKey = null;
      f.pendingGoalMode = null;
      f.targetPos = null;
      f.subBehavior = null;
      f.companionPartnerId = null;
      f._eveningAttempt = null;
      f.aiWaitTimer = 0;
      f._manualShortClimb = false;
      if (f.usbState === USB_STATES.GOING_HOME && f.goingHomePhase === 'HORIZONTAL') {
        f.usbState = USB_STATES.OUTSIDE;
        f.isResting = false;
      }

      let speedClamped = false;
      const previousSpeed = speedMultiplier;
      if (pid === 'local') {
        if (speedMultiplier > 5) {
          speedMultiplier = 5;
          speedClamped = true;
        } else if (speedMultiplier < 1) {
          speedMultiplier = 1;
        }
      }

      return {
        ok: true,
        fairyId: targetId,
        controlledBy: pid,
        speedClamped,
        previousSpeed,
        newSpeed: speedMultiplier,
      };
    },
    releaseController(fairyId = null) {
      const targetId =
        fairyId === null || fairyId === undefined ? controlledFairyId : Math.trunc(Number(fairyId));
      if (targetId === null || !Number.isFinite(targetId)) {
        return { ok: true, fairyId: null };
      }

      const pf = fairiesById.get(targetId);
      if (pf) {
        pf.controlledBy = null;
        if (!pf.isDead) {
          pf.navActiveRoute = null;
          pf.navSegIndex = 0;
          pf.pendingGoalKey = null;
          pf.pendingGoalMode = null;
          pf.targetPos = null;
          pf.subBehavior = null;
          pf.companionPartnerId = null;
          pf.aiWaitTimer = 0;
          pf._manualShortClimb = false;
          pf._fromPlayerFreePos = true;
          const d = desksById.get(pf.homeDeskId);
          if (d) {
            pf.floorY = clamp(Math.round(pf.pos.y / 4.5), 0, 3) * 4.5;
            if (pf.usbState === USB_STATES.OUTSIDE && !simClock.isDaytime) {
              pf.aiActivityMode = 'SOCIAL_INDOOR';
            }
          }
        }
      }

      if (controlledFairyId === targetId) {
        controlledFairyId = null;
        autoReturnActive = false;
        controlledAutoFlyState = null;
        playerImpactPauseSec = 0;
        playerMoveInput.dx = 0;
        playerMoveInput.dy = 0;
        playerMoveInput.dz = 0;
        playerMoveInput.hasInput = false;
      }
      return { ok: true, fairyId: targetId };
    },
    /**
     * 第 3 項：「生成並操控一隻」——於離 referencePos 最近的空置啟用中桌機前方建立新精靈並立即進入操控
     * - 完全使用獨立局部亂數，絕不消耗共用模擬 rng，確保場上其他 AI 精靈行為 100% 不受影響。
     * - 嚴格受 cfgMaxFairies 上限約束：已達上限或無空置桌機時不拋錯、不刪別隻，回傳最近存活精靈 ID 供備援切換。
     */
    spawnAndControlFairy(referencePos = null, playerId = 'local') {
      const ref =
        referencePos && Number.isFinite(Number(referencePos.x))
          ? {
              x: Number(referencePos.x),
              y: Number(referencePos.y) || 0,
              z: Number(referencePos.z) || 0,
            }
          : { x: 0, y: 1.6, z: 0 };

      let livingCount = 0;
      for (let i = 0; i < simFairies.length; i++) {
        if (!simFairies[i].isDead) livingCount += 1;
      }
      const nearestFairyId = findNearestLivingFairyId(ref);

      if (livingCount >= cfgMaxFairies) {
        return {
          ok: false,
          reason: 'max_fairies_reached',
          message: '目前精靈已達上限',
          livingCount,
          maxFairies: cfgMaxFairies,
          nearestFairyId,
        };
      }

      // 優先挑選非損毀且無主人的啟用中桌機（確保 memoryLog 可寫入出生事件），取離相機最近者
      const emptyActiveDesks = simDesks.filter((d) => d.ownerId === null);
      if (emptyActiveDesks.length === 0) {
        return {
          ok: false,
          reason: 'no_empty_desk',
          message: '目前沒有可用的空置桌機',
          livingCount,
          maxFairies: cfgMaxFairies,
          nearestFairyId,
        };
      }
      const nonDestroyedEmpty = emptyActiveDesks.filter((d) => d.deskState !== 'DESTROYED');
      const deskPool = nonDestroyedEmpty.length > 0 ? nonDestroyedEmpty : emptyActiveDesks;
      deskPool.sort((a, b) => {
        const da =
          (a.position.x - ref.x) ** 2 +
          (a.position.y - ref.y) ** 2 +
          (a.position.z - ref.z) ** 2;
        const db =
          (b.position.x - ref.x) ** 2 +
          (b.position.y - ref.y) ** 2 +
          (b.position.z - ref.z) ** 2;
        return da - db || a.id - b.id;
      });
      const targetDesk = deskPool[0];

      const spawnSeed =
        ((currentSeed ^
          Math.imul(nextFairyId + 1, 0x9e3779b1) ^
          Math.imul(targetDesk.id, 0x85ebca6b)) >>>
          0) || 1;
      const spawnRng = createMulberry32(spawnSeed);
      const randHue = Math.floor(spawnRng.range(0, 360)) % 360;

      const fid = nextFairyId++;
      targetDesk.ownerId = fid;

      const child = createFairyEntity({
        id: fid,
        desk: targetDesk,
        initialHue: randHue,
        initialAgeDays: 0,
        parentIds: [],
        isMutant: false,
        startInResting: false,
        rngOverride: spawnRng,
        skipTraitTelemetry: true,
      });

      // 不繼承前任記憶（將桌機既有紀錄轉標 isLegacy，自身無伴侶 bonds），出生位置在該桌機前方（0.72m 淨空處）
      prepareDeskMemoryForNewOwnerPure(targetDesk, child, simFairies, simClock.worldDays, CONFIG);
      const fx = targetDesk.forwardDirection.x;
      const fz = targetDesk.forwardDirection.z;
      const frontSpawnPos = {
        x: targetDesk.position.x + fx * 0.72,
        y: targetDesk.position.y + FLOOR_CRUISE_OFFSET_M,
        z: targetDesk.position.z + fz * 0.72,
      };
      child.usbState = USB_STATES.OUTSIDE;
      child.isResting = false;
      child.pos = cloneVec3(frontSpawnPos);
      child.facingYaw = Math.atan2(fx, fz);
      child.wingSpeed = 0.85;
      child.navCurrentAnchor = `desk:${targetDesk.id}`;
      child._fromPlayerFreePos = false;
      child._todayTrail = [
        {
          x: Number(frontSpawnPos.x.toFixed(3)),
          y: Number(frontSpawnPos.y.toFixed(3)),
          z: Number(frontSpawnPos.z.toFixed(3)),
        },
      ];
      syncFairyZoneFlags(child);

      simFairies.push(child);
      fairiesById.set(child.id, child);

      const dayN = formatLogDayLabel(simClock.worldDays);
      appendDeskLogPure(
        targetDesk,
        simClock.worldDays,
        'BIRTH',
        `第 ${dayN} 日，在此誕生，新生成，色相 ${child.currentHue}°`,
        CONFIG
      );

      emitSimEvent('birth', {
        fairyId: child.id,
        deskId: targetDesk.id,
        parentIds: [],
        hue: child.currentHue,
        isMutant: false,
        position: cloneVec3(frontSpawnPos),
      });

      const ctrlRes = this.setController(child.id, playerId);
      return {
        ok: true,
        fairyId: child.id,
        deskId: targetDesk.id,
        lobe: targetDesk.lobe,
        floor: targetDesk.floor,
        room: targetDesk.room,
        pos: cloneVec3(child.pos),
        ctrlRes,
      };
    },
    findNearestLivingFairyId(refPos, excludeId = null) {
      return findNearestLivingFairyId(refPos, excludeId);
    },
    // ==================== 第 5 項：解謎模式規則簡化與「快速前往」A* 自動飛行 ====================
    setPuzzleMode(enabled) {
      const next = Boolean(enabled);
      if (puzzleModeEnabled === next) return puzzleModeEnabled;
      puzzleModeEnabled = next;
      // 第 5g 點：關閉解謎模式時，被操控精靈立即恢復原規則，不補電、不瞬移
      if (!puzzleModeEnabled && controlledAutoFlyState) {
        this.cancelControlledAutoFly();
      }
      return puzzleModeEnabled;
    },
    isPuzzleModeEnabled: () => puzzleModeEnabled,
    setPuzzleSpeedMultiplier(mult) {
      const m = Number(mult);
      if (Number.isFinite(m)) {
        puzzleSpeedMultiplier = clamp(m, 1.0, 6.0);
      }
      return puzzleSpeedMultiplier;
    },
    getPuzzleSpeedMultiplier: () => puzzleSpeedMultiplier,
    startControlledAutoFlyToDesk(deskId) {
      if (controlledFairyId === null) return { ok: false, reason: 'not_controlling' };
      const f = fairiesById.get(controlledFairyId);
      const homeDesk = f ? desksById.get(f.homeDeskId) : null;
      if (!f || f.isDead || !homeDesk) return { ok: false, reason: 'invalid_fairy' };
      const dId = Math.trunc(Number(deskId));
      const tpl = allDeskTemplates.find((t) => t.id === dId);
      if (!tpl) return { ok: false, reason: 'desk_not_found' };
      if (!navPlanner || !cfgUseNavigation) return { ok: false, reason: 'nav_disabled' };

      if (autoReturnActive) {
        this.cancelControlledAutoReturn();
      }
      playerImpactPauseSec = 0;

      const fx = tpl.forwardDirection.x;
      const fz = tpl.forwardDirection.z;
      // 停在桌機螢幕正前方 0.72 m（距螢幕中心 0.721m <= 1.0m，且距碰撞盒外緣淨空、距 USB 0.82m > 0.55m 必顯示「按 E 閱讀」）
      const stopPos = {
        x: tpl.position.x + fx * 0.72,
        y: tpl.position.y + 0.96,
        z: tpl.position.z + fz * 0.72,
      };
      const stopFacingYaw = Math.atan2(-fx, -fz);

      controlledAutoFlyState = {
        type: 'desk',
        targetDeskId: dId,
        label: `桌機 #${dId}（屋 ${tpl.lobe} · ${tpl.floor}F）`,
        stopPos,
        stopFacingYaw,
        route: null,
        pendingAfterUnplug: false,
      };

      if (f.usbState === USB_STATES.RESTING) {
        controlledAutoFlyState.pendingAfterUnplug = true;
        transitionFairyState(f, homeDesk, USB_STATES.UNPLUGGING);
        return { ok: true, deskId: dId, pendingUnplug: true, stopPos: cloneVec3(stopPos) };
      }

      if (f.usbState !== USB_STATES.OUTSIDE) {
        controlledAutoFlyState.pendingAfterUnplug = true;
        return { ok: true, deskId: dId, pendingUnplug: true, stopPos: cloneVec3(stopPos) };
      }

      const planned = activatePendingControlledAutoFlyRoute(f);
      if (!planned) {
        controlledAutoFlyState = null;
        return { ok: false, reason: 'route_not_found' };
      }
      return {
        ok: true,
        deskId: dId,
        pathLengthM: controlledAutoFlyState.route?.pathLengthM ?? 0,
        stopPos: cloneVec3(stopPos),
      };
    },
    startControlledAutoFlyToNorthGate() {
      if (controlledFairyId === null) return { ok: false, reason: 'not_controlling' };
      const f = fairiesById.get(controlledFairyId);
      const homeDesk = f ? desksById.get(f.homeDeskId) : null;
      if (!f || f.isDead || !homeDesk) return { ok: false, reason: 'invalid_fairy' };
      if (!navPlanner || !cfgUseNavigation) return { ok: false, reason: 'nav_disabled' };
      const anc = navPlanner.getAnchor('north_gate:port');
      if (!anc) return { ok: false, reason: 'north_gate_not_revealed' };

      if (autoReturnActive) {
        this.cancelControlledAutoReturn();
      }
      playerImpactPauseSec = 0;

      const stopPos = cloneVec3(anc.pos);
      controlledAutoFlyState = {
        type: 'north_gate',
        targetDeskId: null,
        label: '北側維修門',
        stopPos,
        stopFacingYaw: Math.PI,
        route: null,
        pendingAfterUnplug: false,
      };

      if (f.usbState === USB_STATES.RESTING) {
        controlledAutoFlyState.pendingAfterUnplug = true;
        transitionFairyState(f, homeDesk, USB_STATES.UNPLUGGING);
        return { ok: true, pendingUnplug: true, stopPos };
      }
      if (f.usbState !== USB_STATES.OUTSIDE) {
        controlledAutoFlyState.pendingAfterUnplug = true;
        return { ok: true, pendingUnplug: true, stopPos };
      }

      const planned = activatePendingControlledAutoFlyRoute(f);
      if (!planned) {
        controlledAutoFlyState = null;
        return { ok: false, reason: 'route_not_found' };
      }
      return {
        ok: true,
        pathLengthM: controlledAutoFlyState.route?.pathLengthM ?? 0,
        stopPos,
      };
    },
    cancelControlledAutoFly() {
      if (!controlledAutoFlyState) return false;
      controlledAutoFlyState = null;
      if (controlledFairyId !== null) {
        const f = fairiesById.get(controlledFairyId);
        if (f && !f.isDead && f.usbState === USB_STATES.OUTSIDE) {
          f.navActiveRoute = null;
          f.navSegIndex = 0;
          f._fromPlayerFreePos = true;
        }
      }
      return true;
    },
    isControlledAutoFlyActive: () => Boolean(controlledAutoFlyState),
    getControlledAutoFlyInfo: () =>
      controlledAutoFlyState
        ? {
            type: controlledAutoFlyState.type,
            targetDeskId: controlledAutoFlyState.targetDeskId,
            label: controlledAutoFlyState.label,
            pathLengthM: controlledAutoFlyState.route?.pathLengthM ?? 0,
          }
        : null,
    getController(fairyId) {
      const f = fairiesById.get(Math.trunc(Number(fairyId)));
      return f ? f.controlledBy ?? null : null;
    },
    handOffControlledToAiGoingHome(fairyId = null) {
      const targetId =
        fairyId === null || fairyId === undefined ? controlledFairyId : Math.trunc(Number(fairyId));
      if (targetId === null || !Number.isFinite(targetId)) {
        return { ok: false, reason: 'not_controlling' };
      }
      const f = fairiesById.get(targetId);
      const d = f ? desksById.get(f.homeDeskId) : null;
      if (!f || f.isDead || !d) {
        return { ok: false, reason: 'invalid_fairy' };
      }
      // 先放開外部控制，再以目前世界座標平滑交還給 AI 的 GOING_HOME 流程（絕不瞬移）
      this.releaseController(targetId);
      if (f.usbState === USB_STATES.OUTSIDE) {
        f._fromPlayerFreePos = true;
        f._manualShortClimb = false;
        f.goingHomePhase = 'HORIZONTAL';
        if (cfgUseNavigation && navPlanner) {
          const homeRoute = navPlanner.planReturnHomeFromCurrentState(f, d.id, 0);
          f.navActiveRoute = homeRoute || null;
          f.navSegIndex = 0;
        } else {
          f.navActiveRoute = null;
        }
        transitionFairyState(f, d, USB_STATES.GOING_HOME);
      }
      return { ok: true, fairyId: targetId, deskId: d.id };
    },
    setControlledFairy(fairyId) {
      if (fairyId === null || fairyId === undefined) {
        const res = this.releaseController(controlledFairyId);
        return { ok: res.ok, fairyId: null };
      }
      return this.setController(fairyId, 'local');
    },
    getControlledFairyId: () => controlledFairyId,
    setNorthGateCollisionState(stateObj) {
      ensurePlayerPhysics().setNorthGateState(stateObj);
    },
    resolveCameraPosition3D(targetPos, desiredCamPos, opts) {
      return ensurePlayerPhysics().resolveCameraPosition3D(targetPos, desiredCamPos, opts);
    },
    setPlayerMoveInput({ dx = 0, dy = 0, dz = 0, firstPersonYaw = null } = {}) {
      playerMoveInput.dx = Number(dx) || 0;
      playerMoveInput.dy = Number(dy) || 0;
      playerMoveInput.dz = Number(dz) || 0;
      playerMoveInput.firstPersonYaw = Number.isFinite(firstPersonYaw) ? Number(firstPersonYaw) : null;
      playerMoveInput.hasInput =
        Math.hypot(playerMoveInput.dx, playerMoveInput.dy, playerMoveInput.dz) > 0.04;
    },
    triggerControlledUsbInteract() {
      if (controlledFairyId === null) return { ok: false, reason: 'not_controlling' };
      const f = fairiesById.get(controlledFairyId);
      const d = f ? desksById.get(f.homeDeskId) : null;
      if (!f || f.isDead || !d) return { ok: false, reason: 'invalid_fairy' };

      if (f.usbState === USB_STATES.RESTING) {
        transitionFairyState(f, d, USB_STATES.UNPLUGGING);
        return { ok: true, action: 'unplug' };
      }

      if (f.usbState === USB_STATES.OUTSIDE && !autoReturnActive) {
        const usb = d.usbPosition;
        const dist3D = Math.hypot(f.pos.x - usb.x, f.pos.y - usb.y, f.pos.z - usb.z);
        if (dist3D <= 0.55) {
          const hoverClearanceM = CONFIG.usbHoverClearanceCm / CM_PER_METER;
          const hoverY = usb.y + hoverClearanceM;
          f.usbState = USB_STATES.GOING_HOME;
          f.goingHomePhase = 'CLIMB';
          f._manualShortClimb = true;
          f.climbStartPos = cloneVec3(f.pos);
          f.climbEndPos = { x: usb.x, y: hoverY, z: usb.z };
          f.climbTotalDistM = Math.max(
            0.12,
            Math.hypot(usb.x - f.pos.x, hoverY - f.pos.y, usb.z - f.pos.z)
          );
          f.climbProgress = 0;
          return { ok: true, action: 'plug_in' };
        }
        return { ok: false, reason: 'too_far', dist3D };
      }

      return { ok: false, reason: 'busy_state', state: f.usbState };
    },
    startControlledAutoReturn() {
      if (controlledFairyId === null) return { ok: false, reason: 'not_controlling' };
      const f = fairiesById.get(controlledFairyId);
      const d = f ? desksById.get(f.homeDeskId) : null;
      if (!f || f.isDead || !d) return { ok: false, reason: 'invalid_fairy' };
      if (f.usbState !== USB_STATES.OUTSIDE) {
        return { ok: false, reason: 'already_returning_or_docked' };
      }

      autoReturnActive = true;
      playerImpactPauseSec = 0;
      f._fromPlayerFreePos = true;
      f._manualShortClimb = false;
      f.goingHomePhase = 'HORIZONTAL';
      if (cfgUseNavigation && navPlanner) {
        const homeRoute = navPlanner.planReturnHomeFromCurrentState(f, d.id, 0);
        f.navActiveRoute = homeRoute || null;
        f.navSegIndex = 0;
      } else {
        f.navActiveRoute = null;
      }
      transitionFairyState(f, d, USB_STATES.GOING_HOME);
      return { ok: true };
    },
    cancelControlledAutoReturn() {
      if (!autoReturnActive || controlledFairyId === null) return false;
      const f = fairiesById.get(controlledFairyId);
      autoReturnActive = false;
      if (f && !f.isDead && f.usbState === USB_STATES.GOING_HOME) {
        f.navActiveRoute = null;
        f.navSegIndex = 0;
        f._manualShortClimb = false;
        f._fromPlayerFreePos = true;
        f.usbState = USB_STATES.OUTSIDE;
        f.isResting = false;
      }
      return true;
    },
    isControlledAutoReturnActive: () => autoReturnActive,
    setAutoReturnAssistEnabled(flag) {
      autoReturnAssistEnabled = Boolean(flag);
      return autoReturnAssistEnabled;
    },
    isAutoReturnAssistEnabled: () => autoReturnAssistEnabled,
    acknowledgeControlledDeathNotice() {
      lastControlledDeathNotice = null;
    },
    pickAnotherLivingFairyId(excludeId = null) {
      let bestId = null;
      let bestScore = -Infinity;
      for (let i = 0; i < simFairies.length; i++) {
        const f = simFairies[i];
        if (!f || f.isDead || f.id === excludeId) continue;
        // 優先挑選目前在戶外或高電量健康的 Aera
        const score = (f.usbState === USB_STATES.OUTSIDE ? 120 : 0) + f.charge + f.health * 0.5;
        if (score > bestScore) {
          bestScore = score;
          bestId = f.id;
        }
      }
      return bestId;
    },
    getPlayerCollisionPerfStats() {
      return playerPhysics
        ? playerPhysics.getCollisionPerfStats()
        : { lastCheckMs: 0, avgMs: 0, peakMs: 0, totalCollisions: 0 };
    },
    getPlayerControlStatus() {
      if (controlledFairyId === null) {
        return {
          active: false,
          fairyId: null,
          controlledBy: null,
          autoReturnAssistEnabled,
          puzzleModeEnabled,
          puzzleSpeedMultiplier,
          deathNotice: lastControlledDeathNotice ? { ...lastControlledDeathNotice } : null,
          collisionPerf: playerPhysics
            ? playerPhysics.getCollisionPerfStats()
            : { lastCheckMs: 0, avgMs: 0, peakMs: 0, totalCollisions: 0 },
        };
      }

      const f = fairiesById.get(controlledFairyId);
      const d = f ? desksById.get(f.homeDeskId) : null;
      if (!f || f.isDead || !d) {
        return {
          active: false,
          fairyId: null,
          controlledBy: null,
          autoReturnAssistEnabled,
          deathNotice: lastControlledDeathNotice ? { ...lastControlledDeathNotice } : null,
          collisionPerf: playerPhysics
            ? playerPhysics.getCollisionPerfStats()
            : { lastCheckMs: 0, avgMs: 0, peakMs: 0, totalCollisions: 0 },
        };
      }

      const usb = d.usbPosition;
      const dxUsb = usb.x - f.pos.x;
      const dyUsb = usb.y - f.pos.y;
      const dzUsb = usb.z - f.pos.z;
      const distToUsb3DM = Math.hypot(dxUsb, dyUsb, dzUsb);
      const distToUsbHorizM = Math.hypot(dxUsb, dzUsb);

      const secOfDay = simClock.phase * CONFIG.gameDayRealSeconds;
      const duskSec = CONFIG.dayFraction * CONFIG.gameDayRealSeconds; // 360s
      const isDaytime = simClock.isDaytime;
      const secUntilDusk = isDaytime ? Math.max(0, duskSec - secOfDay) : 0;
      const secUntilDawn = !isDaytime ? Math.max(0, CONFIG.gameDayRealSeconds - secOfDay) : 0;

      // 自己桌機 USB 插槽互動半徑 <= 0.55 m（所有桌機不穿牆最小可達距離為 0.075 m）
      const canPlugInUsb =
        f.usbState === USB_STATES.OUTSIDE &&
        !autoReturnActive &&
        distToUsb3DM <= 0.55;
      const canUnplugUsb = f.usbState === USB_STATES.RESTING;

      // 每 3 ticks 或位移 > 1.5m 更新一次返家耗電與時間估算
      const movedFromCache = Math.hypot(
        f.pos.x - (cachedHomeAssistEst.posX || 0),
        f.pos.y - (cachedHomeAssistEst.posY || 0),
        f.pos.z - (cachedHomeAssistEst.posZ || 0)
      );
      if (
        cachedHomeAssistEst.fairyId !== f.id ||
        navTelemetry.tickCounter - cachedHomeAssistEst.atTick >= 3 ||
        movedFromCache > 1.5 ||
        !Number.isFinite(cachedHomeAssistEst.posX)
      ) {
        const est = estimateSafeHomeReturnFromCurrent(f, d, cfgWorldDistanceScale);
        cachedHomeAssistEst.fairyId = f.id;
        cachedHomeAssistEst.atTick = navTelemetry.tickCounter;
        cachedHomeAssistEst.posX = f.pos.x;
        cachedHomeAssistEst.posY = f.pos.y;
        cachedHomeAssistEst.posZ = f.pos.z;
        cachedHomeAssistEst.drainPct = est.drainPct;
        cachedHomeAssistEst.timeSec = est.timeSec;
      }

      const safetyReservePct = Math.max(5.5, f.health * 0.14);
      const safeReturnThresholdPct = Math.min(
        f.health * 0.92,
        cachedHomeAssistEst.drainPct * 1.18 + safetyReservePct
      );
      const duskWarnLeadSec = Math.max(30.0, cachedHomeAssistEst.timeSec * 1.45 + 10.0);

      // 規格第 4 點：低於 25% 提示「該回桌機充電了」；低於 10% 提供「自動回桌機」按鈕（交還 AI GOING_HOME）
      const lowBatteryWarn25 =
        f.charge < 25.0 &&
        f.usbState !== USB_STATES.RESTING &&
        f.usbState !== USB_STATES.PLUGGING_IN;
      const criticalBattery10 = f.charge < 10.0 && f.usbState === USB_STATES.OUTSIDE;

      let assistReason = null;
      if (autoReturnAssistEnabled && f.usbState === USB_STATES.OUTSIDE && !autoReturnActive && !canPlugInUsb) {
        if (f.charge < 25.0 || f.charge <= safeReturnThresholdPct) {
          assistReason = 'low_battery';
        } else if (!isDaytime) {
          assistReason = 'night';
        } else if (secUntilDusk <= duskWarnLeadSec) {
          assistReason = 'dusk_soon';
        }
      }

      const isSunCharging =
        f.usbState === USB_STATES.OUTSIDE &&
        isDaytime &&
        f._isOutdoor &&
        f.charge < f.health - 1e-4;
      // 嚴格遵守 rules.js：RESTING 僅暫停基礎耗電，不進行充電
      const isUsbCharging = false;

      // 搜尋距離螢幕中心 (desk.x, desk.y + 1.00, desk.z) <= 1.00 m 內最近的桌機（涵蓋全部 192 台）
      let nearbyScreenDesk = null;
      let bestScreenDist = 1.0;
      for (let i = 0; i < allDeskTemplates.length; i++) {
        const dt = allDeskTemplates[i];
        const scrX = dt.position.x;
        const scrY = dt.position.y + 1.0;
        const scrZ = dt.position.z;
        const d3Screen = Math.hypot(scrX - f.pos.x, scrY - f.pos.y, scrZ - f.pos.z);
        if (d3Screen <= bestScreenDist) {
          bestScreenDist = d3Screen;
          nearbyScreenDesk = {
            deskId: dt.id,
            lobe: dt.lobe,
            floor: dt.floor,
            room: dt.room,
            distM: Number(d3Screen.toFixed(2)),
          };
        }
      }

      const isAutoFlyNow = Boolean(controlledAutoFlyState);
      const speedMult = computeControlledSpeedMultiplier(f, { forAutoFly: isAutoFlyNow });
      const currentFlySpeedMps = ((CONFIG.moveSpeed / CM_PER_METER) * speedMult) / cfgWorldDistanceScale;
      const currentClimbSpeedMps = ((CONFIG.climbSpeed / CM_PER_METER) * speedMult) / cfgWorldDistanceScale;
      const zeroBatterySlow =
        !puzzleModeEnabled &&
        f.charge <= CONFIG.minValue &&
        f.usbState !== USB_STATES.RESTING &&
        f.usbState !== USB_STATES.PLUGGING_IN;

      return {
        active: true,
        fairyId: f.id,
        controlledBy: f.controlledBy || 'local',
        deskId: d.id,
        deskLobe: d.lobe,
        deskFloor: d.floor,
        deskRoom: d.room,
        deskState: d.deskState,
        charge: f.charge,
        health: f.health,
        ageDays: f.gameDays,
        usbState: f.usbState,
        isOutdoor: f._isOutdoor,
        isSunCharging,
        isUsbCharging,
        zeroBatterySlow,
        puzzleModeEnabled,
        puzzleSpeedMultiplier,
        autoFlyActive: isAutoFlyNow,
        autoFlyLabel: controlledAutoFlyState?.label || null,
        autoFlyTargetDeskId: controlledAutoFlyState?.targetDeskId ?? null,
        currentFlySpeedMps: Number(currentFlySpeedMps.toFixed(2)),
        currentClimbSpeedMps: Number(currentClimbSpeedMps.toFixed(2)),
        pos: cloneVec3(f.pos),
        usbPos: cloneVec3(usb),
        distToUsb3DM: Number(distToUsb3DM.toFixed(2)),
        distToUsbHorizM: Number(distToUsbHorizM.toFixed(2)),
        dyToUsbM: Number(dyUsb.toFixed(2)),
        bearingToUsbRad: Math.atan2(dxUsb, dzUsb),
        isDaytime,
        secUntilDusk: Number(secUntilDusk.toFixed(1)),
        secUntilDawn: Number(secUntilDawn.toFixed(1)),
        canPlugInUsb,
        canUnplugUsb,
        lowBatteryWarn25,
        criticalBattery10,
        autoReturnActive,
        autoReturnAssistEnabled,
        assistWarning: {
          shouldWarn: assistReason !== null,
          reason: assistReason,
          estimatedDrainPct: Number(cachedHomeAssistEst.drainPct.toFixed(1)),
          estimatedTimeSec: Number(cachedHomeAssistEst.timeSec.toFixed(1)),
          safeReturnThresholdPct: Number(safeReturnThresholdPct.toFixed(1)),
        },
        impactPauseActive: playerImpactPauseSec > 0.01,
        nearbyScreenDesk,
        deathNotice: lastControlledDeathNotice ? { ...lastControlledDeathNotice } : null,
        collisionPerf: playerPhysics
          ? playerPhysics.getCollisionPerfStats()
          : { lastCheckMs: 0, avgMs: 0, peakMs: 0, totalCollisions: 0 },
      };
    },
    setPaused(flag) {
      paused = Boolean(flag);
    },
    isPaused: () => paused,
    setForceNextMutation(flag) {
      forceNextMutation = Boolean(flag);
    },
    resolveDeskLegacyDecision(deskId, action = 'keep') {
      const desk = desksById.get(Number(deskId));
      if (desk) resolveDeskLegacyDecisionPure(desk, action);
    },
    setUseNavigation(flag) {
      const next = Boolean(flag) && Boolean(navPlanner);
      if (cfgUseNavigation === next) return cfgUseNavigation;
      cfgUseNavigation = next;
      for (const f of simFairies) {
        f.targetPos = null;
        f.pendingGoalKey = null;
        f.navActiveRoute = null;
        f.navSegIndex = 0;
        if (!cfgUseNavigation && f.usbState === USB_STATES.OUTSIDE) {
          f.pos.y = f.floorY;
        }
      }
      return cfgUseNavigation;
    },
    isNavigationEnabled: () => Boolean(cfgUseNavigation && navPlanner),
    getNavigationTelemetry() {
      let currentlyFrozenIndoor = 0;
      let currentlyFrozenOutdoor = 0;
      let currentlyFrozenMidRoute = 0;
      for (const f of simFairies) {
        if (!f.isDead && f.charge <= 0) {
          if (f._isIndoor) currentlyFrozenIndoor += 1;
          else currentlyFrozenOutdoor += 1;
          if (f.navActiveRoute || f.usbState === USB_STATES.GOING_HOME) {
            currentlyFrozenMidRoute += 1;
          }
        }
      }
      const activeBondedPairsByFloor = { 1: 0, 2: 0, 3: 0, 4: 0, crossFloor: 0 };
      for (const pairKey of bondedPairsSet) {
        const [idA, idB] = pairKey.split('-').map(Number);
        const fa = fairiesById.get(idA);
        const fb = fairiesById.get(idB);
        const flA = fa ? desksById.get(fa.homeDeskId)?.floor : null;
        const flB = fb ? desksById.get(fb.homeDeskId)?.floor : null;
        if (flA && flB) {
          if (flA === flB && activeBondedPairsByFloor[flA] !== undefined) {
            activeBondedPairsByFloor[flA] += 1;
          } else {
            activeBondedPairsByFloor.crossFloor += 1;
          }
        }
      }
      const stCount = navTelemetry.singleTrips.count;
      const ovSamples = Math.max(1, navTelemetry.overlap.samplesCount);
      return {
        navigationEnabled: Boolean(cfgUseNavigation && navPlanner),
        cacheStats: navPlanner ? navPlanner.getCacheStats() : null,
        deathsByFloor: JSON.parse(JSON.stringify(navTelemetry.deathsByFloor)),
        socialByFloor: {
          bondsFormedByFloor: { ...navTelemetry.socialByFloor.bondsFormedByFloor },
          activeBondedPairsByFloor,
          birthsByParentFloor: { ...navTelemetry.socialByFloor.birthsByParentFloor },
          birthsByChildFloor: { ...navTelemetry.socialByFloor.birthsByChildFloor },
        },
        singleTrips: {
          count: stCount,
          avgTimeSec: stCount > 0 ? Number((navTelemetry.singleTrips.sumTimeSec / stCount).toFixed(2)) : 0,
          maxTimeSec: Number(navTelemetry.singleTrips.maxTimeSec.toFixed(2)),
          avgDrainPct: stCount > 0 ? Number((navTelemetry.singleTrips.sumDrainPct / stCount).toFixed(2)) : 0,
          maxDrainPct: Number(navTelemetry.singleTrips.maxDrainPct.toFixed(2)),
        },
        eveningTotal: { ...navTelemetry.eveningTotal },
        eveningByFloor: JSON.parse(JSON.stringify(navTelemetry.eveningByFloor)),
        eveningByAge: JSON.parse(JSON.stringify(navTelemetry.eveningByAge)),
        eveningByFloorAndAge: JSON.parse(JSON.stringify(navTelemetry.eveningByFloorAndAge)),
        latestSuccessBeforeDusk: navTelemetry.latestSuccessBeforeDusk,
        latestLateArrival: navTelemetry.latestLateArrival,
        latestHardFailure: navTelemetry.latestHardFailure,
        failureSamples: navTelemetry.failureSamples,
        frozen: {
          currentlyFrozenIndoor,
          currentlyFrozenOutdoor,
          currentlyFrozenMidRoute,
          uniqueTotalFairyCount: navTelemetry.frozen.uniqueTotalFairyIds.size,
          uniqueIndoorFairyCount: navTelemetry.frozen.uniqueIndoorFairyIds.size,
          uniqueMidRouteFairyCount: navTelemetry.frozen.uniqueMidRouteFairyIds.size,
          totalFreezeEvents: navTelemetry.frozen.totalFreezeEvents,
          indoorFreezeEvents: navTelemetry.frozen.indoorFreezeEvents,
          midRouteFreezeEvents: navTelemetry.frozen.midRouteFreezeEvents,
          samples: navTelemetry.frozen.samples,
        },
        overlap: {
          samplesCount: navTelemetry.overlap.samplesCount,
          avgSameBalconyPairs15cm: Number((navTelemetry.overlap.sumSameBalconyPairs15cm / ovSamples).toFixed(3)),
          maxSameBalconyPairs15cm: navTelemetry.overlap.maxSameBalconyPairs15cm,
          avgPhysicalPairs15cm: Number((navTelemetry.overlap.sumPhysicalPairs15cm / ovSamples).toFixed(2)),
          maxPhysicalPairs15cm: navTelemetry.overlap.maxPhysicalPairs15cm,
          avgVisualPairs65cm: Number((navTelemetry.overlap.sumVisualPairs65cm / ovSamples).toFixed(2)),
          maxVisualPairs65cm: navTelemetry.overlap.maxVisualPairs65cm,
          byZoneVisual65cm: { ...navTelemetry.overlap.byZoneVisual65cm },
        },
      };
    },
    getDiversityTelemetry() {
      const div = navTelemetry.diversity;

      // 1) 同一條路線（起終點對）實際使用的不同路徑變體數統計
      const variantCountsPerPair = [];
      let multiVariantPairCount = 0;
      for (const vSet of div.routeVariantsByPair.values()) {
        const sz = vSet.size;
        variantCountsPerPair.push(sz);
        if (sz >= 2) multiVariantPairCount += 1;
      }
      const pairN = variantCountsPerPair.length;
      const avgVariantsPerPair =
        pairN > 0 ? variantCountsPerPair.reduce((a, b) => a + b, 0) / pairN : 0;
      const maxVariantsOnSinglePair =
        pairN > 0 ? Math.max(...variantCountsPerPair) : 0;
      const variantCountDist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const c of variantCountsPerPair) {
        const k = Math.min(5, Math.max(1, c));
        variantCountDist[k] = (variantCountDist[k] || 0) + 1;
      }

      // 2) 每隻精靈每日停留地點種類數統計（由累積計數器 O(1) 取得，不受環形陣列上限影響）
      const dpSt = div.dailyPlaceTypeStats;
      const dpDist = { ...(dpSt?.dist || {}) };
      const dpCount = dpSt?.count || 0;
      const dpSum = dpSt?.sum || 0;
      const dpMin = dpCount > 0 ? dpSt.min : Infinity;
      const dpMax = dpCount > 0 ? dpSt.max : 0;
      const dp = { length: dpCount };

      // 3) 清晨出發與傍晚返家時間分佈（平均、標準差與直方圖）
      const summarizeTiming = (st) => {
        if (!st || st.count === 0) {
          return { count: 0, meanSec: 0, stdDevSec: 0, minSec: 0, maxSec: 0, bins: { ...(st?.bins || {}) } };
        }
        const mean = st.sum / st.count;
        const variance = Math.max(0, st.sumSq / st.count - mean * mean);
        return {
          count: st.count,
          meanSec: Number(mean.toFixed(2)),
          stdDevSec: Number(Math.sqrt(variance).toFixed(2)),
          minSec: Number(st.min.toFixed(2)),
          maxSec: Number(st.max.toFixed(2)),
          bins: { ...st.bins },
        };
      };

      // 4) 世代間個性特質分佈與變化
      const generations = [];
      const sortedGens = Array.from(div.traitsByGeneration.keys()).sort((a, b) => a - b);
      for (const g of sortedGens) {
        const b = div.traitsByGeneration.get(g);
        if (!b || b.count === 0) continue;
        const traits = {};
        for (const k of PERSONALITY_TRAIT_KEYS) {
          const m = b.sums[k] / b.count;
          const v = Math.max(0, b.sumSqs[k] / b.count - m * m);
          traits[k] = {
            mean: Number(m.toFixed(3)),
            stdDev: Number(Math.sqrt(v).toFixed(3)),
          };
        }
        generations.push({
          generation: g,
          count: b.count,
          traits,
        });
      }

      return {
        diversityStrength: cfgDiversityStrength,
        routeDiversity: {
          distinctRoutePairsUsed: pairN,
          multiVariantPairsCount: multiVariantPairCount,
          multiVariantPairsPct: pairN > 0 ? Number(((multiVariantPairCount / pairN) * 100).toFixed(1)) : 0,
          avgVariantsPerPair: Number(avgVariantsPerPair.toFixed(2)),
          maxVariantsOnSinglePair,
          variantCountDistribution: variantCountDist,
          variantUsageCounts: [...div.variantUsageCounts],
          shaftAnglesUsedDeg: Array.from(div.shaftAnglesUsed).sort((a, b) => a - b),
        },
        dailyPlaceDiversity: {
          fairyDaysSampled: dp.length,
          avgPlaceTypesPerDay: dp.length > 0 ? Number((dpSum / dp.length).toFixed(2)) : 0,
          minPlaceTypesPerDay: dp.length > 0 ? dpMin : 0,
          maxPlaceTypesPerDay: dp.length > 0 ? dpMax : 0,
          placeTypeCountDistribution: dpDist,
          categoryVisitCounts: { ...div.categoryVisitCounts },
          dwellByZone: { ...div.dwellByZone },
        },
        scheduleJitter: {
          dawnUnplugSec: summarizeTiming(div.dawnDepartureStats),
          eveningGoHomeSec: summarizeTiming(div.eveningDepartureStats),
        },
        traitGenerations: generations,
        behaviorCounters: {
          cancelledUnsafeTrips: div.cancelledUnsafeTrips,
          partnerPairFlights: div.partnerPairFlights,
          circleOrbitsStarted: div.circleOrbitsStarted,
          alongObjectChains: div.alongObjectChains,
        },
        heatmap: {
          gridRes: HEATMAP_GRID_RES,
          halfExtentM: HEATMAP_HALF_EXTENT_M,
          totalSamples: div.dwellHeatmapSamples,
          grid: div.dwellHeatmapGrid,
        },
      };
    },
    clearDwellHeatmap() {
      navTelemetry.diversity.dwellHeatmapGrid.fill(0);
      navTelemetry.diversity.dwellHeatmapSamples = 0;
    },
    clearAccumulator() {
      simAccumulatorSec = 0;
    },
    triggerDeskFault,
    triggerDeskDestroyed,
    triggerDeskRestored,
    forceKillFairy,
    forceReproduction,
    resetSimulation,
    getDayNightAt: () => ({
      worldDays: simClock.worldDays,
      phase: computeDayNightPhase(simClock.worldDays, simClock.dayPhaseOffset),
      isDaytime: isDaytimeAt(simClock.worldDays, simClock.dayPhaseOffset, CONFIG),
    }),
  };
}
