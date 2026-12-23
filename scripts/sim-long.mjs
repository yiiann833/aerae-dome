// ==================== scripts/sim-long.mjs：三組規模預設 1500 遊戲日無畫面長時間驗證 ====================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSimulation,
  SIM_SCALE_PRESETS,
  FIXED_SIM_STEP_SEC,
  CONFIG,
} from '../src/sim/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_RESULTS_DIR = './test-results';
fs.mkdirSync(TEST_RESULTS_DIR, { recursive: true });
const markersPath = path.resolve(__dirname, '../public/world_markers.json');
const navPath = path.resolve(__dirname, '../public/nav.json');
const worldMarkers = JSON.parse(fs.readFileSync(markersPath, 'utf8'));
const navJson = JSON.parse(fs.readFileSync(navPath, 'utf8'));
const desksCatalog = worldMarkers.desks || [];
const rawColliders = worldMarkers.colliders || [];

const TICKS_PER_DAY = Math.round(CONFIG.gameDayRealSeconds / FIXED_SIM_STEP_SEC); // 6000 ticks/day
const TOTAL_DAYS = 1500;
const REPORT_INTERVAL_DAYS = 50;
const BASE_SEED = 20261221;
const EXTRA_MEDIUM_SEEDS = [100001, 200002, 300003];

// 在每日固定採樣點（白天中段 t=0.30d 與深夜休息段 t=0.80d）加上每 50 日快照做精確追蹤
const TICKS_HALF_A = Math.round(TICKS_PER_DAY * 0.8); // 進入夜晚 0.80 相位，檢查最多同時 USB RESTING 數與排隊
const TICKS_HALF_B = TICKS_PER_DAY - TICKS_HALF_A;    // 推進至整日結算

