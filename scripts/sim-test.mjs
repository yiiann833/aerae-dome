// ==================== scripts/sim-test.mjs：無畫面 Node 純規則引擎 300 日模擬與單元測試 ====================
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSimulation,
  FIXED_SIM_STEP_SEC,
  CONFIG,
  MAX_ROUTE_LENGTH_RATIO,
  PERSONALITY_TRAIT_KEYS,
  createMulberry32,
  computeCircularMeanHue,
  circularHueDistanceDeg,
  computeOffspringGeneticsPure,
  computeOffspringPersonalityPure,
  createFirstGenPersonalityPure,
} from '../src/sim/index.js';
import { createSimNavigationPlanner } from '../src/nav/simNav.js';
import { preprocessColliders, segmentClearOfColliders3D, NAV_CONSTANTS } from '../src/nav/navCore.js';
import { createLocalWorldAuthority } from '../src/worldAuthority.js';
import { migrateSaveRecord, SAVE_SCHEMA_VERSION } from '../src/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const markersPath = path.resolve(__dirname, '../public/world_markers.json');
const navPath = path.resolve(__dirname, '../public/nav.json');
const worldMarkers = JSON.parse(fs.readFileSync(markersPath, 'utf8'));
const navJson = JSON.parse(fs.readFileSync(navPath, 'utf8'));
const desksCatalog = worldMarkers.desks || [];
const rawColliders = worldMarkers.colliders || [];
const ringPropsCatalog = worldMarkers.ring_props || [];
const courtPropsCatalog = worldMarkers.court_props || [];

const TICKS_PER_GAME_DAY = Math.round(CONFIG.gameDayRealSeconds / FIXED_SIM_STEP_SEC); // 600 / 0.1 = 6000 ticks/day
const TEST_SEED = 20261221;

function run300Days(seed) {
  const sim = createSimulation({
    seed,
    desks: desksCatalog,
    navData: navJson,
    colliders: rawColliders,
    ringProps: ringPropsCatalog,
    courtProps: courtPropsCatalog,
    initialFairyCount: 2,
    activeDeskCount: CONFIG.desks.length, // 8 台桌機（照搬 p5 版）
    maxFairies: CONFIG.maxFairies,       // 上限 6 隻（照搬 p5 版）
  });

  const rows = [];
  const captureRow = (dayLabel) => {
    const st = sim.getState();
    rows.push({
      day: dayLabel,
      fairies: st.summary.livingFairyCount,
      births: st.counters.births,
      deaths: st.counters.deaths,
      couples: st.summary.bondedPairCount,
      deskFaults: st.counters.deskFaults,
      deskRestored: st.counters.deskRestoreds,
      avgCharge: Number(st.summary.avgCharge.toFixed(1)),
      avgHealth: Number(st.summary.avgHealth.toFixed(1)),
    });
  };

  captureRow(0);
  for (let d = 10; d <= 300; d += 10) {
    sim.stepFixedTicks(10 * TICKS_PER_GAME_DAY);
    captureRow(d);
  }

  return {
    rows,
    finalSnapshot: sim.serialize(),
    finalState: sim.getState(),
  };
}

