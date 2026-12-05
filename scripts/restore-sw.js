/* eslint-disable no-console */

/**
 * 構建後還原 StreamSaver 的 Service Worker（P2-12）。
 *
 * ## 背景
 *
 * `next-pwa` 在 `NODE_ENV=production` 且非雲平臺時會啟用，並把生成的
 * workbox SW 寫到 `public/sw.js`——**直接覆蓋專案自帶的 StreamSaver SW**。
 *
 * 而 `ServiceWorkerRegistration.tsx` 註冊的正是 `/sw.js`，它期待的是
 * StreamSaver 的訊息協議（`postMessage` + `event.ports[0]`）。被換成
 * workbox SW 之後，`fetch('/sw.js', {method:'HEAD'})` 依然返回 200，
 * 註冊"成功"，但邊下邊存（`AddDownloadModal` 的流式下載）會**靜默失效**。
 *
 * 之前一直靠人工在構建後 `cp` 回去，Docker 構建路徑上則完全沒人處理
 * （`COPY --from=builder /app/public`），所以自託管部署的下載功能是壞的。
 *
 * ## 本指令碼做的事
 *
 * 1. 用 `scripts/assets/streamsaver-sw.js` 覆蓋 `public/sw.js`
 * 2. 清掉 next-pwa 的產物：`workbox-*.js`、`sw.js.map`、`worker-*.js`
 *
 * 於是 `pnpm build` 結束後的工作區是乾淨的，`git status` 不會出現噪聲，
 * Docker 映象裡也是正確的 SW。
 *
 * > `scripts/assets/streamsaver-sw.js` 是**唯一真源**。要升級 StreamSaver
 * > 的 SW，改那個檔案；`public/sw.js` 會在每次 `pnpm build` 後從它重建
 * > （`public/sw.js` 仍然入庫，因為 Cloudflare / Vercel 構建不走 next-pwa）。
 */

const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const SOURCE = path.join(ROOT, 'scripts', 'assets', 'streamsaver-sw.js');
const TARGET = path.join(ROOT, 'public', 'sw.js');
const PUBLIC_DIR = path.join(ROOT, 'public');

/** next-pwa 會寫到 public/ 的產物，全部按檔名字首清理 */
const GENERATED_PREFIXES = ['workbox-', 'worker-'];
const GENERATED_EXACT = ['sw.js.map'];

function removeGeneratedArtifacts() {
  let removed = 0;
  let entries = [];

  try {
    entries = fs.readdirSync(PUBLIC_DIR);
  } catch {
    return removed;
  }

  for (const name of entries) {
    const isGenerated =
      GENERATED_EXACT.includes(name) ||
      GENERATED_PREFIXES.some((prefix) => name.startsWith(prefix));
    if (!isGenerated) continue;

    try {
      fs.rmSync(path.join(PUBLIC_DIR, name), { force: true });
      removed += 1;
    } catch (error) {
      console.warn(`⚠️  無法刪除 ${name}: ${error.message}`);
    }
  }

  return removed;
}

function main() {
  if (!fs.existsSync(SOURCE)) {
    console.error(`❌ 找不到原始 Service Worker: ${SOURCE}`);
    process.exit(1);
  }

  const pristine = fs.readFileSync(SOURCE);

  // 內容一致時跳過寫入，避免汙染檔案的 mtime（Next.js 的增量構建會看它）
  let alreadyCorrect = false;
  try {
    alreadyCorrect = fs.readFileSync(TARGET).equals(pristine);
  } catch {
    alreadyCorrect = false;
  }

  if (alreadyCorrect) {
    console.log('✅ public/sw.js 未被 next-pwa 覆蓋，無需還原');
  } else {
    fs.mkdirSync(path.dirname(TARGET), { recursive: true });
    fs.writeFileSync(TARGET, pristine);
    console.log('✅ 已還原 public/sw.js（StreamSaver）');
  }

  const removed = removeGeneratedArtifacts();
  if (removed > 0) {
    console.log(`🧹 已清理 ${removed} 個 next-pwa 產物`);
  }
}

main();
