import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORIES_DIR = path.resolve(__dirname, 'public/stories');

function listSortedStoryBatchFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath)
    .filter((name) => /^stories_batch.*\.json$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

function buildStoriesIndexObject(dirPath) {
  const batchNames = listSortedStoryBatchFiles(dirPath);
  return {
    version: 1,
    facts: 'stories/facts.json',
    batches: batchNames.map((name) => `stories/${name}`),
  };
}

function writeStoriesIndexIfChanged(dirPath) {
  if (!fs.existsSync(dirPath)) return;
  const indexObj = buildStoriesIndexObject(dirPath);
  const nextText = `${JSON.stringify(indexObj, null, 2)}\n`;
  const indexPath = path.join(dirPath, 'stories_index.json');
  const prevText = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : '';
  if (prevText !== nextText) {
    fs.writeFileSync(indexPath, nextText, 'utf8');
  }
}

/**
 * 自動掃描 public/stories/ 內所有 stories_batch*.json 並同步產生／即時回應 stories_index.json，
 * 使前端無須寫死任何批次檔名，新增或刪除批次檔時完全不需修改程式碼。
 */
function syncStoriesIndexPlugin() {
  return {
    name: 'sync-stories-index',
    buildStart() {
      writeStoriesIndexIfChanged(STORIES_DIR);
    },
    configureServer(server) {
      writeStoriesIndexIfChanged(STORIES_DIR);
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (cleanUrl.endsWith('/stories/stories_index.json')) {
          writeStoriesIndexIfChanged(STORIES_DIR);
          const payload = JSON.stringify(buildStoriesIndexObject(STORIES_DIR), null, 2);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(payload);
          return;
        }
        next();
      });
    },
  };
}

/**
 * 移除 Three.js r187 DRACOLoader.js 內部未使用的預設 new URL('../libs/draco/...', import.meta.url) 資產參考，
 * 避免 Vite 額外複製 5 份約 1.28 MB 的重複解碼器至 dist/assets/（本專案統一使用 public/draco/ 本地解碼器）。
 */
function stripUnusedThreeDracoAssetsPlugin() {
  return {
    name: 'strip-unused-three-draco-assets',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('three/examples/jsm/loaders/DRACOLoader.js')) return null;
      const patched = code.replace(
        /new URL\(\s*'\.\.\/libs\/draco\/[^']+'\s*,\s*import\.meta\.url\s*\)\.toString\(\)/g,
        "''"
      );
      return patched !== code ? { code: patched, map: null } : null;
    },
  };
}

// 本機開發與靜態檢視預設使用 './'；部署 GitHub Pages 時可透過環境變數 VITE_BASE_PATH='/<repo-name>/' 或 --base 指定
const resolvedBase = process.env.VITE_BASE_PATH || './';

export default defineConfig({
  base: resolvedBase,
  plugins: [syncStoriesIndexPlugin(), stripUnusedThreeDracoAssetsPlugin()],
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) {
            return 'three';
          }
          return undefined;
        },
      },
    },
  },
});
