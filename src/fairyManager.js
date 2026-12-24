import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createFairy, P5_TO_M } from './fairy.js';
import {
  DEFAULT_FLIGHT_STYLE,
  initFairyMotionColliders,
  clearFairyMotionRouteCache,
  createFairyMotionState,
  notifyFairySimStepSnapshot,
  stepFairyDisplayMotion,
} from './fairyMotion.js';

const MAX_CAPACITY = 320; // 支援 0–300 隻測試精靈 + 保留檢視精靈
const MAX_NEAR_POOL = 8;  // 近級最多同時 8 隻完整 v3 模型
const HYSTERESIS_HALF = 0.075; // 進入 0.925x、離開 1.075x -> 進出距離差 15%

const VALID_STATES = new Set([
  'outside',
  'going_home',
  'plugging_in',
  'resting',
  'unplugging',
]);

const FIXED_S = 0.23;
const FIXED_L = 0.53;
const U = P5_TO_M;
const Y_COLLAR_M = 78.0 * U;
const Y_HEAD_M = 103.0 * U;

// ==================== 管理器內部單例狀態 ====================
let _scene = null;
let _managerGroup = null;
let _initialized = false;

// id (任意整數) -> FairyRecord
const _fairies = new Map();

// 近級 8 隻完整模型物件池
const _nearPool = []; // { group, assignedId: number | null }

// 中級 5 個共用 InstancedMesh（總共 5 個 draw calls <= 8）
let _midRobeInst = null;
let _midFixedInst = null;
let _midHeadInst = null;
let _midLeftWingInst = null;
let _midRightWingInst = null;
let _midHeadChargeAttr = null;
let _midLeftPhaseAttr = null;
let _midLeftSpeedAttr = null;
let _midLeftChargeAttr = null;
let _midRightPhaseAttr = null;
let _midRightSpeedAttr = null;
let _midRightChargeAttr = null;
let _midRobeMat = null;
const _midShaderUniforms = {
  uTime: { value: 0.0 },
};

// 遠級單一 THREE.Points（1 個 draw call）
let _farPoints = null;
let _farPosAttr = null;
let _farColAttr = null;
let _farUniforms = null;

// 全域顯示、分級與飛行自然化參數（可由 GUI 調整）
const _config = {
  nearDistance: 5.0,    // 近級距離門檻（公尺，不受 displayScale 影響）
  midDistance: 30.0,    // 中／遠級距離門檻（公尺，不受 displayScale 影響）
  maxNearCount: MAX_NEAR_POOL, // 近級上限（桌機預設 8，行動裝置降為 3）
  displayScale: 8.0,    // 1×–16× 顯示放大倍率（近／中／遠三級同步縮放，維持視覺大小一致）
  xray: false,          // X 鍵透視檢查模式
  disableNaturalization: DEFAULT_FLIGHT_STYLE.disableNaturalization,
  smoothTime: DEFAULT_FLIGHT_STYLE.smoothTime,
  tiltStrength: DEFAULT_FLIGHT_STYLE.tiltStrength,
  swayStrength: DEFAULT_FLIGHT_STYLE.swayStrength,
  wingResponseStrength: DEFAULT_FLIGHT_STYLE.wingResponseStrength,
};

const _tierCounts = {
  near: 0,
  mid: 0,
  far: 0,
  total: 0,
};

let _buffersDirty = true;
let _simTime = 0.0;
let _firstPersonHiddenId = null;
let _forcedNearFairyId = null;

export function setFirstPersonHiddenFairyId(id = null) {
  const next = id === null || id === undefined ? null : Math.trunc(Number(id));
  if (_firstPersonHiddenId !== next) {
    _firstPersonHiddenId = next;
    _buffersDirty = true;
  }
}

/**
 * 強制指定一隻精靈（如目前被玩家操控的精靈）永遠使用 near 級完整模型（不受相機拉遠影響）
 */
export function setForcedNearFairyId(id = null) {
  const next = id === null || id === undefined ? null : Math.trunc(Number(id));
  if (_forcedNearFairyId !== next) {
    _forcedNearFairyId = next;
    _buffersDirty = true;
  }
}

export function getForcedNearFairyId() {
  return _forcedNearFairyId;
}

// ==================== 工具與中／遠級共用幾何建構 ====================
function toNonIndexedPosNorm(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  for (const k of Object.keys(g.attributes)) {
    if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  }
  return g;
}

function withVertexColor(geo, r, g, b) {
  const clean = toNonIndexedPosNorm(geo);
  const cnt = clean.attributes.position.count;
  const c = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
  const arr = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  clean.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return clean;
}

/**
 * 產生中級太陽能翅膀紋理（內含外框、主次脈絡與集電指細線，省去額外 LineSegments draw call）
 */
