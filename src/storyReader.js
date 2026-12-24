// ==================== src/storyReader.js：v2 桌機螢幕閱讀介面（支援上鎖桌機密碼、跨桌連結跳轉、毀損與安靜桌機） ====================
// 規範對齊：
// 1. 列出該桌檔案清單（類型圖示、標題、日期），點開顯示本文並標記已讀（觸發解鎖規則與授權碼筆記）。
// 2. 有 links 的檔案在本文下方顯示「相關檔案」連結，點擊直接跳到另一桌的對應檔案（若該桌上鎖先顯示輸入密碼）。
// 3. 上鎖桌機（desk.lock，目前為 71、103、132）：打開前須輸入 lock.code，顯示 lock.hint，輸錯抖動不扣任何東西、無限重試，解鎖狀態寫入 investigation 存檔。
// 4. 非 48 台故事桌機開啟時顯示「這台電腦很安靜。」，不報錯。
// 5. 桌機損毀（DESTROYED）時顯示「資料已毀損」（已讀檔案仍保留於線索板）。

const FILE_TYPE_META = {
  note: { icon: '📝', label: '便條' },
  mail: { icon: '✉', label: '信件' },
  diary: { icon: '📓', label: '日記' },
  log: { icon: '📊', label: '紀錄' },
  photo: { icon: '🖼', label: '影像' },
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createStoryReaderUI({
  getAuthority,
  getInvestigation,
  deskRecords,
  onOpenClueBoard,
  onFocusDeskInWorld,
  onOpenStateChange,
}) {
  let isModalOpen = false;
  let currentDeskId = null;
  let currentFolder = 'human'; // 'human' | 'syslog'
  let currentSelectedFileId = null;
  let pendingFileIdAfterUnlock = null;
  let lockErrorText = '';
  let lastRenderedStateKey = '';
  let lastTickRefreshMs = 0;

  const host = document.createElement('div');
  host.id = 'story-reader-root';
  host.innerHTML = `
    <style>
      #story-reader-root {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Noto Sans TC", sans-serif;
        color: #18181b;
      }

      @keyframes readerLockShake {
        0%, 100% { transform: translateX(0); }
        20% { transform: translateX(-7px); }
        40% { transform: translateX(7px); }
        60% { transform: translateX(-5px); }
        80% { transform: translateX(4px); }
      }
      .shake-anim {
        animation: readerLockShake 0.34s ease;
      }

      /* 中性淺色老式螢幕視窗遮罩與機殼（無全畫面 backdrop-filter，維持 60 FPS） */
      #imac-modal-backdrop {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 84;
        background: rgba(24, 24, 27, 0.26);
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      #imac-modal-backdrop.open {
        display: flex;
      }

      .imac-g3-chassis {
        width: min(840px, 96vw);
        height: min(590px, 89vh);
        border-radius: 26px 26px 20px 20px;
        padding: 15px 17px 16px;
        background-color: rgba(243, 244, 246, 0.97);
        background-image: repeating-linear-gradient(
          0deg,
          rgba(24, 24, 27, 0.022) 0px,
          rgba(24, 24, 27, 0.022) 1px,
          rgba(255, 255, 255, 0.45) 1px,
          rgba(255, 255, 255, 0.45) 3px
        );
        border: 1.5px solid rgba(255, 255, 255, 0.9);
        box-shadow:
          0 24px 60px rgba(15, 23, 42, 0.22),
          inset 0 2px 4px rgba(255, 255, 255, 0.9),
          inset 0 -3px 8px rgba(24, 24, 27, 0.08);
        display: flex;
        flex-direction: column;
        gap: 9px;
      }

      .imac-top-vent {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 8px;
        gap: 10px;
      }
      .imac-handle-pill {
        width: 84px;
        height: 6px;
        border-radius: 999px;
        background: rgba(24, 24, 27, 0.11);
        box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.15);
      }
      .imac-top-meta {
        font-size: 11px;
        color: #52525b;
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .imac-crt-bezel {
        flex: 1;
        min-height: 0;
        border-radius: 16px;
        padding: 8px;
        background: linear-gradient(180deg, #d8dadf 0%, #e5e6ea 100%);
        box-shadow: inset 0 2px 6px rgba(24, 24, 27, 0.16);
        display: flex;
        flex-direction: column;
      }

      .imac-crt-glass {
        flex: 1;
        min-height: 0;
        border-radius: 11px;
        background: #fbfbfc;
        border: 1px solid rgba(24, 24, 27, 0.15);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        position: relative;
      }

      .retro-titlebar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 7px 12px;
        background-color: #ececef;
        border-bottom: 1px solid rgba(24, 24, 27, 0.14);
      }
      .retro-title-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .retro-led {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        border: 1px solid rgba(0, 0, 0, 0.22);
        flex: 0 0 auto;
      }
      .retro-win-title {
        font-size: 12.5px;
        font-weight: 700;
        color: #18181b;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .retro-status-pill {
        font-size: 10.5px;
        font-weight: 600;
        padding: 1px 8px;
        border-radius: 999px;
        white-space: nowrap;
      }
      .retro-btn {
        appearance: none;
        border: 1px solid rgba(24, 24, 27, 0.22);
        background: #f8f8fa;
        color: #18181b;
        border-radius: 6px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .retro-btn:hover {
        background: #e4e4e7;
      }
      .retro-btn.dark {
        background: #27272a;
        color: #fafafa;
        border-color: #27272a;
      }
      .retro-btn.dark:hover {
        background: #18181b;
      }

      .retro-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 7px 12px;
        background: #f4f4f6;
        border-bottom: 1px solid rgba(24, 24, 27, 0.10);
        flex-wrap: wrap;
      }
      .retro-owner-info {
        font-size: 11.5px;
        color: #3f3f46;
      }
      .retro-folder-tabs {
        display: inline-flex;
        gap: 5px;
        align-items: center;
      }
      .retro-tab-btn {
        appearance: none;
        border: 1px solid rgba(24, 24, 27, 0.18);
        background: #ffffff;
        color: #3f3f46;
        font-size: 11.5px;
        font-weight: 600;
        padding: 4px 10px;
        border-radius: 6px;
        cursor: pointer;
      }
      .retro-tab-btn.active {
        background: #27272a;
        color: #fafafa;
        border-color: #27272a;
      }

      .retro-main-split {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: 262px 1fr;
        background: #fbfbfc;
      }
      @media (max-width: 680px) {
        .retro-main-split {
          grid-template-columns: 1fr;
          grid-template-rows: 170px 1fr;
        }
      }

      .retro-left-list {
        border-right: 1px solid rgba(24, 24, 27, 0.10);
        background: #f5f5f7;
        overflow-y: auto;
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 5px;
        -webkit-overflow-scrolling: touch;
      }
      .retro-file-row {
        appearance: none;
        width: 100%;
        text-align: left;
        border: 1px solid transparent;
        background: rgba(255, 255, 255, 0.78);
        border-radius: 7px;
        padding: 8px 9px;
        cursor: pointer;
        display: flex;
        align-items: flex-start;
        gap: 7px;
      }
      .retro-file-row:hover {
        background: #ffffff;
        border-color: rgba(24, 24, 27, 0.15);
      }
      .retro-file-row.selected {
        background: #ffffff;
        border-color: #27272a;
        box-shadow: 0 2px 6px rgba(24, 24, 27, 0.07);
      }
      .retro-file-icon {
        font-size: 14px;
        line-height: 1.25;
        flex: 0 0 auto;
      }
      .retro-file-meta {
        flex: 1;
        min-width: 0;
      }
      .retro-file-title {
        font-size: 12px;
        font-weight: 600;
        color: #18181b;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        display: flex;
        align-items: center;
        gap: 5px;
      }
      .retro-file-date {
        font-size: 10.5px;
        color: #71717a;
        margin-top: 2px;
      }
      .retro-unread-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #18181b;
        display: inline-block;
        flex: 0 0 auto;
      }

      .retro-right-pane {
        overflow-y: auto;
        padding: 18px 22px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        -webkit-overflow-scrolling: touch;
      }

      .retro-doc-head {
        border-bottom: 1px solid rgba(24, 24, 27, 0.10);
        padding-bottom: 10px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .retro-doc-title {
        font-size: 15.5px;
        font-weight: 700;
        color: #18181b;
      }
      .retro-doc-sub {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11px;
        color: #71717a;
        flex-wrap: wrap;
      }
      .retro-doc-body {
        font-size: 13.5px;
        line-height: 1.8;
        color: #27272a;
        white-space: pre-wrap;
      }

      .retro-photo-frame {
        border: 1px solid rgba(24, 24, 27, 0.15);
        border-radius: 8px;
        background: linear-gradient(180deg, #f4f4f6 0%, #eaecef 100%);
        padding: 12px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
      }

      .retro-links-box {
        margin-top: auto;
        padding-top: 12px;
        border-top: 1px dashed rgba(24, 24, 27, 0.16);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .retro-link-row {
        display: flex;
        gap: 6px;
        align-items: stretch;
      }
      .retro-link-btn {
        flex: 1;
        appearance: none;
        border: 1px solid rgba(24, 24, 27, 0.18);
        background: #f4f4f6;
        color: #18181b;
        border-radius: 7px;
        padding: 8px 11px;
        font-size: 12px;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .retro-link-btn:hover {
        background: #e9eaee;
        border-color: #27272a;
      }

      .retro-center-box {
        margin: auto;
        max-width: 420px;
        width: 100%;
        text-align: center;
        padding: 26px 24px;
        border-radius: 12px;
        background: #f5f5f7;
        border: 1px solid rgba(24, 24, 27, 0.14);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
      }

      .lock-input-row {
        display: flex;
        gap: 6px;
        width: 100%;
        max-width: 260px;
        justify-content: center;
        margin-top: 4px;
      }
      .lock-code-input {
        width: 150px;
        padding: 7px 10px;
        font-size: 15px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        letter-spacing: 0.18em;
        text-align: center;
        border: 1px solid rgba(24, 24, 27, 0.26);
        border-radius: 7px;
        background: #ffffff;
        color: #18181b;
      }

      .retro-syslog-list {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .retro-syslog-item {
        padding: 6px 10px;
        border-radius: 6px;
        background: #f5f5f7;
        border: 1px solid rgba(24, 24, 27, 0.08);
        font-size: 11.5px;
        color: #27272a;
        display: flex;
        gap: 8px;
        align-items: baseline;
      }

      .imac-chin-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 8px;
        font-size: 10.5px;
        color: #52525b;
      }
    </style>

    <div id="imac-modal-backdrop">
      <div class="imac-g3-chassis" role="dialog" aria-modal="true">
        <div class="imac-top-vent">
          <span class="imac-top-meta" id="imac-top-loc">桌機終端</span>
          <div class="imac-handle-pill"></div>
          <span class="imac-top-meta">模擬持續運作 · 按 J 開啟線索板</span>
        </div>

        <div class="imac-crt-bezel">
          <div class="imac-crt-glass">
            <div class="retro-titlebar">
              <div class="retro-title-left">
                <span class="retro-led" id="imac-led"></span>
                <span class="retro-win-title" id="imac-win-title">桌機 #1</span>
                <span class="retro-status-pill" id="imac-status-pill">正常</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;">
                <button type="button" class="retro-btn" id="imac-btn-board" title="開啟調查線索板 (J)">線索板<span class="key-hint"> (J)</span></button>
                <button type="button" class="retro-btn" id="imac-btn-close" title="關閉視窗 (Esc)">✕ 關閉<span class="key-hint"> (Esc)</span></button>
              </div>
            </div>

            <div class="retro-toolbar">
              <div class="retro-owner-info" id="imac-owner-line">—</div>
              <div class="retro-folder-tabs">
                <button type="button" class="retro-tab-btn active" id="imac-tab-human">桌機檔案</button>
                <button type="button" class="retro-tab-btn" id="imac-tab-syslog">系統日誌</button>
              </div>
            </div>

            <div id="imac-screen-content" style="flex:1;min-height:0;display:flex;flex-direction:column;"></div>
          </div>
        </div>

        <div class="imac-chin-bar">
          <span id="imac-chin-left">本機終端唯讀模式</span>
          <span id="imac-chin-right">按 Esc 返回場景</span>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(host);

  const stopEvts = ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel'];
  const elBackdrop = host.querySelector('#imac-modal-backdrop');
  for (const ev of stopEvts) {
    elBackdrop.addEventListener(ev, (e) => e.stopPropagation());
  }
  elBackdrop.addEventListener('click', (e) => {
    if (e.target === elBackdrop) closeDesk();
  });

  host.querySelector('#imac-btn-close').addEventListener('click', () => closeDesk());
  host.querySelector('#imac-btn-board').addEventListener('click', () => {
    closeDesk();
    onOpenClueBoard?.();
  });
  host.querySelector('#imac-tab-human').addEventListener('click', () => {
    currentFolder = 'human';
    renderCurrentDeskContent(true);
  });
  host.querySelector('#imac-tab-syslog').addEventListener('click', () => {
    currentFolder = 'syslog';
    renderCurrentDeskContent(true);
  });

  const elScreenContent = host.querySelector('#imac-screen-content');

  function submitDeskUnlockInput() {
    const inv = getInvestigation?.();
    if (!inv || !currentDeskId) return;
    const inp = elScreenContent.querySelector('#imac-lock-input');
    const val = inp ? inp.value : '';
    const res = inv.tryUnlockDesk(currentDeskId, val);
    if (res.ok) {
      lockErrorText = '';
      if (pendingFileIdAfterUnlock) {
        currentSelectedFileId = pendingFileIdAfterUnlock;
        pendingFileIdAfterUnlock = null;
      }
      renderCurrentDeskContent(true);
    } else {
      lockErrorText = '密碼不正確，請再試一次（可無限重試，不扣除任何進度）';
      renderCurrentDeskContent(true);
      const box = elScreenContent.querySelector('#imac-lock-box');
      if (box) {
        box.classList.remove('shake-anim');
        void box.offsetWidth;
        box.classList.add('shake-anim');
      }
      const nextInp = elScreenContent.querySelector('#imac-lock-input');
      nextInp?.focus();
      nextInp?.select();
    }
  }

  elScreenContent.addEventListener('click', (e) => {
    const fileBtn = e.target.closest('[data-story-file-id]');
    if (fileBtn) {
      selectAndReadFile(fileBtn.dataset.storyFileId);
      return;
    }
    const linkJumpBtn = e.target.closest('[data-jump-desk-id]');
    if (linkJumpBtn) {
      const targetDeskId = Number(linkJumpBtn.dataset.jumpDeskId);
      const targetFileId = linkJumpBtn.dataset.jumpFileId || null;
      if (Number.isInteger(targetDeskId) && targetDeskId >= 1) {
        openDesk(targetDeskId, { preferredFileId: targetFileId, folder: 'human' });
      }
      return;
    }
    const locWorldBtn = e.target.closest('[data-locate-desk-id]');
    if (locWorldBtn) {
      const targetDeskId = Number(locWorldBtn.dataset.locateDeskId);
      if (Number.isInteger(targetDeskId) && targetDeskId >= 1) {
        closeDesk();
        onFocusDeskInWorld?.(targetDeskId);
      }
      return;
    }
    if (e.target.closest('#imac-lock-submit')) {
      submitDeskUnlockInput();
    }
  });

  elScreenContent.addEventListener('keydown', (e) => {
    if (e.target?.id === 'imac-lock-input' && e.key === 'Enter') {
      e.preventDefault();
      submitDeskUnlockInput();
    }
  });

  function resolveDeskLocationMeta(deskId) {
    const rec = deskRecords?.get?.(Number(deskId));
    if (rec) {
      return { deskId: Number(deskId), lobe: rec.lobe, floor: rec.floor, room: rec.room };
    }
    const idx0 = Math.max(0, Number(deskId) - 1);
    const lobe = Math.floor(idx0 / 32) + 1;
    const within = idx0 % 32;
    const floor = Math.floor(within / 8) + 1;
    const room = (within % 8) + 1;
    return { deskId: Number(deskId), lobe, floor, room };
  }

  function selectAndReadFile(fileId) {
    const inv = getInvestigation?.();
    const auth = getAuthority?.();
    if (!inv || !auth || !currentDeskId) return;
    const deskDetail = auth.getDeskDetail(currentDeskId);
    if (!deskDetail || deskDetail.deskState === 'DESTROYED' || deskDetail.deskState === 'FAULTY') return;
    if (inv.isDeskLocked(currentDeskId)) return;

    const storyDesk = inv.getDeskStory(currentDeskId);
    const found = storyDesk?.files?.find((f) => f.id === fileId);
    if (!found) return;
    currentSelectedFileId = found.id;
    inv.markFileRead(found.id);
    renderCurrentDeskContent(true);
  }

  function renderHumanFolderHtml(deskDetail, inv) {
    // 1. 桌機損毀（DESTROYED）：顯示「資料已毀損」（已讀檔案仍保留於線索板）
    if (deskDetail.deskState === 'DESTROYED') {
      return `
        <div class="retro-right-pane" style="flex:1;display:flex;">
          <div class="retro-center-box">
            <div style="font-size:22px;line-height:1;">✕</div>
            <div style="font-size:16px;font-weight:700;color:#18181b;">資料已毀損</div>
            <div style="font-size:12.5px;color:#52525b;line-height:1.65;">
              此桌機硬碟目前處於損毀狀態，無法讀取本機畫面內容。<br/>（先前已閱讀過的檔案仍完整保留於調查線索板中。）
            </div>
          </div>
        </div>
      `;
    }

    // 2. 桌機故障（FAULTY）
    if (deskDetail.deskState === 'FAULTY') {
      return `
        <div class="retro-right-pane" style="flex:1;display:flex;">
          <div class="retro-center-box">
            <div style="font-size:22px;line-height:1;">⚠</div>
            <div style="font-size:15.5px;font-weight:700;color:#18181b;">磁區暫時故障，無法讀取</div>
            <div style="font-size:12px;color:#52525b;line-height:1.65;">
              待桌機修復恢復正常後即可重新開啟檔案；先前已讀紀錄仍保留於線索板。
            </div>
          </div>
        </div>
      `;
    }

    const storyDesk = inv?.getDeskStory(currentDeskId) || null;

    // 3. 無故事桌機（48 台以外的其餘桌號）：顯示「這台電腦很安靜。」，不報錯
    if (!storyDesk || !Array.isArray(storyDesk.files) || storyDesk.files.length === 0) {
      return `
        <div class="retro-right-pane" style="flex:1;display:flex;">
          <div class="retro-center-box">
            <div style="font-size:15.5px;font-weight:600;color:#27272a;">這台電腦很安靜。</div>
            <div style="font-size:12px;color:#71717a;">桌面上沒有留下個人檔案。</div>
          </div>
        </div>
      `;
    }

    // 4. 關卡 2：上鎖桌機（desk.lock）— 輸入密碼前不可瀏覽或計入已讀
    const lockInfo = inv.getDeskLockInfo(currentDeskId);
    if (lockInfo && lockInfo.isLocked) {
      return `
        <div class="retro-right-pane" style="flex:1;display:flex;">
          <div class="retro-center-box" id="imac-lock-box">
            <div style="font-size:22px;line-height:1;">🔒</div>
            <div style="font-size:15.5px;font-weight:700;color:#18181b;">桌機 #${currentDeskId} 已設定存取鎖</div>
            <div style="font-size:12.5px;color:#3f3f46;background:#ececef;padding:6px 12px;border-radius:7px;">
              提示：${escapeHtml(lockInfo.hint)}
            </div>
            <div class="lock-input-row">
              <input
                type="text"
                id="imac-lock-input"
                class="lock-code-input"
                inputmode="numeric"
                maxlength="8"
                placeholder="輸入密碼"
                autocomplete="off"
              />
              <button type="button" class="retro-btn dark" id="imac-lock-submit">解鎖</button>
            </div>
            ${
              lockErrorText
                ? `<div style="font-size:11.5px;color:#b91c1c;font-weight:600;">${escapeHtml(lockErrorText)}</div>`
                : `<div style="font-size:11px;color:#71717a;">輸入正確密碼後將永久解鎖並自動記錄於調查存檔</div>`
            }
          </div>
        </div>
      `;
    }

    // 5. 可正常閱讀的故事桌機：列出檔案清單（類型圖示、標題、日期），打開顯示本文即計為已讀
    const files = storyDesk.files;
    let activeFile = files.find((f) => f.id === currentSelectedFileId) || files[0] || null;
    if (activeFile) {
      currentSelectedFileId = activeFile.id;
      inv.markFileRead(activeFile.id);
    }

    const leftListHtml = files
      .map((f) => {
        const meta = FILE_TYPE_META[f.type] || { icon: '📄', label: f.type };
        const isSel = activeFile && activeFile.id === f.id;
        const isRead = inv.isFileRead(f.id);
        return `
          <button type="button" class="retro-file-row ${isSel ? 'selected' : ''}" data-story-file-id="${escapeHtml(f.id)}">
            <span class="retro-file-icon">${meta.icon}</span>
            <div class="retro-file-meta">
              <div class="retro-file-title">
                ${!isRead ? '<span class="retro-unread-dot" title="尚未閱讀"></span>' : ''}
                <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(f.title)}</span>
              </div>
              <div class="retro-file-date">${escapeHtml(f.date)} · ${meta.label}</div>
            </div>
          </button>
        `;
      })
      .join('');

    const tMeta = FILE_TYPE_META[activeFile.type] || { icon: '📄', label: activeFile.type };
    const photoPreviewHtml =
      activeFile.type === 'photo'
        ? `
          <div class="retro-photo-frame">
            <svg width="210" height="88" viewBox="0 0 210 88" aria-hidden="true">
              <rect x="3" y="3" width="204" height="82" rx="6" fill="#fbfbfc" stroke="#a1a1aa" stroke-width="1.2"/>
              <circle cx="158" cy="26" r="10" fill="none" stroke="#71717a" stroke-width="1.2"/>
              <path d="M12 72 L64 38 L102 62 L138 44 L198 72" fill="none" stroke="#52525b" stroke-width="1.4"/>
            </svg>
            <span style="font-size:10.5px;color:#52525b;font-family:ui-monospace,monospace;">影像檔案 · ${escapeHtml(activeFile.name)}</span>
          </div>
        `
        : '';

    const fragBadge = activeFile.clue?.codeFragment
      ? `<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:#e4e4e7;color:#18181b;">已記下授權碼第 ${activeFile.clue.codeFragment.segment} 段：${escapeHtml(activeFile.clue.codeFragment.value)}</span>`
      : `<span style="color:#3f3f46;font-weight:600;">✓ 已收錄至線索板</span>`;

    const links = Array.isArray(activeFile.links) ? activeFile.links : [];
    const linksHtml =
      links.length > 0
        ? `
          <div class="retro-links-box">
            <div style="font-size:11px;font-weight:600;color:#52525b;">相關檔案</div>
            ${links
              .map((lk) => {
                const targetLoc = resolveDeskLocationMeta(lk.deskId);
                const targetFile = inv.getFileById(lk.fileId);
                const targetLocked = inv.isDeskLocked(lk.deskId);
                const fileLabel = targetLocked
                  ? '（上鎖桌機，點擊輸入密碼）'
                  : targetFile
                    ? `《${targetFile.title}》`
                    : lk.fileId;
                return `
                  <div class="retro-link-row">
                    <button type="button" class="retro-link-btn" data-jump-desk-id="${targetLoc.deskId}" data-jump-file-id="${escapeHtml(lk.fileId || '')}">
                      <span>桌機 #${targetLoc.deskId}（${targetLoc.lobe} 屋 ${targetLoc.floor}F）· ${escapeHtml(fileLabel)}</span>
                      <span style="font-size:11px;color:#52525b;white-space:nowrap;">${targetLocked ? '🔒 輸入密碼開啟 ▸' : '開啟檔案 ▸'}</span>
                    </button>
                    <button type="button" class="retro-btn" data-locate-desk-id="${targetLoc.deskId}" title="在 3D 世界定位或標記此桌機">定位</button>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        : '';

    return `
      <div class="retro-main-split">
        <div class="retro-left-list">${leftListHtml}</div>
        <div class="retro-right-pane">
          <div class="retro-doc-head">
            <div class="retro-doc-title">${escapeHtml(activeFile.title)}</div>
            <div class="retro-doc-sub">
              <span>${tMeta.icon} ${tMeta.label} · ${escapeHtml(activeFile.name)} · ${escapeHtml(activeFile.date)}</span>
              ${fragBadge}
            </div>
          </div>
          ${photoPreviewHtml}
          <div class="retro-doc-body">${escapeHtml(activeFile.body)}</div>
          ${linksHtml}
        </div>
      </div>
    `;
  }

  function renderSyslogFolderHtml(deskDetail) {
    const logs = Array.isArray(deskDetail?.memoryLog) ? deskDetail.memoryLog : [];
    const emptyMsg =
      deskDetail?.deskState === 'DESTROYED'
        ? '資料已毀損（硬碟離線，待更換新硬碟後重新記錄系統日誌）。'
        : '目前尚無系統日誌紀錄。';

    const itemsHtml =
      logs.length === 0
        ? `<div style="padding:18px;color:#71717a;font-size:12px;text-align:center;">${escapeHtml(emptyMsg)}</div>`
        : logs
            .map((entry, idx) => {
              const seqStr = String(idx + 1).padStart(3, '0');
              const legBadge = entry.isLegacy
                ? '<span style="font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(24,24,27,0.08);color:#52525b;flex:0 0 auto;">歷任</span>'
                : '<span style="font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(16,185,129,0.14);color:#065f46;flex:0 0 auto;">現任</span>';
              return `
                <div class="retro-syslog-item">
                  <span style="font-family:ui-monospace,monospace;color:#71717a;font-size:10.5px;">#${seqStr}</span>
                  ${legBadge}
                  <span style="flex:1;line-height:1.5;">${escapeHtml(entry.text)}</span>
                </div>
              `;
            })
            .join('');

    return `
      <div class="retro-right-pane" style="flex:1;">
        <div class="retro-doc-head">
          <div class="retro-doc-title">系統日誌（精靈記憶紀錄 · 唯讀時間序）</div>
          <div class="retro-doc-sub">
            <span>共 ${logs.length} 筆事件紀錄</span>
            <span>唯讀</span>
          </div>
        </div>
        <div class="retro-syslog-list">${itemsHtml}</div>
      </div>
    `;
  }

  function renderCurrentDeskContent(force = false) {
    if (!isModalOpen || !currentDeskId) return;
    const auth = getAuthority?.();
    const inv = getInvestigation?.();
    if (!auth) return;

    const deskDetail = auth.getDeskDetail(currentDeskId);
    if (!deskDetail) return;
    const loc = resolveDeskLocationMeta(currentDeskId);
    const storyDesk = inv?.getDeskStory(currentDeskId) || null;
    const locked = inv?.isDeskLocked(currentDeskId) || false;

    const stateSig = `${currentDeskId}|${deskDetail.deskState}|${deskDetail.memoryLog?.length || 0}|${currentFolder}|${currentSelectedFileId}|${locked}|${lockErrorText}`;
    if (!force && stateSig === lastRenderedStateKey) return;
    lastRenderedStateKey = stateSig;

    const stateTheme = {
      OK: { txt: '正常運作', led: '#10b981', fg: '#065f46', bg: 'rgba(16,185,129,0.16)' },
      FAULTY: { txt: '故障', led: '#f59e0b', fg: '#9a3412', bg: 'rgba(249,115,22,0.18)' },
      DESTROYED: { txt: '資料已毀損', led: '#ef4444', fg: '#991b1b', bg: 'rgba(239,68,68,0.18)' },
      INACTIVE: { txt: '未分配精靈', led: '#a1a1aa', fg: '#3f3f46', bg: 'rgba(113,113,122,0.15)' },
    }[deskDetail.deskState] || { txt: deskDetail.deskState, led: '#10b981', fg: '#27272a', bg: 'rgba(24,24,27,0.1)' };

    host.querySelector('#imac-top-loc').textContent = `第 ${loc.lobe} 屋 · ${loc.floor}F · 第 ${loc.room} 號桌`;
    host.querySelector('#imac-win-title').textContent = `桌機 #${currentDeskId}${locked ? ' 🔒' : ''}`;
    const pill = host.querySelector('#imac-status-pill');
    pill.textContent = stateTheme.txt;
    pill.style.color = stateTheme.fg;
    pill.style.background = stateTheme.bg;
    host.querySelector('#imac-led').style.background = stateTheme.led;

    if (storyDesk?.owner?.name) {
      host.querySelector('#imac-owner-line').innerHTML = `原主人：<strong>${escapeHtml(storyDesk.owner.name)}</strong>（${escapeHtml(storyDesk.owner.role)}）`;
    } else {
      host.querySelector('#imac-owner-line').textContent = `桌機編號 #${currentDeskId}`;
    }

    const tabHuman = host.querySelector('#imac-tab-human');
    const tabSyslog = host.querySelector('#imac-tab-syslog');
    const fCount = storyDesk?.files?.length ?? 0;
    const logCount = deskDetail.memoryLog?.length ?? 0;
    tabHuman.textContent = fCount > 0 ? `桌機檔案 (${locked ? '?' : fCount})` : '桌機檔案';
    tabSyslog.textContent = `系統日誌 (${logCount})`;
    tabHuman.classList.toggle('active', currentFolder === 'human');
    tabSyslog.classList.toggle('active', currentFolder === 'syslog');

    if (currentFolder === 'syslog') {
      elScreenContent.innerHTML = renderSyslogFolderHtml(deskDetail);
    } else {
      elScreenContent.innerHTML = renderHumanFolderHtml(deskDetail, inv);
      if (locked) {
        setTimeout(() => elScreenContent.querySelector('#imac-lock-input')?.focus(), 20);
      }
    }
  }

  function openDesk(deskId, { preferredFileId = null, folder = 'human' } = {}) {
    const idNum = Math.trunc(Number(deskId));
    if (!Number.isFinite(idNum) || idNum < 1 || idNum > 192) return false;

    const inv = getInvestigation?.();
    currentDeskId = idNum;
    currentFolder = folder === 'syslog' ? 'syslog' : 'human';
    lockErrorText = '';
    lastRenderedStateKey = '';

    if (inv?.isDeskLocked(idNum)) {
      pendingFileIdAfterUnlock = preferredFileId;
      currentSelectedFileId = null;
    } else {
      pendingFileIdAfterUnlock = null;
      const storyDesk = inv?.getDeskStory(idNum);
      if (preferredFileId && storyDesk?.files?.some((f) => f.id === preferredFileId)) {
        currentSelectedFileId = preferredFileId;
      } else {
        currentSelectedFileId = storyDesk?.files?.[0]?.id || null;
      }
    }

    if (!isModalOpen) {
      isModalOpen = true;
      elBackdrop.classList.add('open');
      onOpenStateChange?.(true, idNum);
    }

    renderCurrentDeskContent(true);
    return { ok: true, deskId: idNum };
  }

  function closeDesk() {
    if (!isModalOpen) return;
    isModalOpen = false;
    elBackdrop.classList.remove('open');
    onOpenStateChange?.(false, currentDeskId);
  }

  function tickRefresh(nowMs = performance.now()) {
    if (!isModalOpen) return;
    if (nowMs - lastTickRefreshMs < 200) return;
    lastTickRefreshMs = nowMs;
    renderCurrentDeskContent(false);
  }

  return {
    openDesk,
    closeDesk,
    isOpen: () => isModalOpen,
    getCurrentDeskId: () => currentDeskId,
    selectFileById: selectAndReadFile,
    setFolder: (folder) => {
      currentFolder = folder === 'syslog' ? 'syslog' : 'human';
      renderCurrentDeskContent(true);
    },
    tickRefresh,
  };
}
