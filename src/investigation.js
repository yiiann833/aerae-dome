// ==================== src/investigation.js：純邏輯故事／線索解鎖引擎（零 DOM／零 Three 依賴） ====================
// 嚴格依據 public/stories/facts.json 執行：
// 1. 讀過的檔案若在 clue.unlocks 列有事實 -> 該事實立即解鎖。
// 2. clue.supports：累積「已讀的、列有該事實的不同檔案」數量達 facts[Fn].supportNeeded -> 解鎖。
// 3. F15（真相）：已解鎖的 tier === 'core' 事實達 minCount (9) 個，且 F12（requiresAll）已解鎖時才解鎖。
// 4. 讀過 = 玩家打開並顯示過該檔案本文；重複打開不重複計數，且最終狀態只取決於「已讀檔案集合」（與閱讀順序無關）。
// 5. 上鎖桌機（desk.lock）：未解鎖前不得閱讀該桌檔案；輸入正確 lock.code 後永久記錄於 unlockedDesks。
// 6. codeFragment：讀過該檔案就把 segment / value 記進六格「授權碼筆記」。

export const STORIES_INDEX_PATH = 'stories/stories_index.json';

export const FINAL_EPILOGUE_LINES = [
  '門開了。',
  '外面的光很亮。26 年的敲擊聲停了下來。',
  '有人在門外抬起頭，輕聲說：「你們回來了。」',
  '桌上的燈還亮著，桌機裡的故事還在。',
  '這一次，換你們把它說完。',
];

export const F15_FULL_TRUTH_FALLBACK_TEXT =
  '外面的世界在封頂後不久就恢復了。26 年來，留在外面的人一直在維護北站 N-07，並在第 9,843 天重新連上穹頂，每天送來問候。議會得知後辦了一次「天氣日」，讓全員走北側建築師私下留下的維修門出去看看——大家都以為吃完晚飯就會回來，所以留著桌上的燈。然而 20:00 換氣口關閉時，程序 K-9 自動重新密封了所有出口。人在門外敲了一年又一年，等待門內與維修埠相容的 Aera 插上北門、輸入六段授權碼，從內側把門打開。';

/**
 * 將 facts.json 與多個 batch JSON 合併為單一標準索引結構
 */
export function buildStoryCorpus(factsJson, batchJsons = []) {
  const factsById = new Map();
  const factsOrdered = [];
  for (const f of factsJson?.facts || []) {
    const resolvedText =
      f.id === 'F15' && (!f.text || f.text === '（解鎖後顯示完整真相。）')
        ? F15_FULL_TRUTH_FALLBACK_TEXT
        : f.text;
    const item = {
      ...f,
      rawText: f.text,
      displayText: resolvedText,
    };
    factsById.set(f.id, item);
    factsOrdered.push(item);
  }

  const desksById = new Map();
  const filesById = new Map();
  const batchesMeta = [];

  for (const batch of batchJsons) {
    if (!batch) continue;
    if (batch.meta) batchesMeta.push({ ...batch.meta });
    const batchFloor = Number(batch.meta?.floor) || null;
    const batchLobe = Number(batch.meta?.lobe) || null;
    for (const desk of batch.desks || []) {
      const deskId = Number(desk.deskId);
      const inferredFloor = batchFloor || Math.floor(((deskId - 1) % 32) / 8) + 1;
      const inferredLobe = batchLobe || Math.floor((deskId - 1) / 32) + 1;
      const normDesk = {
        deskId,
        floor: inferredFloor,
        lobe: inferredLobe,
        owner: {
          name: desk.owner?.name || '',
          role: desk.owner?.role || '',
        },
        lock: desk.lock
          ? {
              code: String(desk.lock.code),
              hint: String(desk.lock.hint || ''),
            }
          : null,
        files: [],
      };
      for (const file of desk.files || []) {
        const normFile = {
          id: file.id,
          deskId,
          floor: inferredFloor,
          lobe: inferredLobe,
          ownerName: normDesk.owner.name,
          ownerRole: normDesk.owner.role,
          name: file.name,
          type: file.type,
          date: file.date,
          title: file.title,
          body: file.body,
          links: Array.isArray(file.links) ? file.links.map((l) => ({ deskId: Number(l.deskId), fileId: l.fileId })) : [],
          clue: {
            unlocks: Array.isArray(file.clue?.unlocks) ? [...file.clue.unlocks] : [],
            supports: Array.isArray(file.clue?.supports) ? [...file.clue.supports] : [],
            topics: Array.isArray(file.clue?.topics) ? [...file.clue.topics] : [],
            codeFragment: file.clue?.codeFragment
              ? {
                  segment: Number(file.clue.codeFragment.segment),
                  value: String(file.clue.codeFragment.value),
                }
              : null,
          },
        };
        normDesk.files.push(normFile);
        filesById.set(normFile.id, normFile);
      }
      desksById.set(deskId, normDesk);
    }
  }

  const truthRule = factsJson?.rules?.truthUnlock || {
    requiresAnyOf: factsOrdered.filter((f) => f.tier === 'core').map((f) => f.id),
    minCount: 9,
    requiresAll: ['F12'],
    unlocks: 'F15',
  };
  const finalDoorRule = factsJson?.rules?.finalDoor || {
    requiresFacts: ['F13', 'F14', 'F15'],
    codeFragments: 6,
  };
  const authCodeMap = { ...(factsJson?.rules?.authCode || {}) };
  delete authCodeMap.note;

  return {
    stages: { ...(factsJson?.stages || {}) },
    factsOrdered,
    factsById,
    desksById,
    filesById,
    batchesMeta,
    truthRule,
    finalDoorRule,
    authCodeMap,
  };
}