function testDeterminismAndRun300Days() {
  const t0 = performance.now();
  const runA = run300Days(TEST_SEED);
  const t1 = performance.now();
  const runB = run300Days(TEST_SEED);
  const t2 = performance.now();

  const jsonA = JSON.stringify(runA.finalSnapshot);
  const jsonB = JSON.stringify(runB.finalSnapshot);
  assert.equal(jsonA, jsonB, '同一個種子連跑兩次最終完整序列化狀態必須 100% 相同');
  assert.deepEqual(runA.rows, runB.rows, '同一個種子連跑兩次每 10 日統計表必須完全相同');

  // 額外驗證中途 serialize() / deserialize() 後接續跑結果仍完全一致（含個性、每日作息偏移與路線變體快取）
  const simMidA = createSimulation({
    seed: TEST_SEED,
    desks: desksCatalog,
    navData: navJson,
    colliders: rawColliders,
    ringProps: ringPropsCatalog,
    courtProps: courtPropsCatalog,
  });
  simMidA.stepFixedTicks(15 * TICKS_PER_GAME_DAY);
  const midSnap = simMidA.serialize();
  simMidA.stepFixedTicks(15 * TICKS_PER_GAME_DAY);

  const simMidB = createSimulation({
    seed: 999,
    desks: desksCatalog,
    navData: navJson,
    colliders: rawColliders,
    ringProps: ringPropsCatalog,
    courtProps: courtPropsCatalog,
  });
  simMidB.deserialize(midSnap);
  simMidB.stepFixedTicks(15 * TICKS_PER_GAME_DAY);
  assert.equal(
    JSON.stringify(simMidA.serialize()),
    JSON.stringify(simMidB.serialize()),
    'serialize() / deserialize() 還原後接續模擬必須與未中斷模擬完全一致'
  );

  // 驗證 LocalWorldAuthority + buildSavePayload / applySavePayload（含日間飛行途中存讀檔、已發現故事檔案與版本欄位）
  const authStraight = createLocalWorldAuthority({
    seed: TEST_SEED,
    preset: 'medium',
    desks: desksCatalog,
    navData: navJson,
    colliders: rawColliders,
    ringProps: ringPropsCatalog,
    courtProps: courtPropsCatalog,
  });
  const midDayTicks = Math.round(12.28 * TICKS_PER_GAME_DAY); // 白天飛行與活動期間存檔
  const tailTicks = Math.round(17.72 * TICKS_PER_GAME_DAY);
  authStraight.stepFixedTicks(midDayTicks);
  authStraight.markStoryFileDiscovered('d17-001');
  authStraight.markStoryFileDiscovered('d1-002');
  const exportedJson = JSON.stringify(
    authStraight.buildSavePayload({
      markedDeskId: 18,
      settings: { quality: 'medium', masterVolume: 0.35 },
    })
  );
  authStraight.stepFixedTicks(tailTicks);

  const authReloaded = createLocalWorldAuthority({
    seed: 12345,
    preset: 'small',
    desks: desksCatalog,
    navData: navJson,
    colliders: rawColliders,
    ringProps: ringPropsCatalog,
    courtProps: courtPropsCatalog,
  });
  const parsedSave = migrateSaveRecord(JSON.parse(exportedJson));
  assert.equal(parsedSave.schemaVersion, SAVE_SCHEMA_VERSION, '存檔必須包含版本欄位 schemaVersion');
  const restoredSave = authReloaded.applySavePayload(parsedSave);
  assert.equal(restoredSave.markedDeskId, 18, '存檔應保留標記桌機');
  assert.equal(authReloaded.isStoryFileDiscovered('d17-001'), true, '讀檔後應還原已發現檔案 d17-001');
  assert.equal(authReloaded.getDiscoveryProgress().discoveredCount, 2, '讀檔後應還原已發現總數');
  authReloaded.stepFixedTicks(tailTicks);

  assert.equal(
    JSON.stringify(authStraight.serialize()),
    JSON.stringify(authReloaded.serialize()),
    '透過 LocalWorldAuthority 存檔與讀檔後，同種子模擬結果必須與未存讀檔時 100% 一致'
  );

  return {
    rows: runA.rows,
    finalState: runA.finalState,
    runAMs: Number((t1 - t0).toFixed(1)),
    runBMs: Number((t2 - t1).toFixed(1)),
  };
}

