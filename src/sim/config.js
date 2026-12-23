// ==================== src/sim/config.js：3D 世界、導航與 p5 規則對接層設定 ====================
// 注意：本檔案獨立於 src/sim/rules.js，不修改 rules.js 內任何原始規則常數。
//
// 【WORLD_DISTANCE_SCALE = 0.15 推導依據（舊值 0.22 為直線穿牆版推導）】
// 1. 歷史沿革與推導依據對照：
//    - legacy (p5 版) 為單室 12 m × 8 m 接 12 m × 5 m 露台：
//      桌機至陽光邊界距離 2.1–5.6 m（至露台中段 4.6–8.1 m），單趟飛行耗電約佔滿電 1.5%–5.5%。
//    - 舊值 0.22（直線版推導）：假設精靈無碰撞水平直線穿牆飛向最近 sdfFlower2D > 0 邊界（距離約 9.8–11.3 m，無垂直跨樓層），
//      以 0.22 將直線距離折算回 p5 版耗電範圍。
//    - 現值 0.15（A* 導航版推導，對齊高樓層往返耗電）：
//      接入真實走廊、門洞、二樓玻璃步橋與 shaft_k 垂直飛行井後，3F/4F 精靈往返 2F 戶外中庭單趟實走 50–63 m，
//      且包含 6.5–11.0 m 垂直井升降（rules.js 爬升耗電倍率 climbCostMultiplier = 3.0×、衰退期耗電 1.3×）。
//      在舊值 0.22 下，4F 每日基本往返耗電達 11.7%–13.7%，使 431–447 日（健康上限 < 13.7%）精靈無法撐過 450 日老死門檻；
//      下調為 0.15 後，高樓層單趟與每日往返耗電對齊回 p5 版預算（4F 最遠房亦可存活至 455–461 日 >= 450 日自然老死）。
//      • 3D 視覺飛行速度 v_3D = v_rule / WORLD_DISTANCE_SCALE：
//        水平基準速度：0.90 m/s ÷ 0.15 = 6.00 m/s（以 8× 顯示身高 0.80 m 計 = 7.50 倍顯示身高／秒）
//        垂直升降基準速度：0.40 m/s ÷ 0.15 ≈ 2.6667 m/s（以 8× 顯示身高 0.80 m 計 = 3.33 倍顯示身高／秒）
// 2. 導航整合與選項 B + D 設定：
//    (1) 自家桌機懸停偏移維持 USB_FRONT_HOVER_OFFSET_M = 0.50 m（對自家 collider_desk_N 豁免，其餘嚴格碰撞）。
//    (2) 2F–4F 以 2F 戶外中庭為主要陽光充電區，1F 走 door_out_k；允許以「欄杆上緣 + 0.25 m」飛越中庭與步道欄杆。
//    (3) WORLD_DISTANCE_SCALE 設為 0.15（導航版高樓層往返耗電對齊值）。
//    (4) 【選項 B.1】社交點改為每座屋每層各一個（6 × 4 = 24 個），位於該層環形陽台 (r_lobe 10.0–12.5 m) 淨空區，
//        避開 105° 電梯柱與 255° 樓梯盒，各層方位角錯開避免跨樓層水平共處，精靈只在自己桌機所在樓層社交。
//    (5) 【選項 B.2/B.3】低電量 (charge < 0.30 × health) 或高齡 (health < 40%) 精靈不去 y=0 凹口花園與環城步道，
//        只在自己樓層與最近陽光區活動，且充電選點固定選最近陽光槽位不繞遠；年輕健康精靈保留花園與環城閒晃。
//    (6) 【選項 D.1/D.2】啟動時預熱所有桌機↔陽光點、桌機↔同層社交點等核心路徑快取，預熱後單幀 A* 冷算上限 3 筆；
//        陽台社交槽與 2F 中庭陽光槽皆採多槽位排列（間距 ≥ 0.28 m，社交槽仍在 0.60 m 社交距離內）並加高度錯層。

