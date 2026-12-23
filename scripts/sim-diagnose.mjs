// ==================== scripts/sim-diagnose.mjs：空間距離、三檔健康度耗電診斷與初始年齡分散 1500 日驗證 ====================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSimulation,
  CONFIG,
  FIXED_SIM_STEP_SEC,
  sdfFlower2D,
  getLobeOutdoorSunSpotXZ,
  getEffectiveMoveSpeedMultiplier,
  getChargeDrainMultiplier,
  lerpNum,
} from '../src/sim/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_RESULTS_DIR = './test-results';
fs.mkdirSync(TEST_RESULTS_DIR, { recursive: true });
const markersPath = path.resolve(__dirname, '../public/world_markers.json');
const worldMarkers = JSON.parse(fs.readFileSync(markersPath, 'utf8'));
const desksCatalog = (worldMarkers.desks || []).slice().sort((a, b) => a.deskId - b.deskId);

const DT = FIXED_SIM_STEP_SEC; // 0.1 s

function quantileSorted(sortedArr, q) {
  if (sortedArr.length === 0) return 0;
  const pos = (sortedArr.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sortedArr[base + 1] !== undefined) {
    return sortedArr[base] + rest * (sortedArr[base + 1] - sortedArr[base]);
  }
  return sortedArr[base];
}

// 尋找從 (x0, z0) 出發到達 sdfFlower2D(x, z) > 0 戶外陽光區邊界的最近點與直線距離（公尺）
function findNearest3DOutdoorPoint(x0, z0) {
  let bestDist = Infinity;
  let bestPt = { x: x0, z: z0 };
  const N_DIRS = 720;

  for (let i = 0; i < N_DIRS; i++) {
    const th = ((Math.PI * 2) / N_DIRS) * i;
    const dx = Math.cos(th);
    const dz = Math.sin(th);

    // 沿射線先以 1m 步進找到第一個 sdf > 0 的區間上限
    let hi = 0;
    let found = false;
    for (let r = 1.0; r <= 120.0; r += 1.0) {
      const px = x0 + dx * r;
      const pz = z0 + dz * r;
      if (Math.hypot(px, pz) <= 125.0 && sdfFlower2D(px, pz) > 0.0) {
        hi = r;
        found = true;
        break;
      }
    }
    if (!found || hi >= bestDist + 1.0) continue;

    let lo = Math.max(0, hi - 1.0);
    for (let it = 0; it < 20; it++) {
      const mid = (lo + hi) * 0.5;
      if (sdfFlower2D(x0 + dx * mid, z0 + dz * mid) > 0.0) hi = mid;
      else lo = mid;
    }
    if (hi < bestDist) {
      bestDist = hi;
      bestPt = { x: x0 + dx * (hi + 0.02), z: z0 + dz * (hi + 0.02) };
    }
  }
  return { distM: bestDist, targetXZ: bestPt };
}

/**
 * 精確依 rules.js 逐 0.1s tick 模擬單趟「自 USB 拔出 (0.8s) -> 下降至桌前地面 (climbCost ×3) -> 直線水平走到陽光區邊界」
 * 距離單位統一換算為公分輸入規則公式：
 * - usbPosCm: { x, y, z } (cm)
 * - frontPosCm: { x, y, z } (cm)
 * - walkDistToSunCm: 自桌前地面走到進入陽光區的距離 (cm)
 * - startHealthPct: 100 | 60 | 39 (初始電量 = 初始健康上限)
 */