function testDestroyedDeskRecoveryIn5Days() {
  const sim = createSimulation({ seed: 101, desks: desksCatalog });
  const events = [];
  sim.onEvent((e) => events.push(e));

  assert.equal(sim.triggerDeskDestroyed(1), true, '應成功觸發桌機 #1 損毀');
  let st = sim.getState();
  let desk1 = st.desks.find((d) => d.id === 1);
  let fairy1 = sim.getFairyDetail(1);
  assert.equal(desk1.deskState, 'DESTROYED', '桌機 #1 狀態應為 DESTROYED');
  assert.equal(fairy1.isAmnesic, true, '桌機損毀時精靈 #1 應進入失憶');
  assert.equal(fairy1.memoryLog.length, 0, '桌機損毀時硬碟燒毀 memoryLog 應清空');

  // 前進 4.9 個遊戲日：尚未滿 5 日，仍應為 DESTROYED
  sim.stepFixedTicks(Math.round(4.9 * TICKS_PER_GAME_DAY));
  st = sim.getState();
  desk1 = st.desks.find((d) => d.id === 1);
  fairy1 = sim.getFairyDetail(1);
  assert.equal(desk1.deskState, 'DESTROYED', '第 4.9 日時損毀桌機尚未復原');
  assert.equal(fairy1.isAmnesic, true, '第 4.9 日時精靈仍處於失憶');

  // 再前進 0.2 個遊戲日（共 5.1 日 >= deskReplaceDays = 5）：必須自動換硬碟復原回 OK
  sim.stepFixedTicks(Math.round(0.2 * TICKS_PER_GAME_DAY));
  st = sim.getState();
  desk1 = st.desks.find((d) => d.id === 1);
  fairy1 = sim.getFairyDetail(1);
  assert.equal(desk1.deskState, 'OK', '滿 5 個遊戲日後損毀桌機必須自動復原為 OK');
  assert.equal(fairy1.isAmnesic, false, '桌機復原後精靈失憶必須解除');
  assert.ok(
    events.some((e) => e.type === 'deskRestored' && e.deskId === 1 && e.isDiskReplaced === true),
    '復原時必須發出 deskRestored 事件且標記 isDiskReplaced=true'
  );
  assert.ok(
    fairy1.memoryLog.some((entry) => entry.type === 'DISK_REPLACED'),
    '更換硬碟復原後應寫入 DISK_REPLACED 紀錄'
  );

  // 同時測試除錯按鈕 triggerDeskRestored 立即恢復
  sim.triggerDeskDestroyed(2);
  assert.equal(sim.getState().desks.find((d) => d.id === 2).deskState, 'DESTROYED');
  assert.equal(sim.triggerDeskRestored(2), true, '除錯恢復按鈕應可立即將損毀桌機恢復為 OK');
  assert.equal(sim.getState().desks.find((d) => d.id === 2).deskState, 'OK');
}

function testAmnesicAndNewbornMemoryLogAccess() {
  const sim = createSimulation({ seed: 202, desks: desksCatalog });

  // 1. 桌機故障 (FAULTY) 導致精靈失憶時，仍可讀取桌機內的 memoryLog
  const beforeLogs = sim.getFairyMemoryLog(1);
  assert.ok(beforeLogs.length >= 1, '初始精靈 #1 桌機應有誕生紀錄');

  assert.equal(sim.triggerDeskFault(1), true, '觸發桌機 #1 故障');
  const f1Fault = sim.getFairyDetail(1);
  assert.equal(f1Fault.deskState, 'FAULTY', '桌機 #1 應為 FAULTY');
  assert.equal(f1Fault.isAmnesic, true, '故障期間精靈 #1 應為失憶狀態');
  const amnesicLogs = sim.getFairyMemoryLog(1);
  assert.ok(amnesicLogs.length >= 2, '失憶精靈仍可讀取 FAULTY 桌機保留的 memoryLog（含 BIRTH 與 FAULT）');
  assert.ok(amnesicLogs.some((e) => e.type === 'BIRTH'), '失憶精靈可讀到原本的 BIRTH 紀錄');

  // 恢復桌機 #1 為正常
  sim.triggerDeskRestored(1);

  // 2. 新精靈不繼承記憶 (bonds)，但若入住曾有前任的空桌機，可讀取前任留下的 isLegacy memoryLog
  const simLegacy = createSimulation({
    seed: 203,
    desks: desksCatalog,
    initialFairyCount: 3,
    activeDeskCount: 3, // 僅 3 台桌機，讓 #3 死亡釋出桌機後由 #1×#2 的子代入住桌機 #3
    maxFairies: 3,
  });

  // 讓 #3 死亡並經過 corpseLingerSeconds (20s = 200 ticks) 釋出桌機 #3
  assert.equal(simLegacy.forceKillFairy(3), true);
  simLegacy.stepFixedTicks(Math.round((CONFIG.corpseLingerSeconds + 2) / FIXED_SIM_STEP_SEC));
  const stAfterRelease = simLegacy.getState();
  const desk3 = stAfterRelease.desks.find((d) => d.id === 3);
  assert.equal(desk3.ownerId, null, '屍體淡出後桌機 #3 應釋出為空桌機');
  assert.ok(desk3.memoryLog.length >= 2, '釋出後的桌機 #3 仍保留前任 #3 的誕生與死亡紀錄');

  // 強制 #1 與 #2 生育，新生兒 #4 會分配至唯一的空桌機 #3
  const baby = simLegacy.forceReproduction(1);
  assert.ok(baby && baby.homeDeskId === 3, '新生精靈應誕生於釋出的空桌機 #3');
  const babyDetail = simLegacy.getFairyDetail(baby.id);
  assert.equal(babyDetail.partners.length, 0, '新精靈不繼承父母或前任的任何共處關係記憶');
  assert.ok(
    babyDetail.memoryLog.some((e) => e.isLegacy === true && e.type === 'DEATH' && e.cause && e.rawCause),
    '新精靈能讀取桌機 memoryLog 中前任留下的 isLegacy 紀錄（含 cause 與 rawCause）'
  );
  assert.ok(
    babyDetail.memoryLog.some((e) => e.isLegacy === false && e.type === 'BIRTH'),
    '新精靈同時擁有自己的 BIRTH 紀錄'
  );
}

