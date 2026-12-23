// ==================== src/fairyMotion.js：純顯示層飛行自然化與碰撞安全曲線模組 ====================
// 注意：本模組僅服務視覺顯示層（fairyManager.js），完全不讀寫、不影響 src/sim/ 內任何模擬狀態、
// 耗電、路徑選擇、出生或死亡判定；關閉自然化時 100% 還原原始模擬座標與朝向。

import * as THREE from 'three';
import {
  NAV_CONSTANTS,
  preprocessColliders,
  segmentClearOfColliders3D,
} from './nav/navCore.js';
import { USB_FRONT_HOVER_OFFSET_M } from './sim/config.js';

const TWO_PI = Math.PI * 2.0;
const MAX_TILT_RAD = THREE.MathUtils.degToRad(15.0); // 傾斜角度硬上限 ≤ 15°
const MAX_LAG_SNAP_M = 0.50;                         // 顯示位置落後超過 0.5 m 直接吸附（支援 20× / 100× 高倍速）

// 碰撞驗證環境（唯讀，沿用既有 world_markers.json colliders 與 0.15 m 精靈半徑，並建立 4m×4m 空間桶加速查詢）
let _colliderCtx = null;
const _displayRouteCache = new Map();
const MAX_DISPLAY_ROUTE_CACHE = 2400;
const SPATIAL_CELL_M = 4.0;

export const DEFAULT_FLIGHT_STYLE = Object.freeze({
  disableNaturalization: false, // true = 關閉自然化（對照用）
  smoothTime: 0.20,             // 臨界阻尼彈簧時間常數 (0.15–0.30 s 區間預設 0.20 s)
  tiltStrength: 1.0,            // 傾斜強度（前傾 + 轉彎內傾，總傾角上限 ≤ 15°）
  swayStrength: 1.0,            // 飄動強度（飛行上下起伏與左右微擺，1.0 對應約 3–6 cm 實際幅度）
  wingResponseStrength: 1.0,    // 翅膀拍動隨速度與爬升／滑翔變化強度
});

/**
 * 初始化顯示層路徑圓滑所需的唯讀碰撞體空間雜湊索引（將每處轉角碰撞查詢由 O(4430) 降至 O(5)，單條曲線建置 < 0.02 ms）
 */
export function initFairyMotionColliders(rawColliders = [], floorHeights = [0, 4.5, 9.0, 13.5]) {
  const all = preprocessColliders(rawColliders);
  const buckets = new Map();

  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    const r = c.boundRadiusXZ + 0.25;
    const gx0 = Math.floor((c.cx - r) / SPATIAL_CELL_M);
    const gx1 = Math.floor((c.cx + r) / SPATIAL_CELL_M);
    const gz0 = Math.floor((c.cz - r) / SPATIAL_CELL_M);
    const gz1 = Math.floor((c.cz + r) / SPATIAL_CELL_M);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const key = `${gx}_${gz}`;
        let arr = buckets.get(key);
        if (!arr) {
          arr = [];
          buckets.set(key, arr);
        }
        arr.push(c);
      }
    }
  }

  _colliderCtx = {
    allColliders: all,
    buckets,
    floors: floorHeights,
    fairyRadiusM: NAV_CONSTANTS.FAIRY_RADIUS_M, // 0.15 m
    queryStamp: 1,
  };
  _displayRouteCache.clear();
}

export function clearFairyMotionRouteCache() {
  _displayRouteCache.clear();
}

function shortestAngleDiffRad(fromRad, toRad) {
  let d = ((toRad - fromRad + Math.PI) % TWO_PI) - Math.PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

function sameYSafePush(arr, pt) {
  if (arr.length === 0) return true;
  const last = arr[arr.length - 1];
  return Math.hypot(pt.x - last.x, pt.y - last.y, pt.z - last.z) > 1e-4;
}

/**
 * 以 3D 包圍盒 + 4m×4m 空間桶快速篩選轉角局部碰撞體
 */
function queryLocalColliders3D(minX, maxX, minY, maxY, minZ, maxZ, padXZ = 0.25, padY = 0.12) {
  if (!_colliderCtx || !_colliderCtx.buckets) return [];
  const loY = minY - padY;
  const hiY = maxY + padY;
  const gx0 = Math.floor((minX - padXZ) / SPATIAL_CELL_M);
  const gx1 = Math.floor((maxX + padXZ) / SPATIAL_CELL_M);
  const gz0 = Math.floor((minZ - padXZ) / SPATIAL_CELL_M);
  const gz1 = Math.floor((maxZ + padXZ) / SPATIAL_CELL_M);

  const stamp = (_colliderCtx.queryStamp = (_colliderCtx.queryStamp + 1) | 0);
  const out = [];
  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gz = gz0; gz <= gz1; gz++) {
      const cell = _colliderCtx.buckets.get(`${gx}_${gz}`);
      if (!cell) continue;
      for (let k = 0; k < cell.length; k++) {
        const c = cell[k];
        if (c._qStamp === stamp) continue;
        c._qStamp = stamp;
        if (c.maxY >= loY && c.minY <= hiY) {
          out.push(c);
        }
      }
    }
  }
  return out;
}

/**
 * 對單一路徑進行兩階段嚴格防撞 3D 平滑（不更動模擬層路線，僅供顯示層使用）：
 * 1) 垂直段 ↔ 水平段之間的 3D 二次貝茲緩和曲線（半徑最高 0.85 m，消除 shaft 進出與飛越欄杆的 90° 直角折線）
 * 2) 加大半徑的水平轉角圓角（半徑最高 1.15 m，並可安全跨過短弦微折角做更寬順圓弧）
 * 每一處進線、圓弧分段與出線皆通過既有碰撞體檢查（segmentClearOfColliders3D），絕不新增任何碰撞穿插。
 */