function runLongPreset(presetKey, seed) {
  const tStart = performance.now();
  const presetCfg = SIM_SCALE_PRESETS[presetKey];
  const sim = createSimulation({
    preset: presetKey,
    seed,
    desks: desksCatalog,
    navData: navJson,
    colliders: rawColliders,
  });

  const rows50 = [];
  const dailyPop = [];

  let minLiving = Infinity;
  let extinctionDay = null;
  let firstReachedCapDay = null;
  let birthsAtCapMoment = 0;
  let deathsAtCapMoment = 0;

  let maxConcurrentResting = 0;
  let maxConcurrentWaitingDeskPairs = 0;
  let daysWithWaitingDeskPairs = 0;
  let duplicateDeskConflictCount = 0;

  // 異常偵測追蹤：精靈狀態卡死 (> 2 日未改變狀態)、電量耗盡原地凍結 (health >= 20 且 charge == 0)、死屍永久佔桌 (> 1 日)
  const fairyLastState = new Map(); // id -> { state, sinceDay }
  let maxStuckDurationDays = 0;
  let maxStuckExample = null;
  let stoppedDepletedAliveInstances = 0;
  let maxDeadCorpseLingerDays = 0;
  let maxNoBirthGapBelowCapDays = 0;
  let currentNoBirthGapBelowCapDays = 0;
  let prevTotalBirths = 0;

  const recordRow = (day) => {
    const st = sim.getState();
    rows50.push({
      day,
      fairies: st.summary.livingFairyCount,
      births: st.counters.births,
      deaths: st.counters.deaths,
      oldAgeDeaths: st.counters.deathsOldAge,
      depletedDeaths: st.counters.deathsDepleted,
      couples: st.summary.bondedPairCount,
      deskFaults: st.counters.deskFaults,
      deskDestroyeds: st.counters.deskDestroyeds,
      deskRestored: st.counters.deskRestoreds,
      avgCharge: Number(st.summary.avgCharge.toFixed(1)),
      avgHealth: Number(st.summary.avgHealth.toFixed(1)),
      avgAge: Number(st.summary.avgAgeDays.toFixed(1)),
    });
  };

  // Day 0 初始紀錄
  const st0 = sim.getState();
  dailyPop.push({ day: 0, living: st0.summary.livingFairyCount });
  minLiving = Math.min(minLiving, st0.summary.livingFairyCount);
  recordRow(0);

  for (let day = 1; day <= TOTAL_DAYS; day++) {
    // 1. 推進至當日夜間 0.80 相位，量測同時處於 USB RESTING 的精靈數、繁殖排隊與桌機衝突
    sim.stepFixedTicks(TICKS_HALF_A);
    {
      const stNight = sim.getState();
      if (stNight.summary.restingFairyCount > maxConcurrentResting) {
        maxConcurrentResting = stNight.summary.restingFairyCount;
      }
      if (stNight.summary.waitingDeskPairs > maxConcurrentWaitingDeskPairs) {
        maxConcurrentWaitingDeskPairs = stNight.summary.waitingDeskPairs;
      }
      if (stNight.summary.waitingDeskPairs > 0) {
        daysWithWaitingDeskPairs += 1;
      }
      if (stNight.summary.livingFairyCount < minLiving) {
        minLiving = stNight.summary.livingFairyCount;
      }
      if (stNight.summary.livingFairyCount === 0 && extinctionDay === null) {
        extinctionDay = Number((day - 0.2).toFixed(2));
      }

      // 檢查是否有兩隻精靈搶同一張桌機
      const seenDesks = new Set();
      for (const f of stNight.fairies) {
        if (seenDesks.has(f.homeDeskId)) duplicateDeskConflictCount += 1;
        seenDesks.add(f.homeDeskId);
      }
    }

    // 2. 推進剩餘 0.20 日至整日邊界
    sim.stepFixedTicks(TICKS_HALF_B);
    const stDay = sim.getState();
    const living = stDay.summary.livingFairyCount;
    dailyPop.push({ day, living });

    if (living < minLiving) minLiving = living;
    if (living === 0 && extinctionDay === null) extinctionDay = day;

    if (firstReachedCapDay === null && living >= presetCfg.maxFairies) {
      firstReachedCapDay = day;
      birthsAtCapMoment = stDay.counters.births;
      deathsAtCapMoment = stDay.counters.deaths;
    }

    // 檢查低於上限且存活 >= 2 時的最長無生育間隔
    const newBirthsToday = stDay.counters.births - prevTotalBirths;
    prevTotalBirths = stDay.counters.births;
    if (living < presetCfg.maxFairies && living >= 2) {
      if (newBirthsToday === 0) {
        currentNoBirthGapBelowCapDays += 1;
        if (currentNoBirthGapBelowCapDays > maxNoBirthGapBelowCapDays) {
          maxNoBirthGapBelowCapDays = currentNoBirthGapBelowCapDays;
        }
      } else {
        currentNoBirthGapBelowCapDays = 0;
      }
    } else {
      currentNoBirthGapBelowCapDays = 0;
    }

    // 檢查精靈卡在單一狀態、電量耗盡凍結、屍體佔用桌機時間
    const currentIds = new Set();
    for (const f of stDay.fairies) {
      currentIds.add(f.id);
      if (f.isDead) {
        const corpseDays = (f.corpseTimer || 0) / CONFIG.gameDayRealSeconds;
        const deadSpan = stDay.clock.worldDays - (f.diedOnGameDay ?? stDay.clock.worldDays);
        const lingerD = Math.max(corpseDays, deadSpan);
        if (lingerD > maxDeadCorpseLingerDays) maxDeadCorpseLingerDays = lingerD;
        continue;
      }

      if (f.charge <= 0 && f.health >= CONFIG.tierDegradedMin) {
        stoppedDepletedAliveInstances += 1;
      }

      const prev = fairyLastState.get(f.id);
      if (!prev || prev.state !== f.usbState) {
        fairyLastState.set(f.id, { state: f.usbState, sinceDay: day });
      } else {
        const dur = day - prev.sinceDay;
        if (dur > maxStuckDurationDays) {
          maxStuckDurationDays = dur;
          maxStuckExample = {
            fairyId: f.id,
            deskId: f.homeDeskId,
            lobe: f.lobe,
            state: f.usbState,
            durationDays: dur,
            charge: Number(f.charge.toFixed(2)),
            health: Number(f.health.toFixed(2)),
            atDay: day,
          };
        }
      }
    }
    for (const trackedId of Array.from(fairyLastState.keys())) {
      if (!currentIds.has(trackedId)) fairyLastState.delete(trackedId);
    }

    if (day % REPORT_INTERVAL_DAYS === 0) {
      recordRow(day);
    }
  }

  const finalSt = sim.getState();
  const elapsedSec = (performance.now() - tStart) / 1000;

  // 計算達到上限後的出生與死亡平衡
  const birthsAfterCap = firstReachedCapDay !== null
    ? finalSt.counters.births - birthsAtCapMoment
    : null;
  const deathsAfterCap = firstReachedCapDay !== null
    ? finalSt.counters.deaths - deathsAtCapMoment
    : null;

  // 計算連續 100 日視窗內的族群變動幅度：
  // (A) 達標穩定後 (day >= firstReachedCapDay) 任意 100 日視窗內最大相對變動 (max - min) / max
  // (B) 全程任意 100 日內最大「下跌」幅度 (peak - trough) / peak
  let maxPostCap100dSwingPct = 0;
  let maxPostCap100dWindow = null;
  const startPostCapIdx = firstReachedCapDay !== null ? firstReachedCapDay : 0;

  for (let i = startPostCapIdx; i < dailyPop.length; i++) {
    const jEnd = Math.min(dailyPop.length - 1, i + 100);
    let wMin = Infinity;
    let wMax = -Infinity;
    for (let j = i; j <= jEnd; j++) {
      const v = dailyPop[j].living;
      if (v < wMin) wMin = v;
      if (v > wMax) wMax = v;
    }
    if (wMax > 0) {
      const swingPct = ((wMax - wMin) / wMax) * 100;
      if (swingPct > maxPostCap100dSwingPct) {
        maxPostCap100dSwingPct = swingPct;
        maxPostCap100dWindow = { fromDay: dailyPop[i].day, toDay: dailyPop[jEnd].day, min: wMin, max: wMax };
      }
    }
  }

  let max100dDropPct = 0;
  let max100dDropWindow = null;
  for (let i = 0; i < dailyPop.length; i++) {
    const startVal = dailyPop[i].living;
    if (startVal <= 0) continue;
    const jEnd = Math.min(dailyPop.length - 1, i + 100);
    for (let j = i + 1; j <= jEnd; j++) {
      if (dailyPop[j].living < startVal) {
        const dropPct = ((startVal - dailyPop[j].living) / startVal) * 100;
        if (dropPct > max100dDropPct) {
          max100dDropPct = dropPct;
          max100dDropWindow = { fromDay: dailyPop[i].day, toDay: dailyPop[j].day, from: startVal, to: dailyPop[j].living };
        }
      }
    }
  }

  // 統計最終各屋 (Lobe 1..6) 存活精靈分佈
  const lobeDistribution = {};
  for (const f of finalSt.fairies) {
    if (!f.isDead) {
      lobeDistribution[`Lobe${f.lobe}`] = (lobeDistribution[`Lobe${f.lobe}`] || 0) + 1;
    }
  }

  return {
    preset: presetKey,
    seed,
    config: presetCfg,
    nodeElapsedSec: Number(elapsedSec.toFixed(2)),
    rows50,
    diagnostics: {
      extinctAtAnyPoint: extinctionDay !== null,
      extinctionDay,
      minLivingFairies: minLiving,
      firstReachedCapDay,
      birthsAfterCap,
      deathsAfterCap,
      postCapBirthDeathDiff: birthsAfterCap !== null ? birthsAfterCap - deathsAfterCap : null,
      hasSevereOscillationOver50Pct: maxPostCap100dSwingPct > 50 || max100dDropPct > 50,
      maxPostCap100dSwingPct: Number(maxPostCap100dSwingPct.toFixed(1)),
      maxPostCap100dWindow,
      max100dDropPct: Number(max100dDropPct.toFixed(1)),
      max100dDropWindow,
      maxConcurrentResting,
      duplicateDeskConflictCount,
      maxConcurrentWaitingDeskPairs,
      daysWithWaitingDeskPairs,
      maxStuckDurationDays,
      maxStuckExample,
      stoppedDepletedAliveInstances,
      maxDeadCorpseLingerDays: Number(maxDeadCorpseLingerDays.toFixed(3)),
      maxNoBirthGapBelowCapDays,
      finalLobeDistribution: lobeDistribution,
      finalCounters: finalSt.counters,
    },
  };
}

