// ==================== src/nav/navCore.js：離線／執行期共用純 JS 分層導航核心 ====================
// 注意：本模組為純資料與演算法（不 import Three.js、不碰 DOM、不依賴 Node fs），
// 目前僅供離線建置 (npm run nav:build) 與驗證 (npm run nav:test) 使用，尚未接進畫面或規則。

import { sdfFlower2D } from '../sim/rules.js';

export const NAV_CONSTANTS = Object.freeze({
  VERSION: 1,
  COARSE_CELL_M: 0.5,
  FINE_CELL_M: 0.1,
  FAIRY_RADIUS_M: 0.15,
  FAIRY_HALF_HEIGHT_M: 0.05,
  FLOOR_CRUISE_OFFSET_M: 0.35,   // 標準樓層水平巡航高度：yf + 0.35 m
  FLOOR_SLICE_LO_M: 0.15,        // 樓層阻擋切片下界：yf + 0.15 m（避開 <=0.09 m 薄鋪面與花圃邊界）
  FLOOR_SLICE_HI_M: 1.05,        // 樓層阻擋切片上界：yf + 1.05 m（涵蓋牆、桌機、欄杆、座椅、植栽、全息柱）
  SHAFT_RAIL_HOP_OFFSET_M: 1.35, // 2F~4F 跨越 1.10 m 陽台玻璃欄杆進入 shaft_k 的安全飛行高度：yf + 1.35 m
  USB_HOVER_CLEARANCE_M: 0.14,   // USB 插孔正上方懸停高度（對齊 rules.js usbHoverClearanceCm = 14 cm）
  USB_DOCK_OFFSET_M: 0.75,       // 桌機前方細網格起降錨點：usbPos 正前方 0.75 m（位於 collider_desk_N 0.543 m 前緣 + 0.15 m 半徑之外）
  SUN_TARGET_MARGIN_M: 3.0,      // 陽光充電目標點：sdfFlower2D = 0 戶外邊界往外約 3.0 m（對應 2–4 m 中間值）
});

// ==================== Base64 + Varint Byte-RLE 位元網格編解碼 ====================
// 將 Uint8Array (0=可通行, 1=阻擋) 壓成位元陣列後做簡易游程編碼，確保 public/nav.json 遠小於 2 MB 且完全確定性。

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function packBlockedGridRleBase64(blocked) {
  const totalBits = blocked.length;
  const packedLen = Math.ceil(totalBits / 8);
  const packed = new Uint8Array(packedLen);
  for (let i = 0; i < totalBits; i++) {
    if (blocked[i]) {
      packed[i >>> 3] |= (1 << (i & 7));
    }
  }

  // 對連續 0x00 與 0xFF 做游程壓縮：[token, countLo, ...]；其餘異質位元組直接輸出
  // token 格式：0x00 接 varint count（連續 0x00 數量 >= 1）；0xFF 接 varint count（連續 0xFF 數量 >= 1）；其他 byte 原樣輸出
  const out = [];
  const pushVarint = (n) => {
    let v = n >>> 0;
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(v);
  };

  let i = 0;
  while (i < packedLen) {
    const b = packed[i];
    if (b === 0x00 || b === 0xff) {
      let run = 1;
      while (i + run < packedLen && packed[i + run] === b) {
        run++;
      }
      out.push(b);
      pushVarint(run);
      i += run;
    } else {
      out.push(b);
      i++;
    }
  }

  return bytesToBase64(Uint8Array.from(out));
}

