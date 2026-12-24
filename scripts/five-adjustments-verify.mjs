// ==================== scripts/five-adjustments-verify.mjs：五項調整自動化驗證腳本（第 2、3、5 項） ====================
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createLocalWorldAuthority, FIXED_SIM_STEP_SEC } from '../src/worldAuthority.js';
import {
  buildStoryCorpus,
  createInvestigationTracker,
  buildPuzzleDeskDirectoryEntries,
} from '../src/investigation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const worldMarkers = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'public/world_markers.json'), 'utf8')
);
const navJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'public/nav.json'), 'utf8')
);
const storiesIndex = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'public/stories/stories_index.json'), 'utf8')
);
const factsJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'public', storiesIndex.facts), 'utf8')
);
const batchJsons = storiesIndex.batches.map((rel) =>
  JSON.parse(fs.readFileSync(path.join(rootDir, 'public', rel), 'utf8'))
);

const desksCatalog = worldMarkers.desks || [];
const rawColliders = worldMarkers.colliders || [];
const ringProps = worldMarkers.ring_props || [];
const courtProps = worldMarkers.court_props || [];

function makeAuthority(opts = {}) {
  return createLocalWorldAuthority({
    seed: 20261221,
    preset: 'small',
    desks: desksCatalog,
    navData: navJson,
    colliders: rawColliders,
    ringProps,
    courtProps,
    ...opts,
  });
}

