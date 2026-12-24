// ==================== src/intro.js：開場介紹（故事／怎麼玩）與模式選擇畫面 ====================
// 只負責畫面與使用者選擇；套用模式、重建世界、存檔等行為全部由 main.js 的回呼處理。
import './intro.css';

export const INTRO_SEEN_STORAGE_KEY = 'aerae.introSeen';

const PAGE_COUNT = 3;
const MODE_PAGE = 2;

function readIntroSeen() {
  try {
    return window.localStorage?.getItem(INTRO_SEEN_STORAGE_KEY) === '1';
  } catch (_) {
    return false;
  }
}

function writeIntroSeen() {
  try {
    window.localStorage?.setItem(INTRO_SEEN_STORAGE_KEY, '1');
  } catch (_) {}
}

function radioGroup(name, legend, options, note = '') {
  return `
    <fieldset class="intro-set">
      <legend>${legend}</legend>
      <div class="intro-seg">
        ${options
          .map(
            ([value, label]) =>
              `<label><input type="radio" name="${name}" value="${value}" /><span>${label}</span></label>`
          )
          .join('')}
      </div>
      ${note ? `<p class="intro-set-note">${note}</p>` : ''}
    </fieldset>`;
}

/**
 * @param {object} cb
 * @param {(choice) => void} cb.onEnter            按下「進入」（於使用者手勢內同步呼叫）
 * @param {(choice) => void} cb.onContinue         繼續上次的進度／回到目前的世界
 * @param {(key, value) => void} cb.onSettingChange 畫質／聲音／世界大小一改就儲存（世界大小於進入時才套用）
 * @param {() => object} cb.getStatus              { worldEntered, hasSave, mode, worldSize, quality, autoQuality, muted }
 */