function simulateOneWayUnplugToSun({ usbPosCm, frontPosCm, walkDistToSunCm, startHealthPct }) {
  const f = {
    health: startHealthPct,
    charge: startHealthPct,
    isDead: false,
    isResting: false,
  };

  let elapsedSec = 0;
  const hoverPosCm = {
    x: usbPosCm.x,
    y: usbPosCm.y + CONFIG.usbHoverClearanceCm,
    z: usbPosCm.z,
  };
  const climbTotalDistCm = Math.max(
    1,
    Math.hypot(
      frontPosCm.x - hoverPosCm.x,
      frontPosCm.y - hoverPosCm.y,
      frontPosCm.z - hoverPosCm.z
    )
  );

  const stepIdleAndAging = () => {
    const deltaDays = DT / CONFIG.gameDayRealSeconds;
    f.health = Math.max(0, f.health - deltaDays * CONFIG.baseAgingPerGameDay);
    f.charge = Math.min(f.charge, f.health);
    const drainMult = getChargeDrainMultiplier(f, CONFIG);
    f.charge = Math.max(0, f.charge - CONFIG.idleDrainPerSecond * drainMult * DT);
    if (f.charge < 1e-4) f.charge = 0;
    if (f.health <= 0 || (f.health < CONFIG.tierDegradedMin && f.charge <= 0)) {
      f.isDead = true;
    }
  };

  const stepMoveCost = (distCm) => {
    const drainMult = getChargeDrainMultiplier(f, CONFIG);
    f.charge = Math.max(0, f.charge - distCm * CONFIG.walkCostPerUnit * drainMult);
    if (f.charge < 1e-4) f.charge = 0;
    if (f.health < CONFIG.tierDegradedMin && f.charge <= 0) {
      f.isDead = true;
    }
  };

  // 階段 1：UNPLUGGING 垂直拔出 (0.8 s)
  let pullProg = 0;
  while (pullProg < 1 - 1e-6 && f.charge > 0 && !f.isDead) {
    stepIdleAndAging();
    elapsedSec += DT;
    if (f.charge <= 0) break;
    pullProg = Math.min(1, pullProg + DT / CONFIG.unplugDurationSec);
  }

  // 階段 2：DESCENDING 自 USB 上方下降至桌前地面 (climbSpeed × speedMult，耗電 × climbCostMultiplier=3)
  let climbProg = 0;
  let prevPos = { ...hoverPosCm };
  while (climbProg < 1 - 1e-6 && f.charge > 0 && !f.isDead) {
    stepIdleAndAging();
    elapsedSec += DT;
    if (f.charge <= 0) break;
    const speedMult = getEffectiveMoveSpeedMultiplier(f, CONFIG);
    const effClimbSpeed = CONFIG.climbSpeed * speedMult;
    climbProg = Math.min(1, climbProg + (effClimbSpeed * DT) / climbTotalDistCm);
    const pxz = Math.pow(climbProg, 0.68);
    const py = Math.pow(climbProg, 1.42);
    const nx = lerpNum(hoverPosCm.x, frontPosCm.x, pxz);
    const ny = lerpNum(hoverPosCm.y, frontPosCm.y, py);
    const nz = lerpNum(hoverPosCm.z, frontPosCm.z, pxz);
    const segCm = Math.hypot(nx - prevPos.x, ny - prevPos.y, nz - prevPos.z);
    prevPos = { x: nx, y: ny, z: nz };
    stepMoveCost(segCm * CONFIG.climbCostMultiplier);
  }

  // 階段 3：地面水平走向陽光區 (moveSpeed × speedMult)
  let walkedCm = 0;
  while (walkedCm < walkDistToSunCm - 1e-4 && f.charge > 0 && !f.isDead) {
    stepIdleAndAging();
    elapsedSec += DT;
    if (f.charge <= 0) break;
    const speedMult = getEffectiveMoveSpeedMultiplier(f, CONFIG);
    const stepCm = Math.min(walkDistToSunCm - walkedCm, CONFIG.moveSpeed * speedMult * DT);
    walkedCm += stepCm;
    stepMoveCost(stepCm);
  }

  const reachedSun = walkedCm >= walkDistToSunCm - 1e-3 && f.charge > 0;
  const chargeSpent = startHealthPct - f.charge;
  const drainRatioOfCapPct = (chargeSpent / startHealthPct) * 100;

  return {
    reachedSun,
    timeSec: Number(elapsedSec.toFixed(1)),
    chargeSpentPctPt: Number(chargeSpent.toFixed(2)),
    drainRatioOfCapPct: Number(drainRatioOfCapPct.toFixed(1)),
    remainingChargePct: Number(f.charge.toFixed(2)),
    walkedMetersBeforeStop: Number((walkedCm / 100).toFixed(2)),
    targetWalkMeters: Number((walkDistToSunCm / 100).toFixed(2)),
  };
}

