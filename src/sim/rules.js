// ==================== src/sim/rules.js：純函式與純資料規則核心 ====================
// 唯一依據：legacy/rules.js，所有數值 100% 原樣照搬。
// 不 import three、不碰 DOM、不使用 Math.random（統一由外部傳入可序列化種子亂數 rng）。

export const ORIGINAL_BODY_COLOR = Object.freeze({
  r: 192,
  g: 200,
  b: 214,
  er: 42,
  eg: 50,
  eb: 64,
});

export const FIXED_S = 0.23;
export const FIXED_L = 0.53;

export const USB_STATES = Object.freeze({
  OUTSIDE: 'OUTSIDE',
  GOING_HOME: 'GOING_HOME',
  PLUGGING_IN: 'PLUGGING_IN',
  RESTING: 'RESTING',
  UNPLUGGING: 'UNPLUGGING',
});

// 完全沿用 legacy/rules.js 的 CONFIG 數值，不做任何調整或「優化」
export const CONFIG = Object.freeze({
  // --- 空間尺度設定（legacy 基準 1 單位 = 1 公分；3D 世界 1 公尺 = 100 公分） ---
  fairyHeight: 10,                     // 精靈總高 10 公分
  wallHeight: 300,
  wallThickness: 20,
  doorWidth: 100,
  doorHeight: 220,
  indoorWidth: 1200,
  indoorDepth: 800,
  terraceWidth: 1200,
  terraceDepth: 500,
  hallMinX: -280,
  hallMaxX: 280,
  deskTableWidth: 120,
  deskTableDepth: 60,
  deskTableHeight: 75,
  deskTowerWidth: 24,
  deskTowerDepth: 40,
  deskTowerHeight: 40,
  deskFrontStopOffsetCm: 30,           // GOING_HOME 走到桌機正前方 30 公分的地面點
  navCellSize: 20,
  obstaclePaddingCm: 8,

  // --- 8 台桌機初始歸屬設定（照搬 p5 版預設 8 台桌機、前 2 台初始有精靈） ---
  desks: Object.freeze([
    Object.freeze({ id: 1, zone: '大廳', slot: 'hall_nw', ownerId: 1 }),
    Object.freeze({ id: 2, zone: '大廳', slot: 'hall_ne', ownerId: 2 }),
    Object.freeze({ id: 3, zone: '大廳', slot: 'hall_sw', ownerId: null }),
    Object.freeze({ id: 4, zone: '大廳', slot: 'hall_se', ownerId: null }),
    Object.freeze({ id: 5, zone: '辦公室 A', slot: 'offA_n', ownerId: null }),
    Object.freeze({ id: 6, zone: '辦公室 A', slot: 'offA_s', ownerId: null }),
    Object.freeze({ id: 7, zone: '辦公室 B', slot: 'offB_n', ownerId: null }),
    Object.freeze({ id: 8, zone: '辦公室 B', slot: 'offB_s', ownerId: null }),
  ]),

  // --- 基本範圍與出生預設值 ---
  minValue: 0,
  maxValue: 100,
  initialHealth: 100,
  initialCharge: 100,

  // --- 世界時鐘、自動日夜與老化規則 ---
  gameDayRealSeconds: 600,             // 一遊戲日 = 現實 10 分鐘（600 秒）
  dayFraction: 0.6,                    // 白天佔一遊戲日的比例（60% 白天 = 360 秒，40% 夜晚 = 240 秒）
  baseAgingPerGameDay: 0.2,            // 基本老化：每遊戲日 -0.2%（壽命 500 遊戲日）
  enableAcceleratedAging: false,       // 低電量加速老化開關
  acceleratedAgingChargeThreshold: 10, // 電量低於 10% 時觸發加速老化
  acceleratedAgingPerSecond: 0.01,     // 加速老化：每秒額外 -0.01%

  // --- 充放電與地面／爬升耗電速率 ---
  sunlightChargePerSecond: 0.5,        // 白天在戶外（isOutdoor && isDaytime）充電：每秒 +0.5%
  idleDrainPerSecond: 0.05,            // 室內或夜晚戶外基礎耗電：每秒 -0.05%
  walkCostPerUnit: 0.002,              // 地面每移動 1 公分耗電 0.002%（= 每公尺 0.2%）
  climbCostMultiplier: 3,              // 垂直爬升耗電倍率（預設 3）

  // --- 健康度狀態分級門檻與倍率 ---
  tierNormalMin: 70,
  tierAgingMin: 40,
  tierDegradedMin: 20,
  normalSpeedMultiplier: 1.0,
  agingSpeedMultiplier: 0.85,
  degradedSpeedMultiplier: 0.70,
  failingSpeedMultiplier: 0.70,
  normalDrainMultiplier: 1.0,
  degradedDrainMultiplier: 1.3,
  lowChargeRatioThreshold: 0.30,
  lowChargeSpeedMultiplier: 0.50,

  // --- 視覺亮度（電量 ÷ 100）與飽和度（健康度係數） ---
  brightnessDivisor: 100,
  minAliveBodyBrightness: 0.24,
  minAliveLightMultiplier: 0.30,
  deadBodyBrightness: 0.15,
  deadLightMultiplier: 0.20,
  deadRobeLightMultiplier: 0.38,
  minSaturationFactor: 0.0,
  maxSaturationFactor: 1.0,

  // --- 地面移動、垂直爬升與每日循環參數 ---
  moveSpeed: 90,                       // 精靈地面基準速度（90 公分／秒 = 0.90 公尺／秒）
  climbSpeed: 40,                      // 翅膀垂直爬升速度（40 公分／秒 = 0.40 公尺／秒）
  usbHoverClearanceCm: 14,             // USB 孔正上方懸停高度（14 公分 = 0.14 公尺）
  waypointReachCm: 6,                  // 導航節點抵達門檻（6 公分 = 0.06 公尺）
  homeFrontArriveCm: 6,                // 桌機前方抵達門檻（6 公分 = 0.06 公尺）
  homeLeadFraction: 0.08,              // 天黑前提前回家日夜相位量（0.08 × 600 = 48 秒；legacy/rules.js 原值）
  plugInDurationSec: 0.8,              // PLUGGING_IN 插入動畫秒數
  unplugDurationSec: 0.8,              // UNPLUGGING 拔出動畫秒數
  contactFlashDurationSec: 0.3,        // 插入完成短暫接觸閃光秒數
  restingPulseSpeed: 1.6,              // 待機脈衝光流動頻率
  restWingSpeedRatio: 0.45,            // RESTING 翅膀拍動速度比例
  restWingAmplitudeRatio: 0.6,         // RESTING 翅膀拍動幅度比例
  wingTransitionSmoothing: 5.5,        // 進出 RESTING 翅膀平滑過渡係數

  // --- 第二隻精靈、自動行動（戶外充電＋室內聚會）與社交規則 ---
  secondFairyHue: 340,                 // 第二隻精靈初始色相
  originalColorHue: 215,               // 原色銀白遺傳換算色相
  aiRestMin: 1.0,                      // AI 抵達目標點最短停留秒數
  aiRestMax: 3.0,                      // AI 抵達目標點最長停留秒數
  aiChargeSeekRatio: 0.82,             // 電量低於健康上限 82%（或當日尚未去戶外）時前往戶外充電
  aiChargeFullRatio: 0.98,             // 戶外充電達健康上限 98% 後回室內社交聚點活動
  socialDistance: 60,                  // 累積共處時數的最大水平距離（60 公分 = 0.60 公尺）
  socialRequiresIndoor: true,          // 要求兩隻都在室內才累積共處時數
  socialLineMaxOpacity: 0.42,

  // --- 繁殖、HSL 圓周混色遺傳與屍體釋出桌機 ---
  reproductionHoursRequired: 100,
  reproductionCostHours: 100,
  minHealthToReproduce: 30,
  applicationSeconds: 3,
  birthAnimSeconds: 2,
  maxFairies: 6,
  mutationChance: 0.05,
  corpseLingerSeconds: 20,
  corpseFadeSeconds: 3,

  // --- 桌機記憶、故障／損毀／換硬碟與失憶 ---
  memoryLogMax: 60,
  deskFaultChancePerDay: 0.01,
  deskRepairDays: 3,
  deskDestroyChancePerDay: 0.08,
  deskReplaceDays: 5,
  deskFaultBlinkPeriodSec: 0.8,
  deskReplaceFlashSeconds: 0.45,
  bondMilestoneIntervalHours: 25,
  recordDecisionSeconds: 60,
  debugFaultChanceMultiplier: 10,

  // --- 除錯參數 ---
  debugBondAddHours: 10,
  debugNearestBondAddHours: 100,
  debugTimeMultipliers: Object.freeze([1, 5, 20, 100]),
  debugQuickSkipDays: 50,
});