export const WORLD_DISTANCE_SCALE = 0.15;
export const WORLD_DISTANCE_SCALE_MIN = 0.1;
export const WORLD_DISTANCE_SCALE_MAX = 1.0;

// 預設開啟 A* 分層導航（GUI 可切換回直線飛行模式做對照）
export const DEFAULT_USE_NAVIGATION = true;

// (1) 桌機拔出與插入的地面起降／上方懸停水平前移距離：usbPos 正前方 0.50 m（自家 collider_desk_N 豁免）
export const USB_FRONT_HOVER_OFFSET_M = 0.50;

// 戶外陽光充電目標點：離精靈當前位置最近之 sdfFlower2D > 0 邊界往外 2–4 m（直線對照模式亦沿用）
export const SUN_BOUNDARY_OUT_MIN_M = 2.0;
export const SUN_BOUNDARY_OUT_MAX_M = 4.0;

// (2) 巡航高度與欄杆飛越高度（高度 = 欄杆上緣 + 0.25 m）
export const FLOOR_CRUISE_OFFSET_M = 0.35;          // 樓層標準低空巡航高度：yf + 0.35 m
export const RAILING_FLYOVER_MARGIN_M = 0.25;       // 飛越欄杆上緣淨空：+0.25 m
export const BALCONY_RAILING_HEIGHT_M = 1.10;       // 2F–4F 陽台與中庭玻璃欄杆高度：1.10 m（飛越高度 = yf + 1.35 m）
export const SHAFT_RAIL_HOP_OFFSET_M = BALCONY_RAILING_HEIGHT_M + RAILING_FLYOVER_MARGIN_M; // 1.35 m
export const COURTYARD_FLOOR_Y_M = 4.5;
export const COURTYARD_RAIL_HOP_Y_M = COURTYARD_FLOOR_Y_M + BALCONY_RAILING_HEIGHT_M + RAILING_FLYOVER_MARGIN_M; // 5.85 m
export const RING_RAILING_HEIGHT_M = 0.99;          // 環城步道外緣玻璃欄杆高度：0.99 m
export const RING_RAIL_HOP_Y_M = RING_RAILING_HEIGHT_M + RAILING_FLYOVER_MARGIN_M; // 1.24 m

// 導航轉角圓角半徑（公尺，產生圓弧後仍須通過碰撞體檢查）
export const NAV_CORNER_ROUND_RADIUS_M = 0.45;

// 【B.3】年輕健康精靈 (health >= 40% 且非低電量) 閒晃時前往 y=0 凹口花園或環城步道的機率
export const OUTDOOR_LEISURE_GROUND_VISIT_CHANCE = 0.22;

// shaft_k 垂直飛行井淨空方位角（度，完全避開 105° 電梯柱、255° 樓梯盒與 165°–195° 頸部缺口）
export const SHAFT_CLEAR_ANGLES_DEG = Object.freeze([
  0, 15, 30, 45, 60, 75, 90, 120, 135, 150, 210, 225, 285, 300, 315, 330, 345,
]);

// ==================== 【選項 B.1 & D.2】每座屋每層環形陽台社交點 (6 × 4 = 24 處) ====================
// r_lobe 介於 10.0–12.5 m 之間，取 11.55 m 陽台走道淨空中心；
// 1F..4F 各取不同淨空方位角（皆避開 105° 電梯柱、255° 樓梯盒、花槽與長椅，且樓層間水平相距 > 2.4 m >> 0.60 m）
export const BALCONY_SOCIAL_RADIUS_M = 11.55;
export const BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG = Object.freeze([0, 348, 334, 26]); // 依序對應 1F, 2F, 3F, 4F
export const BALCONY_SOCIAL_SLOT_COUNT = 8;
export const BALCONY_SOCIAL_SLOT_SPACING_M = 0.285;       // 沿陽台切向槽位間距 >= 0.28 m（且多數槽對水平距離 < 0.60 m）
export const BALCONY_SOCIAL_RADIAL_HALF_SPAN_M = 0.125;   // 內外雙弧半間距 (r = 11.425 m / 11.675 m，對角間距 0.288 m >= 0.28 m)
export const BALCONY_SOCIAL_HEIGHT_OFFSETS_M = Object.freeze([
  0.00, 0.11, -0.08, 0.16, 0.06, -0.10, 0.14, -0.04,
]);

