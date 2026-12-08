import { useEffect, useLayoutEffect, useState, useMemo, useRef, useCallback } from "react";
import { createPortal } from 'react-dom';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import { Row, Col, Spin, Modal, Input, Button } from 'antd';
import { ArrowUpOutlined, ArrowDownOutlined, LockOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import { local_ip } from '../../constant';
import StockKLineModal from '../../components/StockKLineModal';
import IndexOverlayTline from '../../components/IndexOverlayTline';
import { useEmotionSuggestion } from '../../hooks/emotion';
import { getThemeColor } from '../../utils/theme';
import { isTradingDay, isAfterMarketClose } from '../../utils/tradingDay';
import TopGlobalAlerts from './components/TopGlobalAlerts';
import PageMeta from './components/PageMeta';
import MainMoneyCharts from './components/MainMoneyCharts';
import OpeningBattleCards from './components/OpeningBattleCards';
import BlockRankingCards from './components/BlockRankingCards';
import WatchlistTopRanking from './components/WatchlistTopRanking';
import SectorRankingMonitor from './components/SectorRankingMonitor';
import BlockAlertCard from './components/BlockAlertCard';
import OverlayTimelineSection from './components/OverlayTimelineSection';
import SiweiLitePanel from './components/SiweiLitePanel';
import MarketPulsePanel from './components/MarketPulsePanel';
import StockChangeMonitor from './components/StockChangeMonitor';
import BlockMoneyMonitor from './components/BlockMoneyMonitor';
import RihanMonitor from './components/RihanMonitor';
import WatchlistMonitor from './components/WatchlistMonitor';
import KeyBlocksMonitor from './components/KeyBlocksMonitor';
import GoodNewsModal from './components/GoodNewsModal';
import LogicExploreModal from './components/LogicExploreModal';
import AddStockModal from './components/AddStockModal';
import RenameStockModal from './components/RenameStockModal';
import TempHideStockModal from './components/TempHideStockModal';
import IndexOverlayFullscreenModal from './components/IndexOverlayFullscreenModal';
import BuyPointDiagnosisModal from './components/BuyPointDiagnosisModal';
import ThemeColorModal from './components/ThemeColorModal';
import SiweiLiti from '../fupan/SiweiLiti';
import { DEFAULT_THEME_COLOR } from './utils/themeColor';
import { buildPackVars, getThemePacks, setRemoteThemePacks } from './utils/themePacks';
import { hideStock, unhideStock, cleanExpiredHiddenStocks, filterHiddenStocks } from './utils/hiddenStocks';
import { fetchAndCopyContext } from './utils/copyContext';
import './index.scss';
import toast from '../../components/Toast';

// 市场盯盘页访问密码（前端写死，刷新页面后需重新输入）
const DINGPAN_ACCESS_PASSWORD = '00000000000000000000';

// 板块资金监控配置（模块级常量：引用稳定，传给自治子组件作 props 不会触发其轮询重建）
const TARGET_BLOCKS = [
    '光通信模块',
    '创新药',
    '半导体概念',
    '银行Ⅱ',
    '液冷',
    '保险Ⅱ',
    '证券Ⅱ',
    'PCB',
    '中证500',
    'MLCC',
    '商业航天',
    '机器人概念',
    '锂电池概念',
    '存储芯片',
    '黄金概念'
];
const BLOCK_MONEY_BIG_CHANGE_THRESHOLD = 500000000; // 5 亿
// 卡片中只展示这几个板块（监控告警仍覆盖全部 TARGET_BLOCKS）
const DISPLAY_BLOCKS = ['创新药', '银行Ⅱ', '光通信模块', '半导体概念', '存储芯片', '黄金概念'];

const colorMap = {
    lowGreen: '#00B42A',
    mediumGreen: '#00B42A',
    highGreen: '#00881C',
    lowRed: '#F53F3F',
    mediumRed: '#F53F3F',
    highRed: '#C92323',
};

const bgMap = {
    lowGreen: '#E8FFEA',
    mediumGreen: '#AFF0B5',
    highGreen: '#73E581',
    lowRed: '#FFECE8',
    mediumRed: '#FFD8D0',
    highRed: '#FFB1A4',
};

const isInMiddayBreak = (time) => {
    if (typeof time !== 'string' || time.length < 4) return false;
    const normalizedTime = time.padEnd(6, '0');
    return normalizedTime >= '113000' && normalizedTime < '130000';
};

// 传给 memo 化子组件的稳定 style 引用（内联字面量会让子组件 memo 失效）
const MAIN_MONEY_STYLE = { marginTop: 12 };
const STOCK_CHANGE_STYLE = { marginTop: 20 };

const filterTradingSessionHistoryData = (records) => {
    if (!Array.isArray(records)) return [];
    return records.filter(([time]) => !isInMiddayBreak(time));
};

// 是否已收盘（统一来自 utils/tradingDay，非交易日视为已收盘，交易日 9:15 前或 14:59 及以后）

// 判断当前是否在交易时段内（非交易日（周末/节假日，以交易日历为准）和非交易时间不提醒）
const isWithinTradingHours = () => {
    const now = dayjs();
    if (!isTradingDay(now)) return false; // 非交易日不提醒

    const timeMinutes = now.hour() * 60 + now.minute();
    // 交易时段：9:15-11:30, 13:00-15:00
    if (timeMinutes >= 9 * 60 + 15 && timeMinutes <= 11 * 60 + 30) return true;
    if (timeMinutes >= 13 * 60 && timeMinutes <= 15 * 60) return true;
    return false;
};

const DingPan = () => {
    const navigate = useNavigate();

    // 交易日交易时间内，停留在本页超过设定分钟自动跳转到专注交易页（/opening_battle）
    // 停留上限（分钟）保存在后端 data/dingpan_settings.json，可在 debug 面板修改；
    // 用 ref 存当前上限，修改设置后无需重置本页停留计时
    const stayLimitMsRef = useRef(60 * 1000);
    const fetchStayLimit = useCallback(() => {
        axios.get(`/api/dingpan_settings`)
            .then((res) => {
                const n = Number(res.data?.data?.stayLimitMinutes);
                if (Number.isFinite(n) && n > 0) stayLimitMsRef.current = n * 60 * 1000;
            })
            .catch(() => {}); // 拉取失败保持默认 1 分钟
    }, []);

    useEffect(() => {
        fetchStayLimit();
        // debug 面板保存后广播事件，立即生效
        window.addEventListener('dingpan-stay-limit-changed', fetchStayLimit);
        return () => window.removeEventListener('dingpan-stay-limit-changed', fetchStayLimit);
    }, [fetchStayLimit]);

    useEffect(() => {
        const enterTime = Date.now();
        const timer = setInterval(() => {
            if (Date.now() - enterTime > stayLimitMsRef.current && isWithinTradingHours()) {
                clearInterval(timer);
                navigate('/opening_battle');
            }
        }, 5 * 1000);
        return () => clearInterval(timer);
    }, [navigate]);

    // 访问密码门禁状态（不持久化：刷新页面或重新进入菜单后需重新输入）
    const [unlocked, setUnlocked] = useState(true); // TODO: 暂时注释掉锁，恢复时改回 false
    const [passwordInput, setPasswordInput] = useState('');
    const [passwordError, setPasswordError] = useState(false);

    const handleUnlockSubmit = () => {
        if (passwordInput === DINGPAN_ACCESS_PASSWORD) {
            setUnlocked(true);
            setPasswordInput('');
            setPasswordError(false);
        } else {
            setPasswordError(true);
            setPasswordInput('');
        }
    };

    // 功能开关：板块异动监控模块（设为true可重新启用）
    const SHOW_BLOCK_ALERT_MONITOR = false;

    const [data, setData] = useState({ unNormalDaPanData: [], unNormalStockList: [], diagnoseData: [], topAndBottomBlockData: null, allStockData: {}, amountInfo: null, jingJiaQiangChouData: [], kaiPanZhuDongData: [], kaiPanXiaCuoData: [], openingPrices: null });
    const [loading, setLoading] = useState(true);
    const [lastUpdated, setLastUpdated] = useState(null);
    const [searchQuery, setSearchQuery] = useState(''); // 自选股搜索关键词
    const [watchlistRemoteCodeSet, setWatchlistRemoteCodeSet] = useState(() => new Set()); // 远程搜索纠错命中的自选股代码集合（比如用户输错形近字时由同花顺纠正）
    const watchlistRemoteSeqRef = useRef(0);
    // 情绪周期弹窗（内嵌四维立体，使用实时连板 + 实时资金/成交量占比数据）
    const [emotionCycleVisible, setEmotionCycleVisible] = useState(false);
    const [emotionCycleLoading, setEmotionCycleLoading] = useState(false);
    const [emotionCycleLoadingSeconds, setEmotionCycleLoadingSeconds] = useState(0);
    const [emotionCycleData, setEmotionCycleData] = useState(null);
    const [emotionCyclePrefetch, setEmotionCyclePrefetch] = useState(null);
    const emotionCycleLoadingRef = useRef(false);
    const emotionCycleTimerRef = useRef(null);
    const [klineModalVisible, setKlineModalVisible] = useState(false);
    const [klineInitialTab, setKlineInitialTab] = useState(null); // K 线弹窗打开时默认定位的 tab
    const [selectedStock, setSelectedStock] = useState(null);
    const [overlayInlineAddStock, setOverlayInlineAddStock] = useState(null); // 首页叠加分时增量添加
    const notifiedStocks = useRef(new Set()); // 用于记录已通知的异动，防止重复提醒
    const prevAllStockDataRef = useRef({}); // 记录上一次的自选股数据，用于对比涨幅趋势
    // fetchData 定义在组件后部，用 ref 转发引用，使前部的 handler 可以 useCallback([]) 稳定化
    const fetchDataRef = useRef(null);
    const [newStockCode, setNewStockCode] = useState(''); // 新增股票代码
    const [newStockName, setNewStockName] = useState(''); // 新增股票名称
    const [newStockBlockName, setNewStockBlockName] = useState(''); // 新增股票板块
    const [newStockIsTech, setNewStockIsTech] = useState(true); // 是否为科技股，默认打开
    const [newStockWatchMarketCap, setNewStockWatchMarketCap] = useState(true); // 是否关注市值，默认关注
    const [newStockWatchPE, setNewStockWatchPE] = useState(true); // 是否关注 PE，默认关注
    const [editingStockCode, setEditingStockCode] = useState(''); // 正在编辑的自选股代码（'' 表示新增模式）
    const [addStockModalVisible, setAddStockModalVisible] = useState(false); // 新增/编辑股票弹窗可见性
    const [addingStock, setAddingStock] = useState(false); // 新增股票提交中
    const [showOnlyImportant, setShowOnlyImportant] = useState(() => {
        return localStorage.getItem('dingpan_showOnlyImportant') === 'true';
    }); // 是否只显示重点标记股票
    const [sortOrder, setSortOrder] = useState(() => {
        return localStorage.getItem('dingpan_sortOrder') || 'none'; // 'none', 'asc', 'desc'
    }); // 排序设置
    const [sortField, setSortField] = useState(() => {
        return localStorage.getItem('dingpan_sortField') || 'change'; // 'change' | 'mainFund'
    }); // 排序字段
    const [techFilter, setTechFilter] = useState(() => {
        const saved = localStorage.getItem('dingpan_techFilter');
        const valid = ['all', 'tech', 'nonTech'];
        return valid.includes(saved) ? saved : 'all';
    }); // 全量自选股科技股筛选：'all' 全量 / 'tech' 只看科技股 / 'nonTech' 只看非科技股
    const [stockViewMode, setStockViewMode] = useState(() => {
        const saved = localStorage.getItem('dingpan_stockViewMode');
        const valid = ['grouped', 'merged', 'statistics', 'research'];
        return valid.includes(saved) ? saved : 'grouped';
    }); // 个股幅度异动视图模式

    // DIY 主题色配置：{ pack, itemTitleColor, itemBorderColor, numberFontFamily, numberFontSize }
    // pack: 主题包 id（'' 为默认样式），生效时 DIY 字段禁用，样式由主题包 CSS 变量接管
    const [themeColor, setThemeColor] = useState(() => {
        try {
            const saved = localStorage.getItem('dingpan_themeColor');
            return saved ? { ...DEFAULT_THEME_COLOR, ...JSON.parse(saved) } : { ...DEFAULT_THEME_COLOR };
        } catch {
            return { ...DEFAULT_THEME_COLOR };
        }
    });
    const [themeColorModalVisible, setThemeColorModalVisible] = useState(false);
    // 弹窗内未保存的实时预览主题包（null 表示无预览）；不写入 localStorage，取消时自动失效
    const [themePreviewPack, setThemePreviewPack] = useState(null);
    // 编辑主题包颜色时的实时预览数据（仅内存，点击保存才写入后端）
    const [themePreviewPackData, setThemePreviewPackData] = useState(null);
    // 主题包列表：由后端 /theme_packs/list 返回，加载失败时回退到本地静态列表
    const [themePacks, setThemePacks] = useState(() => getThemePacks());

    // 预览优先于已保存配置，用于弹窗中悬停/点选时即时生效
    const themeColorView = useMemo(
        () => (themePreviewPack === null ? themeColor : { ...themeColor, pack: themePreviewPack }),
        [themeColor, themePreviewPack]
    );

    // 当前生效的主题包（null 表示默认样式）
    const activeThemePack = useMemo(() => {
        if (!themeColorView.pack) return null;
        // 编辑颜色中的实时预览数据优先
        const previewData = themePreviewPackData?.id === themeColorView.pack ? themePreviewPackData : null;
        return previewData || themePacks.find(p => p.id === themeColorView.pack) || null;
    }, [themeColorView.pack, themePacks, themePreviewPackData]);
    // 主题包 CSS 变量（挂到 .dingpan-container 上，仅外层组件消费）
    const packVars = useMemo(
        () => (activeThemePack ? buildPackVars(activeThemePack) : undefined),
        [activeThemePack]
    );
    // 主题包生效时传给组件的 themeColor 清空，避免 DIY 内联样式与主题包冲突
    const effThemeColor = useMemo(
        () => (activeThemePack ? { ...DEFAULT_THEME_COLOR } : themeColorView),
        [activeThemePack, themeColorView]
    );

    // 研报数据相关状态
    const [jigouReports, setJigouReports] = useState([]);
    const [recentResearchReports, setRecentResearchReports] = useState([]);
    const [researchReportsLoading, setResearchReportsLoading] = useState(false);
    const [researchReportsLoaded, setResearchReportsLoaded] = useState(false);

    // 利好消息弹窗相关状态
    const [showGoodNewsModal, setShowGoodNewsModal] = useState(false);
    const [matchedReports, setMatchedReports] = useState([]);
    const [currentGoodNewsStock, setCurrentGoodNewsStock] = useState('');

    // 逻辑探查弹窗相关状态
    const [showLogicExploreModal, setShowLogicExploreModal] = useState(false);
    const [logicExploreStock, setLogicExploreStock] = useState(null);
    const [logicExploreLoading, setLogicExploreLoading] = useState(false);
    const [jigouMatchedReports, setJigouMatchedReports] = useState([]);
    const [researchMatchedReports, setResearchMatchedReports] = useState([]);

    // 重命名股票弹窗相关状态
    const [renameModalVisible, setRenameModalVisible] = useState(false);
    const [renameStockCode, setRenameStockCode] = useState('');
    const [renameStockName, setRenameStockName] = useState('');

    // 暂时隐藏股票相关状态（localStorage 持久化，按自然日计）
    const [hiddenStockMap, setHiddenStockMap] = useState(() => cleanExpiredHiddenStocks());
    const [tempHideModalVisible, setTempHideModalVisible] = useState(false);
    const [tempHideStock, setTempHideStock] = useState(null);
    // 打开弹窗事件中记录的时间戳（事件处理器内可安全调用 Date.now），供弹窗计算剩余天数
    const [tempHideOpenTs, setTempHideOpenTs] = useState(0);
    const [refreshingStockData, setRefreshingStockData] = useState(false);
    const [refreshingBlockData, setRefreshingBlockData] = useState(false);
    const [watchlistMainFund, setWatchlistMainFund] = useState({});

    // 买点诊断弹窗相关状态
    const [showBuyPointDiagnosisModal, setShowBuyPointDiagnosisModal] = useState(false);
    const [buyPointDiagnosisStock, setBuyPointDiagnosisStock] = useState(null);
    const [buyPointDiagnosisData, setBuyPointDiagnosisData] = useState(null);
    const [buyPointDiagnosisLoading, setBuyPointDiagnosisLoading] = useState(false);

    // 交易纪律弹窗状态（每个交易日 9:30-9:40 强制显示，期间不可手动关闭，9:40 后自动关闭）
    const [disciplineModalVisible, setDisciplineModalVisible] = useState(false);

    // 监听筛选状态变化并存入 localStorage
    useEffect(() => {
        localStorage.setItem('dingpan_showOnlyImportant', showOnlyImportant);
    }, [showOnlyImportant]);

    // 监听排序设置变化并存入 localStorage
    useEffect(() => {
        localStorage.setItem('dingpan_sortOrder', sortOrder);
    }, [sortOrder]);

    useEffect(() => {
        localStorage.setItem('dingpan_sortField', sortField);
    }, [sortField]);

    // 表头排序：同字段循环 none→asc→desc→none，切换字段默认倒序（大到小）
    const handleSortChange = useCallback((field) => {
        if (field === sortField) {
            if (sortOrder === 'none') setSortOrder('asc');
            else if (sortOrder === 'asc') setSortOrder('desc');
            else setSortOrder('none');
        } else {
            setSortField(field);
            setSortOrder('desc');
        }
    }, [sortField, sortOrder]);

    // 监听科技股筛选状态变化并存入 localStorage
    useEffect(() => {
        localStorage.setItem('dingpan_techFilter', techFilter);
    }, [techFilter]);

    // 循环切换科技股筛选：全量 → 只看科技股 → 只看非科技股 → 全量
    const cycleTechFilter = useCallback(() => {
        setTechFilter(prev => (prev === 'all' ? 'tech' : prev === 'tech' ? 'nonTech' : 'all'));
    }, []);

    // 监听主题色配置变化并存入 localStorage
    useEffect(() => {
        localStorage.setItem('dingpan_themeColor', JSON.stringify(themeColor));
    }, [themeColor]);

    // 主题随机播放：开启后每隔 5 分钟随机切换一个主题包（不会切到当前包）
    useEffect(() => {
        if (!themeColor.randomPlay) return undefined;
        const timer = setInterval(() => {
            setThemeColor(prev => {
                const ids = themePacks.map(p => p.id);
                if (!ids.length) return prev;
                let next = prev.pack;
                while (next === prev.pack && ids.length > 1) {
                    next = ids[Math.floor(Math.random() * ids.length)];
                }
                if (next === prev.pack) return prev;
                return { ...prev, pack: next };
            });
        }, 5 * 60 * 1000);
        return () => clearInterval(timer);
    }, [themeColor.randomPlay, themePacks]);

    // 交易纪律弹窗：每个交易日 9:30:00-9:40:00 显示，非交易日（周末/节假日，以交易日历为准）与午休/收盘后不显示
    useEffect(() => {
        const updateVisibility = () => {
            const now = dayjs();
            if (!isTradingDay(now)) {
                setDisciplineModalVisible(prev => (prev ? false : prev));
                return;
            }
            const totalSeconds = now.hour() * 3600 + now.minute() * 60 + now.second();
            const inWindow = totalSeconds >= 9 * 3600 + 30 * 60 && totalSeconds < 9 * 3600 + 40 * 60;
            setDisciplineModalVisible(prev => (prev !== inWindow ? inWindow : prev));
        };
        updateVisibility();
        const id = setInterval(updateVisibility, 1000);
        return () => clearInterval(id);
    }, []);

    // 应用后端返回的主题包列表：同步到模块级缓存（App.jsx 等读取页面背景色时也会用到）
    const applyThemePacks = (packs) => {
        if (!Array.isArray(packs)) return;
        setRemoteThemePacks(packs);
        setThemePacks(packs);
    };

    // 从后端加载主题包列表；失败时保留当前列表（首次加载失败则使用本地静态列表）
    // useCallback 稳定引用：作为 props 传给 memo 化的子组件时不触发其重渲染
    const loadThemePacks = useCallback(async () => {
        try {
            const res = await axios.get(`/theme_packs/list`);
            if (res.data?.success) applyThemePacks(res.data.data);
        } catch (error) {
            console.error('加载主题包列表失败:', error);
        }
    }, []);

    useEffect(() => {
        loadThemePacks();
        // 仅首次进入页面加载一次，之后由弹窗打开/增删操作刷新
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 新增主题包：后端校验 JSON 结构，成功后刷新列表
    const handleAddThemePack = useCallback(async (pack) => {
        const res = await axios.post(`/theme_packs/add`, { pack });
        if (!res.data?.success) throw new Error(res.data?.message || '新增主题包失败');
        applyThemePacks(res.data.data);
        return res.data.data;
    }, []);

    // 更新主题包（编辑颜色后保存）：后端按 token 合并，成功后刷新列表
    const handleUpdateThemePack = useCallback(async (id, tokens) => {
        const res = await axios.post(`/theme_packs/update`, { id, pack: { tokens } });
        if (!res.data?.success) throw new Error(res.data?.message || '更新主题包失败');
        applyThemePacks(res.data.data);
        return res.data.data;
    }, []);

    // 删除主题包；若删除的是当前生效主题，则回退到默认主题
    const handleDeleteThemePack = useCallback(async (id) => {
        const res = await axios.post(`/theme_packs/delete`, { id });
        if (!res.data?.success) throw new Error(res.data?.message || '删除主题包失败');
        applyThemePacks(res.data.data);
        setThemeColor(prev => (prev.pack === id ? { ...prev, pack: '' } : prev));
        setThemePreviewPack(prev => (prev === id ? '' : prev));
        setThemePreviewPackData(prev => (prev?.id === id ? null : prev));
        return res.data.data;
    }, []);

    const handleSaveThemeColor = useCallback((next) => {
        setThemeColor(next);
        setThemePreviewPack(null);
        setThemePreviewPackData(null);
        setThemeColorModalVisible(false);
    }, []);

    // 关闭弹窗：未保存的预览失效，恢复已保存的主题
    const handleCancelThemeColor = useCallback(() => {
        setThemePreviewPack(null);
        setThemePreviewPackData(null);
        setThemeColorModalVisible(false);
    }, []);

    // 打开新增股票弹窗：清空上一次的残留输入，避免带着旧 code 直接提交
    const handleOpenAddStockModal = useCallback(() => {
        setEditingStockCode('');
        setNewStockCode('');
        setNewStockName('');
        setNewStockBlockName('');
        setNewStockIsTech(true);
        setNewStockWatchMarketCap(true);
        setNewStockWatchPE(true);
        setAddStockModalVisible(true);
    }, []);

    // 打开编辑股票弹窗（右键菜单「编辑」）：用该股现有内容预填，所有字段均可重新编辑
    const handleOpenEditStockModal = useCallback((stock) => {
        setEditingStockCode(stock.code);
        setNewStockCode(stock.code);
        setNewStockName(stock.stockName || '');
        setNewStockBlockName(stock.blockName && stock.blockName !== 'xxx' ? stock.blockName : '');
        setNewStockIsTech(stock.isTech !== false);
        setNewStockWatchMarketCap(stock.watchMarketCap !== false);
        setNewStockWatchPE(stock.watchPE !== false);
        setAddStockModalVisible(true);
    }, []);

    // 新增自选股（closeAfter=false 时保存后保留弹窗并清空输入，便于连续添加多只）
    const handleAddStock = useCallback(async (closeAfter) => {
        if (!newStockCode || !newStockName) {
            return;
        }
        setAddingStock(true);
        try {
            await axios.post(`/add_monitor_stock`, {
                code: newStockCode,
                name: newStockName,
                blockName: newStockBlockName || 'xxx',
                isTech: newStockIsTech,
                watchMarketCap: newStockWatchMarketCap,
                watchPE: newStockWatchPE
            });
            toast.success(`已添加 ${newStockName}${closeAfter ? '' : '，可继续添加下一只'}`);
            setNewStockCode('');
            setNewStockName('');
            setNewStockBlockName('');
            setNewStockIsTech(true);
            setNewStockWatchMarketCap(true);
            setNewStockWatchPE(true);
            if (closeAfter) {
                setAddStockModalVisible(false);
            }
            fetchDataRef.current?.(); // 重新拉取数据
        } catch (error) {
            console.error('Add stock failed:', error);
        } finally {
            setAddingStock(false);
        }
    }, [newStockCode, newStockName, newStockBlockName, newStockIsTech, newStockWatchMarketCap, newStockWatchPE]);

    // 保存编辑自选股：代码/名称/板块/科技股/关注市值/关注 PE 全部可改
    const handleEditStock = useCallback(async () => {
        if (!editingStockCode || !newStockCode || !newStockName) {
            return;
        }
        setAddingStock(true);
        try {
            const res = await axios.post(`/update_monitor_stock`, {
                originalCode: editingStockCode,
                code: newStockCode,
                name: newStockName,
                blockName: newStockBlockName || 'xxx',
                isTech: newStockIsTech,
                watchMarketCap: newStockWatchMarketCap,
                watchPE: newStockWatchPE
            });
            if (!res.data?.success) {
                toast.error(res.data?.message || '保存失败');
                return;
            }
            toast.success(`已更新 ${newStockName}`);
            setAddStockModalVisible(false);
            setEditingStockCode('');
            fetchDataRef.current?.();
        } catch (error) {
            console.error('Edit stock failed:', error);
            toast.error('保存失败');
        } finally {
            setAddingStock(false);
        }
    }, [editingStockCode, newStockCode, newStockName, newStockBlockName, newStockIsTech, newStockWatchMarketCap, newStockWatchPE]);

    // 删除自选股
    const handleDeleteStock = useCallback(async (e, code) => {
        if (e && e.stopPropagation) e.stopPropagation(); // 阻止触发跳转 K 线
        Modal.confirm({
            title: '确认删除',
            content: '确定要将该股票从自选股监控中移除吗？',
            onOk: async () => {
                try {
                    await axios.post(`/delete_monitor_stock`, { code });
                    fetchDataRef.current?.();
                } catch (error) {
                    console.error('Delete stock failed:', error);
                }
            }
        });
    }, []);

    // 切换重点标记
    const handleToggleImportant = useCallback(async (e, code) => {
        e.stopPropagation();
        try {
            await axios.post(`/toggle_stock_important`, { code });
            fetchDataRef.current?.();
        } catch (error) {
            console.error('Toggle important failed:', error);
        }
    }, []);

    // 切换置顶
    const handleToggleStockTop = useCallback(async (stock) => {
        try {
            await axios.post(`/toggle_stock_top`, { code: stock.code });
            fetchDataRef.current?.();
        } catch (error) {
            console.error('Toggle top failed:', error);
        }
    }, []);

    // 打开重命名弹窗
    const handleOpenRenameModal = useCallback((stock) => {
        setRenameStockCode(stock.code);
        setRenameStockName(stock.stockName);
        setRenameModalVisible(true);
    }, []);

    // 确认重命名
    const handleConfirmRename = useCallback(async () => {
        if (!renameStockCode || !renameStockName.trim()) {
            return;
        }
        try {
            await axios.post(`/update_monitor_stock_name`, {
                code: renameStockCode,
                name: renameStockName.trim()
            });
            setRenameModalVisible(false);
            fetchDataRef.current?.();
        } catch (error) {
            console.error('Rename stock failed:', error);
        }
    }, [renameStockCode, renameStockName]);

    // 打开暂时隐藏弹窗
    const handleOpenTempHideModal = useCallback((stock) => {
        setTempHideStock(stock);
        setTempHideOpenTs(Date.now());
        setTempHideModalVisible(true);
    }, []);

    // 确认暂时隐藏：n 个自然日后自动恢复显示
    const handleConfirmTempHide = useCallback((days) => {
        if (!tempHideStock?.code) return;
        const nextMap = hideStock(tempHideStock.code, tempHideStock.stockName, days);
        setHiddenStockMap({ ...nextMap });
        setTempHideModalVisible(false);
        toast.success(`已暂时隐藏 ${tempHideStock.stockName || tempHideStock.code}，到期后自动恢复显示`);
    }, [tempHideStock]);

    // 恢复显示被隐藏的股票
    const handleUnhideStock = useCallback((code) => {
        const nextMap = unhideStock(code);
        setHiddenStockMap({ ...nextMap });
        toast.success('已恢复显示');
    }, []);

    // 判断股票是否有匹配的利好研报
    const hasGoodNews = useCallback((stockName) => {
        if (!stockName || !jigouReports.length) return false;
        return jigouReports.some(report => {
            const titleMatch = report.title && report.title.includes(stockName);
            const textMatch = report.text && report.text.includes(stockName);
            return titleMatch || textMatch;
        });
    }, [jigouReports]);

    // 高亮文本中的股票名称
    const highlightStockName = useCallback((text, stockName) => {
        if (!text || !stockName) return text;
        const cleanedText = text.replace(/<e[^>]*>/g, '');
        const regex = new RegExp(`(${stockName})`, 'g');
        return cleanedText.replace(regex, '<span class="highlight-stock">$1</span>');
    }, []);

    // 点击利好消息打开弹窗
    const handleViewGoodNews = useCallback((stockName) => {
        if (!stockName) return;
        const matched = jigouReports.filter(report => {
            const titleMatch = report.title && report.title.includes(stockName);
            const textMatch = report.text && report.text.includes(stockName);
            return titleMatch || textMatch;
        });
        setCurrentGoodNewsStock(stockName);
        setMatchedReports(matched);
        setShowGoodNewsModal(true);
    }, [jigouReports]);

    // 从市场调研研报树中递归收集所有研报项
    const collectAllResearchReports = (treeItems) => {
        const results = [];
        if (!treeItems || !Array.isArray(treeItems)) return results;

        const traverse = (items, folderPath = []) => {
            for (const item of items) {
                if (item.type === 'folder') {
                    if (item.children && item.children.length > 0) {
                        traverse(item.children, [...folderPath, item.name]);
                    }
                } else if (item.type === 'report') {
                    results.push({
                        ...item,
                        folderPath: folderPath.join(' / ')
                    });
                }
            }
        };

        traverse(treeItems);
        return results;
    };

    // 研报视图：点击图标查看个股相关研报（使用预计算数据，无需重复拉取）
    const handleViewYanbaoDetail = useCallback((stock) => {
        if (!stock || !stock.stockName) return;
        setLogicExploreStock(stock);
        setJigouMatchedReports(stock.jigouReports || []);
        setResearchMatchedReports(stock.researchReports || []);
        setShowLogicExploreModal(true);
    }, []);

    // 打开逻辑探查弹窗
    const handleLogicExplore = useCallback(async (stock) => {
        if (!stock || !stock.stockName) return;

        setLogicExploreStock(stock);
        setShowLogicExploreModal(true);
        setLogicExploreLoading(true);
        setJigouMatchedReports([]);
        setResearchMatchedReports([]);

        try {
            const stockName = stock.stockName;

            // 1. 匹配机构研报（标题和内容都匹配），按发布时间倒序排列
            const jigouMatched = jigouReports.filter(report => {
                const titleMatch = report.title && report.title.includes(stockName);
                const textMatch = report.text && report.text.includes(stockName);
                return titleMatch || textMatch;
            }).sort((a, b) => {
                const timeA = a.createTime ? new Date(a.createTime).getTime() : 0;
                const timeB = b.createTime ? new Date(b.createTime).getTime() : 0;
                return timeB - timeA;
            });
            setJigouMatchedReports(jigouMatched);

            // 2. 获取市场调研所有研报，扫描标题和内容
            const researchResponse = await axios.get(`/get_research_reports`);
            const researchTree = researchResponse.data || [];
            const allReports = collectAllResearchReports(researchTree);

            // 并发获取所有研报的完整内容，分批处理避免过多并发
            const batchSize = 10;
            const fullContentReports = [];

            for (let i = 0; i < allReports.length; i += batchSize) {
                const batch = allReports.slice(i, i + batchSize);
                const batchResults = await Promise.all(
                    batch.map(async (report) => {
                        try {
                            const contentResponse = await axios.get(`/get_research_report`, {
                                params: { id: report.id }
                            });
                            const content = contentResponse.data?.content || '';
                            return {
                                ...report,
                                content
                            };
                        } catch (e) {
                            return { ...report, content: '' };
                        }
                    })
                );

                // 过滤出名称或内容匹配股票名称的研报
                const matchedBatch = batchResults.filter(report => {
                    const nameMatch = report.name && report.name.includes(stockName);
                    const contentMatch = report.content && report.content.includes(stockName);
                    return nameMatch || contentMatch;
                });

                fullContentReports.push(...matchedBatch);
            }

            // 排序：置顶优先 → 按文件夹日期倒序 → 重点标记优先
            fullContentReports.sort((a, b) => {
                // 置顶优先级最高
                if (a.isPinned && !b.isPinned) return -1;
                if (!a.isPinned && b.isPinned) return 1;

                // 从文件夹路径提取日期（格式如 "20260731" 或 "20260731 / xxx"）
                const extractDate = (folderPath) => {
                    if (!folderPath) return '00000000';
                    const match = folderPath.match(/(\d{8})/);
                    return match ? match[1] : '00000000';
                };

                const dateA = extractDate(a.folderPath);
                const dateB = extractDate(b.folderPath);

                if (dateA !== dateB) {
                    return dateB.localeCompare(dateA); // 日期倒序（新的在前）
                }

                // 同一日期下，重点标记的排前面
                if (a.isImportant && !b.isImportant) return -1;
                if (!a.isImportant && b.isImportant) return 1;

                return 0;
            });

            setResearchMatchedReports(fullContentReports);
        } catch (error) {
            console.error('逻辑探查数据获取失败:', error);
            toast.error('获取逻辑探查数据失败');
        } finally {
            setLogicExploreLoading(false);
        }
    }, [jigouReports]);

    // 资金与成交量趋势监控相关
    const [amountHistory, setAmountHistory] = useState([]);
    const [mainMoneyHistory, setMainMoneyHistory] = useState([]); // 记录主力资金历史，用于趋势预警
    const [defensiveBlockHistory, setDefensiveBlockHistory] = useState([]); // 记录防御板块历史，用于趋势预警
    const [alerts, setAlerts] = useState([]); // 存储当前显示的顶部告警信息列表
    const [techIndexData, setTechIndexData] = useState([]); // 科技情绪数据
    const [showJingJiaQiangChou, setShowJingJiaQiangChou] = useState(true); // 控制竞价抢筹模块显示
    const [showKaiPanZhuDong, setShowKaiPanZhuDong] = useState(true); // 控制开盘主动拉升模块显示
    const [showKaiPanXiaCuo, setShowKaiPanXiaCuo] = useState(true); // 控制开盘持续下挫模块显示

    // 主力资金趋势图相关
    const [historyData, setHistoryData] = useState([]);
    const mainMoneyContainerRef = useRef(null);
    const mainMoneyChartRef = useRef(null);
    const [isMainMoneyExpanded, setIsMainMoneyExpanded] = useState(true);
    const [copyContextLoading, setCopyContextLoading] = useState(false);

    // 自选股全量监控折叠状态
    // 始终默认折叠，用户手动点击后展开
    const [isWatchlistCollapsed, setIsWatchlistCollapsed] = useState(true);
    const isWatchlistCollapseInitialized = useRef(false);

    // 指数叠加分时全屏弹窗状态
    const [indexOverlayFullscreenVisible, setIndexOverlayFullscreenVisible] = useState(false);

    // 成交量趋势图相关
    const volumeContainerRef = useRef(null);
    const volumeChartRef = useRef(null);

    // 板块异动监控相关（板块资金/日韩/急速异动排名的轮询已下沉到各自治组件内部）
    const [blockHistoryData, setBlockHistoryData] = useState([]);
    const prevBlockHistoryRef = useRef(null);
    const [blockAlerts, setBlockAlerts] = useState([]);
    const overlayTimelineSectionRef = useRef(null);
    // 叠加分时批量添加侧边栏是否展开：展开时隐藏简版四维立体，让分时图占满整行
    const [overlayBatchPanelOpen, setOverlayBatchPanelOpen] = useState(false);
    // 简版四维立体高度与叠加分时卡片保持一致
    const [overlaySectionHeight, setOverlaySectionHeight] = useState(0);
    const rihanSectionRef = useRef(null); // 日韩涨跌监控区域，用于长按定位
    const hasAutoScrolledToRihanRef = useRef(false); // 进入页面自动滚动到日韩区域只执行一次的标记
    const longPressTimerRef = useRef(null); // 长按定时器
    const longPressStartPosRef = useRef(null); // 长按起始位置，用于拖拽判定

    // 实时测量叠加分时卡片高度，供右侧简版四维立体对齐（宽度变化/批量面板展开都会触发重测）
    useEffect(() => {
        if (loading) return undefined;
        const el = overlayTimelineSectionRef.current;
        if (!el) return undefined;
        const syncHeight = () => setOverlaySectionHeight(el.offsetHeight || 0);
        // eslint-disable-next-line react-hooks/set-state-in-effect
        syncHeight();
        const observer = new ResizeObserver(syncHeight);
        observer.observe(el);
        return () => observer.disconnect();
    }, [loading]);

    // 打开 K 线弹窗（tab 可选：指定打开时展示的 tab，如盘口异动点击股票名传 quantTimeline）
    const showKLine = useCallback((stock, tab) => {
        setSelectedStock(stock);
        setKlineInitialTab(tab || null);
        setKlineModalVisible(true);
    }, []);

    // 把股票加入首页常驻叠加分时模块，并自动滚动到该区域
    const handleOpenOverlayTimeLine = useCallback((stock) => {
        setOverlayInlineAddStock({
            code: stock.code,
            stockName: stock.stockName,
            change: stock.change,
            _ts: Date.now(),
        });
        toast.success(`已将 ${stock.stockName || stock.code} 加入叠加分时`);
        window.setTimeout(() => {
            overlayTimelineSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 80);
    }, []);

    // 鼠标左键长按超过 300ms 时自动滚动到日韩涨跌监控区域
    // 叠加分时观察中的 tag 自带双击移除股票逻辑，长按 tag 时不触发滚动，避免冲突
    const clearLongPressTimer = () => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    };
    const handlePageMouseDown = (e) => {
        if (e.button !== 0) return;
        if (e.target.closest && e.target.closest('.mtlm-tag-item')) return;
        clearLongPressTimer();
        longPressStartPosRef.current = { x: e.clientX, y: e.clientY };
        longPressTimerRef.current = setTimeout(() => {
            rihanSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            longPressTimerRef.current = null;
            longPressStartPosRef.current = null;
        }, 200);
    };
    const handlePageMouseUp = () => {
        clearLongPressTimer();
        longPressStartPosRef.current = null;
    };
    const handlePageMouseLeave = () => {
        clearLongPressTimer();
        longPressStartPosRef.current = null;
    };
    const handlePageMouseMove = (e) => {
        if (!longPressStartPosRef.current) return;
        const dx = e.clientX - longPressStartPosRef.current.x;
        const dy = e.clientY - longPressStartPosRef.current.y;
        if (dx * dx + dy * dy > 25) { // 位移超过 5px 视为拖拽，取消长按
            clearLongPressTimer();
            longPressStartPosRef.current = null;
        }
    };

    // 组件卸载时清理长按定时器
    useEffect(() => () => clearLongPressTimer(), []);

    // 连续两次按空格键滚动到日韩涨跌监控区域（与左键长按功能一致）
    useEffect(() => {
        let lastSpaceTime = 0;
        const handleKeyDown = (e) => {
            // 输入框/文本域/可编辑元素中不触发，避免影响输入
            const target = e.target;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
            if (e.code !== 'Space') return;
            const now = Date.now();
            if (now - lastSpaceTime <= 500) {
                e.preventDefault();
                rihanSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                lastSpaceTime = 0;
            } else {
                lastSpaceTime = now;
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, []);

    // 瞬时定位到外盘涨跌监控区域：直接用 scrollTo，不走 smooth 动画，避免“慢慢滚过去”
    const scrollToRihanInstant = useCallback(() => {
        const el = rihanSectionRef.current;
        if (!el) return;
        window.scrollTo(0, Math.max(el.getBoundingClientRect().top + window.scrollY, 0));
    }, []);

    // 打开页面时立即定位到外盘涨跌监控：右列（含外盘监控）首帧即渲染，不等任何接口返回，
    // 且在浏览器绘制前完成定位，所以页面一出现就已经在目标位置
    useLayoutEffect(() => {
        if (hasAutoScrolledToRihanRef.current || !rihanSectionRef.current) return;
        hasAutoScrolledToRihanRef.current = true;
        scrollToRihanInstant();
    }, [scrollToRihanInstant, unlocked]);

    // 上方卡片（板块资金 / 顶部告警）数据到达会让外盘监控位置下移，
    // 打开后短时间内逐帧瞬时校正，把它“钉”在视口顶部；用户一旦自己滚动或点击就停止
    useEffect(() => {
        if (!hasAutoScrolledToRihanRef.current) return undefined;
        const startedAt = performance.now();
        let rafId = 0;
        let stopped = false;
        const stop = () => {
            stopped = true;
            cancelAnimationFrame(rafId);
        };
        const tick = () => {
            if (stopped) return;
            scrollToRihanInstant();
            if (performance.now() - startedAt < 1200) rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
        window.addEventListener('wheel', stop, { passive: true });
        window.addEventListener('touchstart', stop, { passive: true });
        window.addEventListener('pointerdown', stop, { passive: true });
        window.addEventListener('keydown', stop);
        return () => {
            stop();
            window.removeEventListener('wheel', stop);
            window.removeEventListener('touchstart', stop);
            window.removeEventListener('pointerdown', stop);
            window.removeEventListener('keydown', stop);
        };
    }, [scrollToRihanInstant, unlocked]);

    // 跳转到重点板块并定位
    const jumpToBlock = useCallback((blockName) => {
        navigate(`/block?blockName=${encodeURIComponent(blockName)}`);
    }, [navigate]);

    // 打开个股买点诊断弹窗
    const handleBuyPointDiagnosis = useCallback(async (stock) => {
        if (!stock || !stock.code) return;
        setBuyPointDiagnosisStock(stock);
        setShowBuyPointDiagnosisModal(true);
        setBuyPointDiagnosisData(null);
        setBuyPointDiagnosisLoading(true);
        try {
            const response = await axios.post(`/buy_point_single_stock_diagnosis`, {
                code: stock.code,
                refresh: 1,
            });
            setBuyPointDiagnosisData(response.data);
        } catch (error) {
            console.error('个股买点诊断失败:', error);
            toast.error('买点诊断失败，请稍后重试');
        } finally {
            setBuyPointDiagnosisLoading(false);
        }
    }, []);

    // 刷新个股买点诊断
    const handleRefreshBuyPointDiagnosis = useCallback(async () => {
        if (!buyPointDiagnosisStock?.code) return;
        setBuyPointDiagnosisLoading(true);
        try {
            const response = await axios.post(`/buy_point_single_stock_diagnosis`, {
                code: buyPointDiagnosisStock.code,
                refresh: 1,
            });
            setBuyPointDiagnosisData(response.data);
        } catch (error) {
            console.error('刷新买点诊断失败:', error);
            toast.error('刷新失败，请稍后重试');
        } finally {
            setBuyPointDiagnosisLoading(false);
        }
    }, [buyPointDiagnosisStock]);

    // 渲染板块内部股票涨跌幅列表（悬浮窗内容）
    const renderBlockStockList = useCallback((blockData) => {
        if (!blockData || !blockData.data || blockData.data.length === 0) {
            return <div style={{ padding: '8px', color: '#999' }}>暂无数据</div>;
        }
        return (
            <div className="block-stock-list">
                {blockData.data.map((stock, idx) => (
                    <div
                        key={idx}
                        className="block-stock-item"
                        style={{ cursor: 'pointer' }}
                        onClick={() => showKLine({ name: stock.name, code: stock.code, change: stock.change })}
                    >
                        <span className="block-stock-name">{stock.name}</span>
                        <span className={`block-stock-change ${stock.change >= 0 ? 'up' : 'down'}`}>
                            {stock.change > 0 ? '+' : ''}{stock.change}%
                        </span>
                    </div>
                ))}
            </div>
        );
    }, [showKLine]);

    // 请求通知权限
    useEffect(() => {
        if ("Notification" in window) {
            if (Notification.permission !== "granted" && Notification.permission !== "denied") {
                Notification.requestPermission();
            }
        }
    }, []);

    // 监听来自技术诊断页面的叠加分时添加请求
    useEffect(() => {
        const handleStorageChange = (e) => {
            if (e.key === 'dingpan_overlay_add_stock_ts') {
                try {
                    const stockStr = localStorage.getItem('dingpan_overlay_add_stock');
                    if (stockStr) {
                        const stock = JSON.parse(stockStr);
                        if (stock.code) {
                            setOverlayInlineAddStock({
                                code: stock.code,
                                stockName: stock.stockName,
                                change: stock.change,
                                _ts: Date.now(),
                            });
                            toast.success(`已将 ${stock.stockName || stock.code} 加入叠加分时`);
                            window.setTimeout(() => {
                                overlayTimelineSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }, 80);
                            localStorage.removeItem('dingpan_overlay_add_stock');
                            localStorage.removeItem('dingpan_overlay_add_stock_ts');
                        }
                    }
                } catch (error) {
                    console.error('读取叠加分时数据失败:', error);
                }
            }
        };

        window.addEventListener('storage', handleStorageChange);

        // 检查是否有未处理的叠加请求（页面刚打开时）
        try {
            const stockStr = localStorage.getItem('dingpan_overlay_add_stock');
            if (stockStr) {
                const stock = JSON.parse(stockStr);
                if (stock.code) {
                    setOverlayInlineAddStock({
                        code: stock.code,
                        stockName: stock.stockName,
                        change: stock.change,
                        _ts: Date.now(),
                    });
                    toast.success(`已将 ${stock.stockName || stock.code} 加入叠加分时`);
                    localStorage.removeItem('dingpan_overlay_add_stock');
                    localStorage.removeItem('dingpan_overlay_add_stock_ts');
                }
            }
        } catch (error) {
            console.error('读取叠加分时数据失败:', error);
        }

        return () => {
            window.removeEventListener('storage', handleStorageChange);
        };
    }, []);

    const sendDesktopNotification = (stockName, label, changeDiff, stockCode) => {
        if (!("Notification" in window) || Notification.permission !== "granted") return;

        const time = dayjs().format('HH:mm');
        const notifyKey = `${stockName}-${label}-${time}`;
        if (notifiedStocks.current.has(notifyKey)) return;

        // TODO: 先注销通知，不然太频繁了，影响注意力
        // new Notification("📈 盯盘异动提醒", {
        //     body: `【${stockName}】发生急速波动！\n类型：${label}\n幅度：${changeDiff}\n时间：${dayjs().format('HH:mm:ss')}`,
        //     icon: '/favicon.svg'
        // });

        notifiedStocks.current.add(notifyKey);


        // 10分钟后清除记录，允许再次提醒
        setTimeout(() => {
            notifiedStocks.current.delete(notifyKey);
        }, 10 * 60 * 1000);
    };

    // 量价背离浏览器通知（诱多/诱空），使用 localStorage 进行 10 分钟频控
    const checkAndSendDivergenceNotification = (divergenceType, boards) => {
        if (!isWithinTradingHours()) return; // 周末和非交易时段不提醒

        const localStorageKey = 'dingpan_divergence_last_notify_time';
        const lastNotifyTime = parseInt(localStorage.getItem(localStorageKey) || '0', 10);
        const now = Date.now();

        // 至少相隔 10 分钟才能进行下一次提示
        if (now - lastNotifyTime < 10 * 60 * 1000) return;

        if (!("Notification" in window) || Notification.permission !== "granted") return;

        const boardText = boards.length === 2 ? '科创板和创业板' : boards[0];
        const timeStr = dayjs().format('HH:mm:ss');

        let title, body;
        if (divergenceType === 'bullTrap') {
            title = '⚠️ 量价背离提醒（诱多）';
            body = `主力资金持续净流出，但${boardText}分时上涨，疑似诱多，请谨慎追高！\n时间：${timeStr}`;
        } else {
            title = '⚠️ 量价背离提醒（诱空）';
            body = `主力资金持续净流入，但${boardText}分时下跌，疑似诱空，请勿盲目杀跌！\n时间：${timeStr}`;
        }

        new Notification(title, {
            body,
            icon: '/favicon.svg'
        });

        localStorage.setItem(localStorageKey, String(now));
    };

    // 暂时隐藏过滤：仅作用于自选股全量监控/个股幅度异动/自选股涨跌幅前十三个模块，其他模块与科技情绪指数计算不受影响
    const visibleAllStockData = useMemo(() => (
        filterHiddenStocks(data.allStockData, hiddenStockMap)
    ), [data.allStockData, hiddenStockMap]);

    // 自选股搜索关键词纠错兜底：同花顺的 /search_stock 接口能纠正错字/形近字（如「峰绍科技」→「峰岹科技」）。
    // 当本地子串匹配命中 0 条时（用户可能打错字），后台再做一次远程搜索，并把命中的自选股代码并入本地匹配结果。
    useEffect(() => {
        const rawQuery = (searchQuery || '').trim();
        if (!rawQuery) {
            setWatchlistRemoteCodeSet(prev => (prev.size === 0 ? prev : new Set()));
            return undefined;
        }
        const localHit = (Array.isArray(visibleAllStockData) ? visibleAllStockData : []).some(s =>
            (s.stockName || '').toLowerCase().includes(rawQuery.toLowerCase()) ||
            (s.code || '').toLowerCase().includes(rawQuery.toLowerCase())
        );
        // 本地能命中时不需要远程兜底，避免每次搜索都多发请求
        if (localHit) {
            setWatchlistRemoteCodeSet(prev => (prev.size === 0 ? prev : new Set()));
            return undefined;
        }
        const seq = ++watchlistRemoteSeqRef.current;
        const timer = window.setTimeout(async () => {
            try {
                const res = await axios.get(`/search_stock`, { params: { query: rawQuery } });
                if (seq !== watchlistRemoteSeqRef.current) return;
                const remoteList = (res.data && res.data.data) || [];
                const watchlistCodeSet = new Set((Array.isArray(visibleAllStockData) ? visibleAllStockData : []).map(s => s.code));
                const codes = new Set(
                    remoteList
                        .filter(r => watchlistCodeSet.has(r.code))
                        .map(r => r.code)
                );
                setWatchlistRemoteCodeSet(codes);
            } catch (e) {
                if (seq === watchlistRemoteSeqRef.current) {
                    setWatchlistRemoteCodeSet(new Set());
                }
            }
        }, 250);
        return () => {
            window.clearTimeout(timer);
            watchlistRemoteSeqRef.current += 1;
        };
    }, [searchQuery, visibleAllStockData]);

    const filteredAllStockData = useMemo(() => {
        let stocks = Array.isArray(visibleAllStockData) ? visibleAllStockData : [];

        // 1. 重点筛选
        if (showOnlyImportant) {
            stocks = stocks.filter(stock => stock.isImportant);
        }

        // 2. 科技股筛选
        if (techFilter === 'tech') {
            stocks = stocks.filter(stock => stock.isTech !== false);
        } else if (techFilter === 'nonTech') {
            stocks = stocks.filter(stock => stock.isTech === false);
        }

        // 3. 搜索关键词筛选
        if (searchQuery) {
            const query = searchQuery.toLowerCase();
            stocks = stocks.filter(stock =>
                (stock.stockName && stock.stockName.toLowerCase().includes(query)) ||
                (stock.code && stock.code.toLowerCase().includes(query)) ||
                // 远程纠错命中的自选股代码（比如用户把「峰岹科技」误写为「峰绍科技」时由同花顺纠正）
                watchlistRemoteCodeSet.has(stock.code)
            );
        }

        // 4. 排序逻辑：置顶股票始终排在最前面，然后按当前排序字段(涨幅/主力资金)排序
        if (sortOrder !== 'none') {
            stocks = [...stocks].sort((a, b) => {
                if (a.isTop && !b.isTop) return -1;
                if (!a.isTop && b.isTop) return 1;
                let valA, valB;
                if (sortField === 'mainFund') {
                    const fa = watchlistMainFund?.[a.code];
                    const fb = watchlistMainFund?.[b.code];
                    valA = (fa !== undefined && fa !== null) ? Number(fa) : null;
                    valB = (fb !== undefined && fb !== null) ? Number(fb) : null;
                } else {
                    valA = a.change || 0;
                    valB = b.change || 0;
                }
                // 无主力资金数据的股票始终排在最后
                if (valA === null && valB === null) return 0;
                if (valA === null) return 1;
                if (valB === null) return -1;
                return sortOrder === 'asc' ? valA - valB : valB - valA;
            });
        } else {
            stocks = [...stocks].sort((a, b) => {
                if (a.isTop && !b.isTop) return -1;
                if (!a.isTop && b.isTop) return 1;
                return 0;
            });
        }

        return stocks;
    }, [visibleAllStockData, searchQuery, watchlistRemoteCodeSet, showOnlyImportant, techFilter, sortOrder, sortField, watchlistMainFund, jigouReports]);

    const allStockOverview = useMemo(() => {
        const allStocks = Array.isArray(data.allStockData) ? data.allStockData : [];
        const risingCount = filteredAllStockData.filter(stock => (stock.change || 0) >= 0).length;
        const fallingCount = filteredAllStockData.length - risingCount;

        return {
            totalCount: allStocks.length,
            filteredCount: filteredAllStockData.length,
            importantCount: allStocks.filter(stock => stock.isImportant).length,
            risingCount,
            fallingCount
        };
    }, [data.allStockData, filteredAllStockData]);

    // 研报视图：基于自选股 + 机构研报 + 近期研报，计算涨幅Top10、覆盖Top10及交集
    // 仅在研报视图（stockViewMode === 'research'）下计算：对全量自选股 × 全量研报
    // （含正文长文本）做嵌套扫描，10s 数据轮询每次重算代价高，非研报视图无需计算
    const reportStockData = useMemo(() => {
        if (!researchReportsLoaded || stockViewMode !== 'research') return { topGain: [], topCoverage: [], intersection: [] };

        const allStocks = Array.isArray(visibleAllStockData) ? visibleAllStockData : [];

        const fiveDaysAgo = dayjs().subtract(5, 'day');
        const recentJigouReports = jigouReports.filter(report => {
            if (!report.createTime) return false;
            return dayjs(report.createTime).isAfter(fiveDaysAgo);
        });

        const stockReports = allStocks.map(stock => {
            const stockName = stock.stockName;
            if (!stockName) return null;

            const jigouMatched = recentJigouReports.filter(report => {
                return (report.title && report.title.includes(stockName)) ||
                       (report.text && report.text.includes(stockName));
            }).sort((a, b) => {
                const timeA = a.createTime ? new Date(a.createTime).getTime() : 0;
                const timeB = b.createTime ? new Date(b.createTime).getTime() : 0;
                return timeB - timeA;
            });

            const researchMatched = recentResearchReports.filter(report => {
                return (report.name && report.name.includes(stockName)) ||
                       (report.content && report.content.includes(stockName));
            }).sort((a, b) => {
                if (a.isPinned && !b.isPinned) return -1;
                if (!a.isPinned && b.isPinned) return 1;
                const extractDate = (folderPath) => {
                    if (!folderPath) return '00000000';
                    const match = folderPath.match(/(\d{8})/);
                    return match ? match[1] : '00000000';
                };
                const dateA = extractDate(a.folderPath);
                const dateB = extractDate(b.folderPath);
                if (dateA !== dateB) return dateB.localeCompare(dateA);
                if (a.isImportant && !b.isImportant) return -1;
                if (!a.isImportant && b.isImportant) return 1;
                return 0;
            });

            return {
                ...stock,
                jigouCount: jigouMatched.length,
                researchCount: researchMatched.length,
                totalCount: jigouMatched.length + researchMatched.length,
                change: stock.change || 0,
                jigouReports: jigouMatched,
                researchReports: researchMatched
            };
        }).filter(item => item !== null && item.totalCount > 0);

        const topGain = [...stockReports].sort((a, b) => b.change - a.change).slice(0, 10);
        const topCoverage = [...stockReports].sort((a, b) => {
            if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
            return b.change - a.change;
        }).slice(0, 10);
        const topGainCodes = new Set(topGain.map(s => s.code));
        const intersection = topCoverage.filter(s => topGainCodes.has(s.code));

        return { topGain, topCoverage, intersection };
    }, [visibleAllStockData, jigouReports, recentResearchReports, researchReportsLoaded, stockViewMode]);

    const moneyStatus = useMemo(() => {
        if (historyData.length < 2) return null;

        const latest = historyData[historyData.length - 1][1];
        const prev = historyData[historyData.length - 2][1];

        const curMoney = parseFloat(latest.mainMoney) || 0;
        const preMoney = parseFloat(prev.mainMoney) || 0;

        if (curMoney > preMoney) {
            return { label: '加速流入', color: '#f5222d', icon: <ArrowUpOutlined /> };
        } else if (curMoney < preMoney) {
            return { label: '加速流出', color: '#52c41a', icon: <ArrowDownOutlined /> };
        }
        // 等于的时候返回 null，什么都不展示
        return null;
    }, [historyData]);

    const volumeStatus = useMemo(() => {
        if (historyData.length < 2) return null;

        const latest = historyData[historyData.length - 1][1];
        const prev = historyData[historyData.length - 2][1];

        const curVolume = parseFloat(latest.amountChangeDiff) || 0;
        const preVolume = parseFloat(prev.amountChangeDiff) || 0;

        if (curVolume > preVolume) {
            return { label: '持续放量', color: getThemeColor(), icon: <ArrowUpOutlined /> };
        } else if (curVolume < preVolume) {
            return { label: '持续缩量', color: '#52c41a', icon: <ArrowDownOutlined /> };
        }
        return null;
    }, [historyData]);

    // 表头展示主力资金相邻时间桶的 diff 变化值（如 +2.3亿 / -1.8亿），而非净流入绝对值
    const latestMoneyValue = useMemo(() => {
        if (historyData.length < 2) return null;
        const latest = historyData[historyData.length - 1][1];
        const prev = historyData[historyData.length - 2][1];
        return (parseFloat(latest.mainMoney) || 0) - (parseFloat(prev.mainMoney) || 0);
    }, [historyData]);

    // 成交量（展开主力资金时成交量图被隐藏，需在表头补充显示）真实数值与 diff 值，单位亿
    const latestVolumeValue = useMemo(() => {
        if (historyData.length === 0) return null;
        const last = historyData[historyData.length - 1][1];
        const v = last.amountChangeDiff;
        return v != null && v !== '' ? parseFloat(v) : null;
    }, [historyData]);

    const volumeDiffValue = useMemo(() => {
        if (historyData.length < 2) return null;
        const latest = historyData[historyData.length - 1][1];
        const prev = historyData[historyData.length - 2][1];
        return (parseFloat(latest.amountChangeDiff) || 0) - (parseFloat(prev.amountChangeDiff) || 0);
    }, [historyData]);

    const stockData = useMemo(() => {
        const value = data.unNormalStockList || [];
        let waveList = [];
        const changeList = [];
        let upCount = 0;
        let downCount = 0;

        value.forEach(item => {
            const change = item.change;

            // 1. 处理普通涨跌 (按 change 排序)
            let statusKey = '';
            if (change < 0) {
                if (change > -2) statusKey = 'lowGreen';
                else if (change > -5) statusKey = 'mediumGreen';
                else statusKey = 'highGreen';
                downCount++;
            } else if (change > 0) {
                if (change < 2) statusKey = 'lowRed';
                else if (change < 5) statusKey = 'mediumRed';
                else statusKey = 'highRed';
                upCount++;
            }

            // item.type = 1 代表急速异动，item.type = 2 代码涨幅异动，在个股涨幅异动那里只显示涨幅异动的
            if (statusKey && item.type === 2) {
                changeList.push({
                    name: item.name,
                    code: item.code,
                    isImportant: item.isImportant,
                    color: colorMap[statusKey],
                    bgColor: bgMap[statusKey],
                    statusKey,
                    changeValue: change,
                    change: `${change > 0 ? '+' : ''}${change}%`,
                    label: change > 0 ? '幅度大涨' : '幅度大跌',
                    desc: item.desc,
                    type: 'change',
                    aboveOpening: item.above_opening,
                    openPx: item.open_px,
                    closePx: item.close_px
                });
            }

            // 2. 处理急速波动 (放在最前面)，急速波动的不用判断 item.type，全量判断所有的 unNormalStockList
            if (Math.abs(item.change_diff) > 0.3) {
                const waveStatusKey = item.change_diff > 0 ? 'highRed' : 'highGreen';
                const label = item.change_diff > 0 ? '急速拉升 ⚡' : '急速下跌 📉';
                const changeDiffStr = `${item.change_diff > 0 ? '+' : ''}${item.change_diff.toFixed(2)}%`;

                waveList.push({
                    name: item.name,
                    code: item.code,
                    color: colorMap[waveStatusKey],
                    bgColor: bgMap[waveStatusKey],
                    statusKey: waveStatusKey,
                    change: `${item.change}%`,
                    change_diff: changeDiffStr,
                    label,
                    desc: item.desc,
                    time: dayjs().format('HH:mm:ss'),
                    type: 'wave'
                });

                // waveList 要去重，把重复的 code 给删除掉
                waveList = waveList.filter((item, index, arr) =>
                    index === arr.findIndex(t => t.code === item.code)
                );

                // 触发桌面通知
                sendDesktopNotification(item.name, label, changeDiffStr, item.code);
            }
        });

        // 按 change 从大到小排序
        changeList.sort((a, b) => b.changeValue - a.changeValue);

        // 按开盘价分组
        const aboveOpeningList = changeList.filter(item => item.aboveOpening === true);
        const belowOpeningList = changeList.filter(item => item.aboveOpening !== true);

        // Calculate total change value
        const totalChangeValue = changeList.reduce((sum, item) => sum + item.changeValue, 0);

        // 按急速异动的幅度降序排序，幅度越大的在越前面
        waveList.sort((a, b) => {
            const aVal = parseFloat(a.change_diff);
            const bVal = parseFloat(b.change_diff);
            return Math.abs(bVal) - Math.abs(aVal);
        });

        return { waveList, changeList, aboveOpeningList, belowOpeningList, upCount, downCount, totalChangeValue };
    }, [data.unNormalStockList]);

    // 全量自选股数据（用于分区/合并/统计视图）
    const fullStockData = useMemo(() => {
        const allStocks = Array.isArray(visibleAllStockData) ? visibleAllStockData : [];
        const changeList = [];
        let upCount = 0;
        let downCount = 0;

        allStocks.forEach(item => {
            const change = item.change;
            const name = item.stockName || item.name;

            let statusKey = '';
            if (change < 0) {
                if (change > -2) statusKey = 'lowGreen';
                else if (change > -5) statusKey = 'mediumGreen';
                else statusKey = 'highGreen';
                downCount++;
            } else if (change > 0) {
                if (change < 2) statusKey = 'lowRed';
                else if (change < 5) statusKey = 'mediumRed';
                else statusKey = 'highRed';
                upCount++;
            }

            if (statusKey) {
                const aboveOpening = parseFloat(item.open_px) > 0 && parseFloat(item.close_px) >= parseFloat(item.open_px);
                changeList.push({
                    name,
                    code: item.code,
                    isImportant: item.isImportant,
                    color: colorMap[statusKey],
                    bgColor: bgMap[statusKey],
                    statusKey,
                    changeValue: change,
                    change: `${change > 0 ? '+' : ''}${change}%`,
                    label: change > 0 ? '幅度大涨' : '幅度大跌',
                    desc: item.desc,
                    type: 'change',
                    aboveOpening,
                    openPx: item.open_px,
                    closePx: item.close_px,
                });
            }
        });

        changeList.sort((a, b) => b.changeValue - a.changeValue);

        const aboveOpeningList = changeList.filter(item => item.aboveOpening === true);
        const belowOpeningList = changeList.filter(item => item.aboveOpening !== true);
        // 小于开盘价分组按跌幅从高到低排序
        belowOpeningList.sort((a, b) => a.changeValue - b.changeValue);

        const totalChangeValue = changeList.reduce((sum, item) => sum + item.changeValue, 0);

        return { changeList, aboveOpeningList, belowOpeningList, upCount, downCount, totalChangeValue };
    }, [visibleAllStockData]);

    const fetchData = async () => {
        try {
            const response = await axios.get(`/notice_data`);
            const newData = response.data;

            // 为自选股数据注入上一次的涨幅信息
            if (newData.allStockData && Array.isArray(newData.allStockData)) {
                newData.allStockData = newData.allStockData.map(stock => {
                    const prevData = prevAllStockDataRef.current[stock.code];
                    return {
                        ...stock,
                        prevChange: prevData !== undefined ? prevData : stock.change
                    };
                });

                // 更新 ref 以供下次对比
                const nextPrevData = {};
                newData.allStockData.forEach(stock => {
                    nextPrevData[stock.code] = stock.change;
                });
                prevAllStockDataRef.current = nextPrevData;
            }

            setData(newData);
            setLastUpdated(dayjs().format('HH:mm:ss'));

            // 处理防御板块趋势逻辑
            if (newData.topAndBottomBlockData && Array.isArray(newData.topAndBottomBlockData.defensiveBlock)) {
                const currentDefensiveBlocks = newData.topAndBottomBlockData.defensiveBlock;

                setDefensiveBlockHistory(prev => {
                    const newHistory = [...prev, currentDefensiveBlocks].slice(-3);

                    // 当达到 3 次记录时进行趋势判断
                    if (newHistory.length === 3) {
                        // 筛选出涨幅持续增加的防御板块
                        const strengtheningBlocks = currentDefensiveBlocks.filter(block => {
                            const b0 = newHistory[0].find(b => b.blockName === block.blockName);
                            const b1 = newHistory[1].find(b => b.blockName === block.blockName);
                            const b2 = newHistory[2].find(b => b.blockName === block.blockName);
                            if (!b0 || !b1 || !b2) return false;
                            return parseFloat(b2.avgChange) > parseFloat(b1.avgChange) && parseFloat(b1.avgChange) > parseFloat(b0.avgChange);
                        });

                        if (strengtheningBlocks.length > 0) {
                            const newDefensiveAlert = {
                                id: 'defensive-' + Date.now(),
                                title: '🛡️ 防御板块走强预警',
                                time: dayjs().format('HH:mm:ss'),
                                type: 'success',
                                description: `防御板块（${strengtheningBlocks.map(b => b.blockName).join('、')}）涨幅已连续三次增加，市场防御情绪升温，请注意风险！`,
                                isDefensive: true
                            };
                            setAlerts(prev => {
                                // 移除旧的防御预警，加入新的
                                const filtered = prev.filter(a => !a.isDefensive);
                                return [newDefensiveAlert, ...filtered];
                            });
                        } else {
                            // 如果没有走强的板块了，移除旧的防御预警
                            setAlerts(prev => prev.filter(a => !a.isDefensive));
                        }
                    }
                    return newHistory;
                });
            }
        } catch (error) {
            console.error('Fetch data failed:', error);
        } finally {
            setLoading(false);
        }
    };
    // 供前部 useCallback([]) 稳定化的 handler 复用（刷新/增删改股票后重新拉取）
    fetchDataRef.current = fetchData;

    const handleRefreshStockData = useCallback(async () => {
        setRefreshingStockData(true);
        try {
            await axios.post(`/refresh_monitor_stock_data`);
            await fetchDataRef.current?.();
            toast.success('自选股数据已刷新');
        } catch (error) {
            console.error('Refresh stock data failed:', error);
            toast.error('刷新失败，请稍后重试');
        } finally {
            setRefreshingStockData(false);
        }
    }, []);

    // 强制刷新板块数据：请求后端所有板块成分股最新行情（非缓存），再重新拉取看板数据
    const handleRefreshBlockData = useCallback(async () => {
        setRefreshingBlockData(true);
        try {
            await axios.post(`/api/block/refresh`);
            await fetchDataRef.current?.();
            toast.success('板块数据已强制刷新');
        } catch (error) {
            console.error('Refresh block data failed:', error);
            toast.error('板块数据刷新失败，请稍后重试');
        } finally {
            setRefreshingBlockData(false);
        }
    }, []);

    // 情绪周期：点击后同花顺 + 财联社并行取数（请求分工 7:3，目标 10s），按钮实时显示耗时，
    // 全部请求返回后再打开弹窗；弹窗直接复用预取结果，避免打开后长时间 loading
    const handleOpenEmotionCycle = useCallback(async () => {
        if (emotionCycleLoadingRef.current) return;
        emotionCycleLoadingRef.current = true;
        setEmotionCycleLoading(true);
        setEmotionCycleLoadingSeconds(0);
        const startedAt = Date.now();
        clearInterval(emotionCycleTimerRef.current);
        emotionCycleTimerRef.current = setInterval(() => {
            setEmotionCycleLoadingSeconds(Math.floor((Date.now() - startedAt) / 100) / 10);
        }, 100);
        const base = ``;
        try {
            const [analysisRes, selectionRes, namesRes] = await Promise.all([
                axios.get(`${base}/siwei_liti_analysis`, { params: { realtime: 1 }, timeout: 0 }),
                axios.get(`${base}/siwei_liti_selection`, { timeout: 0 }).catch(() => ({ data: {} })),
                axios.get(`${base}/block_category_names`, { timeout: 0 }).catch(() => ({ data: [] })),
            ]);
            const selection = selectionRes?.data || {};
            const sectorCats = Array.isArray(selection.sectorCats) ? selection.sectorCats : [];
            let sectorData = null;
            if (sectorCats.length) {
                const startDate = dayjs().subtract(60, 'day').format('YYYY-MM-DD');
                const endDate = dayjs().format('YYYY-MM-DD');
                const [ratioRes, fundRes] = await Promise.all([
                    axios.get(`${base}/block_category_ratio`, {
                        params: { startDate, endDate, realtime: 1 },
                        timeout: 0,
                    }).catch(() => ({ data: {} })),
                    axios.get(`${base}/get_block_money_day_by_category`, {
                        params: { cats: sectorCats.join(','), realtime: 1 },
                        timeout: 0,
                    }).catch(() => ({ data: {} })),
                ]);
                const ratioAll = ratioRes?.data || {};
                const byCat = {};
                sectorCats.forEach((name) => {
                    if (ratioAll[name]) byCat[name] = ratioAll[name];
                });
                sectorData = { ratio: byCat, fund: fundRes?.data || {} };
            }
            setEmotionCycleData(analysisRes.data || null);
            setEmotionCyclePrefetch({
                selection: {
                    themeKeys: Array.isArray(selection.themeKeys) ? selection.themeKeys : [],
                    sectorCats,
                    stockThemeKeys: Array.isArray(selection.stockThemeKeys) ? selection.stockThemeKeys : null,
                },
                sectorPool: Array.isArray(namesRes?.data) ? namesRes.data : [],
                sectorData,
            });
            setEmotionCycleVisible(true);
        } catch (e) {
            console.error('情绪周期实时数据获取失败:', e);
            toast.error('情绪周期数据获取失败，请稍后重试');
        } finally {
            clearInterval(emotionCycleTimerRef.current);
            emotionCycleTimerRef.current = null;
            emotionCycleLoadingRef.current = false;
            setEmotionCycleLoading(false);
        }
    }, []);

    useEffect(() => () => clearInterval(emotionCycleTimerRef.current), []);

    const fetchEmotionData = async () => {
        try {
            const response = await axios.get(`/emotion_data`);
            if (response.data && response.data.techIndexData) {
                setTechIndexData(response.data.techIndexData);
            }
        } catch (error) {
            console.error('Fetch emotion data failed:', error);
        }
    };

    // 获取自选股主力资金净流入：10:00 前每 10s 轮询，10:00 后每 1min 轮询，收盘/周末停止
    const fetchWatchlistMainFund = async () => {
        try {
            const response = await axios.get(`/get_watchlist_main_fund`);
            const list = response.data || [];
            const map = {};
            list.forEach(item => {
                if (item && item.code) map[item.code] = item.mainFund;
            });
            setWatchlistMainFund(map);
        } catch (error) {
            console.error('Fetch watchlist main fund failed:', error);
        }
    };

    // 日韩/外盘指数的轮询已下沉到 RihanMonitor 组件内部，
    // 数据更新不再触发整页 setState 重渲染

    const fetchJigouReports = async () => {
        try {
            const response = await axios.get(`/get_jigou_reports`);
            if (response.data && response.data.reports) {
                setJigouReports(response.data.reports);
            }
        } catch (error) {
            console.error('Fetch jigou reports failed:', error);
        }
    };

    // 拉取近期研报（近5天），用于研报视图展示
    const fetchRecentResearchReports = async () => {
        if (researchReportsLoading || researchReportsLoaded) return;
        setResearchReportsLoading(true);
        try {
            const researchResponse = await axios.get(`/get_research_reports`);
            const researchTree = researchResponse.data || [];
            const allReports = collectAllResearchReports(researchTree);

            const fiveDaysAgo = dayjs().subtract(5, 'day');
            const recentReports = allReports.filter(report => {
                const match = report.folderPath?.match(/(\d{8})/);
                if (!match) return false;
                const reportDate = dayjs(match[1], 'YYYYMMDD');
                return reportDate.isAfter(fiveDaysAgo);
            });

            const batchSize = 10;
            const fullContentReports = [];
            for (let i = 0; i < recentReports.length; i += batchSize) {
                const batch = recentReports.slice(i, i + batchSize);
                const batchResults = await Promise.all(
                    batch.map(async (report) => {
                        try {
                            const contentResponse = await axios.get(`/get_research_report`, {
                                params: { id: report.id }
                            });
                            return { ...report, content: contentResponse.data?.content || '' };
                        } catch (e) {
                            return { ...report, content: '' };
                        }
                    })
                );
                fullContentReports.push(...batchResults);
            }
            setRecentResearchReports(fullContentReports);
            setResearchReportsLoaded(true);
        } catch (error) {
            console.error('拉取近期研报失败:', error);
            toast.error('拉取近期研报失败');
        } finally {
            setResearchReportsLoading(false);
        }
    };

    const getLastNDistinct = (history, field, n = 3) => {
        const distinct = [];
        let lastValue = null;
        let hasFirstValue = false;

        for (let i = history.length - 1; i >= 0 && distinct.length < n; i--) {
            const currentValue = history[i][field];
            if (!hasFirstValue) {
                distinct.unshift(history[i]);
                lastValue = currentValue;
                hasFirstValue = true;
            } else if (currentValue !== lastValue) {
                distinct.unshift(history[i]);
                lastValue = currentValue;
            }
        }

        return distinct;
    };

    const fetchAmountData = async () => {
        try {
            const response = await axios.get(`/dapan_data`);
            const dapanData = response.data;
            const amountInfo = { mainMoney: dapanData.mainMoney, amountChangeDiff: dapanData.amountChangeDiff };
            const indexQuote = dapanData.index_quote || [];
            const shangzheng = indexQuote.find(item => item.secu_code === 'sh000001');
            const shenzheng = indexQuote.find(item => item.secu_code === 'sz399001');
            const chuangyeban = indexQuote.find(item => item.secu_code === 'sz399006');
            const kechuangban = indexQuote.find(item => item.secu_code === 'sh000688');

            if (amountInfo) {
                const mainMoney = parseFloat(amountInfo.mainMoney) || 0;
                const amountChangeDiff = parseFloat(amountInfo.amountChangeDiff) || 0;

                // 提取四大指数的价格
                const szPrice = parseFloat(shangzheng?.last_px || 0);
                const shPrice = parseFloat(shenzheng?.last_px || 0);
                const cyPrice = parseFloat(chuangyeban?.last_px || 0);
                const kcPrice = parseFloat(kechuangban?.last_px || 0);

                const normalizedInfo = {
                    ...amountInfo,
                    mainMoney,
                    amountChangeDiff,
                    szPrice,
                    shPrice,
                    cyPrice,
                    kcPrice
                };
                // 更新主力资金 10 次历史记录并检测趋势
                setMainMoneyHistory(prev => {
                    const newHistory = [...prev, mainMoney].slice(-10);

                    // 当达到 10 次记录时进行趋势判断
                    if (newHistory.length === 10) {
                        // 判断是否持续净流出增加 (即每一项都比前一项小，且都是负数)
                        const isContinuousOutflowIncreasing = newHistory.every((val, idx) => {
                            if (idx === 0) return val < 0;
                            return val < 0 && val < newHistory[idx - 1];
                        });

                        if (isContinuousOutflowIncreasing) {
                            // 弹出高级警告
                            // setTimeout(() => {
                            //     window.alert('🚨 高级风险预警：主力资金呈现净流出加速态势！\n\n当前净流出：' + mainMoney + ' 亿\n建议：市场承压严重，请操作者适度减仓，并且今天不要再做任何操作，严格控制风险！');
                            // }, 100);
                        }
                    }
                    return newHistory;
                });

                let triggerAlert = null;

                // 1. 趋势判断
                setAmountHistory(prev => {
                    const newHistory = [...prev, normalizedInfo].slice(-15); // 保留最近15次供去重使用

                    if (newHistory.length >= 3) {
                        // 获取去重后的最近3个点
                        const moneyDistinct = getLastNDistinct(newHistory, 'mainMoney', 3);
                        const amountDistinct = getLastNDistinct(newHistory, 'amountChangeDiff', 3);
                        const szDistinct = getLastNDistinct(newHistory, 'szPrice', 3);
                        const kcDistinct = getLastNDistinct(newHistory, 'kcPrice', 3);
                        const cyDistinct = getLastNDistinct(newHistory, 'cyPrice', 3);

                        const [h1, h2, h3] = newHistory;

                        // 资金趋势（使用去重后的数据）
                        const isMainMoneyIncreasing = moneyDistinct.length >= 3 &&
                            moneyDistinct[2].mainMoney > moneyDistinct[1].mainMoney &&
                            moneyDistinct[1].mainMoney > moneyDistinct[0].mainMoney;
                        const isMainMoneyDecreasing = moneyDistinct.length >= 3 &&
                            moneyDistinct[2].mainMoney < moneyDistinct[1].mainMoney &&
                            moneyDistinct[1].mainMoney < moneyDistinct[0].mainMoney;

                        // 成交量趋势（使用去重后的数据）
                        const isAmountIncreasing = amountDistinct.length >= 3 &&
                            amountDistinct[2].amountChangeDiff > amountDistinct[1].amountChangeDiff &&
                            amountDistinct[1].amountChangeDiff > amountDistinct[0].amountChangeDiff;
                        const isAmountDecreasing = amountDistinct.length >= 3 &&
                            amountDistinct[2].amountChangeDiff < amountDistinct[1].amountChangeDiff &&
                            amountDistinct[1].amountChangeDiff < amountDistinct[0].amountChangeDiff;

                        // 指数价格趋势 (以上证指数为基准，使用去重后的数据)
                        const isPriceIncreasing = szDistinct.length >= 3 &&
                            szDistinct[2].szPrice > szDistinct[1].szPrice &&
                            szDistinct[1].szPrice > szDistinct[0].szPrice;
                        const isPriceDecreasing = szDistinct.length >= 3 &&
                            szDistinct[2].szPrice < szDistinct[1].szPrice &&
                            szDistinct[1].szPrice < szDistinct[0].szPrice;

                        let trendTitle = '';
                        let alertType = 'warning';

                        // 量价齐升逻辑
                        if (isPriceIncreasing && isAmountIncreasing) {
                            trendTitle = '🚀 量价齐升！大盘指数与成交量双双走强，适合出手博弈！';
                            alertType = 'error'; // 积极信号用红色
                        }
                        // 量价背离逻辑 (价升量缩)
                        else if (isPriceIncreasing && isAmountDecreasing) {
                            trendTitle = '⚠️ 量价趋势背离！指数上涨但成交量萎缩，需警惕诱多风险！';
                            alertType = 'success'; // 风险信号用绿色 (按用户之前逻辑，缩量用绿色)
                        }
                        // 量价背离逻辑 (价跌量增)
                        else if (isPriceDecreasing && isAmountIncreasing) {
                            trendTitle = '⚠️ 量价背离！指数下跌但成交量放大，恐慌盘正在涌出，注意风险！';
                            alertType = 'success';
                        }
                        // 基础趋势判断
                        else if (isMainMoneyIncreasing && isAmountIncreasing) {
                            trendTitle = '⚠️ 大盘量价齐升！主力资金与成交量均在持续走强';
                            alertType = 'error';
                        }
                        else if (isMainMoneyDecreasing && isAmountDecreasing) {
                            trendTitle = '🚨 警惕！量价齐跌，主力资金与成交量持续萎缩';
                            alertType = 'success';
                        }
                        else if (isMainMoneyIncreasing) {
                            trendTitle = '💰 主力资金持续加速流入';
                            alertType = 'error';
                        }
                        else if (isMainMoneyDecreasing) {
                            trendTitle = '💸 主力资金持续加速流出';
                            alertType = 'success';
                        }
                        else if (isAmountIncreasing) {
                            trendTitle = '📈 成交量持续放量增加';
                            alertType = 'error';
                        }
                        else if (isAmountDecreasing) {
                            trendTitle = '📉 成交量持续缩量减少';
                            alertType = 'success';
                        }

                        if (trendTitle) {
                            triggerAlert = {
                                id: 'trend-' + Date.now(),
                                title: trendTitle,
                                time: dayjs().format('HH:mm:ss'),
                                mainMoney: h3.mainMoney,
                                amountChangeDiff: h3.amountChangeDiff,
                                moneyTrend: h3.mainMoney >= 0 ? '净流入' : '净流出',
                                amountTrend: h3.amountChangeDiff >= 0 ? '持续增加' : '持续减少',
                                type: alertType,
                                isTrend: true
                            };
                        }

                        // 量价背离检测（诱多/诱空）
                        // 诱多：资金持续净流出（增加或不变）+ 科创板/创业板分时上涨
                        const isContinuousOutflow = moneyDistinct.length >= 3 &&
                            moneyDistinct[2].mainMoney <= moneyDistinct[1].mainMoney &&
                            moneyDistinct[1].mainMoney <= moneyDistinct[0].mainMoney;
                        const isKeChuangRising = kcDistinct.length >= 3 &&
                            kcDistinct[2].kcPrice > kcDistinct[1].kcPrice;
                        const isChuangYeBanRising = cyDistinct.length >= 3 &&
                            cyDistinct[2].cyPrice > cyDistinct[1].cyPrice;

                        if (isContinuousOutflow && (isKeChuangRising || isChuangYeBanRising)) {
                            const risingBoards = [];
                            if (isKeChuangRising) risingBoards.push('科创板');
                            if (isChuangYeBanRising) risingBoards.push('创业板');
                            checkAndSendDivergenceNotification('bullTrap', risingBoards);
                        }

                        // 诱空：资金持续净流入（增加或不变）+ 科创板/创业板分时下跌
                        const isContinuousInflow = moneyDistinct.length >= 3 &&
                            moneyDistinct[2].mainMoney >= moneyDistinct[1].mainMoney &&
                            moneyDistinct[1].mainMoney >= moneyDistinct[0].mainMoney;
                        const isKeChuangFalling = kcDistinct.length >= 3 &&
                            kcDistinct[2].kcPrice < kcDistinct[1].kcPrice;
                        const isChuangYeBanFalling = cyDistinct.length >= 3 &&
                            cyDistinct[2].cyPrice < cyDistinct[1].cyPrice;

                        if (isContinuousInflow && (isKeChuangFalling || isChuangYeBanFalling)) {
                            const fallingBoards = [];
                            if (isKeChuangFalling) fallingBoards.push('科创板');
                            if (isChuangYeBanFalling) fallingBoards.push('创业板');
                            checkAndSendDivergenceNotification('bearTrap', fallingBoards);
                        }
                    }

                    if (triggerAlert) {
                        setAlerts(prev => {
                            // 移除旧的趋势预警，加入新的
                            const filtered = prev.filter(a => !a.isTrend);
                            return [triggerAlert, ...filtered];
                        });
                    }

                    return newHistory;
                });
            }
        } catch (error) {
            console.error('Fetch amount data failed:', error);
        }
    };

    const fetchHistoryData = async () => {
        try {
            const response = await axios.get(`/amount_history`);
            setHistoryData(filterTradingSessionHistoryData(response.data));
        } catch (err) {
            console.error('Fetch history data failed:', err);
        }
    };

    const handleCopyContext = useCallback(async () => {
        setCopyContextLoading(true);
        const msgKey = 'copy-context';
        try {
            toast.loading({ content: '正在拉取历史复盘与分时数据...', key: msgKey, duration: 0 });
            const { charCount, dateCount } = await fetchAndCopyContext({
                historyData,
                onProgress: (done, total) => {
                    toast.loading({ content: `正在拉取历史数据 ${done}/${total}...`, key: msgKey, duration: 0 });
                },
            });
            toast.success({
                content: `已复制复盘上下文（${dateCount} 个历史日期，约 ${(charCount / 1024).toFixed(1)} KB），可直接粘贴给 AI`,
                key: msgKey,
                duration: 4,
            });
        } catch (e) {
            console.error('复制上下文失败:', e);
            toast.error({ content: '复制上下文失败：' + (e?.message || '未知错误'), key: msgKey, duration: 4 });
        } finally {
            setCopyContextLoading(false);
        }
    }, [historyData]);

    const fetchBlockHistory = async () => {
        try {
            const response = await axios.get(`/block_history`);
            const newData = response.data;

            // 对比上一次的数据，检测异动
            if (prevBlockHistoryRef.current && newData.length > 0) {
                const prevData = prevBlockHistoryRef.current;
                const latestNewData = newData[newData.length - 1];
                const latestPrevData = prevData.length > 0 ? prevData[prevData.length - 1] : null;

                if (latestPrevData && latestNewData) {
                    const newAlerts = [];

                    latestNewData.blockData.forEach(newBlock => {
                        const prevBlock = latestPrevData.blockData.find(b => b.blockName === newBlock.blockName);
                        if (prevBlock) {
                            const change = newBlock.avgChange - prevBlock.avgChange;
                            if (Math.abs(change) > 0.3) {
                                newAlerts.push({
                                    id: `${newBlock.blockName}-${Date.now()}`,
                                    blockName: newBlock.blockName,
                                    prevChange: prevBlock.avgChange,
                                    newChange: newBlock.avgChange,
                                    changeDiff: change,
                                    time: dayjs().format('HH:mm:ss'),
                                    type: change > 0 ? 'up' : 'down'
                                });
                            }
                        }
                    });

                    // 直接替换掉旧的告警，只显示当前这次轮询到的异动数据
                    setBlockAlerts(newAlerts);
                }
            }

            prevBlockHistoryRef.current = newData;
            setBlockHistoryData(newData);
        } catch (err) {
            console.error('Fetch block history data failed:', err);
        }
    };

    // 板块资金监控的轮询与告警计算已下沉到 BlockMoneyMonitor 自治组件内部

    const createBaseChart = (container) => {
        return createChart(container, {
            layout: {
                background: { type: ColorType.Solid, color: 'transparent' },
                textColor: '#6b7890',
                fontSize: 11,
            },
            width: container.clientWidth,
            height: container.clientHeight || 220,
            grid: {
                vertLines: { color: 'rgba(18, 33, 58, 0.05)' },
                horzLines: { color: 'rgba(18, 33, 58, 0.05)' },
            },
            timeScale: {
                timeVisible: true,
                secondsVisible: false,
                borderColor: 'rgba(18, 33, 58, 0.08)',
                tickMarkFormatter: (time) => {
                    return dayjs.unix(time).format('HH:mm');
                },
            },
            localization: {
                timeFormatter: (time) => {
                    return dayjs.unix(time).format('HH:mm');
                },
            },
            rightPriceScale: {
                borderColor: 'rgba(18, 33, 58, 0.08)',
                autoScale: true,
                scaleMargins: { top: 0.12, bottom: 0.12 },
            },
            handleScroll: false,
            handleScale: false,
        });
    };

    const aggregateData = (data, field) => {
        const sortedData = [...data].sort((a, b) => a[0].localeCompare(b[0]));
        const aggregated = [];
        const groupSize = 10;

        for (let i = 0; i < sortedData.length; i += groupSize) {
            const group = sortedData.slice(i, i + groupSize);
            const values = group.map(item => parseFloat(item[1][field]) || 0);
            const sum = values.reduce((acc, val) => acc + val, 0);
            const avg = sum / group.length;
            const firstTime = group[0][0];
            aggregated.push([firstTime, avg]);
        }

        return aggregated;
    };

    const mainMoneySeriesRef = useRef(null);
    const volumeSeriesRef = useRef(null);
    const cybOverlaySeriesRef = useRef(null);   // 主力资金图上叠加的创业板分时（紫色虚线）
    const kcbOverlaySeriesRef = useRef(null);   // 主力资金图上叠加的科创板分时（橙色虚线）
    const indexOverlayRef = useRef({ cyb: [], kcb: [] }); // 今日指数分时 {time, value} 序列
    const indexScaleRangeRef = useRef(null);    // 指数叠加线纵轴范围：最低涨幅-1% ~ 最高涨幅+1%

    const buildIndexOverlayData = (tline) => {
        if (!tline || !Array.isArray(tline.line)) return [];
        const today = dayjs().format('YYYY-MM-DD');
        const formatted = tline.line
            .filter(item => item && item.minute && item.change != null)
            .map(item => {
                const minStr = String(item.minute).padStart(4, '0');
                const hh = minStr.substring(0, 2);
                const mm = minStr.substring(2, 4);
                return {
                    time: dayjs(`${today} ${hh}:${mm}`).unix(),
                    value: parseFloat(item.change) || 0,
                };
            });
        formatted.sort((a, b) => a.time - b.time);
        const deduped = [];
        for (let i = 0; i < formatted.length; i++) {
            if (i === 0 || formatted[i].time !== deduped[deduped.length - 1].time) {
                deduped.push(formatted[i]);
            } else {
                deduped[deduped.length - 1] = formatted[i];
            }
        }
        return deduped;
    };

    // 指数叠加线纵轴：最大值 = 两条线当日最高涨幅 + 1%，最小值 = 最低涨幅 - 1%
    const computeIndexScaleRange = () => {
        const all = [...(indexOverlayRef.current.cyb || []), ...(indexOverlayRef.current.kcb || [])];
        let min = Infinity;
        let max = -Infinity;
        all.forEach(({ value }) => {
            if (!Number.isFinite(value)) return;
            if (value < min) min = value;
            if (value > max) max = value;
        });
        if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
        return { min: min - 1, max: max + 1 };
    };

    const refreshIndexOverlay = () => {
        indexScaleRangeRef.current = computeIndexScaleRange();
        const { cyb, kcb } = indexOverlayRef.current;
        cybOverlaySeriesRef.current?.setData(cyb || []);
        kcbOverlaySeriesRef.current?.setData(kcb || []);
    };

    const fetchIndexOverlay = async () => {
        try {
            const res = await axios.get(`/fupan/index_tline?date=${dayjs().format('YYYYMMDD')}`);
            const data = res.data?.data;
            if (!data) return;
            indexOverlayRef.current = {
                cyb: buildIndexOverlayData(data.chuangyeban),
                kcb: buildIndexOverlayData(data.kechuangban),
            };
            refreshIndexOverlay();
        } catch (e) {
            // 忽略指数分时获取失败
        }
    };

    const initMainMoneyChart = (data) => {
        if (!mainMoneyContainerRef.current) return;

        const chart = createBaseChart(mainMoneyContainerRef.current);
        mainMoneyChartRef.current = chart;

        const series = chart.addLineSeries({
            color: '#f5222d',
            lineWidth: 2,
            priceFormat: {
                type: 'price',
                precision: 0,
                minMove: 1,
            },
        });
        mainMoneySeriesRef.current = series;

        // 叠加创业板分时（紫色虚线）与科创板分时（橙色虚线），共用顶部独立价格刻度
        // 纵轴固定为 [最低涨幅-1%, 最高涨幅+1%]，并占满整幅高度，放大两条线的波动
        // 注意：lightweight-charts 的 PriceRange 字段为 minValue / maxValue
        const indexAutoscaleProvider = () => {
            const range = indexScaleRangeRef.current;
            return range ? { priceRange: { minValue: range.min, maxValue: range.max } } : null;
        };
        cybOverlaySeriesRef.current = chart.addLineSeries({
            color: '#722ed1',
            lineWidth: 2,
            lineStyle: LineStyle.Dashed,
            priceScaleId: 'index',
            priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
            autoscaleInfoProvider: indexAutoscaleProvider,
        });
        kcbOverlaySeriesRef.current = chart.addLineSeries({
            color: '#fa8c16',
            lineWidth: 2,
            lineStyle: LineStyle.Dashed,
            priceScaleId: 'index',
            priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
            autoscaleInfoProvider: indexAutoscaleProvider,
        });
        chart.priceScale('index').applyOptions({ scaleMargins: { top: 0.04, bottom: 0.04 } });
        refreshIndexOverlay();

        const today = dayjs().format('YYYY-MM-DD');
        const aggregatedData = aggregateData(data, 'mainMoney');

        const chartData = aggregatedData.map(([time, avg]) => {
            const hh = time.substring(0, 2);
            const mm = time.substring(2, 4);
            const ss = time.substring(4, 6);
            return {
                time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(),
                value: avg,
            };
        });

        series.setData(chartData);
        series.createPriceLine({ price: -100, color: 'red', lineStyle: LineStyle.Dashed });
        chart.timeScale().fitContent();
    };

    const initVolumeChart = (data) => {
        if (!volumeContainerRef.current) return;

        const chart = createBaseChart(volumeContainerRef.current);
        volumeChartRef.current = chart;

        const series = chart.addLineSeries({
            color: '#9333ea',
            lineWidth: 2,
            priceFormat: {
                type: 'price',
                precision: 0,
                minMove: 1,
            },
        });
        volumeSeriesRef.current = series;

        const today = dayjs().format('YYYY-MM-DD');
        const aggregatedData = aggregateData(data, 'amountChangeDiff');

        const chartData = aggregatedData.map(([time, avg]) => {
            const hh = time.substring(0, 2);
            const mm = time.substring(2, 4);
            const ss = time.substring(4, 6);
            return {
                time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(),
                value: avg,
            };
        });

        series.setData(chartData);
        chart.timeScale().fitContent();
    };

    const updateMainMoneyChart = (data) => {
        if (!mainMoneySeriesRef.current) return;

        const today = dayjs().format('YYYY-MM-DD');
        const aggregatedData = aggregateData(data, 'mainMoney');

        const chartData = aggregatedData.map(([time, avg]) => {
            const hh = time.substring(0, 2);
            const mm = time.substring(2, 4);
            const ss = time.substring(4, 6);
            return {
                time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(),
                value: avg,
            };
        });

        mainMoneySeriesRef.current.setData(chartData);
        refreshIndexOverlay();
        if (mainMoneyChartRef.current) {
            mainMoneyChartRef.current.timeScale().fitContent();
        }
    };

    const updateVolumeChart = (data) => {
        if (!volumeSeriesRef.current) return;

        const today = dayjs().format('YYYY-MM-DD');
        const aggregatedData = aggregateData(data, 'amountChangeDiff');

        const chartData = aggregatedData.map(([time, avg]) => {
            const hh = time.substring(0, 2);
            const mm = time.substring(2, 4);
            const ss = time.substring(4, 6);
            return {
                time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(),
                value: avg,
            };
        });

        volumeSeriesRef.current.setData(chartData);
        if (volumeChartRef.current) {
            volumeChartRef.current.timeScale().fitContent();
        }
    };

    useEffect(() => {
        if (historyData.length > 0) {
            if (!mainMoneyChartRef.current) {
                initMainMoneyChart(historyData);
            } else {
                updateMainMoneyChart(historyData);
            }
            if (!volumeChartRef.current) {
                initVolumeChart(historyData);
            } else {
                updateVolumeChart(historyData);
            }
        }
    }, [historyData]);

    // 处理窗口缩放和展开/收起
    useEffect(() => {
        const handleResize = () => {
            if (mainMoneyChartRef.current && mainMoneyContainerRef.current) {
                mainMoneyChartRef.current.applyOptions({
                    width: mainMoneyContainerRef.current.clientWidth,
                    height: mainMoneyContainerRef.current.clientHeight,
                });
                mainMoneyChartRef.current.timeScale().fitContent();
            }
            if (volumeChartRef.current && volumeContainerRef.current) {
                volumeChartRef.current.applyOptions({ width: volumeContainerRef.current.clientWidth });
                volumeChartRef.current.timeScale().fitContent();
            }
        };

        window.addEventListener('resize', handleResize);

        // 展开/收起时也触发 resize
        const resizeTimer = setTimeout(handleResize, 150);

        return () => {
            window.removeEventListener('resize', handleResize);
            clearTimeout(resizeTimer);
        };
    }, [isMainMoneyExpanded, isWatchlistCollapsed]);

    // 折叠/展开自选股时，清理并重新初始化图表（因为DOM位置变化）
    useEffect(() => {
        // 跳过首次挂载，避免初始化时就清理
        if (!isWatchlistCollapseInitialized.current) {
            isWatchlistCollapseInitialized.current = true;
            return;
        }

        // 清理旧图表
        const cleanupCharts = () => {
            try {
                if (mainMoneyChartRef.current) {
                    mainMoneyChartRef.current.remove();
                    mainMoneyChartRef.current = null;
                    mainMoneySeriesRef.current = null;
                    cybOverlaySeriesRef.current = null;
                    kcbOverlaySeriesRef.current = null;
                }
            } catch (e) { /* ignore */ }
            try {
                if (volumeChartRef.current) {
                    volumeChartRef.current.remove();
                    volumeChartRef.current = null;
                    volumeSeriesRef.current = null;
                }
            } catch (e) { /* ignore */ }
        };

        cleanupCharts();

        // DOM更新后重新初始化图表
        const reinitTimer = setTimeout(() => {
            if (historyData.length > 0) {
                if (mainMoneyContainerRef.current && !mainMoneyChartRef.current) {
                    initMainMoneyChart(historyData);
                }
                if (volumeContainerRef.current && !volumeChartRef.current) {
                    initVolumeChart(historyData);
                }
            }
        }, 150);

        return () => {
            clearTimeout(reinitTimer);
        };
    }, [isWatchlistCollapsed]);

    useEffect(() => {
        fetchData();
        fetchAmountData();
        fetchEmotionData();
        fetchHistoryData();
        fetchIndexOverlay();
        // fetchBlockHistory 仅在板块异动监控开关打开时才轮询（其数据无其他消费方）
        if (SHOW_BLOCK_ALERT_MONITOR) fetchBlockHistory();
        fetchJigouReports();
        fetchRecentResearchReports();
        fetchWatchlistMainFund();

        const timers = [];

        const schedulePoll = (callback, delay) => {
            const timer = setTimeout(() => {
                if (!isAfterMarketClose()) {
                    callback();
                    schedulePoll(callback, delay);
                }
            }, delay);
            timers.push(timer);
            return timer;
        };

        // 轮询频率与后端数据更新频率对齐（后端已降频），避免无意义的请求和全页重渲染
        // 日韩指数 / 板块资金的轮询已下沉到 RihanMonitor / BlockMoneyMonitor 内部
        schedulePoll(fetchData, 10000);          // 后端 stockData 15s 更新
        schedulePoll(fetchAmountData, 10000);    // 后端 amount 10s 更新
        schedulePoll(fetchHistoryData, 10000);
        schedulePoll(fetchIndexOverlay, 30000);
        if (SHOW_BLOCK_ALERT_MONITOR) {
            schedulePoll(fetchBlockHistory, 15000); // 后端板块数据 30s 更新
        }
        schedulePoll(fetchJigouReports, 60000);

        // 自选股主力资金：10:00 前每 10s，10:00 后每 1min；收盘(14:59)/非交易日（周末/节假日，以交易日历为准）停止，盘前每分钟探测是否开盘
        const scheduleMainFundPoll = () => {
            const t = dayjs();
            if (!isTradingDay(t)) return;
            const timeVal = t.hour() * 100 + t.minute();
            if (timeVal >= 1459) return;
            const inTrading = timeVal >= 915;
            const delay = inTrading ? (timeVal < 1000 ? 10000 : 60000) : 60000;
            const timer = setTimeout(() => {
                if (inTrading) fetchWatchlistMainFund();
                scheduleMainFundPoll();
            }, delay);
            timers.push(timer);
        };
        scheduleMainFundPoll();

        return () => {
            timers.forEach(clearTimeout);
        };
    }, []);

    const emotionSuggestion = useEmotionSuggestion(techIndexData);

    const marketRiskWarning = useMemo(() => {
        // 新增：如果所有股票涨跌幅加起来是负数，也认为是市场情绪不佳
        if (stockData.downCount > stockData.upCount || stockData.totalChangeValue < 0) {
            return `当日大盘整体做多情绪不佳，容易冲高回落，不要因为某些个股涨幅异动而强行出手。善战者，求之于势，不责于人！`;
        }
        return null;
    }, [stockData.upCount, stockData.downCount, stockData.totalChangeValue]);

    const kaiPanXiaCuoWarning = useMemo(() => {
        if (data.kaiPanXiaCuoData && data.kaiPanXiaCuoData.length >= 10) {
            return `今天市场开盘快速下挫，大部分股票开盘兑现较为剧烈，建议今天不要有任何操作。`;
        }
        return null;
    }, [data.kaiPanXiaCuoData]);

    const blockUpAlerts = blockAlerts.filter(item => item.type === 'up');
    const blockDownAlerts = blockAlerts.filter(item => item.type !== 'up');

    // ===== 传给 memo 化子组件的稳定回调 / 派生对象 =====
    // 原先渲染体里大量内联箭头函数与对象字面量，每次本页重渲染（每敲一个字的输入、每 10s 的数据轮询）
    // 都会生成新引用，导致所有子组件（自选股监控、个股异动、各图表、各弹窗）整棵树跟着重渲染
    const handleCloseAlert = useCallback((id) => setAlerts(prev => prev.filter(a => a.id !== id)), []);
    const handleOpenThemeColorModal = useCallback(() => {
        setThemePreviewPack(null);
        setThemeColorModalVisible(true);
        // 打开弹窗前拉取最新主题包，保证增删结果与后端一致
        loadThemePacks();
    }, [loadThemePacks]);
    const handleViewMoreBlocks = useCallback(() => navigate('/block?tab=money'), [navigate]);
    const handleCloseJingJia = useCallback(() => setShowJingJiaQiangChou(false), []);
    const handleCloseKaiPanZhuDong = useCallback(() => setShowKaiPanZhuDong(false), []);
    const handleCloseKaiPanXiaCuo = useCallback(() => setShowKaiPanXiaCuo(false), []);
    const handleToggleMainMoneyExpand = useCallback(() => setIsMainMoneyExpanded(prev => !prev), []);
    const handleMarketPulseStockClick = useCallback((stock) => showKLine(stock, 'quantTimeline'), [showKLine]);
    const handleStockViewModeChange = useCallback((mode) => {
        setStockViewMode(mode);
        localStorage.setItem('dingpan_stockViewMode', mode);
    }, []);
    const handleOpenIndexOverlayFullscreen = useCallback(() => setIndexOverlayFullscreenVisible(true), []);
    const handleCloseKlineModal = useCallback(() => setKlineModalVisible(false), []);
    const handleCloseGoodNewsModal = useCallback(() => setShowGoodNewsModal(false), []);
    const handleCloseLogicExploreModal = useCallback(() => setShowLogicExploreModal(false), []);
    const handleCloseAddStockModal = useCallback(() => {
        setAddStockModalVisible(false);
        setEditingStockCode('');
    }, []);
    const handleAddStockOk = useCallback(() => (editingStockCode ? handleEditStock() : handleAddStock(true)), [editingStockCode, handleEditStock, handleAddStock]);
    const handleAddStockContinue = useCallback(() => handleAddStock(false), [handleAddStock]);
    const handleCloseRenameModal = useCallback(() => setRenameModalVisible(false), []);
    const handleCloseTempHideModal = useCallback(() => setTempHideModalVisible(false), []);
    const handleCloseIndexOverlayFullscreen = useCallback(() => setIndexOverlayFullscreenVisible(false), []);
    const handleCloseBuyPointDiagnosis = useCallback(() => setShowBuyPointDiagnosisModal(false), []);
    const handleBacktestNavigate = useCallback((stock) => navigate(`/stock_diagnosis?backtest=1&code=${encodeURIComponent(stock.code)}&name=${encodeURIComponent(stock.stockName || '')}`), [navigate]);
    const klineStockInfo = useMemo(() => ({
        name: selectedStock?.name,
        change: selectedStock?.change || selectedStock?.changeValue
    }), [selectedStock]);

    // 密码门禁：仅交易日的交易时段（9:15-11:30、13:00-15:00）需要解锁，其余时间直接放行
    // （所有 Hook 已在上方执行完毕，早退安全；数据轮询会持续触发重渲染，跨时段后条件自动重新生效）
    if (!unlocked && isWithinTradingHours()) {
        return (
            <div className={`dingpan-container${activeThemePack ? ' pack-active' : ''}`} style={packVars}>
                <div className="dingpan-password-gate">
                    <div className="password-gate-card">
                        <div className="password-gate-icon"><LockOutlined /></div>
                        <div className="password-gate-title">市场盯盘</div>
                        <div className="password-gate-subtitle">请输入访问密码以查看监控内容</div>
                        <Input.Password
                            autoFocus
                            placeholder="请输入密码"
                            value={passwordInput}
                            status={passwordError ? 'error' : ''}
                            onChange={(e) => { setPasswordInput(e.target.value); setPasswordError(false); }}
                            onPressEnter={handleUnlockSubmit}
                        />
                        {passwordError && <div className="password-gate-error">密码错误，请重新输入</div>}
                        <Button type="primary" block onClick={handleUnlockSubmit}>解锁</Button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div
            className={`dingpan-container${activeThemePack ? ' pack-active' : ''}`}
            style={packVars}
            data-theme-pack={activeThemePack?.id || 'default'}
            onMouseDown={handlePageMouseDown}
            onMouseUp={handlePageMouseUp}
            onMouseLeave={handlePageMouseLeave}
            onMouseMove={handlePageMouseMove}
        >
            <TopGlobalAlerts
                alerts={alerts}
                marketRiskWarning={marketRiskWarning}
                kaiPanXiaCuoWarning={kaiPanXiaCuoWarning}
                onCloseAlert={handleCloseAlert}
                themeColor={effThemeColor}
            />
            <PageMeta
                lastUpdated={lastUpdated}
                onOpenThemeColor={handleOpenThemeColorModal}
            />

            <Row gutter={[24, 24]}>
                {/* 左侧主要监控区 */}
                <Col xs={24} lg={17}>
                    {loading ? (
                        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
                            <Spin size="large" tip="正在初始化实时监控数据..." />
                        </div>
                    ) : (
                        <>
                            {/* 板块资金监控：左侧第一列第一行，与右侧自选股缩略卡片等高等对齐 */}
                            <Row gutter={[16, 16]} style={{ marginBottom: 12 }}>
                                <Col xs={24} lg={SHOW_BLOCK_ALERT_MONITOR ? 12 : 24}>
                                    <BlockMoneyMonitor
                                        targetBlocks={TARGET_BLOCKS}
                                        displayBlocks={DISPLAY_BLOCKS}
                                        bigChangeThreshold={BLOCK_MONEY_BIG_CHANGE_THRESHOLD}
                                        onBlockClick={jumpToBlock}
                                        onViewMore={handleViewMoreBlocks}
                                        themeColor={effThemeColor}
                                    />
                                </Col>
                                {/* 板块异动监控 */}
                                {SHOW_BLOCK_ALERT_MONITOR && (
                                <Col xs={24} lg={12}>
                                    <BlockAlertCard
                                        blockAlerts={blockAlerts}
                                        blockUpAlerts={blockUpAlerts}
                                        blockDownAlerts={blockDownAlerts}
                                        onBlockClick={jumpToBlock}
                                        themeColor={effThemeColor}
                                    />
                                </Col>
                                )}
                            </Row>

                            {/* 抢筹与拉升模块 */}
                            <OpeningBattleCards
                                jingJiaQiangChouData={data.jingJiaQiangChouData}
                                kaiPanZhuDongData={data.kaiPanZhuDongData}
                                kaiPanXiaCuoData={data.kaiPanXiaCuoData}
                                showJingJiaQiangChou={showJingJiaQiangChou}
                                showKaiPanZhuDong={showKaiPanZhuDong}
                                showKaiPanXiaCuo={showKaiPanXiaCuo}
                                emotionSuggestion={emotionSuggestion}
                                onCloseJingJia={handleCloseJingJia}
                                onCloseKaiPanZhuDong={handleCloseKaiPanZhuDong}
                                onCloseKaiPanXiaCuo={handleCloseKaiPanXiaCuo}
                                onStockClick={showKLine}
                                themeColor={effThemeColor}
                            />

                            {/* 板块涨跌幅前十 - 左右布局（展开时在左侧，折叠时移动到右侧自选股监控下方） */}
                            {!isWatchlistCollapsed && (
                            <BlockRankingCards
                                topAndBottomBlockData={data.topAndBottomBlockData}
                                onBlockClick={jumpToBlock}
                                renderBlockStockList={renderBlockStockList}
                                themeColor={effThemeColor}
                                onRefresh={handleRefreshBlockData}
                                refreshing={refreshingBlockData}
                                onEmotionCycle={handleOpenEmotionCycle}
                                emotionLoading={emotionCycleLoading}
                                emotionLoadingSeconds={emotionCycleLoadingSeconds}
                            />
                            )}

                            {/* 首页常驻叠加分时模块 + 简版四维立体（固定 300px，放在叠加分时后面） */}
                            <Row gutter={[16, 0]} align="stretch">
                                <Col style={{ flex: '1 1 440px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                                    <OverlayTimelineSection
                                        overlayInlineAddStock={overlayInlineAddStock}
                                        onStockClick={showKLine}
                                        sectionRef={overlayTimelineSectionRef}
                                        themeColor={effThemeColor}
                                        onBatchPanelChange={setOverlayBatchPanelOpen}
                                    />
                                </Col>
                                <Col
                                    style={{
                                        flex: '0 0 300px',
                                        width: 300,
                                        maxWidth: 300,
                                        flexDirection: 'column',
                                        // 批量添加侧边栏展开时隐藏本模块，让叠加分时占满整行
                                        display: overlayBatchPanelOpen ? 'none' : 'flex',
                                    }}
                                >
                                    <SiweiLitePanel onStockClick={showKLine} height={overlaySectionHeight} />
                                </Col>
                            </Row>

                            {/* 主力资金趋势监控（全宽，左右结构） - 置于叠加分时图下方、个股幅度异动上方 */}
                            <MainMoneyCharts
                                isMainMoneyExpanded={isMainMoneyExpanded}
                                onToggleExpand={handleToggleMainMoneyExpand}
                                moneyStatus={moneyStatus}
                                volumeStatus={volumeStatus}
                                latestMoneyValue={latestMoneyValue}
                                latestVolumeValue={latestVolumeValue}
                                volumeDiffValue={volumeDiffValue}
                                mainMoneyContainerRef={mainMoneyContainerRef}
                                volumeContainerRef={volumeContainerRef}
                                themeColor={effThemeColor}
                                historyData={historyData}
                                onCopyContext={handleCopyContext}
                                copyContextLoading={copyContextLoading}
                                style={MAIN_MONEY_STYLE}
                            />

                            {/* 行情脉搏面板：盘口异动 | 财联社快讯 | 同花顺热度榜（主力资金/成交量趋势下方） */}
                            <div style={{ marginTop: 16 }}>
                                <MarketPulsePanel
                                    onStockClick={handleMarketPulseStockClick}
                                    themeColor={effThemeColor}
                                />
                            </div>

                            {/* 个股异动监控区 */}
                            <StockChangeMonitor
                                style={STOCK_CHANGE_STYLE}
                                stockViewMode={stockViewMode}
                                onStockViewModeChange={handleStockViewModeChange}
                                stockData={stockData}
                                fullStockData={fullStockData}
                                marketRiskWarning={marketRiskWarning}
                                reportStockData={reportStockData}
                                researchReportsLoading={researchReportsLoading}
                                researchReportsLoaded={researchReportsLoaded}
                                allStockData={visibleAllStockData}
                                watchlistMainFund={watchlistMainFund}
                                onStockClick={showKLine}
                                onOpenOverlayTimeLine={handleOpenOverlayTimeLine}
                                onViewYanbaoDetail={handleViewYanbaoDetail}
                                onRefresh={handleRefreshStockData}
                                refreshing={refreshingStockData}
                                themeColor={effThemeColor}
                            />
                        </>
                    )}
                </Col>

                {/* 右侧独立列：自选股全量监控 */}
                <Col xs={24} lg={7}>
                            {/* 外盘涨跌监控（自选股展开时在其上方，折叠时移到自选股下方） */}
                            {!isWatchlistCollapsed && (
                                <div ref={rihanSectionRef}>
                                    <RihanMonitor themeColor={effThemeColor} />
                                </div>
                            )}

                            {/* 自选股全量监控 */}
                            <WatchlistMonitor
                                isWatchlistCollapsed={isWatchlistCollapsed}
                                onToggleCollapse={setIsWatchlistCollapsed}
                                allStockOverview={allStockOverview}
                                searchQuery={searchQuery}
                                setSearchQuery={setSearchQuery}
                                refreshingStockData={refreshingStockData}
                                onRefresh={handleRefreshStockData}
                                onAddStock={handleOpenAddStockModal}
                                showOnlyImportant={showOnlyImportant}
                                setShowOnlyImportant={setShowOnlyImportant}
                                sortOrder={sortOrder}
                                sortField={sortField}
                                onSortChange={handleSortChange}
                                techFilter={techFilter}
                                onCycleTechFilter={cycleTechFilter}
                                filteredAllStockData={filteredAllStockData}
                                watchlistMainFund={watchlistMainFund}
                                hasGoodNews={hasGoodNews}
                                onViewGoodNews={handleViewGoodNews}
                                onStockClick={showKLine}
                                onToggleImportant={handleToggleImportant}
                                onDeleteStock={handleDeleteStock}
                                onToggleStockTop={handleToggleStockTop}
                                onBuyPointDiagnosis={handleBuyPointDiagnosis}
                                onLogicExplore={handleLogicExplore}
                                onOpenOverlayTimeLine={handleOpenOverlayTimeLine}
                                onBacktest={handleBacktestNavigate}
                                onEdit={handleOpenEditStockModal}
                                onRename={handleOpenRenameModal}
                                onTempHideStock={handleOpenTempHideModal}
                                themeColor={effThemeColor}
                            />
                            {isWatchlistCollapsed && (
                                <div ref={rihanSectionRef}>
                                    <RihanMonitor themeColor={effThemeColor} />
                                </div>
                            )}
                            {/* 重点板块：自选股折叠时在「外盘涨跌监控」下方展示（默认含商业航天/机器人/机器人大脑） */}
                            {isWatchlistCollapsed && (
                                <KeyBlocksMonitor
                                    onBlockClick={jumpToBlock}
                                    onOpenOverlayTimeLine={handleOpenOverlayTimeLine}
                                    overlayInlineAddStock={overlayInlineAddStock}
                                    onShowKLine={showKLine}
                                    themeColor={effThemeColor}
                                />
                            )}
                            {isWatchlistCollapsed && (
                                <div style={{ marginBottom: 8 }}>
                                    <BlockRankingCards
                                        topAndBottomBlockData={data.topAndBottomBlockData}
                                        onBlockClick={jumpToBlock}
                                        renderBlockStockList={renderBlockStockList}
                                        themeColor={effThemeColor}
                                        vertical
                                        expandable
                                        onRefresh={handleRefreshBlockData}
                                        refreshing={refreshingBlockData}
                                        onEmotionCycle={handleOpenEmotionCycle}
                                        emotionLoading={emotionCycleLoading}
                                        emotionLoadingSeconds={emotionCycleLoadingSeconds}
                                    />
                                </div>
                            )}

                            {/* 当前自选股个股涨跌幅前十：位于涨跌幅前十与指数叠加分时之间 */}
                            {isWatchlistCollapsed && (
                                <div style={{ marginBottom: 8 }}>
                                    <WatchlistTopRanking
                                        stocks={visibleAllStockData}
                                        onStockClick={showKLine}
                                        onOpenOverlayTimeLine={handleOpenOverlayTimeLine}
                                        onRefresh={handleRefreshStockData}
                                        refreshing={refreshingStockData}
                                        themeColor={effThemeColor}
                                    />
                                </div>
                            )}

                            {/* 板块涨幅前十：位于指数叠加分时模块上方，点击板块查看成分股 */}
                            <SectorRankingMonitor onStockClick={showKLine} themeColor={effThemeColor} />

                            {/* 指数叠加分时模块 */}
                            <div style={{ marginTop: 16 }}>
                                <IndexOverlayTline
                                    onTitleClick={handleOpenIndexOverlayFullscreen}
                                />
                            </div>
                        </Col>
            </Row>

            {/* K 线图弹窗 */}
            <StockKLineModal
                visible={klineModalVisible}
                onCancel={handleCloseKlineModal}
                zIndex={1600}
                code={selectedStock?.code}
                stockInfo={klineStockInfo}
                initialTab={klineInitialTab}
            />

            {/* 利好消息弹窗 */}
            <GoodNewsModal
                open={showGoodNewsModal}
                onCancel={handleCloseGoodNewsModal}
                currentGoodNewsStock={currentGoodNewsStock}
                matchedReports={matchedReports}
                highlightStockName={highlightStockName}
                themeColor={effThemeColor}
            />

            {/* 逻辑探查弹窗 */}
            <LogicExploreModal
                open={showLogicExploreModal}
                onCancel={handleCloseLogicExploreModal}
                logicExploreStock={logicExploreStock}
                logicExploreLoading={logicExploreLoading}
                jigouMatchedReports={jigouMatchedReports}
                researchMatchedReports={researchMatchedReports}
                highlightStockName={highlightStockName}
                themeColor={effThemeColor}
            />

            {/* 新增/编辑股票弹窗 */}
            <AddStockModal
                open={addStockModalVisible}
                mode={editingStockCode ? 'edit' : 'add'}
                onCancel={handleCloseAddStockModal}
                onOk={handleAddStockOk}
                onContinue={handleAddStockContinue}
                addLoading={addingStock}
                newStockCode={newStockCode}
                setNewStockCode={setNewStockCode}
                newStockName={newStockName}
                setNewStockName={setNewStockName}
                newStockBlockName={newStockBlockName}
                setNewStockBlockName={setNewStockBlockName}
                newStockIsTech={newStockIsTech}
                setNewStockIsTech={setNewStockIsTech}
                watchMarketCap={newStockWatchMarketCap}
                setWatchMarketCap={setNewStockWatchMarketCap}
                watchPE={newStockWatchPE}
                setWatchPE={setNewStockWatchPE}
                themeColor={effThemeColor}
            />

            {/* 重命名股票弹窗 */}
            <RenameStockModal
                open={renameModalVisible}
                onCancel={handleCloseRenameModal}
                onOk={handleConfirmRename}
                renameStockCode={renameStockCode}
                renameStockName={renameStockName}
                setRenameStockName={setRenameStockName}
                themeColor={effThemeColor}
            />

            {/* 暂时隐藏股票弹窗 */}
            <TempHideStockModal
                open={tempHideModalVisible}
                openTs={tempHideOpenTs}
                onCancel={handleCloseTempHideModal}
                onOk={handleConfirmTempHide}
                stock={tempHideStock}
                hiddenStockMap={hiddenStockMap}
                onUnhide={handleUnhideStock}
            />

            {/* 情绪周期弹窗：按钮预取完同花顺 + 财联社实时数据后再打开，弹窗直接复用预取结果 */}
            <Modal
                open={emotionCycleVisible}
                onCancel={() => setEmotionCycleVisible(false)}
                footer={null}
                width="96vw"
                style={{ top: 12, maxWidth: 1800 }}
                styles={{ body: { maxHeight: '82vh', overflow: 'auto', padding: 12 } }}
                title="四维立体 · 实时板块情绪周期"
                destroyOnClose
            >
                {emotionCycleVisible && (
                    <SiweiLiti
                        realtime
                        initialData={emotionCycleData}
                        initialSelection={emotionCyclePrefetch?.selection}
                        initialSectorPool={emotionCyclePrefetch?.sectorPool}
                        initialSectorData={emotionCyclePrefetch?.sectorData}
                    />
                )}
            </Modal>

            {/* 指数叠加分时全屏弹窗 */}
            <IndexOverlayFullscreenModal
                open={indexOverlayFullscreenVisible}
                onCancel={handleCloseIndexOverlayFullscreen}
                themeColor={effThemeColor}
            />

            {/* 个股买点诊断弹窗 */}
            <BuyPointDiagnosisModal
                open={showBuyPointDiagnosisModal}
                onCancel={handleCloseBuyPointDiagnosis}
                buyPointDiagnosisStock={buyPointDiagnosisStock}
                buyPointDiagnosisData={buyPointDiagnosisData}
                buyPointDiagnosisLoading={buyPointDiagnosisLoading}
                onRefresh={handleRefreshBuyPointDiagnosis}
                themeColor={effThemeColor}
            />

            {/* DIY 主题色设置弹窗 */}
            <ThemeColorModal
                open={themeColorModalVisible}
                onCancel={handleCancelThemeColor}
                onOk={handleSaveThemeColor}
                onPreview={setThemePreviewPack}
                value={themeColor}
                packs={themePacks}
                onAddPack={handleAddThemePack}
                onUpdatePack={handleUpdateThemePack}
                onDeletePack={handleDeleteThemePack}
                onPreviewPackData={setThemePreviewPackData}
            />

            {/* 交易纪律悬浮组件（每个交易日 9:30-9:40 自动显示，fixed 布局，屏幕正中间，9:40 后自动隐藏） */}
            {/* 通过 Portal 挂载到 body，避免祖先 backdrop-filter 破坏 fixed 包含块导致跟随滚动 */}
            {disciplineModalVisible && false && createPortal(
                <div
                    style={{
                        position: 'fixed',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                        width: 620,
                        zIndex: 1500,
                        background: '#ffffff',
                        border: '1px solid #ffa39e',
                        borderRadius: 12,
                        boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
                        overflow: 'hidden',
                    }}
                >
                    <div style={{ background: '#fff1f0', padding: '12px 20px', borderBottom: '1px solid #ffa39e' }}>
                        <span style={{ color: '#cf1322', fontWeight: 700, fontSize: 16 }}>⚠️ 交易严格纪律（9:30 - 9:40）</span>
                    </div>
                    <div style={{ padding: '16px 20px', color: '#262626', fontSize: 14, lineHeight: 1.9 }}>
                        <div style={{ marginBottom: 12, color: '#8c8c8c', fontSize: 13 }}>
                            每个交易日 9:30 - 9:40 强制提醒，9:40 后自动关闭。
                        </div>
                        <div style={{ border: '1px solid #ffd666', borderRadius: 8, padding: '12px 16px', marginBottom: 10, background: '#fffbe6' }}>
                            <span style={{ color: '#cf1322', fontWeight: 700 }}>1. </span>
                            绝对不能在 9:40 之前买股票，一定要等到 9:40 之后看资金净流入 + 成交量放量再买。
                        </div>
                        <div style={{ border: '1px solid #ffd666', borderRadius: 8, padding: '12px 16px', marginBottom: 10, background: '#fffbe6' }}>
                            <span style={{ color: '#cf1322', fontWeight: 700 }}>2. </span>
                            新情绪周期的第一天大涨最好不要做，就算要做只能等待资金净流入 + 成交量放量的确认，第一天打一个底仓 1/3。
                        </div>
                        <div style={{ border: '1px solid #ffd666', borderRadius: 8, padding: '12px 16px', background: '#fffbe6' }}>
                            <span style={{ color: '#cf1322', fontWeight: 700 }}>3. </span>
                            实体大阴线之后，次日直接反弹的概率非常低，大概率是冲高回落/高开低走，不要参与。
                        </div>
                        <div style={{ border: '1px solid #ffd666', borderRadius: 8, padding: '12px 16px', background: '#fffbe6' }}>
                            <span style={{ color: '#cf1322', fontWeight: 700 }}>4. </span>
                            一定要买资金净流入的股票，不要光顾着看涨幅，而不顾资金当天是否为净流入的。
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};

export default DingPan;