function roundPass3D(srcPts, radiusHorizM, radiusVertM, allColliders, fairyRadiusM, ignoreNames) {
  if (!srcPts || srcPts.length <= 2) return srcPts ? srcPts.map((p) => ({ ...p })) : [];
  const out = [{ x: srcPts[0].x, y: srcPts[0].y, z: srcPts[0].z }];

  for (let i = 1; i < srcPts.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = srcPts[i];
    const next = srcPts[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dz1 = curr.z - prev.z;
    const len1 = Math.hypot(dx1, dy1, dz1);

    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const dz2 = next.z - curr.z;
    const len2 = Math.hypot(dx2, dy2, dz2);

    if (len1 < 0.16 || len2 < 0.16) {
      if (sameYSafePush(out, curr)) out.push({ x: curr.x, y: curr.y, z: curr.z });
      continue;
    }

    const u1x = dx1 / len1;
    const u1y = dy1 / len1;
    const u1z = dz1 / len1;
    const u2x = dx2 / len2;
    const u2y = dy2 / len2;
    const u2z = dz2 / len2;

    const dot3 = u1x * u2x + u1y * u2y + u1z * u2z;
    if (dot3 > 0.994 || dot3 < -0.96) {
      if (sameYSafePush(out, curr)) out.push({ x: curr.x, y: curr.y, z: curr.z });
      continue;
    }

    const isVerticalTransition = Math.abs(dy1) > 0.08 || Math.abs(dy2) > 0.08;
    const targetR = isVerticalTransition ? radiusVertM : radiusHorizM;
    const maxTrim1 = Math.min(targetR, len1 * 0.45);
    const maxTrim2 = Math.min(targetR, len2 * 0.45);
    const arcSubdivs = 6;

    const minX = Math.min(prev.x, curr.x, next.x);
    const maxX = Math.max(prev.x, curr.x, next.x);
    const minY = Math.min(prev.y, curr.y, next.y);
    const maxY = Math.max(prev.y, curr.y, next.y);
    const minZ = Math.min(prev.z, curr.z, next.z);
    const maxZ = Math.max(prev.z, curr.z, next.z);
    const localCols = allColliders.length > 0 ? queryLocalColliders3D(minX, maxX, minY, maxY, minZ, maxZ) : [];

    let acceptedArc = null;
    for (const scale of [1.0, 0.72, 0.48, 0.28]) {
      const t1 = maxTrim1 * scale;
      const t2 = maxTrim2 * scale;
      if (t1 < 0.06 || t2 < 0.06) break;

      const pEntry = {
        x: curr.x - u1x * t1,
        y: curr.y - u1y * t1,
        z: curr.z - u1z * t1,
      };
      const pExit = {
        x: curr.x + u2x * t2,
        y: curr.y + u2y * t2,
        z: curr.z + u2z * t2,
      };

      const arcPts = [pEntry];
      for (let s = 1; s < arcSubdivs; s++) {
        const t = s / arcSubdivs;
        const omt = 1.0 - t;
        arcPts.push({
          x: omt * omt * pEntry.x + 2 * omt * t * curr.x + t * t * pExit.x,
          y: omt * omt * pEntry.y + 2 * omt * t * curr.y + t * t * pExit.y,
          z: omt * omt * pEntry.z + 2 * omt * t * curr.z + t * t * pExit.z,
        });
      }
      arcPts.push(pExit);

      let clear = true;
      if (localCols.length > 0) {
        if (
          !segmentClearOfColliders3D(prev, pEntry, localCols, fairyRadiusM, 0.03, ignoreNames) ||
          !segmentClearOfColliders3D(pExit, next, localCols, fairyRadiusM, 0.03, ignoreNames)
        ) {
          clear = false;
        } else {
          for (let s = 0; s < arcPts.length - 1; s++) {
            if (!segmentClearOfColliders3D(arcPts[s], arcPts[s + 1], localCols, fairyRadiusM, 0.03, ignoreNames)) {
              clear = false;
              break;
            }
          }
        }
      }

      if (clear) {
        acceptedArc = arcPts;
        break;
      }
    }

    if (acceptedArc) {
      for (const ap of acceptedArc) {
        if (sameYSafePush(out, ap)) out.push(ap);
      }
    } else if (sameYSafePush(out, curr)) {
      out.push({ x: curr.x, y: curr.y, z: curr.z });
    }
  }

  const endPt = srcPts[srcPts.length - 1];
  if (sameYSafePush(out, endPt)) {
    out.push({ x: endPt.x, y: endPt.y, z: endPt.z });
  }
  return out;
}

function buildDisplaySmoothedCurve(route, homeDeskId, routeStyleBucket = 1) {
  const rawPts = route?.points3D;
  if (!rawPts || rawPts.length === 0) return null;
  if (rawPts.length === 1) {
    return {
      points: [{ ...rawPts[0] }],
      cumLen: [0],
      totalLen: 0,
      origCumLen: [0],
      origTotalLen: 0,
    };
  }

  // 計算原始路線累積弧長（供模擬位置 O(1) 正規化進度映射）
  const origCumLen = new Float64Array(rawPts.length);
  let origTotal = 0;
  for (let i = 1; i < rawPts.length; i++) {
    const a = rawPts[i - 1];
    const b = rawPts[i];
    origTotal += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    origCumLen[i] = origTotal;
  }

  const allColliders = _colliderCtx?.allColliders || [];
  const fairyRadiusM = _colliderCtx?.fairyRadiusM ?? 0.15;
  const ignoreNames = homeDeskId > 0 ? new Set([`collider_desk_${homeDeskId}`]) : null;

  // 依個性 routeStyle 分成 3 檔轉彎圓弧風格（俐落小弧 / 標準圓弧 / 寬順大弧），皆經嚴格防撞檢查
  const rHoriz1 = routeStyleBucket === 0 ? 0.78 : routeStyleBucket === 2 ? 1.45 : 1.15;
  const rVert1 = routeStyleBucket === 0 ? 0.62 : routeStyleBucket === 2 ? 0.98 : 0.85;
  const rHoriz2 = routeStyleBucket === 0 ? 0.45 : routeStyleBucket === 2 ? 0.82 : 0.65;
  const rVert2 = routeStyleBucket === 0 ? 0.34 : routeStyleBucket === 2 ? 0.56 : 0.45;

  const pass1 = roundPass3D(rawPts, rHoriz1, rVert1, allColliders, fairyRadiusM, ignoreNames);
  const smoothed = roundPass3D(pass1, rHoriz2, rVert2, allColliders, fairyRadiusM, ignoreNames);

  const cumLen = new Float64Array(smoothed.length);
  let totalLen = 0;
  for (let i = 1; i < smoothed.length; i++) {
    const a = smoothed[i - 1];
    const b = smoothed[i];
    totalLen += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    cumLen[i] = totalLen;
  }

  return {
    points: smoothed,
    cumLen,
    totalLen,
    origCumLen,
    origTotalLen: origTotal,
  };
}

function getRouteStyleBucket(personality) {
  const rs = Number(personality?.routeStyle);
  if (!Number.isFinite(rs)) return 1;
  if (rs < 0.34) return 0;
  if (rs > 0.67) return 2;
  return 1;
}

function getOrBuildDisplayCurve(route, homeDeskId, routeStyleBucket = 1) {
  if (!route || !route.points3D || route.points3D.length < 2) return null;
  // 僅當起終點涉及桌機時才區分 homeDeskId 碰撞豁免；陽台↔陽光點等公共路線全體精靈共用同一筆快取
  const fk = String(route.fromKey || '');
  const tk = String(route.toKey || '');
  const touchesDesk = fk.startsWith('desk:') || tk.startsWith('desk:') || String(route.cacheKey || '').includes('desk:');
  const effDeskId = touchesDesk ? (homeDeskId || 0) : 0;
  const key = `${route.cacheKey || 'anon'}|D${effDeskId}|R${routeStyleBucket}`;
  let cached = _displayRouteCache.get(key);
  if (cached) return cached;

  if (_displayRouteCache.size >= MAX_DISPLAY_ROUTE_CACHE) {
    const firstKey = _displayRouteCache.keys().next().value;
    if (firstKey !== undefined) _displayRouteCache.delete(firstKey);
  }
  cached = buildDisplaySmoothedCurve(route, effDeskId, routeStyleBucket);
  _displayRouteCache.set(key, cached);
  return cached;
}

/**
 * 計算模擬精靈在原始 route.points3D 上的正規化弧長進度 u ∈ [0, 1]
 */
function computeRouteNormalizedProgress(route, dispCurve, segIndex, pos) {
  const pts = route.points3D;
  const n = pts.length;
  if (n < 2 || dispCurve.origTotalLen <= 1e-6) return 1.0;

  const idx = Math.max(0, Math.min(n - 2, Number(segIndex) || 0));
  const a = pts[idx];
  const b = pts[idx + 1];
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const vz = b.z - a.z;
  const segLenSq = vx * vx + vy * vy + vz * vz;
  let t = 0;
  if (segLenSq > 1e-10) {
    t = ((pos.x - a.x) * vx + (pos.y - a.y) * vy + (pos.z - a.z) * vz) / segLenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const distAlong = dispCurve.origCumLen[idx] + t * Math.sqrt(segLenSq);
  return Math.max(0, Math.min(1, distAlong / dispCurve.origTotalLen));
}

function sampleDisplayCurveAtU(dispCurve, uNorm, outVec) {
  const pts = dispCurve.points;
  if (!pts || pts.length === 0) return outVec;
  if (pts.length === 1 || dispCurve.totalLen <= 1e-6) {
    outVec.set(pts[0].x, pts[0].y, pts[0].z);
    return outVec;
  }

  const targetDist = Math.max(0, Math.min(1, uNorm)) * dispCurve.totalLen;
  const cum = dispCurve.cumLen;
  let lo = 0;
  let hi = cum.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (cum[mid] <= targetDist) lo = mid;
    else hi = mid;
  }

  const d0 = cum[lo];
  const d1 = cum[hi];
  const span = d1 - d0;
  const f = span > 1e-8 ? (targetDist - d0) / span : 0;
  const p0 = pts[lo];
  const p1 = pts[hi];
  outVec.set(
    p0.x + (p1.x - p0.x) * f,
    p0.y + (p1.y - p0.y) * f,
    p0.z + (p1.z - p0.z) * f
  );
  return outVec;
}

/**
 * 桌機升降段（CLIMB / DESCEND）顯示層緩和曲線：
 * 將原本垂直上飛至 hoverY 後直角橫移至 usb 上方的折角，改為平滑貝茲收弧且維持 0.75m 桌緣防撞外讓。
 */
function sampleSmoothUsbClimbCurve(deskInfo, handoffY, hoverY, sRaw, outVec) {
  const s = Math.max(0, Math.min(1, sRaw));
  const usb = deskInfo.usbPosition;
  const fx = deskInfo.forwardDirection.x;
  const fz = deskInfo.forwardDirection.z;
  const vertDistM = Math.max(0.05, hoverY - handoffY);
  const horizDistM = USB_FRONT_HOVER_OFFSET_M;
  const totalLenM = vertDistM + horizDistM;
  const vFrac = vertDistM / totalLenM;

  const lipClearAtY = (yRel) => 0.21 * Math.exp(-(((yRel - 0.73) / 0.20) ** 2));

  // 在轉折點 vFrac 前後 ±0.22 區間以三次平滑曲線過渡垂直與水平段，末端 s=1 精確垂直對準 (usb.x, hoverY, usb.z)
  const blendHalf = Math.min(0.22, vFrac * 0.45, (1.0 - vFrac) * 0.72);
  let y;
  let fwdOffset;

  const rawSample = (q) => {
    const topOff = horizDistM + lipClearAtY(vertDistM);
    if (q <= vFrac) {
      const u = q / Math.max(1e-6, vFrac);
      const yy = handoffY + (hoverY - handoffY) * u;
      return { y: yy, fwd: horizDistM + lipClearAtY(yy - handoffY) };
    }
    const u = (q - vFrac) / Math.max(1e-6, 1.0 - vFrac);
    // 末端採用緩出曲線讓進入 USB 正上方時水平速度自然收斂至 0
    const easeU = 1.0 - (1.0 - u) * (1.0 - u);
    return { y: hoverY, fwd: topOff * (1.0 - easeU) };
  };

  if (blendHalf > 0.02 && Math.abs(s - vFrac) < blendHalf) {
    const pA = rawSample(vFrac - blendHalf);
    const pC = rawSample(vFrac + blendHalf);
    const pCtrl = { y: hoverY, fwd: horizDistM + lipClearAtY(vertDistM) };
    const t = (s - (vFrac - blendHalf)) / (2.0 * blendHalf);
    const omt = 1.0 - t;
    y = omt * omt * pA.y + 2 * omt * t * pCtrl.y + t * t * pC.y;
    fwdOffset = omt * omt * pA.fwd + 2 * omt * t * pCtrl.fwd + t * t * pC.fwd;
  } else {
    const p = rawSample(s);
    y = p.y;
    fwdOffset = p.fwd;
  }

  outVec.set(usb.x + fx * fwdOffset, y, usb.z + fz * fwdOffset);
  return outVec;
}

/**
 * 為每隻精靈建立確定性、互不整齊劃一的飄動相位與頻率參數（純依 id 雜湊）
 */
export function createFairyMotionState(id, initialPos, initialYaw = 0, initialWingPhase = 0) {
  const h1 = (((id * 2654435761) >>> 0) % 10000) / 10000.0;
  const h2 = (((id * 2246822519 + 137) >>> 0) % 10000) / 10000.0;
  const h3 = (((id * 3266489917 + 733) >>> 0) % 10000) / 10000.0;
  const h4 = (((id * 668265263 + 1999) >>> 0) % 10000) / 10000.0;
  const h5 = (((id * 374761393 + 4099) >>> 0) % 10000) / 10000.0;

  return {
    initialized: true,
    // 模擬固定 tick 子步進平滑插值紀錄
    prevSimPos: initialPos.clone(),
    currSimPos: initialPos.clone(),
    prevRouteKey: null,
    currRouteKey: null,
    prevRouteU: 0,
    currRouteU: 0,
    prevClimbMode: null,
    currClimbMode: null,
    prevClimbS: 0,
    currClimbS: 0,
    activeRouteRef: null,
    activeHomeDeskId: 0,
    activeDeskInfo: null,
    activeHandoffY: 0,
    activeHoverY: 0,

    // 臨界阻尼彈簧狀態（基底位置，不含微飄動）
    springPos: initialPos.clone(),
    springVel: new THREE.Vector3(0, 0, 0),
    prevRefPos: initialPos.clone(),
    smoothedAcc: new THREE.Vector3(0, 0, 0),
    flightRamp: 0,

    // 朝向與姿態角（YXZ Euler：yaw, pitch, roll）
    displayYaw: Number(initialYaw) || 0,
    yawVel: 0,
    smoothedYawRate: 0,
    displayPitch: 0,
    displayRoll: 0,

    // 最終輸出之世界座標與旋轉四元數（供近／中／遠三級共用）
    displayPos: initialPos.clone(),
    displayQuat: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Number(initialYaw) || 0, 0, 'YXZ')),

    // 獨立飄動頻率、相位與實際尺寸振幅（3–6 cm：垂直 3.4–4.8 cm、水平側擺 2.2–3.6 cm）
    bobFreqY: 1.55 + h1 * 0.82,      // Hz
    bobPhaseY: h2 * TWO_PI,
    swayFreqLat: 0.96 + h3 * 0.62,   // Hz
    swayPhaseLat: h4 * TWO_PI,
    ampYBaseM: 0.034 + h5 * 0.014,   // 0.034–0.048 m (3.4–4.8 cm)
    ampLatBaseM: 0.022 + ((h1 + h3) % 1.0) * 0.014, // 0.022–0.036 m (2.2–3.6 cm)
    bobEnvelope: 0.2,

    // 動態翅膀拍動相位積分與振幅
    wingClock: Number(initialWingPhase) || 0,
    dynamicWingSpeed: 1.0,
    wingAmp: 0.56,

    // 懸停微動作狀態（原地轉向、輕微打轉、抬頭）
    hoverTimer: h2 * 4.5,
    hoverActionType: 'NONE', // 'NONE' | 'TURN' | 'SPIN' | 'LOOK_UP'
    hoverActionDur: 0,
    hoverActionElapsed: 0,
    hoverTurnDelta: 0,
    hoverSpinDir: h4 < 0.5 ? 1 : -1,
    hoverBaseYaw: Number(initialYaw) || 0,
    hoverLookUpPitch: 0,
    hoverSeedCounter: Math.floor(h1 * 997),
  };
}

