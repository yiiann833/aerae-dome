// ==================== src/sim/personality.js：精靈個性特質、遺傳突變與偏愛地點純函式模組 ====================
// 原則：不修改 src/sim/rules.js，不依賴 Three.js 與 DOM，所有隨機皆經由傳入之確定性種子亂數 rng。

import { clamp } from './rules.js';
import {
  PERSONALITY_MUTATION_HALF_SPAN,
  CRUISE_HEIGHT_PREF_HALF_SPAN_M,
  DAWN_UNPLUG_MAX_DELAY_SEC,
  EVENING_HOME_MAX_EARLY_SEC,
  EVENING_HOME_MAX_LATE_SEC,
} from './config.js';

export const PERSONALITY_TRAIT_KEYS = Object.freeze([
  'wanderlust',
  'sociability',
  'punctuality',
  'heightPref',
  'routeStyle',
]);

export const PERSONALITY_TRAIT_LABELS = Object.freeze({
  wanderlust: '好奇 wanderlust',
  sociability: '社交 sociability',
  punctuality: '守時 punctuality',
  heightPref: '高度 heightPref',
  routeStyle: '路線 routeStyle',
});

export const PLACE_CATEGORY_LABELS = Object.freeze({
  sun_slot: '陽光槽位',
  balcony: '環形陽台',
  window: '窗邊觀景',
  glass_bridge: '玻璃步橋',
  ring_rest: '環城休憩座',
  ring_bench: '環城長椅',
  ring_planter: '環城花槽',
  ring_sculpture: '環城雕塑',
  court_garden: '凹口花圃',
  court_prop: '花園設施',
  garden: '凹口花園',
  ring_walk: '環城步道',
  desk: '桌機',
});

function roundTrait(v) {
  return Number(clamp(Number(v) || 0, 0, 1).toFixed(4));
}

/**
 * 依精靈所屬圓形屋 lobe (1..6) 與樓層 floor (1..4)，從全體候選地點池挑選適合放入 favoritePlaces 的候選錨點
 * （涵蓋：陽光槽位、環城步道休息座、長椅、雕塑、花槽、凹口花圃與花園設施、玻璃步橋、窗邊）
 */
export function selectFavoritePlacesFromPool(candidatePool = [], lobe = 1, floor = 1, count = 2, rng) {
  const nPick = Math.max(1, Math.min(3, Math.trunc(Number(count) || 2)));
  if (!Array.isArray(candidatePool) || candidatePool.length === 0) {
    // 無導航資料時的純規則回退候選鍵
    const fallback = [
      `sun_slot:lobe_${lobe}`,
      `window:${lobe}_${floor}_0`,
      `bridge:${lobe}_a`,
      `ring_rest:sec_${lobe}`,
      `court_garden:notch_${lobe}`,
    ];
    const picked = [];
    const used = new Set();
    for (let i = 0; i < nPick && i < fallback.length; i++) {
      const idx = Math.floor(rng.next() * fallback.length) % fallback.length;
      let chosen = fallback[idx];
      for (let step = 0; step < fallback.length && used.has(chosen); step++) {
        chosen = fallback[(idx + step) % fallback.length];
      }
      used.add(chosen);
      picked.push(chosen);
    }
    return picked;
  }

  const adjNotchA = lobe;
  const adjNotchB = (lobe % 6) + 1;

  // 給予同屋／相鄰凹口與扇區的地點較高權重，確保偏愛地點在日常活動半徑內真正可達且常被造訪
  const weighted = [];
  let totalW = 0;
  for (let i = 0; i < candidatePool.length; i++) {
    const item = candidatePool[i];
    if (!item || !item.key) continue;
    let w = 1.0;
    if (item.lobe === lobe) {
      w = item.floor === floor ? 4.5 : 2.8;
    } else if (item.notch === adjNotchA || item.notch === adjNotchB || item.sector === adjNotchA || item.sector === adjNotchB) {
      w = 3.6;
    } else {
      w = 0.35;
    }
    weighted.push({ key: item.key, category: item.category || 'other', w });
    totalW += w;
  }

  const picked = [];
  const usedKeys = new Set();
  const usedCats = new Set();

  for (let k = 0; k < nPick && weighted.length > 0; k++) {
    let effTotal = 0;
    for (let i = 0; i < weighted.length; i++) {
      const it = weighted[i];
      if (usedKeys.has(it.key)) continue;
      // 鼓勵 1–3 個偏愛地點涵蓋不同種類（例如：環城休憩座 + 窗邊 + 花圃）
      const catMult = usedCats.has(it.category) ? 0.35 : 1.0;
      effTotal += it.w * catMult;
    }
    if (effTotal <= 1e-9) break;

    let r = rng.next() * effTotal;
    let chosen = null;
    for (let i = 0; i < weighted.length; i++) {
      const it = weighted[i];
      if (usedKeys.has(it.key)) continue;
      const catMult = usedCats.has(it.category) ? 0.35 : 1.0;
      r -= it.w * catMult;
      if (r <= 0) {
        chosen = it;
        break;
      }
    }
    if (!chosen) {
      chosen = weighted.find((x) => !usedKeys.has(x.key));
    }
    if (chosen) {
      usedKeys.add(chosen.key);
      usedCats.add(chosen.category);
      picked.push(chosen.key);
    }
  }

  return picked;
}

