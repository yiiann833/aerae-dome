// ==================== src/sound.js：Web Audio API 即時合成水晶／玻璃／風鈴聲音引擎 ====================
// 完整移植自 p5 版 sound.js（SoundEngine），保留全部原始音色、五聲音階頻率、濾波、包絡與複音參數，不載入任何音檔。

export const SOUND_CONFIG = {
  // --- 主輸出與防爆音限幅器 ---
  masterVolume: 0.35,                 // 預設總音量（城市安靜基調）
  limiter: {
    thresholdDb: -10,                 // 限幅器門檻 (dB)
    kneeDb: 8,                        // 柔和拐點 (dB)
    ratio: 14,                        // 壓縮比
    attackSec: 0.003,                 // 起音時間 (秒)
    releaseSec: 0.14,                 // 釋放時間 (秒)
  },

  // --- 高音區五聲音階頻率表 (Hz)：多隻精靈同時發聲亦和諧清透、不刺耳 ---
  notes: {
    C6: 1046.50,
    D6: 1174.66,
    E6: 1318.51,
    G6: 1567.98,
    A6: 1760.00,
    C7: 2093.00,
    D7: 2349.32,
    E7: 2637.02,
    C8: 4186.01,                      // 供 #10 新生高八度泛音使用
  },

  // --- 立體聲定位、距離衰減與遠處低通濾波（保留原曲線次方與濾波頻率，距離對齊 3D 近級門檻） ---
  spatial: {
    panHalfWidthRatio: 0.48,
    maxPan: 0.88,                     // 最大左右聲道偏移 (-0.88 ~ +0.88)
    nearDistRatio: 0.20,              // 近距離滿清晰度比例（約 1.0m 內維持完整無衰減）
    maxHearDist: 5.375,               // 對齊近級離開門檻 (5.0m × 1.075)；中／遠級精靈不單獨發聲
    rolloffPower: 1.55,               // 距離衰減曲線次方
    nearLowpassHz: 15000,             // 近處低通截止頻率 (Hz，保留完整清脆泛音)
    farLowpassHz: 2100,               // 邊界處低通截止頻率 (Hz，輕微柔化)
  },

  // --- 複音與防重複限制 ---
  limits: {
    maxTransientVoices: 12,           // 同時最多 12 個瞬間音
    maxWingVoices: 8,                 // 同時最多 8 隻近級精靈有翅膀聲
    eventCooldownSec: 0.20,           // 同一種事件音對同一隻精靈／桌機 0.2 秒內不重複
  },

  // --- 1. 翅膀聲（持續，隨速度與拍動節奏） ---
  wing: {
    freqMinHz: 3200,
    freqMaxHz: 4850,
    bandpassQ: 8.5,
    speedForMaxTone: 7.0,
    flyBaseGain: 0.26,
    flyMaxGain: 0.68,
    standbyGainRatio: 0.125,          // mode 'standby' 音量為 'fly' 參考值的 1/8
    standbyCenterHz: 3050,
    smoothTimeSec: 0.040,
  },

  // --- 2. 日照充電微光音（持續，C7 雙微失諧玻璃音） ---
  charge: {
    baseFreqHz: 2093.00,
    detuneHz: 2.8,
    shimmerLfoHz: 0.58,
    shimmerDepth: 0.28,
    maxGain: 0.15,
    refChargeRate: 0.5,
    fadeInTimeConstSec: 0.15,
    fadeOutTimeConstSec: 0.105,
  },

  // --- 3. 插入 USB（PLUGGING_IN：15ms 輕金屬卡扣 + C6/E6/G6/C7 每 60ms 向上水晶音） ---
  plugIn: {
    clickDurationSec: 0.015,
    clickHighpassHz: 4400,
    clickGain: 0.30,
    arpNotes: ['C6', 'E6', 'G6', 'C7'],
    stepIntervalSec: 0.060,
    noteDurationSec: 0.42,
    noteGain: 0.24,
  },

  // --- 4. 休息（RESTING：C6 玻璃呼吸音，4 秒一週期） ---
  rest: {
    freqHz: 1046.50,
    breathPeriodSec: 4.0,
    minGain: 0.016,
    maxGain: 0.082,
    fadeTimeConstSec: 0.18,
  },

  // --- 5. 拔出 USB（UNPLUGGING：輕卡扣 + C7 到 G6 向下短音） ---
  unplug: {
    clickDurationSec: 0.015,
    clickHighpassHz: 4200,
    clickGain: 0.28,
    notes: ['C7', 'G6'],
    stepIntervalSec: 0.065,
    noteDurationSec: 0.32,
    noteGain: 0.23,
  },

  // --- 6. 死亡（7 聲風鈴往下走、間隔漸慢、音量與低通漸暗漸遠、末音餘韻約 3 秒） ---
  death: {
    notes: ['E7', 'D7', 'C7', 'A6', 'G6', 'E6', 'C6'],
    offsetsSec: [0.00, 0.14, 0.31, 0.53, 0.81, 1.16, 1.60],
    durationsSec: [0.48, 0.54, 0.62, 0.72, 0.85, 1.00, 3.05],
    startGain: 0.26,
    endGain: 0.10,
    startLowpassHz: 12000,
    endLowpassHz: 1250,
  },

  // --- 7. 桌機故障（30ms 高頻雜訊 + 2 個快速衰減玻璃泛音，不規則重複 3 次） ---
  deskFault: {
    burstOffsetsSec: [0.00, 0.135, 0.355],
    noiseDurationSec: 0.030,
    noiseBandpassHz: 5600,
    noiseQ: 2.8,
    noiseGain: 0.28,
    glassNotes: ['E7', 'C7'],
    glassDecaySec: 0.14,
    glassGain: 0.21,
  },

  // --- 8. 桌機損毀（短促略粗糙斷裂雜音） ---
  deskDestroyed: {
    durationSec: 0.10,
    bandpassStartHz: 1950,
    bandpassEndHz: 520,
    bandpassQ: 1.6,
    gain: 0.38,
  },

  // --- 9. 羈絆成立（C6 + G6 + C7 和音，延音約 2.5 秒，整個羈絆只播一次） ---
  bond: {
    chordNotes: ['C6', 'G6', 'C7'],
    attackSec: 0.045,
    durationSec: 2.50,
    gains: [0.21, 0.18, 0.15],
  },

  // --- 10. 新生（C7 + 高八度 C8 泛音，短而清約 0.4 秒） ---
  birth: {
    baseNote: 'C7',
    octaveNote: 'C8',
    attackSec: 0.006,
    durationSec: 0.42,
    baseGain: 0.25,
    octaveGain: 0.13,
  },

  demoStepIntervalMs: 1350,
};

// ==================== 內部狀態管理 ====================
const _soundState = {
  ctx: null,
  unlocked: false,
  muted: false,
  masterVolume: SOUND_CONFIG.masterVolume,
  voiceSumGain: null,
  limiterNode: null,
  masterGainNode: null,
  analyserNode: null,
  analyserBuf: null,
  noiseBuffer: null,

  // 3D 相機聆聽者姿態與近級門檻（公尺）
  listenerPos: { x: 0, y: 1.6, z: 10 },
  listenerRight: { x: 1, y: 0, z: 0 },
  listenerFwd: { x: 0, y: 0, z: -1 },
  nearDistanceM: 5.0,
  nearCutoffM: 5.0 * 1.075, // 對齊 fairyManager 近級遲滯離開距離

  // 持續音軌道：Map<id, stateObj>
  wingTracks: new Map(),
  chargeTracks: new Map(),
  restTracks: new Map(),

  // 目前屬於近級的精靈 id 集合（最多 8 隻，中級與遠級不單獨發聲）
  nearFairyIds: new Set(),
  allowedWingIds: new Set(),

  // 損毀桌機與其對應靜音精靈集合（桌機修復後移除即恢復發聲）
  destroyedDeskIds: new Set(),
  mutedFairyIds: new Set(),

  // 瞬間音複音追蹤、同事件 0.2s 冷卻與羈絆單次播放紀錄
  activeTransients: [],
  cooldownMap: new Map(),
  playedBondKeys: new Set(),

  demoTimers: [],
  listenersBound: false,
  suspendedByVisibility: false,
  stateChangeCallbacks: new Set(),
};

