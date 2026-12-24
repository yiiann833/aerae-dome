// ==================== src/storage.js：本機 IndexedDB 存檔、版本遷移與 JSON 匯出入模組 ====================
// 不依賴任何外部伺服器；支援：
// 1. IndexedDB 儲存完整模擬狀態 (simSnapshot)、已發現檔案清單、目前操控精靈 ID、標記目標桌機、介面與畫質設定、版本號與存檔時間。
// 2. 版本遷移管線 migrateSaveRecord(raw)，確保日後升級欄位時舊存檔仍可平滑載入。
// 3. 自動存檔（預設每 60 秒 + 分頁隱藏 visibilitychange / pagehide）與手動存檔。
// 4. 匯出與匯入獨立 .json 存檔，方便跨裝置備份轉移。

export const SAVE_SCHEMA_VERSION = 1;
export const INVESTIGATION_SCHEMA_VERSION = 1;
const IDB_NAME = 'aera_world_local_db';
const IDB_VERSION = 2;
const STORE_NAME = 'world_saves';
const PRIMARY_KEY = 'autosave_slot_1';
const INVESTIGATION_STORE = 'investigation';
const INVESTIGATION_KEY = 'player_investigation';

/**
 * 存檔結構驗證與跨版本遷移（若未來升至 v2、v3 可依序補齊欄位）
 */
export function migrateSaveRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('存檔內容格式無效（非 JSON 物件）');
  }

  let ver = Number(raw.schemaVersion ?? raw.version ?? 0);
  const migrated = { ...raw };

  // v0 -> v1 相容遷移（若直接匯入舊版純 sim.serialize() 快照也能升級）
  if (ver === 0 && raw.simClock && Array.isArray(raw.simFairies)) {
    return {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAtIso: new Date().toISOString(),
      savedAtMs: Date.now(),
      simSnapshot: raw,
      discoveredFileIds: [],
      controlledFairyId: null,
      pilotViewMode: 'third_person',
      markedDeskId: null,
      settings: {},
    };
  }

  if (!Number.isFinite(ver) || ver < 1) {
    throw new Error(`無法辨識的存檔版本號: ${raw.schemaVersion}`);
  }

  if (ver > SAVE_SCHEMA_VERSION) {
    throw new Error(`存檔版本 (${ver}) 新於目前程式支援版本 (${SAVE_SCHEMA_VERSION})`);
  }

  if (!migrated.simSnapshot || migrated.simSnapshot.version !== 1) {
    throw new Error('存檔缺少有效的模擬快照 (simSnapshot)');
  }

  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAtIso: String(migrated.savedAtIso || new Date().toISOString()),
    savedAtMs: Number(migrated.savedAtMs) || Date.now(),
    simSnapshot: migrated.simSnapshot,
    discoveredFileIds: Array.isArray(migrated.discoveredFileIds)
      ? migrated.discoveredFileIds.filter((x) => typeof x === 'string')
      : [],
    controlledFairyId:
      migrated.controlledFairyId !== null && migrated.controlledFairyId !== undefined
        ? Math.trunc(Number(migrated.controlledFairyId))
        : null,
    pilotViewMode: migrated.pilotViewMode === 'first_person' ? 'first_person' : 'third_person',
    markedDeskId:
      migrated.markedDeskId !== null && migrated.markedDeskId !== undefined
        ? Math.trunc(Number(migrated.markedDeskId))
        : null,
    settings: migrated.settings && typeof migrated.settings === 'object' ? { ...migrated.settings } : {},
  };
}

function openDatabase() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('目前環境不支援 IndexedDB'));
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(INVESTIGATION_STORE)) {
        db.createObjectStore(INVESTIGATION_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 開啟失敗'));
  });
}

/**
 * 玩家調查存檔（"investigation" store）結構驗證與版本遷移範例（v0 -> v1）
 * 注意：此資料屬於玩家，與精靈死亡、桌機故障／損毀或更換精靈完全獨立。
 */
