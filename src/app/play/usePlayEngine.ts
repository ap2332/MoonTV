/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

import artplayerTraditionalChinese from 'artplayer/i18n/zh-tw';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import {
  setSettingSwitch,
  setSettingTooltip,
  updateSettingPreservingPanel,
} from '@/lib/artplayer-setting';
import { getSearchConcurrency } from '@/lib/concurrency';
import {
  AnimeOption,
  extractEpisodeNumber,
  extractSeasonFromTitle,
  getDanmakuBySelectedAnime,
  matchAnime,
} from '@/lib/danmaku.client';
import {
  deleteSkipConfig,
  generateStorageKey,
  getAllPlayRecords,
  getSkipConfig,
  savePlayRecord,
  saveSkipConfig,
} from '@/lib/db.client';
import {
  AUTO_LEVEL,
  buildQualityOptions,
  decideDownshift,
  describeLevel,
  describeQualityPreference,
  loadPreferredQualityHeight,
  MAX_LEVEL,
  MAX_QUALITY_HEIGHT,
  pickHighestLevelIndex,
  pickLevelIndex,
  resolveLevelHeight,
  savePreferredQualityHeight,
} from '@/lib/hls-quality';
import { describeHlsError, PlaybackRecovery } from '@/lib/playback-recovery';
import { getDefaultPlaybackSaveInterval } from '@/lib/playback-settings';
import {
  getWarmupConcurrency,
  shouldThrottlePrefetch,
} from '@/lib/prefetch-scheduler';
import { matchesFullSearchTitle } from '@/lib/search-title';
import { SearchResult } from '@/lib/types';
import {
  getRequestTimeout,
  getVideoResolutionFromM3u8,
  processImageUrl,
} from '@/lib/utils';
import {
  CACHE_CONCURRENCY_PRESETS,
  clearVideoCache,
  getSegmentProbe,
  loadCacheSettings,
  saveCacheSettings,
  UNLIMITED_HORIZON_SECONDS,
} from '@/lib/video-cache';
import {
  getNextEpisodePrefetcher,
  getVideoPrefetcher,
  PrefetchStats,
} from '@/lib/video-prefetcher';

import { triggerGlobalError } from '@/components/GlobalErrorIndicator';

import { wrapArtplayerPluginDanmuku } from './danmuku-live-font-size';
import {
  bindDeferredProgressSeek,
  PROGRESS_PREVIEW_END,
  PROGRESS_PREVIEW_MOVE,
  ProgressPreviewMove,
} from './deferred-progress-seek';
import { useVideoActions } from './hooks/useVideoActions';
import { useWakeLock } from './hooks/useWakeLock';
import { bindMobileGestures } from './mobile-gestures';
import {
  applyHlsBufferPlan,
  calculateSourceScore,
  createCustomHlsLoader,
  createDanmakuInitialConfig,
  DANMAKU_DENSITY_LABELS,
  DANMAKU_VISIBLE_RESTORE_DELAY_MS,
  formatTime,
  getDanmakuDensity,
  pickDanmakuSettings,
  planCurrentHlsBuffer,
  saveDanmakuSettings,
  setDanmakuDensity,
  SkipConfig,
} from './play-utils';
import { clearPlayerNotices, pushPlayerNotice } from './player-notice';
import { PreviewThumbnailer } from './preview-thumbnailer';

/** 進度條懸停預覽浮層的實時狀態 */
export interface PlayPreviewState {
  visible: boolean;
  /** 懸停對應的時間點（秒） */
  time: number;
  /** 相對進度條寬度的百分比水平位置（0-100） */
  left: number;
  /** 已抽取的預覽圖 dataURL；載入中 / 失敗為 null */
  image: string | null;
}

// 擴充套件 HTMLVideoElement 型別以支援 hls 屬性
declare global {
  interface HTMLVideoElement {
    hls?: any;
  }
}

/**
 * 同一集內最多自動換源次數（P1-5）。
 *
 * 換滿仍未成功就停下來提示使用者手動選源：如果所有源都掛了，
 * 無上限的自動換源只會把候選列表掃成死迴圈（A→B→C→A...）。
 */
const MAX_AUTO_SOURCE_SWITCHES = 3;

/**
 * seek 之後這段時間內的 `waiting` 不計入「網路卡頓」（毫秒）。
 *
 * 拖動進度條會讓 hls.js 立刻 flush 前向緩衝並重新取分片，落地分片還沒到就會
 * 拋一次 `waiting`——它說明的是「剛跳過去、還在下載」，跟頻寬夠不夠無關。
 * 若把它算成卡頓，拖一次進度條就等於報告一次「網路波動」，會把畫質一路降到底。
 */
const STALL_GRACE_AFTER_SEEK_MS = 4_000;

/**
 * ABR 換檔之後這段時間內的 `waiting` 同樣不計入卡頓。
 *
 * hls.js 換檔時會 flush 緩衝並重新下載當前片段，這段時間的緩衝停頓是換檔
 * 本身造成的，不能反過來當成「頻寬還不夠」的證據繼續往下壓檔位。
 */
const STALL_GRACE_AFTER_LEVEL_SWITCH_MS = 3_000;

/**
 * 生成只讀的設定說明行。
 *
 * Artplayer 的 setting 行預設是可點擊選項；說明文字不應被選中，
 * 因此關掉指標事件並隱藏左側的勾選圖示，只作為靜態列表展示。
 */
function buildReadonlySettingRows(items: string[]) {
  return items.map((html) => ({
    html,
    mounted: (item: HTMLElement) => {
      item.style.pointerEvents = 'none';
      item.style.justifyContent = 'center';

      const icon = item.querySelector<HTMLElement>(
        '.art-setting-item-left-icon'
      );
      if (icon) icon.style.display = 'none';

      // 說明文字居中展示，而不是沿用設定項的左側對齊
      const left = item.querySelector<HTMLElement>('.art-setting-item-left');
      if (left) {
        left.style.flex = '1';
        left.style.justifyContent = 'center';
      }
      const text = item.querySelector<HTMLElement>(
        '.art-setting-item-left-text'
      );
      if (text) {
        text.style.width = '100%';
        text.style.textAlign = 'center';
      }
      const right = item.querySelector<HTMLElement>('.art-setting-item-right');
      if (right) right.style.display = 'none';
    },
  }));
}

/** 「畫質」設定項的 name，`setting.update` 靠它定位 */
const QUALITY_SETTING_NAME = '畫質';

/** 「影片快取」設定項的 name */
const CACHE_SETTING_NAME = '影片快取';

/** 「彈幕源」設定項的 name */
const DANMAKU_SETTING_NAME = '彈幕源';

/** 自動載入彈幕的常駐提示文案 */
const DANMAKU_LOADING_NOTICE_TEXT = '正在自動載入彈幕…';

/** 手動選擇彈幕源時的常駐提示文案 */
const DANMAKU_MANUAL_LOADING_NOTICE_TEXT = '正在載入彈幕…';

/**
 * 下一集預熱的覆蓋時長（秒）。
 *
 * 這是唯一還保留時間上限的地方：預熱只是為了"切過去不卡"，沒必要把整集
 * 都拉下來。當前集的預取已改為不設上限（快取到片尾）；使用者真切過去之後，
 * 當前集預取器會接管，按無限視野繼續往後鋪。
 */
const NEXT_EPISODE_HORIZON_SECONDS = 420;

/**
 * 會話級的「上次播放的影片」標記（`source:id`）。
 *
 * 換片通常是回列表再進播放頁，`usePlayEngine` 會整頁重新掛載，ref 裡的
 * 上一次播放位置拿不到；只能靠會話儲存判斷「上一部片是不是另一部」，
 * 否則新影片開始播放時，上一部片的快取會一直留在本地。
 */
const LAST_CACHE_VIDEO_KEY = 'moontv:last-cache-video';

/** 首次進入播放頁時提示一次幫助入口 */
const HELP_TIP_SEEN_KEY = 'moontv:help-tip-seen';

function readLastCacheVideoKey(): string | null {
  try {
    return window.sessionStorage.getItem(LAST_CACHE_VIDEO_KEY);
  } catch {
    return null;
  }
}

function writeLastCacheVideoKey(videoKey: string): void {
  try {
    window.sessionStorage.setItem(LAST_CACHE_VIDEO_KEY, videoKey);
  } catch {
    // 隱私模式等場景下 sessionStorage 不可用，僅影響換片清理，忽略即可。
  }
}

/**
 * 組裝「影片快取」設定項的 tooltip 文案。
 *
 * `hitRate` 為 null 表示還沒有任何片段請求，因此沒有命中率可展示。
 */
function buildCacheTooltip(
  stats: PrefetchStats,
  hitRate: number | null
): string {
  switch (stats.state) {
    case 'disabled':
      return stats.message || '已關閉';
    case 'parsing':
      return '解析播放列表中...';
    case 'error':
      return stats.message || '快取不可用';
    case 'idle':
      return '未開始';
    default:
      break;
  }

  if (stats.total === 0) return '未開始';

  const coverPart =
    stats.coverTo > 0 ? ` · 已覆蓋 ${formatTime(stats.coverTo)}` : '';
  // 個別分片壞掉不會終止整輪，但要讓使用者知道有缺口，而不是以為快取完整。
  const failedPart = stats.failed > 0 ? ` · ${stats.failed} 段失敗` : '';
  const hitPart =
    hitRate === null ? '' : ` · 命中 ${Math.round(hitRate * 100)}%`;
  return `${stats.cached}/${stats.total} 段${coverPart}${failedPart}${hitPart}`;
}

/**
 * 播放頁引擎。
 *
 * 負責播放頁的全部核心邏輯：源載入/優選、影集切換、ArtPlayer 生命週期、
 * 彈幕自動匹配、去廣告、跳過片頭片尾、播放紀錄、鍵盤快捷鍵與狀態清理等。
 *
 * 返回一個包含渲染所需狀態/回撥的物件，供 {@link PlayClient} 組合展示。
 */