function _notifyStateChange() {
  for (const cb of _soundState.stateChangeCallbacks) {
    try {
      cb(getSoundVoiceStats());
    } catch (_) {}
  }
}

export function onSoundStateChange(cb) {
  if (typeof cb === 'function') {
    _soundState.stateChangeCallbacks.add(cb);
  }
  return () => _soundState.stateChangeCallbacks.delete(cb);
}

// ==================== 3D 相機／被操控精靈聆聽者更新與空間衰減計算 ====================
export function updateSoundListener(camera, nearDistanceM = 5.0, overrideListenerPos = null) {
  if (!camera) return;
  const p = overrideListenerPos || camera.position;
  _soundState.listenerPos.x = p.x;
  _soundState.listenerPos.y = p.y;
  _soundState.listenerPos.z = p.z;

  const e = camera.matrixWorld?.elements;
  if (e) {
    const rx = e[0], ry = e[1], rz = e[2];
    const rLen = Math.hypot(rx, ry, rz) || 1;
    _soundState.listenerRight.x = rx / rLen;
    _soundState.listenerRight.y = ry / rLen;
    _soundState.listenerRight.z = rz / rLen;

    const fx = -e[8], fy = -e[9], fz = -e[10];
    const fLen = Math.hypot(fx, fy, fz) || 1;
    _soundState.listenerFwd.x = fx / fLen;
    _soundState.listenerFwd.y = fy / fLen;
    _soundState.listenerFwd.z = fz / fLen;
  }

  const nd = Math.max(0.5, Number(nearDistanceM) || 5.0);
  _soundState.nearDistanceM = nd;
  _soundState.nearCutoffM = nd * 1.075;
}

export function getListenerFrontTestPos(distM = 0.65) {
  return {
    x: _soundState.listenerPos.x + _soundState.listenerFwd.x * distM,
    y: _soundState.listenerPos.y + _soundState.listenerFwd.y * distM,
    z: _soundState.listenerPos.z + _soundState.listenerFwd.z * distM,
  };
}

function _isDeskDestroyed(deskId) {
  if (deskId === null || deskId === undefined) return false;
  return _soundState.destroyedDeskIds.has(Number(deskId));
}

function _isFairyMutedByDesk(fairyId) {
  if (fairyId === null || fairyId === undefined) return false;
  if (typeof fairyId === 'string' && fairyId.startsWith('__test')) return false;
  return _soundState.mutedFairyIds.has(Number(fairyId));
}

export function setDeskDestroyedMuteState(deskId, isDestroyed, ownerFairyId = null) {
  const dId = Number(deskId);
  if (!Number.isFinite(dId)) return;
  if (isDestroyed) {
    _soundState.destroyedDeskIds.add(dId);
    if (ownerFairyId !== null && ownerFairyId !== undefined) {
      const fId = Number(ownerFairyId);
      if (Number.isFinite(fId)) {
        _soundState.mutedFairyIds.add(fId);
        _silenceFairyContinuousImmediate(fId);
      }
    }
  } else {
    _soundState.destroyedDeskIds.delete(dId);
    if (ownerFairyId !== null && ownerFairyId !== undefined) {
      _soundState.mutedFairyIds.delete(Number(ownerFairyId));
    }
  }
}

export function syncDestroyedDesksAndMutedFairies(destroyedDeskIdsIter, mutedFairyIdsIter) {
  _soundState.destroyedDeskIds.clear();
  for (const dId of destroyedDeskIdsIter || []) {
    _soundState.destroyedDeskIds.add(Number(dId));
  }
  _soundState.mutedFairyIds.clear();
  for (const fId of mutedFairyIdsIter || []) {
    const numId = Number(fId);
    _soundState.mutedFairyIds.add(numId);
    _silenceFairyContinuousImmediate(numId);
  }
}

function _silenceFairyContinuousImmediate(id) {
  if (!_soundState.ctx) return;
  const now = _soundState.ctx.currentTime;
  const w = _soundState.wingTracks.get(id);
  if (w && w.active) {
    w.gain.gain.setTargetAtTime(0, now, 0.04);
    w.active = false;
    w.inactiveSince = now;
  }
  const c = _soundState.chargeTracks.get(id);
  if (c && c.active) {
    c.gain.gain.setTargetAtTime(0, now, 0.05);
    c.active = false;
    c.inactiveSince = now;
  }
  const r = _soundState.restTracks.get(id);
  if (r && r.active) {
    r.gateGain.gain.setTargetAtTime(0, now, 0.05);
    r.active = false;
    r.inactiveSince = now;
  }
}

function _computeSpatialParams(pos, isBypassNearCutoff = false) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) {
    return { pan: 0, distGain: 0, lowpassHz: SOUND_CONFIG.spatial.farLowpassHz, dist3D: Infinity };
  }

  const vx = pos.x - _soundState.listenerPos.x;
  const vy = pos.y - _soundState.listenerPos.y;
  const vz = pos.z - _soundState.listenerPos.z;
  const dist3D = Math.hypot(vx, vy, vz);

  const maxDist = isBypassNearCutoff ? Math.max(12.0, _soundState.nearCutoffM) : _soundState.nearCutoffM;
  if (dist3D >= maxDist) {
    return { pan: 0, distGain: 0, lowpassHz: SOUND_CONFIG.spatial.farLowpassHz, dist3D };
  }

  let pan = 0;
  if (dist3D > 1e-3) {
    const rightDot =
      (vx * _soundState.listenerRight.x +
        vy * _soundState.listenerRight.y +
        vz * _soundState.listenerRight.z) /
      dist3D;
    pan = Math.max(
      -SOUND_CONFIG.spatial.maxPan,
      Math.min(SOUND_CONFIG.spatial.maxPan, rightDot * SOUND_CONFIG.spatial.maxPan)
    );
  }

  const nearDist = Math.min(1.0, _soundState.nearDistanceM * SOUND_CONFIG.spatial.nearDistRatio);
  const norm = Math.max(0, Math.min(1, (dist3D - nearDist) / Math.max(0.25, maxDist - nearDist)));
  const distGain = Math.pow(1 - norm, SOUND_CONFIG.spatial.rolloffPower);
  const lowpassHz =
    SOUND_CONFIG.spatial.nearLowpassHz +
    (SOUND_CONFIG.spatial.farLowpassHz - SOUND_CONFIG.spatial.nearLowpassHz) * Math.pow(norm, 0.85);

  return { pan, distGain, lowpassHz, dist3D };
}

// ==================== 音訊解鎖與主匯流排建立（首次使用者互動才啟動 AudioContext） ====================
function _createWhiteNoiseBuffer(ctx, durationSec = 2.0) {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buf;
}

export function unlockAudioSystem() {
  if (typeof window === 'undefined') return false;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return false;

  try {
    if (!_soundState.ctx) {
      const ctx = new AudioCtx();
      const voiceSum = ctx.createGain();
      voiceSum.gain.value = 1.0;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = SOUND_CONFIG.limiter.thresholdDb;
      limiter.knee.value = SOUND_CONFIG.limiter.kneeDb;
      limiter.ratio.value = SOUND_CONFIG.limiter.ratio;
      limiter.attack.value = SOUND_CONFIG.limiter.attackSec;
      limiter.release.value = SOUND_CONFIG.limiter.releaseSec;

      const master = ctx.createGain();
      master.gain.value = _soundState.muted ? 0 : _soundState.masterVolume;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;

      voiceSum.connect(limiter);
      limiter.connect(master);
      master.connect(analyser);
      analyser.connect(ctx.destination);

      _soundState.ctx = ctx;
      _soundState.voiceSumGain = voiceSum;
      _soundState.limiterNode = limiter;
      _soundState.masterGainNode = master;
      _soundState.analyserNode = analyser;
      _soundState.analyserBuf = new Float32Array(analyser.fftSize);
      _soundState.noiseBuffer = _createWhiteNoiseBuffer(ctx, 2.0);

      ctx.addEventListener('statechange', () => {
        _soundState.unlocked = Boolean(_soundState.ctx && _soundState.ctx.state === 'running');
        _notifyStateChange();
      });
    }

    if (_soundState.ctx.state !== 'running') {
      _soundState.ctx
        .resume()
        .then(() => {
          _soundState.unlocked = Boolean(_soundState.ctx && _soundState.ctx.state === 'running');
          _notifyStateChange();
        })
        .catch(() => {});

      // Safari / WebKit 解鎖慣例：使用者手勢當下播放 1 取樣靜音緩衝喚醒硬體輸出
      const silentBuf = _soundState.ctx.createBuffer(1, 1, 22050);
      const silentSrc = _soundState.ctx.createBufferSource();
      silentSrc.buffer = silentBuf;
      silentSrc.connect(_soundState.ctx.destination);
      silentSrc.start(0);
    }

    _soundState.unlocked = true;
    _notifyStateChange();
    return true;
  } catch (_) {
    return false;
  }
}

