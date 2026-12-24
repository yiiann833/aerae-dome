// ==================== src/debugViz.js：精靈停留位置熱度圖（俯視）與選取精靈當日路徑視覺化 ====================
import * as THREE from 'three';

const MAX_TRAIL_VERTS = 1024;
const MAX_STOP_PINS = 48;

function sampleHeatColorRGBA(normVal) {
  // normVal ∈ [0, 1]：0 為全透明，低密度為冰青藍、中密度為翠綠／暖金、高密度為珊瑚紅白亮點
  if (normVal <= 0.015) return [0, 0, 0, 0];
  const t = Math.pow(Math.min(1, normVal), 0.58);
  let r = 0;
  let g = 0;
  let b = 0;
  if (t < 0.33) {
    const u = t / 0.33;
    r = Math.round(20 + 16 * u);
    g = Math.round(135 + 95 * u);
    b = Math.round(235 - 25 * u);
  } else if (t < 0.68) {
    const u = (t - 0.33) / 0.35;
    r = Math.round(36 + 214 * u);
    g = Math.round(230 - 20 * u);
    b = Math.round(210 - 165 * u);
  } else {
    const u = (t - 0.68) / 0.32;
    r = Math.round(250 + 5 * u);
    g = Math.round(210 - 125 * u);
    b = Math.round(45 + 75 * u);
  }
  const a = Math.round(Math.min(238, 65 + 178 * t));
  return [r, g, b, a];
}

