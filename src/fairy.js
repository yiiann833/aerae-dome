import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ==================== 比例換算常數 ====================
// p5 版精靈自頭頂 (py = -78) 至長袍底緣含滾邊 (py = +48) 總高 126 p5 單位 -> 對應 Three.js 0.10 m (10 cm)
export const P5_TOTAL_HEIGHT_UNITS = 126.0;
export const FAIRY_HEIGHT_M = 0.10;
export const P5_TO_M = FAIRY_HEIGHT_M / P5_TOTAL_HEIGHT_UNITS; // ~0.00079365 m / unit

const FIXED_S = 0.23;
const FIXED_L = 0.53;

// 局部根座標高度（以袍底 y = 0 m 為基準，頭頂恰為 y = 0.10 m）
const Y_COLLAR_M = 78.0 * P5_TO_M; // py = -30 -> (48 - (-30)) * U
const Y_HEAD_M = 103.0 * P5_TO_M;  // py = -55 -> (48 - (-55)) * U

let _sharedGeos = null;

function toNonIndexedPosNorm(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  }
  // 只保留 position 與 normal，確保 mergeGeometries 屬性完全一致
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal') {
      g.deleteAttribute(key);
    }
  }
  return g;
}

function withVertexColor(geo, r, g, b) {
  const clean = toNonIndexedPosNorm(geo);
  const count = clean.attributes.position.count;
  const col = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = col.r;
    arr[i * 3 + 1] = col.g;
    arr[i * 3 + 2] = col.b;
  }
  clean.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return clean;
}

function appendLineSegment(arr, p0, p1, colorRgb = null, colArr = null) {
  arr.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
  if (colorRgb && colArr) {
    colArr.push(
      colorRgb[0], colorRgb[1], colorRgb[2],
      colorRgb[0], colorRgb[1], colorRgb[2]
    );
  }
}

function appendDashedPolyline(posArr, colArr, pts, dashSegments, duty, colorRgb) {
  if (!pts || pts.length < 2) return;
  const segLens = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = Math.hypot(
      pts[i + 1][0] - pts[i][0],
      pts[i + 1][1] - pts[i][1],
      pts[i + 1][2] - pts[i][2]
    );
    segLens.push(d);
    total += d;
  }
  if (total < 1e-6) return;

  const sampleAt = (u) => {
    let target = THREE.MathUtils.clamp(u, 0, 1) * total;
    for (let i = 0; i < segLens.length; i++) {
      if (target <= segLens[i] || i === segLens.length - 1) {
        const f = segLens[i] > 1e-6 ? THREE.MathUtils.clamp(target / segLens[i], 0, 1) : 0;
        return [
          THREE.MathUtils.lerp(pts[i][0], pts[i + 1][0], f),
          THREE.MathUtils.lerp(pts[i][1], pts[i + 1][1], f),
          THREE.MathUtils.lerp(pts[i][2], pts[i + 1][2], f),
        ];
      }
      target -= segLens[i];
    }
    return pts[pts.length - 1];
  };

  for (let d = 0; d < dashSegments; d++) {
    const u0 = d / dashSegments;
    const u1 = Math.min(1.0, (d + duty) / dashSegments);
    appendLineSegment(posArr, sampleAt(u0), sampleAt(u1), colorRgb, colArr);
  }
}

function buildSpeakerGrilleGeometry() {
  const U = P5_TO_M;
  const rTop = 7.8;
  const rBottom = 29.0;
  const robeHeight = 76.0;
  const dr = rBottom - rTop;
  const slant = Math.hypot(dr, robeHeight);
  const nr = robeHeight / slant;
  const nyP5 = -dr / slant; // p5 向下座標法線 y
  const yCenterP5 = 22.0;
  const dotR = 0.25 * U;

  const rings = [
    { ringR: 2.0, count: 8, phase: 0.0 },
    { ringR: 4.0, count: 10, phase: Math.PI / 10.0 },
  ];

  const parts = [];
  const zAxis = new THREE.Vector3(0, 0, 1);
  const normalVec = new THREE.Vector3();
  const quat = new THREE.Quaternion();

  for (const ring of rings) {
    for (let k = 0; k < ring.count; k++) {
      const th = ((Math.PI * 2) / ring.count) * k + ring.phase;
      const ox = Math.cos(th) * ring.ringR;
      const os = Math.sin(th) * ring.ringR;

      const hyP5 = yCenterP5 + os * nr;
      const rAtY = THREE.MathUtils.lerp(rTop, rBottom, hyP5 / robeHeight);
      const hx = ox;
      const hzSurf = Math.sqrt(Math.max(0.01, rAtY * rAtY - hx * hx));

      const unx = (hx / rAtY) * nr;
      const unyThree = -nyP5; // 轉為 Three.js +Y 向上法線
      const unz = (hzSurf / rAtY) * nr;
      normalVec.set(unx, unyThree, unz).normalize();

      const cx = (hx + unx * 0.16) * U;
      const cy = (-hyP5 + unyThree * 0.16) * U;
      const cz = (hzSurf + unz * 0.16) * U;

      const disc = new THREE.CircleGeometry(dotR, 8);
      quat.setFromUnitVectors(zAxis, normalVec);
      disc.applyQuaternion(quat);
      disc.translate(cx, cy, cz);
      parts.push(toNonIndexedPosNorm(disc));
    }
  }
  return mergeGeometries(parts, false);
}