export function initSoundSystemListeners() {
  if (_soundState.listenersBound || typeof window === 'undefined') return;
  _soundState.listenersBound = true;

  const onFirstGesture = () => {
    if (!isSoundUnlocked()) {
      unlockAudioSystem();
    }
  };

  ['click', 'pointerdown', 'mousedown', 'touchend', 'touchstart', 'keydown'].forEach((evt) => {
    window.addEventListener(evt, onFirstGesture, true);
  });

  // 鍵盤 M 鍵切換靜音
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
      if (tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'INPUT') return;
      if (e.key === 'm' || e.key === 'M' || e.code === 'KeyM') {
        toggleSoundMute();
      }
    },
    true
  );
}

// ==================== 複音管理與 0.2 秒防重複檢查 ====================
function _pruneTransients(nowSec) {
  for (let i = _soundState.activeTransients.length - 1; i >= 0; i--) {
    if (_soundState.activeTransients[i].endTime <= nowSec) {
      _soundState.activeTransients.splice(i, 1);
    }
  }
}

function _acquireTransientSlot(nowSec, endTime, stopFn) {
  _pruneTransients(nowSec);
  if (_soundState.activeTransients.length >= SOUND_CONFIG.limits.maxTransientVoices) {
    let oldestIdx = 0;
    for (let i = 1; i < _soundState.activeTransients.length; i++) {
      if (_soundState.activeTransients[i].endTime < _soundState.activeTransients[oldestIdx].endTime) {
        oldestIdx = i;
      }
    }
    const evicted = _soundState.activeTransients.splice(oldestIdx, 1)[0];
    if (evicted && typeof evicted.stopFn === 'function') {
      try {
        evicted.stopFn(nowSec);
      } catch (_) {}
    }
  }
  _soundState.activeTransients.push({ endTime, stopFn });
}

function _checkEventCooldown(eventType, entityKey) {
  if (!_soundState.ctx) return false;
  const now = _soundState.ctx.currentTime;
  const key = `${eventType}:${entityKey !== undefined && entityKey !== null ? entityKey : 'global'}`;
  const prev = _soundState.cooldownMap.get(key);
  if (prev !== undefined && now - prev < SOUND_CONFIG.limits.eventCooldownSec) {
    return false;
  }
  if (!_soundState.cooldownMap.has(key) && _soundState.cooldownMap.size >= 512) {
    const oldestKey = _soundState.cooldownMap.keys().next().value;
    if (oldestKey !== undefined) _soundState.cooldownMap.delete(oldestKey);
  }
  _soundState.cooldownMap.set(key, now);
  return true;
}

function _createSpatialChain(ctx, pos, overrideLowpassHz = null, isTestBypass = false) {
  const sp = _computeSpatialParams(pos, isTestBypass);
  if (sp.distGain <= 0.001) return null;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value =
    overrideLowpassHz !== null ? Math.min(sp.lowpassHz, overrideLowpassHz) : sp.lowpassHz;
  filter.Q.value = 0.7;

  let outNode = filter;
  if (typeof ctx.createStereoPanner === 'function') {
    const panner = ctx.createStereoPanner();
    panner.pan.value = sp.pan;
    filter.connect(panner);
    outNode = panner;
  }
  outNode.connect(_soundState.voiceSumGain);

  return { input: filter, filter, distGain: sp.distGain };
}

function _scheduleCrystalTone(
  pos,
  freqHz,
  startOffsetSec,
  durationSec,
  peakGain,
  attackSec = 0.005,
  customLpHz = null,
  isTestBypass = false
) {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  const ctx = _soundState.ctx;
  const now = ctx.currentTime;
  const t0 = now + Math.max(0, startOffsetSec);
  const tEnd = t0 + Math.max(0.03, durationSec);

  const chain = _createSpatialChain(ctx, pos, customLpHz, isTestBypass);
  if (!chain) return;

  const effPeak = Math.max(0.0002, peakGain * chain.distGain);
  const atk = Math.min(attackSec, durationSec * 0.30);
  const tau = Math.max(0.018, (durationSec - atk) * 0.28);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(effPeak, t0 + atk);
  env.gain.setTargetAtTime(0.0001, t0 + atk, tau);
  env.connect(chain.input);

  const oscMain = ctx.createOscillator();
  oscMain.type = 'sine';
  oscMain.frequency.setValueAtTime(freqHz, t0);
  oscMain.connect(env);

  const shimmerEnv = ctx.createGain();
  const shimmerDur = Math.min(durationSec * 0.45, 0.22);
  shimmerEnv.gain.setValueAtTime(0.0001, t0);
  shimmerEnv.gain.linearRampToValueAtTime(effPeak * 0.22, t0 + 0.003);
  shimmerEnv.gain.setTargetAtTime(0.0001, t0 + 0.003, Math.max(0.012, shimmerDur * 0.28));
  shimmerEnv.connect(chain.input);

  const oscBell = ctx.createOscillator();
  oscBell.type = 'sine';
  oscBell.frequency.setValueAtTime(Math.min(16000, freqHz * 2.756), t0);
  oscBell.connect(shimmerEnv);

  oscMain.start(t0);
  oscBell.start(t0);
  oscMain.stop(tEnd + 0.08);
  oscBell.stop(t0 + shimmerDur + 0.05);

  _acquireTransientSlot(now, tEnd, (cutNow) => {
    env.gain.cancelScheduledValues(cutNow);
    env.gain.setTargetAtTime(0.0001, cutNow, 0.008);
    oscMain.stop(cutNow + 0.03);
  });
}

function _scheduleNoiseBurst(
  pos,
  startOffsetSec,
  durationSec,
  filterType,
  freqHz,
  qVal,
  peakGain,
  freqEndHz = null,
  isTestBypass = false
) {
  if (!_soundState.unlocked || !_soundState.ctx || !_soundState.noiseBuffer) return;
  const ctx = _soundState.ctx;
  const now = ctx.currentTime;
  const t0 = now + Math.max(0, startOffsetSec);
  const tEnd = t0 + Math.max(0.008, durationSec);

  const chain = _createSpatialChain(ctx, pos, null, isTestBypass);
  if (!chain) return;

  const src = ctx.createBufferSource();
  src.buffer = _soundState.noiseBuffer;
  src.loop = true;
  const randStart = Math.random() * Math.max(0.1, _soundState.noiseBuffer.duration - durationSec - 0.05);

  const flt = ctx.createBiquadFilter();
  flt.type = filterType;
  flt.frequency.setValueAtTime(freqHz, t0);
  if (freqEndHz !== null) {
    flt.frequency.exponentialRampToValueAtTime(Math.max(80, freqEndHz), tEnd);
  }
  flt.Q.setValueAtTime(qVal, t0);

  const env = ctx.createGain();
  const effPeak = Math.max(0.0002, peakGain * chain.distGain);
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(effPeak, t0 + Math.min(0.003, durationSec * 0.25));
  env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

  src.connect(flt);
  flt.connect(env);
  env.connect(chain.input);

  src.start(t0, randStart);
  src.stop(tEnd + 0.02);

  _acquireTransientSlot(now, tEnd, (cutNow) => {
    env.gain.cancelScheduledValues(cutNow);
    env.gain.setTargetAtTime(0.0001, cutNow, 0.006);
    src.stop(cutNow + 0.02);
  });
}

