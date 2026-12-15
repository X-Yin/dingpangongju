const fs = require('fs');
const path = require('path');
const { generateUniqueId } = require('../utils');

const RESEARCH_REPORTS_DIR = path.resolve(__dirname, '../data/research_reports');
const MENU_FILE = path.resolve(RESEARCH_REPORTS_DIR, 'menu.json');

const ensureDataDir = () => {
  if (!fs.existsSync(RESEARCH_REPORTS_DIR)) {
    fs.mkdirSync(RESEARCH_REPORTS_DIR, { recursive: true });
  }
  if (!fs.existsSync(MENU_FILE)) {
    fs.writeFileSync(MENU_FILE, JSON.stringify([], null, 2), 'utf-8');
  }
};

const getMenu = () => {
  ensureDataDir();
  const data = JSON.parse(fs.readFileSync(MENU_FILE, 'utf-8'));
  return data;
};

const writeMenu = (data) => {
  ensureDataDir();
  fs.writeFileSync(MENU_FILE, JSON.stringify(data, null, 2), 'utf-8');
};

const getReportContentPath = (id) => {
  return path.resolve(RESEARCH_REPORTS_DIR, `${id}.json`);
};

const saveReportContent = (id, content) => {
  const contentPath = getReportContentPath(id);
  fs.writeFileSync(contentPath, JSON.stringify({ content }, null, 2), 'utf-8');
};

const getReportContent = (id) => {
  const contentPath = getReportContentPath(id);
  if (fs.existsSync(contentPath)) {
    const data = JSON.parse(fs.readFileSync(contentPath, 'utf-8'));
    return data.content;
  }
  return '';
};