export function createDebugVisualizations(scene, { onJumpTopDown, onClearHeatmap } = {}) {
  const root = new THREE.Group();
  root.name = 'sim_diversity_debug_viz_root';
  scene.add(root);

  // ==================== 1. 3D 俯視停留熱度圖平面 + 右下角俯視圓盤熱度圖 HUD ====================
  const heatTexSize = 256;
  const heatCanvas3D = document.createElement('canvas');
  heatCanvas3D.width = heatTexSize;
  heatCanvas3D.height = heatTexSize;
  const heatCtx3D = heatCanvas3D.getContext('2d');
  const heatImgData = heatCtx3D.createImageData(heatTexSize, heatTexSize);

  const heatTexture = new THREE.CanvasTexture(heatCanvas3D);
  heatTexture.colorSpace = THREE.SRGBColorSpace;
  heatTexture.minFilter = THREE.LinearFilter;
  heatTexture.magFilter = THREE.LinearFilter;

  const heatPlaneGeo = new THREE.PlaneGeometry(256, 256);
  heatPlaneGeo.rotateX(-Math.PI * 0.5);
  const heatPlaneMat = new THREE.MeshBasicMaterial({
    name: 'mat_dwell_heatmap_plane',
    map: heatTexture,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const heatPlaneMesh = new THREE.Mesh(heatPlaneGeo, heatPlaneMat);
  heatPlaneMesh.name = 'dwell_heatmap_ground_overlay';
  heatPlaneMesh.position.set(0, 0.16, 0);
  heatPlaneMesh.renderOrder = 6;
  heatPlaneMesh.visible = false;
  heatPlaneMesh.userData.perfCategory = '其他';
  root.add(heatPlaneMesh);

  // 2D 俯視熱度圖面板（清透淺色中性風格，無藍色底）
  const hudWrap = document.createElement('div');
  hudWrap.id = 'dwell-heatmap-hud';
  hudWrap.style.cssText = `
    position: fixed;
    right: 16px;
    bottom: 66px;
    z-index: 33;
    width: 232px;
    padding: 9px 11px 10px;
    border-radius: 12px;
    background: rgba(250, 250, 252, 0.88);
    border: 1px solid rgba(24, 24, 27, 0.12);
    backdrop-filter: blur(14px);
    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.12);
    color: #27272a;
    font-size: 11.5px;
    display: none;
    flex-direction: column;
    gap: 6px;
    user-select: none;
  `;
  hudWrap.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;">
      <strong style="font-size:12px;color:#18181b;">停留位置熱度圖（俯視）</strong>
      <span id="heat-hud-samples" style="font-family:ui-monospace,monospace;font-size:10.5px;color:#71717a;">0 筆</span>
    </div>
    <canvas id="heat-hud-canvas" width="210" height="210" style="width:210px;height:210px;border-radius:8px;background:#18181b;border:1px solid rgba(24,24,27,0.14);"></canvas>
    <div style="display:flex;align-items:center;justify-content:space-between;font-size:10px;color:#52525b;">
      <span>低</span>
      <div style="flex:1;height:6px;margin:0 6px;border-radius:3px;background:linear-gradient(90deg,#1487eb,#24e6d2,#facc15,#fb7185);"></div>
      <span>高停留</span>
    </div>
    <div style="display:flex;gap:5px;">
      <button type="button" id="heat-btn-topcam" style="flex:1;padding:4px 6px;border-radius:6px;border:1px solid rgba(24,24,27,0.15);background:rgba(255,255,255,0.85);color:#18181b;font-size:11px;font-weight:500;cursor:pointer;">俯視鏡頭</button>
      <button type="button" id="heat-btn-clear" style="padding:4px 8px;border-radius:6px;border:1px solid rgba(24,24,27,0.15);background:rgba(255,255,255,0.85);color:#18181b;font-size:11px;font-weight:500;cursor:pointer;">清空</button>
    </div>
  `;
  ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel'].forEach((ev) => {
    hudWrap.addEventListener(ev, (e) => e.stopPropagation());
  });
  document.body.appendChild(hudWrap);

  const hudCanvas = hudWrap.querySelector('#heat-hud-canvas');
  const hudCtx = hudCanvas.getContext('2d');
  const hudSamplesEl = hudWrap.querySelector('#heat-hud-samples');
  hudWrap.querySelector('#heat-btn-topcam').addEventListener('click', () => onJumpTopDown?.());
  hudWrap.querySelector('#heat-btn-clear').addEventListener('click', () => onClearHeatmap?.());

  // ==================== 2. 選取精靈當日路線、停留節點與目前目標 3D 顯示 ====================
  // 採用「實體遮擋 + 屋頂半透視 X-ray 雙層線條 + 3D 圓柱路徑管段（InstancedMesh 單一 draw call）」，
  // 在白光淺色建築與遠近視角下都能清楚辨識完整當日室內外軌跡與目標！
  const pathGroup = new THREE.Group();
  pathGroup.name = 'selected_fairy_day_path_group';
  root.add(pathGroup);

  // (a1) 今日已飛過軌跡 — 3D 亮藍圓柱管段 InstancedMesh (1 draw call，具真實粗細不怕高解析度細線消失)
  const segCylGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, false);
  segCylGeo.translate(0, 0.5, 0);
  segCylGeo.rotateX(Math.PI * 0.5); // 使 +Z 對齊線段方向 (0 -> length)

  const traveledTubeMat = new THREE.MeshBasicMaterial({
    color: 0x0284c7,
    transparent: true,
    opacity: 0.92,
  });
  const traveledTubes = new THREE.InstancedMesh(segCylGeo, traveledTubeMat, MAX_TRAIL_VERTS);
  traveledTubes.count = 0;
  traveledTubes.frustumCulled = false;
  traveledTubes.renderOrder = 14;
  traveledTubes.userData.perfCategory = '其他';
  pathGroup.add(traveledTubes);

  // (a2) 今日已飛過軌跡 — 穿牆半透視輔助細線（讓室內走廊與垂直井段隔著屋頂仍清晰可見）
  const traveledPosArr = new Float32Array(MAX_TRAIL_VERTS * 3);
  const traveledGeo = new THREE.BufferGeometry();
  const traveledAttr = new THREE.BufferAttribute(traveledPosArr, 3);
  traveledAttr.setUsage(THREE.DynamicDrawUsage);
  traveledGeo.setAttribute('position', traveledAttr);
  traveledGeo.setDrawRange(0, 0);
  const traveledMat = new THREE.LineBasicMaterial({
    color: 0x0ea5e9,
    transparent: true,
    opacity: 0.65,
    depthTest: false,
  });
  const traveledLine = new THREE.Line(traveledGeo, traveledMat);
  traveledLine.frustumCulled = false;
  traveledLine.renderOrder = 18;
  pathGroup.add(traveledLine);

  // (b1) 目前進行中規劃路線至目標點 — 3D 琥珀橘金管段 InstancedMesh (1 draw call)
  const activeTubeMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.95,
  });
  const activeTubes = new THREE.InstancedMesh(segCylGeo, activeTubeMat, MAX_TRAIL_VERTS);
  activeTubes.count = 0;
  activeTubes.frustumCulled = false;
  activeTubes.renderOrder = 15;
  activeTubes.userData.perfCategory = '其他';
  pathGroup.add(activeTubes);

  // (b2) 目前進行中規劃路線 — 穿牆半透視輔助線
  const activeRoutePosArr = new Float32Array(MAX_TRAIL_VERTS * 3);
  const activeRouteGeo = new THREE.BufferGeometry();
  const activeRouteAttr = new THREE.BufferAttribute(activeRoutePosArr, 3);
  activeRouteAttr.setUsage(THREE.DynamicDrawUsage);
  activeRouteGeo.setAttribute('position', activeRouteAttr);
  activeRouteGeo.setDrawRange(0, 0);
  const activeRouteMat = new THREE.LineBasicMaterial({
    color: 0xd97706,
    transparent: true,
    opacity: 0.72,
    depthTest: false,
  });
  const activeRouteLine = new THREE.Line(activeRouteGeo, activeRouteMat);
  activeRouteLine.frustumCulled = false;
  activeRouteLine.renderOrder = 19;
  pathGroup.add(activeRouteLine);

  // (c) 今日造訪停留節點標記（翠綠八面體 InstancedMesh，僅 1 個 draw call）
  const stopPinGeo = new THREE.OctahedronGeometry(0.42, 0);
  const stopPinMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0.94,
    depthTest: false,
  });
  const stopPinsInst = new THREE.InstancedMesh(stopPinGeo, stopPinMat, MAX_STOP_PINS);
  stopPinsInst.count = 0;
  stopPinsInst.frustumCulled = false;
  stopPinsInst.renderOrder = 20;
  stopPinsInst.userData.perfCategory = '其他';
  pathGroup.add(stopPinsInst);

  // (d) 目前目標地面光環 + 垂直光柱標記
  const targetMarker = new THREE.Group();
  const tgtRingGeo = new THREE.RingGeometry(0.62, 0.98, 32);
  tgtRingGeo.rotateX(-Math.PI * 0.5);
  const tgtRingMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthTest: false,
  });
  const tgtRingMesh = new THREE.Mesh(tgtRingGeo, tgtRingMat);
  const tgtStemGeo = new THREE.CylinderGeometry(0.08, 0.08, 2.8, 8);
  tgtStemGeo.translate(0, 1.4, 0);
  const tgtStemMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.85,
    depthTest: false,
  });
  const tgtStemMesh = new THREE.Mesh(tgtStemGeo, tgtStemMat);
  targetMarker.add(tgtRingMesh, tgtStemMesh);
  targetMarker.visible = false;
  targetMarker.renderOrder = 21;
  pathGroup.add(targetMarker);

  // (e) 選取精靈腳下辨識光圈
  const selHaloGeo = new THREE.RingGeometry(0.48, 0.76, 28);
  selHaloGeo.rotateX(-Math.PI * 0.5);
  const selHaloMat = new THREE.MeshBasicMaterial({
    color: 0x0284c7,
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthTest: false,
  });
  const selHaloMesh = new THREE.Mesh(selHaloGeo, selHaloMat);
  selHaloMesh.visible = false;
  selHaloMesh.renderOrder = 21;
  pathGroup.add(selHaloMesh);

  // ==================== 3. 選取桌機 3D 邊框與光圈標示 ====================
  const deskSelGroup = new THREE.Group();
  deskSelGroup.name = 'selected_desk_highlight_group';
  deskSelGroup.visible = false;
  const deskRingGeo = new THREE.RingGeometry(0.72, 0.86, 32);
  deskRingGeo.rotateX(-Math.PI * 0.5);
  const deskRingMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0.90,
    side: THREE.DoubleSide,
    depthTest: false,
  });
  const deskRingMesh = new THREE.Mesh(deskRingGeo, deskRingMat);
  const deskBoxEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.30, 1.24, 0.72));
  deskBoxEdges.translate(0, 0.62, 0);
  const deskBoxLine = new THREE.LineSegments(
    deskBoxEdges,
    new THREE.LineBasicMaterial({
      color: 0x059669,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    })
  );
  deskSelGroup.add(deskRingMesh, deskBoxLine);
  deskSelGroup.renderOrder = 21;
  root.add(deskSelGroup);

  let lastHeatmapPaintSec = -10;
  const _tmpMat4 = new THREE.Matrix4();
  const _tmpPos = new THREE.Vector3();
  const _tmpQuat = new THREE.Quaternion();
  const _tmpScale = new THREE.Vector3(1, 1, 1);

  function rebuildHeatmapCanvases(heatData) {
    if (!heatData || !heatData.grid) return;
    const res = heatData.gridRes || 128;
    const grid = heatData.grid;

    // 3x3 輕量平滑核讓停留點熱區在俯視圖中清晰可辨
    const blurred = new Float32Array(res * res);
    let maxVal = 0;
    for (let gz = 0; gz < res; gz++) {
      for (let gx = 0; gx < res; gx++) {
        let acc = 0;
        for (let dz = -1; dz <= 1; dz++) {
          const nz = gz + dz;
          if (nz < 0 || nz >= res) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= res) continue;
            const w = dx === 0 && dz === 0 ? 4.0 : Math.abs(dx) + Math.abs(dz) === 1 ? 2.0 : 1.0;
            acc += grid[nz * res + nx] * w;
          }
        }
        const v = acc / 16.0;
        blurred[gz * res + gx] = v;
        if (v > maxVal) maxVal = v;
      }
    }

    const denom = Math.max(1e-6, Math.log1p(maxVal));
    const data = heatImgData.data;

    for (let py = 0; py < heatTexSize; py++) {
      const gz = Math.min(res - 1, Math.floor((py / heatTexSize) * res));
      for (let px = 0; px < heatTexSize; px++) {
        const gx = Math.min(res - 1, Math.floor((px / heatTexSize) * res));
        const raw = blurred[gz * res + gx];
        const norm = raw > 0.02 ? Math.log1p(raw) / denom : 0;
        const [r, g, b, a] = sampleHeatColorRGBA(norm);
        const idx = (py * heatTexSize + px) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = a;
      }
    }
    heatCtx3D.putImageData(heatImgData, 0, 0);
    heatTexture.needsUpdate = true;

    // 繪製右下角 216x216 俯視結構熱度圖
    const cw = hudCanvas.width;
    const ch = hudCanvas.height;
    const cx = cw * 0.5;
    const cy = ch * 0.5;
    const mToPx = (cw * 0.5) / (heatData.halfExtentM || 128.0);

    hudCtx.clearRect(0, 0, cw, ch);
    hudCtx.fillStyle = '#0b0d12';
    hudCtx.fillRect(0, 0, cw, ch);

    // 世界輪廓參考線（外罩 r=125m、環城步道 r=117.5m、6 座花瓣中庭 r=79m、中央大廳 r=36m）
    hudCtx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    hudCtx.lineWidth = 1;
    for (const rM of [125.0, 117.5, 42.0]) {
      hudCtx.beginPath();
      hudCtx.arc(cx, cy, rM * mToPx, 0, Math.PI * 2);
      hudCtx.stroke();
    }

    // 6 個高一層戶外中庭圓盤與 6 座花瓣屋軸心參考
    for (let k = 0; k < 6; k++) {
      const courtPhi = (k * Math.PI) / 3;
      const courtX = cx + Math.sin(courtPhi) * 79.0 * mToPx;
      const courtY = cy - Math.cos(courtPhi) * 79.0 * mToPx;
      hudCtx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      hudCtx.beginPath();
      hudCtx.arc(courtX, courtY, 14.0 * mToPx, 0, Math.PI * 2);
      hudCtx.stroke();

      const lobePhi = ((30 + k * 60) * Math.PI) / 180;
      const lobeX = cx + Math.sin(lobePhi) * 56.0 * mToPx;
      const lobeY = cy - Math.cos(lobePhi) * 56.0 * mToPx;
      hudCtx.strokeStyle = 'rgba(226, 232, 240, 0.18)';
      hudCtx.beginPath();
      hudCtx.arc(lobeX, lobeY, 19.0 * mToPx, 0, Math.PI * 2);
      hudCtx.stroke();
    }

    hudCtx.drawImage(heatCanvas3D, 0, 0, cw, ch);
    hudSamplesEl.textContent = `${(heatData.totalSamples || 0).toLocaleString()} 筆`;
  }

  const _segStart = new THREE.Vector3();
  const _segEnd = new THREE.Vector3();
  const _segDir = new THREE.Vector3();
  const _zUnit = new THREE.Vector3(0, 0, 1);

  function fillTubeInstancedMesh(instMesh, flatPositions, vertCount, radiusM) {
    if (vertCount < 2) {
      instMesh.count = 0;
      instMesh.visible = false;
      return;
    }
    let segOut = 0;
    for (let i = 0; i < vertCount - 1 && segOut < MAX_TRAIL_VERTS; i++) {
      _segStart.set(flatPositions[i * 3], flatPositions[i * 3 + 1], flatPositions[i * 3 + 2]);
      _segEnd.set(flatPositions[(i + 1) * 3], flatPositions[(i + 1) * 3 + 1], flatPositions[(i + 1) * 3 + 2]);
      _segDir.subVectors(_segEnd, _segStart);
      const len = _segDir.length();
      if (len < 1e-3) continue;
      _segDir.divideScalar(len);
      _tmpQuat.setFromUnitVectors(_zUnit, _segDir);
      _tmpScale.set(radiusM, radiusM, len);
      _tmpMat4.compose(_segStart, _tmpQuat, _tmpScale);
      instMesh.setMatrixAt(segOut, _tmpMat4);
      segOut += 1;
    }
    instMesh.count = segOut;
    instMesh.visible = segOut > 0;
    if (segOut > 0) instMesh.instanceMatrix.needsUpdate = true;
  }

  function update(
    nowSec,
    sim,
    selectedFairyId,
    {
      selectedDeskRecord = null,
      showHeatmap = false,
      showSelectedPath = false,
      displayScale = 8.0,
      getFairyDisplayPos = null,
    } = {}
  ) {
    // 0. 選取桌機高亮框更新（納入「顯示除錯線」開關，預設關閉）
    if (showSelectedPath && selectedDeskRecord && selectedDeskRecord.position) {
      deskSelGroup.visible = true;
      deskSelGroup.position.set(
        selectedDeskRecord.position.x,
        selectedDeskRecord.position.y + 0.02,
        selectedDeskRecord.position.z
      );
      if (selectedDeskRecord.quaternion) {
        deskSelGroup.quaternion.copy(selectedDeskRecord.quaternion);
      }
      const dPulse = 1.0 + 0.06 * Math.sin(nowSec * 4.2);
      deskRingMesh.scale.setScalar(dPulse);
    } else {
      deskSelGroup.visible = false;
    }
    // 1. 熱度圖更新（每 0.45 秒重繪一次貼圖，零每幀負擔）
    heatPlaneMesh.visible = Boolean(showHeatmap && sim);
    hudWrap.style.display = showHeatmap && sim ? 'flex' : 'none';
    if (showHeatmap && sim && nowSec - lastHeatmapPaintSec >= 0.45) {
      lastHeatmapPaintSec = nowSec;
      const divTel = sim.getDiversityTelemetry?.();
      if (divTel?.heatmap) {
        rebuildHeatmapCanvases(divTel.heatmap);
      }
    }

    // 2. 選取精靈當日路徑與目標顯示
    if (!showSelectedPath || !sim || !selectedFairyId) {
      pathGroup.visible = false;
      return;
    }

    const detail = sim.getFairyDetail(selectedFairyId);
    if (!detail) {
      pathGroup.visible = false;
      return;
    }
    pathGroup.visible = true;

    const livePos = getFairyDisplayPos?.(detail.id) || detail.pos;

    // 2a. 今日已飛過路徑
    const trail = detail.todayTrail || [];
    const trailCount = Math.min(MAX_TRAIL_VERTS - 1, trail.length);
    let vIdx = 0;
    for (let i = 0; i < trailCount; i++) {
      const p = trail[trail.length - trailCount + i];
      traveledPosArr[vIdx * 3] = p.x;
      traveledPosArr[vIdx * 3 + 1] = p.y + 0.04;
      traveledPosArr[vIdx * 3 + 2] = p.z;
      vIdx += 1;
    }
    if (livePos && vIdx < MAX_TRAIL_VERTS) {
      traveledPosArr[vIdx * 3] = livePos.x;
      traveledPosArr[vIdx * 3 + 1] = livePos.y + 0.04;
      traveledPosArr[vIdx * 3 + 2] = livePos.z;
      vIdx += 1;
    }
    traveledGeo.setDrawRange(0, vIdx >= 2 ? vIdx : 0);
    if (vIdx >= 2) traveledAttr.needsUpdate = true;
    fillTubeInstancedMesh(traveledTubes, traveledPosArr, vIdx, 0.085);

    // 2b. 目前進行中路線與目標
    let rIdx = 0;
    const actRoute = detail.navActiveRoute;
    if (actRoute && Array.isArray(actRoute.points3D) && actRoute.points3D.length >= 2) {
      if (livePos) {
        activeRoutePosArr[0] = livePos.x;
        activeRoutePosArr[1] = livePos.y + 0.05;
        activeRoutePosArr[2] = livePos.z;
        rIdx = 1;
      }
      const startSeg = Math.max(0, Math.min(actRoute.points3D.length - 1, (detail.navSegIndex || 0) + 1));
      for (let i = startSeg; i < actRoute.points3D.length && rIdx < MAX_TRAIL_VERTS; i++) {
        const p = actRoute.points3D[i];
        activeRoutePosArr[rIdx * 3] = p.x;
        activeRoutePosArr[rIdx * 3 + 1] = p.y + 0.05;
        activeRoutePosArr[rIdx * 3 + 2] = p.z;
        rIdx += 1;
      }
    } else if (detail.currentGoalInfo?.pos && livePos) {
      activeRoutePosArr[0] = livePos.x;
      activeRoutePosArr[1] = livePos.y + 0.05;
      activeRoutePosArr[2] = livePos.z;
      activeRoutePosArr[3] = detail.currentGoalInfo.pos.x;
      activeRoutePosArr[4] = detail.currentGoalInfo.pos.y + 0.05;
      activeRoutePosArr[5] = detail.currentGoalInfo.pos.z;
      rIdx = 2;
    }
    activeRouteGeo.setDrawRange(0, rIdx >= 2 ? rIdx : 0);
    if (rIdx >= 2) activeRouteAttr.needsUpdate = true;
    fillTubeInstancedMesh(activeTubes, activeRoutePosArr, rIdx, 0.105);

    // 2c. 今日已停留節點
    const stops = detail.todayVisitedStops || [];
    const pinN = Math.min(MAX_STOP_PINS, stops.length);
    stopPinsInst.count = pinN;
    stopPinsInst.visible = pinN > 0;
    if (pinN > 0) {
      _tmpQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), nowSec * 1.4);
      _tmpScale.setScalar(1.0);
      for (let i = 0; i < pinN; i++) {
        const stp = stops[stops.length - pinN + i];
        _tmpPos.set(stp.pos.x, stp.pos.y + 0.22, stp.pos.z);
        _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
        stopPinsInst.setMatrixAt(i, _tmpMat4);
      }
      stopPinsInst.instanceMatrix.needsUpdate = true;
    }

    // 2d. 目標光環脈動
    const gPos = detail.currentGoalInfo?.pos;
    if (gPos) {
      targetMarker.visible = true;
      targetMarker.position.set(gPos.x, gPos.y + 0.03, gPos.z);
      const pulse = 1.0 + 0.22 * Math.sin(nowSec * 4.2);
      tgtRingMesh.scale.setScalar(pulse);
    } else {
      targetMarker.visible = false;
    }

    // 2e. 選取精靈辨識光圈
    if (livePos) {
      selHaloMesh.visible = true;
      const haloScale = Math.max(0.75, displayScale * 0.14) * (1.0 + 0.08 * Math.sin(nowSec * 5.0));
      selHaloMesh.position.set(livePos.x, livePos.y + 0.02, livePos.z);
      selHaloMesh.scale.setScalar(haloScale);
    } else {
      selHaloMesh.visible = false;
    }
  }

  return {
    root,
    hudWrap,
    update,
    forceRefreshHeatmap: (sim) => {
      lastHeatmapPaintSec = -10;
      const divTel = sim?.getDiversityTelemetry?.();
      if (divTel?.heatmap) rebuildHeatmapCanvases(divTel.heatmap);
    },
  };
}