function printPresetTable(res) {
  console.log(`\n====================================================================================================================`);
  console.log(
    ` 【${res.preset.toUpperCase()}】 Seed=${res.seed} ｜ 初始=${res.config.initialFairyCount}, 啟用桌機=${res.config.activeDeskCount}, 上限=${res.config.maxFairies} ｜ Node 耗時=${res.nodeElapsedSec}s`
  );
  console.log(`====================================================================================================================`);
  console.log(
    [
      '遊戲日'.padStart(6),
      '精靈數'.padStart(6),
      '累積出生'.padStart(8),
      '累積死亡'.padStart(8),
      '老死數'.padStart(6),
      '耗盡死'.padStart(6),
      '伴侶數'.padStart(6),
      '故障/損毀'.padStart(11),
      '平均電量'.padStart(8),
      '平均健康'.padStart(8),
      '平均年齡'.padStart(8),
    ].join(' │ ')
  );
  console.log('─'.repeat(116));

  for (const r of res.rows50) {
    console.log(
      [
        String(r.day).padStart(6),
        String(r.fairies).padStart(6),
        String(r.births).padStart(8),
        String(r.deaths).padStart(8),
        String(r.oldAgeDeaths).padStart(6),
        String(r.depletedDeaths).padStart(6),
        String(r.couples).padStart(6),
        `${r.deskFaults}/${r.deskDestroyeds}`.padStart(11),
        `${r.avgCharge.toFixed(1)}%`.padStart(8),
        `${r.avgHealth.toFixed(1)}%`.padStart(8),
        `${r.avgAge.toFixed(1)}d`.padStart(8),
      ].join(' │ ')
    );
  }
  console.log('─'.repeat(116));

  const d = res.diagnostics;
  console.log(`  • 是否滅絕 (精靈數=0)        : ${d.extinctAtAnyPoint ? `是 (第 ${d.extinctionDay} 日)` : `否 (最低精靈數 = ${d.minLivingFairies})`}`);
  console.log(
    `  • 首次達上限 (${res.config.maxFairies} 隻) 時間點   : ${
      d.firstReachedCapDay !== null
        ? `第 ${d.firstReachedCapDay} 日 ｜ 達標後出生=${d.birthsAfterCap}, 死亡=${d.deathsAfterCap} (差值=${d.postCapBirthDeathDiff >= 0 ? '+' : ''}${d.postCapBirthDeathDiff})`
        : '未達上限'
    }`
  );
  console.log(
    `  • 100 日內劇烈震盪 (>50%)    : ${d.hasSevereOscillationOver50Pct ? '⚠️ 有' : '否'} (達標後 100d 最大波動=${d.maxPostCap100dSwingPct}% [${d.maxPostCap100dWindow?.min}~${d.maxPostCap100dWindow?.max}隻], 全程最大 100d 下跌=${d.max100dDropPct}%)`
  );
  console.log(
    `  • 最多同時 USB 休息精靈數    : ${d.maxConcurrentResting} 隻 ｜ 搶同一桌機衝突=${d.duplicateDeskConflictCount} 次 ｜ 夜間達上限等待空名額對數上限=${d.maxConcurrentWaitingDeskPairs} 對 (${d.daysWithWaitingDeskPairs} 晚)`
  );
  console.log(
    `  • 異常檢查                   : 最長單一狀態持續=${d.maxStuckDurationDays} 日, 電量歸零原地凍結=${d.stoppedDepletedAliveInstances} 日次, 屍體佔桌最長=${d.maxDeadCorpseLingerDays} 日, 低於上限最長無生育間隔=${d.maxNoBirthGapBelowCapDays} 日`
  );
  console.log(`  • 第 1500 日各屋分佈         : ${JSON.stringify(d.finalLobeDistribution)}`);
}

