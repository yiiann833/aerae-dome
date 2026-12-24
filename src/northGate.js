// ==================== src/northGate.js：關卡 1「北側維修門」與關卡 3「最終之門」3D 場景與六格輸入面板 ====================
// 選址依據（world_markers.json / nav.json）：
// - 北側穹頂內殼邊界（collider_dome_rim_01 與 collider_dome_rim_32）交會於 z ≈ -124.2 m。
// - 門體放置於 (x = -2.20, y = 0.00, z = -123.35)，面朝 +Z（南方環城步道），正好位於北側外環樹
//   collider_tree_127 (-5.80, -120.06) 與 collider_tree_037 (+1.17, -120.19) 之間約 7m 寬的天然淨空走廊，
//   且無外緣欄杆阻擋、完整落在 outdoor_ground 導航網格 [-125, +125] 可達範圍內。
// 規則：
// - F7 解鎖前：門與維修埠標記 visible = false（0 draw calls），地圖與導航亦不顯示。
// - F7 解鎖後：顯示門與 Type-A 維修埠標記，並動態啟用執行期導航目標 'north_gate:port'。
// - 最終之門條件：F13、F14、F15 皆解鎖，且授權碼六段齊全。
// - 插上維修埠：沿用既有 USB「插上」動作與聲音，彈出 0–9 六格輸入面板；輸入 4-1-7-2-9-5 成功後門扇旋開、
//   臨時點亮門外暖白點光源與光柱、播放和弦提示音並顯示結語文字（結局只自動出現一次，可於線索板重看）。

import * as THREE from 'three';

// 實測可達性：穹頂內殼約束 R = 122.4 m 下，精靈不穿牆最近可抵達 (-0.88, 0.88, -122.373)，
// 距維修埠 (-0.88, 0.88, -123.14) 的最小可達距離 = 0.7668 m；
// 依規格設定門前判斷門檻 = 最小可達距離 + 0.25 m = 1.02 m（<= 1.20 m）。
export const NORTH_GATE_MIN_REACHABLE_DIST_M = 0.7668;
export const NORTH_GATE_INTERACT_RADIUS_M = 1.02;

export const NORTH_GATE_COORDS = Object.freeze({
  doorBase: Object.freeze({ x: -2.20, y: 0.00, z: -123.35 }),
  portWorld: Object.freeze({ x: -0.88, y: 0.88, z: -123.14 }),
  // 停靠點須落在穹頂內殼 3D 球面 R = 122.4 m 之內（舊值 z = -122.42 時 r3d = 122.426 m 已在殼外、
  // pointClearAtWorld 判定不可達）；改為 z = -122.36（r3d = 122.366 m，距埠 0.78 m <= 1.02 m）。
  dockSpotWorld: Object.freeze({ x: -0.88, y: 0.88, z: -122.36 }),
  navApproach: Object.freeze({ x: -0.88, y: 0.88, z: -122.36 }),
  cameraFocusTarget: Object.freeze({ x: -1.65, y: 1.35, z: -123.25 }),
  cameraFocusPos: Object.freeze({ x: -1.35, y: 1.72, z: -118.45 }),
});

// 門前「為什麼不能插上」提示的顯示半徑（到維修埠 3D 距離 <= 1.2 m 才顯示）
export const NORTH_GATE_HINT_RADIUS_M = 1.2;
export const NORTH_GATE_REQUIRED_SEGMENTS = 6;

/**
 * 純函式：由調查快照取出北門各條件（只回傳布林值與段數，不含任何事實內容或授權碼數字）
 */
export function evaluateNorthGateConditions(snap) {
  const unlocked = new Set(snap?.unlockedFactIds || []);
  const segments = Number(snap?.collectedSegmentsCount) || 0;
  return {
    F7: unlocked.has('F7'),
    F13: unlocked.has('F13'),
    F14: unlocked.has('F14'),
    F15: unlocked.has('F15'),
    segments,
    segmentsNeeded: NORTH_GATE_REQUIRED_SEGMENTS,
    segmentsOk: segments >= NORTH_GATE_REQUIRED_SEGMENTS,
    canInteractFinalDoor: Boolean(snap?.canInteractFinalDoor),
    alreadyOpened: Boolean(snap?.finalDoorOpened),
  };
}

