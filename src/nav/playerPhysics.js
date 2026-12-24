// ==================== src/nav/playerPhysics.js：操控精靈專用 3D 空間網格碰撞與樓板／欄杆物理引擎 ====================
// 職責：
// 1. 對 world_markers.json 的 4,276 筆碰撞體建立 4m × 4m 2D 空間雜湊桶（Spatial Grid Index），單次碰撞檢查 < 0.01 ms。
// 2. 嚴格阻擋穿牆、穿玻璃與穿桌機（含自己的桌機本體亦為實體不可穿透）。
// 3. 欄杆飛越規則沿用導航設定：railing 類別碰撞體於高度 >= 欄杆上緣 + 0.22m（約樓板 + 1.32m）時可平滑飛越。
// 4. 室內樓板與天井開口規則：圓形屋環形走廊與房間受樓層樓板（0 / 4.5 / 9.0 / 13.5 / 17.75 m）約束，
//    僅中央大廳挑空與 6 座垂直飛行井 shaft_k（半徑 <= 8.82 m）可自由跨樓層升降；戶外 2F 中庭平台與步橋具實體踏面。

import {
  NAV_CONSTANTS,
  preprocessColliders,
  segmentHitsCollider3D,
  pointHitsColliderXZ,
} from './navCore.js';
import { getLobeCenterXZ, sdfFlower2D } from '../sim/rules.js';

const CELL_SIZE_M = 4.0;
export const FAIRY_COLLISION_RADIUS_M = NAV_CONSTANTS.FAIRY_RADIUS_M; // 0.15 m（8× 顯示尺度下包覆長袍中段）
const FAIRY_RADIUS_XZ_M = FAIRY_COLLISION_RADIUS_M;
const SOLID_MARGIN_Y_M = 0.06;
const RAILING_CLEAR_ABOVE_TOP_M = 0.22; // 欄杆上緣 + 0.22m (yf + 1.32m) 以上可飛越，與導航規則一致
const FLOOR_SLAB_HALF_THICK_M = 0.16;
const MIN_WORLD_Y_M = 0.08;
const MAX_INDOOR_CEIL_Y_M = 17.65;
export const DOME_INNER_RADIUS_M = 122.4;

// 六座 2F 戶外中庭圓形平台中心 (r = 79m, φ = 30° + 60°*(k-1), 半徑 14.0m, y = 4.5m)
const COURTYARD_CENTERS_XZ = Object.freeze(
  Array.from({ length: 6 }, (_, idx) => {
    const phiRad = ((30 + idx * 60) * Math.PI) / 180;
    return Object.freeze({
      id: idx + 1,
      x: 79.0 * Math.sin(phiRad),
      z: -79.0 * Math.cos(phiRad),
      radiusM: 14.05,
    });
  })
);

function isInsideAnyLobeShaftXZ(x, z, shaftClearRadiusM = 8.82) {
  const r2 = shaftClearRadiusM * shaftClearRadiusM;
  for (let k = 1; k <= 6; k++) {
    const c = getLobeCenterXZ(k);
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz <= r2) {
      return true;
    }
  }
  return false;
}

function isOnOutdoor2FCourtyardOrBridgeXZ(x, z, bridges = null) {
  for (let i = 0; i < COURTYARD_CENTERS_XZ.length; i++) {
    const ct = COURTYARD_CENTERS_XZ[i];
    const dx = x - ct.x;
    const dz = z - ct.z;
    if (dx * dx + dz * dz <= ct.radiusM * ct.radiusM) {
      return true;
    }
  }
  if (Array.isArray(bridges)) {
    for (let i = 0; i < bridges.length; i++) {
      const b = bridges[i];
      const ax = b.doorXZ[0];
      const az = b.doorXZ[1];
      const bx = b.exitXZ[0];
      const bz = b.exitXZ[1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      if (lenSq < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / lenSq));
      const px = ax + vx * t;
      const pz = az + vz * t;
      const halfW = (b.clearWidthM || 2.6) * 0.52;
      if ((x - px) * (x - px) + (z - pz) * (z - pz) <= halfW * halfW) {
        return true;
      }
    }
  }
  return false;
}

