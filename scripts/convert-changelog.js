#!/usr/bin / env node

/* eslint-disable */

const fs = require('fs');
const path = require('path');

function parseChangelog(content) {
  const lines = content.split('\n');
  const versions = [];
  let currentVersion = null;
  let currentSection = null;
  let inVersionContent = false;

  for (const line of lines) {
    const trimmedLine = line.trim();

    // 匹配版本行: ## [X.Y.Z] - YYYY-MM-DD
    const versionMatch = trimmedLine.match(
      /^## \[([\d.]+)\] - (\d{4}-\d{2}-\d{2})$/
    );
    if (versionMatch) {
      if (currentVersion) {
        versions.push(currentVersion);
      }

      currentVersion = {
        version: versionMatch[1],
        date: versionMatch[2],
        added: [],
        changed: [],
        fixed: [],
        content: [], // 用於儲存原始內容，當沒有分類時使用
      };
      currentSection = null;
      inVersionContent = true;
      continue;
    }

    // 如果遇到下一個版本或到達檔案末尾，停止處理當前版本
    if (inVersionContent && currentVersion) {
      // 匹配章節標題
      if (trimmedLine === '### Added') {
        currentSection = 'added';
        continue;
      } else if (trimmedLine === '### Changed') {
        currentSection = 'changed';
        continue;
      } else if (trimmedLine === '### Fixed') {
        currentSection = 'fixed';
        continue;
      }

      // 匹配條目: - 內容
      if (trimmedLine.startsWith('- ') && currentSection) {
        const entry = trimmedLine.substring(2);
        currentVersion[currentSection].push(entry);
      } else if (
        trimmedLine &&
        !trimmedLine.startsWith('#') &&
        !trimmedLine.startsWith('###')
      ) {
        currentVersion.content.push(trimmedLine);
      }
    }
  }

  // 新增最後一個版本
  if (currentVersion) {
    versions.push(currentVersion);
  }

  // 後處理：如果某個版本沒有分類內容，但有 content，則將 content 放到 changed 中
  versions.forEach((version) => {
    const hasCategories =
      version.added.length > 0 ||
      version.changed.length > 0 ||
      version.fixed.length > 0;
    if (!hasCategories && version.content.length > 0) {
      version.changed = version.content;
    }
    // 清理 content 欄位
    delete version.content;
  });

  return { versions };
}