function main() {
  const results = {
    baseSeed: BASE_SEED,
    presets: {},
    mediumMultiSeed: [],
  };

  for (const key of ['small', 'medium', 'large']) {
    const r = runLongPreset(key, BASE_SEED);
    results.presets[key] = r;
    printPresetTable(r);
  }

  console.log(`\n====================================================================================================================`);
  console.log(` 【MEDIUM 額外 3 組不同種子一致性驗證 (1500 遊戲日)】`);
  console.log(`====================================================================================================================`);
  for (const s of EXTRA_MEDIUM_SEEDS) {
    const mr = runLongPreset('medium', s);
    results.mediumMultiSeed.push(mr);
    const lastRow = mr.rows50[mr.rows50.length - 1];
    const d = mr.diagnostics;
    console.log(
      `  Seed=${s} ｜ 耗時=${mr.nodeElapsedSec}s ｜ 達標日=第 ${d.firstReachedCapDay} 日 ｜ 滅絕=${d.extinctAtAnyPoint} ｜ 達標後出生/死亡=${d.birthsAfterCap}/${d.deathsAfterCap} ｜ 100d最大波動=${d.maxPostCap100dSwingPct}% ｜ 最多同時休息=${d.maxConcurrentResting} ｜ D1500: 精靈=${lastRow.fairies}, 老死=${lastRow.oldAgeDeaths}, 耗盡死=${lastRow.depletedDeaths}, 伴侶=${lastRow.couples}, 故障/損毀=${lastRow.deskFaults}/${lastRow.deskDestroyeds}, 電量=${lastRow.avgCharge}%, 健康=${lastRow.avgHealth}%, 年齡=${lastRow.avgAge}d`
    );
  }

  const outPath = './test-results/sim_long_results.json';
  try {
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  } catch (_) {}
}

main();
