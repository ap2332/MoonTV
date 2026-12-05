/* eslint-disable @typescript-eslint/no-explicit-any, no-console, @typescript-eslint/no-non-null-assertion */

'use client';

import {
  closestCenter,
  DndContext,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from '@dnd-kit/modifiers';
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Database,
  ExternalLink,
  FileText,
  FolderOpen,
  Settings,
  Users,
  Video,
} from 'lucide-react';
import { GripVertical } from 'lucide-react';
import { Suspense, useCallback, useEffect, useState } from 'react';
import Swal from 'sweetalert2';

import { AdminConfig, AdminConfigResult } from '@/lib/admin.types';
import { getAuthInfoFromBrowserCookie } from '@/lib/auth';
import {
  getDefaultPlaybackSaveInterval,
  PLAYBACK_SAVE_DEFAULT_SECONDS,
} from '@/lib/playback-settings';

import { BackButton } from '@/components/BackButton';
import DataMigration from '@/components/DataMigration';
import PageLayout from '@/components/PageLayout';

// 統一彈出視窗方法（必須在首次使用前定義）
const showError = (message: string) =>
  Swal.fire({ icon: 'error', title: '錯誤', text: message });

const showSuccess = (message: string) =>
  Swal.fire({
    icon: 'success',
    title: '成功',
    text: message,
    timer: 2000,
    showConfirmButton: false,
  });

// 新增站點設定型別
interface SiteConfig {
  SiteName: string;
  Announcement: string;
  SearchDownstreamMaxPage: number;
  SiteInterfaceCacheTime: number;
  DoubanProxyType: string;
  DoubanProxy: string;
  DoubanImageProxyType: string;
  DoubanImageProxy: string;
  BangumiProxy?: string;
  BangumiImageProxy?: string;
  DisableYellowFilter: boolean;
  TVBoxEnabled?: boolean;
  TVBoxPassword?: string;
  DanmakuApiBaseUrl?: string;
  PlaybackSaveInterval?: number;
}

// 影片源資料型別
interface DataSource {
  name: string;
  key: string;
  api: string;
  detail?: string;
  disabled?: boolean;
  from: 'config' | 'custom';
}

// 自定義分類資料型別
interface CustomCategory {
  name?: string;
  type: 'movie' | 'tv';
  query: string;
  disabled?: boolean;
  from: 'config' | 'custom';
}

