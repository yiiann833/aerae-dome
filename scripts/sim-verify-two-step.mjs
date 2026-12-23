// ==================== scripts/sim-verify-two-step.mjs：兩步方案完整驗證腳本 ====================
// 1. 單趟「拔出 → 陽光區」（100% / 60% / 39% 健康）與 p5 版並列對照
// 2. medium 預設 1500 日 × 3 個種子（死因比例、室內凍結數、各年齡層天黑前回桌率、每 50 日曲線、耗盡死亡詳情）
// 3. large 預設 1500 日 × 1 個種子

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSimulation,
  SIM_SCALE_PRESETS,
  WORLD_DISTANCE_SCALE,
  USB_FRONT_HOVER_OFFSET_M,
  FIXED_SIM_STEP_SEC,
  CONFIG,
  USB_STATES,
  sdfFlower2D,
  getEffectiveMoveSpeedMultiplier,
  getChargeDrainMultiplier,
  lerpNum,
} from '../src/sim/index.js';
import { findNearestSunBoundaryPointXZ } from '../src/sim/world.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_RESULTS_DIR = './test-results';
fs.mkdirSync(TEST_RESULTS_DIR, { recursive: true });
const markersPath = path.resolve(__dirname, '../public/world_markers.json');
const worldMarkers = JSON.parse(fs.readFileSync(markersPath, 'utf8'));
const desksCatalog = (worldMarkers.desks || []).slice().sort((a, b) => a.deskId - b.deskId);

const DT = FIXED_SIM_STEP_SEC; // 0.1s
const TICKS_PER_DAY = Math.round(CONFIG.gameDayRealSeconds / DT); // 6000
const TICKS_TO_DUSK = Math.round(TICKS_PER_DAY * CONFIG.dayFraction); // 3600 (phase = 0.60 天黑瞬間)
const TICKS_NIGHT_MID = Math.round(TICKS_PER_DAY * 0.80) - TICKS_TO_DUSK; // +1200 (phase = 0.80)
const TICKS_REMAINING_DAY = TICKS_PER_DAY - TICKS_TO_DUSK - TICKS_NIGHT_MID; // +1200 (phase = 1.00)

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