/**
 * 當模擬剛執行完 >= 1 個固定步長 (0.1s tick) 時，推進每隻精靈的 tick 前後端點供 60 FPS 子步進平滑插值
 */
export function notifyFairySimStepSnapshot(motion, simMeta, personality = null) {
  if (!motion || !simMeta) return;

  motion.prevSimPos.copy(motion.currSimPos);
  motion.currSimPos.set(simMeta.pos.x, simMeta.pos.y, simMeta.pos.z);

  motion.prevRouteKey = motion.currRouteKey;
  motion.prevRouteU = motion.currRouteU;
  motion.prevClimbMode = motion.currClimbMode;
  motion.prevClimbS = motion.currClimbS;

  const route = simMeta.navActiveRoute;
  const homeDeskId = simMeta.homeDeskId || 0;
  motion.activeHomeDeskId = homeDeskId;
  motion.activeDeskInfo = simMeta.deskInfo || null;
  const styleBucket = getRouteStyleBucket(personality);

  if (route && Array.isArray(route.points3D) && route.points3D.length >= 2) {
    const dispCurve = getOrBuildDisplayCurve(route, homeDeskId, styleBucket);
    if (dispCurve) {
      const rKey = `${route.cacheKey || 'anon'}|D${homeDeskId}|R${styleBucket}`;
      const uNow = computeRouteNormalizedProgress(route, dispCurve, simMeta.navSegIndex, simMeta.pos);
      motion.currRouteKey = rKey;
      motion.currRouteU = uNow;
      motion.activeRouteRef = dispCurve;
      if (motion.prevRouteKey !== rKey) {
        motion.prevRouteKey = rKey;
        motion.prevRouteU = Math.max(0, uNow - 0.02);
      }
      motion.currClimbMode = null;
      return;
    }
  }

  motion.currRouteKey = null;
  motion.activeRouteRef = null;

  // 檢查是否處於桌機升降段 (GOING_HOME.CLIMB 或 UNPLUGGING.DESCEND)
  if (simMeta.climbMode && simMeta.deskInfo) {
    motion.currClimbMode = simMeta.climbMode;
    motion.currClimbS = simMeta.climbS;
    motion.activeHandoffY = simMeta.handoffY;
    motion.activeHoverY = simMeta.hoverY;
    if (motion.prevClimbMode !== simMeta.climbMode) {
      motion.prevClimbMode = simMeta.climbMode;
      motion.prevClimbS = simMeta.climbS;
    }
  } else {
    motion.currClimbMode = null;
  }
}

