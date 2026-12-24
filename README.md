# After the Dome
空靈 Aerae 的世界

以 Vite + Three.js 建構的即時 3D 建築生態檢視與規則模擬專案，搭配純 JavaScript 可重現種子規則引擎、分層 A* 導航網格與 Web Audio API 即時合成音效系統。這個世界住著名為 Aerae 的機械精靈（單數 Aera，中文「空靈」），約 10 公分高，半透明銀袍，以薄膜太陽能翅膀與 USB 充電維生。

---

## 本機啟動與指令

### 環境需求
- Node.js `20+`（建議 `22.14.0`）
- 支援 WebGL 2.0 與 Web Audio API 之現代瀏覽器（Chrome、Safari、Edge、Firefox）

### 安裝與執行
```bash
# 安裝鎖定版本相依套件
npm ci

# 啟動本機開發伺服器
npm run dev

# 建置生產環境檔案至 dist/
npm run build

# 預覽建置結果（可搭配 --base 驗證子路徑部署）
npm run preview
```

### 自動化驗證腳本
```bash
# 執行 300 遊戲日純規則引擎無畫面測試（含同種子雙跑一致性與單元驗證）
npm run sim:test

# 重新建置離線導航資料 public/nav.json
npm run nav:build

# 驗證 48 台與 192 台桌機路徑可達性與零碰撞檢查
npm run nav:test
```

### 重新產生 3D 世界與標記資料（Blender）
`public/world_markers.json` 已保留於版本控制供網頁直接讀取；`blender/world_markers.json` 則列入 `.gitignore` 不重複提交。若修改 `blender/build_world.py` 後需重新產出 `public/world.glb`、`public/trees.json` 以及同步輸出至 `blender/world_markers.json` 與 `public/world_markers.json` 兩處的標記與碰撞資料，請於專案根目錄執行：
```bash
# 重新建置世界模型並同步輸出 blender/world_markers.json 與 public/world_markers.json
blender -b -P blender/build_world.py -- --stage D

# 執行 GLB 結構、可達性與禁區驗證
blender -b -P blender/verify_glb.py -- --stage D
```

### GitHub Pages 部署設定
- `vite.config.js` 預設 `base` 為 `'./'`（適合本機預覽與相對路徑託管）。
- 透過環境變數 `VITE_BASE_PATH='/<repo-name>/'` 或 `vite build --base=/<repo-name>/` 可自動切換子路徑部署；所有 `glb`、Draco 解碼器與 `json` 資源皆自動跟隨 `import.meta.env.BASE_URL` 解析。
- `.github/workflows/deploy.yml` 已配置於推送至 `main` 分支時自動執行 `npm ci`、`npm run build` 並部署至 GitHub Pages。

---

## 操作與介面說明

- **開場與主選單**：
  - 第一次進站依序顯示故事、怎麼玩、選擇模式；之後直接進入模式選擇（以 localStorage 的 `aerae.introSeen` 記錄）。
  - 三種模式：觀察、附身探索、解謎。「設定」可調整世界大小（桌面預設中、手機預設小）、畫質與聲音；改變世界大小會重新建立世界。
  - 有世界存檔時會顯示「繼續上次的進度」；選擇開始新世界會先確認，才取代舊存檔。
  - 面板內的「主選單」可隨時返回，期間模擬暫停。
- **單一面板**：畫面上方只有一條，顯示時間、附身的精靈與電量（未附身時為日夜與速度）。
  - 「展開」後有精靈資訊、線索板、主選單、設定；解謎模式另有桌機目錄與 1–6 倍速。點選精靈或桌機時，資訊也顯示在這裡。
  - 時間速度、視角、統計、事件、存檔都在「設定」內；除錯、效能快照與熱度圖在「設定 → 進階」（桌面版，`D`）。
- **手機與觸控**：預設為解謎模式、小世界、低畫質。展開面板點「桌機目錄」，再點一張桌機即自動飛過去，抵達後按「閱讀」。
  - 手動飛行：左下搖桿水平移動，▲／▼ 升降，單指拖曳轉視角，雙指縮放距離；右下角為「視角」（第一／第三人稱）與「附身／離開」。
- **localStorage**：`aerae.settings`（畫質、聲音、音量、世界大小、上次模式）、`aerae.panel`（面板是否展開）、`aerae.introSeen`。

- **滑鼠點選檢視**：
  - 左鍵點擊**精靈**（近、中、遠三級皆支援）：檢視編號、年齡、電量、健康、色相、出生與目前桌機、父母、伴侶與共處時數、五項個性特質、最近 10 筆事件及可展開之 `memoryLog`，並於場景繪製當日飛行軌跡與目標。
  - 左鍵點擊**桌機**（`1..192`）：檢視棟別／樓層／房號、狀態（正常／故障／損毀／未啟用）、距離修復剩餘天數、目前與歷任擁有者及 `memoryLog`。
  - 再次點擊同一目標、點擊空白處或按 `Esc` 可取消選取。