/**
 * 純函式：依優先順序回傳第一個未滿足的原因（全部滿足時 canPlug = true）
 */
export function computeNorthGateBlockReason({
  conditions,
  hasControlledFairy,
  distM,
  thresholdM = NORTH_GATE_INTERACT_RADIUS_M,
}) {
  const c = conditions || {};
  if (!c.F7) return { code: 'need_F7', text: '需要先解開北側之門的線索', canPlug: false };
  if (!c.F13) return { code: 'need_F13', text: '尚未理解開門條件', canPlug: false };
  if (!c.F14) return { code: 'need_F14', text: '尚未理解維修埠的用途', canPlug: false };
  if (!c.F15) return { code: 'need_F15', text: '還有未解之處', canPlug: false };
  if (!c.segmentsOk) {
    return {
      code: 'need_segments',
      text: `授權碼尚未集齊（目前 ${c.segments}／${c.segmentsNeeded ?? NORTH_GATE_REQUIRED_SEGMENTS} 段）`,
      canPlug: false,
    };
  }
  if (!hasControlledFairy) return { code: 'need_fairy', text: '請操控一隻精靈', canPlug: false };
  if (!(Number(distM) <= thresholdM)) {
    return {
      code: 'too_far',
      text: `再靠近一點（目前 ${Number(distM).toFixed(2)} m／門檻 ${thresholdM.toFixed(2)} m）`,
      canPlug: false,
    };
  }
  return { code: 'ok', text: '按 E 插上維修埠', canPlug: true };
}