export function unpackBlockedGridRleBase64(b64, rows, cols) {
  const totalBits = rows * cols;
  const packedLen = Math.ceil(totalBits / 8);
  const src = base64ToBytes(b64);
  const packed = new Uint8Array(packedLen);

  let si = 0;
  let di = 0;
  const readVarint = () => {
    let val = 0;
    let shift = 0;
    while (si < src.length) {
      const byte = src[si++];
      val |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return val >>> 0;
  };

  while (si < src.length && di < packedLen) {
    const b = src[si++];
    if (b === 0x00 || b === 0xff) {
      const run = readVarint();
      const end = Math.min(packedLen, di + run);
      if (b === 0xff) {
        packed.fill(0xff, di, end);
      }
      di = end;
    } else {
      packed[di++] = b;
    }
  }

  const blocked = new Uint8Array(totalBits);
  for (let i = 0; i < totalBits; i++) {
    blocked[i] = (packed[i >>> 3] >>> (i & 7)) & 1;
  }
  return blocked;
}

// ==================== 3D OBB 與圓柱碰撞幾何（與 world_markers.json 四元數完全一致） ====================

export function preprocessColliders(rawColliders = []) {
  return rawColliders.map((c, idx) => {
    const cx = Number(c.center[0]);
    const cy = Number(c.center[1]);
    const cz = Number(c.center[2]);
    const sx = Number(c.size[0]);
    const sy = Number(c.size[1]);
    const sz = Number(c.size[2]);
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const q = c.quaternion || [0, 0, 0, 1];
    const rawQy = Number.isFinite(Number(q[1])) ? Number(q[1]) : 0;
    const rawQw = Number.isFinite(Number(q[3])) ? Number(q[3]) : 1;
    const qNorm = Math.hypot(rawQy, rawQw) || 1.0;
    const qy = rawQy / qNorm;
    const qw = rawQw / qNorm;
    // 純 Y 軸旋轉四元數 [0, qy, 0, qw]：world -> local 旋轉
    // lx = cosT * dx - sinT * dz, lz = sinT * dx + cosT * dz
    const sinT = 2.0 * qy * qw;
    const cosT = qw * qw - qy * qy;
    const isCylinder = c.shape === 'cylinder';
    const radiusXZ = Math.max(hx, hz);
    const boundRadiusXZ = isCylinder ? radiusXZ : Math.hypot(hx, hz);

    return {
      index: idx,
      name: c.name,
      category: c.category || 'other',
      shape: c.shape || 'box',
      isCylinder,
      floor: c.floor || '',
      zone: c.zone || '',
      cx,
      cy,
      cz,
      hx,
      hy,
      hz,
      minY: cy - hy,
      maxY: cy + hy,
      sinT,
      cosT,
      radiusXZ,
      boundRadiusXZ,
    };
  });
}

export function pointHitsColliderXZ(px, pz, col, marginXZ = 0) {
  const dx = px - col.cx;
  const dz = pz - col.cz;
  const maxR = col.boundRadiusXZ + marginXZ;
  if (dx * dx + dz * dz > maxR * maxR) return false;

  if (col.isCylinder) {
    const r = col.radiusXZ + marginXZ;
    return dx * dx + dz * dz <= r * r;
  }

  const lx = col.cosT * dx - col.sinT * dz;
  const lz = col.sinT * dx + col.cosT * dz;
  return Math.abs(lx) <= col.hx + marginXZ && Math.abs(lz) <= col.hz + marginXZ;
}

/**
 * 連續 3D 線段 P0 -> P1 與單一碰撞體（OBB 或垂直圓柱）精確相交檢查
 */
export function segmentHitsCollider3D(p0, p1, col, marginXZ = 0, marginY = 0) {
  const minSegY = Math.min(p0.y, p1.y);
  const maxSegY = Math.max(p0.y, p1.y);
  const cMinY = col.minY - marginY;
  const cMaxY = col.maxY + marginY;
  if (maxSegY < cMinY || minSegY > cMaxY) return false;

  // XZ 包圍圓快速剔除
  const midX = 0.5 * (p0.x + p1.x);
  const midZ = 0.5 * (p0.z + p1.z);
  const halfSegXZ = 0.5 * Math.hypot(p1.x - p0.x, p1.z - p0.z);
  const boundR = col.boundRadiusXZ + marginXZ + halfSegXZ;
  const mdx = midX - col.cx;
  const mdz = midZ - col.cz;
  if (mdx * mdx + mdz * mdz > boundR * boundR) return false;

  // 先算出 Y 方向參數區間 [ty0, ty1] ⊆ [0, 1]
  const dy = p1.y - p0.y;
  let tMin = 0.0;
  let tMax = 1.0;
  if (Math.abs(dy) < 1e-9) {
    if (p0.y < cMinY || p0.y > cMaxY) return false;
  } else {
    const invDy = 1.0 / dy;
    let t1 = (cMinY - p0.y) * invDy;
    let t2 = (cMaxY - p0.y) * invDy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  if (col.isCylinder) {
    // 參數區間 [tMin, tMax] 內，線段在 XZ 平面到圓心 (cx, cz) 的最短距離 <= r
    const r = col.radiusXZ + marginXZ;
    const x0 = p0.x - col.cx;
    const z0 = p0.z - col.cz;
    const vx = p1.x - p0.x;
    const vz = p1.z - p0.z;
    const vv = vx * vx + vz * vz;
    let tBest = tMin;
    if (vv > 1e-12) {
      const tProj = -(x0 * vx + z0 * vz) / vv;
      tBest = Math.max(tMin, Math.min(tMax, tProj));
    }
    const qx = x0 + vx * tBest;
    const qz = z0 + vz * tBest;
    return qx * qx + qz * qz <= r * r;
  }

  // OBB：轉換至碰撞體局部座標 (lx, lz) 後做 Liang-Barsky / Slab 區間交集
  const dx0 = p0.x - col.cx;
  const dz0 = p0.z - col.cz;
  const dx1 = p1.x - col.cx;
  const dz1 = p1.z - col.cz;

  const lx0 = col.cosT * dx0 - col.sinT * dz0;
  const lz0 = col.sinT * dx0 + col.cosT * dz0;
  const lx1 = col.cosT * dx1 - col.sinT * dz1;
  const lz1 = col.sinT * dx1 + col.cosT * dz1;

  const hx = col.hx + marginXZ;
  const hz = col.hz + marginXZ;

  const dlx = lx1 - lx0;
  if (Math.abs(dlx) < 1e-9) {
    if (Math.abs(lx0) > hx) return false;
  } else {
    const inv = 1.0 / dlx;
    let tx1 = (-hx - lx0) * inv;
    let tx2 = (hx - lx0) * inv;
    if (tx1 > tx2) {
      const tmp = tx1;
      tx1 = tx2;
      tx2 = tmp;
    }
    tMin = Math.max(tMin, tx1);
    tMax = Math.min(tMax, tx2);
    if (tMin > tMax) return false;
  }

  const dlz = lz1 - lz0;
  if (Math.abs(dlz) < 1e-9) {
    if (Math.abs(lz0) > hz) return false;
  } else {
    const inv = 1.0 / dlz;
    let tz1 = (-hz - lz0) * inv;
    let tz2 = (hz - lz0) * inv;
    if (tz1 > tz2) {
      const tmp = tz1;
      tz1 = tz2;
      tz2 = tmp;
    }
    tMin = Math.max(tMin, tz1);
    tMax = Math.min(tMax, tz2);
    if (tMin > tMax) return false;
  }

  return tMin <= tMax;
}

export function findSegmentColliderHits3D(
  p0,
  p1,
  colliders,
  {
    marginXZ = 0,
    marginY = 0,
    categories = null,
    ignoreNames = null,
  } = {}
) {
  const hits = [];
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (categories && !categories.has(c.category)) continue;
    if (ignoreNames && ignoreNames.has(c.name)) continue;
    if (segmentHitsCollider3D(p0, p1, c, marginXZ, marginY)) {
      hits.push(c);
    }
  }
  return hits;
}

export function segmentClearOfColliders3D(
  p0,
  p1,
  colliders,
  marginXZ = 0.15,
  marginY = 0.04,
  ignoreNames = null
) {
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (ignoreNames && ignoreNames.has(c.name)) continue;
    if (segmentHitsCollider3D(p0, p1, c, marginXZ, marginY)) {
      return false;
    }
  }
  return true;
}

// ==================== 網格座標轉換與快速 Binary-Heap 8 向 A* ====================

export function worldToGridRC(grid, x, z) {
  const col = Math.max(0, Math.min(grid.cols - 1, Math.floor((x - grid.xMin) / grid.cell)));
  const row = Math.max(0, Math.min(grid.rows - 1, Math.floor((z - grid.zMin) / grid.cell)));
  return { row, col };
}

export function gridRCToWorldXZ(grid, row, col) {
  return {
    x: grid.xMin + (col + 0.5) * grid.cell,
    z: grid.zMin + (row + 0.5) * grid.cell,
  };
}

export function snapToNearestUnblockedRC(grid, x, z, maxSearchRadiusCells = 12, reachableMask = null) {
  const { row: r0, col: c0 } = worldToGridRC(grid, x, z);
  const { rows, cols, blocked } = grid;
  const isOk = (idx) => !blocked[idx] && (!reachableMask || reachableMask[idx] === 1);
  if (isOk(r0 * cols + c0)) {
    return { row: r0, col: c0, snapped: false };
  }
  let bestR = -1;
  let bestC = -1;
  let bestDistSq = Infinity;

  for (let rad = 1; rad <= maxSearchRadiusCells; rad++) {
    for (let dr = -rad; dr <= rad; dr++) {
      const r = r0 + dr;
      if (r < 0 || r >= rows) continue;
      for (let dc = -rad; dc <= rad; dc++) {
        if (Math.abs(dr) !== rad && Math.abs(dc) !== rad) continue;
        const c = c0 + dc;
        if (c < 0 || c >= cols) continue;
        if (isOk(r * cols + c)) {
          const pos = gridRCToWorldXZ(grid, r, c);
          const d2 = (pos.x - x) * (pos.x - x) + (pos.z - z) * (pos.z - z);
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            bestR = r;
            bestC = c;
          }
        }
      }
    }
    if (bestR >= 0) {
      return { row: bestR, col: bestC, snapped: true };
    }
  }
  return null;
}