- **鏡頭控制**：
  - **軌道模式（預設）**：左鍵拖曳旋轉、右鍵拖曳平移、滾輪縮放。
  - **跟隨鏡頭**：於選取精靈面板點擊「跟隨鏡頭」，相機平滑跟隨精靈（預設距離 `0.80 m`、高度偏移 `+0.28 m`，可由滑桿微調）。
  - **第一人稱**：於選取精靈面板點擊「第一人稱」，由精靈雙眼位置隨視線飛行。
  - **飛行模式**：按 `F` 切換自由飛行（`WASD` 前後左右、`Q/E` 升降、`Shift` 加速）。
- **聲音系統**：
  - 因瀏覽器自動播放限制，首次點擊畫面或按下按鍵後才會啟動 `AudioContext` 即時合成。
  - 僅相機附近的近級精靈（最多 8 隻翅膀聲）發出空間化清脆合成音，總瞬間複音上限為 12。

### 鍵盤快捷鍵

| 按鍵 | 功能 |
| :---: | :--- |
| `1` – `5` | 平滑緩動切換預設視角（鳥瞰 / 大廳 / 凹口花園 / 環城步道 / 精靈特寫） |
| `0` | 切換精靈低空視角（`0.1 m`） |
| `Space` | 暫停 / 繼續模擬 |
| `M` | 切換靜音 / 恢復聲音 |
| `F` | 切換軌道相機 / 自由飛行模式 |
| `X` | 切換精靈長袍透視檢查模式（`25%` 不透明度） |
| `D` | 開關「設定」內的進階（預設隱藏） |
| `Esc` | 取消選取 / 退出跟隨或第一人稱視角 / 關閉視窗 |
| `?` | 開關鍵盤與滑鼠快捷鍵說明 |

---

## 技術架構與規則摘要

### 模組結構
- `src/main.js`：應用程式入口、渲染迴圈、緩動與跟隨鏡頭、背景分頁保護與模組整合。
- `src/world.js` / `src/desks.js` / `src/sky.js`：Draco 壓縮 `world.glb` 載入、五種植栽與 192 台桌機／重複設施自動 `InstancedMesh` 化、8 盞動態光源池與中性白光天空。
- `src/fairy.js` / `src/fairyManager.js` / `src/fairyMotion.js`：精靈完整內部構造模型、近／中／遠三級距離分級（GPU 頂點著色器拍翅）與臨界阻尼自然化飛行姿態。
- `src/quality.js` / `src/perf.js`：低／中／高畫質預設、自動品質升降級（連續低幀降級與高幀升級含防震盪冷卻）、行動裝置輕量降載與效能監控。
- `src/sim/`：純資料可序列化規則引擎（`mulberry32` 固定種子亂數，與繪圖幀率分離之 `0.1 s` 固定步長）與世代個性特質。
- `src/nav/`：四層室內加戶外分層粗細網格 A*、淨空距離場多變體路線與有界快取。
- `src/sound.js`：零外部音檔之 Web Audio API 五聲音階水晶／風鈴即時合成器。
- `src/simGui.js` / `src/debugViz.js`：中性淺色介面、俯視停留熱度圖與選取路徑 3D 標示。

### 核心生態規則摘要
- **時間與壽命**：1 遊戲日 = `600` 秒真實時間（前 `60%` 為白天日照期）；精靈壽命上限約 `500` 遊戲日（每日基礎老化 `0.2%`）。
- **充放電與狀態機**：戶外日間日照充電，室內與移動依健康等級消耗電量；依序循環 `OUTSIDE → GOING_HOME → PLUGGING_IN → RESTING → UNPLUGGING` 五種狀態。
- **社交與繁衍**：兩隻精靈於室內近距累積共處滿 `100` 小時結成伴侶；條件滿足且有空置桌機時繁衍子代（色相採圓周平均含 `5%` 突變，個性特質承襲雙親平均加微幅變異）。
- **桌機狀態與記憶**：桌機具正常（`OK`）、故障（`FAULTY`，3 日自動修復）與損毀（`DESTROYED`，5 日更換硬碟復原）狀態；故障或損毀期間擁有者進入失憶狀態，新擁有者可讀取桌機保留之 `memoryLog`。

---

## 授權聲明

Copyright (c) 2026 yiiann. All rights reserved.

本專案原始碼與內容僅供檢視，未經作者書面許可，不得複製、修改、散布或用於商業用途（詳見 `LICENSE`）。

第三方程式庫與解碼器聲明：
- `three`（`0.187.0`）：MIT License
- `public/draco/`（Google Draco WebAssembly / JS 解碼器）：Apache License 2.0

---

## 作者

yiiann

保留所有權利，見 `LICENSE`。