export function migrateInvestigationRecord(raw) {
  const emptyCodeNotes = { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null };
  if (!raw || typeof raw !== 'object') {
    return {
      schemaVersion: INVESTIGATION_SCHEMA_VERSION,
      updatedAtMs: Date.now(),
      readFileIds: [],
      unlockedFacts: {},
      unlockedDeskIds: [],
      codeNotes: emptyCodeNotes,
      finalDoorOpened: false,
      epilogueShown: false,
    };
  }

  let ver = Number(raw.schemaVersion ?? 0);
  let working = { ...raw };

  // 遷移範例：v0（舊版無 schemaVersion 或使用陣列型 unlockedFacts / discoveredFileIds）-> v1
  if (ver < 1) {
    const migratedFacts = {};
    if (Array.isArray(working.unlockedFacts)) {
      const now = Date.now();
      for (const fid of working.unlockedFacts) {
        if (typeof fid === 'string') migratedFacts[fid] = now;
      }
    } else if (working.unlockedFacts && typeof working.unlockedFacts === 'object') {
      Object.assign(migratedFacts, working.unlockedFacts);
    }

    const migratedNotes = { ...emptyCodeNotes };
    if (Array.isArray(working.codeNotes)) {
      for (let i = 0; i < 6; i++) {
        if (working.codeNotes[i] !== null && working.codeNotes[i] !== undefined) {
          migratedNotes[i + 1] = String(working.codeNotes[i]);
        }
      }
    } else if (working.codeNotes && typeof working.codeNotes === 'object') {
      for (let s = 1; s <= 6; s++) {
        if (working.codeNotes[s] !== null && working.codeNotes[s] !== undefined) {
          migratedNotes[s] = String(working.codeNotes[s]);
        }
      }
    }

    working = {
      schemaVersion: 1,
      updatedAtMs: Number(working.updatedAtMs) || Date.now(),
      readFileIds: Array.isArray(working.readFileIds)
        ? working.readFileIds
        : Array.isArray(working.discoveredFileIds)
          ? working.discoveredFileIds
          : [],
      unlockedFacts: migratedFacts,
      unlockedDeskIds: Array.isArray(working.unlockedDeskIds) ? working.unlockedDeskIds : [],
      codeNotes: migratedNotes,
      finalDoorOpened: Boolean(working.finalDoorOpened),
      epilogueShown: Boolean(working.epilogueShown),
    };
    ver = 1;
  }

  // 正規化 v1 欄位
  const normFacts = {};
  if (working.unlockedFacts && typeof working.unlockedFacts === 'object') {
    for (const [k, v] of Object.entries(working.unlockedFacts)) {
      if (typeof k === 'string') normFacts[k] = Number(v) || Date.now();
    }
  }
  const normNotes = { ...emptyCodeNotes };
  if (working.codeNotes && typeof working.codeNotes === 'object') {
    for (let s = 1; s <= 6; s++) {
      const val = working.codeNotes[s] ?? working.codeNotes[String(s)] ?? null;
      normNotes[s] = val !== null && val !== undefined && String(val) !== '' ? String(val) : null;
    }
  }

  return {
    schemaVersion: INVESTIGATION_SCHEMA_VERSION,
    updatedAtMs: Number(working.updatedAtMs) || Date.now(),
    readFileIds: Array.isArray(working.readFileIds)
      ? Array.from(new Set(working.readFileIds.filter((x) => typeof x === 'string')))
      : [],
    unlockedFacts: normFacts,
    unlockedDeskIds: Array.isArray(working.unlockedDeskIds)
      ? Array.from(new Set(working.unlockedDeskIds.map((x) => Math.trunc(Number(x))).filter((n) => Number.isInteger(n) && n >= 1)))
      : [],
    codeNotes: normNotes,
    finalDoorOpened: Boolean(working.finalDoorOpened),
    epilogueShown: Boolean(working.epilogueShown),
  };
}