function buildWingGeometries(side) {
  const U = P5_TO_M;

  // 1. 前翅與後翅 Bézier 輪廓（p5 +y 向下轉為 Three.js +y 向上：y = -py * U）
  const foreShape = new THREE.Shape();
  foreShape.moveTo(0, 0);
  foreShape.bezierCurveTo(side * 22 * U, 48 * U, side * 68 * U, 68 * U, side * 94 * U, 46 * U);
  foreShape.bezierCurveTo(side * 104 * U, 34 * U, side * 96 * U, 8 * U, side * 78 * U, -2 * U);
  foreShape.bezierCurveTo(side * 54 * U, -8 * U, side * 24 * U, -5 * U, 0, -2 * U);
  foreShape.closePath();

  const hindShape = new THREE.Shape();
  hindShape.moveTo(0, -3 * U);
  hindShape.bezierCurveTo(side * 24 * U, -4 * U, side * 58 * U, -4 * U, side * 70 * U, -16 * U);
  hindShape.bezierCurveTo(side * 76 * U, -30 * U, side * 62 * U, -52 * U, side * 44 * U, -58 * U);
  hindShape.bezierCurveTo(side * 26 * U, -62 * U, side * 10 * U, -44 * U, 0, -8 * U);
  hindShape.closePath();

  const baseGeo = new THREE.ShapeGeometry([foreShape, hindShape], 20);

  // 內部分區太陽能晶格薄片（微偏 z = ±0.08*U 呈現雙面薄膜層次）
  const solarPanels = [
    [[4, -1], [22, -22], [48, -26], [46, -12], [20, -6]],
    [[22, -22], [44, -44], [72, -50], [48, -26]],
    [[48, -26], [72, -50], [90, -42], [88, -24], [46, -12]],
    [[46, -12], [88, -24], [82, -6], [42, -3]],
    [[20, -6], [46, -12], [42, -3], [72, 1], [16, 2]],
    [[4, 4], [22, 8], [38, 16], [30, 28], [14, 20]],
    [[22, 8], [56, 10], [66, 20], [38, 16]],
    [[38, 16], [66, 20], [58, 38], [30, 28]],
    [[30, 28], [58, 38], [42, 54], [24, 48], [14, 20]],
  ];
  const panelShapes = solarPanels.map((pts) => {
    const s = new THREE.Shape();
    s.moveTo(side * pts[0][0] * U, -pts[0][1] * U);
    for (let i = 1; i < pts.length; i++) {
      s.lineTo(side * pts[i][0] * U, -pts[i][1] * U);
    }
    s.closePath();
    return s;
  });
  const panelsGeo = new THREE.ShapeGeometry(panelShapes, 1);
  panelsGeo.translate(0, 0, 0.12 * U);

  const membraneGeo = mergeGeometries(
    [toNonIndexedPosNorm(baseGeo), toNonIndexedPosNorm(panelsGeo)],
    false
  );

  // 2. 翅膀邊框、主脈絡 (mainBusbars)、次脈絡 (secondaryRibs) 與太陽能集電指 (gridSegments)
  const linePos = [];
  const zOff = 0.22 * U;

  const addLoopPoints = (pts2d) => {
    for (let i = 0; i < pts2d.length; i++) {
      const a = pts2d[i];
      const b = pts2d[(i + 1) % pts2d.length];
      linePos.push(a.x, a.y, zOff, b.x, b.y, zOff);
      linePos.push(a.x, a.y, -zOff, b.x, b.y, -zOff);
    }
  };
  addLoopPoints(foreShape.getPoints(24));
  addLoopPoints(hindShape.getPoints(20));

  const mainBusbars = [
    [[0, 0], [22, -22], [48, -26], [72, -50], [94, -46]],
    [[0, 1], [20, -6], [46, -12], [88, -24]],
    [[0, 2], [16, 2], [42, -3], [78, 2]],
    [[0, 4], [22, 8], [38, 16], [66, 20]],
    [[0, 6], [14, 20], [30, 28], [42, 54]],
  ];
  for (const bus of mainBusbars) {
    for (let i = 0; i < bus.length - 1; i++) {
      const x0 = side * bus[i][0] * U, y0 = -bus[i][1] * U;
      const x1 = side * bus[i + 1][0] * U, y1 = -bus[i + 1][1] * U;
      linePos.push(x0, y0, zOff, x1, y1, zOff);
      linePos.push(x0, y0, -zOff, x1, y1, -zOff);
    }
  }

  const secondaryRibs = [
    [[48, -26], [46, -12]], [[22, -22], [44, -44]], [[48, -26], [90, -42]],
    [[46, -12], [82, -6]],  [[20, -6],  [42, -3]],  [[38, 16], [30, 28]],
    [[22, 8],  [56, 10]],   [[38, 16], [58, 38]],   [[30, 28], [24, 48]],
    [[14, 20], [12, 38]],
  ];
  for (const rib of secondaryRibs) {
    const x0 = side * rib[0][0] * U, y0 = -rib[0][1] * U;
    const x1 = side * rib[1][0] * U, y1 = -rib[1][1] * U;
    linePos.push(x0, y0, zOff, x1, y1, zOff);
  }

  // 集電指細格線
  const gridSegments = [
    [18, -16, 20, -7],  [26, -21, 28, -9],  [34, -23, 36, -10], [42, -24, 43, -12],
    [36, -34, 38, -24], [46, -42, 48, -27], [56, -46, 56, -32], [66, -47, 64, -34],
    [58, -24, 58, -14], [68, -32, 68, -17], [78, -36, 78, -20], [84, -34, 84, -18],
    [54, -11, 54, -4],  [64, -15, 64, -4],  [74, -18, 74, -5],
    [16, 8, 16, 19],    [24, 10, 24, 23],   [32, 14, 31, 26],
    [42, 10, 42, 17],   [50, 11, 50, 18],   [58, 13, 58, 19],
    [42, 19, 40, 30],   [50, 20, 48, 33],   [58, 22, 55, 36],
    [24, 28, 24, 45],   [32, 31, 32, 50],   [40, 34, 40, 52],   [48, 36, 47, 46],
  ];
  for (const g of gridSegments) {
    linePos.push(
      side * g[0] * U, -g[1] * U, zOff * 0.6,
      side * g[2] * U, -g[3] * U, zOff * 0.6
    );
  }

  const veinsGeo = new THREE.BufferGeometry();
  veinsGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));

  return { membraneGeo, veinsGeo };
}

