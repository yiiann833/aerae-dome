// ==================== scripts/stories-check.mjs：v2 故事／線索批次動態完整性驗證腳本 ====================
// 執行方式：npm run stories:check
// 功能：
// 1. 自動掃描 public/stories/ 內所有 stories_batch*.json（不寫死檔名或預期數量），並同步更新 public/stories/stories_index.json。
// 2. 支援 meta.batch 為數字或字串（如 "1F2"、"2F2"）。
// 3. 嚴格檢查並印出實際統計值：
//    - 桌號 deskId 全域不重複（1..192 整數）
//    - 每桌恰好 4 檔
//    - 檔案 id 全域唯一，且 id 前綴與桌號一致（例如桌號 33 必須為 "d33-..."）
//    - 所有 links 指向存在的目標檔案（且 deskId 與目標檔案所在桌一致）
//    - 所有 clue.unlocks 與 clue.supports 引用的事實 ID 皆存在於 facts.json
//    - 驗證 codeFragment 段號與數值合法

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORIES_DIR = path.resolve(__dirname, '../public/stories');
const FACTS_PATH = path.join(STORIES_DIR, 'facts.json');
const INDEX_PATH = path.join(STORIES_DIR, 'stories_index.json');

const VALID_FILE_TYPES = new Set(['note', 'mail', 'diary', 'log', 'photo']);
const FILES_PER_DESK_EXPECTED = 4;

