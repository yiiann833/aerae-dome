// ==================== src/nav/simNav.js：分層 A*、淨空距離場多變體路徑、多樣化興趣點與快取規劃器 ====================
// 職責：
// 1. 載入 public/nav.json、碰撞體與 world_markers 設施標記（ring_rest、ring_bench、ring_planter、ring_sculpture、
//    court_*、窗邊觀景、2F 玻璃步橋、環形陽台社交圈、陽光槽位），確保所有錨點 100% 落在主連通可達網格上。
// 2. 路線多樣化（V0..V4 共 5 組變體）：
//    - 在導航網格淨空距離場 (clearanceM) 上產生不同橫向偏移（不貼牆、不死守中線）與微幅擺動
//    - 從 shaft_k 的 8 個均勻淨空方位角中挑選不同過井方位，以及不同步橋／欄杆飛越點／門洞
//    - 不同轉彎圓弧半徑 (0.30m..0.92m)，所有變體嚴格限制長度 <= 最短路徑 V0 的 1.30 倍，且 100% 通過碰撞驗證
// 3. 快取鍵納入變體編號 |V0..V4 並設容量上限（MAX_ROUTE_CACHE_ENTRIES），預熱後維持單幀冷算 A* 上限 3 筆。

import {
  NAV_CONSTANTS,
  hydrateNavRuntime,
  snapToNearestUnblockedRC,
  astarGrid2D,
  smoothPathOnGrid3D,
  offsetPolylineOnClearanceField3D,
  roundPolylineCorners3D,
  gridRCToWorldXZ,
  segmentClearOfColliders3D,
} from './navCore.js';
import {
  USB_FRONT_HOVER_OFFSET_M,
  FLOOR_CRUISE_OFFSET_M,
  SHAFT_RAIL_HOP_OFFSET_M,
  COURTYARD_RAIL_HOP_Y_M,
  NAV_CORNER_ROUND_RADIUS_M,
  BALCONY_SOCIAL_RADIUS_M,
  BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG,
  BALCONY_SOCIAL_SLOT_COUNT,
  BALCONY_SOCIAL_HEIGHT_OFFSETS_M,
  COURTYARD_SUN_HEIGHT_OFFSETS_M,
  PREWARM_ROUTES_ON_INIT,
  MAX_COLD_ASTAR_PER_FRAME,
  ROUTE_VARIANT_COUNT,
  MAX_ROUTE_LENGTH_RATIO,
  MAX_ROUTE_CACHE_ENTRIES,
  SHAFT_EIGHT_CLEAR_ANGLES_DEG,
} from '../sim/config.js';
import {
  CONFIG,
  clamp,
  getChargeDrainMultiplier,
  getEffectiveMoveSpeedMultiplier,
  getLobeCenterXZ,
} from '../sim/rules.js';
import { getFairyCruiseHeightOffsetM } from '../sim/personality.js';

// 5 組確定性路線變體設定（V0 為最短路徑基準；V1..V4 具不同淨空帶偏移、過 shaft 方位、進出點與轉角半徑）
const VARIANT_PROFILES = Object.freeze([
  Object.freeze({
    id: 0,
    portalRank: 0,
    doorRank: 0,
    hopRank: 0,
    lateralOffsetM: 0.0,
    weaveAmpM: 0.0,
    cornerRadiusM: NAV_CORNER_ROUND_RADIUS_M, // 0.45m
    astarCost: null,
  }),
  Object.freeze({
    id: 1,
    portalRank: 1,
    doorRank: 0,
    hopRank: 0,
    lateralOffsetM: -0.46,
    weaveAmpM: 0.0,
    cornerRadiusM: 0.30,
    astarCost: Object.freeze({
      preferredClearanceM: 0.95,
      clearanceWeight: 0.08,
      sideBiasSign: -1,
      sideBiasWeight: 0.055,
    }),
  }),
  Object.freeze({
    id: 2,
    portalRank: 2,
    doorRank: 0,
    hopRank: 1,
    lateralOffsetM: 0.46,
    weaveAmpM: 0.0,
    cornerRadiusM: 0.78,
    astarCost: Object.freeze({
      preferredClearanceM: 1.05,
      clearanceWeight: 0.08,
      sideBiasSign: 1,
      sideBiasWeight: 0.055,
    }),
  }),
  Object.freeze({
    id: 3,
    portalRank: 3,
    doorRank: 1,
    hopRank: 0,
    lateralOffsetM: -0.20,
    weaveAmpM: 0.36,
    cornerRadiusM: 0.60,
    astarCost: Object.freeze({
      preferredClearanceM: 1.25,
      clearanceWeight: 0.10,
      sideBiasSign: -1,
      sideBiasWeight: 0.035,
    }),
  }),
  Object.freeze({
    id: 4,
    portalRank: 1,
    doorRank: 1,
    hopRank: 1,
    lateralOffsetM: 0.62,
    weaveAmpM: 0.24,
    cornerRadiusM: 0.92,
    astarCost: Object.freeze({
      preferredClearanceM: 0.88,
      clearanceWeight: 0.11,
      sideBiasSign: 1,
      sideBiasWeight: 0.07,
    }),
  }),
]);

const EIGHT_SHAFT_DEG_SET = new Set(SHAFT_EIGHT_CLEAR_ANGLES_DEG);

function appendPts(dst, src) {
  for (let i = 0; i < src.length; i++) {
    const p = src[i];
    if (dst.length > 0) {
      const last = dst[dst.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) < 1e-4) {
        continue;
      }
    }
    dst.push({ x: p.x, y: p.y, z: p.z });
  }
}

function buildShaftHopPoints(portal, fromFloorIdx, toFloorIdx, floors) {
  if (fromFloorIdx === toFloorIdx) return [];
  const yFrom = floors[fromFloorIdx];
  const yTo = floors[toFloorIdx];
  const cFrom = yFrom + FLOOR_CRUISE_OFFSET_M;
  const cTo = yTo + FLOOR_CRUISE_OFFSET_M;
  const balc = portal.balconyXZ;
  const shaft = portal.shaftXZ;

  const pts = [{ x: balc[0], y: cFrom, z: balc[1] }];
  if (fromFloorIdx > 0) {
    const hopFrom = yFrom + SHAFT_RAIL_HOP_OFFSET_M;
    pts.push({ x: balc[0], y: hopFrom, z: balc[1] });
    pts.push({ x: shaft[0], y: hopFrom, z: shaft[1] });
  } else {
    pts.push({ x: shaft[0], y: cFrom, z: shaft[1] });
  }

  if (toFloorIdx > 0) {
    const hopTo = yTo + SHAFT_RAIL_HOP_OFFSET_M;
    pts.push({ x: shaft[0], y: hopTo, z: shaft[1] });
    pts.push({ x: balc[0], y: hopTo, z: balc[1] });
    pts.push({ x: balc[0], y: cTo, z: balc[1] });
  } else {
    pts.push({ x: shaft[0], y: cTo, z: shaft[1] });
    pts.push({ x: balc[0], y: cTo, z: balc[1] });
  }
  return pts;
}

function buildCourtyardRailHopPoints(hopPortal, direction, floors) {
  const cY1 = floors[1] + FLOOR_CRUISE_OFFSET_M;
  const cY0 = floors[0] + FLOOR_CRUISE_OFFSET_M;
  const hopY = hopPortal.hopY || COURTYARD_RAIL_HOP_Y_M;
  const inXZ = hopPortal.courtyardXZ;
  const outXZ = hopPortal.groundXZ;

  if (direction === 'down') {
    return [
      { x: inXZ[0], y: cY1, z: inXZ[1] },
      { x: inXZ[0], y: hopY, z: inXZ[1] },
      { x: outXZ[0], y: hopY, z: outXZ[1] },
      { x: outXZ[0], y: cY0, z: outXZ[1] },
    ];
  }
  return [
    { x: outXZ[0], y: cY0, z: outXZ[1] },
    { x: outXZ[0], y: hopY, z: outXZ[1] },
    { x: inXZ[0], y: hopY, z: inXZ[1] },
    { x: inXZ[0], y: cY1, z: inXZ[1] },
  ];
}

function reverseCompiledRoute(revCacheKey, fromKey, toKey, forwardRoute) {
  const revPts = [...forwardRoute.points3D].reverse().map((p) => ({ x: p.x, y: p.y, z: p.z }));
  return Object.freeze({
    cacheKey: revCacheKey,
    fromKey,
    toKey,
    variantId: forwardRoute.variantId ?? 0,
    basePairKey: forwardRoute.basePairKey || null,
    shaftAngleDeg: forwardRoute.shaftAngleDeg ?? null,
    points3D: revPts,
    segLen: [...forwardRoute.segLen].reverse(),
    segHoriz: [...forwardRoute.segHoriz].reverse(),
    segVert: [...forwardRoute.segVert].reverse(),
    segIsClimb: [...forwardRoute.segIsClimb].reverse(),
    pathLengthM: forwardRoute.pathLengthM,
    horizontalLengthM: forwardRoute.horizontalLengthM,
    verticalLengthM: forwardRoute.verticalLengthM,
  });
}