export function createNorthGateSystem({
  scene,
  navPlanner,
  getInvestigation,
  onPlayUsbPlugSound,
  onPlayGateOpenSound,
  onTriggerEpilogue,
  onModalStateChange,
  onCollisionStateChange,
}) {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'north_maintenance_gate_root';
  rootGroup.position.set(
    NORTH_GATE_COORDS.doorBase.x,
    NORTH_GATE_COORDS.doorBase.y,
    NORTH_GATE_COORDS.doorBase.z
  );
  rootGroup.visible = false; // F7 解鎖前隱藏不渲染
  scene.add(rootGroup);

  // ==================== 建立清透建築風格北側維修門與 Type-A 維修埠模型 ====================
  const matFrame = new THREE.MeshStandardMaterial({
    color: 0xe6e8ec,
    roughness: 0.32,
    metalness: 0.45,
  });
  const matDoorLeaf = new THREE.MeshStandardMaterial({
    color: 0xf3f4f7,
    roughness: 0.26,
    metalness: 0.18,
  });
  const matHandle = new THREE.MeshStandardMaterial({
    color: 0xd4d4d8,
    roughness: 0.18,
    metalness: 0.78,
  });
  const matPortalBacking = new THREE.MeshBasicMaterial({
    color: 0x1e2024,
  });
  const matPortGlow = new THREE.MeshBasicMaterial({
    color: 0xe4e8f0,
  });

  // 門框（寬 2.16m，高 2.86m）
  const leftJamb = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.86, 0.28), matFrame);
  leftJamb.position.set(-1.01, 1.43, 0);
  const rightJamb = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.86, 0.28), matFrame);
  rightJamb.position.set(1.01, 1.43, 0);
  const topLintel = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.16, 0.30), matFrame);
  topLintel.position.set(0, 2.86, 0);
  const threshold = new THREE.Mesh(new THREE.BoxGeometry(2.36, 0.04, 0.48), matFrame);
  threshold.position.set(0, 0.02, 0.08);
  rootGroup.add(leftJamb, rightJamb, topLintel, threshold);

  // 門後開口背板（未開門時為深色密封層，開門後轉為明亮暖白光面）
  const portalAperture = new THREE.Mesh(new THREE.PlaneGeometry(1.88, 2.74), matPortalBacking);
  portalAperture.position.set(0, 1.41, -0.08);
  rootGroup.add(portalAperture);

  // 可旋開的門扇（鉸鏈位於左側 x = -0.94）
  const doorLeafPivot = new THREE.Group();
  doorLeafPivot.position.set(-0.94, 0.04, 0.03);
  const doorLeafMesh = new THREE.Mesh(new THREE.BoxGeometry(1.88, 2.74, 0.08), matDoorLeaf);
  doorLeafMesh.position.set(0.94, 1.37, 0);
  // 被周師傅擦得發亮的門把
  const doorHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.22, 12), matHandle);
  doorHandle.rotation.z = Math.PI * 0.5;
  doorHandle.position.set(1.66, 1.12, 0.065);
  doorLeafPivot.add(doorLeafMesh, doorHandle);
  rootGroup.add(doorLeafPivot);

  // 右側維修埠立柱與 Type-A 插槽（對應本地座標 +1.32, 0.88, +0.21 -> 世界座標 -0.88, 0.88, -123.14）
  const portPedestal = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.02, 0.18), matFrame);
  portPedestal.position.set(1.32, 0.51, 0.14);
  const usbShellMesh = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, 0.05), matHandle);
  usbShellMesh.position.set(1.32, 0.88, 0.235);
  const portBeaconRing = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.105, 24), matPortGlow);
  portBeaconRing.position.set(1.32, 0.88, 0.242);
  // 維修埠前方不穿牆可達停靠地面環標記（世界座標 -0.88, 0.025, -122.36，距埠 0.78m XZ）
  const dockFloorRing = new THREE.Mesh(
    new THREE.RingGeometry(0.22, 0.28, 32),
    new THREE.MeshBasicMaterial({ color: 0xe4e8f0, transparent: true, opacity: 0.52, side: THREE.DoubleSide })
  );
  dockFloorRing.rotation.x = -Math.PI * 0.5;
  dockFloorRing.position.set(
    NORTH_GATE_COORDS.dockSpotWorld.x - NORTH_GATE_COORDS.doorBase.x,
    0.025,
    NORTH_GATE_COORDS.dockSpotWorld.z - NORTH_GATE_COORDS.doorBase.z
  );
  rootGroup.add(portPedestal, usbShellMesh, portBeaconRing, dockFloorRing);

  // 隱形射線點選盒（涵蓋門扇與維修埠，方便滑鼠點選）
  const pickHitBox = new THREE.Mesh(
    new THREE.BoxGeometry(3.1, 3.0, 0.65),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  pickHitBox.position.set(0.25, 1.5, 0.1);
  rootGroup.add(pickHitBox);

  // 臨時暖白點光源與光柱（僅在最終之門開啟後才建立與啟用，平常 0 光源開銷）
  let outsideWarmLight = null;
  let outsideLightBeam = null;

  function ensureOpenLightEffects() {
    if (outsideWarmLight) return;
    matPortalBacking.color.setHex(0xfffaf0);

    outsideWarmLight = new THREE.PointLight(0xfff5e0, 0.0, 24.0, 1.4);
    outsideWarmLight.castShadow = false;
    outsideWarmLight.position.set(0.0, 1.85, -0.55);
    rootGroup.add(outsideWarmLight);

    const beamGeo = new THREE.ConeGeometry(1.85, 6.2, 24, 1, true);
    beamGeo.translate(0, -3.1, 0);
    beamGeo.rotateX(-Math.PI * 0.44);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xfff7e6,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    outsideLightBeam = new THREE.Mesh(beamGeo, beamMat);
    outsideLightBeam.position.set(0.0, 2.35, -0.05);
    outsideLightBeam.renderOrder = 18;
    rootGroup.add(outsideLightBeam);
  }

  // ==================== 門扇動畫與狀態 ====================
  let isRevealed = false;
  let isOpened = false;
  let openAnimProgress = 0; // 0 = 關閉, 1 = 完全旋開
  let isKeypadOpen = false;
  let isDockingAnim = false;
  let typedDigits = ['', '', '', '', '', ''];
  let activeSlotIdx = 0;
  let keypadErrorMsg = '';

  // ==================== 六格授權碼輸入面板（0–9）DOM ====================
  const uiHost = document.createElement('div');
  uiHost.id = 'north-gate-ui-root';
  uiHost.innerHTML = `
    <style>
      @keyframes gateKeypadShake {
        0%, 100% { transform: translateX(0); }
        20% { transform: translateX(-8px); }
        40% { transform: translateX(8px); }
        60% { transform: translateX(-5px); }
        80% { transform: translateX(5px); }
      }
      .gate-shake {
        animation: gateKeypadShake 0.35s ease;
      }
      #ng-keypad-backdrop {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 90;
        background: rgba(24, 24, 27, 0.30);
        align-items: center;
        justify-content: center;
        padding: 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Noto Sans TC", sans-serif;
      }
      #ng-keypad-backdrop.open {
        display: flex;
      }
      .ng-keypad-card {
        width: min(420px, 94vw);
        background: rgba(251, 251, 252, 0.98);
        border: 1px solid rgba(24, 24, 27, 0.16);
        border-radius: 16px;
        padding: 22px 24px;
        box-shadow: 0 24px 60px rgba(15, 23, 42, 0.24);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 14px;
        color: #18181b;
      }
      .ng-slots-row {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: 7px;
        width: 100%;
      }
      .ng-digit-box {
        height: 48px;
        border-radius: 9px;
        border: 1.5px solid rgba(24, 24, 27, 0.20);
        background: #f4f4f6;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 22px;
        font-weight: 700;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #18181b;
      }
      .ng-digit-box.active {
        background: #ffffff;
        border-color: #18181b;
        box-shadow: 0 0 0 2px rgba(24, 24, 27, 0.10);
      }
      .ng-numpad {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        width: 100%;
        max-width: 270px;
      }
      .ng-pad-btn {
        appearance: none;
        border: 1px solid rgba(24, 24, 27, 0.15);
        background: #ffffff;
        color: #18181b;
        border-radius: 8px;
        padding: 9px 0;
        font-size: 15px;
        font-weight: 600;
        cursor: pointer;
      }
      .ng-pad-btn:hover {
        background: #f1f1f4;
      }
      .ng-pad-btn.dark {
        background: #27272a;
        color: #fafafa;
        border-color: #27272a;
      }
    </style>

    <div id="ng-keypad-backdrop">
      <div class="ng-keypad-card" id="ng-keypad-card">
        <div style="text-align:center;">
          <div style="font-size:15px;font-weight:700;">北側維修埠 · 解除程序 K-9</div>
          <div style="font-size:11.5px;color:#52525b;margin-top:3px;">Type-A 介面已連線 · 請依序輸入六段分管授權碼</div>
        </div>

        <div class="ng-slots-row" id="ng-slots-row"></div>

        <div id="ng-error-line" style="min-height:16px;font-size:11.5px;color:#b91c1c;font-weight:600;text-align:center;"></div>

        <div class="ng-numpad">
          <button type="button" class="ng-pad-btn" data-ng-digit="1">1</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="2">2</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="3">3</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="4">4</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="5">5</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="6">6</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="7">7</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="8">8</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="9">9</button>
          <button type="button" class="ng-pad-btn" id="ng-btn-back">退格</button>
          <button type="button" class="ng-pad-btn" data-ng-digit="0">0</button>
          <button type="button" class="ng-pad-btn dark" id="ng-btn-submit">確認</button>
        </div>

        <button type="button" class="ng-pad-btn" id="ng-btn-cancel" style="width:100%;max-width:270px;font-size:12px;padding:6px 0;">拔出並返回<span class="key-hint"> (Esc)</span></button>
      </div>
    </div>
  `;
  document.body.appendChild(uiHost);

  const elKeyBackdrop = uiHost.querySelector('#ng-keypad-backdrop');
  const elKeyCard = uiHost.querySelector('#ng-keypad-card');
  const elSlotsRow = uiHost.querySelector('#ng-slots-row');
  const elErrLine = uiHost.querySelector('#ng-error-line');

  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel']) {
    elKeyBackdrop.addEventListener(ev, (e) => e.stopPropagation());
  }

  function renderKeypadSlots() {
    elSlotsRow.innerHTML = typedDigits
      .map(
        (d, idx) =>
          `<div class="ng-digit-box ${idx === activeSlotIdx ? 'active' : ''}">${d !== '' ? d : '·'}</div>`
      )
      .join('');
    elErrLine.textContent = keypadErrorMsg;
  }

  function pushDigit(dStr) {
    if (!isKeypadOpen) return;
    if (!/^\d$/.test(dStr)) return;
    keypadErrorMsg = '';
    if (activeSlotIdx < 6) {
      typedDigits[activeSlotIdx] = dStr;
      activeSlotIdx = Math.min(6, activeSlotIdx + 1);
    }
    renderKeypadSlots();
    if (typedDigits.every((x) => x !== '')) {
      submitKeypadCode();
    }
  }

  function popDigit() {
    if (!isKeypadOpen) return;
    keypadErrorMsg = '';
    if (activeSlotIdx > 0 && (activeSlotIdx === 6 || typedDigits[activeSlotIdx] === '')) {
      activeSlotIdx -= 1;
    }
    typedDigits[activeSlotIdx] = '';
    renderKeypadSlots();
  }

  function submitKeypadCode() {
    const inv = getInvestigation?.();
    if (!inv) return;
    const codeStr = typedDigits.join('');
    if (codeStr.length < 6) {
      keypadErrorMsg = '請輸入完整六位數字';
      renderKeypadSlots();
      return;
    }

    const res = inv.verifyAndOpenFinalDoor(codeStr);
    if (!res.ok) {
      // 錯誤時面板抖動並保留輸入以外的所有進度，不懲罰
      keypadErrorMsg = '授權碼不正確，請再試一次（進度已保留）';
      typedDigits = ['', '', '', '', '', ''];
      activeSlotIdx = 0;
      renderKeypadSlots();
      elKeyCard.classList.remove('gate-shake');
      void elKeyCard.offsetWidth;
      elKeyCard.classList.add('gate-shake');
      return;
    }

    closeKeypad();
    triggerDoorOpenSequence({ showEpilogue: res.showEpilogue });
  }

  uiHost.querySelectorAll('[data-ng-digit]').forEach((btn) => {
    btn.addEventListener('click', () => pushDigit(btn.dataset.ngDigit));
  });
  uiHost.querySelector('#ng-btn-back').addEventListener('click', () => popDigit());
  uiHost.querySelector('#ng-btn-submit').addEventListener('click', () => submitKeypadCode());
  uiHost.querySelector('#ng-btn-cancel').addEventListener('click', () => closeKeypad());

  window.addEventListener('keydown', (e) => {
    if (!isKeypadOpen) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeKeypad();
      return;
    }
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      pushDigit(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      popDigit();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      submitKeypadCode();
    }
  });

  function openKeypad() {
    typedDigits = ['', '', '', '', '', ''];
    activeSlotIdx = 0;
    keypadErrorMsg = '';
    isKeypadOpen = true;
    renderKeypadSlots();
    elKeyBackdrop.classList.add('open');
    onModalStateChange?.(true);
  }

  function closeKeypad() {
    if (!isKeypadOpen) return;
    isKeypadOpen = false;
    elKeyBackdrop.classList.remove('open');
    onModalStateChange?.(false);
  }

  function triggerDoorOpenSequence({ showEpilogue = true, immediate = false } = {}) {
    isOpened = true;
    onCollisionStateChange?.({ revealed: isRevealed, opened: isOpened });
    ensureOpenLightEffects();
    if (immediate) {
      openAnimProgress = 1.0;
      doorLeafPivot.rotation.y = -1.24;
      if (outsideWarmLight) outsideWarmLight.intensity = 5.6;
      if (outsideLightBeam) outsideLightBeam.material.opacity = 0.25;
      return;
    }
    onPlayGateOpenSound?.();
    if (showEpilogue) {
      // 讓玩家先看見約 0.9 秒門扇旋開與門外暖白光亮起，再浮現結語文字
      setTimeout(() => {
        onTriggerEpilogue?.();
      }, 900);
    }
  }

  /**
   * 同步調查快照（F7 控制顯隱與導航錨點，finalDoorOpened 控制門開啟狀態）
   */
  function syncFromInvestigationSnapshot(snap, { initialRestore = false } = {}) {
    if (!snap) return;
    const nextRevealed = Boolean(snap.isNorthDoorRevealed);
    if (nextRevealed !== isRevealed) {
      isRevealed = nextRevealed;
      rootGroup.visible = isRevealed;
      navPlanner?.setDynamicNorthGateAnchor?.(isRevealed, NORTH_GATE_COORDS.navApproach);
    }

    if (snap.finalDoorOpened && !isOpened) {
      triggerDoorOpenSequence({ showEpilogue: false, immediate: initialRestore });
    } else if (!snap.finalDoorOpened && isOpened) {
      // 重設調查時恢復門扇關閉並關閉臨時點光源
      isOpened = false;
      openAnimProgress = 0;
      doorLeafPivot.rotation.y = 0;
      matPortalBacking.color.setHex(0x1e2024);
      if (outsideWarmLight) outsideWarmLight.intensity = 0;
      if (outsideLightBeam) outsideLightBeam.material.opacity = 0;
    }

    // 同步動態碰撞體狀態（F7 前不可見且不可進入，F7 後切換門框／門扇碰撞）
    onCollisionStateChange?.({ revealed: isRevealed, opened: isOpened });

    // 維修埠指示環色調：滿足最終之門條件時微亮暖白提示
    if (isOpened) {
      matPortGlow.color.setHex(0xfff6e0);
    } else if (snap.canInteractFinalDoor) {
      matPortGlow.color.setHex(0xd1fae5);
    } else {
      matPortGlow.color.setHex(0xe4e8f0);
    }
  }

  /**
   * 執行「飛到北門維修埠插上」動作：播放既有 USB 插入音效，並彈出六格授權碼輸入面板
   */
  function plugIntoMaintenancePort() {
    if (!isRevealed || isDockingAnim) return { ok: false, reason: 'hidden' };
    const inv = getInvestigation?.();
    const snap = inv?.getSnapshot();
    if (!snap) return { ok: false };

    if (snap.finalDoorOpened) {
      onTriggerEpilogue?.();
      return { ok: true, alreadyOpened: true };
    }
    if (!snap.canInteractFinalDoor) {
      return { ok: false, reason: 'conditions_not_met' };
    }

    isDockingAnim = true;
    onPlayUsbPlugSound?.(NORTH_GATE_COORDS.portWorld);
    setTimeout(() => {
      isDockingAnim = false;
      openKeypad();
    }, 360);
    return { ok: true };
  }

  const _raycaster = new THREE.Raycaster();
  function pickByRay(ray, maxDist = 260) {
    if (!isRevealed || !rootGroup.visible) return null;
    _raycaster.ray.copy(ray);
    _raycaster.near = 0.01;
    _raycaster.far = maxDist;
    const hits = _raycaster.intersectObject(pickHitBox, false);
    if (hits.length === 0) return null;
    return {
      type: 'north_gate',
      distance: hits[0].distance,
      point: hits[0].point,
    };
  }

  function distToPort(posObj) {
    if (!posObj) return Infinity;
    return Math.hypot(
      NORTH_GATE_COORDS.portWorld.x - posObj.x,
      NORTH_GATE_COORDS.portWorld.y - posObj.y,
      NORTH_GATE_COORDS.portWorld.z - posObj.z
    );
  }

  /**
   * 門前狀態（到維修埠 3D 距離 <= 1.2 m 才回傳；含依優先順序的「不能插上」原因文字）
   */
  function getProximityStatus(posObj, { hasControlledFairy = true } = {}) {
    if (!posObj) return null;
    const distM = distToPort(posObj);
    if (!(distM <= NORTH_GATE_HINT_RADIUS_M)) return null;
    const snap = getInvestigation?.()?.getSnapshot();
    const conditions = evaluateNorthGateConditions(snap);
    const reason = computeNorthGateBlockReason({
      conditions,
      hasControlledFairy,
      distM,
      thresholdM: NORTH_GATE_INTERACT_RADIUS_M,
    });
    const inInteractRange = distM <= NORTH_GATE_INTERACT_RADIUS_M;
    const canPlugIn = Boolean(
      reason.canPlug && conditions.canInteractFinalDoor && isRevealed && !conditions.alreadyOpened
    );
    return {
      distM: Number(distM.toFixed(2)),
      interactRadiusM: NORTH_GATE_INTERACT_RADIUS_M,
      inInteractRange,
      conditionsMet: conditions.canInteractFinalDoor,
      canPlugIn,
      alreadyOpened: conditions.alreadyOpened,
      reasonCode: reason.code,
      hintText: reason.text,
    };
  }

  /**
   * E 鍵互動：門前 (<= 1.2 m) 一律由北門處理；全部滿足則插上並開啟六格面板，否則回傳原因文字
   */
  function tryInteractKey({ pos, hasControlledFairy = true } = {}) {
    const st = getProximityStatus(pos, { hasControlledFairy });
    if (!st) return { handled: false };
    if (st.alreadyOpened) {
      return { handled: true, action: 'already_opened', result: plugIntoMaintenancePort(), status: st };
    }
    if (st.canPlugIn) {
      return { handled: true, action: 'plug', result: plugIntoMaintenancePort(), status: st };
    }
    return { handled: true, action: 'blocked', reasonCode: st.reasonCode, text: st.hintText, status: st };
  }

  // ==================== 門前提示列與「北門診斷」面板 DOM ====================
  const hudHost = document.createElement('div');
  hudHost.id = 'north-gate-hud-root';
  hudHost.innerHTML = `
    <div id="ng-hint-line" style="display:none;position:fixed;left:50%;bottom:86px;transform:translateX(-50%);z-index:60;pointer-events:none;padding:7px 14px;border-radius:999px;background:rgba(24,24,27,0.78);color:#fafafa;font-size:13px;font-weight:600;font-family:-apple-system,BlinkMacSystemFont,'PingFang TC','Noto Sans TC',sans-serif;white-space:nowrap;"></div>
    <div id="ng-diag-panel" style="display:none;position:fixed;left:12px;bottom:12px;z-index:61;pointer-events:none;padding:8px 10px;border-radius:8px;background:rgba(24,24,27,0.82);color:#e4e4e7;font-size:11px;line-height:1.55;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre;"></div>
  `;
  document.body.appendChild(hudHost);
  const elHintLine = hudHost.querySelector('#ng-hint-line');
  const elDiagPanel = hudHost.querySelector('#ng-diag-panel');
  let diagVisible = false;
  let lastHintText = '';
  let lastDiagText = '';

  function setDiagnosticsVisible(flag) {
    diagVisible = Boolean(flag);
    if (!diagVisible) {
      elDiagPanel.style.display = 'none';
      lastDiagText = '';
    }
  }

  function getDiagnostics({ controlledFairyId = null, pos = null } = {}) {
    const snap = getInvestigation?.()?.getSnapshot();
    const c = evaluateNorthGateConditions(snap);
    const d = distToPort(pos);
    return {
      controlledFairyId,
      distToPort3DM: Number.isFinite(d) ? Number(d.toFixed(3)) : null,
      interactRadiusM: NORTH_GATE_INTERACT_RADIUS_M,
      F7: c.F7,
      F13: c.F13,
      F14: c.F14,
      F15: c.F15,
      segments: c.segments,
      segmentsNeeded: c.segmentsNeeded,
    };
  }

  /**
   * 每幀（節流）更新：操控中時提示由操控提示列顯示（showHintLine = false）；未操控時以相機位置判斷門前並顯示原因
   */
  function updateHud({ controlledFairyId = null, pos = null, cameraPos = null, showHintLine = true } = {}) {
    const hasCtrl = controlledFairyId !== null && controlledFairyId !== undefined;
    const refPos = hasCtrl ? pos : cameraPos;
    let hint = '';
    if (showHintLine && !isKeypadOpen) {
      const st = getProximityStatus(refPos, { hasControlledFairy: hasCtrl });
      if (st && !st.alreadyOpened) hint = st.hintText;
    }
    if (hint !== lastHintText) {
      lastHintText = hint;
      elHintLine.textContent = hint;
      elHintLine.style.display = hint ? 'block' : 'none';
    }

    if (diagVisible) {
      const dg = getDiagnostics({ controlledFairyId: hasCtrl ? controlledFairyId : null, pos: hasCtrl ? pos : null });
      const txt = [
        '北門診斷',
        `被控精靈: ${hasCtrl ? `#${controlledFairyId}` : '（無）'}`,
        `到維修埠 3D 距離: ${dg.distToPort3DM === null ? '—' : `${dg.distToPort3DM.toFixed(3)} m`}（門檻 ${dg.interactRadiusM.toFixed(2)} m）`,
        `F7: ${dg.F7}  F13: ${dg.F13}  F14: ${dg.F14}  F15: ${dg.F15}`,
        `授權碼段數: ${dg.segments}/${dg.segmentsNeeded} (${dg.segments >= dg.segmentsNeeded})`,
      ].join('\n');
      if (txt !== lastDiagText) {
        lastDiagText = txt;
        elDiagPanel.textContent = txt;
      }
      elDiagPanel.style.display = 'block';
    }
  }

  function update(dt, nowSec) {
    if (!isRevealed) return;
    if (isOpened && openAnimProgress < 1.0) {
      openAnimProgress = Math.min(1.0, openAnimProgress + dt * 0.82);
      const ease = 1 - Math.pow(1 - openAnimProgress, 3);
      doorLeafPivot.rotation.y = -1.24 * ease;
      if (outsideWarmLight) outsideWarmLight.intensity = 5.6 * ease;
      if (outsideLightBeam) outsideLightBeam.material.opacity = 0.25 * ease;
    } else if (!isOpened) {
      // 維修埠微光呼吸脈動
      const pulse = 0.88 + 0.12 * Math.sin(nowSec * 3.2);
      portBeaconRing.scale.setScalar(pulse);
    }
  }

  return {
    coords: NORTH_GATE_COORDS,
    rootGroup,
    isRevealed: () => isRevealed,
    isOpened: () => isOpened,
    isKeypadOpen: () => isKeypadOpen,
    syncFromInvestigationSnapshot,
    plugIntoMaintenancePort,
    openKeypad,
    closeKeypad,
    pickByRay,
    getProximityStatus,
    tryInteractKey,
    updateHud,
    setDiagnosticsVisible,
    isDiagnosticsVisible: () => diagVisible,
    getDiagnostics,
    update,
  };
}