/**
 * 雙趟 Chamfer 距離變換：計算網格每一格中心至最近阻擋格／邊界的淨空距離場 clearanceM (Float32Array，公尺)
 */
export function computeGridClearanceFieldM(grid, maxCapM = 6.0) {
  const { rows, cols, blocked, cell } = grid;
  const total = rows * cols;
  const dist = new Float32Array(total);
  const INF = 1e6;
  const wOrth = cell;
  const wDiag = cell * Math.SQRT2;

  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    const isBorderR = r === 0 || r === rows - 1;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      if (blocked[idx]) {
        dist[idx] = 0;
      } else if (isBorderR || c === 0 || c === cols - 1) {
        dist[idx] = cell * 0.5;
      } else {
        dist[idx] = INF;
      }
    }
  }

  // Forward pass (top-left -> bottom-right)
  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowOff + c;
      let d = dist[idx];
      if (d === 0) continue;
      if (r > 0) {
        const up = dist[idx - cols] + wOrth;
        if (up < d) d = up;
        if (c > 0) {
          const ul = dist[idx - cols - 1] + wDiag;
          if (ul < d) d = ul;
        }
        if (c + 1 < cols) {
          const ur = dist[idx - cols + 1] + wDiag;
          if (ur < d) d = ur;
        }
      }
      if (c > 0) {
        const lf = dist[idx - 1] + wOrth;
        if (lf < d) d = lf;
      }
      dist[idx] = d;
    }
  }

  // Backward pass (bottom-right -> top-left)
  for (let r = rows - 1; r >= 0; r--) {
    const rowOff = r * cols;
    for (let c = cols - 1; c >= 0; c--) {
      const idx = rowOff + c;
      let d = dist[idx];
      if (d === 0) continue;
      if (r + 1 < rows) {
        const dn = dist[idx + cols] + wOrth;
        if (dn < d) d = dn;
        if (c > 0) {
          const dl = dist[idx + cols - 1] + wDiag;
          if (dl < d) d = dl;
        }
        if (c + 1 < cols) {
          const dr = dist[idx + cols + 1] + wDiag;
          if (dr < d) d = dr;
        }
      }
      if (c + 1 < cols) {
        const rt = dist[idx + 1] + wOrth;
        if (rt < d) d = rt;
      }
      dist[idx] = d < maxCapM ? d : maxCapM;
    }
  }

  return dist;
}

export function sampleGridClearanceM(grid, x, z) {
  if (!grid || !grid.clearanceM) return 0;
  const c = Math.floor((x - grid.xMin) / grid.cell);
  const r = Math.floor((z - grid.zMin) / grid.cell);
  if (r < 0 || r >= grid.rows || c < 0 || c >= grid.cols) return 0;
  return grid.clearanceM[r * grid.cols + c];
}

/**
 * 計算由一組種子座標可連通的網格遮罩 Uint8Array（確保動態標記錨點 100% 落在可達主連通分量內）
 */
export function buildGridReachableMask(grid, seedPointsXZ = []) {
  const { rows, cols, blocked } = grid;
  const mask = new Uint8Array(rows * cols);
  const queue = new Int32Array(rows * cols);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < seedPointsXZ.length; i++) {
    const pt = seedPointsXZ[i];
    const rc = snapToNearestUnblockedRC(grid, pt[0] ?? pt.x, pt[1] ?? pt.z, 12);
    if (!rc) continue;
    const idx = rc.row * cols + rc.col;
    if (!blocked[idx] && !mask[idx]) {
      mask[idx] = 1;
      queue[tail++] = idx;
    }
  }

  while (head < tail) {
    const cur = queue[head++];
    const cr = Math.floor(cur / cols);
    const cc = cur - cr * cols;
    for (let d = 0; d < 8; d++) {
      const dr = DIRS_8[d][0];
      const dc = DIRS_8[d][1];
      const nr = cr + dr;
      const nc = cc + dc;
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const nIdx = nr * cols + nc;
      if (mask[nIdx] || blocked[nIdx]) continue;
      if (dr !== 0 && dc !== 0) {
        if (blocked[(cr + dr) * cols + cc] || blocked[cr * cols + (cc + dc)]) continue;
      }
      mask[nIdx] = 1;
      queue[tail++] = nIdx;
    }
  }

  return mask;
}

const SQRT2 = Math.SQRT2;
const OCTILE_F = SQRT2 - 1.0;
const DIRS_8 = [
  [-1, 0, 1.0],
  [1, 0, 1.0],
  [0, -1, 1.0],
  [0, 1, 1.0],
  [-1, -1, SQRT2],
  [-1, 1, SQRT2],
  [1, -1, SQRT2],
  [1, 1, SQRT2],
];

/**
 * 單張 2D 網格 8 連通 A*（禁止斜向切角穿過阻擋格；可選帶入淨空距離場偏好與橫向車道偏置產生不同候選路線）
 */