export function usePlayEngine() {
  const searchParams = useSearchParams();

  // -----------------------------------------------------------------------------
  // 狀態變數（State）
  // -----------------------------------------------------------------------------
  const [loading, setLoading] = useState(true);
  const [loadingStage, setLoadingStage] = useState<
    'searching' | 'preferring' | 'fetching' | 'ready'
  >('searching');
  const [loadingMessage, setLoadingMessage] = useState('正在搜尋播放源...');
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SearchResult | null>(null);
  const [isDanmakuPluginReady, setIsDanmakuPluginReady] = useState(false);
  const [isDanmakuLoading, setIsDanmakuLoading] = useState(false);
  /** 彈幕載入來源：自動匹配 / 手動選擇，決定載入提示文案 */
  const [danmakuLoadingKind, setDanmakuLoadingKind] = useState<
    'auto' | 'manual'
  >('auto');

  // 跳過片頭片尾設定
  const [skipConfig, setSkipConfig] = useState<SkipConfig>({
    enable: false,
    intro_time: 0,
    outro_time: 0,
  });
  const skipConfigRef = useRef(skipConfig);
  const restartPrefetchForSkipRef = useRef<(() => void) | null>(null);
  /** 已提示過的快取停止原因（狀態 + 文案），避免同一原因反覆閃現 */
  const cacheNoticeRef = useRef<string | null>(null);
  /** 進入播放頁時是否已就「快取已開啟」提示過（切集不重複） */
  const cacheEnabledNoticeShownRef = useRef(false);
  useEffect(() => {
    skipConfigRef.current = skipConfig;
    restartPrefetchForSkipRef.current?.();
  }, [
    skipConfig,
    skipConfig.enable,
    skipConfig.intro_time,
    skipConfig.outro_time,
  ]);

  // 跳過檢查的時間間隔控制
  const lastSkipCheckRef = useRef(0);
  // 預快取視窗續跑的時間間隔控制（播放自然推進時定期檢查視窗餘量）
  const lastPrefetchCheckRef = useRef(0);
  // —— 弱網自動降檔 ——
  // 最近 2 分鐘內的卡頓時間戳；反覆卡頓時把 ABR 上限壓一檔，寧可糊一點不要一直轉圈
  const stallTimesRef = useRef<number[]>([]);
  // 記錄已提示過的降檔狀態，避免 notice 反覆彈
  const downshiftNoticeRef = useRef<string | null>(null);
  // 最近一次 seek / ABR 換檔的時間戳：用於把「seek、換檔引起的重新緩衝」
  // 與「播放中真的網路跟不上」區分開，見 STALL_GRACE_AFTER_* 常量。
  const lastSeekAtRef = useRef(0);
  const lastLevelSwitchAtRef = useRef(0);

  const [isBlockAdChanged, setIsBlockAdChanged] = useState(false);
  /**
   * 「去廣告」開關。
   *
   * 開啟後從點播播放列表中剔除廣告分片，識別依據：
   *  - SCTE-35 `#EXT-X-CUE-OUT` / `#EXT-X-CUE-IN` 廣告窗；
   *  - 廣告特徵 URL（`/ad/`、`preroll`、`guanggao` 等）；
   *  - 被長內容夾住的 15–30s 中插短塊。
   * 不連續標記、KEY、MAP 全部保留，因此不會產生舊實現那種時間軸空洞。
   *
   * 使用 v2 key：舊 key 對應"只刪 `#EXT-X-DISCONTINUITY`"的舊實現，
   * 不再沿用舊值。
   */
  const [blockAdEnabled, setBlockAdEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('enable_blockad_v2') === 'true';
    }
    return false;
  });
  const blockAdEnabledRef = useRef(blockAdEnabled);
  useEffect(() => {
    blockAdEnabledRef.current = blockAdEnabled;
  }, [blockAdEnabled]);

  // 影片預快取（Cache Storage）。
  // 預取器與播放狀態完全解耦：影片暫停、頁面切後臺時仍會繼續把前向片段寫進快取。
  // 進度不走 React state——它會以 250ms 的節奏回撥，走 state 會讓整頁高頻重渲染，
  // 這裡直接更新 ArtPlayer 的設定項 tooltip。
  const prefetcherRef = useRef(getVideoPrefetcher());
  const cacheClearPromiseRef = useRef<Promise<void> | null>(null);
  /** 上次觸發快取清理時的播放位置：影片標識 + 集數 */
  const previousCacheEpisodeRef = useRef<{
    videoKey: string;
    episodeIndex: number;
  } | null>(null);

  // 下一集預熱（落地路線第 3 步）。獨立例項，避免打斷當前集的佇列。
  // `nextWarmupKeyRef` 記錄"已經為哪一集的哪個檔位預熱過"，防止重複排隊。
  const nextWarmupKeyRef = useRef<string | null>(null);

  // 彈幕源選擇相關
  const [selectedDanmakuSource, setSelectedDanmakuSource] = useState<
    string | null
  >(null);
  const [selectedDanmakuAnime, setSelectedDanmakuAnime] =
    useState<AnimeOption | null>(null);
  const [selectedDanmakuEpisode, setSelectedDanmakuEpisode] = useState<
    number | undefined
  >(undefined);
  const [showDanmakuSelector, setShowDanmakuSelector] = useState(false);
  /** 手動選擇彈幕源的版本號：即使重複選中同一動畫影集/集數也重新走一遍載入流程 */
  const [danmakuSelectNonce, setDanmakuSelectNonce] = useState(0);
  const [showCacheManager, setShowCacheManager] = useState(false);
  const selectedDanmakuSourceRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // 同步 ref
  useEffect(() => {
    selectedDanmakuSourceRef.current = selectedDanmakuSource;
  }, [selectedDanmakuSource]);

  // 影片基本資訊
  const [videoTitle, setVideoTitle] = useState(searchParams.get('title') || '');
  const [videoYear, setVideoYear] = useState(searchParams.get('year') || '');
  const [videoCover, setVideoCover] = useState('');
  const [videoDoubanId, setVideoDoubanId] = useState(0);
  // 當前源和ID
  const [currentSource, setCurrentSource] = useState(
    searchParams.get('source') || ''
  );
  const [currentId, setCurrentId] = useState(searchParams.get('id') || '');

  // 搜尋所需資訊
  const [searchTitle] = useState(searchParams.get('stitle') || '');
  const [searchType] = useState(searchParams.get('stype') || '');

  // 集數相關
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState(0);

  // 自動匹配彈幕設定
  const [autoDanmakuEnabled, setAutoDanmakuEnabled] = useState(false);
  const [preferredDanmakuPlatform, setPreferredDanmakuPlatform] =
    useState('bilibili1');

  const [currentTooltip, setCurrentTooltip] = useState('');
  const [selectedState, setSelectedState] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const savedAuto = localStorage.getItem('autoDanmakuEnabled');
    if (savedAuto !== null) {
      setAutoDanmakuEnabled(JSON.parse(savedAuto));
    }

    const savedPlatform = localStorage.getItem('preferredDanmakuPlatform');
    if (savedPlatform) {
      setPreferredDanmakuPlatform(savedPlatform);
    }
  }, []);

  const currentSourceRef = useRef(currentSource);
  const currentIdRef = useRef(currentId);
  const videoTitleRef = useRef(videoTitle);
  const videoYearRef = useRef(videoYear);
  const detailRef = useRef<SearchResult | null>(detail);
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);

  // 使用者手動/自動選擇彈幕動畫影集後，載入對應集的彈幕
  useEffect(() => {
    if (!selectedDanmakuAnime || !detail) return;

    const currentEpisodeTitle = detail?.episodes_titles?.[currentEpisodeIndex];
    if (!currentEpisodeTitle) return;

    let matchedEpisode: any = null;
    /** 是否為使用者手動選擇：與切集自動載入一致，先隱藏舊彈幕、顯示載入提示 */
    let isManualSelect = false;

    /** ① 使用者手動選擇某一集（權重大最高） */
    if (selectedDanmakuEpisode !== undefined && selectedState) {
      matchedEpisode =
        selectedDanmakuAnime.episodes[selectedDanmakuEpisode - 1];
      isManualSelect = true;
      setSelectedState(false);
    } else if (autoDanmakuEnabled) {
      /** ② 自動匹配模式：直接使用第 0 集 */
      matchedEpisode = selectedDanmakuAnime.episodes[0];
    }

    if (!matchedEpisode) return;

    const episodeIndex = selectedDanmakuAnime.episodes.indexOf(matchedEpisode);
    const episodeNumber = episodeIndex + 1;

    // 更新 tooltip（走 DOM setter，不觸發面板重建）
    setTimeout(() => {
      setSettingTooltip(
        artPlayerRef.current,
        DANMAKU_SETTING_NAME,
        matchedEpisode.episodeTitle
      );
    }, 100);

    // 載入彈幕 URL
    (async () => {
      try {
        const url = await getDanmakuBySelectedAnime(
          selectedDanmakuAnime,
          episodeNumber,
          'xml'
        );
        const inst = danmukuPluginInstanceRef.current;

        // 外掛未就緒時無法載入，避免手動選擇後一直停留在「載入中」
        if (!inst) {
          if (isManualSelect) setIsDanmakuLoading(false);
          return;
        }

        // 與當前已載入的彈幕源相同：無需重新載入，直接恢復可見性
        if (url === lastDanmakuUrlRef.current) {
          if (isManualSelect) {
            setIsDanmakuLoading(false);
            scheduleDanmakuVisibleRestore();
          }
          return;
        }

        // 手動選擇時與切集自動載入一致：先隱藏舊彈幕並提示載入
        if (isManualSelect) beginManualDanmakuLoad();

        console.log('動態更新彈幕源:', url);
        inst.config({ danmuku: url });

        // 切集/手動選擇時彈幕已隱藏，load() 內部會在遠端返回後 reset 並寫入
        // 新佇列，完成後再恢復可見性，因此這裡不需要額外 reset（避免重複清屏卡頓）
        inst
          .load()
          .then(() => {
            if (lastDanmakuUrlRef.current === url) {
              if (isManualSelect) setIsDanmakuLoading(false);
              scheduleDanmakuVisibleRestore();
            }
          })
          .catch((e: unknown) => {
            console.error('載入彈幕失敗:', e);
            if (lastDanmakuUrlRef.current === url) {
              // 載入失敗時清除舊集彈幕再恢復，避免恢復後顯示錯誤內容
              try {
                inst.reset?.();
              } catch (_) {
                // 忽略：外掛版本差異
              }
              if (isManualSelect) setIsDanmakuLoading(false);
              scheduleDanmakuVisibleRestore();
            }
          });

        lastDanmakuUrlRef.current = url;
        setCurrentTooltip(matchedEpisode.episodeTitle);
      } catch (e) {
        console.error('獲取彈幕 URL 失敗:', e);
        // 手動選擇失敗時同樣要恢復彈幕，避免一直處於隱藏狀態
        if (isManualSelect) {
          setIsDanmakuLoading(false);
          scheduleDanmakuVisibleRestore();
        }
      }
    })();
  }, [
    currentEpisodeIndex,
    selectedDanmakuAnime,
    selectedDanmakuEpisode,
    danmakuSelectNonce,
  ]);

  // 同步最新值到 refs
  useEffect(() => {
    currentSourceRef.current = currentSource;
    currentIdRef.current = currentId;
    detailRef.current = detail;
    currentEpisodeIndexRef.current = currentEpisodeIndex;
    videoTitleRef.current = videoTitle;
    videoYearRef.current = videoYear;
  }, [
    currentSource,
    currentId,
    detail,
    currentEpisodeIndex,
    videoTitle,
    videoYear,
  ]);

  // 切集/換片時清除"已試過的源"與"自動換源次數"：
  // 某個源只是這一集掛了，不代表下一集也掛，不該把懲罰帶到下一集。
  useEffect(() => {
    const previous = previousCacheEpisodeRef.current;
    const videoKey = `${currentSource}:${currentId}`;
    const hasVideoIdentity = Boolean(currentSource && currentId);
    // 換片一般會整頁重新掛載，此時 previous 還是空的，
    // 用會話裡記下的上一部片補出「換片」這個事實；
    // 連會話記憶都沒有（新標籤頁/新會話）說明本次播放與之前無從比對，
    // 同樣按換片處理，順手清掉上一次會話殘留的快取。
    const previousVideoKey =
      previous !== null ? previous.videoKey : readLastCacheVideoKey();
    previousCacheEpisodeRef.current = {
      videoKey,
      episodeIndex: currentEpisodeIndex,
    };
    if (hasVideoIdentity) writeLastCacheVideoKey(videoKey);
    // 切集、換片或換源立即中止舊下載，是否刪除已落盤快取由清理開關單獨決定。
    prefetcherRef.current.stop();
    getNextEpisodePrefetcher().stop();
    // 集號變了要清（保留新的當前集與下一集預熱）；
    // 換了一部影片（源或 id 變了）時，上一部片的快取沒有任何複用價值，
    // 即便集號恰好相同也必須清掉。
    const isDifferentEpisode =
      previous !== null && previous.episodeIndex !== currentEpisodeIndex;
    const isDifferentVideo = previousVideoKey !== videoKey;
    if (
      hasVideoIdentity &&
      (isDifferentEpisode || isDifferentVideo) &&
      loadCacheSettings().autoClearOnEpisodeChange
    ) {
      const previousClear = cacheClearPromiseRef.current;
      const stopped = Promise.all([
        prefetcherRef.current.stopAndWait(),
        getNextEpisodePrefetcher().stopAndWait(),
      ]);
      // 新當前集可能正是已預熱的下一集，同時保留它之後一集的預熱。
      const episodePrefix = videoKey;
      const keepEpisodeKeys = [
        `${episodePrefix}:${currentEpisodeIndex}`,
        `${episodePrefix}:${currentEpisodeIndex + 1}`,
      ];
      const clearing = (async () => {
        await previousClear;
        await stopped;
        await clearVideoCache(keepEpisodeKeys);
      })().catch((error) => {
        console.error('切集/換片自動清理快取失敗:', error);
      });
      cacheClearPromiseRef.current = clearing;
      void clearing.finally(() => {
        if (cacheClearPromiseRef.current === clearing) {
          cacheClearPromiseRef.current = null;
        }
      });
    }
    triedSourcesRef.current = new Set();
    autoSwitchCountRef.current = 0;
    // 切集/換源後"下一集"的目標變了，舊的預熱佇列立刻作廢。
    // 已經落盤的分片不受影響（快取鍵與集數無關），不會白費。
    nextWarmupKeyRef.current = null;
    getNextEpisodePrefetcher().stop();
  }, [currentEpisodeIndex, currentSource, currentId]);

  // 影片播放地址
  const [videoUrl, setVideoUrl] = useState('');

  // 總集數
  const totalEpisodes = detail?.episodes?.length || 0;

  // 用於記錄是否需要在播放器 ready 後跳轉到指定進度
  const resumeTimeRef = useRef<number | null>(null);
  // 上次使用的音量，預設 0.7
  const lastVolumeRef = useRef<number>(0.7);
  // 上次使用的播放速率，預設 1.0
  const lastPlaybackRateRef = useRef<number>(1.0);
  const lastFullscreenRef = useRef<boolean>(false);
  const lastFullscreenWebRef = useRef<boolean>(false);
  // 彈幕外掛設定：預設設定疊加本地持久化的使用者設定，保證重新整理後自動恢復
  const danmakuConfigRef = useRef<any>(createDanmakuInitialConfig());

  // 換源相關狀態
  const [availableSources, setAvailableSources] = useState<SearchResult[]>([]);
  const [sourceSearchLoading, setSourceSearchLoading] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(
    null
  );

  // 自動換源的候選列表（P1-5）：必須走 ref，因為讀取它的是註冊在
  // ArtPlayer 建立時（早於後續渲染）的 HLS 錯誤回撥。
  useEffect(() => {
    availableSourcesRef.current = availableSources;
  }, [availableSources]);

  // 當前集數的播放地址。監聽器（timeupdate/seeked/pause）是在建立播放器
  // 那一刻註冊的，閉包裡的 videoUrl 會隨切集而過期；預取必須按實時地址走，
  // 否則會把上一集的片段寫進快取，白燒頻寬。
  const currentVideoUrlRef = useRef<string>('');
  useEffect(() => {
    currentVideoUrlRef.current = videoUrl;
  }, [videoUrl]);

  // 儲存優選時的測速結果，避免EpisodeSelector重複測速
  const [precomputedVideoInfo, setPrecomputedVideoInfo] = useState<
    Map<string, { quality: string; loadSpeed: string; pingTime: number }>
  >(new Map());

  // 換源載入狀態
  const [isVideoLoading, setIsVideoLoading] = useState(true);
  const [videoLoadingStage, setVideoLoadingStage] = useState<
    'initing' | 'sourceChanging' | 'optimizing'
  >('initing');

  // 播放進度儲存相關
  const saveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastSaveTimeRef = useRef<number>(0);

  const artPlayerRef = useRef<any>(null);
  const artRef = useRef<HTMLDivElement | null>(null);
  /** ArtPlayer 根節點，供把返回/標題 portal 進播放器（全螢幕也能看見） */
  const [playerHost, setPlayerHost] = useState<HTMLElement | null>(null);
  const danmukuPluginInstanceRef = useRef<any>(null); // 彈幕外掛例項

  // ---- 進度條懸停預覽 ----
  const previewThumbnailerRef = useRef<PreviewThumbnailer | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewRequestIdRef = useRef(0);
  const [preview, setPreview] = useState<PlayPreviewState | null>(null);
  const lastDanmakuUrlRef = useRef<string>(''); // 上一次載入的彈幕 URL
  const pendingDanmakuVisibleRestoreRef = useRef<boolean | null>(null); // 切集後待恢復的彈幕可見狀態

  // ---- P1-5 / P1-6 相關 ----
  /** 當前 HLS 例項的錯誤恢復狀態機（換源/重建時銷燬重建） */
  const recoveryRef = useRef<PlaybackRecovery | null>(null);
  /** 最近一次渲染的 availableSources，供早於本輪渲染註冊的回撥讀取 */
  const availableSourcesRef = useRef<SearchResult[]>([]);
  /** 最近一次渲染的 handleSourceChange，供 HLS 錯誤回撥讀取（避免閉包過期） */
  const handleSourceChangeRef = useRef<
    | ((
        newSource: string,
        newId: string,
        newTitle: string,
        options?: { auto?: boolean }
      ) => Promise<void>)
    | null
  >(null);
  /** 本集內已經嘗試過的源（`source:id`），防止自動換源來回橫跳 */
  const triedSourcesRef = useRef<Set<string>>(new Set());
  /** 本集內已自動換源次數 */
  const autoSwitchCountRef = useRef<number>(0);
  /** 當前期望的畫質高度，null 表示自動 */
  const preferredHeightRef = useRef<number | null>(
    loadPreferredQualityHeight()
  );
  const isEpisodeSwitchingRef = useRef(false); // 標記當前是否為切集切換
  const danmakuVisibleRestoreTimerRef = useRef<NodeJS.Timeout | null>(null); // 延遲恢復彈幕可見性的定時器

  // Wake Lock（螢幕常亮）
  const { requestWakeLock, releaseWakeLock } = useWakeLock();

  // 切換集數時臨時隱藏彈幕，待彈幕獲取成功後恢復
  const hideDanmakuDuringEpisodeSwitch = () => {
    if (danmakuVisibleRestoreTimerRef.current) {
      clearTimeout(danmakuVisibleRestoreTimerRef.current);
      danmakuVisibleRestoreTimerRef.current = null;
    }

    const inst = danmukuPluginInstanceRef.current as any;

    // 手動模式下切集不會自動載入新彈幕源，沒有恢復時機：
    // 保持原可見性，非同步清除舊彈幕。reset() 可能遍歷大量彈幕，
    // 同步執行會讓切集點擊明顯示卡頓
    if (!autoDanmakuEnabled) {
      pendingDanmakuVisibleRestoreRef.current = null;
      setTimeout(() => {
        try {
          danmukuPluginInstanceRef.current?.reset?.();
        } catch (_) {
          // ignore
        }
      }, 0);
      return;
    }

    const currentVisible =
      typeof inst?.visible === 'boolean'
        ? inst.visible
        : !!danmakuConfigRef.current.visible;

    pendingDanmakuVisibleRestoreRef.current = currentVisible;
    danmakuConfigRef.current.visible = false;

    if (!inst) return;

    try {
      inst.config({ visible: false });
    } catch (_) {
      // ignore
    }

    try {
      if (typeof inst.visible === 'boolean') {
        inst.visible = false;
      }
    } catch (_) {
      // ignore
    }
  };

  /** 恢復切集時臨時隱藏的彈幕（延遲執行，避免遮擋載入提示） */
  const scheduleDanmakuVisibleRestore = () => {
    if (pendingDanmakuVisibleRestoreRef.current === null) return;
    const visible = pendingDanmakuVisibleRestoreRef.current;

    if (danmakuVisibleRestoreTimerRef.current) {
      clearTimeout(danmakuVisibleRestoreTimerRef.current);
    }

    danmakuVisibleRestoreTimerRef.current = setTimeout(() => {
      danmakuConfigRef.current.visible = visible;
      danmukuPluginInstanceRef.current?.config({ visible });
      pendingDanmakuVisibleRestoreRef.current = null;
      danmakuVisibleRestoreTimerRef.current = null;
    }, DANMAKU_VISIBLE_RESTORE_DELAY_MS);
  };

  /**
   * 手動選擇彈幕源時，沿用切集自動載入的同一套流程：
   * 先隱藏舊彈幕並展示載入提示，待新彈幕載入完成後再恢復可見性。
   */
  const beginManualDanmakuLoad = () => {
    setDanmakuLoadingKind('manual');

    // 切集流程已經隱藏過彈幕時沿用其待恢復狀態，
    // 不能把隱藏後的 false 當成使用者原本的可見性
    if (pendingDanmakuVisibleRestoreRef.current === null) {
      const currentInst = danmukuPluginInstanceRef.current as any;
      const currentVisible =
        typeof currentInst?.visible === 'boolean'
          ? currentInst.visible
          : !!danmakuConfigRef.current.visible;
      pendingDanmakuVisibleRestoreRef.current = currentVisible;
    }

    if (danmakuVisibleRestoreTimerRef.current) {
      clearTimeout(danmakuVisibleRestoreTimerRef.current);
      danmakuVisibleRestoreTimerRef.current = null;
    }

    danmakuConfigRef.current.visible = false;

    const inst = danmukuPluginInstanceRef.current as any;
    if (!inst) return;

    try {
      inst.config({ visible: false });
    } catch (_) {
      // ignore
    }

    try {
      if (typeof inst.visible === 'boolean') {
        inst.visible = false;
      }
    } catch (_) {
      // ignore
    }

    setIsDanmakuLoading(true);
  };

  // -----------------------------------------------------------------------------
  // 播放源優選
  // -----------------------------------------------------------------------------

  // 播放源優選函式
  const preferBestSource = async (
    sources: SearchResult[],
    isCancelled?: () => boolean
  ): Promise<SearchResult> => {
    if (sources.length === 1) return sources[0];

    // 檢查是否已取消
    if (isCancelled?.()) {
      throw new Error('優選已取消');
    }

    // 將播放源均分為兩批，併發測速各批，避免一次性過多請求
    const batchSize = Math.ceil(sources.length / 2);
    const allResults: Array<{
      source: SearchResult;
      testResult: { quality: string; loadSpeed: string; pingTime: number };
    } | null> = [];

    for (let start = 0; start < sources.length; start += batchSize) {
      // 檢查是否已取消
      if (isCancelled?.()) {
        throw new Error('優選已取消');
      }
      const batchSources = sources.slice(start, start + batchSize);
      const batchResults = await Promise.all(
        batchSources.map(async (source) => {
          try {
            // 檢查是否有第一集的播放地址
            if (!source.episodes || source.episodes.length === 0) {
              console.warn(`播放源 ${source.source_name} 沒有可用的播放地址`);
              return null;
            }

            const episodeUrl =
              source.episodes.length > 1
                ? source.episodes[1]
                : source.episodes[0];
            const testResult = await getVideoResolutionFromM3u8(episodeUrl);

            return {
              source,
              testResult,
            };
          } catch (error) {
            return null;
          }
        })
      );
      allResults.push(...batchResults);
    }

    // 等待所有測速完成，包含成功和失敗的結果
    // 儲存所有測速結果到 precomputedVideoInfo，供 EpisodeSelector 使用（包含錯誤結果）
    const newVideoInfoMap = new Map<
      string,
      {
        quality: string;
        loadSpeed: string;
        pingTime: number;
        hasError?: boolean;
      }
    >();
    allResults.forEach((result, index) => {
      const source = sources[index];
      const sourceKey = `${source.source}-${source.id}`;

      if (result) {
        // 成功的結果
        newVideoInfoMap.set(sourceKey, result.testResult);
      }
    });

    // 過濾出成功的結果用於優選計算
    const successfulResults = allResults.filter(Boolean) as Array<{
      source: SearchResult;
      testResult: { quality: string; loadSpeed: string; pingTime: number };
    }>;

    // 檢查是否已取消
    if (isCancelled?.()) {
      throw new Error('優選已取消');
    }
    setPrecomputedVideoInfo(newVideoInfoMap);

    if (successfulResults.length === 0) {
      console.warn('所有播放源測速都失敗，使用第一個播放源');
      // 雖然沒有測速結果，但仍更新 availableSources 以保持一致性（順序不變）
      setAvailableSources(sources);
      return sources[0];
    }

    // 找出所有有效速度的最大值，用於線性對映
    const validSpeeds = successfulResults
      .map((result) => {
        const speedStr = result.testResult.loadSpeed;
        if (speedStr === '未知' || speedStr === '測量中...') return 0;

        const match = speedStr.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/);
        if (!match) return 0;

        const value = parseFloat(match[1]);
        const unit = match[2];
        return unit === 'MB/s' ? value * 1024 : value; // 統一轉換為 KB/s
      })
      .filter((speed) => speed > 0);

    const maxSpeed = validSpeeds.length > 0 ? Math.max(...validSpeeds) : 1024; // 預設1MB/s作為基準

    // 找出所有有效延遲的最小值和最大值，用於線性對映
    const validPings = successfulResults
      .map((result) => result.testResult.pingTime)
      .filter((ping) => ping > 0);

    const minPing = validPings.length > 0 ? Math.min(...validPings) : 50;
    const maxPing = validPings.length > 0 ? Math.max(...validPings) : 1000;

    // 計算每個結果的評分
    const resultsWithScore = successfulResults.map((result) => ({
      ...result,
      score: calculateSourceScore(
        result.testResult,
        maxSpeed,
        minPing,
        maxPing
      ),
    }));

    // 按綜合評分排序，選擇最佳播放源
    resultsWithScore.sort((a, b) => b.score - a.score);

    // 構建評分對映
    const scoreMap = new Map<string, number>();
    resultsWithScore.forEach((result) => {
      const key = `${result.source.source}-${result.source.id}`;
      scoreMap.set(key, result.score);
    });

    // 為所有源（包括測速失敗的）新增評分，失敗源評分設為 -1
    const scoredSources = sources.map((source, index) => {
      const key = `${source.source}-${source.id}`;
      const score = scoreMap.get(key) ?? -1;
      return { source, score, index };
    });

    // 按評分降序排序，評分相同則保持原順序
    scoredSources.sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      return a.index - b.index;
    });

    const sortedSources = scoredSources.map((item) => item.source);

    // 檢查是否已取消
    if (isCancelled?.()) {
      throw new Error('優選已取消');
    }
    // 更新 availableSources 狀態，使列表按評分排序
    setAvailableSources(sortedSources);

    return resultsWithScore[0].source;
  };

  // 更新影片地址
  const updateVideoUrl = (
    detailData: SearchResult | null,
    episodeIndex: number
  ) => {
    if (
      !detailData ||
      !detailData.episodes ||
      episodeIndex >= detailData.episodes.length
    ) {
      setVideoUrl('');
      return;
    }
    const newUrl = detailData?.episodes[episodeIndex] || '';
    if (newUrl !== videoUrl) {
      setVideoUrl(newUrl);
    }
  };

  const ensureVideoSource = (video: HTMLVideoElement | null, url: string) => {
    if (!video || !url) return;
    const sources = Array.from(video.getElementsByTagName('source'));
    const existed = sources.some((s) => s.src === url);
    if (!existed) {
      // 移除舊的 source，保持唯一
      sources.forEach((s) => s.remove());
      const sourceEl = document.createElement('source');
      sourceEl.src = url;
      video.appendChild(sourceEl);
    }

    // 始終允許遠端播放（AirPlay / Cast）
    video.disableRemotePlayback = false;
    // 如果曾經有禁用屬性，移除之
    if (video.hasAttribute('disableRemotePlayback')) {
      video.removeAttribute('disableRemotePlayback');
    }
  };

  // 清理播放器資源的統一函式
  const cleanupPlayer = () => {
    // 先取消待執行的退避重試，避免定時器醒來後操作已銷燬的 hls 例項
    recoveryRef.current?.dispose();
    recoveryRef.current = null;
    setPlayerHost(null);

    if (artPlayerRef.current) {
      try {
        lastFullscreenRef.current = !!artPlayerRef.current.fullscreen;
        lastFullscreenWebRef.current = !!artPlayerRef.current.fullscreenWeb;
        if (danmukuPluginInstanceRef.current) {
          const inst = danmukuPluginInstanceRef.current as any;
          if (inst.option) {
            const next = { ...inst.option };
            if ('mount' in next) next.mount = undefined;
            if ('danmuku' in next) next.danmuku = '';
            danmakuConfigRef.current = next;
          } else if (typeof inst.visible === 'boolean') {
            danmakuConfigRef.current.visible = inst.visible;
          }
        }
        // 銷燬 HLS 例項
        if (artPlayerRef.current.video && artPlayerRef.current.video.hls) {
          artPlayerRef.current.video.hls.destroy();
        }

        // 銷燬 ArtPlayer 例項
        artPlayerRef.current.destroy();
        artPlayerRef.current = null;

        console.log('播放器資源已清理');
      } catch (err) {
        console.warn('清理播放器資源時出錯:', err);
        artPlayerRef.current = null;
      }
    }
  };

  // -----------------------------------------------------------------------------
  // 跳過片頭片尾
  // -----------------------------------------------------------------------------

  // 跳過片頭片尾設定相關函式
  const handleSkipConfigChange = async (newConfig: SkipConfig) => {
    if (!currentSourceRef.current || !currentIdRef.current) return;

    try {
      setSkipConfig(newConfig);
      if (!newConfig.enable && !newConfig.intro_time && !newConfig.outro_time) {
        await deleteSkipConfig(currentSourceRef.current, currentIdRef.current);
        artPlayerRef.current.setting.update({
          name: '跳過片頭片尾',
          html: '跳過片頭片尾',
          switch: skipConfigRef.current.enable,
          onSwitch: function (item: any) {
            const newConfig = {
              ...skipConfigRef.current,
              enable: !item.switch,
            };
            handleSkipConfigChange(newConfig);
            return !item.switch;
          },
        });
        artPlayerRef.current.setting.update({
          name: '設定片頭',
          html: '設定片頭',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
          tooltip:
            skipConfigRef.current.intro_time === 0
              ? '設定片頭時間'
              : `${formatTime(skipConfigRef.current.intro_time)}`,
          onClick: function () {
            const currentTime = artPlayerRef.current?.currentTime || 0;
            if (currentTime > 0) {
              const newConfig = {
                ...skipConfigRef.current,
                intro_time: currentTime,
              };
              handleSkipConfigChange(newConfig);
              return `${formatTime(currentTime)}`;
            }
          },
        });
        artPlayerRef.current.setting.update({
          name: '設定片尾',
          html: '設定片尾',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
          tooltip:
            skipConfigRef.current.outro_time >= 0
              ? '設定片尾時間'
              : `-${formatTime(-skipConfigRef.current.outro_time)}`,
          onClick: function () {
            const outroTime =
              -(
                artPlayerRef.current?.duration -
                artPlayerRef.current?.currentTime
              ) || 0;
            if (outroTime < 0) {
              const newConfig = {
                ...skipConfigRef.current,
                outro_time: outroTime,
              };
              handleSkipConfigChange(newConfig);
              return `-${formatTime(-outroTime)}`;
            }
          },
        });
      } else {
        await saveSkipConfig(
          currentSourceRef.current,
          currentIdRef.current,
          newConfig
        );
      }
      console.log('跳過片頭片尾設定已儲存:', newConfig);
    } catch (err) {
      console.error('儲存跳過片頭片尾設定失敗:', err);
    }
  };

  // 當集數索引變化時自動更新影片地址
  useEffect(() => {
    updateVideoUrl(detail, currentEpisodeIndex);
  }, [detail, currentEpisodeIndex]);

  // 集數切換時同步 URL 中的 ep 引數（1 基），便於重新整理/分享後仍停留在當前集（不重新整理頁面）
  useEffect(() => {
    if (loading || !detail || !detail.episodes) return;
    if (
      currentEpisodeIndex < 0 ||
      currentEpisodeIndex >= detail.episodes.length
    ) {
      return;
    }
    const ep = currentEpisodeIndex + 1;
    const newUrl = new URL(window.location.href);
    const currentEp = newUrl.searchParams.get('ep');
    if (currentEp === String(ep)) return;
    newUrl.searchParams.set('ep', String(ep));
    window.history.replaceState({}, '', newUrl.toString());
  }, [loading, detail, currentEpisodeIndex]);

  // -----------------------------------------------------------------------------
  // 初始化：拉取全部源並確定播放資料
  // -----------------------------------------------------------------------------

  // 進入頁面時直接獲取全部源資訊
  useEffect(() => {
    const fetchSourcesData = async (
      query: string,
      onResult?: (results: SearchResult[]) => void
    ): Promise<SearchResult[]> => {
      setSourceSearchLoading(true);
      setSourceSearchError('');

      const aggregatedResults: SearchResult[] = [];
      const targetYear = videoYearRef.current;

      try {
        // 發起流式搜尋請求
        const timeoutSeconds = getRequestTimeout();
        const searchConcurrency = getSearchConcurrency();
        const response = await fetch(
          `/api/search?q=${encodeURIComponent(
            query.trim()
          )}&timeout=${timeoutSeconds}&stream=1&concurrency=${searchConcurrency}`
        );
        if (!response.ok) throw new Error('搜尋失敗');

        const reader: ReadableStreamDefaultReader<Uint8Array> | undefined =
          response.body?.getReader();
        if (!reader) throw new Error('無法讀取搜尋流');

        const decoder = new TextDecoder();
        let buffer = '';
        let done = false;

        while (!done) {
          const { value, done: readerDone } = await reader.read();
          done = readerDone;

          if (value) {
            buffer += decoder.decode(value, { stream: true });
            const lines: string[] = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (!line.trim()) continue;

              try {
                const data = JSON.parse(line) as {
                  pageResults?: SearchResult[];
                };
                if (data.pageResults) {
                  const filteredResults: SearchResult[] =
                    data.pageResults.filter((r: SearchResult) => {
                      const titleMatch = matchesFullSearchTitle(r.title, query);
                      const yearMatch = targetYear
                        ? r.year.toLowerCase() === targetYear.toLowerCase()
                        : true;
                      const typeMatch = searchType
                        ? (searchType === 'tv' && r.episodes.length > 1) ||
                          (searchType === 'movie' && r.episodes.length === 1)
                        : true;
                      return titleMatch && yearMatch && typeMatch;
                    });

                  if (filteredResults.length > 0) {
                    const newOnes = filteredResults.filter(
                      (r) =>
                        !aggregatedResults.some(
                          (item) => item.source === r.source && item.id === r.id
                        )
                    );

                    if (newOnes.length > 0) {
                      aggregatedResults.push(...newOnes);
                      setAvailableSources([...aggregatedResults]);
                      setSourceSearchLoading(false);
                      onResult?.(newOnes);
                    }
                  }
                }
              } catch (err) {
                console.warn('解析行 JSON 失敗:', err);
              }
            }
          }
        }
        setSourceSearchLoading(false);

        return aggregatedResults;
      } catch (err) {
        setSourceSearchError(err instanceof Error ? err.message : '搜尋失敗');
        setAvailableSources([]);
        return [];
      }
    };

    /**
     * 初始化播放資料
     */
    function initDetail(detailData: SearchResult) {
      setCurrentSource(detailData.source);
      setCurrentId(detailData.id);
      setVideoYear(detailData.year);
      setVideoTitle(detailData.title || videoTitleRef.current);
      setVideoCover(detailData.poster);
      setVideoDoubanId(detailData.douban_id || 0);
      setDetail(detailData);

      // 傳入的起始集數超出本源可用集數範圍時，直接定位到最後一集（而非回到第一集）。
      // 以 URL 的 ep 為準，避免依賴可能尚未寫入的 state / 播放紀錄。
      const requestedEp = Number(
        new URLSearchParams(window.location.search).get('ep')
      );
      const requestedIndex =
        Number.isInteger(requestedEp) && requestedEp >= 1
          ? requestedEp - 1
          : currentEpisodeIndex;
      if (
        detailData.episodes.length > 0 &&
        (requestedIndex < 0 || requestedIndex >= detailData.episodes.length)
      ) {
        setCurrentEpisodeIndex(
          requestedIndex < 0 ? 0 : detailData.episodes.length - 1
        );
      }

      // 規範 URL 引數
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', detailData.source);
      newUrl.searchParams.set('id', detailData.id);
      newUrl.searchParams.set('year', detailData.year);
      newUrl.searchParams.set('title', detailData.title);
      newUrl.searchParams.delete('prefer');
      window.history.replaceState({}, '', newUrl.toString());

      setLoadingStage('ready');
      setLoadingMessage('✨ 準備就緒，即將開始播放...');
      setTimeout(() => setLoading(false), 500);
    }

    const initAll = async () => {
      if (!currentSource && !currentId && !videoTitle && !searchTitle) {
        setError('缺少必要引數');
        setLoading(false);
        return;
      }

      setLoading(true);
      setLoadingStage(currentSource && currentId ? 'fetching' : 'searching');
      setLoadingMessage(
        currentSource && currentId
          ? '🎬 正在獲取影片詳情...'
          : '🔍 正在搜尋播放源...'
      );
      // 從 localStorage 讀取是否啟用優選播放源（避免狀態延遲）
      const enablePreferBestSourceFromStorage = (() => {
        if (typeof window === 'undefined') return false;
        const saved = localStorage.getItem('enablePreferBestSource');
        if (saved === null) return false;
        try {
          return JSON.parse(saved);
        } catch {
          return false;
        }
      })();

      let detailData: SearchResult | null = null;
      let allResults: SearchResult[] = [];
      let hasInitialized = false; // 標記是否已經初始化過播放資料

      await fetchSourcesData(videoTitle || searchTitle, (newResults) => {
        allResults = [...allResults, ...newResults];

        // 如果還沒確定 detailData，就嘗試找目標源
        if (!detailData && currentSource && currentId) {
          const match = newResults.find(
            (item) => item.source === currentSource && item.id === currentId
          );
          if (match) {
            detailData = match;
            // 如果未啟用優選，立即初始化播放資料
            if (!enablePreferBestSourceFromStorage) {
              initDetail(detailData);
              hasInitialized = true;
            }
            // 如果啟用優選，則等待所有源收集完再決定是否優選
          }
        }
      });

      // 流式搜尋結束：如果目標源沒找到，就 fallback
      if (!detailData && allResults.length > 0) {
        detailData = allResults[0];
      }

      // 完全沒結果
      if (!detailData) {
        setError('未找到匹配結果');
        setLoading(false);
        return;
      }

      if (enablePreferBestSourceFromStorage && allResults.length > 1) {
        setLoadingStage('preferring');
        setLoadingMessage('🚀 正在優選播放源...');
        try {
          const bestSource = await preferBestSource(allResults);
          // preferBestSource 內部已經排序了 availableSources 並設定了 precomputedVideoInfo
          detailData = bestSource;
        } catch (err) {
          console.error('優選播放源失敗:', err);
          // 失敗時使用原來的 detailData
        }
      }

      // 如果尚未初始化播放資料，則初始化
      if (!hasInitialized) {
        initDetail(detailData);
      }
    };

    initAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // -----------------------------------------------------------------------------
  // 彈幕自動匹配
  // -----------------------------------------------------------------------------

  // 影片初始化後即可匹配彈幕
  useEffect(() => {
    if (isDanmakuPluginReady && isBlockAdChanged) {
      // 沒有彈幕源時不要呼叫 load()：空地址會發起一次必然失敗的請求
      const url = lastDanmakuUrlRef.current;
      if (url) {
        danmukuPluginInstanceRef.current.config({ danmuku: url });
        danmukuPluginInstanceRef.current.load().catch((e: unknown) => {
          console.error('載入彈幕失敗:', e);
        });
      }
      setIsBlockAdChanged(false);
      return;
    }
    if (!autoDanmakuEnabled || !detail || !isDanmakuPluginReady) return;

    // 取消之前的請求
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    // 獲取嘗試次數設定
    let retryCount = 3;
    try {
      const saved = localStorage.getItem('danmakuRetryCount');
      if (saved !== null) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed)) retryCount = parsed;
      }
    } catch {
      // ignore
    }

    let attempt = 0;
    let success = false;

    const fetchDanmaku = async () => {
      setDanmakuLoadingKind('auto');
      setIsDanmakuLoading(true);
      while (!success && (retryCount === -1 || attempt <= retryCount)) {
        attempt++;
        try {
          const title = videoTitleRef.current;
          const currentEpisodeTitle =
            detail?.episodes_titles?.[currentEpisodeIndex];
          if (!currentEpisodeTitle) {
            throw new Error('無法獲取當前集數標題（episodes_titles 無效）');
          }
          let epNum = extractEpisodeNumber(currentEpisodeTitle);
          if (!epNum) {
            epNum = currentEpisodeIndex + 1;
          }
          const platform = preferredDanmakuPlatform;
          const season = extractSeasonFromTitle(title);
          const fileName = `${title} S${season}E${epNum} @${platform}`;
          const matches = await matchAnime(fileName, abortController.signal);
          console.log(`自動彈幕匹配嘗試第${attempt}次:`, matches);
          if (abortController.signal.aborted) return;
          if (matches.length > 0) {
            const m = matches[0];
            const animeOption = {
              animeId: m.animeId,
              animeTitle: m.animeTitle,
              type: m.type,
              typeDescription: m.typeDescription,
              episodeCount: 1,
              episodes: [
                {
                  episodeId: m.episodeId,
                  episodeTitle: m.episodeTitle,
                },
              ],
            };
            setSelectedDanmakuAnime(animeOption);
            setSelectedDanmakuSource(platform);
            success = true;
            break;
          } else {
            if (retryCount === -1 || attempt <= retryCount) {
              await new Promise((res) => setTimeout(res, 1500)); // 間隔1.5秒重試
            }
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            console.log('自動載入彈幕已取消');
            return;
          }
          console.error(`自動彈幕匹配第${attempt}次失敗:`, err);
          if (retryCount === -1 || attempt <= retryCount) {
            await new Promise((res) => setTimeout(res, 1500));
          }
        }
      }
      if (!success) {
        triggerGlobalError('自動載入彈幕失敗，請手動選擇彈幕源');
        // 全螢幕下頁面級浮層不可見，播放器內再提示一次
        pushPlayerNotice(
          artPlayerRef.current,
          '自動載入彈幕失敗，請手動選擇彈幕源',
          { key: 'danmaku-auto-load-failed', durationMs: 8000 }
        );
        // 匹配失敗也要恢復切集時隱藏的彈幕，避免一直不可見
        scheduleDanmakuVisibleRestore();
      }
      if (!abortController.signal.aborted) {
        setIsDanmakuLoading(false);
      }
    };
    fetchDanmaku();

    // 清理函式：當依賴項變化或元件解除安裝時中止請求
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [
    currentEpisodeIndex,
    autoDanmakuEnabled,
    isDanmakuPluginReady,
    preferredDanmakuPlatform,
  ]);

  // 自動載入彈幕期間在播放器右上角常駐提示，不頂掉其它提示
  useEffect(() => {
    const art = artPlayerRef.current;
    if (!art) return;

    if (!isDanmakuLoading) {
      clearPlayerNotices(art, 'danmaku-loading');
      return;
    }

    pushPlayerNotice(
      art,
      danmakuLoadingKind === 'manual'
        ? DANMAKU_MANUAL_LOADING_NOTICE_TEXT
        : DANMAKU_LOADING_NOTICE_TEXT,
      {
        key: 'danmaku-loading',
        durationMs: 0,
      }
    );

    return () => {
      clearPlayerNotices(art, 'danmaku-loading');
    };
  }, [isDanmakuLoading, danmakuLoadingKind, playerHost]);

  // -----------------------------------------------------------------------------
  // 播放紀錄與跳過設定恢復
  // -----------------------------------------------------------------------------

  // 播放紀錄處理
  useEffect(() => {
    // 僅在初次掛載時檢查播放紀錄
    const initFromHistory = async () => {
      if (!currentSource || !currentId) return;

      try {
        const allRecords = await getAllPlayRecords();
        const key = generateStorageKey(currentSource, currentId);
        const record = allRecords[key];

        // URL 攜帶的起始集數（1 基，如追蹤頁按標題匹配到的當前播放集數），優先採用
        const requestedEp = Number(searchParams.get('ep'));
        const requestedIndex =
          Number.isInteger(requestedEp) && requestedEp >= 1
            ? requestedEp - 1
            : -1;

        if (requestedIndex >= 0) {
          // 僅當本地記錄與指定集數一致時才恢復播放進度，否則從該集開頭播放
          const targetTime =
            record && record.index - 1 === requestedIndex
              ? record.play_time
              : 0;
          if (requestedIndex !== currentEpisodeIndex) {
            setCurrentEpisodeIndex(requestedIndex);
          }
          resumeTimeRef.current = targetTime;
          return;
        }

        if (record) {
          const targetIndex = record.index - 1;
          const targetTime = record.play_time;

          // 更新當前選集索引
          if (targetIndex !== currentEpisodeIndex) {
            setCurrentEpisodeIndex(targetIndex);
          }

          // 儲存待恢復的播放進度，待播放器就緒後跳轉
          resumeTimeRef.current = targetTime;
        }
      } catch (err) {
        console.error('讀取播放紀錄失敗:', err);
      }
    };

    initFromHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 跳過片頭片尾設定處理
  useEffect(() => {
    // 僅在初次掛載時檢查跳過片頭片尾設定
    const initSkipConfig = async () => {
      if (!currentSource || !currentId) return;

      try {
        const config = await getSkipConfig(currentSource, currentId);
        if (config) {
          setSkipConfig(config);
        }
      } catch (err) {
        console.error('讀取跳過片頭片尾設定失敗:', err);
      }
    };

    initSkipConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // -----------------------------------------------------------------------------
  // 換源與影集切換
  // -----------------------------------------------------------------------------

  // 處理換源
  const handleSourceChange = async (
    newSource: string,
    newId: string,
    newTitle: string,
    options?: { auto?: boolean }
  ) => {
    try {
      // 使用者手動換源時清除自動換源的"已試過"記錄與次數；
      // 自動換源則保留，否則會在 A→B→A 之間反覆橫跳。
      if (!options?.auto) {
        triedSourcesRef.current.clear();
        autoSwitchCountRef.current = 0;
      }

      // 顯示換源載入狀態
      setVideoLoadingStage('sourceChanging');
      setIsVideoLoading(true);

      // 記錄當前播放進度（僅在同一集數切換時恢復）
      const currentPlayTime = artPlayerRef.current?.currentTime || 0;
      console.log('換源前當前播放時間:', currentPlayTime);

      // 清除並設定下一個跳過片頭片尾設定
      if (currentSourceRef.current && currentIdRef.current) {
        try {
          await deleteSkipConfig(
            currentSourceRef.current,
            currentIdRef.current
          );
          await saveSkipConfig(newSource, newId, skipConfigRef.current);
        } catch (err) {
          console.error('清除跳過片頭片尾設定失敗:', err);
        }
      }

      const newDetail = availableSources.find(
        (source) => source.source === newSource && source.id === newId
      );
      if (!newDetail) {
        setError('未找到匹配結果');
        return;
      }

      // 嘗試跳轉到當前正在播放的集數
      let targetIndex = currentEpisodeIndex;

      // 集數越界時夾取：大於新源最大集數則跳轉最後一集，負數則回到第一集
      if (!newDetail.episodes || newDetail.episodes.length === 0) {
        targetIndex = 0;
      } else if (targetIndex >= newDetail.episodes.length) {
        targetIndex = newDetail.episodes.length - 1;
      } else if (targetIndex < 0) {
        targetIndex = 0;
      }

      // 如果仍然是同一集數且播放進度有效，則在播放器就緒後恢復到原始進度
      if (targetIndex !== currentEpisodeIndex) {
        resumeTimeRef.current = 0;
      } else if (
        (!resumeTimeRef.current || resumeTimeRef.current === 0) &&
        currentPlayTime > 1
      ) {
        resumeTimeRef.current = currentPlayTime;
      }

      // 更新URL引數（不重新整理頁面）
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', newSource);
      newUrl.searchParams.set('id', newId);
      newUrl.searchParams.set('year', newDetail.year);
      window.history.replaceState({}, '', newUrl.toString());

      setVideoTitle(newDetail.title || newTitle);
      setVideoYear(newDetail.year);
      setVideoCover(newDetail.poster);
      setVideoDoubanId(newDetail.douban_id || 0);
      setCurrentSource(newSource);
      setCurrentId(newId);
      setDetail(newDetail);
      setCurrentEpisodeIndex(targetIndex);

      // 設定一個短暫的延時，確保DOM已更新
      setTimeout(() => {
        setIsVideoLoading(false);
      }, 100);
    } catch (err) {
      // 隱藏換源載入狀態
      setIsVideoLoading(false);
      setError(err instanceof Error ? err.message : '換源失敗');
    }
  };

  // 讓 HLS 錯誤回撥始終能拿到最新的 handleSourceChange
  // （播放器只在建立時註冊一次錯誤回撥，直接引用會拿到過期閉包）
  useEffect(() => {
    handleSourceChangeRef.current = handleSourceChange;
  });

  /**
   * 當前源被判定為"不可自動恢復"後，自動切到下一個候選源（P1-5）。
   *
   * 候選來自已搜尋到的全部源（`availableSources`，已按優選評分排序），
   * 依次排除：本集已試過的、沒有影集列表的、集數短於當前集數的
   * （切過去只能回到第一集，體驗反而更差）。
   *
   * 只讀 ref，因此可以被註冊在任意時刻的回撥安全呼叫。
   */
  const autoSwitchSource = (reason: string) => {
    const currentKey = `${currentSourceRef.current}:${currentIdRef.current}`;
    triedSourcesRef.current.add(currentKey);

    if (autoSwitchCountRef.current >= MAX_AUTO_SOURCE_SWITCHES) {
      setError(
        `播放失敗：${reason}。已自動嘗試 ${autoSwitchCountRef.current} 個片源仍未成功，請手動切換片源`
      );
      return;
    }

    const episodeIndex = currentEpisodeIndexRef.current;
    const candidate = availableSourcesRef.current.find((item) => {
      const key = `${item.source}:${item.id}`;
      if (triedSourcesRef.current.has(key)) return false;
      if (!item.episodes || item.episodes.length === 0) return false;
      return item.episodes.length > episodeIndex;
    });

    if (!candidate) {
      setError(`播放失敗：${reason}。已無可用備用片源，請手動選擇`);
      return;
    }

    autoSwitchCountRef.current += 1;
    triedSourcesRef.current.add(`${candidate.source}:${candidate.id}`);

    const notice = `播放失敗，已自動切換到「${candidate.source}」`;
    console.warn(
      `[auto-switch] ${reason} → ${candidate.source}:${candidate.id}`
    );
    try {
      pushPlayerNotice(artPlayerRef.current, notice, { key: 'auto-switch' });
    } catch {
      // ArtPlayer 可能已銷燬
    }

    void handleSourceChangeRef.current?.(
      candidate.source,
      candidate.id,
      candidate.title || '',
      { auto: true }
    );
  };

  useEffect(() => {
    document.addEventListener('keydown', handleKeyboardShortcuts);
    return () => {
      document.removeEventListener('keydown', handleKeyboardShortcuts);
    };
  }, []);

  // 處理集數切換
  const handleEpisodeChange = async (episodeNumber: number) => {
    if (episodeNumber === currentEpisodeIndexRef.current) return;
    if (episodeNumber >= 0 && episodeNumber < totalEpisodes) {
      isEpisodeSwitchingRef.current = true;
      hideDanmakuDuringEpisodeSwitch();
      // 在更換集數前儲存當前播放進度
      if (artPlayerRef.current && artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      if (artPlayerRef.current) {
        setCurrentTooltip('');
      }
      // 檢查是否有歷史播放紀錄
      try {
        const allRecords = await getAllPlayRecords();
        const key = generateStorageKey(
          currentSourceRef.current,
          currentIdRef.current
        );
        const record = allRecords[key];
        if (
          record &&
          record.index - 1 === episodeNumber &&
          record.play_time > 0
        ) {
          resumeTimeRef.current = record.play_time;
        } else {
          resumeTimeRef.current = 0;
        }
      } catch {
        resumeTimeRef.current = 0;
      }
      setCurrentEpisodeIndex(episodeNumber);
    }
  };

  const handlePreviousEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx > 0) {
      isEpisodeSwitchingRef.current = true;
      hideDanmakuDuringEpisodeSwitch();
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      if (artPlayerRef.current) {
        setCurrentTooltip('');
      }
      setCurrentEpisodeIndex(idx - 1);
    }
  };

  const handleNextEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx < d.episodes.length - 1) {
      isEpisodeSwitchingRef.current = true;
      hideDanmakuDuringEpisodeSwitch();
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      if (artPlayerRef.current) {
        setCurrentTooltip('');
      }
      setCurrentEpisodeIndex(idx + 1);
    }
  };

  // -----------------------------------------------------------------------------
  // 鍵盤快捷鍵
  // -----------------------------------------------------------------------------

  // 處理全域性快捷鍵
  const handleKeyboardShortcuts = (e: KeyboardEvent) => {
    // 忽略輸入框中的按鍵事件
    if (
      (e.target as HTMLElement).tagName === 'INPUT' ||
      (e.target as HTMLElement).tagName === 'TEXTAREA'
    )
      return;

    // Alt + 左箭頭 = 上一集
    if (e.altKey && e.key === 'ArrowLeft') {
      if (detailRef.current && currentEpisodeIndexRef.current > 0) {
        handlePreviousEpisode();
        e.preventDefault();
      }
    }

    // Alt + 右箭頭 = 下一集
    if (e.altKey && e.key === 'ArrowRight') {
      const d = detailRef.current;
      const idx = currentEpisodeIndexRef.current;
      if (d && idx < d.episodes.length - 1) {
        handleNextEpisode();
        e.preventDefault();
      }
    }

    // 左箭頭 = 快退
    if (!e.altKey && e.key === 'ArrowLeft') {
      if (artPlayerRef.current && artPlayerRef.current.currentTime > 5) {
        artPlayerRef.current.currentTime -= 10;
        e.preventDefault();
      }
    }

    // 右箭頭 = 快進
    if (!e.altKey && e.key === 'ArrowRight') {
      if (
        artPlayerRef.current &&
        artPlayerRef.current.currentTime < artPlayerRef.current.duration - 5
      ) {
        artPlayerRef.current.currentTime += 10;
        e.preventDefault();
      }
    }

    // 上箭頭 = 音量+（提示由 ArtPlayer 內建 notice 負責）
    if (e.key === 'ArrowUp') {
      if (artPlayerRef.current && artPlayerRef.current.volume < 1) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume + 0.1) * 10) / 10;
        e.preventDefault();
      }
    }

    // 下箭頭 = 音量-
    if (e.key === 'ArrowDown') {
      if (artPlayerRef.current && artPlayerRef.current.volume > 0) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume - 0.1) * 10) / 10;
        e.preventDefault();
      }
    }

    // 空格 = 播放/暫停
    // 用 e.code 判定，避免中文輸入法等場景下 e.key 不是 ' ' 導致失效
    if (e.code === 'Space' || e.key === ' ') {
      if (artPlayerRef.current) {
        artPlayerRef.current.toggle();
        e.preventDefault();
      }
    }

    // f 鍵 = 切換全螢幕
    if (e.key === 'f' || e.key === 'F') {
      if (artPlayerRef.current) {
        artPlayerRef.current.fullscreen = !artPlayerRef.current.fullscreen;
        e.preventDefault();
      }
    }
  };

  // -----------------------------------------------------------------------------
  // 播放進度儲存
  // -----------------------------------------------------------------------------

  // 儲存播放進度
  const saveCurrentPlayProgress = async () => {
    if (
      !artPlayerRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current ||
      !videoTitleRef.current ||
      !detailRef.current?.source_name
    ) {
      return;
    }

    const player = artPlayerRef.current;
    const currentTime = player.currentTime || 0;
    const duration = player.duration || 0;

    // 如果播放時間太短（少於5秒）或者影片時長無效，不儲存
    if (currentTime < 1 || !duration) {
      return;
    }

    try {
      await savePlayRecord(currentSourceRef.current, currentIdRef.current, {
        title: videoTitleRef.current,
        source_name: detailRef.current?.source_name || '',
        year: detailRef.current?.year,
        cover: detailRef.current?.poster || '',
        index: currentEpisodeIndexRef.current + 1, // 轉換為1基索引
        total_episodes: detailRef.current?.episodes.length || 1,
        play_time: Math.floor(currentTime),
        total_time: Math.floor(duration),
        save_time: Date.now(),
        search_title: searchTitle,
      });

      lastSaveTimeRef.current = Date.now();
      console.log('播放進度已儲存:', {
        title: videoTitleRef.current,
        episode: currentEpisodeIndexRef.current + 1,
        year: detailRef.current?.year,
        progress: `${Math.floor(currentTime)}/${Math.floor(duration)}`,
      });
    } catch (err) {
      console.error('儲存播放進度失敗:', err);
    }
  };

  useEffect(() => {
    // 頁面即將解除安裝時儲存播放進度和清理資源
    const handleBeforeUnload = () => {
      saveCurrentPlayProgress();
      releaseWakeLock();
      cleanupPlayer();
    };

    // 頁面可見性變化時儲存播放進度和釋放 Wake Lock
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveCurrentPlayProgress();
        releaseWakeLock();
      } else if (document.visibilityState === 'visible') {
        // 頁面重新可見時，如果正在播放則重新請求 Wake Lock
        if (artPlayerRef.current && !artPlayerRef.current.paused) {
          requestWakeLock();
        }
      }
    };

    // 新增事件監聽器
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      // 清理事件監聽器
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentEpisodeIndex, detail, artPlayerRef.current]);

  // 清理定時器
  useEffect(() => {
    return () => {
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }
    };
  }, []);

  // -----------------------------------------------------------------------------
  // 收藏與追蹤
  // -----------------------------------------------------------------------------

  const { favorited, following, handleToggleFavorite, handleToggleFollowing } =
    useVideoActions({
      source: currentSource,
      id: currentId,
      sourceRef: currentSourceRef,
      idRef: currentIdRef,
      titleRef: videoTitleRef,
      detailRef: detailRef,
      episodeIndexRef: currentEpisodeIndexRef,
      searchTitle,
    });

  // -----------------------------------------------------------------------------
  // 動態載入播放器庫
  // -----------------------------------------------------------------------------

  const artLibRef = useRef<any>(null);
  const hlsLibRef = useRef<any>(null);
  const danmukuPluginRef = useRef<any>(null);
  const [libsReady, setLibsReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [
          { default: Art },
          { default: Hls },
          { default: artplayerPluginDanmuku },
        ] = await Promise.all([
          import('artplayer'),
          import('hls.js'),
          import('artplayer-plugin-danmuku'),
        ]);
        if (!mounted) return;
        artLibRef.current = Art;
        hlsLibRef.current = Hls;
        danmukuPluginRef.current = wrapArtplayerPluginDanmuku(
          artplayerPluginDanmuku
        );
        setLibsReady(true);
      } catch (err) {
        console.error('載入播放器庫失敗:', err);
        setLibsReady(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // -----------------------------------------------------------------------------
  // ArtPlayer 生命週期
  // -----------------------------------------------------------------------------

  useEffect(() => {
    const Artplayer = artLibRef.current;
    const Hls = hlsLibRef.current;

    // 選集索引越界時夾取：傳入的起始集數大於當前播放源最大集數時播放最後一集，
    // 負數則回到第一集。需在就緒/影片地址判斷之前修正，避免越界集數導致無法生成影片地址。
    if (
      detail &&
      detail.episodes &&
      detail.episodes.length > 0 &&
      currentEpisodeIndex !== null &&
      (currentEpisodeIndex < 0 || currentEpisodeIndex >= detail.episodes.length)
    ) {
      setCurrentEpisodeIndex(
        currentEpisodeIndex < 0 ? 0 : detail.episodes.length - 1
      );
      return;
    }

    if (
      !libsReady ||
      !Artplayer ||
      !Hls ||
      !videoUrl ||
      loading ||
      currentEpisodeIndex === null ||
      !artRef.current
    ) {
      return;
    }

    // 確保選集索引有效（僅在影集列表為空等異常時觸發）
    if (
      !detail ||
      !detail.episodes ||
      detail.episodes.length === 0 ||
      currentEpisodeIndex >= detail.episodes.length ||
      currentEpisodeIndex < 0
    ) {
      setError(`選集索引無效，當前共 ${totalEpisodes} 集`);
      return;
    }

    if (!videoUrl) {
      setError('影片地址無效');
      return;
    }
    console.log(videoUrl);

    // 檢測是否為WebKit瀏覽器
    const isWebkit =
      typeof window !== 'undefined' &&
      typeof (window as any).webkitConvertPointFromNodeToPage === 'function';

    // 切集時無論瀏覽器型別都優先複用例項，避免銷燬播放器
    if (artPlayerRef.current && isEpisodeSwitchingRef.current) {
      artPlayerRef.current.switch = videoUrl;
      artPlayerRef.current.title = `${videoTitle} - 第${
        currentEpisodeIndex + 1
      }集`;
      artPlayerRef.current.poster = processImageUrl(videoCover);
      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
      isEpisodeSwitchingRef.current = false;
      return;
    }

    // 非WebKit瀏覽器且播放器已存在，使用switch方法切換
    if (!isWebkit && artPlayerRef.current) {
      artPlayerRef.current.switch = videoUrl;
      artPlayerRef.current.title = `${videoTitle} - 第${
        currentEpisodeIndex + 1
      }集`;
      artPlayerRef.current.poster = processImageUrl(videoCover);
      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
      return;
    }

    // WebKit瀏覽器或首次建立：銷燬之前的播放器例項並建立新的
    if (artPlayerRef.current) {
      cleanupPlayer();
    }

    try {
      // 建立新的播放器例項
      Artplayer.PLAYBACK_RATE = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
      Artplayer.USE_RAF = true;

      // 在這裡定義自定義 Loader，確保 Hls 已就緒。
      // blockAd 反映當前開關（切換時會重建播放器），useProxy 需與預取器保持一致。
      const CustomHlsJsLoader = createCustomHlsLoader(Hls, {
        blockAd: blockAdEnabledRef.current,
        useProxy: loadCacheSettings().useProxy,
      });

      /**
       * 重新整理「影片快取」設定項的進度提示。
       *
       * ⚠️ 這裡必須走 DOM setter，不能用 `setting.update()`：
       * 本函式由預取回撥按**分片頻率**呼叫（一集幾百次），而 `update()`
       * 內部會無條件 `render()` 把設定面板彈回根面板，導致使用者剛點進
       * 「畫質」子面板就被踢出來，需要連點很多次。詳見 `artplayer-setting.ts`。
       */
      let lastCacheTooltip = '';
      const updateCacheTooltip = (text: string, switchState?: boolean) => {
        const art = artPlayerRef.current;
        if (!art) return;
        if (text !== lastCacheTooltip) {
          setSettingTooltip(art, CACHE_SETTING_NAME, text);
          lastCacheTooltip = text;
        }
        if (switchState !== undefined) {
          setSettingSwitch(art, CACHE_SETTING_NAME, switchState);
        }
      };

      /**
       * 按當前檔位位元速率重算記憶體緩衝計劃。
       *
       * 位元速率變了，同樣的位元組預算能裝多少秒就變了：固定 90MB 在 8Mbps 下只有
       * 約 90s，`maxBufferLength: 120` 永遠達不成。這裡在播放列表解析完成、
       * ABR 換檔、快取開關變化時都重算一次，保證兩個閾值始終自洽。
       */
      const syncHlsBufferBudget = (
        target?: any,
        cacheEnabled?: boolean
      ): void => {
        const hls = target || artPlayerRef.current?.video?.hls;
        if (!hls?.config) return;
        const levelIndex =
          Number.isInteger(hls.currentLevel) && hls.currentLevel >= 0
            ? hls.currentLevel
            : Number.isInteger(hls.loadLevel) && hls.loadLevel >= 0
            ? hls.loadLevel
            : 0;
        const level = Array.isArray(hls.levels) ? hls.levels[levelIndex] : null;
        const plan = planCurrentHlsBuffer({
          cacheEnabled: cacheEnabled ?? loadCacheSettings().enabled,
          levelBitrate: Number(level?.bitrate) || null,
        });
        // MSE 配額已經報過警：換檔時不要把執行時收縮過的值又放寬回去
        if (hls.__moontvQuotaDegraded) {
          plan.maxBufferLength = Math.min(
            plan.maxBufferLength,
            Number(hls.config.maxBufferLength) || plan.maxBufferLength
          );
          plan.maxMaxBufferLength = Math.min(
            plan.maxMaxBufferLength,
            Number(hls.config.maxMaxBufferLength) || plan.maxMaxBufferLength
          );
          plan.backBufferLength = Math.min(
            plan.backBufferLength,
            Number(hls.config.backBufferLength) || plan.backBufferLength
          );
          plan.maxBufferSize = Math.min(
            plan.maxBufferSize,
            Number(hls.config.maxBufferSize) || plan.maxBufferSize
          );
        }
        applyHlsBufferPlan(hls, plan);
      };

      let cacheBandwidthThrottled = false;
      let lastBufferCheckAt = 0;
      const setCacheBandwidthThrottled = (value: boolean) => {
        cacheBandwidthThrottled = value;
        prefetcherRef.current.setThrottled(value);
        getNextEpisodePrefetcher().setThrottled(value);
      };
      const syncCacheBandwidth = (force = false) => {
        const video = artPlayerRef.current?.video;
        if (!video) return;
        const now = Date.now();
        if (!force && now - lastBufferCheckAt < 1_000) return;
        lastBufferCheckAt = now;
        setCacheBandwidthThrottled(
          shouldThrottlePrefetch(video, cacheBandwidthThrottled)
        );
      };

      /**
       * 啟動 / 續跑前向預快取。
       * ensure 是冪等的：視窗仍然夠用時直接返回，可以放心高頻呼叫。
       *
       * `preferredHeight` 必須一起傳：多位元速率源裡預取器預設取最高頻寬，
       * 使用者把畫質切到低檔後快取鍵就對不上了（P1-6 與快取的耦合點）。
       *
       * `episodeKey` 從 ref 實時取——播放器可能跨集複用，閉包裡的集數會過期。
       */
      const ensurePrefetch = (
        m3u8Url: string,
        currentTime: number,
        horizonSeconds?: number
      ) => {
        if (artPlayerRef.current?.video?.seeking) return;
        const clearing = cacheClearPromiseRef.current;
        if (clearing) {
          const episodeIndex = currentEpisodeIndexRef.current;
          void clearing.then(() => {
            if (
              episodeIndex === currentEpisodeIndexRef.current &&
              m3u8Url === currentVideoUrlRef.current &&
              artPlayerRef.current
            ) {
              ensurePrefetch(m3u8Url, currentTime, horizonSeconds);
            }
          });
          return;
        }
        prefetcherRef.current.ensure({
          m3u8Url,
          currentTime,
          lookBehindSeconds: 0,
          skipIntroSeconds: skipConfigRef.current.enable
            ? Math.max(0, skipConfigRef.current.intro_time)
            : 0,
          skipOutroSeconds: skipConfigRef.current.enable
            ? Math.max(0, -skipConfigRef.current.outro_time)
            : 0,
          title: videoTitleRef.current || '未知影片',
          source:
            detailRef.current?.source_name ||
            currentSourceRef.current ||
            '未知來源',
          episodeKey: `${currentSourceRef.current}:${currentIdRef.current}:${currentEpisodeIndexRef.current}`,
          preferredHeight: preferredHeightRef.current,
          // 與播放器的「去廣告」保持一致，否則預取時間軸會多出一段廣告時長
          dropAds: blockAdEnabledRef.current,
          ...(horizonSeconds === undefined ? {} : { horizonSeconds }),
          onProgress: (stats) => {
            const probe = getSegmentProbe();
            const probed = probe.hits + probe.misses;
            updateCacheTooltip(
              buildCacheTooltip(stats, probed > 0 ? probe.hitRate : null)
            );

            // 首次進入快取佇列時提示一次「已開啟」；手動開啟時已在開關處提示。
            // 播放器未就緒（首幀 ensure 可能早於例項賦值）時不消耗這次機會。
            if (
              !cacheEnabledNoticeShownRef.current &&
              (stats.state === 'parsing' || stats.state === 'running')
            ) {
              const art = artPlayerRef.current;
              if (art?.template?.$player) {
                cacheEnabledNoticeShownRef.current = true;
                pushPlayerNotice(art, '已開啟影片快取', {
                  key: 'cache-state',
                });
              }
            }

            // 快取停止（error / disabled）的原因同步到右上角提示；
            // 同一原因只提示一次，避免 ensure 高頻呼叫時刷屏。
            let stopMessage: string | null = null;
            if (stats.state === 'error') {
              stopMessage = `影片快取已終止：${stats.message || '未知原因'}`;
            } else if (
              stats.state === 'disabled' &&
              stats.message !== '已關閉影片快取'
            ) {
              // 功能處於關閉狀態是預設情況，不提示；弱網 / 省流量跳過才提示
              stopMessage = stats.message || null;
            }

            if (stopMessage) {
              const noticeKey = `${stats.state}:${stats.message}`;
              if (cacheNoticeRef.current !== noticeKey) {
                cacheNoticeRef.current = noticeKey;
                pushPlayerNotice(artPlayerRef.current, stopMessage, {
                  key: 'cache-state',
                });
              }
            } else {
              // 新一輪任務開始後允許再次提示同樣的停止原因
              cacheNoticeRef.current = null;
            }

            // 當前集的前向視野已經鋪滿 → 順手把下一集的前幾分鐘也預熱掉，
            // 這樣使用者點"下一集"時首屏基本是命中快取而不是現拉網路。
            if (stats.state === 'done') warmupNextEpisode();
          },
        });
        syncCacheBandwidth(true);
      };

      /**
       * 預熱下一集（落地路線第 3 步）。
       *
       * 走獨立的預取器例項，因此**不會**打斷當前集的佇列。
       * 只在當前集佇列跑到 `done` 時觸發一次（由 `nextWarmupKeyRef` 去重），
       * 並且隨集數/畫質變化自動失效。
       *
       * 併發取使用者檔位的一半（`getWarmupConcurrency`）：預熱是二等消費者，
       * 播放器 seek / 換檔仍要搶頻寬；共享下載額度保證兩輪之和仍受檔位封頂。
       */
      const warmupNextEpisode = () => {
        if (cacheClearPromiseRef.current) return;
        const settings = loadCacheSettings();
        if (!settings.enabled) return;

        const data = detailRef.current;
        const episodes = data?.episodes;
        if (!episodes || episodes.length === 0) return;

        const nextIndex = currentEpisodeIndexRef.current + 1;
        if (nextIndex >= episodes.length) return;

        const nextUrl = episodes[nextIndex];
        if (!nextUrl) return;

        const preferred = preferredHeightRef.current;
        // 畫質檔位也是預熱鍵的一部分：換了檔位，預熱過的分片 URL 就不同了
        const skip = skipConfigRef.current;
        const skipIntroSeconds = skip.enable ? Math.max(0, skip.intro_time) : 0;
        const skipOutroSeconds = skip.enable
          ? Math.max(0, -skip.outro_time)
          : 0;
        const key = `${currentSourceRef.current}:${
          currentIdRef.current
        }:${nextIndex}:${
          preferred ?? 'auto'
        }:${skipIntroSeconds}:${skipOutroSeconds}:${
          blockAdEnabledRef.current ? 'noads' : 'ads'
        }`;
        if (nextWarmupKeyRef.current === key) return;
        nextWarmupKeyRef.current = key;

        getNextEpisodePrefetcher().ensure({
          m3u8Url: nextUrl,
          currentTime: 0,
          skipIntroSeconds,
          skipOutroSeconds,
          title: videoTitleRef.current || '未知影片',
          source:
            detailRef.current?.source_name ||
            currentSourceRef.current ||
            '未知來源',
          episodeKey: `${currentSourceRef.current}:${currentIdRef.current}:${nextIndex}`,
          preferredHeight: preferred,
          dropAds: blockAdEnabledRef.current,
          horizonSeconds: NEXT_EPISODE_HORIZON_SECONDS,
          useProxy: settings.useProxy,
          concurrency: getWarmupConcurrency(settings.concurrency),
        });
        syncCacheBandwidth(true);
      };

      /**
       * 供播放器事件監聽器使用的入口。
       *
       * 監聽器閉包裡的 `videoUrl` 是建立播放器那一刻的快照，切集後已過期，
       * 因此以 ref 裡的實時地址為準。
       */
      const ensurePrefetchCurrent = (
        currentTime: number,
        horizonSeconds?: number
      ) => {
        const live = currentVideoUrlRef.current;
        if (!live) return;
        ensurePrefetch(live, currentTime, horizonSeconds);
      };

      const cacheModeLabels = {
        low: '低檔',
        medium: '中檔',
        high: '高檔',
      };
      const restartCacheQueue = () => {
        prefetcherRef.current.stop();
        getNextEpisodePrefetcher().stop();
        nextWarmupKeyRef.current = null;
        if (loadCacheSettings().enabled) {
          ensurePrefetchCurrent(artPlayerRef.current?.currentTime || 0);
        }
      };
      restartPrefetchForSkipRef.current = () => {
        prefetcherRef.current.stop(true);
        getNextEpisodePrefetcher().stop();
        nextWarmupKeyRef.current = null;
        if (loadCacheSettings().enabled) {
          ensurePrefetchCurrent(artPlayerRef.current?.currentTime || 0);
        }
      };

      /** 重新整理「畫質」設定項的 tooltip（同樣走 DOM setter，不打斷面板層級） */
      const updateQualityTooltip = (text: string) => {
        const art = artPlayerRef.current;
        if (!art) return;
        setSettingTooltip(art, QUALITY_SETTING_NAME, text);
      };

      /**
       * 把 hls.js 的位元速率檔位同步到「畫質」設定項（P1-6）。
       *
       * 必須等 MANIFEST_PARSED：在那之前 `hls.levels` 是空的。
       * 同時把本地記住的檔位重新應用，使換集/換源後使用者的選擇得以延續。
       *
       * 這裡是少數**必須**呼叫 `setting.update()` 的地方（要替換 selector 陣列），
       * 所以用 `updateSettingPreservingPanel` 把面板層級恢復回來，避免順手
       * 把正在看子面板的使用者彈回根面板。
       */
      const syncQualitySetting = (hls: any) => {
        const levels = Array.isArray(hls.levels) ? hls.levels : [];
        const preferred = preferredHeightRef.current;
        const art = artPlayerRef.current;

        // 單檔位源：沒有"可切換的畫質"，也沒有"可降的檔"。
        // 此時仍擺出「自動 / 最高畫質 / 唯一檔位」三項純屬誤導，所以把設定項
        // 退化成只讀一行（✓ + 當前清晰度）——不替換成空 selector，否則
        // ArtPlayer 會渲染出一個 0 項的子面板。
        if (levels.length <= 1) {
          if (art) {
            updateSettingPreservingPanel(art, {
              name: QUALITY_SETTING_NAME,
              tooltip:
                levels.length === 1 ? describeLevel(levels[0]) : '未提供',
              selector: undefined,
            });
          }
          // 唯一一檔由 ABR 直接鎖死，不需要寫 currentLevel（那會關掉 autoLevel）
          return;
        }

        const matchedIndex =
          preferred === null ? AUTO_LEVEL : pickLevelIndex(levels, preferred);

        if (art) {
          updateSettingPreservingPanel(art, {
            name: QUALITY_SETTING_NAME,
            tooltip: describeQualityPreference(levels, preferred),
            selector: buildQualityOptions(levels, preferred),
          });
        }

        // 記住的檔位在本次播放列表裡存在時直接套用，否則交給 ABR 自動選擇
        if (matchedIndex >= 0) {
          try {
            hls.currentLevel = matchedIndex;
          } catch (_) {
            // 忽略：極端情況下 levels 正在重建
          }
        }
      };

      artPlayerRef.current = new Artplayer({
        container: artRef.current,
        url: videoUrl,
        poster: videoCover,
        volume: 0.7,
        isLive: false,
        muted: false,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: false,
        screenshot: true,
        setting: true,
        loop: false,
        flip: false,
        playbackRate: true,
        aspectRatio: false,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: false,
        miniProgressBar: true,
        mutex: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        theme: '#22c55e',
        lang: 'zh-tw',
        i18n: {
          'zh-tw': {
            ...artplayerTraditionalChinese,
            'Show Setting': '顯示設定',
            'Hide Setting': '隱藏設定',
            'Default': '預設',
            'Fullscreen': '全螢幕',
            'Exit Fullscreen': '離開全螢幕',
            'Web Fullscreen': '網頁全螢幕',
            'Exit Web Fullscreen': '離開網頁全螢幕',
            'Fullscreen Not Supported': '不支援全螢幕',
            'PIP Mode': '開啟子母畫面',
            'Exit PIP Mode': '離開子母畫面',
            'PIP Not Supported': '不支援子母畫面',
          },
        },
        // 關閉 Artplayer 內建快捷鍵：空格/方向鍵/F 已由全域性 handleKeyboardShortcuts 接管。
        // 若同時開啟，播放器獲得焦點後兩個監聽器都會執行，空格會被 toggle 兩次
        // （播放→暫停→播放），表現為「空格無法控制播放」。
        hotkey: false,
        // 長按倍速由 mobile-gestures 統一接管，避免與內建 fastForward 疊加
        fastForward: false,
        autoOrientation: true,
        lock: true,
        moreVideoAttr: {
          crossOrigin: 'anonymous',
        },
        plugins: [danmukuPluginRef.current(danmakuConfigRef.current)],
        // HLS 支援設定
        customType: {
          m3u8: function (video: HTMLVideoElement, url: string) {
            if (!Hls) {
              console.error('HLS.js 未載入');
              return;
            }

            if (video.hls) {
              video.hls.destroy();
            }
            /**
             * 記憶體緩衝預算按「當前檔位位元速率」動態計算（見 planHlsBuffer）。
             *
             * 舊實現固定 maxBufferSize = 90MB，同時要求 maxBufferLength = 120s。
             * hls.js 實際取 min(120s, 90MB / 位元速率)：8Mbps 時只有約 90s，
             * 120s 永遠達不成，兩套閾值互相打架；配額一緊就拋 bufferFullError，
             * 進而走 flush 整段緩衝的分支（畫面回退 + 音畫錯位）。
             *
             * 現在由位元速率反推位元組預算：裝得下就放大到剛好覆蓋目標時長（上限為
             * 裝置 MSE 預算），裝不下就把時長目標回壓到能兌現的值。播放列表
             * 解析完成和每次換檔後會重新計算。
             */
            const cacheEnabled = loadCacheSettings().enabled;
            const bufferPlan = planCurrentHlsBuffer({ cacheEnabled });
            const hls = new Hls({
              debug: false, // 關閉日誌
              // 分片處理移到 Worker；自定義 loader 仍在主執行緒讀取快取。
              enableWorker: true,

              // VOD 場景關閉低延遲模式：LL-HLS 會主動壓縮前向緩衝，與"多快取"目標相悖
              lowLatencyMode: false,

              /* 緩衝/記憶體相關 */
              // 真正的"快取後面的"由 VideoPrefetcher 寫入 Cache Storage 承擔，
              // 這裡只需一個適度的記憶體緩衝，避免移動端記憶體壓力。
              maxBufferLength: bufferPlan.maxBufferLength, // 前向緩衝目標（按位元速率兌現）
              maxMaxBufferLength: bufferPlan.maxMaxBufferLength,
              backBufferLength: bufferPlan.backBufferLength, // 已播放內容的保留時長
              maxBufferSize: bufferPlan.maxBufferSize, // 位元組預算，與目標時長自洽

              /* 自定義 loader：去廣告 + 快取優先 */
              loader: CustomHlsJsLoader,
            });

            hls.loadSource(url);
            hls.attachMedia(video);
            video.hls = hls;

            ensureVideoSource(video, url);

            // 啟動前向預快取。注意：這裡只讀取一次當前時間用於計算視窗起點，
            // 之後的預取迴圈不會再讀取任何播放狀態，因此暫停後仍會繼續快取。
            ensurePrefetch(url, video.currentTime || 0);

            // ---- P1-5：帶指數退避 + 重試上限 + 自動換源的錯誤恢復 ----
            // 每個 HLS 例項配一個狀態機；換源/重建時舊例項在 cleanupPlayer 裡銷燬。
            const recovery = new PlaybackRecovery();
            recoveryRef.current?.dispose();
            recoveryRef.current = recovery;

            // 新例項 = 新的 ABR 環境：清掉上一集的卡頓記錄與降檔上限，
            // 否則換源後 ABR 會被上一個源的網路狀況壓著
            stallTimesRef.current = [];
            downshiftNoticeRef.current = null;
            // seek / 換檔的時間戳同樣要清除：新例項掛載時的那次 buffering
            // 屬於初始化，不該被當成網路卡頓
            lastSeekAtRef.current = 0;
            lastLevelSwitchAtRef.current = Date.now();

            // 播放列表解析成功：建立畫質檔位，並確認鏈路可用
            hls.on(Hls.Events.MANIFEST_PARSED, function () {
              recovery.markHealthy();
              syncQualitySetting(hls);
              // 拿到 levels 的 BANDWIDTH 後才能按真實位元速率換算位元組預算
              syncHlsBufferBudget(hls);
            });

            hls.on(
              Hls.Events.LEVEL_SWITCHED,
              function (_event: any, data: any) {
                // 換檔會 flush 緩衝重新下載，這段時間的停頓不算網路卡頓
                lastLevelSwitchAtRef.current = Date.now();
                const level = hls.levels?.[data?.level];
                // 單檔位源沒有"自動/手動"之別，直接顯示該檔清晰度即可
                const singleLevel =
                  Array.isArray(hls.levels) && hls.levels.length <= 1;
                updateQualityTooltip(
                  hls.autoLevelEnabled && !singleLevel
                    ? `自動${level ? ` · ${describeLevel(level)}` : ''}`
                    : describeLevel(level)
                );
                // 換檔後位元速率變了：位元組預算與時長目標要重新對齊
                syncHlsBufferBudget(hls);

                // 暫停狀態下切換檔位時，瀏覽器不會自動重繪新解碼的幀，
                // 畫面會停在舊檔位，使用者容易誤判成"切了沒反應"。
                // 用一次 10ms 的微 seek 強制重新整理——偏移落在同一分片內，
                // 不會觸發重新載入。
                const media = artPlayerRef.current?.video;
                if (media?.paused && media.currentTime > 0.05) {
                  try {
                    media.currentTime = media.currentTime - 0.01;
                  } catch {
                    // 忽略：極端情況下媒體尚未就緒
                  }
                }
              }
            );

            // 分片載入成功（含命中本專案的片段快取）即視為鏈路仍在推進
            hls.on(Hls.Events.FRAG_LOADED, function () {
              recovery.markHealthy();
            });

            hls.on(Hls.Events.ERROR, function (event: any, data: any) {
              if (!data?.fatal) {
                /**
                 * MSE 寫入配額已滿（SourceBuffer append 拋 QuotaExceededError）。
                 *
                 * hls.js 自帶的自救（`reduceMaxBufferLength`）只收縮「時長」上限，
                 * 不會收縮「位元組」上限。命中快取時分片是"秒到"的，幾秒內就能把
                 * 90MB 前向緩衝寫滿；反覆觸發後，只要當前位置恰好不在已緩衝區間，
                 * hls.js 會 flush 整個 main buffer 來恢復——使用者看到的就是畫面
                 * 回退、音畫錯位。這裡直接按比例收緊位元組與時長上限，從源頭避免
                 * 再次寫爆（快取可以秒讀，犧牲一點記憶體緩衝幾乎不影響體驗）。
                 */
                if (data?.details === 'bufferFullError') {
                  // 記錄降級，避免後續換檔時 syncHlsBufferBudget 把上限又放寬
                  hls.__moontvQuotaDegraded = true;
                  const config = hls.config;
                  // 連續觸發說明上一次仍不夠：按比例繼續收縮，直到 32MB / 30s
                  config.maxBufferSize = Math.max(
                    32 * 1024 * 1024,
                    Math.floor(
                      (Number(config.maxBufferSize) || 64 * 1024 * 1024) * 0.75
                    )
                  );
                  config.maxBufferLength = Math.max(
                    30,
                    Math.floor((Number(config.maxBufferLength) || 60) * 0.75)
                  );
                  config.maxMaxBufferLength = Math.max(
                    config.maxBufferLength * 2,
                    Math.min(
                      Number(config.maxMaxBufferLength) || 300,
                      config.maxBufferLength * 2
                    )
                  );
                  // 回看緩衝同樣佔用 MSE 配額，先收緊讓下一次 trim 立刻釋放空間
                  if (Number(config.backBufferLength) > 20) {
                    config.backBufferLength = 20;
                  }
                  console.info(
                    `MSE 緩衝已滿，前向緩衝收緊為 ${Math.round(
                      config.maxBufferSize / 1024 / 1024
                    )}MB / ${config.maxBufferLength}s，回看 ${
                      config.backBufferLength
                    }s`
                  );
                }
                // 非致命錯誤 hls.js 會自行重試，這裡只留痕便於排障
                console.warn(
                  'HLS 非致命錯誤:',
                  describeHlsError(data?.type, data?.details),
                  data?.details
                );
                return;
              }

              const decision = recovery.onFatal(data.type, data.details);
              switch (decision.action) {
                case 'retry': {
                  // 指數退避，避免源站掛掉時形成重試風暴
                  console.log(
                    `HLS 網路錯誤（${decision.reason}），${decision.delayMs}ms 後第 ${decision.attempt} 次重試`
                  );
                  recovery.schedule(decision.delayMs, () => hls.startLoad());
                  break;
                }
                case 'recover-media': {
                  console.log(
                    `HLS 媒體錯誤（${decision.reason}），第 ${decision.attempt} 次恢復`
                  );
                  if (decision.swapAudio) {
                    hls.swapAudioCodec();
                  }
                  hls.recoverMediaError();
                  break;
                }
                case 'switch-source': {
                  console.error('HLS 錯誤無法恢復，準備換源:', decision.reason);
                  recovery.dispose();
                  hls.destroy();
                  autoSwitchSource(decision.reason);
                  break;
                }
                default:
                  break;
              }
            });
          },
        },
        icons: {
          loading:
            '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MCIgaGVpZ2h0PSI1MCIgdmlld0JveD0iMCAwIDUwIDUwIj48cGF0aCBkPSJNMjUuMjUxIDYuNDYxYy0xMC4zMTggMC0xOC42ODMgOC4zNjUtMTguNjgzIDE4LjY4M2g0LjA2OGMwLTguMDcgNi41NDUtMTQuNjE1IDE0LjYxNS0xNC42MTVWNi40NjF6IiBmaWxsPSIjMDA5Njg4Ij48YW5pbWF0ZVRyYW5zZm9ybSBhdHRyaWJ1dGVOYW1lPSJ0cmFuc2Zvcm0iIGF0dHJpYnV0ZVR5cGU9IlhNTCIgZHVyPSIxcyIgZnJvbT0iMCAyNSAyNSIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiIHRvPSIzNjAgMjUgMjUiIHR5cGU9InJvdGF0ZSIvPjwvcGF0aD48L3N2Zz4=">',
        },
        settings: [
          {
            html: '去廣告',
            icon: '<text x="50%" y="50%" font-size="20" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="#ffffff">AD</text>',
            tooltip: blockAdEnabled ? '已開啟 · 自動剔除廣告分片' : '已關閉',
            onClick() {
              const newVal = !blockAdEnabled;
              try {
                localStorage.setItem('enable_blockad_v2', String(newVal));
                if (artPlayerRef.current) {
                  resumeTimeRef.current = artPlayerRef.current.currentTime;
                  if (
                    artPlayerRef.current.video &&
                    artPlayerRef.current.video.hls
                  ) {
                    artPlayerRef.current.video.hls.destroy();
                  }
                  artPlayerRef.current.destroy();
                  artPlayerRef.current = null;
                }
                setBlockAdEnabled(newVal);
                setIsDanmakuPluginReady(false);
                setIsBlockAdChanged(true);
              } catch (_) {
                // ignore
              }
              return newVal ? '已開啟 · 自動剔除廣告分片' : '已關閉';
            },
          },
          {
            name: '跳過片頭片尾',
            html: '跳過片頭片尾',
            switch: skipConfigRef.current.enable,
            onSwitch: function (item: any) {
              const newConfig = {
                ...skipConfigRef.current,
                enable: !item.switch,
              };
              handleSkipConfigChange(newConfig);
              return !item.switch;
            },
          },
          {
            html: '刪除跳過設定',
            onClick: function () {
              handleSkipConfigChange({
                enable: false,
                intro_time: 0,
                outro_time: 0,
              });
              return '';
            },
          },
          {
            name: '設定片頭',
            html: '設定片頭',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
            tooltip:
              skipConfigRef.current.intro_time === 0
                ? '設定片頭時間'
                : `${formatTime(skipConfigRef.current.intro_time)}`,
            onClick: function () {
              const currentTime = artPlayerRef.current?.currentTime || 0;
              if (currentTime > 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  intro_time: currentTime,
                };
                handleSkipConfigChange(newConfig);
                return `${formatTime(currentTime)}`;
              }
            },
          },
          {
            name: '設定片尾',
            html: '設定片尾',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
            tooltip:
              skipConfigRef.current.outro_time >= 0
                ? '設定片尾時間'
                : `-${formatTime(-skipConfigRef.current.outro_time)}`,
            onClick: function () {
              const outroTime =
                -(
                  artPlayerRef.current?.duration -
                  artPlayerRef.current?.currentTime
                ) || 0;
              if (outroTime < 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  outro_time: outroTime,
                };
                handleSkipConfigChange(newConfig);
                return `-${formatTime(-outroTime)}`;
              }
            },
          },
          {
            name: '彈幕源',
            html: '彈幕源',
            tooltip: currentTooltip || '未選擇',
            onClick: function () {
              setShowDanmakuSelector(true);
            },
          },
          {
            name: '彈幕密度',
            html: '彈幕密度',
            tooltip: DANMAKU_DENSITY_LABELS[getDanmakuDensity()],
            selector: (['sparse', 'normal', 'dense'] as const).map(
              (density) => ({
                html: DANMAKU_DENSITY_LABELS[density],
                value: density,
                default: density === getDanmakuDensity(),
              })
            ),
            onSelect: function (item: any) {
              // 密度門控在彈幕上屏前讀取當前擋位，切換後立即生效，
              // 無需重新載入彈幕源
              const density = setDanmakuDensity(item.value);
              saveDanmakuSettings({ density });
              return DANMAKU_DENSITY_LABELS[density];
            },
          },
          {
            // 畫質切換（P1-6）。檔位列表在 MANIFEST_PARSED 後由
            // syncQualitySetting() 動態寫入。
            // 這裡**不預設 selector**：否則播放列表解析完成前會短暫出現一個
            // 只有「自動」一項的子面板，而單檔位源根本不支援切換畫質。
            // （item 的 kind 由 ArtPlayer 按 selector/switch/onClick 推斷，
            // 先只有 onSelect 就渲染成不可展開的普通行，等價於"只讀"。）
            name: QUALITY_SETTING_NAME,
            html: QUALITY_SETTING_NAME,
            tooltip: '自動',
            onSelect: function (item: any) {
              const value = Number(item.value);
              const hls = artPlayerRef.current?.video?.hls;
              const levels: any[] = Array.isArray(hls?.levels)
                ? hls.levels
                : [];

              const isAuto = value === AUTO_LEVEL || Number.isNaN(value);
              const isMax = value === MAX_LEVEL;

              let nextLevel = AUTO_LEVEL;
              let preferred: number | null = null;

              if (isMax) {
                // 「最高畫質」落到本影片實際存在的最高檔。
                // 記憶用 MAX_QUALITY_HEIGHT(8K) 作哨兵：換到沒有 8K 的影集時，
                // pickLevelIndex 會落到該劇最高檔，語義自動成立。
                const highest = pickHighestLevelIndex(levels);
                if (highest >= 0) {
                  nextLevel = highest;
                  preferred = MAX_QUALITY_HEIGHT;
                }
              } else if (!isAuto && levels[value]) {
                nextLevel = value;
                // 記的是「有效高度」：源站 master 常缺 RESOLUTION，
                // 那時只能按位元速率推斷。用 `level.height` 會讓偏好退化成
                // "自動"，連帶把預取檔位與跨集記憶一起弄丟。
                preferred = resolveLevelHeight(levels[value]) || null;
              }

              try {
                if (hls) {
                  hls.currentLevel = nextLevel;
                  // 使用者手動選了檔位 = 明確表達意願，清掉自動降檔的上限，
                  // 否則 ABR 會被之前的卡頓記錄一直壓著達不到所選檔位
                  hls.autoLevelCapping = -1;
                }
              } catch {
                // 忽略：極端情況下 levels 正在重建
              }
              stallTimesRef.current = [];
              downshiftNoticeRef.current = null;

              // 記憶的是"畫面高度"而非檔位下標：換集/換源後檔位數量與順序都會變，
              // 記下標會指向錯誤的檔位。
              preferredHeightRef.current = preferred;
              savePreferredQualityHeight(preferred);
              updateQualityTooltip(
                preferred === null
                  ? '自動'
                  : describeQualityPreference(levels, preferred)
              );

              // 檔位變了，已快取的分片屬於舊檔位，按新檔位重排佇列
              ensurePrefetchCurrent(artPlayerRef.current?.currentTime || 0);
              return item.html;
            },
          },
          {
            name: '影片快取',
            html: '影片快取',
            switch: loadCacheSettings().enabled,
            tooltip: loadCacheSettings().enabled ? '未開始' : '已關閉',
            onSwitch: function (item: any) {
              const enabled = !item.switch;
              saveCacheSettings({ enabled });
              // 快取開關會改變記憶體緩衝目標（本地讀取 vs 網路抗抖動），立即生效
              syncHlsBufferBudget(undefined, enabled);
              if (enabled) {
                cacheNoticeRef.current = null;
                cacheEnabledNoticeShownRef.current = true;
                updateCacheTooltip('未開始');
                pushPlayerNotice(artPlayerRef.current, '已開啟影片快取', {
                  key: 'cache-state',
                });
                ensurePrefetchCurrent(artPlayerRef.current?.currentTime || 0);
              } else {
                try {
                  prefetcherRef.current.stop();
                  getNextEpisodePrefetcher().stop();
                  nextWarmupKeyRef.current = null;
                  updateCacheTooltip('已關閉');
                  // 與預取器 disabled 的文案一致，重複下發時只續期
                  cacheNoticeRef.current = 'disabled:已關閉影片快取';
                  pushPlayerNotice(artPlayerRef.current, '已關閉影片快取', {
                    key: 'cache-state',
                  });
                } catch (error) {
                  // 終止失敗：回滾開關（快取仍在跑），並把原因顯示在右上角
                  saveCacheSettings({ enabled: true });
                  updateCacheTooltip('終止失敗', true);
                  const reason =
                    error instanceof Error ? error.message : '未知錯誤';
                  pushPlayerNotice(
                    artPlayerRef.current,
                    `終止影片快取失敗：${reason}`,
                    { key: 'cache-state', durationMs: 8000 }
                  );
                  return true;
                }
              }
              return enabled;
            },
          },
          {
            name: '快取模式',
            html: '快取模式',
            tooltip: `${
              cacheModeLabels[loadCacheSettings().concurrencyMode]
            } · ${loadCacheSettings().concurrency} 個`,
            selector: (['low', 'medium', 'high'] as const).map((mode) => ({
              html: `${cacheModeLabels[mode]}（${CACHE_CONCURRENCY_PRESETS[mode]} 個）`,
              value: mode,
              default: mode === loadCacheSettings().concurrencyMode,
            })),
            onSelect: function (item: any) {
              const settings = saveCacheSettings({
                concurrencyMode: item.value,
              });
              restartCacheQueue();
              return `${cacheModeLabels[settings.concurrencyMode]} · ${
                settings.concurrency
              } 個`;
            },
          },
          {
            html: '快取管理',
            onClick: function () {
              setShowCacheManager(true);
              return '';
            },
          },
          {
            name: '操作說明',
            html: '操作說明',
            tooltip: '點擊檢視',
            selector: buildReadonlySettingRows([
              '左右滑動畫面：快進 / 快退',
              '雙擊左側 / 右側：快退 / 快進 10 秒',
              '左半屏上下滑：亮度（全螢幕）',
              '右半屏上下滑：音量（全螢幕）',
              '長按畫面：2x 倍速，鬆手恢復',
              '空格：播放 / 暫停',
              '← / →：快退 / 快進 5 秒',
              '↑ / ↓：音量 + / -',
              'Esc：退出網頁全螢幕',
            ]),
          },
        ],
        // 控制欄設定
        controls: [
          {
            position: 'left',
            index: 13,
            html: '<i class="art-icon flex"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" fill="currentColor"/></svg></i>',
            tooltip: '播放下一集',
            click: function () {
              handleNextEpisode();
            },
          },
        ],
      });

      // 移動端手勢回饋（雙擊快退/快進、全螢幕豎滑音量/亮度）與拖動共用一套狀態機
      const gestures = bindMobileGestures(artPlayerRef.current);
      bindDeferredProgressSeek(artPlayerRef.current, {
        vertical: gestures.vertical,
        longPress: gestures.longPress,
      });

      const playerEl =
        (artPlayerRef.current.template?.$player as HTMLElement | undefined) ||
        (artRef.current?.querySelector(
          '.art-video-player'
        ) as HTMLElement | null);
      if (playerEl) {
        setPlayerHost(playerEl);
      }

      // 監聽播放器事件
      artPlayerRef.current.on('ready', () => {
        setError(null);

        // 首次進入播放頁時只提示一次幫助入口
        try {
          if (window.localStorage.getItem(HELP_TIP_SEEN_KEY) !== '1') {
            pushPlayerNotice(
              artPlayerRef.current,
              '偷偷告訴你：設定裡藏著一些小驚喜，翻一翻能解鎖更多隱藏操作～',
              { key: 'help-entry-tip', durationMs: 6000 }
            );
            window.localStorage.setItem(HELP_TIP_SEEN_KEY, '1');
          }
        } catch {
          // 隱私模式下 localStorage 不可用時忽略
        }

        // 捕獲彈幕外掛例項
        if (artPlayerRef.current?.plugins?.artplayerPluginDanmuku) {
          danmukuPluginInstanceRef.current =
            artPlayerRef.current.plugins.artplayerPluginDanmuku;
          console.log('彈幕外掛例項已捕獲', danmukuPluginInstanceRef.current);
          setIsDanmakuPluginReady(true);
          if (danmukuPluginInstanceRef.current) {
            try {
              danmukuPluginInstanceRef.current.config(danmakuConfigRef.current);
            } catch (_) {
              // ignore
            }
          }
        }

        // 播放器就緒後，如果正在播放則請求 Wake Lock
        if (artPlayerRef.current && !artPlayerRef.current.paused) {
          requestWakeLock();
        }
        try {
          if (lastFullscreenWebRef.current) {
            artPlayerRef.current.fullscreenWeb = true;
          }
          if (lastFullscreenRef.current) {
            setTimeout(() => {
              artPlayerRef.current.fullscreen = true;
            }, 0);
          }
        } catch (_) {
          // ignore
        }
      });

      // 監聽彈幕設定變化：同步到 ref（供重建播放器時恢復）並持久化到本地，
      // 使使用者調整的彈幕設定（不透明度、字號、速度、顯示區域等）重新整理後依然生效。
      artPlayerRef.current.on(
        'artplayerPluginDanmuku:config',
        (option: any) => {
          if (!option || typeof option !== 'object') return;

          // 更新恢復用設定，剔除執行時欄位，避免重建播放器時引用已銷燬的節點
          const next = { ...option };
          delete next.mount;
          next.danmuku = '';
          danmakuConfigRef.current = next;

          const picked = pickDanmakuSettings(option);
          // 切集時會臨時隱藏彈幕，此時不持久化可見性，避免把臨時狀態寫入本地
          if (pendingDanmakuVisibleRestoreRef.current !== null) {
            delete picked.visible;
          }
          saveDanmakuSettings(picked);
        }
      );

      // 監聽播放狀態變化，控制 Wake Lock
      artPlayerRef.current.on('play', () => {
        requestWakeLock();
        syncCacheBandwidth(true);
      });

      artPlayerRef.current.on('pause', () => {
        releaseWakeLock();
        saveCurrentPlayProgress();

        // 暫停是預快取的"黃金視窗"：播放不再搶頻寬，快取應當全速繼續。
        // 1) 解除 stall 讓路。否則若使用者正好在卡頓時按暫停，video:playing
        //    永遠不會再觸發，預取會被永久掛起——恰好違背"暫停也繼續快取"。
        // 2) 明確要求"不設時間上限"：把整集剩餘分片全部排進佇列，暫停越久
        //    快取鋪得越遠；位元組上限與 LRU 淘汰才是這條路的兜底。
        //    走 ensurePrefetchCurrent 而不是閉包裡的 videoUrl——播放器跨集複用，
        //    閉包裡的地址可能是上一集的。
        setCacheBandwidthThrottled(false);
        ensurePrefetchCurrent(
          artPlayerRef.current.currentTime || 0,
          UNLIMITED_HORIZON_SECONDS
        );
      });

      // ---------------------------------------------------------------------
      // 前向預快取：視窗維護
      // ---------------------------------------------------------------------
      // 跳轉開始即中止舊請求，保留統計和已寫入快取；落點確定後重新排隊。
      artPlayerRef.current.on('video:seeking', () => {
        // 記錄 seek 時間：緊接著的 waiting 是"跳過去還在下載"，不是網路波動
        lastSeekAtRef.current = Date.now();
        prefetcherRef.current.stop(true);
        setCacheBandwidthThrottled(true);
      });
      artPlayerRef.current.on('video:seeked', () => {
        lastSeekAtRef.current = Date.now();
        prefetcherRef.current.stop(true);
        ensurePrefetchCurrent(artPlayerRef.current.currentTime || 0);
      });

      // 播放卡頓時讓出頻寬，恢復後繼續預取。
      // 注意：這是"臨時讓路"，不是"影片暫停就停快取"。
      artPlayerRef.current.on('video:waiting', () => {
        const media = artPlayerRef.current?.video;
        setCacheBandwidthThrottled(!media?.paused);

        // —— 弱網自動降檔 ——
        // 只有"邊播邊等"才算卡頓：seek、ABR 換檔、換源都會讓 hls.js 重新
        // 緩衝並立刻拋一次 waiting，它們說明不了頻寬。把這類等待算成卡頓，
        // 每拖一次進度條就會壓一次 ABR 上限；而每次換檔又會 flush 前向緩衝，
        // 正在等資料的 seek 因此被打回舊位置——這就是"越拖越回退"的死迴圈。
        const now = Date.now();
        if (
          !media ||
          media.seeking ||
          media.readyState === 0 ||
          now - lastSeekAtRef.current < STALL_GRACE_AFTER_SEEK_MS ||
          now - lastLevelSwitchAtRef.current < STALL_GRACE_AFTER_LEVEL_SWITCH_MS
        ) {
          return;
        }
        // 5 秒內的重複事件只記一次；2 分鐘內累計 4 次視為網路跟不上當前檔位，
        // 把 ABR 上限壓一檔。
        const stalls = stallTimesRef.current;
        if (stalls.length === 0 || now - stalls[stalls.length - 1] >= 5_000) {
          stalls.push(now);
        }
        while (stalls.length > 0 && now - stalls[0] > 120_000) {
          stalls.shift();
        }

        const hls = artPlayerRef.current?.video?.hls;
        if (!hls) return;
        if (stalls.length < 4) return;

        // 決策下沉到 decideDownshift()：手動鎖檔不插手，
        // **單檔位源直接判定"無可降檔"**（壓 ABR 上限只會把唯一一檔釘死，
        // 還會白觸發一次換檔 flush），只有真正多檔位時才壓上限。
        const decision = decideDownshift({
          levels: Array.isArray(hls.levels) ? hls.levels : [],
          autoLevelEnabled: hls.autoLevelEnabled === true,
          currentLevel:
            typeof hls.loadLevel === 'number' && hls.loadLevel >= 0
              ? hls.loadLevel
              : typeof hls.currentLevel === 'number' && hls.currentLevel >= 0
              ? hls.currentLevel
              : 0,
          autoLevelCapping: hls.autoLevelCapping,
        });

        if (decision.action === 'none') return;

        if (decision.action === 'advise-source') {
          // 已經無可降，只能提示換源；同一個原因只彈一次
          if (downshiftNoticeRef.current !== decision.reason) {
            downshiftNoticeRef.current = decision.reason;
            pushPlayerNotice(
              artPlayerRef.current,
              decision.reason === 'single-level'
                ? '當前片源只有一檔畫質，卡頓建議更換播放源'
                : '已降至最低畫質仍卡頓，建議在右側換一個播放源',
              { key: 'downshift' }
            );
          }
          return;
        }

        hls.autoLevelCapping = decision.nextCap;
        if (downshiftNoticeRef.current !== `cap-${decision.nextCap}`) {
          downshiftNoticeRef.current = `cap-${decision.nextCap}`;
          pushPlayerNotice(
            artPlayerRef.current,
            '檢測到網路較慢，已自動降低畫質以減少卡頓',
            { key: 'downshift' }
          );
        }
      });
      artPlayerRef.current.on('video:playing', () => {
        syncCacheBandwidth(true);
      });
      artPlayerRef.current.on('video:progress', () => syncCacheBandwidth());

      // 如果播放器初始化時已經在播放狀態，則請求 Wake Lock
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        requestWakeLock();
      }

      artPlayerRef.current.on('video:volumechange', () => {
        lastVolumeRef.current = artPlayerRef.current.volume;
      });
      artPlayerRef.current.on('video:ratechange', () => {
        lastPlaybackRateRef.current = artPlayerRef.current.playbackRate;
      });

      // 監聽影片可播放事件，這時恢復播放進度更可靠
      artPlayerRef.current.on('video:canplay', () => {
        // 若存在需要恢復的播放進度，則跳轉
        if (resumeTimeRef.current && resumeTimeRef.current > 0) {
          try {
            const duration = artPlayerRef.current.duration || 0;
            let target = resumeTimeRef.current;
            if (duration && target >= duration - 2) {
              target = Math.max(0, duration - 5);
            }
            artPlayerRef.current.currentTime = target;
            console.log('成功恢復播放進度到:', resumeTimeRef.current);
          } catch (err) {
            console.warn('恢復播放進度失敗:', err);
          }
        }
        resumeTimeRef.current = null;

        setTimeout(() => {
          if (
            Math.abs(artPlayerRef.current.volume - lastVolumeRef.current) > 0.01
          ) {
            artPlayerRef.current.volume = lastVolumeRef.current;
          }
          if (
            Math.abs(
              artPlayerRef.current.playbackRate - lastPlaybackRateRef.current
            ) > 0.01 &&
            isWebkit
          ) {
            artPlayerRef.current.playbackRate = lastPlaybackRateRef.current;
          }
          artPlayerRef.current.notice.show = '';
        }, 0);

        // 隱藏換源載入狀態
        setIsVideoLoading(false);
      });

      // 監聽影片時間更新事件：播放進度自動儲存 + 跳過片頭片尾
      // （兩個邏輯合併到同一個監聽器，避免重複註冊 timeupdate）
      artPlayerRef.current.on('video:timeupdate', () => {
        const now = Date.now();
        syncCacheBandwidth();

        // —— 播放進度自動儲存 ——
        // 間隔優先讀取站點設定（RUNTIME_CONFIG.PLAYBACK_SAVE_INTERVAL，單位秒），
        // 未設定時回退到儲存型別預設值（Upstash 20s，其餘 5s）
        const configuredInterval =
          typeof window !== 'undefined'
            ? Number((window as any).RUNTIME_CONFIG?.PLAYBACK_SAVE_INTERVAL)
            : 0;
        const saveInterval =
          configuredInterval > 0
            ? configuredInterval * 1000
            : getDefaultPlaybackSaveInterval(
                process.env.NEXT_PUBLIC_STORAGE_TYPE
              ) * 1000;
        if (now - lastSaveTimeRef.current > saveInterval) {
          saveCurrentPlayProgress();
          lastSaveTimeRef.current = now;
        }

        // —— 前向預快取視窗續跑 ——
        // 播放自然推進（未觸發 seek）時，每 30 秒檢查一次視窗餘量並續跑
        if (now - lastPrefetchCheckRef.current > 30_000) {
          lastPrefetchCheckRef.current = now;
          ensurePrefetchCurrent(artPlayerRef.current.currentTime || 0);
        }

        // —— 跳過片頭片尾 ——
        if (!skipConfigRef.current.enable) return;

        const currentTime = artPlayerRef.current.currentTime || 0;
        const duration = artPlayerRef.current.duration || 0;

        // 限制跳過檢查頻率為1.5秒一次
        if (now - lastSkipCheckRef.current < 1500) return;
        lastSkipCheckRef.current = now;

        // 跳過片頭
        if (
          skipConfigRef.current.intro_time > 0 &&
          currentTime < skipConfigRef.current.intro_time
        ) {
          artPlayerRef.current.currentTime = skipConfigRef.current.intro_time;
          artPlayerRef.current.notice.show = `已跳過片頭 (${formatTime(
            skipConfigRef.current.intro_time
          )})`;
        }

        // 跳過片尾
        if (
          skipConfigRef.current.outro_time < 0 &&
          duration > 0 &&
          currentTime >
            artPlayerRef.current.duration + skipConfigRef.current.outro_time
        ) {
          if (
            currentEpisodeIndexRef.current <
            (detailRef.current?.episodes?.length || 1) - 1
          ) {
            handleNextEpisode();
          } else {
            artPlayerRef.current.pause();
          }
          artPlayerRef.current.notice.show = `已跳過片尾 (${formatTime(
            skipConfigRef.current.outro_time
          )})`;
        }
      });

      artPlayerRef.current.on('error', (err: any) => {
        console.error('播放器錯誤:', err);
        if (artPlayerRef.current.currentTime > 0) {
          return;
        }
      });

      // 監聽影片播放結束事件：釋放 Wake Lock 並自動播放下一集
      artPlayerRef.current.on('video:ended', () => {
        releaseWakeLock();
        const d = detailRef.current;
        const idx = currentEpisodeIndexRef.current;
        if (d && d.episodes && idx < d.episodes.length - 1) {
          setTimeout(() => {
            handleNextEpisode();
          }, 1000);
        }
      });

      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
    } catch (err) {
      console.error('建立播放器失敗:', err);
      setError('播放器初始化失敗');
    }
  }, [
    libsReady,
    videoUrl,
    loading,
    blockAdEnabled,
    currentEpisodeIndex,
    detail,
  ]);

  // -----------------------------------------------------------------------------
  // 進度條懸停預覽
  // -----------------------------------------------------------------------------

  // 抽幀器例項生命週期：切集 / 換源 / 去廣告開關變化時重建，
  // 其 loader 設定與主播放器完全一致，保證預覽分片同樣命中 Cache Storage / 同源代理。
  useEffect(() => {
    if (!libsReady || !videoUrl) return;
    const Hls = hlsLibRef.current;
    if (!Hls) return;

    const thumb = new PreviewThumbnailer();
    previewThumbnailerRef.current?.destroy();
    previewThumbnailerRef.current = thumb;
    thumb.load(
      videoUrl,
      Hls,
      createCustomHlsLoader(Hls, {
        blockAd: blockAdEnabledRef.current,
        useProxy: loadCacheSettings().useProxy,
        // 預覽抽幀不計入「快取命中率」診斷，避免汙染主播放器統計
        onProbe: () => undefined,
      })
    );
    setPreview(null);

    return () => {
      thumb.destroy();
      if (previewThumbnailerRef.current === thumb) {
        previewThumbnailerRef.current = null;
      }
    };
  }, [libsReady, videoUrl, blockAdEnabled]);

  // 滑鼠懸停及拖動處理器共享預覽；觸控抽幀序列執行，避免移動時反覆取消。
  // playerHost 變化代表播放器已重建（進度條 DOM 換新），需重新繫結。
  useEffect(() => {
    if (!playerHost) return;
    const progressEl =
      (artPlayerRef.current?.template?.$progress as HTMLElement | null) ||
      (playerHost.querySelector('.art-progress') as HTMLElement | null);
    if (!progressEl) return;

    let dragging = false;
    let touchTime: number | null = null;
    let capturingTouch = false;
    let capturedTouchTime: number | null = null;

    const scheduleTouchCapture = () => {
      if (
        touchTime === null ||
        capturingTouch ||
        previewTimerRef.current !== null ||
        touchTime === capturedTouchTime
      ) {
        return;
      }
      const id = previewRequestIdRef.current;
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        const thumb = previewThumbnailerRef.current;
        const time = touchTime;
        if (!thumb || time === null) return;
        capturingTouch = true;
        capturedTouchTime = time;
        thumb.capture(time).then((image) => {
          if (id !== previewRequestIdRef.current) return;
          capturingTouch = false;
          // 保留上一幀直到新幀就緒；移動中的時間標籤仍實時更新。
          if (image) {
            setPreview((p) => (p?.visible ? { ...p, image } : p));
          }
          scheduleTouchCapture();
        });
      }, 120);
    };

    const showPreview = (ratio: number, input: 'mouse' | 'touch') => {
      const duration = artPlayerRef.current?.duration || 0;
      if (!Number.isFinite(duration) || duration <= 0) return;
      const time = ratio * duration;
      setPreview((p) => ({
        visible: true,
        time,
        left:
          input === 'touch' || artLibRef.current?.utils?.isMobile
            ? 50
            : ratio * 100,
        image: p?.visible ? p.image : null,
      }));
      if (input === 'touch') {
        touchTime = time;
        scheduleTouchCapture();
        return;
      }
      // 先使已在進行中的抽幀失效，避免舊圖串到新位置
      const id = ++previewRequestIdRef.current;
      previewThumbnailerRef.current?.cancel();

      if (previewTimerRef.current != null)
        clearTimeout(previewTimerRef.current);
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        const thumb = previewThumbnailerRef.current;
        if (!thumb) return;
        thumb.capture(time).then((image) => {
          if (id !== previewRequestIdRef.current) return;
          setPreview((p) =>
            image && p && p.visible && Math.abs(p.time - time) < 0.5
              ? { ...p, image }
              : p
          );
        });
      }, 120);
    };

    const hidePreview = () => {
      dragging = false;
      touchTime = null;
      capturedTouchTime = null;
      capturingTouch = false;
      if (previewTimerRef.current != null) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      previewRequestIdRef.current++;
      previewThumbnailerRef.current?.cancel();
      setPreview((p) => (p ? { ...p, visible: false } : p));
    };

    const onDragMove = (event: Event) => {
      const { ratio, input } = (event as CustomEvent<ProgressPreviewMove>)
        .detail;
      if (!dragging && input === 'touch') hidePreview();
      dragging = true;
      showPreview(ratio, input);
    };
    const onPointerMove = (e: PointerEvent) => {
      // 觸控由拖動處理器驅動，不依賴瀏覽器是否產生 pointermove。
      if (e.pointerType === 'touch' || dragging) return;
      const rect = progressEl.getBoundingClientRect();
      const rotated = artPlayerRef.current?.isRotate;
      const size = rotated ? rect.height : rect.width;
      if (size <= 0) return;
      const offset = rotated ? e.clientY - rect.top : e.clientX - rect.left;
      showPreview(Math.min(1, Math.max(0, offset / size)), 'mouse');
    };
    const onPointerLeave = () => {
      if (!dragging) hidePreview();
    };

    progressEl.addEventListener(PROGRESS_PREVIEW_MOVE, onDragMove);
    progressEl.addEventListener(PROGRESS_PREVIEW_END, hidePreview);
    progressEl.addEventListener('pointermove', onPointerMove);
    progressEl.addEventListener('pointerleave', onPointerLeave);

    return () => {
      progressEl.removeEventListener(PROGRESS_PREVIEW_MOVE, onDragMove);
      progressEl.removeEventListener(PROGRESS_PREVIEW_END, hidePreview);
      progressEl.removeEventListener('pointermove', onPointerMove);
      progressEl.removeEventListener('pointerleave', onPointerLeave);
      hidePreview();
      setPreview(null);
    };
  }, [playerHost]);

  // 當元件解除安裝時清理定時器、Wake Lock 和播放器資源
  useEffect(() => {
    // 監聽頁面可見性變化
    const handleVisibilityChange = () => {
      if (
        !document.hidden &&
        artPlayerRef.current &&
        !artPlayerRef.current.paused
      ) {
        // 頁面變為可見且影片正在播放時，重新請求 Wake Lock
        requestWakeLock();
      } else if (document.hidden) {
        // 頁面隱藏時，釋放 Wake Lock（系統會自動釋放，但我們也主動釋放）
        releaseWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (danmakuVisibleRestoreTimerRef.current) {
        clearTimeout(danmakuVisibleRestoreTimerRef.current);
        danmakuVisibleRestoreTimerRef.current = null;
      }

      // 清理定時器
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }

      // 釋放 Wake Lock
      releaseWakeLock();

      // 移除可見性監聽
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      // 停止前向預快取（含下一集預熱佇列）
      restartPrefetchForSkipRef.current = null;
      prefetcherRef.current.stop();
      getNextEpisodePrefetcher().stop();

      // 銷燬播放器例項
      cleanupPlayer();
    };
  }, []);

  // -----------------------------------------------------------------------------
  // 彈幕選擇回撥（供渲染層繫結 DanmakuSelector）
  // -----------------------------------------------------------------------------

  const handleDanmakuSelect = (anime: AnimeOption, episodeNumber?: number) => {
    const sourceName = anime.animeTitle;
    setSelectedDanmakuSource(sourceName);
    selectedDanmakuSourceRef.current = sourceName;
    setShowDanmakuSelector(false);
    setSelectedDanmakuAnime(anime);
    setSelectedDanmakuEpisode(episodeNumber);
    setSelectedState(true);
    // 重複確認同一來源時依賴項不會變化，這裡顯式觸發一次載入流程
    setDanmakuSelectNonce((n) => n + 1);
  };

  const handleDanmakuClose = () => {
    setShowDanmakuSelector(false);
    // 更新 tooltip（走 DOM setter，不觸發面板重建）
    setSettingTooltip(
      artPlayerRef.current,
      DANMAKU_SETTING_NAME,
      currentTooltip || '未選擇'
    );
  };

  // -----------------------------------------------------------------------------
  // 返回給渲染層
  // -----------------------------------------------------------------------------

  return {
    // 載入 / 錯誤
    loading,
    loadingStage,
    loadingMessage,
    error,
    // 影片與後設資料
    detail,
    totalEpisodes,
    videoTitle,
    videoYear,
    videoDoubanId,
    currentSource,
    currentId,
    searchTitle,
    currentEpisodeIndex,
    videoUrl,
    skipConfig,
    // 播放器
    artRef,
    // ArtPlayer 例項：共同觀影室需要監聽播放/暫停/跳轉並靜默應用遠端指令
    artPlayerRef,
    playerHost,
    preview,
    isVideoLoading,
    videoLoadingStage,
    setLoading,
    setIsVideoLoading,
    setVideoLoadingStage,
    // 源 / 換源
    availableSources,
    sourceSearchLoading,
    sourceSearchError,
    precomputedVideoInfo,
    preferBestSource,
    handleSourceChange,
    handleEpisodeChange,
    // 彈幕
    showDanmakuSelector,
    isDanmakuLoading,
    handleDanmakuSelect,
    handleDanmakuClose,
    // 快取管理
    showCacheManager,
    setShowCacheManager,
    // 收藏 / 追蹤
    favorited,
    following,
    handleToggleFavorite,
    handleToggleFollowing,
  };
}