// ==================== 純數學輔助與可序列化種子亂數 (mulberry32) ====================
export function clamp(val, minVal, maxVal) {
  return Math.min(maxVal, Math.max(minVal, val));
}

export function lerpNum(a, b, t) {
  return a + (b - a) * t;
}

export function createMulberry32(seed = 1) {
  let state = (Number(seed) >>> 0);
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range(min = 0, max = 1) {
      return min + next() * (max - min);
    },
    getState() {
      return state >>> 0;
    },
    setState(nextState) {
      state = (Number(nextState) >>> 0);
    },
  };
}

// ==================== 3D 花形建築室內／戶外純解析 SDF 判定 ====================
const HUB_RADIUS_M = 46.0;
const LOBE_COUNT = 6;
const LOBE_CENTER_DIST_M = 87.0;
const LOBE_RADIUS_M = 25.0;
const NECK_HALF_WIDTH_M = 8.0;
const SDF_SMOOTH_K = 14.0;
const DOME_RADIUS_M = 125.0;

const LOBE_CENTERS_XZ = Array.from({ length: LOBE_COUNT }, (_, idx) => {
  const phiRad = ((30.0 + 60.0 * idx) * Math.PI) / 180.0;
  return Object.freeze({
    lobe: idx + 1,
    phiRad,
    x: LOBE_CENTER_DIST_M * Math.sin(phiRad),
    z: -LOBE_CENTER_DIST_M * Math.cos(phiRad),
  });
});