export function astarGrid2D(grid, startRC, goalRC, costOptions = null) {
  const { rows, cols, blocked, cell, clearanceM } = grid;
  const total = rows * cols;
  const startIdx = startRC.row * cols + startRC.col;
  const goalIdx = goalRC.row * cols + goalRC.col;

  if (blocked[startIdx] || blocked[goalIdx]) {
    return null;
  }
  if (startIdx === goalIdx) {
    const p = gridRCToWorldXZ(grid, startRC.row, startRC.col);
    return {
      cells: [startIdx],
      pointsXZ: [p],
      gridDistanceM: 0,
      expandedNodes: 1,
    };
  }

  // 解析路線變體的淨空偏好參數（不貼牆也不死守正中線，或帶左右車道微偏）
  const useVariantCost = Boolean(costOptions && clearanceM);
  const prefClearanceM = costOptions?.preferredClearanceM ?? 1.05;
  const clearancePenaltyWeight = costOptions?.clearanceWeight ?? 0.0;
  const sideSign = costOptions?.sideBiasSign ?? 0; // -1 = 偏左車道, +1 = 偏右車道
  const sideWeight = costOptions?.sideBiasWeight ?? 0.0;

  let axisLeftR = 0;
  let axisLeftC = 0;
  if (useVariantCost && sideSign !== 0 && sideWeight > 0) {
    const drG = goalRC.row - startRC.row;
    const dcG = goalRC.col - startRC.col;
    const dLen = Math.hypot(drG, dcG) || 1;
    // 在 (col=x, row=z) 平面上，前進向量 (dcG, drG) 的左側單位法向量為 (-drG, dcG)
    axisLeftC = -drG / dLen;
    axisLeftR = dcG / dLen;
  }

  const gScore = new Float32Array(total);
  gScore.fill(Infinity);
  const closed = new Uint8Array(total);
  const cameFrom = new Int32Array(total);
  cameFrom.fill(-1);

  // 最小二元堆積（平行陣列減少 GC）
  const heapIdx = [];
  const heapF = [];
  const heapPush = (nodeIdx, fVal) => {
    let i = heapIdx.length;
    heapIdx.push(nodeIdx);
    heapF.push(fVal);
    while (i > 0) {
      const p = (i - 1) >>> 1;
      if (heapF[p] <= fVal) break;
      heapIdx[i] = heapIdx[p];
      heapF[i] = heapF[p];
      i = p;
    }
    heapIdx[i] = nodeIdx;
    heapF[i] = fVal;
  };
  const heapPop = () => {
    const top = heapIdx[0];
    const lastIdx = heapIdx.pop();
    const lastF = heapF.pop();
    const n = heapIdx.length;
    if (n > 0) {
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && heapF[l] < lastF) smallest = l;
        if (r < n && heapF[r] < (smallest === i ? lastF : heapF[l])) smallest = r;
        if (smallest === i) break;
        heapIdx[i] = heapIdx[smallest];
        heapF[i] = heapF[smallest];
        i = smallest;
      }
      heapIdx[i] = lastIdx;
      heapF[i] = lastF;
    }
    return top;
  };

  const goalR = goalRC.row;
  const goalC = goalRC.col;
  const heuristic = (r, c) => {
    const dx = Math.abs(c - goalC);
    const dz = Math.abs(r - goalR);
    return dx < dz ? OCTILE_F * dx + dz : OCTILE_F * dz + dx;
  };

  gScore[startIdx] = 0;
  heapPush(startIdx, heuristic(startRC.row, startRC.col));

  let expandedNodes = 0;
  while (heapIdx.length > 0) {
    const cur = heapPop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    expandedNodes++;

    if (cur === goalIdx) {
      const rev = [];
      let trace = goalIdx;
      while (trace !== -1) {
        rev.push(trace);
        trace = cameFrom[trace];
      }
      rev.reverse();
      const pointsXZ = rev.map((idx) => {
        const r = Math.floor(idx / cols);
        const c = idx - r * cols;
        return gridRCToWorldXZ(grid, r, c);
      });
      return {
        cells: rev,
        pointsXZ,
        gridDistanceM: gScore[goalIdx] * cell,
        expandedNodes,
      };
    }

    const cr = Math.floor(cur / cols);
    const cc = cur - cr * cols;
    const curG = gScore[cur];

    for (let d = 0; d < 8; d++) {
      const dr = DIRS_8[d][0];
      const dc = DIRS_8[d][1];
      const nr = cr + dr;
      const nc = cc + dc;
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const nIdx = nr * cols + nc;
      if (closed[nIdx] || blocked[nIdx]) continue;
      // 斜向移動必須兩側正交鄰格皆可通行，嚴防斜切穿牆
      if (dr !== 0 && dc !== 0) {
        if (blocked[(cr + dr) * cols + cc] || blocked[cr * cols + (cc + dc)]) {
          continue;
        }
      }
      let stepCost = DIRS_8[d][2];
      if (useVariantCost) {
        const clr = clearanceM[nIdx];
        let mult = 1.0;
        // 避免貼牆 (clr < 0.65m) 也避免全部擠在最寬正中線，偏好舒適側帶淨空 prefClearanceM
        if (clr < 0.65) {
          mult += (0.65 - clr) * 0.42;
        } else if (clearancePenaltyWeight > 0) {
          mult += Math.min(0.24, Math.abs(clr - prefClearanceM) * clearancePenaltyWeight);
        }
        if (sideSign !== 0 && sideWeight > 0) {
          const latCells = (nc - startRC.col) * axisLeftC + (nr - startRC.row) * axisLeftR;
          const favored = sideSign * latCells > 0 ? -sideWeight : sideWeight;
          mult = Math.max(0.88, mult + favored);
        }
        stepCost *= mult;
      }
      const tentativeG = curG + stepCost;
      if (tentativeG + 1e-6 < gScore[nIdx]) {
        gScore[nIdx] = tentativeG;
        cameFrom[nIdx] = cur;
        heapPush(nIdx, tentativeG + heuristic(nr, nc));
      }
    }
  }

  return null;
}

/**
 * 網格視線檢查（超級覆蓋採樣，確保拉直後的線段仍完全落在網格可通行區域內，不會跨出二樓步橋或陽台懸空處）
 */
export function gridLineOfSightXZ(grid, x0, z0, x1, z1) {
  const dist = Math.hypot(x1 - x0, z1 - z0);
  const step = grid.cell * 0.35;
  const samples = Math.max(1, Math.ceil(dist / step));
  const { rows, cols, blocked, xMin, zMin, cell } = grid;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const x = x0 + (x1 - x0) * t;
    const z = z0 + (z1 - z0) * t;
    const c = Math.floor((x - xMin) / cell);
    const r = Math.floor((z - zMin) / cell);
    if (r < 0 || r >= rows || c < 0 || c >= cols) return false;
    if (blocked[r * cols + c]) return false;
  }
  return true;
}

/**
 * 同時驗證「網格可站立／可飛行域」與「精確 3D 碰撞體淨空」的路徑視線平滑（String-Pulling）
 */
export function smoothPathOnGrid3D(
  rawPointsXZ,
  grid,
  cruiseY,
  floorColliders,
  fairyRadiusM = NAV_CONSTANTS.FAIRY_RADIUS_M,
  exactStartXZ = null,
  exactEndXZ = null,
  ignoreNames = null
) {
  if (!rawPointsXZ || rawPointsXZ.length === 0) return [];
  const pts = rawPointsXZ.map((p) => ({ x: p.x, y: cruiseY, z: p.z }));
  if (exactStartXZ) {
    pts[0] = { x: exactStartXZ.x, y: cruiseY, z: exactStartXZ.z };
  }
  if (exactEndXZ) {
    pts[pts.length - 1] = { x: exactEndXZ.x, y: cruiseY, z: exactEndXZ.z };
  }
  if (pts.length <= 2) return pts;

  const canShortcut = (a, b) => {
    if (!gridLineOfSightXZ(grid, a.x, a.z, b.x, b.z)) return false;
    if (floorColliders && floorColliders.length > 0) {
      if (!segmentClearOfColliders3D(a, b, floorColliders, fairyRadiusM, 0.04, ignoreNames)) {
        return false;
      }
    }
    return true;
  };

  const out = [pts[0]];
  let anchor = 0;
  while (anchor < pts.length - 1) {
    let furthest = anchor + 1;
    // 反向二分／貪婪搜尋最遠可視點
    for (let cand = pts.length - 1; cand > anchor + 1; cand--) {
      if (canShortcut(pts[anchor], pts[cand])) {
        furthest = cand;
        break;
      }
    }
    out.push(pts[furthest]);
    anchor = furthest;
  }
  return out;
}

/**
 * 在導航網格淨空距離場上對已拉直折線施加橫向車道偏移／微幅曲線擺動（不貼牆、也不死貼中線）：
 * - 長直線段自動切分中繼控制點（每 ~4.8m），再依 lateralOffsetM 與 weaveAmpM 橫移
 * - 每個偏移點皆強制滿足 sampleGridClearanceM >= minWallClearanceM 且前後線段通過網格視線與 3D 碰撞體檢查
 */