/**
 * 純函式：給定「已讀檔案 ID 集合」，嚴格依規則計算應解鎖的所有事實集合與六格授權碼筆記。
 * 保證冪等與順序無關（Order-Independent）：同一組 readFileIds 永遠得到完全相同的事實與授權碼集合。
 */
export function evaluateInvestigationPure(corpus, readFileIdsIterable) {
  const readSet = new Set(readFileIdsIterable || []);
  const unlockedFactIds = new Set();
  const supportCounts = new Map();
  const codeNotes = { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null };

  for (const f of corpus.factsOrdered) {
    supportCounts.set(f.id, 0);
  }

  // 第一輪：掃描所有不重複已讀檔案，統計 clue.unlocks、clue.supports 與 codeFragment
  // 依檔案 ID 排序處理，使任何順序輸入時的內部迭代完全確定性
  const sortedReadIds = Array.from(readSet).sort();
  for (const fileId of sortedReadIds) {
    const file = corpus.filesById.get(fileId);
    if (!file) continue;

    for (const fid of file.clue.unlocks) {
      if (corpus.factsById.has(fid)) {
        unlockedFactIds.add(fid);
      }
    }
    // 同一檔案對同一事實的 supports 只計一次（防止單檔陣列重複）
    const uniqueSupportsInFile = new Set(file.clue.supports);
    for (const fid of uniqueSupportsInFile) {
      if (supportCounts.has(fid)) {
        supportCounts.set(fid, supportCounts.get(fid) + 1);
      }
    }

    if (file.clue.codeFragment) {
      const seg = file.clue.codeFragment.segment;
      if (seg >= 1 && seg <= 6) {
        codeNotes[seg] = String(file.clue.codeFragment.value);
      }
    }
  }

  // 檢查 supportNeeded 門檻（排除 tier === 'truth'，F15 僅由核心事實達標解鎖）
  for (const fact of corpus.factsOrdered) {
    if (fact.tier === 'truth') continue;
    const cnt = supportCounts.get(fact.id) || 0;
    if (cnt >= fact.supportNeeded) {
      unlockedFactIds.add(fact.id);
    }
  }

  // 第二輪：檢查 F15（真相）解鎖條件 — 已解鎖的 tier === 'core' 事實 >= 9 個，且 F12（requiresAll）已解鎖
  let unlockedCoreCount = 0;
  for (const fact of corpus.factsOrdered) {
    if (fact.tier === 'core' && unlockedFactIds.has(fact.id)) {
      unlockedCoreCount += 1;
    }
  }
  const truthTargetId = corpus.truthRule?.unlocks || 'F15';
  const minCoreNeeded = Number(corpus.truthRule?.minCount ?? 9);
  const reqAllForTruth = Array.isArray(corpus.truthRule?.requiresAll)
    ? corpus.truthRule.requiresAll
    : ['F12'];
  const allTruthPrereqsMet = reqAllForTruth.every((fid) => unlockedFactIds.has(fid));
  if (unlockedCoreCount >= minCoreNeeded && allTruthPrereqsMet && corpus.factsById.has(truthTargetId)) {
    unlockedFactIds.add(truthTargetId);
  }

  // 按照 F1..F15 順序輸出已解鎖事實清單
  const orderedUnlockedFacts = corpus.factsOrdered
    .filter((f) => unlockedFactIds.has(f.id))
    .map((f) => f.id);

  // 檢查關卡 3「最終之門」前置條件：F13、F14、F15 皆解鎖，且授權碼筆記六段齊全
  const reqFacts = corpus.finalDoorRule?.requiresFacts || ['F13', 'F14', 'F15'];
  const allReqFactsUnlocked = reqFacts.every((fid) => unlockedFactIds.has(fid));
  const collectedSegmentsCount = [1, 2, 3, 4, 5, 6].filter((s) => codeNotes[s] !== null).length;
  const canInteractFinalDoor =
    allReqFactsUnlocked && collectedSegmentsCount >= Number(corpus.finalDoorRule?.codeFragments ?? 6);

  return {
    readCount: readSet.size,
    unlockedFactIds: orderedUnlockedFacts,
    unlockedSet: unlockedFactIds,
    unlockedCoreCount,
    codeNotes,
    collectedSegmentsCount,
    isNorthDoorRevealed: unlockedFactIds.has('F7'),
    canInteractFinalDoor,
  };
}

