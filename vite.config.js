import { defineConfig } from 'vite';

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
  plugins: [stripUnusedThreeDracoAssetsPlugin()],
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
