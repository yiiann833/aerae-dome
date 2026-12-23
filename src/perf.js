import * as THREE from 'three';
import { QUALITY_PRESETS } from './quality.js';

export const CATEGORY_ORDER = ['建築', '室內', '桌機', '樹', '玻璃', '其他'];

export function createPerfMonitor({ renderer, scene, camera, composer, bloomPass, sunLight, getContextInfo }) {
  const elHud = document.getElementById('perf-hud');
  const elHudHeader = document.getElementById('hud-header-toggle');
  const elHudArrow = document.getElementById('hud-collapse-arrow');
  const elFps = document.getElementById('hud-fps');
  const elMs = document.getElementById('hud-ms');
  const elSimMs = document.getElementById('hud-sim-ms');
  const elDispMs = document.getElementById('hud-disp-ms');
  const elCalls = document.getElementById('hud-calls');
  const elTris = document.getElementById('hud-tris');
  const elGeos = document.getElementById('hud-geos');
  const elTexs = document.getElementById('hud-texs');
  const elFairies = document.getElementById('hud-fairies');
  const elQual = document.getElementById('hud-quality-tag');
  const elMeta = document.getElementById('hud-meta');
  const elSnapPanel = document.getElementById('snapshot-panel');
  const elSnapText = document.getElementById('snapshot-text');
  const btnCopy = document.getElementById('btn-copy-snap');
  const btnClose = document.getElementById('btn-close-snap');

  if (elHud && elHudHeader) {
    elHudHeader.addEventListener('click', () => {
      const collapsed = elHud.classList.toggle('collapsed');
      if (elHudArrow) elHudArrow.textContent = collapsed ? '▾' : '▴';
    });
  }

  let frameCount = 0;
  let accumMs = 0;
  let accumSimMs = 0;
  let maxSimMsInWindow = 0;
  let accumDispMs = 0;
  let maxDispMsInWindow = 0;
  let lastHudUpdate = performance.now();
  let lastFrameStamp = performance.now();

  const latest = {
    fps: 0,
    frameTimeMs: 0,
    simTickMs: 0,
    simTickMaxMs: 0,
    dispUpdateMs: 0,
    dispUpdateMaxMs: 0,
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
  };

  let worldLoadStats = {
    glbLoadMs: 0,
    geometryMB: 0,
    textureMB: 0,
    estimatedGpuMemoryMB: 0,
    jsHeapUsedMB: null,
    geoByCategoryMB: {},
    instanceBuffersMB: 0,
    embeddedTexturesList: [],
  };

  if (btnClose) {
    btnClose.addEventListener('click', () => {
      elSnapPanel.classList.remove('visible');
    });
  }
  if (btnCopy) {
    btnCopy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(elSnapText.textContent || '');
        btnCopy.textContent = '已複製！';
        setTimeout(() => { btnCopy.textContent = '複製'; }, 1400);
      } catch (_) {
        btnCopy.textContent = '請手動全選複製';
        setTimeout(() => { btnCopy.textContent = '複製'; }, 1600);
      }
    });
  }

  function setWorldLoadStats(stats) {
    worldLoadStats = { ...worldLoadStats, ...stats };
  }

  function endFrame(now, simTickMs = 0, dispUpdateMs = 0) {
    const dtMs = Math.max(0.01, now - lastFrameStamp);
    lastFrameStamp = now;

    frameCount += 1;
    accumMs += dtMs;
    const sMs = Math.max(0, Number(simTickMs) || 0);
    const dMs = Math.max(0, Number(dispUpdateMs) || 0);
    accumSimMs += sMs;
    if (sMs > maxSimMsInWindow) maxSimMsInWindow = sMs;
    accumDispMs += dMs;
    if (dMs > maxDispMsInWindow) maxDispMsInWindow = dMs;

    latest.drawCalls = renderer.info.render.calls;
    latest.triangles = renderer.info.render.triangles;
    latest.geometries = renderer.info.memory.geometries;
    latest.textures = renderer.info.memory.textures;

    const elapsed = now - lastHudUpdate;
    if (elapsed >= 250) {
      latest.fps = (frameCount * 1000) / elapsed;
      latest.frameTimeMs = accumMs / frameCount;
      latest.simTickMs = accumSimMs / frameCount;
      latest.simTickMaxMs = maxSimMsInWindow;
      latest.dispUpdateMs = accumDispMs / frameCount;
      latest.dispUpdateMaxMs = maxDispMsInWindow;
      frameCount = 0;
      accumMs = 0;
      accumSimMs = 0;
      maxSimMsInWindow = 0;
      accumDispMs = 0;
      maxDispMsInWindow = 0;
      lastHudUpdate = now;
      renderHud();
    }
  }

  function renderHud() {
    const ctx = getContextInfo();
    const qLabel = QUALITY_PRESETS[ctx.qualityPreset]?.label || ctx.qualityPreset;
    if (elQual) elQual.textContent = `品質: ${qLabel}`;
    if (elFps) elFps.textContent = latest.fps.toFixed(1);
    if (elMs) elMs.textContent = `${latest.frameTimeMs.toFixed(2)} ms`;
    if (elSimMs) elSimMs.textContent = `${latest.simTickMs.toFixed(2)} ms`;
    if (elDispMs) elDispMs.textContent = `${latest.dispUpdateMs.toFixed(2)} ms`;
    if (elCalls) elCalls.textContent = latest.drawCalls.toLocaleString();
    if (elTris) elTris.textContent = latest.triangles.toLocaleString();
    if (elGeos) elGeos.textContent = latest.geometries.toLocaleString();
    if (elTexs) elTexs.textContent = latest.textures.toLocaleString();
    if (elFairies && ctx.fairyTiers) {
      const ft = ctx.fairyTiers;
      elFairies.textContent = `${ft.near} / ${ft.mid} / ${ft.far} (${ft.total})`;
    }
    if (elMeta) {
      const memStr = worldLoadStats.estimatedGpuMemoryMB > 0
        ? ` ｜ GLB ${worldLoadStats.glbLoadMs.toFixed(0)}ms / ~${worldLoadStats.estimatedGpuMemoryMB.toFixed(1)}MB`
        : '';
      elMeta.textContent = `視角: ${ctx.viewLabel} ｜ ${ctx.controlMode === 'fly' ? '飛行' : '軌道'}${memStr}`;
    }
  }

  function getGpuAndHeapBreakdown() {
    const drawBufSize = new THREE.Vector2();
    renderer.getDrawingBufferSize(drawBufSize);
    const pxCount = drawBufSize.x * drawBufSize.y;

    // EffectComposer ping-pong HalfFloat RGBA16F (8 bytes/pixel × 2) + Depth (4 bytes/pixel × 2)
    const ctx = getContextInfo();
    const composerMB = ctx.bloom ? (pxCount * (8 * 2 + 4 * 2)) / (1024 * 1024) : 0;

    // UnrealBloomPass bright-pass + 5 mip H/V RGBA16F render targets (~0.66x screen area × 8 bytes × 2)
    const bloomMipsMB = ctx.bloom ? (pxCount * 0.85 * 8) / (1024 * 1024) : 0;

    // ShadowMap (RGBA/Depth 32-bit = 4 bytes/pixel)
    const sMapRes = ctx.shadows ? Number(sunLight?.shadow?.mapSize?.x || 2048) : 0;
    const shadowMapMB = ctx.shadows ? (sMapRes * sMapRes * 4) / (1024 * 1024) : 0;

    const heapUsedMB = performance.memory
      ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2))
      : null;
    const heapTotalMB = performance.memory
      ? Number((performance.memory.totalJSHeapSize / (1024 * 1024)).toFixed(2))
      : null;

    return {
      drawingBufferSize: [drawBufSize.x, drawBufSize.y],
      jsHeapUsedMB: heapUsedMB,
      jsHeapTotalMB: heapTotalMB,
      gpuStaticGeometryTotalMB: Number(worldLoadStats.geometryMB.toFixed(2)),
      gpuGeometryByCategoryMB: worldLoadStats.geoByCategoryMB,
      gpuInstanceMatricesMB: worldLoadStats.instanceBuffersMB,
      gpuEmbeddedTexturesMB: Number(worldLoadStats.textureMB.toFixed(2)),
      gpuEmbeddedTexturesList: worldLoadStats.embeddedTexturesList,
      gpuShadowMapMB: Number(shadowMapMB.toFixed(2)),
      gpuPostProcessComposerMB: Number(composerMB.toFixed(2)),
      gpuBloomMipChainMB: Number(bloomMipsMB.toFixed(2)),
      gpuTotalEstimatedWithRTsMB: Number(
        (
          worldLoadStats.geometryMB +
          worldLoadStats.textureMB +
          shadowMapMB +
          composerMB +
          bloomMipsMB
        ).toFixed(2)
      ),
    };
  }

  function analyzeDrawCallsByCategory() {
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    const frustum = new THREE.Frustum();
    const projScreenMatrix = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse
    );
    frustum.setFromProjectionMatrix(projScreenMatrix);

    const totalByCat = Object.fromEntries(CATEGORY_ORDER.map((k) => [k, 0]));
    const visibleInFrustumByCat = Object.fromEntries(CATEGORY_ORDER.map((k) => [k, 0]));
    const trisByCat = Object.fromEntries(CATEGORY_ORDER.map((k) => [k, 0]));

    scene.traverseVisible((obj) => {
      if (!obj.isMesh) return;
      const cat = CATEGORY_ORDER.includes(obj.userData?.perfCategory)
        ? obj.userData.perfCategory
        : '其他';
      const matCount = Array.isArray(obj.material) ? obj.material.length : 1;
      totalByCat[cat] += matCount;

      let inView = !obj.frustumCulled;
      if (!inView) {
        if (obj.isInstancedMesh && !obj.boundingSphere) {
          obj.computeBoundingSphere();
        }
        inView = frustum.intersectsObject(obj);
      }
      if (inView) {
        visibleInFrustumByCat[cat] += matCount;
        const idx = obj.geometry?.index;
        const pos = obj.geometry?.attributes?.position;
        const primTris = idx ? idx.count / 3 : pos ? pos.count / 3 : 0;
        const mult = obj.isInstancedMesh ? obj.count : 1;
        trisByCat[cat] += Math.round(primTris * mult);
      }
    });

    return {
      totalSceneMeshDrawCalls: totalByCat,
      frustumVisibleMeshDrawCalls: visibleInFrustumByCat,
      frustumVisibleTriangles: trisByCat,
    };
  }

  function captureSnapshot() {
    const ctx = getContextInfo();
    const qLabel = QUALITY_PRESETS[ctx.qualityPreset]?.label || ctx.qualityPreset;
    const heapMB = performance.memory
      ? (performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1)
      : null;

    const shadowDesc = ctx.shadows
      ? `${ctx.shadowMapSize} (${ctx.globalShadow ? '全域' : '跟隨相機~80m'})`
      : '關';

    const lines = [
      `[效能快照]`,
      `視角名稱   : ${ctx.viewLabel}`,
      `品質檔位   : ${qLabel} (PR<=${ctx.maxPixelRatio}, 陰影=${shadowDesc}, 泛光=${ctx.bloom ? '開' : '關'}, 光源池=${ctx.lightPoolCount})`,
      `FPS        : ${latest.fps.toFixed(1)}`,
      `Frame Time : ${latest.frameTimeMs.toFixed(2)} ms`,
      `Sim Tick   : ${latest.simTickMs.toFixed(2)} ms (max ${latest.simTickMaxMs.toFixed(2)} ms)`,
      `DisplayUpd : ${latest.dispUpdateMs.toFixed(2)} ms (max ${latest.dispUpdateMaxMs.toFixed(2)} ms)`,
      `Draw Calls : ${latest.drawCalls}`,
      `Triangles  : ${latest.triangles.toLocaleString()}`,
      `Geometries : ${latest.geometries}`,
      `Textures   : ${latest.textures}`,
      ...(ctx.fairyTiers
        ? [`精靈分級   : 近 ${ctx.fairyTiers.near} / 中 ${ctx.fairyTiers.mid} / 遠 ${ctx.fairyTiers.far} (共 ${ctx.fairyTiers.total} 隻)`]
        : []),
      `GLB 載入   : ${worldLoadStats.glbLoadMs.toFixed(1)} ms`,
      `記憶體估計 : 幾何+貼圖 ~${worldLoadStats.estimatedGpuMemoryMB.toFixed(2)} MB${heapMB ? ` ｜ JS Heap ${heapMB} MB` : ''}`,
    ];
    const text = lines.join('\n');
    console.log(text);

    if (elSnapText && elSnapPanel) {
      elSnapText.textContent = text;
      elSnapPanel.classList.add('visible');
    }
    return {
      viewKey: ctx.viewKey,
      viewLabel: ctx.viewLabel,
      qualityPreset: ctx.qualityPreset,
      qualityLabel: qLabel,
      fps: Number(latest.fps.toFixed(1)),
      frameTimeMs: Number(latest.frameTimeMs.toFixed(2)),
      simTickMs: Number(latest.simTickMs.toFixed(3)),
      simTickMaxMs: Number(latest.simTickMaxMs.toFixed(3)),
      dispUpdateMs: Number(latest.dispUpdateMs.toFixed(3)),
      dispUpdateMaxMs: Number(latest.dispUpdateMaxMs.toFixed(3)),
      drawCalls: latest.drawCalls,
      triangles: latest.triangles,
      geometries: latest.geometries,
      textures: latest.textures,
      fairyTiers: ctx.fairyTiers ? { ...ctx.fairyTiers } : null,
      glbLoadMs: Number(worldLoadStats.glbLoadMs.toFixed(1)),
      estimatedGpuMemoryMB: Number(worldLoadStats.estimatedGpuMemoryMB.toFixed(2)),
      jsHeapUsedMB: heapMB ? Number(heapMB) : null,
      text,
    };
  }

  function notifyResumeFromBackground() {
    const now = performance.now();
    lastFrameStamp = now;
    lastHudUpdate = now;
    frameCount = 0;
    accumMs = 0;
    accumSimMs = 0;
    maxSimMsInWindow = 0;
    accumDispMs = 0;
    maxDispMsInWindow = 0;
  }

  return {
    latest,
    setWorldLoadStats,
    endFrame,
    notifyResumeFromBackground,
    renderHud,
    captureSnapshot,
    analyzeDrawCallsByCategory,
    getGpuAndHeapBreakdown,
  };
}