export function offsetPolylineOnClearanceField3D(
  pts3D,
  grid,
  floorColliders,
  {
    lateralOffsetM = 0,
    weaveAmpM = 0,
    minWallClearanceM = 0.50,
    fairyRadiusM = NAV_CONSTANTS.FAIRY_RADIUS_M,
    ignoreNames = null,
  } = {}
) {
  if (!pts3D || pts3D.length < 2 || (!lateralOffsetM && !weaveAmpM) || !grid?.clearanceM) {
    return pts3D ? pts3D.map((p) => ({ ...p })) : [];
  }

  // 1. 將超過 5.2m 的長水平線段細分，讓走廊、陽台、玻璃橋與環城步道中段可產生平滑車道偏移
  const subdiv = [{ ...pts3D[0] }];
  for (let i = 1; i < pts3D.length; i++) {
    const a = pts3D[i - 1];
    const b = pts3D[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const horizLen = Math.hypot(dx, dz);
    if (Math.abs(dy) < 1e-3 && horizLen > 5.2) {
      const nParts = Math.min(6, Math.ceil(horizLen / 4.6));
      for (let k = 1; k < nParts; k++) {
        const t = k / nParts;
        subdiv.push({
          x: a.x + dx * t,
          y: a.y + dy * t,
          z: a.z + dz * t,
        });
      }
    }
    subdiv.push({ ...b });
  }

  if (subdiv.length <= 2) return subdiv;

  const isSegSafe = (p0, p1) => {
    if (!gridLineOfSightXZ(grid, p0.x, p0.z, p1.x, p1.z)) return false;
    if (floorColliders && floorColliders.length > 0) {
      if (!segmentClearOfColliders3D(p0, p1, floorColliders, fairyRadiusM, 0.04, ignoreNames)) {
        return false;
      }
    }
    return true;
  };

  // 2. 對所有內部頂點嘗試橫向偏移（保持與牆面 >= minWallClearanceM 淨空，且不貼死中線）
  const out = subdiv.map((p) => ({ ...p }));
  for (let i = 1; i < out.length - 1; i++) {
    const prev = out[i - 1];
    const curr = out[i];
    const next = subdiv[i + 1];
    if (Math.abs(curr.y - prev.y) > 1e-3 || Math.abs(next.y - curr.y) > 1e-3) continue;

    const txRaw = next.x - prev.x;
    const tzRaw = next.z - prev.z;
    const tLen = Math.hypot(txRaw, tzRaw);
    if (tLen < 0.4) continue;

    // 水平前進方向左側單位法向量
    const nx = -tzRaw / tLen;
    const nz = txRaw / tLen;

    const baseClr = sampleGridClearanceM(grid, curr.x, curr.z);
    if (baseClr < minWallClearanceM + 0.08) continue;

    const weaveTerm = weaveAmpM !== 0 ? weaveAmpM * ((i % 2 === 0) ? 1 : -1) : 0;
    const rawShift = lateralOffsetM + weaveTerm;
    const maxAllowedByClr = Math.max(0.10, Math.min(0.85, baseClr - minWallClearanceM));
    const clampedShift = Math.sign(rawShift) * Math.min(Math.abs(rawShift), maxAllowedByClr);
    if (Math.abs(clampedShift) < 0.06) continue;

    for (const frac of [1.0, 0.65, 0.38]) {
      const s = clampedShift * frac;
      const cand = {
        x: curr.x + nx * s,
        y: curr.y,
        z: curr.z + nz * s,
      };
      const candClr = sampleGridClearanceM(grid, cand.x, cand.z);
      if (candClr < minWallClearanceM) continue;
      if (isSegSafe(prev, cand) && isSegSafe(cand, next)) {
        out[i] = cand;
        break;
      }
    }
  }

  return out;
}

/**
 * 對 3D 折線中的水平轉角做二次貝茲圓角平滑（Corner Rounding），
 * 每一小段弦皆嚴格檢查碰撞體淨空（不可穿過任何非豁免碰撞體）。
 */
export function roundPolylineCorners3D(
  points3D,
  collidersByFloor,
  floors,
  {
    cornerRadiusM = 0.45,
    fairyRadiusM = NAV_CONSTANTS.FAIRY_RADIUS_M,
    ignoreNames = null,
    arcSubdivisions = 3,
  } = {}
) {
  if (!points3D || points3D.length <= 2 || cornerRadiusM <= 0.02) {
    return points3D ? points3D.map((p) => ({ x: p.x, y: p.y, z: p.z })) : [];
  }

  const getCollidersNearY = (yVal) => {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < floors.length; i++) {
      const d = Math.abs(yVal - (floors[i] + NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M));
      if (d < bestDiff) {
        bestDiff = d;
        bestIdx = i;
      }
    }
    return collidersByFloor[bestIdx] || [];
  };

  const result = [{ ...points3D[0] }];
  for (let i = 1; i < points3D.length - 1; i++) {
    const prev = points3D[i - 1];
    const curr = points3D[i];
    const next = points3D[i + 1];

    const isHorizIn = Math.abs(curr.y - prev.y) < 1e-3;
    const isHorizOut = Math.abs(next.y - curr.y) < 1e-3;
    if (!isHorizIn || !isHorizOut) {
      result.push({ ...curr });
      continue;
    }

    const dx1 = curr.x - prev.x;
    const dz1 = curr.z - prev.z;
    const len1 = Math.hypot(dx1, dz1);
    const dx2 = next.x - curr.x;
    const dz2 = next.z - curr.z;
    const len2 = Math.hypot(dx2, dz2);

    if (len1 < 0.25 || len2 < 0.25) {
      result.push({ ...curr });
      continue;
    }

    const u1x = dx1 / len1;
    const u1z = dz1 / len1;
    const u2x = dx2 / len2;
    const u2z = dz2 / len2;
    const dot = u1x * u2x + u1z * u2z;
    // 幾乎直線或 180° 折返不需圓角
    if (dot > 0.985 || dot < -0.95) {
      result.push({ ...curr });
      continue;
    }

    const baseTrim = Math.min(cornerRadiusM, len1 * 0.35, len2 * 0.35);
    const localCols = getCollidersNearY(curr.y);
    let acceptedArc = null;

    for (const scale of [1.0, 0.5]) {
      const trim = baseTrim * scale;
      if (trim < 0.08) break;
      const pEntry = { x: curr.x - u1x * trim, y: curr.y, z: curr.z - u1z * trim };
      const pExit = { x: curr.x + u2x * trim, y: curr.y, z: curr.z + u2z * trim };
      const arcPts = [pEntry];
      for (let s = 1; s < arcSubdivisions; s++) {
        const t = s / arcSubdivisions;
        const omt = 1.0 - t;
        arcPts.push({
          x: omt * omt * pEntry.x + 2 * omt * t * curr.x + t * t * pExit.x,
          y: curr.y,
          z: omt * omt * pEntry.z + 2 * omt * t * curr.z + t * t * pExit.z,
        });
      }
      arcPts.push(pExit);

      let clear = true;
      for (let s = 0; s < arcPts.length - 1; s++) {
        if (!segmentClearOfColliders3D(arcPts[s], arcPts[s + 1], localCols, fairyRadiusM, 0.03, ignoreNames)) {
          clear = false;
          break;
        }
      }
      if (clear) {
        acceptedArc = arcPts;
        break;
      }
    }

    if (acceptedArc) {
      for (const ap of acceptedArc) {
        const last = result[result.length - 1];
        if (Math.hypot(ap.x - last.x, ap.y - last.y, ap.z - last.z) > 1e-4) {
          result.push(ap);
        }
      }
    } else {
      result.push({ ...curr });
    }
  }

  const endPt = points3D[points3D.length - 1];
  const last = result[result.length - 1];
  if (Math.hypot(endPt.x - last.x, endPt.y - last.y, endPt.z - last.z) > 1e-4) {
    result.push({ ...endPt });
  }
  return result;
}

