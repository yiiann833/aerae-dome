import * as THREE from 'three';

const TOTAL_DESKS = 192;
const SUBPART_KEYS = ['table', 'imac', 'keyboard', 'mouse'];

// 桌號 (1..192) -> InstancedMesh instance 索引 (0..191)
export const deskIndex = new Map();

// 桌號 (1..192) -> 完整桌機紀錄（世界座標、朝向四元數、朝向角、USB 座標、前方座標、狀態、可見度）
export const deskRecords = new Map();

const partInstancedMeshes = []; // 11 個共用子網格 InstancedMesh
let ledInstancedMesh = null;    // 1 個帶 instanceColor 的 LED InstancedMesh

// 預先建立狀態顏色（線性空間對齊原本 mat_led_1..192 的青綠發光色；inactive 為未啟用桌機熄燈狀態）
const COLOR_LED_OK = new THREE.Color().setRGB(0.35, 0.92, 0.68, THREE.LinearSRGBColorSpace);
const COLOR_LED_FAULT = new THREE.Color().setRGB(1.0, 0.42, 0.12, THREE.LinearSRGBColorSpace);
const COLOR_LED_DESTROYED = new THREE.Color().setRGB(0.04, 0.05, 0.06, THREE.LinearSRGBColorSpace);
const COLOR_LED_INACTIVE = new THREE.Color().setRGB(0.01, 0.012, 0.016, THREE.LinearSRGBColorSpace);

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const _tmpColor = new THREE.Color();
const _tmpForward = new THREE.Vector3();

function createLedInstancedMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    name: 'mat_desk_led_instanced',
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 2.58,
    roughness: 0.2,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  // 讓 instanceColor 同時驅動自發光顏色，使每顆 LED 可獨立改變發光色彩
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      #ifdef USE_INSTANCING_COLOR
        totalEmissiveRadiance *= vColor;
      #endif`
    );
  };
  mat.customProgramCacheKey = () => 'desk_led_instanced_emissive_v1';
  return mat;
}