// ==================== 【驗證第 2 項】電量 0% 不死、15% 緩速（僅限被操控精靈） ====================
function verifyItem2ZeroBatterySlowAndImmortal() {
  const auth = makeAuthority({ preset: 'small' });
  // 先推進 30 ticks 讓 #1 拔出進入 OUTSIDE
  auth.stepFixedTicks(30);
  auth.setController(1, 'local');

  const st = auth.getState();
  const fCtrl = st.fairies.find((f) => f.id === 1);
  const fAi = st.fairies.find((f) => f.id === 2);
  assert.ok(fCtrl && fAi, '應存在精靈 #1（被控）與 #2（AI）');

  // 1) 量測正常電量 (100%, 健康 100%) 水平與垂直實際移動速度（於大廳中央無障礙開闊區）
  fCtrl.usbState = 'OUTSIDE';
  fCtrl.isResting = false;
  fCtrl.health = 100.0;
  fCtrl.charge = 100.0;
  fCtrl.pos = { x: 0.0, y: 1.8, z: 0.0 };

  auth.setPlayerMoveInput({ dx: 0, dy: 0, dz: 1 });
  auth.stepFixedTicks(10); // 1.0 秒
  const normalHorizSpeedMps = Math.hypot(fCtrl.pos.x, fCtrl.pos.z) / 1.0;

  fCtrl.charge = 100.0;
  fCtrl.pos = { x: 0.0, y: 1.8, z: 0.0 };
  auth.setPlayerMoveInput({ dx: 0, dy: 1, dz: 0 });
  auth.stepFixedTicks(10); // 1.0 秒
  const normalVertSpeedMps = (fCtrl.pos.y - 1.8) / 1.0;

  // 2) 將被控精靈設為電量 0%、健康 15%（< 20%，未操控時會立即因 charge_exhausted 死亡）
  //    先以健康 100%、電量 0% 量測對 100% 正常速度之比值，再以健康 15%、電量 0% 連跑 5 分鐘（300 秒 = 3000 ticks）
  fCtrl.health = 100.0;
  fCtrl.charge = 0.0;
  fCtrl.pos = { x: 0.0, y: 1.8, z: 0.0 };
  auth.setPlayerMoveInput({ dx: 0, dy: 0, dz: 1 });
  auth.stepFixedTicks(10);
  const zeroHorizSpeedMps = Math.hypot(fCtrl.pos.x, fCtrl.pos.z) / 1.0;

  fCtrl.pos = { x: 0.0, y: 1.8, z: 0.0 };
  auth.setPlayerMoveInput({ dx: 0, dy: 1, dz: 0 });
  auth.stepFixedTicks(10);
  const zeroVertSpeedMps = (fCtrl.pos.y - 1.8) / 1.0;

  const horizSpeedRatio = zeroHorizSpeedMps / normalHorizSpeedMps;
  const vertSpeedRatio = zeroVertSpeedMps / normalVertSpeedMps;
  assert.ok(
    Math.abs(horizSpeedRatio - 0.15) <= 0.01,
    `水平 0% 電量速度比應為 0.15 ± 0.01，實際為 ${horizSpeedRatio.toFixed(4)}`
  );
  assert.ok(
    Math.abs(vertSpeedRatio - 0.15) <= 0.01,
    `垂直 0% 電量速度比應為 0.15 ± 0.01，實際為 ${vertSpeedRatio.toFixed(4)}`
  );

  // 3) 健康 15% (<20%) 且電量 0% 下，室內／夜晚連跑 5 分鐘遊戲時間（300s = 3000 ticks）不死亡，且電量維持 0 不變負數
  fCtrl.health = 15.0;
  fCtrl.charge = 0.0;
  fCtrl.gameDays = 425.0;
  fCtrl.pos = { x: 0.0, y: 1.8, z: 0.0 }; // 大廳室內 (sdfFlower2D < 0)，確保不會日照充電
  auth.setPlayerMoveInput({ dx: 0.6, dy: 0, dz: 0.8 });

  // 對照組：同條件 AI 精靈 #2（電量 0%、健康 15%、室內）應於第 1 個 tick 依原規則死亡
  fAi.usbState = 'OUTSIDE';
  fAi.isResting = false;
  fAi.health = 15.0;
  fAi.charge = 0.0;
  fAi.gameDays = 425.0;
  fAi.pos = { x: 2.0, y: 1.8, z: 0.0 };

  auth.stepFixedTicks(1);
  assert.equal(fAi.isDead, true, '同條件未受控 AI 精靈 #2 應依原規則因電量耗盡死亡');
  assert.equal(fAi.deathCause, 'charge_exhausted', 'AI 精靈 #2 死因分類應維持 charge_exhausted');
  assert.equal(fCtrl.isDead, false, '被控精靈 #1 於電量 0%、健康 15% 不得因電量死亡');

  const healthBefore5Min = fCtrl.health;
  auth.stepFixedTicks(2999); // 合計 3000 ticks = 300 秒 = 5 分鐘遊戲時間
  assert.equal(fCtrl.isDead, false, '被控精靈於電量歸零後 5 分鐘遊戲時間內不得死亡');
  assert.equal(fCtrl.charge, 0, '電量已是 0 時維持 0，不再往下扣成負值');
  assert.ok(fCtrl.health < healthBefore5Min && fCtrl.health > 14.8, '電量 0 時 health 老化仍依原規則遞減');

  const hudStatus = auth.getPlayerControlStatus();
  assert.equal(hudStatus.zeroBatterySlow, true, 'HUD 狀態應標記 zeroBatterySlow = true');

  // 4) 放開控制後：不補電、不瞬移，回到原規則（0% 電量且健康 < 20% 於下一 tick 死亡）
  const posBeforeRelease = { ...fCtrl.pos };
  auth.releaseController(1);
  assert.equal(fCtrl.charge, 0, '放開控制時不得補電');
  assert.deepEqual(fCtrl.pos, posBeforeRelease, '放開控制時不得瞬移');
  auth.stepFixedTicks(1);
  assert.equal(fCtrl.isDead, true, '放開控制後回到原規則，電量 0% 且健康 < 20% 應死亡');

  // 5) 驗證被控精靈老死（health <= 0 / age >= 壽命）仍然會發生
  const authOld = makeAuthority({ preset: 'small' });
  authOld.stepFixedTicks(20);
  authOld.setController(1, 'local');
  const fOld = authOld.getState().fairies.find((f) => f.id === 1);
  fOld.gameDays = 499.9998;
  fOld.health = 0.0001;
  fOld.charge = 0;
  authOld.stepFixedTicks(5);
  assert.equal(fOld.isDead, true, '被控精靈達壽命上限／健康歸零時仍須自然老死');
  assert.equal(fOld.deathCause, 'old_age', '被控精靈老死分類應為 old_age');

  return {
    survived5MinAtZeroCharge: true,
    normalHorizSpeedMps: Number(normalHorizSpeedMps.toFixed(3)),
    zeroHorizSpeedMps: Number(zeroHorizSpeedMps.toFixed(3)),
    horizSpeedRatio: Number(horizSpeedRatio.toFixed(4)),
    normalVertSpeedMps: Number(normalVertSpeedMps.toFixed(3)),
    zeroVertSpeedMps: Number(zeroVertSpeedMps.toFixed(3)),
    vertSpeedRatio: Number(vertSpeedRatio.toFixed(4)),
    aiSameConditionDiedImmediately: true,
    releasedRevertedWithoutRefillOrTeleport: true,
    oldAgeDeathStillOccurs: true,
  };
}