// ==================== 1. 單趟「拔出 → 陽光區」精確逐 tick 對照 ====================
function simulateLegacyOneWay({ usbPosCm, frontPosCm, walkDistToSunCm, startHealthPct }) {
  const f = { health: startHealthPct, charge: startHealthPct, isDead: false };
  let elapsedSec = 0;
  const hoverPosCm = { x: usbPosCm.x, y: usbPosCm.y + CONFIG.usbHoverClearanceCm, z: usbPosCm.z };
  const climbTotalDistCm = Math.max(
    1,
    Math.hypot(frontPosCm.x - hoverPosCm.x, frontPosCm.y - hoverPosCm.y, frontPosCm.z - hoverPosCm.z)
  );

  const stepIdle = () => {
    const deltaDays = DT / CONFIG.gameDayRealSeconds;
    f.health = Math.max(0, f.health - deltaDays * CONFIG.baseAgingPerGameDay);
    f.charge = Math.min(f.charge, f.health);
    const dm = getChargeDrainMultiplier(f, CONFIG);
    f.charge = Math.max(0, f.charge - CONFIG.idleDrainPerSecond * dm * DT);
    if (f.charge < 1e-4) f.charge = 0;
    if (f.health <= 0 || (f.health < CONFIG.tierDegradedMin && f.charge <= 0)) f.isDead = true;
  };
  const stepMove = (distCm) => {
    const dm = getChargeDrainMultiplier(f, CONFIG);
    f.charge = Math.max(0, f.charge - distCm * CONFIG.walkCostPerUnit * dm);
    if (f.charge < 1e-4) f.charge = 0;
    if (f.health < CONFIG.tierDegradedMin && f.charge <= 0) f.isDead = true;
  };

  let pullProg = 0;
  while (pullProg < 1 - 1e-6 && f.charge > 0 && !f.isDead) {
    stepIdle();
    elapsedSec += DT;
    if (f.charge <= 0) break;
    pullProg = Math.min(1, pullProg + DT / CONFIG.unplugDurationSec);
  }

  let climbProg = 0;
  let prev = { ...hoverPosCm };
  while (climbProg < 1 - 1e-6 && f.charge > 0 && !f.isDead) {
    stepIdle();
    elapsedSec += DT;
    if (f.charge <= 0) break;
    const sm = getEffectiveMoveSpeedMultiplier(f, CONFIG);
    climbProg = Math.min(1, climbProg + (CONFIG.climbSpeed * sm * DT) / climbTotalDistCm);
    const pxz = Math.pow(climbProg, 0.68);
    const py = Math.pow(climbProg, 1.42);
    const nx = lerpNum(hoverPosCm.x, frontPosCm.x, pxz);
    const ny = lerpNum(hoverPosCm.y, frontPosCm.y, py);
    const nz = lerpNum(hoverPosCm.z, frontPosCm.z, pxz);
    const segCm = Math.hypot(nx - prev.x, ny - prev.y, nz - prev.z);
    prev = { x: nx, y: ny, z: nz };
    stepMove(segCm * CONFIG.climbCostMultiplier);
  }

  let walkedCm = 0;
  while (walkedCm < walkDistToSunCm - 1e-4 && f.charge > 0 && !f.isDead) {
    stepIdle();
    elapsedSec += DT;
    if (f.charge <= 0) break;
    const sm = getEffectiveMoveSpeedMultiplier(f, CONFIG);
    const stepCm = Math.min(walkDistToSunCm - walkedCm, CONFIG.moveSpeed * sm * DT);
    walkedCm += stepCm;
    stepMove(stepCm);
  }

  const spent = startHealthPct - f.charge;
  return {
    timeSec: Number(elapsedSec.toFixed(1)),
    chargeSpentPctPt: Number(spent.toFixed(2)),
    drainRatioOfCapPct: Number(((spent / startHealthPct) * 100).toFixed(1)),
    remainingChargePct: Number(f.charge.toFixed(2)),
  };
}