// 相容匯出舊名稱（供直線對照模式或外部工具讀取）
export const LOBE_SOCIAL_SHAFT_ANGLE_DEG = BALCONY_SOCIAL_ANGLES_BY_FLOOR_DEG[0];
export const LOBE_SOCIAL_SHAFT_RADIUS_M = BALCONY_SOCIAL_RADIUS_M;
export const LOBE_SOCIAL_FLOOR_Y_M = 0.0;
export const LOBE_SOCIAL_CLUSTER_RADIUS_M = 0.28;

// ==================== 【選項 D.2】2F 戶外中庭與 1F 出口陽光充電槽位排列 ====================
export const COURTYARD_SUN_SLOTS_PER_BRIDGE = 8;
export const COURTYARD_SUN_SLOT_SPACING_M = 0.42;         // 槽位間距 >= 0.28 m
export const COURTYARD_SUN_HEIGHT_OFFSETS_M = Object.freeze([
  0.00, 0.12, -0.08, 0.18, 0.06, -0.10, 0.15, -0.04,
]);

// ==================== 【選項 D.1】啟動預熱與執行期單幀冷快取 A* 上限 ====================
export const PREWARM_ROUTES_ON_INIT = true;
export const MAX_COLD_ASTAR_PER_FRAME = 3;                // 預熱後單幀 A* 冷算上限 3 筆，超過排隊至下一幀

// ==================== 個性、路線變體與日常行為多樣化設定 ====================
export const DEFAULT_BEHAVIOR_DIVERSITY = 0.7;            // 行為多樣化強度預設 0.7（0 = 一致行為對照基準，1 = 最大多樣化）
export const PERSONALITY_MUTATION_HALF_SPAN = 0.10;       // 子代個性特質遺傳突變幅度（雙親平均 ±10%）
export const ROUTE_VARIANT_COUNT = 5;                     // 每條路線支援 5 組變體快取 (V0 最短基準 + V1..V4 不同淨空車道／shaft／圓弧)
export const MAX_ROUTE_LENGTH_RATIO = 1.30;               // 候選路線變體長度硬上限：不得超過最短路徑的 1.30 倍
export const MAX_ROUTE_CACHE_ENTRIES = 12000;             // 路線快取上限，防止記憶體無界膨脹

// 過 shaft_k 的 8 個均勻分布淨空方位角（度，全數避開 105° 電梯柱、255° 樓梯盒與 165°–195° 頸部缺口）
export const SHAFT_EIGHT_CLEAR_ANGLES_DEG = Object.freeze([
  0, 45, 90, 135, 210, 285, 315, 345,
]);

// 飛行高度偏好偏移半幅：在標準巡航高度 yf + 0.35 m 上下偏移 ±0.13 m（即 yf + 0.22..0.48 m，嚴格在碰撞切片 0.15..1.05 m 內）
export const CRUISE_HEIGHT_PREF_HALF_SPAN_M = 0.13;

// 清晨拔出與傍晚返家 punctuality 時間偏移幅度（秒，實際套用時仍須通過返家路徑時間與電量安全餘裕夾限）
export const DAWN_UNPLUG_MAX_DELAY_SEC = 26.0;            // 守時度低者清晨最晚延後約 26s 拔出（高齡精靈自動收斂至 <= 4s）
export const EVENING_HOME_MAX_EARLY_SEC = 20.0;           // 守時度高者傍晚最多提早 20s 返家
export const EVENING_HOME_MAX_LATE_SEC = 16.0;            // 守時度低者傍晚最多延後 16s 返家（須滿足返家時間×1.35 + 保留量）

// 俯視停留熱度圖統計網格（涵蓋 [-128m, +128m]，每格 2m × 2m）
export const HEATMAP_GRID_RES = 128;
export const HEATMAP_HALF_EXTENT_M = 128.0;