// ==================== 1 & 2. 測量 3D medium (48 桌) 與 legacy p5 (8 桌) ====================
function runDistanceAndDrainDiagnostics() {
  const mediumDesks = desksCatalog.slice(0, 48);

  const d3dBoundaryList = [];
  const d3dAiSunEntryList = [];
  const d3dAiSunFullList = [];

  for (const d of mediumDesks) {
    const ux = d.usb[0], uy = d.usb[1], uz = d.usb[2];
    const fx = d.front[0], fy = d.front[1], fz = d.front[2];

    // (A) 桌機 USB 到最近陽光區邊界 (sdf > 0) 的水平直線距離
    const nearest = findNearest3DOutdoorPoint(ux, uz);
    const frontToNearestM = findNearest3DOutdoorPoint(fx, fz).distM;
    d3dBoundaryList.push({
      deskId: d.deskId,
      lobe: d.lobe,
      floor: d.floor,
      usbPosCm: { x: ux * 100, y: uy * 100, z: uz * 100 },
      frontPosCm: { x: fx * 100, y: fy * 100, z: fz * 100 },
      usbStraightDistM: nearest.distM,
      frontWalkDistM: frontToNearestM,
      nearestSunXZ: nearest.targetXZ,
    });

    // (B) 目前模擬 AI 路線：從 front 直線飛向 getLobeOutdoorSunSpotXZ(d.lobe)，量測「首次跨入 sdf > 0 開始充電」的距離與「抵達目標點」全距離
    const sunSpot = getLobeOutdoorSunSpotXZ(d.lobe);
    const usbToSpotM = Math.hypot(sunSpot.x - ux, sunSpot.z - uz);
    const frontToSpotM = Math.hypot(sunSpot.x - fx, sunSpot.z - fz);
    let enterSunDistM = frontToSpotM;
    for (let s = 0; s <= 500; s++) {
      const u = s / 500;
      const px = fx + (sunSpot.x - fx) * u;
      const pz = fz + (sunSpot.z - fz) * u;
      if (sdfFlower2D(px, pz) > 0) {
        enterSunDistM = frontToSpotM * u;
        break;
      }
    }
    d3dAiSunEntryList.push({
      deskId: d.deskId,
      lobe: d.lobe,
      floor: d.floor,
      usbPosCm: { x: ux * 100, y: uy * 100, z: uz * 100 },
      frontPosCm: { x: fx * 100, y: fy * 100, z: fz * 100 },
      usbStraightDistM: usbToSpotM,
      enterSunWalkDistM: enterSunDistM,
      fullSpotWalkDistM: frontToSpotM,
    });
    d3dAiSunFullList.push(frontToSpotM);
  }

  d3dBoundaryList.sort((a, b) => a.usbStraightDistM - b.usbStraightDistM);
  d3dAiSunEntryList.sort((a, b) => a.enterSunWalkDistM - b.enterSunWalkDistM);

  const boundaryStatsM = {
    min: Number(d3dBoundaryList[0].usbStraightDistM.toFixed(2)),
    median: Number(quantileSorted(d3dBoundaryList.map((x) => x.usbStraightDistM), 0.5).toFixed(2)),
    max: Number(d3dBoundaryList[d3dBoundaryList.length - 1].usbStraightDistM.toFixed(2)),
    minDesk: d3dBoundaryList[0],
    medDesk: d3dBoundaryList[23],
    maxDesk: d3dBoundaryList[d3dBoundaryList.length - 1],
  };

  const aiRouteStatsM = {
    usbToTargetMin: Number(Math.min(...d3dAiSunEntryList.map((x) => x.usbStraightDistM)).toFixed(2)),
    usbToTargetMed: Number(quantileSorted(d3dAiSunEntryList.map((x) => x.usbStraightDistM).sort((a, b) => a - b), 0.5).toFixed(2)),
    usbToTargetMax: Number(Math.max(...d3dAiSunEntryList.map((x) => x.usbStraightDistM)).toFixed(2)),
    enterSunMin: Number(d3dAiSunEntryList[0].enterSunWalkDistM.toFixed(2)),
    enterSunMed: Number(quantileSorted(d3dAiSunEntryList.map((x) => x.enterSunWalkDistM), 0.5).toFixed(2)),
    enterSunMax: Number(d3dAiSunEntryList[d3dAiSunEntryList.length - 1].enterSunWalkDistM.toFixed(2)),
    minDesk: d3dAiSunEntryList[0],
    medDesk: d3dAiSunEntryList[23],
    maxDesk: d3dAiSunEntryList[d3dAiSunEntryList.length - 1],
  };

  // (C) Legacy p5 版 8 台桌機（1 單位 = 1 cm，南側露台陽光區為 x ∈ [-600, 600], z ∈ (0, 500]）
  const legacyDesksRaw = [
    { id: 1, x: -140, y: 0, z: -580, zone: '大廳' },
    { id: 2, x: 140, y: 0, z: -580, zone: '大廳' },
    { id: 3, x: -140, y: 0, z: -220, zone: '大廳' },
    { id: 4, x: 140, y: 0, z: -220, zone: '大廳' },
    { id: 5, x: -440, y: 0, z: -620, zone: '辦公室 A' },
    { id: 6, x: -440, y: 0, z: -220, zone: '辦公室 A' },
    { id: 7, x: 440, y: 0, z: -620, zone: '辦公室 B' },
    { id: 8, x: 440, y: 0, z: -220, zone: '辦公室 B' },
  ];
  // 南牆三扇通往露台陽光區 (z > 0) 的門洞中心：(-450, 0)、(0, 0)、(+450, 0)
  const legacyDoors = [-450, 0, 450];

  const legacyDesks = legacyDesksRaw.map((d) => {
    const usbPosCm = { x: d.x, y: 115, z: d.z + 10 };
    const frontPosCm = { x: d.x, y: 0, z: d.z + 60 }; // depth*0.5(30) + stopOffset(30) = +60 cm
    // 純幾何直線到 z > 0 邊界 = |usb.z|，經由門洞到陽光區邊界 (z = +1cm) 的實際通行距離：
    const usbStraightToBoundaryM = Math.abs(usbPosCm.z) / 100;
    const frontStraightToBoundaryM = Math.abs(frontPosCm.z) / 100;
    const nearestDoorX = legacyDoors.reduce((best, dx) =>
      Math.abs(dx - frontPosCm.x) < Math.abs(best - frontPosCm.x) ? dx : best
    , 0);
    const frontViaDoorToSunM = Math.hypot(nearestDoorX - frontPosCm.x, 1 - frontPosCm.z) / 100;
    // 露台隨機目標平均深度 z = +250 cm (露台中心 y=0, z=250)
    const frontViaDoorToTerraceMidM =
      (Math.hypot(nearestDoorX - frontPosCm.x, 0 - frontPosCm.z) + 250) / 100;

    return {
      deskId: d.id,
      zone: d.zone,
      usbPosCm,
      frontPosCm,
      usbStraightToBoundaryM,
      frontStraightToBoundaryM,
      frontViaDoorToSunM,
      frontViaDoorToTerraceMidM,
    };
  });

  legacyDesks.sort((a, b) => a.usbStraightToBoundaryM - b.usbStraightToBoundaryM);

  const legacyStatsM = {
    usbStraightMin: Number(legacyDesks[0].usbStraightToBoundaryM.toFixed(2)),
    usbStraightMed: Number(quantileSorted(legacyDesks.map((x) => x.usbStraightToBoundaryM), 0.5).toFixed(2)),
    usbStraightMax: Number(legacyDesks[legacyDesks.length - 1].usbStraightToBoundaryM.toFixed(2)),
    viaDoorMin: Number(Math.min(...legacyDesks.map((x) => x.frontViaDoorToSunM)).toFixed(2)),
    viaDoorMed: Number(quantileSorted(legacyDesks.map((x) => x.frontViaDoorToSunM).sort((a, b) => a - b), 0.5).toFixed(2)),
    viaDoorMax: Number(Math.max(...legacyDesks.map((x) => x.frontViaDoorToSunM)).toFixed(2)),
    terraceMidMin: Number(Math.min(...legacyDesks.map((x) => x.frontViaDoorToTerraceMidM)).toFixed(2)),
    terraceMidMed: Number(quantileSorted(legacyDesks.map((x) => x.frontViaDoorToTerraceMidM).sort((a, b) => a - b), 0.5).toFixed(2)),
    terraceMidMax: Number(Math.max(...legacyDesks.map((x) => x.frontViaDoorToTerraceMidM)).toFixed(2)),
    minDesk: legacyDesks[0],
    medDesk: legacyDesks[4], // 遠排大廳桌 #1 (z=-580)
    maxDesk: legacyDesks[legacyDesks.length - 1], // 遠排辦公室桌 #5/#7 (z=-620)
  };

  // 模擬三個健康等級 (100%, 60%, 39%) 下「拔出 → 走到陽光區」
  const healthLevels = [100, 60, 39];
  const simComparisons = {};

  for (const h of healthLevels) {
    simComparisons[h] = {
      // 1. 3D medium：走到「最近陽光區邊界」(理論最近直線)
      threeNearestBoundary: {
        min: simulateOneWayUnplugToSun({
          usbPosCm: boundaryStatsM.minDesk.usbPosCm,
          frontPosCm: boundaryStatsM.minDesk.frontPosCm,
          walkDistToSunCm: boundaryStatsM.minDesk.frontWalkDistM * 100,
          startHealthPct: h,
        }),
        median: simulateOneWayUnplugToSun({
          usbPosCm: boundaryStatsM.medDesk.usbPosCm,
          frontPosCm: boundaryStatsM.medDesk.frontPosCm,
          walkDistToSunCm: boundaryStatsM.medDesk.frontWalkDistM * 100,
          startHealthPct: h,
        }),
        max: simulateOneWayUnplugToSun({
          usbPosCm: boundaryStatsM.maxDesk.usbPosCm,
          frontPosCm: boundaryStatsM.maxDesk.frontPosCm,
          walkDistToSunCm: boundaryStatsM.maxDesk.frontWalkDistM * 100,
          startHealthPct: h,
        }),
      },
      // 2. 3D medium：目前模擬實際路線（朝凹口陽光點飛行直到跨入 sdf > 0 開始充電）
      threeCurrentAiEnterSun: {
        min: simulateOneWayUnplugToSun({
          usbPosCm: aiRouteStatsM.minDesk.usbPosCm,
          frontPosCm: aiRouteStatsM.minDesk.frontPosCm,
          walkDistToSunCm: aiRouteStatsM.minDesk.enterSunWalkDistM * 100,
          startHealthPct: h,
        }),
        median: simulateOneWayUnplugToSun({
          usbPosCm: aiRouteStatsM.medDesk.usbPosCm,
          frontPosCm: aiRouteStatsM.medDesk.frontPosCm,
          walkDistToSunCm: aiRouteStatsM.medDesk.enterSunWalkDistM * 100,
          startHealthPct: h,
        }),
        max: simulateOneWayUnplugToSun({
          usbPosCm: aiRouteStatsM.maxDesk.usbPosCm,
          frontPosCm: aiRouteStatsM.maxDesk.frontPosCm,
          walkDistToSunCm: aiRouteStatsM.maxDesk.enterSunWalkDistM * 100,
          startHealthPct: h,
        }),
      },
      // 3. Legacy p5 版：走到南牆門洞跨入露台陽光區邊界 (z > 0) 與走到露台中段 (z = +250cm)
      legacyBoundaryViaDoor: {
        min: simulateOneWayUnplugToSun({
          usbPosCm: legacyStatsM.minDesk.usbPosCm,
          frontPosCm: legacyStatsM.minDesk.frontPosCm,
          walkDistToSunCm: legacyStatsM.minDesk.frontViaDoorToSunM * 100,
          startHealthPct: h,
        }),
        median: simulateOneWayUnplugToSun({
          usbPosCm: legacyStatsM.medDesk.usbPosCm,
          frontPosCm: legacyStatsM.medDesk.frontPosCm,
          walkDistToSunCm: legacyStatsM.medDesk.frontViaDoorToSunM * 100,
          startHealthPct: h,
        }),
        max: simulateOneWayUnplugToSun({
          usbPosCm: legacyStatsM.maxDesk.usbPosCm,
          frontPosCm: legacyStatsM.maxDesk.frontPosCm,
          walkDistToSunCm: legacyStatsM.maxDesk.frontViaDoorToSunM * 100,
          startHealthPct: h,
        }),
      },
      legacyTerraceMid: {
        min: simulateOneWayUnplugToSun({
          usbPosCm: legacyStatsM.minDesk.usbPosCm,
          frontPosCm: legacyStatsM.minDesk.frontPosCm,
          walkDistToSunCm: legacyStatsM.minDesk.frontViaDoorToTerraceMidM * 100,
          startHealthPct: h,
        }),
        median: simulateOneWayUnplugToSun({
          usbPosCm: legacyStatsM.medDesk.usbPosCm,
          frontPosCm: legacyStatsM.medDesk.frontPosCm,
          walkDistToSunCm: legacyStatsM.medDesk.frontViaDoorToTerraceMidM * 100,
          startHealthPct: h,
        }),
        max: simulateOneWayUnplugToSun({
          usbPosCm: legacyStatsM.maxDesk.usbPosCm,
          frontPosCm: legacyStatsM.maxDesk.frontPosCm,
          walkDistToSunCm: legacyStatsM.maxDesk.frontViaDoorToTerraceMidM * 100,
          startHealthPct: h,
        }),
      },
    };
  }

  return {
    boundaryStatsM,
    aiRouteStatsM,
    legacyStatsM,
    simComparisons,
  };
}