function compileAlreadySafePoints(cacheKey, fromKey, toKey, rawPts, meta = null) {
  const cleaned = [];
  appendPts(cleaned, rawPts);
  const nSeg = Math.max(0, cleaned.length - 1);
  const segLen = new Array(nSeg);
  const segHoriz = new Array(nSeg);
  const segVert = new Array(nSeg);
  const segIsClimb = new Array(nSeg);

  let totalM = 0;
  let horizM = 0;
  let vertM = 0;
  for (let i = 0; i < nSeg; i++) {
    const a = cleaned[i];
    const b = cleaned[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const l3 = Math.hypot(dx, dy, dz);
    const lxz = Math.hypot(dx, dz);
    const ly = Math.abs(dy);
    segLen[i] = l3;
    segHoriz[i] = lxz;
    segVert[i] = ly;
    // 僅顯著垂直升降段（如 shaft_k 或飛越欄杆，垂直斜率 > 0.35 且 > 0.28m）計為爬升；輕微高度層偏移屬水平巡航
    segIsClimb[i] = ly > 0.35 * Math.max(1e-5, l3) && ly > 0.28 ? 1 : 0;
    totalM += l3;
    horizM += lxz;
    vertM += ly;
  }

  return Object.freeze({
    cacheKey,
    fromKey,
    toKey,
    variantId: meta?.variantId ?? 0,
    basePairKey: meta?.basePairKey || null,
    shaftAngleDeg: meta?.shaftAngleDeg ?? null,
    points3D: cleaned,
    segLen,
    segHoriz,
    segVert,
    segIsClimb,
    pathLengthM: Number(totalM.toFixed(3)),
    horizontalLengthM: Number(horizM.toFixed(3)),
    verticalLengthM: Number(vertM.toFixed(3)),
  });
}

function finalizeCompiledRoute(
  cacheKey,
  fromKey,
  toKey,
  rawPts,
  navRuntime,
  ignoreNames,
  cornerRadiusM = NAV_CORNER_ROUND_RADIUS_M,
  meta = null
) {
  const rounded = roundPolylineCorners3D(rawPts, navRuntime.collidersByFloor, navRuntime.floors, {
    cornerRadiusM,
    fairyRadiusM: navRuntime.meta?.fairyRadiusM ?? NAV_CONSTANTS.FAIRY_RADIUS_M,
    ignoreNames,
    arcSubdivisions: 3,
  });

  return compileAlreadySafePoints(cacheKey, fromKey, toKey, rounded, meta);
}

/**
 * 計算任意路徑對某隻精靈在目前 WORLD_DISTANCE_SCALE 下的預估時間與預估耗電（純回報給規則層，不扣電）
 */
export function estimateRouteCostForFairy(route, fairy, worldDistanceScale, cfg = CONFIG) {
  if (!route) {
    return {
      pathLengthM: 0,
      horizontalLengthM: 0,
      verticalLengthM: 0,
      estimatedTimeSec: 0,
      estimatedDrainPct: 0,
    };
  }
  const speedMult = Math.max(0.25, getEffectiveMoveSpeedMultiplier(fairy, cfg) || 1.0);
  const drainMult = getChargeDrainMultiplier(fairy, cfg);

  const hSpeedMps = ((cfg.moveSpeed / 100.0) * speedMult) / worldDistanceScale;
  const vSpeedMps = ((cfg.climbSpeed / 100.0) * speedMult) / worldDistanceScale;

  let horizDistM = 0;
  let climbDistM = 0;
  for (let i = 0; i < route.segLen.length; i++) {
    if (route.segIsClimb[i]) {
      climbDistM += route.segLen[i];
    } else {
      horizDistM += route.segLen[i];
    }
  }

  const timeSec = horizDistM / hSpeedMps + climbDistM / vSpeedMps;
  const walkDrain =
    (horizDistM * worldDistanceScale * 100.0 * cfg.walkCostPerUnit +
      climbDistM * worldDistanceScale * 100.0 * cfg.walkCostPerUnit * cfg.climbCostMultiplier) *
    drainMult;
  const idleDrain = timeSec * cfg.idleDrainPerSecond * drainMult;

  return {
    pathLengthM: route.pathLengthM,
    horizontalLengthM: route.horizontalLengthM,
    verticalLengthM: route.verticalLengthM,
    estimatedTimeSec: Number(timeSec.toFixed(2)),
    estimatedDrainPct: Number((walkDrain + idleDrain).toFixed(3)),
  };
}

function inferSectorOrNotchFromXZ(x, z) {
  let phiDeg = (Math.atan2(x, -z) * 180.0) / Math.PI;
  if (phiDeg < 0) phiDeg += 360.0;
  // 凹口 n=1..6 中心在 0°, 60°, 120°, 180°, 240°, 300°
  const notch = (Math.round(phiDeg / 60.0) % 6) + 1;
  // 扇區 sec=1..6 涵蓋 [0..60), [60..120), ...
  const sector = Math.min(6, Math.floor(phiDeg / 60.0) + 1);
  return { notch, sector };
}

export function createSimNavigationPlanner(
  navJson,
  rawColliders = [],
  {
    prewarmOnInit = PREWARM_ROUTES_ON_INIT,
    maxColdAstarPerFrame = MAX_COLD_ASTAR_PER_FRAME,
    ringProps = [],
    courtProps = [],
  } = {}
) {
  if (!navJson || !navJson.coarseGrids || !navJson.deskFineGrids) {
    return null;
  }

  const navRuntime = hydrateNavRuntime(navJson, rawColliders);
  const floors = navRuntime.floors;
  const fairyRadius = navRuntime.meta?.fairyRadiusM ?? NAV_CONSTANTS.FAIRY_RADIUS_M;

  // ==================== 1. 建立固定命名錨點索引表（涵蓋所有既有標記與興趣點） ====================
  const anchors = new Map();
  const favoriteCandidatePool = [];

  // (a) 192 台桌機錨點
  for (const [deskId, dg] of navRuntime.deskFineGridsById.entries()) {
    const ux = dg.frontPos[0] - dg.usbPos[0];
    const uz = dg.frontPos[2] - dg.usbPos[2];
    const uLen = Math.hypot(ux, uz) || 1.0;
    const fx = ux / uLen;
    const fz = uz / uLen;
    const cruiseY = floors[dg.floorIndex] + FLOOR_CRUISE_OFFSET_M;
    const hoverFrontX = dg.usbPos[0] + fx * USB_FRONT_HOVER_OFFSET_M;
    const hoverFrontZ = dg.usbPos[2] + fz * USB_FRONT_HOVER_OFFSET_M;

    const key = `desk:${deskId}`;
    anchors.set(key, {
      key,
      kind: 'desk',
      category: 'desk',
      deskId,
      lobe: dg.lobe,
      floor: dg.floor,
      floorIndex: dg.floorIndex,
      layerKey: `floor_${dg.floorIndex}`,
      groupId: null,
      groupBaseKey: key,
      slotIndex: 0,
      pos: { x: hoverFrontX, y: cruiseY, z: hoverFrontZ },
      cruisePos: { x: hoverFrontX, y: cruiseY, z: hoverFrontZ },
      dockXZ: { x: dg.dockPos[0], z: dg.dockPos[2] },
      frontXZ: { x: dg.frontPos[0], z: dg.frontPos[2] },
    });
  }

  // (b) 1F 地面陽光槽位
  const groundSunByLobe = new Map();
  for (let k = 1; k <= 6; k++) {
    const gd = navRuntime.portals.groundDoors.find((d) => d.lobe === k);
    let rawList = (navRuntime.sunTargets.ground || []).filter((t) => t.lobe === k);
    if (rawList.length === 0 && gd) {
      rawList = [...(navRuntime.sunTargets.ground || [])]
        .map((t) => ({
          t,
          d2: (t.position[0] - gd.outdoorXZ[0]) ** 2 + (t.position[2] - gd.outdoorXZ[1]) ** 2,
        }))
        .sort((a, b) => a.d2 - b.d2)
        .slice(0, 8)
        .map((x) => x.t);
    }

    const groupId = `sun_g_grp_${k}`;
    const baseKey = `sun_g:${k}_0`;
    const keys = [];
    rawList.forEach((st, idx) => {
      const key = `sun_g:${k}_${idx}`;
      const hOff =
        st.heightOffsetM !== undefined
          ? Number(st.heightOffsetM)
          : COURTYARD_SUN_HEIGHT_OFFSETS_M[idx % COURTYARD_SUN_HEIGHT_OFFSETS_M.length] || 0;
      const baseCruiseY = floors[0] + FLOOR_CRUISE_OFFSET_M;
      keys.push(key);
      anchors.set(key, {
        key,
        kind: 'sun_ground',
        category: 'sun_slot',
        lobe: k,
        floor: 1,
        floorIndex: 0,
        layerKey: 'outdoor_ground',
        groupId,
        groupBaseKey: baseKey,
        slotIndex: idx,
        pos: { x: st.position[0], y: baseCruiseY + hOff, z: st.position[2] },
        cruisePos: { x: st.position[0], y: baseCruiseY, z: st.position[2] },
      });
      if (idx < 2) {
        favoriteCandidatePool.push({ key, category: 'sun_slot', lobe: k, floor: 1 });
      }
    });
    groundSunByLobe.set(k, keys);
  }

  // (c) 2F 戶外中庭陽光槽位
  const courtyardSunGroups = new Map();
  for (const ctSpot of navRuntime.sunTargets.courtyards || []) {
    const grp = ctSpot.groupKey || `ct${ctSpot.courtyard}_l${ctSpot.lobe}_${ctSpot.bridgeExit}`;
    if (!courtyardSunGroups.has(grp)) {
      courtyardSunGroups.set(grp, []);
    }
    courtyardSunGroups.get(grp).push(ctSpot);
  }

  for (const [grp, spots] of courtyardSunGroups.entries()) {
    spots.sort((a, b) => (a.slotIndex ?? 0) - (b.slotIndex ?? 0));
    const baseKey = `sun_ct:${grp}_0`;
    const baseCruiseY = floors[1] + FLOOR_CRUISE_OFFSET_M;
    let cxSum = 0;
    let czSum = 0;
    spots.forEach((s) => {
      cxSum += s.position[0];
      czSum += s.position[2];
    });
    const clusterCenter = spots.length > 0
      ? { x: cxSum / spots.length, z: czSum / spots.length }
      : null;

    spots.forEach((ctSpot, idx) => {
      const key = `sun_ct:${grp}_${idx}`;
      const hOff =
        ctSpot.heightOffsetM !== undefined
          ? Number(ctSpot.heightOffsetM)
          : COURTYARD_SUN_HEIGHT_OFFSETS_M[idx % COURTYARD_SUN_HEIGHT_OFFSETS_M.length] || 0;
      anchors.set(key, {
        key,
        kind: 'sun_courtyard',
        category: 'sun_slot',
        lobe: ctSpot.lobe,
        courtyard: ctSpot.courtyard,
        notch: ctSpot.courtyard,
        floor: 2,
        floorIndex: 1,
        layerKey: 'floor_1',
        groupId: `sun_ct_grp_${grp}`,
        groupBaseKey: baseKey,
        slotIndex: idx,
        clusterCenter,
        pos: { x: ctSpot.position[0], y: baseCruiseY + hOff, z: ctSpot.position[2] },
        cruisePos: { x: ctSpot.position[0], y: baseCruiseY, z: ctSpot.position[2] },
      });
      if (idx < 2) {
        favoriteCandidatePool.push({
          key,
          category: 'sun_slot',
          lobe: ctSpot.lobe,
          notch: ctSpot.courtyard,
          floor: 2,
        });
      }
    });
  }

  const courtyardSunByLobe = new Map();
  const courtyardSunBaseKeysByLobe = new Map();
  for (let k = 1; k <= 6; k++) {
    const bridges = navRuntime.portals.courtyardBridges.filter((b) => b.lobe === k);
    const connectedExitNames = new Set(bridges.map((b) => b.exitName));
    const connectedCourtyards = new Set(bridges.map((b) => b.courtyard));

    const ownBridgeKeys = [];
    const ownBaseKeys = [];
    const neighborBridgeKeys = [];
    const neighborBaseKeys = [];

    for (const [grp, spots] of courtyardSunGroups.entries()) {
      const s0 = spots[0];
      if (!s0) continue;
      const isOwnBridge = s0.lobe === k || connectedExitNames.has(s0.bridgeExit);
      const isSameCourtyard = connectedCourtyards.has(s0.courtyard);
      if (!isOwnBridge && !isSameCourtyard) continue;

      const bKey = `sun_ct:${grp}_0`;
      if (isOwnBridge) ownBaseKeys.push(bKey);
      else neighborBaseKeys.push(bKey);

      spots.forEach((_, idx) => {
        const kStr = `sun_ct:${grp}_${idx}`;
        if (isOwnBridge) ownBridgeKeys.push(kStr);
        else neighborBridgeKeys.push(kStr);
      });
    }

    courtyardSunByLobe.set(k, [...ownBridgeKeys, ...neighborBridgeKeys]);
    courtyardSunBaseKeysByLobe.set(k, [...ownBaseKeys, ...neighborBaseKeys]);
  }

  // (d) 每座屋每層環形陽台社交圈（6 × 4 = 24 處）：
  //     將 8 個槽位排成半徑 0.265m 的小圓圈（任意兩槽水平距離 <= 0.53m < 0.60m 社交距離，相鄰間距 ~0.20–0.28m + 高度錯層），
  //     讓幾隻精靈自然聚成面向圓心的小圈並穩定累積共處時數！
  const socialSlotsByLobeAndFloor = new Map();
  {
    const ringR = 0.265;
    for (let k = 1; k <= 6; k++) {
      const c = getLobeCenterXZ(k);
      for (let floorIdx = 0; floorIdx < 4; floorIdx++) {
        const floorNum = floorIdx + 1;
        const yf = floors[floorIdx];
        const baseCruiseY = yf + FLOOR_CRUISE_OFFSET_M;
        const deg = BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG[floorIdx] ?? 0;
        const sPhi = c.phiRad + (deg * Math.PI) / 180.0;
        const rCenter = BALCONY_SOCIAL_RADIUS_M;
        const hubX = c.x + rCenter * Math.sin(sPhi);
        const hubZ = c.z - rCenter * Math.cos(sPhi);
        const clusterCenter = { x: hubX, z: hubZ };

        const lfKey = `${k}_${floorNum}`;
        const groupId = `social_grp_${lfKey}`;
        const baseKey = `social:${lfKey}_0`;
        const keys = [];

        for (let s = 0; s < BALCONY_SOCIAL_SLOT_COUNT; s++) {
          const ang = (s / BALCONY_SOCIAL_SLOT_COUNT) * Math.PI * 2.0;
          const rad = s === 0 ? ringR * 0.88 : ringR;
          const sx = hubX + Math.cos(ang) * rad;
          const sz = hubZ + Math.sin(ang) * rad;
          const hOff = BALCONY_SOCIAL_HEIGHT_OFFSETS_M[s % BALCONY_SOCIAL_HEIGHT_OFFSETS_M.length] || 0;

          const key = `social:${lfKey}_${s}`;
          keys.push(key);
          anchors.set(key, {
            key,
            kind: 'social_hub',
            category: 'balcony',
            lobe: k,
            floor: floorNum,
            floorIndex: floorIdx,
            layerKey: `floor_${floorIdx}`,
            groupId,
            groupBaseKey: baseKey,
            slotIndex: s,
            clusterCenter,
            pos: { x: sx, y: baseCruiseY + hOff, z: sz },
            cruisePos: { x: sx, y: baseCruiseY, z: sz },
          });
        }
        socialSlotsByLobeAndFloor.set(lfKey, keys);
      }
    }
  }

  // (e) 室內窗邊觀景錨點 window:{lobe}_{floor}_{0|1}（每座屋每層 2 處弧形玻璃外牆旁觀景窗，sdfFlower2D <= 0 屬室內）
  const windowKeysByLobeFloor = new Map();
  for (let k = 1; k <= 6; k++) {
    const c = getLobeCenterXZ(k);
    for (let floorIdx = 0; floorIdx < 4; floorIdx++) {
      const floorNum = floorIdx + 1;
      const layerKey = `floor_${floorIdx}`;
      const grid = navRuntime.coarseGrids[layerKey];
      if (!grid) continue;
      const baseCruiseY = floors[floorIdx] + FLOOR_CRUISE_OFFSET_M + 0.12;
      const lfKey = `${k}_${floorNum}`;
      const keys = [];
      // 取 j=0 外向觀景窗 (±4.6°) 與 j=4/8 側向觀景窗 (120° / 240°)，貼近玻璃外牆內側 r=20.4m
      const candDegs = floorIdx === 0 ? [3.8, 120.0, 240.0] : [-4.8, 4.8, 120.0];
      for (let wi = 0; wi < candDegs.length && keys.length < 2; wi++) {
        const wPhi = c.phiRad + (candDegs[wi] * Math.PI) / 180.0;
        const rawX = c.x + 20.4 * Math.sin(wPhi);
        const rawZ = c.z - 20.4 * Math.cos(wPhi);
        const rc = snapToNearestUnblockedRC(grid, rawX, rawZ, 5, grid.reachableMask);
        if (!rc) continue;
        const xz = gridRCToWorldXZ(grid, rc.row, rc.col);
        const key = `window:${k}_${floorNum}_${keys.length}`;
        anchors.set(key, {
          key,
          kind: 'window',
          category: 'window',
          lobe: k,
          floor: floorNum,
          floorIndex: floorIdx,
          layerKey,
          groupId: null,
          groupBaseKey: key,
          slotIndex: keys.length,
          lookYaw: wPhi, // 面向窗外風景
          pos: { x: xz.x, y: baseCruiseY, z: xz.z },
          cruisePos: { x: xz.x, y: floors[floorIdx] + FLOOR_CRUISE_OFFSET_M, z: xz.z },
        });
        keys.push(key);
        favoriteCandidatePool.push({ key, category: 'window', lobe: k, floor: floorNum });
      }
      windowKeysByLobeFloor.set(lfKey, keys);
    }
  }

  // (f) 2F 玻璃步橋觀景錨點 bridge:{lobe}_{idx}（共 12 座步橋中段）
  const bridgeKeysByLobe = new Map();
  {
    const f1Grid = navRuntime.coarseGrids.floor_1;
    const baseCruiseY = floors[1] + FLOOR_CRUISE_OFFSET_M + 0.08;
    for (let k = 1; k <= 6; k++) {
      const bridges = navRuntime.portals.courtyardBridges.filter((b) => b.lobe === k);
      const keys = [];
      bridges.forEach((br, idx) => {
        if (!f1Grid) return;
        const mx = 0.5 * (br.doorXZ[0] + br.exitXZ[0]);
        const mz = 0.5 * (br.doorXZ[1] + br.exitXZ[1]);
        const rc = snapToNearestUnblockedRC(f1Grid, mx, mz, 4, f1Grid.reachableMask);
        if (!rc) return;
        const xz = gridRCToWorldXZ(f1Grid, rc.row, rc.col);
        const suffix = idx === 0 ? 'a' : 'b';
        const key = `bridge:${k}_${suffix}`;
        anchors.set(key, {
          key,
          kind: 'glass_bridge',
          category: 'glass_bridge',
          lobe: k,
          courtyard: br.courtyard,
          notch: br.courtyard,
          floor: 2,
          floorIndex: 1,
          layerKey: 'floor_1',
          groupId: null,
          groupBaseKey: key,
          slotIndex: 0,
          pos: { x: xz.x, y: baseCruiseY, z: xz.z },
          cruisePos: { x: xz.x, y: floors[1] + FLOOR_CRUISE_OFFSET_M, z: xz.z },
        });
        keys.push(key);
        favoriteCandidatePool.push({
          key,
          category: 'glass_bridge',
          lobe: k,
          notch: br.courtyard,
          floor: 2,
        });
      });
      bridgeKeysByLobe.set(k, keys);
    }
  }

  // (g) y=0 環城步道與凹口花園標記錨點（優先掛載真實 world_markers.json 的 ring_rest / ring_bench / ring_planter /
  //     ring_sculpture / court_*，同時保留 navRuntime.leisureTargets 並確保全部通過 outdoor_ground 主連通遮罩）
  const outGrid = navRuntime.coarseGrids.outdoor_ground;
  const leisureKeysByLobe = new Map([[1, []], [2, []], [3, []], [4, []], [5, []], [6, []]]);
  const outdoorAnchorsByCategory = new Map();

  const registerGroundPoiAnchor = ({ key, kind, category, rawX, rawZ, hoverYOffset = 0.0, notch, sector, propName = null }) => {
    if (!outGrid || anchors.has(key)) return false;
    const rc = snapToNearestUnblockedRC(outGrid, rawX, rawZ, 6, outGrid.reachableMask);
    if (!rc) return false;
    const xz = gridRCToWorldXZ(outGrid, rc.row, rc.col);
    const y0Cruise = floors[0] + FLOOR_CRUISE_OFFSET_M;
    const inferred = inferSectorOrNotchFromXZ(xz.x, xz.z);
    const effNotch = notch || inferred.notch;
    const effSector = sector || inferred.sector;

    anchors.set(key, {
      key,
      kind,
      category,
      propName,
      notch: effNotch,
      sector: effSector,
      floor: 1,
      floorIndex: 0,
      layerKey: 'outdoor_ground',
      groupId: null,
      groupBaseKey: key,
      slotIndex: 0,
      interestOriginXZ: { x: rawX, z: rawZ },
      pos: { x: xz.x, y: y0Cruise + hoverYOffset, z: xz.z },
      cruisePos: { x: xz.x, y: y0Cruise, z: xz.z },
    });

    if (!outdoorAnchorsByCategory.has(category)) {
      outdoorAnchorsByCategory.set(category, []);
    }
    outdoorAnchorsByCategory.get(category).push(key);
    favoriteCandidatePool.push({
      key,
      category,
      notch: effNotch,
      sector: effSector,
      floor: 1,
    });

    // 將該點掛入相鄰兩座圓形屋的日常可達閒晃清單
    for (let k = 1; k <= 6; k++) {
      const adjNotchA = k;
      const adjNotchB = (k % 6) + 1;
      if (effNotch === adjNotchA || effNotch === adjNotchB || effSector === adjNotchA || effSector === adjNotchB) {
        leisureKeysByLobe.get(k).push(key);
      }
    }
    return true;
  };

  // 1) 載入真實 ring_props（ring_rest、ring_bench、ring_planter、ring_sculpture）
  const validRingCatMap = {
    rest: { cat: 'ring_rest', hoverOff: 0.14 },
    bench: { cat: 'ring_bench', hoverOff: 0.12 },
    planter: { cat: 'ring_planter', hoverOff: 0.20 },
    sculpture: { cat: 'ring_sculpture', hoverOff: 0.30 },
  };
  if (Array.isArray(ringProps) && ringProps.length > 0) {
    for (let i = 0; i < ringProps.length; i++) {
      const rp = ringProps[i];
      const spec = validRingCatMap[rp?.category];
      if (!spec || !Array.isArray(rp.position)) continue;
      registerGroundPoiAnchor({
        key: `${spec.cat}:${rp.name}`,
        kind: spec.cat,
        category: spec.cat,
        rawX: Number(rp.position[0]),
        rawZ: Number(rp.position[2]),
        hoverYOffset: spec.hoverOff,
        sector: Number(rp.sector) || undefined,
        propName: rp.name,
      });
    }
  }

  // 2) 載入真實 court_props（court_bed -> court_garden；court_bench / court_sculpture / court_pergola -> court_prop）
  if (Array.isArray(courtProps) && courtProps.length > 0) {
    for (let i = 0; i < courtProps.length; i++) {
      const cp = courtProps[i];
      if (!cp || !Array.isArray(cp.position)) continue;
      if (cp.category === 'bed') {
        registerGroundPoiAnchor({
          key: `court_garden:${cp.name}`,
          kind: 'court_garden',
          category: 'court_garden',
          rawX: Number(cp.position[0]),
          rawZ: Number(cp.position[2]),
          hoverYOffset: 0.08,
          notch: Number(cp.notch) || undefined,
          propName: cp.name,
        });
      } else if (cp.category === 'bench' || cp.category === 'sculpture' || cp.category === 'pergola') {
        registerGroundPoiAnchor({
          key: `court_prop:${cp.name}`,
          kind: 'court_prop',
          category: 'court_prop',
          rawX: Number(cp.position[0]),
          rawZ: Number(cp.position[2]),
          hoverYOffset: cp.category === 'pergola' ? 0.32 : 0.18,
          notch: Number(cp.notch) || undefined,
          propName: cp.name,
        });
      }
    }
  }

  // 3) 保留 nav.json 內建之 garden:* 與 ring:*（若未傳入 ringProps/courtProps 則自動補齊各類別標籤）
  const hasRealRingProps = (outdoorAnchorsByCategory.get('ring_rest')?.length || 0) > 0;
  const fallbackRingCats = ['ring_rest', 'ring_bench', 'ring_planter', 'ring_sculpture'];
  (navRuntime.leisureTargets?.notchGardens || []).forEach((g, idx) => {
    const cat = !courtProps?.length && idx % 2 === 1 ? 'court_prop' : 'court_garden';
    registerGroundPoiAnchor({
      key: `garden:${g.id}`,
      kind: 'garden',
      category: cat,
      rawX: g.position[0],
      rawZ: g.position[2],
      hoverYOffset: 0.04,
      notch: g.notch,
    });
  });
  (navRuntime.leisureTargets?.ringWalk || []).forEach((rw, idx) => {
    const cat = hasRealRingProps ? 'ring_walk' : fallbackRingCats[idx % fallbackRingCats.length];
    registerGroundPoiAnchor({
      key: `ring:${rw.id}`,
      kind: 'ring_walk',
      category: cat,
      rawX: rw.position[0],
      rawZ: rw.position[2],
      hoverYOffset: 0.05,
      sector: rw.sector,
    });
  });

  // 建立同層鄰近興趣點連結表（供「沿著感興趣的物件移動」行為 O(1) 查詢）
  const nearbyAlongLinks = new Map();
  {
    const poiList = [];
    for (const anc of anchors.values()) {
      if (anc.kind === 'desk' || anc.kind === 'social_hub') continue;
      if (anc.slotIndex > 0) continue;
      poiList.push(anc);
    }
    for (let i = 0; i < poiList.length; i++) {
      const a = poiList[i];
      const near = [];
      for (let j = 0; j < poiList.length; j++) {
        if (i === j) continue;
        const b = poiList[j];
        if (a.layerKey !== b.layerKey) continue;
        const d = Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
        if (d >= 2.2 && d <= 18.5) {
          near.push({ key: b.key, d });
        }
      }
      near.sort((x, y) => x.d - y.d);
      if (near.length > 0) {
        nearbyAlongLinks.set(a.key, near.slice(0, 4).map((n) => n.key));
      }
    }
  }

  // ==================== 2. 底層網格 A*（含淨空距離場車道變體）、連接器與單幀冷算佇列 ====================
  // 雙層有界快取：baseRouteCache 保存真實執行過 A* 的群組基準路徑（絕不被槽位微調項目擠出），
  // slotRouteCache 保存 O(1) 端點微調的多槽位變體路徑（O(1) FIFO 淘汰，零線性掃描開銷）
  const baseRouteCache = new Map();
  const pinnedBaseKeys = new Set(); // 啟動預熱之核心路徑（desk ↔ sun / balcony_social ~1908 筆）永久保留
  const slotRouteCache = new Map();
  const outdoorSegCache = new Map();
  const MAX_BASE_CACHE_ENTRIES = 8000;
  const MAX_SLOT_CACHE_ENTRIES = 4000;
  const MAX_OUTDOOR_SEG_CACHE = 4000;
  const MAX_DYNAMIC_WARMED_PAIRS = 4000;
  const deskExitCache = new Map();
  const dynamicWarmedPairs = [];
  const dynamicWarmedSet = new Set();

  let cacheHits = 0;
  let cacheMisses = 0;
  let prewarmedRouteCount = 0;
  let isPrewarmComplete = false;

  let coldBudgetCap = Math.max(1, Number(maxColdAstarPerFrame) || MAX_COLD_ASTAR_PER_FRAME);
  let coldThrottleActive = false;
  let coldComputedInCurrentFrame = 0;
  let maxColdComputedInAnyFrame = 0;
  let queuedColdRequestsTotal = 0;
  const pendingColdQueue = [];
  const pendingColdKeySet = new Set();
  let lastRequestWasQueued = false;

  function cacheGet(k) {
    const b = baseRouteCache.get(k);
    if (b !== undefined) return b;
    return slotRouteCache.get(k);
  }

  function cacheHas(k) {
    return baseRouteCache.has(k) || slotRouteCache.has(k);
  }

  function cacheSetBaseBounded(k, val) {
    if (!baseRouteCache.has(k) && baseRouteCache.size >= MAX_BASE_CACHE_ENTRIES) {
      // 攤銷 O(1) 淘汰：若頭部為預熱核心路徑則搬移至 Map 尾端，立即刪除第一筆非核心動態路徑（含動態 V0 與 V1..V4）
      let guard = baseRouteCache.size;
      while (guard-- > 0 && baseRouteCache.size >= MAX_BASE_CACHE_ENTRIES) {
        const oldestKey = baseRouteCache.keys().next().value;
        if (oldestKey === undefined) break;
        if (pinnedBaseKeys.has(oldestKey) && pinnedBaseKeys.size < MAX_BASE_CACHE_ENTRIES - 64) {
          const pinnedVal = baseRouteCache.get(oldestKey);
          baseRouteCache.delete(oldestKey);
          baseRouteCache.set(oldestKey, pinnedVal);
        } else {
          baseRouteCache.delete(oldestKey);
          break;
        }
      }
    }
    baseRouteCache.set(k, val);
  }

  function cacheSetSlotBounded(k, val) {
    if (!slotRouteCache.has(k) && slotRouteCache.size >= MAX_SLOT_CACHE_ENTRIES) {
      const oldest = slotRouteCache.keys().next().value;
      if (oldest !== undefined) slotRouteCache.delete(oldest);
    }
    slotRouteCache.set(k, val);
  }

  function outdoorSegCacheSetBounded(k, val) {
    if (!outdoorSegCache.has(k) && outdoorSegCache.size >= MAX_OUTDOOR_SEG_CACHE) {
      const oldest = outdoorSegCache.keys().next().value;
      if (oldest !== undefined) outdoorSegCache.delete(oldest);
    }
    outdoorSegCache.set(k, val);
  }

  function planOnSingleGrid(grid, floorIdx, startXZ, goalXZ, ignoreNames = null, variantProfile = VARIANT_PROFILES[0]) {
    const sRC = snapToNearestUnblockedRC(grid, startXZ.x, startXZ.z, 10, grid.reachableMask);
    const gRC = snapToNearestUnblockedRC(grid, goalXZ.x, goalXZ.z, 10, grid.reachableMask);
    if (!sRC || !gRC) return null;

    // 戶外大網格 (512x512) 完全無室內桌機碰撞體，跨同屋 32 台桌機可 100% 共用同一條戶外子路徑，省去 32 倍重複 A* 與碰撞掃描
    const isOutdoorGrid = grid === navRuntime.coarseGrids.outdoor_ground;
    let outSegKey = null;
    if (isOutdoorGrid) {
      outSegKey = `${sRC.row}_${sRC.col}|${gRC.row}_${gRC.col}|V${variantProfile?.id ?? 0}|${sRC.snapped ? 1 : 0}${gRC.snapped ? 1 : 0}`;
      const segHit = outdoorSegCache.get(outSegKey);
      if (segHit !== undefined) {
        return segHit ? segHit.map((p) => ({ ...p })) : null;
      }
    }

    const raw = astarGrid2D(grid, sRC, gRC, variantProfile?.astarCost || null);
    if (!raw) {
      if (outSegKey) outdoorSegCacheSetBounded(outSegKey, null);
      return null;
    }
    const cruiseY = floors[floorIdx] + FLOOR_CRUISE_OFFSET_M;
    let resPts = smoothPathOnGrid3D(
      raw.pointsXZ,
      grid,
      cruiseY,
      navRuntime.collidersByFloor[floorIdx],
      fairyRadius,
      !sRC.snapped ? startXZ : null,
      !gRC.snapped ? goalXZ : null,
      ignoreNames
    );
    if (variantProfile && (variantProfile.lateralOffsetM !== 0 || variantProfile.weaveAmpM !== 0)) {
      resPts = offsetPolylineOnClearanceField3D(resPts, grid, navRuntime.collidersByFloor[floorIdx], {
        lateralOffsetM: variantProfile.lateralOffsetM,
        weaveAmpM: variantProfile.weaveAmpM,
        minWallClearanceM: 0.48,
        fairyRadiusM: fairyRadius,
        ignoreNames,
      });
    }
    if (outSegKey) {
      if (outdoorSegCache.size >= MAX_OUTDOOR_SEG_CACHE) {
        const oldest = outdoorSegCache.keys().next().value;
        if (oldest !== undefined) outdoorSegCache.delete(oldest);
      }
      outdoorSegCache.set(outSegKey, resPts);
    }
    return resPts;
  }

  function planDeskExitPoints(deskId, ignoreNames) {
    const cached = deskExitCache.get(deskId);
    if (cached !== undefined) return cached;
    const anc = anchors.get(`desk:${deskId}`);
    const dg = navRuntime.deskFineGridsById.get(deskId);
    if (!anc || !dg) {
      deskExitCache.set(deskId, null);
      return null;
    }
    const finePts = planOnSingleGrid(dg, anc.floorIndex, anc.dockXZ, anc.frontXZ, ignoreNames, VARIANT_PROFILES[0]);
    if (!finePts) {
      deskExitCache.set(deskId, null);
      return null;
    }
    const pts = [anc.pos];
    appendPts(pts, finePts);
    deskExitCache.set(deskId, pts);
    return pts;
  }

  function planDeskEntryPoints(deskId, ignoreNames) {
    const exitPts = planDeskExitPoints(deskId, ignoreNames);
    if (!exitPts) return null;
    return [...exitPts].reverse();
  }

  /**
   * 從 shaft_k 的 8 個淨空方位中依距離排序回傳候選方位（供不同路線變體挑選不同過井方位）
   */
  function rankedEightShaftPortalsForPair(lobe, startXZ, goalXZ) {
    const shaft = navRuntime.portals.shafts.find((s) => s.lobe === lobe);
    if (!shaft || !Array.isArray(shaft.portals)) return [];
    const eightList = shaft.portals.filter((p) => EIGHT_SHAFT_DEG_SET.has(Math.round(Number(p.angleDeg))));
    const src = eightList.length >= 4 ? eightList : shaft.portals;
    return src
      .map((p) => {
        const bx = p.balconyXZ[0];
        const bz = p.balconyXZ[1];
        const dStart = Math.hypot(bx - startXZ.x, bz - startXZ.z);
        const dGoal = goalXZ ? Math.hypot(bx - goalXZ.x, bz - goalXZ.z) : 0;
        return { p, score: dStart + dGoal };
      })
      .sort((a, b) => a.score - b.score)
      .map((x) => x.p);
  }

  function nearestGroundDoors(refX, refZ, preferredLobe = null, doorRank = 0) {
    const list = navRuntime.portals.groundDoors || [];
    const ranked = [...list]
      .map((d) => ({
        d,
        d2:
          (d.outdoorXZ[0] - refX) ** 2 +
          (d.outdoorXZ[1] - refZ) ** 2 +
          (preferredLobe && d.lobe === preferredLobe ? -250.0 : 0.0),
      }))
      .sort((a, b) => a.d2 - b.d2)
      .map((x) => x.d);
    if (doorRank > 0 && ranked.length > 1) {
      const idx = Math.min(ranked.length - 1, doorRank);
      return [ranked[idx], ranked[0]];
    }
    return ranked.slice(0, 2);
  }

  function nearestCourtyardHopsForPair(startXZ, goalXZ, hopRank = 0) {
    const hops = navRuntime.portals.courtyardRailingHops || [];
    const ranked = [...hops]
      .map((h) => ({
        h,
        score:
          Math.hypot(h.courtyardXZ[0] - startXZ.x, h.courtyardXZ[1] - startXZ.z) +
          Math.hypot(h.groundXZ[0] - goalXZ.x, h.groundXZ[1] - goalXZ.z),
      }))
      .sort((a, b) => a.score - b.score)
      .map((x) => x.h);
    if (hopRank > 0 && ranked.length > 1) {
      const idx = Math.min(ranked.length - 1, hopRank);
      return [ranked[idx], ranked[0]];
    }
    return ranked.slice(0, 2);
  }

  function planCoarseSurfaceToSurface(
    startSpec,
    goalSpec,
    preferredLobe = 1,
    ignoreNames = null,
    variantProfile = VARIANT_PROFILES[0],
    outMeta = null
  ) {
    const sLayer = startSpec.layerKey;
    const gLayer = goalSpec.layerKey;
    const sFloor = startSpec.floorIndex;
    const gFloor = goalSpec.floorIndex;

    // 1. 同一張粗網格直接 A* + 淨空距離場車道偏移
    if (sLayer === gLayer) {
      const grid = navRuntime.coarseGrids[sLayer];
      return planOnSingleGrid(grid, sFloor, startSpec.xz, goalSpec.xz, ignoreNames, variantProfile);
    }

    // 2. floor_0 (1F 室內) <-> outdoor_ground (1F 外部地面)：可依變體選主門或鄰門
    if (sLayer === 'floor_0' && gLayer === 'outdoor_ground') {
      const doors = nearestGroundDoors(goalSpec.xz.x, goalSpec.xz.z, preferredLobe, variantProfile.doorRank || 0);
      const y0 = floors[0] + FLOOR_CRUISE_OFFSET_M;
      for (const gd of doors) {
        const pIn = planOnSingleGrid(
          navRuntime.coarseGrids.floor_0,
          0,
          startSpec.xz,
          { x: gd.indoorXZ[0], z: gd.indoorXZ[1] },
          ignoreNames,
          variantProfile
        );
        if (!pIn) continue;
        const pOut = planOnSingleGrid(
          navRuntime.coarseGrids.outdoor_ground,
          0,
          { x: gd.outdoorXZ[0], z: gd.outdoorXZ[1] },
          goalSpec.xz,
          ignoreNames,
          variantProfile
        );
        if (!pOut) continue;
        const pts = [];
        appendPts(pts, pIn);
        appendPts(pts, [
          { x: gd.doorXZ[0], y: y0, z: gd.doorXZ[1] },
          { x: gd.outdoorXZ[0], y: y0, z: gd.outdoorXZ[1] },
        ]);
        appendPts(pts, pOut);
        return pts;
      }
      return null;
    }

    if (sLayer === 'outdoor_ground' && gLayer === 'floor_0') {
      const rev = planCoarseSurfaceToSurface(goalSpec, startSpec, preferredLobe, ignoreNames, variantProfile, outMeta);
      return rev ? [...rev].reverse() : null;
    }

    // 3. floor_1 (2F 室內／戶外中庭) <-> outdoor_ground (y=0 花園／環城)：可依變體選不同欄杆飛越處
    if (sLayer === 'floor_1' && gLayer === 'outdoor_ground') {
      const hops = nearestCourtyardHopsForPair(startSpec.xz, goalSpec.xz, variantProfile.hopRank || 0);
      for (const hp of hops) {
        const p1 = planOnSingleGrid(
          navRuntime.coarseGrids.floor_1,
          1,
          startSpec.xz,
          { x: hp.courtyardXZ[0], z: hp.courtyardXZ[1] },
          ignoreNames,
          variantProfile
        );
        if (!p1) continue;
        const p0 = planOnSingleGrid(
          navRuntime.coarseGrids.outdoor_ground,
          0,
          { x: hp.groundXZ[0], z: hp.groundXZ[1] },
          goalSpec.xz,
          ignoreNames,
          variantProfile
        );
        if (!p0) continue;
        const pts = [];
        appendPts(pts, p1);
        appendPts(pts, buildCourtyardRailHopPoints(hp, 'down', floors));
        appendPts(pts, p0);
        return pts;
      }
    }

    if (sLayer === 'outdoor_ground' && gLayer === 'floor_1') {
      const rev = planCoarseSurfaceToSurface(goalSpec, startSpec, preferredLobe, ignoreNames, variantProfile, outMeta);
      if (rev) return [...rev].reverse();
    }

    // 4. 室內／步橋跨樓層 (floor_A <-> floor_B)：從 shaft_k 的 8 個淨空方位依變體編號挑選不同過井方位
    if (sLayer.startsWith('floor_') && gLayer.startsWith('floor_')) {
      const portals = rankedEightShaftPortalsForPair(preferredLobe, startSpec.xz, goalSpec.xz);
      if (portals.length === 0) return null;

      const pRank = variantProfile.portalRank || 0;
      if (pRank === 0) {
        let bestPts = null;
        let bestWeighted = Infinity;
        let bestDeg = null;
        const checkList = portals.slice(0, 3);
        for (const sp of checkList) {
          const balcXZ = { x: sp.balconyXZ[0], z: sp.balconyXZ[1] };
          const segA = planOnSingleGrid(navRuntime.coarseGrids[sLayer], sFloor, startSpec.xz, balcXZ, ignoreNames, variantProfile);
          if (!segA) continue;
          const segB = planOnSingleGrid(navRuntime.coarseGrids[gLayer], gFloor, balcXZ, goalSpec.xz, ignoreNames, variantProfile);
          if (!segB) continue;

          const pts = [];
          appendPts(pts, segA);
          appendPts(pts, buildShaftHopPoints(sp, sFloor, gFloor, floors));
          appendPts(pts, segB);

          let w = 0;
          for (let i = 1; i < pts.length; i++) {
            const dx = pts[i].x - pts[i - 1].x;
            const dy = Math.abs(pts[i].y - pts[i - 1].y);
            const dz = pts[i].z - pts[i - 1].z;
            w += Math.hypot(dx, dz) + dy * 3.0;
          }
          if (w < bestWeighted) {
            bestWeighted = w;
            bestPts = pts;
            bestDeg = sp.angleDeg;
          }
        }
        if (outMeta && bestDeg !== null) outMeta.shaftAngleDeg = bestDeg;
        return bestPts;
      }

      // 變體指定第 pRank 順位的淨空 shaft 方位（若不可行則依序降階嘗試）
      const startRank = Math.min(portals.length - 1, pRank);
      for (let rIdx = startRank; rIdx >= 0; rIdx--) {
        const sp = portals[rIdx];
        const balcXZ = { x: sp.balconyXZ[0], z: sp.balconyXZ[1] };
        const segA = planOnSingleGrid(navRuntime.coarseGrids[sLayer], sFloor, startSpec.xz, balcXZ, ignoreNames, variantProfile);
        if (!segA) continue;
        const segB = planOnSingleGrid(navRuntime.coarseGrids[gLayer], gFloor, balcXZ, goalSpec.xz, ignoreNames, variantProfile);
        if (!segB) continue;

        const pts = [];
        appendPts(pts, segA);
        appendPts(pts, buildShaftHopPoints(sp, sFloor, gFloor, floors));
        appendPts(pts, segB);
        if (outMeta) outMeta.shaftAngleDeg = sp.angleDeg;
        return pts;
      }
      return null;
    }

    // 5. 3F/4F (floor_2/3) <-> outdoor_ground (y=0)：經 shaft 淨空方位下至 2F 飛越中庭欄杆（備援 1F 門）
    if (sLayer.startsWith('floor_') && gLayer === 'outdoor_ground') {
      const portals = rankedEightShaftPortalsForPair(preferredLobe, startSpec.xz, goalSpec.xz);
      const startRank = Math.min(Math.max(0, portals.length - 1), variantProfile.portalRank || 0);
      const tryOrder = startRank > 0 ? [portals[startRank], portals[0]].filter(Boolean) : portals.slice(0, 2);

      for (const sp of tryOrder) {
        const balcXZ = { x: sp.balconyXZ[0], z: sp.balconyXZ[1] };
        const toShaft = planOnSingleGrid(navRuntime.coarseGrids[sLayer], sFloor, startSpec.xz, balcXZ, ignoreNames, variantProfile);
        if (!toShaft) continue;
        const from2F = planCoarseSurfaceToSurface(
          { layerKey: 'floor_1', floorIndex: 1, xz: balcXZ },
          goalSpec,
          preferredLobe,
          ignoreNames,
          variantProfile,
          outMeta
        );
        if (from2F) {
          const pts = [];
          appendPts(pts, toShaft);
          appendPts(pts, buildShaftHopPoints(sp, sFloor, 1, floors));
          appendPts(pts, from2F);
          if (outMeta) outMeta.shaftAngleDeg = sp.angleDeg;
          return pts;
        }
        const from1F = planCoarseSurfaceToSurface(
          { layerKey: 'floor_0', floorIndex: 0, xz: balcXZ },
          goalSpec,
          preferredLobe,
          ignoreNames,
          variantProfile,
          outMeta
        );
        if (from1F) {
          const pts = [];
          appendPts(pts, toShaft);
          appendPts(pts, buildShaftHopPoints(sp, sFloor, 0, floors));
          appendPts(pts, from1F);
          if (outMeta) outMeta.shaftAngleDeg = sp.angleDeg;
          return pts;
        }
      }
    }

    if (sLayer === 'outdoor_ground' && gLayer.startsWith('floor_')) {
      const rev = planCoarseSurfaceToSurface(goalSpec, startSpec, preferredLobe, ignoreNames, variantProfile, outMeta);
      return rev ? [...rev].reverse() : null;
    }

    return null;
  }

  function adaptGroupBaseRouteToSlots(cacheKey, sAnc, gAnc, baseRoute, effDeskId) {
    const ignoreNames = effDeskId > 0 ? new Set([`collider_desk_${effDeskId}`]) : null;
    const pts = baseRoute.points3D.map((p) => ({ x: p.x, y: p.y, z: p.z }));

    if (sAnc.key !== sAnc.groupBaseKey) {
      if (pts.length >= 2) {
        const second = pts[1];
        const colsS = navRuntime.collidersByFloor[sAnc.floorIndex] || [];
        if (segmentClearOfColliders3D(sAnc.pos, second, colsS, fairyRadius, 0.03, ignoreNames)) {
          pts[0] = { ...sAnc.pos };
        } else {
          pts.unshift({ ...sAnc.pos });
        }
      } else {
        pts[0] = { ...sAnc.pos };
      }
    } else {
      pts[0] = { ...sAnc.pos };
    }

    if (gAnc.key !== gAnc.groupBaseKey) {
      if (pts.length >= 2) {
        const penult = pts[pts.length - 2];
        const colsG = navRuntime.collidersByFloor[gAnc.floorIndex] || [];
        if (segmentClearOfColliders3D(penult, gAnc.pos, colsG, fairyRadius, 0.03, ignoreNames)) {
          pts[pts.length - 1] = { ...gAnc.pos };
        } else {
          pts.push({ ...gAnc.pos });
        }
      } else {
        pts.push({ ...gAnc.pos });
      }
    } else {
      pts[pts.length - 1] = { ...gAnc.pos };
    }

    return compileAlreadySafePoints(cacheKey, sAnc.key, gAnc.key, pts, {
      variantId: baseRoute.variantId ?? 0,
      basePairKey: baseRoute.basePairKey || null,
      shaftAngleDeg: baseRoute.shaftAngleDeg ?? null,
    });
  }

  function enqueueColdPair(startBaseKey, goalBaseKey, effDeskId, variantId = 0) {
    const a = startBaseKey <= goalBaseKey ? startBaseKey : goalBaseKey;
    const b = startBaseKey <= goalBaseKey ? goalBaseKey : startBaseKey;
    const vId = clamp(Math.trunc(Number(variantId) || 0), 0, ROUTE_VARIANT_COUNT - 1);
    const qKey = `${a}|${b}|D${effDeskId}|V${vId}`;
    if (!pendingColdKeySet.has(qKey)) {
      pendingColdKeySet.add(qKey);
      pendingColdQueue.push({ startKey: a, goalKey: b, effDeskId, variantId: vId, qKey });
      queuedColdRequestsTotal += 1;
    }
    lastRequestWasQueued = true;
  }

  function buildRawAnchorToAnchorRoute(sAnc, gAnc, effDeskId, variantProfile, outMeta) {
    const ignoreNames = effDeskId > 0 ? new Set([`collider_desk_${effDeskId}`]) : null;
    const preferredLobe = sAnc.lobe || gAnc.lobe || 1;

    const fullPts = [];
    let coarseStart = {
      layerKey: sAnc.layerKey,
      floorIndex: sAnc.floorIndex,
      xz: { x: sAnc.cruisePos.x, z: sAnc.cruisePos.z },
    };
    let coarseGoal = {
      layerKey: gAnc.layerKey,
      floorIndex: gAnc.floorIndex,
      xz: { x: gAnc.cruisePos.x, z: gAnc.cruisePos.z },
    };

    if (sAnc.kind === 'desk') {
      const exitPts = planDeskExitPoints(sAnc.deskId, ignoreNames);
      if (!exitPts) return null;
      appendPts(fullPts, exitPts);
      coarseStart = {
        layerKey: sAnc.layerKey,
        floorIndex: sAnc.floorIndex,
        xz: sAnc.frontXZ,
      };
    }

    let tailPts = null;
    if (gAnc.kind === 'desk') {
      tailPts = planDeskEntryPoints(gAnc.deskId, ignoreNames);
      if (!tailPts) return null;
      coarseGoal = {
        layerKey: gAnc.layerKey,
        floorIndex: gAnc.floorIndex,
        xz: gAnc.frontXZ,
      };
    }

    const midPts = planCoarseSurfaceToSurface(
      coarseStart,
      coarseGoal,
      preferredLobe,
      ignoreNames,
      variantProfile,
      outMeta
    );
    if (!midPts) return null;
    appendPts(fullPts, midPts);
    if (tailPts) {
      appendPts(fullPts, tailPts);
    }
    if (fullPts.length > 0) {
      fullPts[0] = { ...sAnc.pos };
      fullPts[fullPts.length - 1] = { ...gAnc.pos };
    }
    return fullPts;
  }

  /**
   * 記憶化查詢：固定錨點 startKey -> goalKey（支援路線變體編號 variantId = 0..4，嚴格保證長度 <= 1.30 × V0）
   */
  function planAnchorToAnchor(startKey, goalKey, ownerDeskId = null, bypassThrottle = false, variantId = 0) {
    lastRequestWasQueued = false;
    const sAnc = anchors.get(startKey);
    const gAnc = anchors.get(goalKey);
    if (!sAnc || !gAnc) return null;

    const vId = clamp(Math.trunc(Number(variantId) || 0), 0, ROUTE_VARIANT_COUNT - 1);
    const effDeskId =
      sAnc.kind === 'desk'
        ? sAnc.deskId
        : gAnc.kind === 'desk'
          ? gAnc.deskId
          : 0;
    const cacheKey = `${startKey}|${goalKey}|F${sAnc.floorIndex}->F${gAnc.floorIndex}|D${effDeskId}|V${vId}`;
    const hit = cacheGet(cacheKey);
    if (hit !== undefined) {
      cacheHits += 1;
      return hit;
    }

    const sBaseKey = sAnc.groupBaseKey || startKey;
    const gBaseKey = gAnc.groupBaseKey || goalKey;
    const canonA = sBaseKey <= gBaseKey ? sBaseKey : gBaseKey;
    const canonB = sBaseKey <= gBaseKey ? gBaseKey : sBaseKey;
    const basePairKey = `${canonA}|${canonB}`;

    // 同一多槽位群組內短距微移
    if (sAnc.groupId && sAnc.groupId === gAnc.groupId) {
      const intra = compileAlreadySafePoints(cacheKey, startKey, goalKey, [sAnc.pos, gAnc.pos], {
        variantId: 0,
        basePairKey,
      });
      cacheSetSlotBounded(cacheKey, intra);
      const revKey = `${goalKey}|${startKey}|F${gAnc.floorIndex}->F${sAnc.floorIndex}|D${effDeskId}|V${vId}`;
      if (revKey !== cacheKey) {
        cacheSetSlotBounded(revKey, reverseCompiledRoute(revKey, goalKey, startKey, intra));
      }
      return intra;
    }

    // 多槽位非 _0 號槽復用同變體基準路徑
    if (sBaseKey !== startKey || gBaseKey !== goalKey) {
      const baseRoute = planAnchorToAnchor(sBaseKey, gBaseKey, effDeskId, bypassThrottle, vId);
      if (!baseRoute) {
        if (!lastRequestWasQueued) {
          cacheSetSlotBounded(cacheKey, null);
        }
        return null;
      }
      const adapted = adaptGroupBaseRouteToSlots(cacheKey, sAnc, gAnc, baseRoute, effDeskId);
      cacheSetSlotBounded(cacheKey, adapted);
      const revKey = `${goalKey}|${startKey}|F${gAnc.floorIndex}->F${sAnc.floorIndex}|D${effDeskId}|V${vId}`;
      if (revKey !== cacheKey) {
        cacheSetSlotBounded(revKey, reverseCompiledRoute(revKey, goalKey, startKey, adapted));
      }
      return adapted;
    }

    // 字典序正規化
    if (startKey > goalKey) {
      const canonical = planAnchorToAnchor(goalKey, startKey, effDeskId, bypassThrottle, vId);
      if (!canonical) {
        if (!lastRequestWasQueued) {
          cacheSetBaseBounded(cacheKey, null);
        }
        return null;
      }
      return cacheGet(cacheKey) || null;
    }

    // 若請求變體 V1..V4，先確保最短基準路徑 V0 已存在，以便嚴格執行 <= 1.30 × 最短路徑上限
    let shortestRefRoute = null;
    if (vId > 0) {
      shortestRefRoute = planAnchorToAnchor(startKey, goalKey, effDeskId, bypassThrottle, 0);
      if (!shortestRefRoute) {
        if (!lastRequestWasQueued) {
          cacheSetBaseBounded(cacheKey, null);
        }
        return null;
      }
    }

    // 單幀冷算 A* 預算控管（上限 3 筆）
    if (coldThrottleActive && !bypassThrottle) {
      const spansOutdoorLargeGrid = sAnc.layerKey === 'outdoor_ground' || gAnc.layerKey === 'outdoor_ground';
      const costUnits = spansOutdoorLargeGrid ? 2 : 1;
      if (
        coldComputedInCurrentFrame >= coldBudgetCap ||
        (coldComputedInCurrentFrame > 0 && coldComputedInCurrentFrame + costUnits > coldBudgetCap)
      ) {
        enqueueColdPair(startKey, goalKey, effDeskId, vId);
        return null;
      }
      coldComputedInCurrentFrame += costUnits;
      const actualColdCalls = Math.min(coldBudgetCap, coldComputedInCurrentFrame);
      if (actualColdCalls > maxColdComputedInAnyFrame) {
        maxColdComputedInAnyFrame = actualColdCalls;
      }
    }

    cacheMisses += 1;
    if (isPrewarmComplete) {
      const dynTag = `${startKey}|${goalKey}|${effDeskId}|${vId}`;
      if (!dynamicWarmedSet.has(dynTag)) {
        if (dynamicWarmedPairs.length >= MAX_DYNAMIC_WARMED_PAIRS) {
          const evicted = dynamicWarmedPairs.shift();
          if (evicted) {
            dynamicWarmedSet.delete(`${evicted[0]}|${evicted[1]}|${evicted[2]}|${evicted[3] ?? 0}`);
          }
        }
        dynamicWarmedSet.add(dynTag);
        dynamicWarmedPairs.push([startKey, goalKey, effDeskId, vId]);
      }
    }

    const ignoreNames = effDeskId > 0 ? new Set([`collider_desk_${effDeskId}`]) : null;
    const profile = VARIANT_PROFILES[vId] || VARIANT_PROFILES[0];
    const outMeta = { variantId: vId, basePairKey, shaftAngleDeg: null };

    let compiled = null;
    const rawPts = buildRawAnchorToAnchorRoute(sAnc, gAnc, effDeskId, profile, outMeta);
    if (rawPts) {
      compiled = finalizeCompiledRoute(
        cacheKey,
        startKey,
        goalKey,
        rawPts,
        navRuntime,
        ignoreNames,
        profile.cornerRadiusM,
        outMeta
      );
    }

    // 嚴格驗證變體路徑長度 <= 1.30 × 最短路徑 V0；若切換遠端 shaft/門洞導致超標，降階使用主入口搭配車道偏移與圓弧變體
    if (vId > 0 && shortestRefRoute) {
      const maxAllowedLenM = shortestRefRoute.pathLengthM * MAX_ROUTE_LENGTH_RATIO + 1e-3;
      if (!compiled || compiled.pathLengthM > maxAllowedLenM) {
        const laneOnlyProfile = {
          ...profile,
          portalRank: 0,
          doorRank: 0,
          hopRank: 0,
        };
        const outMetaFallback = { variantId: vId, basePairKey, shaftAngleDeg: null };
        const fallbackRaw = buildRawAnchorToAnchorRoute(sAnc, gAnc, effDeskId, laneOnlyProfile, outMetaFallback);
        if (fallbackRaw) {
          const cand = finalizeCompiledRoute(
            cacheKey,
            startKey,
            goalKey,
            fallbackRaw,
            navRuntime,
            ignoreNames,
            profile.cornerRadiusM,
            outMetaFallback
          );
          if (cand.pathLengthM <= maxAllowedLenM) {
            compiled = cand;
          } else {
            compiled = null;
          }
        } else {
          compiled = null;
        }

        // 保底使用 V0 幾何搭配該變體專屬轉角半徑（保證 100% <= 1.00 × V0 且零失敗）
        if (!compiled) {
          compiled = finalizeCompiledRoute(
            cacheKey,
            startKey,
            goalKey,
            shortestRefRoute.points3D,
            navRuntime,
            ignoreNames,
            profile.cornerRadiusM,
            {
              variantId: vId,
              basePairKey,
              shaftAngleDeg: shortestRefRoute.shaftAngleDeg,
            }
          );
        }
      }
    }

    cacheSetBaseBounded(cacheKey, compiled);

    if (compiled) {
      const revCacheKey = `${goalKey}|${startKey}|F${gAnc.floorIndex}->F${sAnc.floorIndex}|D${effDeskId}|V${vId}`;
      if (revCacheKey !== cacheKey) {
        cacheSetBaseBounded(revCacheKey, reverseCompiledRoute(revCacheKey, goalKey, startKey, compiled));
      }
    }

    return compiled;
  }

  /**
   * 依精靈個性 routeStyle / wanderlust 與行為多樣化強度挑選路線變體編號 (0..4)
   */
  function selectVariantForFairy(fairy, rng, diversityStrength = 0.7, { preferShortest = false } = {}) {
    const div = clamp(Number(diversityStrength) || 0, 0, 1);
    if (preferShortest || div <= 1e-3 || !fairy?.personality) return 0;

    // 依多樣化強度平滑混合「一致最短 V0」與「個性化路線變體 V1..V4」
    if (rng.next() > div) return 0;

    const rs = clamp(Number(fairy.personality.routeStyle ?? 0.5), 0, 1);
    const wl = clamp(Number(fairy.personality.wanderlust ?? 0.5), 0, 1);
    const score = clamp(0.72 * rs + 0.28 * wl + rng.range(-0.16, 0.16), 0, 1);

    if (score < 0.18) return 0;
    if (score < 0.40) return 1;
    if (score < 0.62) return 2;
    if (score < 0.82) return 3;
    return 4;
  }

  /**
   * 將快取路線套用精靈個人的高度偏好 (heightPref) 與當趟微幅高度變化（嚴格限制於碰撞切片安全高度帶內）
   */
  function applyPersonalCruiseHeightToRoute(route, fairy, diversityStrength = 0.7, rng = null) {
    if (!route || !Array.isArray(route.points3D) || route.points3D.length < 3) return route;
    const div = clamp(Number(diversityStrength) || 0, 0, 1);
    if (div <= 1e-3 || !fairy?.personality) return route;

    const baseOff = getFairyCruiseHeightOffsetM(fairy.personality, div);
    const tripJitter = rng ? rng.range(-0.025, 0.025) * div : 0;
    const dy = clamp(baseOff + tripJitter, -0.14, 0.15);
    if (Math.abs(dy) < 0.012) return route;

    const src = route.points3D;
    const n = src.length;
    const modPts = new Array(n);
    modPts[0] = src[0];
    modPts[n - 1] = src[n - 1];

    for (let i = 1; i < n - 1; i++) {
      const p = src[i];
      const prevIsClimb = route.segIsClimb[i - 1] === 1;
      const nextIsClimb = route.segIsClimb[i] === 1;
      // 飛越欄杆頂點（如 yf + 1.35m / 5.85m）維持原安全飛越高度，僅偏移標準樓層水平巡航點
      let nearStandardCruise = false;
      for (let f = 0; f < floors.length; f++) {
        if (Math.abs(p.y - (floors[f] + FLOOR_CRUISE_OFFSET_M)) < 0.22) {
          nearStandardCruise = true;
          break;
        }
      }
      if (nearStandardCruise && !prevIsClimb && !nextIsClimb) {
        modPts[i] = { x: p.x, y: p.y + dy, z: p.z };
      } else {
        modPts[i] = p;
      }
    }

    return compileAlreadySafePoints(route.cacheKey, route.fromKey, route.toKey, modPts, {
      variantId: route.variantId,
      basePairKey: route.basePairKey,
      shaftAngleDeg: route.shaftAngleDeg,
    });
  }

  function buildCorePrewarmTasks() {
    const tasks = [];
    for (const [deskId, dg] of navRuntime.deskFineGridsById.entries()) {
      const dKey = `desk:${deskId}`;
      const socBase = `social:${dg.lobe}_${dg.floor}_0`;
      tasks.push([dKey, socBase, deskId]);

      if (dg.floor === 1) {
        tasks.push([dKey, `sun_g:${dg.lobe}_0`, deskId]);
      } else {
        const sunBases = courtyardSunBaseKeysByLobe.get(dg.lobe) || [];
        for (const sb of sunBases) {
          tasks.push([dKey, sb, deskId]);
        }
      }
    }

    for (let k = 1; k <= 6; k++) {
      tasks.push([`social:${k}_1_0`, `sun_g:${k}_0`, 0]);
      const sunBases = courtyardSunBaseKeysByLobe.get(k) || [];
      for (let f = 2; f <= 4; f++) {
        for (const sb of sunBases) {
          tasks.push([`social:${k}_${f}_0`, sb, 0]);
        }
      }
      // 同步預熱各層窗邊與 2F 玻璃步橋至同層陽台的短程核心路徑
      for (let f = 1; f <= 4; f++) {
        const wKeys = windowKeysByLobeFloor.get(`${k}_${f}`) || [];
        for (const wk of wKeys) {
          tasks.push([`social:${k}_${f}_0`, wk, 0]);
        }
      }
      const bKeys = bridgeKeysByLobe.get(k) || [];
      for (const bk of bKeys) {
        tasks.push([`social:${k}_2_0`, bk, 0]);
      }
    }
    return tasks;
  }

  function prewarmCoreRoutesSync(onProgress = null) {
    if (isPrewarmComplete) return prewarmedRouteCount;
    const tasks = buildCorePrewarmTasks();
    const total = tasks.length;
    for (let i = 0; i < total; i++) {
      const [sKey, gKey, dId] = tasks[i];
      planAnchorToAnchor(sKey, gKey, dId, true, 0);
      if (onProgress && ((i & 31) === 0 || i === total - 1)) {
        onProgress((i + 1) / total, i + 1, total);
      }
    }
    for (const k of baseRouteCache.keys()) {
      pinnedBaseKeys.add(k);
    }
    prewarmedRouteCount = baseRouteCache.size + slotRouteCache.size;
    isPrewarmComplete = true;
    coldThrottleActive = true;
    coldComputedInCurrentFrame = 0;
    return prewarmedRouteCount;
  }

  async function prewarmCoreRoutesAsync({ onProgress = null, budgetMsPerSlice = 12 } = {}) {
    if (isPrewarmComplete) {
      if (onProgress) onProgress(1.0, 1, 1);
      return prewarmedRouteCount;
    }
    const tasks = buildCorePrewarmTasks();
    const total = tasks.length;
    let sliceStart = performance.now();

    for (let i = 0; i < total; i++) {
      const [sKey, gKey, dId] = tasks[i];
      planAnchorToAnchor(sKey, gKey, dId, true, 0);

      const now = performance.now();
      if (now - sliceStart >= budgetMsPerSlice || i === total - 1) {
        if (onProgress) {
          onProgress((i + 1) / total, i + 1, total);
        }
        if (i < total - 1) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          sliceStart = performance.now();
        }
      }
    }

    for (const k of baseRouteCache.keys()) {
      pinnedBaseKeys.add(k);
    }
    prewarmedRouteCount = baseRouteCache.size + slotRouteCache.size;
    isPrewarmComplete = true;
    coldThrottleActive = true;
    coldComputedInCurrentFrame = 0;
    return prewarmedRouteCount;
  }

  function beginFrame(customCap = coldBudgetCap) {
    coldBudgetCap = Math.max(1, Number(customCap) || MAX_COLD_ASTAR_PER_FRAME);
    coldComputedInCurrentFrame = 0;
    if (!coldThrottleActive) return 0;

    let drained = 0;
    while (pendingColdQueue.length > 0 && coldComputedInCurrentFrame < coldBudgetCap) {
      const peek = pendingColdQueue[0];
      const sAnc = anchors.get(peek.startKey);
      const gAnc = anchors.get(peek.goalKey);
      const spansOutdoorLargeGrid =
        sAnc?.layerKey === 'outdoor_ground' || gAnc?.layerKey === 'outdoor_ground';
      const costUnits = spansOutdoorLargeGrid ? 2 : 1;
      if (coldComputedInCurrentFrame > 0 && coldComputedInCurrentFrame + costUnits > coldBudgetCap) {
        break;
      }

      const item = pendingColdQueue.shift();
      pendingColdKeySet.delete(item.qKey);
      const vId = item.variantId ?? 0;
      const already = cacheHas(
        `${item.startKey}|${item.goalKey}|F${sAnc?.floorIndex ?? 0}->F${gAnc?.floorIndex ?? 0}|D${item.effDeskId}|V${vId}`
      );
      if (!already) {
        coldComputedInCurrentFrame += costUnits;
        drained += 1;
        if (drained > maxColdComputedInAnyFrame) {
          maxColdComputedInAnyFrame = drained;
        }
        planAnchorToAnchor(item.startKey, item.goalKey, item.effDeskId, true, vId);
      }
    }
    return drained;
  }

  function planFromCurrentStateToAnchor(fairy, goalKey, ownerDeskId, variantId = 0, { fallbackToV0IfQueued = false } = {}) {
    lastRequestWasQueued = false;
    const goalAnc = anchors.get(goalKey);
    if (!goalAnc) return null;
    const effDeskId = ownerDeskId ?? goalAnc.deskId ?? 0;
    const vId = clamp(Math.trunc(Number(variantId) || 0), 0, ROUTE_VARIANT_COUNT - 1);

    // Case 1：目前停留在已知命名錨點
    if (fairy.navCurrentAnchor && anchors.has(fairy.navCurrentAnchor)) {
      if (fairy.navCurrentAnchor === goalKey) {
        return compileAlreadySafePoints(
          `stay:${goalKey}`,
          goalKey,
          goalKey,
          [{ x: goalAnc.pos.x, y: goalAnc.pos.y, z: goalAnc.pos.z }]
        );
      }
      const res = planAnchorToAnchor(fairy.navCurrentAnchor, goalKey, effDeskId, false, vId);
      if (!res && lastRequestWasQueued && fallbackToV0IfQueued && vId > 0) {
        const resV0 = planAnchorToAnchor(fairy.navCurrentAnchor, goalKey, effDeskId, false, 0);
        if (resV0) {
          lastRequestWasQueued = false;
          return resV0;
        }
      }
      return res;
    }

    // Case 2：正在執行某條安全路徑途中
    if (fairy.navActiveRoute && Array.isArray(fairy.navActiveRoute.points3D)) {
      const r = fairy.navActiveRoute;
      if (r.toKey === goalKey) {
        return r;
      }
      const pts = r.points3D;
      const segIdx = Math.max(0, Math.min(pts.length - 2, fairy.navSegIndex || 0));
      const curPos = { x: fairy.pos.x, y: fairy.pos.y, z: fairy.pos.z };

      if (r.fromKey === goalKey) {
        const revPts = [curPos];
        for (let i = segIdx; i >= 0; i--) {
          revPts.push(pts[i]);
        }
        return compileAlreadySafePoints(`mid_rev|${goalKey}`, 'mid_route', goalKey, revPts, {
          variantId: r.variantId ?? 0,
          basePairKey: r.basePairKey,
        });
      }

      let viaFromPts = null;
      let viaFromLen = Infinity;
      let viaFromMeta = null;
      let queuedAny = false;
      if (r.fromKey && anchors.has(r.fromKey)) {
        let afterA = r.fromKey === goalKey ? null : planAnchorToAnchor(r.fromKey, goalKey, effDeskId, false, vId);
        if (!afterA && lastRequestWasQueued && fallbackToV0IfQueued && vId > 0) {
          afterA = planAnchorToAnchor(r.fromKey, goalKey, effDeskId, false, 0);
        }
        if (lastRequestWasQueued) queuedAny = true;
        if (afterA) {
          const backPts = [curPos];
          for (let i = segIdx; i >= 0; i--) backPts.push(pts[i]);
          let dBack = 0;
          for (let i = 1; i < backPts.length; i++) {
            dBack += Math.hypot(
              backPts[i].x - backPts[i - 1].x,
              backPts[i].y - backPts[i - 1].y,
              backPts[i].z - backPts[i - 1].z
            );
          }
          viaFromLen = dBack + afterA.pathLengthM + afterA.verticalLengthM * 2.0;
          viaFromPts = [...backPts, ...afterA.points3D];
          viaFromMeta = afterA;
        }
      }

      let viaToPts = null;
      let viaToLen = Infinity;
      let viaToMeta = null;
      if (r.toKey && anchors.has(r.toKey)) {
        let afterB = planAnchorToAnchor(r.toKey, goalKey, effDeskId, false, vId);
        if (!afterB && lastRequestWasQueued && fallbackToV0IfQueued && vId > 0) {
          afterB = planAnchorToAnchor(r.toKey, goalKey, effDeskId, false, 0);
        }
        if (lastRequestWasQueued) queuedAny = true;
        if (afterB) {
          const fwdPts = [curPos];
          for (let i = segIdx + 1; i < pts.length; i++) fwdPts.push(pts[i]);
          let dFwd = 0;
          for (let i = 1; i < fwdPts.length; i++) {
            dFwd += Math.hypot(
              fwdPts[i].x - fwdPts[i - 1].x,
              fwdPts[i].y - fwdPts[i - 1].y,
              fwdPts[i].z - fwdPts[i - 1].z
            );
          }
          viaToLen = dFwd + afterB.pathLengthM + afterB.verticalLengthM * 2.0;
          viaToPts = [...fwdPts, ...afterB.points3D];
          viaToMeta = afterB;
        }
      }

      if (viaFromPts || viaToPts) {
        lastRequestWasQueued = false;
        const useFrom = viaFromLen <= viaToLen;
        const chosen = useFrom ? viaFromPts : viaToPts;
        const chosenMeta = useFrom ? viaFromMeta : viaToMeta;
        const keepAnchorFrom = useFrom ? (r.toKey || 'mid_splice') : (r.fromKey || 'mid_splice');
        return compileAlreadySafePoints(`splice|${goalKey}|V${chosenMeta?.variantId ?? 0}`, keepAnchorFrom, goalKey, chosen, {
          variantId: chosenMeta?.variantId ?? 0,
          basePairKey: chosenMeta?.basePairKey || null,
          shaftAngleDeg: chosenMeta?.shaftAngleDeg ?? null,
        });
      }
      if (queuedAny && !fallbackToV0IfQueued) {
        lastRequestWasQueued = true;
        return null;
      }
    }

    // Case 3：任意網格座標備援（含操控精靈結束或按 H 自動返家時，從天井中央、戶外高空或任意 3D 位置安全銜接網格）
    const ignoreNames = effDeskId > 0 ? new Set([`collider_desk_${effDeskId}`]) : null;
    const fromFree3D = Boolean(fairy._fromPlayerFreePos);
    let floorIdx = 0;
    let layerKey = 'floor_0';
    let snapQueryXZ = { x: fairy.pos.x, z: fairy.pos.z };
    let snapSearchRad = 10;
    const prefixPts = [];

    if (fromFree3D) {
      snapSearchRad = 28;
      prefixPts.push({ x: fairy.pos.x, y: fairy.pos.y, z: fairy.pos.z });
      if (fairy._isOutdoor) {
        // 檢查是否位於 2F 戶外中庭圓盤上 (r_ct <= 14.1m 且高度 >= 3.2m)
        let onCourtyard2F = false;
        if (fairy.pos.y >= 3.2) {
          for (let ci = 0; ci < 6; ci++) {
            const phi = ((30 + ci * 60) * Math.PI) / 180;
            const cx = 79.0 * Math.sin(phi);
            const cz = -79.0 * Math.cos(phi);
            if (Math.hypot(fairy.pos.x - cx, fairy.pos.z - cz) <= 14.1) {
              onCourtyard2F = true;
              break;
            }
          }
        }
        floorIdx = onCourtyard2F ? 1 : 0;
        layerKey = onCourtyard2F ? 'floor_1' : 'outdoor_ground';
      } else {
        let bestDy = Infinity;
        for (let f = 0; f < floors.length; f++) {
          const dy = Math.abs(fairy.pos.y - (floors[f] + FLOOR_CRUISE_OFFSET_M));
          if (dy < bestDy) {
            bestDy = dy;
            floorIdx = f;
          }
        }
        layerKey = `floor_${floorIdx}`;

        // 若目前懸停於某座圓形屋的天井 shaft_k 內部 (r <= 9.15m)，先經由最近淨空 shaft 方位飛越陽台欄杆進入環形走廊
        for (let lk = 1; lk <= 6; lk++) {
          const lc = getLobeCenterXZ(lk);
          const dLobe = Math.hypot(fairy.pos.x - lc.x, fairy.pos.z - lc.z);
          if (dLobe <= 9.15) {
            const rankedP = rankedEightShaftPortalsForPair(lk, fairy.pos, goalAnc.pos);
            if (rankedP.length > 0) {
              const p = rankedP[0];
              const hopY = floors[floorIdx] + SHAFT_RAIL_HOP_OFFSET_M;
              const cruiseY = floors[floorIdx] + FLOOR_CRUISE_OFFSET_M;
              prefixPts.push(
                { x: p.shaftXZ[0], y: fairy.pos.y, z: p.shaftXZ[1] },
                { x: p.shaftXZ[0], y: hopY, z: p.shaftXZ[1] },
                { x: p.balconyXZ[0], y: hopY, z: p.balconyXZ[1] },
                { x: p.balconyXZ[0], y: cruiseY, z: p.balconyXZ[1] }
              );
              snapQueryXZ = { x: p.balconyXZ[0], z: p.balconyXZ[1] };
            }
            break;
          }
        }
      }
    } else {
      let bestDy = Infinity;
      for (let f = 0; f < floors.length; f++) {
        const dy = Math.abs(fairy.pos.y - (floors[f] + FLOOR_CRUISE_OFFSET_M));
        if (dy < bestDy) {
          bestDy = dy;
          floorIdx = f;
        }
      }
      layerKey = floorIdx === 0 && fairy._isOutdoor ? 'outdoor_ground' : `floor_${floorIdx}`;
    }

    const grid = navRuntime.coarseGrids[layerKey];
    const rc = snapToNearestUnblockedRC(grid, snapQueryXZ.x, snapQueryXZ.z, snapSearchRad, grid?.reachableMask);
    if (!rc) return null;

    const goalBase = goalAnc.groupBaseKey || goalKey;
    const goalBaseAnc = anchors.get(goalBase) || goalAnc;
    const cellKey = `cell:${layerKey}:${rc.row}_${rc.col}|${goalBase}|F${floorIdx}->F${goalBaseAnc.floorIndex}|D${effDeskId}|V0`;
    let baseRoute = cacheGet(cellKey);
    if (baseRoute === undefined) {
      if (coldThrottleActive && !fallbackToV0IfQueued && coldComputedInCurrentFrame >= coldBudgetCap) {
        lastRequestWasQueued = true;
        return null;
      }
      if (coldThrottleActive) {
        coldComputedInCurrentFrame += 1;
        if (coldComputedInCurrentFrame > maxColdComputedInAnyFrame) {
          maxColdComputedInAnyFrame = coldComputedInCurrentFrame;
        }
      }
      cacheMisses += 1;
      const cellXZ = gridRCToWorldXZ(grid, rc.row, rc.col);
      let coarseGoal = {
        layerKey: goalBaseAnc.layerKey,
        floorIndex: goalBaseAnc.floorIndex,
        xz: { x: goalBaseAnc.cruisePos.x, z: goalBaseAnc.cruisePos.z },
      };
      let tailPts = null;
      if (goalBaseAnc.kind === 'desk') {
        tailPts = planDeskEntryPoints(goalBaseAnc.deskId, ignoreNames);
        coarseGoal = {
          layerKey: goalBaseAnc.layerKey,
          floorIndex: goalBaseAnc.floorIndex,
          xz: goalBaseAnc.frontXZ,
        };
      }
      const midPts =
        goalBaseAnc.kind !== 'desk' || tailPts
          ? planCoarseSurfaceToSurface(
              { layerKey, floorIndex: floorIdx, xz: cellXZ },
              coarseGoal,
              goalBaseAnc.lobe || 1,
              ignoreNames,
              VARIANT_PROFILES[0]
            )
          : null;

      if (midPts) {
        const all = [];
        appendPts(all, midPts);
        if (tailPts) appendPts(all, tailPts);
        if (all.length > 0) {
          all[all.length - 1] = { ...goalBaseAnc.pos };
        }
        baseRoute = finalizeCompiledRoute(cellKey, `cell:${layerKey}`, goalBase, all, navRuntime, ignoreNames);
      } else {
        baseRoute = null;
      }
      cacheSetSlotBounded(cellKey, baseRoute);
    } else {
      cacheHits += 1;
    }

    if (!baseRoute) return null;
    const cruiseStartY = floors[floorIdx] + FLOOR_CRUISE_OFFSET_M;
    const full = fromFree3D
      ? [
          ...prefixPts,
          { x: snapQueryXZ.x, y: cruiseStartY, z: snapQueryXZ.z },
          ...baseRoute.points3D,
        ]
      : [
          { x: fairy.pos.x, y: cruiseStartY, z: fairy.pos.z },
          ...baseRoute.points3D,
        ];
    if (goalKey !== goalBase) {
      full.push({ ...goalAnc.pos });
    }
    return compileAlreadySafePoints(cellKey, `pos:${layerKey}`, goalKey, full);
  }

  function planReturnHomeFromCurrentState(fairy, homeDeskId, variantId = 0) {
    // 傍晚返家若指定變體尚未快取，自動排入佇列並當趟立即使用已預熱之 V0，確保零延遲準時返家
    return planFromCurrentStateToAnchor(fairy, `desk:${homeDeskId}`, homeDeskId, variantId, {
      fallbackToV0IfQueued: true,
    });
  }

  /**
   * 挑選陽光充電槽位：
   * - preferNearestOnly = true（低電量或高齡）：嚴格選最近槽位
   * - preferNearestOnly = false：支援個性偏愛陽光槽位與不同步橋出口（仍在 <=1.3x 距離範圍內）
   */
  function pickSunAnchorForFairy(
    desk,
    fairy,
    rng,
    { preferNearestOnly = false, isSlotOccupied = null, diversityStrength = 0.7 } = {}
  ) {
    const startRefKey =
      fairy?.navCurrentAnchor && anchors.has(fairy.navCurrentAnchor)
        ? fairy.navCurrentAnchor
        : `desk:${desk.id}`;
    const candidates =
      desk.floor === 1
        ? groundSunByLobe.get(desk.lobe) || []
        : courtyardSunByLobe.get(desk.lobe) || [];
    if (candidates.length === 0) return null;

    const sAnc = anchors.get(startRefKey);
    const ranked = [];
    for (let i = 0; i < candidates.length; i++) {
      const cKey = candidates[i];
      const cAnc = anchors.get(cKey);
      if (!cAnc) continue;
      let distMetric;
      const baseRoute =
        sAnc && isPrewarmComplete
          ? planAnchorToAnchor(sAnc.groupBaseKey || startRefKey, cAnc.groupBaseKey || cKey, desk.id, true, 0)
          : null;
      if (baseRoute) {
        distMetric = baseRoute.pathLengthM + cAnc.slotIndex * 0.22;
      } else {
        const rx = fairy ? fairy.pos.x : desk.frontPosition.x;
        const rz = fairy ? fairy.pos.z : desk.frontPosition.z;
        distMetric = Math.hypot(cAnc.pos.x - rx, cAnc.pos.z - rz) + cAnc.slotIndex * 0.22;
      }
      ranked.push({ key: cKey, groupId: cAnc.groupId, baseKey: cAnc.groupBaseKey, distMetric });
    }
    if (ranked.length === 0) return null;
    ranked.sort((a, b) => a.distMetric - b.distMetric);

    if (preferNearestOnly) {
      return ranked[0].key;
    }

    const div = clamp(Number(diversityStrength) || 0, 0, 1);
    const minDist = ranked[0].distMetric;
    // 允許高 routeStyle / wanderlust 精靈偶爾走另一側步橋出口的陽光槽（但路徑不超過最短陽光點 1.30 倍）
    const routeStyle = clamp(Number(fairy?.personality?.routeStyle ?? 0.5), 0, 1);
    const allowAltBridge = div > 0.05 && rng.next() < routeStyle * div * 0.55;
    const maxDistAllowed = allowAltBridge ? minDist * MAX_ROUTE_LENGTH_RATIO : minDist + 3.2;

    // 若精靈 favoritePlaces 含有某個可達陽光槽，優先考慮該群組空槽
    const favSet = new Set(fairy?.personality?.favoritePlaces || []);
    const validPool = ranked.filter((x) => x.distMetric <= maxDistAllowed);
    const favPool = div > 0.05
      ? validPool.filter((x) => favSet.has(x.key) || favSet.has(x.baseKey))
      : [];

    const chooseFromPool = (pool) => {
      if (pool.length === 0) return null;
      if (typeof isSlotOccupied === 'function') {
        const free = pool.filter((x) => !isSlotOccupied(x.key));
        if (free.length > 0) {
          return free[Math.floor(rng.next() * free.length) % free.length].key;
        }
      }
      return pool[Math.floor(rng.next() * pool.length) % pool.length].key;
    };

    if (favPool.length > 0 && rng.next() < 0.68 * div) {
      const pickedFav = chooseFromPool(favPool);
      if (pickedFav) return pickedFav;
    }

    const pickedValid = chooseFromPool(validPool);
    return pickedValid || ranked[0].key;
  }

  /**
   * 挑選同層環形陽台社交槽位：支援依 sociability 優先靠攏伴侶／同層鄰居所在的小圈
   */
  function pickSocialAnchorForDeskFloor(
    lobe,
    floor,
    rng,
    isSlotOccupied = null,
    preferredNearPos = null
  ) {
    const lfKey = `${lobe}_${floor}`;
    const list = socialSlotsByLobeAndFloor.get(lfKey) || [];
    if (list.length === 0) return null;

    const freeList = typeof isSlotOccupied === 'function'
      ? list.filter((k) => !isSlotOccupied(k))
      : list;
    const pool = freeList.length > 0 ? freeList : list;

    if (preferredNearPos && pool.length > 1) {
      const sorted = [...pool].sort((ka, kb) => {
        const a = anchors.get(ka)?.pos;
        const b = anchors.get(kb)?.pos;
        if (!a || !b) return 0;
        const da = Math.hypot(a.x - preferredNearPos.x, a.z - preferredNearPos.z);
        const db = Math.hypot(b.x - preferredNearPos.x, b.z - preferredNearPos.z);
        return da - db;
      });
      const topN = Math.min(2, sorted.length);
      return sorted[Math.floor(rng.next() * topN) % topN];
    }

    const idx = Math.floor(rng.next() * pool.length) % pool.length;
    return pool[idx];
  }

  function pickOutdoorGroundLeisureAnchor(lobe, rng) {
    const list = leisureKeysByLobe.get(lobe) || [];
    if (list.length === 0) return null;
    const idx = Math.floor(rng.next() * list.length) % list.length;
    return list[idx];
  }

  /**
   * 依精靈個性（wanderlust、sociability、heightPref、favoritePlaces）與當日已造訪紀錄，
   * 加權挑選下一個閒晃／停留目標錨點（窗邊、玻璃步橋、凹口花圃、花園設施、環城休憩座／長椅／花槽／雕塑）
   */
  function pickDiversifiedActivityAnchor(desk, fairy, rng, diversityStrength = 0.7, { isSlotOccupied = null } = {}) {
    const div = clamp(Number(diversityStrength) || 0, 0, 1);
    const p = fairy?.personality || {};
    const wl = clamp(Number(p.wanderlust ?? 0.5), 0, 1);
    const soc = clamp(Number(p.sociability ?? 0.5), 0, 1);
    const hp = clamp(Number(p.heightPref ?? 0.5), 0, 1);
    const favSet = new Set(p.favoritePlaces || []);
    const visitedSet = new Set(fairy?.visitedPlaceKeysToday || []);

    const candidates = [];
    // 1) 同屋同層窗邊觀景
    for (const wk of windowKeysByLobeFloor.get(`${desk.lobe}_${desk.floor}`) || []) {
      candidates.push(wk);
    }
    // 2) 同屋 2F 玻璃步橋觀景
    for (const bk of bridgeKeysByLobe.get(desk.lobe) || []) {
      candidates.push(bk);
    }
    // 3) 相鄰凹口花園與環城步道所有設施標記（好奇心高者涵蓋更遠的環城設施，好奇心低者偏好近處窗邊／步橋／花圃）
    const groundList = leisureKeysByLobe.get(desk.lobe) || [];
    for (let i = 0; i < groundList.length; i++) {
      candidates.push(groundList[i]);
    }
    // 4) 納入 favoritePlaces 中可達的特殊偏愛點
    for (const fk of favSet) {
      if (anchors.has(fk) && !fk.startsWith('desk:')) {
        candidates.push(fk);
      }
    }

    if (candidates.length === 0) return null;

    const weighted = [];
    let sumW = 0;
    const seen = new Set();

    for (let i = 0; i < candidates.length; i++) {
      const k = candidates[i];
      if (seen.has(k)) continue;
      seen.add(k);
      const anc = anchors.get(k);
      if (!anc) continue;

      let w = 1.0;
      const cat = anc.category || anc.kind;

      // 依個性特質加權各類地點
      if (cat === 'window') {
        w = 1.6 + (1.0 - wl) * 1.8 + hp * 0.9 + soc * 0.6;
      } else if (cat === 'glass_bridge') {
        w = 1.5 + hp * 1.4 + wl * 0.9;
      } else if (cat === 'court_garden' || cat === 'court_prop') {
        w = 1.1 + wl * 2.1 + soc * 0.5;
      } else if (cat === 'ring_rest') {
        w = 0.9 + wl * 2.6 + (1.0 - soc) * 0.6;
      } else if (cat === 'ring_bench') {
        w = 0.85 + wl * 2.3 + soc * 0.8;
      } else if (cat === 'ring_sculpture' || cat === 'ring_planter' || cat === 'ring_walk') {
        w = 0.8 + wl * 2.5;
      }

      // 偏愛地點大幅加權
      if (favSet.has(k) || (anc.groupBaseKey && favSet.has(anc.groupBaseKey))) {
        w *= 3.2 + 1.5 * div;
      }

      // 當日尚未造訪過的地點給予新鮮感加成，促使每日造訪更多種類地點
      if (!visitedSet.has(k)) {
        const visitedCats = fairy?.visitedCategoriesToday || [];
        w *= visitedCats.includes(cat) ? 1.15 : 1.85;
      } else {
        w *= 0.32;
      }

      if (typeof isSlotOccupied === 'function' && isSlotOccupied(k)) {
        // 社交高者略願意靠近同伴，獨立者避開已佔用點
        w *= soc > 0.65 ? 0.85 : 0.30;
      }

      if (w > 1e-4) {
        weighted.push({ key: k, w });
        sumW += w;
      }
    }

    if (weighted.length === 0 || sumW <= 1e-9) return candidates[0];
    let r = rng.next() * sumW;
    for (let i = 0; i < weighted.length; i++) {
      r -= weighted[i].w;
      if (r <= 0) return weighted[i].key;
    }
    return weighted[weighted.length - 1].key;
  }

  function getNearbyAlongObjectAnchors(anchorKey) {
    return nearbyAlongLinks.get(anchorKey) || [];
  }

  function serializeCacheState() {
    return {
      dynamicWarmedPairs: dynamicWarmedPairs.map((p) => [...p]),
      pendingColdQueue: pendingColdQueue.map((q) => ({ ...q })),
    };
  }

  function restoreCacheState(state) {
    if (!state) return;
    if (!isPrewarmComplete) {
      prewarmCoreRoutesSync();
    }
    pendingColdQueue.length = 0;
    pendingColdKeySet.clear();
    if (Array.isArray(state.dynamicWarmedPairs)) {
      for (const entry of state.dynamicWarmedPairs) {
        const [sKey, gKey, dId, vId = 0] = entry;
        planAnchorToAnchor(sKey, gKey, dId, true, vId);
        const dynTag = `${sKey}|${gKey}|${dId}|${vId}`;
        if (!dynamicWarmedSet.has(dynTag)) {
          dynamicWarmedSet.add(dynTag);
          dynamicWarmedPairs.push([sKey, gKey, dId, vId]);
        }
      }
    }
    if (Array.isArray(state.pendingColdQueue)) {
      for (const item of state.pendingColdQueue) {
        if (item && item.qKey && !pendingColdKeySet.has(item.qKey)) {
          pendingColdKeySet.add(item.qKey);
          pendingColdQueue.push({ ...item });
        }
      }
    }
  }

  if (prewarmOnInit) {
    prewarmCoreRoutesSync();
  }

  function setDynamicNorthGateAnchor(enabled, worldPos = { x: -2.2, y: 0.88, z: -122.35 }) {
    const key = 'north_gate:port';
    if (!enabled) {
      anchors.delete(key);
      return false;
    }
    // 僅註冊於執行期導航錨點表（不寫入 AI 隨機候選池，確保對模擬 RNG 序列零影響）
    anchors.set(key, {
      key,
      kind: 'north_gate',
      category: 'north_gate',
      lobe: 6,
      sector: 6,
      floor: 1,
      floorIndex: 0,
      layerKey: 'outdoor_ground',
      groupId: 'north_gate_grp',
      groupBaseKey: key,
      slotIndex: 0,
      pos: { x: Number(worldPos.x), y: Number(worldPos.y), z: Number(worldPos.z) },
      cruisePos: { x: Number(worldPos.x), y: FLOOR_CRUISE_OFFSET_M, z: Number(worldPos.z) },
    });
    return true;
  }

  return {
    navRuntime,
    anchors,
    setDynamicNorthGateAnchor,
    prewarmCoreRoutesSync,
    prewarmCoreRoutesAsync,
    isPrewarmComplete: () => isPrewarmComplete,
    beginFrame,
    wasLastRequestQueued: () => lastRequestWasQueued,
    planAnchorToAnchor,
    planFromCurrentStateToAnchor,
    planReturnHomeFromCurrentState,
    pickSunAnchorForFairy,
    pickSocialAnchorForDeskFloor,
    pickSocialAnchorForLobe: (lobe, rng, isSlotOccupied = null) =>
      pickSocialAnchorForDeskFloor(lobe, 1, rng, isSlotOccupied),
    pickOutdoorGroundLeisureAnchor,
    pickDiversifiedActivityAnchor,
    getNearbyAlongObjectAnchors,
    selectVariantForFairy,
    applyPersonalCruiseHeightToRoute,
    getFavoriteCandidatePool: () => favoriteCandidatePool,
    serializeCacheState,
    restoreCacheState,
    getAnchor: (key) => anchors.get(key) || null,
    getCacheStats: () => ({
      cachedRoutes: baseRouteCache.size + slotRouteCache.size,
      baseCachedRoutes: baseRouteCache.size,
      slotCachedRoutes: slotRouteCache.size,
      prewarmedRouteCount,
      isPrewarmComplete,
      cacheHits,
      cacheMisses,
      hitRatePct:
        cacheHits + cacheMisses > 0
          ? Number(((cacheHits / (cacheHits + cacheMisses)) * 100.0).toFixed(2))
          : 0,
      coldBudgetCap,
      maxColdComputedInAnyFrame,
      queuedColdRequestsTotal,
      pendingColdQueueLength: pendingColdQueue.length,
    }),
  };
}