function testDeathCauseClassificationPure() {
  // 驗證死因分類規則：
  // 1) age >= 0.9 * 500 (450d) 且電量耗盡 (health=3%, charge=0) -> cause='old_age', rawCause='電量耗盡'
  // 2) age < 450d (例如 410d) 且電量耗盡 (health=18%, charge=0) -> cause='charge_exhausted', rawCause='電量耗盡'
  // 3) health <= 0 -> cause='old_age', rawCause='電池老化'
  const sim = createSimulation({ seed: 303, desks: desksCatalog, initialFairyCount: 3, activeDeskCount: 4, maxFairies: 4 });
  const deathEvents = [];
  sim.onEvent((e) => {
    if (e.type === 'death') deathEvents.push(e);
  });

  const st = sim.getState();
  // #1: 486d 高齡精靈耗盡電量 -> cause='old_age', rawCause='電量耗盡'
  st.fairies[0].gameDays = 486.0;
  st.fairies[0].health = 2.8;
  st.fairies[0].charge = 0.001;
  st.fairies[0].isResting = false;

  // #2: 410d 未達 450d 但 health<20% 且電量歸零 -> cause='charge_exhausted', rawCause='電量耗盡'
  st.fairies[1].gameDays = 410.0;
  st.fairies[1].health = 18.0;
  st.fairies[1].charge = 0.001;
  st.fairies[1].isResting = false;

  // #3: health 直接老化歸零 -> cause='old_age', rawCause='電池老化'
  st.fairies[2].gameDays = 499.9999;
  st.fairies[2].health = 0.00001;
  st.fairies[2].charge = 0.00001;
  st.fairies[2].isResting = true;

  // 推進到夜晚讓 #1, #2 在室內耗盡電量，#3 老化至 health=0
  sim.stepFixedTicks(Math.round(0.7 * TICKS_PER_GAME_DAY));

  const ev1 = deathEvents.find((e) => e.fairyId === 1);
  const ev2 = deathEvents.find((e) => e.fairyId === 2);
  const ev3 = deathEvents.find((e) => e.fairyId === 3);

  assert.ok(ev1, '精靈 #1 應觸發死亡事件');
  assert.equal(ev1.cause, 'old_age', '486d (>=450d) 死亡應分類為 old_age');
  assert.equal(ev1.rawCause, '電量耗盡', '486d 死亡應保留 rawCause=電量耗盡');

  assert.ok(ev2, '精靈 #2 應觸發死亡事件');
  assert.equal(ev2.cause, 'charge_exhausted', '410d (<450d) 電量歸零應分類為 charge_exhausted');
  assert.equal(ev2.rawCause, '電量耗盡', '410d 死亡應保留 rawCause=電量耗盡');

  assert.ok(ev3, '精靈 #3 應觸發死亡事件');
  assert.equal(ev3.cause, 'old_age', 'health<=0 死亡應分類為 old_age');
  assert.equal(ev3.rawCause, '電池老化', 'health<=0 死亡應保留 rawCause=電池老化');

  const log1 = sim.getFairyMemoryLog(1).find((m) => m.type === 'DEATH');
  const log2 = sim.getFairyMemoryLog(2).find((m) => m.type === 'DEATH');
  const log3 = sim.getFairyMemoryLog(3).find((m) => m.type === 'DEATH');
  assert.equal(log1?.cause, 'old_age');
  assert.equal(log1?.rawCause, '電量耗盡');
  assert.equal(log2?.cause, 'charge_exhausted');
  assert.equal(log2?.rawCause, '電量耗盡');
  assert.equal(log3?.cause, 'old_age');
  assert.equal(log3?.rawCause, '電池老化');
}