const deleteReportContent = (id) => {
  const contentPath = getReportContentPath(id);
  if (fs.existsSync(contentPath)) {
    fs.unlinkSync(contentPath);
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

const removeItemById = (items, id) => {
  for (let i = 0; i < items.length; i++) {
    if (items[i].id === id) {
      const removedItem = items[i];
      items.splice(i, 1);
      return removedItem;
    }
    if (items[i].children) {
      const removed = removeItemById(items[i].children, id);
      if (removed) return removed;
    }
  }
  return null;
};

const updateItemById = (items, id, updates) => {
  for (const item of items) {
    if (item.id === id) {
      Object.assign(item, updates);
      return true;
    }
    if (item.children) {
      if (updateItemById(item.children, id, updates)) {
        return true;
      }
    }
  }
  return false;
};

const addItemToParent = (items, parentId, newItem) => {
  if (!parentId) {
    items.push(newItem);
    return true;
  }
  for (const item of items) {
    if (item.id === parentId && item.type === 'folder') {
      if (!item.children) {
        item.children = [];
      }
      item.children.push(newItem);
      return true;
    }
    if (item.children) {
      if (addItemToParent(item.children, parentId, newItem)) {
        return true;
      }
    }
  }
  return false;
};

const findParentAndIndex = (items, id, parent = null) => {
  for (let i = 0; i < items.length; i++) {
    if (items[i].id === id) {
      return { parent, items, index: i };
    }
    if (items[i].children) {
      const result = findParentAndIndex(items[i].children, id, items[i]);
      if (result) return result;
    }
  }
  return null;
};

const pinResearchReport = (id) => {
  const menu = getMenu();
  const item = findItemById(menu, id);
  if (!item || item.type !== 'report') return false;

  // 切换置顶状态
  const newIsPinned = !item.isPinned;
  
  // 更新状态并处理位置
  const result = findParentAndIndex(menu, id);
  if (result) {
    const { items, index } = result;
    const targetItem = items[index];
    targetItem.isPinned = newIsPinned;
    
    // 如果是置顶操作，则移动到其所在层级的开头
    if (newIsPinned) {
      items.splice(index, 1);
      items.unshift(targetItem);
    }
  }
  
  writeMenu(menu);
  return true;
};

const deleteItemRecursively = (items, id) => {
  const removedItem = removeItemById(items, id);
  if (!removedItem) return;

  if (removedItem.type === 'report') {
    deleteReportContent(id);
  } else if (removedItem.type === 'folder' && removedItem.children) {
    const deleteChildren = (children) => {
      for (const child of children) {
        if (child.type === 'report') {
          deleteReportContent(child.id);
        } else if (child.children) {
          deleteChildren(child.children);
        }
      }
    };
    deleteChildren(removedItem.children);
  }
};

// 列表接口为每个研报额外附带可检索文本（标题 + 正文，统一转小写），
// 供前端搜索时一并匹配正文内容（如按股票名搜索，正文中提及该股票的研报也会命中）
const attachSearchText = (items) => {
  if (!Array.isArray(items)) return items;
  return items.map(item => {
    const next = { ...item };
    if (item.type === 'report') {
      next.searchText = `${String(item.name || '')}\n${getReportContent(item.id) || ''}`.toLowerCase();
    }
    if (item.children && item.children.length > 0) {
      next.children = attachSearchText(item.children);
    }
    return next;
  });
};

const getResearchReports = () => {
  return attachSearchText(getMenu());
};

// 研报列表分页（2026-10-12 新增，供「近期研报」左侧菜单首屏截断使用）：
// 只对顶层项分页（子项随所属顶层项整体返回），排序口径与前端左侧菜单保持一致
// （置顶优先，其次名称倒序），且只为本页返回的研报附带 searchText，避免首屏返回全量正文
const getResearchReportsPage = (offset = 0, limit = 10) => {
  const sorted = [...getMenu()].sort((a, b) => {
    if (a.isPinned && !b.isPinned) return -1;
    if (!a.isPinned && b.isPinned) return 1;
    return String(b.name || '').localeCompare(String(a.name || ''));
  });
  const items = sorted.slice(offset, offset + limit);
  return {
    items: attachSearchText(items),
    total: sorted.length,
    offset,
    hasMore: offset + items.length < sorted.length,
  };
};

const getResearchReportById = (id) => {
  const menu = getMenu();
  const item = findItemById(menu, id);
  if (!item) return null;
  
  if (item.type === 'report') {
    return {
      ...item,
      content: getReportContent(id)
    };
  }
  return item;
};

const createResearchReport = (parentId, name, type, content = '') => {
  const menu = getMenu();
  const newItem = {
    id: generateUniqueId(),
    name,
    type,
    isImportant: false,
    isHidden: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  if (type === 'folder') {
    newItem.children = [];
  }
  addItemToParent(menu, parentId, newItem);
  writeMenu(menu);
  
  if (type === 'report') {
    saveReportContent(newItem.id, content);
  }
  
  return newItem;
};

// Chrome 扩展「已添加」主题记录：仅当天有效，dev-with-clear.js 每次服务启动时清除。
const ZSXQ_ADDED_TOPICS_FILE = process.env.ZSXQ_ADDED_TOPICS_FILE
  ? path.resolve(process.env.ZSXQ_ADDED_TOPICS_FILE)
  : path.resolve(__dirname, '../data/zsxq_added_topics.json');

const readZsxqAddedTopics = () => {
  try {
    if (fs.existsSync(ZSXQ_ADDED_TOPICS_FILE)) {
      const data = JSON.parse(fs.readFileSync(ZSXQ_ADDED_TOPICS_FILE, 'utf8'));
      return Array.isArray(data?.topicIds) ? data.topicIds : [];
    }
  } catch (e) {
    console.error('读取知识星球已添加主题记录失败:', e);
  }
  return [];
};

const addZsxqAddedTopic = (topicId) => {
  if (!topicId) return readZsxqAddedTopics();
  const topicIds = readZsxqAddedTopics();
  if (topicIds.includes(topicId)) return topicIds;
  topicIds.push(topicId);
  try {
    fs.writeFileSync(
      ZSXQ_ADDED_TOPICS_FILE,
      JSON.stringify({ topicIds, updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
  } catch (e) {
    console.error('写入知识星球已添加主题记录失败:', e);
  }
  return topicIds;
};

const clearZsxqAddedTopics = () => {
  try {
    if (fs.existsSync(ZSXQ_ADDED_TOPICS_FILE)) {
      fs.unlinkSync(ZSXQ_ADDED_TOPICS_FILE);
    }
  } catch (e) {
    console.error('清除知识星球已添加主题记录失败:', e);
  }
};

// Chrome 扩展导入：一次读取/写入菜单，避免「查找今日文件夹 + 创建研报」两次读写之间互相覆盖。
// 日期文件夹兼容 YYYYMMDD 与 YYYY-MM-DD；不存在时创建在根目录。
const importResearchReportToDate = ({ title, content, folderName, sourceUrl = '' }) => {
  const menu = getMenu();
  const dashedName = /^\d{8}$/.test(folderName)
    ? `${folderName.slice(0, 4)}-${folderName.slice(4, 6)}-${folderName.slice(6)}`
    : null;
  const folderNames = new Set([folderName, dashedName].filter(Boolean));

  let dateFolder = null;
  const findDateFolder = (items) => {
    for (const item of items || []) {
      if (item?.type === 'folder' && folderNames.has(item.name)) {
        dateFolder = item;
        return true;
      }
      if (item?.children?.length && findDateFolder(item.children)) return true;
    }
    return false;
  };
  findDateFolder(menu);

  const now = new Date().toISOString();
  if (!dateFolder) {
    dateFolder = {
      id: generateUniqueId(),
      name: folderName,
      type: 'folder',
      isImportant: false,
      isHidden: false,
      createdAt: now,
      updatedAt: now,
      children: [],
    };
    menu.push(dateFolder);
  }
  if (!Array.isArray(dateFolder.children)) dateFolder.children = [];

  const report = {
    id: generateUniqueId(),
    name: title,
    type: 'report',
    isImportant: false,
    isHidden: false,
    createdAt: now,
    updatedAt: now,
    ...(sourceUrl ? { sourceUrl } : {}),
  };
  dateFolder.children.push(report);
  writeMenu(menu);
  saveReportContent(report.id, content);

  return { report, folder: dateFolder };
};

const updateResearchReport = (id, updates) => {
  const menu = getMenu();
  const item = findItemById(menu, id);
  if (!item) return null;
  
  const updatedItem = {
    ...item,
    ...updates,
    updatedAt: new Date().toISOString()
  };
  
  updateItemById(menu, id, updatedItem);
  writeMenu(menu);
  
  if (item.type === 'report' && updates.content !== undefined) {
    saveReportContent(id, updates.content);
  }
  
  return updatedItem;
};

const deleteResearchReport = (id) => {
  const menu = getMenu();
  deleteItemRecursively(menu, id);
  writeMenu(menu);
  return true;
};

const deleteResearchReports = (ids) => {
  const menu = getMenu();
  for (const id of ids) {
    deleteItemRecursively(menu, id);
  }
  writeMenu(menu);
  return true;
};

const moveResearchReport = (id, newParentId) => {
  const menu = getMenu();
  const removedItem = removeItemById(menu, id);
  if (!removedItem) return false;

  addItemToParent(menu, newParentId, removedItem);
  writeMenu(menu);
  return true;
};

/**
 * 取最近 N 个文件夹（按 name 即日期字符串降序）内所有研报及其内容
 * 用于「复制上下文」功能
 */
const getRecentFoldersReports = (folderCount = 30) => {
  const menu = getMenu();
  const folders = menu
    .filter((item) => item && item.type === 'folder')
    .sort((a, b) => String(b.name).localeCompare(String(a.name)));

  const recentFolders = folders.slice(0, folderCount);
  const result = [];

  for (const folder of recentFolders) {
    const reports = [];
    const collectReports = (items) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (item.type === 'report') {
          reports.push({
            id: item.id,
            name: item.name,
            content: getReportContent(item.id),
            isImportant: !!item.isImportant,
            isPinned: !!item.isPinned,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          });
        } else if (item.type === 'folder' && item.children) {
          collectReports(item.children);
        }
      }
    };
    collectReports(folder.children);
    // 文件夹内按 updatedAt 降序排列研报
    reports.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    result.push({
      folderName: folder.name,
      reports,
    });
  }

  return result;
};

module.exports = {
  getResearchReports,
  getResearchReportsPage,
  getResearchReportById,
  createResearchReport,
  importResearchReportToDate,
  updateResearchReport,
  deleteResearchReport,
  deleteResearchReports,
  moveResearchReport,
  pinResearchReport,
  getRecentFoldersReports,
  readZsxqAddedTopics,
  addZsxqAddedTopic,
  clearZsxqAddedTopics,
};