export function createIntroUI({ onEnter, onContinue, onSettingChange, getStatus }) {
  let open = false;
  let ready = false;
  let page = 0;
  let loadingText = '世界載入中';
  let confirmVisible = false;
  let notice = '';
  // 世界大小要等「進入」才重建，先記住本次是否改過
  let sizeTouched = false;

  const root = document.createElement('div');
  root.id = 'aerae-intro';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'After the Dome');
  root.innerHTML = `
    <div class="intro-motes" aria-hidden="true">${'<i></i>'.repeat(7)}</div>

    <div class="intro-scroll">
      <section class="intro-page intro-story" data-page="0">
        <h1 class="intro-title" tabindex="-1"><span class="intro-caps">After</span><span class="intro-script">the Dome</span></h1>
        <div class="intro-lines">
          <p>一百年前，人類走出穹頂，再也沒有回來。</p>
          <p>城市還亮著燈，只剩十公分高的小精靈。</p>
          <p>人去了哪裡？</p>
        </div>
      </section>

      <section class="intro-page" data-page="1">
        <h2 class="intro-title" tabindex="-1"><span class="intro-script">How to play</span></h2>
        <div class="intro-cols">
          <div><small class="intro-caps">Watch</small><h3>看</h3><p>精靈自己飛、充電、結伴。</p></div>
          <div><small class="intro-caps">Possess</small><h3>附身</h3>
            <p class="for-keys">C 附身、WASD 飛行、Esc 離開。</p>
            <p class="for-touch">點右下角按鈕附身、左下搖桿移動。</p></div>
          <div><small class="intro-caps">Solve</small><h3>解謎</h3>
            <p class="for-keys">讀桌機檔案，J 看線索板。</p>
            <p class="for-touch">讀桌機檔案，點「線索板」看線索。</p></div>
        </div>
      </section>

      <section class="intro-page" data-page="2">
        <h2 class="intro-title" tabindex="-1"><span class="intro-script">Choose a mode</span></h2>
        <div class="intro-cards" role="radiogroup" aria-label="選擇模式">
          <label class="intro-card"><input type="radio" name="intro-mode" value="observe" />
            <span class="intro-card-box"><small class="intro-caps">Observe</small><strong>觀察</strong><span>不附身，看精靈自己生活。</span></span></label>
          <label class="intro-card"><input type="radio" name="intro-mode" value="explore" checked />
            <span class="intro-card-box"><small class="intro-caps">Explore</small><strong>附身探索</strong><span>自動附身一隻精靈，以一般速度與規則飛行。</span></span></label>
          <label class="intro-card"><input type="radio" name="intro-mode" value="puzzle" />
            <span class="intro-card-box"><small class="intro-caps">Solve</small><strong>解謎</strong><span>自動附身一隻精靈，飛得快，不耗電、不老化、不死亡，可用桌機目錄。</span></span></label>
        </div>
        <div class="intro-settings" id="intro-settings" hidden>
          ${radioGroup('intro-size', '世界大小', [['small', '小'], ['medium', '中'], ['large', '大']], '改變大小會重新建立世界，不需重新載入頁面。')}
          ${radioGroup('intro-quality', '畫質', [['low', '低'], ['medium', '中'], ['high', '高']], '<span data-auto-note>目前為自動判斷。</span>')}
          ${radioGroup('intro-sound', '聲音', [['on', '開'], ['off', '關']])}
        </div>
      </section>
    </div>

    <footer class="intro-foot">
      <div class="intro-confirm" role="alertdialog" aria-label="開始新世界" hidden>
        <p data-confirm-text></p>
        <div>
          <button type="button" class="intro-btn" data-act="confirm-back">返回</button>
          <button type="button" class="intro-btn primary" data-act="confirm-yes">開始新世界</button>
        </div>
      </div>
      <div class="intro-foot-main">
        <div class="intro-links">
          <button type="button" data-act="skip">跳過</button>
          <button type="button" data-act="continue-save"></button>
          <button type="button" data-act="replay">重看故事</button>
          <button type="button" data-act="settings" aria-expanded="false" aria-controls="intro-settings">設定</button>
        </div>
        <p class="intro-loading" data-loading></p>
        <button type="button" class="intro-btn primary intro-next" data-act="next">繼續</button>
        <button type="button" class="intro-btn primary intro-enter" data-act="enter">進入</button>
        <div class="intro-dots" role="img">${'<i></i>'.repeat(PAGE_COUNT)}</div>
      </div>
    </footer>
  `;
  document.body.appendChild(root);

  const $ = (sel) => root.querySelector(sel);
  const elScroll = $('.intro-scroll');
  const elSettings = $('#intro-settings');
  const elConfirm = $('.intro-confirm');
  const elDots = $('.intro-dots');
  const btn = (act) => $(`[data-act="${act}"]`);
  const getRadio = (name) => $(`input[name="${name}"]:checked`)?.value ?? null;
  const setRadio = (name, value) => {
    root.querySelectorAll(`input[name="${name}"]`).forEach((el) => {
      el.checked = el.value === value;
    });
  };

  // 手寫體確定載入後才切換；失敗時維持 italic serif，不會對 Pinyon Script 再做一次合成斜體
  const checkScriptFont = () => {
    document.fonts
      ?.load('48px "Pinyon Script"', 'Dome')
      .then((faces) => {
        if (faces.length > 0) root.classList.add('script-ready');
      })
      .catch(() => {});
  };
  document.getElementById('intro-fonts')?.addEventListener('load', checkScriptFont);
  window.addEventListener('load', checkScriptFont);
  checkScriptFont();

  function sync() {
    const st = getStatus();
    const onModePage = page === MODE_PAGE;
    root.dataset.page = String(page);
    root.querySelectorAll('.intro-page').forEach((el) => {
      el.hidden = Number(el.dataset.page) !== page;
    });
    elDots.setAttribute('aria-label', `第 ${page + 1} 頁，共 ${PAGE_COUNT} 頁`);
    elDots.querySelectorAll('i').forEach((el, i) => el.classList.toggle('on', i === page));

    btn('skip').hidden = onModePage;
    btn('next').hidden = onModePage;
    btn('enter').hidden = !onModePage;
    btn('replay').hidden = !onModePage;
    btn('settings').hidden = !onModePage;
    btn('settings').setAttribute('aria-expanded', String(!elSettings.hidden));
    btn('continue-save').hidden = !(onModePage && ready && (st.worldEntered || st.hasSave));
    btn('continue-save').textContent = st.worldEntered ? '回到目前的世界' : '繼續上次的進度';
    btn('enter').disabled = !ready;

    const elLoading = $('[data-loading]');
    elLoading.hidden = ready && !notice;
    elLoading.textContent = ready ? notice : loadingText;

    elConfirm.hidden = !confirmVisible;
    $('.intro-foot-main').hidden = confirmVisible;
    $('[data-auto-note]').hidden = !st.autoQuality;
  }

  function setPage(next, { focus = true } = {}) {
    page = Math.max(0, Math.min(MODE_PAGE, next));
    confirmVisible = false;
    notice = '';
    if (page === MODE_PAGE) writeIntroSeen();
    sync();
    elScroll.scrollTop = 0;
    if (focus) $(`.intro-page[data-page="${page}"] .intro-title`)?.focus({ preventScroll: true });
  }

  function loadSettingsFromStatus() {
    const st = getStatus();
    sizeTouched = false;
    setRadio('intro-mode', st.mode);
    setRadio('intro-size', st.worldSize);
    setRadio('intro-quality', st.quality);
    setRadio('intro-sound', st.muted ? 'off' : 'on');
  }

  function collectChoice() {
    return {
      mode: getRadio('intro-mode') || 'explore',
      worldSize: sizeTouched ? getRadio('intro-size') : null,
    };
  }

  function replaceWarning() {
    const st = getStatus();
    if (!st.worldEntered) return st.hasSave ? '開始新世界會取代上次的世界進度，調查線索會保留。' : null;
    return sizeTouched && getRadio('intro-size') !== st.worldSize
      ? '改變世界大小會重新建立世界，取代目前的世界進度，調查線索會保留。'
      : null;
  }

  function show(startPage, { settings = false } = {}) {
    if (!open) {
      open = true;
      root.hidden = false;
      document.body.classList.add('intro-open');
      elSettings.hidden = true;
      loadSettingsFromStatus();
    }
    if (settings) elSettings.hidden = false;
    setPage(startPage);
    if (settings) elSettings.scrollIntoView({ block: 'nearest' });
  }

  function close() {
    if (!open) return;
    open = false;
    confirmVisible = false;
    // 選項是 INPUT，若保留焦點會被誤認為「正在輸入文字」而鎖住飛行鍵
    if (root.contains(document.activeElement)) document.activeElement.blur();
    root.hidden = true;
    document.body.classList.remove('intro-open');
  }

  root.addEventListener('change', (e) => {
    const { name, value } = e.target;
    if (name === 'intro-size') {
      sizeTouched = true;
      onSettingChange('worldSize', value);
    }
    if (name === 'intro-quality') onSettingChange('quality', value);
    if (name === 'intro-sound') onSettingChange('muted', value === 'off');
    sync();
  });

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'next') setPage(page + 1);
    else if (act === 'skip') setPage(MODE_PAGE);
    else if (act === 'replay') setPage(0);
    else if (act === 'settings') {
      elSettings.hidden = !elSettings.hidden;
      sync();
      if (!elSettings.hidden) elSettings.scrollIntoView({ block: 'nearest' });
    } else if (act === 'continue-save') onContinue(collectChoice());
    else if (act === 'enter') {
      const warning = replaceWarning();
      if (!warning) {
        onEnter(collectChoice());
        return;
      }
      confirmVisible = true;
      $('[data-confirm-text]').textContent = warning;
      sync();
      btn('confirm-back').focus();
    } else if (act === 'confirm-yes') onEnter(collectChoice());
    else if (act === 'confirm-back') {
      confirmVisible = false;
      sync();
      btn('enter').focus();
    }
  });

  return {
    isOpen: () => open,
    /** 進站：第一次從故事開始，之後直接到模式選擇 */
    showFirst: () => show(readIntroSeen() ? MODE_PAGE : 0),
    showMenu: (opts) => show(MODE_PAGE, opts),
    close,
    showNotice: (text) => {
      notice = text;
      sync();
    },
    setProgress: (pct) => {
      loadingText = `世界載入中 ${pct}%`;
      if (!ready) $('[data-loading]').textContent = loadingText;
    },
    setReady: () => {
      ready = true;
      sync();
    },
    /** Esc：先退確認框；已有進行中的世界才可直接返回 */
    handleEscape: () => {
      if (confirmVisible) btn('confirm-back').click();
      else if (ready && getStatus().worldEntered) onContinue(collectChoice());
    },
  };
}