// ==================== 每幀更新近級精靈配額（最多 8 隻）並回收離開近級的持續音 ====================
export function updateSoundNearFairies(nearFairyItems = []) {
  _soundState.nearFairyIds.clear();
  _soundState.allowedWingIds.clear();

  const limit = Math.min(SOUND_CONFIG.limits.maxWingVoices, nearFairyItems.length);
  for (let i = 0; i < nearFairyItems.length; i++) {
    const item = nearFairyItems[i];
    if (!item || item.id === undefined) continue;
    _soundState.nearFairyIds.add(item.id);
    if (i < limit) {
      _soundState.allowedWingIds.add(item.id);
    }
  }

  if (!_soundState.unlocked || !_soundState.ctx) return;
  const now = _soundState.ctx.currentTime;
  _pruneTransients(now);

  // 對已離開近級（轉為中級或遠級）或被損毀桌機靜音的精靈，平滑淡出並在 0.65s 後釋放節點
  for (const [id, tr] of _soundState.wingTracks) {
    if (String(id).startsWith('__test')) continue;
    if (!_soundState.allowedWingIds.has(id) || _isFairyMutedByDesk(id)) {
      if (tr.active) {
        tr.gain.gain.setTargetAtTime(0, now, 0.05);
        tr.active = false;
        tr.inactiveSince = now;
      } else if (tr.inactiveSince && now - tr.inactiveSince > 0.65) {
        removeFairy(id);
      }
    }
  }

  for (const [id, tr] of _soundState.chargeTracks) {
    if (String(id).startsWith('__test')) continue;
    if (!_soundState.nearFairyIds.has(id) || _isFairyMutedByDesk(id)) {
      if (tr.active) {
        tr.gain.gain.setTargetAtTime(0, now, SOUND_CONFIG.charge.fadeOutTimeConstSec);
        tr.active = false;
        tr.inactiveSince = now;
      } else if (tr.inactiveSince && now - tr.inactiveSince > 0.70) {
        try {
          tr.oscA.stop();
          tr.oscB.stop();
          tr.lfo.stop();
          tr.gain.disconnect();
        } catch (_) {}
        _soundState.chargeTracks.delete(id);
      }
    }
  }

  for (const [id, tr] of _soundState.restTracks) {
    if (String(id).startsWith('__test')) continue;
    if (!_soundState.nearFairyIds.has(id) || _isFairyMutedByDesk(id) || _isDeskDestroyed(tr.deskId)) {
      if (tr.active) {
        tr.gateGain.gain.setTargetAtTime(0, now, SOUND_CONFIG.rest.fadeTimeConstSec);
        tr.active = false;
        tr.inactiveSince = now;
      } else if (tr.inactiveSince && now - tr.inactiveSince > 0.85) {
        try {
          tr.osc.stop();
          tr.oscHarm.stop();
          tr.lfo.stop();
          tr.gateGain.disconnect();
        } catch (_) {}
        _soundState.restTracks.delete(id);
      }
    }
  }
}

// ==================== 1. 翅膀聲（持續，只給近級最多 8 隻） ====================
function _ensureWingTrack(id) {
  if (_soundState.wingTracks.has(id)) return _soundState.wingTracks.get(id);
  const ctx = _soundState.ctx;

  const src = ctx.createBufferSource();
  src.buffer = _soundState.noiseBuffer;
  src.loop = true;
  src.start(0, Math.random() * 1.5);

  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = SOUND_CONFIG.wing.freqMinHz;
  bp.Q.value = SOUND_CONFIG.wing.bandpassQ;

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = SOUND_CONFIG.spatial.nearLowpassHz;

  const gain = ctx.createGain();
  gain.gain.value = 0;

  let panner = null;
  if (typeof ctx.createStereoPanner === 'function') {
    panner = ctx.createStereoPanner();
    src.connect(bp);
    bp.connect(lp);
    lp.connect(gain);
    gain.connect(panner);
    panner.connect(_soundState.voiceSumGain);
  } else {
    src.connect(bp);
    bp.connect(lp);
    lp.connect(gain);
    gain.connect(_soundState.voiceSumGain);
  }

  const track = {
    id,
    src,
    bp,
    lp,
    gain,
    panner,
    phase: Math.random() * Math.PI * 2,
    active: false,
    inactiveSince: 0,
  };
  _soundState.wingTracks.set(id, track);
  return track;
}

export function wingUpdate(id, pos, flapRate = 0.36, speed = 0, mode = 'fly', wingClockPhase = null) {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  const ctx = _soundState.ctx;
  const now = ctx.currentTime;

  const isTestId = String(id).startsWith('__test');
  const allowed =
    isTestId ||
    (_soundState.allowedWingIds.has(id) && !_isFairyMutedByDesk(id));

  if (mode === 'off' || !allowed || flapRate <= 0.001) {
    const tr = _soundState.wingTracks.get(id);
    if (tr && tr.active) {
      tr.gain.gain.setTargetAtTime(0, now, 0.05);
      tr.active = false;
      tr.inactiveSince = now;
    }
    return;
  }

  const sp = _computeSpatialParams(pos, isTestId);
  if (sp.distGain <= 0.001) {
    const tr = _soundState.wingTracks.get(id);
    if (tr && tr.active) {
      tr.gain.gain.setTargetAtTime(0, now, 0.06);
      tr.active = false;
      tr.inactiveSince = now;
    }
    return;
  }

  const tr = _ensureWingTrack(id);
  if (wingClockPhase !== null && Number.isFinite(wingClockPhase)) {
    tr.phase = wingClockPhase;
  } else {
    tr.phase += Math.max(0.05, flapRate);
  }

  const flutterPulse = 0.25 + 0.75 * Math.pow(Math.abs(Math.sin(tr.phase)), 1.5);
  const speedNorm = Math.max(0, Math.min(1, speed / SOUND_CONFIG.wing.speedForMaxTone));

  let centerHz, rawAmp;
  if (mode === 'standby') {
    centerHz = SOUND_CONFIG.wing.standbyCenterHz;
    rawAmp = SOUND_CONFIG.wing.flyBaseGain * SOUND_CONFIG.wing.standbyGainRatio * flutterPulse;
  } else {
    const rateBoost = Math.max(0.75, Math.min(1.45, flapRate / 0.36));
    centerHz =
      SOUND_CONFIG.wing.freqMinHz +
      (SOUND_CONFIG.wing.freqMaxHz - SOUND_CONFIG.wing.freqMinHz) * speedNorm;
    const baseFly =
      SOUND_CONFIG.wing.flyBaseGain +
      (SOUND_CONFIG.wing.flyMaxGain - SOUND_CONFIG.wing.flyBaseGain) * speedNorm;
    rawAmp = baseFly * rateBoost * flutterPulse;
  }

  const finalGain = rawAmp * sp.distGain;
  tr.bp.frequency.setTargetAtTime(centerHz, now, SOUND_CONFIG.wing.smoothTimeSec);
  tr.lp.frequency.setTargetAtTime(sp.lowpassHz, now, 0.08);
  if (tr.panner) tr.panner.pan.setTargetAtTime(sp.pan, now, 0.08);
  tr.gain.gain.setTargetAtTime(finalGain, now, SOUND_CONFIG.wing.smoothTimeSec);
  tr.active = finalGain > 0.0003;
  tr.inactiveSince = tr.active ? 0 : now;
}