function createMidSolarWingTexture() {
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // UV 映射範圍：u = |x| / (106*U) ∈ [0,1]，v = (y + 64*U) / (136*U) ∈ [0,1]
  const mapPt = (px, pyDown) => {
    const xUp = Math.abs(px);
    const yUp = -pyDown;
    const u = (xUp / 106.0) * w;
    const v = (1.0 - (yUp + 64.0) / 136.0) * h;
    return [u, v];
  };

  ctx.fillStyle = 'rgba(210, 226, 248, 0.30)';
  ctx.fillRect(0, 0, w, h);

  // 太陽能分區晶格面片微亮底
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
  ctx.fillStyle = 'rgba(240, 248, 255, 0.24)';
  for (const poly of solarPanels) {
    ctx.beginPath();
    const [x0, y0] = mapPt(poly[0][0], poly[0][1]);
    ctx.moveTo(x0, y0);
    for (let i = 1; i < poly.length; i++) {
      const [xi, yi] = mapPt(poly[i][0], poly[i][1]);
      ctx.lineTo(xi, yi);
    }
    ctx.closePath();
    ctx.fill();
  }

  // 集電指細線
  const gridSegments = [
    [18, -16, 20, -7], [26, -21, 28, -9], [34, -23, 36, -10], [42, -24, 43, -12],
    [36, -34, 38, -24], [46, -42, 48, -27], [56, -46, 56, -32], [66, -47, 64, -34],
    [58, -24, 58, -14], [68, -32, 68, -17], [78, -36, 78, -20], [84, -34, 84, -18],
    [54, -11, 54, -4], [64, -15, 64, -4], [74, -18, 74, -5],
    [16, 8, 16, 19], [24, 10, 24, 23], [32, 14, 31, 26],
    [42, 10, 42, 17], [50, 11, 50, 18], [58, 13, 58, 19],
    [42, 19, 40, 30], [50, 20, 48, 33], [58, 22, 55, 36],
    [24, 28, 24, 45], [32, 31, 32, 50], [40, 34, 40, 52], [48, 36, 47, 46],
  ];
  ctx.strokeStyle = 'rgba(245, 252, 255, 0.65)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (const g of gridSegments) {
    const [ax, ay] = mapPt(g[0], g[1]);
    const [bx, by] = mapPt(g[2], g[3]);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
  }
  ctx.stroke();

  // 次脈絡 (secondaryRibs)
  const secondaryRibs = [
    [[48, -26], [46, -12]], [[22, -22], [44, -44]], [[48, -26], [90, -42]],
    [[46, -12], [82, -6]],  [[20, -6],  [42, -3]],  [[38, 16], [30, 28]],
    [[22, 8],  [56, 10]],   [[38, 16], [58, 38]],   [[30, 28], [24, 48]],
    [[14, 20], [12, 38]],
  ];
  ctx.strokeStyle = 'rgba(248, 252, 255, 0.85)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  for (const rib of secondaryRibs) {
    const [ax, ay] = mapPt(rib[0][0], rib[0][1]);
    const [bx, by] = mapPt(rib[1][0], rib[1][1]);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
  }
  ctx.stroke();

  // 主脈絡 (mainBusbars)
  const mainBusbars = [
    [[0, 0], [22, -22], [48, -26], [72, -50], [94, -46]],
    [[0, 1], [20, -6], [46, -12], [88, -24]],
    [[0, 2], [16, 2], [42, -3], [78, 2]],
    [[0, 4], [22, 8], [38, 16], [66, 20]],
    [[0, 6], [14, 20], [30, 28], [42, 54]],
  ];
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.lineWidth = 3.2;
  for (const bus of mainBusbars) {
    ctx.beginPath();
    const [x0, y0] = mapPt(bus[0][0], bus[0][1]);
    ctx.moveTo(x0, y0);
    for (let i = 1; i < bus.length; i++) {
      const [xi, yi] = mapPt(bus[i][0], bus[i][1]);
      ctx.lineTo(xi, yi);
    }
    ctx.stroke();
  }

  // 前翅與後翅 Bézier 外框描邊，與近級 LineSegments 輪廓對齊
  const drawBezierOutline = (m0, curves) => {
    ctx.beginPath();
    const [sx, sy] = mapPt(m0[0], m0[1]);
    ctx.moveTo(sx, sy);
    for (const c of curves) {
      const [cp1x, cp1y] = mapPt(c[0], c[1]);
      const [cp2x, cp2y] = mapPt(c[2], c[3]);
      const [ex, ey] = mapPt(c[4], c[5]);
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, ex, ey);
    }
    ctx.closePath();
    ctx.stroke();
  };
  ctx.strokeStyle = 'rgba(255, 255, 255, 1.0)';
  ctx.lineWidth = 4.2;
  drawBezierOutline([0, 0], [
    [22, -48, 68, -68, 94, -46],
    [104, -34, 96, -8, 78, 2],
    [54, 8, 24, 5, 0, 2],
  ]);
  drawBezierOutline([0, 3], [
    [24, 4, 58, 4, 70, 16],
    [76, 30, 62, 52, 44, 58],
    [26, 62, 10, 44, 0, 8],
  ]);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildMidWingGeometry(side) {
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

  const geo = new THREE.ShapeGeometry([foreShape, hindShape], 10);
  // 重新計算對齊 createMidSolarWingTexture 的正規化 UV
  const pos = geo.attributes.position;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const px = Math.abs(pos.getX(i)) / U;
    const pyUp = pos.getY(i) / U;
    uvs[i * 2] = THREE.MathUtils.clamp(px / 106.0, 0, 1);
    uvs[i * 2 + 1] = THREE.MathUtils.clamp((pyUp + 64.0) / 136.0, 0, 1);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  // 預先套用翅膀上揚傾角 (dihedral)，使頂點著色器只需做單一 Y 軸拍動旋轉
  geo.rotateZ(side * 0.14);
  return geo;
}

function createMidWingMaterial(side, wingTex) {
  // 翅根樞紐在精靈根座標的位置（已含輕微 0.04 長袍微傾）
  const sway = 0.04;
  const localY = -11.0 * U;
  const localZ = -10.8 * U;
  const hingeY = Y_COLLAR_M + localY * Math.cos(sway) - localZ * Math.sin(sway);
  const hingeZ = localY * Math.sin(sway) + localZ * Math.cos(sway);
  const hingeOffset = new THREE.Vector3(side * 5.4 * U, hingeY, hingeZ);

  const mat = new THREE.MeshStandardMaterial({
    name: `mat_mid_fairy_wing_${side < 0 ? 'L' : 'R'}`,
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 0.45,
    map: wingTex,
    roughness: 0.16,
    metalness: 0.08,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = _midShaderUniforms.uTime;
    shader.uniforms.uSide = { value: side };
    shader.uniforms.uHingeOffset = { value: hingeOffset };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aWingPhase;
        attribute float aWingSpeed;
        attribute float aChargeRatio;
        uniform float uTime;
        uniform float uSide;
        uniform vec3 uHingeOffset;
        varying float vChargeRatio;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        // aWingPhase 傳入即時累積相位 wingClock，aWingSpeed 傳入即時動態拍翅振幅 wingAmp（預設 0.56）
        float flapAngN = uSide * (0.46 + sin(aWingPhase) * aWingSpeed);
        float cFN = cos(flapAngN);
        float sFN = sin(flapAngN);
        objectNormal = vec3(
          objectNormal.x * cFN + objectNormal.z * sFN,
          objectNormal.y,
          -objectNormal.x * sFN + objectNormal.z * cFN
        );`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vChargeRatio = aChargeRatio;
        float flapAng = uSide * (0.46 + sin(aWingPhase) * aWingSpeed);
        float cF = cos(flapAng);
        float sF = sin(flapAng);
        vec3 flappedPos = vec3(
          transformed.x * cF + transformed.z * sF,
          transformed.y,
          -transformed.x * sF + transformed.z * cF
        );
        transformed = flappedPos + uHingeOffset;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vChargeRatio;`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        #ifdef USE_INSTANCING_COLOR
          totalEmissiveRadiance *= vColor * (0.15 + 1.35 * vChargeRatio);
        #endif`
      );
  };
  mat.customProgramCacheKey = () => `mid_fairy_wing_gpu_flap_${side < 0 ? 'L' : 'R'}_v2`;
  return mat;
}

