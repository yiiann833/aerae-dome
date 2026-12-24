// ==================== src/worldAuthority.js：「世界由誰運算」統一權威介面與本機實作 ====================
// 設計目的：
// - 將「世界狀態查詢、模擬步進、玩家操控指令、事件訂閱、存檔與讀檔」封裝為單一權威介面（WorldAuthority）。
// - 目前由 LocalWorldAuthority 在瀏覽器或 Node 本地執行模擬；未來若改由遠端伺服器運算，
//   main.js、simGui.js、storyReader.js 與 fairyManager 皆無需改動內部呼叫方式。
// - 嚴格不包含任何網路連線程式碼（無 WebSocket / WebRTC / 遠端 API）。

import {
  createSimulation,
  SIM_SCALE_PRESETS,
  FIXED_SIM_STEP_SEC,
  CONFIG as SIM_CONFIG,
  WORLD_DISTANCE_SCALE,
  WORLD_DISTANCE_SCALE_MIN,
  WORLD_DISTANCE_SCALE_MAX,
  DEFAULT_USE_NAVIGATION,
  FLOOR_CRUISE_OFFSET_M,
  MAX_COLD_ASTAR_PER_FRAME,
  DEFAULT_BEHAVIOR_DIVERSITY,
  mapUsbStateToManagerState,
} from './sim/index.js';
import {
  SAVE_SCHEMA_VERSION,
  migrateSaveRecord,
  readLocalSaveFromIDB,
  writeLocalSaveToIDB,
  clearLocalSaveFromIDB,
} from './storage.js';

export {
  SIM_SCALE_PRESETS,
  FIXED_SIM_STEP_SEC,
  SIM_CONFIG,
  WORLD_DISTANCE_SCALE,
  WORLD_DISTANCE_SCALE_MIN,
  WORLD_DISTANCE_SCALE_MAX,
  DEFAULT_USE_NAVIGATION,
  FLOOR_CRUISE_OFFSET_M,
  MAX_COLD_ASTAR_PER_FRAME,
  DEFAULT_BEHAVIOR_DIVERSITY,
  mapUsbStateToManagerState,
  SAVE_SCHEMA_VERSION,
};

/**
 * 建立本機世界權威實例（LocalWorldAuthority）
 */
