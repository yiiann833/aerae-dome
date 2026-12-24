// ==================== scripts/pilot-verify.mjs：操控精靈模式 Node 自動化驗收腳本 ====================
// 驗證項目：
// 1. 外部控制旗標與多人預留介面（controlledBy / setController / releaseController / getController）不影響其他精靈：
//    同種子、同 tick 數下，其他所有精靈每 tick 軌跡、電量、健康與狀態逐筆 100% 一致。
// 2. 被控精靈電量消耗與同距離 AI 精靈一致（容許誤差 <= 1%），且 RESTING 不充電、低電量 <25% / <10% 交還 AI 不瞬移。
// 3. 碰撞引擎：200 組隨機合法位置＋隨機方向連續測試（0 穿牆、0 卡死），加上北門 F7 前後可達性與抽樣 20 台桌機 USB (<=0.55m) 可達性。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSimulation,
  createMulberry32,
  CONFIG,
  USB_STATES,
  WORLD_DISTANCE_SCALE,
  applyWalkCostPure,
} from '../src/sim/index.js';
import {
  createPlayerPhysicsEngine,
  FAIRY_COLLISION_RADIUS_M,
  DOME_INNER_RADIUS_M,
} from '../src/nav/playerPhysics.js';
import { preprocessColliders, segmentHitsCollider3D } from '../src/nav/navCore.js';
import {
  NORTH_GATE_COORDS,
  NORTH_GATE_INTERACT_RADIUS_M,
} from '../src/northGate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const worldMarkers = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'world_markers.json'), 'utf8'));
const navJson = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'nav.json'), 'utf8'));

function makeTestSim(seed = 20261224) {
  return createSimulation({
    preset: 'medium',
    seed,
    desks: worldMarkers.desks,
    navData: navJson,
    colliders: worldMarkers.colliders,
    ringProps: worldMarkers.ring_props,
    courtProps: worldMarkers.court_props,
    initialFairyCount: 16,
  });
}