// ==================== 載入與解包 nav.json 為執行期查詢結構 ====================

export function hydrateNavRuntime(navJson, rawColliders = []) {
  const colliders = preprocessColliders(rawColliders);
  const floorHeights = navJson.floors || [0, 4.5, 9, 13.5];

  // 依樓層巡航高度分桶碰撞體，加速平滑與碰撞檢查
  const collidersByFloor = floorHeights.map((yf) => {
    const yLo = yf + NAV_CONSTANTS.FLOOR_SLICE_LO_M;
    const yHi = yf + NAV_CONSTANTS.FLOOR_SLICE_HI_M;
    return colliders.filter((c) => c.maxY > yLo && c.minY < yHi);
  });

  const coarseGrids = {};
  for (const [key, g] of Object.entries(navJson.coarseGrids)) {
    const unpacked = {
      ...g,
      blocked: unpackBlockedGridRleBase64(g.rleBase64, g.rows, g.cols),
    };
    unpacked.clearanceM = computeGridClearanceFieldM(unpacked, 6.0);
    coarseGrids[key] = unpacked;
  }

  // 為每張粗網格建立主連通域遮罩，確保動態新增設施錨點 100% 落在可通行連通區域
  if (navJson.portals) {
    for (let f = 0; f < floorHeights.length; f++) {
      const g = coarseGrids[`floor_${f}`];
      if (!g) continue;
      const seeds = [];
      for (const sh of navJson.portals.shafts || []) {
        for (const p of sh.portals || []) {
          if (p.balconyXZ) seeds.push(p.balconyXZ);
        }
      }
      if (seeds.length > 0) {
        g.reachableMask = buildGridReachableMask(g, seeds);
      }
    }
    if (coarseGrids.outdoor_ground) {
      const outSeeds = (navJson.portals.groundDoors || []).map((d) => d.outdoorXZ);
      if (outSeeds.length > 0) {
        coarseGrids.outdoor_ground.reachableMask = buildGridReachableMask(
          coarseGrids.outdoor_ground,
          outSeeds
        );
      }
    }
  }

  const deskFineGridsById = new Map();
  for (const dg of navJson.deskFineGrids) {
    deskFineGridsById.set(dg.deskId, {
      ...dg,
      blocked: unpackBlockedGridRleBase64(dg.rleBase64, dg.rows, dg.cols),
    });
  }

  return {
    meta: navJson.params,
    floors: floorHeights,
    coarseGrids,
    deskFineGridsById,
    portals: navJson.portals,
    sunTargets: navJson.sunTargets,
    socialTargets: navJson.socialTargets || [],
    leisureTargets: navJson.leisureTargets || { notchGardens: [], ringWalk: [] },
    colliders,
    collidersByFloor,
  };
}

// ==================== 計算折線水平／垂直距離指標 ====================

export function computePolylineMetrics(points3D) {
  let totalM = 0;
  let horizontalM = 0;
  let verticalM = 0;

  for (let i = 1; i < points3D.length; i++) {
    const a = points3D[i - 1];
    const b = points3D[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const seg3D = Math.hypot(dx, dy, dz);
    const segXZ = Math.hypot(dx, dz);
    const segY = Math.abs(dy);
    totalM += seg3D;
    horizontalM += segXZ;
    verticalM += segY;
  }

  return {
    totalM,
    horizontalM,
    verticalM,
  };
}

function plan2DSegment(grid, floorColliders, startXZ, goalXZ, cruiseY, fairyRadiusM) {
  const sRC = snapToNearestUnblockedRC(grid, startXZ.x, startXZ.z, 8);
  const gRC = snapToNearestUnblockedRC(grid, goalXZ.x, goalXZ.z, 8);
  if (!sRC || !gRC) return null;

  const raw = astarGrid2D(grid, sRC, gRC);
  if (!raw) return null;

  const useExactStart = !sRC.snapped;
  const useExactEnd = !gRC.snapped;
  const pts = smoothPathOnGrid3D(
    raw.pointsXZ,
    grid,
    cruiseY,
    floorColliders,
    fairyRadiusM,
    useExactStart ? startXZ : null,
    useExactEnd ? goalXZ : null
  );
  return {
    points3D: pts,
    expandedNodes: raw.expandedNodes,
  };
}

function appendPolyline(target, extra) {
  for (let i = 0; i < extra.length; i++) {
    const p = extra[i];
    if (target.length > 0) {
      const last = target[target.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) < 1e-4) {
        continue;
      }
    }
    target.push({ x: p.x, y: p.y, z: p.z });
  }
}

/**
 * 建立跨越 shaft_k 陽台欄杆與垂直飛行井的 3D 航點序列
 * 注意：1F (floorIndex=0) 中庭無欄杆，可直接水平出入；2F~4F 陽台內緣有 1.1m 玻璃欄杆，需於 yf + 1.35m 飛越。
 */
function buildShaftVerticalSegment(portal, fromFloorIdx, toFloorIdx, floors) {
  const pts = [];
  const yFrom = floors[fromFloorIdx];
  const yTo = floors[toFloorIdx];
  const cruiseFrom = yFrom + NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M;
  const cruiseTo = yTo + NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M;

  const balc = portal.balconyXZ;
  const shaft = portal.shaftXZ;

  pts.push({ x: balc[0], y: cruiseFrom, z: balc[1] });
  if (fromFloorIdx > 0) {
    const hopFrom = yFrom + NAV_CONSTANTS.SHAFT_RAIL_HOP_OFFSET_M;
    pts.push({ x: balc[0], y: hopFrom, z: balc[1] });
    pts.push({ x: shaft[0], y: hopFrom, z: shaft[1] });
  } else {
    pts.push({ x: shaft[0], y: cruiseFrom, z: shaft[1] });
  }

  if (toFloorIdx > 0) {
    const hopTo = yTo + NAV_CONSTANTS.SHAFT_RAIL_HOP_OFFSET_M;
    pts.push({ x: shaft[0], y: hopTo, z: shaft[1] });
    pts.push({ x: balc[0], y: hopTo, z: balc[1] });
    pts.push({ x: balc[0], y: cruiseTo, z: balc[1] });
  } else {
    pts.push({ x: shaft[0], y: cruiseTo, z: shaft[1] });
    pts.push({ x: balc[0], y: cruiseTo, z: balc[1] });
  }
  return pts;
}