function simulateNew3DOneWay({ deskRaw, outOffsetM = 3.0, startHealthPct, distScale = WORLD_DISTANCE_SCALE }) {
  const ux = deskRaw.usb[0], uy = deskRaw.usb[1], uz = deskRaw.usb[2];
  const dx0 = deskRaw.desk[0], fy = deskRaw.desk[1], dz0 = deskRaw.desk[2];
  const frx = deskRaw.front[0], frz = deskRaw.front[2];
  let fx = frx - dx0, fz = frz - dz0;
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl;
  fz /= fl;

  const hoverClearM = CONFIG.usbHoverClearanceCm / 100;
  const hoverY = uy + hoverClearM;
  const vertDistM = Math.max(0.05, hoverY - fy);
  const totalClimbM = vertDistM + USB_FRONT_HOVER_OFFSET_M;
  const vFrac = vertDistM / totalClimbM;
  const lipClearAtY = (yRel) => 0.21 * Math.exp(-(((yRel - 0.73) / 0.20) ** 2));
  const topOff = USB_FRONT_HOVER_OFFSET_M + lipClearAtY(vertDistM);

  const evalPath = (s) => {
    const sc = Math.max(0, Math.min(1, s));
    let y, fwdOff;
    if (sc <= vFrac) {
      const u = sc / vFrac;
      y = lerpNum(fy, hoverY, u);
      fwdOff = USB_FRONT_HOVER_OFFSET_M + lipClearAtY(y - fy);
    } else {
      const u = (sc - vFrac) / (1 - vFrac);
      y = hoverY;
      fwdOff = lerpNum(topOff, 0, u);
    }
    return { x: ux + fx * fwdOff, y, z: uz + fz * fwdOff };
  };

  const landPos = { x: ux + fx * USB_FRONT_HOVER_OFFSET_M, y: fy, z: uz + fz * USB_FRONT_HOVER_OFFSET_M };
  const nb = findNearestSunBoundaryPointXZ(landPos.x, landPos.z);
  const targetSunPos = {
    x: nb.bx + nb.nx * outOffsetM,
    z: nb.bz + nb.nz * outOffsetM,
  };
  const totalWalkM = Math.hypot(targetSunPos.x - landPos.x, targetSunPos.z - landPos.z);
  let boundaryWalkM = totalWalkM;
  for (let i = 0; i <= 500; i++) {
    const u = i / 500;
    const px = lerpNum(landPos.x, targetSunPos.x, u);
    const pz = lerpNum(landPos.z, targetSunPos.z, u);
    if (sdfFlower2D(px, pz) > 0) {
      boundaryWalkM = totalWalkM * u;
      break;
    }
  }

  const runToDistM = (goalWalkM) => {
    const f = { health: startHealthPct, charge: startHealthPct, isDead: false };
    let elapsedSec = 0;
    const stepIdle = () => {
      const deltaDays = DT / CONFIG.gameDayRealSeconds;
      f.health = Math.max(0, f.health - deltaDays * CONFIG.baseAgingPerGameDay);
      f.charge = Math.min(f.charge, f.health);
      const dm = getChargeDrainMultiplier(f, CONFIG);
      f.charge = Math.max(0, f.charge - CONFIG.idleDrainPerSecond * dm * DT);
      if (f.charge < 1e-4) f.charge = 0;
      if (f.health <= 0 || (f.health < CONFIG.tierDegradedMin && f.charge <= 0)) f.isDead = true;
    };
    const stepMoveCm = (cm) => {
      const dm = getChargeDrainMultiplier(f, CONFIG);
      f.charge = Math.max(0, f.charge - cm * CONFIG.walkCostPerUnit * dm);
      if (f.charge < 1e-4) f.charge = 0;
      if (f.health < CONFIG.tierDegradedMin && f.charge <= 0) f.isDead = true;
    };

    // 1. PULL (0.8s)
    let pullProg = 0;
    while (pullProg < 1 - 1e-6 && f.charge > 0 && !f.isDead) {
      stepIdle();
      elapsedSec += DT;
      if (f.charge <= 0) break;
      pullProg = Math.min(1, pullProg + DT / CONFIG.unplugDurationSec);
    }

    // 2. DESCEND (usbPos 正前方 0.5m 垂直下降)
    let cProg = 0;
    let prev = evalPath(1.0);
    while (cProg < 1 - 1e-6 && f.charge > 0 && !f.isDead) {
      stepIdle();
      elapsedSec += DT;
      if (f.charge <= 0) break;
      const sm = getEffectiveMoveSpeedMultiplier(f, CONFIG);
      const climbMps = ((CONFIG.climbSpeed / 100) * sm) / distScale;
      cProg = Math.min(1, cProg + (climbMps * DT) / totalClimbM);
      const nxt = evalPath(1.0 - cProg);
      const dM = Math.hypot(nxt.x - prev.x, nxt.y - prev.y, nxt.z - prev.z);
      prev = nxt;
      stepMoveCm(dM * distScale * 100 * CONFIG.climbCostMultiplier);
    }

    // 3. OUTSIDE 水平飛往最近陽光邊界 / 3m 目標點
    let walkedM = 0;
    while (walkedM < goalWalkM - 1e-5 && f.charge > 0 && !f.isDead) {
      stepIdle();
      elapsedSec += DT;
      if (f.charge <= 0) break;
      const sm = getEffectiveMoveSpeedMultiplier(f, CONFIG);
      const walkMps = ((CONFIG.moveSpeed / 100) * sm) / distScale;
      const sM = Math.min(goalWalkM - walkedM, walkMps * DT);
      walkedM += sM;
      stepMoveCm(sM * distScale * 100);
    }

    const spent = startHealthPct - f.charge;
    return {
      walk3dM: Number(goalWalkM.toFixed(2)),
      equivRuleM: Number((goalWalkM * distScale).toFixed(2)),
      timeSec: Number(elapsedSec.toFixed(1)),
      chargeSpentPctPt: Number(spent.toFixed(2)),
      drainRatioOfCapPct: Number(((spent / startHealthPct) * 100).toFixed(1)),
      remainingChargePct: Number(f.charge.toFixed(2)),
    };
  };

  return {
    deskId: deskRaw.deskId,
    boundaryWalkM,
    targetSpotWalkM: totalWalkM,
    enterSun: runToDistM(boundaryWalkM),
    reachSpot3m: runToDistM(totalWalkM),
  };
}

