'use client';

import { Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  type DirectoryHandleLike,
  ensureDirectoryPermission,
  pickDownloadDirectory,
  restoreDownloadDirectory,
} from '@/lib/download-directory';
import { M3U8Task, parseM3U8, StreamSaverMode } from '@/lib/m3u8-downloader';

/** 批次下載的單集選項（由播放頁傳入全部集數） */
export interface EpisodeOption {
  url: string;
  /** 完整檔名（劇名_第N集） */
  title: string;
  /** 集數顯示名（第N集） */
  label: string;
}

interface AddDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddTask: (config: {
    url: string;
    title: string;
    downloadType: 'TS' | 'MP4';
    concurrency: number;
    rangeMode: boolean;
    startSegment: number;
    endSegment: number;
    streamMode: StreamSaverMode;
    maxRetries: number; // 最大重試次數
    parsedTask?: M3U8Task; // 批次下載時非當前集沒有預解析資料
    /** 檔案系統直寫：批次任務共用的儲存目錄控制代碼 */
    directoryHandle?: DirectoryHandleLike;
  }) => void;
  initialUrl?: string;
  initialTitle?: string;
  /** 全部集數（長度 > 1 時啟用批次選擇） */
  episodes?: EpisodeOption[];
  /** 當前播放集的索引（批次模式預設勾選） */
  currentEpisodeIndex?: number;
  skipConfig?: {
    enable: boolean;
    intro_time: number;
    outro_time: number;
  };
}

import { formatTime } from '@/lib/formatTime';

