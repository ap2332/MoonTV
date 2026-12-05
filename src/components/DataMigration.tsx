/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';

import { AlertCircle, AlertTriangle, CheckCircle, Download, FileCheck, Lock, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface DataMigrationProps {
  onRefreshConfig?: () => Promise<void>;
}

interface AlertModalProps {
  isOpen: boolean;
  onClose: () => void;
  type: 'success' | 'error' | 'warning';
  title: string;
  message?: string;
  html?: string;
  confirmText?: string;
  onConfirm?: () => void;
  showConfirm?: boolean;
  timer?: number;
}

const AlertModal = ({
  isOpen,
  onClose,
  type,
  title,
  message,
  html,
  confirmText = '確定',
  onConfirm,
  showConfirm = false,
  timer
}: AlertModalProps) => {
  const [isVisible, setIsVisible] = useState(false);

  // 控制動畫狀態
  useEffect(() => {
    if (isOpen) {
      setIsVisible(true);
      if (timer) {
        setTimeout(() => {
          onClose();
        }, timer);
      }
    } else {
      setIsVisible(false);
    }
  }, [isOpen, timer, onClose]);

  if (!isOpen) return null;

  const getIcon = () => {
    switch (type) {
      case 'success':
        return <CheckCircle className="w-12 h-12 text-green-500" />;
      case 'error':
        return <AlertCircle className="w-12 h-12 text-red-500" />;
      case 'warning':
        return <AlertTriangle className="w-12 h-12 text-yellow-500" />;
      default:
        return null;
    }
  };

  const getBgColor = () => {
    switch (type) {
      case 'success':
        return 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800';
      case 'error':
        return 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800';
      case 'warning':
        return 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800';
      default:
        return 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800';
    }
  };

  return createPortal(
    <div className={`fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4 transition-opacity duration-200 ${isVisible ? 'opacity-100' : 'opacity-0'}`} onClick={onClose}>
      <div className={`bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-md w-full border ${getBgColor()} transition-all duration-200 ${isVisible ? 'scale-100' : 'scale-95'}`} onClick={(e) => e.stopPropagation()}>
        <div className="p-6 text-center">
          <div className="flex justify-center mb-4">
            {getIcon()}
          </div>

          <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
            {title}
          </h3>

          {message && (
            <p className="text-gray-600 dark:text-gray-400 mb-4">
              {message}
            </p>
          )}

          {html && (
            <div
              className="text-left text-gray-600 dark:text-gray-400 mb-4"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          )}

          <div className="flex justify-center space-x-3">
            {showConfirm && onConfirm ? (
              <>
                <button
                  onClick={onClose}
                  className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg transition-colors"
                >
                  取消
                </button>
                <button
                  onClick={() => {
                    onConfirm();
                    onClose();
                  }}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
                >
                  {confirmText}
                </button>
              </>
            ) : (
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
              >
                確定
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

// 匯入進度彈出視窗元件
interface ImportLogItem {
  text: string;
  type: 'info' | 'success' | 'error';
}

interface ImportProgressModalProps {
  isOpen: boolean;
  percent: number;
  currentMessage: string;
  logs: ImportLogItem[];
  isError: boolean;
  // 彈出視窗標題（預設“正在匯入資料”）
  title?: string;
  // 失敗標題（預設“匯入失敗”）
  errorTitle?: string;
  // 圖示型別：import 用紅色上傳圖示，export 用藍色下載圖示
  iconType?: 'import' | 'export';
}

const ImportProgressModal = ({
  isOpen,
  percent,
  currentMessage,
  logs,
  isError,
  title = '正在匯入資料',
  errorTitle = '匯入失敗',
  iconType = 'import',
}: ImportProgressModalProps) => {
  const logContainerRef = useRef<HTMLDivElement>(null);

  // 自動滾動到底部
  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  if (!isOpen) return null;

  const isExport = iconType === 'export';

  return createPortal(
    <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-lg w-full border border-gray-200 dark:border-gray-700">
        <div className="p-6">
          <div className="flex items-center gap-3 mb-4">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                isExport
                  ? 'bg-blue-50 dark:bg-blue-900/20'
                  : 'bg-red-50 dark:bg-red-900/20'
              }`}
            >
              {isExport ? (
                <Download className={`w-4 h-4 ${isExport ? 'text-blue-600 dark:text-blue-400' : ''}`} />
              ) : (
                <Upload className="w-4 h-4 text-red-600 dark:text-red-400" />
              )}
            </div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {isError ? errorTitle : title}
            </h3>
          </div>

          {/* 進度條 */}
          <div className="mb-4">
            <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400 mb-1">
              <span className="truncate mr-2">{currentMessage}</span>
              <span className="flex-shrink-0">{Math.round(percent)}%</span>
            </div>
            <div className="w-full h-2.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  isError
                    ? 'bg-red-500'
                    : isExport
                      ? 'bg-blue-600'
                      : 'bg-red-600'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
              ></div>
            </div>
          </div>

          {/* 日誌列表 */}
          <div
            ref={logContainerRef}
            className="h-48 overflow-y-auto bg-gray-50 dark:bg-gray-900 rounded-lg p-3 text-xs font-mono space-y-1"
          >
            {logs.length === 0 ? (
              <div className="text-gray-400 dark:text-gray-500">準備中...</div>
            ) : (
              logs.map((log, index) => (
                <div
                  key={index}
                  className={
                    log.type === 'error'
                      ? 'text-red-600 dark:text-red-400'
                      : log.type === 'success'
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-gray-700 dark:text-gray-300'
                  }
                >
                  {log.text}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

const DataMigration = ({ onRefreshConfig }: DataMigrationProps) => {
  const [exportPassword, setExportPassword] = useState('');
  const [importPassword, setImportPassword] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [alertModal, setAlertModal] = useState<{
    isOpen: boolean;
    type: 'success' | 'error' | 'warning';
    title: string;
    message?: string;
    html?: string;
    confirmText?: string;
    onConfirm?: () => void;
    showConfirm?: boolean;
    timer?: number;
  }>({
    isOpen: false,
    type: 'success',
    title: '',
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 匯入進度狀態
  const [importProgress, setImportProgress] = useState({
    isOpen: false,
    percent: 0,
    currentMessage: '準備匯入...',
    logs: [] as ImportLogItem[],
    isError: false,
  });

  // 匯出進度狀態
  const [exportProgress, setExportProgress] = useState({
    isOpen: false,
    percent: 0,
    currentMessage: '準備匯出...',
    logs: [] as ImportLogItem[],
    isError: false,
  });

  const showAlert = (config: Omit<typeof alertModal, 'isOpen'>) => {
    setAlertModal({ ...config, isOpen: true });
  };

  const hideAlert = () => {
    setAlertModal(prev => ({ ...prev, isOpen: false }));
  };

  // 追加匯入日誌
  const appendImportLog = (text: string, type: ImportLogItem['type'] = 'info') => {
    setImportProgress(prev => ({
      ...prev,
      logs: [...prev.logs, { text, type }],
    }));
  };

  // 更新匯入進度
  const updateImportProgress = (percent: number, currentMessage: string) => {
    setImportProgress(prev => ({
      ...prev,
      percent,
      currentMessage,
    }));
  };

  // 追加匯出日誌
  const appendExportLog = (text: string, type: ImportLogItem['type'] = 'info') => {
    setExportProgress(prev => ({
      ...prev,
      logs: [...prev.logs, { text, type }],
    }));
  };

  // 更新匯出進度
  const updateExportProgress = (percent: number, currentMessage: string) => {
    setExportProgress(prev => ({
      ...prev,
      percent,
      currentMessage,
    }));
  };

  // 匯出資料（SSE 流式響應，實時顯示匯出進度）
  const handleExport = async () => {
    if (!exportPassword.trim()) {
      showAlert({
        type: 'error',
        title: '錯誤',
        message: '請輸入加密密碼',
      });
      return;
    }

    // 開啟匯出進度彈出視窗
    setExportProgress({
      isOpen: true,
      percent: 0,
      currentMessage: '準備匯出...',
      logs: [],
      isError: false,
    });

    try {
      setIsExporting(true);

      const response = await fetch('/api/admin/data_migration/export', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          password: exportPassword,
        }),
      });

      // 如果返回的不是 SSE 流（如 JSON 錯誤），則按普通 JSON 處理
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream')) {
        let errorMsg = `匯出失敗: ${response.status}`;
        try {
          const errData = await response.json();
          errorMsg = errData.error || errorMsg;
        } catch {
          // 忽略解析錯誤
        }
        throw new Error(errorMsg);
      }

      if (!response.body) {
        throw new Error('瀏覽器不支援流式讀取');
      }

      // 讀取 SSE 流
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let filename = 'moontv-backup.dat';
      let fileData = '';
      let exportDone = false;
      let reading = true;

      while (reading) {
        const { done, value } = await reader.read();
        if (done) {
          reading = false;
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        // 按空行分割 SSE 事件
        const events = buffer.split('\n\n');
        buffer = events.pop() || ''; // 保留最後一個不完整的事件

        for (const event of events) {
          const dataLine = event.split('\n').find(line => line.startsWith('data:'));
          if (!dataLine) continue;

          const dataStr = dataLine.slice(5).trim();
          if (!dataStr) continue;

          let data: any;
          try {
            data = JSON.parse(dataStr);
          } catch {
            continue;
          }

          switch (data.type) {
            case 'stage':
              updateExportProgress(data.percent ?? 0, data.message || '');
              appendExportLog(data.message || '');
              break;
            case 'user':
              // 更新進度條（user 事件攜帶 percent），並顯示當前使用者
              if (typeof data.percent === 'number') {
                updateExportProgress(data.percent, data.message || '');
              } else {
                setExportProgress(prev => ({
                  ...prev,
                  currentMessage: data.message || '',
                }));
              }
              appendExportLog(data.message || '');
              break;
            case 'detail':
              // 僅更新訊息，保留進度條百分比
              setExportProgress(prev => ({
                ...prev,
                currentMessage: data.message || '',
              }));
              appendExportLog(data.message || '');
              break;
            case 'file_start':
              filename = data.filename || filename;
              updateExportProgress(data.percent ?? 95, '正在生成備份檔案...');
              appendExportLog(`生成備份檔案: ${filename}`);
              break;
            case 'chunk':
              // 拼接加密資料分塊
              fileData += data.data || '';
              break;
            case 'file_end':
              updateExportProgress(data.percent ?? 100, '檔案生成完成，準備下載...');
              break;
            case 'error':
              setExportProgress(prev => ({
                ...prev,
                isError: true,
                currentMessage: data.message || '匯出失敗',
              }));
              appendExportLog(`錯誤: ${data.message || '匯出失敗'}`, 'error');
              throw new Error(data.message || '匯出失敗');
            case 'done':
              exportDone = true;
              updateExportProgress(100, '匯出完成');
              appendExportLog('匯出完成', 'success');
              break;
            default:
              break;
          }
        }
      }

      // 流結束後，如果成功則觸發檔案下載
      if (exportDone && fileData) {
        // 關閉進度彈出視窗
        setExportProgress(prev => ({ ...prev, isOpen: false }));

        // 下載檔案（加密資料為 base64 字串文字）
        const blob = new Blob([fileData], { type: 'application/octet-stream' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        a.style.position = 'fixed';
        a.style.top = '0';
        a.style.left = '0';
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);

        showAlert({
          type: 'success',
          title: '匯出成功',
          message: '資料已成功匯出，請妥善保管備份檔案和密碼',
          timer: 3000,
        });

        setExportPassword('');
      } else {
        // 流結束但沒有 done 事件（異常中斷）
        setExportProgress(prev => ({ ...prev, isError: true, currentMessage: '匯出中斷' }));
        appendExportLog('匯出中斷，未收到完成訊號', 'error');
      }
    } catch (error) {
      // 錯誤時保持進度彈出視窗開啟並顯示錯誤
      setExportProgress(prev => ({
        ...prev,
        isError: true,
        currentMessage: error instanceof Error ? error.message : '匯出過程中發生錯誤',
      }));
      appendExportLog(error instanceof Error ? error.message : '匯出過程中發生錯誤', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  // 檔案選擇處理
  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      setSelectedFile(file);
    }
  };

  // 匯入資料（SSE 流式讀取進度）
  const handleImport = async () => {
    if (!selectedFile) {
      showAlert({
        type: 'error',
        title: '錯誤',
        message: '請選擇備份檔案',
      });
      return;
    }

    if (!importPassword.trim()) {
      showAlert({
        type: 'error',
        title: '錯誤',
        message: '請輸入解密密碼',
      });
      return;
    }

    // 開啟進度彈出視窗
    setImportProgress({
      isOpen: true,
      percent: 0,
      currentMessage: '準備匯入...',
      logs: [],
      isError: false,
    });

    try {
      setIsImporting(true);

      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('password', importPassword);

      const response = await fetch('/api/admin/data_migration/import', {
        method: 'POST',
        body: formData,
      });

      // 如果返回的不是 SSE 流（如 JSON 錯誤），則按普通 JSON 處理
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream')) {
        let errorMsg = `匯入失敗: ${response.status}`;
        try {
          const errData = await response.json();
          errorMsg = errData.error || errorMsg;
        } catch {
          // 忽略解析錯誤
        }
        throw new Error(errorMsg);
      }

      if (!response.body) {
        throw new Error('瀏覽器不支援流式讀取');
      }

      // 讀取 SSE 流
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let importResult: any = null;
      let reading = true;

      while (reading) {
        const { done, value } = await reader.read();
        if (done) {
          reading = false;
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        // 按空行分割 SSE 事件
        const events = buffer.split('\n\n');
        buffer = events.pop() || ''; // 保留最後一個不完整的事件

        for (const event of events) {
          const dataLine = event.split('\n').find(line => line.startsWith('data:'));
          if (!dataLine) continue;

          const dataStr = dataLine.slice(5).trim();
          if (!dataStr) continue;

          let data: any;
          try {
            data = JSON.parse(dataStr);
          } catch {
            continue;
          }

          switch (data.type) {
            case 'stage':
              updateImportProgress(data.percent ?? 0, data.message || '');
              appendImportLog(data.message || '');
              break;
            case 'user':
              // 僅更新當前訊息，保留進度條百分比（user 事件不攜帶 percent）
              setImportProgress(prev => ({
                ...prev,
                currentMessage: data.message || '',
              }));
              appendImportLog(data.message || '');
              break;
            case 'detail':
              // 顯示當前正在匯入的具體內容（僅更新訊息，保留進度條百分比不變，
              // 避免用閉包中的舊 percent 覆蓋實時進度導致進度條跳回 0）
              setImportProgress(prev => ({
                ...prev,
                currentMessage: data.message || '',
              }));
              appendImportLog(data.message || '');
              break;
            case 'progress':
              // 更新進度條（使用服務端計算的 percent）
              if (typeof data.percent === 'number') {
                updateImportProgress(data.percent, data.message || `${data.dataType || ''} ${data.done}/${data.total}`);
              }
              break;
            case 'error':
              setImportProgress(prev => ({
                ...prev,
                isError: true,
                currentMessage: data.message || '匯入失敗',
              }));
              appendImportLog(`錯誤: ${data.message || '匯入失敗'}`, 'error');
              throw new Error(data.message || '匯入失敗');
            case 'done':
              importResult = data;
              updateImportProgress(100, '匯入完成');
              appendImportLog('匯入完成', 'success');
              break;
            default:
              break;
          }
        }
      }

      // 流結束後，如果成功則顯示成功彈出視窗
      if (importResult) {
        setImportProgress(prev => ({ ...prev, isOpen: false }));
        showAlert({
          type: 'success',
          title: '匯入成功',
          html: `
            <div class="text-left">
              <p><strong>匯入完成！</strong></p>
              <p class="mt-2">匯入的使用者數量: ${importResult.importedUsers}</p>
              <p>備份時間: ${new Date(importResult.timestamp).toLocaleString('zh-TW')}</p>
              <p>伺服器版本: ${importResult.serverVersion || '未知版本'}</p>
              <p class="mt-3 text-orange-600">請重新整理頁面以檢視最新資料。</p>
            </div>
          `,
          confirmText: '重新整理頁面',
          showConfirm: true,
          onConfirm: async () => {
            // 清理狀態
            setSelectedFile(null);
            setImportPassword('');
            if (fileInputRef.current) {
              fileInputRef.current.value = '';
            }

            // 重新整理設定
            if (onRefreshConfig) {
              await onRefreshConfig();
            }

            // 重新整理頁面
            window.location.reload();
          },
        });
      } else {
        // 流結束但沒有 done 事件（異常中斷）
        setImportProgress(prev => ({ ...prev, isError: true, currentMessage: '匯入中斷' }));
        appendImportLog('匯入中斷，未收到完成訊號', 'error');
      }
    } catch (error) {
      // 錯誤時保持進度彈出視窗開啟並顯示錯誤，同時關閉匯入狀態
      setImportProgress(prev => ({
        ...prev,
        isError: true,
        currentMessage: error instanceof Error ? error.message : '匯入過程中發生錯誤',
      }));
      appendImportLog(error instanceof Error ? error.message : '匯入過程中發生錯誤', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <>
      <div className="max-w-6xl mx-auto space-y-6">
        {/* 簡潔警告提示 */}
        <div className="flex items-center gap-3 p-4 border border-amber-200 dark:border-amber-700 rounded-lg bg-amber-50/30 dark:bg-amber-900/5">
          <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
          <p className="text-sm text-amber-800 dark:text-amber-200">
            資料遷移操作請謹慎，確保已備份重要資料
          </p>
        </div>

        {/* 主要操作區域 - 響應式佈局 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* 資料匯出 */}
          <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-6 bg-white dark:bg-gray-800 hover:shadow-sm transition-shadow flex flex-col">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-900/20 flex items-center justify-center">
                <Download className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-900 dark:text-gray-100">資料匯出</h3>
                <p className="text-sm text-gray-600 dark:text-gray-400">建立加密備份檔案</p>
              </div>
            </div>

            <div className="flex-1 flex flex-col">
              <div className="space-y-4">
                {/* 密碼輸入 */}
                <div>
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    <Lock className="w-4 h-4" />
                    加密密碼
                  </label>
                  <input
                    type="password"
                    value={exportPassword}
                    onChange={(e) => setExportPassword(e.target.value)}
                    placeholder="設定強密碼保護備份檔案"
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                    disabled={isExporting}
                  />
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    匯入時需要使用相同密碼
                  </p>
                </div>

                {/* 備份內容列表 */}
                <div className="text-xs text-gray-600 dark:text-gray-400 space-y-1">
                  <p className="font-medium text-gray-700 dark:text-gray-300 mb-2">備份內容：</p>
                  <div className="grid grid-cols-2 gap-1">
                    <div>• 管理設定</div>
                    <div>• 使用者資料</div>
                    <div>• 播放紀錄</div>
                    <div>• 收藏</div>
                    <div>• 追蹤</div>
                    <div>• 今日更新</div>
                    <div>• 搜尋紀錄</div>
                    <div>• 跳過片頭片尾</div>
                  </div>
                </div>
              </div>

              {/* 匯出按鈕 */}
              <button
                onClick={handleExport}
                disabled={isExporting || !exportPassword.trim()}
                className={`w-full px-4 py-2.5 rounded-lg font-medium transition-colors mt-10 ${isExporting || !exportPassword.trim()
                  ? 'bg-gray-100 dark:bg-gray-700 cursor-not-allowed text-gray-500 dark:text-gray-400'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
                  }`}
              >
                {isExporting ? (
                  <div className="flex items-center justify-center gap-2">
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    匯出中...
                  </div>
                ) : (
                  <div className="flex items-center justify-center gap-2">
                    <Download className="w-4 h-4" />
                    匯出資料
                  </div>
                )}
              </button>
            </div>
          </div>

          {/* 資料匯入 */}
          <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-6 bg-white dark:bg-gray-800 hover:shadow-sm transition-shadow flex flex-col">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-8 h-8 rounded-lg bg-red-50 dark:bg-red-900/20 flex items-center justify-center">
                <Upload className="w-4 h-4 text-red-600 dark:text-red-400" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-900 dark:text-gray-100">資料匯入</h3>
                <p className="text-sm text-red-600 dark:text-red-400">⚠️ 將清除現有資料</p>
              </div>
            </div>

            <div className="flex-1 flex flex-col">
              <div className="space-y-4">
                {/* 檔案選擇 */}
                <div>
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    <FileCheck className="w-4 h-4" />
                    備份檔案
                    {selectedFile && (
                      <span className="ml-auto text-xs text-green-600 dark:text-green-400 font-normal">
                        {selectedFile.name} ({(selectedFile.size / 1024).toFixed(1)} KB)
                      </span>
                    )}
                  </label>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".dat"
                    onChange={handleFileSelect}
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-red-500 focus:border-red-500 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-sm file:font-medium file:bg-gray-50 dark:file:bg-gray-600 file:text-gray-700 dark:file:text-gray-300 hover:file:bg-gray-100 dark:hover:file:bg-gray-500 transition-colors"
                    disabled={isImporting}
                  />
                </div>

                {/* 密碼輸入 */}
                <div>
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    <Lock className="w-4 h-4" />
                    解密密碼
                  </label>
                  <input
                    type="password"
                    value={importPassword}
                    onChange={(e) => setImportPassword(e.target.value)}
                    placeholder="輸入匯出時的加密密碼"
                    className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-red-500 focus:border-red-500 transition-colors"
                    disabled={isImporting}
                  />
                </div>
              </div>

              {/* 匯入按鈕 */}
              <button
                onClick={handleImport}
                disabled={isImporting || !selectedFile || !importPassword.trim()}
                className={`w-full px-4 py-2.5 rounded-lg font-medium transition-colors mt-10 ${isImporting || !selectedFile || !importPassword.trim()
                  ? 'bg-gray-100 dark:bg-gray-700 cursor-not-allowed text-gray-500 dark:text-gray-400'
                  : 'bg-red-600 hover:bg-red-700 text-white'
                  }`}
              >
                {isImporting ? (
                  <div className="flex items-center justify-center gap-2">
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    匯入中...
                  </div>
                ) : (
                  <div className="flex items-center justify-center gap-2">
                    <Upload className="w-4 h-4" />
                    匯入資料
                  </div>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 彈出視窗元件 */}
      <AlertModal
        isOpen={alertModal.isOpen}
        onClose={hideAlert}
        type={alertModal.type}
        title={alertModal.title}
        message={alertModal.message}
        html={alertModal.html}
        confirmText={alertModal.confirmText}
        onConfirm={alertModal.onConfirm}
        showConfirm={alertModal.showConfirm}
        timer={alertModal.timer}
      />

      {/* 匯入進度彈出視窗 */}
      <ImportProgressModal
        isOpen={importProgress.isOpen}
        percent={importProgress.percent}
        currentMessage={importProgress.currentMessage}
        logs={importProgress.logs}
        isError={importProgress.isError}
      />

      {/* 匯出進度彈出視窗 */}
      <ImportProgressModal
        isOpen={exportProgress.isOpen}
        percent={exportProgress.percent}
        currentMessage={exportProgress.currentMessage}
        logs={exportProgress.logs}
        isError={exportProgress.isError}
        title="正在匯出資料"
        errorTitle="匯出失敗"
        iconType="export"
      />
    </>
  );
};

export default DataMigration;