function testOffspringCircularMeanAndMutation() {
  // 跨 0°/360° 邊界測試：350° 與 20° 的圓周平均應為 5°（而非算術平均 185°）
  const parentA = { id: 1, isUsingOriginalColor: false, currentHue: 350 };
  const parentB = { id: 2, isUsingOriginalColor: false, currentHue: 20 };
  const expectedMean = computeCircularMeanHue(350, 20);
  assert.equal(expectedMean, 5, '350° 與 20° 的圓周平均應為 5°');

  const rng = createMulberry32(2026);
  const N = 400;
  let mutantCount = 0;
  let nonMutantMaxErr = 0;

  for (let i = 0; i < N; i++) {
    const g = computeOffspringGeneticsPure(parentA, parentB, rng, false, CONFIG);
    const err = circularHueDistanceDeg(g.hue, expectedMean);
    if (g.isMutant) {
      mutantCount += 1;
      assert.ok(g.hue >= 0 && g.hue < 360, '突變色相必須落在 [0, 360) 合法範圍');
    } else {
      if (err > nonMutantMaxErr) nonMutantMaxErr = err;
      assert.ok(err <= 1, `非突變子代色相 (${g.hue}°) 必須等於父母圓周平均 (${expectedMean}°)`);
    }
  }

  const mutantRatio = mutantCount / N;
  assert.ok(
    mutantRatio >= 0.015 && mutantRatio <= 0.10,
    `突變比例 (${(mutantRatio * 100).toFixed(1)}%) 應接近 CONFIG.mutationChance (5%)`
  );

  return {
    expectedMeanHue: expectedMean,
    sampleCount: N,
    mutantCount,
    mutantRatioPct: Number((mutantRatio * 100).toFixed(2)),
    nonMutantMaxErrDeg: nonMutantMaxErr,
  };
}