function main() {
  console.log('================================================================================');
  console.log(' 操控一隻精靈模式 — Node 自動化驗收測試');
  console.log('================================================================================');

  // ==================== 測試 1：外部控制旗標不影響其他精靈（逐 tick 軌跡比對）＋多人預留介面 ====================
  const simBase = makeTestSim(20261224);
  const simCtrl = makeTestSim(20261224);

  // 先同步推進 80 ticks 讓精靈群全數拔出進入戶外／走廊飛行
  simBase.stepFixedTicks(80);
  simCtrl.stepFixedTicks(80);

  // 挑選一隻正在長途飛行路線上的精靈進行操控，驗證逐 tick 其他 15 隻精靈完全不受干擾
  const candidates = simCtrl.getState().fairies.filter(
    (f) => !f.isDead && f.usbState === USB_STATES.OUTSIDE && f.navActiveRoute
  );
  const targetId = (candidates[0] || simCtrl.getState().fairies[0]).id;
  const secondId = simCtrl.getState().fairies.find((f) => f.id !== targetId).id;

  // 驗證多人預留介面 setController / getController / releaseController 與切換時先放開原精靈
  assert.equal(simCtrl.getController(targetId), null);
  const c1 = simCtrl.setController(secondId, 'local');
  assert.equal(c1.ok, true);
  assert.equal(simCtrl.getController(secondId), 'local');
  // 改選 targetId 時應自動放開 secondId
  const c2 = simCtrl.setController(targetId, 'local');
  assert.equal(c2.ok, true);
  assert.equal(simCtrl.getController(secondId), null, '切換操控另一隻時必須先放開原本那隻');
  assert.equal(simCtrl.getController(targetId), 'local');
  // 恢復 simCtrl 至與 simBase 相同的 tick 80 快照後正式開始逐筆軌跡對照
  const snap80 = simBase.serialize();
  simCtrl.deserialize(snap80);

  simCtrl.setSpeedMultiplier(20);
  const enterInfo = simCtrl.setController(targetId, 'local');
  assert.equal(enterInfo.speedClamped, true);
  assert.equal(enterInfo.newSpeed, 5);

  let trajectoryCheckedRecords = 0;
  let trajectoryMismatchCount = 0;
  const controlTicks = 75;

  for (let t = 0; t < controlTicks; t++) {
    const ang = t * 0.15;
    simCtrl.setPlayerMoveInput({
      dx: Math.cos(ang) * 0.8,
      dy: t % 20 < 10 ? 0.3 : -0.2,
      dz: Math.sin(ang) * 0.8,
    });
    simBase.stepFixedTicks(1);
    simCtrl.stepFixedTicks(1);

    const faList = simBase.getState().fairies;
    const fbList = simCtrl.getState().fairies;
    for (let i = 0; i < faList.length; i++) {
      const fa = faList[i];
      if (fa.id === targetId) continue;
      const fb = fbList.find((x) => x.id === fa.id);
      trajectoryCheckedRecords += 1;
      const match =
        fb &&
        Math.abs(fa.pos.x - fb.pos.x) < 1e-9 &&
        Math.abs(fa.pos.y - fb.pos.y) < 1e-9 &&
        Math.abs(fa.pos.z - fb.pos.z) < 1e-9 &&
        Math.abs(fa.charge - fb.charge) < 1e-9 &&
        Math.abs(fa.health - fb.health) < 1e-9 &&
        fa.usbState === fb.usbState;
      if (!match) {
        trajectoryMismatchCount += 1;
      }
    }
  }

  const beforeReleaseCharge = simCtrl.getFairyDetail(targetId).charge;
  const beforeReleasePos = { ...simCtrl.getFairyDetail(targetId).pos };
  simCtrl.releaseController(targetId);
  assert.equal(simCtrl.getController(targetId), null);
  const afterReleaseDetail = simCtrl.getFairyDetail(targetId);
  assert.equal(afterReleaseDetail.charge, beforeReleaseCharge, '放開操控不得重置電量');
  assert.deepEqual(afterReleaseDetail.pos, beforeReleasePos, '放開操控不得瞬移');

  assert.equal(trajectoryMismatchCount, 0, '其他精靈逐 tick 軌跡必須 100% 一致');
  console.log(
    `✅ 1. 外部控制不影響其他精靈驗證 : PASS（比對 15 隻其他精靈 × ${controlTicks} ticks = ${trajectoryCheckedRecords} 筆紀錄，差異數 = ${trajectoryMismatchCount}）`
  );

  // ==================== 測試 2：被控精靈電量消耗與同距離 AI 精靈一致（誤差 <= 1%）＋低電量與 RESTING 驗證 ====================
  const simDrain = makeTestSim(20261225);
  // 白天日照期（tick 1200 -> phase = 0.2），位於中央大廳室內 (r < 20m, sdf <= 0) 無日照回充亦無夜晚強制返家
  simDrain.stepFixedTicks(1200);
  const snapDayIndoor = simDrain.serialize();

  const simAiRef = makeTestSim(20261225);
  simAiRef.deserialize(snapDayIndoor);
  const simPlayerTest = makeTestSim(20261225);
  simPlayerTest.deserialize(snapDayIndoor);

  // 將 #1 放到開闊中央大廳室內 (-12, 2.0, 0)、健康 85%、電量 80%、OUTSIDE 狀態
  const setupOpenHall = (simInst) => {
    const raw = simInst.serialize();
    const f1 = raw.simFairies[0];
    f1.pos = { x: -12.0, y: 2.0, z: 0.0 };
    f1.health = 85.0;
    f1.charge = 80.0;
    f1.isResting = false;
    f1.usbState = USB_STATES.OUTSIDE;
    f1.navActiveRoute = null;
    simInst.deserialize(raw);
    return f1.id;
  };

  const fidRef = setupOpenHall(simAiRef);
  const fidPly = setupOpenHall(simPlayerTest);
  simPlayerTest.setController(fidPly, 'local');

  // 被控精靈：前 20 ticks 水平飛行 (+X)，後 10 ticks 垂直爬升 (+Y)，共 30 ticks
  let totalHorizM = 0;
  let totalClimbM = 0;
  let prevP = { ...simPlayerTest.getFairyDetail(fidPly).pos };
  const chargeStart = simPlayerTest.getFairyDetail(fidPly).charge;

  for (let t = 0; t < 20; t++) {
    simPlayerTest.setPlayerMoveInput({ dx: 1.0, dy: 0.0, dz: 0.0 });
    simPlayerTest.stepFixedTicks(1);
    const curP = simPlayerTest.getFairyDetail(fidPly).pos;
    totalHorizM += Math.hypot(curP.x - prevP.x, curP.z - prevP.z);
    prevP = { ...curP };
  }
  for (let t = 0; t < 10; t++) {
    simPlayerTest.setPlayerMoveInput({ dx: 0.0, dy: 1.0, dz: 0.0 });
    simPlayerTest.stepFixedTicks(1);
    const curP = simPlayerTest.getFairyDetail(fidPly).pos;
    totalClimbM += Math.abs(curP.y - prevP.y);
    prevP = { ...curP };
  }
  const chargeEndPlayer = simPlayerTest.getFairyDetail(fidPly).charge;
  const totalDropPlayer = chargeStart - chargeEndPlayer;

  // AI 對照精靈：設定完全相同距離的兩段室內 navActiveRoute（前段水平 totalHorizM、後段爬升 totalClimbM），實際跑 30 ticks AI 引擎
  const rawRef = simAiRef.serialize();
  rawRef.simFairies[0].navSegIndex = 0;
  rawRef.simFairies[0].navActiveRoute = {
    cacheKey: 'test_ai_same_dist',
    fromKey: 'test:a',
    toKey: 'test:b',
    points3D: [
      { x: -12.0, y: 2.0, z: 0.0 },
      { x: -12.0 + totalHorizM, y: 2.0, z: 0.0 },
      { x: -12.0 + totalHorizM, y: 2.0 + totalClimbM + 0.5, z: 0.0 }, // 尾端留 0.5m 確保第 30 tick 整段都在爬升不提前停駐
    ],
    segIsClimb: [0, 1],
  };
  simAiRef.deserialize(rawRef);
  simAiRef.stepFixedTicks(30);

  const chargeEndAiSameDist = simAiRef.getFairyDetail(fidRef).charge;
  const totalDropAiSameDist = chargeStart - chargeEndAiSameDist;
  const relDiffPct =
    (Math.abs(totalDropPlayer - totalDropAiSameDist) / Math.max(1e-9, totalDropAiSameDist)) * 100;

  assert.ok(relDiffPct <= 1.0, `耗電誤差應 <= 1%，實際為 ${relDiffPct.toFixed(4)}%`);

  // 驗證 RESTING 不充電，以及 <25% 警告與 <10% 交還 AI GOING_HOME 不瞬移
  const rawRest = simPlayerTest.serialize();
  rawRest.simFairies[0].usbState = USB_STATES.RESTING;
  rawRest.simFairies[0].isResting = true;
  rawRest.simFairies[0].charge = 42.0;
  simPlayerTest.deserialize(rawRest);
  simPlayerTest.setController(fidPly, 'local');
  simPlayerTest.stepFixedTicks(50);
  assert.equal(
    Number(simPlayerTest.getFairyDetail(fidPly).charge.toFixed(4)),
    42.0,
    'RESTING 狀態不得充電亦不得耗電'
  );

  const rawLow = simPlayerTest.serialize();
  rawLow.simFairies[0].usbState = USB_STATES.OUTSIDE;
  rawLow.simFairies[0].isResting = false;
  rawLow.simFairies[0].charge = 8.5;
  rawLow.simFairies[0].pos = { x: 12.0, y: 1.2, z: -15.0 };
  simPlayerTest.deserialize(rawLow);
  simPlayerTest.setController(fidPly, 'local');
  const stLow = simPlayerTest.getPlayerControlStatus();
  assert.equal(stLow.lowBatteryWarn25, true, '<25% 應開啟充電提示');
  assert.equal(stLow.criticalBattery10, true, '<10% 應提供自動回桌機');
  const handOffRes = simPlayerTest.handOffControlledToAiGoingHome(fidPly);
  assert.equal(handOffRes.ok, true);
  assert.equal(simPlayerTest.getController(fidPly), null);
  const fAfterHandOff = simPlayerTest.getFairyDetail(fidPly);
  assert.equal(fAfterHandOff.usbState, USB_STATES.GOING_HOME);
  assert.equal(fAfterHandOff.pos.x, 12.0, '交還 AI GOING_HOME 不得瞬移');

  console.log(
    `✅ 2. 被控與同距離 AI 耗電一致性  : PASS（水平 ${totalHorizM.toFixed(2)}m + 爬升 ${totalClimbM.toFixed(2)}m，被控扣電 ${totalDropPlayer.toFixed(4)}% vs AI ${totalDropAiSameDist.toFixed(4)}%，誤差 = ${relDiffPct.toFixed(4)}% <= 1%）`
  );

  // ==================== 測試 3：200 組隨機位置＋隨機方向碰撞測試（無穿牆、無卡死）＋北門與 20 桌 USB 可達性 ====================
  const phys = createPlayerPhysicsEngine(worldMarkers.colliders, navJson);
  const solidCols = preprocessColliders(worldMarkers.colliders).filter((c) => c.category !== 'railing');
  const rand = createMulberry32(2026122403);

  // 先建立 200 個涵蓋室內各層、天井、大廳、2F 中庭與戶外環城步道的合法起點
  const testCases = [];
  const candidateHeights = [0.88, 1.35, 5.38, 9.88, 14.38];
  let guard = 0;
  while (testCases.length < 200 && guard < 20000) {
    guard += 1;
    const r = Math.sqrt(rand.next()) * 121.0;
    const theta = rand.next() * Math.PI * 2;
    const x = r * Math.cos(theta);
    const z = r * Math.sin(theta);
    const y = candidateHeights[Math.floor(rand.next() * candidateHeights.length)];
    const pt = { x, y, z };
    if (!phys.pointClearAtWorld(pt, FAIRY_COLLISION_RADIUS_M)) continue;

    const dirAng = rand.next() * Math.PI * 2;
    const dy = (rand.next() - 0.5) * 0.4;
    testCases.push({
      start: pt,
      dir: { x: Math.cos(dirAng), y: dy, z: Math.sin(dirAng) },
    });
  }
  assert.equal(testCases.length, 200, '應成功抽樣 200 組隨機合法起點');

  let wallPenetrationCount = 0;
  let stuckCount = 0;

  for (let i = 0; i < testCases.length; i++) {
    const tc = testCases[i];
    let cur = { ...tc.start };
    const stepLen = 0.36; // 相當於 6.0 m/s × 0.06s 單步位移

    // 連續朝隨機方向移動 25 步（含斜向撞牆滑動測試）
    for (let s = 0; s < 25; s++) {
      const prev = { ...cur };
      const res = phys.resolvePlayerMove3D(cur, {
        x: tc.dir.x * stepLen,
        y: tc.dir.y * 0.16,
        z: tc.dir.z * stepLen,
      });
      cur = res.pos;

      // 驗證不超出穹頂、不低於地面、不穿過任何實心牆體／桌機碰撞體
      const r3d = Math.hypot(cur.x, cur.y, cur.z);
      if (cur.y < 0.08 - 1e-5 || r3d > DOME_INNER_RADIUS_M + 1e-4) {
        wallPenetrationCount += 1;
      }
      for (let ci = 0; ci < solidCols.length; ci++) {
        if (segmentHitsCollider3D(prev, cur, solidCols[ci], FAIRY_COLLISION_RADIUS_M - 1e-4, 0.05)) {
          wallPenetrationCount += 1;
          break;
        }
      }
    }

    // 驗證未卡死：在終點測試 8 個水平方向，至少有 1 個方向可正常移動脫離 > 0.10m
    let maxEscapeMove = 0;
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const esc = phys.resolvePlayerMove3D(cur, {
        x: Math.cos(ang) * 0.25,
        y: 0,
        z: Math.sin(ang) * 0.25,
      });
      if (esc.horizMovedM > maxEscapeMove) maxEscapeMove = esc.horizMovedM;
    }
    if (maxEscapeMove < 0.10) {
      stuckCount += 1;
    }
  }

  assert.equal(wallPenetrationCount, 0, '200 組隨機碰撞測試穿牆數必須為 0');
  assert.equal(stuckCount, 0, '200 組隨機碰撞測試卡死數必須為 0');

  // 驗證北側維修門 F7 解鎖前後碰撞與最小可達距離
  phys.setNorthGateState({ revealed: false, opened: false });
  let pNorthPre = { x: -0.88, y: 0.88, z: -120.5 };
  for (let s = 0; s < 80; s++) {
    pNorthPre = phys.resolvePlayerMove3D(pNorthPre, { x: 0, y: 0, z: -0.05 }).pos;
  }
  const preF7BlockedDist = Math.hypot(
    pNorthPre.x - NORTH_GATE_COORDS.portWorld.x,
    pNorthPre.y - NORTH_GATE_COORDS.portWorld.y,
    pNorthPre.z - NORTH_GATE_COORDS.portWorld.z
  );
  assert.ok(preF7BlockedDist > 1.3, `F7 解鎖前北門區域應阻擋進入（實際止於距埠 ${preF7BlockedDist.toFixed(2)}m）`);

  phys.setNorthGateState({ revealed: true, opened: false });
  let pNorthPost = { x: -0.88, y: 0.88, z: -120.5 };
  for (let s = 0; s < 80; s++) {
    pNorthPost = phys.resolvePlayerMove3D(pNorthPost, { x: 0, y: 0, z: -0.05 }).pos;
  }
  const postF7MinDist = Math.hypot(
    pNorthPost.x - NORTH_GATE_COORDS.portWorld.x,
    pNorthPost.y - NORTH_GATE_COORDS.portWorld.y,
    pNorthPost.z - NORTH_GATE_COORDS.portWorld.z
  );
  assert.ok(
    postF7MinDist <= NORTH_GATE_INTERACT_RADIUS_M,
    `F7 解鎖後最小可達距離 ${postF7MinDist.toFixed(3)}m 應 <= 門檻 ${NORTH_GATE_INTERACT_RADIUS_M}m`
  );

  // 驗證抽樣 20 台桌機 USB 插孔在不穿過 collider_desk_N 下皆可達 <= 0.55m
  let sample20Pass = 0;
  let maxUsbDistSample20 = 0;
  for (let idx = 0; idx < worldMarkers.desks.length && sample20Pass < 20; idx += 9) {
    const d = worldMarkers.desks[idx];
    const usb = { x: d.usb[0], y: d.usb[1], z: d.usb[2] };
    // 由桌機前方走廊巡航高度上升至桌面高度上方靠近插孔
    const vx = d.front[0] - d.desk[0];
    const vz = d.front[2] - d.desk[2];
    const vl = Math.hypot(vx, vz) || 1;
    let p = { x: d.desk[0] + (vx / vl) * 1.1, y: usb.y + 0.16, z: d.desk[2] + (vz / vl) * 1.1 };
    for (let st = 0; st < 80; st++) {
      const dx = usb.x - p.x;
      const dy = usb.y + 0.08 - p.y;
      const dz = usb.z - p.z;
      const dl = Math.hypot(dx, dy, dz);
      if (dl < 1e-4) break;
      const step = Math.min(0.03, dl);
      p = phys.resolvePlayerMove3D(p, { x: (dx / dl) * step, y: (dy / dl) * step, z: (dz / dl) * step }).pos;
    }
    const dUsb = Math.hypot(p.x - usb.x, p.y - usb.y, p.z - usb.z);
    assert.ok(dUsb <= 0.55, `桌機 #${d.deskId} USB 可達距離 ${dUsb.toFixed(3)}m 應 <= 0.55m`);
    if (dUsb > maxUsbDistSample20) maxUsbDistSample20 = dUsb;
    sample20Pass += 1;
  }

  console.log(
    `✅ 3. 200 組隨機碰撞與可達性驗證  : PASS（穿牆數 = ${wallPenetrationCount}，卡死數 = ${stuckCount}；北門最小可達 = ${postF7MinDist.toFixed(3)}m <= ${NORTH_GATE_INTERACT_RADIUS_M}m；20 桌抽樣最大 USB 距離 = ${maxUsbDistSample20.toFixed(3)}m <= 0.55m）`
  );
  console.log('================================================================================');
}

main();
