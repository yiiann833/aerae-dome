// ==================== src/simGui.js：中性清透淺色正式介面 + D 鍵除錯面板 + ? 快捷鍵說明 ====================
import { showToast } from './toast.js';
import * as THREE from 'three';

const USB_STATE_LABELS = {
  OUTSIDE: '戶外',
  GOING_HOME: '回家',
  PLUGGING_IN: '插入',
  RESTING: '休息',
  UNPLUGGING: '拔出',
};

const EVENT_META = {
  birth: { label: '出生', fg: '#065f46', bg: 'rgba(16, 185, 129, 0.14)' },
  death: { label: '死亡', fg: '#9f1239', bg: 'rgba(244, 63, 94, 0.14)' },
  bond: { label: '伴侶', fg: '#9d174d', bg: 'rgba(236, 72, 153, 0.14)' },
  deskFault: { label: '故障', fg: '#9a3412', bg: 'rgba(249, 115, 22, 0.15)' },
  deskDestroyed: { label: '損毀', fg: '#991b1b', bg: 'rgba(239, 68, 68, 0.15)' },
  deskRestored: { label: '修復', fg: '#115e59', bg: 'rgba(20, 184, 166, 0.14)' },
  plugIn: { label: '插入', fg: '#3f3f46', bg: 'rgba(113, 113, 122, 0.14)' },
  unplug: { label: '拔出', fg: '#52525b', bg: 'rgba(161, 161, 170, 0.16)' },
};

