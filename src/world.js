import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { initDesksInstancing } from './desks.js';
import { kelvinToNeutralWhiteColor } from './sky.js';

const MAX_POOL_LIGHTS = 8;

// 六片屋圓心 (r = 87m, φ = 30° + 60°*(k-1))，供室內外透明層排序判斷
const LOBE_CENTERS_XZ = Array.from({ length: 6 }, (_, i) => {
  const phi = THREE.MathUtils.degToRad(30 + 60 * i);
  return [87.0 * Math.sin(phi), -87.0 * Math.cos(phi)];
});

function getAncestors(obj) {
  const names = [];
  let p = obj.parent;
  while (p) {
    if (p.name) names.push(p.name);
    p = p.parent;
  }
  return names;
}

function classifyNodeCategory(obj, ancestorNames) {
  const name = obj.name || '';
  const matName = (!Array.isArray(obj.material) && obj.material?.name) || '';
  const chain = [name, ...ancestorNames];

  if (
    chain.some((n) => n.startsWith('dome_') || n.startsWith('em_sky_')) ||
    matName === 'mat_glass' ||
    matName === 'mat_dome_glass'
  ) {
    return '玻璃';
  }
  if (chain.some((n) => n.startsWith('desk_') || n.startsWith('led_') || n.startsWith('instanced_desk_'))) {
    return '桌機';
  }
  if (chain.some((n) => n.startsWith('instanced_tree_') || n.startsWith('nature_') || n.startsWith('tree_'))) {
    return '樹';
  }
  if (
    chain.some(
      (n) =>
        (n.startsWith('bldg_') && n.includes('_interior')) ||
        n.startsWith('hub_chandelier_') ||
        (n.startsWith('lobe_') && n.includes('_chandelier_')) ||
        n.startsWith('em_strips_')
    )
  ) {
    return '室內';
  }
  if (
    chain.some(
      (n) =>
        (n.startsWith('bldg_') && n.includes('_exterior')) ||
        n === 'roof_cloud' ||
        n === 'outdoor_static_merged'
    )
  ) {
    return '建築';
  }
  return '其他';
}

function classifyGlassLayer(obj, ancestorNames) {
  const chain = [obj.name || '', ...ancestorNames];
  if (chain.some((n) => n === 'dome_glass_shell')) return 'dome_shell';
  if (chain.some((n) => n.startsWith('instanced_desk_') || n.startsWith('desk_'))) return 'interior_prop';
  if (chain.some((n) => n.startsWith('bldg_') && n.includes('_interior'))) return 'interior_arch';
  if (chain.some((n) => n.startsWith('bldg_') && n.includes('_exterior'))) return 'exterior_wall';
  return 'outdoor_prop';
}

function isCameraInsideBuilding(camPos) {
  if (camPos.y > 19.5 || camPos.y < -1.0) return false;
  const rHub2 = camPos.x * camPos.x + camPos.z * camPos.z;
  if (rHub2 <= 46.5 * 46.5) return true;
  for (let i = 0; i < LOBE_CENTERS_XZ.length; i++) {
    const dx = camPos.x - LOBE_CENTERS_XZ[i][0];
    const dz = camPos.z - LOBE_CENTERS_XZ[i][1];
    if (dx * dx + dz * dz <= 23.0 * 23.0) return true;
  }
  return false;
}

function computeGeometryBreakdownBytes(rootGroup) {
  const seenGeos = new Set();
  const seenTexs = new Set();
  const geoByCategory = { 建築: 0, 室內: 0, 桌機: 0, 樹: 0, 玻璃: 0, 其他: 0 };
  let instanceMatrixBytes = 0;
  let embeddedTextureBytes = 0;
  const embeddedTexturesList = [];

  rootGroup.traverse((obj) => {
    if (!obj.isMesh) return;
    const cat = geoByCategory[obj.userData?.perfCategory] !== undefined
      ? obj.userData.perfCategory
      : '其他';

    if (obj.isInstancedMesh) {
      if (obj.instanceMatrix?.array?.byteLength) {
        instanceMatrixBytes += obj.instanceMatrix.array.byteLength;
      }
      if (obj.instanceColor?.array?.byteLength) {
        instanceMatrixBytes += obj.instanceColor.array.byteLength;
      }
    }

    const g = obj.geometry;
    if (g && !seenGeos.has(g.uuid)) {
      seenGeos.add(g.uuid);
      let gBytes = 0;
      for (const attr of Object.values(g.attributes)) {
        if (attr?.array?.byteLength) gBytes += attr.array.byteLength;
      }
      if (g.index?.array?.byteLength) gBytes += g.index.array.byteLength;
      geoByCategory[cat] += gBytes;
    }

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      for (const val of Object.values(m)) {
        if (val && val.isTexture && !seenTexs.has(val.uuid)) {
          seenTexs.add(val.uuid);
          const img = val.image;
          if (img && img.width && img.height) {
            const bytes = Math.round(img.width * img.height * 4 * 1.333);
            embeddedTextureBytes += bytes;
            embeddedTexturesList.push({
              name: val.name || img.name || 'procedural_tex',
              size: `${img.width}x${img.height}`,
              mb: Number((bytes / (1024 * 1024)).toFixed(2)),
            });
          }
        }
      }
    }
  });

  const totalGeoBytes = Object.values(geoByCategory).reduce((a, b) => a + b, 0) + instanceMatrixBytes;
  return {
    geoByCategoryMB: Object.fromEntries(
      Object.entries(geoByCategory).map(([k, v]) => [k, Number((v / (1024 * 1024)).toFixed(2))])
    ),
    instanceBuffersMB: Number((instanceMatrixBytes / (1024 * 1024)).toFixed(2)),
    geometryBytes: totalGeoBytes,
    textureBytes: embeddedTextureBytes,
    totalBytes: totalGeoBytes + embeddedTextureBytes,
    embeddedTexturesList,
  };
}