function buildMidTierInstancedMeshes(parentGroup) {
  const swayMat = new THREE.Matrix4()
    .makeTranslation(0, Y_COLLAR_M, 0)
    .multiply(new THREE.Matrix4().makeRotationX(0.04));
  const headMat4 = new THREE.Matrix4()
    .makeTranslation(0, Y_HEAD_M, 0)
    .multiply(new THREE.Matrix4().makeRotationX(-0.08));

  // 1. 長袍 InstancedMesh (1 draw call)
  const robeGeo = new THREE.CylinderGeometry(7.8 * U, 29.0 * U, 76.0 * U, 18, 1, false);
  robeGeo.translate(0, -38.0 * U, 0);
  robeGeo.applyMatrix4(swayMat);

  _midRobeMat = new THREE.MeshPhysicalMaterial({
    name: 'mat_mid_fairy_robe',
    color: 0xffffff,
    emissive: 0x161c28,
    roughness: 0.20,
    metalness: 0.08,
    clearcoat: 0.65,
    clearcoatRoughness: 0.14,
    side: THREE.DoubleSide,
  });
  _midRobeInst = new THREE.InstancedMesh(robeGeo, _midRobeMat, MAX_CAPACITY);
  _midRobeInst.name = 'mid_fairies_robe_instanced';
  _midRobeInst.count = 0;
  _midRobeInst.castShadow = true;
  _midRobeInst.receiveShadow = true;
  _midRobeInst.frustumCulled = false;
  _midRobeInst.userData.perfCategory = '其他';

  // 2. 眼睛、耳罩、袍面揚聲器細孔與固定色件合併 InstancedMesh (1 draw call)
  const fixedParts = [];
  const addTrimTorus = (R, r, yP5) => {
    const t = new THREE.TorusGeometry(R * U, r * U, 6, 18);
    t.rotateX(Math.PI * 0.5);
    t.translate(0, -yP5 * U, 0);
    t.applyMatrix4(swayMat);
    fixedParts.push(withVertexColor(t, 0.86, 0.90, 0.96));
  };
  addTrimTorus(7.8, 1.55, 0.0);
  addTrimTorus(28.85, 1.65, 76.0);

  // 袍面雙圈揚聲器細孔 (18 個小深色圓點，維持正面視覺一致性)
  const rTop = 7.8, rBottom = 29.0, robeH = 76.0;
  const dr = rBottom - rTop;
  const slant = Math.hypot(dr, robeH);
  const nr = robeH / slant;
  const nyThree = dr / slant;
  const zAxis = new THREE.Vector3(0, 0, 1);
  const nVec = new THREE.Vector3();
  const qDot = new THREE.Quaternion();
  for (const ring of [{ ringR: 2.0, count: 8, ph: 0 }, { ringR: 4.0, count: 10, ph: Math.PI / 10 }]) {
    for (let k = 0; k < ring.count; k++) {
      const th = ((Math.PI * 2) / ring.count) * k + ring.ph;
      const ox = Math.cos(th) * ring.ringR;
      const os = Math.sin(th) * ring.ringR;
      const hyP5 = 22.0 + os * nr;
      const rAtY = THREE.MathUtils.lerp(rTop, rBottom, hyP5 / robeH);
      const hzSurf = Math.sqrt(Math.max(0.01, rAtY * rAtY - ox * ox));
      const unx = (ox / rAtY) * nr;
      const unz = (hzSurf / rAtY) * nr;
      nVec.set(unx, nyThree, unz).normalize();
      const disc = new THREE.CircleGeometry(0.25 * U, 6);
      qDot.setFromUnitVectors(zAxis, nVec);
      disc.applyQuaternion(qDot);
      disc.translate((ox + unx * 0.16) * U, (-hyP5 + nyThree * 0.16) * U, (hzSurf + unz * 0.16) * U);
      disc.applyMatrix4(swayMat);
      fixedParts.push(withVertexColor(disc, 0.07, 0.10, 0.16));
    }
  }

  for (const side of [-1, 1]) {
    // 雙側貼頭耳罩與收音孔
    const ear = new THREE.SphereGeometry(1.0, 10, 8);
    ear.scale(1.8 * U, 5.5 * U, 4.5 * U);
    ear.translate(side * 22.5 * U, -1.0 * U, 0);
    ear.applyMatrix4(headMat4);
    fixedParts.push(withVertexColor(ear, 0.84, 0.89, 0.95));

    const mic = new THREE.CylinderGeometry(0.9 * U, 0.9 * U, 0.22 * U, 8);
    mic.rotateZ(Math.PI * 0.5);
    mic.translate(side * 24.26 * U, -1.0 * U, 0);
    mic.applyMatrix4(headMat4);
    fixedParts.push(withVertexColor(mic, 0.08, 0.11, 0.16));

    // 雙眼鏡頭組（鉑金鏡筒 + 前框環 + 深色凸透鏡 + 冰藍虹膜 + 反光白點）
    const eyeM = headMat4
      .clone()
      .multiply(new THREE.Matrix4().makeTranslation(side * 8.2 * U, 1.8 * U, 21.3 * U))
      .multiply(new THREE.Matrix4().makeRotationY(side * 0.22));

    const barrel = new THREE.CylinderGeometry(4.3 * U, 4.3 * U, 2.8 * U, 12);
    barrel.rotateX(Math.PI * 0.5);
    barrel.applyMatrix4(eyeM);
    fixedParts.push(withVertexColor(barrel, 0.86, 0.90, 0.96));

    const bezel = new THREE.TorusGeometry(4.05 * U, 0.68 * U, 6, 14);
    bezel.translate(0, 0, 1.35 * U);
    bezel.applyMatrix4(eyeM);
    fixedParts.push(withVertexColor(bezel, 0.88, 0.92, 0.98));

    const lens = new THREE.SphereGeometry(1.0, 10, 8);
    lens.scale(3.1 * U, 3.1 * U, 1.1 * U);
    lens.translate(0, 0, 1.35 * U);
    lens.applyMatrix4(eyeM);
    fixedParts.push(withVertexColor(lens, 0.06, 0.10, 0.18));

    const iris = new THREE.SphereGeometry(0.9 * U, 8, 6);
    iris.translate(0, 0, 2.05 * U);
    iris.applyMatrix4(eyeM);
    fixedParts.push(withVertexColor(iris, 0.72, 0.92, 1.0));

    const catchLight = new THREE.SphereGeometry(0.72 * U, 8, 6);
    catchLight.translate(-0.85 * U, 0.82 * U, 2.35 * U);
    catchLight.applyMatrix4(eyeM);
    fixedParts.push(withVertexColor(catchLight, 1.0, 1.0, 1.0));
  }

  const fixedMergedGeo = mergeGeometries(fixedParts, false);
  const fixedMat = new THREE.MeshStandardMaterial({
    name: 'mat_mid_fairy_fixed_parts',
    vertexColors: true,
    roughness: 0.22,
    metalness: 0.48,
  });
  _midFixedInst = new THREE.InstancedMesh(fixedMergedGeo, fixedMat, MAX_CAPACITY);
  _midFixedInst.name = 'mid_fairies_eyes_ears_trims_instanced';
  _midFixedInst.count = 0;
  _midFixedInst.frustumCulled = false;
  _midFixedInst.userData.perfCategory = '其他';

  // 3. 半透明頭＋頸＋下軀幹柱 InstancedMesh (1 draw call，instanceColor 表現 hue+健康度飽和度，aChargeRatio 表現電量發光亮度)
  const headSphere = new THREE.SphereGeometry(23.0 * U, 16, 12);
  headSphere.applyMatrix4(headMat4);
  const neckCyl = new THREE.CylinderGeometry(5.6 * U, 5.6 * U, 12.0 * U, 10);
  neckCyl.translate(0, 3.0 * U, 0);
  neckCyl.applyMatrix4(swayMat);
  const headNeckGeo = mergeGeometries(
    [toNonIndexedPosNorm(headSphere), toNonIndexedPosNorm(neckCyl)],
    false
  );
  _midHeadChargeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAPACITY), 1);
  _midHeadChargeAttr.setUsage(THREE.DynamicDrawUsage);
  headNeckGeo.setAttribute('aChargeRatio', _midHeadChargeAttr);

  const headMat = new THREE.MeshPhysicalMaterial({
    name: 'mat_mid_fairy_head',
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 0.28,
    roughness: 0.16,
    metalness: 0.05,
    clearcoat: 0.55,
    transparent: true,
    opacity: 0.30,
    depthWrite: false,
  });
  headMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aChargeRatio;
        varying float vChargeRatio;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vChargeRatio = aChargeRatio;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vChargeRatio;`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        #ifdef USE_INSTANCING_COLOR
          totalEmissiveRadiance *= vColor * (0.08 + 1.35 * vChargeRatio);
        #endif`
      );
  };
  headMat.customProgramCacheKey = () => 'mid_fairy_head_charge_emissive_v2';

  _midHeadInst = new THREE.InstancedMesh(headNeckGeo, headMat, MAX_CAPACITY);
  _midHeadInst.name = 'mid_fairies_head_instanced';
  _midHeadInst.count = 0;
  _midHeadInst.renderOrder = 8;
  _midHeadInst.frustumCulled = false;
  _midHeadInst.userData.perfCategory = '其他';

  // 4 & 5. 左右太陽能翅膀 InstancedMesh (各 1 draw call，頂點著色器拍動)
  const wingTex = createMidSolarWingTexture();

  const leftWingGeo = buildMidWingGeometry(-1);
  _midLeftPhaseAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAPACITY), 1);
  _midLeftSpeedAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAPACITY), 1);
  _midLeftChargeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAPACITY), 1);
  _midLeftPhaseAttr.setUsage(THREE.DynamicDrawUsage);
  _midLeftSpeedAttr.setUsage(THREE.DynamicDrawUsage);
  _midLeftChargeAttr.setUsage(THREE.DynamicDrawUsage);
  leftWingGeo.setAttribute('aWingPhase', _midLeftPhaseAttr);
  leftWingGeo.setAttribute('aWingSpeed', _midLeftSpeedAttr);
  leftWingGeo.setAttribute('aChargeRatio', _midLeftChargeAttr);

  _midLeftWingInst = new THREE.InstancedMesh(
    leftWingGeo,
    createMidWingMaterial(-1, wingTex),
    MAX_CAPACITY
  );
  _midLeftWingInst.name = 'mid_fairies_left_wing_instanced';
  _midLeftWingInst.count = 0;
  _midLeftWingInst.renderOrder = 9;
  _midLeftWingInst.frustumCulled = false;
  _midLeftWingInst.userData.perfCategory = '其他';

  const rightWingGeo = buildMidWingGeometry(1);
  _midRightPhaseAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAPACITY), 1);
  _midRightSpeedAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAPACITY), 1);
  _midRightChargeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAPACITY), 1);
  _midRightPhaseAttr.setUsage(THREE.DynamicDrawUsage);
  _midRightSpeedAttr.setUsage(THREE.DynamicDrawUsage);
  _midRightChargeAttr.setUsage(THREE.DynamicDrawUsage);
  rightWingGeo.setAttribute('aWingPhase', _midRightPhaseAttr);
  rightWingGeo.setAttribute('aWingSpeed', _midRightSpeedAttr);
  rightWingGeo.setAttribute('aChargeRatio', _midRightChargeAttr);

  _midRightWingInst = new THREE.InstancedMesh(
    rightWingGeo,
    createMidWingMaterial(1, wingTex),
    MAX_CAPACITY
  );
  _midRightWingInst.name = 'mid_fairies_right_wing_instanced';
  _midRightWingInst.count = 0;
  _midRightWingInst.renderOrder = 9;
  _midRightWingInst.frustumCulled = false;
  _midRightWingInst.userData.perfCategory = '其他';

  // 預先配置 instanceColor 緩衝區
  const white = new THREE.Color(1, 1, 1);
  for (let i = 0; i < MAX_CAPACITY; i++) {
    _midRobeInst.setColorAt(i, white);
    _midHeadInst.setColorAt(i, white);
    _midLeftWingInst.setColorAt(i, white);
    _midRightWingInst.setColorAt(i, white);
  }

  parentGroup.add(_midRobeInst, _midFixedInst, _midHeadInst, _midLeftWingInst, _midRightWingInst);
}

