// ==================== src/clueBoard.js：全螢幕線索板（J 鍵／按鈕）、事實解鎖通知與最終結語視窗 ====================
// 規範對齊：
// 1. 全螢幕中性淺色面板（快捷鍵 J 或頂部按鈕開關），支援手機捲動與觸控點擊，不含禁用字樣。
// 2. 三個分頁：
//    - 板面：上方依階段 1–5 由左至右排列「已解鎖事實」大卡片；下方排列「已讀檔案」小卡片，並依 clue.topics 自動以細線連線（同 topic 相連，每個 topic 最多連 8 張，避免過密）。
//    - 事實：階段 1–5 清單，已解鎖顯示標題與全文；未解鎖每張卡片顯示「？」「還有未解之處」與進度提示
//      （「已找到 N 條相關線索」／「尚無線索」，只顯示已讀份數，絕不顯示需要幾份；相關線索被上鎖桌機擋住時另顯示「部分線索被鎖住」）。
//    - 授權碼：六格，已取得的段顯示數字，其餘顯示「－」；若最終之門已開啟，提供「重看結語」按鈕。
// 3. 「重設調查」按鈕（含二次確認），只清空 IndexedDB 的 "investigation" store。
// 4. 事實解鎖通知：右下角單行顯示「事實解鎖：<title>」，不遮擋互動，3 秒自動淡出。

import {
  FINAL_EPILOGUE_LINES,
  buildPuzzleDeskDirectoryEntries,
  computeFactClueHints,
  formatFactProgressHint,
} from './investigation.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FILE_TYPE_ICON = {
  note: '📝',
  mail: '✉',
  diary: '📓',
  log: '📊',
  photo: '🖼',
};