export function resolvePublicUrl(relPath) {
  const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const cleanRel = String(relPath || '').replace(/^\.?\//, '');
  return `${normalizedBase}${cleanRel}`;
}

export async function fetchJsonWithProgress(url, fallbackTotalBytes = 0, onByteProgress = null) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`無法載入 ${url} (HTTP ${res.status} ${res.statusText})`);
  }

  const headerTotal = Number(res.headers.get('content-length')) || 0;
  const estTotal = headerTotal > 0 ? headerTotal : Math.max(1, fallbackTotalBytes);

  if (!res.body || typeof res.body.getReader !== 'function' || !onByteProgress) {
    const json = await res.json();
    onByteProgress?.(estTotal, estTotal);
    return json;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onByteProgress(Math.min(loaded, estTotal), estTotal);
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  onByteProgress(estTotal, estTotal);
  const text = new TextDecoder('utf-8').decode(merged);
  return JSON.parse(text);
}

function loadGltfWithProgress(url, dracoPath, fallbackTotalBytes, onByteProgress) {
  return new Promise((resolve, reject) => {
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(dracoPath);
    dracoLoader.preload();

    const loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);

    // 攔截並略過 tex_alba_sign 貼圖解碼與載入，避免佔用 CPU ImageBitmap 與 WebGL GPU 貼圖記憶體
    loader.register((parser) => ({
      name: 'alba_skip_sign_texture',
      beforeRoot() {
        const mats = parser.json?.materials;
        if (Array.isArray(mats)) {
          for (const mDef of mats) {
            if (mDef && mDef.name === 'mat_alba_sign') {
              if (mDef.pbrMetallicRoughness) {
                delete mDef.pbrMetallicRoughness.baseColorTexture;
                mDef.pbrMetallicRoughness.baseColorFactor = [0.85, 0.89, 0.95, 1.0];
                mDef.pbrMetallicRoughness.roughnessFactor = 0.24;
                mDef.pbrMetallicRoughness.metallicFactor = 0.0;
              }
              delete mDef.emissiveTexture;
              mDef.emissiveFactor = [0.85, 0.89, 0.95];
              if (mDef.extensions?.KHR_materials_emissive_strength) {
                mDef.extensions.KHR_materials_emissive_strength.emissiveStrength = 0.68;
              }
            }
          }
        }
        return null;
      },
      loadTexture(textureIndex) {
        const json = parser.json;
        const texDef = json?.textures?.[textureIndex];
        const imgDef = texDef?.source !== undefined ? json?.images?.[texDef.source] : null;
        const label = `${texDef?.name || ''} ${imgDef?.name || ''}`;
        if (/alba_sign/i.test(label)) {
          return Promise.resolve(null);
        }
        return null;
      },
    }));

    loader.load(
      url,
      (gltf) => {
        dracoLoader.dispose();
        onByteProgress?.(fallbackTotalBytes, fallbackTotalBytes);
        resolve(gltf);
      },
      (evt) => {
        if (onByteProgress) {
          const tot = evt.lengthComputable && evt.total > 0 ? evt.total : fallbackTotalBytes;
          onByteProgress(Math.min(evt.loaded || 0, tot), Math.max(1, tot));
        }
      },
      (err) => {
        dracoLoader.dispose();
        reject(new Error(`載入 ${url} 失敗：${err?.message || String(err)}`));
      }
    );
  });
}

/**
 * 掃描共用同一 (geometry, material) 且重複 >= minCount 次的靜態網格，自動打包為 InstancedMesh，
 * 同時完整保留 ring_* 與 court_* 的節點名稱與世界座標標記供後續查詢。
 */