function runOneWayComparisonTable() {
  const medDesks = desksCatalog.slice(0, 48);
  const legacyDesksRaw = [
    { id: 1, x: -140, z: -580 },
    { id: 2, x: 140, z: -580 },
    { id: 3, x: -140, z: -220 },
    { id: 4, x: 140, z: -220 },
    { id: 5, x: -440, z: -620 },
    { id: 6, x: -440, z: -220 },
    { id: 7, x: 440, z: -620 },
    { id: 8, x: 440, z: -220 },
  ];
  const doors = [-450, 0, 450];
  const p5List = legacyDesksRaw
    .map((d) => {
      const usbPosCm = { x: d.x, y: 115, z: d.z + 10 };
      const frontPosCm = { x: d.x, y: 0, z: d.z + 60 };
      const doorX = doors.reduce((b, x) => (Math.abs(x - frontPosCm.x) < Math.abs(b - frontPosCm.x) ? x : b), 0);
      const viaDoorM = Math.hypot(doorX - frontPosCm.x, 1 - frontPosCm.z) / 100;
      const terraceMidM = (Math.hypot(doorX - frontPosCm.x, 0 - frontPosCm.z) + 250) / 100;
      return { id: d.id, usbPosCm, frontPosCm, viaDoorM, terraceMidM };
    })
    .sort((a, b) => a.viaDoorM - b.viaDoorM);

  const p5Min = p5List[0];
  const p5Med = p5List[4];
  const p5Max = p5List[p5List.length - 1];

  const out = {};
  for (const h of [100, 60, 39]) {
    const res3d = medDesks
      .map((d) => simulateNew3DOneWay({ deskRaw: d, outOffsetM: 3.0, startHealthPct: h }))
      .sort((a, b) => a.boundaryWalkM - b.boundaryWalkM);
    const dMin = res3d[0];
    const dMed = res3d[23];
    const dMax = res3d[res3d.length - 1];

    out[h] = {
      threeEnterSun: { min: dMin.enterSun, median: dMed.enterSun, max: dMax.enterSun },
      threeSpot3m: { min: dMin.reachSpot3m, median: dMed.reachSpot3m, max: dMax.reachSpot3m },
      p5EnterSun: {
        min: simulateLegacyOneWay({ usbPosCm: p5Min.usbPosCm, frontPosCm: p5Min.frontPosCm, walkDistToSunCm: p5Min.viaDoorM * 100, startHealthPct: h }),
        median: simulateLegacyOneWay({ usbPosCm: p5Med.usbPosCm, frontPosCm: p5Med.frontPosCm, walkDistToSunCm: p5Med.viaDoorM * 100, startHealthPct: h }),
        max: simulateLegacyOneWay({ usbPosCm: p5Max.usbPosCm, frontPosCm: p5Max.frontPosCm, walkDistToSunCm: p5Max.viaDoorM * 100, startHealthPct: h }),
      },
      p5TerraceMid: {
        min: simulateLegacyOneWay({ usbPosCm: p5Min.usbPosCm, frontPosCm: p5Min.frontPosCm, walkDistToSunCm: p5Min.terraceMidM * 100, startHealthPct: h }),
        median: simulateLegacyOneWay({ usbPosCm: p5Med.usbPosCm, frontPosCm: p5Med.frontPosCm, walkDistToSunCm: p5Med.terraceMidM * 100, startHealthPct: h }),
        max: simulateLegacyOneWay({ usbPosCm: p5Max.usbPosCm, frontPosCm: p5Max.frontPosCm, walkDistToSunCm: p5Max.terraceMidM * 100, startHealthPct: h }),
      },
    };
  }
  return out;
}