// 可摺疊標籤元件
interface CollapsibleTabProps {
  title: string;
  icon?: React.ReactNode;
  isExpanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

const CollapsibleTab = ({
  title,
  icon,
  isExpanded,
  onToggle,
  children,
}: CollapsibleTabProps) => {
  return (
    <div className='mb-4 overflow-hidden rounded border border-gray-300 bg-white dark:border-gray-700 dark:bg-gray-900'>
      <button
        onClick={onToggle}
        className='w-full px-6 py-4 flex items-center justify-between bg-gray-50/70 dark:bg-gray-800/60 hover:bg-gray-100/80 dark:hover:bg-gray-700/60 transition-colors'
      >
        <div className='flex items-center gap-3'>
          {icon}
          <h3 className='text-lg font-medium text-gray-900 dark:text-gray-100'>
            {title}
          </h3>
        </div>
        <div className='text-gray-500 dark:text-gray-400'>
          {isExpanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
        </div>
      </button>

      {isExpanded && <div className='px-6 py-4'>{children}</div>}
    </div>
  );
};

// 使用者設定元件
interface UserConfigProps {
  config: AdminConfig | null;
  role: 'owner' | 'admin' | null;
  refreshConfig: () => Promise<void>;
}

const UserConfig = ({ config, role, refreshConfig }: UserConfigProps) => {
  const [userSettings, setUserSettings] = useState({
    enableRegistration: false,
  });
  const [selectedUsers, setSelectedUsers] = useState<Set<string>>(new Set());
  const [batchGroupName, setBatchGroupName] = useState<string>('');
  const [_selectedGroupInDialog, setSelectedGroupInDialog] = useState<string>('');
  // 彈出視窗編輯，刪除內聯編輯狀態
  const [showAddUserForm, setShowAddUserForm] = useState(false);
  const [showChangePasswordForm, setShowChangePasswordForm] = useState(false);
  const [newUser, setNewUser] = useState({
    username: '',
    password: '',
  });
  const [changePasswordUser, setChangePasswordUser] = useState({
    username: '',
    password: '',
  });

  // 當前登入帳號
  const currentUsername = getAuthInfoFromBrowserCookie()?.username || null;

  // 注：分類設定不依賴儲存型別禁用邏輯

  // 注：分類設定不依賴儲存型別禁用邏輯

  useEffect(() => {
    if (config?.UserConfig) {
      setUserSettings({
        enableRegistration: config.UserConfig.AllowRegister,
      });
    }
  }, [config]);

  // 切換允許註冊設定
  const toggleAllowRegister = async (value: boolean) => {
    try {
      // 先更新本地 UI
      setUserSettings((prev) => ({ ...prev, enableRegistration: value }));

      const res = await fetch('/api/admin/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'setAllowRegister',
          allowRegister: value,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `操作失敗: ${res.status}`);
      }

      await refreshConfig();
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失敗');
      // revert toggle UI
      setUserSettings((prev) => ({ ...prev, enableRegistration: !value }));
    }
  };

  const handleBanUser = async (uname: string) => {
    await handleUserAction('ban', uname);
  };

  const handleUnbanUser = async (uname: string) => {
    await handleUserAction('unban', uname);
  };

  const handleSetAdmin = async (uname: string) => {
    await handleUserAction('setAdmin', uname);
  };

  const handleRemoveAdmin = async (uname: string) => {
    await handleUserAction('cancelAdmin', uname);
  };

  const handleAddUser = async () => {
    if (!newUser.username || !newUser.password) return;
    await handleUserAction('add', newUser.username, newUser.password);
    setNewUser({ username: '', password: '' });
    setShowAddUserForm(false);
  };

  const handleChangePassword = async () => {
    if (!changePasswordUser.username || !changePasswordUser.password) return;
    await handleUserAction(
      'changePassword',
      changePasswordUser.username,
      changePasswordUser.password
    );
    setChangePasswordUser({ username: '', password: '' });
    setShowChangePasswordForm(false);
  };

  const handleShowChangePasswordForm = (username: string) => {
    setChangePasswordUser({ username, password: '' });
    setShowChangePasswordForm(true);
    setShowAddUserForm(false); // 關閉新增使用者表單
  };

  const handleDeleteUser = async (username: string) => {
    const { isConfirmed } = await Swal.fire({
      title: '確認刪除使用者',
      text: `刪除使用者 ${username} 將同時刪除其搜尋紀錄、播放紀錄和收藏，此操作不可恢復！`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '確認刪除',
      cancelButtonText: '取消',
      confirmButtonColor: '#dc2626',
    });

    if (!isConfirmed) return;

    await handleUserAction('deleteUser', username);
  };

  // 選中/全選
  const toggleSelectUser = (username: string) => {
    const next = new Set(selectedUsers);
    if (next.has(username)) next.delete(username);
    else next.add(username);
    setSelectedUsers(next);
  };
  const toggleSelectAllUsers = () => {
    const all = config?.UserConfig.Users ?? [];
    if (selectedUsers.size === all.length) setSelectedUsers(new Set());
    else setSelectedUsers(new Set(all.map(u => u.username)));
  };

  // 批次分組與移出組
  const _openGroupPicker = async () => { /* replaced by inline chips */ };

  const createGroupPrompt = async () => {
    const allSources = config?.SourceConfig || [];
    const sourceListHtml = `
      <div style="text-align:left;max-height:260px;overflow:auto;border:1px solid var(--swal2-border,#e5e7eb);border-radius:8px;padding:8px;margin-top:8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px">
        ${allSources
          .map(
            (s) => `
            <label style="display:flex;align-items:center;gap:8px;padding:8px;border:1px solid #e5e7eb;border-radius:8px;background:#fafafa;cursor:pointer">
              <input type="checkbox" name="groupSources" value="${s.key}" />
              <span style="font-size:13px"><strong>${s.name || s.key}</strong> <span style="opacity:.7">(${s.key})</span></span>
            </label>`
          )
          .join('')}
      </div>`;

    const { value, isConfirmed } = await Swal.fire({
      title: '新建分組',
      width: '800px',
      html:
        '<input id="swal-input-group-name" class="swal2-input" placeholder="分組名稱" style="width: 100%; max-width: 400px; margin: 0 auto;" />' +
        '<div style="text-align:left;margin-top:6px;font-size:12px;opacity:.8;display:flex;align-items:center;gap:10px">' +
        '<span>選擇該分組可使用的影片源</span>' +
        '<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px">' +
        '<input id="swal-group-select-all" type="checkbox" /> 全選' +
        '</label>' +
        '</div>' +
        sourceListHtml,
      didOpen: (el) => {
        const toggleAll = el.querySelector('#swal-group-select-all') as HTMLInputElement | null;
        const itemNodes = Array.from(el.querySelectorAll('input[name="groupSources"]')) as HTMLInputElement[];
        if (toggleAll) {
          toggleAll.addEventListener('change', () => {
            itemNodes.forEach((n) => {
              n.checked = toggleAll.checked;
            });
          });
        }
      },
      focusConfirm: false,
      showCancelButton: true,
      confirmButtonText: '建立',
      cancelButtonText: '取消',
      preConfirm: () => {
        const nameEl = document.getElementById('swal-input-group-name') as HTMLInputElement | null;
        const name = nameEl?.value?.trim();
        if (!name) {
          Swal.showValidationMessage('分組名稱不能為空');
          return null as unknown as { name: string; sourceKeys: string[] };
        }
        const checked = Array.from(
          document.querySelectorAll('input[name="groupSources"]:checked')
        ) as HTMLInputElement[];
        const sourceKeys = checked.map((c) => c.value);
        return { name, sourceKeys };
      },
    });
    if (!isConfirmed || !value) return;
    const { name, sourceKeys } = value as { name: string; sourceKeys: string[] };
    try {
      const resp = await fetch('/api/admin/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', name, sourceKeys }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || '建立分組失敗');
      }
      await refreshConfig();
      setBatchGroupName(name);
      showSuccess('分組已建立');
    } catch (err) {
      showError(err instanceof Error ? err.message : '建立分組失敗');
    }
  };

  const performBatchAssignGroup = async (groupName: string) => {
    if (selectedUsers.size === 0) {
      showError('請先選擇要分配的使用者');
      return;
    }
    
    try {
      const resp = await fetch('/api/admin/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assignUsers', name: groupName, users: Array.from(selectedUsers) }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || '批次分組失敗');
      }
      setSelectedUsers(new Set());
      setBatchGroupName('');
      await refreshConfig();
      showSuccess('批次分組成功');
    } catch (err) {
      showError(err instanceof Error ? err.message : '批次分組失敗');
    }
  };
  const handleBatchRemoveGroup = async () => {
    if (selectedUsers.size === 0) return;
    try {
      const resp = await fetch('/api/admin/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'removeUsers', users: Array.from(selectedUsers) }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || '批次移出失敗');
      }
      setSelectedUsers(new Set());
      await refreshConfig();
      showSuccess('已將所選使用者移出分組');
    } catch (err) {
      showError(err instanceof Error ? err.message : '批次移出失敗');
    }
  };

  // 組管理：刪除/進入編輯/儲存編輯
  const callGroupApi = async (body: Record<string, any>) => {
    try {
      const resp = await fetch('/api/admin/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `操作失敗: ${resp.status}`);
      }
      await refreshConfig();
      showSuccess('已儲存');
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失敗');
      throw err;
    }
  };

  const handleDeleteGroup = async (name: string) => {
    const { isConfirmed } = await Swal.fire({
      title: '確認刪除分組',
      text: `刪除分組 ${name} 後，該分組下的使用者不會再受限於此分組的影片源。`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '確認刪除',
      cancelButtonText: '取消',
      confirmButtonColor: '#dc2626',
    });
    if (!isConfirmed) return;
    await callGroupApi({ action: 'delete', name });
    if (batchGroupName === name) setBatchGroupName('');
  };

  const openGroupManagementDialog = async () => {
    const groups = config?.UserConfig?.Groups || [];
    setSelectedGroupInDialog(''); // 重置選中狀態
    
    await Swal.fire({
      title: '分組管理',
      html: `
        <div class="text-left">
          <div class="mb-4">
            <h4 class="text-sm font-medium text-gray-700 mb-2">已建立的分組</h4>
            <div class="grid gap-3" style="grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));">
              ${groups.map(g => `
                <div 
                  onclick="window.selectGroupInDialog('${g.name}')"
                  class="p-3 rounded-lg border cursor-pointer transition-colors hover:shadow-sm"
                  style="background-color: var(--selected-group-bg, #f9fafb); border-color: var(--selected-group-border, #e5e7eb);"
                  id="group-card-${g.name}"
                >
                  <div class="flex items-center justify-between gap-2 mb-2">
                    <span class="text-sm font-medium text-gray-800">${g.name}</span>
                    <div class="flex items-center gap-2">
                      <span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                        ${g.sourceKeys?.length || 0} 源
                      </span>
                    </div>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    ${(g.sourceKeys || []).map(k => `
                      <span class="px-2 py-1 text-xs rounded border bg-gray-50 border-gray-300 text-gray-700">
                        ${k}
                      </span>
                    `).join('')}
                    ${(!g.sourceKeys || g.sourceKeys.length === 0) ? '<span class="text-xs text-gray-500">未設定源</span>' : ''}
                  </div>
                </div>
              `).join('')}
              ${groups.length === 0 ? '<div class="col-span-full text-center text-gray-500 py-4">暫無分組</div>' : ''}
            </div>
          </div>
          <div class="mt-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
            <div class="text-sm text-blue-800">
              已選中 ${selectedUsers.size} 個使用者，選擇分組和使用者後可進行分配操作
            </div>
          </div>
        </div>
      `,
      width: '800px',
      showConfirmButton: false,
      showCancelButton: false,
      showCloseButton: true,
      footer: `
        <div class="flex items-center justify-between w-full">
          <div class="text-sm text-gray-600">
            <span id="selected-group-text">請選擇分組</span>
          </div>
          <div class="flex gap-2">
            <button 
              id="edit-group-btn" 
              class="px-3 py-1 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
              disabled
            >
              編輯
            </button>
            <button 
              id="assign-group-btn" 
              class="px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
              disabled
            >
              分配
            </button>
            <button 
              id="delete-group-btn" 
              class="px-3 py-1 bg-red-600 text-white rounded hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
              disabled
            >
              刪除
            </button>
          </div>
        </div>
      `,
      didOpen: () => {
        // 新增全域性函式供按鈕呼叫
        (window as any).selectGroupInDialog = (groupName: string) => {
          setSelectedGroupInDialog(groupName);
          (window as any).currentSelectedGroup = groupName; // 設定全域性變數
          
          // 更新UI
          groups.forEach(g => {
            const card = document.getElementById(`group-card-${g.name}`);
            if (card) {
              if (g.name === groupName) {
                card.style.setProperty('--selected-group-bg', '#dcfce7');
                card.style.setProperty('--selected-group-border', '#16a34a');
              } else {
                card.style.setProperty('--selected-group-bg', '#f9fafb');
                card.style.setProperty('--selected-group-border', '#e5e7eb');
              }
            }
          });
          
          // 更新文字和按鈕狀態
          const selectedText = document.getElementById('selected-group-text');
          const editBtn = document.getElementById('edit-group-btn') as HTMLButtonElement;
          const assignBtn = document.getElementById('assign-group-btn') as HTMLButtonElement;
          const deleteBtn = document.getElementById('delete-group-btn') as HTMLButtonElement;
          
          if (selectedText) selectedText.textContent = `已選擇: ${groupName}`;
          if (editBtn) editBtn.disabled = false;
          if (assignBtn) assignBtn.disabled = selectedUsers.size === 0;
          if (deleteBtn) deleteBtn.disabled = false;
        };
        
        (window as any).editSelectedGroup = async () => {
          const groupName = (window as any).currentSelectedGroup;
          if (!groupName) return;
          const group = groups.find(g => g.name === groupName);
          if (group) {
            await openEditGroupDialog(groupName, group.sourceKeys || []);
            // 編輯完成後重新開啟分組管理彈出視窗
            openGroupManagementDialog();
          }
        };
        
        (window as any).assignToSelectedGroup = async () => {
          const groupName = (window as any).currentSelectedGroup;
          if (!groupName) return;
          await performBatchAssignGroup(groupName);
        };
        
        (window as any).deleteSelectedGroup = async () => {
          const groupName = (window as any).currentSelectedGroup;
          if (!groupName) return;
          await handleDeleteGroup(groupName);
        };
        
        // 繫結按鈕事件
        setTimeout(() => {
          const editBtn = document.getElementById('edit-group-btn');
          const assignBtn = document.getElementById('assign-group-btn');
          const deleteBtn = document.getElementById('delete-group-btn');
          
          if (editBtn) editBtn.onclick = () => (window as any).editSelectedGroup();
          if (assignBtn) assignBtn.onclick = () => (window as any).assignToSelectedGroup();
          if (deleteBtn) deleteBtn.onclick = () => (window as any).deleteSelectedGroup();
        }, 100);
      }
    });
  };

  const openEditGroupDialog = async (groupName: string, currentKeys: string[]) => {
    const allSources = config?.SourceConfig || [];
    const sourceListHtml = `
      <div style="text-align:left;max-height:260px;overflow:auto;border:1px solid var(--swal2-border,#e5e7eb);border-radius:8px;padding:8px;margin-top:8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px">
        ${allSources
          .map(
            (s) => `
            <label style="display:flex;align-items:center;gap:8px;padding:8px;border:1px solid #e5e7eb;border-radius:8px;background:#fafafa;cursor:pointer">\n              <input type="checkbox" name="editGroupSources" value="${s.key}" ${currentKeys?.includes(s.key) ? 'checked' : ''}/>\n              <span style="font-size:13px"><strong>${s.name || s.key}</strong> <span style="opacity:.7">(${s.key})</span></span>\n            </label>`
          )
          .join('')}
      </div>`;

    const { value, isConfirmed } = await Swal.fire({
      title: '編輯分組',
      width: '800px',
      html:
        `<input id="swal-edit-group-name" class="swal2-input" placeholder="分組名稱" value="${groupName}" style="width: 100%; max-width: 400px; margin: 0 auto;" />` +
        '<div style="text-align:left;margin-top:6px;font-size:12px;opacity:.8;display:flex;align-items:center;gap:10px">' +
        '<span>設定該分組可使用的影片源</span>' +
        '<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px">' +
        '<input id="swal-edit-group-select-all" type="checkbox" /> 全選' +
        '</label>' +
        '</div>' +
        sourceListHtml,
      focusConfirm: false,
      showCancelButton: true,
      confirmButtonText: '儲存',
      cancelButtonText: '取消',
      didOpen: (el) => {
        const toggleAll = el.querySelector('#swal-edit-group-select-all') as HTMLInputElement | null;
        const itemNodes = Array.from(el.querySelectorAll('input[name="editGroupSources"]')) as HTMLInputElement[];
        if (toggleAll) {
          toggleAll.addEventListener('change', () => {
            itemNodes.forEach((n) => {
              n.checked = toggleAll.checked;
            });
          });
        }
      },
      preConfirm: () => {
        const nameEl = document.getElementById('swal-edit-group-name') as HTMLInputElement | null;
        const name = nameEl?.value?.trim();
        if (!name) {
          Swal.showValidationMessage('分組名稱不能為空');
          return null as unknown as { name: string; sourceKeys: string[] };
        }
        const checked = Array.from(
          document.querySelectorAll('input[name="editGroupSources"]:checked')
        ) as HTMLInputElement[];
        const sourceKeys = checked.map((c) => c.value);
        return { name, sourceKeys };
      },
    });
    if (!isConfirmed || !value) return;
    const { name, sourceKeys } = value as { name: string; sourceKeys: string[] };
    if (name !== groupName) {
      await callGroupApi({ action: 'rename', name: groupName, newName: name });
    }
    await callGroupApi({ action: 'setSources', name, sourceKeys });
    if (batchGroupName === groupName) setBatchGroupName(name);
  };

  // 通用請求函式
  const handleUserAction = async (
    action:
      | 'add'
      | 'ban'
      | 'unban'
      | 'setAdmin'
      | 'cancelAdmin'
      | 'changePassword'
      | 'deleteUser',
    targetUsername: string,
    targetPassword?: string
  ) => {
    try {
      const res = await fetch('/api/admin/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetUsername,
          ...(targetPassword ? { targetPassword } : {}),
          action,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `操作失敗: ${res.status}`);
      }

      // 成功後重新整理設定（無需整頁重新整理）
      await refreshConfig();
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失敗');
    }
  };

  if (!config) {
    return (
      <div className='text-center text-gray-500 dark:text-gray-400'>
        載入中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      
      {/* 使用者統計 */}
      <div>
        <h4 className='text-sm font-medium text-gray-700 dark:text-gray-300 mb-3'>
          使用者統計
        </h4>
        <div className='p-4 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-800'>
          <div className='text-2xl font-bold text-green-800 dark:text-green-300'>
            {config.UserConfig.Users.length}
          </div>
          <div className='text-sm text-green-600 dark:text-green-400'>
            總使用者數
          </div>
        </div>
      </div>

      {/* 註冊設定 */}
      <div>
        <h4 className='text-sm font-medium text-gray-700 dark:text-gray-300 mb-3'>
          註冊設定
        </h4>
        <div className='flex items-center justify-between'>
          <label className='text-gray-700 dark:text-gray-300'>
            允許新使用者註冊
          </label>
          <button
            onClick={() => toggleAllowRegister(!userSettings.enableRegistration)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2 ${userSettings.enableRegistration
              ? 'bg-green-600'
              : 'bg-gray-200 dark:bg-gray-700'
              }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${userSettings.enableRegistration
                ? 'translate-x-6'
                : 'translate-x-1'
                }`}
            />
          </button>
        </div>
      </div>

      {/* 使用者列表 */}
      <div>
        <div className='flex items-center justify-between mb-3'>
          <h4 className='text-sm font-medium text-gray-700 dark:text-gray-300'>
            使用者列表
          </h4>
          <button
            onClick={() => {
              setShowAddUserForm(!showAddUserForm);
              if (showChangePasswordForm) {
                setShowChangePasswordForm(false);
                setChangePasswordUser({ username: '', password: '' });
              }
            }}
            className='px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg transition-colors'
          >
            {showAddUserForm ? '取消' : '新增使用者'}
          </button>
        </div>

        {/* 批次分組工具欄（移動到使用者列表標題下方） */}
        <div className='p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-700 mb-4'>
          <div className='flex flex-col sm:flex-row items-start sm:items-center gap-3 justify-between'>
            <label className='flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300'>
              <input
                type='checkbox'
                checked={selectedUsers.size === (config?.UserConfig.Users.length || 0) && (config?.UserConfig.Users.length || 0) > 0}
                onChange={toggleSelectAllUsers}
                className='w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600'
              />
              全選 ({selectedUsers.size}/{config?.UserConfig.Users.length || 0})
            </label>
            <div className='flex items-center gap-2'>
              <button
                onClick={createGroupPrompt}
                className='px-3 py-1 bg-purple-600 hover:bg-purple-700 text-white text-sm rounded-lg transition-colors'
              >
                新建分組
              </button>
              <button
                onClick={openGroupManagementDialog}
                className='px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-lg transition-colors'
              >
                編輯分組
              </button>
              <button
                onClick={handleBatchRemoveGroup}
                disabled={selectedUsers.size === 0}
                className='px-3 py-1 bg-gray-600 hover:bg-gray-700 disabled:bg-gray-400 text-white text-sm rounded-lg transition-colors'
              >
                移出分組
              </button>
            </div>
          </div>
        </div>

        {/* 新增使用者表單 */}
        {showAddUserForm && (
          <div className='mb-4 p-4 bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-700'>
            <div className='flex flex-col sm:flex-row gap-4 sm:gap-3'>
              <input
                type='text'
                placeholder='帳號'
                value={newUser.username}
                onChange={(e) =>
                  setNewUser((prev) => ({ ...prev, username: e.target.value }))
                }
                className='flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent'
              />
              <input
                type='password'
                placeholder='密碼'
                value={newUser.password}
                onChange={(e) =>
                  setNewUser((prev) => ({ ...prev, password: e.target.value }))
                }
                className='flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent'
              />
              <button
                onClick={handleAddUser}
                disabled={!newUser.username || !newUser.password}
                className='w-full sm:w-auto px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white rounded-lg transition-colors'
              >
                新增
              </button>
            </div>
          </div>
        )}

        {/* 修改密碼錶單 */}
        {showChangePasswordForm && (
          <div className='mb-4 p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-700'>
            <h5 className='text-sm font-medium text-blue-800 dark:text-blue-300 mb-3'>
              修改使用者密碼
            </h5>
            <div className='flex flex-col sm:flex-row gap-4 sm:gap-3'>
              <input
                type='text'
                placeholder='帳號'
                value={changePasswordUser.username}
                disabled
                className='flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 cursor-not-allowed'
              />
              <input
                type='password'
                placeholder='新密碼'
                value={changePasswordUser.password}
                onChange={(e) =>
                  setChangePasswordUser((prev) => ({
                    ...prev,
                    password: e.target.value,
                  }))
                }
                className='flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent'
              />
              <button
                onClick={handleChangePassword}
                disabled={!changePasswordUser.password}
                className='w-full sm:w-auto px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white rounded-lg transition-colors'
              >
                修改密碼
              </button>
              <button
                onClick={() => {
                  setShowChangePasswordForm(false);
                  setChangePasswordUser({ username: '', password: '' });
                }}
                className='w-full sm:w-auto px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors'
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* 使用者列表 */}
        <div className='border border-gray-200 dark:border-gray-700 rounded-lg max-h-[28rem] overflow-y-auto overflow-x-auto'>
          <table className='min-w-full divide-y divide-gray-200 dark:divide-gray-700'>
            <thead className='bg-gray-50 dark:bg-gray-900'>
              <tr>
              <th className='w-8' />
                <th
                  scope='col'
                  className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'
                >
                  帳號
                </th>
                <th
                  scope='col'
                  className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'
                >
                  角色
                </th>
              <th
                scope='col'
                className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'
              >
                分組
              </th>
              <th
                scope='col'
                className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'
              >
                最後線上
              </th>
                <th
                  scope='col'
                  className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'
                >
                  狀態
                </th>
                <th
                  scope='col'
                  className='px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'
                >
                  操作
                </th>
              </tr>
            </thead>
            {/* 按規則排序使用者：自己 -> 站長(若非自己) -> 管理員 -> 其他 */}
            {(() => {
              const sortedUsers = [...config.UserConfig.Users].sort((a, b) => {
                type UserInfo = (typeof config.UserConfig.Users)[number];
                const priority = (u: UserInfo) => {
                  if (u.username === currentUsername) return 0;
                  if (u.role === 'owner') return 1;
                  if (u.role === 'admin') return 2;
                  return 3;
                };
                return priority(a) - priority(b);
              });
              return (
                <tbody className='divide-y divide-gray-200 dark:divide-gray-700'>
                  {sortedUsers.map((user) => {
                    // 修改密碼許可權：站長可修改管理員和普通使用者密碼，管理員可修改普通使用者和自己的密碼，但任何人都不能修改站長密碼
                    const canChangePassword =
                      user.role !== 'owner' && // 不能修改站長密碼
                      (role === 'owner' || // 站長可以修改管理員和普通使用者密碼
                        (role === 'admin' &&
                          (user.role === 'user' ||
                            user.username === currentUsername))); // 管理員可以修改普通使用者和自己的密碼

                    // 刪除使用者許可權：站長可刪除除自己外的所有使用者，管理員僅可刪除普通使用者
                    const canDeleteUser =
                      user.username !== currentUsername &&
                      (role === 'owner' || // 站長可以刪除除自己外的所有使用者
                        (role === 'admin' && user.role === 'user')); // 管理員僅可刪除普通使用者

                    // 其他操作許可權：不能操作自己，站長可操作所有使用者，管理員可操作普通使用者
                    const canOperate =
                      user.username !== currentUsername &&
                      (role === 'owner' ||
                        (role === 'admin' && user.role === 'user'));
                    return (
                      <tr
                        key={user.username}
                        className='hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors'
                      >
                        <td className='px-2 py-4'>
                          <input
                            type='checkbox'
                            checked={selectedUsers.has(user.username)}
                            onChange={() => toggleSelectUser(user.username)}
                            className='w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600'
                          />
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900 dark:text-gray-100'>
                          {user.username}
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap'>
                          <span
                            className={`px-2 py-1 text-xs rounded-full ${user.role === 'owner'
                              ? 'bg-yellow-100 dark:bg-yellow-900/20 text-yellow-800 dark:text-yellow-300'
                              : user.role === 'admin'
                                ? 'bg-purple-100 dark:bg-purple-900/20 text-purple-800 dark:text-purple-300'
                                : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                              }`}
                          >
                            {user.role === 'owner'
                              ? '站長'
                              : user.role === 'admin'
                                ? '管理員'
                                : '普通使用者'}
                          </span>
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100'>
                          {user.group || '-'}
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100'>
                          {user.lastOnline
                            ? new Date(user.lastOnline).toLocaleString('zh-TW', { hour12: false })
                            : '-'}
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap'>
                          <span
                            className={`px-2 py-1 text-xs rounded-full ${!user.banned
                              ? 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-300'
                              : 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-300'
                              }`}
                          >
                            {!user.banned ? '正常' : '已封禁'}
                          </span>
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2'>
                          {/* 修改密碼按鈕 */}
                          {canChangePassword && (
                            <button
                              onClick={() =>
                                handleShowChangePasswordForm(user.username)
                              }
                              className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800 hover:bg-blue-200 dark:bg-blue-900/40 dark:hover:bg-blue-900/60 dark:text-blue-200 transition-colors'
                            >
                              修改密碼
                            </button>
                          )}
                          {canOperate && (
                            <>
                              {/* 其他操作按鈕 */}
                              {user.role === 'user' && (
                                <button
                                  onClick={() => handleSetAdmin(user.username)}
                                  className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-purple-100 text-purple-800 hover:bg-purple-200 dark:bg-purple-900/40 dark:hover:bg-purple-900/60 dark:text-purple-200 transition-colors'
                                >
                                  設為管理
                                </button>
                              )}
                              {user.role === 'admin' && (
                                <button
                                  onClick={() =>
                                    handleRemoveAdmin(user.username)
                                  }
                                  className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-700/40 dark:hover:bg-gray-700/60 dark:text-gray-200 transition-colors'
                                >
                                  取消管理
                                </button>
                              )}
                              {user.role !== 'owner' &&
                                (!user.banned ? (
                                  <button
                                    onClick={() => handleBanUser(user.username)}
                                    className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-red-100 text-red-800 hover:bg-red-200 dark:bg-red-900/40 dark:hover:bg-red-900/60 dark:text-red-300 transition-colors'
                                  >
                                    封禁
                                  </button>
                                ) : (
                                  <button
                                    onClick={() =>
                                      handleUnbanUser(user.username)
                                    }
                                    className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-green-100 text-green-800 hover:bg-green-200 dark:bg-green-900/40 dark:hover:bg-green-900/60 dark:text-green-300 transition-colors'
                                  >
                                    解封
                                  </button>
                                ))}
                            </>
                          )}
                          {/* 刪除使用者按鈕 - 放在最後，使用更明顯的紅色樣式 */}
                          {canDeleteUser && (
                            <button
                              onClick={() => handleDeleteUser(user.username)}
                              className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-red-600 text-white hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-700 transition-colors'
                            >
                              刪除使用者
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })()}
          </table>
        </div>
      </div>
    </div>
  );
};

// 影片源設定元件
const VideoSourceConfig = ({
  config,
  refreshConfig,
}: {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
}) => {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [orderChanged, setOrderChanged] = useState(false);
  const [newSource, setNewSource] = useState<DataSource>({
    name: '',
    key: '',
    api: '',
    detail: '',
    disabled: false,
    from: 'config',
  });
  
  // 批次操作相關狀態
  const [selectedSources, setSelectedSources] = useState<Set<string>>(new Set());

  // dnd-kit 感測器
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5, // 輕微位移即可觸發
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150, // 長按 150ms 後觸發，避免與滾動衝突
        tolerance: 5,
      },
    })
  );

  // 初始化
  useEffect(() => {
    if (config?.SourceConfig) {
      setSources(config.SourceConfig);
      // 進入時重置 orderChanged
      setOrderChanged(false);
    }
  }, [config]);

  // 通用 API 請求
  const callSourceApi = async (body: Record<string, any>) => {
    try {
      const resp = await fetch('/api/admin/source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `操作失敗: ${resp.status}`);
      }

      // 成功後重新整理設定
      await refreshConfig();
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失敗');
      throw err; // 向上丟擲方便呼叫處判斷
    }
  };

  const handleToggleEnable = (key: string) => {
    const target = sources.find((s) => s.key === key);
    if (!target) return;
    const action = target.disabled ? 'enable' : 'disable';
    callSourceApi({ action, key }).catch(() => {
      console.error('操作失敗', action, key);
    });
  };

  const handleDelete = (key: string) => {
    callSourceApi({ action: 'delete', key }).catch(() => {
      console.error('操作失敗', 'delete', key);
    });
  };

  const handleAddSource = () => {
    if (!newSource.name || !newSource.key || !newSource.api) return;
    callSourceApi({
      action: 'add',
      key: newSource.key,
      name: newSource.name,
      api: newSource.api,
      detail: newSource.detail,
    })
      .then(() => {
        setNewSource({
          name: '',
          key: '',
          api: '',
          detail: '',
          disabled: false,
          from: 'custom',
        });
        setShowAddForm(false);
      })
      .catch(() => {
        console.error('操作失敗', 'add', newSource);
      });
  };

  const handleDragEnd = (event: any) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sources.findIndex((s) => s.key === active.id);
    const newIndex = sources.findIndex((s) => s.key === over.id);
    setSources((prev) => arrayMove(prev, oldIndex, newIndex));
    setOrderChanged(true);
  };

  const handleSaveOrder = () => {
    const order = sources.map((s) => s.key);
    callSourceApi({ action: 'sort', order })
      .then(() => {
        setOrderChanged(false);
      })
      .catch(() => {
        console.error('操作失敗', 'sort', order);
      });
  };

  // 分組管理功能已遷移至“使用者設定”模組，此處不再提供

  // 批次操作相關函式

  const toggleSelectAll = () => {
    if (selectedSources.size === sources.length) {
      setSelectedSources(new Set());
    } else {
      setSelectedSources(new Set(sources.map(s => s.key)));
    }
  };

  const toggleSelectSource = (key: string) => {
    const newSelected = new Set(selectedSources);
    if (newSelected.has(key)) {
      newSelected.delete(key);
    } else {
      newSelected.add(key);
    }
    setSelectedSources(newSelected);
  };

  const handleBatchDisable = async () => {
    if (selectedSources.size === 0) return;
    
    const { isConfirmed } = await Swal.fire({
      title: '確認批次禁用',
      text: `確定要禁用選中的 ${selectedSources.size} 個影片源嗎？`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '確認禁用',
      cancelButtonText: '取消',
      confirmButtonColor: '#dc2626',
    });

    if (!isConfirmed) return;

    try {
      await callSourceApi({ 
        action: 'batchDisable', 
        keys: Array.from(selectedSources) 
      });
    } catch (err) {
      console.error('批次禁用失敗', err);
    }
  };

  const handleBatchEnable = async () => {
    if (selectedSources.size === 0) return;
    
    const { isConfirmed } = await Swal.fire({
      title: '確認批次啟用',
      text: `確定要啟用選中的 ${selectedSources.size} 個影片源嗎？`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '確認啟用',
      cancelButtonText: '取消',
      confirmButtonColor: '#16a34a',
    });

    if (!isConfirmed) return;

    try {
      await callSourceApi({ 
        action: 'batchEnable', 
        keys: Array.from(selectedSources) 
      });
      // 批次啟用後保持選中狀態，不清除
    } catch (err) {
      console.error('批次啟用失敗', err);
    }
  };

  const handleBatchDelete = async () => {
    if (selectedSources.size === 0) return;
    
    // 檢查是否有不可刪除的源
    const deletableSources = sources.filter(s => 
      selectedSources.has(s.key) && s.from !== 'config'
    );
    const nonDeletableCount = selectedSources.size - deletableSources.length;
    
    let confirmText = `確定要刪除選中的 ${deletableSources.length} 個自定義影片源嗎？`;
    if (nonDeletableCount > 0) {
      confirmText += `\n注意：有 ${nonDeletableCount} 個系統預設源無法刪除，將被跳過。`;
    }
    
    const { isConfirmed } = await Swal.fire({
      title: '確認批次刪除',
      text: confirmText,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '確認刪除',
      cancelButtonText: '取消',
      confirmButtonColor: '#dc2626',
    });

    if (!isConfirmed) return;

    try {
      await callSourceApi({ 
        action: 'batchDelete', 
        keys: deletableSources.map(s => s.key) 
      });
      setSelectedSources(new Set());
    } catch (err) {
      console.error('批次刪除失敗', err);
    }
  };

  // 可拖拽行封裝 (dnd-kit)
  const DraggableRow = ({ source }: { source: DataSource }) => {
    const { attributes, listeners, setNodeRef, transform, transition } =
      useSortable({ id: source.key });

    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
    } as React.CSSProperties;

    return (
      <tr
        ref={setNodeRef}
        style={style}
        className='hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors select-none'
      >
        {/* 拖拽手柄 */}
        <td
          className='px-2 py-4 cursor-grab text-gray-400'
          style={{ touchAction: 'none' }}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={16} />
        </td>
        
        {/* 核取方塊列 */}
        <td className='px-2 py-4'>
          <input
            type='checkbox'
            checked={selectedSources.has(source.key)}
            onChange={() => toggleSelectSource(source.key)}
            className='w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600'
          />
        </td>
        <td className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100'>
          {source.name}
        </td>
        <td className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100'>
          {source.key}
        </td>
        <td
          className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100 max-w-[12rem] truncate'
          title={source.api}
        >
          {source.api}
        </td>
        <td
          className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100 max-w-[8rem] truncate'
          title={source.detail || '-'}
        >
          {source.detail || '-'}
        </td>
        <td className='px-6 py-4 whitespace-nowrap max-w-[1rem]'>
          <span
            className={`px-2 py-1 text-xs rounded-full ${!source.disabled
              ? 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-300'
              : 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-300'
              }`}
          >
            {!source.disabled ? '啟用中' : '已禁用'}
          </span>
        </td>
        <td className='px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2'>
          <button
            onClick={() => handleToggleEnable(source.key)}
            className={`inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium ${!source.disabled
              ? 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/60'
              : 'bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-300 hover:bg-green-200 dark:hover:bg-green-900/60'
              } transition-colors`}
          >
            {!source.disabled ? '禁用' : '啟用'}
          </button>
          {source.from !== 'config' && (
            <button
              onClick={() => handleDelete(source.key)}
              className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-700/40 dark:hover:bg-gray-700/60 dark:text-gray-200 transition-colors'
            >
              刪除
            </button>
          )}
        </td>
      </tr>
    );
  };

  if (!config) {
    return (
      <div className='text-center text-gray-500 dark:text-gray-400'>
        載入中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      {/* 分組管理功能移除：請在“使用者設定”中進行分組與分配 */}
      {/* 新增影片源表單 */}
      <div className='flex items-center justify-between'>
        <h4 className='text-sm font-medium text-gray-700 dark:text-gray-300'>
          影片源列表
        </h4>
        <button
          onClick={() => setShowAddForm(!showAddForm)}
          className='px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg transition-colors'
        >
          {showAddForm ? '取消' : '新增影片源'}
        </button>
      </div>

      {/* 批次操作工具欄 */}
      {sources.length > 0 && (
        <div className='p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-700 mb-4'>
          <div className='flex flex-col sm:flex-row items-start sm:items-center gap-3 justify-between'>
            <div className='flex items-center gap-2'>
              <label className='flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300'>
                <input
                  type='checkbox'
                  checked={selectedSources.size === sources.length && sources.length > 0}
                  onChange={toggleSelectAll}
                  className='w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600'
                />
                全選 ({selectedSources.size}/{sources.length})
              </label>
            </div>
            <div className='flex items-center gap-2'>
              <button
                onClick={handleBatchEnable}
                disabled={selectedSources.size === 0}
                className='px-3 py-1 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 disabled:cursor-not-allowed text-white text-sm rounded-lg transition-colors flex items-center gap-1'
              >
                <Check size={14} />
                批次啟用
              </button>
              <button
                onClick={handleBatchDisable}
                disabled={selectedSources.size === 0}
                className='px-3 py-1 bg-red-600 hover:bg-red-700 disabled:bg-gray-400 disabled:cursor-not-allowed text-white text-sm rounded-lg transition-colors flex items-center gap-1'
              >
                <ChevronDown size={14} />
                批次禁用
              </button>
              <button
                onClick={handleBatchDelete}
                disabled={selectedSources.size === 0}
                className='px-3 py-1 bg-gray-600 hover:bg-gray-700 disabled:bg-gray-400 disabled:cursor-not-allowed text-white text-sm rounded-lg transition-colors flex items-center gap-1'
              >
                <FileText size={14} />
                批次刪除
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddForm && (
        <div className='p-4 bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-700 space-y-4'>
          <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
            <input
              type='text'
              placeholder='名稱'
              value={newSource.name}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, name: e.target.value }))
              }
              className='px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
            />
            <input
              type='text'
              placeholder='Key'
              value={newSource.key}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, key: e.target.value }))
              }
              className='px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
            />
            <input
              type='text'
              placeholder='API 地址'
              value={newSource.api}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, api: e.target.value }))
              }
              className='px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
            />
            <input
              type='text'
              placeholder='Detail 地址（選填）'
              value={newSource.detail}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, detail: e.target.value }))
              }
              className='px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
            />
          </div>
          <div className='flex justify-end'>
            <button
              onClick={handleAddSource}
              disabled={!newSource.name || !newSource.key || !newSource.api}
              className='w-full sm:w-auto px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white rounded-lg transition-colors'
            >
              新增
            </button>
          </div>
        </div>
      )}

      {/* 影片源表格 */}
      <div className='border border-gray-200 dark:border-gray-700 rounded-lg max-h-[28rem] overflow-y-auto overflow-x-auto'>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          autoScroll={false}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        >
          <table className='min-w-full divide-y divide-gray-200 dark:divide-gray-700'>
            <thead className='bg-gray-50 dark:bg-gray-900'>
              <tr>
                <th className='w-8' />
                <th className='w-8' />
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  名稱
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  Key
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  API 地址
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  Detail 地址
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  狀態
                </th>
                <th className='px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  操作
                </th>
              </tr>
            </thead>
            <SortableContext
              items={sources.map((s) => s.key)}
              strategy={verticalListSortingStrategy}
            >
              <tbody className='divide-y divide-gray-200 dark:divide-gray-700'>
                {sources.map((source) => (
                  <DraggableRow key={source.key} source={source} />
                ))}
              </tbody>
            </SortableContext>
          </table>
        </DndContext>
      </div>

      {/* 儲存排序按鈕 */}
      {orderChanged && (
        <div className='flex justify-end'>
          <button
            onClick={handleSaveOrder}
            className='px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors'
          >
            儲存排序
          </button>
        </div>
      )}
    </div>
  );
};

// 分類設定元件
const CategoryConfig = ({
  config,
  refreshConfig,
}: {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
}) => {
  const [categories, setCategories] = useState<CustomCategory[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [orderChanged, setOrderChanged] = useState(false);
  const [newCategory, setNewCategory] = useState<CustomCategory>({
    name: '',
    type: 'movie',
    query: '',
    disabled: false,
    from: 'config',
  });

  // 注：本節不再基於儲存型別禁用

  // dnd-kit 感測器
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5, // 輕微位移即可觸發
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150, // 長按 150ms 後觸發，避免與滾動衝突
        tolerance: 5,
      },
    })
  );

  // 初始化
  useEffect(() => {
    if (config?.CustomCategories) {
      setCategories(config.CustomCategories);
      // 進入時重置 orderChanged
      setOrderChanged(false);
    }
  }, [config]);

  // 通用 API 請求
  const callCategoryApi = async (body: Record<string, any>) => {
    try {
      const resp = await fetch('/api/admin/category', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `操作失敗: ${resp.status}`);
      }

      // 成功後重新整理設定
      await refreshConfig();
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失敗');
      throw err; // 向上丟擲方便呼叫處判斷
    }
  };

  const handleToggleEnable = (query: string, type: 'movie' | 'tv') => {
    const target = categories.find((c) => c.query === query && c.type === type);
    if (!target) return;
    const action = target.disabled ? 'enable' : 'disable';
    callCategoryApi({ action, query, type }).catch(() => {
      console.error('操作失敗', action, query, type);
    });
  };

  const handleDelete = (query: string, type: 'movie' | 'tv') => {
    callCategoryApi({ action: 'delete', query, type }).catch(() => {
      console.error('操作失敗', 'delete', query, type);
    });
  };

  const handleAddCategory = () => {
    if (!newCategory.name || !newCategory.query) return;
    callCategoryApi({
      action: 'add',
      name: newCategory.name,
      type: newCategory.type,
      query: newCategory.query,
    })
      .then(() => {
        setNewCategory({
          name: '',
          type: 'movie',
          query: '',
          disabled: false,
          from: 'custom',
        });
        setShowAddForm(false);
      })
      .catch(() => {
        console.error('操作失敗', 'add', newCategory);
      });
  };

  const handleDragEnd = (event: any) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = categories.findIndex(
      (c) => `${c.query}:${c.type}` === active.id
    );
    const newIndex = categories.findIndex(
      (c) => `${c.query}:${c.type}` === over.id
    );
    setCategories((prev) => arrayMove(prev, oldIndex, newIndex));
    setOrderChanged(true);
  };

  const handleSaveOrder = () => {
    const order = categories.map((c) => `${c.query}:${c.type}`);
    callCategoryApi({ action: 'sort', order })
      .then(() => {
        setOrderChanged(false);
      })
      .catch(() => {
        console.error('操作失敗', 'sort', order);
      });
  };

  // 可拖拽行封裝 (dnd-kit)
  const DraggableRow = ({ category }: { category: CustomCategory }) => {
    const { attributes, listeners, setNodeRef, transform, transition } =
      useSortable({ id: `${category.query}:${category.type}` });

    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
    } as React.CSSProperties;

    return (
      <tr
        ref={setNodeRef}
        style={style}
        className='hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors select-none'
      >
        <td
          className="px-2 py-4 cursor-grab text-gray-400"
          style={{ touchAction: 'none' }}
          {...{ ...attributes, ...listeners }}
        >
          <GripVertical size={16} />
        </td>
        <td className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100'>
          {category.name || '-'}
        </td>
        <td className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100'>
          <span
            className={`px-2 py-1 text-xs rounded-full ${category.type === 'movie'
              ? 'bg-blue-100 dark:bg-blue-900/20 text-blue-800 dark:text-blue-300'
              : 'bg-purple-100 dark:bg-purple-900/20 text-purple-800 dark:text-purple-300'
              }`}
          >
            {category.type === 'movie' ? '電影' : '電視劇'}
          </span>
        </td>
        <td
          className='px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100 max-w-[12rem] truncate'
          title={category.query}
        >
          {category.query}
        </td>
        <td className='px-6 py-4 whitespace-nowrap max-w-[1rem]'>
          <span
            className={`px-2 py-1 text-xs rounded-full ${!category.disabled
              ? 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-300'
              : 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-300'
              }`}
          >
            {!category.disabled ? '啟用中' : '已禁用'}
          </span>
        </td>
        <td className='px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2'>
          <button
            onClick={() => handleToggleEnable(category.query, category.type)}
            className={`inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium ${!category.disabled
              ? 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/60'
              : 'bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-300 hover:bg-green-200 dark:hover:bg-green-900/60'
              } transition-colors`}
          >
            {!category.disabled ? '禁用' : '啟用'}
          </button>
          {category.from !== 'config' && (
            <button
              onClick={() => handleDelete(category.query, category.type)}
              className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-700/40 dark:hover:bg-gray-700/60 dark:text-gray-200 transition-colors'
            >
              刪除
            </button>
          )}
        </td>
      </tr>
    );
  };

  if (!config) {
    return (
      <div className='text-center text-gray-500 dark:text-gray-400'>
        載入中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      {/* 新增分類表單 */}
      <div className='flex items-center justify-between'>
        <h4 className='text-sm font-medium text-gray-700 dark:text-gray-300'>
          自定義分類列表
          {false && (
            <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
              (Upstash 環境下請透過設定檔案修改)
            </span>
          )}
        </h4>
            <button
              onClick={() => setShowAddForm(!showAddForm)}
              className='px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg transition-colors'
            >
              {showAddForm ? '取消' : '新增分類'}
            </button>
      </div>

          {showAddForm && (
        <div className='p-4 bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-700 space-y-4'>
          <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
            <input
              type='text'
              placeholder='分類名稱'
              value={newCategory.name}
              onChange={(e) =>
                setNewCategory((prev) => ({ ...prev, name: e.target.value }))
              }
              className='px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
            />
            <select
              value={newCategory.type}
              onChange={(e) =>
                setNewCategory((prev) => ({
                  ...prev,
                  type: e.target.value as 'movie' | 'tv',
                }))
              }
              className='px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
            >
              <option value='movie'>電影</option>
              <option value='tv'>電視劇</option>
            </select>
            <input
              type='text'
              placeholder='搜尋關鍵詞'
              value={newCategory.query}
              onChange={(e) =>
                setNewCategory((prev) => ({ ...prev, query: e.target.value }))
              }
              className='px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
            />
          </div>
          <div className='flex justify-end'>
            <button
              onClick={handleAddCategory}
              disabled={!newCategory.name || !newCategory.query}
              className='w-full sm:w-auto px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white rounded-lg transition-colors'
            >
              新增
            </button>
          </div>
        </div>
      )}

      {/* 分類表格 */}
      <div className='border border-gray-200 dark:border-gray-700 rounded-lg max-h-[28rem] overflow-y-auto overflow-x-auto'>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          autoScroll={false}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        >
          <table className='min-w-full divide-y divide-gray-200 dark:divide-gray-700'>
            <thead className='bg-gray-50 dark:bg-gray-900'>
              <tr>
                <th className='w-8' />
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  分類名稱
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  型別
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  搜尋關鍵詞
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  狀態
                </th>
                <th className='px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider'>
                  操作
                </th>
              </tr>
            </thead>
            <SortableContext
              items={categories.map((c) => `${c.query}:${c.type}`)}
              strategy={verticalListSortingStrategy}
            >
              <tbody className='divide-y divide-gray-200 dark:divide-gray-700'>
                {categories.map((category) => (
                  <DraggableRow
                    key={`${category.query}:${category.type}`}
                    category={category}
                  />
                ))}
              </tbody>
            </SortableContext>
          </table>
        </DndContext>
      </div>

      {/* 儲存排序按鈕 */}
      {orderChanged && (
        <div className='flex justify-end'>
          <button
            onClick={handleSaveOrder}
            className='px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors'
          >
            儲存排序
          </button>
        </div>
      )}
    </div>
  );
};

// 新增設定檔案元件
const ConfigFileComponent = ({ config, refreshConfig }: { config: AdminConfig | null; refreshConfig: () => Promise<void> }) => {
  const [configContent, setConfigContent] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (config?.ConfigFile) {
      try {
        // 解析 JSON 並格式化顯示
        const parsedConfig = JSON.parse(config.ConfigFile);
        setConfigContent(JSON.stringify(parsedConfig, null, 2));
      } catch (e) {
        // 如果解析失敗，直接顯示原始內容
        setConfigContent(config.ConfigFile);
      }
    }
  }, [config]);



  // 儲存設定檔案
  const handleSave = async () => {
    try {
      setSaving(true);
      
      // 驗證並格式化 JSON
      let formattedConfig;
      try {
        const parsedConfig = JSON.parse(configContent);
        formattedConfig = JSON.stringify(parsedConfig, null, 2);
      } catch (e) {
        throw new Error('設定檔案格式錯誤，請檢查 JSON 語法');
      }
      
      const resp = await fetch('/api/admin/config_file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ configFile: formattedConfig }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `儲存失敗: ${resp.status}`);
      }

      showSuccess('設定檔案儲存成功');
      await refreshConfig();
    } catch (err) {
      showError(err instanceof Error ? err.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  };



  if (!config) {
    return (
      <div className='text-center text-gray-500 dark:text-gray-400'>
        載入中...
      </div>
    );
  }

  return (
    <div className='space-y-4'>
      {/* 設定檔案編輯區域 */}
      <div className='space-y-4'>
        <div className='relative'>
          <textarea
            value={configContent}
            onChange={(e) => setConfigContent(e.target.value)}
            rows={20}
            placeholder='請輸入設定檔案內容（JSON 格式）...'
            className='w-full px-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 font-mono text-sm leading-relaxed resize-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200 hover:border-gray-400 dark:hover:border-gray-500'
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono", Menlo, monospace'
            }}
            spellCheck={false}
            data-gramm={false}
          />
        </div>

        <div className='flex items-center justify-between'>
          <div className='text-xs text-gray-500 dark:text-gray-400'>
            支援 JSON 格式，用於設定影片源和自定義分類
          </div>
          <button
            onClick={handleSave}
            disabled={saving}
            className={`px-4 py-2 rounded-lg transition-colors ${saving
              ? 'bg-gray-400 cursor-not-allowed text-white'
              : 'bg-green-600 hover:bg-green-700 text-white'
              }`}
          >
            {saving ? '儲存中…' : '儲存設定檔案'}
          </button>
        </div>
      </div>
    </div>
  );
};
// 訂閱設定元件
const SubscriptionConfig = ({ config, refreshConfig }: { config: AdminConfig | null; refreshConfig: () => Promise<void> }) => {
  const [subscriptionUrl, setSubscriptionUrl] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(false);
  const [updateInterval, setUpdateInterval] = useState(86400); // 預設一天
  const [importMode, setImportMode] = useState<'overwrite' | 'merge'>('merge');
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (config?.SubscriptionConfig) {
      const sub = config.SubscriptionConfig;
      setSubscriptionUrl(sub.subscriptionUrl || '');
      setAutoUpdate(sub.autoUpdate || false);
      setUpdateInterval(sub.updateInterval || 86400);
      setImportMode(sub.importMode || 'merge');
      setLastUpdated(sub.lastUpdated || null);
    }
  }, [config]);

  const handleSave = async () => {
    try {
      setSaving(true);
      const resp = await fetch('/api/admin/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update',
          subscriptionUrl,
          autoUpdate,
          updateInterval,
          importMode,
        }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || '儲存失敗');
      }
      showSuccess('訂閱設定已儲存');
      await refreshConfig();
    } catch (err) {
      showError(err instanceof Error ? err.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async () => {
    try {
      setImporting(true);
      const resp = await fetch('/api/admin/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import',
          subscriptionUrl: subscriptionUrl || undefined,
          importMode,
        }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || '匯入失敗');
      }
      showSuccess('訂閱資料匯入成功');
      await refreshConfig();
    } catch (err) {
      showError(err instanceof Error ? err.message : '匯入失敗');
    } finally {
      setImporting(false);
    }
  };

  const formatTime = (timestamp: number) => {
    return new Date(timestamp * 1000).toLocaleString('zh-TW');
  };

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            訂閱地址 URL
          </label>
          <input
            type="text"
            value={subscriptionUrl}
            onChange={(e) => setSubscriptionUrl(e.target.value)}
            placeholder="https://example.com/subscription.json"
            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            訂閱地址返回的資料應為 JSON 格式，支援 Base58 編碼。
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
              自動更新
            </label>
            <button
              onClick={() => setAutoUpdate(!autoUpdate)}
              className={`relative inline-flex h-6 w-11 items-center rounded-full ${autoUpdate ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-600'}`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${autoUpdate ? 'translate-x-6' : 'translate-x-1'}`}
              />
            </button>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            使用者/管理員登入時檢查更新，若超過更新週期則自動匯入。
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            更新週期（秒）
          </label>
          <input
            type="number"
            value={updateInterval}
            onChange={(e) => setUpdateInterval(Number(e.target.value))}
            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
            min="60"
          />
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            例如：86400 秒 = 1 天
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            匯入模式
          </label>
          <div className="flex space-x-4">
            <label className="inline-flex items-center">
              <input
                type="radio"
                checked={importMode === 'merge'}
                onChange={() => setImportMode('merge')}
                className="form-radio"
              />
              <span className="ml-2">合併（根據key值合併）</span>
            </label>
            <label className="inline-flex items-center">
              <input
                type="radio"
                checked={importMode === 'overwrite'}
                onChange={() => setImportMode('overwrite')}
                className="form-radio"
              />
              <span className="ml-2">覆蓋（清除現有源）</span>
            </label>
          </div>
        </div>

        {lastUpdated && (
          <div className="text-sm text-gray-600 dark:text-gray-400">
            最後更新時間：{formatTime(lastUpdated)}
          </div>
        )}
      </div>

      <div className="flex space-x-4">
        <button
          onClick={handleSave}
          disabled={saving}
          className={`px-4 py-2 rounded-lg transition-colors ${saving
            ? 'bg-gray-400 cursor-not-allowed'
            : 'bg-blue-600 hover:bg-blue-700'
            } text-white`}
        >
          {saving ? '儲存中...' : '儲存設定'}
        </button>
        <button
          onClick={handleImport}
          disabled={importing || !subscriptionUrl}
          className={`px-4 py-2 rounded-lg transition-colors ${importing || !subscriptionUrl
            ? 'bg-gray-400 cursor-not-allowed'
            : 'bg-green-600 hover:bg-green-700'
            } text-white`}
        >
          {importing ? '匯入中...' : '立即匯入'}
        </button>
      </div>
    </div>
  );
};

// 新增站點設定元件
const SiteConfigComponent = ({ config }: { config: AdminConfig | null }) => {
  const [siteSettings, setSiteSettings] = useState<SiteConfig>({
    SiteName: '',
    Announcement: '',
    SearchDownstreamMaxPage: 1,
    SiteInterfaceCacheTime: 7200,
    DoubanProxyType: 'direct',
    DoubanProxy: '',
    DoubanImageProxyType: 'direct',
    DoubanImageProxy: '',
    BangumiProxy: '',
    BangumiImageProxy: '',
    DisableYellowFilter: false,
    TVBoxEnabled: false,
    TVBoxPassword: '',
    DanmakuApiBaseUrl: '',
    PlaybackSaveInterval: PLAYBACK_SAVE_DEFAULT_SECONDS,
  });
  // 儲存狀態
  const [saving, setSaving] = useState(false);
  
  // TVBox 密碼生成
  const generateRandomPassword = () => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    return Array.from({ length: 16 })
      .map(() => alphabet[Math.floor(Math.random() * alphabet.length)])
      .join('');
  };

  // 豆瓣資料來源相關狀態
  const [isDoubanDropdownOpen, setIsDoubanDropdownOpen] = useState(false);
  const [isDoubanImageProxyDropdownOpen, setIsDoubanImageProxyDropdownOpen] =
    useState(false);

  // 豆瓣資料來源選項
  const doubanDataSourceOptions = [
    { value: 'direct', label: '直連（伺服器直接請求豆瓣）' },
    { value: 'cors-proxy-zwei', label: 'Cors Proxy By Zwei' },
    {
      value: 'cmliussss-cdn-tencent',
      label: '豆瓣 CDN By CMLiussss（騰訊雲）',
    },
    { value: 'cmliussss-cdn-ali', label: '豆瓣 CDN By CMLiussss（阿里雲）' },
    { value: 'custom', label: '自定義代理' },
  ];

  // 豆瓣圖片代理選項
  const doubanImageProxyTypeOptions = [
    { value: 'direct', label: '直連（瀏覽器直接請求豆瓣）' },
    { value: 'server', label: '伺服器代理（由伺服器代理請求豆瓣）' },
    { value: 'img3', label: '豆瓣精品 CDN（阿里雲）' },
    {
      value: 'cmliussss-cdn-tencent',
      label: '豆瓣 CDN By CMLiussss（騰訊雲）',
    },
    { value: 'cmliussss-cdn-ali', label: '豆瓣 CDN By CMLiussss（阿里雲）' },
    { value: 'custom', label: '自定義代理' },
  ];

  // 獲取感謝資訊
  const getThanksInfo = (dataSource: string) => {
    switch (dataSource) {
      case 'cors-proxy-zwei':
        return {
          text: 'Thanks to @Zwei',
          url: 'https://github.com/bestzwei',
        };
      case 'cmliussss-cdn-tencent':
      case 'cmliussss-cdn-ali':
        return {
          text: 'Thanks to @CMLiussss',
          url: 'https://github.com/cmliu',
        };
      default:
        return null;
    }
  };

  // 僅在 localstorage 場景禁用（無法寫入 DB）
  const isLocalStorage =
    typeof window !== 'undefined' &&
    (window as any).RUNTIME_CONFIG?.STORAGE_TYPE === 'localstorage';

  // 播放進度儲存間隔的預設值：環境變數優先，否則按儲存型別取預設（Upstash 20s，其餘 5s）
  const defaultSaveInterval =
    Number(process.env.NEXT_PUBLIC_PLAYBACK_SAVE_INTERVAL) ||
    getDefaultPlaybackSaveInterval(
      typeof window !== 'undefined'
        ? (window as any).RUNTIME_CONFIG?.STORAGE_TYPE
        : 'localstorage'
    );

  useEffect(() => {
    if (config?.SiteConfig) {
      setSiteSettings({
        ...config.SiteConfig,
        DoubanProxyType: config.SiteConfig.DoubanProxyType || 'direct',
        DoubanProxy: config.SiteConfig.DoubanProxy || '',
        DoubanImageProxyType:
          config.SiteConfig.DoubanImageProxyType || 'direct',
        DoubanImageProxy: config.SiteConfig.DoubanImageProxy || '',
        BangumiProxy: config.SiteConfig.BangumiProxy || '',
        BangumiImageProxy:
          config.SiteConfig.BangumiImageProxy || '',
        DisableYellowFilter: config.SiteConfig.DisableYellowFilter || false,
        TVBoxEnabled: config.SiteConfig.TVBoxEnabled || false,
        TVBoxPassword: config.SiteConfig.TVBoxPassword || '',
        DanmakuApiBaseUrl:
          config.SiteConfig.DanmakuApiBaseUrl ||
          '',
        PlaybackSaveInterval:
          config.SiteConfig.PlaybackSaveInterval || defaultSaveInterval,
      });
    }
  }, [config, defaultSaveInterval]);

  // 點擊外部區域關閉下拉框
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (isDoubanDropdownOpen) {
        const target = event.target as Element;
        if (!target.closest('[data-dropdown="douban-datasource"]')) {
          setIsDoubanDropdownOpen(false);
        }
      }
    };

    if (isDoubanDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () =>
        document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isDoubanDropdownOpen]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (isDoubanImageProxyDropdownOpen) {
        const target = event.target as Element;
        if (!target.closest('[data-dropdown="douban-image-proxy"]')) {
          setIsDoubanImageProxyDropdownOpen(false);
        }
      }
    };

    if (isDoubanImageProxyDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () =>
        document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isDoubanImageProxyDropdownOpen]);

  // 處理豆瓣資料來源變化
  const handleDoubanDataSourceChange = (value: string) => {
    if (!isLocalStorage) {
      setSiteSettings((prev) => ({
        ...prev,
        DoubanProxyType: value,
      }));
    }
  };

  // 處理豆瓣圖片代理變化
  const handleDoubanImageProxyChange = (value: string) => {
    if (!isLocalStorage) {
      setSiteSettings((prev) => ({
        ...prev,
        DoubanImageProxyType: value,
      }));
    }
  };

  // 儲存站點設定
  const handleSave = async () => {
    try {
      setSaving(true);
      const resp = await fetch('/api/admin/site', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...siteSettings }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `儲存失敗: ${resp.status}`);
      }

      showSuccess('儲存成功, 請重新整理頁面');
    } catch (err) {
      showError(err instanceof Error ? err.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  if (!config) {
    return (
      <div className='text-center text-gray-500 dark:text-gray-400'>
        載入中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      {/* 站點名稱 */}
      <div>
        <label
          className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${isLocalStorage ? 'opacity-50' : ''
            }`}
        >
          站點名稱
          {isLocalStorage && (
            <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
              (本地儲存下請透過環境變數修改)
            </span>
          )}
        </label>
        <input
          type='text'
          value={siteSettings.SiteName}
          onChange={(e) =>
            !isLocalStorage &&
            setSiteSettings((prev) => ({ ...prev, SiteName: e.target.value }))
          }
          disabled={isLocalStorage}
          className={`w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent ${isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
            }`}
        />
      </div>

      {/* 站點公告 */}
      <div>
        <label
          className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${isLocalStorage ? 'opacity-50' : ''
            }`}
        >
          站點公告
          {isLocalStorage && (
            <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
              (本地儲存下請透過環境變數修改)
            </span>
          )}
        </label>
        <textarea
          value={siteSettings.Announcement}
          onChange={(e) =>
            !isLocalStorage &&
            setSiteSettings((prev) => ({
              ...prev,
              Announcement: e.target.value,
            }))
          }
          disabled={isLocalStorage}
          rows={3}
          className={`w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent ${isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
            }`}
        />
      </div>

      {/* 豆瓣資料來源設定 */}
      <div className='space-y-3'>
        <div>
          <label
            className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${isLocalStorage ? 'opacity-50' : ''
              }`}
          >
            豆瓣資料代理
            {isLocalStorage && (
              <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
                (本地儲存下請透過環境變數修改)
              </span>
            )}
          </label>
          <div className='relative' data-dropdown='douban-datasource'>
            {/* 自定義下拉選擇框 */}
            <button
              type='button'
              onClick={() => setIsDoubanDropdownOpen(!isDoubanDropdownOpen)}
              disabled={isLocalStorage}
              className={`w-full px-3 py-2.5 pr-10 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 transition-all duration-200 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-sm hover:border-gray-400 dark:hover:border-gray-500 text-left ${isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
                }`}
            >
              {
                doubanDataSourceOptions.find(
                  (option) => option.value === siteSettings.DoubanProxyType
                )?.label
              }
            </button>

            {/* 下拉箭頭 */}
            <div className='absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none'>
              <ChevronDown
                className={`w-4 h-4 text-gray-400 dark:text-gray-500 transition-transform duration-200 ${isDoubanDropdownOpen ? 'rotate-180' : ''
                  }`}
              />
            </div>

            {/* 下拉選項列表 */}
            {isDoubanDropdownOpen && !isLocalStorage && (
              <div className='absolute z-50 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg shadow-lg max-h-60 overflow-auto'>
                {doubanDataSourceOptions.map((option) => (
                  <button
                    key={option.value}
                    type='button'
                    onClick={() => {
                      handleDoubanDataSourceChange(option.value);
                      setIsDoubanDropdownOpen(false);
                    }}
                    className={`w-full px-3 py-2.5 text-left text-sm transition-colors duration-150 flex items-center justify-between hover:bg-gray-100 dark:hover:bg-gray-700 ${siteSettings.DoubanProxyType === option.value
                      ? 'bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400'
                      : 'text-gray-900 dark:text-gray-100'
                      }`}
                  >
                    <span className='truncate'>{option.label}</span>
                    {siteSettings.DoubanProxyType === option.value && (
                      <Check className='w-4 h-4 text-green-600 dark:text-green-400 flex-shrink-0 ml-2' />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
            選擇獲取豆瓣資料的方式
          </p>

          {/* 感謝資訊 */}
          {getThanksInfo(siteSettings.DoubanProxyType) && (
            <div className='mt-3'>
              <button
                type='button'
                onClick={() =>
                  window.open(
                    getThanksInfo(siteSettings.DoubanProxyType)!.url,
                    '_blank'
                  )
                }
                className='flex items-center justify-center gap-1.5 w-full px-3 text-xs text-gray-500 dark:text-gray-400 cursor-pointer'
              >
                <span className='font-medium'>
                  {getThanksInfo(siteSettings.DoubanProxyType)!.text}
                </span>
                <ExternalLink className='w-3.5 opacity-70' />
              </button>
            </div>
          )}
        </div>

        {/* 豆瓣代理地址設定 - 僅在選擇自定義代理時顯示 */}
        {siteSettings.DoubanProxyType === 'custom' && (
          <div>
            <label
              className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${isLocalStorage ? 'opacity-50' : ''
                }`}
            >
              豆瓣代理地址
            </label>
            <input
              type='text'
              placeholder='例如: https://proxy.example.com/fetch?url='
              value={siteSettings.DoubanProxy}
              onChange={(e) =>
                !isLocalStorage &&
                setSiteSettings((prev) => ({
                  ...prev,
                  DoubanProxy: e.target.value,
                }))
              }
              disabled={isLocalStorage}
              className={`w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 transition-all duration-200 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 shadow-sm hover:border-gray-400 dark:hover:border-gray-500 ${isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
                }`}
            />
            <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
              自定義代理伺服器地址
            </p>
          </div>
        )}
      </div>

      {/* 彈幕介面設定 */}
      <div className='space-y-3'>
        <div>
          <label className='block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
            彈幕介面基礎地址
            <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
              （如使用第三方彈幕服務，可在此填寫其 API 根地址）
            </span>
          </label>
          <input
            type='text'
            value={siteSettings.DanmakuApiBaseUrl || ''}
            onChange={(e) =>
              setSiteSettings((prev) => ({
                ...prev,
                DanmakuApiBaseUrl: e.target.value,
              }))
            }
            className='w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent'
            placeholder=''
          />
        </div>
      </div>

      {/* 豆瓣圖片代理設定 */}
      <div className='space-y-3'>
        <div>
          <label
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2"
          >
            豆瓣圖片代理
            {false && (
              <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
                (Upstash 環境下請透過環境變數修改)
              </span>
            )}
          </label>
          <div className='relative' data-dropdown='douban-image-proxy'>
            {/* 自定義下拉選擇框 */}
            <button
              type='button'
              onClick={() =>
                setIsDoubanImageProxyDropdownOpen(
                  !isDoubanImageProxyDropdownOpen
                )
              }
              className="w-full px-3 py-2.5 pr-10 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 transition-all duration-200 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-sm hover:border-gray-400 dark:hover:border-gray-500 text-left"
            >
              {
                doubanImageProxyTypeOptions.find(
                  (option) => option.value === siteSettings.DoubanImageProxyType
                )?.label
              }
            </button>

            {/* 下拉箭頭 */}
            <div className='absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none'>
              <ChevronDown
                className={`w-4 h-4 text-gray-400 dark:text-gray-500 transition-transform duration-200 ${isDoubanImageProxyDropdownOpen ? 'rotate-180' : ''
                  }`}
              />
            </div>

            {/* 下拉選項列表 */}
            {isDoubanImageProxyDropdownOpen && (
              <div className='absolute z-50 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg shadow-lg max-h-60 overflow-auto'>
                {doubanImageProxyTypeOptions.map((option) => (
                  <button
                    key={option.value}
                    type='button'
                    onClick={() => {
                      handleDoubanImageProxyChange(option.value);
                      setIsDoubanImageProxyDropdownOpen(false);
                    }}
                    className={`w-full px-3 py-2.5 text-left text-sm transition-colors duration-150 flex items-center justify-between hover:bg-gray-100 dark:hover:bg-gray-700 ${siteSettings.DoubanImageProxyType === option.value
                      ? 'bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400'
                      : 'text-gray-900 dark:text-gray-100'
                      }`}
                  >
                    <span className='truncate'>{option.label}</span>
                    {siteSettings.DoubanImageProxyType === option.value && (
                      <Check className='w-4 h-4 text-green-600 dark:text-green-400 flex-shrink-0 ml-2' />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
            選擇獲取豆瓣圖片的方式
          </p>

          {/* 感謝資訊 */}
          {getThanksInfo(siteSettings.DoubanImageProxyType) && (
            <div className='mt-3'>
              <button
                type='button'
                onClick={() =>
                  window.open(
                    getThanksInfo(siteSettings.DoubanImageProxyType)!.url,
                    '_blank'
                  )
                }
                className='flex items-center justify-center gap-1.5 w-full px-3 text-xs text-gray-500 dark:text-gray-400 cursor-pointer'
              >
                <span className='font-medium'>
                  {getThanksInfo(siteSettings.DoubanImageProxyType)!.text}
                </span>
                <ExternalLink className='w-3.5 opacity-70' />
              </button>
            </div>
          )}
        </div>

        {/* 豆瓣代理地址設定 - 僅在選擇自定義代理時顯示 */}
        {siteSettings.DoubanImageProxyType === 'custom' && (
          <div>
            <label
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2"
            >
              豆瓣圖片代理地址
            </label>
            <input
              type='text'
              placeholder='例如: https://proxy.example.com/fetch?url='
              value={siteSettings.DoubanImageProxy}
              onChange={(e) =>
                setSiteSettings((prev) => ({
                  ...prev,
                  DoubanImageProxy: e.target.value,
                }))
              }
              className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 transition-all duration-200 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 shadow-sm hover:border-gray-400 dark:hover:border-gray-500"
            />
            <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
              自定義圖片代理伺服器地址
            </p>
          </div>
        )}
      </div>

      {/* Bangumi 資料代理 */}
      <div>
        <label
          className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${isLocalStorage ? 'opacity-50' : ''
            }`}
        >
          Bangumi 資料代理
          {isLocalStorage && (
            <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
              (本地儲存下請透過環境變數 NEXT_PUBLIC_BANGUMI_PROXY 修改)
            </span>
          )}
        </label>
        <input
          type='text'
          placeholder='例如: https://bgmapi.example.com'
          value={siteSettings.BangumiProxy || ''}
          onChange={(e) =>
            !isLocalStorage &&
            setSiteSettings((prev) => ({
              ...prev,
              BangumiProxy: e.target.value,
            }))
          }
          disabled={isLocalStorage}
          className={`w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 transition-all duration-200 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 shadow-sm hover:border-gray-400 dark:hover:border-gray-500 ${isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
            }`}
        />
        <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
          設定 Bangumi API 代理地址，留空則使用官方 API（由後端代理請求，前端不直接存取）
        </p>
      </div>

      {/* Bangumi 圖片代理 */}
      <div>
        <label
          className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${isLocalStorage ? 'opacity-50' : ''
            }`}
        >
          Bangumi 圖片代理
          {isLocalStorage && (
            <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
              (本地儲存下請透過環境變數 NEXT_PUBLIC_BANGUMI_IMAGE_PROXY 修改)
            </span>
          )}
        </label>
        <input
          type='text'
          placeholder='例如: https://bgmimg.example.com'
          value={siteSettings.BangumiImageProxy || ''}
          onChange={(e) =>
            !isLocalStorage &&
            setSiteSettings((prev) => ({
              ...prev,
              BangumiImageProxy: e.target.value,
            }))
          }
          disabled={isLocalStorage}
          className={`w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 transition-all duration-200 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 shadow-sm hover:border-gray-400 dark:hover:border-gray-500 ${isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
            }`}
        />
        <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
          設定 Bangumi 圖片代理域名，用於替換 lain.bgm.tv 圖片地址
        </p>
      </div>

      {/* 搜尋介面可拉取最大頁數 */}
      <div>
        <label className='block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
          搜尋介面可拉取最大頁數
        </label>
        <input
          type='number'
          min={1}
          value={siteSettings.SearchDownstreamMaxPage}
          onChange={(e) =>
            setSiteSettings((prev) => ({
              ...prev,
              SearchDownstreamMaxPage: Number(e.target.value),
            }))
          }
          className='w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent'
        />
      </div>

      {/* 站點介面快取時間 */}
      <div>
        <label className='block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
          站點介面快取時間（秒）
        </label>
        <input
          type='number'
          min={1}
          value={siteSettings.SiteInterfaceCacheTime}
          onChange={(e) =>
            setSiteSettings((prev) => ({
              ...prev,
              SiteInterfaceCacheTime: Number(e.target.value),
            }))
          }
          className='w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent'
        />
      </div>

      {/* 播放進度自動儲存間隔 */}
      <div>
        <div className='flex items-center justify-between'>
          <label className='block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
            播放進度自動儲存間隔（秒）
          </label>
        </div>
        <input
          type='number'
          min={5}
          max={300}
          step={1}
          value={siteSettings.PlaybackSaveInterval}
          onChange={(e) =>
            setSiteSettings((prev) => ({
              ...prev,
              PlaybackSaveInterval: Number(e.target.value),
            }))
          }
          className='w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-green-500 focus:border-transparent'
        />
        <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
          控制播放過程中每隔多少秒自動儲存一次播放進度。數值越小進度儲存越精確，但會帶來更多介面請求與資料庫寫入；建議範圍 5 ~ 60 秒（Upstash 等按量計費的儲存建議 ≥ 20 秒）。預設值按儲存型別給出（Upstash 20 秒，其餘 5 秒）。
        </p>
      </div>

      {/* 禁用黃色過濾器 */}
      <div>
        <div className='flex items-center justify-between'>
          <label
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2"
          >
            禁用黃色過濾器
            {false && (
              <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
                (Upstash 環境下請透過環境變數修改)
              </span>
            )}
          </label>
          <button
            type='button'
            onClick={() =>
              setSiteSettings((prev) => ({
                ...prev,
                DisableYellowFilter: !prev.DisableYellowFilter,
              }))
            }
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2 ${siteSettings.DisableYellowFilter
              ? 'bg-green-600'
              : 'bg-gray-200 dark:bg-gray-700'
              }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${siteSettings.DisableYellowFilter
                ? 'translate-x-6'
                : 'translate-x-1'
                }`}
            />
          </button>
        </div>
        <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
          禁用黃色內容的過濾功能，允許顯示所有內容。
        </p>
      </div>

      {/* TVBox 設定 */}
      <div className='space-y-4 pt-4 border-t border-gray-200 dark:border-gray-700'>
        <h3 className='text-base font-semibold text-gray-900 dark:text-gray-100'>
          TVBox 介面設定
        </h3>
        
        {/* TVBox 開關 */}
        <div>
          <div className='flex items-center justify-between'>
            <label
              className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${isLocalStorage ? 'opacity-50' : ''}`}
            >
              啟用 TVBox 介面
              {isLocalStorage && (
                <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
                  (本地模式由環境變數 TVBOX_ENABLED 控制)
                </span>
              )}
            </label>
            <button
              type='button'
              onClick={() =>
                !isLocalStorage &&
                setSiteSettings((prev) => ({
                  ...prev,
                  TVBoxEnabled: !prev.TVBoxEnabled,
                }))
              }
              disabled={isLocalStorage}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2 ${
                isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
              } ${
                siteSettings.TVBoxEnabled
                  ? 'bg-green-600'
                  : 'bg-gray-200 dark:bg-gray-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  siteSettings.TVBoxEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
          <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
            開啟後可在 TVBox 中使用本站資料，存取需攜帶密碼。
          </p>
        </div>

        {/* TVBox 介面地址和密碼 */}
        <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
          {/* 介面地址 */}
          <div>
            <label className='block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
              介面地址
            </label>
            <div className='flex gap-2'>
              <input
                type='text'
                value={
                  typeof window !== 'undefined'
                    ? (() => {
                        const uname = getAuthInfoFromBrowserCookie()?.username || '';
                        const un = (() => {
                          if (!uname) return '';
                          const bytes = new TextEncoder().encode(uname);
                          let binary = '';
                          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
                          return btoa(binary);
                        })();
                        return `${window.location.origin}/api/tvbox/config?pwd=${encodeURIComponent(siteSettings.TVBoxPassword || '')}${un ? `&un=${encodeURIComponent(un)}` : ''}`;
                      })()
                    : ''
                }
                readOnly
                className='flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-800 text-gray-900 dark:text-gray-100 text-sm'
              />
              <button
                type='button'
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    const uname = getAuthInfoFromBrowserCookie()?.username || '';
                    const un = (() => {
                      if (!uname) return '';
                      const bytes = new TextEncoder().encode(uname);
                      let binary = '';
                      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
                      return btoa(binary);
                    })();
                    navigator.clipboard.writeText(`${window.location.origin}/api/tvbox/config?pwd=${encodeURIComponent(siteSettings.TVBoxPassword || '')}${un ? `&un=${encodeURIComponent(un)}` : ''}`);
                  }
                }}
                className='px-3 py-2 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors text-sm'
              >
                複製
              </button>
            </div>
            <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
              將該地址填入 TVBox 的訂閱/設定介面
            </p>
          </div>

          {/* 存取密碼 */}
          <div>
            <label
              className={`block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 ${
                isLocalStorage ? 'opacity-50' : ''
              }`}
            >
              存取密碼
              {isLocalStorage && (
                <span className='ml-2 text-xs text-gray-500 dark:text-gray-400'>
                  (本地模式口令為環境變數 PASSWORD)
                </span>
              )}
            </label>
            <div className='flex gap-2'>
              <input
                type='text'
                placeholder='設定存取密碼'
                value={siteSettings.TVBoxPassword}
                onChange={(e) =>
                  !isLocalStorage &&
                  setSiteSettings((prev) => ({
                    ...prev,
                    TVBoxPassword: e.target.value,
                  }))
                }
                disabled={isLocalStorage}
                className={`flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-800 text-gray-900 dark:text-gray-100 text-sm focus:ring-2 focus:ring-green-500 focus:border-transparent ${
                  isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
                }`}
              />
              <button
                type='button'
                onClick={() =>
                  !isLocalStorage &&
                  setSiteSettings((prev) => ({
                    ...prev,
                    TVBoxPassword: generateRandomPassword(),
                  }))
                }
                disabled={isLocalStorage}
                className={`px-3 py-2 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors text-sm ${
                  isLocalStorage ? 'opacity-50 cursor-not-allowed' : ''
                }`}
              >
                生成
              </button>
            </div>
            <p className='mt-1 text-xs text-gray-500 dark:text-gray-400'>
              建議使用隨機生成的密碼
            </p>
          </div>
        </div>
      </div>

      {/* 操作按鈕 */}
      <div className='flex justify-end'>
        <button
          onClick={handleSave}
          disabled={saving}
          className={`px-4 py-2 ${saving
            ? 'bg-gray-400 cursor-not-allowed'
            : 'bg-green-600 hover:bg-green-700'
            } text-white rounded-lg transition-colors`}
        >
          {saving ? '儲存中…' : '儲存'}
        </button>
      </div>
    </div>
  );
};

function AdminPageClient() {
  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<'owner' | 'admin' | null>(null);
  const [expandedTabs, setExpandedTabs] = useState<{ [key: string]: boolean }>({
    userConfig: false,
    videoSource: false,
    siteConfig: false,
    categoryConfig: false,
    configFile: false,
    subscriptionConfig: false,
  });

  // 獲取管理員設定
  // showLoading 用於控制是否在請求期間顯示整體載入骨架。
  const fetchConfig = useCallback(async (showLoading = false) => {
    try {
      if (showLoading) {
        setLoading(true);
      }

      const response = await fetch(`/api/admin/config`);

      if (!response.ok) {
        const data = (await response.json()) as any;
        throw new Error(`獲取設定失敗: ${data.error}`);
      }

      const data = (await response.json()) as AdminConfigResult;
      setConfig(data.Config);
      setRole(data.Role);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '獲取設定失敗';
      showError(msg);
      setError(msg);
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    // 首次載入時顯示骨架
    fetchConfig(true);
  }, [fetchConfig]);

  // 切換標籤展開狀態
  const toggleTab = (tabKey: string) => {
    setExpandedTabs((prev) => ({
      ...prev,
      [tabKey]: !prev[tabKey],
    }));
  };

  // 新增: 重置設定處理函式
  const handleResetConfig = async () => {
    const { isConfirmed } = await Swal.fire({
      title: '確認重置設定',
      text: '此操作將重置使用者封禁和管理員設定、自定義影片源，站點設定將重置為預設值，是否繼續？',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '確認',
      cancelButtonText: '取消',
    });
    if (!isConfirmed) return;

    try {
      const response = await fetch(`/api/admin/reset`);
      if (!response.ok) {
        throw new Error(`重置失敗: ${response.status}`);
      }
      showSuccess('重置成功，請重新整理頁面！');
    } catch (err) {
      showError(err instanceof Error ? err.message : '重置失敗');
    }
  };

  if (loading) {
    return (
      <PageLayout activePath='/admin'>
        <div className='px-2 sm:px-10 py-4 sm:py-8'>
        <div className='max-w-[95%] mx-auto'>
          <div className='mb-6'>
            <BackButton showLabel />
          </div>
          <h1 className='text-2xl font-bold text-gray-900 dark:text-gray-100 mb-8'>
            管理員設定
          </h1>
            <div className='space-y-4'>
              {Array.from({ length: 3 }).map((_, index) => (
                <div
                  key={index}
                  className='h-20 bg-gray-200 dark:bg-gray-700 rounded-lg animate-pulse'
                />
              ))}
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  if (error) {
    // 錯誤已透過 SweetAlert2 展示，此處直接返回空
    return null;
  }

  return (
    <PageLayout activePath='/admin'>
      <div className='px-2 sm:px-10 py-4 sm:py-8'>
        <div className='max-w-[95%] mx-auto'>
          {/* 返回 + 標題 + 重置設定按鈕 */}
          <div className='flex items-center gap-2 mb-8'>
            <BackButton showLabel />
            <h1 className='text-2xl font-bold text-gray-900 dark:text-gray-100'>
              管理員設定
            </h1>
            {/* 快取提示按鈕 */}
            <button
              onClick={() => {
                Swal.fire({
                  title: '提示',
                  text: '影片源設定和分類設定中的修改需要清理瀏覽快取才會在UI上徹底生效，否則需等待站點設定中的介面快取時間後才生效',
                  icon: 'info',
                  confirmButtonText: '我知道了',
                  confirmButtonColor: '#3b82f6',
                });
              }}
              className="w-8 h-8 p-1.5 rounded-full flex items-center justify-center text-gray-600 hover:bg-gray-200/50 dark:text-gray-300 dark:hover:bg-gray-700/50 transition-colors"
              aria-label="快取提示"
            >
              <Bell className="w-full h-full" />
            </button>
            {config && role === 'owner' && (
              <button
                onClick={handleResetConfig}
                className='px-3 py-1 bg-red-600 hover:bg-red-700 text-white text-xs rounded-md transition-colors'
              >
                重置設定
              </button>
            )}
          </div>

          {/* 訂閱設定標籤 */}
          <CollapsibleTab
            title='訂閱設定'
            icon={
              <Bell
                size={20}
                className='text-gray-600 dark:text-gray-400'
              />
            }
            isExpanded={expandedTabs.subscriptionConfig}
            onToggle={() => toggleTab('subscriptionConfig')}
          >
            <SubscriptionConfig config={config} refreshConfig={fetchConfig} />
          </CollapsibleTab>

          {/* 設定檔案標籤 */}
          <CollapsibleTab
            title='設定檔案'
            icon={
              <FileText
                size={20}
                className='text-gray-600 dark:text-gray-400'
              />
            }
            isExpanded={expandedTabs.configFile}
            onToggle={() => toggleTab('configFile')}
          >
            <ConfigFileComponent config={config} refreshConfig={fetchConfig} />
          </CollapsibleTab>

          {/* 站點設定標籤 */}
          <CollapsibleTab
            title='站點設定'
            icon={
              <Settings
                size={20}
                className='text-gray-600 dark:text-gray-400'
              />
            }
            isExpanded={expandedTabs.siteConfig}
            onToggle={() => toggleTab('siteConfig')}
          >
            <SiteConfigComponent config={config} />
          </CollapsibleTab>

          <div className='space-y-4'>
            {/* 使用者設定標籤 */}
            <CollapsibleTab
              title='使用者設定'
              icon={
                <Users size={20} className='text-gray-600 dark:text-gray-400' />
              }
              isExpanded={expandedTabs.userConfig}
              onToggle={() => toggleTab('userConfig')}
            >
              <UserConfig
                config={config}
                role={role}
                refreshConfig={fetchConfig}
              />
            </CollapsibleTab>

            {/* 影片源設定標籤 */}
            <CollapsibleTab
              title='影片源設定'
              icon={
                <Video size={20} className='text-gray-600 dark:text-gray-400' />
              }
              isExpanded={expandedTabs.videoSource}
              onToggle={() => toggleTab('videoSource')}
            >
              <VideoSourceConfig config={config} refreshConfig={fetchConfig} />
            </CollapsibleTab>

            {/* 分類設定標籤 */}
            <CollapsibleTab
              title='分類設定'
              icon={
                <FolderOpen
                  size={20}
                  className='text-gray-600 dark:text-gray-400'
                />
              }
              isExpanded={expandedTabs.categoryConfig}
              onToggle={() => toggleTab('categoryConfig')}
            >
              <CategoryConfig config={config} refreshConfig={fetchConfig} />
            </CollapsibleTab>

            {/* 資料遷移標籤 - 僅站長可見 */}
            {role === 'owner' && (
              <CollapsibleTab
                title='資料遷移'
                icon={
                  <Database
                    size={20}
                    className='text-gray-600 dark:text-gray-400'
                  />
                }
                isExpanded={expandedTabs.dataMigration}
                onToggle={() => toggleTab('dataMigration')}
              >
                <DataMigration onRefreshConfig={fetchConfig} />
              </CollapsibleTab>
            )}
          </div>
        </div>
      </div>
    </PageLayout>
  );
}

export default function AdminPage() {
  return (
    <Suspense>
      <AdminPageClient />
    </Suspense>
  );
}