export function formatSimEventText(evt) {
  if (!evt) return '';
  switch (evt.type) {
    case 'birth': {
      const pTxt =
        Array.isArray(evt.parentIds) && evt.parentIds.length >= 2
          ? `父母 #${evt.parentIds[0]}×#${evt.parentIds[1]}，`
          : '初代，';
      return `#${evt.fairyId} 誕生於桌機 #${evt.deskId}（${pTxt}H:${evt.hue}°${evt.isMutant ? ' 突變' : ''}）`;
    }
    case 'death': {
      const causeZh = evt.cause === 'charge_exhausted' ? '電量耗盡' : '自然老死';
      return `#${evt.fairyId} 離世（桌機 #${evt.deskId}，${causeZh}）`;
    }
    case 'bond':
      return `#${evt.fairyAId} 與 #${evt.fairyBId} 共處滿 100h 結成伴侶`;
    case 'plugIn':
      return `#${evt.fairyId} 插入桌機 #${evt.deskId} USB`;
    case 'unplug':
      return `#${evt.fairyId} 自桌機 #${evt.deskId} 拔出`;
    case 'deskFault':
      return `桌機 #${evt.deskId} 發生故障${evt.ownerId ? `（#${evt.ownerId} 失憶）` : ''}`;
    case 'deskDestroyed':
      return `桌機 #${evt.deskId} 硬碟損毀${evt.ownerId ? `（#${evt.ownerId} 紀錄清空）` : ''}`;
    case 'deskRestored':
      return `桌機 #${evt.deskId} ${evt.isDiskReplaced ? '更換硬碟復原' : '修復恢復正常'}`;
    default:
      return JSON.stringify(evt);
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 觸控裝置沒有鍵盤：移除提示與按鈕文字中的按鍵說明 */
function stripKeyHints(text) {
  return String(text ?? '')
    .replace(/（按任意移動鍵或 Esc 取消）/g, '')
    .replace(/\s*[·｜]\s*按 [ER] [^·｜（]*/g, '')
    .replace(/按 [ER] /g, '')
    .replace(/\s*\((?:Esc|[A-Z])\)/g, '');
}

function hueSwatchCss(isOriginal, hueDeg, healthPct = 100) {
  if (isOriginal) return 'rgb(196, 203, 214)';
  const sat = Math.round(Math.max(12, Math.min(72, 48 * (healthPct / 100))));
  return `hsl(${Math.round(hueDeg)}, ${sat}%, 58%)`;
}

function formatGameClock(worldDays) {
  const safeDays = Math.max(0, Number(worldDays) || 0);
  const dayIndex = Math.floor(safeDays) + 1;
  const phase = safeDays - Math.floor(safeDays);
  // phase = 0.0 對應清晨 05:36，phase = 0.6 對應傍晚 20:00（換氣口密封時刻）
  const totalMinutes = Math.floor(((phase * 24.0 + 5.6) % 24.0) * 60.0);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `DAY ${dayIndex} · ${hh}:${mm}`;
}

export function createSimulationOverlayUI({
  getAuthority,
  getSim,
  camera,
  rendererDom,
  pickEntityAtRay,
  isInputBlocked,
  onSelectChange,
  onFocusPosition,
  onSetCameraMode,
  getCameraModeState,
  onUpdateFollowParams,
  onTriggerPresetView,
  onToggleFlyMode,
  getControlMode,
  // 設定與除錯回呼
  getAppSettings,
  onUpdateQuality,
  onToggleAutoQuality,
  onUpdateFairyVisuals,
  onUpdateGlassOpacity,
  onUpdateLighting,
  onUpdateDiversityStrength,
  onUpdateFlightStyle,
  onSelectScalePreset,
  onApplyCustomSimReset,
  onToggleNavigation,
  onToggleSpreadInitialAges,
  onChangeWorldDistanceScale,
  onToggleHeatmap,
  onToggleSelectedPath,
  onToggleXray,
  onCaptureSnapshot,
  isLiteDevice = false,
  onPilotZoom,
  onSpawnStressCrowd,
  onClearAllFairies,
  onUpdateAdvancedRender,
  onOpenMainMenu,
  // 操控精靈模式回呼
  onEnterPilotMode,
  onExitPilotMode,
  onTogglePilotViewMode,
  getPilotModeState,
  onTriggerPilotUsb,
  onTriggerPilotAutoReturn,
  onCancelPilotAutoReturn,
  onCancelPilotAutoFly,
  onHandOffPilotToAiHome,
  onToggleAutoReturnAssist,
  onToggleNorthGateDiag,
  onSpawnAndPilot,
  onFallbackPilotNearest,
  onPilotAnotherFairy,
  onDismissPilotDeathNotice,
  onTouchMoveControl,
  onTouchLookDelta,
  isModalBlockingPilotHud,
  // 解謎模式回呼
  getPuzzleState,
  onTogglePuzzleMode,
  onChangePuzzleSpeed,
  onTogglePuzzleDirectRead,
  onOpenPuzzleDeskDirectory,
  onAutoFlyToNorthGate,
  // 桌機故事螢幕、線索板、北側維修門與本機存檔回呼
  onOpenDeskScreen,
  onToggleClueBoard,
  onRequestResetInvestigation,
  getNorthGateStatus,
  onPlugNorthGate,
  onFocusNorthGate,
  onClearMarkedDesk,
  onManualSave,
  onExportSaveJson,
  onImportSaveJsonFile,
}) {
  const resolveAuthority = () => (getAuthority ? getAuthority() : getSim?.());
  // 選取狀態：null | { type: 'fairy', id: number } | { type: 'desk', id: number }
  let selection = null;
  let memoryLogExpanded = false;
  let deskLogExpanded = true;
  let showPlugEvents = false;
  let helpVisible = false;
  let spawnLimitPromptState = null; // null | { message, nearestFairyId, pendingDeskId }

  // 單一面板：預設收合成一行；是否展開記在 localStorage。設定區每次重新整理後預設關閉
  const PANEL_STORAGE_KEY = 'aerae.panel';
  let expanded = false;
  let hintOpen = false;
  let settingsOpen = false;
  try {
    const saved = JSON.parse(window.localStorage.getItem(PANEL_STORAGE_KEY));
    expanded = saved?.expanded === true;
    hintOpen = saved?.hintOpen === true;
  } catch (_) {}

  function persistPanelState() {
    try {
      window.localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify({ expanded, hintOpen }));
    } catch (_) {}
  }

  // 小螢幕條件與 mobile.css 相同；含手機橫向（寬度超過 768 但高度很矮）
  const isCompactViewport = () => {
    try {
      return Boolean(window.matchMedia?.('(max-width: 768px), (max-height: 500px)')?.matches);
    } catch (_) {
      return false;
    }
  };

  let wasPilotActive = false;
  let lastPilotFairyId = null;

  let lastRenderStamp = 0;
  let lastPickDurationMs = 0;

  const root = document.createElement('div');
  root.id = 'formal-ui-root';
  root.innerHTML = `
    <style>
      #formal-ui-root {
        --panel-bg: var(--ae-glass);
        --panel-bg-strong: rgba(244, 248, 250, 0.94);
        --panel-sub-bg: transparent;
        --panel-border: var(--ae-line);
        --txt-main: var(--ae-ink);
        --txt-sec: rgba(14, 26, 43, 0.86);
        --txt-sub: rgba(14, 26, 43, 0.86);
        --txt-muted: rgba(14, 26, 43, 0.7);
        --btn-bg: transparent;
        --btn-hover: rgba(14, 26, 43, 0.06);
        --btn-border: var(--ae-line);
        --btn-active-bg: var(--ae-ice);
        --btn-active-fg: var(--ae-ink);
        font-family: var(--ae-sans);
        color: var(--txt-main);
        font-size: 12px;
        line-height: 1.45;
        user-select: none;
      }

      .f-card {
        background: var(--panel-bg);
        border: 1px solid var(--panel-border);
        border-radius: 6px;
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
      }

      .f-btn {
        appearance: none;
        background: var(--btn-bg);
        color: var(--txt-main);
        border: 1px solid var(--btn-border);
        border-radius: 7px;
        padding: 4px 9px;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
        white-space: nowrap;
      }
      .f-btn:hover {
        background: var(--btn-hover);
        border-color: rgba(24, 24, 27, 0.28);
      }
      .f-btn.active {
        background: var(--btn-active-bg);
        border-color: var(--btn-active-bg);
        color: var(--btn-active-fg);
        font-weight: 600;
      }
      .f-btn.sm {
        padding: 2px 7px;
        font-size: 11px;
        border-radius: 6px;
      }
      .f-btn.ghost {
        background: transparent;
        border-color: transparent;
        color: var(--txt-sec);
        padding: 2px 6px;
      }
      .f-btn.ghost:hover {
        background: rgba(24, 24, 27, 0.06);
      }
      .f-btn.warn {
        background: rgba(254, 243, 199, 0.85);
        border-color: rgba(217, 119, 6, 0.35);
        color: #92400e;
      }
      .f-btn.danger {
        background: rgba(254, 226, 226, 0.85);
        border-color: rgba(220, 38, 38, 0.35);
        color: #991b1b;
      }
      .f-btn.ok {
        background: rgba(209, 250, 229, 0.85);
        border-color: rgba(5, 150, 105, 0.35);
        color: #065f46;
      }

      .f-link-chip {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 6px;
        margin: 1px 2px 1px 0;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.9);
        border: 1px solid rgba(24, 24, 27, 0.14);
        color: #18181b;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
      }
      .f-link-chip:hover {
        background: #e4e4e7;
      }

      .day-prog-wrap {
        display: flex;
        flex-direction: column;
        gap: 2px;
        width: 100px;
      }
      .day-prog-track {
        position: relative;
        width: 100%;
        height: 6px;
        border-radius: 999px;
        background: rgba(24, 24, 27, 0.10);
        overflow: hidden;
      }
      .day-prog-dayzone {
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        width: 60%;
        background: rgba(245, 158, 11, 0.22);
        border-right: 1px solid rgba(24, 24, 27, 0.28);
      }
      #ui-day-prog-fill {
        position: relative;
        height: 100%;
        width: 0%;
        background: #3f3f46;
        border-radius: 999px;
      }
      .day-prog-caption {
        display: flex;
        justify-content: space-between;
        font-size: 9.5px;
        color: var(--txt-muted);
        line-height: 1;
      }
      .speed-cluster {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      /* 統計小面板 */
      .stats-grid {
        display: grid;
        grid-template-columns: 1fr 1fr 1fr;
        gap: 6px;
      }
      .stat-cell {
        padding: 6px 8px;
        border-radius: 8px;
        background: var(--panel-sub-bg);
        border: 1px solid rgba(24, 24, 27, 0.06);
        display: flex;
        flex-direction: column;
        gap: 1px;
      }
      .stat-cell span {
        font-size: 10.5px;
        color: var(--txt-muted);
      }
      .stat-cell strong {
        font-size: 13px;
        font-variant-numeric: tabular-nums;
        color: var(--txt-main);
      }
      .desk-dist-bar {
        display: flex;
        height: 6px;
        border-radius: 999px;
        overflow: hidden;
        background: rgba(24, 24, 27, 0.08);
      }
      .desk-dist-legend {
        display: flex;
        justify-content: space-between;
        font-size: 10.5px;
        color: var(--txt-sec);
        font-variant-numeric: tabular-nums;
      }

      .kv-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 5px;
      }
      .kv-box {
        padding: 5px 8px;
        border-radius: 7px;
        background: var(--panel-sub-bg);
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
      }
      .kv-box .k { color: var(--txt-muted); }
      .kv-box .v { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--txt-main); }

      .sub-sec {
        padding: 7px 9px;
        border-radius: 8px;
        background: var(--panel-sub-bg);
        border: 1px solid rgba(24, 24, 27, 0.06);
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .sub-sec-title {
        font-size: 11px;
        font-weight: 600;
        color: var(--txt-sec);
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .trait-row {
        display: grid;
        grid-template-columns: 44px 1fr 34px;
        align-items: center;
        gap: 6px;
        font-size: 11px;
      }
      .trait-track {
        height: 5px;
        border-radius: 999px;
        background: rgba(24, 24, 27, 0.10);
        overflow: hidden;
      }
      .trait-fill {
        height: 100%;
        border-radius: 999px;
        background: #52525b;
      }
      .mini-list {
        max-height: 120px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: 11px;
        user-select: text;
      }
      .evt-item {
        padding: 4px 6px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.68);
        border: 1px solid rgba(24, 24, 27, 0.06);
        cursor: pointer;
        transition: background 0.12s ease;
        line-height: 1.38;
      }
      .evt-item:hover {
        background: #ffffff;
        border-color: rgba(24, 24, 27, 0.20);
      }
      .evt-badge {
        display: inline-block;
        padding: 0 5px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 600;
        margin: 0 3px;
      }

      /* 表單滑桿列 */
      .ctrl-row {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .ctrl-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11.5px;
        color: var(--txt-sec);
      }
      .ctrl-head strong {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        color: var(--txt-main);
      }
      #formal-ui-root input[type="range"] {
        width: 100%;
        accent-color: #3f3f46;
        cursor: pointer;
        margin: 0;
      }
      #formal-ui-root input[type="checkbox"] {
        accent-color: #27272a;
        cursor: pointer;
      }
      #formal-ui-root input[type="number"] {
        width: 78px;
        padding: 3px 6px;
        border-radius: 6px;
        border: 1px solid rgba(24, 24, 27, 0.18);
        background: #ffffff;
        color: #18181b;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
      }

      #ui-cam-buttons-wrap {
        padding: 7px 10px;
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      #ui-cam-buttons-wrap .kbd-tag {
        display: inline-block;
        padding: 0 4px;
        margin-right: 3px;
        border-radius: 4px;
        background: rgba(24, 24, 27, 0.08);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px;
        color: var(--txt-sec);
      }
      #ui-cam-buttons-wrap .f-btn.active .kbd-tag {
        background: rgba(255, 255, 255, 0.22);
        color: #ffffff;
      }

      /* ? 鍵盤快捷鍵說明視窗 */
      #ui-help-backdrop {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 90;
        background: rgba(24, 24, 27, 0.24);
        backdrop-filter: blur(4px);
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      #ui-help-backdrop.visible {
        display: flex;
      }
      .help-dialog {
        width: min(440px, 94vw);
        background: var(--panel-bg-strong);
        border: 1px solid var(--panel-border);
        border-radius: 14px;
        box-shadow: 0 20px 48px rgba(15, 23, 42, 0.18);
        padding: 16px 18px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .kbd-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 5px 0;
        border-bottom: 1px solid rgba(24, 24, 27, 0.07);
        font-size: 12px;
      }
      .kbd-key {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        padding: 2px 7px;
        border-radius: 6px;
        background: #f4f4f5;
        border: 1px solid rgba(24, 24, 27, 0.16);
        font-size: 11px;
        font-weight: 600;
        color: #18181b;
      }

      #formal-ui-root .touch-only {
        display: none;
      }
      /* ==================== 操控一隻精靈（Pilot Mode）四角 HUD 與觸控控制層 ==================== */
      #ui-pilot-hud {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 34;
        pointer-events: none;
        transition: opacity 0.16s ease;
      }
      #ui-pilot-hud.visible {
        display: block;
      }
      #ui-pilot-hud.modal-occluded,
      #ui-fab-pilot.modal-occluded,
      #pilot-touch-layer.modal-occluded {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      #pilot-hud-bottom {
        position: fixed;
        bottom: 12px;
        left: 50%;
        transform: translateX(-50%);
        width: min(680px, calc(100vw - 24px));
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        pointer-events: none;
      }
      #pilot-hud-bottom > * {
        pointer-events: auto;
      }
      .pilot-prompt-bar {
        display: none;
        padding: 6px 14px;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 500;
        color: var(--ae-ink);
        background: rgba(244, 248, 250, 0.9);
        border: 1px solid var(--ae-line);
        align-items: center;
        gap: 8px;
        max-width: 100%;
        flex-wrap: wrap;
        justify-content: center;
      }
      .pilot-prompt-bar.visible {
        display: inline-flex;
      }
      .pilot-compass {
        width: 17px;
        height: 17px;
        border-radius: 50%;
        background: rgba(24, 24, 27, 0.08);
        border: 1px solid rgba(24, 24, 27, 0.16);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
      }
      #pilot-controls-bar {
        padding: 0;
        display: inline-flex;
        flex-direction: column;
        align-items: stretch;
        min-width: 176px;
        max-width: 100%;
        font-size: 11px;
        color: var(--txt-sub);
      }
      #pilot-controls-head {
        padding: 5px 12px;
        min-height: 28px;
        max-height: 34px;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        cursor: pointer;
        border-bottom: 1px solid rgba(24, 24, 27, 0.08);
      }
      #pilot-controls-bar.collapsed #pilot-controls-head {
        border-bottom: none;
      }
      #pilot-controls-body {
        padding: 6px 11px;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        justify-content: center;
      }
      #pilot-controls-bar.collapsed #pilot-controls-body {
        display: none;
      }

      /* 生成達上限或無空置桌機時的簡短備援提示卡 */
      #ui-spawn-limit-card {
        display: none;
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        z-index: 89;
        width: min(350px, 90vw);
        padding: 16px 18px;
        flex-direction: column;
        gap: 10px;
        text-align: center;
        background: var(--panel-bg-strong);
      }
      #ui-spawn-limit-card.visible {
        display: flex;
      }

      /* 手機／觸控裝置專用控制層（桌面滑鼠裝置隱藏） */
      #pilot-touch-layer {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 32;
        pointer-events: none;
        user-select: none;
        -webkit-user-select: none;
      }
      #pilot-touch-layer.visible {
        display: block;
      }
      #pilot-touch-look-pad {
        position: fixed;
        inset: 0;
        pointer-events: auto;
        touch-action: none;
      }
      #pilot-joy-zone {
        position: fixed;
        left: 20px;
        bottom: 76px;
        width: 116px;
        height: 116px;
        border-radius: 50%;
        background: rgba(250, 250, 252, 0.68);
        border: 1.5px solid rgba(24, 24, 27, 0.18);
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.10);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        pointer-events: auto;
        touch-action: none;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      #pilot-joy-knob {
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: rgba(39, 39, 42, 0.82);
        border: 1.5px solid rgba(255, 255, 255, 0.75);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
        transform: translate(0px, 0px);
        pointer-events: none;
      }
      #pilot-touch-vert {
        position: fixed;
        right: 20px;
        bottom: 78px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: auto;
        touch-action: none;
      }
      .pilot-touch-vbtn {
        width: 54px;
        height: 50px;
        border-radius: 14px;
        border: 1.5px solid rgba(24, 24, 27, 0.18);
        background: rgba(250, 250, 252, 0.84);
        color: #18181b;
        font-size: 12px;
        font-weight: 700;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        line-height: 1.15;
        box-shadow: 0 8px 20px rgba(15, 23, 42, 0.10);
        touch-action: none;
        user-select: none;
      }
      .pilot-touch-vbtn.pressed {
        background: #27272a;
        color: #fafafa;
      }
      /* 精靈離世旅程結束提示卡片 */
      #ui-pilot-death-card {
        display: none;
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        z-index: 88;
        width: min(360px, 90vw);
        padding: 18px 20px;
        flex-direction: column;
        gap: 10px;
        text-align: center;
        background: var(--panel-bg-strong);
      }
      #ui-pilot-death-card.visible {
        display: flex;
      }
      .spd-btn.disabled-cap {
        opacity: 0.38;
      }

    </style>

    <!-- 1. 單一面板：平常只有一行，按「展開」往下打開 -->
    <div id="ui-top-bar" class="f-card">
      <button type="button" id="ui-top-head" aria-expanded="false" aria-controls="ui-top-body">
        <i id="ui-phase-dot"></i>
        <span id="ui-clock-text" class="caps">DAY 1 · 05:36</span>
        <span id="ui-head-info"></span>
        <span id="ui-top-arrow">展開</span>
      </button>
      <div id="ui-top-body" hidden>
        <section id="panel-pilot" hidden>
          <div class="panel-row">
            <strong id="pilot-title">Aera · 空靈 #1</strong>
            <span id="pilot-state-pill" class="tag"></span>
            <span id="pilot-charge-tag" class="tag"></span>
          </div>
          <dl class="panel-facts">
            <div><dt>健康</dt><dd id="pilot-val-health">--%</dd></div>
            <div><dt>年齡</dt><dd id="pilot-val-age">-- 日</dd></div>
            <div><dt>目前桌機</dt><dd id="pilot-lbl-desk">#1</dd></div>
            <div><dt>距離與方向</dt><dd>
            <span class="pilot-compass" title="自己桌機相對鏡頭方向">
              <svg id="pilot-arrow-svg" width="11" height="11" viewBox="0 0 12 12" style="transform:rotate(0deg);transition:transform 0.08s linear;">
                <path d="M6 1 L10 10 L6 8 L2 10 Z" fill="#18181b" />
              </svg>
            </span>
            <span id="pilot-val-desk">-- m</span></dd></div>
          </dl>
        </section>

        <!-- 點選精靈、桌機或北門後的資訊 -->
        <section id="ui-inspector-card" hidden>
          <div class="panel-row">
            <strong id="insp-title">選取資訊</strong>
            <button type="button" class="f-btn sm" id="insp-btn-focus" title="緩動鏡頭至此目標">定位</button>
            <button type="button" class="f-btn sm" id="insp-btn-close" title="取消選取 (Esc)">取消選取</button>
          </div>
          <div id="ui-inspector-body"></div>
        </section>

        <section id="panel-actions">
          <div class="panel-buttons">
            <button type="button" class="f-btn" id="ui-btn-desk-dir" hidden>桌機目錄</button>
            <button type="button" class="f-btn" id="ui-btn-clueboard" title="開啟調查線索板 (J)">線索板<span class="key-hint"> (J)</span></button>
            <button type="button" class="f-btn" id="ui-btn-main-menu" title="回到模式選擇畫面">主選單</button>
            <button type="button" class="f-btn" id="ui-btn-settings" aria-expanded="false">設定</button>
            <button type="button" class="f-btn no-touch" id="ui-btn-spawn-pilot" title="生成一隻精靈並附身">附身一隻</button>
          </div>
          <div id="ui-puzzle-strip" hidden>
            <span id="ui-puzzle-status">解謎模式</span>
            <label>
              <span>倍速</span>
              <input type="range" id="ui-puz-spd-slider" min="1" max="6" step="0.5" value="3" />
              <strong id="ui-puz-spd-val">3.0×</strong>
            </label>
            <label>
              <input type="checkbox" id="ui-chk-puz-direct" checked />
              <span>直接閱讀</span>
            </label>
            <button type="button" class="f-btn sm" id="ui-btn-fly-north" hidden>前往北門</button>
          </div>
        </section>

        <section id="ui-settings" hidden>
          <details open>
            <summary>時間與模式</summary>
          <div class="day-prog-wrap" title="每日日夜進度（前 60% 為白天日照期）">
            <div class="day-prog-track">
              <div class="day-prog-dayzone"></div>
              <div id="ui-day-prog-fill"></div>
            </div>
            <div class="day-prog-caption"><span>清晨</span><span>60%日落</span><span>午夜</span></div>
          </div>
          <div class="speed-cluster">
            <button type="button" class="f-btn sm" id="ui-btn-pause">暫停</button>
            <button type="button" class="f-btn sm spd-btn active" data-mult="1">1×</button>
            <button type="button" class="f-btn sm spd-btn" data-mult="5">5×</button>
            <button type="button" class="f-btn sm spd-btn" data-mult="20">20×</button>
            <button type="button" class="f-btn sm spd-btn" data-mult="100">100×</button>
          </div>
          <label class="check-row">
            <input type="checkbox" id="ui-chk-puzzle-mode" />
            <span>解謎模式（不耗電，可自動飛往桌機）</span>
          </label>
          <label class="check-row">
            <input type="checkbox" id="set-auto-return" checked />
            <span>自動返家輔助（低電量或近天黑提示<span class="key-hint">，按 H 返家</span>）</span>
          </label>
          </details>
          <details open>
            <summary>畫質、聲音與世界大小</summary>
          <div class="ctrl-row">
            <div class="ctrl-head">
              <span>畫質預設</span>
              <span style="display:inline-flex;align-items:center;gap:8px;">
                <label style="display:inline-flex;align-items:center;gap:4px;font-size:11px;cursor:pointer;" title="連續 5s <40 FPS 自動降一級；連續 20s >58 FPS 自動升一級；手動切換後自動關閉">
                  <input type="checkbox" id="set-auto-qual" checked />
                  <span>自動品質</span>
                </label>
                <strong id="set-qual-label">中</strong>
              </span>
            </div>
            <div style="display:flex;gap:4px;">
              <button type="button" class="f-btn sm qual-btn" data-q="low" style="flex:1;">低</button>
              <button type="button" class="f-btn sm qual-btn active" data-q="medium" style="flex:1;">中</button>
              <button type="button" class="f-btn sm qual-btn" data-q="high" style="flex:1;">高</button>
            </div>
          </div>

          <div class="sub-sec" id="set-audio-section" style="display:none;">
            <div class="sub-sec-title">
              <span>聲音系統</span>
              <button type="button" class="f-btn sm" id="set-audio-mute">靜音 (M)</button>
            </div>
            <div class="ctrl-row">
              <div class="ctrl-head"><span>總音量</span><strong id="set-audio-vol-val">35%</strong></div>
              <input type="range" id="set-audio-vol" min="0" max="1" step="0.01" value="0.35" />
            </div>
          </div>

          <div class="ctrl-row">
            <div class="ctrl-head"><span>世界大小</span><strong id="set-world-size">中</strong></div>
            <button type="button" class="f-btn sm" id="set-btn-world-size">到主選單更換（會開新世界）</button>
          </div>
          </details>
          <details>
            <summary>視角</summary>
      <div id="ui-cam-buttons-wrap">
        <button type="button" class="f-btn sm preset-cam-btn" data-view="birdseye"><span class="kbd-tag">1</span>鳥瞰</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="hub"><span class="kbd-tag">2</span>大廳</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="notch_garden"><span class="kbd-tag">3</span>凹口花園</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="ring_walk"><span class="kbd-tag">4</span>環城步道</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="fairy_closeup"><span class="kbd-tag">5</span>精靈特寫</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="fairy"><span class="kbd-tag">0</span>精靈視角 0.1m</button>
        <button type="button" class="f-btn sm" id="ui-btn-flymode"><span class="kbd-tag">F</span>軌道模式</button>
      </div>
          </details>
          <details>
            <summary>統計</summary>
          <div class="stats-grid">
            <div class="stat-cell"><span>精靈數</span><strong id="st-fairies">0 / 0</strong></div>
            <div class="stat-cell"><span>伴侶數</span><strong id="st-couples">0</strong></div>
            <div class="stat-cell"><span>平均年齡</span><strong id="st-avg-age">0.0 日</strong></div>
          </div>
          <div class="sub-sec" style="gap:4px;">
            <div class="sub-sec-title">
              <span>桌機狀態分佈（共 192 台）</span>
              <span id="st-avg-charge" style="font-weight:500;color:var(--txt-muted);">均電 --%</span>
            </div>
            <div class="desk-dist-bar">
              <div id="bar-d-ok" style="width:4%;background:#10b981;"></div>
              <div id="bar-d-fault" style="width:0%;background:#f59e0b;"></div>
              <div id="bar-d-dest" style="width:0%;background:#ef4444;"></div>
              <div id="bar-d-inac" style="width:96%;background:#d4d4d8;"></div>
            </div>
            <div class="desk-dist-legend">
              <span>正常 <strong id="st-d-ok">0</strong></span>
              <span>故障 <strong id="st-d-fault">0</strong></span>
              <span>損毀 <strong id="st-d-dest">0</strong></span>
              <span>未啟用 <strong id="st-d-inac">0</strong></span>
            </div>
          </div>
          </details>
          <details>
            <summary>事件 <small id="ev-count-badge"></small></summary>
          <div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;color:var(--txt-muted);">
            <span>點擊任一事件可將鏡頭帶往發生位置</span>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="checkbox" id="ev-chk-plug" />
              <span>含插拔</span>
            </label>
          </div>
          <div id="ui-events-list" class="mini-list"></div>
          </details>
          <details>
            <summary>存檔與調查進度</summary>
          <div class="sub-sec">
            <div class="sub-sec-title">
              <span>本機存檔（IndexedDB）</span>
              <span id="set-save-status" style="font-weight:400;font-size:10.5px;color:var(--txt-muted);">每 60s 自動存檔</span>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;">
              <button type="button" class="f-btn sm" id="set-btn-save-now">手動存檔</button>
              <button type="button" class="f-btn sm" id="set-btn-export-save">匯出 JSON</button>
              <button type="button" class="f-btn sm" id="set-btn-import-save">匯入 JSON</button>
            </div>
            <button type="button" class="f-btn sm danger" id="set-btn-reset-inv" style="width:100%;margin-top:3px;">重設調查進度</button>
            <input type="file" id="set-file-import-save" accept=".json,application/json" style="display:none;" />
          </div>

          </details>
          <details>
            <summary>外觀與飛行風格</summary>
          <div class="ctrl-row">
            <div class="ctrl-head"><span>顯示放大倍率</span><strong id="set-scale-val">8.0×</strong></div>
            <input type="range" id="set-scale-slider" min="1" max="16" step="0.5" value="8" />
          </div>

          <div class="ctrl-row">
            <div class="ctrl-head"><span>玻璃不透明度</span><strong id="set-glass-val">0.50</strong></div>
            <input type="range" id="set-glass-slider" min="0.05" max="0.85" step="0.01" value="0.50" />
          </div>

          <div class="ctrl-row">
            <div class="ctrl-head"><span>燈光色溫</span><strong id="set-temp-val">6300 K</strong></div>
            <input type="range" id="set-temp-slider" min="4500" max="8000" step="50" value="6300" />
          </div>

          <div class="ctrl-row">
            <div class="ctrl-head"><span>暖色強度</span><strong id="set-warm-val">0.00</strong></div>
            <input type="range" id="set-warm-slider" min="0" max="1" step="0.02" value="0" />
          </div>

          <div class="ctrl-row">
            <div class="ctrl-head"><span>行為多樣化強度 (放開重開)</span><strong id="set-div-val">0.70</strong></div>
            <input type="range" id="set-div-slider" min="0" max="1" step="0.05" value="0.70" />
          </div>

          <div class="sub-sec">
            <div class="sub-sec-title"><span>飛行風格（顯示層自然化）</span></div>
            <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
              <input type="checkbox" id="set-nat-enable" checked />
              <span>啟用自然化平滑與傾斜飄動</span>
            </label>
            <div class="ctrl-row">
              <div class="ctrl-head"><span>位置平滑時間</span><strong id="set-smooth-val">0.20 s</strong></div>
              <input type="range" id="set-smooth-slider" min="0.08" max="0.45" step="0.01" value="0.20" />
            </div>
            <div class="ctrl-row">
              <div class="ctrl-head"><span>身體傾斜強度 (≤15°)</span><strong id="set-tilt-val">1.00</strong></div>
              <input type="range" id="set-tilt-slider" min="0" max="2" step="0.05" value="1.00" />
            </div>
            <div class="ctrl-row">
              <div class="ctrl-head"><span>飛行飄動強度</span><strong id="set-sway-val">1.00</strong></div>
              <input type="range" id="set-sway-slider" min="0" max="2" step="0.05" value="1.00" />
            </div>
            <div class="ctrl-row">
              <div class="ctrl-head"><span>翅膀隨速度變化強度</span><strong id="set-wing-val">1.00</strong></div>
              <input type="range" id="set-wing-slider" min="0" max="2" step="0.05" value="1.00" />
            </div>
          </div>
          </details>
          <details id="ui-advanced">
            <summary>進階<span class="key-hint"> (D)</span></summary>
          <label class="check-row">
            <input type="checkbox" id="set-chk-north-gate-diag" />
            <span>顯示北門診斷</span>
          </label>
        <!-- 5a. 效能監控與快照 -->
        <div class="sub-sec">
          <div id="dbg-perf-mount"></div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:3px;font-size:10.5px;color:var(--txt-muted);">
            <span>上次點選反應: <strong id="dbg-pick-ms" style="color:var(--txt-main);">0.00 ms</strong></span>
            <button type="button" class="f-btn sm" id="dbg-btn-snapshot">效能快照</button>
          </div>
        </div>

        <!-- 5b. 規模預設與模擬參數 -->
        <div class="sub-sec">
          <div class="sub-sec-title">
            <span>規模預設與模擬重設</span>
            <span id="dbg-preset-tag" style="font-weight:500;color:var(--txt-muted);">small</span>
          </div>
          <div style="display:flex;gap:4px;">
            <button type="button" class="f-btn sm dbg-scale-btn active" data-scale="small" style="flex:1;">Small (8桌)</button>
            <button type="button" class="f-btn sm dbg-scale-btn" data-scale="medium" style="flex:1;">Medium (48桌)</button>
            <button type="button" class="f-btn sm dbg-scale-btn" data-scale="large" style="flex:1;">Large (192桌)</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:2px;">
            <label style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">初始數 <input type="number" id="dbg-init-n" min="1" max="150" value="2" /></label>
            <label style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">桌機數 <input type="number" id="dbg-desk-n" min="2" max="192" value="8" /></label>
            <label style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">上限數 <input type="number" id="dbg-max-n" min="2" max="192" value="6" /></label>
            <label style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">種子 <input type="number" id="dbg-seed" value="20261221" /></label>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
            <input type="checkbox" id="dbg-chk-nav" checked />
            <span>啟用 A* 導航避障（關＝直線對照）</span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
            <input type="checkbox" id="dbg-chk-spread-age" checked />
            <span>初始年齡分散 0–250 日</span>
          </label>
          <div class="ctrl-row">
            <div class="ctrl-head"><span>距離換算係數</span><strong id="dbg-dist-val">0.15</strong></div>
            <input type="range" id="dbg-dist-slider" min="0.10" max="1.00" step="0.01" value="0.15" />
          </div>
          <button type="button" class="f-btn sm" id="dbg-btn-reset-sim">套用自訂參數並重開模擬</button>
        </div>

        <!-- 5c. 視覺除錯與快速選取 -->
        <div class="sub-sec">
          <div class="sub-sec-title"><span>視覺檢查與編號選取</span></div>
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
            <input type="checkbox" id="dbg-chk-heatmap" />
            <span>顯示停留位置熱度圖（俯視）</span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
            <input type="checkbox" id="dbg-chk-path" />
            <span>顯示除錯線（選取時當日路徑與目標）</span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
            <input type="checkbox" id="dbg-chk-xray" />
            <span>長袍透視檢查模式（X 鍵・25%）</span>
          </label>
          <div style="display:flex;gap:4px;align-items:center;">
            <input type="number" id="dbg-jump-id" min="1" value="1" style="width:58px;" />
            <button type="button" class="f-btn sm" id="dbg-jump-fairy" style="flex:1;">選取精靈</button>
            <button type="button" class="f-btn sm" id="dbg-jump-desk" style="flex:1;">選取桌機</button>
          </div>
        </div>

        <!-- 5d. 規則事件除錯按鈕（作用於目前選取或 #1） -->
        <div class="sub-sec">
          <div class="sub-sec-title">
            <span>規則除錯操作</span>
            <span id="dbg-target-hint" style="font-weight:500;color:var(--txt-muted);">目標: #1</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;">
            <button type="button" class="f-btn sm warn" id="dbg-act-fault">桌機故障</button>
            <button type="button" class="f-btn sm danger" id="dbg-act-destroy">桌機損毀</button>
            <button type="button" class="f-btn sm ok" id="dbg-act-restore">桌機恢復</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
            <button type="button" class="f-btn sm" id="dbg-act-reproduce">強制生育</button>
            <button type="button" class="f-btn sm danger" id="dbg-act-kill">強制死亡</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;font-size:10.5px;color:var(--txt-muted);margin-top:2px;">
            <span>累積老死: <strong id="dbg-cnt-old" style="color:var(--txt-main);">0</strong></span>
            <span>耗盡死亡: <strong id="dbg-cnt-exh" style="color:var(--txt-main);">0</strong></span>
          </div>
        </div>

        <!-- 5e. 分級壓力測試與輔助視角 -->
        <div class="sub-sec">
          <div class="sub-sec-title"><span>LOD 分級壓力測試與輔助視角</span></div>
          <div style="display:flex;gap:4px;align-items:center;">
            <input type="number" id="dbg-crowd-n" min="0" max="300" value="200" style="width:62px;" />
            <button type="button" class="f-btn sm" id="dbg-crowd-spawn" style="flex:1;">隨機生成 N 隻</button>
            <button type="button" class="f-btn sm" id="dbg-crowd-clear">全部移除</button>
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:2px;">
            <button type="button" class="f-btn sm preset-cam-btn" data-view="lobe1_sim">屋 1 模擬區</button>
            <button type="button" class="f-btn sm preset-cam-btn" data-view="courtyard_to_ring">平台望向環城</button>
            <button type="button" class="f-btn sm preset-cam-btn" data-view="fairy_desk_scale">桌機對照 (usb_1)</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;font-size:11px;margin-top:2px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="dbg-chk-sky-sync" checked />日夜同步</label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="dbg-chk-bloom" checked />泛光</label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="dbg-chk-fog" checked />霧氣</label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="dbg-chk-global-sh" />全域陰影</label>
          </div>
        </div>

        <!-- 5f. 聲音系統監控與 10 種合成音測試 -->
        <div class="sub-sec" id="dbg-audio-sec">
          <div class="sub-sec-title">
            <span>聲音監控與測試</span>
            <span id="dbg-audio-voices" style="font-weight:500;color:var(--txt-muted);">持續 0 · 複音 0/12</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:3px;">
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="wing">翅膀</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="charge">充電</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="plugIn">插入</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="rest">休息</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="unplug">拔出</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="death">死亡</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="deskFault">故障</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="deskDestroyed">損毀</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="bond">伴侶</button>
            <button type="button" class="f-btn sm dbg-snd-test" data-snd="birth">出生</button>
          </div>
          <button type="button" class="f-btn sm" id="dbg-snd-seq" style="width:100%;">全部依序播放（1 → 10）</button>
        </div>
          </details>
          <button type="button" class="f-btn sm no-touch" id="ui-tog-help">鍵盤快捷鍵 (?)</button>
        </section>
      </div>
    </div>

    <!-- 6. ? 鍵盤快捷鍵說明視窗 -->
    <div id="ui-help-backdrop">
      <div class="help-dialog">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:14px;color:#18181b;">鍵盤與滑鼠操作說明</strong>
          <button type="button" class="f-btn sm ghost" id="help-btn-close">✕</button>
        </div>
        <div>
          <div class="kbd-row"><span>預設視角：鳥瞰 / 大廳 / 凹口花園 / 環城步道 / 精靈特寫</span><span class="kbd-key">1 – 5</span></div>
          <div class="kbd-row"><span>精靈低空視角（0.1 m）</span><span class="kbd-key">0</span></div>
          <div class="kbd-row"><span>點選精靈或桌機 / 點空白處或再點一次取消選取</span><span class="kbd-key">滑鼠左鍵</span></div>
          <div class="kbd-row"><span>暫停 / 繼續模擬</span><span class="kbd-key">Space</span></div>
          <div class="kbd-row"><span>切換靜音 / 恢復聲音</span><span class="kbd-key">M</span></div>
          <div class="kbd-row"><span>切換軌道相機 / 飛行模式（WASD + QE，Shift 加速）</span><span class="kbd-key">F</span></div>
          <div class="kbd-row"><span>切換精靈長袍透視模式（25% 不透明度）</span><span class="kbd-key">X</span></div>
          <div class="kbd-row"><span>選取精靈後進入操控模式</span><span class="kbd-key">C</span></div>
          <div class="kbd-row"><span>操控模式：水平 / 上升 / 下降 / 視角 / 放開</span><span class="kbd-key">WASD · Space · Shift/Q · V · Esc</span></div>
          <div class="kbd-row"><span>操控模式：插孔 (≤0.55m) 插拔優先 / 螢幕 (≤1.0m) 閱讀</span><span class="kbd-key">E · R</span></div>
          <div class="kbd-row"><span>開啟／關閉全螢幕調查線索板</span><span class="kbd-key">J</span></div>
          <div class="kbd-row"><span>開關「設定」內的進階（預設隱藏）</span><span class="kbd-key">D</span></div>
          <div class="kbd-row"><span>取消選取 / 放開操控 / 關閉視窗</span><span class="kbd-key">Esc</span></div>
          <div class="kbd-row" style="border-bottom:none;"><span>呼叫或關閉本快捷鍵說明</span><span class="kbd-key">?</span></div>
        </div>
      </div>
    </div>

    <!-- 7. 操控精靈模式專屬四角 HUD、觸控控制層與簡短釋放提示卡 -->
    <div id="pilot-touch-layer">
      <div id="pilot-touch-look-pad" title="拖曳旋轉視角"></div>
      <div id="pilot-joy-zone" aria-label="水平飛行搖桿">
        <div id="pilot-joy-knob"></div>
      </div>
      <div id="pilot-touch-vert">
        <button type="button" class="pilot-touch-vbtn" id="pilot-btn-touch-up">▲<span style="font-size:10px;font-weight:500;">上升</span></button>
        <button type="button" class="pilot-touch-vbtn" id="pilot-btn-touch-down">▼<span style="font-size:10px;font-weight:500;">下降</span></button>
      </div>
    </div>

    <!-- 觸控裝置右下角：附身／離開（桌面版以 C／Esc 操作，不顯示） -->
    <button type="button" class="f-btn active touch-only" id="ui-fab-pilot">附身</button>
    <button type="button" class="f-btn touch-only" id="ui-fab-view" title="切換第一人稱／第三人稱" hidden>視角</button>

    <div id="ui-pilot-hud">
      <!-- 情境提示（手機一次只顯示最前面一則）＋預設收合的操作提示 -->
      <div id="pilot-hud-bottom">
        <div id="pilot-interact-bar" class="pilot-prompt-bar">
          <span id="pilot-interact-text"></span>
          <button type="button" class="f-btn sm active" id="pilot-interact-primary-btn" style="display:none;"></button>
          <button type="button" class="f-btn sm" id="pilot-interact-secondary-btn" style="display:none;"></button>
        </div>

        <div id="pilot-low-bat-banner" class="pilot-prompt-bar">
          <span id="pilot-low-bat-text">該回桌機充電了</span>
          <button type="button" class="f-btn sm active" id="pilot-btn-ai-home" style="display:none;">自動回桌機</button>
        </div>

        <div id="pilot-waypoint-bar" class="pilot-prompt-bar">
          <span id="pilot-waypoint-text"></span>
          <button type="button" class="f-btn sm" id="pilot-waypoint-clear">清除標記</button>
        </div>

        <div id="pilot-controls-bar" class="f-card collapsed">
          <div id="pilot-controls-head" title="點擊展開或收合操作提示">
            <span>操作提示</span>
            <span id="pilot-hint-arrow">展開</span>
          </div>
          <div id="pilot-controls-body">
            <span id="pilot-controls-text">WASD 水平 · Space 上升 · Shift/Q 下降 · 拖曳視角 · 滾輪距離 · E 互動 · R 閱讀 · V 視角 · Esc 放開</span>
            <div class="no-touch" style="display:inline-flex;align-items:center;gap:4px;">
              <button type="button" class="f-btn sm" id="pilot-btn-view" title="切換第三人稱／第一人稱視角 (V)">第三人稱 (V)</button>
              <button type="button" class="f-btn sm" id="pilot-btn-leave" title="放開操控回到自由視角 (Esc)">放開 (Esc)</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div id="ui-spawn-limit-card" class="f-card">
      <div style="font-size:14px;font-weight:600;color:#18181b;" id="ui-spawn-limit-msg">目前精靈已達上限</div>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:2px;">
        <button type="button" class="f-btn active" id="ui-btn-fallback-nearest" style="padding:6px 12px;font-weight:600;">改為操控距離最近的一隻</button>
        <button type="button" class="f-btn" id="ui-btn-close-limit" style="padding:6px 12px;">關閉</button>
      </div>
    </div>

    <div id="ui-pilot-death-card" class="f-card">
      <div style="font-size:14.5px;font-weight:600;color:#18181b;" id="pilot-death-title">Aera 已停止運作</div>
      <div id="pilot-death-desc" style="font-size:12px;color:#52525b;line-height:1.55;"></div>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:4px;">
        <button type="button" class="f-btn active" id="pilot-btn-respawn" style="padding:6px 14px;font-weight:600;">再生成一隻</button>
        <button type="button" class="f-btn" id="pilot-btn-another" style="padding:6px 14px;">操控另一隻</button>
        <button type="button" class="f-btn" id="pilot-btn-obs" style="padding:6px 14px;">關閉</button>
      </div>
    </div>

  `;

  document.body.appendChild(root);

  // 將 index.html 內的 #perf-hud 掛載進 D 鍵除錯面板
  const elPerfHud = document.getElementById('perf-hud');
  const elPerfMount = root.querySelector('#dbg-perf-mount');
  if (elPerfHud && elPerfMount) {
    elPerfMount.appendChild(elPerfHud);
    elPerfHud.classList.add('mounted-in-debug');
  }

  // 阻止面板內滑鼠事件穿透觸發場景點選或鏡頭旋轉
  const stopUiEvents = ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel'];
  root.querySelectorAll('.f-card, .help-dialog, .pilot-prompt-bar').forEach((card) => {
    stopUiEvents.forEach((ev) => card.addEventListener(ev, (e) => e.stopPropagation()));
  });
  root.querySelector('#ui-help-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'ui-help-backdrop') setHelpVisible(false);
  });

  // ==================== DOM 參照 ====================
  const elPanel = root.querySelector('#ui-top-bar');
  const elTopHead = root.querySelector('#ui-top-head');
  const elTopBody = root.querySelector('#ui-top-body');
  const elTopArrow = root.querySelector('#ui-top-arrow');
  const elPhaseDot = root.querySelector('#ui-phase-dot');
  const elClockText = root.querySelector('#ui-clock-text');
  const elHeadInfo = root.querySelector('#ui-head-info');
  const elPanelPilot = root.querySelector('#panel-pilot');
  const elSettings = root.querySelector('#ui-settings');
  const elAdvanced = root.querySelector('#ui-advanced');
  const elBtnSettings = root.querySelector('#ui-btn-settings');
  const elWorldSize = root.querySelector('#set-world-size');
  const elDayProgFill = root.querySelector('#ui-day-prog-fill');
  const elPauseBtn = root.querySelector('#ui-btn-pause');
  const spdBtns = Array.from(root.querySelectorAll('.spd-btn'));

  const btnTogHelp = root.querySelector('#ui-tog-help');

  const elStFairies = root.querySelector('#st-fairies');
  const elStCouples = root.querySelector('#st-couples');
  const elStAvgAge = root.querySelector('#st-avg-age');
  const elStAvgCharge = root.querySelector('#st-avg-charge');
  const elBarOk = root.querySelector('#bar-d-ok');
  const elBarFault = root.querySelector('#bar-d-fault');
  const elBarDest = root.querySelector('#bar-d-dest');
  const elBarInac = root.querySelector('#bar-d-inac');
  const elStDOk = root.querySelector('#st-d-ok');
  const elStDFault = root.querySelector('#st-d-fault');
  const elStDDest = root.querySelector('#st-d-dest');
  const elStDInac = root.querySelector('#st-d-inac');

  const elInspCard = root.querySelector('#ui-inspector-card');
  const elInspTitle = root.querySelector('#insp-title');
  const elInspBody = root.querySelector('#ui-inspector-body');
  const elEventsList = root.querySelector('#ui-events-list');
  const elEvCountBadge = root.querySelector('#ev-count-badge');
  const elEvChkPlug = root.querySelector('#ev-chk-plug');

  const elBtnFlyMode = root.querySelector('#ui-btn-flymode');
  const presetCamBtns = Array.from(root.querySelectorAll('.preset-cam-btn'));

  const elHelpBackdrop = root.querySelector('#ui-help-backdrop');
  const elDbgPickMs = root.querySelector('#dbg-pick-ms');

  // ==================== 面板展開、設定與進階 ====================
  function syncPanel() {
    elTopBody.hidden = !expanded;
    elTopHead.setAttribute('aria-expanded', String(expanded));
    elTopArrow.textContent = expanded ? '收合' : '展開';
    elSettings.hidden = !settingsOpen;
    elBtnSettings.setAttribute('aria-expanded', String(settingsOpen));
    elBtnSettings.classList.toggle('active', settingsOpen);
    root.querySelector('#pilot-controls-bar').classList.toggle('collapsed', !hintOpen);
    root.querySelector('#pilot-hint-arrow').textContent = hintOpen ? '收合' : '展開';
  }

  function setExpanded(next, { persist = true } = {}) {
    expanded = Boolean(next);
    if (persist) persistPanelState();
    syncPanel();
    render(performance.now(), true);
  }

  function setSettingsOpen(next) {
    settingsOpen = Boolean(next);
    syncPanel();
    if (settingsOpen) elTopBody.scrollTop = elSettings.offsetTop - elTopBody.offsetTop;
  }

  elTopHead.addEventListener('click', () => setExpanded(!expanded));
  elBtnSettings.addEventListener('click', () => setSettingsOpen(!settingsOpen));
  root.querySelector('#ui-btn-main-menu').addEventListener('click', () => onOpenMainMenu?.());
  root.querySelector('#set-btn-world-size').addEventListener('click', () => onOpenMainMenu?.({ settings: true }));

  // 短訊顯示在面板正下方，需要知道面板目前的底部位置
  new ResizeObserver(() => {
    const bottom = elPanel.offsetTop + elPanel.offsetHeight;
    document.documentElement.style.setProperty('--panel-bottom', `${bottom}px`);
  }).observe(elPanel);

  function setDebugVisible(vis) {
    if (!elAdvanced.isConnected) return;
    elAdvanced.open = Boolean(vis);
    if (elAdvanced.open) {
      settingsOpen = true;
      setExpanded(true, { persist: false });
      elTopBody.scrollTop += elAdvanced.getBoundingClientRect().top - elTopBody.getBoundingClientRect().top;
    }
  }
  const isDebugVisible = () =>
    elAdvanced.isConnected && elAdvanced.open && expanded && settingsOpen;
  elAdvanced.addEventListener('toggle', () => render(performance.now(), true));

  function setHelpVisible(vis) {
    helpVisible = Boolean(vis);
    elHelpBackdrop.classList.toggle('visible', helpVisible);
  }

  btnTogHelp.addEventListener('click', () => setHelpVisible(!helpVisible));
  root.querySelector('#help-btn-close').addEventListener('click', () => setHelpVisible(false));

  // 內容會定時重繪：沒有變化或手指／滑鼠正按著時不重繪，否則按下與放開之間按鈕被換掉會漏掉點擊
  let pressedInPanel = false;
  elTopBody.addEventListener('pointerdown', () => (pressedInPanel = true));
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, () => setTimeout(() => (pressedInPanel = false), 60), true);
  }
  const lastHtml = new WeakMap();
  function setHtml(el, html) {
    if (pressedInPanel || lastHtml.get(el) === html) return;
    lastHtml.set(el, html);
    el.innerHTML = html;
  }

  function showPilotToast(msg, durationMs) {
    showToast(isTouchCapableDevice() ? stripKeyHints(msg) : msg, durationMs);
  }

  // ==================== 時間與速度控制 ====================
  function applySpeed(mult) {
    const sim = resolveAuthority();
    if (!sim) return;
    if (sim.isPaused()) sim.setPaused(false);
    const isPiloting = sim.getControlledFairyId?.() !== null;
    if (isPiloting && mult > 5) {
      sim.setSpeedMultiplier(5);
      showPilotToast('操控模式時間速度自動限制在 1×–5×（已設為 5×）');
    } else {
      sim.setSpeedMultiplier(mult);
    }
    render(performance.now(), true);
  }

  elPauseBtn.addEventListener('click', () => {
    const sim = resolveAuthority();
    if (!sim) return;
    sim.setPaused(!sim.isPaused());
    render(performance.now(), true);
  });

  for (const b of spdBtns) {
    b.addEventListener('click', () => applySpeed(Number(b.dataset.mult) || 1));
  }

  // ==================== 視角列控制 ====================
  for (const b of presetCamBtns) {
    b.addEventListener('click', () => onTriggerPresetView?.(b.dataset.view));
  }
  elBtnFlyMode.addEventListener('click', () => onToggleFlyMode?.());

  // ==================== 選取控制（精靈／桌機／取消選取） ====================
  function setSelection(nextSel) {
    if (!nextSel) {
      selection = null;
      memoryLogExpanded = false;
      onSelectChange?.(null);
      render(performance.now(), true);
      return;
    }
    const norm = {
      type:
        nextSel.type === 'north_gate'
          ? 'north_gate'
          : nextSel.type === 'desk'
            ? 'desk'
            : 'fairy',
      id: Math.trunc(Number(nextSel.id || 1)),
    };
    if (!Number.isFinite(norm.id) || norm.id < 1) return;
    if (!selection || selection.type !== norm.type || selection.id !== norm.id) {
      memoryLogExpanded = false;
      // 點選新目標時展開面板顯示資訊；附身時自動選取自己則不展開
      const isSelf = norm.type === 'fairy' && resolveAuthority()?.getControlledFairyId?.() === norm.id;
      if (!isSelf) {
        expanded = true;
        settingsOpen = false;
        syncPanel();
        elTopBody.scrollTop = 0;
      }
    }
    selection = norm;
    const jumpIn = root.querySelector('#dbg-jump-id');
    if (jumpIn && norm.type !== 'north_gate') jumpIn.value = String(norm.id);
    onSelectChange?.(selection);
    render(performance.now(), true);
  }

  root.querySelector('#insp-btn-close').addEventListener('click', (e) => {
    e.stopPropagation();
    setSelection(null);
  });
  root.querySelector('#insp-btn-focus').addEventListener('click', (e) => {
    e.stopPropagation();
    const sim = resolveAuthority();
    if (!sim || !selection) return;
    if (selection.type === 'north_gate') {
      onFocusNorthGate?.();
    } else if (selection.type === 'fairy') {
      const d = sim.getFairyDetail(selection.id);
      if (d?.pos) onFocusPosition?.(d.pos, { kind: 'fairy', id: d.id });
    } else {
      const d = sim.getDeskDetail(selection.id);
      if (d?.usbPosition) onFocusPosition?.(d.usbPosition, { kind: 'desk', id: d.id });
    }
  });

  // 選取檢視面板內的動態事件委派（跟隨、第一人稱、跳轉伴侶／父母／桌機、展開 memoryLog、點擊事件）
  elInspBody.addEventListener('click', (e) => {
    const actEl = e.target.closest('[data-insp-act]');
    if (!actEl) return;
    const act = actEl.dataset.inspAct;
    if (act === 'pilot' && selection?.type === 'fairy') {
      const pState = getPilotModeState?.();
      if (pState?.active && pState.fairyId === selection.id) {
        onExitPilotMode?.();
      } else {
        onEnterPilotMode?.(selection.id);
      }
      render(performance.now(), true);
    } else if (act === 'follow' && selection?.type === 'fairy') {
      const curMode = getCameraModeState?.()?.trackMode;
      onSetCameraMode?.(curMode === 'follow' ? 'orbit' : 'follow', selection.id);
      render(performance.now(), true);
    } else if (act === 'first_person' && selection?.type === 'fairy') {
      const curMode = getCameraModeState?.()?.trackMode;
      onSetCameraMode?.(curMode === 'first_person' ? 'orbit' : 'first_person', selection.id);
      render(performance.now(), true);
    } else if (act === 'read_screen' && selection?.type === 'desk') {
      onOpenDeskScreen?.(selection.id);
    } else if (act === 'read_fairy_desk') {
      const did = Number(actEl.dataset.id);
      if (Number.isInteger(did) && did >= 1) onOpenDeskScreen?.(did);
    } else if (act === 'plug_north_gate') {
      onPlugNorthGate?.();
    } else if (act === 'pick_fairy') {
      setSelection({ type: 'fairy', id: Number(actEl.dataset.id) });
    } else if (act === 'pick_desk') {
      setSelection({ type: 'desk', id: Number(actEl.dataset.id) });
    } else if (act === 'toggle_memlog') {
      memoryLogExpanded = !memoryLogExpanded;
      render(performance.now(), true);
    } else if (act === 'toggle_desklog') {
      deskLogExpanded = !deskLogExpanded;
      render(performance.now(), true);
    } else if (act === 'focus_evt') {
      const px = Number(actEl.dataset.px);
      const py = Number(actEl.dataset.py);
      const pz = Number(actEl.dataset.pz);
      const deskId = Number(actEl.dataset.deskId) || null;
      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
        onFocusPosition?.({ x: px, y: py, z: pz }, { kind: 'event', deskId });
      }
    }
  });

  elInspBody.addEventListener('input', (e) => {
    if (e.target.id === 'insp-follow-dist' || e.target.id === 'insp-follow-height') {
      const distEl = elInspBody.querySelector('#insp-follow-dist');
      const hEl = elInspBody.querySelector('#insp-follow-height');
      const dVal = distEl ? Number(distEl.value) : undefined;
      const hVal = hEl ? Number(hEl.value) : undefined;
      const dLbl = elInspBody.querySelector('#insp-follow-dist-val');
      const hLbl = elInspBody.querySelector('#insp-follow-height-val');
      if (dLbl && Number.isFinite(dVal)) dLbl.textContent = `${dVal.toFixed(2)} m`;
      if (hLbl && Number.isFinite(hVal)) hLbl.textContent = `${hVal.toFixed(2)} m`;
      onUpdateFollowParams?.({ distance: dVal, heightOffset: hVal });
    }
  });

  // ==================== 滑鼠射線點選（精靈近／中／遠 + 192 台桌機；再按一次或點空白處取消） ====================
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let ptrDownX = 0;
  let ptrDownY = 0;
  let ptrDownTime = 0;

  function performCanvasPick(clientX, clientY) {
    const t0 = performance.now();
    const rect = rendererDom.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    ndc.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);

    const hit = pickEntityAtRay?.(raycaster.ray, rect.height) || null;
    lastPickDurationMs = performance.now() - t0;
    if (elDbgPickMs) elDbgPickMs.textContent = `${lastPickDurationMs.toFixed(2)} ms`;

    if (!hit) {
      // 點擊空白處 -> 取消選取
      if (selection !== null) setSelection(null);
      return { picked: null, durationMs: lastPickDurationMs };
    }

    // 再點一次同一個已選取目標 -> 取消選取
    if (selection && selection.type === hit.type && selection.id === hit.id) {
      setSelection(null);
      return { picked: null, toggledOff: true, durationMs: lastPickDurationMs };
    }

    setSelection({ type: hit.type, id: hit.id });
    return { picked: hit, durationMs: lastPickDurationMs };
  }

  rendererDom.addEventListener('pointerdown', (e) => {
    if (e.button === 0) {
      ptrDownX = e.clientX;
      ptrDownY = e.clientY;
      ptrDownTime = performance.now();
    }
  });

  rendererDom.addEventListener('pointerup', (e) => {
    if (e.button !== 0) return;
    if (isInputBlocked?.()) return;
    // 手指點按本來就會有些微位移，容許範圍比滑鼠大
    const tapSlopPx = e.pointerType === 'touch' ? 12 : 5;
    if (Math.hypot(e.clientX - ptrDownX, e.clientY - ptrDownY) > tapSlopPx) return;
    if (performance.now() - ptrDownTime > 650) return;
    performCanvasPick(e.clientX, e.clientY);
  });

  // ==================== 事件列表點擊帶鏡頭 ====================
  elEvChkPlug.addEventListener('change', () => {
    showPlugEvents = Boolean(elEvChkPlug.checked);
    render(performance.now(), true);
  });

  elEventsList.addEventListener('click', (e) => {
    const row = e.target.closest('.evt-item');
    if (!row) return;
    const px = Number(row.dataset.px);
    const py = Number(row.dataset.py);
    const pz = Number(row.dataset.pz);
    const deskId = Number(row.dataset.deskId) || null;
    if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
      onFocusPosition?.({ x: px, y: py, z: pz }, { kind: 'event', deskId });
    }
  });

  // ==================== 設定面板控制綁定 ====================
  const qualBtns = Array.from(root.querySelectorAll('.qual-btn'));
  for (const qb of qualBtns) {
    qb.addEventListener('click', () => {
      onUpdateQuality?.(qb.dataset.q);
      render(performance.now(), true);
    });
  }
  const elAutoQualChk = root.querySelector('#set-auto-qual');
  if (elAutoQualChk) {
    elAutoQualChk.addEventListener('change', (e) => {
      onToggleAutoQuality?.(Boolean(e.target.checked));
      render(performance.now(), true);
    });
  }

  let liteToastShown = false;

  const bindSlider = (sel, valSel, fmt, onInput, onChange) => {
    const el = root.querySelector(sel);
    const lbl = valSel ? root.querySelector(valSel) : null;
    if (!el) return;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      if (lbl) lbl.textContent = fmt(v);
      onInput?.(v);
    });
    if (onChange) {
      el.addEventListener('change', () => {
        const v = Number(el.value);
        if (lbl) lbl.textContent = fmt(v);
        onChange(v);
      });
    }
  };

  bindSlider('#set-scale-slider', '#set-scale-val', (v) => `${v.toFixed(1)}×`, (v) => onUpdateFairyVisuals?.({ displayScale: v }));
  bindSlider('#set-glass-slider', '#set-glass-val', (v) => v.toFixed(2), (v) => onUpdateGlassOpacity?.(v));
  bindSlider('#set-temp-slider', '#set-temp-val', (v) => `${Math.round(v)} K`, (v) => onUpdateLighting?.({ colorTempK: v }));
  bindSlider('#set-warm-slider', '#set-warm-val', (v) => v.toFixed(2), (v) => onUpdateLighting?.({ warmthStrength: v }));
  bindSlider('#set-div-slider', '#set-div-val', (v) => v.toFixed(2), null, (v) => onUpdateDiversityStrength?.(v));
  const elSetAutoReturn = root.querySelector('#set-auto-return');
  if (elSetAutoReturn) {
    elSetAutoReturn.addEventListener('change', (e) => {
      onToggleAutoReturnAssist?.(Boolean(e.target.checked));
      render(performance.now(), true);
    });
  }
  const elSetNorthGateDiag = root.querySelector('#set-chk-north-gate-diag');
  if (elSetNorthGateDiag) {
    elSetNorthGateDiag.addEventListener('change', (e) => {
      onToggleNorthGateDiag?.(Boolean(e.target.checked));
    });
  }

  // 第 3 項：「生成並操控一隻」與上限備援卡片控制
  const elSpawnLimitCard = root.querySelector('#ui-spawn-limit-card');
  const elSpawnLimitMsg = root.querySelector('#ui-spawn-limit-msg');
  const elBtnFallbackNearest = root.querySelector('#ui-btn-fallback-nearest');

  function showSpawnLimitPrompt({ message = '目前精靈已達上限', nearestFairyId = null, pendingDeskId = null } = {}) {
    spawnLimitPromptState = { message, nearestFairyId, pendingDeskId };
    if (elSpawnLimitMsg) elSpawnLimitMsg.textContent = message;
    if (elBtnFallbackNearest) {
      elBtnFallbackNearest.style.display =
        nearestFairyId !== null && nearestFairyId !== undefined ? 'inline-block' : 'none';
    }
    elSpawnLimitCard?.classList.add('visible');
  }

  function hideSpawnLimitPrompt() {
    spawnLimitPromptState = null;
    elSpawnLimitCard?.classList.remove('visible');
  }

  const elBtnSpawnPilot = root.querySelector('#ui-btn-spawn-pilot');
  elBtnSpawnPilot.addEventListener('click', () => {
    onSpawnAndPilot?.();
    render(performance.now(), true);
  });
  elBtnFallbackNearest?.addEventListener('click', () => {
    const stPrompt = spawnLimitPromptState;
    hideSpawnLimitPrompt();
    if (stPrompt?.nearestFairyId !== null && stPrompt?.nearestFairyId !== undefined) {
      onFallbackPilotNearest?.(stPrompt.nearestFairyId, stPrompt.pendingDeskId ?? null);
    }
    render(performance.now(), true);
  });
  root.querySelector('#ui-btn-close-limit')?.addEventListener('click', () => {
    hideSpawnLimitPrompt();
  });

  // 第 5 項：解謎模式主面板控制項綁定
  const elChkPuzzleMode = root.querySelector('#ui-chk-puzzle-mode');
  const elPuzzleStrip = root.querySelector('#ui-puzzle-strip');
  const elPuzzleStatus = root.querySelector('#ui-puzzle-status');
  const elPuzSpdSlider = root.querySelector('#ui-puz-spd-slider');
  const elPuzSpdVal = root.querySelector('#ui-puz-spd-val');
  const elChkPuzDirect = root.querySelector('#ui-chk-puz-direct');
  const elBtnDeskDir = root.querySelector('#ui-btn-desk-dir');
  const elBtnFlyNorth = root.querySelector('#ui-btn-fly-north');

  elChkPuzzleMode?.addEventListener('change', (e) => {
    onTogglePuzzleMode?.(Boolean(e.target.checked));
    render(performance.now(), true);
  });
  elPuzSpdSlider?.addEventListener('input', (e) => {
    const v = Number(e.target.value) || 3;
    if (elPuzSpdVal) elPuzSpdVal.textContent = `${v.toFixed(1)}×`;
    onChangePuzzleSpeed?.(v);
  });
  elChkPuzDirect?.addEventListener('change', (e) => {
    onTogglePuzzleDirectRead?.(Boolean(e.target.checked));
    render(performance.now(), true);
  });
  elBtnDeskDir?.addEventListener('click', () => {
    onOpenPuzzleDeskDirectory?.();
  });
  elBtnFlyNorth?.addEventListener('click', () => {
    onAutoFlyToNorthGate?.();
  });

  // 本機存檔、匯出與匯入控制
  const elSetSaveStatus = root.querySelector('#set-save-status');
  const elFileImportSave = root.querySelector('#set-file-import-save');

  root.querySelector('#ui-btn-clueboard')?.addEventListener('click', () => {
    onToggleClueBoard?.();
  });
  root.querySelector('#set-btn-save-now')?.addEventListener('click', () => {
    onManualSave?.();
  });
  root.querySelector('#set-btn-reset-inv')?.addEventListener('click', () => {
    onRequestResetInvestigation?.();
  });
  root.querySelector('#set-btn-export-save')?.addEventListener('click', () => {
    onExportSaveJson?.();
  });
  root.querySelector('#set-btn-import-save')?.addEventListener('click', () => {
    if (elFileImportSave) {
      elFileImportSave.value = '';
      elFileImportSave.click();
    }
  });
  elFileImportSave?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) {
      onImportSaveJsonFile?.(f);
    }
  });

  // ==================== 操控精靈 HUD、觸控搖桿與釋放按鈕綁定 ====================
  const elPilotHud = root.querySelector('#ui-pilot-hud');
  const elPilotTouchLayer = root.querySelector('#pilot-touch-layer');
  const elPilotHudBottomStack = root.querySelector('#pilot-hud-bottom');
  const elPilotTouchVert = root.querySelector('#pilot-touch-vert');
  const elPilotTouchLookPad = root.querySelector('#pilot-touch-look-pad');
  const elPilotJoyZone = root.querySelector('#pilot-joy-zone');
  const elPilotJoyKnob = root.querySelector('#pilot-joy-knob');
  const elPilotBtnTouchUp = root.querySelector('#pilot-btn-touch-up');
  const elPilotBtnTouchDown = root.querySelector('#pilot-btn-touch-down');
  const elPilotWaypointBar = root.querySelector('#pilot-waypoint-bar');
  const elPilotWaypointText = root.querySelector('#pilot-waypoint-text');
  const elPilotInteractBar = root.querySelector('#pilot-interact-bar');
  const elPilotInteractText = root.querySelector('#pilot-interact-text');
  const elPilotInteractPrimaryBtn = root.querySelector('#pilot-interact-primary-btn');
  const elPilotInteractSecondaryBtn = root.querySelector('#pilot-interact-secondary-btn');
  const elPilotLowBatBanner = root.querySelector('#pilot-low-bat-banner');
  const elPilotLowBatText = root.querySelector('#pilot-low-bat-text');
  const elPilotBtnAiHome = root.querySelector('#pilot-btn-ai-home');
  const elPilotControlsBar = root.querySelector('#pilot-controls-bar');
  const elPilotControlsHead = root.querySelector('#pilot-controls-head');
  const elPilotControlsText = root.querySelector('#pilot-controls-text');
  const elPilotDeathCard = root.querySelector('#ui-pilot-death-card');
  const elPilotDeathTitle = root.querySelector('#pilot-death-title');
  const elPilotDeathDesc = root.querySelector('#pilot-death-desc');

  let primaryInteractAction = null;
  let secondaryInteractAction = null;
  let nearbyScreenDeskId = null;
  let forceTouchUiForTest = null; // null = 依裝置自動偵測；boolean = 測試覆寫

  function isTouchCapableDevice() {
    if (typeof forceTouchUiForTest === 'boolean') return forceTouchUiForTest;
    if (typeof window === 'undefined') return false;
    return Boolean(
      window.matchMedia?.('(pointer: coarse)')?.matches ||
        (navigator?.maxTouchPoints ?? 0) > 0 ||
        'ontouchstart' in window
    );
  }

  // 觸控搖桿與升降按鈕即時狀態
  const touchCtrl = {
    joyPointerId: null,
    joyX: 0,
    joyZ: 0,
    upPressed: false,
    downPressed: false,
    lookPointerId: null,
    lookLastX: 0,
    lookLastY: 0,
  };

  function emitTouchMoveState() {
    const vertY = (touchCtrl.upPressed ? 1 : 0) - (touchCtrl.downPressed ? 1 : 0);
    onTouchMoveControl?.({
      joyX: touchCtrl.joyX,
      joyZ: touchCtrl.joyZ,
      vertY,
      active:
        touchCtrl.joyPointerId !== null || touchCtrl.upPressed || touchCtrl.downPressed,
    });
  }

  function resetTouchControlInputs() {
    touchCtrl.joyPointerId = null;
    touchCtrl.joyX = 0;
    touchCtrl.joyZ = 0;
    touchCtrl.upPressed = false;
    touchCtrl.downPressed = false;
    touchCtrl.lookPointerId = null;
    if (elPilotJoyKnob) elPilotJoyKnob.style.transform = 'translate(0px, 0px)';
    elPilotBtnTouchUp?.classList.remove('pressed');
    elPilotBtnTouchDown?.classList.remove('pressed');
    emitTouchMoveState();
  }

  if (elPilotJoyZone && elPilotJoyKnob) {
    const maxR = 38;
    const updateJoyFromEvent = (ev) => {
      const rect = elPilotJoyZone.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      let dx = ev.clientX - cx;
      let dy = ev.clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      elPilotJoyKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      // 螢幕上推 (dy < 0) 為前進 (+joyZ)，右推 (dx > 0) 為右移 (+joyX)
      touchCtrl.joyX = Number((dx / maxR).toFixed(3));
      touchCtrl.joyZ = Number((-dy / maxR).toFixed(3));
      emitTouchMoveState();
    };

    elPilotJoyZone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      touchCtrl.joyPointerId = e.pointerId;
      try {
        elPilotJoyZone.setPointerCapture(e.pointerId);
      } catch (_) {}
      updateJoyFromEvent(e);
    });
    elPilotJoyZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== touchCtrl.joyPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      updateJoyFromEvent(e);
    });
    const endJoy = (e) => {
      if (e.pointerId !== touchCtrl.joyPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      touchCtrl.joyPointerId = null;
      touchCtrl.joyX = 0;
      touchCtrl.joyZ = 0;
      elPilotJoyKnob.style.transform = 'translate(0px, 0px)';
      emitTouchMoveState();
    };
    elPilotJoyZone.addEventListener('pointerup', endJoy);
    elPilotJoyZone.addEventListener('pointercancel', endJoy);
  }

  const bindTouchVertBtn = (btnEl, keyProp) => {
    if (!btnEl) return;
    btnEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      touchCtrl[keyProp] = true;
      btnEl.classList.add('pressed');
      try {
        btnEl.setPointerCapture(e.pointerId);
      } catch (_) {}
      emitTouchMoveState();
    });
    const release = (e) => {
      e.preventDefault();
      e.stopPropagation();
      touchCtrl[keyProp] = false;
      btnEl.classList.remove('pressed');
      emitTouchMoveState();
    };
    btnEl.addEventListener('pointerup', release);
    btnEl.addEventListener('pointercancel', release);
    btnEl.addEventListener('lostpointercapture', () => {
      touchCtrl[keyProp] = false;
      btnEl.classList.remove('pressed');
      emitTouchMoveState();
    });
  };
  bindTouchVertBtn(elPilotBtnTouchUp, 'upPressed');
  bindTouchVertBtn(elPilotBtnTouchDown, 'downPressed');

  if (elPilotTouchLookPad) {
    // 單指轉視角、雙指縮放距離、輕點則照常選取場景中的精靈或桌機
    const padPointers = new Map();
    let pinchDist = 0;
    let tapStart = null;
    const pointerGap = () => {
      const [a, b] = [...padPointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    elPilotTouchLookPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      padPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      tapStart = padPointers.size === 1 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
      if (padPointers.size === 2) pinchDist = pointerGap();
      touchCtrl.lookPointerId = e.pointerId;
      touchCtrl.lookLastX = e.clientX;
      touchCtrl.lookLastY = e.clientY;
      try {
        elPilotTouchLookPad.setPointerCapture(e.pointerId);
      } catch (_) {}
    });
    elPilotTouchLookPad.addEventListener('pointermove', (e) => {
      if (!padPointers.has(e.pointerId)) return;
      e.preventDefault();
      e.stopPropagation();
      padPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (padPointers.size === 2) {
        const gap = Math.max(1, pointerGap());
        onPilotZoom?.(pinchDist / gap);
        pinchDist = gap;
        return;
      }
      if (e.pointerId !== touchCtrl.lookPointerId) return;
      const dx = e.clientX - touchCtrl.lookLastX;
      const dy = e.clientY - touchCtrl.lookLastY;
      touchCtrl.lookLastX = e.clientX;
      touchCtrl.lookLastY = e.clientY;
      onTouchLookDelta?.({ dx, dy });
    });
    const endLook = (e) => {
      padPointers.delete(e.pointerId);
      if (
        e.type === 'pointerup' &&
        tapStart &&
        performance.now() - tapStart.t < 400 &&
        Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) < 12
      ) {
        performCanvasPick(e.clientX, e.clientY);
      }
      tapStart = null;
      // 雙指放開一指後，由剩下的手指接續轉視角，避免視角跳動
      const [rest] = padPointers;
      touchCtrl.lookPointerId = rest ? rest[0] : null;
      if (rest) {
        touchCtrl.lookLastX = rest[1].x;
        touchCtrl.lookLastY = rest[1].y;
      }
    };
    elPilotTouchLookPad.addEventListener('pointerup', endLook);
    elPilotTouchLookPad.addEventListener('pointercancel', endLook);
  }

  root.querySelector('#pilot-waypoint-clear')?.addEventListener('click', () => {
    onClearMarkedDesk?.();
    render(performance.now(), true);
  });

  const handleLeavePilotClick = () => {
    resetTouchControlInputs();
    onExitPilotMode?.();
    render(performance.now(), true);
  };
  root.querySelector('#pilot-btn-leave')?.addEventListener('click', handleLeavePilotClick);

  // 右下角附身鈕：已選取精靈時附身該隻，否則沿用「生成並操控一隻」（含上限後備提示）
  const elFabPilot = root.querySelector('#ui-fab-pilot');
  elFabPilot?.addEventListener('click', () => {
    if (getPilotModeState?.()?.active) {
      handleLeavePilotClick();
      return;
    }
    if (selection?.type === 'fairy' && onEnterPilotMode?.(selection.id)?.ok) return;
    onSpawnAndPilot?.();
  });
  const elFabView = root.querySelector('#ui-fab-view');
  for (const btn of [elFabView, root.querySelector('#pilot-btn-view')]) {
    btn.addEventListener('click', () => {
      onTogglePilotViewMode?.();
      render(performance.now(), true);
    });
  }
  elPilotControlsHead?.addEventListener('click', () => {
    hintOpen = !hintOpen;
    persistPanelState();
    syncPanel();
  });
  elPilotBtnAiHome?.addEventListener('click', () => {
    resetTouchControlInputs();
    onHandOffPilotToAiHome?.();
    render(performance.now(), true);
  });

  const execPilotInteractAction = (act) => {
    if (act === 'usb') onTriggerPilotUsb?.();
    else if (act === 'north_gate') onPlugNorthGate?.();
    else if (act === 'read_screen' && nearbyScreenDeskId) onOpenDeskScreen?.(nearbyScreenDeskId);
    else if (act === 'auto_return') onTriggerPilotAutoReturn?.();
    else if (act === 'cancel_return') onCancelPilotAutoReturn?.();
    else if (act === 'cancel_autofly') onCancelPilotAutoFly?.();
    render(performance.now(), true);
  };
  elPilotInteractPrimaryBtn?.addEventListener('click', () => execPilotInteractAction(primaryInteractAction));
  elPilotInteractSecondaryBtn?.addEventListener('click', () => execPilotInteractAction(secondaryInteractAction));

  root.querySelector('#pilot-btn-respawn')?.addEventListener('click', () => {
    onDismissPilotDeathNotice?.();
    onSpawnAndPilot?.();
    render(performance.now(), true);
  });
  root.querySelector('#pilot-btn-another')?.addEventListener('click', () => {
    onPilotAnotherFairy?.();
    render(performance.now(), true);
  });
  root.querySelector('#pilot-btn-obs')?.addEventListener('click', () => {
    onDismissPilotDeathNotice?.();
    render(performance.now(), true);
  });

  root.querySelector('#set-nat-enable').addEventListener('change', (e) => {
    onUpdateFlightStyle?.({ disableNaturalization: !e.target.checked });
  });
  bindSlider('#set-smooth-slider', '#set-smooth-val', (v) => `${v.toFixed(2)} s`, (v) => onUpdateFlightStyle?.({ smoothTime: v }));
  bindSlider('#set-tilt-slider', '#set-tilt-val', (v) => v.toFixed(2), (v) => onUpdateFlightStyle?.({ tiltStrength: v }));
  bindSlider('#set-sway-slider', '#set-sway-val', (v) => v.toFixed(2), (v) => onUpdateFlightStyle?.({ swayStrength: v }));
  bindSlider('#set-wing-slider', '#set-wing-val', (v) => v.toFixed(2), (v) => onUpdateFlightStyle?.({ wingResponseStrength: v }));

  // 聲音系統：首次點擊啟用提示、總音量滑桿 (預設 0.35)、靜音按鈕 (M) 與測試鈕
  const elAudioMuteBtn = root.querySelector('#set-audio-mute');
  const elAudioVolSlider = root.querySelector('#set-audio-vol');
  const elAudioVolVal = root.querySelector('#set-audio-vol-val');

  if (elAudioMuteBtn) {
    elAudioMuteBtn.addEventListener('click', () => {
      const a = window.__ALBA_AUDIO__;
      if (!a) return;
      a.unlockAudioSystem?.();
      a.toggleSoundMute?.();
      render(performance.now(), true);
    });
  }
  bindSlider(
    '#set-audio-vol',
    '#set-audio-vol-val',
    (v) => `${Math.round(v * 100)}%`,
    (v) => {
      const a = window.__ALBA_AUDIO__;
      if (!a) return;
      a.unlockAudioSystem?.();
      a.setMasterSoundVolume?.(v);
    }
  );

  for (const tb of root.querySelectorAll('.dbg-snd-test')) {
    tb.addEventListener('click', () => {
      window.__ALBA_AUDIO__?.triggerSoundTestByKey?.(tb.dataset.snd);
      render(performance.now(), true);
    });
  }
  root.querySelector('#dbg-snd-seq')?.addEventListener('click', () => {
    window.__ALBA_AUDIO__?.playAllSoundTestsSequentially?.();
    render(performance.now(), true);
  });
  // 點擊會先觸發聲音通知，再觸發勾選框的 change；延到下一影格重繪，避免把剛勾的狀態改回去
  window.__ALBA_AUDIO__?.onSoundStateChange?.(() => {
    requestAnimationFrame(() => render(performance.now(), true));
  });

  // ==================== D 鍵除錯面板控制綁定 ====================
  root.querySelector('#dbg-btn-snapshot').addEventListener('click', () => onCaptureSnapshot?.());

  const dbgScaleBtns = Array.from(root.querySelectorAll('.dbg-scale-btn'));
  for (const sb of dbgScaleBtns) {
    sb.addEventListener('click', () => onSelectScalePreset?.(sb.dataset.scale));
  }

  root.querySelector('#dbg-chk-nav').addEventListener('change', (e) => onToggleNavigation?.(Boolean(e.target.checked)));
  root.querySelector('#dbg-chk-spread-age').addEventListener('change', (e) => onToggleSpreadInitialAges?.(Boolean(e.target.checked)));
  bindSlider('#dbg-dist-slider', '#dbg-dist-val', (v) => v.toFixed(2), null, (v) => onChangeWorldDistanceScale?.(v));

  root.querySelector('#dbg-btn-reset-sim').addEventListener('click', () => {
    onApplyCustomSimReset?.({
      initialFairyCount: Number(root.querySelector('#dbg-init-n').value) || 2,
      activeDeskCount: Number(root.querySelector('#dbg-desk-n').value) || 8,
      maxFairies: Number(root.querySelector('#dbg-max-n').value) || 6,
      seed: Number(root.querySelector('#dbg-seed').value) || 20261221,
    });
  });

  root.querySelector('#dbg-chk-heatmap').addEventListener('change', (e) => onToggleHeatmap?.(Boolean(e.target.checked)));
  root.querySelector('#dbg-chk-path').addEventListener('change', (e) => onToggleSelectedPath?.(Boolean(e.target.checked)));
  root.querySelector('#dbg-chk-xray').addEventListener('change', (e) => onToggleXray?.(Boolean(e.target.checked)));

  root.querySelector('#dbg-jump-fairy').addEventListener('click', () => {
    const id = Number(root.querySelector('#dbg-jump-id').value) || 1;
    setSelection({ type: 'fairy', id });
  });
  root.querySelector('#dbg-jump-desk').addEventListener('click', () => {
    const id = Number(root.querySelector('#dbg-jump-id').value) || 1;
    setSelection({ type: 'desk', id });
  });

  function resolveDebugTargetIds() {
    const sim = resolveAuthority();
    if (!sim) return { fairyId: 1, deskId: 1 };
    if (selection?.type === 'desk') {
      const dd = sim.getDeskDetail(selection.id);
      return { fairyId: dd?.ownerId || 1, deskId: selection.id };
    }
    if (selection?.type === 'fairy') {
      const fd = sim.getFairyDetail(selection.id);
      return { fairyId: selection.id, deskId: fd?.homeDeskId || 1 };
    }
    const st = sim.getState();
    const f0 = st.fairies[0];
    return { fairyId: f0?.id || 1, deskId: f0?.homeDeskId || 1 };
  }

  root.querySelector('#dbg-act-fault').addEventListener('click', () => {
    const sim = resolveAuthority();
    const { deskId } = resolveDebugTargetIds();
    sim?.triggerDeskFault(deskId);
    render(performance.now(), true);
  });
  root.querySelector('#dbg-act-destroy').addEventListener('click', () => {
    const sim = resolveAuthority();
    const { deskId } = resolveDebugTargetIds();
    sim?.triggerDeskDestroyed(deskId);
    render(performance.now(), true);
  });
  root.querySelector('#dbg-act-restore').addEventListener('click', () => {
    const sim = resolveAuthority();
    const { deskId } = resolveDebugTargetIds();
    sim?.triggerDeskRestored(deskId);
    render(performance.now(), true);
  });
  root.querySelector('#dbg-act-reproduce').addEventListener('click', () => {
    const sim = resolveAuthority();
    const { fairyId } = resolveDebugTargetIds();
    const baby = sim?.forceReproduction(fairyId);
    if (baby) setSelection({ type: 'fairy', id: baby.id });
    else render(performance.now(), true);
  });
  root.querySelector('#dbg-act-kill').addEventListener('click', () => {
    const sim = resolveAuthority();
    const { fairyId } = resolveDebugTargetIds();
    sim?.forceKillFairy(fairyId);
    render(performance.now(), true);
  });

  root.querySelector('#dbg-crowd-spawn').addEventListener('click', () => {
    const n = Number(root.querySelector('#dbg-crowd-n').value) || 0;
    onSpawnStressCrowd?.(n);
  });
  root.querySelector('#dbg-crowd-clear').addEventListener('click', () => onClearAllFairies?.());

  root.querySelector('#dbg-chk-sky-sync').addEventListener('change', (e) =>
    onUpdateAdvancedRender?.({ syncSkyWithSim: Boolean(e.target.checked) })
  );
  root.querySelector('#dbg-chk-bloom').addEventListener('change', (e) =>
    onUpdateAdvancedRender?.({ bloom: Boolean(e.target.checked) })
  );
  root.querySelector('#dbg-chk-fog').addEventListener('change', (e) =>
    onUpdateAdvancedRender?.({ fogEnabled: Boolean(e.target.checked) })
  );
  root.querySelector('#dbg-chk-global-sh').addEventListener('change', (e) =>
    onUpdateAdvancedRender?.({ globalShadow: Boolean(e.target.checked) })
  );

  // ==================== 繪製選取精靈／桌機面板內容 ====================
  function renderFairyInspector(detail, camModeState) {
    const stateZh = USB_STATE_LABELS[detail.usbState] || detail.usbState;
    const amnTxt = detail.isAmnesic ? ' · <span style="color:#b45309;">失憶中</span>' : '';
    const deadTxt = detail.isDead ? ' · <span style="color:#b91c1c;">已離世</span>' : '';
    setHtml(elInspTitle, `Aera · 空靈 #${detail.id} <span style="font-size:11px;font-weight:500;padding:1px 7px;border-radius:999px;background:rgba(24,24,27,0.08);color:#3f3f46;">${stateZh}${amnTxt}${deadTxt}</span>`);

    const isFollow = camModeState?.trackMode === 'follow' && camModeState?.targetFairyId === detail.id;
    const isFp = camModeState?.trackMode === 'first_person' && camModeState?.targetFairyId === detail.id;
    const fDist = Number(camModeState?.followDistance ?? 0.8);
    const fHeight = Number(camModeState?.followHeight ?? 0.28);

    const swatch = hueSwatchCss(detail.isUsingOriginalColor, detail.currentHue, detail.health);
    const hueDesc = detail.isUsingOriginalColor
      ? '原色銀白 (215°)'
      : `${detail.currentHue}°${detail.isMutant ? ' · 突變' : ''}`;

    const parentsHtml =
      Array.isArray(detail.parentIds) && detail.parentIds.length >= 2
        ? `<button type="button" class="f-link-chip" data-insp-act="pick_fairy" data-id="${detail.parentIds[0]}">#${detail.parentIds[0]}</button> × <button type="button" class="f-link-chip" data-insp-act="pick_fairy" data-id="${detail.parentIds[1]}">#${detail.parentIds[1]}</button>`
        : '<span style="color:var(--txt-muted);">無（初代）</span>';

    const partnersHtml =
      detail.partners.length === 0
        ? '<span style="color:var(--txt-muted);">尚無共處對象</span>'
        : detail.partners
            .slice(0, 6)
            .map(
              (p) =>
                `<button type="button" class="f-link-chip" data-insp-act="pick_fairy" data-id="${p.partnerId}">#${p.partnerId} · ${p.hours.toFixed(0)}h${p.isBonded ? ' (伴侶)' : ''}</button>`
            )
            .join('');

    const pers = detail.personality || {};
    const traitRows = [
      ['好奇', pers.wanderlust],
      ['社交', pers.sociability],
      ['守時', pers.punctuality],
      ['高度', pers.heightPref],
      ['路線', pers.routeStyle],
    ]
      .map(([lbl, val]) => {
        const pct = Math.round((Number(val) || 0) * 100);
        return `<div class="trait-row"><span>${lbl}</span><div class="trait-track"><div class="trait-fill" style="width:${pct}%;"></div></div><strong style="text-align:right;font-variant-numeric:tabular-nums;">${pct}%</strong></div>`;
      })
      .join('');

    const favStr =
      detail.favoritePlaceLabels && detail.favoritePlaceLabels.length > 0
        ? escapeHtml(detail.favoritePlaceLabels.join('、'))
        : '無';

    const recent10 = (detail.recentEvents || []).slice(0, 10);
    const recentHtml =
      recent10.length === 0
        ? '<div style="color:var(--txt-muted);font-size:11px;">尚無近期事件</div>'
        : recent10
            .map((ev) => {
              const m = EVENT_META[ev.type] || { label: ev.type, fg: '#3f3f46', bg: 'rgba(113,113,122,0.14)' };
              const posAttr = ev.position
                ? `data-insp-act="focus_evt" data-px="${ev.position.x}" data-py="${ev.position.y}" data-pz="${ev.position.z}" data-desk-id="${ev.deskId || ''}"`
                : '';
              return `<div class="evt-item" ${posAttr}><span style="color:var(--txt-muted);font-family:ui-monospace,monospace;">D${ev.day.toFixed(2)}</span><span class="evt-badge" style="color:${m.fg};background:${m.bg};">${m.label}</span>${escapeHtml(formatSimEventText(ev))}</div>`;
            })
            .join('');

    const memList = detail.memoryLog || [];
    const memToggleLabel = memoryLogExpanded
      ? `收合記憶紀錄 (${memList.length} 筆) ▴`
      : `展開記憶紀錄 (${memList.length} 筆) ▾`;
    const memBodyHtml = memoryLogExpanded
      ? `<div class="mini-list" style="max-height:84px;margin-top:4px;">${
          memList.length === 0
            ? `<div style="color:var(--txt-muted);">${detail.deskState === 'DESTROYED' ? '硬碟損毀，無記憶紀錄' : '目前無記憶紀錄'}</div>`
            : memList
                .slice()
                .reverse()
                .map(
                  (m) =>
                    `<div style="padding:2px 4px;color:${m.isLegacy ? '#71717a' : '#27272a'};">${m.isLegacy ? '[前任] ' : ''}${escapeHtml(m.text)}</div>`
                )
                .join('')
        }</div>`
      : '';

    const pModeState = getPilotModeState?.() || { active: false };
    const isPilotingThis = pModeState.active && pModeState.fairyId === detail.id;

    setHtml(elInspBody, `
      <!-- 操控按鈕（點選後亦可按 C 進入）+ 鏡頭跟隨與第一人稱 + 開啟所在桌機閱讀 -->
      <div class="sub-sec">
        <div style="display:flex;gap:5px;">
          <button type="button" class="f-btn sm ${isPilotingThis ? 'active' : ''}" data-insp-act="pilot" style="flex:1.25;font-weight:600;" title="${isPilotingThis ? '按 Esc 或點擊放開操控' : '點擊或按 C 操控這隻 Aera'}">${isPilotingThis ? '放開 (Esc)' : '操控這隻'}</button>
          <button type="button" class="f-btn sm ${!isPilotingThis && isFollow ? 'active' : ''}" data-insp-act="follow" style="flex:1;" ${isPilotingThis ? 'disabled' : ''}>${isFollow ? '跟隨中' : '跟隨鏡頭'}</button>
          <button type="button" class="f-btn sm ${!isPilotingThis && isFp ? 'active' : ''}" data-insp-act="first_person" style="flex:1;" ${isPilotingThis ? 'disabled' : ''}>${isFp ? '第一人稱中' : '第一人稱'}</button>
        </div>
        <button type="button" class="f-btn sm" data-insp-act="read_fairy_desk" data-id="${detail.homeDeskId}" style="width:100%;">閱讀所在桌機 #${detail.homeDeskId} 螢幕</button>
        ${
          isFollow
            ? `<div class="ctrl-row" style="margin-top:3px;">
                <div class="ctrl-head"><span>跟隨距離</span><strong id="insp-follow-dist-val">${fDist.toFixed(2)} m</strong></div>
                <input type="range" id="insp-follow-dist" min="0.30" max="2.50" step="0.05" value="${fDist.toFixed(2)}" />
               </div>
               <div class="ctrl-row">
                <div class="ctrl-head"><span>跟隨高度偏移</span><strong id="insp-follow-height-val">${fHeight.toFixed(2)} m</strong></div>
                <input type="range" id="insp-follow-height" min="-0.10" max="1.20" step="0.04" value="${fHeight.toFixed(2)}" />
               </div>`
            : ''
        }
      </div>

      <!-- 核心狀態數值 -->
      <div class="kv-grid">
        <div class="kv-box"><span class="k">年齡</span><span class="v">${detail.gameDays.toFixed(2)} / 500 日</span></div>
        <div class="kv-box"><span class="k">電量</span><span class="v">${detail.charge.toFixed(1)}%</span></div>
        <div class="kv-box"><span class="k">健康</span><span class="v">${detail.health.toFixed(1)}% (${detail.healthTier.label})</span></div>
        <div class="kv-box"><span class="k">色相</span><span class="v" style="display:inline-flex;align-items:center;gap:5px;"><i style="width:9px;height:9px;border-radius:50%;background:${swatch};border:1px solid rgba(0,0,0,0.18);display:inline-block;"></i>${hueDesc}</span></div>
      </div>

      <!-- 桌機與身世 -->
      <div class="sub-sec">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">
          <span style="color:var(--txt-muted);">出生 / 目前桌機</span>
          <span>
            <button type="button" class="f-link-chip" data-insp-act="pick_desk" data-id="${detail.birthDeskId}">出生 #${detail.birthDeskId}</button>
            <button type="button" class="f-link-chip" data-insp-act="pick_desk" data-id="${detail.homeDeskId}">目前 #${detail.homeDeskId} (${detail.deskState})</button>
          </span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">
          <span style="color:var(--txt-muted);">父母</span>
          <span>${parentsHtml}</span>
        </div>
        <div style="font-size:11px;">
          <div style="color:var(--txt-muted);margin-bottom:2px;">伴侶與共處時數</div>
          <div>${partnersHtml}</div>
        </div>
      </div>

      <!-- 個性特質 -->
      <div class="sub-sec">
        <div class="sub-sec-title">
          <span>個性特質（第 ${pers.generation ?? 1} 代）</span>
          <span style="font-weight:400;font-size:10.5px;color:var(--txt-muted);">目標: ${escapeHtml(detail.currentGoalInfo?.label || '待命')}</span>
        </div>
        ${traitRows}
        <div style="font-size:10.5px;color:var(--txt-sec);margin-top:2px;">偏愛地點：${favStr}</div>
      </div>

      <!-- 最近 10 筆事件 -->
      <div class="sub-sec">
        <div class="sub-sec-title"><span>最近 10 筆事件</span><span style="font-weight:400;color:var(--txt-muted);">${recent10.length} 筆</span></div>
        <div class="mini-list" style="max-height:${memoryLogExpanded ? '72px' : '110px'};">${recentHtml}</div>
      </div>

      <!-- 可展開的 memoryLog -->
      <div class="sub-sec">
        <button type="button" class="f-btn sm" data-insp-act="toggle_memlog" style="width:100%;text-align:left;display:flex;justify-content:space-between;">
          <span>桌機記憶紀錄 (memoryLog)</span>
          <span>${memToggleLabel}</span>
        </button>
        ${memBodyHtml}
      </div>
    `);
  }

  function renderDeskInspector(desk) {
    const stateColors = {
      OK: { txt: '正常', fg: '#065f46', bg: 'rgba(16,185,129,0.15)' },
      FAULTY: { txt: '故障', fg: '#9a3412', bg: 'rgba(249,115,22,0.16)' },
      DESTROYED: { txt: '損毀', fg: '#991b1b', bg: 'rgba(239,68,68,0.16)' },
      INACTIVE: { txt: '未啟用', fg: '#52525b', bg: 'rgba(113,113,122,0.15)' },
    };
    const badge = stateColors[desk.deskState] || stateColors.OK;
    setHtml(elInspTitle, `桌機 #${desk.id} <span style="font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;color:${badge.fg};background:${badge.bg};">${badge.txt}</span>`);

    let repairHtml = '—（無需修復）';
    if (desk.deskState === 'FAULTY' && desk.remainingRepairDays !== null) {
      repairHtml = `<strong style="color:#9a3412;">剩餘 ${desk.remainingRepairDays.toFixed(2)} 日</strong>（滿 ${desk.totalRepairDays} 日自動修復）`;
    } else if (desk.deskState === 'DESTROYED' && desk.remainingRepairDays !== null) {
      repairHtml = `<strong style="color:#991b1b;">剩餘 ${desk.remainingRepairDays.toFixed(2)} 日</strong>（滿 ${desk.totalRepairDays} 日換硬碟復原）`;
    }

    let ownerHtml = '<span style="color:var(--txt-muted);">空置中</span>';
    if (!desk.isActive) {
      ownerHtml = '<span style="color:var(--txt-muted);">桌機未啟用</span>';
    } else if (desk.ownerId !== null) {
      const os = desk.ownerSummary;
      const sub = os
        ? ` · ${USB_STATE_LABELS[os.usbState] || os.usbState} · 電量 ${os.charge}%`
        : '';
      ownerHtml = `<button type="button" class="f-link-chip" data-insp-act="pick_fairy" data-id="${desk.ownerId}">精靈 #${desk.ownerId}${sub}</button>`;
    }

    const prevList = desk.previousOwners || [];
    const prevHtml =
      prevList.length === 0
        ? '<span style="color:var(--txt-muted);">尚無歷任擁有者</span>'
        : prevList
            .slice()
            .reverse()
            .map((po) => `<span class="f-link-chip" style="cursor:default;">#${po.fairyId}（卒於第 ${po.diedOnGameDay} 日）</span>`)
            .join('');

    const memList = desk.memoryLog || [];
    const memBody = deskLogExpanded
      ? `<div class="mini-list" style="max-height:175px;margin-top:4px;">${
          memList.length === 0
            ? `<div style="color:var(--txt-muted);">${
                desk.deskState === 'DESTROYED'
                  ? '硬碟已損毀清空，等待更換新硬碟'
                  : !desk.isActive
                    ? '此桌機於目前規模預設下未啟用'
                    : '目前無記憶紀錄'
              }</div>`
            : memList
                .slice()
                .reverse()
                .map(
                  (m) =>
                    `<div style="padding:3px 5px;border-radius:5px;background:rgba(255,255,255,0.65);color:${m.isLegacy ? '#71717a' : '#27272a'};">${m.isLegacy ? '[歷任] ' : ''}${escapeHtml(m.text)}</div>`
                )
                .join('')
        }</div>`
      : '';

    setHtml(elInspBody, `
      <div class="sub-sec">
        <button type="button" class="f-btn sm active" data-insp-act="read_screen" style="width:100%;font-weight:600;padding:6px 10px;">讀取螢幕</button>
      </div>

      <div class="kv-grid">
        <div class="kv-box"><span class="k">棟別 / 樓層</span><span class="v">屋 ${desk.lobe} · ${desk.floor}F</span></div>
        <div class="kv-box"><span class="k">房間編號</span><span class="v">第 ${desk.room} 號房</span></div>
      </div>

      <div class="sub-sec">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">
          <span style="color:var(--txt-muted);">距離修復剩餘</span>
          <span>${repairHtml}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">
          <span style="color:var(--txt-muted);">目前擁有者</span>
          <span>${ownerHtml}</span>
        </div>
        <div style="font-size:11px;">
          <div style="color:var(--txt-muted);margin-bottom:3px;">歷任擁有者（共 ${prevList.length} 任）</div>
          <div>${prevHtml}</div>
        </div>
      </div>

      <div class="sub-sec">
        <button type="button" class="f-btn sm" data-insp-act="toggle_desklog" style="width:100%;display:flex;justify-content:space-between;">
          <span>桌機記憶紀錄 (memoryLog)</span>
          <span>${deskLogExpanded ? `收合 (${memList.length} 筆) ▴` : `展開 (${memList.length} 筆) ▾`}</span>
        </button>
        ${memBody}
      </div>
    `);
  }

  const _camFwdTmp = new THREE.Vector3();

  // ==================== 主畫面定期同步更新 ====================
  function render(nowMs = performance.now(), force = false) {
    const pQuick = getPilotModeState?.();
    const minIntervalMs = pQuick?.active ? 55 : 180;
    if (!force && nowMs - lastRenderStamp < minIntervalMs) return;
    lastRenderStamp = nowMs;

    const sim = resolveAuthority();
    const appCfg = getAppSettings?.() || {};
    const camModeState = getCameraModeState?.() || {};

    // 同步飛行／軌道按鈕與快捷視角高亮
    const isFly = getControlMode?.() === 'fly';
    elBtnFlyMode.classList.toggle('active', isFly);
    elBtnFlyMode.innerHTML = isFly
      ? '<span class="kbd-tag">F</span>飛行模式中'
      : '<span class="kbd-tag">F</span>軌道模式';

    for (const pb of presetCamBtns) {
      pb.classList.toggle(
        'active',
        camModeState.trackMode === 'orbit' && appCfg.currentViewKey === pb.dataset.view
      );
    }

    // 檢查聲音介面是否已掛載，同步「點擊以啟用聲音」提示、音量與靜音狀態
    const audioApi = window.__ALBA_AUDIO__;
    const elAudioSec = root.querySelector('#set-audio-section');
    if (elAudioSec) {
      elAudioSec.style.display = audioApi ? 'flex' : 'none';
    }
    if (audioApi) {
      const muted = Boolean(audioApi.isSoundMuted?.());
      const vol = Number(audioApi.getMasterSoundVolume?.() ?? 0.35);
      if (elAudioMuteBtn) {
        elAudioMuteBtn.classList.toggle('active', muted);
        const muteLabel = muted ? '已靜音 (M)' : '靜音 (M)';
        elAudioMuteBtn.textContent = isTouchCapableDevice() ? stripKeyHints(muteLabel) : muteLabel;
      }
      if (elAudioVolSlider && document.activeElement !== elAudioVolSlider) {
        elAudioVolSlider.value = vol.toFixed(2);
      }
      if (elAudioVolVal) {
        elAudioVolVal.textContent = `${Math.round(vol * 100)}%`;
      }
      if (isDebugVisible()) {
        const vs = audioApi.getSoundVoiceStats?.();
        const elDbgVoices = root.querySelector('#dbg-audio-voices');
        if (vs && elDbgVoices) {
          elDbgVoices.textContent = `持續 ${vs.continuous} (翼 ${vs.wingVoices}/${vs.maxWings}) · 複音 ${vs.transients}/${vs.maxTransients}`;
        }
      }
    }

    // 同步設定面板數值顯示（非拖曳中才覆寫）
    for (const qb of qualBtns) {
      qb.classList.toggle('active', qb.dataset.q === appCfg.qualityPreset);
    }
    if (elAutoQualChk) {
      elAutoQualChk.checked = Boolean(appCfg.autoQuality);
    }
    const qLbl = root.querySelector('#set-qual-label');
    if (qLbl) {
      const baseLbl = appCfg.qualityPreset === 'low' ? '低' : appCfg.qualityPreset === 'high' ? '高' : '中';
      qLbl.textContent = appCfg.autoQuality ? `${baseLbl} (自動)` : baseLbl;
    }
    if (isLiteDevice && !liteToastShown && !document.body.classList.contains('intro-open')) {
      liteToastShown = true;
      if (appCfg.qualityPreset === 'low') showPilotToast('手機精簡模式：低畫質，已關閉光暈與陰影');
    }

    if (!sim) return;
    const st = sim.getState();

    // 1. 頂部時間列與速度
    elClockText.textContent = formatGameClock(st.clock.worldDays);
    elPhaseDot.classList.toggle('night', !st.clock.isDaytime);
    elDayProgFill.style.width = `${Math.max(0, Math.min(100, st.clock.phase * 100)).toFixed(1)}%`;
    elWorldSize.textContent = { small: '小', medium: '中', large: '大' }[st.preset] || '自訂';

    const mult = sim.getSpeedMultiplier();
    const paused = sim.isPaused();
    const pilotStatus = sim.getPlayerControlStatus ? sim.getPlayerControlStatus() : { active: false };
    const pilotUiState = getPilotModeState?.() || { active: false, viewMode: 'third_person' };
    const puzState = getPuzzleState?.() || {
      enabled: Boolean(pilotStatus.puzzleModeEnabled),
      speedMultiplier: Number(pilotStatus.puzzleSpeedMultiplier ?? 3),
      directReadEnabled: true,
    };
    const ngMeta = getNorthGateStatus?.() || { isRevealed: false, isOpened: false };

    const speedText = paused ? '已暫停' : `${mult}×`;
    setHtml(
      elHeadInfo,
      pilotStatus.active
        ? `<span>Aera #${pilotStatus.fairyId}</span><span class="num">${Math.round(pilotStatus.charge)}%</span>`
        : `<span>${st.clock.isDaytime ? '白天' : '夜晚'}</span><span class="num">${speedText}</span>`
    );
    if (elChkPuzzleMode && document.activeElement !== elChkPuzzleMode) {
      elChkPuzzleMode.checked = Boolean(puzState.enabled);
    }
    if (elPuzzleStrip) {
      elPuzzleStrip.hidden = !puzState.enabled;
      elBtnDeskDir.hidden = !puzState.enabled;
      elPuzzleStatus.textContent = pilotStatus.autoFlyActive
        ? `前往 ${pilotStatus.autoFlyLabel || '目標'}`
        : '解謎模式';
    }
    if (elPuzSpdSlider && document.activeElement !== elPuzSpdSlider) {
      elPuzSpdSlider.value = String(puzState.speedMultiplier ?? 3);
    }
    if (elPuzSpdVal) {
      elPuzSpdVal.textContent = `${Number(puzState.speedMultiplier ?? 3).toFixed(1)}×`;
    }
    if (elChkPuzDirect && document.activeElement !== elChkPuzDirect) {
      elChkPuzDirect.checked = Boolean(puzState.directReadEnabled);
    }
    if (elBtnFlyNorth) {
      elBtnFlyNorth.hidden = !(puzState.enabled && ngMeta.isRevealed && !ngMeta.isOpened);
    }
    elPauseBtn.textContent = paused ? '繼續' : '暫停';
    elPauseBtn.classList.toggle('active', paused);
    for (const b of spdBtns) {
      const mVal = Number(b.dataset.mult);
      b.classList.toggle('active', !paused && mVal === mult);
      b.classList.toggle('disabled-cap', Boolean(pilotStatus.active && mVal > 5));
    }
    if (elSetAutoReturn && document.activeElement !== elSetAutoReturn) {
      elSetAutoReturn.checked = Boolean(pilotStatus.autoReturnAssistEnabled ?? true);
    }
    if (elSetSaveStatus) {
      const saveMeta = sim.getLastSavedMeta?.();
      if (saveMeta?.savedAtMs) {
        const d = new Date(saveMeta.savedAtMs);
        const tStr = d.toTimeString().slice(0, 8);
        elSetSaveStatus.textContent = `已存檔 ${tStr}`;
      } else {
        elSetSaveStatus.textContent = '每 60s 自動存檔';
      }
    }

    // 2. 統計小面板
    elStFairies.textContent = `${st.summary.livingFairyCount} / ${st.summary.maxFairies}`;
    elStCouples.textContent = `${st.summary.bondedPairCount} 對`;
    elStAvgAge.textContent = `${st.summary.avgAgeDays.toFixed(1)} 日`;
    elStAvgCharge.textContent = `均電 ${st.summary.avgCharge.toFixed(0)}% · 健康 ${st.summary.avgHealth.toFixed(0)}%`;

    const dc = st.summary.deskCounts || { ok: 0, faulty: 0, destroyed: 0, inactive: 0, total: 192 };
    const totD = Math.max(1, dc.total);
    elStDOk.textContent = String(dc.ok);
    elStDFault.textContent = String(dc.faulty);
    elStDDest.textContent = String(dc.destroyed);
    elStDInac.textContent = String(dc.inactive);
    elBarOk.style.width = `${((dc.ok / totD) * 100).toFixed(1)}%`;
    elBarFault.style.width = `${((dc.faulty / totD) * 100).toFixed(1)}%`;
    elBarDest.style.width = `${((dc.destroyed / totD) * 100).toFixed(1)}%`;
    elBarInac.style.width = `${((dc.inactive / totD) * 100).toFixed(1)}%`;

    // 3. 選取檢視面板
    if (!selection) {
      elInspCard.hidden = true;
    } else if (selection.type === 'fairy') {
      const fd = sim.getFairyDetail(selection.id);
      if (!fd) {
        // 該精靈已淡出移除，自動取消選取
        selection = null;
        onSelectChange?.(null);
        elInspCard.hidden = true;
      } else {
        elInspCard.hidden = pilotStatus.active && selection.type === 'fairy' && selection.id === pilotStatus.fairyId;
        // 若使用者正在拖曳跟隨滑桿，避免重繪整個 innerHTML 打斷拖曳
        const activeTag = document.activeElement?.id;
        if (activeTag !== 'insp-follow-dist' && activeTag !== 'insp-follow-height') {
          renderFairyInspector(fd, camModeState);
        }
      }
    } else if (selection.type === 'north_gate') {
      const ng = getNorthGateStatus?.();
      if (!ng || !ng.isRevealed) {
        selection = null;
        onSelectChange?.(null);
        elInspCard.hidden = true;
      } else {
        elInspCard.hidden = pilotStatus.active && selection.type === 'fairy' && selection.id === pilotStatus.fairyId;
        const statusTxt = ng.isOpened ? '已開啟' : '密封中 (程序 K-9)';
        setHtml(elInspTitle, `北側維修門 <span style="font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;background:rgba(24,24,27,0.08);color:#3f3f46;">${statusTxt}</span>`);
        setHtml(elInspBody, `
          <div class="kv-grid">
            <div class="kv-box"><span class="k">方位</span><span class="v">北側外牆 (-Z)</span></div>
            <div class="kv-box"><span class="k">介面規格</span><span class="v">Type-A 維修埠</span></div>
          </div>
          <div class="sub-sec" style="font-size:12px;color:#3f3f46;line-height:1.6;">
            ${
              ng.isOpened
                ? '門已經打開，外面的暖白光透了進來。可在線索板重看結語。'
                : ng.canInteractFinalDoor
                  ? '已理解開門條件並集齊六段授權碼。可讓精靈插上右側 Type-A 維修埠並輸入授權碼。'
                  : '不在圖紙上的緊急出口，門把被擦得很亮。從內側解除密封需解開關鍵事實並集齊六段授權碼。'
            }
          </div>
          ${
            ng.canInteractFinalDoor && !ng.isOpened
              ? `<div class="sub-sec"><button type="button" class="f-btn sm active" data-insp-act="plug_north_gate" style="width:100%;font-weight:600;padding:6px 10px;">插上維修埠並輸入授權碼</button></div>`
              : ''
          }
        `);
      }
    } else if (selection.type === 'desk') {
      const dd = sim.getDeskDetail(selection.id);
      if (!dd) {
        selection = null;
        onSelectChange?.(null);
        elInspCard.hidden = true;
      } else {
        elInspCard.hidden = pilotStatus.active && selection.type === 'fairy' && selection.id === pilotStatus.fairyId;
        renderDeskInspector(dd);
      }
    }

    // 4. 事件列表（預設顯示重要生命與桌機事件，可勾選含插拔）
    const evSource = showPlugEvents ? st.recentEvents : (st.importantEvents || st.recentEvents);
    elEvCountBadge.textContent = `(${evSource.length})`;
    if (evSource.length === 0) {
      setHtml(elEventsList, '<div style="color:var(--txt-muted);padding:4px 2px;">尚無事件紀錄</div>');
    } else {
      setHtml(elEventsList, evSource
        .slice(0, 30)
        .map((ev) => {
          const m = EVENT_META[ev.type] || { label: ev.type, fg: '#3f3f46', bg: 'rgba(113,113,122,0.14)' };
          const p = ev.position;
          const posAttrs = p
            ? `data-px="${p.x}" data-py="${p.y}" data-pz="${p.z}" data-desk-id="${ev.deskId || ''}"`
            : '';
          return `<div class="evt-item" ${posAttrs}><span style="color:var(--txt-muted);font-family:ui-monospace,monospace;">D${ev.day.toFixed(2)}</span><span class="evt-badge" style="color:${m.fg};background:${m.bg};">${m.label}</span>${escapeHtml(formatSimEventText(ev))}</div>`;
        })
        .join(''));
    }

    // 5. 若 D 鍵除錯面板開啟，同步除錯資訊
    if (isDebugVisible()) {
      root.querySelector('#dbg-preset-tag').textContent = `${st.preset} (${st.summary.activeDeskCount}桌)`;
      for (const sb of dbgScaleBtns) {
        sb.classList.toggle('active', sb.dataset.scale === st.preset);
      }
      const activeId = document.activeElement?.id;
      if (activeId !== 'dbg-init-n' && appCfg.initialFairyCount !== undefined) {
        root.querySelector('#dbg-init-n').value = String(appCfg.initialFairyCount);
      }
      if (activeId !== 'dbg-desk-n' && appCfg.activeDeskCount !== undefined) {
        root.querySelector('#dbg-desk-n').value = String(appCfg.activeDeskCount);
      }
      if (activeId !== 'dbg-max-n' && appCfg.maxFairies !== undefined) {
        root.querySelector('#dbg-max-n').value = String(appCfg.maxFairies);
      }
      if (activeId !== 'dbg-seed' && appCfg.seed !== undefined) {
        root.querySelector('#dbg-seed').value = String(appCfg.seed);
      }
      root.querySelector('#dbg-cnt-old').textContent = String(st.counters.old_age ?? 0);
      root.querySelector('#dbg-cnt-exh').textContent = String(st.counters.charge_exhausted ?? 0);
      const { fairyId, deskId } = resolveDebugTargetIds();
      root.querySelector('#dbg-target-hint').textContent = `精靈#${fairyId} / 桌機#${deskId}`;
      root.querySelector('#dbg-chk-xray').checked = Boolean(appCfg.xray);
      root.querySelector('#dbg-chk-heatmap').checked = Boolean(appCfg.showHeatmap);
      root.querySelector('#dbg-chk-path').checked = Boolean(appCfg.showSelectedPath);
    }

    // 6. 同步「操控一隻精靈」四角 HUD、觸控搖桿層、互動／低電量提示與簡短死亡訊息
    if (elPilotHud) {
      const isPilotActive = Boolean(pilotStatus.active);
      const modalBlocked = Boolean(isModalBlockingPilotHud?.() || helpVisible);
      const touchActive = isTouchCapableDevice();

      if (elFabPilot) {
        elFabPilot.textContent = isPilotActive ? '離開' : '附身';
        elFabPilot.classList.toggle('modal-occluded', modalBlocked);
      }
      elPilotHud.classList.toggle('visible', isPilotActive);
      elPilotHud.classList.toggle('modal-occluded', modalBlocked);

      if (elPilotTouchLayer) {
        const showTouch = isPilotActive && touchActive;
        elPilotTouchLayer.classList.toggle('visible', showTouch);
        // 搖桿與升降鍵永遠位於底部提示堆疊（互動提示＋操作提示列）之上，避免被遮擋
        if (showTouch && elPilotHudBottomStack) {
          const stackTop = elPilotHudBottomStack.getBoundingClientRect().top;
          // 小螢幕由 mobile.css 固定搖桿位置（提示列改放在搖桿上方），避免提示出現時搖桿在拇指下移動；
          // 其他觸控裝置至少留 74px 給右下角「離開」鈕
          const liftPx = Math.max(74, Math.round(window.innerHeight - stackTop + 10));
          const liftStr = isCompactViewport() ? '' : `${liftPx}px`;
          if (elPilotJoyZone && elPilotJoyZone.style.bottom !== liftStr) elPilotJoyZone.style.bottom = liftStr;
          if (elPilotTouchVert && elPilotTouchVert.style.bottom !== liftStr) elPilotTouchVert.style.bottom = liftStr;
        }
        elPilotTouchLayer.classList.toggle('modal-occluded', modalBlocked);
        if (!showTouch && (touchCtrl.joyPointerId !== null || touchCtrl.upPressed || touchCtrl.downPressed)) {
          resetTouchControlInputs();
        }
      }

      if (isPilotActive) lastPilotFairyId = pilotStatus.fairyId;
      if (isPilotActive !== wasPilotActive) {
        wasPilotActive = isPilotActive;
        root.classList.toggle('is-piloting', isPilotActive);
        // 放開後取消因附身而自動選取的自己
        if (!isPilotActive && selection?.type === 'fairy' && selection.id === lastPilotFairyId) {
          selection = null;
          memoryLogExpanded = false;
          elInspCard.hidden = true;
          onSelectChange?.(null);
        }
      }
      elPanelPilot.hidden = !isPilotActive;
      elBtnSpawnPilot.hidden = isPilotActive;
      elFabView.hidden = !isPilotActive;
      elFabView.classList.toggle('modal-occluded', modalBlocked);
      elFabView.classList.toggle('active', pilotUiState.viewMode === 'first_person');
      elFabView.setAttribute('aria-pressed', String(pilotUiState.viewMode === 'first_person'));

      if (isPilotActive) {
        root.querySelector('#pilot-title').textContent = `Aera · 空靈 #${pilotStatus.fairyId}`;
        const stateLabel = pilotStatus.autoFlyActive
          ? '快速前往'
          : pilotStatus.autoReturnActive
            ? '自動返家'
            : USB_STATE_LABELS[pilotStatus.usbState] || pilotStatus.usbState;
        const stPill = root.querySelector('#pilot-state-pill');
        if (stPill) stPill.textContent = stateLabel;

        root.querySelector('#pilot-charge-tag').textContent = pilotStatus.puzzleModeEnabled
          ? '不耗電'
          : pilotStatus.isSunCharging
            ? '日照充電'
            : pilotStatus.usbState === 'RESTING'
              ? '待機不耗電'
              : `${pilotStatus.currentFlySpeedMps} m/s`;

        root.querySelector('#pilot-val-health').textContent = `${pilotStatus.health.toFixed(1)}%`;
        root.querySelector('#pilot-val-age').textContent = `${pilotStatus.ageDays.toFixed(1)} 日`;

        // 第 2 項與第 4 點：電量 0% 顯示「電量耗盡，移動緩慢」並保留「自動回桌機」按鈕；<25% 顯示「該回桌機充電了」；解謎模式不顯示低電量警告
        if (elPilotLowBatBanner && elPilotLowBatText && elPilotBtnAiHome) {
          if (pilotStatus.puzzleModeEnabled) {
            elPilotLowBatBanner.classList.remove('visible');
            elPilotBtnAiHome.style.display = 'none';
          } else if (pilotStatus.zeroBatterySlow) {
            elPilotLowBatBanner.classList.add('visible');
            elPilotLowBatText.textContent = '電量耗盡，移動緩慢';
            elPilotBtnAiHome.style.display = 'inline-block';
          } else if (pilotStatus.lowBatteryWarn25) {
            elPilotLowBatBanner.classList.add('visible');
            elPilotLowBatText.textContent = '該回桌機充電了';
            elPilotBtnAiHome.style.display = pilotStatus.criticalBattery10 ? 'inline-block' : 'none';
          } else {
            elPilotLowBatBanner.classList.remove('visible');
            elPilotBtnAiHome.style.display = 'none';
          }
        }

        // 自己桌機相對鏡頭方位羅盤
        root.querySelector('#pilot-lbl-desk').textContent = `#${pilotStatus.deskId}（${pilotStatus.deskFloor}F）`;
        camera.getWorldDirection(_camFwdTmp);
        let cfx = _camFwdTmp.x;
        let cfz = _camFwdTmp.z;
        const cfLen = Math.hypot(cfx, cfz);
        if (cfLen > 1e-5) {
          cfx /= cfLen;
          cfz /= cfLen;
        } else {
          cfx = 0;
          cfz = -1;
        }
        const ux = pilotStatus.usbPos.x - pilotStatus.pos.x;
        const uz = pilotStatus.usbPos.z - pilotStatus.pos.z;
        const uLen = Math.hypot(ux, uz);
        let arrowDeg = 0;
        let dirWord = '正前';
        if (uLen > 0.05) {
          const ndx = ux / uLen;
          const ndz = uz / uLen;
          const fwdDot = ndx * cfx + ndz * cfz;
          const rightDot = ndx * -cfz + ndz * cfx;
          arrowDeg = (Math.atan2(rightDot, fwdDot) * 180) / Math.PI;
          if (Math.abs(arrowDeg) <= 25) dirWord = '前方';
          else if (arrowDeg > 25 && arrowDeg <= 70) dirWord = '右前';
          else if (arrowDeg > 70 && arrowDeg <= 115) dirWord = '右側';
          else if (arrowDeg > 115 && arrowDeg <= 155) dirWord = '右後';
          else if (Math.abs(arrowDeg) > 155) dirWord = '後方';
          else if (arrowDeg < -115 && arrowDeg >= -155) dirWord = '左後';
          else if (arrowDeg < -70 && arrowDeg >= -115) dirWord = '左側';
          else dirWord = '左前';
        }
        const svgArrow = root.querySelector('#pilot-arrow-svg');
        if (svgArrow) {
          svgArrow.style.transform = `rotate(${arrowDeg.toFixed(1)}deg)`;
        }
        const dy = pilotStatus.dyToUsbM;
        const dyShort = Math.abs(dy) < 0.45 ? '' : dy > 0 ? ` ▲+${dy.toFixed(1)}m` : ` ▼${dy.toFixed(1)}m`;
        root.querySelector('#pilot-val-desk').textContent = `${pilotStatus.distToUsb3DM.toFixed(1)}m · ${dirWord}${dyShort}`;

        // 相關檔案標記目標導航提示
        const markedDesk = pilotUiState.markedDesk;
        if (markedDesk && elPilotWaypointBar && elPilotWaypointText) {
          const mdx = markedDesk.pos.x - pilotStatus.pos.x;
          const mdy = markedDesk.pos.y - pilotStatus.pos.y;
          const mdz = markedDesk.pos.z - pilotStatus.pos.z;
          const mDist = Math.hypot(mdx, mdy, mdz);
          const mHoriz = Math.hypot(mdx, mdz);
          let mDir = '正上方/下方';
          if (mHoriz > 0.05) {
            const nx = mdx / mHoriz;
            const nz = mdz / mHoriz;
            const fDot = nx * cfx + nz * cfz;
            const rDot = nx * -cfz + nz * cfx;
            const aDeg = (Math.atan2(rDot, fDot) * 180) / Math.PI;
            if (Math.abs(aDeg) <= 30) mDir = '前方';
            else if (aDeg > 30 && aDeg <= 135) mDir = '右側';
            else if (aDeg < -30 && aDeg >= -135) mDir = '左側';
            else mDir = '後方';
          }
          const dyTag = Math.abs(mdy) < 0.6 ? '同層' : mdy > 0 ? `上方 +${mdy.toFixed(1)}m` : `下方 ${mdy.toFixed(1)}m`;
          elPilotWaypointText.textContent = `目標標記：桌機 #${markedDesk.deskId}（屋 ${markedDesk.lobe} · ${markedDesk.floor}F 第 ${markedDesk.room} 室）· ${mDist.toFixed(1)} m · ${mDir}（${dyTag}）`;
          elPilotWaypointBar.classList.add('visible');
        } else if (elPilotWaypointBar) {
          elPilotWaypointBar.classList.remove('visible');
        }

        // 下方明確互動提示列：依 E 鍵優先順序清楚顯示當下按 E 會做什麼（「按 E 插上」/「按 E 拔出」/「按 E 閱讀」）
        const ngProx = getNorthGateStatus?.()?.proximity || null;
        const nearScr = pilotStatus.nearbyScreenDesk;
        nearbyScreenDeskId = nearScr?.deskId || null;
        primaryInteractAction = null;
        secondaryInteractAction = null;

        if (elPilotInteractBar && elPilotInteractText && elPilotInteractPrimaryBtn && elPilotInteractSecondaryBtn) {
          elPilotInteractSecondaryBtn.style.display = 'none';

          if (pilotStatus.autoFlyActive) {
            primaryInteractAction = 'cancel_autofly';
            elPilotInteractText.textContent = `自動飛行前往 ${pilotStatus.autoFlyLabel || '目標'}（按任意移動鍵或 Esc 取消）`;
            elPilotInteractPrimaryBtn.textContent = '取消飛行 (Esc)';
            elPilotInteractPrimaryBtn.style.display = 'inline-block';
            elPilotInteractBar.classList.add('visible');
          } else if (pilotStatus.autoReturnActive) {
            primaryInteractAction = 'cancel_return';
            elPilotInteractText.textContent = '自動返家導航中（手動方向暫停）';
            elPilotInteractPrimaryBtn.textContent = '取消返家 (Esc)';
            elPilotInteractPrimaryBtn.style.display = 'inline-block';
            elPilotInteractBar.classList.add('visible');
          } else if (ngProx && !ngProx.alreadyOpened) {
            // 門前 (<= 1.2 m)：依優先順序只顯示第一個未滿足的原因；全部滿足時顯示「按 E 插上維修埠」
            if (ngProx.canPlugIn) {
              primaryInteractAction = 'north_gate';
              elPilotInteractText.textContent = ngProx.hintText || '按 E 插上維修埠';
              elPilotInteractPrimaryBtn.textContent = '按 E 插上';
              elPilotInteractPrimaryBtn.style.display = 'inline-block';
            } else {
              elPilotInteractText.textContent = ngProx.hintText;
              elPilotInteractPrimaryBtn.style.display = 'none';
            }
            elPilotInteractBar.classList.add('visible');
          } else if (pilotStatus.canUnplugUsb) {
            primaryInteractAction = 'usb';
            const rHint = nearScr ? ' ｜ 按 R 閱讀螢幕' : '';
            elPilotInteractText.textContent = `已插上桌機 #${pilotStatus.deskId} 待機休息（不充電）· 按 E 拔出${rHint}`;
            elPilotInteractPrimaryBtn.textContent = '按 E 拔出';
            elPilotInteractPrimaryBtn.style.display = 'inline-block';
            if (nearScr) {
              secondaryInteractAction = 'read_screen';
              elPilotInteractSecondaryBtn.textContent = '閱讀 (R)';
              elPilotInteractSecondaryBtn.style.display = 'inline-block';
            }
            elPilotInteractBar.classList.add('visible');
          } else if (pilotStatus.canPlugInUsb) {
            primaryInteractAction = 'usb';
            const rHint = nearScr ? ' ｜ 按 R 閱讀螢幕' : '';
            elPilotInteractText.textContent = `桌機 #${pilotStatus.deskId} USB 插孔（${pilotStatus.distToUsb3DM.toFixed(2)} m）· 按 E 插上${rHint}`;
            elPilotInteractPrimaryBtn.textContent = '按 E 插上';
            elPilotInteractPrimaryBtn.style.display = 'inline-block';
            if (nearScr) {
              secondaryInteractAction = 'read_screen';
              elPilotInteractSecondaryBtn.textContent = '閱讀 (R)';
              elPilotInteractSecondaryBtn.style.display = 'inline-block';
            }
            elPilotInteractBar.classList.add('visible');
          } else if (nearScr) {
            primaryInteractAction = 'read_screen';
            const ownUsbHint =
              nearScr.deskId === pilotStatus.deskId
                ? `（飛近插孔 ≤0.55m 可插上）`
                : '';
            elPilotInteractText.textContent = `桌機 #${nearScr.deskId}（${nearScr.floor}F 第 ${nearScr.room} 室 · ${nearScr.distM.toFixed(2)} m）· 按 E 閱讀${ownUsbHint}`;
            elPilotInteractPrimaryBtn.textContent = '按 E 閱讀';
            elPilotInteractPrimaryBtn.style.display = 'inline-block';
            elPilotInteractBar.classList.add('visible');
          } else {
            elPilotInteractBar.classList.remove('visible');
          }
        }

        if (touchActive) {
          // 手機寬度有限：桌機提示只留編號，動作由按鈕表示
          if (pilotStatus.autoFlyActive) {
            elPilotInteractText.textContent = `前往${(pilotStatus.autoFlyLabel || '目標').replace(/（.*$/, '')}`;
          } else if (pilotStatus.autoReturnActive) {
            elPilotInteractText.textContent = '自動返家中';
          } else if (primaryInteractAction === 'usb' || primaryInteractAction === 'read_screen') {
            elPilotInteractText.textContent = `桌機 #${nearScr?.deskId ?? pilotStatus.deskId}`;
          }
          for (const el of [elPilotInteractText, elPilotInteractPrimaryBtn, elPilotInteractSecondaryBtn]) {
            if (el) el.textContent = stripKeyHints(el.textContent);
          }
        }

        // 下方操作提示文字（桌面／觸控裝置自動切換）與 V 鍵視角按鈕
        const viewBtn = root.querySelector('#pilot-btn-view');
        if (viewBtn) {
          viewBtn.textContent =
            (pilotUiState.viewMode === 'first_person' ? '第一人稱' : '第三人稱') + (touchActive ? '' : ' (V)');
          viewBtn.classList.toggle('active', pilotUiState.viewMode === 'first_person');
        }
        if (elPilotControlsText) {
          elPilotControlsText.textContent = touchActive
            ? '左下搖桿飛行 · 右下 ▲▼ 升降 · 單指拖曳轉視角 · 雙指縮放距離'
            : 'WASD 水平 · Space 上升 · Shift/Q 下降 · 拖曳視角 · 滾輪距離 · E 互動 · R 閱讀 · V 視角 · Esc 放開';
        }
      }
    }

    if (elPilotDeathCard) {
      const dn = pilotStatus.deathNotice;
      elPilotDeathCard.classList.toggle('visible', Boolean(dn));
      if (dn) {
        if (elPilotDeathTitle) {
          elPilotDeathTitle.textContent = `Aera #${dn.fairyId} 已停止運作`;
        }
        if (elPilotDeathDesc) {
          const causeTxt = dn.cause === 'charge_exhausted' ? '電量歸零（健康度低於 20%）' : '壽命已盡';
          elPilotDeathDesc.textContent = `第 ${dn.day} 日因${causeTxt}停止運作。已自動放開控制並回到自由視角，調查進度不受影響。`;
        }
      }
    }
  }

  root.classList.toggle('is-lite', isLiteDevice);
  // 手機精簡模式不提供除錯、效能快照與熱度圖；等所有控制項綁定完才移除
  if (isLiteDevice) elAdvanced.remove();
  syncPanel();

  return {
    root,
    render,
    showPilotToast,
    showSpawnLimitPrompt,
    hideSpawnLimitPrompt,
    resetTouchInputs: resetTouchControlInputs,
    setForceTouchUiForTest: (flag) => {
      forceTouchUiForTest = typeof flag === 'boolean' ? flag : null;
      render(performance.now(), true);
    },
    isTouchUiActive: () => isTouchCapableDevice(),
    setSelection,
    selectFairyById: (id) => setSelection({ type: 'fairy', id }),
    selectDeskById: (id) => setSelection({ type: 'desk', id }),
    clearSelection: () => setSelection(null),
    getSelection: () => (selection ? { ...selection } : null),
    getSelectedFairyId: () => (selection?.type === 'fairy' ? selection.id : null),
    getSelectedDeskId: () => (selection?.type === 'desk' ? selection.id : null),
    performCanvasPick,
    getLastPickDurationMs: () => lastPickDurationMs,
    toggleDebugPanel: () => setDebugVisible(!isDebugVisible()),
    setDebugVisible,
    isDebugVisible,
    toggleHelpModal: () => setHelpVisible(!helpVisible),
    setHelpVisible,
    isHelpVisible: () => helpVisible,
    setExpanded,
    setSettingsOpen,
    /** 把其他模組的除錯畫面放進「進階」；精簡模式不提供，直接移除 */
    mountAdvanced: (el) => {
      if (!el) return;
      if (isLiteDevice) el.remove();
      else elAdvanced.appendChild(el);
    },
    setVisible: (vis) => {
      root.style.display = vis ? 'block' : 'none';
    },
  };
}
