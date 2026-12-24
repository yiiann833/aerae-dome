// ==================== src/settings.js：跨世界保留的使用者設定（畫質、聲音、世界大小、上次模式） ====================
export const SETTINGS_STORAGE_KEY = 'aerae.settings';
const SETTINGS_VERSION = 1;

const VALIDATORS = {
  quality: (v) => ['auto', 'low', 'medium', 'high'].includes(v),
  muted: (v) => typeof v === 'boolean',
  volume: (v) => typeof v === 'number' && v >= 0 && v <= 1,
  worldSize: (v) => ['small', 'medium', 'large'].includes(v),
  mode: (v) => ['observe', 'explore', 'puzzle'].includes(v),
};

/** 觸控為主要輸入（手機、平板）。有觸控螢幕的筆電仍視為桌面；?mobile=0/1 可覆寫 */
export function isTouchPrimaryDevice() {
  try {
    const override = new URLSearchParams(window.location.search).get('mobile');
    if (override === '1') return true;
    if (override === '0') return false;
    return window.matchMedia('(pointer: coarse)').matches;
  } catch (_) {
    return false;
  }
}

function pickValid(raw) {
  const out = {};
  for (const [key, isValid] of Object.entries(VALIDATORS)) {
    if (raw && isValid(raw[key])) out[key] = raw[key];
  }
  return out;
}

/**
 * 只保存使用者實際改過的欄位，其餘沿用裝置預設；日後調整預設值時不會被舊資料卡住。
 */
export function createSettingsStore() {
  const lite = isTouchPrimaryDevice();
  const defaults = {
    quality: lite ? 'low' : 'auto',
    muted: false,
    volume: 0.35,
    worldSize: lite ? 'small' : 'medium',
    mode: lite ? 'puzzle' : 'explore',
  };
  let saved = {};
  try {
    const raw = JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY));
    if (raw?.version === SETTINGS_VERSION) saved = pickValid(raw);
  } catch (_) {}

  return {
    lite,
    get: (key) => saved[key] ?? defaults[key],
    has: (key) => key in saved,
    update(patch) {
      const next = pickValid(patch);
      const changed = Object.keys(next).some((k) => next[k] !== (saved[k] ?? defaults[k]));
      if (!changed) return;
      Object.assign(saved, next);
      try {
        window.localStorage.setItem(
          SETTINGS_STORAGE_KEY,
          JSON.stringify({ version: SETTINGS_VERSION, ...saved })
        );
      } catch (_) {}
    },
  };
}