const _refTarget = new THREE.Vector3();
const _leadTarget = new THREE.Vector3();
const _refVel = new THREE.Vector3();
const _rawAcc = new THREE.Vector3();
const _tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

/**
 * 每繪圖幀更新單隻精靈的顯示位置、朝向、傾斜、飄動與動態翅膀頻率
 */
export function stepFairyDisplayMotion(
  rec,
  dtSec,
  animTimeSec,
  style = DEFAULT_FLIGHT_STYLE,
  { subTickAlpha = 1.0, simSpeedMultiplier = 1.0, isSimDriven = false } = {}
) {
  const m = rec.motion;
  if (!m) return;

  // ==================== 對照模式：關閉自然化時 100% 直接複製模擬位置、朝向與固定翅膀頻率 ====================
  if (style.disableNaturalization) {
    m.springPos.copy(rec.position);
    m.springVel.set(0, 0, 0);
    m.prevRefPos.copy(rec.position);
    m.displayPos.copy(rec.position);
    m.displayYaw = rec.yaw;
    m.displayPitch = 0;
    m.displayRoll = 0;
    _tmpEuler.set(0, rec.yaw, 0, 'YXZ');
    m.displayQuat.setFromEuler(_tmpEuler);
    m.dynamicWingSpeed = rec.wingSpeed;
    m.wingAmp = 0.56;
    m.wingClock = animTimeSec * 20.10619 * rec.wingSpeed + rec.wingPhase;
    return;
  }

  const dt = Math.max(1e-4, Math.min(0.1, Number(dtSec) || 1 / 60));
  // 子步進插值僅用於低倍速 (<= 4×) 消除 0.1s 固定步長階梯；高倍速 (20× / 100×) 每幀已推進多步，直接對準最新進度避免跨步落後
  const alpha = isSimDriven && simSpeedMultiplier <= 4.0 ? Math.max(0, Math.min(1, subTickAlpha)) : 1.0;

  // ==================== 1. 取得碰撞安全圓滑曲線上的目標參考點 _refTarget ====================
  if (isSimDriven && m.activeRouteRef && m.currRouteKey && m.prevRouteKey === m.currRouteKey) {
    const u = m.prevRouteU + (m.currRouteU - m.prevRouteU) * alpha;
    sampleDisplayCurveAtU(m.activeRouteRef, u, _refTarget);
  } else if (
    isSimDriven &&
    m.currClimbMode &&
    m.prevClimbMode === m.currClimbMode &&
    m.activeDeskInfo
  ) {
    const s = m.prevClimbS + (m.currClimbS - m.prevClimbS) * alpha;
    sampleSmoothUsbClimbCurve(m.activeDeskInfo, m.activeHandoffY, m.activeHoverY, s, _refTarget);
  } else if (isSimDriven) {
    _refTarget.lerpVectors(m.prevSimPos, m.currSimPos, alpha);
  } else {
    _refTarget.copy(rec.position);
  }

  // ==================== 2. 臨界阻尼彈簧追隨（含每隻 ±10% 顯示平滑速度差異；落後 > 0.5m 直接吸附） ====================
  const pers = rec.personality;
  const dispSpeedFactor = THREE.MathUtils.clamp(Number(pers?.displaySpeedFactor) || 1.0, 0.90, 1.10);
  const wingBaseFreqFactor = THREE.MathUtils.clamp(Number(pers?.wingBaseFreqFactor) || 1.0, 0.90, 1.10);
  const tau = THREE.MathUtils.clamp((Number(style.smoothTime) || 0.20) / dispSpeedFactor, 0.05, 0.55);
  const distToRawSim = m.springPos.distanceTo(rec.position);
  const distToRef = m.springPos.distanceTo(_refTarget);

  // 高倍速（如 20×、100×）或瞬間重設時，若顯示基底位置落後超過 0.5 m 直接吸附，絕不拖尾過長
  if (distToRef > MAX_LAG_SNAP_M || (simSpeedMultiplier > 4.0 && distToRawSim > MAX_LAG_SNAP_M)) {
    m.springPos.copy(_refTarget);
    m.prevRefPos.copy(_refTarget);
    // 保留合理方向速度供姿態傾斜使用，但不產生殘留彈簧震盪
    m.springVel.multiplyScalar(0.35);
  } else {
    _refVel.subVectors(_refTarget, m.prevRefPos).divideScalar(dt);
    const refSpeed = _refVel.length();
    m.prevRefPos.copy(_refTarget);

    // 起步與到站包絡：由靜止剛起步時 flightRamp 由 0 緩升產生平滑起步加速；到站 _refVel=0 時自然臨界阻尼減速至 0
    const movingTarget = refSpeed > 0.08 ? 1.0 : 0.0;
    const rampRate = movingTarget > m.flightRamp ? 1.0 / Math.max(0.08, tau * 1.35) : 1.0 / Math.max(0.06, tau * 0.75);
    m.flightRamp += (movingTarget - m.flightRamp) * Math.min(1.0, dt * rampRate);

    // 在 1× 正常巡航 (6 m/s) 下補償穩態落後，使穩態誤差維持 < 0.36 m (< 0.50 m 不觸發硬吸附)，同時完整保留起步加速與到站減速
    const leadSec = simSpeedMultiplier <= 2.5 ? Math.max(0, tau - 0.052) * m.flightRamp : 0;
    const clampedLeadSpeed = Math.min(refSpeed, 8.5);
    if (leadSec > 0 && refSpeed > 1e-4) {
      _leadTarget.copy(_refTarget).addScaledVector(_refVel, (leadSec * clampedLeadSpeed) / refSpeed);
    } else {
      _leadTarget.copy(_refTarget);
    }

    // 精確解析臨界阻尼彈簧積分 (omega = 2 / tau)
    const omega = 2.0 / tau;
    const x = omega * dt;
    const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);

    const prevVelX = m.springVel.x;
    const prevVelY = m.springVel.y;
    const prevVelZ = m.springVel.z;

    const chX = m.springPos.x - _leadTarget.x;
    const chY = m.springPos.y - _leadTarget.y;
    const chZ = m.springPos.z - _leadTarget.z;

    const tmpX = (m.springVel.x + omega * chX) * dt;
    const tmpY = (m.springVel.y + omega * chY) * dt;
    const tmpZ = (m.springVel.z + omega * chZ) * dt;

    m.springVel.x = (m.springVel.x - omega * tmpX) * exp;
    m.springVel.y = (m.springVel.y - omega * tmpY) * exp;
    m.springVel.z = (m.springVel.z - omega * tmpZ) * exp;

    m.springPos.x = _leadTarget.x + (chX + tmpX) * exp;
    m.springPos.y = _leadTarget.y + (chY + tmpY) * exp;
    m.springPos.z = _leadTarget.z + (chZ + tmpZ) * exp;

    // 插入／休息／拔出孔內階段：水平 X/Z 平滑收緊對齊桌機 USB 孔中心，確保插拔視覺零穿模
    if (rec.state === 'resting') {
      m.springPos.copy(rec.position);
      m.springVel.set(0, 0, 0);
    } else if (rec.state === 'plugging_in' || (rec.state === 'unplugging' && m.currClimbMode === null)) {
      const lockAlpha = Math.min(1.0, dt * 22.0);
      m.springPos.x += (rec.position.x - m.springPos.x) * lockAlpha;
      m.springPos.z += (rec.position.z - m.springPos.z) * lockAlpha;
      m.springVel.x *= 0.5;
      m.springVel.z *= 0.5;
    }

    // 保底檢查：若彈簧位置與目標或高倍速下與模擬位置超過 0.50 m，直接夾回／吸附至 <= 0.50 m
    if (m.springPos.distanceTo(_refTarget) > MAX_LAG_SNAP_M) {
      m.springPos.copy(_refTarget);
      m.prevRefPos.copy(_refTarget);
    }
    if (simSpeedMultiplier >= 8.0 && m.springPos.distanceTo(rec.position) > MAX_LAG_SNAP_M) {
      m.springPos.copy(rec.position);
      m.prevRefPos.copy(rec.position);
    }

    // 換算等效 1× 運動加速度（避免 20× / 100× 倍速放大加速度造成過度傾角）
    const speedNormDiv = Math.max(1.0, simSpeedMultiplier);
    _rawAcc.set(
      (m.springVel.x - prevVelX) / dt / speedNormDiv,
      (m.springVel.y - prevVelY) / dt / speedNormDiv,
      (m.springVel.z - prevVelZ) / dt / speedNormDiv
    );
    const accAlpha = 1.0 - Math.exp(-dt / 0.09);
    m.smoothedAcc.lerp(_rawAcc, accAlpha);
  }

  // 等效 1× 速度向量（用於計算自然傾角、轉向與拍翅頻率）
  const invMult = 1.0 / Math.max(1.0, simSpeedMultiplier);
  const vx = m.springVel.x * invMult;
  const vy = m.springVel.y * invMult;
  const vz = m.springVel.z * invMult;
  const horizSpeed = Math.hypot(vx, vz);
  const speed3D = Math.hypot(horizSpeed, vy);

  // ==================== 3. 朝向 Yaw 平滑轉向（角速度上限 + 緩動；靜止保持原朝向；插拔與休息固定朝向桌機） ====================
  const isUsbDockedPose =
    rec.state === 'plugging_in' ||
    rec.state === 'resting' ||
    rec.state === 'unplugging' ||
    m.currClimbMode !== null;

  let desiredYaw = m.displayYaw;
  let hoverLookUpPitch = 0;

  if (isUsbDockedPose) {
    // 插拔與休息（含桌機前垂直起降對位）固定朝向桌機正前方
    desiredYaw = rec.yaw;
    m.hoverActionType = 'NONE';
    m.hoverLookUpPitch = 0;
  } else if (horizSpeed > 0.065) {
    // 水平飛行中跟隨實際前進切線方向
    desiredYaw = Math.atan2(vx, vz);
    m.hoverActionType = 'NONE';
    m.hoverLookUpPitch = 0;
  } else if (rec.state === 'outside' && rec.health > 0.02 && rec.charge > 0.5) {
    // 懸停停留時依個性出現微動作：原地轉向 (TURN)、輕微打轉 (SPIN)、抬頭張望 (LOOK_UP)
    const wl = THREE.MathUtils.clamp(Number(pers?.wanderlust) ?? 0.5, 0, 1);
    const soc = THREE.MathUtils.clamp(Number(pers?.sociability) ?? 0.5, 0, 1);
    const hp = THREE.MathUtils.clamp(Number(pers?.heightPref) ?? 0.5, 0, 1);

    if (m.hoverActionType === 'NONE') {
      m.hoverTimer -= dt;
      if (m.hoverTimer <= 0) {
        m.hoverSeedCounter = (m.hoverSeedCounter * 1664525 + 1013904223) >>> 0;
        const r01 = (m.hoverSeedCounter % 10000) / 10000.0;
        const r02 = (((m.hoverSeedCounter >>> 8) ^ 0x5bd1e995) >>> 0) % 10000 / 10000.0;
        m.hoverBaseYaw = m.displayYaw;

        if (r01 < 0.22 * (0.4 + 0.8 * wl)) {
          // 輕微打轉（柔和原地旋轉一圈）
          m.hoverActionType = 'SPIN';
          m.hoverActionDur = 2.4 + (1.0 - wl) * 0.8;
          m.hoverActionElapsed = 0;
          m.hoverSpinDir = r02 < 0.5 ? 1 : -1;
        } else if (r01 < 0.58) {
          // 抬頭仰望天光／樹冠／全息光柱
          m.hoverActionType = 'LOOK_UP';
          m.hoverActionDur = 1.9 + hp * 1.1;
          m.hoverActionElapsed = 0;
          m.hoverTurnDelta = (r02 - 0.5) * 0.55;
        } else {
          // 原地左右張望轉向
          m.hoverActionType = 'TURN';
          m.hoverActionDur = 1.6 + soc * 0.9;
          m.hoverActionElapsed = 0;
          m.hoverTurnDelta = (r02 < 0.5 ? -1 : 1) * (0.45 + 0.68 * wl);
        }
      }
    } else {
      m.hoverActionElapsed += dt;
      const uAct = THREE.MathUtils.clamp(m.hoverActionElapsed / Math.max(0.2, m.hoverActionDur), 0, 1);
      const bell = Math.sin(uAct * Math.PI);
      const smoothS = uAct * uAct * (3.0 - 2.0 * uAct);

      if (m.hoverActionType === 'SPIN') {
        desiredYaw = m.hoverBaseYaw + m.hoverSpinDir * TWO_PI * smoothS;
      } else if (m.hoverActionType === 'LOOK_UP') {
        desiredYaw = m.hoverBaseYaw + m.hoverTurnDelta * smoothS;
        hoverLookUpPitch = -THREE.MathUtils.degToRad(6.5 + 5.5 * hp) * bell;
      } else if (m.hoverActionType === 'TURN') {
        desiredYaw = m.hoverBaseYaw + m.hoverTurnDelta * smoothS;
      }

      if (uAct >= 1.0) {
        m.hoverActionType = 'NONE';
        m.hoverTimer = 2.2 + (1.0 - 0.55 * wl) * 3.4;
      }
    }
    m.hoverLookUpPitch += (hoverLookUpPitch - m.hoverLookUpPitch) * (1.0 - Math.exp(-dt / 0.14));
  }

  const yawErr = shortestAngleDiffRad(m.displayYaw, desiredYaw);
  const maxYawRate = isUsbDockedPose ? 8.5 : 7.2; // 角速度上限 (rad/s ≈ 412°/s)
  const yawOmega = 2.0 / 0.13;
  const yx = yawOmega * dt;
  const yExp = 1.0 / (1.0 + yx + 0.48 * yx * yx + 0.235 * yx * yx * yx);
  const chYaw = -yawErr;
  const tmpYaw = (m.yawVel + yawOmega * chYaw) * dt;
  let nextYawVel = (m.yawVel - yawOmega * tmpYaw) * yExp;
  nextYawVel = THREE.MathUtils.clamp(nextYawVel, -maxYawRate, maxYawRate);

  const prevYaw = m.displayYaw;
  let rawNextYaw = desiredYaw + (chYaw + tmpYaw) * yExp;
  const stepDelta = shortestAngleDiffRad(prevYaw, rawNextYaw);
  const maxStep = maxYawRate * dt;
  const clampedDelta = THREE.MathUtils.clamp(stepDelta, -maxStep, maxStep);
  m.displayYaw = prevYaw + clampedDelta;
  m.yawVel = nextYawVel;

  const instYawRate = (clampedDelta / dt) * invMult;
  m.smoothedYawRate += (instYawRate - m.smoothedYawRate) * (1.0 - Math.exp(-dt / 0.08));

  // ==================== 4. 身體傾斜 Pitch（加速與高速前傾）& Banking Roll（轉彎向內側傾，上限 ≤ 15°） ====================
  const tiltGain = Math.max(0, Number(style.tiltStrength) ?? 1.0);
  const sinY = Math.sin(m.displayYaw);
  const cosY = Math.cos(m.displayYaw);
  // 局部前方單位向量 F = (sinY, 0, cosY)
  const fwdAcc = m.smoothedAcc.x * sinY + m.smoothedAcc.z * cosY;

  // 垂直升降時 horizRatio 趨近 0，使精靈在 shaft 升降與桌機垂直起降時保持近直立
  const horizRatio = horizSpeed / (horizSpeed + 2.2 * Math.abs(vy) + 0.10);

  let targetPitch = 0;
  let targetRoll = 0;
  if (!isUsbDockedPose && tiltGain > 0) {
    // 水平速度快時略前傾 + 水平加速時向前傾（減速時微後仰收勢）
    const speedLean = 0.105 * THREE.MathUtils.clamp(horizSpeed / 6.0, 0, 1.25);
    const accLean = 0.020 * THREE.MathUtils.clamp(fwdAcc, -6.5, 9.5);
    // 垂直高速升降時僅保留極微小（<=2°）流線俯仰，整體維持近直立；懸停時疊加個性抬頭角 m.hoverLookUpPitch
    const vertMicroLean = 0.025 * THREE.MathUtils.clamp(horizSpeed / 6.0, 0, 1.0) * (1.0 - horizRatio);
    targetPitch = ((speedLean + accLean) * horizRatio + vertMicroLean) * tiltGain + (m.hoverLookUpPitch || 0);

    // 轉彎向心加速度 a_c = v * yawRate -> 內側傾（YXZ 內稟 Z 軸旋轉：yawRate > 0 轉向 +X 時，roll < 0 使頭頂傾向彎道內側）
    const centripetal = horizSpeed * m.smoothedYawRate;
    targetRoll = -0.028 * centripetal * horizRatio * tiltGain;

    // 嚴格限制合成總傾角 ≤ 15° (MAX_TILT_RAD)
    const tiltMag = Math.hypot(targetPitch, targetRoll);
    if (tiltMag > MAX_TILT_RAD) {
      const sClamp = MAX_TILT_RAD / tiltMag;
      targetPitch *= sClamp;
      targetRoll *= sClamp;
    }
  }

  const attAlpha = 1.0 - Math.exp(-dt / 0.095);
  m.displayPitch += (targetPitch - m.displayPitch) * attAlpha;
  m.displayRoll += (targetRoll - m.displayRoll) * attAlpha;

  _tmpEuler.set(m.displayPitch, m.displayYaw, m.displayRoll, 'YXZ');
  m.displayQuat.setFromEuler(_tmpEuler);

  // ==================== 5. 飛行微幅飄動（上下起伏 + 左右微擺 3–6 cm 實際尺寸，每隻獨立頻率與相位） ====================
  const swayGain = Math.max(0, Number(style.swayStrength) ?? 1.0);
  let targetEnv = 0.16; // 戶外充電／陽台靜止時僅保留極輕微浮動 (~0.6–0.8 cm)
  if (rec.state === 'resting') {
    targetEnv = 0.05;   // 桌機休息中極微弱呼吸浮動 (~0.2 cm)，水平不偏移
  } else if (rec.state === 'plugging_in' || (rec.state === 'unplugging' && m.currClimbMode === null)) {
    targetEnv = 0.04;   // 插拔對孔期間收斂穩定
  } else if (speed3D > 0.12) {
    targetEnv = THREE.MathUtils.clamp(0.45 + 0.55 * (speed3D / 5.0), 0.45, 1.0);
  }
  m.bobEnvelope += (targetEnv - m.bobEnvelope) * (1.0 - Math.exp(-dt / 0.18));

  const env = m.bobEnvelope * swayGain;
  const bobY = Math.sin(animTimeSec * TWO_PI * m.bobFreqY + m.bobPhaseY) * m.ampYBaseM * env;
  // 水平左右微擺沿精靈側向軸 (cosY, 0, -sinY)，桌機插拔與休息時側擺歸零避免偏離 USB 插槽
  const latFactor = isUsbDockedPose ? 0.0 : env;
  const swayLat =
    Math.sin(animTimeSec * TWO_PI * m.swayFreqLat + m.swayPhaseLat) * m.ampLatBaseM * latFactor;

  m.displayPos.set(
    m.springPos.x + cosY * swayLat,
    m.springPos.y + bobY,
    m.springPos.z - sinY * swayLat
  );

  // ==================== 6. 翅膀拍動頻率與振幅隨速度、爬升、起步與滑翔動態變化 ====================
  const wingGain = Math.max(0, Number(style.wingResponseStrength) ?? 1.0);
  let naturalWingSpeed = rec.wingSpeed;
  let naturalWingAmp = 0.56;

  if (rec.charge <= 0.01 && rec.health <= 0.001) {
    // 死亡或完全耗盡停擺
    naturalWingSpeed = 0.0;
    naturalWingAmp = 0.04;
  } else if (rec.state === 'resting') {
    // 停在桌機休息時近乎靜止
    naturalWingSpeed = 0.05;
    naturalWingAmp = 0.07;
  } else if (rec.state === 'plugging_in') {
    naturalWingSpeed = 0.35 + 0.55 * THREE.MathUtils.clamp(speed3D / 1.2, 0, 1);
    naturalWingAmp = 0.26;
  } else if (rec.state === 'unplugging' && m.currClimbMode === null) {
    naturalWingSpeed = 0.85 + 0.65 * THREE.MathUtils.clamp(speed3D / 1.2, 0, 1);
    naturalWingAmp = 0.48;
  } else if (speed3D < 0.08) {
    // 戶外日照充電／陽台停駐懸停：輕緩拍動
    naturalWingSpeed = 0.62;
    naturalWingAmp = 0.42;
  } else {
    // 飛行中：隨水平速度上升；爬升 (vy > 0) 與起步加速 (fwdAcc > 0) 顯著加快；下降滑翔 (vy < 0) 與減速 (fwdAcc < 0) 放慢
    const cruiseTerm = 0.86 + 0.42 * THREE.MathUtils.clamp(horizSpeed / 6.0, 0, 1.3);
    const climbBoost = vy > 0 ? 0.88 * THREE.MathUtils.clamp(vy / 2.67, 0, 1.35) : 0;
    const takeoffBoost = fwdAcc > 0 ? 0.44 * THREE.MathUtils.clamp(fwdAcc / 10.0, 0, 1.0) : 0;
    const glideSlow = vy < 0 ? 0.40 * THREE.MathUtils.clamp(-vy / 2.67, 0, 1.0) : 0;
    const brakeSlow = fwdAcc < 0 ? 0.26 * THREE.MathUtils.clamp(-fwdAcc / 10.0, 0, 1.0) : 0;

    naturalWingSpeed = THREE.MathUtils.clamp(
      cruiseTerm + climbBoost + takeoffBoost - glideSlow - brakeSlow,
      0.38,
      2.65
    );
    naturalWingAmp = vy < -0.5
      ? 0.38 // 下飛滑翔時展翅微拍
      : THREE.MathUtils.clamp(0.48 + 0.14 * THREE.MathUtils.clamp((vy > 0 ? vy / 2.67 : 0) + (fwdAcc > 0 ? fwdAcc / 12.0 : 0), 0, 1), 0.44, 0.64);
  }

  const blendedSpeed = THREE.MathUtils.clamp(
    rec.wingSpeed + (naturalWingSpeed - rec.wingSpeed) * wingGain,
    0.0,
    3.2
  );
  const blendedAmp = THREE.MathUtils.clamp(
    0.56 + (naturalWingAmp - 0.56) * Math.min(1.25, wingGain),
    0.04,
    0.68
  );

  const wAlpha = 1.0 - Math.exp(-dt / 0.075);
  m.dynamicWingSpeed += (blendedSpeed - m.dynamicWingSpeed) * wAlpha;
  m.wingAmp += (blendedAmp - m.wingAmp) * wAlpha;
  m.wingClock += dt * 20.10619 * m.dynamicWingSpeed * wingBaseFreqFactor;
}
