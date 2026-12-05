# MoonTV(Branch)

原專案地址https://github.com/MoonTechLab/LunaTV

<div align="center">
  <img src="public/logo.png" alt="LibreTV Logo" width="120">
</div>

> 🎬 **MoonTV** 是一個開箱即用的、跨平臺的影視搜尋播放器。它基於 **Next.js 14** + **Tailwind&nbsp;CSS** + **TypeScript** 構建，支援多資源搜尋、線上播放、收藏同步、播放紀錄、本地/雲端儲存，讓你可以隨時隨地暢享海量免費影視內容。

<div align="center">

![Next.js](https://img.shields.io/badge/Next.js-14-000?logo=nextdotjs)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS-3-38bdf8?logo=tailwindcss)
![TypeScript](https://img.shields.io/badge/TypeScript-4.x-3178c6?logo=typescript)
![License](https://img.shields.io/badge/License-MIT-green)
![Docker Ready](https://img.shields.io/badge/Docker-ready-blue?logo=docker)

</div>

---

## ✨ 功能特性

- 🔍 **多源聚合搜尋**：快速回傳結果。
- 📄 **豐富詳情頁**：支援影集列表、演員、年份、簡介等完整資訊展示。
- ▶️ **流暢線上播放**：整合 HLS.js & ArtPlayer。
- 📥 **影片下載**：支援 M3U8 影片下載，多執行緒併發加速，邊下邊存功能（Chrome/Edge）。
- ❤️ **收藏 + 繼續觀看**：支援 Redis/Upstash 儲存，多端同步進度。
- 📺 **影集追蹤**：一鍵追蹤正在更新的影集，追蹤列表展示總集數與未看集數，支援流式批次重新整理集數並展示「今日更新」。
- 📱 **PWA**：離線快取、安裝到桌面/主屏，行動裝置原生體驗。
- 🌗 **響應式佈局**：桌面側邊欄 + 移動底部導航，自適應各種螢幕尺寸。
- 🚀 **極簡部署**：一條 Docker 命令即可將完整服務跑起來，或免費部署到 Vercel、Netlify、cloudflare。
- 👿 **智慧去廣告**：自動跳過影片中的切片廣告（實驗性）
- 💬 **彈幕支援**：以[danmu_api](https://github.com/huangxd-/danmu_api)為後端, 需自行部署
- 📅 **新番日曆**：基於 Bangumi API 的每週新番放送時間表，無法載入可自行設定代理[bangumi-proxy](https://github.com/Yuri-NagaSaki/bangumi-proxy)

### 注意：部署後專案為空殼專案，無內建播放源，需要自行收集，需要彈幕請自行部署後端

<details>
  <summary>點擊檢視原版專案截圖</summary>
  <img src="public/screenshot1.png" alt="原版專案截圖" style="max-width:600px">
</details>

## 🗺 目錄

- [MoonTV(Branch)](#moontvbranch)
  - [✨ 功能特性](#-功能特性)
    - [注意：部署後專案為空殼專案，無內建播放源，需要自行收集，需要彈幕請自行部署後端](#注意部署後專案為空殼專案無內建播放源需要自行收集需要彈幕請自行部署後端)
  - [🗺 目錄](#-目錄)
  - [技術棧](#技術棧)
  - [部署](#部署)
    - [Vercel 部署](#vercel-部署)
      - [普通部署（localstorage）](#普通部署localstorage)
      - [Upstash Redis 支援](#upstash-redis-支援)
    - [Netlify 部署](#netlify-部署)
      - [普通部署（localstorage）](#普通部署localstorage-1)
      - [Upstash Redis 支援](#upstash-redis-支援-1)
    - [Cloudflare 部署](#cloudflare-部署)
      - [普通部署（localstorage）](#普通部署localstorage-2)
      - [D1 支援](#d1-支援)
    - [Docker 部署](#docker-部署)
      - [直接執行（最簡單，localstorage）](#直接執行最簡單localstorage)
      - [Docker Compose](#docker-compose)
        - [local storage 儲存](#local-storage-儲存)
        - [Kvrocks 儲存（推薦）](#kvrocks-儲存推薦)
        - [Redis 儲存（有一定的丟資料風險）](#redis-儲存有一定的丟資料風險)
        - [Upstash 儲存](#upstash-儲存)
  - [環境變數](#環境變數)
  - [設定說明](#設定說明)
  - [管理員設定](#管理員設定)
  - [AndroidTV 使用](#androidtv-使用)
  - [TVBox 對接](#tvbox-對接)
    - [本地儲存(localstorage)模式](#本地儲存localstorage模式)
  - [Selene 使用](#selene-使用)
  - [安全與隱私提醒](#安全與隱私提醒)
    - [請設定密碼保護並關閉公網註冊](#請設定密碼保護並關閉公網註冊)
    - [部署要求](#部署要求)
    - [重要宣告](#重要宣告)
  - [License](#license)
  - [致謝](#致謝)
  - [⭐ Star 趨勢](#-star-趨勢)

## 技術棧

| 分類      | 主要依賴                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------- |
| 前端框架  | [Next.js 14](https://nextjs.org/) · App Router                                                        |
| UI & 樣式 | [Tailwind&nbsp;CSS 3](https://tailwindcss.com/)                                                       |
| 語言      | TypeScript 4                                                                                          |
| 播放器    | [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) · [HLS.js](https://github.com/video-dev/hls.js/) |
| 程式碼質量  | ESLint · Prettier · Jest                                                                              |
| 部署      | Docker · Vercel · pages                                                                               |

## 部署

本專案**支援 Vercel、Docker、Netlify、Cloudflare** 部署。

儲存支援矩陣

|               | Docker | Vercel | Netlify | Cloudflare |
| :-----------: | :----: | :----: | :-----: | :--------: |
| localstorage  |   ✅   |   ✅   |   ✅    |     ✅     |
|  原生 redis   |   ✅   |        |         |            |
| Cloudflare D1 |        |        |         |     ✅     |
| Upstash Redis |   ☑️   |   ✅   |   ✅    |     ✅     |

✅：經測試支援

☑️：理論上支援，未測試

### Vercel 部署

#### 普通部署（localstorage）

1. **Fork** 本倉庫到你的 GitHub 賬戶。
2. 登入 [Vercel](https://vercel.com/)，點擊 **Add New → Project**，選擇 Fork 後的倉庫。
3. 設定 PASSWORD 環境變數。
4. 保持預設設定完成首次部署。
5. 如需自定義 `config.json`，請直接修改 Fork 後倉庫中該檔案。
6. 每次 Push 到 `main` 分支將自動觸發重新構建。

部署完成後即可透過分配的網域存取，也可以繫結自定義網域。

#### Upstash Redis 支援

0. 完成普通部署併成功存取。
1. 在 [upstash](https://upstash.com/) 註冊帳號並新建一個 Redis 執行個體，名稱任意。
2. 複製新資料庫的 **HTTPS ENDPOINT 和 TOKEN**
3. 回傳你的 Vercel 專案，新增環境變數 **UPSTASH_URL 和 UPSTASH_TOKEN**，值為第二步複製的 endpoint 和 token
4. 設定環境變數 NEXT_PUBLIC_STORAGE_TYPE，值為 **upstash**；設定 USERNAME 和 PASSWORD 作為站長帳號
5. 重試部署

### Netlify 部署

#### 普通部署（localstorage）

1. **Fork** 本倉庫到你的 GitHub 賬戶。
2. 登入 [Netlify](https://www.netlify.com/)，點擊 **Add New project → Importing an existing project**，授權 Github，選擇 Fork 後的倉庫。
3. 設定 PASSWORD 環境變數。
4. 保持預設設定完成首次部署。
5. 每次 Push 到 `main` 分支將自動觸發重新構建。

部署完成後即可透過分配的網域存取，也可以繫結自定義網域。

#### Upstash Redis 支援

0. 完成普通部署併成功存取。
1. 在 [upstash](https://upstash.com/) 註冊帳號並新建一個 Redis 執行個體，名稱任意。
2. 複製新資料庫的 **HTTPS ENDPOINT 和 TOKEN**
3. 回傳你的 Netlify 專案，**Project Configuration → Environment variables** 新增環境變數 **UPSTASH_URL 和 UPSTASH_TOKEN**，值為第二步複製的 endpoint 和 token
4. 設定環境變數 NEXT_PUBLIC_STORAGE_TYPE，值為 **upstash**；設定 USERNAME 和 PASSWORD 作為站長帳號
5. 重試部署

### Cloudflare 部署

**Cloudflare Pages 的環境變數儘量設定為金鑰而非文字**

#### 普通部署（localstorage）

1. **Fork** 本倉庫到你的 GitHub 賬戶。
2. 登入 [Cloudflare](https://cloudflare.com)，點擊 **計算（Workers）-> Workers 和 Pages**，點擊建立
3. 選擇 Pages，匯入現有的 Git 儲存庫，選擇 Fork 後的倉庫
4. 構建命令填寫 **pnpm run pages:build**，預設框架為無，**構建輸出目錄**為 `.vercel/output/static`
5. 保持預設設定完成首次部署。進入設定，將相容性標誌設定為 `nodejs_compat`，無需選擇，直接貼上
6. 首次部署完成後進入設定，新增 PASSWORD 金鑰（變數和機密下），而後重試部署。
7. 如需自定義 `config.json`，請直接修改 Fork 後倉庫中該檔案。
8. 每次 Push 到 `main` 分支將自動觸發重新構建。

#### D1 支援

0. 完成普通部署併成功存取
1. 點擊 **儲存和資料庫 -> D1 SQL 資料庫**，建立一個新的資料庫，名稱隨意
2. 進入剛建立的資料庫，點擊左上角的 Explore Data，將[d1-init](d1-init.sql) 中的內容貼上到 Query 視窗後點擊 **Run All**，等待執行完成
3. 回傳你的 pages 專案，進入 **設定 -> 繫結**，新增繫結 D1 資料庫，選擇你剛建立的資料庫，變數名稱填 **DB**
4. 設定環境變數 NEXT_PUBLIC_STORAGE_TYPE，值為 **d1**；設定 USERNAME 和 PASSWORD 作為站長帳號
5. 重試部署

### Docker 部署

#### 直接執行（最簡單，localstorage）

```bash
# 拉取預構建映象
# 或拉取最新版本
docker pull ghcr.io/stardm0/moontv:latest

# 執行容器
# -d: 後臺執行  -p: 對映埠 3000 -> 3000
docker run -d --name moontv -p 3000:3000 --env PASSWORD=your_password ghcr.io/stardm0/moontv:latest
```

#### Docker Compose

##### local storage 儲存

```yaml
services:
  startv-core:
    image: ghcr.io/stardm0/moontv:latest
    container_name: startv-core
    restart: on-failure
    ports:
      - '3000:3000'
    environment:
      - PASSWORD=password
```

##### Kvrocks 儲存（推薦）

```yml
services:
  moontv-core:
    image: ghcr.io/stardm0/moontv:latest
    container_name: moontv-core
    restart: on-failure
    ports:
      - '3000:3000'
    environment:
      - USERNAME=admin
      - PASSWORD=admin_password
      - NEXT_PUBLIC_STORAGE_TYPE=kvrocks
      - KVROCKS_URL=redis://moontv-kvrocks:6666
    networks:
      - moontv-network
    depends_on:
      - moontv-kvrocks
  moontv-kvrocks:
    image: apache/kvrocks
    container_name: moontv-kvrocks
    restart: unless-stopped
    volumes:
      - kvrocks-data:/var/lib/kvrocks
    networks:
      - moontv-network
networks:
  moontv-network:
    driver: bridge
volumes:
  kvrocks-data:
```

##### Redis 儲存（有一定的丟資料風險）

```yml
services:
  moontv-core:
    image: ghcr.io/stardm0/moontv:latest
    container_name: moontv-core
    restart: on-failure
    ports:
      - '3000:3000'
    environment:
      - USERNAME=admin
      - PASSWORD=admin_password
      - NEXT_PUBLIC_STORAGE_TYPE=redis
      - REDIS_URL=redis://moontv-redis:6379
    networks:
      - moontv-network
    depends_on:
      - moontv-redis
  moontv-redis:
    image: redis:alpine
    container_name: moontv-redis
    restart: unless-stopped
    networks:
      - moontv-network
    # 請開啟持久化，否則升級/重啟後資料丟失
    volumes:
      - ./data:/data
networks:
  moontv-network:
    driver: bridge
```

##### Upstash 儲存

```yaml
services:
  startv-core:
    image: ghcr.io/stardm0/moontv:latest
    container_name: startv-core
    restart: on-failure
    ports:
      - '3000:3000'
    environment:
      - USERNAME=admin
      - PASSWORD=admin_password
      - NEXT_PUBLIC_STORAGE_TYPE=upstash
      - UPSTASH_URL= https 開頭的 HTTPS ENDPOINT
      - UPSTASH_TOKEN= TOKEN
```

## 環境變數

| 變數                                | 說明                                         | 可選值                           | 預設值                                                                                                                     |
| ----------------------------------- | -------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| USERNAME                            | 非 localstorage 部署時的管理員帳號           | 任意字串                       | （空）                                                                                                                     |
| PASSWORD                            | 非 localstorage 部署時為管理員密碼           | 任意字串                       | （空）                                                                                                                     |
| NEXT_PUBLIC_SITE_NAME               | 站點名稱                                     | 任意字串                       | MoonTV                                                                                                                     |
| ANNOUNCEMENT                        | 站點公告                                     | 任意字串                       | 本網站僅提供影視資訊搜尋服務，所有內容均來自第三方網站。本站不儲存任何影片資源，不對任何內容的準確性、合法性、完整性負責。 |
| NEXT_PUBLIC_STORAGE_TYPE            | 播放紀錄/收藏的儲存方式                      | localstorage、redis、d1、upstash | localstorage                                                                                                               |
| REDIS_URL                           | redis 連線 url                               | 連線 url                         | 空                                                                                                                         |
| UPSTASH_URL                         | upstash redis 連線 url                       | 連線 url                         | 空                                                                                                                         |
| UPSTASH_TOKEN                       | upstash redis 連線 token                     | 連線 token                       | 空                                                                                                                         |
| NEXT_PUBLIC_ENABLE_REGISTER         | 是否開放註冊，僅在非 localstorage 部署時生效 | true / false                     | false                                                                                                                      |
| NEXT_PUBLIC_SEARCH_MAX_PAGE         | 搜尋介面可拉取的最大頁數                     | 1-50                             | 5                                                                                                                          |
| NEXT_PUBLIC_DOUBAN_PROXY_TYPE       | 豆瓣資料來源請求方式                           | 見下方                           | direct                                                                                                                     |
| NEXT_PUBLIC_DOUBAN_PROXY            | 自定義豆瓣資料代理 URL                       | url prefix                       | (空)                                                                                                                       |
| NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE | 豆瓣圖片代理型別                             | 見下方                           | direct                                                                                                                     |
| NEXT_PUBLIC_DOUBAN_IMAGE_PROXY      | 自定義豆瓣圖片代理 URL                       | url prefix                       | (空)                                                                                                                       |
| NEXT_PUBLIC_BANGUMI_PROXY           | 自定義 Bangumi 資料代理 URL，由後端代理請求   | url prefix                       | (空，留空使用官方 api.bgm.tv)                                                                                              |
| NEXT_PUBLIC_BANGUMI_IMAGE_PROXY     | 自定義 Bangumi 圖片代理網域，用於替換 lain.bgm.tv | url prefix                  | (空，留空不替換)                                                                                                           |
| NEXT_PUBLIC_DISABLE_YELLOW_FILTER   | 關閉色情內容過濾                             | true/false                       | false                                                                                                                      |
| NEXT_PUBLIC_DANMU_API_BASE_URL      | 彈幕API 網址                             | API 網址                       | (空)                                                                                                                      |
| NEXT_PUBLIC_PLAYBACK_SAVE_INTERVAL | 播放進度自動儲存間隔（秒） | 正整數（建議 5-60，Upstash 建議 ≥20） | 按儲存型別：Upstash 20 / 其餘 5                                                             |

NEXT_PUBLIC_DOUBAN_PROXY_TYPE 選項解釋：

- direct: 由伺服器直接請求豆瓣源站
- cors-proxy-zwei: 瀏覽器向 cors proxy 請求豆瓣資料，該 cors proxy 由 [Zwei](https://github.com/bestzwei) 搭建
- cmliussss-cdn-tencent: 瀏覽器向豆瓣 CDN 請求資料，該 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，並由騰訊雲 cdn 提供加速
- cmliussss-cdn-ali: 瀏覽器向豆瓣 CDN 請求資料，該 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，並由阿里雲 cdn 提供加速

- custom: 使用者自定義 proxy，由 NEXT_PUBLIC_DOUBAN_PROXY 定義

NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE 選項解釋：

- direct：由瀏覽器直接請求豆瓣分配的預設圖片網域
- server：由伺服器代理請求豆瓣分配的預設圖片網域
- img3：由瀏覽器請求豆瓣官方的精品 cdn（阿里雲）
- cmliussss-cdn-tencent：由瀏覽器請求豆瓣 CDN，該 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，並由騰訊雲 cdn 提供加速
- cmliussss-cdn-ali：由瀏覽器請求豆瓣 CDN，該 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，並由阿里雲 cdn 提供加速
- custom: 使用者自定義 proxy，由 NEXT_PUBLIC_DOUBAN_IMAGE_PROXY 定義

## 設定說明

如果為 localstorage 模式所有可自定義項集中在根目錄的 `config.json` 中(localstorage 模式)
非 localstorage 可在部署好的網頁中直接設定

```json
{
  "cache_time": 7200,
  "api_site": {
    "dyttzy": {
      "api": "http://caiji.dyttzyapi.com/api.php/provide/vod",
      "name": "電影天堂資源",
      "detail": "http://caiji.dyttzyapi.com"
    }
    // ...更多站點
  },
  "custom_category": [
    {
      "name": "華語",
      "type": "movie",
      "query": "華語"
    }
  ]
}
```

- `cache_time`：介面快取時間（秒）。
- `api_site`：你可以增刪或替換任何資源站，欄位說明：
  - `key`：唯一標識，保持小寫字母/數字。
  - `api`：資源站提供的 `vod` JSON API 根地址。
  - `name`：在人機介面中展示的名稱。
  - `detail`：（可選）部分無法透過 API 獲取影集詳情的站點，需要提供網頁詳情根 URL，用於爬取。
- `custom_category`：自定義分類設定，用於在導航中新增個性化的影視分類。以 type + query 作為唯一標識。支援以下欄位：
  - `name`：分類顯示名稱（可選，如不提供則使用 query 作為顯示名）
  - `type`：分類型別，支援 `movie`（電影）或 `tv`（電視劇）
  - `query`：搜尋關鍵詞，用於在豆瓣 API 中搜尋相關內容

custom_category 支援的自定義分類已知如下：

- movie：熱門、最新、經典、豆瓣高分、冷門佳片、華語、歐美、韓國、日本、動作、喜劇、愛情、科幻、懸疑、恐怖、治癒
- tv：熱門、美劇、英劇、韓劇、日劇、中國大陸劇、港劇、日本動畫、綜藝、紀錄片

也可輸入如 "哈利波特" 效果等同於豆瓣搜尋

MoonTV 支援標準的蘋果 CMS V10 API 格式。

修改後 **無需重新構建**，服務會在啟動時讀取一次。

## 管理員設定

**該特性目前僅支援透過非 localstorage 儲存的部署方式使用**

支援在執行時動態變更服務設定

設定環境變數 USERNAME 和 PASSWORD 即為站長使用者，站長可設定使用者為管理員

站長或管理員存取 `/admin` 即可進行管理員設定

## AndroidTV 使用

目前該專案可以配合 [OrionTV](https://github.com/zimplexing/OrionTV) 在 Android TV 上使用，可以直接作為 OrionTV 後端

## TVBox 對接

- 在首頁右上角的“設定”中，開啟“啟用 TVBox 介面”。
- 可選擇“隨機”生成存取密碼，或自定義後點擊“儲存”。
- 系統會生成可直接複製的API 網址，形式為：`https://你的網域/api/tvbox/config?pwd=你的口令`。
- 將該地址填入 TVBox 的訂閱/設定介面即可使用。
- 如需關閉對接，關閉開關即可。

### 本地儲存(localstorage)模式

- 開關由環境變數控制：`TVBOX_ENABLED=true|false`（預設 true，未設定即開啟）
- 介面存取口令使用登入密碼：`PASSWORD`
- 生成的訂閱網址示例：`https://你的網域/api/tvbox/config?pwd=$PASSWORD`
- 設定面板中的開關與儲存在本地模式下僅用於展示（被禁用），請透過環境變數控制。

## Selene 使用

該專案已相容 [Selene](https://github.com/MoonTechLab/Selene) 在行動裝置上使用，可以直接作為 Selene 後端(本地儲存不支援)

## 安全與隱私提醒

### 請設定密碼保護並關閉公網註冊

為了您的安全和避免潛在的法律風險，我們要求在部署時設定密碼保護並**強烈建議關閉公網註冊**：

- **避免公開存取**：不設定密碼的執行個體任何人都可以存取，可能被惡意利用
- **防範版權風險**：公開的影片搜尋服務可能面臨版權方的投訴舉報
- **保護個人隱私**：設定密碼可以限制存取範圍，保護您的使用記錄

### 部署要求

1. **設定環境變數 `PASSWORD`**：為您的執行個體設定一個強密碼
2. **僅供個人使用**：請勿將您的執行個體連結公開分享或傳播
3. **遵守當地法律**：請確保您的使用行為符合當地法律法規

### 重要宣告

- 本專案僅供學習和個人使用
- 請勿將部署的執行個體用於商業用途或公開服務
- 如因公開分享導致的任何法律問題，使用者需自行承擔責任
- 專案開發者不對使用者的使用行為承擔任何法律責任

## License

[MIT](LICENSE) © 2025 MoonTV & Contributors

## 致謝

- [ts-nextjs-tailwind-starter](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter) — 專案最初基於該腳手架。
- [LibreTV](https://github.com/LibreSpark/LibreTV) — 由此啟發，站在巨人的肩膀上。
- [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) — 提供強大的網頁影片播放器。
- [HLS.js](https://github.com/video-dev/hls.js) — 實現 HLS 流媒體在瀏覽器中的播放支援。
- [Zwei](https://github.com/bestzwei) — 提供獲取豆瓣資料的 cors proxy
- [CMLiussss](https://github.com/cmliu) — 提供豆瓣 CDN 服務
- 感謝所有提供免費影視介面的站點。

---

## ⭐ Star 趨勢

[![Star History Chart](https://star-history.dera.page/svg?repos=Stardm0/MoonTV)](https://star-history.dera.page/#Stardm0/MoonTV)