function testPersonalityInheritanceAndRouteVariants() {
  const rng = createMulberry32(778899);
  const pool = [
    { key: 'sun_ct:ct1_b1_0', category: 'sun_slot', lobe: 1, floor: 2 },
    { key: 'ring_rest:1', category: 'ring_rest', sector: 1 },
    { key: 'ring_bench:1', category: 'ring_bench', sector: 1 },
    { key: 'ring_sculpture:1', category: 'ring_sculpture', sector: 1 },
    { key: 'court_garden:1', category: 'court_garden', notch: 1 },
    { key: 'bridge:1_a', category: 'glass_bridge', lobe: 1, floor: 2 },
    { key: 'window:1_1_0', category: 'window', lobe: 1, floor: 1 },
  ];
  const pA = createFirstGenPersonalityPure(rng, { lobe: 1, floor: 1, candidatePool: pool });
  const pB = createFirstGenPersonalityPure(rng, { lobe: 1, floor: 1, candidatePool: pool });
  assert.ok(pA.favoritePlaces.length >= 1 && pA.favoritePlaces.length <= 3, '初代偏愛地點數應為 1–3 個');

  for (let i = 0; i < 200; i++) {
    const child = computeOffspringPersonalityPure({ personality: pA }, { personality: pB }, rng, {
      lobe: 1,
      floor: 1,
      candidatePool: pool,
    });
    assert.equal(child.generation, 2, '第二代 generation 應為 2');
    assert.ok(child.favoritePlaces.length >= 1 && child.favoritePlaces.length <= 3, '子代偏愛地點數應為 1–3 個');
    for (const k of PERSONALITY_TRAIT_KEYS) {
      const mean = 0.5 * (pA[k] + pB[k]);
      assert.ok(child[k] >= 0 && child[k] <= 1, `特質 ${k} 必須位於 [0,1]`);
      assert.ok(
        Math.abs(child[k] - mean) <= 0.1005,
        `子代特質 ${k}=${child[k]} 應在雙親平均 ${mean.toFixed(3)} ±10% 範圍內`
      );
    }
  }

  // 驗證路線多樣化 V0..V4：所有變體 <= 1.30x 最短路徑且零穿牆／穿桌機
  const planner = createSimNavigationPlanner(navJson, rawColliders, {
    prewarmOnInit: false,
    ringProps: ringPropsCatalog,
    courtProps: courtPropsCatalog,
  });
  const procCols = preprocessColliders(rawColliders);
  const sampleDesks = [1, 16, 25, 33, 52, 97, 140, 185];
  let checkedVariants = 0;
  let maxRatioSeen = 1.0;

  for (const dId of sampleDesks) {
    const dRec = desksCatalog.find((d) => (d.deskId ?? d.id) === dId);
    const fl = dRec?.floor || 1;
    const lb = dRec?.lobe || 1;
    const targets = [
      fl === 1 ? `sun_g:lobe${lb}_0` : `sun_ct:ct${lb}_b1_0`,
      `social:${lb}_${fl}_0`,
      `window:${lb}_${fl}_0`,
      `ring_rest:1`,
    ];
    const ignoreSet = new Set([`collider_desk_${dId}`]);

    for (const tKey of targets) {
      if (!planner.getAnchor(tKey)) continue;
      const baseR = planner.planAnchorToAnchor(`desk:${dId}`, tKey, dId, true, 0);
      assert.ok(baseR && baseR.points3D.length >= 2, `基準路徑 desk:${dId}->${tKey} 應存在`);
      for (let v = 0; v < 5; v++) {
        const vr = planner.planAnchorToAnchor(`desk:${dId}`, tKey, dId, true, v);
        assert.ok(vr && vr.points3D.length >= 2, `變體 V${v} 應存在`);
        const ratio = vr.pathLengthM / Math.max(1e-6, baseR.pathLengthM);
        if (ratio > maxRatioSeen) maxRatioSeen = ratio;
        assert.ok(
          ratio <= MAX_ROUTE_LENGTH_RATIO + 1e-4,
          `變體 V${v} 長度比 ${ratio.toFixed(3)} 不得超過 ${MAX_ROUTE_LENGTH_RATIO}`
        );
        for (let s = 0; s < vr.points3D.length - 1; s++) {
          const okSeg = segmentClearOfColliders3D(
            vr.points3D[s],
            vr.points3D[s + 1],
            procCols,
            NAV_CONSTANTS.FAIRY_RADIUS_M,
            0.03,
            ignoreSet
          );
          assert.equal(okSeg, true, `desk:${dId}->${tKey} V${v} 第 ${s} 段不得穿牆或穿桌機`);
        }
        checkedVariants += 1;
      }
    }
  }

  return { checkedVariants, maxRatioSeen: Number(maxRatioSeen.toFixed(3)) };
}