export function createLocalWorldAuthority(initOptions = {}) {
  const sim = createSimulation(initOptions);

  // 已發現桌機故事檔案集合（隨權威狀態統一管理與存讀檔）
  const discoveredFileIds = new Set();
  const discoveryListeners = new Set();
  let lastSavedMeta = null;

  function notifyDiscoveryChanged() {
    const snap = getDiscoveryProgress();
    for (const cb of discoveryListeners) {
      try {
        cb(snap);
      } catch (_) {}
    }
  }

  function inferFloorFromFileId(fileId, deskFloorLookup = null) {
    // 檔案 id 格式為 d<deskId>-001
    const m = /^d(\d+)-/.exec(String(fileId));
    if (!m) return 1;
    const deskId = Number(m[1]);
    if (deskFloorLookup && deskFloorLookup.has(deskId)) {
      return deskFloorLookup.get(deskId);
    }
    return Math.floor(((deskId - 1) % 32) / 8) + 1;
  }

  function getDiscoveryProgress(totalFiles = 576, perFloorTotal = 144) {
    const byFloor = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const fid of discoveredFileIds) {
      const fl = inferFloorFromFileId(fid);
      if (byFloor[fl] !== undefined) byFloor[fl] += 1;
    }
    return {
      discoveredCount: discoveredFileIds.size,
      totalFiles,
      byFloor: {
        1: { discovered: byFloor[1], total: perFloorTotal },
        2: { discovered: byFloor[2], total: perFloorTotal },
        3: { discovered: byFloor[3], total: perFloorTotal },
        4: { discovered: byFloor[4], total: perFloorTotal },
      },
    };
  }

  function markStoryFileDiscovered(fileId) {
    if (!fileId || typeof fileId !== 'string') return false;
    if (discoveredFileIds.has(fileId)) return false;
    discoveredFileIds.add(fileId);
    notifyDiscoveryChanged();
    return true;
  }

  function buildFullSavePayload(extraContext = {}) {
    return {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAtIso: new Date().toISOString(),
      savedAtMs: Date.now(),
      simSnapshot: sim.serialize(),
      discoveredFileIds: Array.from(discoveredFileIds),
      controlledFairyId:
        extraContext.controlledFairyId !== undefined
          ? extraContext.controlledFairyId
          : sim.getControlledFairyId(),
      pilotViewMode: extraContext.pilotViewMode || 'third_person',
      markedDeskId: extraContext.markedDeskId ?? null,
      settings: extraContext.settings ? { ...extraContext.settings } : {},
    };
  }

  function applyFullSavePayload(rawPayload) {
    const valid = migrateSaveRecord(rawPayload);
    sim.deserialize(valid.simSnapshot);
    discoveredFileIds.clear();
    for (const fid of valid.discoveredFileIds) {
      discoveredFileIds.add(fid);
    }
    notifyDiscoveryChanged();
    lastSavedMeta = {
      savedAtIso: valid.savedAtIso,
      savedAtMs: valid.savedAtMs,
    };
    return valid;
  }

  const authority = {
    mode: 'local',

    // 1. 世界狀態查詢與模擬推進
    stepSimulation: (realDtSec) => sim.stepSimulation(realDtSec),
    stepFixedTicks: (tickCount) => sim.stepFixedTicks(tickCount),
    getState: () => sim.getState(),
    getFairyDetail: (fairyId) => sim.getFairyDetail(fairyId),
    getDeskDetail: (deskId) => sim.getDeskDetail(deskId),
    getFairyMemoryLog: (fairyId) => sim.getFairyMemoryLog(fairyId),
    getDayNightAt: () => sim.getDayNightAt(),
    getNavigationTelemetry: () => sim.getNavigationTelemetry(),
    getDiversityTelemetry: () => sim.getDiversityTelemetry(),
    clearDwellHeatmap: () => sim.clearDwellHeatmap(),
    clearAccumulator: () => sim.clearAccumulator(),

    // 2. 時間、速度與重設控制
    setSpeedMultiplier: (mult) => sim.setSpeedMultiplier(mult),
    getSpeedMultiplier: () => sim.getSpeedMultiplier(),
    setPaused: (flag) => sim.setPaused(flag),
    isPaused: () => sim.isPaused(),
    setUseNavigation: (flag) => sim.setUseNavigation(flag),
    isNavigationEnabled: () => sim.isNavigationEnabled(),
    resetSimulation: (opts) => sim.resetSimulation(opts),

    // 3. 送出玩家操控輸入、多人預留控制權介面與查詢操控狀態
    setController: (fairyId, playerId = 'local') => sim.setController(fairyId, playerId),
    releaseController: (fairyId) => sim.releaseController(fairyId),
    getController: (fairyId) => sim.getController(fairyId),
    spawnAndControlFairy: (refPos, playerId = 'local') => sim.spawnAndControlFairy(refPos, playerId),
    findNearestLivingFairyId: (refPos, excludeId = null) => sim.findNearestLivingFairyId(refPos, excludeId),
    setPuzzleMode: (enabled) => sim.setPuzzleMode(enabled),
    isPuzzleModeEnabled: () => sim.isPuzzleModeEnabled(),
    setPuzzleSpeedMultiplier: (mult) => sim.setPuzzleSpeedMultiplier(mult),
    getPuzzleSpeedMultiplier: () => sim.getPuzzleSpeedMultiplier(),
    startControlledAutoFlyToDesk: (deskId) => sim.startControlledAutoFlyToDesk(deskId),
    startControlledAutoFlyToNorthGate: () => sim.startControlledAutoFlyToNorthGate(),
    cancelControlledAutoFly: () => sim.cancelControlledAutoFly(),
    isControlledAutoFlyActive: () => sim.isControlledAutoFlyActive(),
    getControlledAutoFlyInfo: () => sim.getControlledAutoFlyInfo(),
    handOffControlledToAiGoingHome: (fairyId) => sim.handOffControlledToAiGoingHome(fairyId),
    setControlledFairy: (fairyId) => sim.setControlledFairy(fairyId),
    getControlledFairyId: () => sim.getControlledFairyId(),
    setNorthGateCollisionState: (st) => sim.setNorthGateCollisionState(st),
    resolveCameraPosition3D: (tgt, des, opts) => sim.resolveCameraPosition3D(tgt, des, opts),
    setPlayerMoveInput: (input) => sim.setPlayerMoveInput(input),
    sendPlayerInput: (input) => sim.setPlayerMoveInput(input),
    triggerControlledUsbInteract: () => sim.triggerControlledUsbInteract(),
    startControlledAutoReturn: () => sim.startControlledAutoReturn(),
    cancelControlledAutoReturn: () => sim.cancelControlledAutoReturn(),
    isControlledAutoReturnActive: () => sim.isControlledAutoReturnActive(),
    setAutoReturnAssistEnabled: (flag) => sim.setAutoReturnAssistEnabled(flag),
    isAutoReturnAssistEnabled: () => sim.isAutoReturnAssistEnabled(),
    getPlayerControlStatus: () => sim.getPlayerControlStatus(),
    getPlayerCollisionPerfStats: () => sim.getPlayerCollisionPerfStats(),
    acknowledgeControlledDeathNotice: () => sim.acknowledgeControlledDeathNotice(),
    pickAnotherLivingFairyId: (excludeId) => sim.pickAnotherLivingFairyId(excludeId),

    // 4. 事件訂閱
    subscribeEvents: (cb) => sim.onEvent(cb),
    onEvent: (cb) => sim.onEvent(cb),
    drainEvents: () => sim.drainEvents(),
    getRecentEvents: () => sim.getRecentEvents(),

    // 5. 桌機故事探索進度管理
    isStoryFileDiscovered: (fileId) => discoveredFileIds.has(fileId),
    markStoryFileDiscovered,
    getDiscoveredFileIds: () => Array.from(discoveredFileIds),
    clearDiscoveredFiles: () => {
      discoveredFileIds.clear();
      notifyDiscoveryChanged();
    },
    getDiscoveryProgress,
    onDiscoveryChange: (cb) => {
      if (typeof cb === 'function') discoveryListeners.add(cb);
      return () => discoveryListeners.delete(cb);
    },

    // 6. 存檔與讀檔（記憶體快照、IndexedDB 本機存檔、JSON 匯出入）
    serialize: () => sim.serialize(),
    deserialize: (snap) => sim.deserialize(snap),
    buildSavePayload: buildFullSavePayload,
    applySavePayload: applyFullSavePayload,
    async checkLocalSave() {
      return await readLocalSaveFromIDB();
    },
    async saveToLocal(extraContext = {}) {
      const payload = buildFullSavePayload(extraContext);
      const saved = await writeLocalSaveToIDB(payload);
      lastSavedMeta = { savedAtIso: saved.savedAtIso, savedAtMs: saved.savedAtMs };
      return saved;
    },
    async clearLocalSave() {
      lastSavedMeta = null;
      return await clearLocalSaveFromIDB();
    },
    getLastSavedMeta: () => (lastSavedMeta ? { ...lastSavedMeta } : null),

    // 7. 除錯操作轉發
    triggerDeskFault: (deskId) => sim.triggerDeskFault(deskId),
    triggerDeskDestroyed: (deskId) => sim.triggerDeskDestroyed(deskId),
    triggerDeskRestored: (deskId) => sim.triggerDeskRestored(deskId),
    forceKillFairy: (fairyId) => sim.forceKillFairy(fairyId),
    forceReproduction: (fairyId) => sim.forceReproduction(fairyId),
    setForceNextMutation: (flag) => sim.setForceNextMutation(flag),
    resolveDeskLegacyDecision: (deskId, act) => sim.resolveDeskLegacyDecision(deskId, act),
  };

  return authority;
}