export function initDesksInstancing(worldRoot, markersDesks = []) {
  deskIndex.clear();
  deskRecords.clear();
  partInstancedMeshes.length = 0;
  ledInstancedMesh = null;

  worldRoot.updateMatrixWorld(true);

  const metaById = new Map();
  for (const d of markersDesks) {
    if (d && d.deskId) metaById.set(Number(d.deskId), d);
  }

  // 1. 從 desk_1 的 4 個部位擷取 11 個共用子網格原型
  const partPrototypes = []; // { partKey, primIdx, geometry, material }
  for (const partKey of SUBPART_KEYS) {
    const sampleNode = worldRoot.getObjectByName(`desk_1_${partKey}`);
    if (!sampleNode) continue;
    let primIdx = 0;
    sampleNode.traverse((child) => {
      if (child.isMesh && child.geometry) {
        partPrototypes.push({
          partKey,
          primIdx: primIdx++,
          geometry: child.geometry,
          material: child.material,
        });
      }
    });
  }

  // 擷取 led_1 的幾何作為共用 LED 原型
  const ledSampleNode = worldRoot.getObjectByName('led_1');
  let ledProtoGeo = null;
  if (ledSampleNode) {
    ledSampleNode.traverse((c) => {
      if (!ledProtoGeo && c.isMesh && c.geometry) {
        ledProtoGeo = c.geometry;
      }
    });
  }
  if (!ledProtoGeo) {
    ledProtoGeo = new THREE.BoxGeometry(0.024, 0.012, 0.024);
  }

  // 2. 建立 11 個桌機子網格 InstancedMesh（室內桌機零件不投射陰影、僅接收陰影；鍵盤與滑鼠明確 castShadow=false）
  const desksGroup = new THREE.Group();
  desksGroup.name = 'instanced_desks_group';

  for (const proto of partPrototypes) {
    const isGlass = proto.material?.name === 'mat_glass';
    const isSmallInput = proto.partKey === 'keyboard' || proto.partKey === 'mouse';
    const inst = new THREE.InstancedMesh(proto.geometry, proto.material, TOTAL_DESKS);
    inst.name = `instanced_desk_${proto.partKey}_p${proto.primIdx}`;
    inst.castShadow = false;
    inst.receiveShadow = !isGlass && !isSmallInput ? true : !isGlass;
    inst.userData.perfCategory = isGlass ? '玻璃' : '桌機';
    inst.userData.deskPartKey = proto.partKey;
    if (isGlass) {
      inst.userData.glassLayer = 'interior_prop';
    }
    partInstancedMeshes.push({
      ...proto,
      instancedMesh: inst,
      baseMatrices: new Array(TOTAL_DESKS),
    });
    desksGroup.add(inst);
  }

  // 3. 建立 1 個帶 instanceColor 的 LED InstancedMesh
  const ledMat = createLedInstancedMaterial();
  ledInstancedMesh = new THREE.InstancedMesh(ledProtoGeo, ledMat, TOTAL_DESKS);
  ledInstancedMesh.name = 'instanced_desk_leds';
  ledInstancedMesh.castShadow = false;
  ledInstancedMesh.receiveShadow = false;
  ledInstancedMesh.userData.perfCategory = '桌機';
  const ledBaseMatrices = new Array(TOTAL_DESKS);
  desksGroup.add(ledInstancedMesh);

  // 4. 逐桌 (1..192) 收集矩陣、座標、朝向與 USB 位置，並移除原始個別網格節點
  const nodesToRemove = [];
  const disposableGeos = new Set();
  const disposableMats = new Set();

  for (let i = 0; i < TOTAL_DESKS; i++) {
    const deskId = i + 1;
    deskIndex.set(deskId, i);

    const meta = metaById.get(deskId) || {};
    const deskEmpty = worldRoot.getObjectByName(`desk_${deskId}`);
    const usbEmpty = worldRoot.getObjectByName(`usb_${deskId}`);
    const frontEmpty = worldRoot.getObjectByName(`front_${deskId}`);

    const deskWorldPos = new THREE.Vector3();
    const deskWorldQuat = new THREE.Quaternion();
    const deskWorldScale = new THREE.Vector3(1, 1, 1);

    // 收集 4 個部位的 11 個子網格世界矩陣
    let partCursor = 0;
    for (const partKey of SUBPART_KEYS) {
      const partNode = worldRoot.getObjectByName(`desk_${deskId}_${partKey}`);
      if (!partNode) continue;
      if (partKey === 'table') {
        partNode.matrixWorld.decompose(deskWorldPos, deskWorldQuat, deskWorldScale);
      }
      const meshesInPart = [];
      partNode.traverse((child) => {
        if (child.isMesh) meshesInPart.push(child);
      });
      for (let mIdx = 0; mIdx < meshesInPart.length; mIdx++) {
        const targetEntry = partInstancedMeshes[partCursor++];
        if (targetEntry) {
          const matCopy = meshesInPart[mIdx].matrixWorld.clone();
          targetEntry.baseMatrices[i] = matCopy;
          targetEntry.instancedMesh.setMatrixAt(i, matCopy);
        }
      }
      nodesToRemove.push(partNode);
    }

    if (deskEmpty && deskWorldPos.lengthSq() === 0) {
      deskEmpty.getWorldPosition(deskWorldPos);
    } else if (Array.isArray(meta.desk) && deskWorldPos.lengthSq() === 0) {
      deskWorldPos.fromArray(meta.desk);
    }

    const usbWorldPos = new THREE.Vector3();
    if (usbEmpty) {
      usbEmpty.getWorldPosition(usbWorldPos);
    } else if (Array.isArray(meta.usb)) {
      usbWorldPos.fromArray(meta.usb);
    } else {
      usbWorldPos.copy(deskWorldPos).add(new THREE.Vector3(0, 1.185, 0));
    }

    const frontWorldPos = new THREE.Vector3();
    if (frontEmpty) {
      frontEmpty.getWorldPosition(frontWorldPos);
    } else if (Array.isArray(meta.front)) {
      frontWorldPos.fromArray(meta.front);
    } else {
      frontWorldPos.copy(deskWorldPos);
    }

    // 收集 LED 世界矩陣並釋放第 2..192 顆重複幾何與舊材質
    const ledNode = worldRoot.getObjectByName(`led_${deskId}`);
    if (ledNode) {
      let ledMeshChild = ledNode.isMesh ? ledNode : null;
      if (!ledMeshChild) {
        ledNode.traverse((c) => {
          if (!ledMeshChild && c.isMesh) ledMeshChild = c;
        });
      }
      const ledMat4 = (ledMeshChild ? ledMeshChild.matrixWorld : ledNode.matrixWorld).clone();
      ledBaseMatrices[i] = ledMat4;
      ledInstancedMesh.setMatrixAt(i, ledMat4);
      ledInstancedMesh.setColorAt(i, COLOR_LED_OK);

      if (ledMeshChild) {
        if (ledMeshChild.geometry && ledMeshChild.geometry !== ledProtoGeo) {
          disposableGeos.add(ledMeshChild.geometry);
        }
        if (ledMeshChild.material) {
          disposableMats.add(ledMeshChild.material);
        }
      }
      nodesToRemove.push(ledNode);
    } else {
      const fallbackLedMat = new THREE.Matrix4().makeTranslation(
        usbWorldPos.x,
        usbWorldPos.y + 0.002,
        usbWorldPos.z
      );
      ledBaseMatrices[i] = fallbackLedMat;
      ledInstancedMesh.setMatrixAt(i, fallbackLedMat);
      ledInstancedMesh.setColorAt(i, COLOR_LED_OK);
    }

    // 計算桌機正前方水平方位角（從北 -Z 順時針）
    _tmpForward.set(0, 0, -1).applyQuaternion(deskWorldQuat);
    const facingYawRad = Math.atan2(_tmpForward.x, -_tmpForward.z);

    deskRecords.set(deskId, {
      deskId,
      instanceIndex: i,
      lobe: meta.lobe ?? (Math.floor((deskId - 1) / 32) + 1),
      floor: meta.floor ?? (Math.floor(((deskId - 1) % 32) / 8) + 1),
      room: meta.room ?? (((deskId - 1) % 8) + 1),
      position: deskWorldPos,
      quaternion: deskWorldQuat,
      facingDirection: _tmpForward.clone().normalize(),
      facingYawRad,
      usbPosition: usbWorldPos,
      frontPosition: frontWorldPos,
      visible: true,
      state: 'ok',
      ledColor: COLOR_LED_OK.clone(),
      ledBaseMatrix: ledBaseMatrices[i],
    });
  }

  // 移除原本 768 個桌機網格節點與 192 個 LED 節點，釋放重複資源
  for (const n of nodesToRemove) {
    if (n.parent) n.parent.remove(n);
  }
  for (const g of disposableGeos) g.dispose();
  for (const m of disposableMats) m.dispose();

  for (const entry of partInstancedMeshes) {
    entry.instancedMesh.instanceMatrix.needsUpdate = true;
    entry.instancedMesh.computeBoundingSphere();
  }
  ledInstancedMesh.instanceMatrix.needsUpdate = true;
  if (ledInstancedMesh.instanceColor) {
    ledInstancedMesh.instanceColor.needsUpdate = true;
  }
  ledInstancedMesh.computeBoundingSphere();

  worldRoot.add(desksGroup);

  return {
    totalDesks: TOTAL_DESKS,
    subpartInstancedMeshCount: partInstancedMeshes.length,
    ledInstancedMeshCount: 1,
    disposedDuplicateLedGeometries: disposableGeos.size,
  };
}