// ==================== 2. 日照充電微光音（持續，只給近級精靈） ====================
function _ensureChargeTrack(id) {
  if (_soundState.chargeTracks.has(id)) return _soundState.chargeTracks.get(id);
  const ctx = _soundState.ctx;

  const oscA = ctx.createOscillator();
  const oscB = ctx.createOscillator();
  oscA.type = 'sine';
  oscB.type = 'sine';
  oscA.frequency.value = SOUND_CONFIG.charge.baseFreqHz - SOUND_CONFIG.charge.detuneHz;
  oscB.frequency.value = SOUND_CONFIG.charge.baseFreqHz + SOUND_CONFIG.charge.detuneHz;

  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = SOUND_CONFIG.charge.shimmerLfoHz;
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = SOUND_CONFIG.charge.shimmerDepth;

  const modNode = ctx.createGain();
  modNode.gain.value = 1.0 - SOUND_CONFIG.charge.shimmerDepth * 0.5;
  lfo.connect(lfoGain);
  lfoGain.connect(modNode.gain);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = SOUND_CONFIG.spatial.nearLowpassHz;

  const gain = ctx.createGain();
  gain.gain.value = 0;

  oscA.connect(modNode);
  oscB.connect(modNode);
  modNode.connect(lp);
  lp.connect(gain);

  let panner = null;
  if (typeof ctx.createStereoPanner === 'function') {
    panner = ctx.createStereoPanner();
    gain.connect(panner);
    panner.connect(_soundState.voiceSumGain);
  } else {
    gain.connect(_soundState.voiceSumGain);
  }

  oscA.start();
  oscB.start();
  lfo.start();

  const track = {
    id,
    oscA,
    oscB,
    lfo,
    lfoGain,
    modNode,
    lp,
    gain,
    panner,
    active: false,
    lastActiveTime: 0,
    inactiveSince: 0,
  };
  _soundState.chargeTracks.set(id, track);
  return track;
}

export function chargeUpdate(id, pos, level = 0) {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  const ctx = _soundState.ctx;
  const now = ctx.currentTime;

  const isTestId = String(id).startsWith('__test');
  const allowed = isTestId || (_soundState.nearFairyIds.has(id) && !_isFairyMutedByDesk(id));

  if (level <= 0.0001 || !allowed) {
    const tr = _soundState.chargeTracks.get(id);
    if (tr && tr.active) {
      tr.gain.gain.setTargetAtTime(0, now, SOUND_CONFIG.charge.fadeOutTimeConstSec);
      if (!allowed || now - tr.lastActiveTime > 0.52) {
        tr.active = false;
        tr.inactiveSince = now;
      }
    }
    return;
  }

  const sp = _computeSpatialParams(pos, isTestId);
  if (sp.distGain <= 0.001) {
    const tr = _soundState.chargeTracks.get(id);
    if (tr && tr.active) {
      tr.gain.gain.setTargetAtTime(0, now, SOUND_CONFIG.charge.fadeOutTimeConstSec);
      tr.active = false;
      tr.inactiveSince = now;
    }
    return;
  }

  const tr = _ensureChargeTrack(id);
  const normLevel = Math.max(0, Math.min(1.6, level / Math.max(0.05, SOUND_CONFIG.charge.refChargeRate)));
  const targetGain = SOUND_CONFIG.charge.maxGain * normLevel * sp.distGain * 0.5;

  tr.lp.frequency.setTargetAtTime(sp.lowpassHz, now, 0.08);
  if (tr.panner) tr.panner.pan.setTargetAtTime(sp.pan, now, 0.08);
  tr.gain.gain.setTargetAtTime(targetGain, now, SOUND_CONFIG.charge.fadeInTimeConstSec);
  tr.active = true;
  tr.lastActiveTime = now;
  tr.inactiveSince = 0;
}

// ==================== 4. 休息呼吸微光音（持續，只給近級精靈，損毀桌機期間靜音） ====================
function _ensureRestTrack(id) {
  if (_soundState.restTracks.has(id)) return _soundState.restTracks.get(id);
  const ctx = _soundState.ctx;

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = SOUND_CONFIG.rest.freqHz;

  const oscHarm = ctx.createOscillator();
  oscHarm.type = 'sine';
  oscHarm.frequency.value = SOUND_CONFIG.rest.freqHz * 2.0;
  const harmGain = ctx.createGain();
  harmGain.gain.value = 0.12;
  oscHarm.connect(harmGain);

  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = 1.0 / SOUND_CONFIG.rest.breathPeriodSec;

  const midAmp = (SOUND_CONFIG.rest.minGain + SOUND_CONFIG.rest.maxGain) * 0.5;
  const halfSwing = (SOUND_CONFIG.rest.maxGain - SOUND_CONFIG.rest.minGain) * 0.5;

  const breathGain = ctx.createGain();
  breathGain.gain.value = midAmp;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = halfSwing;
  lfo.connect(lfoDepth);
  lfoDepth.connect(breathGain.gain);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = SOUND_CONFIG.spatial.nearLowpassHz;

  const gateGain = ctx.createGain();
  gateGain.gain.value = 0;

  osc.connect(breathGain);
  harmGain.connect(breathGain);
  breathGain.connect(lp);
  lp.connect(gateGain);

  let panner = null;
  if (typeof ctx.createStereoPanner === 'function') {
    panner = ctx.createStereoPanner();
    gateGain.connect(panner);
    panner.connect(_soundState.voiceSumGain);
  } else {
    gateGain.connect(_soundState.voiceSumGain);
  }

  osc.start();
  oscHarm.start();
  lfo.start();

  const track = {
    id,
    osc,
    oscHarm,
    lfo,
    breathGain,
    lp,
    gateGain,
    panner,
    active: false,
    deskId: null,
    inactiveSince: 0,
  };
  _soundState.restTracks.set(id, track);
  return track;
}

export function restUpdate(id, pos, on = false, deskId = null) {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  const ctx = _soundState.ctx;
  const now = ctx.currentTime;

  const isTestId = String(id).startsWith('__test');
  const allowed = isTestId || _soundState.nearFairyIds.has(id);
  const effectiveOn =
    Boolean(on) &&
    allowed &&
    !_isDeskDestroyed(deskId) &&
    !_isFairyMutedByDesk(id);

  if (!effectiveOn) {
    const tr = _soundState.restTracks.get(id);
    if (tr && tr.active) {
      tr.gateGain.gain.setTargetAtTime(0, now, SOUND_CONFIG.rest.fadeTimeConstSec);
      tr.active = false;
      tr.inactiveSince = now;
    }
    return;
  }

  const sp = _computeSpatialParams(pos, isTestId);
  if (sp.distGain <= 0.001) {
    const tr = _soundState.restTracks.get(id);
    if (tr && tr.active) {
      tr.gateGain.gain.setTargetAtTime(0, now, SOUND_CONFIG.rest.fadeTimeConstSec);
      tr.active = false;
      tr.inactiveSince = now;
    }
    return;
  }

  const tr = _ensureRestTrack(id);
  tr.deskId = deskId;
  tr.lp.frequency.setTargetAtTime(sp.lowpassHz, now, 0.1);
  if (tr.panner) tr.panner.pan.setTargetAtTime(sp.pan, now, 0.1);
  tr.gateGain.gain.setTargetAtTime(sp.distGain, now, SOUND_CONFIG.rest.fadeTimeConstSec);
  tr.active = true;
  tr.inactiveSince = 0;
}

// ==================== 釋放單一精靈所有持續音（死亡或移除時呼叫） ====================
export function removeFairy(id) {
  if (!_soundState.ctx) {
    _soundState.wingTracks.delete(id);
    _soundState.chargeTracks.delete(id);
    _soundState.restTracks.delete(id);
    return;
  }
  const now = _soundState.ctx.currentTime;

  const w = _soundState.wingTracks.get(id);
  if (w) {
    try {
      w.gain.gain.setTargetAtTime(0, now, 0.04);
      setTimeout(() => {
        try {
          w.src.stop();
          w.src.disconnect();
          w.gain.disconnect();
        } catch (_) {}
      }, 220);
    } catch (_) {}
    _soundState.wingTracks.delete(id);
  }

  const c = _soundState.chargeTracks.get(id);
  if (c) {
    try {
      c.gain.gain.setTargetAtTime(0, now, 0.06);
      setTimeout(() => {
        try {
          c.oscA.stop();
          c.oscB.stop();
          c.lfo.stop();
          c.gain.disconnect();
        } catch (_) {}
      }, 280);
    } catch (_) {}
    _soundState.chargeTracks.delete(id);
  }

  const r = _soundState.restTracks.get(id);
  if (r) {
    try {
      r.gateGain.gain.setTargetAtTime(0, now, 0.06);
      setTimeout(() => {
        try {
          r.osc.stop();
          r.oscHarm.stop();
          r.lfo.stop();
          r.gateGain.disconnect();
        } catch (_) {}
      }, 280);
    } catch (_) {}
    _soundState.restTracks.delete(id);
  }
}