/**
 * 分層 A* 規劃：由桌機 (deskId) 出發，經細網格 (0.10m) -> 樓層粗網格 (0.50m) -> shaft_k（若跨樓層）-> 出入口 -> 最近陽光充電點
 *
 * @param {object} navRuntime hydrateNavRuntime() 回傳物件
 * @param {number} deskId 1..192
 * @param {object} options
 *   - allowElevatedCourtyards: true 時允許 2F 玻璃步橋通往高一層戶外中庭陽光區（sdfFlower2D > 0）；false 時強制下至 1F 地面陽光區
 */
export function findDeskToNearestSunlightPath(
  navRuntime,
  deskId,
  { allowElevatedCourtyards = true } = {}
) {
  const tStart = performance.now();
  const dg = navRuntime.deskFineGridsById.get(deskId);
  if (!dg) {
    return {
      ok: false,
      deskId,
      reason: `找不到 desk_${deskId} 的細網格資料`,
      elapsedMs: performance.now() - tStart,
    };
  }

  const floorIdx = dg.floorIndex;
  const yf = navRuntime.floors[floorIdx];
  const cruiseY = yf + NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M;
  const fairyRadius = navRuntime.meta?.fairyRadiusM ?? NAV_CONSTANTS.FAIRY_RADIUS_M;

  // 1. 桌機拔出垂直離席段：usbPos -> usbHoverPos (高於桌機與 iMac 1.20m OBB) -> dockHoverPos -> dockCruisePos
  const usbPos = { x: dg.usbPos[0], y: dg.usbPos[1], z: dg.usbPos[2] };
  const hoverY = Math.max(usbPos.y + NAV_CONSTANTS.USB_HOVER_CLEARANCE_M, yf + 1.28);
  const dockXZ = { x: dg.dockPos[0], z: dg.dockPos[2] };
  const frontXZ = { x: dg.frontPos[0], z: dg.frontPos[2] };

  const unplugPrefix = [
    usbPos,
    { x: usbPos.x, y: hoverY, z: usbPos.z },
    { x: dockXZ.x, y: hoverY, z: dockXZ.z },
    { x: dockXZ.x, y: cruiseY, z: dockXZ.z },
  ];

  // 2. 桌機周圍 0.10m 細網格 A*：dockXZ -> frontXZ（穿過 2.4m 房門至陽台環）
  const fineSeg = plan2DSegment(
    dg,
    navRuntime.collidersByFloor[floorIdx],
    dockXZ,
    frontXZ,
    cruiseY,
    fairyRadius
  );
  if (!fineSeg) {
    return {
      ok: false,
      deskId,
      reason: `desk_${deskId} 細網格 (0.10m) 無法由桌前錨點連通至房門外 front_${deskId}`,
      elapsedMs: performance.now() - tStart,
    };
  }

  let totalExpandedNodes = fineSeg.expandedNodes;
  const lobe = dg.lobe;
  const shaft = navRuntime.portals.shafts.find((s) => s.lobe === lobe);
  const lobeDoorOut = navRuntime.portals.groundDoors.find((d) => d.lobe === lobe);
  const lobeBridges = navRuntime.portals.courtyardBridges.filter((b) => b.lobe === lobe);

  // 挑選離某個出口最近的陽光充電候選點
  const pickNearestSunSpots = (targetList, refXZ, k = 2) => {
    return targetList
      .map((t) => ({
        t,
        d2: (t.position[0] - refXZ[0]) ** 2 + (t.position[2] - refXZ[1]) ** 2,
      }))
      .sort((a, b) => a.d2 - b.d2)
      .slice(0, k)
      .map((item) => item.t);
  };

  // 挑選離 frontXZ 最近的 2 個 shaft_k 垂直入口，避免對全部 8 個角度重複搜尋
  const pickBestShaftPortals = (portals, refX, refZ, k = 2) => {
    return portals
      .map((p) => ({
        p,
        d2: (p.balconyXZ[0] - refX) ** 2 + (p.balconyXZ[1] - refZ) ** 2,
      }))
      .sort((a, b) => a.d2 - b.d2)
      .slice(0, k)
      .map((item) => item.p);
  };

  const candidates = [];

  // ---- 路線型態 A：由 1F 戶外門 door_out_k 飛往外部地面陽光區 (outdoor_ground, y=0) ----
  const evaluateGroundDoorRoute = (fromFloor, entryXZ, prefix3D, extraShaftDesc = null) => {
    if (!lobeDoorOut) return;
    const f0Grid = navRuntime.coarseGrids.floor_0;
    const outGrid = navRuntime.coarseGrids.outdoor_ground;
    const y0Cruise = navRuntime.floors[0] + NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M;

    const indoorSeg = plan2DSegment(
      f0Grid,
      navRuntime.collidersByFloor[0],
      entryXZ,
      { x: lobeDoorOut.indoorXZ[0], z: lobeDoorOut.indoorXZ[1] },
      y0Cruise,
      fairyRadius
    );
    if (!indoorSeg) return;
    totalExpandedNodes += indoorSeg.expandedNodes;

    const sunCands = pickNearestSunSpots(navRuntime.sunTargets.ground, lobeDoorOut.outdoorXZ, 2);
    for (const sun of sunCands) {
      const outdoorSeg = plan2DSegment(
        outGrid,
        navRuntime.collidersByFloor[0],
        { x: lobeDoorOut.outdoorXZ[0], z: lobeDoorOut.outdoorXZ[1] },
        { x: sun.position[0], z: sun.position[2] },
        y0Cruise,
        fairyRadius
      );
      if (!outdoorSeg) continue;
      totalExpandedNodes += outdoorSeg.expandedNodes;

      const fullPts = [];
      appendPolyline(fullPts, prefix3D);
      appendPolyline(fullPts, indoorSeg.points3D);
      // 穿過一樓戶外門洞 (3.5m × 3.5m)
      appendPolyline(fullPts, [
        { x: lobeDoorOut.doorXZ[0], y: y0Cruise, z: lobeDoorOut.doorXZ[1] },
        { x: lobeDoorOut.outdoorXZ[0], y: y0Cruise, z: lobeDoorOut.outdoorXZ[1] },
      ]);
      appendPolyline(fullPts, outdoorSeg.points3D);

      const metrics = computePolylineMetrics(fullPts);
      // 排序權重：垂直飛行耗電倍率 = 3（同時爬升速度 40 vs 水平 90），故以等效耗電距離排序最合理
      const weightedCost = metrics.horizontalM + metrics.verticalM * 3.0;
      candidates.push({
        routeType: fromFloor === 0 ? '1F_ground_door' : `${fromFloor + 1}F_shaft_to_1F_door`,
        exitName: lobeDoorOut.name,
        shaftUsed: extraShaftDesc,
        sunTarget: sun,
        points3D: fullPts,
        exitPointIndex: prefix3D.length + indoorSeg.points3D.length,
        metrics,
        weightedCost,
      });
    }
  };

  // ---- 路線型態 B：由 2F 步橋玻璃門 door_ct_k_a/b 飛往高一層戶外中庭陽光區 (floor_1, y=4.5) ----
  const evaluateCourtyardBridgeRoute = (fromFloor, entryXZ, prefix3D, extraShaftDesc = null) => {
    if (!allowElevatedCourtyards || lobeBridges.length === 0) return;
    const f1Grid = navRuntime.coarseGrids.floor_1;
    const y1Cruise = navRuntime.floors[1] + NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M;

    // 依入口與兩座步橋門距離排序，優先測最近的一座（若距離接近則兩座皆測）
    const sortedBridges = lobeBridges
      .map((br) => ({
        br,
        d: Math.hypot(br.doorXZ[0] - entryXZ.x, br.doorXZ[1] - entryXZ.z),
      }))
      .sort((a, b) => a.d - b.d);

    for (const { br } of sortedBridges) {
      const sunCands = pickNearestSunSpots(navRuntime.sunTargets.courtyards, br.exitXZ, 1);
      for (const sun of sunCands) {
        const seg = plan2DSegment(
          f1Grid,
          navRuntime.collidersByFloor[1],
          entryXZ,
          { x: sun.position[0], z: sun.position[2] },
          y1Cruise,
          fairyRadius
        );
        if (!seg) continue;
        totalExpandedNodes += seg.expandedNodes;

        const fullPts = [];
        appendPolyline(fullPts, prefix3D);
        appendPolyline(fullPts, seg.points3D);

        const metrics = computePolylineMetrics(fullPts);
        const weightedCost = metrics.horizontalM + metrics.verticalM * 3.0;
        candidates.push({
          routeType: fromFloor === 1 ? '2F_glass_bridge' : `${fromFloor + 1}F_shaft_to_2F_bridge`,
          exitName: br.doorName,
          shaftUsed: extraShaftDesc,
          sunTarget: sun,
          points3D: fullPts,
          exitPointIndex: fullPts.length - 1,
          metrics,
          weightedCost,
        });
      }
    }
  };

  const basePrefix = [];
  appendPolyline(basePrefix, unplugPrefix);
  appendPolyline(basePrefix, fineSeg.points3D);

  if (floorIdx === 0) {
    evaluateGroundDoorRoute(0, frontXZ, basePrefix, null);
  } else if (floorIdx === 1) {
    if (allowElevatedCourtyards) {
      evaluateCourtyardBridgeRoute(1, frontXZ, basePrefix, null);
    }
    if (!allowElevatedCourtyards || candidates.length === 0) {
      // 經 shaft_k 下至 1F 走 door_out_k
      const bestPortals = pickBestShaftPortals(shaft.portals, frontXZ.x, frontXZ.z, 2);
      for (const sp of bestPortals) {
        const toShaft = plan2DSegment(
          navRuntime.coarseGrids.floor_1,
          navRuntime.collidersByFloor[1],
          frontXZ,
          { x: sp.balconyXZ[0], z: sp.balconyXZ[1] },
          cruiseY,
          fairyRadius
        );
        if (!toShaft) continue;
        totalExpandedNodes += toShaft.expandedNodes;
        const pfx = [...basePrefix];
        appendPolyline(pfx, toShaft.points3D);
        appendPolyline(pfx, buildShaftVerticalSegment(sp, 1, 0, navRuntime.floors));
        evaluateGroundDoorRoute(1, { x: sp.balconyXZ[0], z: sp.balconyXZ[1] }, pfx, shaft.name);
      }
    }
  } else {
    // 3F (floorIdx=2) 或 4F (floorIdx=3)：先在該層飛往最近的 shaft_k 陽台入口
    const fGrid = navRuntime.coarseGrids[`floor_${floorIdx}`];
    const bestPortals = pickBestShaftPortals(shaft.portals, frontXZ.x, frontXZ.z, 2);
    for (const sp of bestPortals) {
      const toShaft = plan2DSegment(
        fGrid,
        navRuntime.collidersByFloor[floorIdx],
        frontXZ,
        { x: sp.balconyXZ[0], z: sp.balconyXZ[1] },
        cruiseY,
        fairyRadius
      );
      if (!toShaft) continue;
      totalExpandedNodes += toShaft.expandedNodes;

      if (allowElevatedCourtyards) {
        // 下至 2F 走玻璃步橋出高一層戶外中庭
        const pfx2 = [...basePrefix];
        appendPolyline(pfx2, toShaft.points3D);
        appendPolyline(pfx2, buildShaftVerticalSegment(sp, floorIdx, 1, navRuntime.floors));
        evaluateCourtyardBridgeRoute(
          floorIdx,
          { x: sp.balconyXZ[0], z: sp.balconyXZ[1] },
          pfx2,
          shaft.name
        );
      }

      // 同時評估（或在地面限定模式下使用）下至 1F 走 door_out_k
      if (!allowElevatedCourtyards || candidates.length === 0) {
        const pfx0 = [...basePrefix];
        appendPolyline(pfx0, toShaft.points3D);
        appendPolyline(pfx0, buildShaftVerticalSegment(sp, floorIdx, 0, navRuntime.floors));
        evaluateGroundDoorRoute(
          floorIdx,
          { x: sp.balconyXZ[0], z: sp.balconyXZ[1] },
          pfx0,
          shaft.name
        );
      }
    }
  }

  const elapsedMs = performance.now() - tStart;
  if (candidates.length === 0) {
    return {
      ok: false,
      deskId,
      lobe,
      floor: floorIdx + 1,
      reason: `desk_${deskId} (${floorIdx + 1}F, 屋 ${lobe}) 找不到通往戶外陽光充電點的可行路徑`,
      expandedNodes: totalExpandedNodes,
      elapsedMs,
    };
  }

  candidates.sort((a, b) => a.weightedCost - b.weightedCost);
  const best = candidates[0];
  const sunSdf = sdfFlower2D(best.sunTarget.position[0], best.sunTarget.position[2]);

  return {
    ok: true,
    deskId,
    lobe,
    floor: floorIdx + 1,
    routeType: best.routeType,
    exitName: best.exitName,
    shaftUsed: best.shaftUsed,
    sunTarget: {
      ...best.sunTarget,
      sdfFlowerM: Number(sunSdf.toFixed(3)),
    },
    points3D: best.points3D,
    metrics: best.metrics,
    expandedNodes: totalExpandedNodes,
    elapsedMs,
  };
}