/**
 * 設定指定桌號 (1..192) 的 LED 顏色（接受 hex 數值、CSS 色碼字串或 THREE.Color）
 */
export function setDeskLedColor(deskId, color) {
  const idx = deskIndex.get(Number(deskId));
  if (idx === undefined || !ledInstancedMesh) return false;
  if (color instanceof THREE.Color) {
    _tmpColor.copy(color);
  } else {
    _tmpColor.set(color);
  }
  ledInstancedMesh.setColorAt(idx, _tmpColor);
  if (ledInstancedMesh.instanceColor) {
    ledInstancedMesh.instanceColor.needsUpdate = true;
  }
  const rec = deskRecords.get(Number(deskId));
  if (rec) rec.ledColor.copy(_tmpColor);
  return true;
}

/**
 * 切換指定桌號 (1..192) 的可見度（隱藏時將對應實例矩陣縮放為 0，不移除實例）
 */
export function setDeskVisible(deskId, visible) {
  const id = Number(deskId);
  const idx = deskIndex.get(id);
  const rec = deskRecords.get(id);
  if (idx === undefined || !rec) return false;

  const show = Boolean(visible);
  rec.visible = show;

  for (const entry of partInstancedMeshes) {
    entry.instancedMesh.setMatrixAt(idx, show ? entry.baseMatrices[idx] : ZERO_MATRIX);
    entry.instancedMesh.instanceMatrix.needsUpdate = true;
  }
  if (ledInstancedMesh) {
    ledInstancedMesh.setMatrixAt(idx, show ? rec.ledBaseMatrix : ZERO_MATRIX);
    ledInstancedMesh.instanceMatrix.needsUpdate = true;
  }
  return true;
}

/**
 * 設定桌機狀態 ('ok' | 'fault' | 'destroyed' | 'inactive')：
 * 未啟用桌機 ('inactive') 僅將 LED 熄滅關閉，不影響桌機外觀網格與世界位置
 */