function autoInstanceRepeatedStaticMeshes(worldRoot, propNodesByName, minCount = 4) {
  worldRoot.updateMatrixWorld(true);

  const buckets = new Map();
  worldRoot.traverse((obj) => {
    if (!obj.isMesh || obj.isInstancedMesh || !obj.visible) return;
    if (Array.isArray(obj.material) || !obj.geometry || !obj.material) return;
    const nm = obj.name || '';
    const ancestors = getAncestors(obj);
    if (nm.startsWith('dome_') || ancestors.some((a) => a.startsWith('dome_'))) return;
    if (nm.startsWith('floor_') || ancestors.some((a) => a.startsWith('floor_'))) return;

    const key = `${obj.geometry.uuid}__${obj.material.uuid}`;
    if (!buckets.has(key)) {
      buckets.set(key, {
        geometry: obj.geometry,
        material: obj.material,
        items: [],
      });
    }
    buckets.get(key).items.push(obj);
  });

  const autoGroup = new THREE.Group();
  autoGroup.name = 'auto_instanced_props_group';

  let packedMeshCount = 0;
  let createdInstancedCount = 0;

  for (const { geometry, material, items } of buckets.values()) {
    if (items.length < minCount) continue;

    const sample = items[0];
    const sampleAncestors = getAncestors(sample);
    const inst = new THREE.InstancedMesh(geometry, material, items.length);
    inst.name = `auto_inst_${sample.name || 'prop'}_x${items.length}`;
    inst.castShadow = sample.castShadow;
    inst.receiveShadow = sample.receiveShadow;
    inst.renderOrder = sample.renderOrder;
    inst.userData.perfCategory = sample.userData.perfCategory || classifyNodeCategory(sample, sampleAncestors);
    if (sample.userData.glassLayer) {
      inst.userData.glassLayer = sample.userData.glassLayer;
    }

    for (let i = 0; i < items.length; i++) {
      const m = items[i];
      inst.setMatrixAt(i, m.matrixWorld);

      // 若該 Mesh 本身就是具名 ring_* 或 court_* 節點（非外層 Group 子網格），替換為保留原名與變換的空節點
      const mName = m.name || '';
      if ((mName.startsWith('ring_') || mName.startsWith('court_')) && m.parent) {
        const markerObj = new THREE.Object3D();
        markerObj.name = mName;
        markerObj.position.copy(m.position);
        markerObj.quaternion.copy(m.quaternion);
        markerObj.scale.copy(m.scale);
        markerObj.userData = { ...m.userData };
        m.parent.add(markerObj);
        markerObj.updateMatrixWorld(true);
        propNodesByName.set(mName, markerObj);
      }

      if (m.parent) {
        m.parent.remove(m);
      }
    }

    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    autoGroup.add(inst);

    packedMeshCount += items.length;
    createdInstancedCount += 1;
  }

  worldRoot.add(autoGroup);
  return { packedMeshCount, createdInstancedCount };
}

