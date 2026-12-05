import React, { useState, useEffect, useRef } from 'react';
import { Layout, Menu, Button, Input, Modal, Space, Dropdown, Typography, Tooltip, Checkbox, DatePicker } from 'antd';
import {
  FolderOutlined,
  FileTextOutlined,
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  MoreOutlined,
  SaveOutlined,
  SearchOutlined,
  StarOutlined,
  PushpinOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
  CopyOutlined
} from '@ant-design/icons';
import Vditor from 'vditor';
import 'vditor/dist/index.css';
import { VDITOR_CDN } from '../../../utils/vditorConfig';
import axios from 'axios';
import dayjs from 'dayjs';
import { local_ip } from '../../../constant';
import { getThemeColor } from '../../../utils/theme';
import './ResearchReportModule.scss';
import toast from '../../../components/Toast';

const { Sider, Content } = Layout;
const { Text } = Typography;

// 如果第一行包含 markdown 单词（如 AI 生成的 ```markdown 标记行），自动删除第一行
const removeMarkdownFirstLine = (content) => {
  if (!content) return content;
  const lines = content.split('\n');
  if (lines.length > 0 && /markdown/i.test(lines[0])) {
    return lines.slice(1).join('\n').replace(/^\s*\n+/, '');
  }
  return content;
};

// 新建研报时读取剪贴板：优先浏览器 Clipboard API；非安全上下文（如局域网 IP 访问）
// 或权限被拒时，退回到本机后端读取系统剪贴板。读取失败不阻断新建，返回空字符串即可。
const readClipboardForNewReport = async () => {
  if (navigator.clipboard?.readText && window.isSecureContext) {
    let timeoutId;
    try {
      // 权限弹窗或浏览器异常可能让 readText 一直 pending，超时后走后端兜底，避免阻塞新建
      const readPromise = navigator.clipboard.readText();
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('读取剪贴板超时')), 1500);
      });
      const text = await Promise.race([readPromise, timeoutPromise]);
      if (text && text.trim()) {
        return removeMarkdownFirstLine(text);
      }
    } catch (error) {
      console.warn('浏览器读取剪贴板失败，尝试后端读取:', error?.message || error);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  try {
    const response = await axios.get('/read_clipboard_text', { timeout: 3000 });
    const text = response.data?.text;
    if (typeof text === 'string' && text.trim()) {
      return removeMarkdownFirstLine(text);
    }
  } catch (error) {
    console.warn('后端读取剪贴板失败:', error?.message || error);
  }

  return '';
};

// 左侧菜单分页（2026-10-12 用户要求）：首屏只加载前 10 个顶层项，点「加载更多」再取剩余全量
const MENU_PAGE_SIZE = 10;

// Cmd/Ctrl+空格 快捷新建研报时使用的默认标题（弹窗打开后自动全选，输入即覆盖）
const QUICK_NEW_REPORT_NAME = '未命名研报';

// 查找当天日期文件夹（文件夹名形如 20261110 或 2026-11-10），返回从根到该文件夹的 id 路径
const findTodayFolderPath = (items) => {
  const todayKeys = [dayjs().format('YYYYMMDD'), dayjs().format('YYYY-MM-DD')];
  const walk = (list, path) => {
    for (const item of list) {
      const nextPath = item.type === 'folder' ? [...path, item.id] : path;
      if (item.type === 'folder' && todayKeys.includes(item.name)) return nextPath;
      if (item.children?.length) {
        const result = walk(item.children, nextPath);
        if (result) return result;
      }
    }
    return null;
  };
  return walk(items, []);
};

