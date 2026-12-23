#!/usr/bin/env node
// ==================== scripts/nav-test.mjs：離線導航驗證與耗電／碰撞／效能基準測試 ====================
// 用法：npm run nav:test

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNavigationJsonData } from './nav-build.mjs';
import {
  NAV_CONSTANTS,
  hydrateNavRuntime,
  findDeskToNearestSunlightPath,
  findSegmentColliderHits3D,
} from '../src/nav/navCore.js';
import {
  CONFIG,
  getEffectiveMoveSpeedMultiplier,
  getChargeDrainMultiplier,
  sdfFlower2D,
} from '../src/sim/rules.js';
import {
  WORLD_DISTANCE_SCALE,
  USB_FRONT_HOVER_OFFSET_M,
} from '../src/sim/config.js';
import { findNearestSunBoundaryPointXZ } from '../src/sim/world.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const NAV_PATH = path.join(ROOT_DIR, 'public', 'nav.json');
const MARKERS_PATH = path.join(ROOT_DIR, 'public', 'world_markers.json');

function round2(n) {
  return Number(Number(n).toFixed(2));
}

function round3(n) {
  return Number(Number(n).toFixed(3));
}

function statsMinMedMax(values) {
  if (values.length === 0) return { min: 0, median: 0, max: 0, mean: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const median = n % 2 === 1 ? sorted[(n - 1) >> 1] : 0.5 * (sorted[(n >> 1) - 1] + sorted[n >> 1]);
  const mean = sorted.reduce((acc, v) => acc + v, 0) / n;
  return {
    min: round2(sorted[0]),
    median: round2(median),
    max: round2(sorted[n - 1]),
    mean: round2(mean),
  };
}

/**
 * 計算目前模擬器「直線版」(src/sim/world.js) 從桌機拔出飛往最近陽光點 (sdfFlower2D = +3.0m) 的距離
 */
function computeStraightLineBaseline(deskMeta) {
  const ux = deskMeta.front[0] - deskMeta.desk[0];
  const uz = deskMeta.front[2] - deskMeta.desk[2];
  const uLen = Math.hypot(ux, uz) || 1.0;
  const fx = ux / uLen;
  const fz = uz / uLen;

  const hoverClearanceM = CONFIG.usbHoverClearanceCm / 100.0;
  const floorY = (deskMeta.floor - 1) * 4.5;
  const usbFrontX = deskMeta.usb[0] + fx * USB_FRONT_HOVER_OFFSET_M;
  const usbFrontZ = deskMeta.usb[2] + fz * USB_FRONT_HOVER_OFFSET_M;

  // UNPLUGGING：垂直拔出 + 正前方 0.5m 垂直下降至樓板
  const unplugClimbM = (deskMeta.usb[1] - floorY) + hoverClearanceM + USB_FRONT_HOVER_OFFSET_M;

  // OUTSIDE：直線水平穿越牆壁飛往離當前位置最近之 sdfFlower2D = 0 外 3.0m 陽光點
  const nb = findNearestSunBoundaryPointXZ(usbFrontX, usbFrontZ);
  const sunX = nb.bx + nb.nx * 3.0;
  const sunZ = nb.bz + nb.nz * 3.0;
  const horizM = Math.hypot(sunX - usbFrontX, sunZ - usbFrontZ);

  return {
    horizontalM: horizM,
    verticalM: unplugClimbM,
    totalM: horizM + unplugClimbM,
  };
}

/**
 * 精確套用 rules.js 參數與 WORLD_DISTANCE_SCALE = 0.22 計算單趟飛行時間與耗電比例
 * - 起始電量 = 滿電 (= health%，因休息充飽上限為 health)
 * - 拔出動畫 CONFIG.unplugDurationSec = 0.8s + 移動段（水平速度 moveSpeed、垂直速度 climbSpeed、垂直移動耗電 ×3 + 室內基礎待機耗電 idleDrainPerSecond × drainMultiplier）
 */
function evaluateSingleTripDrain(horizM, vertM, healthPct, distScale = WORLD_DISTANCE_SCALE) {
  const dummyFairy = { health: healthPct, charge: healthPct, isDead: false };
  const drainMultiplier = getChargeDrainMultiplier(dummyFairy, CONFIG);
  const speedMult = getEffectiveMoveSpeedMultiplier(dummyFairy, CONFIG);

  const horizSpeedMps = ((CONFIG.moveSpeed / 100.0) * speedMult) / distScale;
  const vertSpeedMps = ((CONFIG.climbSpeed / 100.0) * speedMult) / distScale;

  const horizTimeSec = horizM / horizSpeedMps;
  const vertTimeSec = vertM / vertSpeedMps;
  const travelTimeSec = CONFIG.unplugDurationSec + horizTimeSec + vertTimeSec;

  // 移動步長耗電（每公分 walkCostPerUnit = 0.002%，垂直乘 climbCostMultiplier = 3）
  const walkDrainPct =
    horizM * distScale * 100.0 * CONFIG.walkCostPerUnit +
    vertM * distScale * 100.0 * CONFIG.walkCostPerUnit * CONFIG.climbCostMultiplier;

  // 飛行期間室內基礎耗電（每秒 idleDrainPerSecond = 0.05% × drainMultiplier）
  const idleDrainPct = (horizTimeSec + vertTimeSec) * CONFIG.idleDrainPerSecond * drainMultiplier;

  const totalDrainPct = walkDrainPct + idleDrainPct;
  const drainRatioOfFull = (totalDrainPct / healthPct) * 100.0;
  const remainingCharge = Math.max(0, healthPct - totalDrainPct);

  return {
    timeSec: round2(travelTimeSec),
    drainPctPoints: round2(totalDrainPct),
    drainShareOfCapacityPct: round2(drainRatioOfFull),
    remainingCharge: round2(remainingCharge),
  };
}

function verifyPathsForPreset(label, deskIds, navRuntime, desksById, options = {}) {
  const results = [];
  const unreachable = [];
  const wallDeskCollisions = [];
  const anyPropCollisions = [];

  const wallDeskSet = new Set(['wall', 'desk']);
  const allSolidSet = new Set(['wall', 'desk', 'arch', 'railing', 'prop']);

  for (const id of deskIds) {
    const res = findDeskToNearestSunlightPath(navRuntime, id, options);
    results.push(res);
    if (!res.ok) {
      unreachable.push({ deskId: id, reason: res.reason });
      continue;
    }

    // 連續 3D 線段碰撞檢查（跳過第 0 段 P0->P1 僅在自家 USB 插座凹槽往上拔出 14cm 的區間，僅略過自家 collider_desk_id）
    const pts = res.points3D;
    for (let s = 0; s < pts.length - 1; s++) {
      const p0 = pts[s];
      const p1 = pts[s + 1];
      const ignoreOwnSocket = s === 0 ? new Set([`collider_desk_${id}`]) : null;

      // 檢查是否穿過任何牆或桌機（含 0m 實體穿模與 0.12m 擦撞檢查）
      const wdHits = findSegmentColliderHits3D(p0, p1, navRuntime.colliders, {
        marginXZ: 0.02,
        marginY: 0.01,
        categories: wallDeskSet,
        ignoreNames: ignoreOwnSocket,
      });
      if (wdHits.length > 0) {
        wallDeskCollisions.push({
          deskId: id,
          segmentIndex: s,
          from: p0,
          to: p1,
          colliders: wdHits.map((h) => h.name),
        });
      }

      const propHits = findSegmentColliderHits3D(p0, p1, navRuntime.colliders, {
        marginXZ: 0.02,
        marginY: 0.01,
        categories: allSolidSet,
        ignoreNames: ignoreOwnSocket,
      });
      if (propHits.length > 0) {
        anyPropCollisions.push({
          deskId: id,
          segmentIndex: s,
          colliders: propHits.map((h) => h.name),
        });
      }
    }
  }

  const okResults = results.filter((r) => r.ok);
  const totalLengths = okResults.map((r) => r.metrics.totalM);
  const horizLengths = okResults.map((r) => r.metrics.horizontalM);
  const vertLengths = okResults.map((r) => r.metrics.verticalM);
  const timesMs = results.map((r) => r.elapsedMs);

  // 直線基準對照
  const straightTotals = deskIds.map((id) => computeStraightLineBaseline(desksById.get(id)).totalM);
  const straightHoriz = deskIds.map((id) => computeStraightLineBaseline(desksById.get(id)).horizontalM);
  const straightVert = deskIds.map((id) => computeStraightLineBaseline(desksById.get(id)).verticalM);

  const totalStats = statsMinMedMax(totalLengths);
  const horizStats = statsMinMedMax(horizLengths);
  const vertStats = statsMinMedMax(vertLengths);
  const straightStats = statsMinMedMax(straightTotals);

  // 取最小、中位、最大總長對應的那台實際桌機，計算 100% / 60% / 39% 三檔健康度單趟時間與耗電
  const sortedByTotal = [...okResults].sort((a, b) => a.metrics.totalM - b.metrics.totalM);
  const repMin = sortedByTotal[0];
  const repMed = sortedByTotal[Math.floor(sortedByTotal.length / 2)];
  const repMax = sortedByTotal[sortedByTotal.length - 1];

  const drainByHealth = {};
  for (const h of [100, 60, 39]) {
    const straightMedBase = computeStraightLineBaseline(desksById.get(repMed.deskId));
    drainByHealth[`health_${h}`] = {
      nav_min: evaluateSingleTripDrain(repMin.metrics.horizontalM, repMin.metrics.verticalM, h),
      nav_median: evaluateSingleTripDrain(repMed.metrics.horizontalM, repMed.metrics.verticalM, h),
      nav_max: evaluateSingleTripDrain(repMax.metrics.horizontalM, repMax.metrics.verticalM, h),
      straight_median_same_desk: evaluateSingleTripDrain(
        straightMedBase.horizontalM,
        straightMedBase.verticalM,
        h
      ),
    };
  }

  const routeTypeCounts = {};
  for (const r of okResults) {
    routeTypeCounts[r.routeType] = (routeTypeCounts[r.routeType] || 0) + 1;
  }

  const avgAstarMs = timesMs.reduce((a, b) => a + b, 0) / Math.max(1, timesMs.length);
  const maxAstarMs = Math.max(...timesMs);

  return {
    preset: label,
    totalDesks: deskIds.length,
    reachableCount: okResults.length,
    unreachableCount: unreachable.length,
    unreachable,
    routeTypeCounts,
    pathLengthM: {
      total: totalStats,
      horizontal: horizStats,
      vertical: vertStats,
      verticalShareMeanPct: round2(
        (vertStats.mean / Math.max(1e-6, horizStats.mean + vertStats.mean)) * 100.0
      ),
      horizontalShareMeanPct: round2(
        (horizStats.mean / Math.max(1e-6, horizStats.mean + vertStats.mean)) * 100.0
      ),
    },
    straightLineBaselineM: {
      total: straightStats,
      horizontal: statsMinMedMax(straightHoriz),
      vertical: statsMinMedMax(straightVert),
      navOverStraightMedianRatio: round2(totalStats.median / Math.max(1e-6, straightStats.median)),
      navOverStraightMaxRatio: round2(totalStats.max / Math.max(1e-6, straightStats.max)),
    },
    representativeDesks: {
      minDesk: {
        deskId: repMin.deskId,
        floor: repMin.floor,
        routeType: repMin.routeType,
        totalM: round2(repMin.metrics.totalM),
        horizontalM: round2(repMin.metrics.horizontalM),
        verticalM: round2(repMin.metrics.verticalM),
      },
      medianDesk: {
        deskId: repMed.deskId,
        floor: repMed.floor,
        routeType: repMed.routeType,
        totalM: round2(repMed.metrics.totalM),
        horizontalM: round2(repMed.metrics.horizontalM),
        verticalM: round2(repMed.metrics.verticalM),
      },
      maxDesk: {
        deskId: repMax.deskId,
        floor: repMax.floor,
        routeType: repMax.routeType,
        totalM: round2(repMax.metrics.totalM),
        horizontalM: round2(repMax.metrics.horizontalM),
        verticalM: round2(repMax.metrics.verticalM),
      },
    },
    batteryAndTimeAtScale022: drainByHealth,
    collisionVerification: {
      wallOrDeskHitPaths: wallDeskCollisions.length,
      wallOrDeskHitsDetail: wallDeskCollisions.slice(0, 10),
      anyColliderHitPaths: anyPropCollisions.length,
      anyColliderHitsDetail: anyPropCollisions.slice(0, 10),
    },
    astarTimingMs: {
      avgMs: round3(avgAstarMs),
      medianMs: round3(statsMinMedMax(timesMs).median),
      maxMs: round3(maxAstarMs),
    },
  };
}

// ==================== 主執行流程 ====================
if (!fs.existsSync(NAV_PATH)) {
  console.log('public/nav.json 尚未建立，先自動執行建置...');
  const built = buildNavigationJsonData();
  fs.writeFileSync(NAV_PATH, JSON.stringify(built), 'utf8');
}

const diskNavText = fs.readFileSync(NAV_PATH, 'utf8');
const navSizeBytes = Buffer.byteLength(diskNavText, 'utf8');
const rebuildText = JSON.stringify(buildNavigationJsonData());
const hashDisk = crypto.createHash('sha256').update(diskNavText).digest('hex');
const hashRebuild = crypto.createHash('sha256').update(rebuildText).digest('hex');
const deterministicOk = hashDisk === hashRebuild;
const sizeUnder2MB = navSizeBytes <= 2 * 1024 * 1024;

const navJson = JSON.parse(diskNavText);
const wm = JSON.parse(fs.readFileSync(MARKERS_PATH, 'utf8'));
const desksById = new Map(wm.desks.map((d) => [d.deskId, d]));
const navRuntime = hydrateNavRuntime(navJson, wm.colliders);

// 預熱 JIT 2 次，避免首筆 V8 編譯偏差污染單次 A* 耗時
findDeskToNearestSunlightPath(navRuntime, 1);
findDeskToNearestSunlightPath(navRuntime, 25);

const mediumIds = Array.from({ length: 48 }, (_, i) => i + 1);
const largeIds = Array.from({ length: 192 }, (_, i) => i + 1);

const mediumReport = verifyPathsForPreset('medium (48 台桌機: desk_1..48)', mediumIds, navRuntime, desksById, {
  allowElevatedCourtyards: true,
});
const largeReport = verifyPathsForPreset('large (192 台桌機: desk_1..192)', largeIds, navRuntime, desksById, {
  allowElevatedCourtyards: true,
});
const largeGroundOnlyReport = verifyPathsForPreset(
  'large_ground_only (192 台桌機強制下至 1F 地面陽光區對照)',
  largeIds,
  navRuntime,
  desksById,
  { allowElevatedCourtyards: false }
);

const summary = {
  navJsonCheck: {
    sizeBytes: navSizeBytes,
    sizeKB: round2(navSizeBytes / 1024),
    sizeMB: round3(navSizeBytes / (1024 * 1024)),
    sizeUnder2MB,
    deterministicIdenticalOutput: deterministicOk,
    sha256: hashDisk,
  },
  medium: mediumReport,
  large: largeReport,
  largeGroundOnlyComparison: {
    reachableCount: largeGroundOnlyReport.reachableCount,
    pathLengthM: largeGroundOnlyReport.pathLengthM,
    batteryAndTimeAtScale022: largeGroundOnlyReport.batteryAndTimeAtScale022,
    wallOrDeskHitPaths: largeGroundOnlyReport.collisionVerification.wallOrDeskHitPaths,
    astarTimingMs: largeGroundOnlyReport.astarTimingMs,
  },
};

console.log(JSON.stringify(summary, null, 2));

const allPassed =
  sizeUnder2MB &&
  deterministicOk &&
  mediumReport.unreachableCount === 0 &&
  largeReport.unreachableCount === 0 &&
  mediumReport.collisionVerification.wallOrDeskHitPaths === 0 &&
  largeReport.collisionVerification.wallOrDeskHitPaths === 0;

if (!allPassed) {
  console.error('FAIL: 導航驗證存在未通過項目！');
  process.exit(1);
}
console.log('\nPASS: nav.json 大小 <= 2MB、確定性輸出一致、medium(48) 與 large(192) 全數可達且零穿牆／穿桌機！');
