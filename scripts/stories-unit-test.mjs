// ==================== scripts/stories-unit-test.mjs：五場景故事解鎖規則與 1,000 次亂序一致性測試 ====================
// 所有批次檔名與桌數／檔數皆由 public/stories/ 動態讀取計算，不寫死數量。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildStoryCorpus,
  evaluateInvestigationPure,
  createInvestigationTracker,
  buildPuzzleDeskDirectoryEntries,
  computeFactClueHints,
  formatFactProgressHint,
} from '../src/investigation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORIES_DIR = path.resolve(__dirname, '../public/stories');

function loadCorpusFromDiskDynamic() {
  const factsJson = JSON.parse(fs.readFileSync(path.join(STORIES_DIR, 'facts.json'), 'utf8'));
  const batchFiles = fs
    .readdirSync(STORIES_DIR)
    .filter((f) => /^stories_batch.*\.json$/.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  const batchJsons = batchFiles.map((f) => JSON.parse(fs.readFileSync(path.join(STORIES_DIR, f), 'utf8')));
  return {
    batchFiles,
    corpus: buildStoryCorpus(factsJson, batchJsons),
  };
}

function createMulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function main() {
  const { batchFiles, corpus } = loadCorpusFromDiskDynamic();
  const totalBatches = batchFiles.length;
  const totalDesks = corpus.desksById.size;
  const totalFiles = corpus.filesById.size;
  const allFactIds = corpus.factsOrdered.map((f) => f.id);

  console.log('================================================================================');
  console.log(
    ` 故事／線索解鎖引擎單元測試（動態載入：${totalBatches} 批、${totalDesks} 桌、${totalFiles} 檔）`
  );
  console.log('================================================================================');

  // ==================== 場景 A：讀遍「非上鎖桌」的所有檔案 ====================
  const trackerAB = createInvestigationTracker(corpus);
  const unlockedDesks = [];
  const lockedDesks = [];
  for (const desk of corpus.desksById.values()) {
    if (desk.lock) lockedDesks.push(desk);
    else unlockedDesks.push(desk);
  }

  for (const desk of unlockedDesks) {
    for (const file of desk.files) {
      trackerAB.markFileRead(file.id);
    }
  }
  // 驗證重複打開同一檔案不重複計數、未解鎖桌機拒絕標記已讀
  const sampleOpenFile = unlockedDesks[0]?.files[0]?.id;
  if (sampleOpenFile) trackerAB.markFileRead(sampleOpenFile);
  if (lockedDesks.length > 0 && lockedDesks[0].files[0]) {
    assert.equal(trackerAB.markFileRead(lockedDesks[0].files[0].id).locked, true);
  }

  const snapA = trackerAB.getSnapshot();
  console.log(`\n【場景 A：讀遍所有「非上鎖桌」（${unlockedDesks.length} 桌）的所有檔案】`);
  console.log(`- 實際已讀檔案數：${snapA.readFileIds.length} / ${totalFiles}`);
  console.log(`- 已解鎖事實 (${snapA.unlockedFactIds.length} 個)：${snapA.unlockedFactIds.join(', ')}`);
  console.log(
    `- 授權碼筆記：${[1, 2, 3, 4, 5, 6].map((s) => `[${s}]=${snapA.codeNotes[s] ?? '－'}`).join('  ')}`
  );
  console.log(`- F12 是否已解鎖：${snapA.unlockedFactIds.includes('F12')}`);
  console.log(`- F15 是否已解鎖：${snapA.unlockedFactIds.includes('F15')}`);

  const expectedFactsA = [
    'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11',
    'F13', 'F14',
  ];
  assert.deepEqual(snapA.unlockedFactIds, expectedFactsA, '場景 A 應解鎖 F1–F11、F13、F14（共 13 個），不含 F12、F15');
  assert.equal(snapA.unlockedFactIds.includes('F12'), false, '場景 A 不得解鎖 F12');
  assert.equal(snapA.unlockedFactIds.includes('F15'), false, '場景 A 不得解鎖 F15');
  assert.deepEqual(
    snapA.codeNotes,
    { 1: '4', 2: '1', 3: null, 4: null, 5: null, 6: '5' },
    '場景 A 授權碼應只有第 1、2、6 段'
  );

  // ==================== 場景 B：依序輸入 0731 → 0614 → 0525 解鎖三台桌機並讀遍 ====================
  console.log(`\n【場景 B：依序輸入 0731 → 0614 → 0525 解鎖上鎖桌機（${lockedDesks.length} 桌）並讀遍】`);
  const unlockChain = [
    { deskId: 71, code: '0731' },
    { deskId: 103, code: '0614' },
    { deskId: 132, code: '0525' },
  ];
  for (const step of unlockChain) {
    const uRes = trackerAB.tryUnlockDesk(step.deskId, step.code);
    assert.equal(uRes.ok, true, `密碼 ${step.code} 應成功解鎖桌 ${step.deskId}`);
    const d = corpus.desksById.get(step.deskId);
    assert.ok(d, `桌 ${step.deskId} 應存在於語料中`);
    for (const f of d.files) {
      trackerAB.markFileRead(f.id);
    }
    const cur = trackerAB.getSnapshot();
    console.log(
      `  -> 解鎖並讀完桌 ${step.deskId}（密碼 ${step.code}）：已讀 ${cur.readFileIds.length} 檔 ｜ 已解鎖事實 ${cur.unlockedFactIds.length}/${allFactIds.length} ｜ 授權碼 ${[1, 2, 3, 4, 5, 6].map((s) => cur.codeNotes[s] ?? '－').join('-')}`
    );
  }

  const snapB = trackerAB.getSnapshot();
  assert.deepEqual(snapB.unlockedFactIds, allFactIds, '場景 B 應解鎖 F1–F15 全部事實');
  assert.deepEqual(
    snapB.codeNotes,
    { 1: '4', 2: '1', 3: '7', 4: '2', 5: '9', 6: '5' },
    '場景 B 授權碼 4-1-7-2-9-5 應六段齊全'
  );
  assert.equal(snapB.canInteractFinalDoor, true, '場景 B 完成後最終之門應可互動開啟');
  assert.equal(trackerAB.verifyAndOpenFinalDoor('417295').ok, true, '輸入 4-1-7-2-9-5 應成功開門');
  console.log(`- 最終已讀檔案數：${snapB.readFileIds.length} / ${totalFiles}`);
  console.log(`- 最終已解鎖事實 (${snapB.unlockedFactIds.length}/${allFactIds.length})：${snapB.unlockedFactIds.join(', ')}`);
  console.log(`- 最終六段授權碼：${[1, 2, 3, 4, 5, 6].map((s) => snapB.codeNotes[s]).join('-')}`);

  // ==================== 場景 C：1,000 次隨機閱讀順序驗證 ====================
  const rand = createMulberry32(20261224);
  const allFileIds = Array.from(corpus.filesById.keys());
  let diffCount = 0;

  for (let trial = 0; trial < 1000; trial++) {
    let subset;
    if (trial < 500) {
      subset = [...allFileIds];
    } else {
      const k = 1 + Math.floor(rand() * allFileIds.length);
      const pool = shuffleInPlace([...allFileIds], rand);
      subset = pool.slice(0, k);
    }

    const order1 = shuffleInPlace([...subset], rand);
    const order2 = shuffleInPlace([...subset], rand);

    const t1 = createInvestigationTracker(corpus);
    const t2 = createInvestigationTracker(corpus);
    for (const d of lockedDesks) {
      t1.tryUnlockDesk(d.deskId, d.lock.code);
      t2.tryUnlockDesk(d.deskId, d.lock.code);
    }
    for (const fid of order1) {
      t1.markFileRead(fid);
      if (rand() < 0.12) t1.markFileRead(fid);
    }
    for (const fid of order2) {
      t2.markFileRead(fid);
    }

    const pureExpected = evaluateInvestigationPure(corpus, subset);
    const s1 = t1.getSnapshot();
    const s2 = t2.getSnapshot();
    if (
      JSON.stringify(s1.unlockedFactIds) !== JSON.stringify(s2.unlockedFactIds) ||
      JSON.stringify(s1.unlockedFactIds) !== JSON.stringify(pureExpected.unlockedFactIds) ||
      JSON.stringify(s1.codeNotes) !== JSON.stringify(s2.codeNotes)
    ) {
      diffCount += 1;
    }
  }
  assert.equal(diffCount, 0, '1,000 次隨機閱讀順序結果必須完全一致（差異數 = 0）');
  console.log(`\n【場景 C：1,000 次隨機閱讀順序驗證（全檔案數=${allFileIds.length}）】`);
  console.log(`- 執行次數：1,000 次（含 500 次全集亂序＋重複閱讀、500 次隨機子集雙向亂序對照）`);
  console.log(`- 差異數：${diffCount}（PASS）`);

  // ==================== 場景 D：只讀二樓的所有檔案（不含鎖） ====================
  const trackerD = createInvestigationTracker(corpus);
  const floor2UnlockedDesks = Array.from(corpus.desksById.values()).filter(
    (d) => d.floor === 2 && !d.lock
  );
  for (const desk of floor2UnlockedDesks) {
    for (const file of desk.files) {
      trackerD.markFileRead(file.id);
    }
  }
  const snapD = trackerD.getSnapshot();
  console.log(`\n【場景 D：只讀二樓非上鎖桌（${floor2UnlockedDesks.length} 桌）的所有檔案】`);
  console.log(`- 二樓已讀檔案數：${snapD.readFileIds.length} 份`);
  console.log(`- 解鎖的事實 (${snapD.unlockedFactIds.length} 個)：${snapD.unlockedFactIds.join(', ') || '（無）'}`);
  console.log(
    `- 授權碼筆記：${[1, 2, 3, 4, 5, 6].map((s) => `[${s}]=${snapD.codeNotes[s] ?? '－'}`).join('  ')}`
  );
  console.log(`- F12 是否已解鎖：${snapD.unlockedFactIds.includes('F12')}`);
  console.log(`- F15 是否已解鎖：${snapD.unlockedFactIds.includes('F15')}`);
  console.log(`- 取得的授權碼段數：${snapD.collectedSegmentsCount}`);

  assert.equal(snapD.unlockedFactIds.includes('F12'), false, '場景 D（只讀二樓）不得解鎖 F12');
  assert.equal(snapD.unlockedFactIds.includes('F15'), false, '場景 D（只讀二樓）不得解鎖 F15');
  assert.equal(snapD.collectedSegmentsCount, 0, '場景 D（只讀二樓）不得取得任何授權碼');
  assert.deepEqual(
    snapD.codeNotes,
    { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null },
    '場景 D 六格授權碼應全為空'
  );

  // ==================== 場景 E：只讀「含 key 線索」桌機（上鎖桌無法讀取）＋新提示狀態 ====================
  const trackerE = createInvestigationTracker(corpus, null, {});
  const keyDeskEntries = buildPuzzleDeskDirectoryEntries(corpus, trackerE, { onlyKeyClues: true });
  for (const ent of keyDeskEntries) {
    for (const file of corpus.desksById.get(ent.deskId)?.files || []) {
      trackerE.markFileRead(file.id); // 上鎖桌機會被拒絕寫入已讀
    }
  }
  const snapE = trackerE.getSnapshot();
  const hintsE = computeFactClueHints(corpus, trackerE);
  console.log(`\n【場景 E：只讀含 key 線索的桌機（${keyDeskEntries.length} 桌，其中上鎖 ${keyDeskEntries.filter((e) => e.isLocked).length} 桌無法讀取）】`);
  console.log(`- 已讀檔案數：${snapE.readFileIds.length} 份`);
  console.log(`- 解鎖的事實 (${snapE.unlockedFactIds.length} 個)：${snapE.unlockedFactIds.join(', ')}`);
  for (const fid of ['F5', 'F6', 'F12', 'F14']) {
    const h = hintsE.get(fid);
    console.log(
      `- ${fid}：已解鎖=${snapE.unlockedFactIds.includes(fid)}｜卡片提示「${formatFactProgressHint(h)}」${h.hasLockedClues ? '＋「部分線索被鎖住」' : ''}`
    );
    assert.equal(snapE.unlockedFactIds.includes(fid), false, `場景 E 只讀 key 線索桌後 ${fid} 應仍未解鎖`);
    assert.equal(h.unlocked, false);
    // 進度提示 = 已讀檔案中 supports/unlocks 含該事實的份數
    const expectedCnt = snapE.readFileIds.filter((id) => {
      const f = corpus.filesById.get(id);
      return f.clue.supports.includes(fid) || f.clue.unlocks.includes(fid);
    }).length;
    assert.equal(h.readRelatedCount, expectedCnt, `${fid} 已讀相關份數`);
    assert.equal(
      formatFactProgressHint(h),
      expectedCnt > 0 ? `已找到 ${expectedCnt} 條相關線索` : '尚無線索'
    );
    assert.ok(!/\/|需要|共/.test(formatFactProgressHint(h)), '進度提示不得顯示總需求份數');
  }
  assert.equal(hintsE.get('F12').hasLockedClues, true, 'F12 的線索全被上鎖桌機擋住，應顯示「部分線索被鎖住」');
  for (const fid of ['F5', 'F6', 'F14']) {
    assert.equal(hintsE.get(fid).hasLockedClues, false, `${fid} 仍可從未上鎖桌機取得線索，不應顯示「部分線索被鎖住」`);
  }
  const lockedFlagged = [...hintsE.entries()].filter(([, h]) => h.hasLockedClues).map(([id]) => id);
  console.log(`- 顯示「部分線索被鎖住」的事實：${lockedFlagged.join(', ')}`);
  assert.deepEqual(lockedFlagged, ['F12'], '目前資料下只有 F12 應顯示「部分線索被鎖住」');
  assert.equal(formatFactProgressHint({ readRelatedCount: 0 }), '尚無線索');

  // 「與未解事實相關」篩選：只列出有未讀檔案、且該檔案 supports/unlocks 含仍未解鎖事實的桌機
  const unsolvedE = new Set(corpus.factsOrdered.map((f) => f.id).filter((id) => !snapE.unlockedFactIds.includes(id)));
  const expectedDeskIds = [];
  for (const d of [...corpus.desksById.values()].sort((a, b) => a.deskId - b.deskId)) {
    const ok = d.files.some(
      (f) =>
        !trackerE.isFileRead(f.id) &&
        [...f.clue.supports, ...f.clue.unlocks].some((fid) => unsolvedE.has(fid))
    );
    if (ok) expectedDeskIds.push(d.deskId);
  }
  const filteredE = buildPuzzleDeskDirectoryEntries(corpus, trackerE, { onlyUnsolvedRelated: true });
  console.log(`- 目錄「與未解事實相關」篩選：${filteredE.length} 桌（含上鎖桌 #103：${filteredE.some((e) => e.deskId === 103)}）`);
  assert.deepEqual(filteredE.map((e) => e.deskId), expectedDeskIds);
  assert.ok(filteredE.length > 0);
  for (const ent of filteredE) {
    assert.ok(ent.unreadCount > 0, '篩選結果必須有未讀檔案');
    const leak = JSON.stringify(ent);
    for (const f of corpus.factsOrdered) {
      assert.ok(!leak.includes(`"${f.id}"`) && !(f.title && leak.includes(f.title)), '目錄項目不得洩漏事實 ID 或標題');
    }
  }
  // 讀完全部檔案後篩選結果應為空
  const trackerAll = createInvestigationTracker(corpus, null, {});
  for (const d of corpus.desksById.values()) if (d.lock) trackerAll.tryUnlockDesk(d.deskId, d.lock.code);
  for (const fid of corpus.filesById.keys()) trackerAll.markFileRead(fid);
  assert.equal(buildPuzzleDeskDirectoryEntries(corpus, trackerAll, { onlyUnsolvedRelated: true }).length, 0);
  // 解鎖 #103 並讀完後，F12 的「部分線索被鎖住」應消失
  const d103 = corpus.desksById.get(103);
  trackerE.tryUnlockDesk(103, d103.lock.code);
  for (const f of d103.files) trackerE.markFileRead(f.id);
  const h12After = computeFactClueHints(corpus, trackerE).get('F12');
  console.log(`- 解鎖 #103 並讀完後：F12 已解鎖=${h12After.unlocked}，部分線索被鎖住=${h12After.hasLockedClues}`);
  assert.equal(h12After.hasLockedClues, false);

  console.log('\nPASS: 場景 A、B、C、D、E 全數通過！');
  console.log('================================================================================');
}

main();