function main() {
  const errors = [];

  if (!fs.existsSync(FACTS_PATH)) {
    console.error(`[ERROR] 找不到 facts.json: public/stories/facts.json`);
    process.exit(1);
  }

  let factsJson = null;
  try {
    factsJson = JSON.parse(fs.readFileSync(FACTS_PATH, 'utf8'));
  } catch (err) {
    console.error(`[ERROR] public/stories/facts.json JSON 解析失敗: ${err.message}`);
    process.exit(1);
  }

  const factIdMap = new Map();
  if (!Array.isArray(factsJson.facts) || factsJson.facts.length === 0) {
    errors.push(`facts.json: facts 陣列為空或缺失`);
  } else {
    for (let i = 0; i < factsJson.facts.length; i++) {
      const f = factsJson.facts[i];
      const loc = `facts.json -> facts[${i}]`;
      if (!f || typeof f.id !== 'string' || !f.id.trim()) {
        errors.push(`${loc}: 缺少有效 id`);
        continue;
      }
      if (factIdMap.has(f.id)) {
        errors.push(`${loc}: 重複的事實 id "${f.id}"`);
      }
      factIdMap.set(f.id, f);
    }
  }

  // 檢查 facts.json -> rules.truthUnlock 引用的事實 ID 是否皆存在
  const truthUnlock = factsJson?.rules?.truthUnlock;
  if (truthUnlock) {
    for (const fid of truthUnlock.requiresAnyOf || []) {
      if (!factIdMap.has(fid)) errors.push(`facts.json -> rules.truthUnlock.requiresAnyOf: 不存在的事實 "${fid}"`);
    }
    for (const fid of truthUnlock.requiresAll || []) {
      if (!factIdMap.has(fid)) errors.push(`facts.json -> rules.truthUnlock.requiresAll: 不存在的事實 "${fid}"`);
    }
    if (truthUnlock.unlocks && !factIdMap.has(truthUnlock.unlocks)) {
      errors.push(`facts.json -> rules.truthUnlock.unlocks: 不存在的事實 "${truthUnlock.unlocks}"`);
    }
  }

  // 動態掃描所有 stories_batch*.json 並自然排序
  const allEntries = fs.existsSync(STORIES_DIR) ? fs.readdirSync(STORIES_DIR) : [];
  const batchFiles = allEntries
    .filter((name) => /^stories_batch.*\.json$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  if (batchFiles.length === 0) {
    errors.push(`public/stories/: 未找到任何 stories_batch*.json 檔案`);
  }

  // 同步更新 stories_index.json 供前端動態載入
  const indexPayload = {
    version: 1,
    facts: 'stories/facts.json',
    batches: batchFiles.map((name) => `stories/${name}`),
  };
  const nextIndexText = `${JSON.stringify(indexPayload, null, 2)}\n`;
  const prevIndexText = fs.existsSync(INDEX_PATH) ? fs.readFileSync(INDEX_PATH, 'utf8') : '';
  if (prevIndexText !== nextIndexText) {
    fs.writeFileSync(INDEX_PATH, nextIndexText, 'utf8');
  }

  const seenDeskIds = new Map(); // deskId -> location string
  const seenFileIds = new Map(); // fileId -> { deskId, loc }
  const pendingLinks = [];
  const typeCounts = { note: 0, mail: 0, diary: 0, log: 0, photo: 0 };
  const codeSegmentsSeen = new Map(); // segment -> { value, fileId, loc }
  const lockedDesks = [];
  const batchStats = [];
  let totalBytes = 0;
  let totalGzipBytes = 0;

  for (const fileName of batchFiles) {
    const fullPath = path.join(STORIES_DIR, fileName);
    const rawBuf = fs.readFileSync(fullPath);
    const gzBuf = zlib.gzipSync(rawBuf);
    totalBytes += rawBuf.length;
    totalGzipBytes += gzBuf.length;

    let parsed = null;
    try {
      parsed = JSON.parse(rawBuf.toString('utf8'));
    } catch (err) {
      errors.push(`${fileName}: JSON 解析失敗 (${err.message})`);
      continue;
    }

    if (parsed.version !== 2) {
      errors.push(`${fileName}: version 應為 2，實際為 ${parsed.version}`);
    }

    // meta.batch 接受數字或非空字串（例如 1..6 或 "1F2".."6F2"）
    const batchIdVal = parsed.meta?.batch;
    const validBatchId =
      (typeof batchIdVal === 'number' && Number.isFinite(batchIdVal)) ||
      (typeof batchIdVal === 'string' && batchIdVal.trim().length > 0);
    if (!validBatchId) {
      errors.push(`${fileName} -> meta.batch: 必須為數字或非空字串，實際為 ${JSON.stringify(batchIdVal)}`);
    }

    if (!Array.isArray(parsed.desks)) {
      errors.push(`${fileName}: 缺少 desks 陣列`);
      continue;
    }

    const rangeMin = Array.isArray(parsed.meta?.deskRange) ? Number(parsed.meta.deskRange[0]) : null;
    const rangeMax = Array.isArray(parsed.meta?.deskRange) ? Number(parsed.meta.deskRange[1]) : null;

    let batchFileCount = 0;
    for (let di = 0; di < parsed.desks.length; di++) {
      const desk = parsed.desks[di];
      const dLoc = `${fileName} -> desks[${di}] (deskId=${desk?.deskId})`;
      const deskId = Number(desk?.deskId);

      if (!Number.isInteger(deskId) || deskId < 1 || deskId > 192) {
        errors.push(`${dLoc}: 非法 deskId (${desk?.deskId})`);
        continue;
      }
      if (Number.isInteger(rangeMin) && Number.isInteger(rangeMax)) {
        if (deskId < rangeMin || deskId > rangeMax) {
          errors.push(`${dLoc}: deskId=${deskId} 超出該檔 meta.deskRange [${rangeMin}, ${rangeMax}]`);
        }
      }
      if (seenDeskIds.has(deskId)) {
        errors.push(`${dLoc}: 桌號 deskId=${deskId} 重複定義（先前已出現在 ${seenDeskIds.get(deskId)}）`);
      } else {
        seenDeskIds.set(deskId, dLoc);
      }

      if (!desk.owner || typeof desk.owner.name !== 'string' || !desk.owner.name.trim()) {
        errors.push(`${dLoc}: 缺少 owner.name`);
      }
      if (!desk.owner || typeof desk.owner.role !== 'string' || !desk.owner.role.trim()) {
        errors.push(`${dLoc}: 缺少 owner.role`);
      }

      if (desk.lock !== undefined) {
        if (!desk.lock || typeof desk.lock.code !== 'string' || !desk.lock.code.trim()) {
          errors.push(`${dLoc} -> lock: 缺少有效 lock.code`);
        }
        if (!desk.lock || typeof desk.lock.hint !== 'string' || !desk.lock.hint.trim()) {
          errors.push(`${dLoc} -> lock: 缺少有效 lock.hint`);
        }
        lockedDesks.push({ deskId, code: desk.lock?.code, hint: desk.lock?.hint });
      }

      if (!Array.isArray(desk.files)) {
        errors.push(`${dLoc}: 缺少 files 陣列`);
        continue;
      }
      if (desk.files.length !== FILES_PER_DESK_EXPECTED) {
        errors.push(
          `${dLoc}: 每桌應恰好 ${FILES_PER_DESK_EXPECTED} 檔，實際為 ${desk.files.length} 檔`
        );
      }

      const expectedPrefix = `d${deskId}-`;
      for (let fi = 0; fi < desk.files.length; fi++) {
        const f = desk.files[fi];
        const fLoc = `${fileName} -> deskId=${deskId} -> files[${fi}] (id=${f?.id})`;
        batchFileCount += 1;

        if (!f.id || typeof f.id !== 'string') {
          errors.push(`${fLoc}: 缺少字串 id`);
        } else {
          if (!f.id.startsWith(expectedPrefix)) {
            errors.push(
              `${fLoc}: 檔案 id "${f.id}" 前綴與桌號不一致（預期以 "${expectedPrefix}" 開頭）`
            );
          }
          if (seenFileIds.has(f.id)) {
            errors.push(`${fLoc}: 檔案 id "${f.id}" 重複（先前已出現在 ${seenFileIds.get(f.id).loc}）`);
          } else {
            seenFileIds.set(f.id, { deskId, loc: fLoc });
          }
        }

        if (!VALID_FILE_TYPES.has(f.type)) {
          errors.push(`${fLoc}: 非法檔案 type "${f.type}"`);
        } else {
          typeCounts[f.type] += 1;
        }

        for (const reqKey of ['name', 'date', 'title', 'body']) {
          if (typeof f[reqKey] !== 'string' || f[reqKey].trim().length === 0) {
            errors.push(`${fLoc}: 欄位 ${reqKey} 缺失或為空字串`);
          }
        }

        if (f.links !== undefined) {
          if (!Array.isArray(f.links)) {
            errors.push(`${fLoc} -> links: 必須為陣列`);
          } else {
            for (let li = 0; li < f.links.length; li++) {
              const lk = f.links[li];
              pendingLinks.push({
                fromLoc: `${fLoc} -> links[${li}]`,
                fromFileId: f.id,
                targetDeskId: lk?.deskId,
                targetFileId: lk?.fileId,
              });
            }
          }
        }

        if (!f.clue || typeof f.clue !== 'object') {
          errors.push(`${fLoc}: 缺少 clue 物件`);
        } else {
          const unlocks = f.clue.unlocks;
          const supports = f.clue.supports;
          const topics = f.clue.topics;

          if (!Array.isArray(unlocks)) {
            errors.push(`${fLoc} -> clue.unlocks: 必須為陣列`);
          } else {
            for (const fid of unlocks) {
              if (!factIdMap.has(fid)) {
                errors.push(`${fLoc} -> clue.unlocks: 引用不存在的事實 "${fid}"`);
              }
            }
          }

          if (!Array.isArray(supports)) {
            errors.push(`${fLoc} -> clue.supports: 必須為陣列`);
          } else {
            for (const fid of supports) {
              if (!factIdMap.has(fid)) {
                errors.push(`${fLoc} -> clue.supports: 引用不存在的事實 "${fid}"`);
              }
            }
          }

          if (!Array.isArray(topics)) {
            errors.push(`${fLoc} -> clue.topics: 必須為陣列`);
          } else {
            for (const tp of topics) {
              if (typeof tp !== 'string' || !tp.trim()) {
                errors.push(`${fLoc} -> clue.topics: 含無效字串`);
              }
            }
          }

          if (f.clue.codeFragment !== undefined) {
            const cf = f.clue.codeFragment;
            const seg = Number(cf?.segment);
            const val = String(cf?.value ?? '');
            if (!Number.isInteger(seg) || seg < 1 || seg > 6 || !/^\d$/.test(val)) {
              errors.push(`${fLoc} -> clue.codeFragment: 無效段號或數值 (${JSON.stringify(cf)})`);
            } else {
              const expectedVal = factsJson.rules?.authCode?.[String(seg)];
              if (expectedVal !== undefined && expectedVal !== val) {
                errors.push(
                  `${fLoc} -> clue.codeFragment: 第 ${seg} 段值 "${val}" 與 facts.json (${expectedVal}) 不符`
                );
              }
              codeSegmentsSeen.set(seg, { value: val, fileId: f.id, loc: fLoc });
            }
          }
        }
      }
    }

    batchStats.push({
      file: fileName,
      batch: parsed.meta?.batch,
      floor: parsed.meta?.floor ?? null,
      desks: parsed.desks.length,
      files: batchFileCount,
      kb: Number((rawBuf.length / 1024).toFixed(2)),
    });
  }

  for (let seg = 1; seg <= 6; seg++) {
    if (!codeSegmentsSeen.has(seg)) {
      errors.push(`授權碼缺少第 ${seg} 段 codeFragment`);
    }
  }

  // 檢查所有跨桌機 links 指向的目標是否存在且 deskId 一致
  for (const lk of pendingLinks) {
    const target = seenFileIds.get(lk.targetFileId);
    if (!target) {
      errors.push(
        `${lk.fromLoc} (from ${lk.fromFileId}): links 指向不存在的檔案 fileId="${lk.targetFileId}" (deskId=${lk.targetDeskId})`
      );
    } else if (lk.targetDeskId !== undefined && target.deskId !== Number(lk.targetDeskId)) {
      errors.push(
        `${lk.fromLoc} (from ${lk.fromFileId}): links 指向 fileId="${lk.targetFileId}" 的 deskId=${lk.targetDeskId} 錯誤（該檔案實際位於桌 ${target.deskId}）`
      );
    }
  }

  const summary = {
    batches: batchStats.length,
    desks: seenDeskIds.size,
    files: seenFileIds.size,
    links: pendingLinks.length,
    factsDefined: factIdMap.size,
    lockedDesks: lockedDesks.map((d) => d.deskId),
    codeFragmentsCount: codeSegmentsSeen.size,
    typeCounts,
    totalKB: Number((totalBytes / 1024).toFixed(2)),
    totalGzipKB: Number((totalGzipBytes / 1024).toFixed(2)),
    errorsCount: errors.length,
  };

  console.log('=== stories:check 驗證摘要 ===');
  console.log(
    `實際統計：${summary.batches} 批、${summary.desks} 桌、${summary.files} 檔、${summary.errorsCount} 錯誤（跨桌連結 ${summary.links} 條，總大小 ${summary.totalKB} KB / gzip ${summary.totalGzipKB} KB）`
  );
  console.log(JSON.stringify({ summary, batchStats }, null, 2));

  if (errors.length > 0) {
    console.error('\n[FAILED] 發現以下錯誤：');
    for (const e of errors) {
      console.error(`  - ${e}`);
    }
    process.exit(1);
  }

  console.log(`\nPASS: ${summary.batches} 批、${summary.desks} 桌、${summary.files} 檔、0 錯誤。`);
}

main();