export async function readInvestigationFromIDB() {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(INVESTIGATION_STORE, 'readonly');
      const store = tx.objectStore(INVESTIGATION_STORE);
      const req = store.get(INVESTIGATION_KEY);
      req.onsuccess = () => {
        db.close();
        if (!req.result) {
          resolve(null);
          return;
        }
        resolve(migrateInvestigationRecord(req.result));
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch (_) {
    return null;
  }
}

export async function writeInvestigationToIDB(record) {
  const normalized = migrateInvestigationRecord({
    ...record,
    schemaVersion: INVESTIGATION_SCHEMA_VERSION,
    updatedAtMs: Date.now(),
  });
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(INVESTIGATION_STORE, 'readwrite');
    const store = tx.objectStore(INVESTIGATION_STORE);
    store.put(normalized, INVESTIGATION_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Investigation IndexedDB 寫入失敗'));
    };
  });
  return normalized;
}

export async function clearInvestigationFromIDB() {
  try {
    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(INVESTIGATION_STORE, 'readwrite');
      tx.objectStore(INVESTIGATION_STORE).delete(INVESTIGATION_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
    return true;
  } catch (_) {
    return false;
  }
}

export async function readLocalSaveFromIDB() {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(PRIMARY_KEY);
      req.onsuccess = () => {
        db.close();
        if (!req.result) {
          resolve(null);
          return;
        }
        try {
          resolve(migrateSaveRecord(req.result));
        } catch (err) {
          console.warn('[storage] 存檔遷移失敗，忽略損壞存檔:', err);
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch (_) {
    return null;
  }
}

export async function writeLocalSaveToIDB(payload) {
  const normalized = migrateSaveRecord({
    ...payload,
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAtIso: new Date().toISOString(),
    savedAtMs: Date.now(),
  });
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(normalized, PRIMARY_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB 寫入失敗'));
    };
  });
  return normalized;
}

export async function clearLocalSaveFromIDB() {
  try {
    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(PRIMARY_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
    return true;
  } catch (_) {
    return false;
  }
}

export function triggerDownloadSaveJson(record, filename = null) {
  const valid = migrateSaveRecord(record);
  const dayNum = Number(valid.simSnapshot?.simClock?.worldDays ?? 0).toFixed(2);
  const outName = filename || `world-save-day${dayNum}.json`;
  const jsonText = JSON.stringify(valid, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = outName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { filename: outName, bytes: jsonText.length };
}

// ==================== 儲存空間可用性偵測（啟動時實際寫入再刪除一筆測試資料） ====================
const STORAGE_PROBE_LS_KEY = '__aera_storage_probe__';
const STORAGE_PROBE_IDB_NAME = '__aera_storage_probe__';

function probeLocalStorage() {
  try {
    const ls = window.localStorage;
    if (!ls) return false;
    const val = String(Date.now());
    ls.setItem(STORAGE_PROBE_LS_KEY, val);
    const ok = ls.getItem(STORAGE_PROBE_LS_KEY) === val;
    ls.removeItem(STORAGE_PROBE_LS_KEY);
    return ok;
  } catch (_) {
    return false;
  }
}

function probeIndexedDB(timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    // 私密模式下 open 可能永遠不回應：逾時即視為不可用
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) {
        finish(false);
        return;
      }
      const req = indexedDB.open(STORAGE_PROBE_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          req.result.createObjectStore('probe');
        } catch (_) {}
      };
      req.onerror = () => finish(false);
      req.onblocked = () => finish(false);
      req.onsuccess = () => {
        const db = req.result;
        const cleanup = (ok) => {
          try {
            db.close();
          } catch (_) {}
          try {
            indexedDB.deleteDatabase(STORAGE_PROBE_IDB_NAME);
          } catch (_) {}
          finish(ok);
        };
        try {
          const tx = db.transaction('probe', 'readwrite');
          const store = tx.objectStore('probe');
          store.put(1, 'k');
          store.delete('k');
          tx.oncomplete = () => cleanup(true);
          tx.onerror = () => cleanup(false);
          tx.onabort = () => cleanup(false);
        } catch (_) {
          cleanup(false);
        }
      };
    } catch (_) {
      finish(false);
    }
  });
}

/**
 * 回傳 { localStorage, indexedDB, allAvailable }；任何例外都視為不可用，不會拋錯
 */
export async function probeStorageAvailability({ timeoutMs = 3000 } = {}) {
  const ls = probeLocalStorage();
  const idb = await probeIndexedDB(timeoutMs);
  return { localStorage: ls, indexedDB: idb, allAvailable: ls && idb };
}