// ==================== 【驗證第 3 項】「生成並操控」按鈕 ====================
function verifyItem3SpawnAndControl() {
  // 對照基準：未呼叫 spawnAndControlFairy 的純 AI 模擬
  const refAuth = makeAuthority({
    preset: 'small',
    initialFairyCount: 2,
    activeDeskCount: 8,
    maxFairies: 6,
    spreadInitialAges: false,
  });
  const testAuth = makeAuthority({
    preset: 'small',
    initialFairyCount: 2,
    activeDeskCount: 8,
    maxFairies: 6,
    spreadInitialAges: false,
  });

  refAuth.stepFixedTicks(50);
  testAuth.stepFixedTicks(50);

  // 相機放在桌機 #5 附近，確認優先挑離相機最近的空置啟用中桌機
  const desk5 = testAuth.getDeskDetail(5);
  const camNearDesk5 = {
    x: desk5.position.x + 1.0,
    y: desk5.position.y + 1.5,
    z: desk5.position.z + 1.0,
  };

  const spawnedResults = [];
  for (let k = 0; k < 4; k++) {
    const res = testAuth.spawnAndControlFairy(camNearDesk5, 'local');
    assert.equal(res.ok, true, `第 ${k + 1} 次生成應成功`);
    assert.equal(testAuth.getControlledFairyId(), res.fairyId, '建立後應立即進入操控');
    spawnedResults.push(res);

    const dDetail = testAuth.getDeskDetail(res.deskId);
    const hasBirthInLog = dDetail.memoryLog.some(
      (entry) => entry.type === 'BIRTH' && !entry.isLegacy
    );
    assert.equal(hasBirthInLog, true, `桌機 #${res.deskId} 的 memoryLog 必須寫入新精靈出生事件`);
  }
  assert.equal(spawnedResults[0].deskId, 5, '第一次生成應挑選距離相機最近的空置桌機 #5');
  assert.equal(testAuth.getState().summary.livingFairyCount, 6, '連續生成 4 隻後總存活數應達上限 6');

  // 第 5 次呼叫：已達 maxFairies = 6 上限
  const capRes = testAuth.spawnAndControlFairy(camNearDesk5, 'local');
  assert.equal(capRes.ok, false, '達 maxFairies 上限後不得再新增精靈');
  assert.equal(capRes.reason, 'max_fairies_reached');
  assert.equal(capRes.message, '目前精靈已達上限', '上限提示文字必須為「目前精靈已達上限」');
  assert.ok(Number.isInteger(capRes.nearestFairyId), '上限後必須回傳距離最近的可操控精靈 ID');
  assert.equal(testAuth.getState().summary.livingFairyCount, 6, '不得刪除任何既有精靈');

  // 檢查「沒有可用空置桌機」備援（activeDeskCount = 3, maxFairies = 6）
  const noDeskAuth = makeAuthority({
    initialFairyCount: 2,
    activeDeskCount: 3,
    maxFairies: 6,
  });
  const okThird = noDeskAuth.spawnAndControlFairy({ x: 0, y: 1.6, z: 0 });
  assert.equal(okThird.ok, true);
  const noDeskRes = noDeskAuth.spawnAndControlFairy({ x: 0, y: 1.6, z: 0 });
  assert.equal(noDeskRes.ok, false);
  assert.equal(noDeskRes.reason, 'no_empty_desk', '無空置啟用桌機時應回傳 no_empty_desk');
  assert.ok(Number.isInteger(noDeskRes.nearestFairyId), '無空置桌機時亦須提供最近一隻備援 ID');

  // 驗證原本場上的 AI 精靈 (#1, #2) 沒有因 spawnAndControlFairy 消耗共用 RNG 而偏離軌跡
  refAuth.stepFixedTicks(100);
  testAuth.stepFixedTicks(100);
  const refF1 = refAuth.getFairyDetail(1);
  const testF1 = testAuth.getFairyDetail(1);
  const refF2 = refAuth.getFairyDetail(2);
  const testF2 = testAuth.getFairyDetail(2);
  assert.deepEqual(testF1.pos, refF1.pos, '原本 AI 精靈 #1 的位置軌跡不得受生成新精靈影響');
  assert.deepEqual(testF2.pos, refF2.pos, '原本 AI 精靈 #2 的位置軌跡不得受生成新精靈影響');

  return {
    spawnedCountUntilCap: spawnedResults.length,
    firstAssignedDeskNearCamera: spawnedResults[0].deskId,
    livingAtCap: testAuth.getState().summary.livingFairyCount,
    maxFairies: testAuth.getState().summary.maxFairies,
    capResponse: {
      ok: capRes.ok,
      reason: capRes.reason,
      message: capRes.message,
      nearestFairyId: capRes.nearestFairyId,
    },
    noEmptyDeskFallbackVerified: true,
    memoryLogBirthVerifiedOnAllSpawned: true,
    otherAiFairiesUnaffected: true,
  };
}