export function resetSoundSimState() {
  for (const id of Array.from(_soundState.wingTracks.keys())) removeFairy(id);
  for (const id of Array.from(_soundState.chargeTracks.keys())) removeFairy(id);
  for (const id of Array.from(_soundState.restTracks.keys())) removeFairy(id);
  _soundState.nearFairyIds.clear();
  _soundState.allowedWingIds.clear();
  _soundState.destroyedDeskIds.clear();
  _soundState.mutedFairyIds.clear();
  _soundState.playedBondKeys.clear();
  _soundState.cooldownMap.clear();
}

export function silenceAllContinuousTracks() {
  if (!_soundState.ctx) return;
  const now = _soundState.ctx.currentTime;
  for (const [, tr] of _soundState.wingTracks) {
    if (tr.active) {
      tr.gain.gain.setTargetAtTime(0, now, 0.04);
      tr.active = false;
      tr.inactiveSince = now;
    }
  }
  for (const [, tr] of _soundState.chargeTracks) {
    if (tr.active) {
      tr.gain.gain.setTargetAtTime(0, now, 0.05);
      tr.active = false;
      tr.inactiveSince = now;
    }
  }
  for (const [, tr] of _soundState.restTracks) {
    if (tr.active) {
      tr.gateGain.gain.setTargetAtTime(0, now, 0.05);
      tr.active = false;
      tr.inactiveSince = now;
    }
  }
}

// 操控模式單次狀態改變提示音（僅於狀態跨過門檻當下播放一次，音量嚴格低於既有基準）
export function playPilotStateChangeCue(cueKey) {
  if (!_soundState.unlocked || !_soundState.ctx || _soundState.muted) return;
  if (!_checkEventCooldown(`pilotCue_${cueKey}`, 'pilot')) return;
  const refPos = getListenerFrontTestPos(0.65);
  if (cueKey === 'low_25') {
    _scheduleCrystalTone(refPos, SOUND_CONFIG.notes.G6, 0.0, 0.24, 0.065, 0.008, null, true);
  } else if (cueKey === 'low_10') {
    _scheduleCrystalTone(refPos, SOUND_CONFIG.notes.G6, 0.0, 0.20, 0.070, 0.008, null, true);
    _scheduleCrystalTone(refPos, SOUND_CONFIG.notes.E6, 0.09, 0.26, 0.075, 0.008, null, true);
  } else if (cueKey === 'zero_0') {
    _scheduleCrystalTone(refPos, SOUND_CONFIG.notes.C6, 0.0, 0.30, 0.070, 0.010, null, true);
  }
}

// ==================== 單次事件音效（#3, #5, #6, #7, #8, #9, #10） ====================

function _isSimFairyAudibleInNearTier(fairyId, pos) {
  if (fairyId === null || fairyId === undefined || String(fairyId).startsWith('__test') || fairyId === 'global') {
    return true;
  }
  const numId = Number(fairyId);
  if (_soundState.nearFairyIds.has(numId)) return true;
  // 若該精靈剛誕生或剛切換狀態尚未進入當幀 near 集合，以近級距離門檻判定
  const sp = _computeSpatialParams(pos, false);
  return sp.distGain > 0.001;
}

// 3. 插入 USB：15 ms 高通輕金屬卡扣 + 向上水晶泛音 C6、E6、G6、C7
export function playPlugIn(pos, deskId = null, fairyId = 'global') {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  if (_isDeskDestroyed(deskId) || _isFairyMutedByDesk(fairyId)) return;
  const isTest = String(fairyId).startsWith('__test');
  if (!isTest && !_isSimFairyAudibleInNearTier(fairyId, pos)) return;
  if (!_checkEventCooldown('plugIn', fairyId)) return;

  const cfg = SOUND_CONFIG.plugIn;
  _scheduleNoiseBurst(pos, 0, cfg.clickDurationSec, 'highpass', cfg.clickHighpassHz, 1.2, cfg.clickGain, null, isTest);
  cfg.arpNotes.forEach((noteName, idx) => {
    const hz = SOUND_CONFIG.notes[noteName];
    if (hz) {
      _scheduleCrystalTone(
        pos,
        hz,
        0.012 + idx * cfg.stepIntervalSec,
        cfg.noteDurationSec,
        cfg.noteGain * (0.9 + idx * 0.04),
        0.004,
        null,
        isTest
      );
    }
  });
}

// 5. 拔出 USB：15 ms 輕卡扣 + 向下短音 C7 -> G6
export function playUnplug(pos, deskId = null, fairyId = 'global') {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  if (_isDeskDestroyed(deskId) || _isFairyMutedByDesk(fairyId)) return;
  const isTest = String(fairyId).startsWith('__test');
  if (!isTest && !_isSimFairyAudibleInNearTier(fairyId, pos)) return;
  if (!_checkEventCooldown('unplug', fairyId)) return;

  const cfg = SOUND_CONFIG.unplug;
  _scheduleNoiseBurst(pos, 0, cfg.clickDurationSec, 'highpass', cfg.clickHighpassHz, 1.1, cfg.clickGain, null, isTest);
  cfg.notes.forEach((noteName, idx) => {
    const hz = SOUND_CONFIG.notes[noteName];
    if (hz) {
      _scheduleCrystalTone(
        pos,
        hz,
        0.012 + idx * cfg.stepIntervalSec,
        cfg.noteDurationSec,
        cfg.noteGain,
        0.004,
        null,
        isTest
      );
    }
  });
}

// 6. 死亡：7 聲下行風鈴、間隔漸慢、音量與亮度漸暗漸遠、末音拉長約 3 秒 + removeFairy
export function playDeath(pos, fairyId = null, deskId = null) {
  const isTest = fairyId !== null && String(fairyId).startsWith('__test');
  const wasNear = isTest || _isSimFairyAudibleInNearTier(fairyId, pos);
  if (fairyId !== null && fairyId !== undefined) {
    removeFairy(fairyId);
  }
  if (!_soundState.unlocked || !_soundState.ctx) return;
  if (_isDeskDestroyed(deskId) || _isFairyMutedByDesk(fairyId)) return;
  if (!wasNear) return;
  if (!_checkEventCooldown('death', fairyId !== null ? fairyId : 'test')) return;

  const cfg = SOUND_CONFIG.death;
  const count = cfg.notes.length;
  for (let i = 0; i < count; i++) {
    const u = count > 1 ? i / (count - 1) : 1;
    const hz = SOUND_CONFIG.notes[cfg.notes[i]];
    const gain = cfg.startGain + (cfg.endGain - cfg.startGain) * u;
    const lpHz = cfg.startLowpassHz * Math.pow(cfg.endLowpassHz / cfg.startLowpassHz, u);
    _scheduleCrystalTone(pos, hz, cfg.offsetsSec[i], cfg.durationsSec[i], gain, 0.008, lpHz, isTest);
  }
}