export function getSharedFairyGeometries() {
  if (_sharedGeos) return _sharedGeos;
  const U = P5_TO_M;

  // 1. 頭部球體 (r = 23)
  const headSphereGeo = new THREE.SphereGeometry(23.0 * U, 24, 18);

  // 2. 雙側貼頭小耳罩：頭中心 x = ±22.5, y_p5 = +1 (y = -1*U), 橢球 (1.8, 5.5, 4.5)
  const earParts = [];
  for (const side of [-1, 1]) {
    const ear = new THREE.SphereGeometry(1.0, 16, 12);
    ear.scale(1.8 * U, 5.5 * U, 4.5 * U);
    ear.translate(side * 22.5 * U, -1.0 * U, 0);
    earParts.push(toNonIndexedPosNorm(ear));
  }
  const earsGeo = mergeGeometries(earParts, false);

  // 3. 雙眼相機鏡頭組（鉑金鏡筒/外環、深色內筒/凸透鏡/耳罩收音孔、發光虹膜與雙反光亮點、6 片光圈葉片）
  const eyePlatParts = [];
  const eyeDarkParts = [];
  const eyeGlowParts = [];
  const apertureLinePos = [];

  for (const side of [-1, 1]) {
    // 耳罩外側收音孔 (r = 0.9, 朝外 ±x)
    const micHole = new THREE.CylinderGeometry(0.9 * U, 0.9 * U, 0.2 * U, 12);
    micHole.rotateZ(Math.PI * 0.5);
    micHole.translate(side * (22.5 + 1.76) * U, -1.0 * U, 0);
    eyeDarkParts.push(toNonIndexedPosNorm(micHole));

    const eyeMat4 = new THREE.Matrix4()
      .makeTranslation(side * 8.2 * U, 1.8 * U, 21.3 * U)
      .multiply(new THREE.Matrix4().makeRotationY(side * 0.22));

    const outerBarrel = new THREE.CylinderGeometry(4.3 * U, 4.3 * U, 2.8 * U, 20);
    outerBarrel.rotateX(Math.PI * 0.5);
    outerBarrel.applyMatrix4(eyeMat4);
    eyePlatParts.push(toNonIndexedPosNorm(outerBarrel));

    const frontBezel = new THREE.TorusGeometry(4.05 * U, 0.68 * U, 10, 22);
    frontBezel.translate(0, 0, 1.35 * U);
    frontBezel.applyMatrix4(eyeMat4);
    eyePlatParts.push(toNonIndexedPosNorm(frontBezel));

    const apertureRing = new THREE.TorusGeometry(2.75 * U, 0.36 * U, 8, 18);
    apertureRing.translate(0, 0, 1.52 * U);
    apertureRing.applyMatrix4(eyeMat4);
    eyePlatParts.push(toNonIndexedPosNorm(apertureRing));

    const innerBarrel = new THREE.CylinderGeometry(3.55 * U, 3.55 * U, 2.8 * U, 18);
    innerBarrel.rotateX(Math.PI * 0.5);
    innerBarrel.translate(0, 0, 0.18 * U);
    innerBarrel.applyMatrix4(eyeMat4);
    eyeDarkParts.push(toNonIndexedPosNorm(innerBarrel));

    const glassLens = new THREE.SphereGeometry(1.0, 18, 12);
    glassLens.scale(2.35 * U, 2.35 * U, 0.95 * U);
    glassLens.translate(0, 0, 1.45 * U);
    glassLens.applyMatrix4(eyeMat4);
    eyeDarkParts.push(toNonIndexedPosNorm(glassLens));

    const iris = new THREE.SphereGeometry(0.85 * U, 12, 10);
    iris.translate(0, 0, 1.88 * U);
    iris.applyMatrix4(eyeMat4);
    eyeGlowParts.push(withVertexColor(iris, 0.72, 0.91, 1.0));

    const catch1 = new THREE.SphereGeometry(0.68 * U, 10, 8);
    catch1.translate(-0.85 * U, 0.82 * U, 2.22 * U);
    catch1.applyMatrix4(eyeMat4);
    eyeGlowParts.push(withVertexColor(catch1, 1.0, 1.0, 1.0));

    const catch2 = new THREE.SphereGeometry(0.38 * U, 8, 8);
    catch2.translate(0.75 * U, -0.72 * U, 2.18 * U);
    catch2.applyMatrix4(eyeMat4);
    eyeGlowParts.push(withVertexColor(catch2, 0.88, 0.95, 1.0));

    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    for (let b = 0; b < 6; b++) {
      const a1 = ((Math.PI * 2) / 6) * b;
      const a2 = a1 + 0.72;
      vA.set(Math.cos(a1) * 2.55 * U, Math.sin(a1) * 2.55 * U, 1.66 * U).applyMatrix4(eyeMat4);
      vB.set(Math.cos(a2) * 1.35 * U, Math.sin(a2) * 1.35 * U, 1.72 * U).applyMatrix4(eyeMat4);
      apertureLinePos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z);
    }
  }

  const eyesPlatGeo = mergeGeometries(eyePlatParts, false);
  const eyesDarkGeo = mergeGeometries(eyeDarkParts, false);
  const eyesGlowGeo = mergeGeometries(eyeGlowParts, false);
  const eyesApertureGeo = new THREE.BufferGeometry();
  eyesApertureGeo.setAttribute('position', new THREE.Float32BufferAttribute(apertureLinePos, 3));

  // 4. 頸柱 + 下軀幹緩衝柱（半透明身體色，位於 robePivot 座標系）
  const neckCyl = new THREE.CylinderGeometry(5.6 * U, 5.6 * U, 12.0 * U, 16);
  neckCyl.translate(0, 3.0 * U, 0);
  const lowerTorsoCyl = new THREE.CylinderGeometry(5.2 * U, 5.2 * U, 12.0 * U, 16);
  lowerTorsoCyl.translate(0, -38.0 * U, 0);
  const neckAndTorsoGeo = mergeGeometries(
    [toNonIndexedPosNorm(neckCyl), toNonIndexedPosNorm(lowerTorsoCyl)],
    false
  );

  // 5. 長袍錐體 (rTop=7.8, rBottom=29, 高=76，領口在 y=0 往下至 y=-76*U)
  const robeConeGeo = new THREE.CylinderGeometry(7.8 * U, 29.0 * U, 76.0 * U, 32, 1, false);
  robeConeGeo.translate(0, -38.0 * U, 0);

  // 長袍下擺微光幾何導紋與縱向織紋
  const robeLinePos = [];
  for (let i = 0; i < 8; i++) {
    const ang = ((Math.PI * 2) / 8) * i;
    const c = Math.cos(ang), s = Math.sin(ang);
    robeLinePos.push(
      c * 8.05 * U, -1.8 * U, s * 8.05 * U,
      c * 26.4 * U, -66.0 * U, s * 26.4 * U
    );
  }
  const hemYUp = 66.5, hemYMid = 69.8, hemYLo = 73.0;
  const rUp = (THREE.MathUtils.lerp(7.8, 29.0, hemYUp / 76.0) + 0.32) * U;
  const rMd = (THREE.MathUtils.lerp(7.8, 29.0, hemYMid / 76.0) + 0.34) * U;
  const rLo = (THREE.MathUtils.lerp(7.8, 29.0, hemYLo / 76.0) + 0.32) * U;
  const ringSegs = 40;
  for (let i = 0; i < ringSegs; i++) {
    const a0 = ((Math.PI * 2) / ringSegs) * i;
    const a1 = ((Math.PI * 2) / ringSegs) * (i + 1);
    robeLinePos.push(
      Math.cos(a0) * rUp, -hemYUp * U, Math.sin(a0) * rUp,
      Math.cos(a1) * rUp, -hemYUp * U, Math.sin(a1) * rUp
    );
    robeLinePos.push(
      Math.cos(a0) * rLo, -hemYLo * U, Math.sin(a0) * rLo,
      Math.cos(a1) * rLo, -hemYLo * U, Math.sin(a1) * rLo
    );
  }
  for (let i = 0; i < 16; i++) {
    const aA = ((Math.PI * 2) / 16) * i;
    const aB = ((Math.PI * 2) / 16) * (i + 0.5);
    const aC = ((Math.PI * 2) / 16) * (i + 1);
    robeLinePos.push(
      Math.cos(aA) * rLo, -hemYLo * U, Math.sin(aA) * rLo,
      Math.cos(aB) * rMd, -hemYMid * U, Math.sin(aB) * rMd,
      Math.cos(aB) * rMd, -hemYMid * U, Math.sin(aB) * rMd,
      Math.cos(aC) * rLo, -hemYLo * U, Math.sin(aC) * rLo,
      Math.cos(aB) * rMd, -hemYMid * U, Math.sin(aB) * rMd,
      Math.cos(aB) * rUp, -hemYUp * U, Math.sin(aB) * rUp
    );
  }
  const robeMotifLinesGeo = new THREE.BufferGeometry();
  robeMotifLinesGeo.setAttribute('position', new THREE.Float32BufferAttribute(robeLinePos, 3));

  // 6. 袍外與袍內鉑金金屬件合併幾何（領口/下擺雙層滾邊 + 雙翅根接口環柱 + 電池底部銜接柱 + 袍內 USB Type-A 金屬殼）
  const platParts = [];
  const addTorusY = (R, r, yP5) => {
    const t = new THREE.TorusGeometry(R * U, r * U, 10, 28);
    t.rotateX(Math.PI * 0.5);
    t.translate(0, -yP5 * U, 0);
    platParts.push(toNonIndexedPosNorm(t));
  };
  addTorusY(7.8, 1.55, 0.0);
  addTorusY(8.15, 0.75, 1.2);
  addTorusY(28.85, 1.65, 76.0);
  addTorusY(28.35, 0.85, 74.7);

  // 翅根金屬接口 (x = ±5.4, y_local = 11.0, z = -10.8)
  for (const side of [-1, 1]) {
    const wMat = new THREE.Matrix4()
      .makeTranslation(side * 5.4 * U, -11.0 * U, -10.8 * U)
      .multiply(new THREE.Matrix4().makeRotationY(side * 0.28));
    const wTorus = new THREE.TorusGeometry(3.2 * U, 0.85 * U, 8, 18);
    wTorus.applyMatrix4(wMat);
    platParts.push(toNonIndexedPosNorm(wTorus));

    const wCyl = new THREE.CylinderGeometry(2.3 * U, 2.3 * U, 3.2 * U, 14);
    wCyl.rotateX(Math.PI * 0.5);
    wCyl.applyMatrix4(wMat);
    platParts.push(toNonIndexedPosNorm(wCyl));
  }

  // 電池下方銜接柱 (y_local = 43.0)
  const batPost = new THREE.CylinderGeometry(1.2 * U, 1.2 * U, 2.0 * U, 12);
  batPost.translate(0, -43.0 * U, 0);
  platParts.push(toNonIndexedPosNorm(batPost));

  // 袍內 USB Type-A 金屬殼 (y_local = 51..61, center = 56.0, 尺寸 9.6 × 10.0 × 4.4)
  const usbShell = new THREE.BoxGeometry(9.6 * U, 10.0 * U, 4.4 * U);
  usbShell.translate(0, -56.0 * U, 0);
  platParts.push(toNonIndexedPosNorm(usbShell));

  const robeAndInternalPlatGeo = mergeGeometries(platParts, false);

  // 7. 袍面雙圈揚聲器穿孔 (18 點，獨立網格以確保透視模式下也不受袍壁干擾)
  const speakerGrilleGeo = buildSpeakerGrilleGeometry();

  // 8. 胸腔中樞核心 (0, 10, -2.5, r=3.8) + 雙翅根能量節點 (±5.4, 11, -10.8, r=1.85)
  const coreSphere = new THREE.SphereGeometry(3.8 * U, 18, 14);
  coreSphere.translate(0, -10.0 * U, -2.5 * U);
  const rootNodeL = new THREE.SphereGeometry(1.85 * U, 12, 10);
  rootNodeL.translate(-5.4 * U, -11.0 * U, -10.8 * U);
  const rootNodeR = new THREE.SphereGeometry(1.85 * U, 12, 10);
  rootNodeR.translate(5.4 * U, -11.0 * U, -10.8 * U);
  const coreAndNodesGeo = mergeGeometries(
    [toNonIndexedPosNorm(coreSphere), toNonIndexedPosNorm(rootNodeL), toNonIndexedPosNorm(rootNodeR)],
    false
  );

  // 9. 袍內 v3 靜態彩色零件合併幾何（揚聲器三層、淺金控制電路板＋小晶片、USB 絕緣底座 y_local 44..51、藍舌片與 4 根接腳）
  const v3ColParts = [];

  // (a) 胸腔揚聲器：局部 (0, 22, +8.2)，半徑 5 同心三層
  const spkOuter = new THREE.CylinderGeometry(5.0 * U, 5.0 * U, 0.85 * U, 24);
  spkOuter.rotateX(Math.PI * 0.5);
  spkOuter.translate(0, -22.0 * U, 8.2 * U);
  v3ColParts.push(withVertexColor(spkOuter, 0.88, 0.91, 0.96));

  const spkCone = new THREE.ConeGeometry(4.05 * U, 0.42 * U, 24, 1, true);
  spkCone.rotateX(-Math.PI * 0.5);
  spkCone.translate(0, -22.0 * U, (8.2 + 0.32) * U);
  v3ColParts.push(withVertexColor(spkCone, 0.71, 0.76, 0.84));

  const spkCenter = new THREE.SphereGeometry(1.0, 14, 10);
  spkCenter.scale(1.35 * U, 1.35 * U, 0.38 * U);
  spkCenter.translate(0, -22.0 * U, (8.2 + 0.46) * U);
  v3ColParts.push(withVertexColor(spkCenter, 0.09, 0.12, 0.18));

  // (b) 控制電路板：(+10, 22.7, 0)，直立橢圓 (3.4, 5.3)、厚 0.6，淺金色 + 1 顆小晶片
  const pcbDisc = new THREE.CylinderGeometry(1.0, 1.0, 0.6 * U, 24);
  pcbDisc.rotateX(Math.PI * 0.5);
  pcbDisc.scale(3.4 * U, 5.3 * U, 1.0);
  pcbDisc.translate(10.0 * U, -22.7 * U, 0);
  v3ColParts.push(withVertexColor(pcbDisc, 0.90, 0.81, 0.57));

  const pcbChip = new THREE.BoxGeometry(1.95 * U, 1.95 * U, 0.30 * U);
  pcbChip.translate(10.0 * U, (-22.7 + 1.15) * U, 0.36 * U);
  v3ColParts.push(withVertexColor(pcbChip, 0.11, 0.14, 0.19));

  // (c) USB 絕緣底座 (y_local 44..51 -> center 47.5, 高 7.0)
  const usbBase = new THREE.BoxGeometry(11.6 * U, 7.0 * U, 6.2 * U);
  usbBase.translate(0, -47.5 * U, 0);
  v3ColParts.push(withVertexColor(usbBase, 0.68, 0.74, 0.83));

  // USB 殼雙卡榫窗、藍色內舌片與 4 根金屬接腳
  for (const sgn of [-1, 1]) {
    const latch = new THREE.BoxGeometry(2.2 * U, 2.5 * U, 4.65 * U);
    latch.translate(sgn * 2.3 * U, -56.6 * U, 0);
    v3ColParts.push(withVertexColor(latch, 0.14, 0.18, 0.25));
  }
  const usbTongue = new THREE.BoxGeometry(7.8 * U, 8.2 * U, 1.4 * U);
  usbTongue.translate(0, -56.8 * U, -0.7 * U);
  v3ColParts.push(withVertexColor(usbTongue, 0.31, 0.68, 0.92));

  for (const pinIdx of [-1.5, -0.5, 0.5, 1.5]) {
    const pin = new THREE.BoxGeometry(0.95 * U, 7.4 * U, 0.48 * U);
    pin.translate(pinIdx * 1.8 * U, -56.2 * U, 0.25 * U);
    v3ColParts.push(withVertexColor(pin, 0.96, 0.88, 0.52));
  }

  const internalsV3Geo = mergeGeometries(v3ColParts, false);

  // 10. 下軀幹電池外殼 (寬 6.9, 高 8.1, 深 3.8 @ y_local = 38.0) 與底部錨點填充塊
  const batW = 6.9 * U;
  const batH = 8.1 * U;
  const batD = 3.8 * U;
  const batteryShellGeo = new THREE.BoxGeometry(batW, batH, batD);
  batteryShellGeo.translate(0, -38.0 * U, 0);

  // 電池填充幾何原點設於底面 (y = 0 -> y = +fillMaxH)，直接縮放 scale.y = charge/100 即由下往上填滿
  const fillMaxH = batH - 0.18 * U;
  const batteryFillGeo = new THREE.BoxGeometry(batW - 0.55 * U, fillMaxH, batD - 0.55 * U);
  batteryFillGeo.translate(0, fillMaxH * 0.5, 0);

  // 11. 袍內配線 + 電路板 3 條橫線 + 電池 12 稜邊框 + 翅根導管（單一頂點著色 LineSegments）
  const wirePos = [];
  const wireCol = [];
  const colIce = [0.58, 0.90, 1.0];
  const colOrange = [1.0, 0.66, 0.34];
  const colGoldTrace = [1.0, 0.94, 0.72];
  const colBatEdge = [0.67, 0.99, 0.92];

  // 電路板 3 條橫向細線
  for (const ty of [0.95, 2.15, 3.35]) {
    const halfSpan = 3.4 * Math.sqrt(Math.max(0, 1 - (ty / 5.3) ** 2)) * 0.74;
    for (const zSide of [-0.34, 0.34]) {
      appendLineSegment(
        wirePos,
        [(10.0 - halfSpan) * U, (-22.7 - ty) * U, zSide * U],
        [(10.0 + halfSpan) * U, (-22.7 - ty) * U, zSide * U],
        colGoldTrace,
        wireCol
      );
    }
  }

  // 電池清楚邊框 12 條稜邊
  const bhx = batW * 0.5, bhy = batH * 0.5, bhz = batD * 0.5, bcy = -38.0 * U;
  const bCorners = [
    [-bhx, bcy - bhy, -bhz], [bhx, bcy - bhy, -bhz], [bhx, bcy - bhy, bhz], [-bhx, bcy - bhy, bhz],
    [-bhx, bcy + bhy, -bhz], [bhx, bcy + bhy, -bhz], [bhx, bcy + bhy, bhz], [-bhx, bcy + bhy, bhz],
  ];
  for (const [i0, i1] of [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]]) {
    appendLineSegment(wirePos, bCorners[i0], bCorners[i1], colBatEdge, wireCol);
  }

  // 胸腔核心座標 (robePivot 空間)
  const chestCore = [0, -10.0 * U, -2.5 * U];

  // (a) 胸腔核心 -> 揚聲器（橘色短供電線）
  const spkWire = [chestCore, [0, -16.5 * U, 3.0 * U], [0, -22.0 * U, 7.6 * U]];
  appendLineSegment(wirePos, spkWire[0], spkWire[1], colOrange, wireCol);
  appendLineSegment(wirePos, spkWire[1], spkWire[2], colOrange, wireCol);

  // (b) 胸腔核心 -> 控制電路板 -> 電池（冰藍虛線）
  appendDashedPolyline(
    wirePos, wireCol,
    [chestCore, [5.2 * U, -14.2 * U, -1.0 * U], [8.7 * U, -18.0 * U, 0]],
    5, 0.62, colIce
  );
  appendDashedPolyline(
    wirePos, wireCol,
    [[8.9 * U, -27.5 * U, 0], [6.0 * U, -31.0 * U, 0], [2.1 * U, -33.95 * U, 0]],
    4, 0.62, colIce
  );

  // (c) 胸腔核心 -> 電池（從揚聲器左側 -x 繞過）
  appendDashedPolyline(
    wirePos, wireCol,
    [
      chestCore,
      [-5.2 * U, -15.6 * U, 0.2 * U],
      [-7.4 * U, -22.0 * U, 1.6 * U],
      [-5.0 * U, -28.8 * U, 0.7 * U],
      [-2.1 * U, -33.95 * U, 0],
    ],
    9, 0.58, colIce
  );

  // (d) 雙眼（冰藍虛線）與雙耳（橘色虛線）沿頸部向下連至胸腔核心
  for (const side of [-1, 1]) {
    appendDashedPolyline(
      wirePos, wireCol,
      [
        [side * 8.2 * U, (25.0 + 1.8) * U, 18.6 * U],
        [side * 4.2 * U, (25.0 - 11.5) * U, 5.2 * U],
        [side * 1.9 * U, 1.5 * U, -0.8 * U],
        chestCore,
      ],
      9, 0.56, colIce
    );
    appendDashedPolyline(
      wirePos, wireCol,
      [
        [side * 20.7 * U, (25.0 - 1.0) * U, 0],
        [side * 9.5 * U, (25.0 - 13.5) * U, -1.2 * U],
        [side * 3.1 * U, 1.5 * U, -1.6 * U],
        chestCore,
      ],
      9, 0.56, colOrange
    );

    // (e) 翅根接口 (x = ±5.4, y_local = 11.0, z = -10.8) -> 胸腔核心 Bézier 能量導管
    const cSegs = 12;
    let prevPt = null;
    for (let k = 0; k <= cSegs; k++) {
      const u = k / cSegs;
      const inv = 1 - u;
      const cx = (inv**3 * (side * 5.4) + 3 * inv**2 * u * (side * 3.2) + 3 * inv * u**2 * (side * 1.4)) * U;
      const cy = -(inv**3 * 11.0 + 3 * inv**2 * u * 10.5 + 3 * inv * u**2 * 10.2 + u**3 * 10.0) * U;
      const cz = (inv**3 * -10.8 + 3 * inv**2 * u * -7.8 + 3 * inv * u**2 * -5.0 + u**3 * -2.5) * U;
      const curPt = [cx, cy, cz];
      if (prevPt) appendLineSegment(wirePos, prevPt, curPt, colIce, wireCol);
      prevPt = curPt;
    }
  }

  const wiringGeo = new THREE.BufferGeometry();
  wiringGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePos, 3));
  wiringGeo.setAttribute('color', new THREE.Float32BufferAttribute(wireCol, 3));

  // 12. 左右太陽能薄膜翅膀與脈絡／集電指
  const leftWing = buildWingGeometries(-1);
  const rightWing = buildWingGeometries(1);

  _sharedGeos = {
    headSphereGeo,
    earsGeo,
    eyesPlatGeo,
    eyesDarkGeo,
    eyesGlowGeo,
    eyesApertureGeo,
    neckAndTorsoGeo,
    robeConeGeo,
    robeMotifLinesGeo,
    robeAndInternalPlatGeo,
    speakerGrilleGeo,
    coreAndNodesGeo,
    internalsV3Geo,
    batteryShellGeo,
    batteryFillGeo,
    batteryBottomY: (-38.0 - 8.1 * 0.5 + 0.09) * U,
    wiringGeo,
    leftWing,
    rightWing,
  };
  return _sharedGeos;
}