// ==================== 【驗證第 5 項】「解謎模式」目錄全走訪與大廳至最遠桌機自動飛行計時 ====================
function verifyItem5PuzzleModeAndAutoFlight() {
  const corpus = buildStoryCorpus(factsJson, batchJsons);
  const inv = createInvestigationTracker(corpus, null);

  // 1) 驗證目錄初始狀態：192 台齊全、依屋 1–6 與 1F–4F 排序、完全不洩漏未解鎖事實或授權碼
  const initialDir = buildPuzzleDeskDirectoryEntries(corpus, inv);
  assert.equal(initialDir.length, 192, '目錄應完整列出 192 台桌機');
  const lockedIds = initialDir.filter((d) => d.status === 'locked').map((d) => d.deskId);
  assert.deepEqual(lockedIds, [71, 103, 132], '上鎖桌機應為 71、103、132');
  const dirJsonStr = JSON.stringify(initialDir);
  for (const f of corpus.factsOrdered) {
    assert.equal(dirJsonStr.includes(f.displayText), false, `目錄不得洩漏事實內文 (${f.id})`);
  }
  assert.equal(
    initialDir.every((d) => d.readTopics.length === 0),
    true,
    '未讀任何檔案前，關聯主題不得提前洩漏未讀檔案 topics'
  );

  const keyClueFiltered = buildPuzzleDeskDirectoryEntries(corpus, inv, { onlyKeyClues: true });
  assert.ok(keyClueFiltered.length > 0 && keyClueFiltered.length < 192, '只看有 key 線索篩選應正常運作');

  // 2) 開啟解謎模式，驗證被控精靈不耗電、不老化、不會死；關閉解謎模式後立即恢復原規則不補電不瞬移
  const auth = makeAuthority({
    preset: 'large',
    initialFairyCount: 12,
    activeDeskCount: 192,
    maxFairies: 150,
  });
  auth.setPuzzleMode(true);
  auth.setPuzzleSpeedMultiplier(3.0);

  const sp = auth.spawnAndControlFairy({ x: 0, y: 0.88, z: 0 }, 'local');
  assert.equal(sp.ok, true, '解謎模式下應成功生成並操控精靈');
  const ctrlF = auth.getState().fairies.find((f) => f.id === sp.fairyId);
  ctrlF.charge = 42.0;
  ctrlF.health = 88.0;
  ctrlF.gameDays = 12.5;
  ctrlF.pos = { x: -12.0, y: 1.5, z: 0.0 }; // 始終位於中央大廳室內 (r <= 36m, sdfFlower2D < 0)
  auth.setPlayerMoveInput({ dx: 1, dy: 0, dz: 0 });
  auth.stepFixedTicks(12); // 1.2 秒飛行約 21.6m -> x ≈ +9.6m 仍在室內
  auth.setPlayerMoveInput({ dx: 0, dy: 0, dz: 0 });
  assert.equal(ctrlF.charge, 42.0, '解謎模式下被控精靈飛行不得消耗電量');
  assert.equal(ctrlF.health, 88.0, '解謎模式下被控精靈不得老化扣健康');
  assert.equal(ctrlF.gameDays, 12.5, '解謎模式下被控精靈年齡不得增加');

  // 測試關閉解謎模式：不補電、不瞬移、恢復耗電與老化
  const posAtDisable = { ...ctrlF.pos };
  auth.setPuzzleMode(false);
  assert.equal(ctrlF.charge, 42.0, '關閉解謎模式時不得補電');
  assert.deepEqual(ctrlF.pos, posAtDisable, '關閉解謎模式時不得瞬移');
  auth.stepFixedTicks(20);
  assert.ok(ctrlF.charge < 42.0 && ctrlF.gameDays > 12.5, '關閉解謎模式後應立即恢復原規則耗電與老化');

  // 重新開啟解謎模式進行「大廳 -> 最遠桌機」3× 自動飛行實測與全目錄走訪
  auth.setPuzzleMode(true);
  auth.setPuzzleSpeedMultiplier(3.0);

  // 3) 找出從大廳中心 (0, 0.88, 0) 出發 A* 路徑最遠的桌機，並實測預設 3× 自動飛行秒數與抵達精準度
  let farthestDeskId = 1;
  let farthestPathM = -1;
  let farthestEuclidM = -1;

  for (let dId = 1; dId <= 192; dId++) {
    ctrlF.pos = { x: 0.0, y: 0.88, z: 0.0 };
    ctrlF.floorY = 0;
    ctrlF.usbState = 'OUTSIDE';
    ctrlF.isResting = false;
    const planRes = auth.startControlledAutoFlyToDesk(dId);
    assert.equal(planRes.ok, true, `大廳至桌機 #${dId} 應存在有效 A* 自動飛行路線`);
    if (planRes.pathLengthM > farthestPathM) {
      farthestPathM = planRes.pathLengthM;
      const dDet = auth.getDeskDetail(dId);
      farthestEuclidM = Math.hypot(dDet.position.x, dDet.position.y, dDet.position.z);
      farthestDeskId = dId;
    }
    auth.cancelControlledAutoFly();
  }

  // 實際從大廳 (0, 0.88, 0) 以預設 3× 倍率飛到最遠桌機，逐 tick 模擬直到抵達
  ctrlF.pos = { x: 0.0, y: 0.88, z: 0.0 };
  ctrlF.floorY = 0;
  ctrlF.usbState = 'OUTSIDE';
  ctrlF.isResting = false;
  const flyStart = auth.startControlledAutoFlyToDesk(farthestDeskId);
  assert.equal(flyStart.ok, true);

  let ticksElapsed = 0;
  const maxTicksGuard = 6000;
  while (auth.isControlledAutoFlyActive() && ticksElapsed < maxTicksGuard) {
    auth.stepFixedTicks(1);
    ticksElapsed += 1;
  }
  assert.equal(auth.isControlledAutoFlyActive(), false, '自動飛行應順利抵達終點並結束');
  const autoFlySeconds = Number((ticksElapsed * FIXED_SIM_STEP_SEC).toFixed(2));
  const arrivedStatus = auth.getPlayerControlStatus();
  assert.equal(
    arrivedStatus.nearbyScreenDesk?.deskId,
    farthestDeskId,
    `抵達後應停在桌機 #${farthestDeskId} 前方 <= 1.0m 可觸發「按 E 閱讀」處`
  );
  assert.ok(
    arrivedStatus.nearbyScreenDesk.distM <= 1.0,
    `抵達距離應 <= 1.0m，實際為 ${arrivedStatus.nearbyScreenDesk.distM}m`
  );
  assert.equal(arrivedStatus.canPlugInUsb, false, '停靠點應優先顯示「按 E 閱讀」而非 USB 插上');

  // 額外驗證飛行途中按方向鍵立即取消自動飛行並交還手動操控
  const cancelTestStart = auth.startControlledAutoFlyToDesk(1);
  assert.equal(cancelTestStart.ok, true);
  assert.equal(auth.isControlledAutoFlyActive(), true);
  auth.setPlayerMoveInput({ dx: 1, dy: 0, dz: 0 });
  auth.stepFixedTicks(1);
  auth.setPlayerMoveInput({ dx: 0, dy: 0, dz: 0 });
  assert.equal(auth.isControlledAutoFlyActive(), false, '飛行途中按移動鍵必須立即取消自動飛行');

  // 4) 依目錄順序（屋 1–6 × 1F–4F）走訪並讀完所有非上鎖桌（189 桌、756 檔）-> 嚴格比對 stories:test 場景 A
  let visitedNonLockedDesks = 0;
  let readNonLockedFiles = 0;
  for (const row of initialDir) {
    if (row.isLocked) continue;
    visitedNonLockedDesks += 1;
    const deskStory = inv.getDeskStory(row.deskId);
    for (const file of deskStory?.files || []) {
      const r = inv.markFileRead(file.id);
      if (r.changed) readNonLockedFiles += 1;
    }
  }

  const snapAfterNonLocked = inv.getSnapshot();
  const expectedScenarioAFacts = [
    'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7',
    'F8', 'F9', 'F10', 'F11', 'F13', 'F14',
  ];
  assert.deepEqual(
    snapAfterNonLocked.unlockedFactIds,
    expectedScenarioAFacts,
    '讀完所有非上鎖桌後，解鎖事實必須與 stories:test 場景 A 完全一致（F12、F15 不解鎖）'
  );
  assert.equal(snapAfterNonLocked.unlockedFactIds.includes('F12'), false);
  assert.equal(snapAfterNonLocked.unlockedFactIds.includes('F15'), false);
  assert.deepEqual(
    snapAfterNonLocked.codeNotes,
    { 1: '4', 2: '1', 3: null, 4: null, 5: null, 6: '5' },
    '讀完所有非上鎖桌後，授權碼筆記必須只有第 1、2、6 段 (4, 1, 5)'
  );

  // 5) 依序輸入三組密碼 0731 -> 0614 -> 0525 解鎖桌機 71、103、132 並讀完檔案 -> F1–F15 全解鎖 + 4-1-7-2-9-5 齊全
  const unlockSeq = [
    [71, '0731'],
    [103, '0614'],
    [132, '0525'],
  ];
  for (const [dId, pwd] of unlockSeq) {
    const uRes = inv.tryUnlockDesk(dId, pwd);
    assert.equal(uRes.ok, true, `桌機 #${dId} 輸入密碼 ${pwd} 應解鎖成功`);
    const ds = inv.getDeskStory(dId);
    for (const file of ds.files) {
      inv.markFileRead(file.id);
    }
  }

  const snapAfterAll = inv.getSnapshot();
  const expectedAll15Facts = Array.from({ length: 15 }, (_, i) => `F${i + 1}`);
  assert.deepEqual(
    snapAfterAll.unlockedFactIds,
    expectedAll15Facts,
    '輸入三組密碼並讀完後，F1–F15 共 15 項事實應全部解鎖'
  );
  const fullAuthCode = [1, 2, 3, 4, 5, 6].map((s) => snapAfterAll.codeNotes[s]).join('-');
  assert.equal(fullAuthCode, '4-1-7-2-9-5', '六段授權碼應完整為 4-1-7-2-9-5');
  assert.equal(snapAfterAll.canInteractFinalDoor, true, '最終之門前置條件應全部滿足');

  const finalDirUnread = buildPuzzleDeskDirectoryEntries(corpus, inv, { onlyUnread: true });
  assert.equal(finalDirUnread.length, 0, '全部讀完後「只看未讀」篩選應為 0 台');

  const farDet = auth.getDeskDetail(farthestDeskId);
  return {
    directoryTotalDesks: initialDir.length,
    visitedNonLockedDesks,
    readNonLockedFiles,
    afterNonLockedFacts: snapAfterNonLocked.unlockedFactIds,
    afterNonLockedCodeNotes: snapAfterNonLocked.codeNotes,
    afterPasswordsFactsCount: snapAfterAll.unlockedFactIds.length,
    afterPasswordsAuthCode: fullAuthCode,
    hubToFarthestDeskAutoFly: {
      startPos: { x: 0, y: 0.88, z: 0 },
      farthestDeskId,
      lobe: farDet.lobe,
      floor: farDet.floor,
      room: farDet.room,
      euclideanDistM: Number(farthestEuclidM.toFixed(2)),
      astarPathLengthM: Number(farthestPathM.toFixed(2)),
      speedMultiplier: 3.0,
      ticks: ticksElapsed,
      elapsedGameSeconds: autoFlySeconds,
      arrivedScreenDistM: arrivedStatus.nearbyScreenDesk.distM,
    },
  };
}

const report = {
  item2_zeroBatterySlow: verifyItem2ZeroBatterySlowAndImmortal(),
  item3_spawnAndControl: verifyItem3SpawnAndControl(),
  item5_puzzleModeAndAutoFlight: verifyItem5PuzzleModeAndAutoFlight(),
};

console.log('=== scripts/five-adjustments-verify.mjs PASS ===');
console.log(JSON.stringify(report, null, 2));
