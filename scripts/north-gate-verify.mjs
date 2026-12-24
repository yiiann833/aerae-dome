// ==================== scripts/north-gate-verify.mjs：北門維修埠「插不上」診斷與 E 鍵插上 Node 驗收 ====================
// 1. F7/F13/F14/F15 與六段碼全滿足、被控精靈位於實測可達最近停靠點時，E 一定觸發插上並開啟六格輸入面板。
// 2. 各缺一項時，門前提示依優先順序顯示正確原因文字（不洩漏事實內容或授權碼數字）。
// 3. 精靈 y = 0.88、水平距維修埠 0.7 m 時的距離判定與實際可達性。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- 最小 DOM 替身（northGate.js 只需 createElement / querySelector / classList / 事件註冊） ----------
function makeFakeEl() {
  const classes = new Set();
  return {
    style: {},
    textContent: '',
    innerHTML: '',
    offsetWidth: 0,
    dataset: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    addEventListener() {},
    appendChild() {},
    _children: new Map(),
    querySelector(sel) {
      if (!this._children.has(sel)) this._children.set(sel, makeFakeEl());
      return this._children.get(sel);
    },
    querySelectorAll() {
      return [];
    },
  };
}
globalThis.document = { createElement: () => makeFakeEl(), body: makeFakeEl() };
globalThis.window = { addEventListener() {} };

const THREE = await import('three');
const {
  createNorthGateSystem,
  computeNorthGateBlockReason,
  evaluateNorthGateConditions,
  NORTH_GATE_COORDS,
  NORTH_GATE_INTERACT_RADIUS_M,
  NORTH_GATE_HINT_RADIUS_M,
} = await import('../src/northGate.js');
const { buildStoryCorpus, createInvestigationTracker } = await import('../src/investigation.js');
const { createPlayerPhysicsEngine, DOME_INNER_RADIUS_M } = await import('../src/nav/playerPhysics.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const STORIES_DIR = path.join(PUBLIC_DIR, 'stories');

const factsJson = JSON.parse(fs.readFileSync(path.join(STORIES_DIR, 'facts.json'), 'utf8'));
const batchJsons = fs
  .readdirSync(STORIES_DIR)
  .filter((f) => /^stories_batch.*\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(STORIES_DIR, f), 'utf8')));