/**
 * 產生初代精靈個性（0–1 特質值 + 1–3 個偏愛地點 + ±10% 顯示速度差異係數）
 */
export function createFirstGenPersonalityPure(rng, { lobe = 1, floor = 1, candidatePool = [] } = {}) {
  const wanderlust = roundTrait(rng.next());
  const sociability = roundTrait(rng.next());
  const punctuality = roundTrait(rng.next());
  const heightPref = roundTrait(rng.next());
  const routeStyle = roundTrait(rng.next());
  const favCount = 1 + (Math.floor(rng.next() * 3) % 3); // 1..3 個
  const favoritePlaces = selectFavoritePlacesFromPool(candidatePool, lobe, floor, favCount, rng);

  // 顯示層專用：±10% 視覺平滑速度差異與基準拍翅頻率差異（不影響模擬速度與耗電）
  const displaySpeedFactor = Number((0.90 + rng.next() * 0.20).toFixed(4));
  const wingBaseFreqFactor = Number((0.90 + rng.next() * 0.20).toFixed(4));

  return {
    generation: 1,
    wanderlust,
    sociability,
    punctuality,
    heightPref,
    routeStyle,
    favoritePlaces,
    displaySpeedFactor,
    wingBaseFreqFactor,
  };
}

/**
 * 子代個性遺傳：雙親特質平均 + 小幅突變（±10%），與顏色遺傳同一套流程並可完整 serialize
 */
export function computeOffspringPersonalityPure(
  parentA,
  parentB,
  rng,
  {
    lobe = 1,
    floor = 1,
    candidatePool = [],
    mutationHalfSpan = PERSONALITY_MUTATION_HALF_SPAN,
  } = {}
) {
  const pA =
    parentA?.personality ||
    (parentA && typeof parentA.wanderlust === 'number'
      ? parentA
      : createFirstGenPersonalityPure(rng, { lobe, floor, candidatePool }));
  const pB =
    parentB?.personality ||
    (parentB && typeof parentB.wanderlust === 'number'
      ? parentB
      : createFirstGenPersonalityPure(rng, { lobe, floor, candidatePool }));

  const mutateMean = (a, b) => {
    const mean = 0.5 * ((Number(a) || 0.5) + (Number(b) || 0.5));
    const delta = rng.range(-mutationHalfSpan, mutationHalfSpan);
    return roundTrait(mean + delta);
  };

  const wanderlust = mutateMean(pA.wanderlust, pB.wanderlust);
  const sociability = mutateMean(pA.sociability, pB.sociability);
  const punctuality = mutateMean(pA.punctuality, pB.punctuality);
  const heightPref = mutateMean(pA.heightPref, pB.heightPref);
  const routeStyle = mutateMean(pA.routeStyle, pB.routeStyle);

  // 偏愛地點遺傳：合併雙親偏愛地點，高機率保留雙親偏愛並允許 1 處新地點突變（共 1–3 個）
  const avgFavLen = 0.5 * ((pA.favoritePlaces?.length || 2) + (pB.favoritePlaces?.length || 2));
  const favCount = clamp(Math.round(avgFavLen + rng.range(-0.65, 0.65)), 1, 3);
  const parentFavUnion = [];
  const seenParent = new Set();
  for (const k of [...(pA.favoritePlaces || []), ...(pB.favoritePlaces || [])]) {
    if (k && !seenParent.has(k)) {
      seenParent.add(k);
      parentFavUnion.push(k);
    }
  }

  const favoritePlaces = [];
  const used = new Set();
  for (let i = 0; i < favCount; i++) {
    const inheritFromParent = parentFavUnion.length > 0 && rng.next() < 0.72;
    if (inheritFromParent) {
      const avail = parentFavUnion.filter((k) => !used.has(k));
      if (avail.length > 0) {
        const pick = avail[Math.floor(rng.next() * avail.length) % avail.length];
        used.add(pick);
        favoritePlaces.push(pick);
        continue;
      }
    }
    const fresh = selectFavoritePlacesFromPool(candidatePool, lobe, floor, 3, rng).find((k) => !used.has(k));
    if (fresh) {
      used.add(fresh);
      favoritePlaces.push(fresh);
    }
  }
  if (favoritePlaces.length === 0) {
    const fb = selectFavoritePlacesFromPool(candidatePool, lobe, floor, 1, rng);
    if (fb[0]) favoritePlaces.push(fb[0]);
  }

  const speedMean = 0.5 * ((Number(pA.displaySpeedFactor) || 1.0) + (Number(pB.displaySpeedFactor) || 1.0));
  const wingMean = 0.5 * ((Number(pA.wingBaseFreqFactor) || 1.0) + (Number(pB.wingBaseFreqFactor) || 1.0));
  const displaySpeedFactor = Number(clamp(speedMean + rng.range(-0.04, 0.04), 0.90, 1.10).toFixed(4));
  const wingBaseFreqFactor = Number(clamp(wingMean + rng.range(-0.04, 0.04), 0.90, 1.10).toFixed(4));

  const genA = Number(pA.generation) || 1;
  const genB = Number(pB.generation) || 1;

  return {
    generation: Math.max(genA, genB) + 1,
    wanderlust,
    sociability,
    punctuality,
    heightPref,
    routeStyle,
    favoritePlaces,
    displaySpeedFactor,
    wingBaseFreqFactor,
  };
}

