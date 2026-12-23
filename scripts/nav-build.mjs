#!/usr/bin/env node
// ==================== scripts/nav-build.mjs：離線建置導航資料 public/nav.json ====================
// 用法：npm run nav:build
// 原則：同一份輸入 (public/world_markers.json + public/world.glb) 100% 確定性輸出同一份 public/nav.json（≤ 2 MB）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  NAV_CONSTANTS,
  packBlockedGridRleBase64,
  preprocessColliders,
  pointHitsColliderXZ,
  segmentClearOfColliders3D,
} from '../src/nav/navCore.js';
import { sdfFlower2D } from '../src/sim/rules.js';
import {
  COURTYARD_RAIL_HOP_Y_M,
  RING_RAIL_HOP_Y_M,
  SHAFT_CLEAR_ANGLES_DEG,
  BALCONY_SOCIAL_RADIUS_M,
  BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG,
  BALCONY_SOCIAL_SLOT_COUNT,
  BALCONY_SOCIAL_SLOT_SPACING_M,
  BALCONY_SOCIAL_RADIAL_HALF_SPAN_M,
  BALCONY_SOCIAL_HEIGHT_OFFSETS_M,
  COURTYARD_SUN_SLOTS_PER_BRIDGE,
  COURTYARD_SUN_SLOT_SPACING_M,
  COURTYARD_SUN_HEIGHT_OFFSETS_M,
} from '../src/sim/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const MARKERS_PATH = path.join(ROOT_DIR, 'public', 'world_markers.json');
const GLB_PATH = path.join(ROOT_DIR, 'public', 'world.glb');
const OUT_NAV_PATH = path.join(ROOT_DIR, 'public', 'nav.json');

// 建築幾何常數（對齊 world_markers.json / build_world.py）
const HUB_WALL_RADIUS = 43.25;
const LOBE_CENTER_DIST = 87.0;
const LOBE_WALL_RADIUS = 22.25;
const BALCONY_R_IN = 10.0;
const COURTYARD_DIST = 79.0;
const COURTYARD_RADIUS = 14.0;
const DOME_INNER_RADIUS = 124.0;
const FLOOR_LEVELS = [0.0, 4.5, 9.0, 13.5];

function round4(n) {
  const v = Math.round(Number(n) * 1e4) / 1e4;
  return Object.is(v, -0) ? 0 : v;
}

function getLobeCenter(k1Based) {
  const phi = ((30.0 + 60.0 * (k1Based - 1)) * Math.PI) / 180.0;
  return {
    lobe: k1Based,
    phi,
    x: LOBE_CENTER_DIST * Math.sin(phi),
    z: -LOBE_CENTER_DIST * Math.cos(phi),
  };
}

function getCourtyardCenter(n1Based) {
  const phi = (60.0 * (n1Based - 1) * Math.PI) / 180.0;
  return {
    courtyard: n1Based,
    phi,
    x: COURTYARD_DIST * Math.sin(phi),
    z: -COURTYARD_DIST * Math.cos(phi),
  };
}