/**
 * 建立執行期調查狀態管理器（管理已讀檔案、已解鎖事實時間戳、已解鎖桌機、六格授權碼、最終之門旗標與事件通知）
 */
export function createInvestigationTracker(corpus, initialSaved = null, { onSave, onFactUnlocked, onStateChanged } = {}) {
  const readFileIds = new Set();
  const unlockedFacts = new Map(); // factId -> unlockedAtMs
  const unlockedDeskIds = new Set();
  const codeNotes = { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null };
  let finalDoorOpened = false;
  let epilogueShown = false;

  const listeners = new Set();
  if (typeof onStateChanged === 'function') listeners.add(onStateChanged);

  function recomputeDerived({ emitNewFactNotifications = false, timestampMs = Date.now() } = {}) {
    const evalRes = evaluateInvestigationPure(corpus, readFileIds);
    for (let s = 1; s <= 6; s++) {
      if (evalRes.codeNotes[s] !== null) {
        codeNotes[s] = evalRes.codeNotes[s];
      }
    }

    const newlyUnlocked = [];
    for (const fid of evalRes.unlockedFactIds) {
      if (!unlockedFacts.has(fid)) {
        unlockedFacts.set(fid, timestampMs);
        const factObj = corpus.factsById.get(fid);
        if (factObj) newlyUnlocked.push(factObj);
      }
    }

    if (emitNewFactNotifications && newlyUnlocked.length > 0) {
      for (const fObj of newlyUnlocked) {
        onFactUnlocked?.(fObj);
      }
    }

    return { evalRes, newlyUnlocked };
  }

  function exportRecord() {
    const unlockedFactsObj = {};
    for (const [fid, ts] of unlockedFacts.entries()) {
      unlockedFactsObj[fid] = ts;
    }
    return {
      schemaVersion: 1,
      updatedAtMs: Date.now(),
      readFileIds: Array.from(readFileIds),
      unlockedFacts: unlockedFactsObj,
      unlockedDeskIds: Array.from(unlockedDeskIds),
      codeNotes: { ...codeNotes },
      finalDoorOpened: Boolean(finalDoorOpened),
      epilogueShown: Boolean(epilogueShown),
    };
  }

  function notifyAndPersist() {
    const rec = exportRecord();
    onSave?.(rec);
    for (const cb of listeners) {
      try {
        cb(getSnapshot());
      } catch (_) {}
    }
  }

  function applyRecord(rec) {
    readFileIds.clear();
    unlockedFacts.clear();
    unlockedDeskIds.clear();
    for (let s = 1; s <= 6; s++) codeNotes[s] = null;
    finalDoorOpened = false;
    epilogueShown = false;

    if (rec && typeof rec === 'object') {
      for (const fid of rec.readFileIds || []) {
        if (corpus.filesById.has(fid)) readFileIds.add(fid);
      }
      if (rec.unlockedFacts && typeof rec.unlockedFacts === 'object') {
        for (const [k, v] of Object.entries(rec.unlockedFacts)) {
          if (corpus.factsById.has(k)) unlockedFacts.set(k, Number(v) || Date.now());
        }
      }
      for (const did of rec.unlockedDeskIds || []) {
        const n = Number(did);
        if (Number.isInteger(n)) unlockedDeskIds.add(n);
      }
      if (rec.codeNotes && typeof rec.codeNotes === 'object') {
        for (let s = 1; s <= 6; s++) {
          if (rec.codeNotes[s] !== null && rec.codeNotes[s] !== undefined) {
            codeNotes[s] = String(rec.codeNotes[s]);
          }
        }
      }
      finalDoorOpened = Boolean(rec.finalDoorOpened);
      epilogueShown = Boolean(rec.epilogueShown);
    }

    recomputeDerived({ emitNewFactNotifications: false });
    for (const cb of listeners) {
      try {
        cb(getSnapshot());
      } catch (_) {}
    }
  }

  if (initialSaved) {
    applyRecord(initialSaved);
  }

  function isDeskLocked(deskId) {
    const d = corpus.desksById.get(Number(deskId));
    if (!d || !d.lock) return false;
    return !unlockedDeskIds.has(Number(deskId));
  }

  function getDeskLockInfo(deskId) {
    const d = corpus.desksById.get(Number(deskId));
    if (!d || !d.lock) return null;
    return {
      deskId: d.deskId,
      isLocked: !unlockedDeskIds.has(d.deskId),
      hint: d.lock.hint,
      expectedLength: d.lock.code.length,
    };
  }

  function tryUnlockDesk(deskId, inputCode) {
    const idNum = Number(deskId);
    const d = corpus.desksById.get(idNum);
    if (!d || !d.lock) return { ok: true, alreadyUnlocked: true };
    if (unlockedDeskIds.has(idNum)) return { ok: true, alreadyUnlocked: true };

    const cleaned = String(inputCode ?? '').trim();
    if (cleaned !== d.lock.code) {
      return { ok: false, hint: d.lock.hint };
    }
    unlockedDeskIds.add(idNum);
    notifyAndPersist();
    return { ok: true, deskId: idNum };
  }

  function markFileRead(fileId) {
    const file = corpus.filesById.get(fileId);
    if (!file) return { changed: false, newlyUnlockedFacts: [] };
    // 若該檔案所屬桌機仍處於上鎖狀態，拒絕寫入已讀
    if (isDeskLocked(file.deskId)) {
      return { changed: false, locked: true, newlyUnlockedFacts: [] };
    }
    // 重複打開不重複計數
    if (readFileIds.has(fileId)) {
      return { changed: false, newlyUnlockedFacts: [] };
    }

    readFileIds.add(fileId);
    const { newlyUnlocked } = recomputeDerived({ emitNewFactNotifications: true, timestampMs: Date.now() });
    notifyAndPersist();
    return { changed: true, newlyUnlockedFacts: newlyUnlocked };
  }

  function verifyAndOpenFinalDoor(sixDigitsArrayOrStr) {
    const snap = getSnapshot();
    if (!snap.canInteractFinalDoor && !finalDoorOpened) {
      return { ok: false, reason: 'conditions_not_met' };
    }
    const digits = Array.isArray(sixDigitsArrayOrStr)
      ? sixDigitsArrayOrStr.map((x) => String(x ?? '').trim())
      : String(sixDigitsArrayOrStr ?? '')
          .replace(/[^0-9]/g, '')
          .split('');

    if (digits.length !== 6) {
      return { ok: false, reason: 'wrong_code' };
    }
    for (let s = 1; s <= 6; s++) {
      const expected = String(corpus.authCodeMap[String(s)] ?? '');
      if (digits[s - 1] !== expected) {
        return { ok: false, reason: 'wrong_code' };
      }
    }

    const firstTime = !finalDoorOpened;
    finalDoorOpened = true;
    const shouldShowEpilogueOnce = !epilogueShown;
    if (shouldShowEpilogueOnce) {
      epilogueShown = true;
    }
    notifyAndPersist();
    return {
      ok: true,
      firstTime,
      showEpilogue: shouldShowEpilogueOnce,
    };
  }

  function resetInvestigation() {
    applyRecord(null);
    notifyAndPersist();
  }

  function getSnapshot() {
    const evalRes = evaluateInvestigationPure(corpus, readFileIds);
    // 授權碼段數與「最終之門」條件須與線索板顯示的 codeNotes（持久化、只增不減）同一來源；
    // 舊版僅依已讀檔案重算，若存檔／匯入的 codeNotes 多於可重算的段數，線索板顯示 6/6 但北門判定未齊而「插不上」。
    const persistedSegments = [1, 2, 3, 4, 5, 6].filter((s) => codeNotes[s] !== null).length;
    const collectedSegmentsCount = Math.max(evalRes.collectedSegmentsCount, persistedSegments);
    const reqFacts = corpus.finalDoorRule?.requiresFacts || ['F13', 'F14', 'F15'];
    const unlockedNow = new Set(evalRes.unlockedFactIds);
    const canInteractFinalDoor =
      reqFacts.every((fid) => unlockedNow.has(fid)) &&
      collectedSegmentsCount >= Number(corpus.finalDoorRule?.codeFragments ?? 6);
    const unlockedFactsMeta = {};
    for (const [fid, ts] of unlockedFacts.entries()) {
      unlockedFactsMeta[fid] = ts;
    }
    return {
      readFileIds: Array.from(readFileIds),
      readFilesSet: new Set(readFileIds),
      unlockedFactIds: evalRes.unlockedFactIds,
      unlockedFactsMap: unlockedFactsMeta,
      unlockedDeskIds: Array.from(unlockedDeskIds),
      codeNotes: { ...codeNotes },
      collectedSegmentsCount,
      isNorthDoorRevealed: evalRes.isNorthDoorRevealed,
      canInteractFinalDoor,
      finalDoorOpened,
      epilogueShown,
    };
  }

  return {
    corpus,
    getDeskStory: (deskId) => corpus.desksById.get(Number(deskId)) || null,
    getFileById: (fileId) => corpus.filesById.get(fileId) || null,
    isFileRead: (fileId) => readFileIds.has(fileId),
    isFactUnlocked: (factId) => unlockedFacts.has(factId),
    isDeskLocked,
    getDeskLockInfo,
    tryUnlockDesk,
    markFileRead,
    verifyAndOpenFinalDoor,
    resetInvestigation,
    getSnapshot,
    exportRecord,
    applyRecord,
    subscribe: (cb) => {
      if (typeof cb === 'function') listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

/**
 * 純函式：建立解謎模式 192 台桌機目錄清單（依屋 1–6 與樓層 1F–4F 排序，嚴格不洩漏未解鎖事實或授權碼）
 */
export function buildPuzzleDeskDirectoryEntries(
  corpus,
  inv,
  {
    onlyUnread = false,
    onlyKeyClues = false,
    onlyUnsolvedRelated = false,
    searchQuery = '',
    totalDesks = 192,
  } = {}
) {
  const qRaw = String(searchQuery ?? '').trim().toLowerCase();
  // 「與未解事實相關」：只需知道哪些事實仍未解鎖（不輸出任何事實 ID／標題）
  const unlockedNow = new Set(inv?.getSnapshot?.()?.unlockedFactIds || []);
  const isUnsolvedFact = (fid) => corpus?.factsById?.has(fid) && !unlockedNow.has(fid);
  const qDigits = qRaw.startsWith('#') ? qRaw.slice(1).trim() : qRaw;
  const entries = [];

  for (let deskId = 1; deskId <= totalDesks; deskId++) {
    const lobe = Math.floor((deskId - 1) / 32) + 1;
    const floor = Math.floor(((deskId - 1) % 32) / 8) + 1;
    const room = ((deskId - 1) % 8) + 1;
    const cd = corpus?.desksById?.get(deskId) || null;
    const files = cd && Array.isArray(cd.files) ? cd.files : [];
    const hasStory = files.length > 0;
    const isLocked = hasStory && Boolean(inv?.isDeskLocked?.(deskId));
    const lockHint = isLocked ? String(cd?.lock?.hint || '') : '';
    const totalFiles = files.length;

    let readCount = 0;
    const topicSet = new Set();
    let hasKeyClue = false;
    let hasUnsolvedRelated = false;

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (Array.isArray(f.clue?.unlocks) && f.clue.unlocks.length > 0) {
        hasKeyClue = true;
      }
      const isRead = Boolean(inv?.isFileRead?.(f.id));
      if (
        !isRead &&
        !hasUnsolvedRelated &&
        [...(f.clue?.supports || []), ...(f.clue?.unlocks || [])].some(isUnsolvedFact)
      ) {
        hasUnsolvedRelated = true;
      }
      if (isRead) {
        readCount += 1;
        for (const tp of f.clue?.topics || []) {
          if (tp) topicSet.add(tp);
        }
      }
    }

    const unreadCount = Math.max(0, totalFiles - readCount);
    let status = 'no_story';
    let statusLabel = '無故事';
    if (!hasStory) {
      status = 'no_story';
      statusLabel = '無故事';
    } else if (isLocked) {
      status = 'locked';
      statusLabel = '上鎖';
    } else if (unreadCount > 0) {
      status = 'unread';
      statusLabel = '未讀';
    } else {
      status = 'completed';
      statusLabel = '已讀完';
    }

    if (onlyUnread && status !== 'unread' && status !== 'locked') {
      continue;
    }
    if (onlyKeyClues && !hasKeyClue) {
      continue;
    }
    if (onlyUnsolvedRelated && !hasUnsolvedRelated) {
      continue;
    }
    if (qRaw) {
      const ownerName = String(cd?.owner?.name || '').toLowerCase();
      const idStr = String(deskId);
      const idMatch = qDigits && (idStr === qDigits || idStr.includes(qDigits));
      const nameMatch = ownerName.includes(qRaw);
      if (!idMatch && !nameMatch) {
        continue;
      }
    }

    entries.push({
      deskId,
      lobe,
      floor,
      room,
      ownerName: cd?.owner?.name || '',
      ownerRole: cd?.owner?.role || '',
      hasStory,
      status,
      statusLabel,
      isLocked,
      lockHint,
      totalFiles,
      readCount,
      unreadCount,
      hasKeyClue,
      hasUnsolvedRelated,
      readTopics: Array.from(topicSet),
    });
  }

  return entries;
}

/**
 * 純函式：線索板「事實」分頁的未解鎖事實進度提示（不輸出任何事實內容、需求份數、桌號或密碼）。
 * - readRelatedCount：已讀檔案中 clue.supports 或 clue.unlocks 含該事實的份數。
 * - hasLockedClues：即使讀完所有「目前未上鎖」桌機的檔案仍無法解鎖，且有相關檔案位於仍上鎖的桌機
 *   （以規則推導，不寫死事實 ID；以目前資料而言只有 F12 符合）。
 */
export function computeFactClueHints(corpus, inv) {
  const snap = inv?.getSnapshot?.();
  const unlocked = new Set(snap?.unlockedFactIds || []);
  const readIds = new Set(snap?.readFileIds || []);
  const isLockedDesk = (deskId) => Boolean(inv?.isDeskLocked?.(deskId));

  const reachableIds = new Set(readIds);
  for (const f of corpus.filesById.values()) {
    if (!isLockedDesk(f.deskId)) reachableIds.add(f.id);
  }
  const reachableFacts = new Set(evaluateInvestigationPure(corpus, reachableIds).unlockedFactIds);

  const hints = new Map();
  for (const fact of corpus.factsOrdered) {
    let readRelatedCount = 0;
    let relatedOnLockedDesk = false;
    for (const f of corpus.filesById.values()) {
      const related = f.clue.supports.includes(fact.id) || f.clue.unlocks.includes(fact.id);
      if (!related) continue;
      if (readIds.has(f.id)) readRelatedCount += 1;
      else if (isLockedDesk(f.deskId)) relatedOnLockedDesk = true;
    }
    const isUnlocked = unlocked.has(fact.id);
    hints.set(fact.id, {
      unlocked: isUnlocked,
      readRelatedCount,
      hasLockedClues: !isUnlocked && relatedOnLockedDesk && !reachableFacts.has(fact.id),
    });
  }
  return hints;
}

/** 未解鎖事實卡片的進度提示文字（只顯示已讀份數，不顯示總需求份數） */
export function formatFactProgressHint(hint) {
  const n = Number(hint?.readRelatedCount) || 0;
  return n > 0 ? `已找到 ${n} 條相關線索` : '尚無線索';
}