// ==================== 2 & 3. 1500 日深度追蹤驗證 ====================
function run1500DaysDetailed(presetKey, seed) {
  const t0 = performance.now();
  const presetCfg = SIM_SCALE_PRESETS[presetKey];
  const depletedDeathDetails = [];

  const sim = createSimulation({
    preset: presetKey,
    seed,
    desks: desksCatalog,
    spreadInitialAges: true,
    worldDistanceScale: WORLD_DISTANCE_SCALE,
  });

  // 監聽死亡事件以記錄每一筆「電量耗盡」死亡發生當下的精確年齡、健康、位置與室內外狀態
  sim.onEvent((evt) => {
    if (evt.type === 'death' && evt.reason === '電量耗盡') {
      const stNow = sim.getState();
      const f = stNow.fairies.find((x) => x.id === evt.fairyId);
      const px = evt.position?.x ?? f?.pos?.x ?? 0;
      const py = evt.position?.y ?? f?.pos?.y ?? 0;
      const pz = evt.position?.z ?? f?.pos?.z ?? 0;
      const sdf = sdfFlower2D(px, pz);
      depletedDeathDetails.push({
        day: evt.day,
        fairyId: evt.fairyId,
        deskId: evt.deskId,
        lobe: f?.lobe ?? null,
        usbState: f?.usbState ?? null,
        ageDays: f ? Number(f.gameDays.toFixed(2)) : null,
        healthPct: f ? Number(f.health.toFixed(2)) : null,
        chargePct: f ? Number(f.charge.toFixed(2)) : 0,
        isIndoor: sdf <= 0,
        sdfM: Number(sdf.toFixed(2)),
        pos: { x: Number(px.toFixed(2)), y: Number(py.toFixed(2)), z: Number(pz.toFixed(2)) },
      });
    }
  });

  const rows50 = [];
  let prevBirths = 0;
  let prevDeaths = 0;

  // 天黑瞬間 (phase = 0.60) 各年齡層回桌統計
  const duskAgeStats = {
    '0_100': { total: 0, backAtDesk: 0, climbingAtDesk: 0, stillHorizontal: 0 },
    '100_300': { total: 0, backAtDesk: 0, climbingAtDesk: 0, stillHorizontal: 0 },
    '300_500': { total: 0, backAtDesk: 0, climbingAtDesk: 0, stillHorizontal: 0 },
  };

  // 室內耗盡凍結追蹤（存活但 charge <= 0 且在室內）
  const frozenIndoorFairyIds = new Set();
  const frozenIndoorSnapshots = [];
  let frozenIndoorDailyInstances = 0;

  // 卡住追蹤（單一狀態持續超過 2 日）
  const lastStateMap = new Map();
  let maxStuckDays = 0;
  let stuckExamples = [];

  let firstReachedCapDay = null;
  let maxConcurrentResting = 0;

  const pushRow50 = (day) => {
    const st = sim.getState();
    const dB = st.counters.births - prevBirths;
    const dD = st.counters.deaths - prevDeaths;
    prevBirths = st.counters.births;
    prevDeaths = st.counters.deaths;
    rows50.push({
      day,
      fairies: st.summary.livingFairyCount,
      births: st.counters.births,
      deltaBirths50d: dB,
      deaths: st.counters.deaths,
      deltaDeaths50d: dD,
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

  pushRow50(0);

  for (let day = 1; day <= 1500; day++) {
    // 1. 推進至天黑瞬間 (tick 3600, phase = 0.600)
    sim.stepFixedTicks(TICKS_TO_DUSK);
    {
      const stDusk = sim.getState();
      for (const f of stDusk.fairies) {
        if (f.isDead) continue;
        const age = f.gameDays;
        const bucket = age < 100 ? '0_100' : age < 300 ? '100_300' : '300_500';
        const rec = duskAgeStats[bucket];
        rec.total += 1;
        if (f.usbState === USB_STATES.RESTING || f.usbState === USB_STATES.PLUGGING_IN) {
          rec.backAtDesk += 1;
        } else if (f.usbState === USB_STATES.GOING_HOME && f.goingHomePhase === 'CLIMB') {
          rec.climbingAtDesk += 1;
        } else {
          rec.stillHorizontal += 1;
        }
      }
    }

    // 2. 推進至深夜休息段 (phase = 0.800)
    sim.stepFixedTicks(TICKS_NIGHT_MID);
    {
      const stNight = sim.getState();
      if (stNight.summary.restingFairyCount > maxConcurrentResting) {
        maxConcurrentResting = stNight.summary.restingFairyCount;
      }
    }

    // 3. 推進至整日結束 (phase = 1.000)
    sim.stepFixedTicks(TICKS_REMAINING_DAY);
    const stEnd = sim.getState();
    if (firstReachedCapDay === null && stEnd.summary.livingFairyCount >= presetCfg.maxFairies) {
      firstReachedCapDay = day;
    }

    const aliveIds = new Set();
    for (const f of stEnd.fairies) {
      if (f.isDead) continue;
      aliveIds.add(f.id);

      // 檢查是否在室內耗盡電量凍結 (charge <= 0)
      if (f.charge <= 0 && sdfFlower2D(f.pos.x, f.pos.z) <= 0) {
        frozenIndoorDailyInstances += 1;
        if (!frozenIndoorFairyIds.has(f.id)) {
          frozenIndoorFairyIds.add(f.id);
          frozenIndoorSnapshots.push({
            firstFrozenDay: day,
            fairyId: f.id,
            deskId: f.homeDeskId,
            usbState: f.usbState,
            ageDays: Number(f.gameDays.toFixed(2)),
            healthPct: Number(f.health.toFixed(2)),
            chargePct: Number(f.charge.toFixed(2)),
            pos: { x: Number(f.pos.x.toFixed(2)), y: Number(f.pos.y.toFixed(2)), z: Number(f.pos.z.toFixed(2)) },
          });
        }
      }

      const prev = lastStateMap.get(f.id);
      if (!prev || prev.state !== f.usbState) {
        lastStateMap.set(f.id, { state: f.usbState, sinceDay: day });
      } else {
        const dur = day - prev.sinceDay;
        if (dur > maxStuckDays) maxStuckDays = dur;
        if (dur === 3 && stuckExamples.length < 20) {
          stuckExamples.push({
            atDay: day,
            fairyId: f.id,
            deskId: f.homeDeskId,
            usbState: f.usbState,
            ageDays: Number(f.gameDays.toFixed(2)),
            healthPct: Number(f.health.toFixed(2)),
            chargePct: Number(f.charge.toFixed(2)),
            pos: { x: Number(f.pos.x.toFixed(2)), y: Number(f.pos.y.toFixed(2)), z: Number(f.pos.z.toFixed(2)) },
          });
        }
      }
    }
    for (const k of Array.from(lastStateMap.keys())) {
      if (!aliveIds.has(k)) lastStateMap.delete(k);
    }

    if (day % 50 === 0) {
      pushRow50(day);
    }
  }

  const finalSt = sim.getState();
  const elapsedSec = Number(((performance.now() - t0) / 1000).toFixed(2));
  const totalDeaths = finalSt.counters.deaths;
  const oldAgePct = totalDeaths > 0 ? Number(((finalSt.counters.deathsOldAge / totalDeaths) * 100).toFixed(1)) : 0;
  const depletedPct = totalDeaths > 0 ? Number(((finalSt.counters.deathsDepleted / totalDeaths) * 100).toFixed(1)) : 0;

  // 統計達滿額後每 50 日換血幅度分佈
  const postCapRows = rows50.filter((r) => firstReachedCapDay !== null && r.day > firstReachedCapDay);
  const maxDeltaDeaths50dPostCap = postCapRows.length > 0 ? Math.max(...postCapRows.map((r) => r.deltaDeaths50d)) : 0;
  const minDeltaDeaths50dPostCap = postCapRows.length > 0 ? Math.min(...postCapRows.map((r) => r.deltaDeaths50d)) : 0;

  const formatDuskBucket = (b) => ({
    totalInstances: b.total,
    backAtDeskCount: b.backAtDesk,
    backAtDeskPct: b.total > 0 ? Number(((b.backAtDesk / b.total) * 100).toFixed(2)) : 100,
    includingClimbCount: b.backAtDesk + b.climbingAtDesk,
    includingClimbPct: b.total > 0 ? Number((((b.backAtDesk + b.climbingAtDesk) / b.total) * 100).toFixed(2)) : 100,
    stillHorizontalCount: b.stillHorizontal,
  });

  // 統計耗盡死亡年齡分佈
  const depAges = depletedDeathDetails.map((x) => x.ageDays).filter((x) => x !== null).sort((a, b) => a - b);
  const depletedAgeSummary = depAges.length > 0
    ? {
        count: depAges.length,
        minAge: depAges[0],
        medianAge: Number(quantileSorted(depAges, 0.5).toFixed(2)),
        maxAge: depAges[depAges.length - 1],
        samples: depletedDeathDetails.slice(0, 15),
      }
    : { count: 0, samples: [] };

  return {
    preset: presetKey,
    seed,
    elapsedSec,
    firstReachedCapDay,
    maxConcurrentResting,
    deathSummary: {
      totalDeaths,
      oldAgeDeaths: finalSt.counters.deathsOldAge,
      oldAgePct,
      depletedDeaths: finalSt.counters.deathsDepleted,
      depletedPct,
    },
    frozenIndoor: {
      uniqueFairiesCount: frozenIndoorFairyIds.size,
      dailyInstances: frozenIndoorDailyInstances,
      samples: frozenIndoorSnapshots.slice(0, 15),
    },
    stuckCheck: {
      maxStuckDays,
      samples: stuckExamples,
    },
    duskReturnByAge: {
      '0_100': formatDuskBucket(duskAgeStats['0_100']),
      '100_300': formatDuskBucket(duskAgeStats['100_300']),
      '300_500': formatDuskBucket(duskAgeStats['300_500']),
    },
    turnoverPostCap50d: {
      minDeathsPer50d: minDeltaDeaths50dPostCap,
      maxDeathsPer50d: maxDeltaDeaths50dPostCap,
      maxTurnoverOfCapPct: Number(((maxDeltaDeaths50dPostCap / presetCfg.maxFairies) * 100).toFixed(1)),
    },
    depletedAgeSummary,
    rows50,
  };
}

function main() {
  console.log('[1/3] 計算單趟「拔出 → 陽光區」三檔健康度對照表...');
  const oneWayComparison = runOneWayComparisonTable();

  const mediumSeeds = [20261221, 100001, 200002];
  const mediumRuns = [];
  for (const s of mediumSeeds) {
    console.log(`[2/3] 執行 medium 1500 日 (seed=${s})...`);
    const r = run1500DaysDetailed('medium', s);
    mediumRuns.push(r);
    console.log(
      `  -> 完成 (${r.elapsedSec}s): 老死=${r.deathSummary.oldAgeDeaths} (${r.deathSummary.oldAgePct}%), 耗盡死=${r.deathSummary.depletedDeaths} (${r.deathSummary.depletedPct}%), 室內凍結數=${r.frozenIndoor.uniqueFairiesCount}, 300-500d天黑前回桌率=${r.duskReturnByAge['300_500'].backAtDeskPct}%`
    );
  }

  console.log('[3/3] 執行 large 1500 日 (seed=20261221)...');
  const largeRun = run1500DaysDetailed('large', 20261221);
  console.log(
    `  -> 完成 (${largeRun.elapsedSec}s): 老死=${largeRun.deathSummary.oldAgeDeaths} (${largeRun.deathSummary.oldAgePct}%), 耗盡死=${largeRun.deathSummary.depletedDeaths} (${largeRun.deathSummary.depletedPct}%), 室內凍結數=${largeRun.frozenIndoor.uniqueFairiesCount}, 300-500d天黑前回桌率=${largeRun.duskReturnByAge['300_500'].backAtDeskPct}%`
  );

  const outPath = './test-results/sim_two_step_verify.json';
  fs.writeFileSync(
    outPath,
    JSON.stringify({ worldDistanceScale: WORLD_DISTANCE_SCALE, oneWayComparison, mediumRuns, largeRun }, null, 2)
  );
  console.log(`✅ 全部驗證完成，結果已寫入 ${outPath}`);
}

main();