export async function loadAlbaWorld(scene, { onProgress } = {}) {
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    origWarn.apply(console, args);
  };

  const heapBefore = performance.memory ? performance.memory.usedJSHeapSize : null;
  const tGlbStart = performance.now();

  let gltf;
  let treesJson;
  let markersJson;
  let glbLoadMs = 0;

  const EST_GLB_BYTES = 2939320;
  const EST_MARKERS_BYTES = 2067463;
  const EST_TREES_BYTES = 95316;
  const partBytes = { glb: 0, markers: 0, trees: 0 };
  const partTotals = {
    glb: EST_GLB_BYTES,
    markers: EST_MARKERS_BYTES,
    trees: EST_TREES_BYTES,
  };

  const reportCombinedDownload = () => {
    if (!onProgress) return;
    const loadedSum = partBytes.glb + partBytes.markers + partBytes.trees;
    const totalSum = Math.max(1, partTotals.glb + partTotals.markers + partTotals.trees);
    const ratio = Math.min(1.0, loadedSum / totalSum);
    const mbLoaded = (loadedSum / (1024 * 1024)).toFixed(2);
    const mbTotal = (totalSum / (1024 * 1024)).toFixed(2);
    onProgress(0.03 + ratio * 0.84, `正在下載世界幾何與標記資料 (${mbLoaded} / ${mbTotal} MB)...`);
  };

  try {
    if (onProgress) onProgress(0.02, '準備載入 3D 世界與本地解碼器...');
    const glbUrl = resolvePublicUrl('world.glb');
    const dracoUrl = resolvePublicUrl('draco/');
    const treesUrl = resolvePublicUrl('trees.json');
    const markersUrl = resolvePublicUrl('world_markers.json');

    const glbPromise = loadGltfWithProgress(glbUrl, dracoUrl, EST_GLB_BYTES, (loaded, tot) => {
      partBytes.glb = loaded;
      partTotals.glb = tot;
      reportCombinedDownload();
    }).then((res) => ({ gltf: res, glbMs: performance.now() - tGlbStart }));

    const [glbRes, trData, mkData] = await Promise.all([
      glbPromise,
      fetchJsonWithProgress(treesUrl, EST_TREES_BYTES, (loaded, tot) => {
        partBytes.trees = loaded;
        partTotals.trees = tot;
        reportCombinedDownload();
      }),
      fetchJsonWithProgress(markersUrl, EST_MARKERS_BYTES, (loaded, tot) => {
        partBytes.markers = loaded;
        partTotals.markers = tot;
        reportCombinedDownload();
      }),
    ]);

    gltf = glbRes.gltf;
    treesJson = trData;
    markersJson = mkData;
    glbLoadMs = glbRes.glbMs;
  } finally {
    console.warn = origWarn;
  }

  if (onProgress) onProgress(0.89, '實例化五種樹、192 台桌機與重複設施...');

  const worldRoot = gltf.scene;
  worldRoot.name = 'alba_world_root';
  worldRoot.updateMatrixWorld(true);

  // 預先收集所有 ring_* 與 court_* 場景節點與世界座標，確保實例化後仍可依名稱查詢
  const propNodesByName = new Map();
  const propTransformsByName = new Map();
  worldRoot.traverse((obj) => {
    const nm = obj.name || '';
    if (nm.startsWith('ring_') || nm.startsWith('court_')) {
      // 只記錄頂層設施節點（避免重複記錄子 primitive）
      if (!obj.parent || !(obj.parent.name || '').startsWith(nm)) {
        const wp = new THREE.Vector3();
        const wq = new THREE.Quaternion();
        const ws = new THREE.Vector3();
        obj.matrixWorld.decompose(wp, wq, ws);
        propNodesByName.set(nm, obj);
        propTransformsByName.set(nm, {
          name: nm,
          position: [wp.x, wp.y, wp.z],
          quaternion: [wq.x, wq.y, wq.z, wq.w],
          scale: [ws.x, ws.y, ws.z],
        });
      }
    }
  });

  // 1. 玻璃、發光、無字燈帶（原 mat_alba_sign）與鋪面材質收集
  const glassMaterials = new Set();
  const leafMaterials = new Set();
  const emWarmMaterials = new Set();
  const emCoolMaterials = new Set();
  const albaSignMaterials = new Set();
  const orangePadMaterials = new Set();
  const sandPavingMaterials = new Set();
  const trunkMaterials = new Set();

  worldRoot.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.name === 'mat_glass') {
        glassMaterials.add(m);
      } else if (m.name === 'mat_leaf_translucent') {
        leafMaterials.add(m);
      } else if (m.name === 'mat_em_warm') {
        emWarmMaterials.add(m);
      } else if (m.name === 'mat_em_cool') {
        emCoolMaterials.add(m);
      } else if (m.name === 'mat_alba_sign') {
        if (m.map) {
          m.map.dispose();
          m.map = null;
        }
        if (m.emissiveMap) {
          m.emissiveMap.dispose();
          m.emissiveMap = null;
        }
        m.roughness = 0.24;
        m.metalness = 0.0;
        albaSignMaterials.add(m);
      } else if (m.name === 'mat_orange_pad') {
        orangePadMaterials.add(m);
      } else if (m.name === 'mat_paving_sand') {
        sandPavingMaterials.add(m);
      } else if (m.name === 'mat_tree_trunk') {
        trunkMaterials.add(m);
      }
    }
  });

  for (const m of glassMaterials) {
    if ('transmission' in m) m.transmission = 0;
    if ('thickness' in m) m.thickness = 0;
    m.color.setRGB(0.90, 0.96, 1.0, THREE.LinearSRGBColorSpace);
    m.transparent = true;
    m.opacity = 0.5;
    m.depthWrite = false;
    m.roughness = 0.05;
    m.metalness = 0.06;
    if ('ior' in m) m.ior = 1.48;
    if ('reflectivity' in m) m.reflectivity = 0.92;
    if ('specularIntensity' in m) m.specularIntensity = 1.0;
    if ('clearcoat' in m) {
      m.clearcoat = 0.35;
      m.clearcoatRoughness = 0.04;
    }
    m.needsUpdate = true;
  }

  for (const m of leafMaterials) {
    m.transparent = true;
    m.depthWrite = false;
    m.needsUpdate = true;
  }

  function setGlassOpacity(opacity) {
    const num = Number(opacity);
    const clamped = THREE.MathUtils.clamp(Number.isFinite(num) ? num : 0.5, 0.02, 0.95);
    for (const m of glassMaterials) {
      m.opacity = clamped;
      m.needsUpdate = true;
    }
  }

  // 2. 五種樹 (variant 0..4) 轉為共用網格 InstancedMesh
  const treeRecords = Array.isArray(treesJson.trees) ? treesJson.trees : [];
  const courtShrubs = Array.isArray(treesJson.court_shrubs) ? treesJson.court_shrubs : [];
  const allPlantInstances = [...treeRecords, ...courtShrubs];

  const variantPrototypes = new Map();
  for (let v = 0; v < 5; v++) {
    let sampleNode = null;
    const sampleRec = treeRecords.find((r) => r.variant === v && r.id <= 136);
    if (sampleRec) {
      sampleNode = worldRoot.getObjectByName(`tree_${String(sampleRec.id).padStart(3, '0')}`);
    }
    if (!sampleNode && v === 3 && courtShrubs.length > 0) {
      sampleNode = worldRoot.getObjectByName(courtShrubs[0].name || 'court_shrub_1');
    }
    const prims = [];
    if (sampleNode) {
      sampleNode.traverse((child) => {
        if (child.isMesh && child.geometry) {
          prims.push({ geometry: child.geometry, material: child.material });
        }
      });
    }
    variantPrototypes.set(v, prims);
  }

  const toRemoveTrees = [];
  for (const child of worldRoot.children) {
    const nm = child.name || '';
    if (nm.startsWith('tree_') || nm.startsWith('court_tree_') || nm.startsWith('court_shrub_')) {
      toRemoveTrees.push(child);
    }
  }
  for (const node of toRemoveTrees) {
    worldRoot.remove(node);
  }

  const instancedTreesGroup = new THREE.Group();
  instancedTreesGroup.name = 'instanced_trees_group';

  const byVariant = new Map([[0, []], [1, []], [2, []], [3, []], [4, []]]);
  for (const rec of allPlantInstances) {
    const v = Number(rec.variant) || 0;
    if (!byVariant.has(v)) byVariant.set(v, []);
    byVariant.get(v).push(rec);
  }

  const pos = new THREE.Vector3();
  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const mat4 = new THREE.Matrix4();

  let treeInstancedMeshCount = 0;
  for (const [variant, list] of byVariant.entries()) {
    if (list.length === 0) continue;
    const prims = variantPrototypes.get(variant) || [];
    for (let pIdx = 0; pIdx < prims.length; pIdx++) {
      const { geometry, material } = prims[pIdx];
      const isLeaf = Boolean(material?.transparent);
      const inst = new THREE.InstancedMesh(geometry, material, list.length);
      inst.name = `instanced_tree_v${variant}_p${pIdx}`;
      inst.castShadow = true;
      inst.receiveShadow = !isLeaf;
      inst.userData.perfCategory = '樹';
      if (isLeaf) {
        inst.userData.glassLayer = 'leaves';
      }

      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        pos.fromArray(item.position);
        euler.set(0, -(Number(item.rotation_y_rad) || 0), 0);
        quat.setFromEuler(euler);
        scl.setScalar(Number(item.scale) || 1.0);
        mat4.compose(pos, quat, scl);
        inst.setMatrixAt(i, mat4);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      instancedTreesGroup.add(inst);
      treeInstancedMeshCount += 1;
    }
  }
  worldRoot.add(instancedTreesGroup);

  // 3. 192 台桌機與 LED 實例化（11 個桌機共用子網格 + 1 個帶 instanceColor 的 LED InstancedMesh）
  const desksStats = initDesksInstancing(worldRoot, markersJson.desks || []);

  // 4. 玻璃外罩（dome_）改用 MeshBasicMaterial，標記其餘靜態網格陰影與類別
  const domeShellMat = new THREE.MeshBasicMaterial({
    name: 'mat_dome_shell_basic',
    color: 0xd6f2ff,
    transparent: true,
    opacity: 0.06,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const domeRibMat = new THREE.MeshBasicMaterial({
    name: 'mat_dome_rib_basic',
    color: 0xf0f7ff,
  });

  let roofNode = null;
  const glbLightMarkers = [];

  worldRoot.traverse((obj) => {
    const nm = obj.name || '';
    if (nm === 'roof_cloud') roofNode = obj;
    if (nm.startsWith('light_')) glbLightMarkers.push(obj);
    if (!obj.isMesh) return;

    const ancestors = getAncestors(obj);
    const isDome = nm.startsWith('dome_') || ancestors.some((a) => a.startsWith('dome_'));
    const isFloorNav = nm.startsWith('floor_') || ancestors.some((a) => a.startsWith('floor_'));

    if (isFloorNav) {
      obj.visible = false;
      obj.castShadow = false;
      obj.receiveShadow = false;
      return;
    }

    if (isDome) {
      const isShell = nm === 'dome_glass_shell' || ancestors.includes('dome_glass_shell');
      obj.material = isShell ? domeShellMat : domeRibMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.userData.perfCategory = '玻璃';
      if (isShell) obj.userData.glassLayer = 'dome_shell';
      return;
    }

    if (!obj.isInstancedMesh) {
      const isGlassMat = obj.material?.name === 'mat_glass';
      const isLeafMat = obj.material?.name === 'mat_leaf_translucent';
      const noShadow = Boolean(obj.userData?.noShadow);
      // 玻璃不投射不透明陰影，避免遮蔽室內陽光
      obj.castShadow = !noShadow && !isGlassMat;
      obj.receiveShadow = !noShadow && !isGlassMat && !isLeafMat;
      obj.userData.perfCategory = classifyNodeCategory(obj, ancestors);
      if (isGlassMat) {
        obj.userData.glassLayer = classifyGlassLayer(obj, ancestors);
      } else if (isLeafMat) {
        obj.userData.glassLayer = 'leaves';
      }
    }
  });

  // 5. 掃描共用同一 (geometry, material) 且重複 >= 4 次的靜態網格，自動打包成 InstancedMesh
  const autoInstStats = autoInstanceRepeatedStaticMeshes(worldRoot, propNodesByName, 4);

  // 收集所有半透明圖層網格，依相機位於室內或室外動態更新 renderOrder 避免重疊閃爍或穿幫
  const layeredTransparents = [];
  worldRoot.traverse((obj) => {
    if (obj.isMesh && obj.userData?.glassLayer) {
      layeredTransparents.push(obj);
    }
  });

  const ORDER_OUTDOOR_CAM = {
    leaves: 1,
    interior_prop: 2,
    interior_arch: 3,
    outdoor_prop: 4,
    exterior_wall: 5,
    dome_shell: 6,
  };
  const ORDER_INDOOR_CAM = {
    dome_shell: 1,
    leaves: 2,
    outdoor_prop: 3,
    exterior_wall: 4,
    interior_arch: 5,
    interior_prop: 6,
  };
  let lastInsideState = null;

  function updateTransparentSortOrder(cameraPos) {
    const inside = isCameraInsideBuilding(cameraPos);
    if (inside === lastInsideState) return;
    lastInsideState = inside;
    const table = inside ? ORDER_INDOOR_CAM : ORDER_OUTDOOR_CAM;
    for (let i = 0; i < layeredTransparents.length; i++) {
      const m = layeredTransparents[i];
      m.renderOrder = table[m.userData.glassLayer] ?? 3;
    }
  }

  scene.add(worldRoot);

  // 6. 讀取 world_markers.json 並建立 ring_* / court_* 名稱索引（完整保留位置與尺寸資料）
  if (onProgress) onProgress(0.92, '初始化 8 盞光源池與標記索引...');

  const ringProps = Array.isArray(markersJson.ring_props) ? markersJson.ring_props : [];
  const courtProps = Array.isArray(markersJson.court_props) ? markersJson.court_props : [];
  const propsByName = new Map();
  for (const [nm, tr] of propTransformsByName.entries()) {
    propsByName.set(nm, { ...tr, sceneNode: propNodesByName.get(nm) || null });
  }
  for (const item of [...ringProps, ...courtProps]) {
    if (!item?.name) continue;
    const prev = propsByName.get(item.name) || {};
    propsByName.set(item.name, {
      ...prev,
      ...item,
      sceneNode: propNodesByName.get(item.name) || prev.sceneNode || null,
    });
  }

  const markersStore = {
    ringProps,
    courtProps,
    rawColliders: Array.isArray(markersJson.colliders) ? markersJson.colliders : [],
    propsByName,
    getPropByName: (name) => propsByName.get(name) || null,
    roof: {
      nodeName: roofNode ? roofNode.name : null,
      castShadow: roofNode?.userData?.castShadow ?? true,
      contourVerification: markersJson.contour_verification || null,
    },
    lights: Array.isArray(markersJson.lights) && markersJson.lights.length > 0
      ? markersJson.lights
      : glbLightMarkers.map((o) => ({
          name: o.name,
          position: [o.position.x, o.position.y, o.position.z],
          type: o.userData?.type || 'point',
          color: o.userData?.color || 'warm',
          intensity_hint: Number(o.userData?.intensity_hint) || 1.6,
          range: Number(o.userData?.range) || 24,
        })),
  };

  console.log('[world] world_markers.json 與實例化統計（未自動生成碰撞體）：', {
    ring_props: markersStore.ringProps.length,
    court_props: markersStore.courtProps.length,
    preserved_named_props: propsByName.size,
    roof: {
      node: markersStore.roof.nodeName,
      contour_points: markersStore.roof.contourVerification?.contour_vertex_count ?? 0,
      building_area_m2: markersStore.roof.contourVerification?.building_area_m2 ?? 0,
    },
    light_markers: markersStore.lights.length,
    tree_instanced_meshes: treeInstancedMeshCount,
    desk_instanced_meshes: desksStats.subpartInstancedMeshCount + desksStats.ledInstancedMeshCount,
    auto_instanced_prop_groups: autoInstStats.createdInstancedCount,
    auto_packed_static_meshes: autoInstStats.packedMeshCount,
  });

  // 7. 8 盞 PointLight 光源池 + 其餘 light_* 標記自發光小面片（預設 6300K 中性偏冷白光 #f6faff–#ffffff，暖色強度預設 0）
  const lightPoolGroup = new THREE.Group();
  lightPoolGroup.name = 'point_light_pool_group';
  const pointLightPool = [];
  for (let i = 0; i < MAX_POOL_LIGHTS; i++) {
    const pl = new THREE.PointLight(0xf8fbff, 0, 28, 1.6);
    pl.name = `pooled_point_light_${i + 1}`;
    pl.castShadow = false;
    pl.visible = false;
    lightPoolGroup.add(pl);
    pointLightPool.push(pl);
  }
  scene.add(lightPoolGroup);

  const lightItems = markersStore.lights;
  const padGeo = new THREE.CircleGeometry(0.22, 8);
  padGeo.rotateX(Math.PI * 0.5);
  const padMat = new THREE.MeshBasicMaterial({
    name: 'mat_light_marker_emissive_pad',
    color: 0xffffff,
    side: THREE.DoubleSide,
  });
  const lightPadsInstanced = new THREE.InstancedMesh(padGeo, padMat, Math.max(1, lightItems.length));
  lightPadsInstanced.name = 'light_markers_emissive_pads';
  lightPadsInstanced.castShadow = false;
  lightPadsInstanced.receiveShadow = false;
  lightPadsInstanced.frustumCulled = false;
  lightPadsInstanced.userData.perfCategory = '其他';

  const origWarmEmissive = new THREE.Color().setRGB(1.0, 0.80, 0.52, THREE.LinearSRGBColorSpace);
  const origCoolEmissive = new THREE.Color().setRGB(0.52, 0.87, 1.0, THREE.LinearSRGBColorSpace);
  const origOrangePad = new THREE.Color().setRGB(1.0, 0.56, 0.22, THREE.LinearSRGBColorSpace);
  const origSandPaving = new THREE.Color().setRGB(0.95, 0.93, 0.88, THREE.LinearSRGBColorSpace);
  const neutralSandPaving = new THREE.Color().setRGB(0.94, 0.96, 0.985, THREE.LinearSRGBColorSpace);
  const origTrunk = new THREE.Color().setRGB(0.93, 0.92, 0.89, THREE.LinearSRGBColorSpace);
  const neutralTrunk = new THREE.Color().setRGB(0.93, 0.95, 0.975, THREE.LinearSRGBColorSpace);

  const origWarmLight = new THREE.Color(0xffe2b0);
  const origCoolLight = new THREE.Color(0x88dfff);
  const neutralWarmLightBase = new THREE.Color(0xffffff); // #ffffff
  const neutralCoolLightBase = new THREE.Color(0xf4f8ff); // #f4f8ff

  const warmLightHex = new THREE.Color(0xf8fbff);
  const coolLightHex = new THREE.Color(0xf2f7ff);
  const warmPadColor = new THREE.Color(1.16, 1.19, 1.24);
  const coolPadColor = new THREE.Color(1.10, 1.17, 1.26);
  const _kTint = new THREE.Color();
  const _tmpColA = new THREE.Color();
  const _tmpColB = new THREE.Color();

  const baseMatrices = [];
  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < lightItems.length; i++) {
    const lm = lightItems[i];
    const [lx, ly, lz] = lm.position;
    const m = new THREE.Matrix4().makeTranslation(lx, ly, lz);
    baseMatrices.push(m);
    lightPadsInstanced.setMatrixAt(i, m);
    lightPadsInstanced.setColorAt(i, lm.color === 'warm' ? warmPadColor : coolPadColor);
  }
  lightPadsInstanced.instanceMatrix.needsUpdate = true;
  if (lightPadsInstanced.instanceColor) lightPadsInstanced.instanceColor.needsUpdate = true;
  scene.add(lightPadsInstanced);

  const lightingState = {
    colorTempK: 6300,
    warmthStrength: 0.0,
  };

  /**
   * 覆蓋場景燈光與 GLB 發光／暖調材質為中性偏冷白光（預設 6300K、暖色強度 0），支援 GUI 即時調整
   */
  function setWorldLightingStyle({ colorTempK, warmthStrength } = {}) {
    if (colorTempK !== undefined) {
      lightingState.colorTempK = THREE.MathUtils.clamp(Number(colorTempK) || 6300, 4500, 8000);
    }
    if (warmthStrength !== undefined) {
      lightingState.warmthStrength = THREE.MathUtils.clamp(Number(warmthStrength) || 0, 0, 1);
    }

    const w = lightingState.warmthStrength;
    kelvinToNeutralWhiteColor(lightingState.colorTempK, _kTint);

    // 1. PointLight 光源池與 light_* 自發光小面片（預設接近 #ffffff–#f4f8ff）
    warmLightHex.copy(neutralWarmLightBase).multiply(_kTint).lerp(origWarmLight, w);
    coolLightHex.copy(neutralCoolLightBase).multiply(_kTint).lerp(origCoolLight, w * 0.65);

    warmPadColor.copy(warmLightHex).multiplyScalar(THREE.MathUtils.lerp(1.18, 1.38, w));
    coolPadColor.copy(coolLightHex).multiplyScalar(THREE.MathUtils.lerp(1.18, 1.38, w));
    for (let i = 0; i < lightItems.length; i++) {
      lightPadsInstanced.setColorAt(i, lightItems[i].color === 'warm' ? warmPadColor : coolPadColor);
    }
    if (lightPadsInstanced.instanceColor) lightPadsInstanced.instanceColor.needsUpdate = true;

    // 2. 吊燈、路燈、地燈與暖色燈帶 (mat_em_warm)：覆蓋為清透中性白光並抑制過度黃色泛光
    _tmpColA.setRGB(0.97, 0.985, 1.0, THREE.SRGBColorSpace).multiply(_kTint).lerp(origWarmEmissive, w);
    for (const m of emWarmMaterials) {
      if (m.color) m.color.copy(_tmpColA);
      if (m.emissive) m.emissive.copy(_tmpColA);
      if ('emissiveIntensity' in m) m.emissiveIntensity = THREE.MathUtils.lerp(2.15, 3.8, w);
      m.needsUpdate = true;
    }

    // 3. 大廳中央圓盤 (mat_orange_pad)：預設改為柔和冷白，隨暖色強度可恢復橘光
    _tmpColB.setRGB(0.94, 0.97, 1.0, THREE.SRGBColorSpace).multiply(_kTint).lerp(origOrangePad, w);
    for (const m of orangePadMaterials) {
      if (m.color) m.color.copy(_tmpColB);
      if (m.emissive) m.emissive.copy(_tmpColB);
      if ('emissiveIntensity' in m) m.emissiveIntensity = THREE.MathUtils.lerp(1.05, 1.4, w);
      m.needsUpdate = true;
    }

    // 4. 冷光燈帶／全息柱頂環 (mat_em_cool)：收斂高飽和青藍為清冷白光 (#eaf4ff)
    _tmpColA.setRGB(0.91, 0.96, 1.0, THREE.SRGBColorSpace).multiply(_kTint).lerp(origCoolEmissive, 0.18 + 0.82 * w);
    for (const m of emCoolMaterials) {
      if (m.color) m.color.copy(_tmpColA);
      if (m.emissive) m.emissive.copy(_tmpColA);
      if ('emissiveIntensity' in m) m.emissiveIntensity = THREE.MathUtils.lerp(2.35, 4.2, w);
      m.needsUpdate = true;
    }

    // 5. 原 mat_alba_sign 物件（_hub_interior_signs、_lobe1..6_int_sign、_outdoor_signs、ring_sign_1..7 標頭帶）：
    //    覆蓋為無文字、無藍底、無漸層之淺白至極淺灰（#f4f8ff–#e8eef5）均勻發光材質，並跟隨燈光色溫滑桿
    _tmpColA.setRGB(0.928, 0.952, 0.982, THREE.SRGBColorSpace).multiply(_kTint);
    if (w > 0) {
      _tmpColB.setRGB(0.955, 0.935, 0.895, THREE.SRGBColorSpace);
      _tmpColA.lerp(_tmpColB, w * 0.55);
    }
    for (const m of albaSignMaterials) {
      if (m.color) m.color.copy(_tmpColA);
      if (m.emissive) m.emissive.copy(_tmpColA);
      if ('emissiveIntensity' in m) m.emissiveIntensity = 0.68;
      m.needsUpdate = true;
    }

    // 6. 凹口花園暖米色鋪面與樹幹微調為中性冷白底
    _tmpColA.copy(neutralSandPaving).lerp(origSandPaving, w);
    for (const m of sandPavingMaterials) {
      if (m.color) m.color.copy(_tmpColA);
    }
    _tmpColB.copy(neutralTrunk).lerp(origTrunk, w);
    for (const m of trunkMaterials) {
      if (m.color) m.color.copy(_tmpColB);
    }
  }

  setWorldLightingStyle({ colorTempK: 6300, warmthStrength: 0.0 });

  const distSlots = lightItems.map((_, idx) => ({ idx, d2: 0 }));
  const activeSet = new Set();

  function updateLightPool(cameraPos, activeCount, nightFactor = 0) {
    const poolN = Math.max(0, Math.min(MAX_POOL_LIGHTS, activeCount, lightItems.length));

    for (let i = 0; i < lightItems.length; i++) {
      const p = lightItems[i].position;
      const dx = p[0] - cameraPos.x;
      const dy = p[1] - cameraPos.y;
      const dz = p[2] - cameraPos.z;
      distSlots[i].idx = i;
      distSlots[i].d2 = dx * dx + dy * dy + dz * dz;
    }
    distSlots.sort((a, b) => a.d2 - b.d2);

    activeSet.clear();
    const intensityScale = THREE.MathUtils.lerp(4.5, 16.0, nightFactor);

    for (let k = 0; k < MAX_POOL_LIGHTS; k++) {
      const pl = pointLightPool[k];
      if (k < poolN) {
        const markerIdx = distSlots[k].idx;
        activeSet.add(markerIdx);
        const lm = lightItems[markerIdx];
        pl.visible = true;
        pl.position.set(lm.position[0], lm.position[1], lm.position[2]);
        pl.color.copy(lm.color === 'warm' ? warmLightHex : coolLightHex);
        pl.distance = Number(lm.range) || 28;
        pl.intensity = (Number(lm.intensity_hint) || 1.6) * intensityScale;
      } else {
        pl.visible = false;
        pl.intensity = 0;
      }
    }

    for (let i = 0; i < lightItems.length; i++) {
      lightPadsInstanced.setMatrixAt(i, activeSet.has(i) ? zeroMatrix : baseMatrices[i]);
    }
    lightPadsInstanced.instanceMatrix.needsUpdate = true;

    const ribShade = THREE.MathUtils.lerp(0.98, 0.44, nightFactor);
    domeRibMat.color.setRGB(ribShade * 0.97, ribShade * 0.985, ribShade);
  }

  const memBreakdown = computeGeometryBreakdownBytes(worldRoot);
  const heapAfter = performance.memory ? performance.memory.usedJSHeapSize : null;
  const heapDeltaMB =
    heapBefore !== null && heapAfter !== null
      ? Math.max(0, (heapAfter - heapBefore) / (1024 * 1024))
      : null;

  if (onProgress) onProgress(1.0, '載入完成！');

  return {
    worldRoot,
    markersStore,
    lightingState,
    setWorldLightingStyle,
    updateLightPool,
    updateTransparentSortOrder,
    setGlassOpacity,
    warnings,
    instancingSummary: {
      desksStats,
      autoInstStats,
      treeInstancedMeshCount,
    },
    loadStats: {
      glbLoadMs,
      geometryMB: memBreakdown.geometryBytes / (1024 * 1024),
      textureMB: memBreakdown.textureBytes / (1024 * 1024),
      estimatedGpuMemoryMB: memBreakdown.totalBytes / (1024 * 1024),
      jsHeapUsedMB: heapAfter !== null ? heapAfter / (1024 * 1024) : null,
      jsHeapDeltaMB: heapDeltaMB,
      geoByCategoryMB: memBreakdown.geoByCategoryMB,
      instanceBuffersMB: memBreakdown.instanceBuffersMB,
      embeddedTexturesList: memBreakdown.embeddedTexturesList,
    },
  };
}