/**
 * 統計單隻精靈的網格數、材質數、估計 draw calls 與三角面數（供效能分析回報）
 */
export function inspectFairyComplexity(fairyGroup) {
  let meshCount = 0;
  let lineCount = 0;
  let triangles = 0;
  let lineSegments = 0;
  const materials = new Set();
  const geometries = new Set();

  fairyGroup.traverse((obj) => {
    if (obj.isMesh) {
      meshCount += 1;
      if (obj.geometry) {
        geometries.add(obj.geometry.uuid);
        const idx = obj.geometry.index;
        const pos = obj.geometry.attributes?.position;
        triangles += idx ? idx.count / 3 : pos ? pos.count / 3 : 0;
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach((m) => m && materials.add(m.uuid));
    } else if (obj.isLineSegments || obj.isLine) {
      lineCount += 1;
      if (obj.geometry) {
        geometries.add(obj.geometry.uuid);
        const pos = obj.geometry.attributes?.position;
        if (pos) lineSegments += Math.floor(pos.count / 2);
      }
      if (obj.material) materials.add(obj.material.uuid);
    }
  });

  return {
    meshCount,
    lineObjectsCount: lineCount,
    totalRenderableObjects: meshCount + lineCount,
    uniqueMaterialsCount: materials.size,
    uniqueGeometriesCount: geometries.size,
    drawCallsSinglePass: meshCount + lineCount,
    triangles: Math.round(triangles),
    lineSegments,
  };
}

/**
 * 建立一隻總高 10 cm (0.10 m) 的精靈 Group（含外部特徵與內部構造 v3）
 * @param {Object} opts
 * @param {number} [opts.hue=215] 色相 0..360
 * @param {number} [opts.charge=100] 電量 0..100
 * @param {number} [opts.health=1.0] 健康度 0..1
 * @param {number} [opts.displayScale=8.0] 顯示放大倍率（只放大內部視覺節點，不改 Group 世界座標）
 * @param {boolean} [opts.xray=false] 透視檢查模式（長袍不透明度降至約 25%）
 * @param {number} [opts.flapSpeed=1.0] 翅膀拍動速度倍率
 */
export function createFairy({
  hue = 215,
  charge = 100,
  health = 1.0,
  displayScale = 8.0,
  xray = false,
  flapSpeed = 1.0,
} = {}) {
  const U = P5_TO_M;
  const geos = getSharedFairyGeometries();

  // 最外層 Group：保持真實世界座標與單位縮放 (1,1,1)，不因顯示放大倍率改變距離計算
  const rootGroup = new THREE.Group();
  rootGroup.name = 'fairy_entity_group';

  // 視覺縮放樞紐：套用 1×–16× 顯示放大倍率（腳底固定於局部 y = 0）
  const visualScaleGroup = new THREE.Group();
  visualScaleGroup.name = 'fairy_visual_scale_pivot';
  rootGroup.add(visualScaleGroup);

  // 懸浮微傾樞紐
  const posturePivot = new THREE.Group();
  posturePivot.name = 'fairy_posture_pivot';
  visualScaleGroup.add(posturePivot);

  // ==================== 專屬材質組（每隻精靈約 12 個材質，支援動態改色與透視切換） ====================
  const matRobe = new THREE.MeshPhysicalMaterial({
    name: 'mat_fairy_robe_pearl',
    color: new THREE.Color(0xf3f6fc),
    emissive: new THREE.Color(0x161b26),
    roughness: 0.20,
    metalness: 0.08,
    clearcoat: 0.72,
    clearcoatRoughness: 0.14,
    iridescence: 0.35,
    iridescenceIOR: 1.32,
    transparent: false,
    opacity: 1.0,
    depthWrite: true,
    side: THREE.DoubleSide,
  });

  const matPlatinum = new THREE.MeshStandardMaterial({
    name: 'mat_fairy_platinum',
    color: new THREE.Color(0xdce5f2),
    emissive: new THREE.Color(0x222938),
    roughness: 0.20,
    metalness: 0.82,
  });

  const matDarkLens = new THREE.MeshPhysicalMaterial({
    name: 'mat_fairy_dark_lens',
    color: new THREE.Color(0x111928),
    emissive: new THREE.Color(0x050912),
    roughness: 0.08,
    metalness: 0.15,
    clearcoat: 0.9,
    clearcoatRoughness: 0.05,
  });

  const matEyeGlow = new THREE.MeshBasicMaterial({
    name: 'mat_fairy_eye_catchlight',
    vertexColors: true,
  });

  const matBodyTranslucent = new THREE.MeshPhysicalMaterial({
    name: 'mat_fairy_body_translucent',
    color: new THREE.Color(0xc0c8d6),
    emissive: new THREE.Color(0x222a38),
    roughness: 0.16,
    metalness: 0.05,
    clearcoat: 0.55,
    transparent: true,
    opacity: 0.30,
    depthWrite: false,
  });

  const matEarTranslucent = new THREE.MeshPhysicalMaterial({
    name: 'mat_fairy_ear_translucent',
    color: new THREE.Color(0xd8e3f2),
    emissive: new THREE.Color(0x242d3d),
    roughness: 0.22,
    metalness: 0.28,
    clearcoat: 0.5,
    transparent: true,
    opacity: 0.66,
    depthWrite: false,
  });

  const matWingFilm = new THREE.MeshPhysicalMaterial({
    name: 'mat_fairy_solar_wing_film',
    color: new THREE.Color(0xc4d4ec),
    emissive: new THREE.Color(0x26344a),
    roughness: 0.12,
    metalness: 0.10,
    iridescence: 0.45,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const matWingVein = new THREE.LineBasicMaterial({
    name: 'mat_fairy_wing_vein',
    color: new THREE.Color(0x9ec5f8),
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
  });

  const matCoreGlow = new THREE.MeshStandardMaterial({
    name: 'mat_fairy_chest_core',
    color: new THREE.Color(0xb4ecff),
    emissive: new THREE.Color(0x5cd6ff),
    emissiveIntensity: 1.4,
    roughness: 0.18,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });

  const matInternalsV3 = new THREE.MeshStandardMaterial({
    name: 'mat_fairy_internals_v3',
    vertexColors: true,
    roughness: 0.28,
    metalness: 0.25,
  });

  const matBatteryShell = new THREE.MeshPhysicalMaterial({
    name: 'mat_fairy_battery_shell',
    color: new THREE.Color(0x8ae8d4),
    emissive: new THREE.Color(0x143830),
    roughness: 0.18,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  });

  const matBatteryFill = new THREE.MeshStandardMaterial({
    name: 'mat_fairy_battery_fill',
    color: new THREE.Color(0x36ecc2),
    emissive: new THREE.Color(0x20b894),
    emissiveIntensity: 0.85,
    roughness: 0.25,
    transparent: true,
    opacity: 0.88,
  });

  const matWiringLines = new THREE.LineBasicMaterial({
    name: 'mat_fairy_wiring_lines',
    vertexColors: true,
    transparent: true,
    opacity: 0.90,
  });

  const matRobeMotifLines = new THREE.LineBasicMaterial({
    name: 'mat_fairy_robe_motif',
    color: new THREE.Color(0xb8f0ff),
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });

  // ==================== 組裝頭部 (headPivot) ====================
  const headPivot = new THREE.Group();
  headPivot.name = 'fairy_head_pivot';
  headPivot.position.set(0, Y_HEAD_M, 0);
  headPivot.rotation.x = -0.08;
  posturePivot.add(headPivot);

  const headMesh = new THREE.Mesh(geos.headSphereGeo, matBodyTranslucent);
  headMesh.name = 'fairy_head_sphere';
  headMesh.renderOrder = 8;

  const earsMesh = new THREE.Mesh(geos.earsGeo, matEarTranslucent);
  earsMesh.name = 'fairy_ear_pods';
  earsMesh.renderOrder = 9;

  const eyesPlatMesh = new THREE.Mesh(geos.eyesPlatGeo, matPlatinum);
  eyesPlatMesh.name = 'fairy_eyes_platinum';

  const eyesDarkMesh = new THREE.Mesh(geos.eyesDarkGeo, matDarkLens);
  eyesDarkMesh.name = 'fairy_eyes_lenses_and_mics';

  const eyesGlowMesh = new THREE.Mesh(geos.eyesGlowGeo, matEyeGlow);
  eyesGlowMesh.name = 'fairy_eyes_catchlights';

  const eyesApertureLines = new THREE.LineSegments(geos.eyesApertureGeo, matRobeMotifLines);
  eyesApertureLines.name = 'fairy_eyes_aperture_blades';

  headPivot.add(eyesPlatMesh, eyesDarkMesh, eyesGlowMesh, eyesApertureLines, earsMesh, headMesh);

  // ==================== 組裝長袍、內部構造 v3 與太陽能翅膀 (robePivot) ====================
  const robePivot = new THREE.Group();
  robePivot.name = 'fairy_robe_and_torso_pivot';
  robePivot.position.set(0, Y_COLLAR_M, 0);
  posturePivot.add(robePivot);

  // 袍內零件（renderOrder 設於長袍透視層之下，透視開啟時清晰可見；一般模式被不透明長袍自然深度遮蔽）
  const internalsV3Mesh = new THREE.Mesh(geos.internalsV3Geo, matInternalsV3);
  internalsV3Mesh.name = 'fairy_v3_speaker_pcb_usb';
  internalsV3Mesh.renderOrder = 2;

  const coreAndNodesMesh = new THREE.Mesh(geos.coreAndNodesGeo, matCoreGlow);
  coreAndNodesMesh.name = 'fairy_v3_chest_core_and_nodes';
  coreAndNodesMesh.renderOrder = 4;

  const batteryFillMesh = new THREE.Mesh(geos.batteryFillGeo, matBatteryFill);
  batteryFillMesh.name = 'fairy_v3_battery_fill';
  batteryFillMesh.position.set(0, geos.batteryBottomY, 0);
  batteryFillMesh.renderOrder = 3;

  const batteryShellMesh = new THREE.Mesh(geos.batteryShellGeo, matBatteryShell);
  batteryShellMesh.name = 'fairy_v3_battery_shell';
  batteryShellMesh.renderOrder = 5;

  const neckAndTorsoMesh = new THREE.Mesh(geos.neckAndTorsoGeo, matBodyTranslucent);
  neckAndTorsoMesh.name = 'fairy_neck_and_lower_torso';
  neckAndTorsoMesh.renderOrder = 6;

  const wiringLines = new THREE.LineSegments(geos.wiringGeo, matWiringLines);
  wiringLines.name = 'fairy_v3_internal_wiring';
  wiringLines.renderOrder = 4;

  // 長袍外殼、鉑金滾邊與袍面雙圈揚聲器細孔
  const robeMesh = new THREE.Mesh(geos.robeConeGeo, matRobe);
  robeMesh.name = 'fairy_pearl_robe';
  robeMesh.castShadow = true;
  robeMesh.receiveShadow = true;

  const robePlatMesh = new THREE.Mesh(geos.robeAndInternalPlatGeo, matPlatinum);
  robePlatMesh.name = 'fairy_platinum_trims_and_usb_shell';

  const speakerGrilleMesh = new THREE.Mesh(geos.speakerGrilleGeo, matDarkLens);
  speakerGrilleMesh.name = 'fairy_robe_speaker_grille_dots';
  speakerGrilleMesh.renderOrder = 11;

  const robeMotifLines = new THREE.LineSegments(geos.robeMotifLinesGeo, matRobeMotifLines);
  robeMotifLines.name = 'fairy_robe_hem_motif';
  robeMotifLines.renderOrder = 11;

  // 左右薄膜太陽能翅膀樞紐 (x = ±5.4, y_local = 11.0, z = -10.8)
  const leftWingPivot = new THREE.Group();
  leftWingPivot.name = 'fairy_left_wing_pivot';
  leftWingPivot.position.set(-5.4 * U, -11.0 * U, -10.8 * U);
  leftWingPivot.rotation.z = -0.14;

  const leftWingMesh = new THREE.Mesh(geos.leftWing.membraneGeo, matWingFilm);
  leftWingMesh.name = 'fairy_left_solar_wing';
  leftWingMesh.renderOrder = 10;
  const leftWingLines = new THREE.LineSegments(geos.leftWing.veinsGeo, matWingVein);
  leftWingLines.name = 'fairy_left_wing_veins';
  leftWingLines.renderOrder = 11;
  leftWingPivot.add(leftWingMesh, leftWingLines);

  const rightWingPivot = new THREE.Group();
  rightWingPivot.name = 'fairy_right_wing_pivot';
  rightWingPivot.position.set(5.4 * U, -11.0 * U, -10.8 * U);
  rightWingPivot.rotation.z = 0.14;

  const rightWingMesh = new THREE.Mesh(geos.rightWing.membraneGeo, matWingFilm);
  rightWingMesh.name = 'fairy_right_solar_wing';
  rightWingMesh.renderOrder = 10;
  const rightWingLines = new THREE.LineSegments(geos.rightWing.veinsGeo, matWingVein);
  rightWingLines.name = 'fairy_right_wing_veins';
  rightWingLines.renderOrder = 11;
  rightWingPivot.add(rightWingMesh, rightWingLines);

  robePivot.add(
    internalsV3Mesh,
    batteryFillMesh,
    batteryShellMesh,
    coreAndNodesMesh,
    neckAndTorsoMesh,
    wiringLines,
    robePlatMesh,
    robeMesh,
    speakerGrilleMesh,
    robeMotifLines,
    leftWingPivot,
    rightWingPivot
  );

  // 標記效能統計類別
  rootGroup.traverse((o) => {
    if (o.isMesh || o.isLine) {
      o.userData.perfCategory = '其他';
    }
  });

  // ==================== 狀態更新與動畫控制 ====================
  const state = {
    hue: Number(hue) || 215,
    charge: THREE.MathUtils.clamp(Number(charge) ?? 100, 0, 100),
    health: THREE.MathUtils.clamp(Number(health) ?? 1.0, 0, 1.0),
    displayScale: THREE.MathUtils.clamp(Number(displayScale) || 8.0, 1.0, 16.0),
    xray: Boolean(xray),
    flapSpeed: THREE.MathUtils.clamp(Number(flapSpeed) ?? 1.0, 0.0, 4.0),
    poseState: 'outside',
    wingClock: 0.0,
    wingAmp: 0.56,
    animTime: 0.0,
    naturalized: false,
    bodyPitch: 0.0,
    yawRate: 0.0,
  };

  const _bodyCol = new THREE.Color();
  const _veinCol = new THREE.Color();
  const _batCol = new THREE.Color();

  function syncAppearance() {
    const hNorm = (((state.hue % 360) + 360) % 360) / 360;
    const satFactor = THREE.MathUtils.clamp(state.health, 0, 1);
    const chargeRatio = THREE.MathUtils.clamp(state.charge / 100.0, 0, 1);

    // 1. 身體半透明頭／頸與太陽能翅膀顏色（隨 hue 與健康度飽和度係數變化）
    _bodyCol.setHSL(hNorm, FIXED_S * satFactor, FIXED_L + 0.06);
    matBodyTranslucent.color.copy(_bodyCol);
    matBodyTranslucent.emissive.copy(_bodyCol).multiplyScalar(0.22 * (0.35 + 0.65 * chargeRatio));

    matWingFilm.color.setHSL(hNorm, Math.min(0.45, (FIXED_S + 0.14) * satFactor), 0.68);
    matWingFilm.emissive.setHSL(hNorm, Math.min(0.5, (FIXED_S + 0.18) * satFactor), 0.24 * (0.3 + 0.7 * chargeRatio));

    _veinCol.setHSL(hNorm, Math.min(0.65, (FIXED_S + 0.28) * satFactor), 0.72);
    matWingVein.color.copy(_veinCol);

    // 2. 電池填充高度 = 電量 / 100，填充飽和度由健康度係數決定
    if (chargeRatio <= 0.004) {
      batteryFillMesh.visible = false;
    } else {
      batteryFillMesh.visible = true;
      batteryFillMesh.scale.set(1.0, chargeRatio, 1.0);
      _batCol.setHSL(166.0 / 360.0, 0.78 * satFactor, 0.54);
      matBatteryFill.color.copy(_batCol);
      matBatteryFill.emissive.copy(_batCol).multiplyScalar(THREE.MathUtils.lerp(0.32, 0.85, chargeRatio));
    }

    // 3. 胸腔核心亮度隨電量微調
    matCoreGlow.emissiveIntensity = THREE.MathUtils.lerp(0.35, 1.65, chargeRatio);

    // 4. 透視檢查模式（X 鍵）：開啟時長袍不透明度降至 25% 並關閉 depthWrite 露出袍內構造
    if (state.xray) {
      matRobe.transparent = true;
      matRobe.opacity = 0.25;
      matRobe.depthWrite = false;
      robeMesh.renderOrder = 10;
      matRobeMotifLines.opacity = 0.28;
    } else {
      matRobe.transparent = false;
      matRobe.opacity = 1.0;
      matRobe.depthWrite = true;
      robeMesh.renderOrder = 0;
      matRobeMotifLines.opacity = 0.72;
    }
    matRobe.needsUpdate = true;

    // 5. 顯示放大倍率（僅縮放內部視覺樞紐，不改外層 rootGroup 世界座標）
    visualScaleGroup.scale.setScalar(state.displayScale);
  }

  function setParams(partial = {}) {
    if (partial.hue !== undefined) state.hue = Number(partial.hue);
    if (partial.charge !== undefined) state.charge = THREE.MathUtils.clamp(Number(partial.charge), 0, 100);
    if (partial.health !== undefined) state.health = THREE.MathUtils.clamp(Number(partial.health), 0, 1);
    if (partial.displayScale !== undefined) state.displayScale = THREE.MathUtils.clamp(Number(partial.displayScale), 1, 16);
    if (partial.xray !== undefined) state.xray = Boolean(partial.xray);
    if (partial.flapSpeed !== undefined) state.flapSpeed = THREE.MathUtils.clamp(Number(partial.flapSpeed), 0, 4);
    if (partial.poseState !== undefined) state.poseState = String(partial.poseState);
    if (partial.naturalized !== undefined) state.naturalized = Boolean(partial.naturalized);
    if (partial.wingClock !== undefined) state.wingClock = Number(partial.wingClock) || 0;
    if (partial.wingAmp !== undefined) state.wingAmp = Number(partial.wingAmp) ?? 0.56;
    if (partial.bodyPitch !== undefined) state.bodyPitch = Number(partial.bodyPitch) || 0;
    if (partial.yawRate !== undefined) state.yawRate = Number(partial.yawRate) || 0;
    syncAppearance();
  }

  function update(dtSec = 1 / 60) {
    state.animTime += dtSec;

    // 插拔與待機 (plugging_in / resting / unplugging) 時保持直立不搖晃，使長袍中心與內部 USB 插頭精準對齊桌機 USB 孔
    const uprightUsbPose =
      state.poseState === 'plugging_in' ||
      state.poseState === 'resting' ||
      state.poseState === 'unplugging';

    if (state.naturalized) {
      // 由顯示姿態層 (fairyMotion.js) 統一驅動動態拍翅相位／振幅，且世界座標已含 3–6cm 獨立飄動與俯仰／側傾
      const flap = Math.sin(state.wingClock) * state.wingAmp;
      leftWingPivot.rotation.y = -(0.46 + flap);
      rightWingPivot.rotation.y = +(0.46 + flap);

      posturePivot.position.set(0, 0, 0);
      if (uprightUsbPose) {
        robePivot.rotation.x = 0.0;
        headPivot.rotation.y = Math.sin(state.animTime * 0.9) * 0.03;
      } else {
        // 飛行時長袍下擺隨俯仰微幅飄逸，頭部輕微朝轉彎內側預視
        robePivot.rotation.x = 0.03 + THREE.MathUtils.clamp(state.bodyPitch * 0.22, -0.05, 0.06);
        headPivot.rotation.y =
          THREE.MathUtils.clamp(state.yawRate * 0.045, -0.15, 0.15) +
          Math.sin(state.animTime * 1.05) * 0.035;
      }
      return;
    }

    // 對照模式（關閉自然化）或單獨展示模型：維持固定週期翅膀拍動與原始微擺
    state.wingClock += dtSec * (Math.PI * 2 * 3.2) * state.flapSpeed;
    const flap = Math.sin(state.wingClock) * 0.56;

    leftWingPivot.rotation.y = -(0.46 + flap);
    rightWingPivot.rotation.y = +(0.46 + flap);

    if (uprightUsbPose) {
      robePivot.rotation.x = 0.0;
      headPivot.rotation.y = Math.sin(state.animTime * 0.9) * 0.04;
      posturePivot.position.y = 0.0;
    } else {
      const sway = Math.sin(state.animTime * 2.1) * 0.035 + 0.04;
      robePivot.rotation.x = sway;
      headPivot.rotation.y = Math.sin(state.animTime * 1.1) * 0.08;
      posturePivot.position.y = Math.sin(state.animTime * 2.6) * (1.8 * U);
    }
  }

  syncAppearance();
  update(0);

  const api = {
    state,
    setParams,
    update,
    visualScaleGroup,
    inspectComplexity: () => inspectFairyComplexity(rootGroup),
  };
  rootGroup.userData.fairy = api;
  rootGroup.setFairyParams = setParams;
  rootGroup.updateFairy = update;

  return rootGroup;
}