export function createClueBoardUI({
  getInvestigation,
  onOpenFileInReader,
  onResetInvestigationConfirmed,
  onOpenStateChange,
  getPuzzleState,
  onAutoFlyToDesk,
  onAutoFlyToNorthGate,
  onChangePuzzleSpeed,
  onTogglePuzzleDirectRead,
}) {
  let isOpen = false;
  let activeTab = 'board'; // 'board' | 'facts' | 'authcode' | 'desks'
  let previewFileId = null;
  let confirmResetVisible = false;
  let epilogueVisible = false;
  let dirOnlyUnread = false;
  let dirOnlyKeyClues = false;
  let dirOnlyUnsolvedRelated = false;
  let dirSearchQuery = '';

  const host = document.createElement('div');
  host.id = 'clue-board-root';
  host.innerHTML = `
    <style>
      #clue-board-root {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Noto Sans TC", sans-serif;
        color: #18181b;
      }

      /* 右下角 3 秒淡出通知（不遮擋畫面與點擊） */
      #fact-toast-stack {
        position: fixed;
        right: 16px;
        bottom: 18px;
        z-index: 95;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 6px;
        pointer-events: none;
      }
      .fact-toast-line {
        padding: 7px 14px;
        border-radius: 999px;
        background: rgba(250, 250, 252, 0.94);
        border: 1px solid rgba(24, 24, 27, 0.16);
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
        font-size: 12.5px;
        font-weight: 600;
        color: #18181b;
        opacity: 1;
        transform: translateY(0);
        transition: opacity 0.45s ease, transform 0.45s ease;
      }
      .fact-toast-line.fading {
        opacity: 0;
        transform: translateY(6px);
      }

      /* 全螢幕線索板 */
      #cb-backdrop {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 88;
        background: rgba(244, 244, 247, 0.97);
        flex-direction: column;
      }
      #cb-backdrop.open {
        display: flex;
      }

      .cb-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 12px 20px;
        background: #ffffff;
        border-bottom: 1px solid rgba(24, 24, 27, 0.11);
        flex-wrap: wrap;
      }
      .cb-tabs {
        display: inline-flex;
        gap: 6px;
      }
      .cb-btn {
        appearance: none;
        border: 1px solid rgba(24, 24, 27, 0.16);
        background: #f4f4f6;
        color: #27272a;
        border-radius: 8px;
        padding: 6px 13px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .cb-btn:hover {
        background: #e9eaee;
      }
      .cb-btn.active {
        background: #27272a;
        color: #fafafa;
        border-color: #27272a;
      }
      .cb-btn.danger {
        color: #991b1b;
        border-color: rgba(185, 28, 28, 0.25);
        background: rgba(254, 242, 242, 0.8);
      }

      .cb-scroll-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        padding: 18px 22px 32px;
        -webkit-overflow-scrolling: touch;
      }

      /* 分頁 1：板面 — 上方階段 1–5 已解鎖事實大卡，下方已讀檔案小卡＋SVG 同主題細線 */
      .cb-facts-strip {
        display: grid;
        grid-template-columns: repeat(5, minmax(175px, 1fr));
        gap: 10px;
        margin-bottom: 20px;
      }
      @media (max-width: 980px) {
        .cb-facts-strip {
          display: flex;
          overflow-x: auto;
          padding-bottom: 6px;
        }
        .cb-stage-col {
          min-width: 210px;
          flex: 0 0 auto;
        }
      }
      .cb-stage-col {
        background: rgba(255, 255, 255, 0.72);
        border: 1px solid rgba(24, 24, 27, 0.09);
        border-radius: 11px;
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .cb-stage-head {
        font-size: 11px;
        font-weight: 700;
        color: #52525b;
        padding-bottom: 4px;
        border-bottom: 1px solid rgba(24, 24, 27, 0.08);
      }
      .cb-fact-big-card {
        background: #ffffff;
        border: 1.5px solid #27272a;
        border-radius: 9px;
        padding: 10px 11px;
        box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06);
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .cb-fact-big-title {
        font-size: 13px;
        font-weight: 700;
        color: #18181b;
      }
      .cb-fact-big-txt {
        font-size: 11.5px;
        line-height: 1.55;
        color: #3f3f46;
        white-space: pre-line;
      }

      .cb-files-canvas-wrap {
        position: relative;
        min-height: 260px;
        padding: 14px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.66);
        border: 1px solid rgba(24, 24, 27, 0.09);
      }
      #cb-topic-lines-svg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: 1;
      }
      .cb-files-grid {
        position: relative;
        z-index: 2;
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(176px, 1fr));
        gap: 14px;
      }
      .cb-file-small-card {
        appearance: none;
        text-align: left;
        background: rgba(252, 252, 253, 0.96);
        border: 1px solid rgba(24, 24, 27, 0.16);
        border-radius: 8px;
        padding: 8px 10px;
        cursor: pointer;
        box-shadow: 0 2px 7px rgba(15, 23, 42, 0.05);
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .cb-file-small-card:hover {
        border-color: #18181b;
        background: #ffffff;
      }

      /* 單份檔案預覽小視窗 */
      .cb-preview-drawer {
        margin-top: 14px;
        padding: 14px 16px;
        border-radius: 10px;
        background: #ffffff;
        border: 1px solid rgba(24, 24, 27, 0.16);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      /* 分頁 2：事實清單（階段 1–5） */
      .cb-facts-list-wrap {
        max-width: 820px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .cb-stage-block {
        background: #ffffff;
        border: 1px solid rgba(24, 24, 27, 0.11);
        border-radius: 12px;
        padding: 14px 18px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .cb-fact-row {
        padding: 10px 12px;
        border-radius: 8px;
        background: #f8f8fa;
        border: 1px solid rgba(24, 24, 27, 0.09);
      }
      .cb-fact-row.mystery {
        color: #71717a;
        background: #f4f4f6;
        border-style: dashed;
        display: flex;
        align-items: center;
        gap: 10px;
      }

      /* 分頁 3：六格授權碼筆記 */
      .cb-code-wrap {
        max-width: 660px;
        margin: 24px auto;
        background: #ffffff;
        border: 1px solid rgba(24, 24, 27, 0.12);
        border-radius: 14px;
        padding: 26px 24px;
        text-align: center;
        display: flex;
        flex-direction: column;
        gap: 18px;
      }
      .cb-six-slots {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: 10px;
      }
      @media (max-width: 560px) {
        .cb-six-slots {
          grid-template-columns: repeat(3, 1fr);
        }
      }
      .cb-code-slot {
        padding: 16px 8px;
        border-radius: 10px;
        background: #f4f4f6;
        border: 1.5px solid rgba(24, 24, 27, 0.16);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
      }
      .cb-code-slot.filled {
        background: #ffffff;
        border-color: #18181b;
      }
      .cb-code-digit {
        font-size: 26px;
        font-weight: 700;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #18181b;
      }

      /* 二次確認重設對話框 & 結局結語視窗 */
      .cb-modal-overlay {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 96;
        background: rgba(24, 24, 27, 0.34);
        align-items: center;
        justify-content: center;
        padding: 18px;
      }
      .cb-modal-overlay.visible {
        display: flex;
      }
      .cb-dialog-card {
        width: min(460px, 92vw);
        background: #fbfbfc;
        border: 1px solid rgba(24, 24, 27, 0.16);
        border-radius: 14px;
        padding: 24px 26px;
        box-shadow: 0 24px 60px rgba(15, 23, 42, 0.22);
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .epilogue-lines {
        font-size: 14.5px;
        line-height: 2.05;
        color: #18181b;
        white-space: pre-line;
        padding: 8px 2px;
      }

      /* 分頁 4：解謎模式 192 台桌機目錄 */
      .cb-dir-toolbar {
        background: #ffffff;
        border: 1px solid rgba(24, 24, 27, 0.11);
        border-radius: 12px;
        padding: 10px 16px;
        margin-bottom: 8px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        column-gap: 16px;
        row-gap: 8px;
      }
      .cb-dir-filters,
      .cb-dir-tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        column-gap: 16px;
        row-gap: 8px;
        font-size: 12.5px;
        color: #27272a;
      }
      /* 每個篩選項固定 36px 高、垂直置中、不換行（窄視窗時以項目為單位整項換行，不會被撐高） */
      .cb-dir-item {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 36px;
        white-space: nowrap;
        flex: 0 0 auto;
      }
      label.cb-dir-item {
        cursor: pointer;
      }
      .cb-dir-tools .cb-btn {
        box-sizing: border-box;
        height: 36px;
        padding: 0 13px;
        display: inline-flex;
        align-items: center;
        white-space: nowrap;
      }
      .cb-dir-search {
        box-sizing: border-box;
        height: 36px;
        padding: 0 11px;
        border-radius: 8px;
        border: 1px solid rgba(24, 24, 27, 0.18);
        background: #f8f8fa;
        color: #18181b;
        font-size: 12.5px;
        width: 220px;
        max-width: 100%;
      }
      .cb-dir-toolbar input[type="checkbox"] {
        width: 16px;
        height: 16px;
        margin: 0;
        flex: 0 0 16px;
        accent-color: #27272a;
        cursor: pointer;
      }
      .cb-dir-toolbar input[type="range"] {
        width: 92px;
        margin: 0;
        accent-color: #27272a;
      }
      /* 焦點樣式：取消點擊後的放大焦點框，只在鍵盤焦點時顯示一致的細邊框 */
      .cb-dir-toolbar input:focus,
      .cb-dir-toolbar button:focus,
      .cb-dir-toolbar .cb-info-tip:focus {
        outline: none;
      }
      .cb-dir-toolbar input[type="checkbox"]:focus-visible,
      .cb-dir-toolbar input[type="range"]:focus-visible,
      .cb-dir-toolbar button:focus-visible,
      .cb-dir-toolbar .cb-info-tip:focus-visible {
        outline: 1px solid rgba(24, 24, 27, 0.55);
        outline-offset: 2px;
        border-radius: 3px;
      }
      .cb-dir-search:focus-visible {
        outline: none;
        border-color: rgba(24, 24, 27, 0.55);
      }
      /* 「ⓘ」提示：滑鼠移上或鍵盤焦點顯示；手機點一下切換 */
      .cb-info-tip {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        font-size: 13px;
        line-height: 1;
        color: #71717a;
        cursor: help;
        user-select: none;
      }
      .cb-info-tip-bubble {
        display: none;
        position: absolute;
        top: calc(100% + 6px);
        left: 50%;
        transform: translateX(-50%);
        z-index: 5;
        width: max-content;
        max-width: min(240px, 70vw);
        white-space: normal;
        padding: 7px 10px;
        border-radius: 8px;
        background: #27272a;
        color: #fafafa;
        font-size: 11.5px;
        font-weight: 500;
        line-height: 1.5;
        box-shadow: 0 6px 18px rgba(15, 23, 42, 0.18);
      }
      .cb-info-tip:hover .cb-info-tip-bubble,
      .cb-info-tip:focus-visible .cb-info-tip-bubble,
      .cb-info-tip.open .cb-info-tip-bubble {
        display: block;
      }
      .cb-dir-count {
        font-size: 11.5px;
        color: #71717a;
        margin: 0 2px 12px;
      }
      .cb-dir-lobe-card {
        background: #ffffff;
        border: 1px solid rgba(24, 24, 27, 0.11);
        border-radius: 12px;
        padding: 14px 16px;
        margin-bottom: 14px;
      }
      .cb-dir-lobe-title {
        font-size: 14px;
        font-weight: 700;
        color: #18181b;
      }
      /* 樓層標題：小字、次要灰、上邊界分隔，與卡片內 13px 粗體桌號明顯區分 */
      .cb-dir-floor-title {
        font-size: 11.5px;
        font-weight: 600;
        letter-spacing: 0.02em;
        color: #71717a;
        margin: 14px 0 8px;
        padding-bottom: 4px;
        border-bottom: 1px solid rgba(24, 24, 27, 0.07);
      }
      .cb-dir-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
        gap: 8px;
      }
      .cb-dir-row {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        border-radius: 9px;
        background: #f8f8fa;
        border: 1px solid rgba(24, 24, 27, 0.09);
      }
      .cb-dir-row-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
      }
      .cb-dir-row-title {
        font-size: 13px;
        font-weight: 700;
        color: #18181b;
        white-space: nowrap;
      }
      .cb-dir-row-title small {
        font-weight: 500;
        color: #71717a;
        font-size: 11px;
      }
      .cb-dir-row-tags {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: nowrap;
        white-space: nowrap;
      }
      .cb-dir-row-count {
        font-size: 11px;
        color: #52525b;
        font-variant-numeric: tabular-nums;
      }
      .cb-dir-row-owner {
        font-size: 11.5px;
        color: #27272a;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cb-dir-row-topics {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .cb-dir-topic {
        font-size: 10.5px;
        padding: 1px 7px;
        border-radius: 999px;
        background: rgba(24, 24, 27, 0.05);
        color: #52525b;
      }
      .cb-dir-row-actions {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
      }
      .cb-dir-row-actions .cb-btn {
        box-sizing: border-box;
        height: 32px;
        padding: 0 12px;
        font-size: 11.5px;
        display: inline-flex;
        align-items: center;
      }
      .cb-dir-badge {
        display: inline-flex;
        align-items: center;
        padding: 1px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        background: rgba(24, 24, 27, 0.07);
        color: #3f3f46;
      }
      .cb-dir-badge.completed {
        background: rgba(16, 185, 129, 0.14);
        color: #065f46;
      }
      .cb-dir-badge.locked {
        background: rgba(245, 158, 11, 0.18);
        color: #92400e;
      }
    </style>

    <!-- 右下角事實解鎖 3 秒淡出通知 -->
    <div id="fact-toast-stack"></div>

    <!-- 全螢幕線索板 -->
    <div id="cb-backdrop">
      <div class="cb-header">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <strong style="font-size:15px;color:#18181b;">調查線索板</strong>
          <div class="cb-tabs">
            <button type="button" class="cb-btn active" data-cb-tab="board">板面</button>
            <button type="button" class="cb-btn" data-cb-tab="facts">事實</button>
            <button type="button" class="cb-btn" data-cb-tab="authcode">授權碼</button>
            <button type="button" class="cb-btn" data-cb-tab="desks" id="cb-tab-desks" style="display:none;">桌機</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" class="cb-btn danger" id="cb-btn-reset">重設調查</button>
          <button type="button" class="cb-btn" id="cb-btn-close">✕ 關閉 (J / Esc)</button>
        </div>
      </div>
      <div class="cb-scroll-body" id="cb-body"></div>
    </div>

    <!-- 重設調查二次確認視窗 -->
    <div class="cb-modal-overlay" id="cb-reset-confirm-modal">
      <div class="cb-dialog-card">
        <strong style="font-size:15px;color:#18181b;">確定要重設調查進度嗎？</strong>
        <div style="font-size:12.5px;color:#52525b;line-height:1.65;">
          此操作只會清除「調查存檔」（已讀檔案、已解鎖事實、已解鎖桌機密碼與授權碼筆記），不會影響目前運行中的精靈與世界存檔。
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" class="cb-btn" id="cb-reset-cancel">取消</button>
          <button type="button" class="cb-btn danger" id="cb-reset-yes">確認重設調查</button>
        </div>
      </div>
    </div>

    <!-- 最終之門結語文字視窗 -->
    <div class="cb-modal-overlay" id="cb-epilogue-modal">
      <div class="cb-dialog-card" style="width:min(520px,94vw);padding:30px 32px;">
        <div class="epilogue-lines" id="cb-epilogue-text"></div>
        <div style="display:flex;justify-content:flex-end;margin-top:6px;">
          <button type="button" class="cb-btn active" id="cb-epilogue-continue">繼續探索</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(host);

  const stopEvts = ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel'];
  const elBackdrop = host.querySelector('#cb-backdrop');
  const elResetModal = host.querySelector('#cb-reset-confirm-modal');
  const elEpilogueModal = host.querySelector('#cb-epilogue-modal');
  const elBody = host.querySelector('#cb-body');
  const elToastStack = host.querySelector('#fact-toast-stack');

  for (const el of [elBackdrop, elResetModal, elEpilogueModal]) {
    for (const ev of stopEvts) {
      el.addEventListener(ev, (e) => e.stopPropagation());
    }
  }

  host.querySelector('#cb-epilogue-text').textContent = FINAL_EPILOGUE_LINES.join('\n');

  host.querySelectorAll('[data-cb-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.cbTab;
      previewFileId = null;
      syncTabsHeader();
      renderContent();
    });
  });

  host.querySelector('#cb-btn-close').addEventListener('click', () => setOpen(false));
  host.querySelector('#cb-btn-reset').addEventListener('click', () => {
    confirmResetVisible = true;
    elResetModal.classList.add('visible');
  });
  host.querySelector('#cb-reset-cancel').addEventListener('click', () => {
    confirmResetVisible = false;
    elResetModal.classList.remove('visible');
  });
  host.querySelector('#cb-reset-yes').addEventListener('click', async () => {
    confirmResetVisible = false;
    elResetModal.classList.remove('visible');
    previewFileId = null;
    await onResetInvestigationConfirmed?.();
    renderContent();
  });

  host.querySelector('#cb-epilogue-continue').addEventListener('click', () => {
    epilogueVisible = false;
    elEpilogueModal.classList.remove('visible');
    onOpenStateChange?.(isAnyModalOpen());
  });

  elBody.addEventListener('click', (e) => {
    const cardBtn = e.target.closest('[data-cb-file-id]');
    if (cardBtn) {
      const fid = cardBtn.dataset.cbFileId;
      previewFileId = previewFileId === fid ? null : fid;
      renderContent();
      return;
    }
    const openReaderBtn = e.target.closest('[data-cb-open-desk]');
    if (openReaderBtn) {
      const did = Number(openReaderBtn.dataset.cbOpenDesk);
      const fid = openReaderBtn.dataset.cbOpenFile || null;
      setOpen(false);
      onOpenFileInReader?.(did, fid);
      return;
    }
    if (e.target.closest('#cb-btn-replay-epilogue')) {
      showEpilogueModal();
      return;
    }
    const flyDeskBtn = e.target.closest('[data-cb-fly-desk]');
    if (flyDeskBtn) {
      const did = Number(flyDeskBtn.dataset.cbFlyDesk);
      if (Number.isInteger(did) && did >= 1) {
        setOpen(false);
        onAutoFlyToDesk?.(did);
      }
      return;
    }
    const directReadBtn = e.target.closest('[data-cb-direct-read]');
    if (directReadBtn) {
      const did = Number(directReadBtn.dataset.cbDirectRead);
      if (Number.isInteger(did) && did >= 1) {
        setOpen(false);
        onOpenFileInReader?.(did, null);
      }
      return;
    }
    const infoTip = e.target.closest('.cb-info-tip');
    if (infoTip) {
      e.preventDefault();
      infoTip.classList.toggle('open');
      return;
    }
    elBody.querySelectorAll('.cb-info-tip.open').forEach((el) => el.classList.remove('open'));
    if (e.target.closest('#cb-dir-fly-north')) {
      setOpen(false);
      onAutoFlyToNorthGate?.();
    }
  });

  elBody.addEventListener('change', (e) => {
    if (e.target.id === 'cb-dir-chk-unread') {
      dirOnlyUnread = Boolean(e.target.checked);
      refreshDesksResultsOnly();
    } else if (e.target.id === 'cb-dir-chk-key') {
      dirOnlyKeyClues = Boolean(e.target.checked);
      refreshDesksResultsOnly();
    } else if (e.target.id === 'cb-dir-chk-unsolved') {
      dirOnlyUnsolvedRelated = Boolean(e.target.checked);
      refreshDesksResultsOnly();
    } else if (e.target.id === 'cb-dir-chk-direct') {
      onTogglePuzzleDirectRead?.(Boolean(e.target.checked));
      refreshDesksResultsOnly();
    }
  });

  elBody.addEventListener('input', (e) => {
    if (e.target.id === 'cb-dir-search-input') {
      dirSearchQuery = e.target.value || '';
      refreshDesksResultsOnly();
    } else if (e.target.id === 'cb-dir-spd-slider') {
      const val = Number(e.target.value) || 3;
      const lbl = elBody.querySelector('#cb-dir-spd-val');
      if (lbl) lbl.textContent = `${val.toFixed(1)}×`;
      onChangePuzzleSpeed?.(val);
    }
  });

  window.addEventListener('resize', () => {
    if (isOpen && activeTab === 'board') {
      requestAnimationFrame(drawTopicConnectionLines);
    }
  });

  function syncTabsHeader() {
    const puz = getPuzzleState?.() || { enabled: false };
    const desksTabBtn = host.querySelector('#cb-tab-desks');
    if (desksTabBtn) {
      desksTabBtn.style.display = puz.enabled ? 'inline-block' : 'none';
    }
    if (!puz.enabled && activeTab === 'desks') {
      activeTab = 'board';
    }
    host.querySelectorAll('[data-cb-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cbTab === activeTab);
    });
  }

  function showFactUnlockToast(factObj) {
    if (!factObj?.title) return;
    while (elToastStack.children.length >= 3) {
      elToastStack.firstElementChild.remove();
    }
    const line = document.createElement('div');
    line.className = 'fact-toast-line';
    line.textContent = `事實解鎖：${factObj.title}`;
    elToastStack.appendChild(line);

    setTimeout(() => {
      line.classList.add('fading');
      setTimeout(() => line.remove(), 480);
    }, 3000);
  }

  function showEpilogueModal() {
    epilogueVisible = true;
    elEpilogueModal.classList.add('visible');
    onOpenStateChange?.(true);
  }

  function drawTopicConnectionLines() {
    const svg = elBody.querySelector('#cb-topic-lines-svg');
    const wrap = elBody.querySelector('.cb-files-canvas-wrap');
    const inv = getInvestigation?.();
    if (!svg || !wrap || !inv) return;

    const wrapRect = wrap.getBoundingClientRect();
    if (wrapRect.width <= 0 || wrapRect.height <= 0) return;
    svg.setAttribute('viewBox', `0 0 ${wrapRect.width} ${wrapRect.height}`);

    const cardEls = Array.from(wrap.querySelectorAll('[data-cb-file-id]'));
    const centerByFileId = new Map();
    for (const el of cardEls) {
      const r = el.getBoundingClientRect();
      centerByFileId.set(el.dataset.cbFileId, {
        x: r.left - wrapRect.left + r.width * 0.5,
        y: r.top - wrapRect.top + r.height * 0.5,
      });
    }

    // 依 clue.topics 分組，每個 topic 最多連 8 張卡片，避免過密
    const byTopic = new Map();
    for (const el of cardEls) {
      const fid = el.dataset.cbFileId;
      const file = inv.getFileById(fid);
      if (!file) continue;
      for (const tp of file.clue.topics || []) {
        if (!byTopic.has(tp)) byTopic.set(tp, []);
        const list = byTopic.get(tp);
        if (list.length < 8) {
          list.push(fid);
        }
      }
    }

    const drawnEdges = new Set();
    const paths = [];
    for (const [, fids] of byTopic.entries()) {
      if (fids.length < 2) continue;
      for (let i = 0; i < fids.length - 1; i++) {
        const a = fids[i];
        const b = fids[i + 1];
        const edgeKey = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (drawnEdges.has(edgeKey)) continue;
        drawnEdges.add(edgeKey);
        const pa = centerByFileId.get(a);
        const pb = centerByFileId.get(b);
        if (!pa || !pb) continue;
        const midY = (pa.y + pb.y) * 0.5 + 10;
        paths.push(
          `<path d="M ${pa.x.toFixed(1)} ${pa.y.toFixed(1)} Q ${((pa.x + pb.x) * 0.5).toFixed(1)} ${midY.toFixed(1)} ${pb.x.toFixed(1)} ${pb.y.toFixed(1)}" fill="none" stroke="rgba(24,24,27,0.17)" stroke-width="1.2" />`
        );
      }
    }
    svg.innerHTML = paths.join('');
  }

  function renderBoardTab(inv, snap) {
    const corpus = inv.corpus;
    const unlockedSet = new Set(snap.unlockedFactIds);

    // 上方：依階段 1–5 由左到右排列已解鎖事實大卡片
    const stageColsHtml = [1, 2, 3, 4, 5]
      .map((stNum) => {
        const stTitle = corpus.stages[String(stNum)] || `階段 ${stNum}`;
        const factsInStage = corpus.factsOrdered.filter(
          (f) => Number(f.stage) === stNum && unlockedSet.has(f.id)
        );
        const cardsHtml =
          factsInStage.length === 0
            ? `<div style="font-size:11.5px;color:#a1a1aa;padding:6px 2px;">尚無已解鎖事實</div>`
            : factsInStage
                .map(
                  (f) => `
                  <div class="cb-fact-big-card">
                    <div class="cb-fact-big-title">${escapeHtml(f.title)}</div>
                    <div class="cb-fact-big-txt">${escapeHtml(f.displayText)}</div>
                  </div>
                `
                )
                .join('');
        return `
          <div class="cb-stage-col">
            <div class="cb-stage-head">階段 ${stNum} · ${escapeHtml(stTitle)}</div>
            ${cardsHtml}
          </div>
        `;
      })
      .join('');

    // 下方：已讀檔案小卡片
    const readFiles = snap.readFileIds
      .map((fid) => inv.getFileById(fid))
      .filter(Boolean)
      .sort((a, b) => a.deskId - b.deskId || a.id.localeCompare(b.id));

    const fileCardsHtml =
      readFiles.length === 0
        ? `<div style="color:#71717a;font-size:12.5px;padding:24px;text-align:center;">尚未閱讀任何桌機檔案。點選桌機螢幕開始調查後，讀過的檔案會自動排列於此並依主題連線。</div>`
        : `<div class="cb-files-grid">
            ${readFiles
              .map((f) => {
                const icon = FILE_TYPE_ICON[f.type] || '📄';
                const topicsStr = (f.clue.topics || []).slice(0, 3).join(' · ');
                const isSelected = previewFileId === f.id;
                return `
                  <button type="button" class="cb-file-small-card" data-cb-file-id="${escapeHtml(f.id)}" style="${isSelected ? 'border-color:#18181b;box-shadow:0 0 0 1.5px #18181b;' : ''}">
                    <div style="font-size:10.5px;color:#71717a;display:flex;justify-content:space-between;width:100%;">
                      <span>桌 #${f.deskId} · ${escapeHtml(f.ownerName)}</span>
                      <span>${icon}</span>
                    </div>
                    <div style="font-size:12.5px;font-weight:700;color:#18181b;">${escapeHtml(f.title)}</div>
                    <div style="font-size:10.5px;color:#71717a;">${escapeHtml(f.date)}</div>
                    ${topicsStr ? `<div style="font-size:10px;color:#52525b;margin-top:2px;">#${escapeHtml(topicsStr)}</div>` : ''}
                  </button>
                `;
              })
              .join('')}
          </div>`;

    const prevFile = previewFileId ? inv.getFileById(previewFileId) : null;
    const previewHtml = prevFile
      ? `
        <div class="cb-preview-drawer">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>桌 #${prevFile.deskId}《${escapeHtml(prevFile.title)}》· ${escapeHtml(prevFile.date)}</strong>
            <button type="button" class="cb-btn" data-cb-open-desk="${prevFile.deskId}" data-cb-open-file="${escapeHtml(prevFile.id)}">於桌機閱讀器開啟</button>
          </div>
          <div style="font-size:13px;line-height:1.75;color:#27272a;white-space:pre-wrap;">${escapeHtml(prevFile.body)}</div>
        </div>
      `
      : '';

    return `
      <div class="cb-facts-strip">${stageColsHtml}</div>
      <div class="cb-files-canvas-wrap">
        <svg id="cb-topic-lines-svg"></svg>
        ${fileCardsHtml}
      </div>
      ${previewHtml}
    `;
  }

  function renderFactsTab(inv, snap) {
    // 階段 1–5 清單，已解鎖顯示標題與全文；未解鎖顯示「？」「還有未解之處」與已讀相關份數，不顯示需要幾份
    const corpus = inv.corpus;
    const unlockedSet = new Set(snap.unlockedFactIds);
    const clueHints = computeFactClueHints(corpus, inv);

    const stagesHtml = [1, 2, 3, 4, 5]
      .map((stNum) => {
        const stTitle = corpus.stages[String(stNum)] || `階段 ${stNum}`;
        const allInStage = corpus.factsOrdered.filter((f) => Number(f.stage) === stNum);
        const unlockedInStage = allInStage.filter((f) => unlockedSet.has(f.id));

        const unlockedRows = unlockedInStage
          .map(
            (f) => `
              <div class="cb-fact-row">
                <div style="font-size:13.5px;font-weight:700;color:#18181b;margin-bottom:4px;">${escapeHtml(f.title)}</div>
                <div style="font-size:12.5px;line-height:1.65;color:#3f3f46;white-space:pre-line;">${escapeHtml(f.displayText)}</div>
              </div>
            `
          )
          .join('');

        // 每個未解鎖事實一張卡片：「？」「還有未解之處」＋已讀相關檔案份數（不顯示總需求份數與事實內容）
        const mysteryRows = allInStage
          .filter((f) => !unlockedSet.has(f.id))
          .map((f) => {
            const h = clueHints.get(f.id);
            const lockedLine = h?.hasLockedClues
              ? `<div class="cb-fact-locked" style="font-size:11.5px;color:#92400e;">部分線索被鎖住</div>`
              : '';
            return `
            <div class="cb-fact-row mystery">
              <span style="font-size:16px;font-weight:700;width:24px;text-align:center;">？</span>
              <div style="display:flex;flex-direction:column;gap:2px;">
                <span style="font-size:12.5px;">還有未解之處</span>
                <div class="cb-fact-progress" style="font-size:11.5px;color:#52525b;">${escapeHtml(formatFactProgressHint(h))}</div>
                ${lockedLine}
              </div>
            </div>
          `;
          })
          .join('');

        return `
          <div class="cb-stage-block">
            <div style="font-size:13px;font-weight:700;color:#18181b;">階段 ${stNum} · ${escapeHtml(stTitle)}</div>
            ${unlockedRows}
            ${mysteryRows}
          </div>
        `;
      })
      .join('');

    return `<div class="cb-facts-list-wrap">${stagesHtml}</div>`;
  }

  function renderAuthCodeTab(snap) {
    const slotsHtml = [1, 2, 3, 4, 5, 6]
      .map((seg) => {
        const val = snap.codeNotes[seg];
        const filled = val !== null && val !== undefined;
        return `
          <div class="cb-code-slot ${filled ? 'filled' : ''}">
            <span style="font-size:11px;color:#71717a;">第 ${seg} 段</span>
            <span class="cb-code-digit">${filled ? escapeHtml(val) : '－'}</span>
          </div>
        `;
      })
      .join('');

    const replayBtnHtml = snap.finalDoorOpened
      ? `
        <div style="padding-top:10px;border-top:1px solid rgba(24,24,27,0.09);display:flex;justify-content:center;">
          <button type="button" class="cb-btn active" id="cb-btn-replay-epilogue">重看結局結語</button>
        </div>
      `
      : '';

    return `
      <div class="cb-code-wrap">
        <div>
          <div style="font-size:15px;font-weight:700;color:#18181b;">授權碼筆記</div>
          <div style="font-size:12px;color:#71717a;margin-top:4px;">閱讀檔案時發現的分管授權碼段會自動記錄於此</div>
        </div>
        <div class="cb-six-slots">${slotsHtml}</div>
        ${replayBtnHtml}
      </div>
    `;
  }

  function renderDesksResultsInner(inv, puzState) {
    const entries = buildPuzzleDeskDirectoryEntries(inv.corpus, inv, {
      onlyUnread: dirOnlyUnread,
      onlyKeyClues: dirOnlyKeyClues,
      onlyUnsolvedRelated: dirOnlyUnsolvedRelated,
      searchQuery: dirSearchQuery,
      totalDesks: 192,
    });

    if (entries.length === 0) {
      return `<div class="cb-dir-count">共符合 0 / 192 台桌機</div><div style="padding:32px;text-align:center;color:#71717a;background:#ffffff;border-radius:12px;border:1px solid rgba(24,24,27,0.10);">沒有符合目前篩選條件的桌機。</div>`;
    }

    const allowDirectRead = Boolean(puzState?.enabled && puzState?.directReadEnabled);
    const byLobe = new Map();
    for (const item of entries) {
      if (!byLobe.has(item.lobe)) byLobe.set(item.lobe, new Map());
      const flMap = byLobe.get(item.lobe);
      if (!flMap.has(item.floor)) flMap.set(item.floor, []);
      flMap.get(item.floor).push(item);
    }

    const lobesHtml = [];
    for (let lobe = 1; lobe <= 6; lobe++) {
      const flMap = byLobe.get(lobe);
      if (!flMap || flMap.size === 0) continue;
      const floorsHtml = [];
      for (let fl = 1; fl <= 4; fl++) {
        const list = flMap.get(fl);
        if (!list || list.length === 0) continue;
        const rowsHtml = list
          .map((d) => {
            const countTxt =
              d.status === 'no_story'
                ? '0 份'
                : d.status === 'completed'
                  ? `未讀 0/${d.totalFiles}`
                  : `未讀 ${d.unreadCount}/${d.totalFiles}`;
            // 狀態標籤只保留「上鎖」「含 key 線索」「已讀完」，最多 2 個（未讀份數已由右側「未讀 N/M」表示，不重複）
            const tagsHtml = [
              d.isLocked ? '<span class="cb-dir-badge locked">上鎖</span>' : '',
              d.hasKeyClue ? '<span class="cb-dir-badge">含 key 線索</span>' : '',
              d.status === 'completed' ? '<span class="cb-dir-badge completed">已讀完</span>' : '',
            ]
              .filter(Boolean)
              .slice(0, 2)
              .join('');
            const ownerTxt = d.ownerName
              ? `${escapeHtml(d.ownerName)}${d.ownerRole ? ` · <span style="color:#71717a;">${escapeHtml(d.ownerRole)}</span>` : ''}`
              : '<span style="color:#a1a1aa;">無紀錄</span>';
            const lockHintHtml =
              d.isLocked && d.lockHint
                ? `<div style="font-size:11px;color:#92400e;">提示：${escapeHtml(d.lockHint)}</div>`
                : '';
            // 關聯主題：沒有已讀主題時整行不顯示；有時最多 3 個主題標籤
            const topicsHtml =
              d.readTopics.length > 0
                ? `<div class="cb-dir-row-topics">${d.readTopics
                    .slice(0, 3)
                    .map((tp) => `<span class="cb-dir-topic">${escapeHtml(tp)}</span>`)
                    .join('')}</div>`
                : '';
            const readBtnHtml = allowDirectRead
              ? `<button type="button" class="cb-btn" data-cb-direct-read="${d.deskId}">閱讀</button>`
              : '';

            return `
              <div class="cb-dir-row" data-desk-row="${d.deskId}">
                <div class="cb-dir-row-head">
                  <span class="cb-dir-row-title">桌 #${d.deskId} <small>(${d.floor}F-${d.room})</small></span>
                  <div class="cb-dir-row-tags">
                    ${tagsHtml}
                    <span class="cb-dir-row-count">${countTxt}</span>
                  </div>
                </div>
                <div class="cb-dir-row-owner">${ownerTxt}</div>
                ${lockHintHtml}
                ${topicsHtml}
                <div class="cb-dir-row-actions">
                  <button type="button" class="cb-btn active" data-cb-fly-desk="${d.deskId}">前往</button>
                  ${readBtnHtml}
                </div>
              </div>
            `;
          })
          .join('');
        floorsHtml.push(`
          <div class="cb-dir-floor-title">屋 ${lobe} · ${fl}F（顯示 ${list.length} 台）</div>
          <div class="cb-dir-grid">${rowsHtml}</div>
        `);
      }
      lobesHtml.push(`
        <div class="cb-dir-lobe-card">
          <div class="cb-dir-lobe-title">第 ${lobe} 號花瓣屋（屋 ${lobe}）</div>
          ${floorsHtml.join('')}
        </div>
      `);
    }

    return `<div class="cb-dir-count">共符合 ${entries.length} / 192 台桌機</div>${lobesHtml.join('')}`;
  }

  function refreshDesksResultsOnly() {
    if (!isOpen || activeTab !== 'desks') return;
    const inv = getInvestigation?.();
    const resWrap = elBody.querySelector('#cb-desks-results');
    if (!inv || !resWrap) return;
    resWrap.innerHTML = renderDesksResultsInner(inv, getPuzzleState?.() || { enabled: true, directReadEnabled: true });
  }

  function renderDesksDirectoryTab(inv, snap) {
    const puz = getPuzzleState?.() || {
      enabled: true,
      speedMultiplier: 3,
      directReadEnabled: true,
    };
    const spd = Number(puz.speedMultiplier ?? 3);
    const northBtnHtml = snap.isNorthDoorRevealed
      ? `<button type="button" class="cb-btn active" id="cb-dir-fly-north">前往北門</button>`
      : '';

    return `
      <div class="cb-dir-toolbar">
        <div class="cb-dir-filters">
          <input type="search" id="cb-dir-search-input" class="cb-dir-search" placeholder="搜尋桌號或擁有者姓名..." value="${escapeHtml(dirSearchQuery)}" />
          <label class="cb-dir-item">
            <input type="checkbox" id="cb-dir-chk-unread" ${dirOnlyUnread ? 'checked' : ''} />
            <span>只看未讀</span>
          </label>
          <span class="cb-dir-item">
            <label class="cb-dir-item">
              <input type="checkbox" id="cb-dir-chk-key" ${dirOnlyKeyClues ? 'checked' : ''} />
              <span>只看有 key 線索</span>
            </label>
            <span class="cb-info-tip" id="cb-dir-key-tip" tabindex="0" role="button" aria-label="說明">ⓘ<span class="cb-info-tip-bubble" role="tooltip">有些事實需要累積多份線索才會解開，不是只有 key 線索</span></span>
          </span>
          <label class="cb-dir-item">
            <input type="checkbox" id="cb-dir-chk-unsolved" ${dirOnlyUnsolvedRelated ? 'checked' : ''} />
            <span>與未解事實相關</span>
          </label>
        </div>
        <div class="cb-dir-tools">
          <label class="cb-dir-item">
            <span>飛行速度</span>
            <input type="range" id="cb-dir-spd-slider" min="1" max="6" step="0.5" value="${spd.toFixed(1)}" />
            <strong id="cb-dir-spd-val" style="min-width:34px;font-family:ui-monospace,monospace;">${spd.toFixed(1)}×</strong>
          </label>
          <label class="cb-dir-item">
            <input type="checkbox" id="cb-dir-chk-direct" ${puz.directReadEnabled ? 'checked' : ''} />
            <span>直接閱讀</span>
          </label>
          ${northBtnHtml}
        </div>
      </div>
      <div id="cb-desks-results">
        ${renderDesksResultsInner(inv, puz)}
      </div>
    `;
  }

  function renderContent() {
    if (!isOpen) return;
    syncTabsHeader();
    const inv = getInvestigation?.();
    if (!inv) {
      elBody.innerHTML = `<div style="padding:24px;color:#71717a;">正在載入調查資料...</div>`;
      return;
    }
    const snap = inv.getSnapshot();
    if (activeTab === 'desks') {
      elBody.innerHTML = renderDesksDirectoryTab(inv, snap);
    } else if (activeTab === 'facts') {
      elBody.innerHTML = renderFactsTab(inv, snap);
    } else if (activeTab === 'authcode') {
      elBody.innerHTML = renderAuthCodeTab(snap);
    } else {
      elBody.innerHTML = renderBoardTab(inv, snap);
      requestAnimationFrame(drawTopicConnectionLines);
    }
  }

  function isAnyModalOpen() {
    return Boolean(isOpen || confirmResetVisible || epilogueVisible);
  }

  function setOpen(nextOpen, tab = null) {
    isOpen = Boolean(nextOpen);
    if (tab) activeTab = tab;
    elBackdrop.classList.toggle('open', isOpen);
    syncTabsHeader();
    if (isOpen) {
      renderContent();
    } else if (confirmResetVisible) {
      confirmResetVisible = false;
      elResetModal.classList.remove('visible');
    }
    onOpenStateChange?.(isAnyModalOpen());
  }

  function handleEscape() {
    if (epilogueVisible) {
      epilogueVisible = false;
      elEpilogueModal.classList.remove('visible');
      onOpenStateChange?.(isAnyModalOpen());
      return true;
    }
    if (confirmResetVisible) {
      confirmResetVisible = false;
      elResetModal.classList.remove('visible');
      return true;
    }
    if (isOpen) {
      setOpen(false);
      return true;
    }
    return false;
  }

  return {
    setOpen,
    toggle: () => setOpen(!isOpen),
    isOpen: () => isAnyModalOpen(),
    isBoardOpen: () => isOpen,
    isEpilogueVisible: () => epilogueVisible,
    handleEscape,
    renderContent,
    showFactUnlockToast,
    showEpilogueModal,
  };
}