// 生成單引號字串字面量，轉義反斜槓與單引號，避免生成非法 TypeScript
function toTsStringLiteral(value) {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

// 按 Prettier 的預設風格輸出陣列內容（6 空格縮排 + 尾逗號），
// 保證生成結果與 lint-staged 格式化後的內容完全一致
function formatEntries(entries, emptyComment) {
  if (entries.length === 0) {
    return `      ${emptyComment}`;
  }

  return entries
    .map((entry) => `      ${toTsStringLiteral(entry)},`)
    .join('\n');
}

function generateTypeScript(changelogData) {
  const entries = changelogData.versions
    .map((version) => {
      return `  {
    version: '${version.version}',
    date: '${version.date}',
    added: [
${formatEntries(version.added, '// 無新增內容')}
    ],
    changed: [
${formatEntries(version.changed, '// 無變更內容')}
    ],
    fixed: [
${formatEntries(version.fixed, '// 無修復內容')}
    ]
  }`;
    })
    .join(',\n');

  return `// 此檔案由 scripts/convert-changelog.js 自動生成
// 請勿手動編輯

export interface ChangelogEntry {
  version: string;
  date: string;
  added: string[];
  changed: string[];
  fixed: string[];
}

export const changelog: ChangelogEntry[] = [
${entries}
];

export default changelog;
`;
}

const CURRENT_VERSION_PATTERN = /const CURRENT_VERSION = ['"`][^'"`]+['"`];/;
const CURRENT_VERSION_VALUE_PATTERN =
  /const CURRENT_VERSION = ['"`]([^'"`]+)['"`];/;

function getVersionTxtPath() {
  return path.join(process.cwd(), 'VERSION.txt');
}

function getVersionTsPath() {
  return path.join(process.cwd(), 'src/lib/version.ts');
}

function updateVersionFile(version) {
  const versionTxtPath = getVersionTxtPath();
  const expectedContent = `${version}\n`;
  try {
    if (
      fs.existsSync(versionTxtPath) &&
      fs.readFileSync(versionTxtPath, 'utf8') === expectedContent
    ) {
      console.log(`✅ VERSION.txt 已是最新: ${version}`);
      return false;
    }

    fs.writeFileSync(versionTxtPath, expectedContent, 'utf8');
    console.log(`✅ 已更新 VERSION.txt: ${version}`);
    return true;
  } catch (error) {
    console.error(`❌ 無法更新 VERSION.txt:`, error.message);
    process.exit(1);
  }
}

function updateVersionTs(version) {
  const versionTsPath = getVersionTsPath();
  try {
    const content = fs.readFileSync(versionTsPath, 'utf8');

    if (!CURRENT_VERSION_PATTERN.test(content)) {
      console.error('❌ 未在 src/lib/version.ts 中找到 CURRENT_VERSION 常量');
      process.exit(1);
    }

    // 替換 CURRENT_VERSION 常量
    const updatedContent = content.replace(
      CURRENT_VERSION_PATTERN,
      `const CURRENT_VERSION = '${version}';`
    );

    if (updatedContent === content) {
      console.log(`✅ version.ts 已是最新: ${version}`);
      return false;
    }

    fs.writeFileSync(versionTsPath, updatedContent, 'utf8');
    console.log(`✅ 已更新 version.ts: ${version}`);
    return true;
  } catch (error) {
    console.error(`❌ 無法更新 version.ts:`, error.message);
    process.exit(1);
  }
}

function verifyVersionFiles(latestVersion, expectedChangelogTs) {
  const problems = [];

  const versionTxtPath = getVersionTxtPath();
  if (!fs.existsSync(versionTxtPath)) {
    problems.push('VERSION.txt 不存在');
  } else {
    const actualVersion = fs.readFileSync(versionTxtPath, 'utf8').trim();
    if (actualVersion !== latestVersion) {
      problems.push(
        `VERSION.txt 為 ${actualVersion}，CHANGELOG 最新版本為 ${latestVersion}`
      );
    }
  }

  const versionTsPath = getVersionTsPath();
  if (!fs.existsSync(versionTsPath)) {
    problems.push('src/lib/version.ts 不存在');
  } else {
    const versionTsContent = fs.readFileSync(versionTsPath, 'utf8');
    const match = versionTsContent.match(CURRENT_VERSION_VALUE_PATTERN);
    if (!match) {
      problems.push('src/lib/version.ts 中未找到 CURRENT_VERSION 常量');
    } else if (match[1] !== latestVersion) {
      problems.push(
        `version.ts 中 CURRENT_VERSION 為 ${match[1]}，CHANGELOG 最新版本為 ${latestVersion}`
      );
    }
  }

  const outputPath = path.join(process.cwd(), 'src/lib/changelog.ts');
  if (!fs.existsSync(outputPath)) {
    problems.push('src/lib/changelog.ts 不存在');
  } else if (fs.readFileSync(outputPath, 'utf8') !== expectedChangelogTs) {
    problems.push('src/lib/changelog.ts 與 CHANGELOG 不同步');
  }

  if (problems.length > 0) {
    console.error('❌ 版本檔案不同步:');
    problems.forEach((problem) => console.error(`   - ${problem}`));
    console.error(
      '💡 請執行 `pnpm gen:version`（或 `node scripts/convert-changelog.js`）同步版本檔案'
    );
    process.exit(1);
  }

  console.log(`✅ 版本檔案已同步: ${latestVersion}`);
}

// 使用專案自身的 Prettier 設定格式化生成結果，
// 避免與 lint-staged 的格式化步驟互相覆蓋導致每次提交都產生大 diff
async function formatWithPrettier(source, filePath) {
  let prettier;
  try {
    prettier = require('prettier');
  } catch (error) {
    console.error(
      '❌ 未找到 prettier，無法格式化生成檔案，請先安裝依賴（pnpm install）'
    );
    process.exit(1);
  }

  const config = (await prettier.resolveConfig(filePath)) || {};
  const formatted = await prettier.format(source, {
    ...config,
    filepath: filePath,
    // 僅從 .husky 搜尋外掛，避開 prettier-plugin-tailwindcss 的 ESM 相容問題
    pluginSearchDirs: [path.join(process.cwd(), '.husky')],
  });

  if (typeof formatted !== 'string') {
    throw new Error('Prettier 未返回格式化後的字串');
  }

  return formatted;
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const skipVersion = args.includes('--no-version');

  try {
    const changelogPath = path.join(process.cwd(), 'CHANGELOG');
    const outputPath = path.join(process.cwd(), 'src/lib/changelog.ts');

    console.log('正在讀取 CHANGELOG 檔案...');
    const changelogContent = fs.readFileSync(changelogPath, 'utf-8');

    console.log('正在解析 CHANGELOG 內容...');
    const changelogData = parseChangelog(changelogContent);

    if (changelogData.versions.length === 0) {
      console.error('❌ 未在 CHANGELOG 中找到任何版本');
      process.exit(1);
    }

    // 獲取最新版本號（CHANGELOG中的第一個版本）
    const latestVersion = changelogData.versions[0].version;
    console.log(`🔢 最新版本: ${latestVersion}`);

    console.log('正在生成 TypeScript 檔案...');
    const tsContent = await formatWithPrettier(
      generateTypeScript(changelogData),
      outputPath
    );

    if (checkOnly) {
      // 校驗模式：只檢查，不寫入任何檔案
      verifyVersionFiles(latestVersion, tsContent);
    } else {
      // 確保輸出目錄存在
      const outputDir = path.dirname(outputPath);
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }

      if (
        fs.existsSync(outputPath) &&
        fs.readFileSync(outputPath, 'utf8') === tsContent
      ) {
        console.log(`✅ ${outputPath} 已是最新`);
      } else {
        fs.writeFileSync(outputPath, tsContent, 'utf-8');
        console.log(`✅ 已生成 ${outputPath}`);
      }

      if (skipVersion) {
        console.log('⏭️  已跳過 VERSION.txt / version.ts 更新 (--no-version)');
      } else {
        console.log('正在同步版本檔案...');
        updateVersionFile(latestVersion);
        updateVersionTs(latestVersion);
        // 寫入後二次校驗，避免更新邏輯失效卻靜默透過
        verifyVersionFiles(latestVersion, tsContent);
      }
    }
    console.log(`📊 版本統計:`);
    changelogData.versions.forEach((version) => {
      console.log(
        `   ${version.version} (${version.date}): +${version.added.length} ~${version.changed.length} !${version.fixed.length}`
      );
    });

    console.log('\n🎉 轉換完成!');
  } catch (error) {
    console.error('❌ 轉換失敗:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('❌ 轉換失敗:', error);
    process.exit(1);
  });
}