// 7. 桌機故障：30 ms 高頻細裂雜訊 + 兩個快速衰減玻璃泛音，不規則間隔重複 3 次
export function playDeskFault(pos, deskId = null) {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  if (_isDeskDestroyed(deskId)) return;
  const isTest = deskId === null;
  if (!isTest && _computeSpatialParams(pos, false).distGain <= 0.001) return;
  if (!_checkEventCooldown('deskFault', deskId !== null ? `desk_${deskId}` : 'test')) return;

  const cfg = SOUND_CONFIG.deskFault;
  cfg.burstOffsetsSec.forEach((offSec, bIdx) => {
    const decayScale = 1.0 - bIdx * 0.16;
    _scheduleNoiseBurst(
      pos,
      offSec,
      cfg.noiseDurationSec,
      'bandpass',
      cfg.noiseBandpassHz - bIdx * 420,
      cfg.noiseQ,
      cfg.noiseGain * decayScale,
      null,
      isTest
    );
    cfg.glassNotes.forEach((noteName, nIdx) => {
      const hz = SOUND_CONFIG.notes[noteName];
      _scheduleCrystalTone(
        pos,
        hz * (1 - bIdx * 0.008),
        offSec + nIdx * 0.018,
        cfg.glassDecaySec,
        cfg.glassGain * decayScale,
        0.003,
        null,
        isTest
      );
    });
  });
}

// 8. 桌機損毀：一聲短促略粗糙斷裂雜音；隨後該桌機與其對應精靈進入靜音直到修復
export function playDeskDestroyed(pos, deskId = null, ownerFairyId = null) {
  const isTest = deskId === null;
  if (_soundState.unlocked && _soundState.ctx) {
    if (_checkEventCooldown('deskDestroyed', deskId !== null ? `desk_${deskId}` : 'test')) {
      const cfg = SOUND_CONFIG.deskDestroyed;
      _scheduleNoiseBurst(
        pos,
        0,
        cfg.durationSec,
        'bandpass',
        cfg.bandpassStartHz,
        cfg.bandpassQ,
        cfg.gain,
        cfg.bandpassEndHz,
        isTest
      );
    }
  }

  if (deskId !== null) {
    setDeskDestroyedMuteState(deskId, true, ownerFairyId);
    if (_soundState.ctx) {
      for (const [, tr] of _soundState.restTracks) {
        if (tr.deskId === deskId && tr.active) {
          tr.gateGain.gain.setTargetAtTime(0, _soundState.ctx.currentTime, 0.05);
          tr.active = false;
        }
      }
    }
  }
}

// 9. 羈絆成立（共處 100 小時）：C6 + G6 疊 C7 和音，延音約 2.5 秒；整個羈絆只播一次
export function playBond(posA, posB = null, bondKey = null, fairyAId = null, fairyBId = null) {
  if (_isFairyMutedByDesk(fairyAId) || _isFairyMutedByDesk(fairyBId)) return;
  if (bondKey !== null && bondKey !== undefined) {
    if (_soundState.playedBondKeys.has(bondKey)) return;
    if (_soundState.playedBondKeys.size >= 2048) {
      const oldestBond = _soundState.playedBondKeys.values().next().value;
      if (oldestBond !== undefined) _soundState.playedBondKeys.delete(oldestBond);
    }
    _soundState.playedBondKeys.add(bondKey);
  }
  if (!_soundState.unlocked || !_soundState.ctx) return;

  const isTest = bondKey === null && fairyAId === null;
  const midPos = posB
    ? {
        x: ((posA?.x || 0) + (posB?.x || 0)) * 0.5,
        y: ((posA?.y || 0) + (posB?.y || 0)) * 0.5,
        z: ((posA?.z || 0) + (posB?.z || 0)) * 0.5,
      }
    : posA || { x: 0, y: 0, z: 0 };

  if (!isTest) {
    const aNear = fairyAId !== null ? _isSimFairyAudibleInNearTier(fairyAId, posA) : false;
    const bNear = fairyBId !== null ? _isSimFairyAudibleInNearTier(fairyBId, posB || posA) : false;
    if (!aNear && !bNear) return;
  }
  if (!_checkEventCooldown('bond', bondKey || 'test')) return;

  const cfg = SOUND_CONFIG.bond;
  cfg.chordNotes.forEach((noteName, idx) => {
    const hz = SOUND_CONFIG.notes[noteName];
    _scheduleCrystalTone(midPos, hz, idx * 0.015, cfg.durationSec, cfg.gains[idx] || 0.04, cfg.attackSec, null, isTest);
  });
}

// 10. 新生：C7 加高八度 C8 泛音，短而清約 0.4 秒，於出生桌機 USB 位置播放
export function playBirth(pos, deskId = null) {
  if (!_soundState.unlocked || !_soundState.ctx) return;
  if (_isDeskDestroyed(deskId)) return;
  const isTest = deskId === '__test__';
  if (!isTest && _computeSpatialParams(pos, false).distGain <= 0.001) return;
  const entityKey = deskId !== null && deskId !== undefined ? `desk_${deskId}` : 'spawn';
  if (!_checkEventCooldown('birth', entityKey)) return;

  const cfg = SOUND_CONFIG.birth;
  _scheduleCrystalTone(pos, SOUND_CONFIG.notes[cfg.baseNote], 0, cfg.durationSec, cfg.baseGain, cfg.attackSec, null, isTest);
  _scheduleCrystalTone(
    pos,
    SOUND_CONFIG.notes[cfg.octaveNote],
    0.008,
    cfg.durationSec * 0.85,
    cfg.octaveGain,
    cfg.attackSec,
    null,
    isTest
  );
}

// ==================== 音量、靜音、統計與測試面板介面 ====================
export function setMasterSoundVolume(vol) {
  const clamped = Math.max(0, Math.min(1, Number(vol)));
  _soundState.masterVolume = Number.isFinite(clamped) ? clamped : SOUND_CONFIG.masterVolume;
  if (_soundState.ctx && _soundState.masterGainNode) {
    const target = _soundState.muted ? 0 : _soundState.masterVolume;
    _soundState.masterGainNode.gain.setTargetAtTime(target, _soundState.ctx.currentTime, 0.03);
  }
  _notifyStateChange();
}

export function getMasterSoundVolume() {
  return _soundState.masterVolume;
}

export function setSoundMuted(muted) {
  _soundState.muted = Boolean(muted);
  if (_soundState.ctx && _soundState.masterGainNode) {
    const target = _soundState.muted ? 0 : _soundState.masterVolume;
    _soundState.masterGainNode.gain.setTargetAtTime(target, _soundState.ctx.currentTime, 0.03);
  }
  _notifyStateChange();
  return _soundState.muted;
}

export function toggleSoundMute() {
  return setSoundMuted(!_soundState.muted);
}

export function isSoundMuted() {
  return _soundState.muted;
}

export function setSoundBackgroundSuspended(hidden) {
  if (!_soundState.ctx || !_soundState.unlocked) return;
  if (hidden) {
    if (_soundState.ctx.state === 'running') {
      _soundState.suspendedByVisibility = true;
      _soundState.ctx.suspend().catch(() => {});
    }
  } else if (_soundState.suspendedByVisibility) {
    _soundState.suspendedByVisibility = false;
    if (_soundState.ctx.state === 'suspended') {
      _soundState.ctx.resume().catch(() => {});
    }
  }
}

export function isSoundUnlocked() {
  return _soundState.unlocked && Boolean(_soundState.ctx) && _soundState.ctx.state === 'running';
}

