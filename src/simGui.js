// ==================== src/simGui.js：中性清透淺色正式介面 + D 鍵除錯面板 + ? 快捷鍵說明 ====================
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

function hueSwatchCss(isOriginal, hueDeg, healthPct = 100) {
  if (isOriginal) return 'rgb(196, 203, 214)';
  const sat = Math.round(Math.max(12, Math.min(72, 48 * (healthPct / 100))));
  return `hsl(${Math.round(hueDeg)}, ${sat}%, 58%)`;
}

export function createSimulationOverlayUI({
  getSim,
  camera,
  rendererDom,
  pickEntityAtRay,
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
  onSpawnStressCrowd,
  onClearAllFairies,
  onUpdateAdvancedRender,
}) {
  // 選取狀態：null | { type: 'fairy', id: number } | { type: 'desk', id: number }
  let selection = null;
  let memoryLogExpanded = false;
  let deskLogExpanded = true;
  let showPlugEvents = false;
  let debugVisible = false;
  let helpVisible = false;

  // 各面板收合狀態（支援視窗縮小時自動收合）
  const collapsed = {
    stats: false,
    events: false,
    settings: true,
    camBar: false,
  };
  let autoCollapsedNarrow = false;
  let lastRenderStamp = 0;
  let lastPickDurationMs = 0;

  const root = document.createElement('div');
  root.id = 'formal-ui-root';
  root.innerHTML = `
    <style>
      #formal-ui-root {
        --panel-bg: rgba(250, 250, 252, 0.86);
        --panel-bg-strong: rgba(252, 252, 253, 0.94);
        --panel-sub-bg: rgba(241, 242, 245, 0.78);
        --panel-border: rgba(24, 24, 27, 0.11);
        --panel-shadow: 0 10px 30px rgba(15, 23, 42, 0.10);
        --txt-main: #18181b;
        --txt-sec: #3f3f46;
        --txt-muted: #71717a;
        --btn-bg: rgba(255, 255, 255, 0.85);
        --btn-hover: #f4f4f5;
        --btn-border: rgba(24, 24, 27, 0.14);
        --btn-active-bg: #27272a;
        --btn-active-fg: #fafafa;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Noto Sans TC", sans-serif;
        color: var(--txt-main);
        font-size: 12px;
        line-height: 1.45;
        user-select: none;
      }

      .f-card {
        background: var(--panel-bg);
        border: 1px solid var(--panel-border);
        border-radius: 12px;
        box-shadow: var(--panel-shadow);
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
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

      /* ==================== 頂部簡潔時間與速度列 ==================== */
      #ui-top-bar {
        position: fixed;
        top: 12px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 42;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 12px;
        max-width: calc(100vw - 24px);
        flex-wrap: wrap;
        justify-content: center;
      }
      .time-cluster {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      #ui-day-text {
        font-weight: 700;
        font-size: 12.5px;
        font-variant-numeric: tabular-nums;
        color: var(--txt-main);
        min-width: 72px;
      }
      #ui-phase-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        background: rgba(24, 24, 27, 0.06);
        color: var(--txt-sec);
      }
      .day-prog-wrap {
        display: flex;
        flex-direction: column;
        gap: 2px;
        width: 112px;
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
      .v-sep {
        width: 1px;
        height: 18px;
        background: rgba(24, 24, 27, 0.12);
      }
      .speed-cluster, .panel-toggles {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      /* ==================== 左右側欄容器 ==================== */
      #ui-left-col {
        position: fixed;
        top: 62px;
        left: 14px;
        z-index: 36;
        width: 308px;
        max-height: calc(100vh - 124px);
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
      }
      #ui-right-col {
        position: fixed;
        top: 62px;
        right: 14px;
        z-index: 36;
        width: 304px;
        max-height: calc(100vh - 124px);
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
      }
      #ui-left-col > *, #ui-right-col > * {
        pointer-events: auto;
      }

      .card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px;
        border-bottom: 1px solid rgba(24, 24, 27, 0.08);
        cursor: pointer;
      }
      .card-head.no-border {
        border-bottom: none;
      }
      .card-title {
        font-weight: 600;
        font-size: 12.5px;
        color: var(--txt-main);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .card-body {
        padding: 10px 12px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .card-body.hidden {
        display: none;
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

      /* 選取精靈／桌機檢視面板 */
      #ui-inspector-card {
        display: none;
        flex-direction: column;
        min-height: 0;
        flex: 1 1 auto;
      }
      #ui-inspector-card.visible {
        display: flex;
      }
      #ui-inspector-body {
        max-height: calc(100vh - 295px);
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

      /* 左下角可收合預設視角快捷列 */
      #ui-cam-bar {
        position: fixed;
        left: 14px;
        bottom: 14px;
        z-index: 35;
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 6px 8px;
        max-width: calc(100vw - 28px);
        flex-wrap: wrap;
      }
      #ui-cam-bar .kbd-tag {
        display: inline-block;
        padding: 0 4px;
        margin-right: 3px;
        border-radius: 4px;
        background: rgba(24, 24, 27, 0.08);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px;
        color: var(--txt-sec);
      }
      #ui-cam-bar .f-btn.active .kbd-tag {
        background: rgba(255, 255, 255, 0.22);
        color: #ffffff;
      }

      /* D 鍵除錯面板（預設隱藏） */
      #ui-debug-panel {
        display: none;
        position: fixed;
        right: 328px;
        top: 62px;
        z-index: 48;
        width: 316px;
        max-height: calc(100vh - 124px);
        flex-direction: column;
      }
      #ui-debug-panel.visible {
        display: flex;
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

      /* 窄視窗與手機直向（底部抽屜，不破版） */
      @media (max-width: 1120px) {
        #ui-debug-panel {
          right: 14px;
          top: auto;
          bottom: 58px;
          max-height: 55vh;
        }
      }
      @media (max-width: 768px) {
        #ui-top-bar {
          top: 8px;
          padding: 5px 8px;
          gap: 5px;
          width: calc(100vw - 16px);
          max-width: calc(100vw - 16px);
        }
        #ui-top-bar .v-sep,
        #ui-top-bar .day-prog-wrap {
          display: none;
        }
        #ui-audio-unlock-hint {
          top: 82px;
        }
        #ui-mobile-toast {
          top: 116px;
          z-index: 44;
        }
        #ui-left-col {
          top: 162px;
          left: 8px;
          width: calc(100vw - 16px);
          max-height: none;
        }
        /* 手機直向將展開的選取面板／設定／除錯改為底部抽屜 */
        #ui-inspector-card.visible,
        #ui-right-col,
        #ui-debug-panel.visible {
          position: fixed;
          left: 0;
          right: 0;
          top: auto;
          bottom: 0;
          width: 100vw;
          max-height: 48vh;
          border-radius: 16px 16px 0 0;
          z-index: 52;
        }
        #ui-right-col {
          pointer-events: none;
          gap: 0;
        }
        #ui-cam-bar {
          left: 8px;
          bottom: 8px;
          z-index: 34;
        }
      }

      /* 首次使用者互動前之「點擊以啟用聲音」中性提示膠囊 */
      #ui-audio-unlock-hint {
        position: fixed;
        top: 58px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 41;
        padding: 5px 14px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 500;
        color: var(--txt-sec);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        user-select: none;
        transition: opacity 0.18s ease;
      }
      #ui-audio-unlock-hint:hover {
        color: var(--txt-main);
        background: rgba(255, 255, 255, 0.96);
      }
      #ui-audio-unlock-hint.hidden {
        display: none;
      }

      /* 行動裝置首次輕量模式簡短提示 */
      #ui-mobile-toast {
        position: fixed;
        top: 90px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 41;
        padding: 6px 14px;
        border-radius: 10px;
        font-size: 11.5px;
        color: var(--txt-sec);
        max-width: calc(100vw - 28px);
        text-align: center;
        cursor: pointer;
        transition: opacity 0.25s ease;
      }
      #ui-mobile-toast.hidden {
        display: none;
      }
    </style>

    <!-- 1. 頂部時間與速度列 -->
    <div id="ui-top-bar" class="f-card">
      <div class="time-cluster">
        <span id="ui-day-text">第 0.00 日</span>
        <span id="ui-phase-pill">☀ 白天</span>
        <div class="day-prog-wrap" title="每日日夜進度（前 60% 為白天日照期）">
          <div class="day-prog-track">
            <div class="day-prog-dayzone"></div>
            <div id="ui-day-prog-fill"></div>
          </div>
          <div class="day-prog-caption"><span>清晨</span><span>60%日落</span><span>午夜</span></div>
        </div>
      </div>
      <div class="v-sep"></div>
      <div class="speed-cluster">
        <button type="button" class="f-btn sm" id="ui-btn-pause">暫停</button>
        <button type="button" class="f-btn sm spd-btn active" data-mult="1">1×</button>
        <button type="button" class="f-btn sm spd-btn" data-mult="5">5×</button>
        <button type="button" class="f-btn sm spd-btn" data-mult="20">20×</button>
        <button type="button" class="f-btn sm spd-btn" data-mult="100">100×</button>
      </div>
      <div class="v-sep"></div>
      <div class="panel-toggles">
        <button type="button" class="f-btn sm active" id="ui-tog-stats">統計</button>
        <button type="button" class="f-btn sm active" id="ui-tog-events">事件</button>
        <button type="button" class="f-btn sm" id="ui-tog-settings">設定</button>
        <button type="button" class="f-btn sm" id="ui-tog-debug" style="display:none;" title="按 D 關閉除錯面板">除錯 (D)</button>
        <button type="button" class="f-btn sm" id="ui-tog-help" title="鍵盤快捷鍵說明 (?)">?</button>
      </div>
    </div>

    <!-- 瀏覽器自動播放限制提示：首次點擊或按鍵後自動隱藏 -->
    <div id="ui-audio-unlock-hint" class="f-card" title="點擊畫面任一處或按任意鍵即可啟動音訊合成">
      <span style="width:7px;height:7px;border-radius:50%;background:#71717a;display:inline-block;"></span>
      <span>點擊以啟用聲音</span>
    </div>

    <!-- 觸控小螢幕行動裝置首次提示（自動於數秒後收起或點擊關閉） -->
    <div id="ui-mobile-toast" class="f-card hidden">
      已啟用行動裝置輕量模式（低畫質、關閉陰影與泛光、近級精靈上限 3 隻）
    </div>

    <!-- 2. 左側欄：統計小面板 + 選取資訊面板（精靈／桌機） -->
    <div id="ui-left-col">
      <div id="ui-stats-card" class="f-card">
        <div class="card-head" id="ui-stats-head">
          <span class="card-title">群體與桌機統計</span>
          <span id="ui-stats-arrow" style="font-size:11px;color:var(--txt-muted);">收合 ▴</span>
        </div>
        <div class="card-body" id="ui-stats-body">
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
        </div>
      </div>

      <!-- 點選精靈或桌機時自動出現 -->
      <div id="ui-inspector-card" class="f-card">
        <div class="card-head" style="cursor:default;">
          <span class="card-title" id="insp-title">選取資訊</span>
          <div style="display:flex;align-items:center;gap:4px;">
            <button type="button" class="f-btn sm" id="insp-btn-focus" title="緩動鏡頭至此目標">定位</button>
            <button type="button" class="f-btn sm ghost" id="insp-btn-close" title="取消選取 (Esc)">✕</button>
          </div>
        </div>
        <div class="card-body" id="ui-inspector-body"></div>
      </div>
    </div>

    <!-- 3. 右側欄：事件列表（可收合，點擊帶鏡頭前往） + 設定面板（可收合） -->
    <div id="ui-right-col">
      <div id="ui-events-card" class="f-card">
        <div class="card-head" id="ui-events-head">
          <span class="card-title">事件列表 <small id="ev-count-badge" style="font-weight:500;color:var(--txt-muted);"></small></span>
          <span id="ui-events-arrow" style="font-size:11px;color:var(--txt-muted);">收合 ▴</span>
        </div>
        <div class="card-body" id="ui-events-body" style="gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;color:var(--txt-muted);">
            <span>點擊任一事件可將鏡頭帶往發生位置</span>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="checkbox" id="ev-chk-plug" />
              <span>含插拔</span>
            </label>
          </div>
          <div id="ui-events-list" class="mini-list" style="max-height:185px;"></div>
        </div>
      </div>

      <div id="ui-settings-card" class="f-card">
        <div class="card-head no-border" id="ui-settings-head">
          <span class="card-title">設定面板</span>
          <span id="ui-settings-arrow" style="font-size:11px;color:var(--txt-muted);">展開 ▾</span>
        </div>
        <div class="card-body hidden" id="ui-settings-body" style="max-height:calc(100vh - 340px);">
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
        </div>
      </div>
    </div>

    <!-- 4. 左下角可收合視角快捷提示列（1–5 + 精靈視角 0.1m 保留） -->
    <div id="ui-cam-bar" class="f-card">
      <button type="button" class="f-btn sm ghost" id="ui-cam-collapse-btn" title="收合／展開視角提示列">視角 ◂</button>
      <div id="ui-cam-buttons-wrap" style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
        <button type="button" class="f-btn sm preset-cam-btn" data-view="birdseye"><span class="kbd-tag">1</span>鳥瞰</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="hub"><span class="kbd-tag">2</span>大廳</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="notch_garden"><span class="kbd-tag">3</span>凹口花園</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="ring_walk"><span class="kbd-tag">4</span>環城步道</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="fairy_closeup"><span class="kbd-tag">5</span>精靈特寫</button>
        <button type="button" class="f-btn sm preset-cam-btn" data-view="fairy"><span class="kbd-tag">0</span>精靈視角 0.1m</button>
        <button type="button" class="f-btn sm" id="ui-btn-flymode"><span class="kbd-tag">F</span>軌道模式</button>
      </div>
    </div>

    <!-- 5. D 鍵除錯面板（預設隱藏，完整收納所有開發與除錯功能） -->
    <div id="ui-debug-panel" class="f-card">
      <div class="card-head" style="cursor:default;">
        <span class="card-title">除錯面板（快捷鍵 D）</span>
        <button type="button" class="f-btn sm ghost" id="dbg-btn-close">✕</button>
      </div>
      <div class="card-body" style="max-height:calc(100vh - 180px);">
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
            <input type="checkbox" id="dbg-chk-path" checked />
            <span>選取時顯示當日路徑與目標</span>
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
          <div class="kbd-row"><span>開關除錯面板（預設隱藏）</span><span class="kbd-key">D</span></div>
          <div class="kbd-row"><span>取消選取 / 退出跟隨或第一人稱 / 關閉說明</span><span class="kbd-key">Esc</span></div>
          <div class="kbd-row" style="border-bottom:none;"><span>呼叫或關閉本快捷鍵說明</span><span class="kbd-key">?</span></div>
        </div>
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
  root.querySelectorAll('.f-card, .help-dialog').forEach((card) => {
    stopUiEvents.forEach((ev) => card.addEventListener(ev, (e) => e.stopPropagation()));
  });
  root.querySelector('#ui-help-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'ui-help-backdrop') setHelpVisible(false);
  });

  // ==================== DOM 參照 ====================
  const elDayText = root.querySelector('#ui-day-text');
  const elPhasePill = root.querySelector('#ui-phase-pill');
  const elDayProgFill = root.querySelector('#ui-day-prog-fill');
  const elPauseBtn = root.querySelector('#ui-btn-pause');
  const spdBtns = Array.from(root.querySelectorAll('.spd-btn'));

  const btnTogStats = root.querySelector('#ui-tog-stats');
  const btnTogEvents = root.querySelector('#ui-tog-events');
  const btnTogSettings = root.querySelector('#ui-tog-settings');
  const btnTogDebug = root.querySelector('#ui-tog-debug');
  const btnTogHelp = root.querySelector('#ui-tog-help');

  const elStatsBody = root.querySelector('#ui-stats-body');
  const elStatsArrow = root.querySelector('#ui-stats-arrow');
  const elEventsBody = root.querySelector('#ui-events-body');
  const elEventsArrow = root.querySelector('#ui-events-arrow');
  const elSettingsBody = root.querySelector('#ui-settings-body');
  const elSettingsArrow = root.querySelector('#ui-settings-arrow');
  const elSettingsHead = root.querySelector('#ui-settings-head');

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

  const elCamWrap = root.querySelector('#ui-cam-buttons-wrap');
  const elCamCollapseBtn = root.querySelector('#ui-cam-collapse-btn');
  const elBtnFlyMode = root.querySelector('#ui-btn-flymode');
  const presetCamBtns = Array.from(root.querySelectorAll('.preset-cam-btn'));

  const elDebugPanel = root.querySelector('#ui-debug-panel');
  const elHelpBackdrop = root.querySelector('#ui-help-backdrop');
  const elDbgPickMs = root.querySelector('#dbg-pick-ms');

  // ==================== 收合與視窗自適應 ====================
  function syncCollapseUI() {
    elStatsBody.classList.toggle('hidden', collapsed.stats);
    elStatsArrow.textContent = collapsed.stats ? '展開 ▾' : '收合 ▴';
    btnTogStats.classList.toggle('active', !collapsed.stats);

    elEventsBody.classList.toggle('hidden', collapsed.events);
    elEventsArrow.textContent = collapsed.events ? '展開 ▾' : '收合 ▴';
    btnTogEvents.classList.toggle('active', !collapsed.events);

    elSettingsBody.classList.toggle('hidden', collapsed.settings);
    elSettingsHead.classList.toggle('no-border', collapsed.settings);
    elSettingsArrow.textContent = collapsed.settings ? '展開 ▾' : '收合 ▴';
    btnTogSettings.classList.toggle('active', !collapsed.settings);

    elCamWrap.style.display = collapsed.camBar ? 'none' : 'flex';
    elCamCollapseBtn.textContent = collapsed.camBar ? '視角 ▸' : '視角 ◂';
  }

  function handleResponsiveCollapse() {
    const w = window.innerWidth;
    if (w < 1160 && !autoCollapsedNarrow) {
      autoCollapsedNarrow = true;
      collapsed.settings = true;
      if (w < 860) {
        collapsed.events = true;
        collapsed.camBar = true;
      }
      if (w <= 768) {
        collapsed.stats = true;
      }
      syncCollapseUI();
    } else if (w >= 1160 && autoCollapsedNarrow) {
      autoCollapsedNarrow = false;
      collapsed.events = false;
      collapsed.camBar = false;
      syncCollapseUI();
    }
  }
  window.addEventListener('resize', handleResponsiveCollapse);

  root.querySelector('#ui-stats-head').addEventListener('click', () => {
    collapsed.stats = !collapsed.stats;
    syncCollapseUI();
  });
  btnTogStats.addEventListener('click', () => {
    collapsed.stats = !collapsed.stats;
    syncCollapseUI();
  });

  root.querySelector('#ui-events-head').addEventListener('click', () => {
    collapsed.events = !collapsed.events;
    syncCollapseUI();
  });
  btnTogEvents.addEventListener('click', () => {
    collapsed.events = !collapsed.events;
    syncCollapseUI();
  });

  elSettingsHead.addEventListener('click', () => {
    collapsed.settings = !collapsed.settings;
    syncCollapseUI();
  });
  btnTogSettings.addEventListener('click', () => {
    collapsed.settings = !collapsed.settings;
    syncCollapseUI();
  });

  elCamCollapseBtn.addEventListener('click', () => {
    collapsed.camBar = !collapsed.camBar;
    syncCollapseUI();
  });

  function setDebugVisible(vis) {
    debugVisible = Boolean(vis);
    elDebugPanel.classList.toggle('visible', debugVisible);
    btnTogDebug.style.display = debugVisible ? 'inline-block' : 'none';
    btnTogDebug.classList.toggle('active', debugVisible);
    render(performance.now(), true);
  }

  function setHelpVisible(vis) {
    helpVisible = Boolean(vis);
    elHelpBackdrop.classList.toggle('visible', helpVisible);
    btnTogHelp.classList.toggle('active', helpVisible);
  }

  btnTogDebug.addEventListener('click', () => setDebugVisible(false));
  root.querySelector('#dbg-btn-close').addEventListener('click', () => setDebugVisible(false));
  btnTogHelp.addEventListener('click', () => setHelpVisible(!helpVisible));
  root.querySelector('#help-btn-close').addEventListener('click', () => setHelpVisible(false));

  // ==================== 時間與速度控制 ====================
  function applySpeed(mult) {
    const sim = getSim();
    if (!sim) return;
    if (sim.isPaused()) sim.setPaused(false);
    sim.setSpeedMultiplier(mult);
    render(performance.now(), true);
  }

  elPauseBtn.addEventListener('click', () => {
    const sim = getSim();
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
      type: nextSel.type === 'desk' ? 'desk' : 'fairy',
      id: Math.trunc(Number(nextSel.id)),
    };
    if (!Number.isFinite(norm.id) || norm.id < 1) return;
    if (!selection || selection.type !== norm.type || selection.id !== norm.id) {
      memoryLogExpanded = false;
    }
    selection = norm;
    const jumpIn = root.querySelector('#dbg-jump-id');
    if (jumpIn) jumpIn.value = String(norm.id);
    onSelectChange?.(selection);
    render(performance.now(), true);
  }

  root.querySelector('#insp-btn-close').addEventListener('click', () => setSelection(null));
  root.querySelector('#insp-btn-focus').addEventListener('click', () => {
    const sim = getSim();
    if (!sim || !selection) return;
    if (selection.type === 'fairy') {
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
    if (act === 'follow' && selection?.type === 'fairy') {
      const curMode = getCameraModeState?.()?.trackMode;
      onSetCameraMode?.(curMode === 'follow' ? 'orbit' : 'follow', selection.id);
      render(performance.now(), true);
    } else if (act === 'first_person' && selection?.type === 'fairy') {
      const curMode = getCameraModeState?.()?.trackMode;
      onSetCameraMode?.(curMode === 'first_person' ? 'orbit' : 'first_person', selection.id);
      render(performance.now(), true);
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
    if (Math.hypot(e.clientX - ptrDownX, e.clientY - ptrDownY) > 5) return;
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

  const elMobileToast = root.querySelector('#ui-mobile-toast');
  let mobileToastShownOnce = false;
  if (elMobileToast) {
    elMobileToast.addEventListener('click', () => {
      elMobileToast.classList.add('hidden');
    });
  }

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

  root.querySelector('#set-nat-enable').addEventListener('change', (e) => {
    onUpdateFlightStyle?.({ disableNaturalization: !e.target.checked });
  });
  bindSlider('#set-smooth-slider', '#set-smooth-val', (v) => `${v.toFixed(2)} s`, (v) => onUpdateFlightStyle?.({ smoothTime: v }));
  bindSlider('#set-tilt-slider', '#set-tilt-val', (v) => v.toFixed(2), (v) => onUpdateFlightStyle?.({ tiltStrength: v }));
  bindSlider('#set-sway-slider', '#set-sway-val', (v) => v.toFixed(2), (v) => onUpdateFlightStyle?.({ swayStrength: v }));
  bindSlider('#set-wing-slider', '#set-wing-val', (v) => v.toFixed(2), (v) => onUpdateFlightStyle?.({ wingResponseStrength: v }));

  // 聲音系統：首次點擊啟用提示、總音量滑桿 (預設 0.35)、靜音按鈕 (M) 與測試鈕
  const elAudioHint = root.querySelector('#ui-audio-unlock-hint');
  const elAudioMuteBtn = root.querySelector('#set-audio-mute');
  const elAudioVolSlider = root.querySelector('#set-audio-vol');
  const elAudioVolVal = root.querySelector('#set-audio-vol-val');

  if (elAudioHint) {
    elAudioHint.addEventListener('click', () => {
      window.__ALBA_AUDIO__?.unlockAudioSystem?.();
      render(performance.now(), true);
    });
  }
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
  window.__ALBA_AUDIO__?.onSoundStateChange?.(() => {
    render(performance.now(), true);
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
    const sim = getSim();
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
    const sim = getSim();
    const { deskId } = resolveDebugTargetIds();
    sim?.triggerDeskFault(deskId);
    render(performance.now(), true);
  });
  root.querySelector('#dbg-act-destroy').addEventListener('click', () => {
    const sim = getSim();
    const { deskId } = resolveDebugTargetIds();
    sim?.triggerDeskDestroyed(deskId);
    render(performance.now(), true);
  });
  root.querySelector('#dbg-act-restore').addEventListener('click', () => {
    const sim = getSim();
    const { deskId } = resolveDebugTargetIds();
    sim?.triggerDeskRestored(deskId);
    render(performance.now(), true);
  });
  root.querySelector('#dbg-act-reproduce').addEventListener('click', () => {
    const sim = getSim();
    const { fairyId } = resolveDebugTargetIds();
    const baby = sim?.forceReproduction(fairyId);
    if (baby) setSelection({ type: 'fairy', id: baby.id });
    else render(performance.now(), true);
  });
  root.querySelector('#dbg-act-kill').addEventListener('click', () => {
    const sim = getSim();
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
    elInspTitle.innerHTML = `精靈 #${detail.id} <span style="font-size:11px;font-weight:500;padding:1px 7px;border-radius:999px;background:rgba(24,24,27,0.08);color:#3f3f46;">${stateZh}${amnTxt}${deadTxt}</span>`;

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

    elInspBody.innerHTML = `
      <!-- 鏡頭跟隨與第一人稱 -->
      <div class="sub-sec">
        <div style="display:flex;gap:5px;">
          <button type="button" class="f-btn sm ${isFollow ? 'active' : ''}" data-insp-act="follow" style="flex:1;">${isFollow ? '跟隨中' : '跟隨鏡頭'}</button>
          <button type="button" class="f-btn sm ${isFp ? 'active' : ''}" data-insp-act="first_person" style="flex:1;">${isFp ? '第一人稱中' : '第一人稱'}</button>
        </div>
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
    `;
  }

  function renderDeskInspector(desk) {
    const stateColors = {
      OK: { txt: '正常', fg: '#065f46', bg: 'rgba(16,185,129,0.15)' },
      FAULTY: { txt: '故障', fg: '#9a3412', bg: 'rgba(249,115,22,0.16)' },
      DESTROYED: { txt: '損毀', fg: '#991b1b', bg: 'rgba(239,68,68,0.16)' },
      INACTIVE: { txt: '未啟用', fg: '#52525b', bg: 'rgba(113,113,122,0.15)' },
    };
    const badge = stateColors[desk.deskState] || stateColors.OK;
    elInspTitle.innerHTML = `桌機 #${desk.id} <span style="font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;color:${badge.fg};background:${badge.bg};">${badge.txt}</span>`;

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

    elInspBody.innerHTML = `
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
    `;
  }

  // ==================== 主畫面定期同步更新 ====================
  function render(nowMs = performance.now(), force = false) {
    if (!force && nowMs - lastRenderStamp < 180) return;
    lastRenderStamp = nowMs;

    const sim = getSim();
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
      const unlocked = Boolean(audioApi.isSoundUnlocked?.());
      if (elAudioHint) {
        elAudioHint.classList.toggle('hidden', unlocked);
      }
      const muted = Boolean(audioApi.isSoundMuted?.());
      const vol = Number(audioApi.getMasterSoundVolume?.() ?? 0.35);
      if (elAudioMuteBtn) {
        elAudioMuteBtn.classList.toggle('active', muted);
        elAudioMuteBtn.textContent = muted ? '已靜音 (M)' : '靜音 (M)';
      }
      if (elAudioVolSlider && document.activeElement !== elAudioVolSlider) {
        elAudioVolSlider.value = vol.toFixed(2);
      }
      if (elAudioVolVal) {
        elAudioVolVal.textContent = `${Math.round(vol * 100)}%`;
      }
      if (debugVisible) {
        const vs = audioApi.getSoundVoiceStats?.();
        const elDbgVoices = root.querySelector('#dbg-audio-voices');
        if (vs && elDbgVoices) {
          elDbgVoices.textContent = `持續 ${vs.continuous} (翼 ${vs.wingVoices}/${vs.maxWings}) · 複音 ${vs.transients}/${vs.maxTransients}`;
        }
      }
    } else if (elAudioHint) {
      elAudioHint.classList.add('hidden');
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
    if (appCfg.isMobileDevice && !mobileToastShownOnce && elMobileToast) {
      mobileToastShownOnce = true;
      elMobileToast.classList.remove('hidden');
      setTimeout(() => {
        elMobileToast.classList.add('hidden');
      }, 6000);
    }

    if (!sim) return;
    const st = sim.getState();

    // 1. 頂部時間列與速度
    elDayText.textContent = `第 ${st.clock.worldDays.toFixed(2)} 日`;
    const pctDay = Math.max(0, Math.min(100, st.clock.phase * 100));
    elDayProgFill.style.width = `${pctDay.toFixed(1)}%`;
    if (st.clock.isDaytime) {
      elPhasePill.textContent = '☀ 白天';
    } else {
      elPhasePill.textContent = '☾ 夜晚';
    }

    const mult = sim.getSpeedMultiplier();
    const paused = sim.isPaused();
    elPauseBtn.textContent = paused ? '繼續' : '暫停';
    elPauseBtn.classList.toggle('active', paused);
    for (const b of spdBtns) {
      b.classList.toggle('active', !paused && Number(b.dataset.mult) === mult);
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
      elInspCard.classList.remove('visible');
    } else if (selection.type === 'fairy') {
      const fd = sim.getFairyDetail(selection.id);
      if (!fd) {
        // 該精靈已淡出移除，自動取消選取
        selection = null;
        onSelectChange?.(null);
        elInspCard.classList.remove('visible');
      } else {
        elInspCard.classList.add('visible');
        // 若使用者正在拖曳跟隨滑桿，避免重繪整個 innerHTML 打斷拖曳
        const activeTag = document.activeElement?.id;
        if (activeTag !== 'insp-follow-dist' && activeTag !== 'insp-follow-height') {
          renderFairyInspector(fd, camModeState);
        }
      }
    } else if (selection.type === 'desk') {
      const dd = sim.getDeskDetail(selection.id);
      if (!dd) {
        selection = null;
        onSelectChange?.(null);
        elInspCard.classList.remove('visible');
      } else {
        elInspCard.classList.add('visible');
        renderDeskInspector(dd);
      }
    }

    // 4. 事件列表（預設顯示重要生命與桌機事件，可勾選含插拔）
    const evSource = showPlugEvents ? st.recentEvents : (st.importantEvents || st.recentEvents);
    elEvCountBadge.textContent = `(${evSource.length})`;
    if (evSource.length === 0) {
      elEventsList.innerHTML = '<div style="color:var(--txt-muted);padding:4px 2px;">尚無事件紀錄</div>';
    } else {
      elEventsList.innerHTML = evSource
        .slice(0, 30)
        .map((ev) => {
          const m = EVENT_META[ev.type] || { label: ev.type, fg: '#3f3f46', bg: 'rgba(113,113,122,0.14)' };
          const p = ev.position;
          const posAttrs = p
            ? `data-px="${p.x}" data-py="${p.y}" data-pz="${p.z}" data-desk-id="${ev.deskId || ''}"`
            : '';
          return `<div class="evt-item" ${posAttrs}><span style="color:var(--txt-muted);font-family:ui-monospace,monospace;">D${ev.day.toFixed(2)}</span><span class="evt-badge" style="color:${m.fg};background:${m.bg};">${m.label}</span>${escapeHtml(formatSimEventText(ev))}</div>`;
        })
        .join('');
    }

    // 5. 若 D 鍵除錯面板開啟，同步除錯資訊
    if (debugVisible) {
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
  }

  syncCollapseUI();
  handleResponsiveCollapse();

  return {
    root,
    render,
    setSelection,
    selectFairyById: (id) => setSelection({ type: 'fairy', id }),
    selectDeskById: (id) => setSelection({ type: 'desk', id }),
    clearSelection: () => setSelection(null),
    getSelection: () => (selection ? { ...selection } : null),
    getSelectedFairyId: () => (selection?.type === 'fairy' ? selection.id : null),
    getSelectedDeskId: () => (selection?.type === 'desk' ? selection.id : null),
    performCanvasPick,
    getLastPickDurationMs: () => lastPickDurationMs,
    toggleDebugPanel: () => setDebugVisible(!debugVisible),
    setDebugVisible,
    isDebugVisible: () => debugVisible,
    toggleHelpModal: () => setHelpVisible(!helpVisible),
    setHelpVisible,
    isHelpVisible: () => helpVisible,
    setSettingsExpanded: (exp) => {
      collapsed.settings = !exp;
      syncCollapseUI();
    },
    setEventsExpanded: (exp) => {
      collapsed.events = !exp;
      syncCollapseUI();
    },
    setVisible: (vis) => {
      root.style.display = vis ? 'block' : 'none';
    },
  };
}