const AddDownloadModal = ({
  isOpen,
  onClose,
  onAddTask,
  initialUrl = '',
  initialTitle = '',
  episodes,
  currentEpisodeIndex = 0,
  skipConfig,
}: AddDownloadModalProps) => {
  const [isLoading, setIsLoading] = useState(false);
  const [task, setTask] = useState<M3U8Task | null>(null);
  const [downloadType, setDownloadType] = useState<'TS' | 'MP4'>('TS');
  const [rangeMode, setRangeMode] = useState(false);
  const [startSegment, setStartSegment] = useState(1);
  const [endSegment, setEndSegment] = useState(0);
  const [concurrency, setConcurrency] = useState(16);
  const [maxRetries, setMaxRetries] = useState(3); // 預設重試3次
  const [streamMode, setStreamMode] = useState<StreamSaverMode>('disabled');
  const [saveDirectoryHandle, setSaveDirectoryHandle] =
    useState<DirectoryHandleLike | null>(null);
  const [saveDirectoryName, setSaveDirectoryName] = useState('');
  const [editableUrl, setEditableUrl] = useState('');
  const [editableTitle, setEditableTitle] = useState('');
  const [syncWithSkipConfig, setSyncWithSkipConfig] = useState(false);
  // 批次下載：勾選的集數索引（預設僅當前集）
  const [selectedEpisodes, setSelectedEpisodes] = useState<Set<number>>(
    () => new Set([currentEpisodeIndex])
  );

  // 檢測各種模式的支援情況
  const [modeSupport, setModeSupport] = useState({
    serviceWorker: false,
    fileSystem: false,
    blob: true, // Blob模式總是支援的
  });

  // 檢測邊下邊存模式的支援情況
  useEffect(() => {
    if (typeof window !== 'undefined') {
      // 動態匯入，避免服務端渲染時執行
      Promise.all([
        import('@/lib/stream-saver-fallback'),
        import('@/lib/stream-saver'),
      ])
        .then(([fallback, streamSaver]) => {
          const fileSystemSupported = fallback.supportsFileSystemAccess();
          const serviceWorkerSupported = streamSaver.isStreamSaverSupported();

          setModeSupport({
            serviceWorker: serviceWorkerSupported,
            fileSystem: fileSystemSupported,
            blob: true,
          });
        })
        .catch((err) => {
          // eslint-disable-next-line no-console
          console.error('Failed to detect stream saver support:', err);
        });
    }
  }, []);

  // 從 localStorage 恢復使用者設定
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedDownloadType = localStorage.getItem('downloadType') as
        | 'TS'
        | 'MP4'
        | null;
      const savedConcurrency = localStorage.getItem('concurrency');
      const savedMaxRetries = localStorage.getItem('maxRetries');
      const savedStreamMode = localStorage.getItem(
        'streamMode'
      ) as StreamSaverMode | null;

      if (savedDownloadType) setDownloadType(savedDownloadType);
      if (savedConcurrency) {
        // 舊版本預設併發只有 6：歷史儲存的低值升級到新預設，避免舊快取拖慢下載
        const saved = parseInt(savedConcurrency, 10);
        setConcurrency(Number.isFinite(saved) ? Math.max(16, saved) : 16);
      }
      if (savedMaxRetries) setMaxRetries(parseInt(savedMaxRetries, 10));
      if (savedStreamMode) setStreamMode(savedStreamMode);
    }
  }, []);

  // 恢復上次選擇的儲存資料夾（不主動申請許可權，選模式/新增時再申請）
  useEffect(() => {
    let cancelled = false;
    void restoreDownloadDirectory().then(async (handle) => {
      if (!handle || cancelled) return;
      const granted = await ensureDirectoryPermission(handle, false);
      if (cancelled || !granted) return;
      setSaveDirectoryHandle(handle);
      setSaveDirectoryName(handle.name);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 選擇檔案系統直寫模式：借這次使用者手勢一次性選定儲存資料夾
  const handleSelectStreamMode = async (mode: StreamSaverMode) => {
    if (mode !== 'file-system') {
      setStreamMode(mode);
      return;
    }

    setStreamMode('file-system');
    try {
      const handle = await pickDownloadDirectory();
      setSaveDirectoryHandle(handle);
      setSaveDirectoryName(handle.name);
    } catch {
      // 使用者取消選擇：回退到普通模式，避免留下無法直寫的選擇
      setStreamMode('disabled');
      setSaveDirectoryHandle(null);
      setSaveDirectoryName('');
    }
  };

  // 儲存使用者設定到 localStorage
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('downloadType', downloadType);
      localStorage.setItem('concurrency', concurrency.toString());
      localStorage.setItem('maxRetries', String(maxRetries));
      localStorage.setItem('streamMode', streamMode);
    }
  }, [downloadType, concurrency, maxRetries, streamMode]);

  // 當模態框開啟時，設定初始值
  useEffect(() => {
    if (isOpen) {
      setEditableUrl(initialUrl || '');
      setEditableTitle(initialTitle || '');
      setTask(null);
      setStartSegment(1);
      setEndSegment(0);
      // 預設只勾選當前播放集
      setSelectedEpisodes(new Set([currentEpisodeIndex]));
    }
  }, [isOpen, initialUrl, initialTitle, currentEpisodeIndex]);

  // 監聽 initialTitle 變化（例如切換影集時）
  useEffect(() => {
    if (isOpen && initialTitle) {
      setEditableTitle(initialTitle);
      if (task) {
        setTask({ ...task, title: initialTitle });
      }
    }
  }, [isOpen, initialTitle]); // eslint-disable-line react-hooks/exhaustive-deps

  // 當新增視窗開啟且有URL時，自動執行解析
  useEffect(() => {
    if (isOpen && editableUrl && !task && !isLoading) {
      handleParse();
    }
  }, [isOpen, editableUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  // 當task解析完成且syncWithSkipConfig為true時，自動執行同步邏輯
  useEffect(() => {
    if (task && syncWithSkipConfig && skipConfig) {
      const segs = task.segmentDurations || [];
      // 計算起始片段（跳過片頭）
      let introSegment = 1;
      if (skipConfig.intro_time > 0 && segs.length > 0) {
        let acc = 0;
        let lastIdx = 0;
        for (let i = 0; i < segs.length; i++) {
          if (acc + segs[i] <= skipConfig.intro_time) {
            acc += segs[i];
            lastIdx = i;
          } else {
            break;
          }
        }
        introSegment = Math.min(task.tsUrlList.length, lastIdx + 2); // 下一個片段開始
      }

      // 計算結束片段（跳過片尾）
      let outroSegment = task.tsUrlList.length;
      if (skipConfig.outro_time !== 0 && segs.length > 0) {
        let acc = 0;
        const targetTime = (task.durationSecond || 0) + skipConfig.outro_time;
        outroSegment = task.tsUrlList.length;
        for (let i = 0; i < segs.length; i++) {
          acc += segs[i];
          if (acc >= targetTime) {
            outroSegment = i + 1;
            break;
          }
        }
        outroSegment = Math.max(
          1,
          Math.min(task.tsUrlList.length, outroSegment)
        );
      }

      setStartSegment(introSegment);
      setEndSegment(outroSegment);
    }
  }, [task, syncWithSkipConfig, skipConfig]); // eslint-disable-line react-hooks/exhaustive-deps

  // 解析 M3U8
  const handleParse = async () => {
    if (!editableUrl) {
      return;
    }

    setIsLoading(true);
    try {
      const parsedTask = await parseM3U8(editableUrl);
      parsedTask.title = editableTitle || parsedTask.title;
      parsedTask.type = downloadType;
      setTask(parsedTask);
      setEndSegment(parsedTask.tsUrlList.length);
    } catch (error) {
      // 解析失敗，靜默處理
    } finally {
      setIsLoading(false);
    }
  };

  // 批次選擇輔助
  const isBatchMode = !!episodes && episodes.length > 1;

  const toggleEpisode = (index: number) => {
    setSelectedEpisodes((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const selectAllEpisodes = () => {
    if (!episodes) return;
    setSelectedEpisodes(new Set(episodes.map((_, i) => i)));
  };

  const selectCurrentOnly = () => {
    setSelectedEpisodes(new Set([currentEpisodeIndex]));
  };

  const invertSelection = () => {
    if (!episodes) return;
    setSelectedEpisodes((prev) => {
      const next = new Set<number>();
      episodes.forEach((_, i) => {
        if (!prev.has(i)) next.add(i);
      });
      return next;
    });
  };

  // 新增下載任務（支援批次：勾選多集時迴圈新增，當前集複用已解析資料）
  const handleAdd = async () => {
    if (!task) return;

    // 檔案系統直寫：確保有一個可寫入的儲存目錄。
    // 批次任務共用這個目錄控制代碼，後續集數解析完成後直接建立檔案即可。
    let directoryHandle: DirectoryHandleLike | undefined;
    if (streamMode === 'file-system') {
      directoryHandle = saveDirectoryHandle || undefined;

      if (!directoryHandle) {
        try {
          directoryHandle = await pickDownloadDirectory();
          setSaveDirectoryHandle(directoryHandle);
          setSaveDirectoryName(directoryHandle.name);
        } catch {
          alert('未選擇儲存資料夾，已取消本次新增');
          return;
        }
      }

      const granted = await ensureDirectoryPermission(directoryHandle, true);
      if (!granted) {
        alert('未獲得儲存資料夾的寫入許可權，請重新選擇資料夾');
        return;
      }
    }

    let targets: Array<{ url: string; title: string }>;
    if (isBatchMode && episodes && selectedEpisodes.size > 0) {
      targets = Array.from(selectedEpisodes)
        .sort((a, b) => a - b)
        .map((i) => episodes[i])
        .filter((ep) => ep && ep.url);
    } else {
      targets = [{ url: editableUrl, title: task.title }];
    }
    if (targets.length === 0) return;

    targets.forEach((ep) => {
      // 只有地址與當前播放集一致的任務才帶已解析資料，其他集由下載管理器自行解析
      const isCurrent = ep.url === editableUrl;
      onAddTask({
        url: ep.url,
        title: ep.title || task.title,
        downloadType,
        concurrency,
        rangeMode: isCurrent ? rangeMode : false,
        startSegment: isCurrent ? startSegment : 1,
        endSegment: isCurrent ? endSegment : 0,
        streamMode,
        maxRetries,
        parsedTask: isCurrent ? task : undefined,
        directoryHandle,
      });
    });

    // 關閉彈出視窗並重置狀態
    onClose();
    setTask(null);
    setEditableUrl('');
    setEditableTitle('');
    setSelectedEpisodes(new Set([currentEpisodeIndex]));
  };

  // 處理關閉
  const handleClose = () => {
    onClose();
    setTask(null);
    setEditableUrl('');
    setEditableTitle('');
  };

  if (!isOpen) return null;

  return (
    <div className='fixed inset-0 bg-black/50 backdrop-blur-sm z-[10000] flex items-center justify-center p-4'>
      <div className='relative w-full max-w-2xl rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800 max-h-[90vh] overflow-y-auto'>
        {/* 關閉按鈕 */}
        <button
          onClick={handleClose}
          className='absolute right-4 top-4 text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-200'
        >
          <X className='h-6 w-6' />
        </button>

        {/* 標題 */}
        <h2 className='mb-6 text-2xl font-bold text-gray-900 dark:text-white'>
          下載 M3U8 影片
        </h2>

        {/* 內容 */}
        <div className='space-y-4'>
          {/* M3U8 URL */}
          <div>
            <label className='mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300'>
              M3U8 地址
            </label>
            <input
              type='text'
              value={editableUrl}
              onChange={(e) => setEditableUrl(e.target.value)}
              className='w-full rounded-lg border border-gray-300 px-4 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-white'
              placeholder='請輸入 M3U8 連結地址'
            />
          </div>

          {/* 影片標題 */}
          <div>
            <label className='mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300'>
              儲存標題
            </label>
            <input
              type='text'
              value={task ? task.title : editableTitle}
              onChange={(e) => {
                const newTitle = e.target.value;
                setEditableTitle(newTitle);
                if (task) {
                  setTask({ ...task, title: newTitle });
                }
              }}
              className='w-full rounded-lg border border-gray-300 px-4 py-2 dark:border-gray-600 dark:bg-gray-700 dark:text-white'
              placeholder='請輸入檔名'
            />
          </div>

          {/* 批次下載：勾選要下載的集數 */}
          {isBatchMode && episodes && (
            <div>
              <div className='mb-2 flex items-center justify-between'>
                <label className='block text-sm font-medium text-gray-700 dark:text-gray-300'>
                  選擇集數（已選 {selectedEpisodes.size}/{episodes.length}）
                </label>
                <div className='flex gap-2 text-xs'>
                  <button
                    type='button'
                    onClick={selectAllEpisodes}
                    className='rounded px-2 py-1 text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-900/30'
                  >
                    全選
                  </button>
                  <button
                    type='button'
                    onClick={invertSelection}
                    className='rounded px-2 py-1 text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700'
                  >
                    反選
                  </button>
                  <button
                    type='button'
                    onClick={selectCurrentOnly}
                    className='rounded px-2 py-1 text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700'
                  >
                    僅當前集
                  </button>
                </div>
              </div>
              <div className='grid max-h-44 grid-cols-8 gap-1 overflow-y-auto rounded-lg bg-gray-50 p-2 dark:bg-gray-700/50 sm:grid-cols-12'>
                {episodes.map((ep, i) => {
                  const selected = selectedEpisodes.has(i);
                  return (
                    <button
                      key={i}
                      type='button'
                      title={ep.label}
                      onClick={() => toggleEpisode(i)}
                      className={`h-7 rounded text-xs font-medium transition-colors ${
                        selected
                          ? 'bg-blue-600 text-white'
                          : 'bg-white text-gray-600 hover:bg-blue-100 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'
                      }`}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 儲存格式 */}
          <div>
            <label className='mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300'>
              儲存格式
            </label>
            <div className='flex gap-4'>
              <label className='flex items-center gap-2 cursor-pointer'>
                <input
                  type='radio'
                  name='format'
                  value='TS'
                  checked={downloadType === 'TS'}
                  onChange={() => setDownloadType('TS')}
                  className='w-4 h-4'
                />
                <span className='text-sm text-gray-700 dark:text-gray-300'>
                  TS 格式
                </span>
              </label>
              <label className='flex items-center gap-2 cursor-pointer'>
                <input
                  type='radio'
                  name='format'
                  value='MP4'
                  checked={downloadType === 'MP4'}
                  onChange={() => setDownloadType('MP4')}
                  className='w-4 h-4'
                />
                <span className='text-sm text-gray-700 dark:text-gray-300'>
                  MP4 格式
                </span>
              </label>
            </div>
          </div>

          {/* 執行緒數 */}
          <div>
            <label className='mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300'>
              下載執行緒數: {concurrency}
            </label>
            <input
              type='range'
              min='1'
              max='32'
              value={concurrency}
              onChange={(e) => setConcurrency(parseInt(e.target.value, 10))}
              className='w-full'
            />
            <div className='flex justify-between text-xs text-gray-500 dark:text-gray-400 mt-1'>
              <span>1 執行緒</span>
              <span>32 執行緒</span>
            </div>
          </div>
          {/* 重試次數 */}
          <div>
            <label className='mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300'>
              失敗重試次數: {maxRetries}
            </label>
            <input
              type='range'
              min='0'
              max='10'
              value={maxRetries}
              onChange={(e) => setMaxRetries(parseInt(e.target.value, 10))}
              className='w-full'
            />
            <div className='flex justify-between text-xs text-gray-500 dark:text-gray-400 mt-1'>
              <span>不重試</span>
              <span>10 次</span>
            </div>
          </div>
          {/* 邊下邊存模式 */}
          <div>
            <label className='mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300'>
              下載模式
            </label>
            <div className='space-y-2'>
              <label className='flex items-center gap-2 cursor-pointer'>
                <input
                  type='radio'
                  name='streamMode'
                  value='disabled'
                  checked={streamMode === 'disabled'}
                  onChange={() => setStreamMode('disabled')}
                  className='w-4 h-4'
                />
                <div className='text-sm flex-1'>
                  <div className='flex items-center gap-1'>
                    <span className='text-green-500'>✓</span>
                    <span className='text-gray-700 dark:text-gray-300 font-medium'>
                      普通模式
                    </span>
                  </div>
                  <div className='text-xs text-gray-500 dark:text-gray-400 ml-4'>
                    記憶體下載，適合小檔案（&lt;500MB）
                  </div>
                </div>
              </label>

              <label
                className={`flex items-center gap-2 ${
                  !modeSupport.serviceWorker ? 'opacity-60' : 'cursor-pointer'
                }`}
              >
                <input
                  type='radio'
                  name='streamMode'
                  value='service-worker'
                  checked={streamMode === 'service-worker'}
                  onChange={() => setStreamMode('service-worker')}
                  disabled={!modeSupport.serviceWorker}
                  className='w-4 h-4 disabled:cursor-not-allowed'
                />
                <div className='text-sm flex-1'>
                  <div className='flex items-center gap-1'>
                    {modeSupport.serviceWorker ? (
                      <span className='text-green-500'>✓</span>
                    ) : (
                      <span className='text-red-500'>✗</span>
                    )}
                    <span
                      className={`font-medium ${
                        !modeSupport.serviceWorker
                          ? 'text-gray-400 dark:text-gray-500'
                          : 'text-gray-700 dark:text-gray-300'
                      }`}
                    >
                      Service Worker 流式下載
                    </span>
                  </div>
                  <div
                    className={`text-xs ml-4 ${
                      !modeSupport.serviceWorker
                        ? 'text-gray-400 dark:text-gray-500'
                        : 'text-gray-500 dark:text-gray-400'
                    }`}
                  >
                    {modeSupport.serviceWorker
                      ? '邊下邊存，無大小限制，適合超大檔案'
                      : '不支援：需要HTTPS或本地環境'}
                  </div>
                </div>
              </label>

              <label
                className={`flex items-center gap-2 ${
                  !modeSupport.fileSystem ? 'opacity-60' : 'cursor-pointer'
                }`}
              >
                <input
                  type='radio'
                  name='streamMode'
                  value='file-system'
                  checked={streamMode === 'file-system'}
                  onChange={() => void handleSelectStreamMode('file-system')}
                  disabled={!modeSupport.fileSystem}
                  className='w-4 h-4 disabled:cursor-not-allowed'
                />
                <div className='text-sm flex-1'>
                  <div className='flex items-center gap-1'>
                    {modeSupport.fileSystem ? (
                      <span className='text-green-500'>✓</span>
                    ) : (
                      <span className='text-red-500'>✗</span>
                    )}
                    <span
                      className={`font-medium ${
                        !modeSupport.fileSystem
                          ? 'text-gray-400 dark:text-gray-500'
                          : 'text-gray-700 dark:text-gray-300'
                      }`}
                    >
                      檔案系統直寫
                    </span>
                  </div>
                  <div
                    className={`text-xs ml-4 ${
                      !modeSupport.fileSystem
                        ? 'text-gray-400 dark:text-gray-500'
                        : 'text-gray-500 dark:text-gray-400'
                    }`}
                  >
                    {modeSupport.fileSystem
                      ? '直接寫入磁碟，無大小限制（推薦）'
                      : '不支援：需要Chrome/Edge瀏覽器'}
                  </div>
                </div>
              </label>

              {streamMode === 'file-system' && (
                <div className='ml-6 flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400'>
                  <span>
                    {saveDirectoryName
                      ? `儲存到資料夾：${saveDirectoryName}`
                      : '新增時會提示選擇儲存資料夾'}
                  </span>
                  <button
                    type='button'
                    onClick={() => void handleSelectStreamMode('file-system')}
                    className='rounded px-2 py-0.5 text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-900/30'
                  >
                    選擇/更換資料夾
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 解析資訊 */}
          {isLoading && (
            <div className='flex items-center gap-2 text-blue-600 dark:text-blue-400'>
              <Loader2 className='h-5 w-5 animate-spin' />
              <span>正在解析 M3U8...</span>
            </div>
          )}

          {task && (
            <div className='rounded-lg bg-gray-50 p-4 dark:bg-gray-700/50'>
              <h3 className='mb-2 font-medium text-gray-900 dark:text-white'>
                解析結果
              </h3>
              <div className='space-y-1 text-sm text-gray-600 dark:text-gray-300'>
                <p>總時長: {formatTime(task.durationSecond || 0)}</p>
                <p>片段數: {task.tsUrlList.length}</p>
                {task.aesConf?.key && (
                  <p className='text-yellow-600 dark:text-yellow-400'>
                    🔒 已加密 (AES-128)
                  </p>
                )}
              </div>

              {/* 範圍下載 */}
              <div className='mt-4'>
                <div className='flex items-center justify-between mb-2'>
                  <label className='flex items-center gap-2 cursor-pointer'>
                    <input
                      type='checkbox'
                      checked={rangeMode}
                      onChange={(e) => setRangeMode(e.target.checked)}
                      className='w-4 h-4'
                    />
                    <span className='text-sm font-medium text-gray-700 dark:text-gray-300'>
                      範圍下載
                    </span>
                  </label>
                  {rangeMode && (
                    <label className='flex items-center gap-2 cursor-pointer'>
                      <input
                        type='checkbox'
                        checked={syncWithSkipConfig}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSyncWithSkipConfig(checked);
                          if (checked && task) {
                            // 根據跳過設定計算起始和結束片段
                            const totalSegments = task.tsUrlList.length;
                            const segmentDuration =
                              (task.durationSecond || 0) / totalSegments;

                            if (segmentDuration > 0) {
                              // 計算起始片段（跳過片頭）
                              let introSegment = 1;
                              if (skipConfig && skipConfig.intro_time > 0) {
                                // 片頭時間對應的片段數 + 1（從下一個片段開始）
                                introSegment = Math.min(
                                  totalSegments,
                                  Math.ceil(
                                    skipConfig.intro_time / segmentDuration
                                  ) + 1
                                );
                              }

                              // 計算結束片段（跳過片尾）
                              let outroSegment = totalSegments;
                              if (skipConfig && skipConfig.outro_time !== 0) {
                                // 實際結束時間 = 總時長 + 片尾時間
                                // 片尾時間通常是負數，表示在結束前多少秒停止
                                const actualEndTime =
                                  task.durationSecond + skipConfig.outro_time;
                                // 計算這個時間點對應的片段編號（向下取整，確保不超過這個時間）
                                outroSegment = Math.max(
                                  1,
                                  Math.min(
                                    totalSegments,
                                    Math.floor(actualEndTime / segmentDuration)
                                  )
                                );
                              }

                              setStartSegment(introSegment);
                              setEndSegment(outroSegment);
                            }
                          }
                        }}
                        className='w-4 h-4'
                      />
                      <span className='text-xs text-gray-600 dark:text-gray-400'>
                        同步跳過設定
                      </span>
                    </label>
                  )}
                </div>

                {rangeMode && (
                  <div className='grid grid-cols-2 gap-4'>
                    <div>
                      <div className='flex items-center gap-2 mb-1'>
                        <span className='block text-xs text-gray-600 dark:text-gray-400'>
                          起始片段:
                        </span>
                        <input
                          type='number'
                          min={1}
                          max={task.tsUrlList.length}
                          value={startSegment}
                          onChange={(e) => {
                            let v = parseInt(e.target.value, 10);
                            if (isNaN(v)) v = 1;
                            v = Math.max(1, Math.min(task.tsUrlList.length, v));
                            setStartSegment(v);
                          }}
                          className='w-20 px-2 py-1 rounded text-sm bg-[#f5f5f5] dark:bg-gray-800 text-gray-900 dark:text-gray-100 outline-none border-none focus:outline-none focus:border-none focus:ring-0 ml-1'
                        />
                      </div>
                      <input
                        type='range'
                        min='1'
                        max={task.tsUrlList.length}
                        value={startSegment}
                        onChange={(e) =>
                          setStartSegment(parseInt(e.target.value, 10))
                        }
                        className='w-full'
                      />
                      <div className='text-xs text-gray-500 dark:text-gray-400 mt-1'>
                        {formatTime(
                          task.segmentDurations
                            ? task.segmentDurations
                                .slice(0, startSegment - 1)
                                .reduce((a, b) => a + b, 0)
                            : 0
                        )}
                      </div>
                    </div>
                    <div>
                      <div className='flex items-center gap-2 mb-1'>
                        <span className='block text-xs text-gray-600 dark:text-gray-400'>
                          結束片段:
                        </span>
                        <input
                          type='number'
                          min={1}
                          max={task.tsUrlList.length}
                          value={endSegment}
                          onChange={(e) => {
                            let v = parseInt(e.target.value, 10);
                            if (isNaN(v)) v = 1;
                            v = Math.max(1, Math.min(task.tsUrlList.length, v));
                            setEndSegment(v);
                          }}
                          className='w-20 px-2 py-1 rounded text-sm bg-[#f5f5f5] dark:bg-gray-800 text-gray-900 dark:text-gray-100 outline-none border-none focus:outline-none focus:border-none focus:ring-0 ml-1'
                        />
                      </div>
                      <input
                        type='range'
                        min='1'
                        max={task.tsUrlList.length}
                        value={endSegment}
                        onChange={(e) =>
                          setEndSegment(parseInt(e.target.value, 10))
                        }
                        className='w-full'
                      />
                      <div className='text-xs text-gray-500 dark:text-gray-400 mt-1'>
                        {formatTime(
                          task.segmentDurations
                            ? task.segmentDurations
                                .slice(0, endSegment)
                                .reduce((a, b) => a + b, 0)
                            : 0
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 按鈕 */}
          <div className='flex gap-3 pt-4'>
            <button
              onClick={handleParse}
              disabled={!editableUrl || isLoading}
              className='flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white rounded-lg transition-colors'
            >
              {isLoading ? '解析中...' : '解析'}
            </button>
            <button
              onClick={handleAdd}
              disabled={!task || (isBatchMode && selectedEpisodes.size === 0)}
              className='flex-1 px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white rounded-lg transition-colors'
            >
              {isBatchMode && selectedEpisodes.size > 1
                ? `新增 ${selectedEpisodes.size} 個下載任務`
                : '新增下載'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AddDownloadModal;