function polySmin(a, b, k = 14.0) {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * 實體玻璃外牆有號距離場：<= 0 為室內可站立樓板內側，> 0 為玻璃外牆外側
 */
function sdfExteriorWall2D(x, z) {
  let d = Math.hypot(x, z) - HUB_WALL_RADIUS;
  const l2 = LOBE_CENTER_DIST * LOBE_CENTER_DIST;
  for (let k = 1; k <= 6; k++) {
    const c = getLobeCenter(k);
    const t = Math.max(0.0, Math.min(1.0, (x * c.x + z * c.z) / l2));
    const dNeck = Math.hypot(x - t * c.x, z - t * c.z) - (8.0 - 2.75);
    const dLobe = Math.hypot(x - c.x, z - c.z) - LOBE_WALL_RADIUS;
    d = polySmin(d, polySmin(dNeck, dLobe, 14.0), 14.0);
  }
  return d;
}

function isOnUpperLobeSlabXZ(x, z, fairyMargin = 0.15) {
  for (let k = 1; k <= 6; k++) {
    const c = getLobeCenter(k);
    const dx = x - c.x;
    const dz = z - c.z;
    const r = Math.hypot(dx, dz);
    if (r < BALCONY_R_IN + fairyMargin || r > LOBE_WALL_RADIUS - fairyMargin) continue;
    let wPhi = Math.atan2(dx, -dz);
    if (wPhi < 0) wPhi += Math.PI * 2;
    let locDeg = (((wPhi - c.phi) * 180.0) / Math.PI) % 360.0;
    if (locDeg < 0) locDeg += 360.0;
    if (locDeg > 165.0 && locDeg < 195.0) continue;
    return true;
  }
  return false;
}

function parseGlbMarkerNodes(glbPath) {
  const buf = fs.readFileSync(glbPath);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const byName = new Map();
  for (const n of gltf.nodes || []) {
    if (n.name) {
      byName.set(n.name, {
        name: n.name,
        translation: (n.translation || [0, 0, 0]).map(Number),
        extras: n.extras || null,
      });
    }
  }
  return byName;
}

/**
 * 將碰撞體光柵化至網格：
 * - 對所有重疊 [yLo, yHi] 的碰撞體外擴 fairyRadiusM (0.15m)
 * - 為防止薄牆 (0.24m~0.32m) 或欄杆 (0.14m) 在 0.50m 粗網格上被斜角／跨格穿透，
 *   網格格子中心額外以 minHalfThickness = max(hx/hz + fairyRadius, 0.52 * cell) 確保水密不漏格。
 */
function rasterizeCollidersToGrid(blocked, xMin, zMin, rows, cols, cell, colliders, yLo, yHi, fairyRadiusM) {
  const minWallHalf = cell * 0.56;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.maxY <= yLo || c.minY >= yHi) continue;

    let effHx = c.hx + fairyRadiusM;
    let effHz = c.hz + fairyRadiusM;
    if (c.category === 'wall' || c.category === 'railing' || c.category === 'desk') {
      effHx = Math.max(effHx, minWallHalf);
      effHz = Math.max(effHz, minWallHalf);
    }
    const effCylR = c.radiusXZ + fairyRadiusM;
    const boundR = (c.isCylinder ? effCylR : Math.hypot(effHx, effHz)) + cell;

    const c0 = Math.max(0, Math.floor((c.cx - boundR - xMin) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((c.cx + boundR - xMin) / cell));
    const r0 = Math.max(0, Math.floor((c.cz - boundR - zMin) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((c.cz + boundR - zMin) / cell));

    for (let r = r0; r <= r1; r++) {
      const z = zMin + (r + 0.5) * cell;
      const dz = z - c.cz;
      const rowOff = r * cols;
      for (let col = c0; col <= c1; col++) {
        if (blocked[rowOff + col]) continue;
        const x = xMin + (col + 0.5) * cell;
        const dx = x - c.cx;
        if (c.isCylinder) {
          if (dx * dx + dz * dz <= effCylR * effCylR) {
            blocked[rowOff + col] = 1;
          }
        } else {
          const lx = c.cosT * dx - c.sinT * dz;
          const lz = c.sinT * dx + c.cosT * dz;
          if (Math.abs(lx) <= effHx && Math.abs(lz) <= effHz) {
            blocked[rowOff + col] = 1;
          }
        }
      }
    }
  }
}

/**
 * 將 world_markers.json 中未建 collider_* 的環城物件 (ring_props) 與凹口花園物件 (court_props)
 * 之中高於巡航下界 (0.15m) 的實體障礙（長椅、燈柱、雕塑、灌木、樹幹、涼亭立柱）納入外部地面阻擋格
 */
function rasterizeOutdoorPropsToGrid(blocked, xMin, zMin, rows, cols, cell, ringProps, courtProps, fairyRadiusM) {
  const stampCircle = (cx, cz, radius) => {
    const rEff = radius + fairyRadiusM;
    const c0 = Math.max(0, Math.floor((cx - rEff - xMin) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((cx + rEff - xMin) / cell));
    const r0 = Math.max(0, Math.floor((cz - rEff - zMin) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((cz + rEff - zMin) / cell));
    for (let r = r0; r <= r1; r++) {
      const z = zMin + (r + 0.5) * cell;
      const rowOff = r * cols;
      for (let col = c0; col <= c1; col++) {
        const x = xMin + (col + 0.5) * cell;
        if ((x - cx) ** 2 + (z - cz) ** 2 <= rEff * rEff) {
          blocked[rowOff + col] = 1;
        }
      }
    }
  };

  const stampRotatedBox = (cx, cz, sx, sz, yawRad) => {
    const hx = Math.max(sx * 0.5 + fairyRadiusM, cell * 0.45);
    const hz = Math.max(sz * 0.5 + fairyRadiusM, cell * 0.45);
    const bound = Math.hypot(hx, hz) + cell;
    const cosY = Math.cos(-yawRad);
    const sinY = Math.sin(-yawRad);
    const c0 = Math.max(0, Math.floor((cx - bound - xMin) / cell));
    const c1 = Math.min(cols - 1, Math.ceil((cx + bound - xMin) / cell));
    const r0 = Math.max(0, Math.floor((cz - bound - zMin) / cell));
    const r1 = Math.min(rows - 1, Math.ceil((cz + bound - zMin) / cell));
    for (let r = r0; r <= r1; r++) {
      const dz = zMin + (r + 0.5) * cell - cz;
      const rowOff = r * cols;
      for (let col = c0; col <= c1; col++) {
        const dx = xMin + (col + 0.5) * cell - cx;
        const lx = cosY * dx - sinY * dz;
        const lz = sinY * dx + cosY * dz;
        if (Math.abs(lx) <= hx && Math.abs(lz) <= hz) {
          blocked[rowOff + col] = 1;
        }
      }
    }
  };

  for (const rp of ringProps || []) {
    if (rp.size[1] <= NAV_CONSTANTS.FLOOR_SLICE_LO_M) continue;
    stampRotatedBox(rp.position[0], rp.position[2], rp.size[0], rp.size[2], rp.rotation_y_rad || 0);
  }

  for (const cp of courtProps || []) {
    const cat = cp.category;
    // 薄鋪面 (0.022m)、放射／門前步道 (0.026m)、花圃邊框 (0.085m) 為地面鋪面，不阻擋低空飛行
    if (cat === 'paving' || cat === 'path' || cat === 'bed') continue;
    if (cat === 'tree') {
      // 樹冠在上方，低空巡航高度 (0.35m) 阻擋物為樹幹（半徑約 0.22m）
      stampCircle(cp.position[0], cp.position[2], 0.22);
    } else if (cat === 'pergola') {
      // 涼亭頂板高 > 2.4m，低空僅四角細柱阻擋，保守將四角細柱半徑 0.16m 標記阻擋
      const hx = cp.size[0] * 0.45;
      const hz = cp.size[2] * 0.45;
      const yaw = cp.rotation_y_rad || 0;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      for (const [ox, oz] of [[-hx, -hz], [-hx, hz], [hx, -hz], [hx, hz]]) {
        const px = cp.position[0] + ox * cy + oz * sy;
        const pz = cp.position[2] - ox * sy + oz * cy;
        stampCircle(px, pz, 0.16);
      }
    } else {
      stampRotatedBox(cp.position[0], cp.position[2], cp.size[0], cp.size[2], cp.rotation_y_rad || 0);
    }
  }
}

export function buildNavigationJsonData() {
  const wm = JSON.parse(fs.readFileSync(MARKERS_PATH, 'utf8'));
  const glbNodes = parseGlbMarkerNodes(GLB_PATH);
  const colliders = preprocessColliders(wm.colliders || []);

  const coarseCell = NAV_CONSTANTS.COARSE_CELL_M;
  const fineCell = NAV_CONSTANTS.FINE_CELL_M;
  const fairyRadius = NAV_CONSTANTS.FAIRY_RADIUS_M;

  // ==================== 1. 解析出入口、步橋、垂直井 shaft_k 與中庭電梯 lift_ct_n ====================
  const groundDoors = [];
  for (let k = 1; k <= 6; k++) {
    const c = getLobeCenter(k);
    const doorNode = glbNodes.get(`door_out_${k}`);
    const exitNode = glbNodes.get(`exit_${k}`);
    const dx = doorNode ? doorNode.translation[0] : c.x + LOBE_WALL_RADIUS * Math.sin(c.phi);
    const dz = doorNode ? doorNode.translation[2] : c.z - LOBE_WALL_RADIUS * Math.cos(c.phi);
    const ex = exitNode ? exitNode.translation[0] : c.x + (LOBE_WALL_RADIUS + 1.0) * Math.sin(c.phi);
    const ez = exitNode ? exitNode.translation[2] : c.z - (LOBE_WALL_RADIUS + 1.0) * Math.cos(c.phi);
    const ux = Math.sin(c.phi);
    const uz = -Math.cos(c.phi);
    groundDoors.push({
      name: `door_out_${k}`,
      exitName: `exit_${k}`,
      lobe: k,
      floorIndex: 0,
      widthM: 3.5,
      heightM: 3.5,
      doorXZ: [round4(dx), round4(dz)],
      indoorXZ: [round4(dx - ux * 1.0), round4(dz - uz * 1.0)],
      outdoorXZ: [round4(ex + ux * 0.4), round4(ez + uz * 0.4)],
    });
  }

  const courtyardBridges = [];
  for (let k = 1; k <= 6; k++) {
    for (const sfx of ['a', 'b']) {
      const dNode = glbNodes.get(`door_ct_${k}_${sfx}`);
      const eNode = glbNodes.get(`exit_ct_${k}_${sfx}`);
      const dx = dNode.translation[0];
      const dz = dNode.translation[2];
      const ex = eNode.translation[0];
      const ez = eNode.translation[2];
      const len = Math.hypot(ex - dx, ez - dz);
      const bPhi = Math.atan2(ex - dx, -(ez - dz));
      // 對映所連接的高一層戶外中庭編號 (1..6)
      let nearestCt = 1;
      let bestCtD = Infinity;
      for (let n = 1; n <= 6; n++) {
        const ct = getCourtyardCenter(n);
        const dist = Math.hypot(ex - ct.x, ez - ct.z);
        if (dist < bestCtD) {
          bestCtD = dist;
          nearestCt = n;
        }
      }
      courtyardBridges.push({
        doorName: `door_ct_${k}_${sfx}`,
        exitName: `exit_ct_${k}_${sfx}`,
        lobe: k,
        courtyard: nearestCt,
        floorIndex: 1,
        y: 4.5,
        widthM: 3.0,
        clearWidthM: 2.72,
        lengthM: round4(len),
        phiRad: round4(bPhi),
        doorXZ: [round4(dx), round4(dz)],
        exitXZ: [round4(ex), round4(ez)],
      });
    }
  }

  const shafts = [];
  const portalAnglesDeg = [...SHAFT_CLEAR_ANGLES_DEG];
  for (let k = 1; k <= 6; k++) {
    const sNode = glbNodes.get(`shaft_${k}`);
    const c = getLobeCenter(k);
    const sx0 = sNode ? sNode.translation[0] : c.x;
    const sz0 = sNode ? sNode.translation[2] : c.z;
    const validPortals = [];

    for (const deg of portalAnglesDeg) {
      const wp = c.phi + (deg * Math.PI) / 180.0;
      const sx = sx0 + 7.8 * Math.sin(wp);
      const sz = sz0 - 7.8 * Math.cos(wp);
      const bx = sx0 + 11.2 * Math.sin(wp);
      const bz = sz0 - 11.2 * Math.cos(wp);

      // 驗證此角度的垂直飛行通道 (y=0.35..14.85) 與 2F~4F 欄杆飛越段完全不碰任何碰撞體
      let clearAll = segmentClearOfColliders3D(
        { x: sx, y: 0.35, z: sz },
        { x: sx, y: 14.9, z: sz },
        colliders,
        fairyRadius,
        0.02
      );
      for (let f = 1; f <= 3 && clearAll; f++) {
        const yf = FLOOR_LEVELS[f];
        const hopY = yf + NAV_CONSTANTS.SHAFT_RAIL_HOP_OFFSET_M;
        const cY = yf + NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M;
        clearAll =
          segmentClearOfColliders3D({ x: bx, y: cY, z: bz }, { x: bx, y: hopY, z: bz }, colliders, fairyRadius, 0.02) &&
          segmentClearOfColliders3D({ x: bx, y: hopY, z: bz }, { x: sx, y: hopY, z: sz }, colliders, fairyRadius, 0.02);
      }
      if (clearAll) {
        validPortals.push({
          angleDeg: deg,
          shaftXZ: [round4(sx), round4(sz)],
          balconyXZ: [round4(bx), round4(bz)],
        });
      }
    }

    shafts.push({
      name: `shaft_${k}`,
      lobe: k,
      centerXZ: [round4(sx0), round4(sz0)],
      radiusM: 9.0,
      floors: FLOOR_LEVELS,
      portals: validPortals,
    });
  }

  const courtyardLifts = [];
  for (let n = 1; n <= 6; n++) {
    const lNode = glbNodes.get(`lift_ct_${n}`);
    const col = colliders.find((c) => c.name === `collider_lift_ct_${n}`);
    courtyardLifts.push({
      name: `lift_ct_${n}`,
      courtyard: n,
      position: lNode ? lNode.translation.map(round4) : [0, 0, 0],
      floors: [0.0, 4.5],
      radiusM: col ? round4(col.radiusXZ) : 1.2,
      heightM: col ? round4(col.hy * 2) : 7.6,
      enclosedBySolidCylinderCollider: Boolean(col),
    });
  }

  // ==================== 2. 建立每層粗網格 (0.50m) 與外部地面網格 (0.50m) ====================
  const coarseGrids = {};

  // (a) floor_0：1F 室內粗網格 [-112, +112]^2 -> 448 × 448
  {
    const xMin = -112.0;
    const zMin = -112.0;
    const cols = Math.round((224.0) / coarseCell);
    const rows = cols;
    const blocked = new Uint8Array(rows * cols);
    for (let r = 0; r < rows; r++) {
      const z = zMin + (r + 0.5) * coarseCell;
      for (let c = 0; c < cols; c++) {
        const x = xMin + (c + 0.5) * coarseCell;
        // 僅保留玻璃外牆內側（外加 6 扇一樓戶外門洞門檻過渡區）
        let inside = sdfExteriorWall2D(x, z) <= -fairyRadius;
        if (!inside) {
          for (const gd of groundDoors) {
            if (Math.hypot(x - gd.doorXZ[0], z - gd.doorXZ[1]) <= 1.2) {
              inside = true;
              break;
            }
          }
        }
        if (!inside) blocked[r * cols + c] = 1;
      }
    }
    rasterizeCollidersToGrid(
      blocked,
      xMin,
      zMin,
      rows,
      cols,
      coarseCell,
      colliders,
      0.0 + NAV_CONSTANTS.FLOOR_SLICE_LO_M,
      0.0 + NAV_CONSTANTS.FLOOR_SLICE_HI_M,
      fairyRadius
    );
    coarseGrids.floor_0 = {
      name: 'floor_0',
      floorIndex: 0,
      y: 0.0,
      cell: coarseCell,
      xMin,
      zMin,
      rows,
      cols,
      rleBase64: packBlockedGridRleBase64(blocked),
      _rawBlocked: blocked,
    };
  }

  // (b) floor_1：2F 室內環形樓板 + 12 座玻璃步橋 + 6 座高一層戶外中庭 [-115, +115]^2 -> 460 × 460
  {
    const xMin = -115.0;
    const zMin = -115.0;
    const cols = Math.round(230.0 / coarseCell);
    const rows = cols;
    const blocked = new Uint8Array(rows * cols);
    for (let r = 0; r < rows; r++) {
      const z = zMin + (r + 0.5) * coarseCell;
      for (let c = 0; c < cols; c++) {
        const x = xMin + (c + 0.5) * coarseCell;
        let onSlab = isOnUpperLobeSlabXZ(x, z, fairyRadius);
        if (!onSlab) {
          for (let n = 1; n <= 6; n++) {
            const ct = getCourtyardCenter(n);
            if (Math.hypot(x - ct.x, z - ct.z) <= COURTYARD_RADIUS - fairyRadius) {
              onSlab = true;
              break;
            }
          }
        }
        if (!onSlab) {
          for (const br of courtyardBridges) {
            const mx = 0.5 * (br.doorXZ[0] + br.exitXZ[0]);
            const mz = 0.5 * (br.doorXZ[1] + br.exitXZ[1]);
            const dx = x - mx;
            const dz = z - mz;
            const cp = Math.cos(br.phiRad);
            const sp = Math.sin(br.phiRad);
            const lx = dx * cp + dz * sp;
            const lz = dx * sp - dz * cp;
            if (Math.abs(lx) <= 1.35 - fairyRadius && Math.abs(lz) <= br.lengthM * 0.5 + 0.55) {
              onSlab = true;
              break;
            }
          }
        }
        if (!onSlab) blocked[r * cols + c] = 1;
      }
    }
    rasterizeCollidersToGrid(
      blocked,
      xMin,
      zMin,
      rows,
      cols,
      coarseCell,
      colliders,
      4.5 + NAV_CONSTANTS.FLOOR_SLICE_LO_M,
      4.5 + NAV_CONSTANTS.FLOOR_SLICE_HI_M,
      fairyRadius
    );
    coarseGrids.floor_1 = {
      name: 'floor_1',
      floorIndex: 1,
      y: 4.5,
      cell: coarseCell,
      xMin,
      zMin,
      rows,
      cols,
      rleBase64: packBlockedGridRleBase64(blocked),
      _rawBlocked: blocked,
    };
  }

  // (c) floor_2 (y=9.0) 與 floor_3 (y=13.5)：各一張 [-112, +112]^2 0.50m 粗網格
  for (const fIdx of [2, 3]) {
    const yf = FLOOR_LEVELS[fIdx];
    const xMin = -112.0;
    const zMin = -112.0;
    const cols = Math.round(224.0 / coarseCell);
    const rows = cols;
    const blocked = new Uint8Array(rows * cols);
    for (let r = 0; r < rows; r++) {
      const z = zMin + (r + 0.5) * coarseCell;
      for (let c = 0; c < cols; c++) {
        const x = xMin + (c + 0.5) * coarseCell;
        if (!isOnUpperLobeSlabXZ(x, z, fairyRadius)) {
          blocked[r * cols + c] = 1;
        }
      }
    }
    rasterizeCollidersToGrid(
      blocked,
      xMin,
      zMin,
      rows,
      cols,
      coarseCell,
      colliders,
      yf + NAV_CONSTANTS.FLOOR_SLICE_LO_M,
      yf + NAV_CONSTANTS.FLOOR_SLICE_HI_M,
      fairyRadius
    );
    coarseGrids[`floor_${fIdx}`] = {
      name: `floor_${fIdx}`,
      floorIndex: fIdx,
      y: yf,
      cell: coarseCell,
      xMin,
      zMin,
      rows,
      cols,
      rleBase64: packBlockedGridRleBase64(blocked),
      _rawBlocked: blocked,
    };
  }

  // (d) outdoor_ground：外部地面網格 (y=0.0, 0.50m, [-125, +125]^2 -> 500 × 500)
  {
    const xMin = -125.0;
    const zMin = -125.0;
    const cols = Math.round(250.0 / coarseCell);
    const rows = cols;
    const blocked = new Uint8Array(rows * cols);
    const maxR = DOME_INNER_RADIUS - 0.35;
    for (let r = 0; r < rows; r++) {
      const z = zMin + (r + 0.5) * coarseCell;
      for (let c = 0; c < cols; c++) {
        const x = xMin + (c + 0.5) * coarseCell;
        const rad = Math.hypot(x, z);
        let outsideWall = rad <= maxR && sdfExteriorWall2D(x, z) >= fairyRadius;
        if (!outsideWall && rad <= maxR) {
          for (const gd of groundDoors) {
            if (Math.hypot(x - gd.outdoorXZ[0], z - gd.outdoorXZ[1]) <= 1.2 || Math.hypot(x - gd.doorXZ[0], z - gd.doorXZ[1]) <= 1.2) {
              outsideWall = true;
              break;
            }
          }
        }
        if (!outsideWall) blocked[r * cols + c] = 1;
      }
    }
    rasterizeCollidersToGrid(
      blocked,
      xMin,
      zMin,
      rows,
      cols,
      coarseCell,
      colliders,
      0.0 + NAV_CONSTANTS.FLOOR_SLICE_LO_M,
      0.0 + NAV_CONSTANTS.FLOOR_SLICE_HI_M,
      fairyRadius
    );
    rasterizeOutdoorPropsToGrid(
      blocked,
      xMin,
      zMin,
      rows,
      cols,
      coarseCell,
      wm.ring_props,
      wm.court_props,
      fairyRadius
    );
    coarseGrids.outdoor_ground = {
      name: 'outdoor_ground',
      floorIndex: 0,
      y: 0.0,
      cell: coarseCell,
      xMin,
      zMin,
      rows,
      cols,
      rleBase64: packBlockedGridRleBase64(blocked),
      _rawBlocked: blocked,
    };
  }

  // ==================== 3. 建立 192 台桌機周圍 0.10m 細網格（涵蓋整間扇形房至陽台 front_N） ====================
  const deskFineGrids = [];
  const halfBoxM = 6.2; // 12.4m × 12.4m (124 × 124 格 @ 0.10m)，完整包覆 desk_N (r=20.5) 至 front_N (r=12.0)

  for (const d of wm.desks) {
    const deskId = d.deskId;
    const floorIdx = d.floor - 1;
    const yf = FLOOR_LEVELS[floorIdx];
    const ux = d.front[0] - d.desk[0];
    const uz = d.front[2] - d.desk[2];
    const uLen = Math.hypot(ux, uz) || 1.0;
    const fx = ux / uLen;
    const fz = uz / uLen;

    const dockX = d.usb[0] + fx * NAV_CONSTANTS.USB_DOCK_OFFSET_M;
    const dockZ = d.usb[2] + fz * NAV_CONSTANTS.USB_DOCK_OFFSET_M;
    const doorwayX = d.front[0] - fx * 0.5;
    const doorwayZ = d.front[2] - fz * 0.5;

    const midX = 0.5 * (d.desk[0] + d.front[0]);
    const midZ = 0.5 * (d.desk[2] + d.front[2]);
    const xMin = round4(Math.floor((midX - halfBoxM) / fineCell) * fineCell);
    const zMin = round4(Math.floor((midZ - halfBoxM) / fineCell) * fineCell);
    const cols = Math.round((halfBoxM * 2.0) / fineCell);
    const rows = cols;
    const blocked = new Uint8Array(rows * cols);

    for (let r = 0; r < rows; r++) {
      const z = zMin + (r + 0.5) * fineCell;
      for (let c = 0; c < cols; c++) {
        const x = xMin + (c + 0.5) * fineCell;
        const onFloor =
          floorIdx === 0
            ? sdfExteriorWall2D(x, z) <= -fairyRadius
            : isOnUpperLobeSlabXZ(x, z, fairyRadius);
        if (!onFloor) blocked[r * cols + c] = 1;
      }
    }

    rasterizeCollidersToGrid(
      blocked,
      xMin,
      zMin,
      rows,
      cols,
      fineCell,
      colliders,
      yf + NAV_CONSTANTS.FLOOR_SLICE_LO_M,
      yf + NAV_CONSTANTS.FLOOR_SLICE_HI_M,
      fairyRadius
    );

    deskFineGrids.push({
      deskId,
      lobe: d.lobe,
      floor: d.floor,
      floorIndex: floorIdx,
      room: d.room,
      y: yf,
      cell: fineCell,
      xMin,
      zMin,
      rows,
      cols,
      usbPos: d.usb.map(round4),
      dockPos: [round4(dockX), yf, round4(dockZ)],
      doorwayPos: [round4(doorwayX), yf, round4(doorwayZ)],
      frontPos: d.front.map(round4),
      rleBase64: packBlockedGridRleBase64(blocked),
    });
  }

  // ==================== 4. 取樣確定性戶外陽光充電槽位（1F 出口與 2F 中庭多槽位排列：間距 ≥ 0.28m + 高度錯層） ====================
  const groundSunTargets = [];
  {
    const og = coarseGrids.outdoor_ground;
    const isClearGroundSun = (x, z) => {
      const col = Math.floor((x - og.xMin) / og.cell);
      const row = Math.floor((z - og.zMin) / og.cell);
      if (row <= 1 || row >= og.rows - 1 || col <= 1 || col >= og.cols - 1) return false;
      if (og._rawBlocked[row * og.cols + col]) return false;
      return !colliders.some(
        (c) => c.maxY > 0.15 && c.minY < 1.05 && pointHitsColliderXZ(x, z, c, fairyRadius + 0.22)
      );
    };

    // 為每座圓形屋 1F 戶外門 door_out_k 建立 8 個整齊排列之陽光槽位（第 0 槽最近，間距 >= 0.42m >= 0.28m，附高度錯層）
    const sp = Math.max(0.28, COURTYARD_SUN_SLOT_SPACING_M);
    const localSlotOffsets = [
      [0.0, 0.0],
      [0.50, -1.5 * sp],
      [0.50, -0.5 * sp],
      [0.50, 0.5 * sp],
      [0.50, 1.5 * sp],
      [1.00, -1.0 * sp],
      [1.00, 0.0],
      [1.00, 1.0 * sp],
    ];

    for (let k = 1; k <= 6; k++) {
      const c = getLobeCenter(k);
      const ux = Math.sin(c.phi);
      const uz = -Math.cos(c.phi);
      const tx = -uz;
      const tz = ux;

      // 搜尋 door_out_k 正前方滿足 sdfFlower2D >= 2.25m 之最近淨空基準點
      let baseR = 27.3;
      for (let rTry = 27.1; rTry <= 30.5; rTry += 0.2) {
        const bx = c.x + ux * rTry;
        const bz = c.z + uz * rTry;
        if (sdfFlower2D(bx, bz) >= 2.2 && isClearGroundSun(bx, bz)) {
          baseR = rTry;
          break;
        }
      }

      const placedXZ = [];
      let slotIdx = 0;
      for (let i = 0; i < localSlotOffsets.length && slotIdx < COURTYARD_SUN_SLOTS_PER_BRIDGE; i++) {
        const [fwdOff, sideOff] = localSlotOffsets[i];
        let chosen = null;
        for (const extraFwd of [0.0, 0.35, -0.30, 0.70]) {
          for (const extraSide of [0.0, 0.32, -0.32]) {
            const x = c.x + ux * (baseR + fwdOff + extraFwd) + tx * (sideOff + extraSide);
            const z = c.z + uz * (baseR + fwdOff + extraFwd) + tz * (sideOff + extraSide);
            const sdf = sdfFlower2D(x, z);
            if (sdf < 2.1 || sdf > 4.2 || !isClearGroundSun(x, z)) continue;
            if (placedXZ.some((p) => Math.hypot(x - p[0], z - p[1]) < 0.285)) continue;
            chosen = { x, z, sdf };
            break;
          }
          if (chosen) break;
        }
        if (chosen) {
          const hOff = COURTYARD_SUN_HEIGHT_OFFSETS_M[slotIdx % COURTYARD_SUN_HEIGHT_OFFSETS_M.length] || 0;
          placedXZ.push([chosen.x, chosen.z]);
          groundSunTargets.push({
            id: `sun_g_l${k}_${slotIdx + 1}`,
            layer: 'outdoor_ground',
            lobe: k,
            slotIndex: slotIdx,
            floorIndex: 0,
            position: [round4(chosen.x), 0.0, round4(chosen.z)],
            heightOffsetM: round4(hOff),
            sdfM: round4(chosen.sdf),
          });
          slotIdx += 1;
        }
      }
    }
  }

  const courtyardSunTargets = [];
  {
    const f1 = coarseGrids.floor_1;
    const sp = Math.max(0.28, COURTYARD_SUN_SLOT_SPACING_M);
    // 12 座二樓玻璃步橋出口處：每座步橋排列 8 個陽光槽位（第 0 槽距出口 0.65m 供低電量／高齡就近充電，槽間距 >= 0.42m >= 0.28m，附高度錯層）
    const bridgeSlotOffsets = [
      [0.65, 0.0],
      [1.18, -1.5 * sp],
      [1.18, -0.5 * sp],
      [1.18, 0.5 * sp],
      [1.18, 1.5 * sp],
      [1.72, -1.0 * sp],
      [1.72, 0.0],
      [1.72, 1.0 * sp],
      [2.26, -0.5 * sp],
      [2.26, 0.5 * sp],
    ];

    const isClearCourtyardSun = (x, z, ct) => {
      const sdf = sdfFlower2D(x, z);
      if (sdf < 2.2) return false;
      if (Math.hypot(x - ct.x, z - ct.z) > COURTYARD_RADIUS - 1.2) return false;
      const col = Math.floor((x - f1.xMin) / f1.cell);
      const row = Math.floor((z - f1.zMin) / f1.cell);
      if (row <= 1 || row >= f1.rows - 1 || col <= 1 || col >= f1.cols - 1) return false;
      if (f1._rawBlocked[row * f1.cols + col]) return false;
      return !colliders.some(
        (c) => c.maxY > 4.65 && c.minY < 5.55 && pointHitsColliderXZ(x, z, c, fairyRadius + 0.22)
      );
    };

    for (const br of courtyardBridges) {
      const ct = getCourtyardCenter(br.courtyard);
      const vx = ct.x - br.exitXZ[0];
      const vz = ct.z - br.exitXZ[1];
      const vLen = Math.hypot(vx, vz) || 1.0;
      const ux = vx / vLen;
      const uz = vz / vLen;
      const tx = -uz;
      const tz = ux;

      const sfx = br.doorName.endsWith('_a') ? 'a' : 'b';
      const bridgeGroupKey = `ct${br.courtyard}_l${br.lobe}_${sfx}`;
      const placedXZ = [];
      let slotOrd = 0;

      for (const [fwd, side] of bridgeSlotOffsets) {
        if (slotOrd >= COURTYARD_SUN_SLOTS_PER_BRIDGE) break;
        const x = br.exitXZ[0] + ux * fwd + tx * side;
        const z = br.exitXZ[1] + uz * fwd + tz * side;
        if (!isClearCourtyardSun(x, z, ct)) continue;
        if (placedXZ.some((p) => Math.hypot(x - p[0], z - p[1]) < 0.285)) continue;
        // 確認與該步橋第 0 槽直線連通無柱子阻擋
        if (placedXZ.length > 0) {
          const p0 = placedXZ[0];
          if (
            !segmentClearOfColliders3D(
              { x: p0[0], y: 4.85, z: p0[1] },
              { x, y: 4.85, z },
              colliders,
              fairyRadius,
              0.03
            )
          ) {
            continue;
          }
        }
        const hOff = COURTYARD_SUN_HEIGHT_OFFSETS_M[slotOrd % COURTYARD_SUN_HEIGHT_OFFSETS_M.length] || 0;
        placedXZ.push([x, z]);
        courtyardSunTargets.push({
          id: `sun_ct_${br.courtyard}_l${br.lobe}_${sfx}_${slotOrd + 1}`,
          groupKey: bridgeGroupKey,
          slotIndex: slotOrd,
          layer: 'floor_1_courtyard',
          lobe: br.lobe,
          courtyard: br.courtyard,
          bridgeExit: br.exitName,
          floorIndex: 1,
          position: [round4(x), 4.5, round4(z)],
          heightOffsetM: round4(hOff),
          sdfM: round4(sdfFlower2D(x, z)),
        });
        slotOrd += 1;
      }
    }
  }

  // ==================== 5. 中庭欄杆飛越連接器 (高度 = 欄杆上緣 5.60m + 0.25m = 5.85m) ====================
  const courtyardRailingHops = [];
  {
    const f1 = coarseGrids.floor_1;
    const og = coarseGrids.outdoor_ground;
    for (let n = 1; n <= 6; n++) {
      const ct = getCourtyardCenter(n);
      for (const [tag, offDeg] of [['a', 10], ['b', -26]]) {
        const hPhi = ct.phi + (offDeg * Math.PI) / 180.0;
        const inX = ct.x + 12.2 * Math.sin(hPhi);
        const inZ = ct.z - 12.2 * Math.cos(hPhi);
        const outX = ct.x + 15.8 * Math.sin(hPhi);
        const outZ = ct.z - 15.8 * Math.cos(hPhi);

        const c1 = Math.floor((inX - f1.xMin) / f1.cell);
        const r1 = Math.floor((inZ - f1.zMin) / f1.cell);
        const c0 = Math.floor((outX - og.xMin) / og.cell);
        const r0 = Math.floor((outZ - og.zMin) / og.cell);

        const hopY = COURTYARD_RAIL_HOP_Y_M;
        const segOk =
          !f1._rawBlocked[r1 * f1.cols + c1] &&
          !og._rawBlocked[r0 * og.cols + c0] &&
          segmentClearOfColliders3D({ x: inX, y: 4.85, z: inZ }, { x: inX, y: hopY, z: inZ }, colliders, fairyRadius, 0.02) &&
          segmentClearOfColliders3D({ x: inX, y: hopY, z: inZ }, { x: outX, y: hopY, z: outZ }, colliders, fairyRadius, 0.02) &&
          segmentClearOfColliders3D({ x: outX, y: hopY, z: outZ }, { x: outX, y: 0.35, z: outZ }, colliders, fairyRadius, 0.02);

        if (segOk) {
          courtyardRailingHops.push({
            id: `ct_hop_${n}_${tag}`,
            courtyard: n,
            hopY: round4(hopY),
            courtyardXZ: [round4(inX), round4(inZ)],
            groundXZ: [round4(outX), round4(outZ)],
          });
        }
      }
    }
  }

  // ==================== 6. 每座屋每層環形陽台社交點 (6×4=24 處，r_lobe ∈ [10.0, 12.5] m) 與外部 y=0 閒晃點 ====================
  const socialTargets = [];
  {
    const slotSp = Math.max(0.28, BALCONY_SOCIAL_SLOT_SPACING_M);
    const rHalf = BALCONY_SOCIAL_RADIAL_HALF_SPAN_M;
    // 沿陽台內外雙弧交錯排列 8 個槽位：任兩槽水平間距 >= 0.285m >= 0.28m，且 85.7% 槽對水平距離 < 0.60m 可同時累積共處時數
    // 第 0 槽置於中心附近，方便 O(1) 延伸至各槽位
    const balconyLocalUV = [
      [-0.07125, -rHalf],
      [0.07125, rHalf],
      [-0.07125 - slotSp, -rHalf],
      [0.07125 - slotSp, rHalf],
      [-0.07125 + slotSp, -rHalf],
      [0.07125 + slotSp, rHalf],
      [-0.07125 - 1.0 * slotSp - 0.5 * slotSp + 0.5 * slotSp, -rHalf], // placeholder replaced below cleanly
    ];
    balconyLocalUV.length = 0;
    // Row A (v = -rHalf): u = [-1.5, -0.5, +0.5, +1.5] * slotSp - 0.25 * slotSp
    // Row B (v = +rHalf): u = [-1.5, -0.5, +0.5, +1.5] * slotSp + 0.25 * slotSp
    // 將中央兩槽排在第 0、1 序，外圍依序展開：
    const orderedPairs = [
      [-0.25 * slotSp, -rHalf],
      [0.25 * slotSp, rHalf],
      [-0.75 * slotSp, rHalf],
      [0.75 * slotSp, -rHalf],
      [-1.25 * slotSp, -rHalf],
      [1.25 * slotSp, rHalf],
      [-1.75 * slotSp, rHalf],
      [1.75 * slotSp, -rHalf],
    ];

    for (let k = 1; k <= 6; k++) {
      const c = getLobeCenter(k);
      for (let floorIdx = 0; floorIdx < 4; floorIdx++) {
        const floorNum = floorIdx + 1;
        const yf = FLOOR_LEVELS[floorIdx];
        const deg = BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG[floorIdx] ?? 0;
        const sPhi = c.phi + (deg * Math.PI) / 180.0;
        const rCenter = BALCONY_SOCIAL_RADIUS_M;
        const hubX = c.x + rCenter * Math.sin(sPhi);
        const hubZ = c.z - rCenter * Math.cos(sPhi);

        const slots = [];
        for (let s = 0; s < BALCONY_SOCIAL_SLOT_COUNT; s++) {
          const [uArc, vRad] = orderedPairs[s % orderedPairs.length];
          const rSlot = rCenter + vRad;
          const phiSlot = sPhi + uArc / rSlot;
          const sx = c.x + rSlot * Math.sin(phiSlot);
          const sz = c.z - rSlot * Math.cos(phiSlot);
          const hOff = BALCONY_SOCIAL_HEIGHT_OFFSETS_M[s % BALCONY_SOCIAL_HEIGHT_OFFSETS_M.length] || 0;
          slots.push({
            position: [round4(sx), yf, round4(sz)],
            heightOffsetM: round4(hOff),
          });
        }

        socialTargets.push({
          id: `social_lobe_${k}_f${floorNum}`,
          lobe: k,
          floor: floorNum,
          floorIndex: floorIdx,
          angleDeg: deg,
          radiusM: rCenter,
          center: [round4(hubX), yf, round4(hubZ)],
          slots,
        });
      }
    }
  }

  const notchGardens = [];
  const ringWalkSpots = [];
  {
    const og = coarseGrids.outdoor_ground;
    const isClearGround = (x, z) => {
      const col = Math.floor((x - og.xMin) / og.cell);
      const row = Math.floor((z - og.zMin) / og.cell);
      if (row <= 1 || row >= og.rows - 1 || col <= 1 || col >= og.cols - 1) return false;
      return !og._rawBlocked[row * og.cols + col];
    };

    for (let n = 1; n <= 6; n++) {
      const nPhi = ((n - 1) * 60.0 * Math.PI) / 180.0;
      for (const [rCand, degOff] of [[97.5, 0], [103.5, -5], [103.5, 5], [109.5, 0]]) {
        const ph = nPhi + (degOff * Math.PI) / 180.0;
        const x = rCand * Math.sin(ph);
        const z = -rCand * Math.cos(ph);
        if (sdfFlower2D(x, z) > 3.0 && isClearGround(x, z)) {
          notchGardens.push({
            id: `garden_${n}_${notchGardens.length + 1}`,
            notch: n,
            floorIndex: 0,
            position: [round4(x), 0.0, round4(z)],
          });
        }
      }

      for (const degOff of [-22, -7, 8, 23]) {
        const ph = nPhi + (degOff * Math.PI) / 180.0;
        const x = 117.4 * Math.sin(ph);
        const z = -117.4 * Math.cos(ph);
        if (isClearGround(x, z)) {
          ringWalkSpots.push({
            id: `ring_${n}_${ringWalkSpots.length + 1}`,
            sector: n,
            floorIndex: 0,
            position: [round4(x), 0.0, round4(z)],
          });
        }
      }
    }
  }

  // 移除暫存 _rawBlocked 後輸出純淨 JSON
  const cleanCoarseGrids = {};
  for (const [k, g] of Object.entries(coarseGrids)) {
    const { _rawBlocked, ...rest } = g;
    cleanCoarseGrids[k] = rest;
  }

  return {
    version: NAV_CONSTANTS.VERSION,
    params: {
      coarseCellM: NAV_CONSTANTS.COARSE_CELL_M,
      fineCellM: NAV_CONSTANTS.FINE_CELL_M,
      fairyRadiusM: NAV_CONSTANTS.FAIRY_RADIUS_M,
      floorCruiseOffsetM: NAV_CONSTANTS.FLOOR_CRUISE_OFFSET_M,
      floorSliceLoM: NAV_CONSTANTS.FLOOR_SLICE_LO_M,
      floorSliceHiM: NAV_CONSTANTS.FLOOR_SLICE_HI_M,
      shaftRailHopOffsetM: NAV_CONSTANTS.SHAFT_RAIL_HOP_OFFSET_M,
      courtyardRailHopYM: COURTYARD_RAIL_HOP_Y_M,
      ringRailHopYM: RING_RAIL_HOP_Y_M,
      usbHoverClearanceM: NAV_CONSTANTS.USB_HOVER_CLEARANCE_M,
      usbDockOffsetM: NAV_CONSTANTS.USB_DOCK_OFFSET_M,
      sunTargetMarginM: NAV_CONSTANTS.SUN_TARGET_MARGIN_M,
      balconySocialRadiusM: BALCONY_SOCIAL_RADIUS_M,
      balconySocialAnglesByFloorDeg: [...BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG],
      balconySocialSlotSpacingM: BALCONY_SOCIAL_SLOT_SPACING_M,
      courtyardSunSlotSpacingM: COURTYARD_SUN_SLOT_SPACING_M,
    },
    floors: FLOOR_LEVELS,
    coarseGrids: cleanCoarseGrids,
    deskFineGrids,
    portals: {
      groundDoors,
      courtyardBridges,
      courtyardRailingHops,
      shafts,
      courtyardLifts,
    },
    sunTargets: {
      ground: groundSunTargets,
      courtyards: courtyardSunTargets,
    },
    socialTargets,
    leisureTargets: {
      notchGardens,
      ringWalk: ringWalkSpots,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const t0 = performance.now();
  const navData = buildNavigationJsonData();
  const jsonText = JSON.stringify(navData);
  fs.writeFileSync(OUT_NAV_PATH, jsonText, 'utf8');
  const elapsedMs = performance.now() - t0;
  const sizeBytes = Buffer.byteLength(jsonText, 'utf8');
  const sizeKB = (sizeBytes / 1024).toFixed(1);
  const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(3);

  console.log(`=== npm run nav:build 完成 ===`);
  console.log(`輸出檔案: ${OUT_NAV_PATH}`);
  console.log(`檔案大小: ${sizeBytes} bytes (${sizeKB} KB / ${sizeMB} MB, 上限 <= 2.000 MB)`);
  console.log(`建置耗時: ${elapsedMs.toFixed(1)} ms`);
  console.log(`粗網格數: ${Object.keys(navData.coarseGrids).length} 張 (${Object.keys(navData.coarseGrids).join(', ')})`);
  console.log(`桌機細網格數: ${navData.deskFineGrids.length} 張 (0.10 m)`);
  console.log(
    `連接器: 一樓戶外門 ${navData.portals.groundDoors.length} 扇、二樓步橋門 ${navData.portals.courtyardBridges.length} 扇、垂直飛行井 ${navData.portals.shafts.length} 座、戶外陽光點 ${navData.sunTargets.ground.length + navData.sunTargets.courtyards.length} 處`
  );
  if (sizeBytes > 2 * 1024 * 1024) {
    console.error(`FAIL: public/nav.json 超過 2 MB 上限 (${sizeMB} MB)`);
    process.exit(1);
  }
}