const ResearchReportModule = ({ expandTodayRequest }) => {
  const [treeData, setTreeData] = useState([]);
  const [selectedKey, setSelectedKey] = useState(null);
  const [loading, setLoading] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [openKeys, setOpenKeys] = useState([]);
  const [filterImportant, setFilterImportant] = useState(false);
  const [showHiddenFolders, setShowHiddenFolders] = useState(false);
  const [createModalVisible, setCreateModalVisible] = useState(false);
  const [renameModalVisible, setRenameModalVisible] = useState(false);
  const [newItemName, setNewItemName] = useState('');
  const [newItemType, setNewItemType] = useState('folder');
  const [contextMenuParentId, setContextMenuParentId] = useState(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [selectedFolders, setSelectedFolders] = useState([]);
  const [showCheckboxes, setShowCheckboxes] = useState(false);
  // 分页相关：totalCount 为顶层项总数；loadedLimit 为当前窗口，点过「加载更多」后置为 Infinity（即全量）
  const [totalCount, setTotalCount] = useState(0);
  const [loadedLimit, setLoadedLimit] = useState(MENU_PAGE_SIZE);
  const vditorRef = useRef(null);
  const editorInstance = useRef(null);
  const [currentContent, setCurrentContent] = useState('');
  const [isModified, setIsModified] = useState(false);
  const [currentItem, setCurrentItem] = useState(null);
  // 是否需要在编辑器就绪后自动聚焦（用 ref 而非 state，避免异步初始化回调读到过期值）
  const shouldFocusEditorRef = useRef(false);
  const createInputRef = useRef(null);
  const renameInputRef = useRef(null);
  const blurTimerRef = useRef(null);
  // 用于保存刷新前的 openKeys 状态
  const previousOpenKeysRef = useRef([]);
  // 用于标记是否正在进行数据刷新操作，避免菜单自动收起
  const isRefreshingRef = useRef(false);
  // 批量复制弹窗：默认时间范围为最近十天
  const [batchCopyVisible, setBatchCopyVisible] = useState(false);
  const [batchCopyRange, setBatchCopyRange] = useState([dayjs().subtract(9, 'day'), dayjs()]);
  const [batchCopyLoading, setBatchCopyLoading] = useState(false);
  // 记录已处理过的「展开当天文件夹」快捷键请求，避免重复触发
  const handledExpandRequestRef = useRef(null);
  // Cmd+空格 快捷新建研报相关：handler 引用、防重入标记、待自动选中的研报 id
  const quickCreateShortcutRef = useRef(null);
  const quickCreateBusyRef = useRef(false);
  const pendingSelectReportIdRef = useRef(null);
  // 自动创建当日文件夹后待展开的文件夹 id（树刷新后由 openKeys 逻辑消费）
  const pendingExpandFolderIdRef = useRef(null);
  // 当日文件夹自动创建检查是否已执行（每次挂载只检查一次）
  const todayFolderCheckRef = useRef(false);
  // 快捷新建（Cmd+Ctrl）后是否需要在填写完标题时聚焦编辑器
  const quickCreateFocusRef = useRef(false);
  // 重命名目标项 id（handleRename 设置，confirmRename 使用）
  const renameTargetIdRef = useRef(null);
  // 快捷新建研报的「后台创建完成」信号：弹窗先开、创建后台进行，确认重命名时等待该信号拿到新研报 id
  const quickCreateReadyRef = useRef(null);
  // 新建研报时在点击入口的瞬间启动剪贴板读取（保留浏览器用户手势），确认创建时再等待结果
  const newReportClipboardPromiseRef = useRef(null);
  // 快捷新建的研报在树刷新后才被选中，用该 ref 把已随创建接口保存的剪贴板内容带给编辑器
  const pendingNewReportContentRef = useRef('');
  // 防止确认新建时因等待剪贴板而重复提交
  const createSubmittingRef = useRef(false);

  // 编辑器就绪后聚焦：Vditor 初始化与 DOM 渲染均为异步，需轮询等待挂载完成；
  // 聚焦后再校验焦点是否真的落在编辑器内（setValue 等异步操作可能抢占焦点），未成功则重试
  const focusEditorWhenReady = () => {
    let tries = 0;
    const tryFocus = () => {
      tries += 1;
      const editorEl = vditorRef.current?.querySelector('.vditor-reset');
      if (editorInstance.current && editorEl) {
        try {
          editorInstance.current.focus();
        } catch (error) {
          console.warn('聚焦编辑器失败:', error);
        }
        if (vditorRef.current?.contains(document.activeElement)) return;
      }
      if (tries < 20) setTimeout(tryFocus, 100);
    };
    setTimeout(tryFocus, 0);
  };

  const handleToggleSelect = (item) => {
    if (item.type !== 'folder') return;

    setSelectedFolders(prev => {
      if (prev.includes(item.id)) {
        return prev.filter(id => id !== item.id);
      } else {
        return [...prev, item.id];
      }
    });
  };

  const handleBatchDelete = () => {
    if (selectedFolders.length === 0) {
      if (showCheckboxes) {
        setShowCheckboxes(false);
      } else {
        setShowCheckboxes(true);
      }
      return;
    }

    const folderNames = selectedFolders.map(id => {
      const item = findItemById(treeData, id);
      return item?.name || '未知文件夹';
    }).join('、');

    Modal.confirm({
      title: '确认批量删除',
      content: `确定要删除以下 ${selectedFolders.length} 个文件夹吗？这将删除文件夹内的所有内容。\n\n${folderNames}`,
      okText: '确认',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          isRefreshingRef.current = true;

          await axios.post(`/delete_research_reports`, {
            ids: selectedFolders
          });

          toast.success(`成功删除 ${selectedFolders.length} 个文件夹`);

          if (selectedFolders.includes(selectedKey)) {
            setSelectedKey(null);
            setCurrentItem(null);
            setCurrentContent('');
          }

          setSelectedFolders([]);
          setShowCheckboxes(false);
          await fetchReports(false);

          setTimeout(() => {
            isRefreshingRef.current = false;
          }, 100);
        } catch (error) {
          console.error('批量删除失败:', error);
          toast.error('批量删除失败');
          isRefreshingRef.current = false;
        }
      },
      onCancel: () => {
        setSelectedFolders([]);
        setShowCheckboxes(false);
      }
    });
  };

  useEffect(() => {
    if (createModalVisible) {
      setTimeout(() => {
        createInputRef.current?.focus();
      }, 100);
    }
  }, [createModalVisible]);

  useEffect(() => {
    if (renameModalVisible) {
      setTimeout(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select?.();
      }, 100);
    }
  }, [renameModalVisible]);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  // 当前分页窗口的请求参数：loadedLimit 为 Infinity（已点过「加载更多」）时不传 limit，即取全量
  const buildPageParams = (offset = 0) => (
    Number.isFinite(loadedLimit) ? { offset, limit: loadedLimit } : { offset }
  );

  // 按当前分页窗口拉取研报树，返回顶层项数组（各增删改后的刷新共用）
  const loadReportsTree = async (forceFull = false) => {
    const response = await axios.get(`/get_research_reports`, {
      params: forceFull ? { offset: 0 } : buildPageParams(0)
    });
    const items = Array.isArray(response.data?.items)
      ? response.data.items
      : (Array.isArray(response.data) ? response.data : []);
    setTotalCount(Number.isFinite(response.data?.total) ? response.data.total : items.length);
    return items;
  };

  // 拉取研报树；若目标项不在当前分页窗口内（新建/重命名后可能被排到窗口外），
  // 则补齐全量并切换为全量窗口，保证目标项仍可见、可选中
  const loadReportsTreeEnsuring = async (targetId) => {
    let items = await loadReportsTree();
    if (targetId && !findItemById(items, targetId)) {
      setLoadedLimit(Infinity);
      items = await loadReportsTree(true);
    }
    return items;
  };

  const fetchReports = async (keepOpenKeys = true) => {
    try {
      // 如果需要保持 openKeys，先保存下来
      const savedOpenKeys = keepOpenKeys ? [...openKeys] : [];

      setLoading(true);
      setTreeData(await loadReportsTree());

      // 恢复之前的展开状态
      if (keepOpenKeys && savedOpenKeys.length > 0) {
        setTimeout(() => {
          setOpenKeys(savedOpenKeys);
        }, 0);
      }
    } catch (error) {
      console.error('获取研报列表失败', error);
      toast.error('获取研报列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchReports();
  }, []);

  // 每次进入「近期研报」时检查今日日期文件夹，不存在则自动创建（同一天内已存在则跳过，即每日仅首次生效）
  useEffect(() => {
    if (!treeData.length || todayFolderCheckRef.current) return;
    todayFolderCheckRef.current = true;
    (async () => {
      try {
        // 用全量树判断，避免分页窗口漏掉当日文件夹
        const items = await loadReportsTree(true);
        if (findTodayFolderPath(items)) return;

        isRefreshingRef.current = true;
        const response = await axios.post(`/create_research_report`, {
          parentId: null,
          name: dayjs().format('YYYYMMDD'),
          type: 'folder',
          content: ''
        });
        const newFolder = response.data.data;
        toast.success(`已自动创建当日文件夹: ${newFolder.name}`);

        const newTreeData = await loadReportsTreeEnsuring(newFolder.id);
        setTreeData(newTreeData);
        // 树刷新后自动展开当日文件夹
        pendingExpandFolderIdRef.current = newFolder.id;
        setTimeout(() => {
          isRefreshingRef.current = false;
        }, 100);
      } catch (error) {
        console.error('自动创建当日文件夹失败', error);
        isRefreshingRef.current = false;
      }
    })();
  }, [treeData]);

  // 点「加载更多」：一次性取回剩余全量顶层项，并把窗口切换为全量（后续刷新不再被截断）
  const loadMoreReports = async () => {
    try {
      setLoading(true);
      setLoadedLimit(Infinity);
      setTreeData(await loadReportsTree(true));
    } catch (error) {
      console.error('加载更多研报失败', error);
      toast.error('加载更多研报失败');
    } finally {
      setLoading(false);
    }
  };

  // 搜索/重点/隐藏都是在前端对已加载的树做筛选：若只加载了前 10 个顶层项，命中结果可能不完整，
  // 因此一旦启用任一过滤条件，自动补齐全量（等价于点一次「加载更多」）
  useEffect(() => {
    const filteringActive = !!searchKeyword.trim() || filterImportant || showHiddenFolders;
    if (filteringActive && treeData.length < totalCount) {
      loadMoreReports();
    }
  }, [searchKeyword, filterImportant, showHiddenFolders]);

  useEffect(() => {
    const searchKeys = getOpenKeysFromTree(treeData, searchKeyword, filterImportant, showHiddenFolders);
    const parentKeys = selectedKey ? getParentKeys(treeData, selectedKey) : [];
    const mergedKeys = [...new Set([...searchKeys, ...parentKeys])];

    // 自动创建的当日文件夹：树刷新后自动展开一次
    if (pendingExpandFolderIdRef.current && treeData.length) {
      if (findItemById(treeData, pendingExpandFolderIdRef.current)) {
        mergedKeys.push(pendingExpandFolderIdRef.current);
        pendingExpandFolderIdRef.current = null;
      }
    }

    // 全局快捷键 Alt+V 进入：把当天日期文件夹一并展开（若不在当前分页窗口内则先补齐全量）
    if (expandTodayRequest && handledExpandRequestRef.current !== expandTodayRequest && treeData.length) {
      const todayPath = findTodayFolderPath(treeData);
      if (todayPath) {
        mergedKeys.push(...todayPath);
        handledExpandRequestRef.current = expandTodayRequest;
      } else if (treeData.length < totalCount) {
        loadMoreReports();
      } else {
        handledExpandRequestRef.current = expandTodayRequest;
      }
    }

    setOpenKeys([...new Set(mergedKeys)]);
  }, [searchKeyword, treeData, selectedKey, filterImportant, showHiddenFolders, expandTodayRequest, totalCount]);

  const filterTreeData = (items, keyword, onlyImportant = false, showHidden = false) => {
    const filterAndSortItems = (items) => {
      // 1. 过滤逻辑
      let filtered = items.filter(item => {
        let match = true;

        if (item.type === 'folder' && item.isHidden && !showHidden) {
          return false;
        }

        if (keyword.trim()) {
          const lowerKeyword = keyword.toLowerCase();
          // 标题命中即可；研报还需匹配正文（searchText = 标题 + 正文，已由接口侧统一转小写）
          match = item.name.toLowerCase().includes(lowerKeyword)
            || (item.type === 'report' && !!item.searchText && item.searchText.includes(lowerKeyword));
        }

        if (onlyImportant) {
          match = match && (item.type === 'folder' || item.isImportant);
        }

        if (item.type === 'folder' && item.children && item.children.length > 0) {
          const filteredChildren = filterAndSortItems(item.children);
          if (filteredChildren.length > 0) {
            return true;
          }
        }

        return match;
      });

      // 2. 排序逻辑：置顶优先，其次名称倒序排列（最新的日期在最上面）
      return filtered.sort((a, b) => {
        // 置顶优先
        if (a.isPinned && !b.isPinned) return -1;
        if (!a.isPinned && b.isPinned) return 1;
        // 其次名称倒序
        return b.name.localeCompare(a.name);
      }).map(item => {
        if (item.type === 'folder' && item.children && item.children.length > 0) {
          return {
            ...item,
            children: filterAndSortItems(item.children)
          };
        }
        return item;
      });
    };

    return filterAndSortItems(items);
  };

  const getOpenKeysFromTree = (items, keyword, onlyImportant = false, showHidden = false) => {
    if (!keyword.trim() && !onlyImportant) return [];

    const lowerKeyword = keyword.toLowerCase();
    const newOpenKeys = [];

    const collectOpenKeys = (items) => {
      items.forEach(item => {
        if (item.type === 'folder' && item.children && item.children.length > 0) {
          const filteredChildren = filterTreeData(item.children, keyword, onlyImportant, showHidden);
          if (filteredChildren.length > 0) {
            newOpenKeys.push(item.id);
            collectOpenKeys(item.children);
          }
        }
      });
    };

    collectOpenKeys(items);
    return newOpenKeys;
  };

  const handleToggleImportant = async (item) => {
    // 保存当前的 openKeys
    const savedOpenKeys = [...openKeys];

    try {
      // 标记正在刷新
      isRefreshingRef.current = true;

      await axios.post(`/toggle_research_report_important`, {
        id: item.id
      });
      toast.success(item.isImportant ? '已取消重点标记' : '已标记为重点');

      setTreeData(await loadReportsTree());

      // 使用 setTimeout 确保 state 更新后再处理
      setTimeout(() => {
        // 恢复之前的展开状态
        setOpenKeys(savedOpenKeys);

        // 延迟后解除刷新标记
        setTimeout(() => {
          isRefreshingRef.current = false;
        }, 100);
      }, 0);
    } catch (error) {
      console.error('标记重点失败:', error);
      toast.error('标记重点失败');
      isRefreshingRef.current = false;
    }
  };

  const handlePinReport = async (item) => {
    // 保存当前的 openKeys
    const savedOpenKeys = [...openKeys];

    try {
      // 标记正在刷新
      isRefreshingRef.current = true;

      await axios.post(`/pin_research_report`, {
        id: item.id
      });
      toast.success(item.isPinned ? '已取消置顶' : '置顶成功');

      setTreeData(await loadReportsTree());

      // 使用 setTimeout 确保 state 更新后再处理
      setTimeout(() => {
        // 恢复之前的展开状态
        setOpenKeys(savedOpenKeys);

        // 延迟后解除刷新标记
        setTimeout(() => {
          isRefreshingRef.current = false;
        }, 100);
      }, 0);
    } catch (error) {
      console.error('置顶失败:', error);
      toast.error('置顶失败');
      isRefreshingRef.current = false;
    }
  };

  const handleToggleHidden = async (item) => {
    const savedOpenKeys = [...openKeys];

    try {
      isRefreshingRef.current = true;

      await axios.post(`/toggle_research_report_hidden`, {
        id: item.id
      });
      toast.success(item.isHidden ? '已取消隐藏' : '已隐藏文件夹');

      setTreeData(await loadReportsTree());

      setTimeout(() => {
        setOpenKeys(savedOpenKeys);

        setTimeout(() => {
          isRefreshingRef.current = false;
        }, 100);
      }, 0);
    } catch (error) {
      console.error('隐藏/取消隐藏失败:', error);
      toast.error('操作失败');
      isRefreshingRef.current = false;
    }
  };

  const getParentKeys = (items, targetId) => {
    const parentKeys = [];

    const findParent = (items, targetId, currentParents = []) => {
      for (const item of items) {
        if (item.id === targetId) {
          return currentParents;
        }
        if (item.children && item.children.length > 0) {
          const result = findParent(item.children, targetId, [...currentParents, item.id]);
          if (result) {
            return result;
          }
        }
      }
      return null;
    };

    return findParent(items, targetId) || [];
  };

  const buildMenuItems = (items, parentId = null) => {
    return items.map(item => {
      // 构建菜单项
      const menuOptions = [];

      // 如果是研报，添加标记重点和置顶选项
      if (item.type === 'report') {
        menuOptions.push(
          {
            key: 'pin',
            icon: <PushpinOutlined />,
            label: item.isPinned ? '取消置顶' : '置顶',
            onClick: (e) => {
              e.domEvent.stopPropagation();
              handlePinReport(item);
            }
          },
                  {
          key: 'rename',
          icon: <EditOutlined />,
          label: '重命名',
          onClick: (e) => {
            e.domEvent.stopPropagation();
            handleRename(item);
          }
        },
          // {
          //   key: 'toggle-important',
          //   icon: <StarOutlined />,
          //   label: item.isImportant ? '取消重点' : '标记重点',
          //   onClick: (e) => {
          //     e.domEvent.stopPropagation();
          //     handleToggleImportant(item);
          //   }
          // },

          { type: 'divider' }
        );
      }

      // 如果是文件夹，添加新增子项选项
      if (item.type === 'folder') {
        menuOptions.push(
          {
            key: 'add-folder',
            icon: <FolderOutlined />,
            label: '新增子文件夹',
            onClick: (e) => {
              e.domEvent.stopPropagation();
              handleCreateInFolder(item.id, 'folder');
            }
          },
          {
            key: 'add-report',
            icon: <FileTextOutlined />,
            label: '新增子研报',
            onClick: (e) => {
              e.domEvent.stopPropagation();
              handleCreateInFolder(item.id, 'report');
            }
          },
          {
            key: 'toggle-hidden',
            icon: item.isHidden ? <EyeOutlined /> : <EyeInvisibleOutlined />,
            label: item.isHidden ? '取消隐藏' : '隐藏文件夹',
            onClick: (e) => {
              e.domEvent.stopPropagation();
              handleToggleHidden(item);
            }
          },
          { type: 'divider' }
        );
      }

      // 添加通用的重命名和删除选项
      menuOptions.push(
                  {
            key: 'toggle-important',
            icon: <StarOutlined />,
            label: item.isImportant ? '取消重点' : '标记重点',
            onClick: (e) => {
              e.domEvent.stopPropagation();
              handleToggleImportant(item);
            }
          },
                    {
            key: 'delete',
            icon: <DeleteOutlined />,
            label: '删除',
            danger: true,
            onClick: (e) => {
              e.domEvent.stopPropagation();
              handleDelete(item);
            }
          },
        // {
        //   key: 'delete',
        //   icon: <DeleteOutlined />,
        //   label: '删除',
        //   danger: true,
        //   onClick: (e) => {
        //     e.domEvent.stopPropagation();
        //     handleDelete(item);
        //   }
        // }
      );

      const menuItem = {
        key: item.id,
        className: item.isHidden ? 'hidden-folder-item-container' : '',
        label: (
          <Dropdown
            menu={{ items: menuOptions }}
            trigger={['contextMenu']}
            align={{ offset: [10, 10] }}
            dropdownStyle={{
              maxHeight: '300px',
              overflowY: 'auto'
            }}
          >
            <div
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}
              className={item.isHidden ? 'hidden-folder-item' : ''}
            >
              <Space style={{ flex: 1, minWidth: 0 }}>
                {item.type === 'folder' ? (
                  <Space size={4}>
                    {parentId === null && showCheckboxes && (
                      <Checkbox
                        checked={selectedFolders.includes(item.id)}
                        onChange={(e) => {
                          e.stopPropagation();
                          handleToggleSelect(item);
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    )}
                    <FolderOutlined />
                    {item.isHidden && <EyeInvisibleOutlined style={{ color: '#999', fontSize: '12px' }} />}
                  </Space>
                ) : (
                  <Space size={4}>
                    {item.isPinned && <PushpinOutlined style={{ color: getThemeColor(), fontSize: '12px' }} />}
                    {item.isImportant ? <StarOutlined style={{ color: '#faad14' }} /> : <FileTextOutlined />}
                  </Space>
                )}
                <Tooltip title={item.name} placement="left">
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      display: 'inline-block',
                      maxWidth: '160px',
                      verticalAlign: 'middle',
                      lineHeight: '1',
                      color: item.isHidden ? '#999' : (item.isImportant ? '#faad14' : 'inherit'),
                      fontWeight: item.isHidden ? 'normal' : ((item.isImportant || item.isPinned) ? 'bold' : 'normal'),
                      fontStyle: item.isHidden ? 'italic' : 'normal'
                    }}
                  >
                    {item.name}
                  </span>
                </Tooltip>
              </Space>
              <Dropdown
                menu={{ items: menuOptions }}
                trigger={['click']}
                dropdownStyle={{
                  maxHeight: '300px',
                  overflowY: 'auto'
                }}
              >
                <Button
                  className={`more-options-btn-${item.id}`}
                  type="text"
                  size="small"
                  icon={<MoreOutlined />}
                  onClick={(e) => e.stopPropagation()}
                />
              </Dropdown>
            </div>
          </Dropdown>
        ),
      };

      if (item.type === 'folder' && item.children && item.children.length > 0) {
        menuItem.children = buildMenuItems(item.children, item.id);
      }

      return menuItem;
    });
  };

  const beginNewReportClipboardRead = (type) => {
    newReportClipboardPromiseRef.current = type === 'report'
      ? readClipboardForNewReport()
      : Promise.resolve('');
  };

  const consumeNewReportClipboard = async () => {
    const promise = newReportClipboardPromiseRef.current;
    newReportClipboardPromiseRef.current = null;
    if (!promise) return '';
    try {
      return await promise;
    } catch (error) {
      console.warn('读取新建研报剪贴板内容失败:', error);
      return '';
    }
  };

  const handleCreateInFolder = (folderId, type) => {
    beginNewReportClipboardRead(type);
    setNewItemType(type);
    setNewItemName('');
    setContextMenuParentId(folderId);
    setCreateModalVisible(true);
  };

  const handleMenuSelect = async ({ key }) => {
    if (selectedFolders.includes(key)) {
      return;
    }

    setSelectedKey(key);
    // 保存当前的 openKeys，防止后续操作影响展开状态
    previousOpenKeysRef.current = [...openKeys];

    // 直接从当前的 treeData 获取 item，不使用 setTimeout
    const item = findItemById(treeData, key);

    if (item && item.type === 'report') {
      // 研报需要单独获取完整内容
      try {
        const response = await axios.get(`/get_research_report`, {
          params: { id: key }
        });
        const fullReport = response.data;
        setCurrentItem(fullReport);
        const content = removeMarkdownFirstLine(fullReport.content || '');
        setCurrentContent(content);
        setIsModified(false);

        if (editorInstance.current) {
          editorInstance.current.setValue(content);
        }
      } catch (error) {
        console.error('获取研报内容失败', error);
        toast.error('获取研报内容失败');
      }
    } else {
      setCurrentItem(item);
      setCurrentContent('');
      setIsModified(false);
    }
  };

  const findItemById = (items, id) => {
    for (const item of items) {
      if (item.id === id) {
        return item;
      }
      if (item.children) {
        const found = findItemById(item.children, id);
        if (found) return found;
      }
    }
    return null;
  };

  const handleCreate = (type) => {
    beginNewReportClipboardRead(type);
    setNewItemType(type);
    setNewItemName('');
    setContextMenuParentId(selectedKey && findItemById(treeData, selectedKey)?.type === 'folder' ? selectedKey : null);
    setCreateModalVisible(true);
  };

  const handleCreateTodayFolder = async () => {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    const folderName = `${year}${month}${day}`;

    try {
      isRefreshingRef.current = true;
      const response = await axios.post(`/create_research_report`, {
        parentId: null,
        name: folderName,
        type: 'folder',
        content: ''
      });

      const newItem = response.data.data;
      toast.success(`已创建当日文件夹: ${folderName}`);

      // 刷新数据并保持状态（若新建项不在当前分页窗口内，会补齐全量以保证能选中）
      const newTreeData = await loadReportsTreeEnsuring(newItem.id);
      setTreeData(newTreeData);

      // 自动选中并滚动
      setTimeout(() => {
        const itemFromNewData = findItemById(newTreeData, newItem.id);
        setSelectedKey(newItem.id);
        setCurrentItem(itemFromNewData || newItem);
        setCurrentContent('');
        setIsModified(false);

        // 自动滚动到该项并触发三个点菜单
        setTimeout(() => {
          const menuElement = document.querySelector(`[data-menu-id*="${newItem.id}"]`);
          if (menuElement) {
            menuElement.scrollIntoView({ behavior: 'smooth', block: 'center' });

            // 延迟触发点击，等待滚动完成
            setTimeout(() => {
              const moreBtn = document.querySelector(`.more-options-btn-${newItem.id}`);
              if (moreBtn) {
                moreBtn.click();
              }
            }, 300);
          }
          isRefreshingRef.current = false;
        }, 200);
      }, 50);
    } catch (error) {
      console.error('创建当日文件夹失败', error);
      toast.error('创建当日文件夹失败');
      isRefreshingRef.current = false;
    }
  };

  const confirmCreate = async () => {
    if (createSubmittingRef.current) return;
    if (!newItemName.trim()) {
      toast.error('请输入名称');
      return;
    }

    createSubmittingRef.current = true;
    // 研报内容使用打开新建弹窗时读取到的剪贴板文本；文件夹不需要正文
    const clipboardContent = newItemType === 'report' ? await consumeNewReportClipboard() : '';

    // 保存当前的 openKeys 和 contextMenuParentId
    const savedOpenKeys = [...openKeys];
    const parentIdToKeep = contextMenuParentId;

    try {
      // 标记正在刷新，防止菜单自动收起
      isRefreshingRef.current = true;

      const response = await axios.post(`/create_research_report`, {
        parentId: parentIdToKeep,
        name: newItemName,
        type: newItemType,
        content: clipboardContent
      });

      const newItem = response.data.data;
      toast.success('创建成功');
      setCreateModalVisible(false);

      // 刷新数据（若新建项不在当前分页窗口内，会补齐全量以保证能选中）
      const newTreeData = await loadReportsTreeEnsuring(newItem.id);
      setTreeData(newTreeData);

      // 刷新后重新展开之前展开的菜单，并确保父文件夹也展开
      setTimeout(() => {
        const keysToKeep = [...savedOpenKeys];
        if (parentIdToKeep && !keysToKeep.includes(parentIdToKeep)) {
          keysToKeep.push(parentIdToKeep);
        }
        setOpenKeys(keysToKeep);

        // 如果是新创建的研报，就选中它并填入已读取的剪贴板内容
        if (newItem.type === 'report') {
          shouldFocusEditorRef.current = true;
          setCurrentContent(clipboardContent);
          // 内容已在创建时持久化，不属于未保存修改；无需再点一次保存
          setIsModified(false);
          if (editorInstance.current) {
            editorInstance.current.setValue(clipboardContent);
          }

          // 从新获取的数据中找到完整的 item
          const itemFromNewData = findItemById(newTreeData, newItem.id);

          // 然后选中并设置当前项
          currentEditingIdRef.current = newItem.id;
          setCurrentItem(itemFromNewData || newItem);
          setSelectedKey(newItem.id);
        }

        // 延迟一段时间后再解除刷新标记
        setTimeout(() => {
          isRefreshingRef.current = false;
        }, 100);
      }, 50);
    } catch (error) {
      console.error('创建失败', error);
      toast.error('创建失败');
      isRefreshingRef.current = false;
    } finally {
      createSubmittingRef.current = false;
    }
  };

  const handleRename = (item) => {
    setNewItemName(item.name);
    renameTargetIdRef.current = item.id;
    setSelectedKey(item.id);
    setRenameModalVisible(true);
  };

  const confirmRename = async () => {
    if (!newItemName.trim()) {
      toast.error('请输入名称');
      return;
    }

    try {
      // 确定重命名目标：快捷新建流程需等待后台创建完成拿到新研报 id（创建失败时返回 null，弹窗已关闭）
      let targetId;
      if (quickCreateReadyRef.current) {
        targetId = await quickCreateReadyRef.current.promise;
        quickCreateReadyRef.current = null;
        if (!targetId) return;
      } else {
        targetId = renameTargetIdRef.current || selectedKey;
      }
      renameTargetIdRef.current = null;

      await axios.post(`/update_research_report`, {
        id: targetId,
        name: newItemName
      });
      toast.success('重命名成功');
      setRenameModalVisible(false);
      await refreshAndKeepSelection();
      // 快捷新建研报：填写完标题后自动聚焦编辑器，便于直接开始写作
      if (quickCreateFocusRef.current) {
        quickCreateFocusRef.current = false;
        focusEditorWhenReady();
      }
    } catch (error) {
      console.error('重命名失败', error);
      toast.error('重命名失败');
    }
  };

  const handleDelete = (item) => {
    Modal.confirm({
      title: '确认删除',
      content: item.type === 'folder'
        ? `确定要删除文件夹"${item.name}"吗？这将删除文件夹内的所有内容。`
        : `确定要删除研报"${item.name}"吗？`,
      okText: '确认',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        // 保存当前的 openKeys，删除后需要过滤掉被删除的项
        const savedOpenKeys = [...openKeys];

        try {
          // 标记正在刷新
          isRefreshingRef.current = true;

          await axios.post(`/delete_research_report`, {
            id: item.id
          });
          toast.success('删除成功');
          if (selectedKey === item.id) {
            setSelectedKey(null);
            setCurrentItem(null);
            setCurrentContent('');
          }

          setSelectedFolders(prev => prev.filter(id => id !== item.id));

          // 刷新数据并重新设置 openKeys，过滤掉被删除的文件夹
          await fetchReports(false);

          setTimeout(() => {
            // 过滤掉被删除的项及其子项
            const filteredOpenKeys = savedOpenKeys.filter(key => key !== item.id);
            setOpenKeys(filteredOpenKeys);

            // 延迟后解除刷新标记
            setTimeout(() => {
              isRefreshingRef.current = false;
            }, 100);
          }, 50);
        } catch (error) {
          console.error('删除失败', error);
          toast.error('删除失败');
          isRefreshingRef.current = false;
        }
      }
    });
  };

  const refreshAndKeepSelection = async () => {
    // 保存当前的 openKeys
    const savedOpenKeys = [...openKeys];

    try {
      // 标记正在刷新
      isRefreshingRef.current = true;

      const newTreeData = await loadReportsTreeEnsuring(selectedKey);
      setTreeData(newTreeData);

      // 使用 setTimeout 确保 state 更新后再处理
      setTimeout(async () => {
        // 恢复之前的展开状态
        setOpenKeys(savedOpenKeys);

        if (selectedKey) {
          const updatedItem = findItemById(newTreeData, selectedKey);
          if (updatedItem?.type === 'report') {
            // 研报需要重新获取完整内容
            try {
              const reportResponse = await axios.get(`/get_research_report`, {
                params: { id: selectedKey }
              });
              setCurrentItem(reportResponse.data);
              setCurrentContent(removeMarkdownFirstLine(reportResponse.data.content || ''));
            } catch (error) {
              console.error('重新获取研报内容失败', error);
              setCurrentItem(updatedItem);
            }
          } else {
            setCurrentItem(updatedItem);
          }
        }

        // 延迟后解除刷新标记
        setTimeout(() => {
          isRefreshingRef.current = false;
        }, 100);
      }, 0);
    } catch (error) {
      console.error('刷新数据失败', error);
      isRefreshingRef.current = false;
    }
  };

  // 从树中收集所有研报及其所在文件夹路径（路径用于按日期文件夹过滤）
  const collectAllReports = (items, folderPath = []) => {
    const results = [];
    (items || []).forEach(item => {
      if (item.type === 'folder') {
        if (item.children && item.children.length > 0) {
          results.push(...collectAllReports(item.children, [...folderPath, item.name]));
        }
      } else if (item.type === 'report') {
        results.push({ ...item, folderPath: folderPath.join(' / ') });
      }
    });
    return results;
  };

  const handleBatchCopy = async () => {
    if (!batchCopyRange || batchCopyRange.length !== 2) {
      toast.warning('请选择时间范围');
      return;
    }

    const [start, end] = batchCopyRange;

    try {
      setBatchCopyLoading(true);

      // 取全量树（避免分页窗口遗漏），并按文件夹路径中的 8 位日期过滤
      const items = await loadReportsTree(true);
      const allReports = collectAllReports(items);
      const reportsInRange = allReports.filter(report => {
        const match = report.folderPath?.match(/(\d{8})/);
        if (!match) return false;
        const reportDate = dayjs(match[1], 'YYYYMMDD');
        return !reportDate.isBefore(start.startOf('day')) && !reportDate.isAfter(end.startOf('day'));
      });

      if (reportsInRange.length === 0) {
        toast.warning('该时间范围内没有研报');
        return;
      }

      // 分批获取每篇研报的完整内容，避免并发过高
      const batchSize = 10;
      const fullReports = [];
      for (let i = 0; i < reportsInRange.length; i += batchSize) {
        const batch = reportsInRange.slice(i, i + batchSize);
        const batchResults = await Promise.all(
          batch.map(async (report) => {
            try {
              const response = await axios.get(`/get_research_report`, {
                params: { id: report.id }
              });
              return { ...report, content: removeMarkdownFirstLine(response.data?.content || '') };
            } catch (e) {
              return { ...report, content: '' };
            }
          })
        );
        fullReports.push(...batchResults);
      }

      // 按日期分组：key 为日期（YYYY-MM-DD），value 为该日期下的研报数组
      const groupedByDate = {};
      fullReports.forEach(report => {
        const match = report.folderPath?.match(/(\d{8})/);
        const dateKey = match ? dayjs(match[1], 'YYYYMMDD').format('YYYY-MM-DD') : '未知日期';
        if (!groupedByDate[dateKey]) {
          groupedByDate[dateKey] = [];
        }
        groupedByDate[dateKey].push({
          name: report.name,
          content: report.content
        });
      });

      // 下载为本地 JSON 文件
      const blob = new Blob([JSON.stringify(groupedByDate, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `研报_${start.format('YYYYMMDD')}_${end.format('YYYYMMDD')}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      toast.success(`已下载 ${fullReports.length} 篇研报`);
      setBatchCopyVisible(false);
    } catch (error) {
      console.error('批量导出失败:', error);
      toast.error('批量导出失败');
    } finally {
      setBatchCopyLoading(false);
    }
  };

  const handleSave = async () => {
    if (!selectedKey || !currentItem || currentItem.type !== 'report') {
      toast.warning('请先选择一个研报');
      return;
    }

    try {
      // 确保使用当前项的 id 而不是 selectedKey
      await axios.post(`/update_research_report`, {
        id: currentItem.id,
        content: currentContent,
        name: currentItem.name
      });
      toast.success('保存成功');
      setIsModified(false);
      await refreshAndKeepSelection();
    } catch (error) {
      console.error('保存失败', error);
      toast.error('保存失败');
    }
  };

  // Cmd/Ctrl+S 快捷保存：编辑研报时按下相当于点击保存按钮（无未保存修改时不触发请求）
  const saveShortcutRef = useRef(null);

  useEffect(() => {
    saveShortcutRef.current = () => {
      if (!currentItem || currentItem.type !== 'report' || !isModified) return;
      handleSave();
    };
  });

  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && String(e.key).toLowerCase() === 's') {
        e.preventDefault();
        saveShortcutRef.current?.();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Command+Control 快捷新建研报：先立即弹出标题输入弹窗（打开后自动聚焦、全选默认名），
  // 研报创建在后台异步进行（定位今日文件夹 -> 必要时创建 -> 新建研报），消除等待网络请求造成的卡顿感；
  // 用户点确定时若创建尚未完成，会等待创建结果再执行重命名
  const handleQuickCreateReport = async () => {
    if (quickCreateBusyRef.current || createModalVisible || renameModalVisible) return;
    quickCreateBusyRef.current = true;

    // 立即读取剪贴板（快捷键本身是用户手势），并弹出标题输入弹窗；创建时等待读取结果
    const clipboardPromise = readClipboardForNewReport();
    pendingNewReportContentRef.current = '';

    let resolveReady;
    const readyPromise = new Promise((resolve) => { resolveReady = resolve; });
    quickCreateReadyRef.current = { promise: readyPromise, resolve: resolveReady };
    setNewItemName(QUICK_NEW_REPORT_NAME);
    setRenameModalVisible(true);

    try {
      const clipboardContent = await clipboardPromise;
      // 取全量树定位今日日期文件夹，避免分页窗口漏掉
      const items = await loadReportsTree(true);
      const todayPath = findTodayFolderPath(items);
      let dateFolderId = todayPath ? todayPath[todayPath.length - 1] : null;

      if (!dateFolderId) {
        const folderResponse = await axios.post(`/create_research_report`, {
          parentId: null,
          name: dayjs().format('YYYYMMDD'),
          type: 'folder',
          content: ''
        });
        dateFolderId = folderResponse.data.data.id;
      }

      isRefreshingRef.current = true;

      const response = await axios.post(`/create_research_report`, {
        parentId: dateFolderId,
        name: QUICK_NEW_REPORT_NAME,
        type: 'report',
        content: clipboardContent
      });
      const newItem = response.data.data;

      const newTreeData = await loadReportsTreeEnsuring(newItem.id);
      setTreeData(newTreeData);

      // 树刷新后自动选中新建的研报（其所在日期文件夹会随 selectedKey 自动展开）
      pendingNewReportContentRef.current = clipboardContent;
      pendingSelectReportIdRef.current = newItem.id;

      // 输入完成后回车或点确定即完成重命名
      quickCreateFocusRef.current = true;
      quickCreateReadyRef.current?.resolve(newItem.id);

      setTimeout(() => {
        isRefreshingRef.current = false;
      }, 100);
    } catch (error) {
      console.error('快捷新建研报失败', error);
      toast.error('快捷新建研报失败');
      // 创建失败：关闭弹窗，并让等待中的重命名流程直接结束
      setRenameModalVisible(false);
      quickCreateReadyRef.current?.resolve(null);
      quickCreateReadyRef.current = null;
      isRefreshingRef.current = false;
    } finally {
      quickCreateBusyRef.current = false;
    }
  };

  // 让快捷键监听器始终调用最新的 handler（读取最新的弹窗状态）
  useEffect(() => {
    quickCreateShortcutRef.current = handleQuickCreateReport;
  });

  useEffect(() => {
    const handleKeyDown = (e) => {
      // Command+Control 组合：按下第二个修饰键（Meta 或 Control）时即触发
      if (e.metaKey && e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'Meta' || e.key === 'Control')) {
        e.preventDefault();
        quickCreateShortcutRef.current?.();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 快捷新建的研报：树刷新后自动选中并清空编辑器（日期文件夹由 openKeys 逻辑随 selectedKey 展开）
  useEffect(() => {
    const pendingId = pendingSelectReportIdRef.current;
    if (!pendingId || !treeData.length) return;
    const item = findItemById(treeData, pendingId);
    if (!item) return;
    pendingSelectReportIdRef.current = null;
    const newReportContent = pendingNewReportContentRef.current;
    pendingNewReportContentRef.current = '';
    setSelectedKey(item.id);
    setCurrentItem(item);
    setCurrentContent(newReportContent);
    // 剪贴板内容已在创建时写入文件，这里只是回显，不标记为未保存
    setIsModified(false);
  }, [treeData]);

  // 用 ref 来跟踪当前正在编辑的项目 id，防止内容错位
  const currentEditingIdRef = useRef(null);

  useEffect(() => {
    if (!currentItem || currentItem.type !== 'report') {
      return;
    }

    const initEditor = () => {
      if (!vditorRef.current || editorInstance.current) return;

      setTimeout(() => {
        if (!vditorRef.current) return;

        try {
          editorInstance.current = new Vditor(vditorRef.current, {
            cdn: VDITOR_CDN,
            minHeight: 500,
            type: 'markdown',
            value: currentContent,
            cache: { enable: false },
            // 缩短 input 回调防抖（默认 800ms），让保存按钮尽快从 disabled 变为可点
            undoDelay: 100,
            toolbar: [
              'emoji',
              'headings',
              'bold',
              'italic',
              'strike',
              'line',
              'quote',
              'list',
              'ordered-list',
              'check',
              'outdent',
              'indent',
              'code',
              'inline-code',
              'link',
              'table',
              'color',
              'highlight',
              'undo',
              'redo',
              'fullscreen',
              'info',
              'help'
            ],
            input: (value) => {
              const filtered = removeMarkdownFirstLine(value);
              setCurrentContent(filtered);
              setIsModified(true);
              // 内容更新时若首行包含 markdown 单词，立即重设编辑器内容以自动删除首行
              if (filtered !== value) {
                setTimeout(() => {
                  editorInstance.current?.setValue(filtered);
                }, 0);
              }
            },
            after: () => {
              if (shouldFocusEditorRef.current) {
                shouldFocusEditorRef.current = false;
                focusEditorWhenReady();
              }
            }
          });
        } catch (error) {
          console.error('初始化编辑器失败:', error);
        }
      }, 100);
    };

    initEditor();

    return () => {
      if (editorInstance.current) {
        try {
          editorInstance.current.destroy();
        } catch (error) {
          console.warn('销毁编辑器时出错:', error);
        }
        editorInstance.current = null;
      }
    };
  }, [currentItem?.type === 'report']);

  useEffect(() => {
    // 当选中的项目变化时，更新跟踪的 id 并设置编辑器内容
    if (currentItem?.type === 'report') {
      currentEditingIdRef.current = currentItem.id;

      if (editorInstance.current) {
        setTimeout(() => {
          // 确保当前的 currentItem 没有在延迟期间变化
          if (editorInstance.current && currentEditingIdRef.current === currentItem.id) {
            try {
              editorInstance.current.setValue(currentContent || '');
              if (shouldFocusEditorRef.current) {
                shouldFocusEditorRef.current = false;
                focusEditorWhenReady();
              }
            } catch (error) {
              console.warn('设置编辑器内容时出错:', error);
            }
          }
        }, 50);
      }
    } else {
      currentEditingIdRef.current = null;
    }
  }, [currentItem?.id]);

  return (
    <Layout className="research-report-module">
      <Sider width={300} className="report-sider">
        <div className="sider-header">
          <Space direction="vertical" style={{ width: '100%' }}>
            <div className="search-wrapper">
              <div className={`search-flex-container ${searchFocused ? 'search-focused' : ''}`}>
                <Input
                  placeholder="搜索文件夹或研报..."
                  prefix={<SearchOutlined />}
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                  allowClear
                  style={{ flex: 1 }}
                  onFocus={() => {
                    if (blurTimerRef.current) {
                      clearTimeout(blurTimerRef.current);
                    }
                    setSearchFocused(true);
                  }}
                  onBlur={() => {
                    blurTimerRef.current = setTimeout(() => {
                      setSearchFocused(false);
                    }, 150);
                  }}
                />
                <Button
                  type={filterImportant ? 'primary' : 'default'}
                  icon={<StarOutlined />}
                  onClick={() => {
                    setFilterImportant(!filterImportant);
                    if (filterImportant) {
                      setSearchKeyword('');
                    }
                  }}
                  className="search-action-btn"
                >
                  <span className={`btn-label ${searchFocused ? 'hidden' : ''}`}>重点</span>
                </Button>
                <Button
                  type={showHiddenFolders ? 'primary' : 'default'}
                  icon={showHiddenFolders ? <EyeOutlined /> : <EyeInvisibleOutlined />}
                  onClick={() => setShowHiddenFolders(!showHiddenFolders)}
                  className="search-action-btn"
                >
                  <span className={`btn-label ${searchFocused ? 'hidden' : ''}`}>隐藏</span>
                </Button>
              </div>
            </div>
            <div className="action-buttons">
              <Button
                type="primary"
                onClick={handleCreateTodayFolder}
                style={{ flex: 1.5 }}
              >
                今日
              </Button>
              <Button
                danger
                icon={<DeleteOutlined />}
                onClick={handleBatchDelete}
                style={{ flex: 1 }}
              >
                批量删除
              </Button>
            </div>
            <Text type="secondary" style={{ fontSize: 12, textAlign: 'center', display: 'block' }}>
              右键文件夹或点击 ··· 可在其中创建子项
            </Text>
          </Space>
        </div>
        <Menu
          mode="inline"
          selectedKeys={selectedKey ? [selectedKey] : []}
          openKeys={openKeys}
          onOpenChange={(keys) => {
            if (!isRefreshingRef.current) {
              setOpenKeys(keys);
            }
          }}
          items={buildMenuItems(filterTreeData(treeData, searchKeyword, filterImportant, showHiddenFolders))}
          onSelect={handleMenuSelect}
          className="report-menu"
          style={{ maxHeight: '700px', overflowY: 'auto' }}
        />
        {/* 首次只加载前 10 个顶层项，下方提供「加载更多」取回剩余全量 */}
        {treeData.length < totalCount && (
          <div className="load-more-wrapper">
            <Button block loading={loading} onClick={loadMoreReports}>
              加载更多
            </Button>
          </div>
        )}
      </Sider>
      <Content className="report-content">
        {currentItem?.type === 'report' ? (
          <>
            <div className="content-header">
              <div className="title-section">
                <Text strong className="report-title">{currentItem.name}</Text>
                {isModified && <span className="modified-tag">有未保存的修改</span>}
              </div>
              <div className="header-buttons">
                <Button
                  icon={<CopyOutlined />}
                  onClick={() => {
                    setBatchCopyRange([dayjs().subtract(9, 'day'), dayjs()]);
                    setBatchCopyVisible(true);
                  }}
                  className="save-btn"
                >
                  批量导出
                </Button>
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  onClick={handleSave}
                  disabled={!isModified}
                  className="save-btn"
                >
                  保存
                </Button>
              </div>
            </div>
            <div
              ref={vditorRef}
              className="vditor-container"
            />
          </>
        ) : currentItem?.type === 'folder' ? (
          <div className="empty-state">
            <FolderOutlined className="empty-icon" style={{ color: getThemeColor() }} />
            <div className="empty-text">文件夹: {currentItem.name}</div>
          </div>
        ) : (
          <div className="empty-state">
            <FileTextOutlined className="empty-icon" />
            <div className="empty-text">请从左侧选择一个研报或文件夹</div>
          </div>
        )}
      </Content>

      <Modal
        title={(() => {
          const locationText = contextMenuParentId ? '在文件夹中' : '在根目录';
          return `${locationText}新建${newItemType === 'folder' ? '文件夹' : '研报'}`;
        })()}
        open={createModalVisible}
        onOk={confirmCreate}
        onCancel={() => {
          setCreateModalVisible(false);
          // 取消新建后丢弃本次剪贴板读取结果，避免旧内容被下一次新建误用
          newReportClipboardPromiseRef.current = null;
        }}
      >
        <Input
          ref={createInputRef}
          placeholder="请输入名称"
          value={newItemName}
          onChange={(e) => setNewItemName(e.target.value)}
          onPressEnter={confirmCreate}
          autoFocus
        />
      </Modal>

      <Modal
        title="重命名"
        open={renameModalVisible}
        onOk={confirmRename}
        onCancel={() => {
          setRenameModalVisible(false);
          // 取消快捷新建的标题弹窗时，清掉「创建完成」信号，避免影响后续的重命名操作
          quickCreateReadyRef.current = null;
          renameTargetIdRef.current = null;
        }}
      >
        <Input
          ref={renameInputRef}
          placeholder="请输入新名称"
          value={newItemName}
          onChange={(e) => setNewItemName(e.target.value)}
          onPressEnter={confirmRename}
          autoFocus
        />
      </Modal>

      <Modal
        title="批量导出研报"
        open={batchCopyVisible}
        onOk={handleBatchCopy}
        onCancel={() => setBatchCopyVisible(false)}
        okText="下载"
        cancelText="取消"
        confirmLoading={batchCopyLoading}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>时间范围：</span>
          <DatePicker.RangePicker
            value={batchCopyRange}
            onChange={(dates) => setBatchCopyRange(dates)}
            allowClear={false}
            style={{ flex: 1 }}
          />
        </div>
      </Modal>
    </Layout>
  );
};

export default ResearchReportModule;