function polySmin(a, b, k = SDF_SMOOTH_K) {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * 花形建築 2D 有號距離場（公尺）：<= 0 為室內（雲朵屋頂覆蓋區），> 0 為戶外
 */
export function sdfFlower2D(xMeters, zMeters) {
  const x = Number(xMeters) || 0;
  const z = Number(zMeters) || 0;
  let d = Math.hypot(x, z) - HUB_RADIUS_M;
  const l2 = LOBE_CENTER_DIST_M * LOBE_CENTER_DIST_M;

  for (let i = 0; i < LOBE_CENTERS_XZ.length; i++) {
    const c = LOBE_CENTERS_XZ[i];
    const t = clamp((x * c.x + z * c.z) / l2, 0.0, 1.0);
    const dNeck = Math.hypot(x - t * c.x, z - t * c.z) - NECK_HALF_M_CONST;
    const dLobe = Math.hypot(x - c.x, z - c.z) - LOBE_RADIUS_M;
    d = polySmin(d, polySmin(dNeck, dLobe, SDF_SMOOTH_K), SDF_SMOOTH_K);
  }
  return d;
}
const NECK_HALF_M_CONST = NECK_HALF_WIDTH_M;

export function isBuildingIndoor(posMeters) {
  if (!posMeters) return false;
  return sdfFlower2D(posMeters.x, posMeters.z) <= 0.0;
}

export function isDomeOutdoor(posMeters) {
  if (!posMeters) return false;
  const r = Math.hypot(posMeters.x, posMeters.z);
  return r <= DOME_RADIUS_M && sdfFlower2D(posMeters.x, posMeters.z) > 0.0;
}

export function getLobeCenterXZ(lobeIndex1Based) {
  const idx = clamp((Math.trunc(Number(lobeIndex1Based)) || 1) - 1, 0, LOBE_COUNT - 1);
  return LOBE_CENTERS_XZ[idx];
}

/**
 * 取得各屋對應的最近凹口陽光花園戶外充電座標（公尺，保證 sdfFlower2D > 0 且在外罩內）
 */
export function getLobeOutdoorSunSpotXZ(lobeIndex1Based) {
  const c = getLobeCenterXZ(lobeIndex1Based);
  const sunPhi = c.phiRad - (24.0 * Math.PI) / 180.0;
  const rOut = 78.0;
  return {
    x: rOut * Math.sin(sunPhi),
    z: -rOut * Math.cos(sunPhi),
  };
}

// ==================== 世界時鐘與日夜相位純函式 ====================
export function computeDayNightPhase(worldDays, dayPhaseOffset = 0) {
  const raw = (Number(worldDays) || 0) + (Number(dayPhaseOffset) || 0);
  return ((raw % 1) + 1) % 1;
}

export function isDaytimeAt(worldDays, dayPhaseOffset = 0, cfg = CONFIG) {
  return computeDayNightPhase(worldDays, dayPhaseOffset) < cfg.dayFraction;
}

export function advanceClockPure(clock, simDtSec, cfg = CONFIG) {
  const prevPhase = computeDayNightPhase(clock.worldDays, clock.dayPhaseOffset);
  const wasDaytime = prevPhase < cfg.dayFraction;

  const deltaDays = Math.max(0, Number(simDtSec) || 0) / cfg.gameDayRealSeconds;
  const nextWorldDays = clock.worldDays + deltaDays;
  const currPhase = computeDayNightPhase(nextWorldDays, clock.dayPhaseOffset);
  const nowDaytime = currPhase < cfg.dayFraction;

  const enteredNewDaytime =
    (!wasDaytime && nowDaytime) ||
    (nowDaytime && (currPhase < prevPhase || deltaDays >= 1.0));

  return {
    worldDays: nextWorldDays,
    dayPhaseOffset: clock.dayPhaseOffset,
    phase: currPhase,
    isDaytime: nowDaytime,
    enteredNewDaytime,
    deltaDays,
  };
}

export function formatLogDayLabel(dayVal) {
  return Math.floor(Math.max(0, Number(dayVal) || 0)) + 1;
}

// ==================== 健康分級、速度／耗電倍率、飽和度純函式 ====================
export function getHealthTierInfo(fairy, cfg = CONFIG) {
  if (!fairy || fairy.isDead || fairy.health <= cfg.minValue) {
    return { key: 'dead', label: '已死亡', color: '#f87171' };
  }
  if (fairy.health < cfg.tierDegradedMin) {
    return { key: 'failing', label: '衰竭', color: '#ef4444' };
  }
  if (fairy.health < cfg.tierAgingMin) {
    return { key: 'degraded', label: '衰退', color: '#fb923c' };
  }
  if (fairy.health < cfg.tierNormalMin) {
    return { key: 'aging', label: '輕度老化', color: '#facc15' };
  }
  return { key: 'normal', label: '正常', color: '#34d399' };
}

export function isFairyStopped(fairy, cfg = CONFIG) {
  if (!fairy) return true;
  return Boolean(fairy.isDead) || fairy.charge <= cfg.minValue;
}

export function getHealthBaseSpeedMultiplier(fairy, cfg = CONFIG) {
  if (!fairy || fairy.health <= cfg.minValue) return 0;
  if (fairy.health < cfg.tierDegradedMin) return cfg.failingSpeedMultiplier;
  if (fairy.health < cfg.tierAgingMin) return cfg.degradedSpeedMultiplier;
  if (fairy.health < cfg.tierNormalMin) return cfg.agingSpeedMultiplier;
  return cfg.normalSpeedMultiplier;
}

export function getEffectiveMoveSpeedMultiplier(fairy, cfg = CONFIG) {
  if (!fairy || isFairyStopped(fairy, cfg)) return 0;
  let mult = getHealthBaseSpeedMultiplier(fairy, cfg);
  const lowThreshold = fairy.health * cfg.lowChargeRatioThreshold;
  if (fairy.charge > 0 && fairy.charge < lowThreshold) {
    mult *= cfg.lowChargeSpeedMultiplier;
  }
  return mult;
}

export function getChargeDrainMultiplier(fairy, cfg = CONFIG) {
  if (!fairy) return cfg.normalDrainMultiplier;
  return fairy.health < cfg.tierAgingMin
    ? cfg.degradedDrainMultiplier
    : cfg.normalDrainMultiplier;
}

export function getBrightnessRatio(fairy, cfg = CONFIG) {
  if (!fairy || fairy.isDead) return 0;
  return clamp(fairy.charge / cfg.brightnessDivisor, 0, 1);
}

export function getHealthSaturationFactor(fairy, cfg = CONFIG) {
  if (!fairy) return 0;
  const norm = clamp(fairy.health / cfg.maxValue, 0, 1);
  return lerpNum(cfg.minSaturationFactor, cfg.maxSaturationFactor, norm);
}

// ==================== 桌機記憶紀錄 (memoryLog) 與死亡標記純函式 ====================
export function appendDeskLogPure(desk, worldDays, type, text, cfg = CONFIG, extra = null) {
  if (!desk || desk.deskState === 'DESTROYED') return null;
  const entry = {
    day: Number((Number(worldDays) || 0).toFixed(2)),
    type,
    text,
    isLegacy: false,
    ...(extra && typeof extra === 'object' ? extra : {}),
  };
  desk.memoryLog.push(entry);
  while (desk.memoryLog.length > cfg.memoryLogMax) {
    desk.memoryLog.shift();
  }
  return entry;
}

/**
 * 讀取精靈所屬桌機的 memoryLog：
 * - 新精靈不繼承前任 bonds，但可讀取桌機保留的前任 memoryLog（含 isLegacy: true 項目）。
 * - 桌機故障 (FAULTY) 導致精靈失憶 (isAmnesic === true) 時，桌機硬碟未毀，仍可讀取 memoryLog。
 * - 桌機損毀 (DESTROYED) 時硬碟損毀，memoryLog 為空陣列。
 */
export function readFairyMemoryLog(fairy, desk) {
  if (!fairy || !desk || desk.id !== fairy.homeDeskId) return [];
  if (desk.deskState === 'DESTROYED') return [];
  return desk.memoryLog.map((entry) => ({ ...entry }));
}

export function classifyFairyDeathCausePure(fairy, explicitReason = null, cfg = CONFIG) {
  const rawCause = explicitReason
    ? explicitReason
    : (fairy.health <= cfg.minValue ? '電池老化' : '電量耗盡');

  if (explicitReason) {
    return { cause: 'forced', rawCause };
  }

  const lifespanDays = cfg.baseAgingPerGameDay > 0
    ? cfg.initialHealth / cfg.baseAgingPerGameDay
    : 500;
  const ageDays = Number(fairy.gameDays) || 0;

  // 死亡時 health <= 0 或 age >= 0.9 × 壽命 → 'old_age'；其餘電量歸零且未達老年 → 'charge_exhausted'
  const cause = (fairy.health <= cfg.minValue || ageDays >= 0.9 * lifespanDays)
    ? 'old_age'
    : 'charge_exhausted';

  return { cause, rawCause };
}

export function markFairyDeadPure(fairy, desk, worldDays, explicitReason = null, cfg = CONFIG) {
  if (!fairy) return { newlyDead: false, reason: '', cause: '', rawCause: '' };
  let newlyDead = false;
  let reasonText = '';
  let cause = fairy.deathCause || '';
  let rawCause = fairy.deathRawCause || '';

  if (!fairy.isDead) {
    newlyDead = true;
    fairy.isDead = true;
    fairy.diedOnGameDay = worldDays;
    fairy.corpseTimer = 0;
    const dayN = formatLogDayLabel(worldDays);
    const classified = classifyFairyDeathCausePure(fairy, explicitReason, cfg);
    cause = classified.cause;
    rawCause = classified.rawCause;
    reasonText = rawCause;
    fairy.deathCause = cause;
    fairy.deathRawCause = rawCause;
    if (desk) {
      appendDeskLogPure(
        desk,
        worldDays,
        'DEATH',
        `第 ${dayN} 日，死亡（cause: ${cause}，rawCause: ${rawCause}）`,
        cfg,
        { cause, rawCause }
      );
    }
  } else if (fairy.diedOnGameDay === null || fairy.diedOnGameDay === undefined) {
    fairy.diedOnGameDay = worldDays;
  }
  fairy.charge = 0;
  return { newlyDead, reason: reasonText, cause, rawCause };
}

// ==================== 電池老化、戶外陽光充電與移動耗電純函式 ====================
export function stepFairyBatteryPure(
  fairy,
  desk,
  simDtSec,
  worldDays,
  daytimeActive,
  isFairyOutdoor,
  enableAcceleratedAging = CONFIG.enableAcceleratedAging,
  cfg = CONFIG
) {
  if (!fairy) return { newlyDead: false, reason: '' };
  if (fairy.isDead) {
    fairy.charge = 0;
    return { newlyDead: false, reason: '' };
  }

  const deltaDays = Math.max(0, Number(simDtSec) || 0) / cfg.gameDayRealSeconds;
  fairy.gameDays += deltaDays;

  let healthDrop = deltaDays * cfg.baseAgingPerGameDay;
  if (enableAcceleratedAging && fairy.charge < cfg.acceleratedAgingChargeThreshold) {
    healthDrop += simDtSec * cfg.acceleratedAgingPerSecond;
  }

  fairy.health = Math.max(cfg.minValue, fairy.health - healthDrop);
  if (fairy.health < 1e-4) fairy.health = 0;
  fairy.charge = Math.min(fairy.charge, fairy.health);

  // RESTING 時電量不增不減；戶外且白天充電 +0.5%/s，其餘基礎耗電 -0.05%/s × drainMult
  if (!fairy.isResting) {
    const drainMult = getChargeDrainMultiplier(fairy, cfg);
    const netRatePerSec = (daytimeActive && isFairyOutdoor)
      ? cfg.sunlightChargePerSecond
      : (fairy.charge > 0 ? -(cfg.idleDrainPerSecond * drainMult) : 0);

    fairy.charge = clamp(
      fairy.charge + netRatePerSec * simDtSec,
      cfg.minValue,
      fairy.health
    );
    if (fairy.charge < 1e-4) fairy.charge = 0;
  }

  if (
    fairy.health <= cfg.minValue ||
    (fairy.health < cfg.tierDegradedMin && fairy.charge <= cfg.minValue)
  ) {
    return markFairyDeadPure(fairy, desk, worldDays, null, cfg);
  }
  return { newlyDead: false, reason: '' };
}

export function applyWalkCostPure(fairy, desk, distanceCm, worldDays, cfg = CONFIG) {
  if (!fairy || fairy.isDead || fairy.isResting || fairy.charge <= cfg.minValue) {
    return { newlyDead: false, reason: '' };
  }
  const d = Math.max(0, Number(distanceCm) || 0);
  if (d <= 0) return { newlyDead: false, reason: '' };

  const drainMult = getChargeDrainMultiplier(fairy, cfg);
  const cost = d * cfg.walkCostPerUnit * drainMult;
  fairy.charge = Math.max(cfg.minValue, fairy.charge - cost);
  if (fairy.charge < 1e-4) fairy.charge = 0;

  if (fairy.health < cfg.tierDegradedMin && fairy.charge <= cfg.minValue) {
    return markFairyDeadPure(fairy, desk, worldDays, null, cfg);
  }
  return { newlyDead: false, reason: '' };
}

// ==================== 社交共處 (bonds) 與伴侶結成純函式 ====================
export function getBondKey(idA, idB) {
  const minId = Math.min(Number(idA), Number(idB));
  const maxId = Math.max(Number(idA), Number(idB));
  return `${minId}-${maxId}`;
}

export function clearBondsForOwnerPure(ownerId, bondsMap, bondMilestonesMap, bondedPairsSet) {
  if (ownerId === null || ownerId === undefined) return;
  const targetId = Number(ownerId);
  for (const key of Object.keys(bondsMap)) {
    const [a, b] = key.split('-').map(Number);
    if (a === targetId || b === targetId) {
      delete bondsMap[key];
      delete bondMilestonesMap[key];
      if (bondedPairsSet) bondedPairsSet.delete(key);
    }
  }
  if (bondedPairsSet) {
    for (const key of Array.from(bondedPairsSet)) {
      const [a, b] = key.split('-').map(Number);
      if (a === targetId || b === targetId) {
        bondedPairsSet.delete(key);
      }
    }
  }
}

export function areFairiesInSocialRangePure(fairyA, fairyB, isIndoorFn, distanceScaleToCm = 100, cfg = CONFIG) {
  if (!fairyA || !fairyB || fairyA === fairyB) return false;
  if (fairyA.isDead || fairyB.isDead) return false;
  if (fairyA.isAmnesic || fairyB.isAmnesic) return false;
  // 只在 OUTSIDE (對應 legacy ACTIVE) 狀態累積共處時數
  if (fairyA.usbState !== USB_STATES.OUTSIDE || fairyB.usbState !== USB_STATES.OUTSIDE) {
    return false;
  }
  const maxDistM = cfg.socialDistance / distanceScaleToCm;
  const dxM = fairyA.pos.x - fairyB.pos.x;
  if (dxM >= maxDistM || dxM <= -maxDistM) return false;
  const dzM = fairyA.pos.z - fairyB.pos.z;
  if (dzM >= maxDistM || dzM <= -maxDistM) return false;

  if (cfg.socialRequiresIndoor) {
    const inA = fairyA._isIndoor !== undefined ? fairyA._isIndoor : (typeof isIndoorFn === 'function' ? isIndoorFn(fairyA.pos) : true);
    if (!inA) return false;
    const inB = fairyB._isIndoor !== undefined ? fairyB._isIndoor : (typeof isIndoorFn === 'function' ? isIndoorFn(fairyB.pos) : true);
    if (!inB) return false;
  }
  return Math.hypot(dxM * distanceScaleToCm, dzM * distanceScaleToCm) < cfg.socialDistance;
}

export function stepSocialBondsPure({
  fairyList,
  desksById,
  bondsMap,
  bondMilestonesMap,
  bondedPairsSet,
  simDtSec,
  worldDays,
  isIndoorFn,
  distanceScaleToCm = 100,
  cfg = CONFIG,
}) {
  const newBondEvents = [];
  if (!Array.isArray(fairyList) || fairyList.length < 2) return newBondEvents;

  const secPerGameHour = cfg.gameDayRealSeconds / 24;
  const deltaHours = secPerGameHour > 0 ? simDtSec / secPerGameHour : 0;
  if (deltaHours <= 0) return newBondEvents;

  const interval = cfg.bondMilestoneIntervalHours || 25;
  const dayN = formatLogDayLabel(worldDays);

  for (let i = 0; i < fairyList.length; i++) {
    for (let j = i + 1; j < fairyList.length; j++) {
      const a = fairyList[i];
      const b = fairyList[j];
      if (!areFairiesInSocialRangePure(a, b, isIndoorFn, distanceScaleToCm, cfg)) continue;

      const key = getBondKey(a.id, b.id);
      const prevHours = bondsMap[key] || 0;
      const nextHours = prevHours + deltaHours;
      bondsMap[key] = nextHours;

      const prevMilestone = bondMilestonesMap[key] || 0;
      const targetMilestone = Math.floor(nextHours / interval) * interval;
      if (targetMilestone > prevMilestone) {
        const deskA = desksById.get(a.homeDeskId);
        const deskB = desksById.get(b.homeDeskId);
        for (let m = prevMilestone + interval; m <= targetMilestone; m += interval) {
          if (deskA) appendDeskLogPure(deskA, worldDays, 'BOND_MILESTONE', `第 ${dayN} 日，與 #${b.id} 共處滿 ${m} 小時`, cfg);
          if (deskB) appendDeskLogPure(deskB, worldDays, 'BOND_MILESTONE', `第 ${dayN} 日，與 #${a.id} 共處滿 ${m} 小時`, cfg);
        }
        bondMilestonesMap[key] = targetMilestone;
      }

      // 首次跨過 100 小時門檻結成伴侶時觸發 bond 事件（整個羈絆只發一次，除非桌機損毀失憶重來）
      if (nextHours >= cfg.reproductionHoursRequired && !bondedPairsSet.has(key)) {
        bondedPairsSet.add(key);
        newBondEvents.push({
          fairyAId: Math.min(a.id, b.id),
          fairyBId: Math.max(a.id, b.id),
          key,
          hours: nextHours,
        });
      }
    }
  }
  return newBondEvents;
}

// ==================== HSL 圓周混色遺傳與繁殖條件純函式 ====================
export function computeCircularMeanHue(hueA, hueB) {
  const radA = (Number(hueA) * Math.PI) / 180;
  const radB = (Number(hueB) * Math.PI) / 180;
  const avgSin = (Math.sin(radA) + Math.sin(radB)) * 0.5;
  const avgCos = (Math.cos(radA) + Math.cos(radB)) * 0.5;
  if (Math.hypot(avgSin, avgCos) < 1e-7) {
    const mid = ((((Number(hueA) + Number(hueB)) * 0.5) % 360) + 360) % 360;
    return Math.round(mid) % 360;
  }
  const deg = Math.atan2(avgSin, avgCos) * (180 / Math.PI);
  return Math.round(((deg % 360) + 360) % 360) % 360;
}

export function circularHueDistanceDeg(hueA, hueB) {
  const a = (((Number(hueA) % 360) + 360) % 360);
  const b = (((Number(hueB) % 360) + 360) % 360);
  const diff = Math.abs(a - b);
  return Math.min(diff, 360 - diff);
}

export function computeOffspringGeneticsPure(parentA, parentB, rng, forceMutation = false, cfg = CONFIG) {
  const hueA = parentA.isUsingOriginalColor ? cfg.originalColorHue : parentA.currentHue;
  const hueB = parentB.isUsingOriginalColor ? cfg.originalColorHue : parentB.currentHue;

  let isMutant = false;
  let finalHue = computeCircularMeanHue(hueA, hueB);

  if (forceMutation) {
    isMutant = true;
    finalHue = Math.round(((rng.range(0, 360) % 360) + 360) % 360) % 360;
  } else if (rng.next() < cfg.mutationChance) {
    isMutant = true;
    finalHue = Math.round(((rng.range(0, 360) % 360) + 360) % 360) % 360;
  }

  return {
    hue: finalHue,
    meanHue: computeCircularMeanHue(hueA, hueB),
    isMutant,
    parentIds: [Math.min(parentA.id, parentB.id), Math.max(parentA.id, parentB.id)],
  };
}

export function checkPairReproductionConditionsPure(fairyA, fairyB, desksById, bondsMap, cfg = CONFIG) {
  if (!fairyA || !fairyB || fairyA === fairyB) return false;
  const key = getBondKey(fairyA.id, fairyB.id);
  if ((bondsMap[key] || 0) < cfg.reproductionHoursRequired) return false;
  if (fairyA.isDead || fairyB.isDead) return false;
  if (fairyA.isAmnesic || fairyB.isAmnesic) return false;
  if (fairyA.usbState !== USB_STATES.RESTING || fairyB.usbState !== USB_STATES.RESTING) return false;

  const deskA = desksById.get(fairyA.homeDeskId);
  const deskB = desksById.get(fairyB.homeDeskId);
  if (!deskA || !deskB || deskA.id === deskB.id) return false;
  if (deskA.ownerId !== fairyA.id || deskB.ownerId !== fairyB.id) return false;
  if (deskA.deskState !== 'OK' || deskB.deskState !== 'OK') return false;

  if (fairyA.health < cfg.minHealthToReproduce || fairyB.health < cfg.minHealthToReproduce) {
    return false;
  }
  return true;
}

// ==================== 桌機故障／損毀／復原與遺物紀錄純函式 ====================
export function syncFairyAmnesiaPure(desk, fairyList, worldDays, cfg = CONFIG, fairiesById = null) {
  if (!desk || desk.ownerId === null) return;
  const owner = fairiesById
    ? fairiesById.get(desk.ownerId)
    : (Array.isArray(fairyList) ? fairyList.find((f) => f.id === desk.ownerId) : null);
  if (!owner || owner.isDead) return;

  const shouldBeAmnesic = desk.deskState === 'FAULTY' || desk.deskState === 'DESTROYED';
  const dayN = formatLogDayLabel(worldDays);

  if (shouldBeAmnesic && !owner.isAmnesic) {
    owner.isAmnesic = true;
    if (desk.deskState !== 'DESTROYED') {
      appendDeskLogPure(desk, worldDays, 'AMNESIA_START', `第 ${dayN} 日，#${owner.id} 失憶開始`, cfg);
    }
  } else if (!shouldBeAmnesic && owner.isAmnesic) {
    owner.isAmnesic = false;
    appendDeskLogPure(desk, worldDays, 'AMNESIA_END', `第 ${dayN} 日，#${owner.id} 失憶結束`, cfg);
  }
}

export function transitionDeskToFaultyPure(desk, fairyList, worldDays, cfg = CONFIG) {
  if (!desk || desk.deskState === 'FAULTY') return false;
  desk.deskState = 'FAULTY';
  desk.stateDaysElapsed = 0;
  appendDeskLogPure(desk, worldDays, 'FAULT', `第 ${formatLogDayLabel(worldDays)} 日，桌機發生故障`, cfg);
  syncFairyAmnesiaPure(desk, fairyList, worldDays, cfg);
  return true;
}

export function transitionDeskToDestroyedPure(
  desk,
  fairyList,
  bondsMap,
  bondMilestonesMap,
  bondedPairsSet,
  worldDays,
  cfg = CONFIG
) {
  if (!desk || desk.deskState === 'DESTROYED') return false;
  desk.deskState = 'DESTROYED';
  desk.stateDaysElapsed = 0;
  desk.memoryLog = [];
  desk.pendingDecision = false;
  desk.decisionTimerSec = 0;
  if (desk.ownerId !== null) {
    clearBondsForOwnerPure(desk.ownerId, bondsMap, bondMilestonesMap, bondedPairsSet);
  }
  syncFairyAmnesiaPure(desk, fairyList, worldDays, cfg);
  return true;
}

export function transitionDeskToOkPure(desk, fairyList, worldDays, fromReplacement = false, cfg = CONFIG) {
  if (!desk || desk.deskState === 'OK') return null;
  const wasState = desk.deskState;
  const isDiskReplaced = fromReplacement || wasState === 'DESTROYED';

  desk.deskState = 'OK';
  desk.stateDaysElapsed = 0;
  const dayN = formatLogDayLabel(worldDays);

  if (isDiskReplaced) {
    desk.memoryLog = [];
    desk.pendingDecision = false;
    desk.decisionTimerSec = 0;
    desk.replaceFlashTimer = cfg.deskReplaceFlashSeconds;
    appendDeskLogPure(desk, worldDays, 'DISK_REPLACED', `第 ${dayN} 日，硬碟已更換`, cfg);
  } else {
    appendDeskLogPure(desk, worldDays, 'REPAIRED', `第 ${dayN} 日，桌機修復恢復正常`, cfg);
  }
  syncFairyAmnesiaPure(desk, fairyList, worldDays, cfg);
  return { fromState: wasState, isDiskReplaced };
}

export function prepareDeskMemoryForNewOwnerPure(desk, babyFairy, fairyList, worldDays, cfg = CONFIG) {
  if (!desk || !babyFairy) return;
  if (desk.memoryLog.length > 0) {
    for (const entry of desk.memoryLog) {
      entry.isLegacy = true;
    }
    desk.pendingDecision = true;
    desk.decisionTimerSec = 0;
  } else {
    desk.pendingDecision = false;
    desk.decisionTimerSec = 0;
  }

  const dayN = formatLogDayLabel(worldDays);
  const parentsTxt = Array.isArray(babyFairy.parentIds) && babyFairy.parentIds.length >= 2
    ? `父母 #${babyFairy.parentIds[0]}、#${babyFairy.parentIds[1]}`
    : '初代誕生';
  const mutantNote = babyFairy.isMutant ? '（突變）' : '';
  appendDeskLogPure(
    desk,
    worldDays,
    'BIRTH',
    `第 ${dayN} 日，在此誕生，${parentsTxt}，色相 ${babyFairy.currentHue}°${mutantNote}`,
    cfg
  );
  syncFairyAmnesiaPure(desk, fairyList, worldDays, cfg);
}

export function resolveDeskLegacyDecisionPure(desk, action = 'keep') {
  if (!desk) return;
  if (action === 'clear') {
    desk.memoryLog = desk.memoryLog.filter((entry) => !entry.isLegacy);
  }
  desk.pendingDecision = false;
  desk.decisionTimerSec = 0;
}

export function stepDesksPure({
  deskList,
  fairyList,
  fairiesById = null,
  bondsMap,
  bondMilestonesMap,
  bondedPairsSet,
  simDtSec,
  worldDays,
  rng,
  deskFaultProb10x = false,
  cfg = CONFIG,
}) {
  const events = [];
  if (!Array.isArray(deskList) || simDtSec <= 0) return events;

  const deltaDays = simDtSec / cfg.gameDayRealSeconds;
  const currentFloorDay = Math.floor(worldDays);
  const faultMult = deskFaultProb10x ? cfg.debugFaultChanceMultiplier : 1;
  const faultProb = Math.min(1, cfg.deskFaultChancePerDay * faultMult);
  const destroyProb = Math.min(1, cfg.deskDestroyChancePerDay);

  for (const desk of deskList) {
    if (!desk) continue;
    if (desk.lastRollDay === undefined) desk.lastRollDay = 0;

    if (desk.deskState === 'FAULTY') {
      desk.stateDaysElapsed = (desk.stateDaysElapsed || 0) + deltaDays;
      if (desk.stateDaysElapsed >= cfg.deskRepairDays) {
        const res = transitionDeskToOkPure(desk, fairyList, worldDays, false, cfg);
        if (res) {
          events.push({ type: 'deskRestored', deskId: desk.id, ownerId: desk.ownerId, ...res });
        }
      }
    } else if (desk.deskState === 'DESTROYED') {
      desk.stateDaysElapsed = (desk.stateDaysElapsed || 0) + deltaDays;
      if (desk.stateDaysElapsed >= cfg.deskReplaceDays) {
        const res = transitionDeskToOkPure(desk, fairyList, worldDays, true, cfg);
        if (res) {
          events.push({ type: 'deskRestored', deskId: desk.id, ownerId: desk.ownerId, ...res });
        }
      }
    }

    while (desk.lastRollDay < currentFloorDay) {
      desk.lastRollDay += 1;
      if (desk.deskState === 'OK') {
        if (rng.next() < faultProb) {
          if (transitionDeskToFaultyPure(desk, fairyList, worldDays, cfg)) {
            events.push({ type: 'deskFault', deskId: desk.id, ownerId: desk.ownerId });
          }
        }
      } else if (desk.deskState === 'FAULTY') {
        if (rng.next() < destroyProb) {
          const prevOwner = desk.ownerId;
          if (
            transitionDeskToDestroyedPure(
              desk,
              fairyList,
              bondsMap,
              bondMilestonesMap,
              bondedPairsSet,
              worldDays,
              cfg
            )
          ) {
            events.push({ type: 'deskDestroyed', deskId: desk.id, ownerId: prevOwner });
          }
        }
      }
    }

    if (desk.replaceFlashTimer > 0) {
      desk.replaceFlashTimer = Math.max(0, desk.replaceFlashTimer - simDtSec);
    }
    if (desk.pendingDecision) {
      desk.decisionTimerSec = (desk.decisionTimerSec || 0) + simDtSec;
      if (desk.decisionTimerSec >= cfg.recordDecisionSeconds) {
        resolveDeskLegacyDecisionPure(desk, 'keep');
      }
    }

    if (desk.ownerId !== null) {
      syncFairyAmnesiaPure(desk, fairyList, worldDays, cfg, fairiesById);
    }
  }

  return events;
}