/**
 * 計算精靈個人巡航高度偏移（公尺），受行為多樣化強度 diversityStrength (0..1) 縮放
 */
export function getFairyCruiseHeightOffsetM(personality, diversityStrength = 0.7) {
  const div = clamp(Number(diversityStrength) || 0, 0, 1);
  if (div <= 1e-4 || !personality) return 0;
  const hPref = clamp(Number(personality.heightPref ?? 0.5), 0, 1);
  return (hPref - 0.5) * 2.0 * CRUISE_HEIGHT_PREF_HALF_SPAN_M * div;
}

/**
 * 計算當日清晨拔出延遲秒數與傍晚返家目標秒數偏移（尚未套用動態路徑耗電夾限前的個性偏好值）
 */
export function sampleDailyPunctualitySchedulePure(personality, diversityStrength, healthPct, rng) {
  const div = clamp(Number(diversityStrength) || 0, 0, 1);
  if (div <= 1e-4 || !personality) {
    return {
      dawnDelaySec: 0,
      eveningOffsetSec: 0,
    };
  }

  const punc = clamp(Number(personality.punctuality ?? 0.5), 0, 1);
  // 清晨拔出：守時度 1.0 -> ~0s 準時拔出；守時度 0.0 -> 稍晚拔出（高齡精靈自動收斂確保充足日照）
  const rawDawnDelay = (1.0 - punc) * DAWN_UNPLUG_MAX_DELAY_SEC * div + rng.range(-2.5, 4.5) * div;
  const maxSafeDawn = healthPct < 45 ? 3.5 : DAWN_UNPLUG_MAX_DELAY_SEC + 4.0;
  const dawnDelaySec = Number(clamp(rawDawnDelay, 0, maxSafeDawn).toFixed(2));

  // 傍晚返家（負值 = 提早返家，正值 = 稍晚返家；高齡精靈不延後返家）
  let rawEveOffset;
  if (punc >= 0.5) {
    const t = (punc - 0.5) * 2.0; // 0..1
    rawEveOffset = -t * EVENING_HOME_MAX_EARLY_SEC * div + rng.range(-3.0, 2.5) * div;
  } else {
    const t = (0.5 - punc) * 2.0; // 0..1
    rawEveOffset = t * EVENING_HOME_MAX_LATE_SEC * div + rng.range(-2.5, 3.0) * div;
  }
  if (healthPct < 42) {
    rawEveOffset = Math.min(0, rawEveOffset);
  }
  const eveningOffsetSec = Number(
    clamp(rawEveOffset, -EVENING_HOME_MAX_EARLY_SEC - 3.0, EVENING_HOME_MAX_LATE_SEC + 3.0).toFixed(2)
  );

  return {
    dawnDelaySec,
    eveningOffsetSec,
  };
}

/**
 * 將錨點鍵轉換為人類可讀的簡短中文名稱（供選取精靈面板顯示偏愛地點與當日行程）
 */
export function formatPlaceKeyLabel(key) {
  if (!key) return '無';
  const s = String(key);
  if (s.startsWith('desk:')) return `桌機 #${s.slice(5)}`;
  if (s.startsWith('sun_ct:')) {
    const m = s.match(/ct(\d+)/);
    return m ? `2F中庭#${m[1]}陽光槽` : '2F中庭陽光槽';
  }
  if (s.startsWith('sun_g:')) return `1F屋#${s.split(':')[1]?.split('_')[0] || ''}陽光槽`;
  if (s.startsWith('social:')) {
    const parts = s.slice(7).split('_');
    return `屋${parts[0]}・${parts[1]}F陽台`;
  }
  if (s.startsWith('window:')) {
    const parts = s.slice(7).split('_');
    return `屋${parts[0]}・${parts[1]}F窗邊`;
  }
  if (s.startsWith('bridge:')) {
    const parts = s.slice(7).split('_');
    return `屋${parts[0]}玻璃步橋`;
  }
  if (s.startsWith('ring_rest:')) return `環城休憩座(${s.slice(10)})`;
  if (s.startsWith('ring_bench:')) return `環城長椅(${s.slice(11)})`;
  if (s.startsWith('ring_planter:')) return `環城花槽(${s.slice(13)})`;
  if (s.startsWith('ring_sculpture:')) return `環城雕塑(${s.slice(15)})`;
  if (s.startsWith('court_prop:')) return `花園設施(${s.slice(11)})`;
  if (s.startsWith('court_garden:')) return `凹口花圃(${s.slice(13)})`;
  if (s.startsWith('garden:')) return `凹口花園(${s.slice(7)})`;
  if (s.startsWith('ring:')) return `環城步道(${s.slice(5)})`;
  return s;
}