function printReport() {
  console.log('================================================================================');
  console.log(' alba aero — 純 JS 規則引擎無畫面測試 (300 遊戲日 + 一致性與單元驗證)');
  console.log('================================================================================');
  console.log(
    `種子 Seed = ${TEST_SEED} ｜ 固定步長 = ${FIXED_SIM_STEP_SEC}s ｜ 1 遊戲日 = ${CONFIG.gameDayRealSeconds}s (${TICKS_PER_GAME_DAY} ticks)`
  );
  console.log(
    `預設參數 (legacy/rules.js)：初始精靈 = 2, 啟用桌機 = ${CONFIG.desks.length}, 上限 maxFairies = ${CONFIG.maxFairies}, 壽命 = 500 日 (-0.2%/日)\n`
  );

  const det = testDeterminismAndRun300Days();

  console.log('【每 10 遊戲日統計表（0 ~ 300 日）】');
  console.log(
    [
      '遊戲日'.padStart(6),
      '精靈數'.padStart(6),
      '累積出生'.padStart(8),
      '累積死亡'.padStart(8),
      '伴侶數'.padStart(6),
      '桌機故障'.padStart(8),
      '桌機復原'.padStart(8),
      '平均電量(%)'.padStart(11),
      '平均健康(%)'.padStart(11),
    ].join(' │ ')
  );
  console.log('─'.repeat(94));

  for (const r of det.rows) {
    console.log(
      [
        String(r.day).padStart(6),
        String(r.fairies).padStart(6),
        String(r.births).padStart(8),
        String(r.deaths).padStart(8),
        String(r.couples).padStart(6),
        String(r.deskFaults).padStart(8),
        String(r.deskRestored).padStart(8),
        r.avgCharge.toFixed(1).padStart(11),
        r.avgHealth.toFixed(1).padStart(11),
      ].join(' │ ')
    );
  }
  console.log('─'.repeat(94));

  testDestroyedDeskRecoveryIn5Days();
  testAmnesicAndNewbornMemoryLogAccess();
  testDeathCauseClassificationPure();
  const genRes = testOffspringCircularMeanAndMutation();
  const divUnit = testPersonalityInheritanceAndRouteVariants();

  console.log('\n【專項驗證結果】');
  console.log(
    `✅ 1. 同種子雙次 300 日完全一致驗證 : PASS (Run1=${det.runAMs}ms, Run2=${det.runBMs}ms, 含中途 serialize/deserialize 一致性)`
  );
  console.log(
    '✅ 2. 損毀桌機 5 遊戲日復原驗證     : PASS (第 4.9 日仍 DESTROYED，第 5.1 日自動更換硬碟回 OK 並解除失憶；除錯恢復亦通過)'
  );
  console.log(
    '✅ 3. 失憶與新精靈讀 memoryLog 驗證 : PASS (FAULTY 失憶精靈可讀原紀錄；新精靈不繼承 bonds，可讀前任 isLegacy memoryLog)'
  );
  console.log(
    `✅ 4. 子代 HSL 圓周平均與突變驗證   : PASS (350°×20° 圓周平均=${genRes.expectedMeanHue}°，非突變最大誤差=${genRes.nonMutantMaxErrDeg}°，突變率=${genRes.mutantRatioPct}% / 抽樣 ${genRes.sampleCount})`
  );
  console.log(
    '✅ 5. 死因分類 cause 與 rawCause 驗證 : PASS (age>=450d 或 health<=0 為 old_age，未滿 450d 電量歸零為 charge_exhausted，事件與 memoryLog 同步帶雙欄位)'
  );
  console.log(
    `✅ 6. 個性遺傳與路線多樣化碰撞驗證 : PASS (雙親平均±10%與偏愛地點序列化一致；抽驗 ${divUnit.checkedVariants} 條變體路線最大長度比=${divUnit.maxRatioSeen}x<=1.30x 且 0 碰撞)`
  );
  console.log(
    'ℹ️ 備註：legacy/rules.js 壽命為 500 遊戲日（每日 -0.2%，健康度 < 20% 即第 400 日後電量歸零才會致死），故 0~300 日自然死亡數為 0 屬預期行為。'
  );
  console.log('================================================================================');
}

printReport();