function buildFarTierPoints(parentGroup) {
  const farGeo = new THREE.BufferGeometry();
  const posArr = new Float32Array(MAX_CAPACITY * 3);
  const colArr = new Float32Array(MAX_CAPACITY * 3);
  _farPosAttr = new THREE.BufferAttribute(posArr, 3);
  _farColAttr = new THREE.BufferAttribute(colArr, 3);
  _farPosAttr.setUsage(THREE.DynamicDrawUsage);
  _farColAttr.setUsage(THREE.DynamicDrawUsage);
  farGeo.setAttribute('position', _farPosAttr);
  farGeo.setAttribute('color', _farColAttr);
  farGeo.setDrawRange(0, 0);

  _farUniforms = {
    uDisplayScale: { value: _config.displayScale },
    uProjScale: { value: 600.0 },
  };

  const farMat = new THREE.ShaderMaterial({
    name: 'mat_far_fairies_points',
    uniforms: _farUniforms,
    vertexShader: /* glsl */ `
      attribute vec3 color;
      uniform float uDisplayScale;
      uniform float uProjScale;
      varying vec3 vCol;
      void main() {
        vCol = color;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        // 基準世界直徑約 0.145m (對應 10cm 精靈含翅膀視覺輪廓)，乘上 uDisplayScale 與中近級保持一致大小
        float worldSize = 0.145 * uDisplayScale;
        gl_PointSize = clamp((worldSize * uProjScale) / max(0.5, -mvPosition.z), 3.0, 72.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vCol;
      void main() {
        vec2 uv = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(uv, uv);
        if (r2 > 1.0) discard;
        float halo = exp(-r2 * 3.2);
        float core = smoothstep(0.32, 0.0, sqrt(r2));
        vec3 rgb = vCol * (0.85 * halo + 0.75 * core) + vec3(core * 0.35);
        float alpha = clamp(halo * 0.92 + core * 0.4, 0.0, 1.0);
        gl_FragColor = vec4(rgb, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
  });

  _farPoints = new THREE.Points(farGeo, farMat);
  _farPoints.name = 'far_fairies_glow_points';
  _farPoints.frustumCulled = false;
  _farPoints.renderOrder = 10;
  parentGroup.add(_farPoints);
}

function syncMidRobeXrayMaterial() {
  if (!_midRobeMat) return;
  if (_config.xray) {
    _midRobeMat.transparent = true;
    _midRobeMat.opacity = 0.25;
    _midRobeMat.depthWrite = false;
    _midRobeInst.renderOrder = 10;
  } else {
    _midRobeMat.transparent = false;
    _midRobeMat.opacity = 1.0;
    _midRobeMat.depthWrite = true;
    _midRobeInst.renderOrder = 0;
  }
  _midRobeMat.needsUpdate = true;
}

// ==================== 匯出之初始化與輔助設定函式 ====================
export function initFairyManager(scene, initialOptions = {}) {
  if (_initialized && _scene === scene) {
    setFairyManagerVisualConfig(initialOptions);
    return;
  }

  _scene = scene;
  _fairies.clear();
  _nearPool.length = 0;

  _managerGroup = new THREE.Group();
  _managerGroup.name = 'fairy_manager_root';
  scene.add(_managerGroup);

  // 建立 8 隻近級完整 v3 模型物件池
  for (let i = 0; i < MAX_NEAR_POOL; i++) {
    const fg = createFairy({
      hue: 215,
      charge: 100,
      health: 1.0,
      displayScale: _config.displayScale,
      xray: _config.xray,
    });
    fg.name = `near_pool_fairy_${i + 1}`;
    fg.visible = false;
    _managerGroup.add(fg);
    _nearPool.push({ group: fg, assignedId: null });
  }

  buildMidTierInstancedMeshes(_managerGroup);
  buildFarTierPoints(_managerGroup);

  _initialized = true;
  setFairyManagerVisualConfig(initialOptions);
}

export function setFairyManagerVisualConfig(patch = {}) {
  if (patch.nearDistance !== undefined) {
    _config.nearDistance = Math.max(0.5, Number(patch.nearDistance) || 5.0);
  }
  if (patch.midDistance !== undefined) {
    _config.midDistance = Math.max(_config.nearDistance + 2.0, Number(patch.midDistance) || 30.0);
  }
  if (patch.maxNearCount !== undefined) {
    _config.maxNearCount = THREE.MathUtils.clamp(
      Math.round(Number(patch.maxNearCount) || MAX_NEAR_POOL),
      1,
      MAX_NEAR_POOL
    );
    _buffersDirty = true;
  }
  if (patch.displayScale !== undefined) {
    _config.displayScale = THREE.MathUtils.clamp(Number(patch.displayScale) || 8.0, 1.0, 16.0);
    if (_farUniforms) _farUniforms.uDisplayScale.value = _config.displayScale;
    _buffersDirty = true;
  }
  if (patch.xray !== undefined) {
    _config.xray = Boolean(patch.xray);
    syncMidRobeXrayMaterial();
  }
  if (patch.disableNaturalization !== undefined) {
    _config.disableNaturalization = Boolean(patch.disableNaturalization);
    _buffersDirty = true;
  }
  if (patch.smoothTime !== undefined) {
    _config.smoothTime = THREE.MathUtils.clamp(Number(patch.smoothTime) || 0.20, 0.06, 0.50);
  }
  if (patch.tiltStrength !== undefined) {
    _config.tiltStrength = THREE.MathUtils.clamp(Number(patch.tiltStrength) ?? 1.0, 0.0, 2.5);
  }
  if (patch.swayStrength !== undefined) {
    _config.swayStrength = THREE.MathUtils.clamp(Number(patch.swayStrength) ?? 1.0, 0.0, 2.5);
  }
  if (patch.wingResponseStrength !== undefined) {
    _config.wingResponseStrength = THREE.MathUtils.clamp(Number(patch.wingResponseStrength) ?? 1.0, 0.0, 2.5);
  }

  // 同步更新目前綁定於近級池的完整模型
  for (const slot of _nearPool) {
    if (slot.assignedId !== null) {
      slot.group.setFairyParams({
        displayScale: _config.displayScale,
        xray: _config.xray,
        naturalized: !_config.disableNaturalization,
      });
    }
  }
}

export { initFairyMotionColliders, clearFairyMotionRouteCache };

export function recordSimStepForFairy(id, simMeta) {
  const rec = _fairies.get(Math.trunc(Number(id)));
  if (!rec || !rec.motion) return false;
  notifyFairySimStepSnapshot(rec.motion, simMeta, rec.personality);
  return true;
}

export function getFairyManagerStats() {
  return { ..._tierCounts };
}

export function getFairyManagerConfig() {
  return { ..._config };
}

export function getAllFairyIds() {
  return Array.from(_fairies.keys());
}

// ==================== 規則系統專用標準操作介面 ====================
function parseVec3(input, target = new THREE.Vector3()) {
  if (Array.isArray(input)) {
    target.set(Number(input[0]) || 0, Number(input[1]) || 0, Number(input[2]) || 0);
  } else if (input && typeof input === 'object') {
    target.set(Number(input.x) || 0, Number(input.y) || 0, Number(input.z) || 0);
  }
  return target;
}

function syncRecordColorCache(rec) {
  const sig = `${Math.round(rec.hue * 10)}_${Math.round(rec.charge * 4)}_${Math.round(rec.health * 400)}`;
  if (rec._colorSig === sig) return;
  rec._colorSig = sig;

  const hNorm = rec.hue / 360.0;
  const sat = THREE.MathUtils.clamp(rec.health, 0, 1);
  const chargeRatio = THREE.MathUtils.clamp(rec.charge / 100.0, 0, 1);

  const robeShade = THREE.MathUtils.lerp(0.66, 1.0, chargeRatio);
  rec._cRobe.setRGB(0.96 * robeShade, 0.98 * robeShade, 1.0 * robeShade);
  rec._cHead.setHSL(hNorm, Math.min(0.55, (FIXED_S + 0.12) * sat), THREE.MathUtils.lerp(0.32, 0.62, chargeRatio));
  rec._cWing.setHSL(hNorm, Math.min(0.65, (FIXED_S + 0.22) * sat), THREE.MathUtils.lerp(0.36, 0.72, chargeRatio));
  rec._cFar.setHSL(
    hNorm,
    Math.min(0.75, (FIXED_S + 0.35) * sat),
    THREE.MathUtils.lerp(0.22, 0.76, chargeRatio)
  );
  rec._chargeRatio = chargeRatio;
}

export function spawnFairy(
  id,
  {
    hue = 215,
    charge = 100,
    health = 1.0,
    position = [0, 0, 0],
    yaw = 0,
    wingSpeed = 1.0,
    state = 'outside',
    personality = null,
  } = {}
) {
  const numId = Math.trunc(Number(id));
  if (!Number.isFinite(numId)) return false;
  if (!_fairies.has(numId) && _fairies.size >= MAX_CAPACITY) {
    return false;
  }

  if (_fairies.has(numId)) {
    return updateFairy(numId, { hue, charge, health, position, yaw, wingSpeed, state, personality });
  }

  // 以 id 雜湊決定固定翅膀初始相位，使群體拍動自然錯開且切換分級時相位連續
  const phaseSeed = (((numId * 2654435761) >>> 0) % 6283) / 1000.0;
  const normState = VALID_STATES.has(String(state)) ? String(state) : 'outside';
  const posVec = parseVec3(position);
  const yawNum = Number(yaw) || 0;

  const rec = {
    id: numId,
    hue: ((Number(hue) % 360) + 360) % 360,
    charge: THREE.MathUtils.clamp(Number(charge) ?? 100, 0, 100),
    health: THREE.MathUtils.clamp(Number(health) ?? 1.0, 0, 1.0),
    position: posVec,
    yaw: yawNum,
    wingSpeed: THREE.MathUtils.clamp(Number(wingSpeed) ?? 1.0, 0.0, 4.0),
    wingPhase: phaseSeed,
    state: normState,
    personality: personality ? { ...personality } : null,
    motion: createFairyMotionState(numId, posVec, yawNum, phaseSeed),
    tier: null, // 'near' | 'mid' | 'far'
    nearSlotIdx: -1,
    distToCam: Infinity,
    _colorSig: '',
    _cRobe: new THREE.Color(),
    _cHead: new THREE.Color(),
    _cWing: new THREE.Color(),
    _cFar: new THREE.Color(),
    _chargeRatio: 1.0,
    _lastNearHue: NaN,
    _lastNearCharge: NaN,
    _lastNearHealth: NaN,
    _lastNearState: '',
  };
  syncRecordColorCache(rec);

  _fairies.set(numId, rec);
  _tierCounts.total = _fairies.size;
  _buffersDirty = true;
  return true;
}

export function updateFairy(
  id,
  { hue, charge, health, position, yaw, wingSpeed, state, personality } = {}
) {
  const rec = _fairies.get(Math.trunc(Number(id)));
  if (!rec) return false;

  if (hue !== undefined) rec.hue = ((Number(hue) % 360) + 360) % 360;
  if (charge !== undefined) rec.charge = THREE.MathUtils.clamp(Number(charge), 0, 100);
  if (health !== undefined) rec.health = THREE.MathUtils.clamp(Number(health), 0, 1.0);
  if (position !== undefined) parseVec3(position, rec.position);
  if (yaw !== undefined) rec.yaw = Number(yaw) || 0;
  if (wingSpeed !== undefined) rec.wingSpeed = THREE.MathUtils.clamp(Number(wingSpeed), 0, 4.0);
  if (state !== undefined && VALID_STATES.has(String(state))) {
    rec.state = String(state);
  }
  if (personality !== undefined && personality !== null) {
    rec.personality = personality;
  }
  syncRecordColorCache(rec);

  _buffersDirty = true;
  return true;
}

export function removeFairy(id) {
  const numId = Math.trunc(Number(id));
  const rec = _fairies.get(numId);
  if (!rec) return false;

  if (rec.nearSlotIdx >= 0) {
    const slot = _nearPool[rec.nearSlotIdx];
    if (slot && slot.assignedId === numId) {
      slot.assignedId = null;
      slot.group.visible = false;
    }
    rec.nearSlotIdx = -1;
  }

  _fairies.delete(numId);
  _tierCounts.total = _fairies.size;
  _buffersDirty = true;
  return true;
}

export function getFairyCount() {
  return _fairies.size;
}

export function getFairyPosition(id) {
  const rec = _fairies.get(Math.trunc(Number(id)));
  return rec ? rec.position.clone() : null;
}

export function getFairyDisplayPosition(id) {
  const rec = _fairies.get(Math.trunc(Number(id)));
  if (!rec) return null;
  return rec.motion ? rec.motion.displayPos.clone() : rec.position.clone();
}

export function getFairyMotionTelemetry(id) {
  const rec = _fairies.get(Math.trunc(Number(id)));
  if (!rec || !rec.motion) return null;
  const m = rec.motion;
  return {
    simPos: { x: rec.position.x, y: rec.position.y, z: rec.position.z },
    displayPos: { x: m.displayPos.x, y: m.displayPos.y, z: m.displayPos.z },
    springPos: { x: m.springPos.x, y: m.springPos.y, z: m.displayPos.z },
    simYaw: rec.yaw,
    displayYaw: m.displayYaw,
    pitchDeg: THREE.MathUtils.radToDeg(m.displayPitch),
    rollDeg: THREE.MathUtils.radToDeg(m.displayRoll),
    dynamicWingSpeed: m.dynamicWingSpeed,
    wingAmp: m.wingAmp,
  };
}

const _pickCenter = new THREE.Vector3();
const _eyeLocalTmp = new THREE.Vector3();
const _fwdLocalTmp = new THREE.Vector3();
const _upLocalTmp = new THREE.Vector3();

/**
 * 射線點選精靈（近、中、遠三級皆可選取，遠級採用螢幕角度容差最近點判定，耗時 < 0.05 ms）
 */
export function pickFairyByRay(ray, camera, viewportHeightPx = 900) {
  if (!ray || !camera || _fairies.size === 0) return null;
  const s = _config.displayScale;
  const fovRad = THREE.MathUtils.degToRad(camera.fov || 50);
  const metersPerPixelPerDist = (2.0 * Math.tan(fovRad * 0.5)) / Math.max(360, viewportHeightPx);

  let bestId = null;
  let bestScore = Infinity;
  let bestCamDist = Infinity;
  let bestTier = null;
  let bestPos = null;

  for (const rec of _fairies.values()) {
    const basePos = rec.motion ? rec.motion.displayPos : rec.position;
    _pickCenter.set(basePos.x, basePos.y + 0.052 * s, basePos.z);

    // 確認位於相機前方
    const vx = _pickCenter.x - ray.origin.x;
    const vy = _pickCenter.y - ray.origin.y;
    const vz = _pickCenter.z - ray.origin.z;
    const along = vx * ray.direction.x + vy * ray.direction.y + vz * ray.direction.z;
    if (along < 0.03) continue;

    const camDist = Math.sqrt(vx * vx + vy * vy + vz * vz);
    // 近／中級使用模型實體半徑與最小 14px 容差；遠級發光點使用寬裕的 18px 最近點容差
    const pxTol = rec.tier === 'far' ? 18.0 : 14.0;
    const screenTolM = camDist * metersPerPixelPerDist * pxTol;
    const bodyTolM = rec.tier === 'far' ? 0.14 * s : 0.072 * s;
    const hitRadius = Math.max(0.16, bodyTolM, screenTolM);

    const perpDistSq = ray.distanceSqToPoint(_pickCenter);
    if (perpDistSq <= hitRadius * hitRadius) {
      const normDist = Math.sqrt(perpDistSq) / hitRadius;
      // 優先挑選更貼近準星且較靠近相機的精靈
      const score = camDist + normDist * 1.25;
      if (score < bestScore) {
        bestScore = score;
        bestId = rec.id;
        bestCamDist = camDist;
        bestTier = rec.tier || 'mid';
        bestPos = _pickCenter.clone();
      }
    }
  }

  if (bestId === null) return null;
  return {
    fairyId: bestId,
    distance: bestCamDist,
    tier: bestTier,
    position: bestPos,
  };
}

/**
 * 取得指定精靈之即時顯示姿態與「第一人稱（眼睛位置）」世界座標與視線方向
 */
export function getFairyCameraRigPose(id) {
  const rec = _fairies.get(Math.trunc(Number(id)));
  if (!rec) return null;
  const s = _config.displayScale;
  const pos = rec.motion ? rec.motion.displayPos : rec.position;
  const quat = rec.motion
    ? rec.motion.displayQuat
    : new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rec.yaw, 0, 'YXZ'));

  // 眼睛位於頭部中心 (Y_HEAD_M = 103*U) 略上方 +1.8*U、鏡頭前緣 +25.5*U（略前於鏡片表面避免自身遮擋）
  _eyeLocalTmp.set(0, (103.0 + 1.8) * U * s, 25.5 * U * s).applyQuaternion(quat).add(pos);
  // 精靈正面朝向局部 +Z
  _fwdLocalTmp.set(0, -0.04, 1.0).normalize().applyQuaternion(quat);
  _upLocalTmp.set(0, 1, 0).applyQuaternion(quat);

  return {
    id: rec.id,
    displayScale: s,
    displayPos: pos.clone(),
    chestPos: new THREE.Vector3(pos.x, pos.y + 0.056 * s, pos.z),
    displayQuat: quat.clone(),
    displayYaw: rec.motion ? rec.motion.displayYaw : rec.yaw,
    displayPitch: rec.motion ? rec.motion.displayPitch : 0,
    eyePos: _eyeLocalTmp.clone(),
    eyeForward: _fwdLocalTmp.clone(),
    eyeLookAt: _eyeLocalTmp.clone().addScaledVector(_fwdLocalTmp, 12.0),
    eyeUp: _upLocalTmp.clone(),
  };
}

// ==================== 每幀分級切換、飛行自然化姿態與 GPU 緩衝同步 ====================
const _nearCandidates = [];
const _midList = [];
const _farList = [];
const _mat4 = new THREE.Matrix4();
const _scaleVec = new THREE.Vector3();
const _upOffsetVec = new THREE.Vector3();
const _speakerLocalVec = new THREE.Vector3();
const _nearAudioPool = Array.from({ length: MAX_NEAR_POOL }, () => ({
  id: 0,
  speakerPos: { x: 0, y: 0, z: 0 },
  speedMps: 0,
  dynamicWingSpeed: 1.0,
  wingClock: 0,
  state: 'outside',
  distToCam: 0,
}));
const _nearAudioResult = [];

/**
 * 回傳目前相機附近的近級精靈清單（最多 8 隻，含第一人稱自身精靈），附帶胸腔揚聲器 3D 座標與拍翅動態，供聲音引擎使用（零每幀記憶體配置）
 */
export function getNearTierAudioEntries(focusFairyId = null) {
  _nearAudioResult.length = 0;
  const s = _config.displayScale;
  let outIdx = 0;
  const addedIds = new Set();

  const pushRec = (rec) => {
    if (!rec || !rec.motion || outIdx >= MAX_NEAR_POOL || addedIds.has(rec.id)) return;
    addedIds.add(rec.id);
    const m = rec.motion;
    // 胸腔揚聲器位於領口 (78*U) 下方 22*U = 56*U、袍面正前方 +13.9*U
    _speakerLocalVec.set(0, 56.0 * U * s, 13.9 * U * s).applyQuaternion(m.displayQuat).add(m.displayPos);
    const entry = _nearAudioPool[outIdx++];
    entry.id = rec.id;
    entry.speakerPos.x = _speakerLocalVec.x;
    entry.speakerPos.y = _speakerLocalVec.y;
    entry.speakerPos.z = _speakerLocalVec.z;
    entry.speedMps = m.springVel.length();
    entry.dynamicWingSpeed = m.dynamicWingSpeed;
    entry.wingClock = m.wingClock;
    entry.state = rec.state;
    entry.distToCam = rec.distToCam;
    _nearAudioResult.push(entry);
  };

  if (focusFairyId !== null && focusFairyId !== undefined) {
    const focusRec = _fairies.get(focusFairyId);
    if (focusRec) {
      focusRec.distToCam = 0;
      pushRec(focusRec);
    }
  }

  if (_firstPersonHiddenId !== null) {
    const fpRec = _fairies.get(_firstPersonHiddenId);
    if (fpRec) {
      fpRec.distToCam = 0;
      pushRec(fpRec);
    }
  }

  for (let i = 0; i < _nearCandidates.length && outIdx < MAX_NEAR_POOL; i++) {
    const rec = _nearCandidates[i];
    pushRec(rec);
  }

  return _nearAudioResult;
}

export function tickFairies(dt, camera, motionFrameCtx = {}) {
  if (!_initialized || !camera) return;

  const safeDt = Math.min(Math.max(0, Number(dt) || 0), 0.1);
  _simTime += safeDt;
  _midShaderUniforms.uTime.value = _simTime;

  // 更新遠級粒子透視縮放係數
  if (_farUniforms) {
    const fovRad = THREE.MathUtils.degToRad(camera.fov || 50);
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    _farUniforms.uProjScale.value = (window.innerHeight * pr * 0.5) / Math.tan(fovRad * 0.5);
  }

  if (_fairies.size === 0) {
    if (_tierCounts.near !== 0 || _tierCounts.mid !== 0 || _tierCounts.far !== 0 || _buffersDirty) {
      for (const slot of _nearPool) {
        slot.assignedId = null;
        slot.group.visible = false;
      }
      _midRobeInst.count = 0;
      _midFixedInst.count = 0;
      _midHeadInst.count = 0;
      _midLeftWingInst.count = 0;
      _midRightWingInst.count = 0;
      _midRobeInst.visible = false;
      _midFixedInst.visible = false;
      _midHeadInst.visible = false;
      _midLeftWingInst.visible = false;
      _midRightWingInst.visible = false;
      _farPoints.geometry.setDrawRange(0, 0);
      _farPoints.visible = false;
      _tierCounts.near = 0;
      _tierCounts.mid = 0;
      _tierCounts.far = 0;
      _tierCounts.total = 0;
      _buffersDirty = false;
    }
    return;
  }

  const camPos = camera.position;
  const dNear = _config.nearDistance;
  const dMid = _config.midDistance;

  // 15% 遲滯區間：進入 0.925x、離開 1.075x
  const nearEnter = dNear * (1.0 - HYSTERESIS_HALF);
  const nearLeave = dNear * (1.0 + HYSTERESIS_HALF);
  const midEnter = dMid * (1.0 - HYSTERESIS_HALF);
  const midLeave = dMid * (1.0 + HYSTERESIS_HALF);

  _nearCandidates.length = 0;
  _midList.length = 0;
  _farList.length = 0;

  // 1. 更新每隻精靈的顯示姿態（彈簧平滑、圓滑曲線、平滑轉向、俯仰／轉彎內傾、3–6cm 獨立飄動、動態拍翅頻率）並分級
  for (const rec of _fairies.values()) {
    stepFairyDisplayMotion(rec, safeDt, _simTime, _config, motionFrameCtx);
    if (_firstPersonHiddenId !== null && rec.id === _firstPersonHiddenId) {
      rec.tier = null;
      continue;
    }
    const dPos = rec.motion.displayPos;

    const dx = dPos.x - camPos.x;
    const dy = dPos.y - camPos.y;
    const dz = dPos.z - camPos.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    rec.distToCam = dist;

    let wantTier;
    if (_forcedNearFairyId !== null && rec.id === _forcedNearFairyId) {
      wantTier = 'near';
    } else if (rec.tier === null) {
      wantTier = dist <= dNear ? 'near' : dist <= dMid ? 'mid' : 'far';
    } else if (rec.tier === 'near') {
      wantTier = dist <= nearLeave ? 'near' : dist <= midLeave ? 'mid' : 'far';
    } else if (rec.tier === 'mid') {
      if (dist <= nearEnter) wantTier = 'near';
      else if (dist > midLeave) wantTier = 'far';
      else wantTier = 'mid';
    } else {
      if (dist <= nearEnter) wantTier = 'near';
      else if (dist <= midEnter) wantTier = 'mid';
      else wantTier = 'far';
    }

    if (wantTier === 'near') {
      _nearCandidates.push(rec);
    } else if (wantTier === 'mid') {
      _midList.push(rec);
    } else {
      _farList.push(rec);
    }
  }

  // 2. 近級最多保留最近 maxNearCount 隻（桌機 8 隻、行動裝置 3 隻）；被控精靈擁有最高保留優先權
  const nearCap = _config.maxNearCount;
  if (_nearCandidates.length > nearCap) {
    _nearCandidates.sort((a, b) => {
      if (_forcedNearFairyId !== null) {
        if (a.id === _forcedNearFairyId) return -1;
        if (b.id === _forcedNearFairyId) return 1;
      }
      const da = a.distToCam - (a.tier === 'near' ? 0.12 : 0.0);
      const db = b.distToCam - (b.tier === 'near' ? 0.12 : 0.0);
      return da - db;
    });
    for (let i = nearCap; i < _nearCandidates.length; i++) {
      _midList.push(_nearCandidates[i]);
    }
    _nearCandidates.length = nearCap;
  }

  const activeNearIds = new Set();
  for (let i = 0; i < _nearCandidates.length; i++) {
    const rec = _nearCandidates[i];
    activeNearIds.add(rec.id);
    rec.tier = 'near';
  }
  for (let i = 0; i < _midList.length; i++) {
    _midList[i].tier = 'mid';
  }
  for (let i = 0; i < _farList.length; i++) {
    _farList[i].tier = 'far';
  }

  // 3. 釋放不再屬於近級的槽位，並更新近級完整 v3 模型的位置、俯仰／內傾四元數與動態拍翅
  for (let sIdx = 0; sIdx < MAX_NEAR_POOL; sIdx++) {
    const slot = _nearPool[sIdx];
    if (slot.assignedId !== null && !activeNearIds.has(slot.assignedId)) {
      const oldRec = _fairies.get(slot.assignedId);
      if (oldRec) oldRec.nearSlotIdx = -1;
      slot.assignedId = null;
      slot.group.visible = false;
    }
  }

  const isNaturalized = !_config.disableNaturalization;
  for (let i = 0; i < _nearCandidates.length; i++) {
    const rec = _nearCandidates[i];
    const m = rec.motion;
    let slotIdx = rec.nearSlotIdx;
    let newlyAssigned = false;

    if (slotIdx < 0 || _nearPool[slotIdx].assignedId !== rec.id) {
      slotIdx = _nearPool.findIndex((s) => s.assignedId === null);
      if (slotIdx >= 0) {
        const slot = _nearPool[slotIdx];
        slot.assignedId = rec.id;
        rec.nearSlotIdx = slotIdx;
        slot.group.visible = true;
        newlyAssigned = true;
      }
    }

    if (slotIdx >= 0) {
      const slot = _nearPool[slotIdx];
      slot.group.position.copy(m.displayPos);
      slot.group.quaternion.copy(m.displayQuat);

      const appearanceChanged =
        newlyAssigned ||
        rec._lastNearHue !== rec.hue ||
        Math.abs(rec._lastNearCharge - rec.charge) > 0.05 ||
        Math.abs(rec._lastNearHealth - rec.health) > 0.002 ||
        rec._lastNearState !== rec.state;

      if (appearanceChanged) {
        rec._lastNearHue = rec.hue;
        rec._lastNearCharge = rec.charge;
        rec._lastNearHealth = rec.health;
        rec._lastNearState = rec.state;
        slot.group.setFairyParams({
          hue: rec.hue,
          charge: rec.charge,
          health: rec.health,
          flapSpeed: rec.wingSpeed,
          poseState: rec.state,
          displayScale: _config.displayScale,
          xray: _config.xray,
          naturalized: isNaturalized,
        });
      }

      const fState = slot.group.userData.fairy.state;
      fState.naturalized = isNaturalized;
      if (isNaturalized) {
        fState.wingClock = m.wingClock;
        fState.wingAmp = m.wingAmp;
        fState.bodyPitch = m.displayPitch;
        fState.yawRate = m.smoothedYawRate;
      } else {
        fState.animTime = _simTime - safeDt;
        fState.wingClock = _simTime * 20.10619 * rec.wingSpeed + rec.wingPhase - safeDt * 20.10619 * rec.wingSpeed;
      }
      slot.group.updateFairy(safeDt);
    }
  }

  // 4. 更新中級共用 InstancedMesh（5 個 draw calls：矩陣承載彈簧位置、獨立飄動與俯仰／側傾，GPU 頂點著色器驅動動態拍翅）
  const s = _config.displayScale;
  _scaleVec.set(s, s, s);

  const midCount = _midList.length;
  const hasMid = midCount > 0;
  _midRobeInst.visible = hasMid;
  _midFixedInst.visible = hasMid;
  _midHeadInst.visible = hasMid;
  _midLeftWingInst.visible = hasMid;
  _midRightWingInst.visible = hasMid;
  _midRobeInst.count = midCount;
  _midFixedInst.count = midCount;
  _midHeadInst.count = midCount;
  _midLeftWingInst.count = midCount;
  _midRightWingInst.count = midCount;

  if (hasMid) {
    for (let i = 0; i < midCount; i++) {
      const rec = _midList[i];
      const m = rec.motion;
      _mat4.compose(m.displayPos, m.displayQuat, _scaleVec);

      _midRobeInst.setMatrixAt(i, _mat4);
      _midFixedInst.setMatrixAt(i, _mat4);
      _midHeadInst.setMatrixAt(i, _mat4);
      _midLeftWingInst.setMatrixAt(i, _mat4);
      _midRightWingInst.setMatrixAt(i, _mat4);

      _midRobeInst.setColorAt(i, rec._cRobe);
      _midHeadInst.setColorAt(i, rec._cHead);
      _midLeftWingInst.setColorAt(i, rec._cWing);
      _midRightWingInst.setColorAt(i, rec._cWing);

      _midHeadChargeAttr.setX(i, rec._chargeRatio);
      _midLeftChargeAttr.setX(i, rec._chargeRatio);
      _midRightChargeAttr.setX(i, rec._chargeRatio);
      _midLeftPhaseAttr.setX(i, m.wingClock);
      _midRightPhaseAttr.setX(i, m.wingClock);
      _midLeftSpeedAttr.setX(i, m.wingAmp);
      _midRightSpeedAttr.setX(i, m.wingAmp);
    }

    _midRobeInst.instanceMatrix.needsUpdate = true;
    _midFixedInst.instanceMatrix.needsUpdate = true;
    _midHeadInst.instanceMatrix.needsUpdate = true;
    _midLeftWingInst.instanceMatrix.needsUpdate = true;
    _midRightWingInst.instanceMatrix.needsUpdate = true;
    if (_midRobeInst.instanceColor) _midRobeInst.instanceColor.needsUpdate = true;
    if (_midHeadInst.instanceColor) _midHeadInst.instanceColor.needsUpdate = true;
    if (_midLeftWingInst.instanceColor) _midLeftWingInst.instanceColor.needsUpdate = true;
    if (_midRightWingInst.instanceColor) _midRightWingInst.instanceColor.needsUpdate = true;
    _midHeadChargeAttr.needsUpdate = true;
    _midLeftChargeAttr.needsUpdate = true;
    _midRightChargeAttr.needsUpdate = true;
    _midLeftPhaseAttr.needsUpdate = true;
    _midRightPhaseAttr.needsUpdate = true;
    _midLeftSpeedAttr.needsUpdate = true;
    _midRightSpeedAttr.needsUpdate = true;
  }

  // 5. 更新遠級發光點（同步套用彈簧平滑曲線位置、3–6cm 飄動與傾斜中心偏移）
  const farCount = _farList.length;
  _farPoints.geometry.setDrawRange(0, farCount);
  _farPoints.visible = farCount > 0;

  if (farCount > 0) {
    const centerOffsetY = 0.052 * s;
    const posArr = _farPosAttr.array;
    const colArr = _farColAttr.array;

    for (let i = 0; i < farCount; i++) {
      const rec = _farList[i];
      const m = rec.motion;
      _upOffsetVec.set(0, centerOffsetY, 0).applyQuaternion(m.displayQuat);

      posArr[i * 3] = m.displayPos.x + _upOffsetVec.x;
      posArr[i * 3 + 1] = m.displayPos.y + _upOffsetVec.y;
      posArr[i * 3 + 2] = m.displayPos.z + _upOffsetVec.z;

      colArr[i * 3] = rec._cFar.r;
      colArr[i * 3 + 1] = rec._cFar.g;
      colArr[i * 3 + 2] = rec._cFar.b;
    }
    _farPosAttr.needsUpdate = true;
    _farColAttr.needsUpdate = true;
  }

  _tierCounts.near = _nearCandidates.length;
  _tierCounts.mid = midCount;
  _tierCounts.far = farCount;
  _tierCounts.total = _fairies.size;
  _buffersDirty = false;
}