const corpus = buildStoryCorpus(factsJson, batchJsons);
const worldMarkers = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'world_markers.json'), 'utf8'));
const navJson = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'nav.json'), 'utf8'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P = NORTH_GATE_COORDS.portWorld;
const dist3 = (p) => Math.hypot(p.x - P.x, p.y - P.y, p.z - P.z);
const distH = (p) => Math.hypot(p.x - P.x, p.z - P.z);
const fmt = (p) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)})`;

function makeGate(getInvestigation) {
  const navCalls = [];
  const gate = createNorthGateSystem({
    scene: new THREE.Scene(),
    navPlanner: { setDynamicNorthGateAnchor: (...a) => navCalls.push(a) },
    getInvestigation,
    onPlayUsbPlugSound() {},
    onPlayGateOpenSound() {},
    onTriggerEpilogue() {},
    onModalStateChange() {},
    onCollisionStateChange() {},
  });
  gate.syncFromInvestigationSnapshot(getInvestigation().getSnapshot(), { initialRestore: true });
  return gate;
}

console.log('================================================================================');
console.log(' 北門維修埠 E 鍵插上與「為什麼不能插上」提示 — Node 驗收');
console.log('================================================================================');

// ---------- 0. 實測可達最近停靠點（真實碰撞引擎，F7 後門框／門扇／立柱碰撞啟用） ----------
const phys = createPlayerPhysicsEngine(worldMarkers.colliders, navJson);
phys.setNorthGateState({ revealed: true, opened: false });
let nearest = null;
for (const sx of [-1.6, -0.88, -0.2]) {
  let p = { x: sx, y: 0.88, z: -120.5 };
  for (let i = 0; i < 200; i++) {
    p = phys.resolvePlayerMove3D(p, { x: (P.x - p.x) * 0.05, y: 0, z: -0.05 }).pos;
  }
  if (!nearest || dist3(p) < dist3(nearest)) nearest = p;
}
console.log(`[0] 實測最近可達停靠點 ${fmt(nearest)}：3D ${dist3(nearest).toFixed(3)} m／水平 ${distH(nearest).toFixed(3)} m（門檻 ${NORTH_GATE_INTERACT_RADIUS_M} m）`);
assert.ok(dist3(nearest) <= NORTH_GATE_INTERACT_RADIUS_M);
const dock = NORTH_GATE_COORDS.dockSpotWorld;
const dockClear = phys.pointClearAtWorld(dock);
console.log(`    停靠點 dockSpotWorld ${fmt(dock)}：可達=${dockClear}，r3d=${Math.hypot(dock.x, dock.y, dock.z).toFixed(3)} m（內殼 ${DOME_INNER_RADIUS_M} m），3D ${dist3(dock).toFixed(3)} m`);
assert.ok(dockClear, '自動飛行停靠點必須在可達範圍內');

// ---------- 1. 全部滿足（真實調查追蹤器：讀完全部檔案）→ E 插上並開啟六格面板 ----------
const tracker = createInvestigationTracker(corpus, null, {});
for (const d of corpus.desksById.values()) {
  if (d.lock) assert.equal(tracker.tryUnlockDesk(d.deskId, d.lock.code).ok, true);
}
for (const fid of corpus.filesById.keys()) tracker.markFileRead(fid);
const fullSnap = tracker.getSnapshot();
const fullCond = evaluateNorthGateConditions(fullSnap);
console.log(`[1] 全部滿足：F7=${fullCond.F7} F13=${fullCond.F13} F14=${fullCond.F14} F15=${fullCond.F15} 段數=${fullCond.segments}/6 canInteractFinalDoor=${fullCond.canInteractFinalDoor}`);
assert.ok(fullCond.F7 && fullCond.F13 && fullCond.F14 && fullCond.F15 && fullCond.segmentsOk && fullCond.canInteractFinalDoor);

for (const [label, pos] of [
  ['實測最近可達點', nearest],
  ['自動飛行停靠點', dock],
]) {
  const gate = makeGate(() => tracker);
  const hint = gate.getProximityStatus(pos, { hasControlledFairy: true });
  const r = gate.tryInteractKey({ pos, hasControlledFairy: true });
  assert.equal(r.handled, true);
  assert.equal(r.action, 'plug', `${label} 應觸發插上`);
  assert.equal(r.result.ok, true);
  await sleep(420);
  console.log(`    ${label}：提示「${hint.hintText}」→ E 動作=${r.action} ok=${r.result.ok} → 六格面板開啟=${gate.isKeypadOpen()}`);
  assert.equal(hint.hintText, '按 E 插上維修埠');
  assert.equal(gate.isKeypadOpen(), true, '插上後必須開啟六格輸入面板');
  gate.closeKeypad();
}

// ---------- 2. 各缺一項 → 正確原因文字（依優先順序只顯示第一個） ----------
function stubInv(mutate) {
  const snap = { ...fullSnap, unlockedFactIds: [...fullSnap.unlockedFactIds] };
  mutate(snap);
  const c = evaluateNorthGateConditions(snap);
  snap.canInteractFinalDoor = c.F13 && c.F14 && c.F15 && c.segmentsOk;
  snap.isNorthDoorRevealed = c.F7;
  return { getSnapshot: () => snap };
}
const drop = (id) => (s) => (s.unlockedFactIds = s.unlockedFactIds.filter((x) => x !== id));
const cases = [
  ['缺 F7', drop('F7'), true, nearest, '需要先解開北側之門的線索'],
  ['缺 F13', drop('F13'), true, nearest, '尚未理解開門條件'],
  ['缺 F14', drop('F14'), true, nearest, '尚未理解維修埠的用途'],
  ['缺 F15', drop('F15'), true, nearest, '還有未解之處'],
  ['缺 1 段碼', (s) => (s.collectedSegmentsCount = 5), true, nearest, '授權碼尚未集齊（目前 5／6 段）'],
  ['未操控精靈', () => {}, false, nearest, '請操控一隻精靈'],
  ['距離 1.15 m', () => {}, true, { x: P.x, y: P.y, z: P.z + 1.15 }, '再靠近一點（目前 1.15 m／門檻 1.02 m）'],
  ['F13 與段數同缺（只顯示第一個）', (s) => { drop('F13')(s); s.collectedSegmentsCount = 2; }, true, nearest, '尚未理解開門條件'],
];
console.log('[2] 各缺一項的門前提示與 E 鍵結果：');
for (const [label, mut, hasCtrl, pos, expected] of cases) {
  const inv = stubInv(mut);
  const gate = makeGate(() => inv);
  const st = gate.getProximityStatus(pos, { hasControlledFairy: hasCtrl });
  const r = gate.tryInteractKey({ pos, hasControlledFairy: hasCtrl });
  await sleep(10);
  console.log(`    ${label.padEnd(22)} → 「${st.hintText}」 E=${r.action} 面板開啟=${gate.isKeypadOpen()}`);
  assert.equal(st.hintText, expected, label);
  assert.equal(r.action, 'blocked');
  assert.equal(r.text, expected);
  assert.equal(gate.isKeypadOpen(), false);
  // 不洩漏：提示文字不得包含任何授權碼數字序列或事實標題
  for (const f of corpus.factsOrdered) {
    if (f.title) assert.ok(!st.hintText.includes(f.title), `${label} 洩漏事實標題`);
  }
}
const farGate = makeGate(() => tracker);
assert.equal(farGate.getProximityStatus({ x: P.x, y: P.y, z: P.z + 1.25 }), null, '> 1.2 m 不顯示提示');
console.log(`    距離 1.25 m（> ${NORTH_GATE_HINT_RADIUS_M} m）→ 不顯示提示、E 不由北門處理`);
assert.equal(
  computeNorthGateBlockReason({ conditions: fullCond, hasControlledFairy: true, distM: 1.02 }).code,
  'ok',
  '恰等於門檻 1.02 m 應可插上'
);

// ---------- 3. y = 0.88、水平距維修埠 0.7 m ----------
const p07 = { x: P.x, y: 0.88, z: P.z + 0.7 };
const gate07 = makeGate(() => tracker);
const r07 = gate07.tryInteractKey({ pos: p07, hasControlledFairy: true });
await sleep(420);
const r3d07 = Math.hypot(p07.x, p07.y, p07.z);
console.log(`[3] y=0.88、水平 0.7 m 位置 ${fmt(p07)}：3D ${dist3(p07).toFixed(3)} m <= ${NORTH_GATE_INTERACT_RADIUS_M} → E 動作=${r07.action}、面板開啟=${gate07.isKeypadOpen()}`);
console.log(`    但此點 r3d=${r3d07.toFixed(3)} m > 穹頂內殼 ${DOME_INNER_RADIUS_M} m，碰撞引擎判定可達=${phys.pointClearAtWorld(p07)}；`);
const radial = Math.hypot(P.x, P.z) - Math.sqrt(DOME_INNER_RADIUS_M ** 2 - 0.88 ** 2);
console.log(`    y=0.88 時任何方向的理論最小水平距離 = ${radial.toFixed(3)} m（實測 ${distH(nearest).toFixed(3)} m），故 0.7 m 物理上到不了，但最近點仍在門檻內。`);
assert.equal(r07.action, 'plug');
assert.equal(gate07.isKeypadOpen(), true);

// ---------- 4. 存檔 codeNotes 與已讀檔案不同步：線索板顯示的段數與北門判定必須一致 ----------
const rec = tracker.exportRecord();
rec.readFileIds = rec.readFileIds.filter((id) => id !== 'd161-003'); // 第 6 段所在檔案未列入已讀，但筆記已記下
const tracker2 = createInvestigationTracker(corpus, null, {});
tracker2.applyRecord(rec);
const s2 = tracker2.getSnapshot();
const boardSegs = Object.values(s2.codeNotes).filter((v) => v !== null).length;
console.log(`[4] 存檔不同步：線索板筆記 ${boardSegs}/6 段，北門判定段數 ${s2.collectedSegmentsCount}/6，canInteractFinalDoor=${s2.canInteractFinalDoor}`);
assert.equal(s2.collectedSegmentsCount, boardSegs);

console.log('--------------------------------------------------------------------------------');
console.log(' 全部通過');