export function getSoundOutputPeak() {
  if (!_soundState.ctx || !_soundState.analyserNode || !_soundState.analyserBuf) return 0;
  if (_soundState.ctx.state !== 'running') return 0;
  _soundState.analyserNode.getFloatTimeDomainData(_soundState.analyserBuf);
  let peak = 0;
  const buf = _soundState.analyserBuf;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

export function getSoundVoiceStats() {
  if (_soundState.ctx) {
    _pruneTransients(_soundState.ctx.currentTime);
  }
  let wingCount = 0;
  let chargeCount = 0;
  let restCount = 0;
  for (const [, tr] of _soundState.wingTracks) if (tr.active) wingCount++;
  for (const [, tr] of _soundState.chargeTracks) if (tr.active) chargeCount++;
  for (const [, tr] of _soundState.restTracks) if (tr.active) restCount++;

  const isRunning = Boolean(_soundState.ctx && _soundState.ctx.state === 'running');
  return {
    continuous: wingCount + chargeCount + restCount,
    wingVoices: wingCount,
    chargeVoices: chargeCount,
    restVoices: restCount,
    transients: _soundState.activeTransients.length,
    maxTransients: SOUND_CONFIG.limits.maxTransientVoices,
    maxWings: SOUND_CONFIG.limits.maxWingVoices,
    destroyedMutedDesks: _soundState.destroyedDeskIds.size,
    mutedFairies: _soundState.mutedFairyIds.size,
    unlocked: isRunning,
    muted: _soundState.muted,
    volume: _soundState.masterVolume,
    peak: isRunning ? getSoundOutputPeak() : 0,
  };
}

function _clearDemoTimers() {
  while (_soundState.demoTimers.length > 0) {
    clearTimeout(_soundState.demoTimers.pop());
  }
  removeFairy('__test_wing__');
  removeFairy('__test_charge__');
  removeFairy('__test_rest__');
}

export function triggerSoundTestByKey(testKey, customPos = null) {
  unlockAudioSystem();
  if (_soundState.ctx && _soundState.ctx.state !== 'running') {
    _soundState.ctx
      .resume()
      .then(() => {
        _soundState.unlocked = true;
        _notifyStateChange();
        _runSoundTestImmediate(testKey, customPos);
      })
      .catch(() => {});
    return;
  }
  _runSoundTestImmediate(testKey, customPos);
}

function _runSoundTestImmediate(testKey, customPos = null) {
  const refPos = customPos || getListenerFrontTestPos(0.65);

  switch (testKey) {
    case 'wing': {
      removeFairy('__test_wing__');
      let step = 0;
      const runStep = () => {
        const p = customPos || getListenerFrontTestPos(0.65);
        if (step >= 22) {
          wingUpdate('__test_wing__', p, 0, 0, 'off');
          setTimeout(() => removeFairy('__test_wing__'), 180);
          return;
        }
        wingUpdate('__test_wing__', p, 0.55, 5.2, 'fly', step * 0.58);
        step++;
        _soundState.demoTimers.push(setTimeout(runStep, 45));
      };
      runStep();
      break;
    }
    case 'charge': {
      removeFairy('__test_charge__');
      chargeUpdate('__test_charge__', refPos, SOUND_CONFIG.charge.refChargeRate);
      _soundState.demoTimers.push(
        setTimeout(() => {
          chargeUpdate('__test_charge__', getListenerFrontTestPos(0.65), 0);
          _soundState.demoTimers.push(setTimeout(() => removeFairy('__test_charge__'), 560));
        }, 1100)
      );
      break;
    }
    case 'plugIn':
      _soundState.cooldownMap.delete('plugIn:__test__');
      playPlugIn(refPos, null, '__test__');
      break;
    case 'rest': {
      removeFairy('__test_rest__');
      removeFairy('__test_wing__');
      restUpdate('__test_rest__', refPos, true, null);
      let step = 0;
      const runStandby = () => {
        const p = customPos || getListenerFrontTestPos(0.65);
        if (step >= 30) {
          restUpdate('__test_rest__', p, false, null);
          wingUpdate('__test_wing__', p, 0, 0, 'off');
          _soundState.demoTimers.push(
            setTimeout(() => {
              removeFairy('__test_rest__');
              removeFairy('__test_wing__');
            }, 320)
          );
          return;
        }
        wingUpdate('__test_wing__', p, 0.22, 0, 'standby', step * 0.28);
        step++;
        _soundState.demoTimers.push(setTimeout(runStandby, 50));
      };
      runStandby();
      break;
    }
    case 'unplug':
      _soundState.cooldownMap.delete('unplug:__test__');
      playUnplug(refPos, null, '__test__');
      break;
    case 'death':
      _soundState.cooldownMap.delete('death:__test_target__');
      playDeath(refPos, '__test_target__');
      break;
    case 'deskFault':
      _soundState.cooldownMap.delete('deskFault:test');
      playDeskFault(refPos, null);
      break;
    case 'deskDestroyed':
      _soundState.cooldownMap.delete('deskDestroyed:test');
      playDeskDestroyed(refPos, null);
      break;
    case 'bond': {
      _soundState.cooldownMap.delete('bond:test');
      const r = _soundState.listenerRight;
      playBond(
        { x: refPos.x - r.x * 0.35, y: refPos.y - r.y * 0.35, z: refPos.z - r.z * 0.35 },
        { x: refPos.x + r.x * 0.35, y: refPos.y + r.y * 0.35, z: refPos.z + r.z * 0.35 },
        null
      );
      break;
    }
    case 'birth':
      _soundState.cooldownMap.delete('birth:desk___test__');
      playBirth(refPos, '__test__');
      break;
    default:
      break;
  }
}

export function playAllSoundTestsSequentially(onStepCallback = null) {
  unlockAudioSystem();
  _clearDemoTimers();
  const sequence = [
    'wing',
    'charge',
    'plugIn',
    'rest',
    'unplug',
    'death',
    'deskFault',
    'deskDestroyed',
    'bond',
    'birth',
  ];

  let elapsedMs = 0;
  sequence.forEach((key, idx) => {
    const tId = setTimeout(() => {
      if (typeof onStepCallback === 'function') onStepCallback(key, idx, sequence.length);
      triggerSoundTestByKey(key);
    }, elapsedMs);
    _soundState.demoTimers.push(tId);
    const stepWait =
      key === 'death'
        ? 2400
        : key === 'bond'
          ? 2100
          : key === 'rest'
            ? 1750
            : SOUND_CONFIG.demoStepIntervalMs;
    elapsedMs += stepWait;
  });

  const endId = setTimeout(() => {
    if (typeof onStepCallback === 'function') onStepCallback(null, sequence.length, sequence.length);
  }, elapsedMs);
  _soundState.demoTimers.push(endId);
}

// 11. 事實解鎖輕微提示音與最終之門開啟和弦（音量嚴格低於既有事件音基準）
export function playFactUnlockHint() {
  if (!_soundState.unlocked || !_soundState.ctx || _soundState.muted) return;
  if (!_checkEventCooldown('factUnlock', 'ui')) return;
  const refPos = getListenerFrontTestPos(0.65);
  _scheduleCrystalTone(refPos, SOUND_CONFIG.notes.E6, 0.0, 0.34, 0.12, 0.006, null, true);
  _scheduleCrystalTone(refPos, SOUND_CONFIG.notes.A6, 0.075, 0.48, 0.14, 0.006, null, true);
}

export function playFinalDoorOpenSound() {
  if (!_soundState.unlocked || !_soundState.ctx || _soundState.muted) return;
  if (!_checkEventCooldown('finalDoorOpen', 'gate')) return;
  const refPos = getListenerFrontTestPos(0.65);
  const notes = ['C6', 'E6', 'G6', 'C7'];
  const gains = [0.16, 0.14, 0.13, 0.11];
  notes.forEach((n, idx) => {
    _scheduleCrystalTone(refPos, SOUND_CONFIG.notes[n], idx * 0.09, 2.2, gains[idx], 0.025, null, true);
  });
}

export const SoundEngine = {
  SOUND_CONFIG,
  initSoundSystemListeners,
  unlockAudioSystem,
  isSoundUnlocked,
  onSoundStateChange,
  updateSoundListener,
  updateSoundNearFairies,
  setDeskDestroyedMuteState,
  syncDestroyedDesksAndMutedFairies,
  resetSoundSimState,
  silenceAllContinuousTracks,
  playPilotStateChangeCue,
  wingUpdate,
  chargeUpdate,
  restUpdate,
  playPlugIn,
  playUnplug,
  playDeath,
  playDeskFault,
  playDeskDestroyed,
  playBond,
  playBirth,
  playFactUnlockHint,
  playFinalDoorOpenSound,
  removeFairy,
  setMasterSoundVolume,
  getMasterSoundVolume,
  setSoundMuted,
  toggleSoundMute,
  isSoundMuted,
  setSoundBackgroundSuspended,
  getSoundVoiceStats,
  getSoundOutputPeak,
  triggerSoundTestByKey,
  playAllSoundTestsSequentially,
  _soundState,
};

export default SoundEngine;