// ==================== 4. 重跑 medium 1500 日（開啟初始年齡分散 0–250 日） ====================
function runMedium1500WithSpreadAges() {
  const TICKS_PER_DAY = Math.round(CONFIG.gameDayRealSeconds / DT);
  const sim = createSimulation({
    preset: 'medium',
    seed: 20261221,
    desks: desksCatalog,
    spreadInitialAges: true,
  });

  const initFairiesSnapshot = sim.getState().fairies.map((f) => ({
    id: f.id,
    deskId: f.homeDeskId,
    ageDays: Number(f.gameDays.toFixed(1)),
    health: Number(f.health.toFixed(1)),
    charge: Number(f.charge.toFixed(1)),
  }));

  const rows = [];
  let prevBirths = 0;
  let prevDeaths = 0;

  const snapRow = (day) => {
    const st = sim.getState();
    const deltaB = st.counters.births - prevBirths;
    const deltaD = st.counters.deaths - prevDeaths;
    prevBirths = st.counters.births;
    prevDeaths = st.counters.deaths;
    rows.push({
      day,
      fairies: st.summary.livingFairyCount,
      births: st.counters.births,
      deaths: st.counters.deaths,
      deltaBirths50d: deltaB,
      deltaDeaths50d: deltaD,
      oldAgeDeaths: st.counters.deathsOldAge,
      depletedDeaths: st.counters.deathsDepleted,
      couples: st.summary.bondedPairCount,
      deskFaults: st.counters.deskFaults,
      deskDestroyeds: st.counters.deskDestroyeds,
      avgCharge: Number(st.summary.avgCharge.toFixed(1)),
      avgHealth: Number(st.summary.avgHealth.toFixed(1)),
      avgAge: Number(st.summary.avgAgeDays.toFixed(1)),
    });
  };

  snapRow(0);
  const t0 = performance.now();
  for (let d = 50; d <= 1500; d += 50) {
    sim.stepFixedTicks(50 * TICKS_PER_DAY);
    snapRow(d);
  }
  const elapsedSec = Number(((performance.now() - t0) / 1000).toFixed(2));
  const finalCounters = sim.getState().counters;

  return {
    elapsedSec,
    initFairiesSnapshot,
    rows,
    finalCounters,
  };
}

const diag = runDistanceAndDrainDiagnostics();
const medSpread = runMedium1500WithSpreadAges();

const fullOut = { diag, medSpread };
const outPath = './test-results/sim_diagnose_out.json';
fs.writeFileSync(outPath, JSON.stringify(fullOut, null, 2));
console.log(JSON.stringify(fullOut, null, 2));