export function createPlayerPhysicsEngine(rawColliders = [], navData = null) {
  const allColliders = preprocessColliders(rawColliders);
  const buckets = new Map();
  let queryStamp = 1;

  for (let i = 0; i < allColliders.length; i++) {
    const c = allColliders[i];
    const r = c.boundRadiusXZ + FAIRY_RADIUS_XZ_M + 0.25;
    const gx0 = Math.floor((c.cx - r) / CELL_SIZE_M);
    const gx1 = Math.floor((c.cx + r) / CELL_SIZE_M);
    const gz0 = Math.floor((c.cz - r) / CELL_SIZE_M);
    const gz1 = Math.floor((c.cz + r) / CELL_SIZE_M);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const key = `${gx}_${gz}`;
        let list = buckets.get(key);
        if (!list) {
          list = [];
          buckets.set(key, list);
        }
        list.push(c);
      }
    }
  }

  const floors = Array.isArray(navData?.floors) && navData.floors.length >= 4
    ? navData.floors
    : [0, 4.5, 9.0, 13.5];
  const bridges = navData?.portals?.courtyardBridges || [];

  // 北側維修門動態碰撞狀態：F7 解鎖前不可見亦不可進入該凹槽區；解鎖後切換為實體門框／門扇與立柱碰撞
  const northGateState = {
    revealed: false,
    opened: false,
  };
  const dynamicGatePreF7 = preprocessColliders([
    {
      name: 'collider_north_gate_hidden',
      category: 'wall',
      shape: 'box',
      center: [-2.05, 1.5, -122.75],
      size: [3.4, 3.1, 1.9],
      quaternion: [0, 0, 0, 1],
    },
  ]);
  const dynamicGateClosed = preprocessColliders([
    {
      name: 'collider_north_gate_frame_l',
      category: 'wall',
      shape: 'box',
      center: [-3.21, 1.43, -123.35],
      size: [0.16, 2.86, 0.3],
      quaternion: [0, 0, 0, 1],
    },
    {
      name: 'collider_north_gate_frame_r',
      category: 'wall',
      shape: 'box',
      center: [-1.19, 1.43, -123.35],
      size: [0.16, 2.86, 0.3],
      quaternion: [0, 0, 0, 1],
    },
    {
      name: 'collider_north_gate_leaf',
      category: 'wall',
      shape: 'box',
      center: [-2.2, 1.41, -123.32],
      size: [1.9, 2.76, 0.12],
      quaternion: [0, 0, 0, 1],
    },
    {
      name: 'collider_north_gate_pedestal',
      category: 'desk',
      shape: 'box',
      center: [-0.88, 0.51, -123.21],
      size: [0.24, 1.04, 0.2],
      quaternion: [0, 0, 0, 1],
    },
  ]);
  const dynamicGateOpened = dynamicGateClosed.filter((c) => c.name !== 'collider_north_gate_leaf');

  function getActiveNorthGateColliders() {
    if (!northGateState.revealed) return dynamicGatePreF7;
    return northGateState.opened ? dynamicGateOpened : dynamicGateClosed;
  }

  const perfStats = {
    lastCheckMs: 0,
    windowSumMs: 0,
    windowMaxMs: 0,
    windowCount: 0,
    avgMs: 0,
    peakMs: 0,
    totalCollisions: 0,
  };

  function queryCandidates(minX, maxX, minY, maxY, minZ, maxZ) {
    const gx0 = Math.floor((minX - 0.35) / CELL_SIZE_M);
    const gx1 = Math.floor((maxX + 0.35) / CELL_SIZE_M);
    const gz0 = Math.floor((minZ - 0.35) / CELL_SIZE_M);
    const gz1 = Math.floor((maxZ + 0.35) / CELL_SIZE_M);
    const loY = minY - 0.30;
    const hiY = maxY + 0.30;

    queryStamp = (queryStamp + 1) | 0;
    if (queryStamp <= 0) queryStamp = 1;
    const stamp = queryStamp;

    const out = [];
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = buckets.get(`${gx}_${gz}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const c = list[k];
          if (c._playerStamp === stamp) continue;
          c._playerStamp = stamp;
          if (c.maxY >= loY && c.minY <= hiY) {
            out.push(c);
          }
        }
      }
    }

    // 若查詢範圍靠近北側維修門區域 (z < -119, |x| < 8)，附加對應階段的北門動態碰撞體
    if (minZ < -119.0 && maxX > -8.0 && minX < 6.0) {
      const dynCols = getActiveNorthGateColliders();
      for (let i = 0; i < dynCols.length; i++) {
        const dc = dynCols[i];
        if (dc.maxY >= loY && dc.minY <= hiY) {
          out.push(dc);
        }
      }
    }
    return out;
  }

  function hitsAnyColliderSegment(p0, p1, candidates) {
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      // 欄杆（railing）：高度 >= 欄杆上緣 + 0.22m 時可自由飛越；低於此高度則阻擋水平穿越
      if (c.category === 'railing') {
        const minSegY = Math.min(p0.y, p1.y);
        if (minSegY >= c.maxY + RAILING_CLEAR_ABOVE_TOP_M) {
          continue;
        }
        if (segmentHitsCollider3D(p0, p1, c, FAIRY_RADIUS_XZ_M, RAILING_CLEAR_ABOVE_TOP_M)) {
          return c;
        }
      } else {
        if (segmentHitsCollider3D(p0, p1, c, FAIRY_RADIUS_XZ_M, SOLID_MARGIN_Y_M)) {
          return c;
        }
      }
    }
    return null;
  }

  function pointClearAt(pt, candidates) {
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const topPad = c.category === 'railing' ? RAILING_CLEAR_ABOVE_TOP_M : SOLID_MARGIN_Y_M;
      if (pt.y < c.minY - SOLID_MARGIN_Y_M || pt.y > c.maxY + topPad) continue;
      if (pointHitsColliderXZ(pt.x, pt.z, c, FAIRY_RADIUS_XZ_M)) {
        return false;
      }
    }
    return true;
  }

  /**
   * 檢查水平樓板與外罩穹頂約束：防止在房間／走廊直接上下穿過實心樓板，僅允許於天井 shaft_k 或挑空大廳升降
   */
  function checkVerticalSlabAndDomeClear(p0, p1) {
    if (p1.y < MIN_WORLD_Y_M) return { ok: false, clampedY: MIN_WORLD_Y_M };

    // 外罩內殼球面邊界
    const r3dSq = p1.x * p1.x + p1.y * p1.y + p1.z * p1.z;
    if (r3dSq > DOME_INNER_RADIUS_M * DOME_INNER_RADIUS_M) {
      return { ok: false, clampedY: p0.y };
    }

    const midX = 0.5 * (p0.x + p1.x);
    const midZ = 0.5 * (p0.z + p1.z);
    const sdf = sdfFlower2D(midX, midZ);
    const isIndoor = sdf < -0.10;

    if (isIndoor) {
      if (p1.y > MAX_INDOOR_CEIL_Y_M) {
        return { ok: false, clampedY: MAX_INDOOR_CEIL_Y_M };
      }
      const distCenter = Math.hypot(midX, midZ);
      const inHubAtrium = distCenter < 26.2;
      const inLobeShaft = isInsideAnyLobeShaftXZ(midX, midZ, 8.82);

      // 非挑空區（房間與環形陽台走廊）不可穿越 2F / 3F / 4F 樓板 (y = 4.5, 9.0, 13.5)
      if (!inHubAtrium && !inLobeShaft) {
        for (let f = 1; f < floors.length; f++) {
          const slabY = floors[f];
          const lo = slabY - FLOOR_SLAB_HALF_THICK_M;
          const hi = slabY + FLOOR_SLAB_HALF_THICK_M;
          const crossesDown = p0.y >= hi - 1e-4 && p1.y < hi;
          const crossesUp = p0.y <= lo + 1e-4 && p1.y > lo;
          const entersSlab = p1.y > lo && p1.y < hi;
          if (crossesDown) return { ok: false, clampedY: hi };
          if (crossesUp) return { ok: false, clampedY: lo };
          if (entersSlab) {
            return { ok: false, clampedY: p0.y >= slabY ? hi : lo };
          }
        }
      }
    } else {
      // 戶外 2F 中庭平台與步橋樓板 (y = 4.5m)
      if (isOnOutdoor2FCourtyardOrBridgeXZ(midX, midZ, bridges)) {
        const slabY = 4.5;
        const lo = slabY - 0.22;
        const hi = slabY + 0.08;
        if (p0.y >= hi - 1e-4 && p1.y < hi) return { ok: false, clampedY: hi };
        if (p0.y <= lo + 1e-4 && p1.y > lo) return { ok: false, clampedY: lo };
        if (p1.y > lo && p1.y < hi) {
          return { ok: false, clampedY: p0.y >= slabY ? hi : lo };
        }
      }
    }

    return { ok: true, clampedY: p1.y };
  }

  /**
   * 解析操控精靈 3D 單步移動（含沿牆滑動與撞擊回報）
   */
  function resolvePlayerMove3D(curPos, delta) {
    const t0 = performance.now();

    const dx = Number(delta.x) || 0;
    const dy = Number(delta.y) || 0;
    const dz = Number(delta.z) || 0;
    if (Math.abs(dx) < 1e-7 && Math.abs(dy) < 1e-7 && Math.abs(dz) < 1e-7) {
      return {
        pos: { x: curPos.x, y: curPos.y, z: curPos.z },
        horizMovedM: 0,
        climbMovedM: 0,
        hitObstacle: false,
        hitColliderName: null,
        checkMs: 0,
      };
    }

    const minX = Math.min(curPos.x, curPos.x + dx) - FAIRY_RADIUS_XZ_M;
    const maxX = Math.max(curPos.x, curPos.x + dx) + FAIRY_RADIUS_XZ_M;
    const minY = Math.min(curPos.y, curPos.y + dy) - 0.25;
    const maxY = Math.max(curPos.y, curPos.y + dy) + 0.35;
    const minZ = Math.min(curPos.z, curPos.z + dz) - FAIRY_RADIUS_XZ_M;
    const maxZ = Math.max(curPos.z, curPos.z + dz) + FAIRY_RADIUS_XZ_M;

    const candidates = queryCandidates(minX, maxX, minY, maxY, minZ, maxZ);

    // 若起點意外處於輕微擦邊狀態，允許往遠離障礙方向脫困
    const startClear = pointClearAt(curPos, candidates);

    let nextX = curPos.x;
    let nextY = curPos.y;
    let nextZ = curPos.z;
    let hitObstacle = false;
    let hitColliderName = null;

    // 1. 先處理水平 XZ 位移（支援單軸滑動 ＋ 斜角 OBB／圓柱／穹頂圓弧切線滑動，防止卡死）
    if (Math.abs(dx) > 1e-7 || Math.abs(dz) > 1e-7) {
      const tryXZ = { x: curPos.x + dx, y: curPos.y, z: curPos.z + dz };
      const slabXZ = checkVerticalSlabAndDomeClear(curPos, tryXZ);
      const colHitXZ = slabXZ.ok ? hitsAnyColliderSegment(curPos, tryXZ, candidates) : { name: 'slab_or_dome', _isDomeOrSlab: true };

      if (!colHitXZ) {
        nextX = tryXZ.x;
        nextZ = tryXZ.z;
      } else {
        hitObstacle = true;
        hitColliderName = colHitXZ.name || 'obstacle';

        // 建立候選切線滑動向量清單（單軸 X / Z ＋ 碰撞面切線投影）
        const slideVecs = [
          { sx: dx, sz: 0 },
          { sx: 0, sz: dz },
        ];

        if (colHitXZ._isDomeOrSlab) {
          // 穹頂內壁圓弧切線滑動
          const rXZ = Math.hypot(curPos.x, curPos.z);
          if (rXZ > 1e-4) {
            const tx = -curPos.z / rXZ;
            const tz = curPos.x / rXZ;
            const proj = dx * tx + dz * tz;
            slideVecs.push({ sx: tx * proj, sz: tz * proj });
          }
        } else if (colHitXZ.isCylinder) {
          const rx = curPos.x - colHitXZ.cx;
          const rz = curPos.z - colHitXZ.cz;
          const rl = Math.hypot(rx, rz);
          if (rl > 1e-4) {
            const tx = -rz / rl;
            const tz = rx / rl;
            const proj = dx * tx + dz * tz;
            slideVecs.push({ sx: tx * proj, sz: tz * proj });
          }
        } else if (Number.isFinite(colHitXZ.cosT) && Number.isFinite(colHitXZ.sinT)) {
          // 斜向 OBB 兩個局部軸切線方向：T1 = (cosT, -sinT), T2 = (sinT, cosT)
          const t1x = colHitXZ.cosT;
          const t1z = -colHitXZ.sinT;
          const p1 = dx * t1x + dz * t1z;
          slideVecs.push({ sx: t1x * p1, sz: t1z * p1 });

          const t2x = colHitXZ.sinT;
          const t2z = colHitXZ.cosT;
          const p2 = dx * t2x + dz * t2z;
          slideVecs.push({ sx: t2x * p2, sz: t2z * p2 });
        }

        // 同時加入兩段折減比例 (1.0 與 0.5) 讓內角交界處也能順暢滑出
        let bestForwardDot = 1e-9;
        let bestPt = null;
        for (let si = 0; si < slideVecs.length; si++) {
          const sv = slideVecs[si];
          const slen = Math.hypot(sv.sx, sv.sz);
          if (slen < 1e-6) continue;
          for (const scale of [1.0, 0.5]) {
            const cxTry = curPos.x + sv.sx * scale;
            const czTry = curPos.z + sv.sz * scale;
            const ptTry = { x: cxTry, y: curPos.y, z: czTry };
            const fwdDot = (cxTry - curPos.x) * dx + (czTry - curPos.z) * dz;
            if (fwdDot <= bestForwardDot) continue;
            if (
              checkVerticalSlabAndDomeClear(curPos, ptTry).ok &&
              !hitsAnyColliderSegment(curPos, ptTry, candidates)
            ) {
              bestForwardDot = fwdDot;
              bestPt = ptTry;
              break;
            }
          }
        }

        if (bestPt) {
          nextX = bestPt.x;
          nextZ = bestPt.z;
        } else if (!startClear) {
          // 起點微擦邊安全脫困：優先採用目標點（若乾淨），否則搜尋 8 方位最小推離方向
          if (checkVerticalSlabAndDomeClear(curPos, tryXZ).ok && pointClearAt(tryXZ, candidates)) {
            nextX = tryXZ.x;
            nextZ = tryXZ.z;
            hitObstacle = false;
          } else {
            const stepLen = Math.max(0.04, Math.hypot(dx, dz));
            for (let a = 0; a < 8; a++) {
              const ang = (a / 8) * Math.PI * 2;
              const esc = {
                x: curPos.x + Math.cos(ang) * stepLen,
                y: curPos.y,
                z: curPos.z + Math.sin(ang) * stepLen,
              };
              if (checkVerticalSlabAndDomeClear(curPos, esc).ok && pointClearAt(esc, candidates)) {
                nextX = esc.x;
                nextZ = esc.z;
                break;
              }
            }
          }
        }
      }
    }

    // 2. 再處理垂直 Y 升降
    if (Math.abs(dy) > 1e-7) {
      const midPt = { x: nextX, y: curPos.y, z: nextZ };
      const tryY = { x: nextX, y: curPos.y + dy, z: nextZ };
      const slabY = checkVerticalSlabAndDomeClear(midPt, tryY);
      if (!slabY.ok) {
        nextY = slabY.clampedY;
        if (Math.abs(nextY - (curPos.y + dy)) > 1e-3 && curPos.y > MIN_WORLD_Y_M + 0.02) {
          hitObstacle = true;
          hitColliderName = hitColliderName || 'floor_slab';
        }
      } else {
        const colHitY = hitsAnyColliderSegment(midPt, tryY, candidates);
        if (!colHitY) {
          nextY = tryY.y;
        } else {
          hitObstacle = true;
          hitColliderName = hitColliderName || colHitY.name || 'obstacle_y';
        }
      }
    }

    const horizMovedM = Math.hypot(nextX - curPos.x, nextZ - curPos.z);
    const climbMovedM = Math.abs(nextY - curPos.y);

    const elapsedMs = performance.now() - t0;
    perfStats.lastCheckMs = elapsedMs;
    perfStats.windowSumMs += elapsedMs;
    if (elapsedMs > perfStats.windowMaxMs) perfStats.windowMaxMs = elapsedMs;
    perfStats.windowCount += 1;
    if (perfStats.windowCount >= 60) {
      perfStats.avgMs = Number((perfStats.windowSumMs / perfStats.windowCount).toFixed(4));
      perfStats.peakMs = Number(perfStats.windowMaxMs.toFixed(4));
      perfStats.windowSumMs = 0;
      perfStats.windowMaxMs = 0;
      perfStats.windowCount = 0;
    }
    if (hitObstacle) {
      perfStats.totalCollisions += 1;
    }

    return {
      pos: { x: nextX, y: nextY, z: nextZ },
      horizMovedM,
      climbMovedM,
      hitObstacle,
      hitColliderName,
      checkMs: elapsedMs,
    };
  }

  function setNorthGateState({ revealed, opened } = {}) {
    if (typeof revealed === 'boolean') northGateState.revealed = revealed;
    if (typeof opened === 'boolean') northGateState.opened = opened;
  }

  function pointClearAtWorld(pt, radiusM = FAIRY_RADIUS_XZ_M) {
    if (!pt || pt.y < MIN_WORLD_Y_M) return false;
    const r3dSq = pt.x * pt.x + pt.y * pt.y + pt.z * pt.z;
    if (r3dSq > DOME_INNER_RADIUS_M * DOME_INNER_RADIUS_M) return false;
    const cands = queryCandidates(
      pt.x - radiusM,
      pt.x + radiusM,
      pt.y - 0.25,
      pt.y + 0.35,
      pt.z - radiusM,
      pt.z + radiusM
    );
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      const topPad = c.category === 'railing' ? RAILING_CLEAR_ABOVE_TOP_M : SOLID_MARGIN_Y_M;
      if (pt.y < c.minY - SOLID_MARGIN_Y_M || pt.y > c.maxY + topPad) continue;
      if (pointHitsColliderXZ(pt.x, pt.z, c, radiusM)) {
        return false;
      }
    }
    return true;
  }

  /**
   * 相機防穿牆檢查：由目標點 targetPos (胸腔) 向理想相機位置 desiredCamPos 檢測實心牆體／桌機／樓板／穹頂，
   * 若視線受阻則以二分搜尋縮短相機距離並保留安全邊距，避免相機穿入牆後或樓板內。
   */
  function resolveCameraPosition3D(targetPos, desiredCamPos, { minCamDist = 0.24, camMarginM = 0.11 } = {}) {
    const vx = desiredCamPos.x - targetPos.x;
    const vy = desiredCamPos.y - targetPos.y;
    const vz = desiredCamPos.z - targetPos.z;
    const fullDist = Math.hypot(vx, vy, vz);
    if (fullDist < 1e-4) {
      return { x: desiredCamPos.x, y: desiredCamPos.y, z: desiredCamPos.z, clamped: false, distM: 0 };
    }

    const minX = Math.min(targetPos.x, desiredCamPos.x) - camMarginM;
    const maxX = Math.max(targetPos.x, desiredCamPos.x) + camMarginM;
    const minY = Math.min(targetPos.y, desiredCamPos.y) - camMarginM;
    const maxY = Math.max(targetPos.y, desiredCamPos.y) + camMarginM;
    const minZ = Math.min(targetPos.z, desiredCamPos.z) - camMarginM;
    const maxZ = Math.max(targetPos.z, desiredCamPos.z) + camMarginM;
    // 精靈停在插孔旁或桌面上時，注視點已在桌機碰撞盒的外擴範圍內，任何方向都會算成被擋而把鏡頭壓到最近；
    // 這種「起點就在裡面」的桌機不列入阻擋，牆體等其他碰撞體維持嚴格判定
    const candidates = queryCandidates(minX, maxX, minY, maxY, minZ, maxZ).filter(
      (c) => c.category !== 'desk' || !segmentHitsCollider3D(targetPos, targetPos, c, camMarginM, 0.05)
    );

    const isSegmentClearForCam = (pEnd) => {
      if (pEnd.y < MIN_WORLD_Y_M + 0.04) return false;
      if (!checkVerticalSlabAndDomeClear(targetPos, pEnd).ok) return false;
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        // 半透明薄玻璃欄杆不強制拉近相機，避免飛過陽台邊緣時鏡頭劇烈跳動；牆體與桌機則嚴格阻擋
        if (c.category === 'railing') continue;
        if (segmentHitsCollider3D(targetPos, pEnd, c, camMarginM, 0.05)) {
          return false;
        }
      }
      return true;
    };

    if (isSegmentClearForCam(desiredCamPos)) {
      return {
        x: desiredCamPos.x,
        y: desiredCamPos.y,
        z: desiredCamPos.z,
        clamped: false,
        distM: fullDist,
      };
    }

    let lo = 0.0;
    let hi = 1.0;
    const probe = { x: 0, y: 0, z: 0 };
    for (let iter = 0; iter < 7; iter++) {
      const mid = 0.5 * (lo + hi);
      probe.x = targetPos.x + vx * mid;
      probe.y = targetPos.y + vy * mid;
      probe.z = targetPos.z + vz * mid;
      if (isSegmentClearForCam(probe)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const safeDist = Math.max(Math.min(minCamDist, fullDist), lo * fullDist - 0.06);
    const ratio = safeDist / fullDist;
    return {
      x: targetPos.x + vx * ratio,
      y: Math.max(MIN_WORLD_Y_M + 0.04, targetPos.y + vy * ratio),
      z: targetPos.z + vz * ratio,
      clamped: true,
      distM: safeDist,
    };
  }

  return {
    resolvePlayerMove3D,
    resolveCameraPosition3D,
    pointClearAtWorld,
    setNorthGateState,
    getNorthGateState: () => ({ ...northGateState }),
    isOnOutdoor2FCourtyardOrBridgeXZ: (x, z) => isOnOutdoor2FCourtyardOrBridgeXZ(x, z, bridges),
    isInsideAnyLobeShaftXZ,
    getCollisionPerfStats: () => ({
      lastCheckMs: Number(perfStats.lastCheckMs.toFixed(4)),
      avgMs: perfStats.avgMs || Number(perfStats.lastCheckMs.toFixed(4)),
      peakMs: Math.max(perfStats.peakMs, Number(perfStats.lastCheckMs.toFixed(4))),
      totalCollisions: perfStats.totalCollisions,
    }),
  };
}