export function setDeskState(deskId, state) {
  const id = Number(deskId);
  const rec = deskRecords.get(id);
  if (!rec) return false;

  const norm = String(state).toLowerCase();
  if (norm === 'ok') {
    rec.state = 'ok';
    if (!rec.visible) setDeskVisible(id, true);
    setDeskLedColor(id, COLOR_LED_OK);
  } else if (norm === 'fault') {
    rec.state = 'fault';
    if (!rec.visible) setDeskVisible(id, true);
    setDeskLedColor(id, COLOR_LED_FAULT);
  } else if (norm === 'destroyed') {
    rec.state = 'destroyed';
    if (!rec.visible) setDeskVisible(id, true);
    setDeskLedColor(id, COLOR_LED_DESTROYED);
  } else if (norm === 'inactive') {
    rec.state = 'inactive';
    if (!rec.visible) setDeskVisible(id, true);
    setDeskLedColor(id, COLOR_LED_INACTIVE);
  } else {
    return false;
  }
  return true;
}

/**
 * 取得指定桌號 (1..192) 的世界座標 (回傳 THREE.Vector3 複本，含 .x, .y, .z)
 */
export function getDeskWorldPosition(deskId) {
  const rec = deskRecords.get(Number(deskId));
  return rec ? rec.position.clone() : null;
}

/**
 * 取得指定桌號 (1..192) 的 USB 插孔世界座標 (回傳 THREE.Vector3 複本，含 .x, .y, .z)
 */
export function getUsbWorldPosition(deskId) {
  const rec = deskRecords.get(Number(deskId));
  return rec ? rec.usbPosition.clone() : null;
}

/**
 * 取得指定桌號 (1..192) 的完整紀錄（含朝向 quaternion / facingYawRad / frontPosition）
 */
export function getDeskRecord(deskId) {
  return deskRecords.get(Number(deskId)) || null;
}

const _invDeskQuat = new THREE.Quaternion();
const _localRayOrigin = new THREE.Vector3();
const _localRayDir = new THREE.Vector3();

function intersectLocalBox(ox, oy, oz, dx, dy, dz, minX, maxX, minY, maxY, minZ, maxZ) {
  let tMin = 0.0;
  let tMax = Infinity;

  if (Math.abs(dx) < 1e-8) {
    if (ox < minX || ox > maxX) return Infinity;
  } else {
    let t1 = (minX - ox) / dx;
    let t2 = (maxX - ox) / dx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return Infinity;
  }

  if (Math.abs(dy) < 1e-8) {
    if (oy < minY || oy > maxY) return Infinity;
  } else {
    let t1 = (minY - oy) / dy;
    let t2 = (maxY - oy) / dy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return Infinity;
  }

  if (Math.abs(dz) < 1e-8) {
    if (oz < minZ || oz > maxZ) return Infinity;
  } else {
    let t1 = (minZ - oz) / dz;
    let t2 = (maxZ - oz) / dz;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return Infinity;
  }

  return tMin >= 0 ? tMin : tMax >= 0 ? 0 : Infinity;
}

/**
 * 以解析 OBB 射線交集檢測 192 台桌機（桌面 + iMac 螢幕主機），單次耗時 < 0.05 ms
 */
export function pickDeskByRay(ray, maxDist = 260) {
  if (!ray) return null;
  let bestHit = null;
  let bestT = maxDist;

  for (const rec of deskRecords.values()) {
    if (!rec.visible) continue;

    // 球體粗篩（桌機中心半徑 1.35m）
    const vx = rec.position.x - ray.origin.x;
    const vy = rec.position.y + 0.62 - ray.origin.y;
    const vz = rec.position.z - ray.origin.z;
    const proj = vx * ray.direction.x + vy * ray.direction.y + vz * ray.direction.z;
    if (proj < -1.4 || proj > bestT + 1.4) continue;
    const dSq = vx * vx + vy * vy + vz * vz - proj * proj;
    if (dSq > 1.85) continue;

    _invDeskQuat.copy(rec.quaternion).invert();
    _localRayOrigin.copy(ray.origin).sub(rec.position).applyQuaternion(_invDeskQuat);
    _localRayDir.copy(ray.direction).applyQuaternion(_invDeskQuat);

    // 桌面與桌腳包圍盒 + 桌上 iMac 與 USB 區包圍盒
    const tTable = intersectLocalBox(
      _localRayOrigin.x, _localRayOrigin.y, _localRayOrigin.z,
      _localRayDir.x, _localRayDir.y, _localRayDir.z,
      -0.64, 0.64, 0.0, 0.78, -0.34, 0.34
    );
    const tImac = intersectLocalBox(
      _localRayOrigin.x, _localRayOrigin.y, _localRayOrigin.z,
      _localRayDir.x, _localRayDir.y, _localRayDir.z,
      -0.34, 0.34, 0.74, 1.28, -0.22, 0.22
    );
    const tHit = Math.min(tTable, tImac);
    if (tHit < bestT) {
      bestT = tHit;
      bestHit = {
        deskId: rec.deskId,
        distance: tHit,
        point: ray.origin.clone().addScaledVector(ray.direction, tHit),
        record: rec,
      };
    }
  }

  return bestHit;
}
