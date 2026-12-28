import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Modal, Spin, Tag, Button, Input, Checkbox, Empty, Card } from 'antd';
import { LineChartOutlined, PlusOutlined, SearchOutlined, GroupOutlined, CaretUpOutlined, CaretDownOutlined, ReloadOutlined, FullscreenOutlined, ZoomInOutlined, ZoomOutOutlined, VerticalAlignTopOutlined } from '@ant-design/icons';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import dayjs from 'dayjs';
import { isTradingDay } from '../../utils/tradingDay';
import axios from 'axios';
import { local_ip } from '../../constant';
import { getThemeColor } from '../../utils/theme';
import { calculateReplayResilience, ensureReplayMinuteTlineByDate, getReplayMinuteTlineByDate, subscribeMinuteTlineUpdate } from '../../utils/replayResilience';
import BlockMoneyCurve from '../../pages/dingpan/components/BlockMoneyCurve';
import BlockChangeCurve from '../../pages/dingpan/components/BlockChangeCurve';
import './index.scss';

// 叠加分时观察：赔率胜率均衡线（5% 红色参考线）
const EQUILIBRIUM_CHANGE = 5;
const EQUILIBRIUM_VISIBLE_THRESHOLD = 3; // 仅当个股最大涨幅 >= 3% 时才展示均衡线
const EQUILIBRIUM_LINE_COLOR = '#6b21a8';
const EQUILIBRIUM_LABEL_KEY = '__equilibrium__';
const EQUILIBRIUM_LABEL_NAME = '赔率胜率均衡线';

const hexToRgba = (hex, alpha = 1) => {
  if (!hex || !hex.startsWith('#')) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

// 7 种基础颜色：红/橙/黄/青/蓝/紫/粉，按此顺序与涨幅排名对应（第 1 名红色、第 2 名橙色……）
const colors = [
  { border: '#ef4444', bg: 'rgba(239, 68, 68, 0.1)' },
  { border: '#f97316', bg: 'rgba(249, 115, 22, 0.1)' },
  { border: '#facc15', bg: 'rgba(250, 204, 21, 0.1)' },
  { border: '#06b6d4', bg: 'rgba(6, 182, 212, 0.1)' },
  { border: '#3b82f6', bg: 'rgba(59, 130, 246, 0.1)' },
  { border: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.1)' },
  { border: '#ec4899', bg: 'rgba(236, 72, 153, 0.1)' },
];

// 按涨幅从高到低排名分配颜色：折线纵向位置由涨幅决定，涨幅相近的股票折线位置也相近，
// 若按添加顺序取色，相近色相的两条折线（如红色 #ef4444 与粉色 #ec4899）叠在相近位置难以区分；
// 按排名取色保证相邻位置的折线取到相邻排名色（红/橙/黄/青/蓝/紫/粉 依次轮转），且每次轮询后动态重排
// 涨幅缺失（NaN）的股票排在最后
const buildColorsByChangeRank = (changeList) => {
  const list = changeList || [];
  const order = list
    .map((change, idx) => ({ idx, change: Number.isFinite(Number(change)) ? Number(change) : -Infinity }))
    .sort((a, b) => b.change - a.change || a.idx - b.idx);
  const colorList = list.map(() => colors[0].border);
  order.forEach((item, rank) => {
    colorList[item.idx] = colors[rank % colors.length].border;
  });
  return colorList;
};

const DEFAULT_INDEX_STOCKS = [
  // { code: 'sh000688', stockName: '科创指数', isDefaultIndex: true },
  // { code: 'sz399006', stockName: '创业板指数', isDefaultIndex: true },
];

// 基准指数代码固定集合（与 DEFAULT_INDEX_STOCKS 展示配置解耦：
// 回放模式抗分歧计算、指数虚线样式、hideIndexTags 过滤等都依赖它识别基准指数）
const INDEX_CODE_SET = new Set(['sh000688', 'sz399006']);

const REPLAY_STORAGE_KEY = 'training_camp_replay_overlay_stocks';

const readReplayOverlayCodes = () => {
  try {
    const raw = localStorage.getItem(REPLAY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
};

const writeReplayOverlayCodes = (codes) => {
  try { localStorage.setItem(REPLAY_STORAGE_KEY, JSON.stringify(codes)) } catch { /* noop */ }
};

// 回放模式分钟级分时缓存与拉取工具（与训练营卖点诊断共用，定义在 src/utils/replayResilience.js）

const mergeUniqueStocks = (...stockGroups) => {
  const map = new Map();
  stockGroups
    .flat()
    .filter(Boolean)
    .forEach((stock) => {
      if (!stock?.code) return;
      const prev = map.get(stock.code) || {};
      map.set(stock.code, {
        ...prev,
        ...stock,
        code: stock.code,
        stockName: stock.stockName || prev.stockName || stock.code,
      });
    });
  return Array.from(map.values());
};

const buildInitialStocks = (incomingStocks = []) => mergeUniqueStocks(DEFAULT_INDEX_STOCKS, incomingStocks);

const readPersistedStocks = (storageKey, fallbackStocks = [], includeDefaultIndex = true) => {
  const initialStocks = includeDefaultIndex ? buildInitialStocks(fallbackStocks) : (fallbackStocks || []).filter(s => !INDEX_CODE_SET.has(s.code));
  if (!storageKey) return initialStocks;
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return initialStocks;
    const parsed = JSON.parse(raw);
    const stocksArray = Array.isArray(parsed) ? parsed : fallbackStocks;
    if (includeDefaultIndex) {
      return buildInitialStocks(stocksArray);
    } else {
      return stocksArray.filter(s => !INDEX_CODE_SET.has(s.code));
    }
  } catch (error) {
    console.error('读取叠加分时本地缓存失败:', error);
    return initialStocks;
  }
};

const buildFallbackInfoList = (stocks = []) => {
  const rankColorList = buildColorsByChangeRank(stocks.map(stock => stock.change));
  return stocks.map((stock, idx) => ({
    code: stock.code,
    stockName: stock.stockName || stock.code,
    color: rankColorList[idx],
    finalChange: stock.change != null ? Number(stock.change).toFixed(2) : '0.00',
    resilienceScore: INDEX_CODE_SET.has(stock.code) ? 0 : null,
    resilienceLabel: INDEX_CODE_SET.has(stock.code) ? '基准指数' : '--',
    resilienceColor: '#8c8c8c',
    resilienceBg: '#fafafa',
    benchmarkName: INDEX_CODE_SET.has(stock.code) ? stock.stockName || stock.code : '--',
  }));
};

const getResilienceMeta = (score) => {
  if (score >= 15) return { label: '极强抗跌', color: '#cf1322', bg: '#fff1f0' };
  if (score >= 10) return { label: '较强抗跌', color: '#fa8c16', bg: '#fff7e6' };
  if (score >= 5) return { label: '跟随指数', color: getThemeColor(), bg: '#e6f7ff' };
  return { label: '偏弱', color: '#389e0d', bg: '#f6ffed' };
};

const formatTimestamp = (minute) => {
  const minStr = String(minute).padStart(4, '0');
  const hh = minStr.substring(0, 2);
  const mm = minStr.substring(2, 4);
  const today = dayjs().format('YYYY-MM-DD');
  return dayjs(`${today} ${hh}:${mm}`).unix();
};

// 当前价是否高于开盘价（开盘价取分时首分钟成交价），供「上下分组」拆分使用；
// 价格缺失或两者相等时返回 null（归入下方分组，避免股票被隐藏）
const isAboveOpenPrice = (openPx, currentPx) => {
  const open = Number(openPx);
  const current = Number(currentPx);
  if (!Number.isFinite(open) || !Number.isFinite(current) || open <= 0) return null;
  return current > open;
};

// 把分时数据按槽位拆分：未开启上下分组时全部归入槽位 0；
// 开启后槽位 0 为当前价高于开盘价的股票，槽位 1 为其余（低于/等于开盘价）股票
const buildSlotData = (data, split) => {
  const { alignedLines, infoList, aboveOpenList } = data;
  if (!split) return [{ lines: alignedLines, infoList }, null];
  const up = { lines: [], infoList: [] };
  const down = { lines: [], infoList: [] };
  alignedLines.forEach((line, idx) => {
    const target = aboveOpenList?.[idx] === true ? up : down;
    target.lines.push(line);
    target.infoList.push(infoList[idx]);
  });
  return [up, down];
};

const MultiStockTimeLineModal = ({
  visible,
  onCancel,
  stocks,
  embedded = false,
  storageKey,
  title = '叠加分时对比',
  desc = '',
  externalAddStock,
  onStockClick,
  replayMode = false,
  replayStocks,
  replayCurrentTimeKey,
  replayDate = '',
  hideIndexTags = false,
  includeDefaultIndex = true,
  compactHeader = false,
  onBatchPanelChange,
  enableFundCurve = false,
}) => {
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false); // 手动刷新蒙层
  const [stockInfoList, setStockInfoList] = useState([]);
  const [currentStocks, setCurrentStocks] = useState(() => readPersistedStocks(storageKey, stocks || [], includeDefaultIndex));
  const [showBatchPanel, setShowBatchPanel] = useState(false);
  const [watchlist, setWatchlist] = useState([]);
  const [watchlistLoading, setWatchlistLoading] = useState(false);
  // 勾选时即保存股票快照（code -> 股票对象），避免切换搜索词后列表里取不到已选项
  const [selectedNewStocks, setSelectedNewStocks] = useState({});
  const [panelSearch, setPanelSearch] = useState('');
  const [remoteResults, setRemoteResults] = useState({ query: '', list: [] }); // 搜索接口返回的非自选股，与查询词配对
  const [remoteSearching, setRemoteSearching] = useState(false);
  const remoteSearchSeqRef = useRef(0); // 请求序号，丢弃过期响应
  const [watchlistCorrectedCodeSet, setWatchlistCorrectedCodeSet] = useState(() => new Set()); // /search_stock 纠错命中但本地子串未命中的自选股代码
  const [chartData, setChartData] = useState(null);
  const [replayVersion, setReplayVersion] = useState(0);
  const [minuteTlineVersion, setMinuteTlineVersion] = useState(0); // 分钟级分时缓存更新版本号，拉取完成后触发回放重算
  useEffect(() => subscribeMinuteTlineUpdate(() => setMinuteTlineVersion(v => v + 1)), []);
  const fetchIdRef = useRef(0);
  const refreshingRef = useRef(false); // 手动刷新进行中标记，防止重复触发
  // 分时图槽位：0 = 未开启上下分组时的唯一图表 / 开启后的上方图表（当前价高于开盘价），
  // 1 = 开启上下分组后的下方图表（当前价低于开盘价）
  const slotRefs = useRef([
    { chart: null, series: [], infoList: [], lastValues: [], minuteDelta: [], forcedPriceRange: null, equilibriumPriceLine: null, showEquilibrium: false },
    { chart: null, series: [], infoList: [], lastValues: [], minuteDelta: [], forcedPriceRange: null, equilibriumPriceLine: null, showEquilibrium: false },
  ]);
  const containerRefTop = useRef(null);
  const containerRefBottom = useRef(null);
  const tooltipRefTop = useRef(null);
  const tooltipRefBottom = useRef(null);
  const getSlotContainer = useCallback((slotIdx) => (slotIdx === 0 ? containerRefTop.current : containerRefBottom.current), []);
  const getSlotTooltip = useCallback((slotIdx) => (slotIdx === 0 ? tooltipRefTop.current : tooltipRefBottom.current), []);
  const [slotLabels, setSlotLabels] = useState([[], []]); // 各槽位右侧坐标轴标签
  const mainFundMapRef = useRef({});
  const importantCodesRef = useRef(new Set()); // 全量自选股中被标记为重点的股票代码集合
  const chartPausedRef = useRef(false); // 鼠标按住右侧 label 期间冻结分时图更新（轮询继续但不应用新数据）
  const isActive = embedded || visible;

  // 刷新中状态：叠加分时模块任一数据请求（分时/主力资金/自选股涨幅）进行中时，顶部刷新按钮跟随转动，全部返回后恢复静止
  const [timelineRefreshing, setTimelineRefreshing] = useState(false);
  const timelineRefreshCountRef = useRef(0);
  const beginTimelineRefresh = useCallback(() => {
    timelineRefreshCountRef.current += 1;
    setTimelineRefreshing(true);
  }, []);
  const endTimelineRefresh = useCallback(() => {
    timelineRefreshCountRef.current = Math.max(0, timelineRefreshCountRef.current - 1);
    if (timelineRefreshCountRef.current === 0) {
      setTimelineRefreshing(false);
    }
  }, []);

  const [hoveredCode, setHoveredCode] = useState(null);
  const hoveredCodeRef = useRef(null);
  const clickTimerRef = useRef(null);

  // 上下分组：点击后分时图拆成上下两张（上方为当前价高于开盘价的股票，下方为低于开盘价的股票），
  // 叠加分时容器高度同时 +170px；再次点击恢复单张分时图
  const [splitByOpen, setSplitByOpen] = useState(false);

  // 增高按钮三态循环切换（2026-12-28 用户改）：normal 恢复原状 → fixed 固定增高到与「上下分组」一致（620px）
  // → adaptive 自适应所有股票高度（统计选中股票全部最低/最高涨幅自动撑高容器，保证全部股票与右侧标签完整展示、底部不被遮挡）
  const [heightMode, setHeightMode] = useState('normal');
  const HEIGHT_MODE_ORDER = ['normal', 'fixed', 'adaptive'];

  // tag 区域折叠相关：折叠时分时图高度固定增加 100px，并整体重建图表
  const [tagsCollapsed, setTagsCollapsed] = useState(true);
  const [chartReloadVersion, setChartReloadVersion] = useState(0);
  const chartReloadVersionRef = useRef(0); // 对比 chartReloadVersion 判断是否强制重建（弹窗切换/折叠/轴缩放/上下分组）

  // 放大查看：打开后分时图整体移入 90% 宽高的大弹窗展示，关闭后移回卡片
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

  // 坐标轴缩放：默认缩小（自动缩放，展示完整历史区间）；
  // 放大时右侧价格轴范围固定为各股票「当前涨幅」的最小值~最大值（非历史极值），
  // 让涨幅相近的股票最大限度在可视区纵向展开，历史高低点超出范围的部分允许被裁掉
  const [axisZoomIn, setAxisZoomIn] = useState(Boolean(Number(localStorage.getItem('die_jia_fen_shi_guan_cha_axis_zoomin'))));
  const axisZoomInRef = useRef(axisZoomIn); // 供图表增量更新路径读取（避免闭包捕获旧值）
  useEffect(() => { axisZoomInRef.current = axisZoomIn; }, [axisZoomIn]);

  // 标题栏曲线 tab（仅盯盘页叠加分时观察启用）：'fund'=资金曲线 / 'sector'=板块曲线 / null=叠加分时图；
  // 再次点击当前选中项返回叠加分时图。localStorage 沿用原开关 key：0 分时、1 资金曲线、2 板块曲线
  const [curveTab, setCurveTab] = useState(() => {
    if (!enableFundCurve) return null;
    const saved = Number(localStorage.getItem('die_jia_fen_shi_guan_cha_fund_curve'));
    if (saved === 2) return 'sector';
    if (saved === 1) return 'fund';
    return null;
  });
  const fundCurveRef = useRef(null);
  const blockChangeCurveRef = useRef(null);
  const [fundCurveRefreshing, setFundCurveRefreshing] = useState(false);
  const [blockChangeCurveRefreshing, setBlockChangeCurveRefreshing] = useState(false);
  const handleCurveTabClick = (tab) => {
    const next = curveTab === tab ? null : tab;
    setCurveTab(next);
    localStorage.setItem('die_jia_fen_shi_guan_cha_fund_curve', next === 'fund' ? 1 : next === 'sector' ? 2 : 0);
    // 切回股票分时图时容器节点已随 renderBody 重建，强制重建图表以恢复右侧坐标轴
    if (next === null) {
      setChartReloadVersion((v) => v + 1);
    }
  };

  // 悬浮 tag 时高亮对应股票曲线，其他曲线虚化（上下分组时两张图同步高亮）
  const applyHoverHighlight = useCallback((code) => {
    slotRefs.current.forEach((slot) => {
      slot.series.forEach((series, idx) => {
        const stockInfo = slot.infoList[idx];
        if (!stockInfo) return;
        const isIndex = INDEX_CODE_SET.has(stockInfo.code);
        if (code && stockInfo.code === code) {
          series.applyOptions({
            color: stockInfo.color,
            lineWidth: 4,
            lineStyle: LineStyle.Solid,
          });
        } else if (code) {
          series.applyOptions({
            color: hexToRgba(stockInfo.color, 0.12),
            lineWidth: 1,
            lineStyle: isIndex ? LineStyle.Dashed : LineStyle.Solid,
          });
        } else {
          series.applyOptions({
            color: stockInfo.color,
            lineWidth: isIndex ? 2 : 2,
            lineStyle: isIndex ? LineStyle.Dashed : LineStyle.Solid,
          });
        }
      });
    });
  }, []);

  const updateRightAxisLabels = useCallback((slotIdx = 0) => {
    const slot = slotRefs.current[slotIdx];
    const container = getSlotContainer(slotIdx);
    if (!slot || !slot.chart || !container) return;
    const containerHeight = container.clientHeight;
    const infoList = slot.infoList;
    const lastValues = slot.lastValues;

    const labels = [];
    slot.series.forEach((series, idx) => {
      const stockInfo = infoList[idx];
      const lastValue = lastValues[idx];
      if (!stockInfo || lastValue == null) return;
      const y = series.priceToCoordinate(lastValue);
      if (y == null) return;
      const change = lastValue;
      const minuteChange = slot.minuteDelta[idx];
      const fundRaw = mainFundMapRef.current[stockInfo.code];
      const fundNum = (fundRaw !== undefined && fundRaw !== null) ? Number(fundRaw) : NaN;
      const fundStr = Number.isNaN(fundNum) ? null : `${fundNum > 0 ? '+' : ''}${fundNum}亿`;
      const fundClass = Number.isNaN(fundNum) ? 'neutral' : (fundNum > 0 ? 'up' : fundNum < 0 ? 'down' : 'neutral');
      labels.push({
        key: stockInfo.code,
        name: stockInfo.stockName,
        color: stockInfo.color,
        isImportant: importantCodesRef.current.has(stockInfo.code),
        change,
        minuteChange,
        rank: null,
        changeStr: `${change > 0 ? '+' : ''}${change.toFixed(2)}%`,
        changeClass: change > 0 ? 'up' : change < 0 ? 'down' : 'neutral',
        fundStr,
        fundClass,
        y,
      });
    });

    // 赔率胜率均衡线 label：仅当个股最大涨幅 >= 3% 时展示，固定在 5% 对应纵坐标
    let equilibriumLabel = null;
    const equilibriumY = slot.showEquilibrium && slot.series[0]
      ? slot.series[0].priceToCoordinate(EQUILIBRIUM_CHANGE)
      : null;
    if (equilibriumY != null) {
      equilibriumLabel = {
        key: EQUILIBRIUM_LABEL_KEY,
        name: EQUILIBRIUM_LABEL_NAME,
        color: EQUILIBRIUM_LINE_COLOR,
        isEquilibrium: true,
        y: equilibriumY,
      };
    }

    // 按纵向位置排序并处理重叠
    labels.sort((a, b) => a.y - b.y);
    const allLabels = equilibriumLabel ? [...labels, equilibriumLabel] : labels;
    allLabels.sort((a, b) => a.y - b.y);
    const minGap = 18;
    if (equilibriumLabel) {
      const equilibriumIdx = allLabels.findIndex(l => l.isEquilibrium);
      for (let i = equilibriumIdx + 1; i < allLabels.length; i++) {
        if (allLabels[i].y - allLabels[i - 1].y < minGap) {
          allLabels[i].y = allLabels[i - 1].y + minGap;
        }
      }
      for (let i = equilibriumIdx - 1; i >= 0; i--) {
        if (allLabels[i + 1].y - allLabels[i].y < minGap) {
          allLabels[i].y = allLabels[i + 1].y - minGap;
        }
      }
    } else {
      for (let i = 1; i < allLabels.length; i++) {
        if (allLabels[i].y - allLabels[i - 1].y < minGap) {
          allLabels[i].y = allLabels[i - 1].y + minGap;
        }
      }
    }
    allLabels.forEach(label => {
      label.y = Math.max(10, Math.min(containerHeight - 10, label.y));
    });

    const visibleLabels = allLabels.filter(i => i.isEquilibrium || (i.name !== '科创指数' && i.name !== '创业板指数'));
    // 统计过去一分钟内涨幅最高的前三名股票，标注 1/2/3 序号
    visibleLabels
      .filter(l => !l.isEquilibrium && l.minuteChange != null && l.minuteChange > 0)
      .sort((a, b) => b.minuteChange - a.minuteChange)
      .slice(0, 3)
      .forEach((lbl, idx) => {
        lbl.rank = idx + 1;
      });
    setSlotLabels((prev) => {
      const next = [...prev];
      next[slotIdx] = visibleLabels;
      return next;
    });
  }, [getSlotContainer]);

  // 刷新所有已渲染槽位的右侧坐标轴标签
  const updateAllAxisLabels = useCallback(() => {
    slotRefs.current.forEach((slot, idx) => {
      if (slot.chart && getSlotContainer(idx)) updateRightAxisLabels(idx);
    });
  }, [getSlotContainer, updateRightAxisLabels]);

  useEffect(() => {
    axios
      .get(`/get_all_stock_data`)
      .then((res) => {
        const importantCodes = new Set();
        (res.data || []).forEach((s) => {
          if (s.code && s.isImportant) importantCodes.add(s.code);
        });
        importantCodesRef.current = importantCodes;
        requestAnimationFrame(() => updateAllAxisLabels());
      })
      .catch((error) => console.error('获取自选股重点标记失败:', error));
  }, [updateAllAxisLabels]);

  // 主力资金净流入：交易时段轮询，用于右侧标签展示
  const fetchMainFund = useCallback(() => {
    beginTimelineRefresh();
    axios
      .get(`/get_watchlist_main_fund`)
      .then((res) => {
        const map = {};
        (res.data || []).forEach((item) => {
          if (item && item.code) map[item.code] = item.mainFund;
        });
        mainFundMapRef.current = map;
        requestAnimationFrame(() => updateAllAxisLabels());
      })
      .catch((error) => console.error('获取主力资金净流入失败:', error))
      .finally(() => endTimelineRefresh());
  }, [beginTimelineRefresh, endTimelineRefresh, updateAllAxisLabels]);

  useEffect(() => {
    if (!isActive) return undefined;
    fetchMainFund();
    const timer = window.setInterval(() => {
      const now = new Date();
      const hour = now.getHours();
      const minute = now.getMinutes();
      // 非交易日（周末/节假日，以交易日历为准）与交易日的非交易时间不发请求
      if (!isTradingDay(now)) return;
      if (hour < 9 || (hour === 9 && minute < 25) || hour >= 15) return;
      fetchMainFund();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [isActive, fetchMainFund]);

  useEffect(() => {
    if (!embedded && visible) {
      const initial = includeDefaultIndex
        ? buildInitialStocks(stocks || [])
        : (stocks || []).filter(s => !INDEX_CODE_SET.has(s.code));
      setCurrentStocks(initial);
      setShowBatchPanel(false);
      setSelectedNewStocks({});
      setPanelSearch('');
      setStockInfoList(buildFallbackInfoList(initial));
    }
  }, [embedded, visible, stocks, includeDefaultIndex]);

  useEffect(() => {
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(currentStocks));
    } catch (error) {
      console.error('写入叠加分时本地缓存失败:', error);
    }
  }, [storageKey, currentStocks]);

  useEffect(() => {
    if (replayMode) return undefined;
    if (!isActive && !embedded) return undefined;
    if (currentStocks.length === 0) {
      setStockInfoList([]);
      setLoading(false);
      return undefined;
    }

    setStockInfoList(buildFallbackInfoList(currentStocks));
    fetchTimeLineData(currentStocks);
    const timer = window.setInterval(() => {
      const now = new Date();
      const hour = now.getHours();
      const minute = now.getMinutes();
      // 非交易日（周末/节假日，以交易日历为准）与交易日的非交易时间不发请求
      if (!isTradingDay(now)) return;
      if (hour < 9 || (hour === 9 && minute < 15) || hour >= 15) return;
      fetchTimeLineData(currentStocks);
    }, 3000);

    return () => {
      window.clearInterval(timer);
    };
  }, [currentStocks, isActive, embedded]);

  useEffect(() => {
    if (!externalAddStock?.code) return;
    // 右键 / 增量添加直接加入当前叠加分时
    setCurrentStocks((prev) => mergeUniqueStocks(prev, [externalAddStock]));
  }, [externalAddStock]);

  useEffect(() => {
    if (!chartData) return;
    // chartReloadVersion 变化（弹窗开合/标签折叠/轴缩放切换/上下分组切换）时强制整体重建，
    // 其余情况（3s 轮询）由 updateChart 内部判断，默认走增量更新
    const force = chartReloadVersionRef.current !== chartReloadVersion;
    chartReloadVersionRef.current = chartReloadVersion;
    updateChart(chartData, force);
  }, [chartData, chartReloadVersion]);

  useEffect(() => {
    if (!replayMode) return;
    if (!replayStocks || replayStocks.length === 0) {
      setChartData(null);
      setStockInfoList([]);
      setCurrentStocks([]);
      return;
    }
    const selectedCodes = readReplayOverlayCodes();
    const filtered = replayStocks.filter(s => selectedCodes.includes(s.code));
    if (filtered.length === 0) {
      setChartData(null);
      setStockInfoList([]);
      setCurrentStocks([]);
      return;
    }
    setCurrentStocks(filtered.map(s => ({ code: s.code, stockName: s.stockName })));
    // 预拉取叠加股票与基准指数的分钟级分时（每日期每代码仅拉一次，命中缓存后抗分歧分数按分钟精度重算）
    if (replayDate) {
      ensureReplayMinuteTlineByDate([...new Set([...filtered.map(s => s.code), ...INDEX_CODE_SET])], replayDate);
    }
    const currentMinute = replayCurrentTimeKey
      ? parseInt(String(replayCurrentTimeKey).padStart(6, '0').substring(0, 4))
      : 9999;
    const alignedLines = filtered.map((s) => {
      return (s.tlinePoints || [])
        .filter(p => p.minute != null && p.minute <= currentMinute)
        .sort((a, b) => a.minute - b.minute)
        .map(p => ({ minute: p.minute, change: p.change }));
    });
    // 当前价与开盘价（分时首分钟成交价）对比，供「上下分组」拆分
    const aboveOpenList = filtered.map((s) => {
      const points = (s.tlinePoints || [])
        .filter(p => p.minute != null && p.minute <= currentMinute)
        .sort((a, b) => a.minute - b.minute);
      return isAboveOpenPrice(points[0]?.lastPx, points[points.length - 1]?.lastPx);
    });
    // 基准指数分时序列（实时抗分歧指数计算用）
    const indexSeriesMap = new Map();
    replayStocks.forEach((s) => {
      if (INDEX_CODE_SET.has(s.code)) {
        indexSeriesMap.set(s.code, (s.tlinePoints || [])
          .filter(p => p.minute != null && p.minute <= currentMinute)
          .sort((a, b) => a.minute - b.minute));
      }
    });
    // 按涨幅从高到低排名分配颜色（每次回放推进动态重排）
    const rankColorList = buildColorsByChangeRank(
      alignedLines.map((line) => (line && line.length > 0 ? line[line.length - 1].change : 0))
    );
    const infoList = filtered.map((s, idx) => {
      const points = alignedLines[idx] || [];
      const finalChange = points.length > 0 ? points[points.length - 1].change : 0;
      const isIndex = INDEX_CODE_SET.has(s.code);
      let resilienceScore = isIndex ? 0 : null;
      let resilienceLabel = isIndex ? '基准指数' : '--';
      let resilienceColor = '#8c8c8c';
      let resilienceBg = '#fafafa';
      let benchmarkName = isIndex ? (s.stockName || s.code) : '--';
      if (!isIndex) {
        const benchmarkCode = String(s.code).startsWith('sh688') ? 'sh000688' : 'sz399006';
        // 优先用分钟级分时按回放当前分钟切片计算（出分早、随回放平滑更新），未拉到时回退桶级数据
        const stockMinutePoints = replayDate ? getReplayMinuteTlineByDate(s.code, replayDate) : null;
        const indexMinutePoints = replayDate ? getReplayMinuteTlineByDate(benchmarkCode, replayDate) : null;
        let score = null;
        if (Array.isArray(stockMinutePoints) && Array.isArray(indexMinutePoints)) {
          score = calculateReplayResilience(
            stockMinutePoints.filter(p => p.minute <= currentMinute),
            indexMinutePoints.filter(p => p.minute <= currentMinute),
            s.code
          );
        }
        if (score == null) {
          const indexPoints = indexSeriesMap.get(benchmarkCode);
          const fullStockPoints = (s.tlinePoints || [])
            .filter(p => p.minute != null && p.minute <= currentMinute)
            .sort((a, b) => a.minute - b.minute);
          score = calculateReplayResilience(fullStockPoints, indexPoints, s.code);
        }
        if (score != null) {
          const meta = getResilienceMeta(score);
          resilienceScore = score;
          resilienceLabel = meta.label;
          resilienceColor = meta.color;
          resilienceBg = meta.bg;
          benchmarkName = benchmarkCode === 'sh000688' ? '科创指数' : '创业板指数';
        }
      }
      return {
        code: s.code,
        stockName: s.stockName || s.code,
        color: rankColorList[idx],
        finalChange: finalChange != null ? Number(finalChange).toFixed(2) : '0.00',
        resilienceScore,
        resilienceLabel,
        resilienceColor,
        resilienceBg,
        benchmarkName,
      };
    });
    // 鼠标按住右侧 label 期间冻结回放图更新，松开后由 release 逻辑触发重算
    if (chartPausedRef.current) return;
    setStockInfoList(infoList);
    setChartData({ alignedLines, infoList, aboveOpenList });
  }, [replayMode, replayStocks, replayCurrentTimeKey, replayVersion, replayDate, minuteTlineVersion]);

  const fetchTimeLineData = useCallback(async (stocksToFetch = currentStocks) => {
    if (!stocksToFetch.length) {
      setStockInfoList([]);
      setLoading(false);
      return;
    }

    beginTimelineRefresh();
    const fetchId = ++fetchIdRef.current;
    const shouldShowLoading = !slotRefs.current.some((slot) => slot.series.length > 0);
    if (shouldShowLoading) {
      setLoading(true);
    }
    try {
      // 抗分歧指数计算依赖 sh000688/sz399006 指数分时，与 currentStocks 解耦：
      // currentStocks 已包含对应指数时复用其结果，否则一并放进批量请求
      const stockCodes = new Set(stocksToFetch.map(s => s.code));
      const extraIndexCodes = ['sh000688', 'sz399006'].filter(code => !stockCodes.has(code));
      // 所有股票合并为一次请求，由后端并行拉取后一次性返回
      const allCodes = Array.from(new Set([...stocksToFetch.map(s => s.code), ...extraIndexCodes]));

      const batchRes = await axios.get(`/get_stocks_tline`, {
        params: { codes: allCodes.join(',') },
      });

      if (fetchId !== fetchIdRef.current) return;

      const lineMap = batchRes.data?.data || {};
      const timeLineData = stocksToFetch.map((s) => lineMap[s.code] || { line: [] });
      const validData = timeLineData.filter((d) => d?.line && d.line.length > 0);

      if (validData.length === 0) {
        if (shouldShowLoading) {
          setStockInfoList(buildFallbackInfoList(stocksToFetch));
        }
        return;
      }

      const minLen = Math.min(...validData.map(d => d.line.length));
      if (minLen === 0) {
        if (shouldShowLoading) {
          setStockInfoList(buildFallbackInfoList(stocksToFetch));
        }
        return;
      }

      const alignedLines = timeLineData.map((data) => {
        const line = data?.line || [];
        return line.slice(0, minLen).map(item => ({
          minute: item.minute,
          change: parseFloat(item.change || 0)
        }));
      });

      // 当前价与开盘价（分时首分钟成交价）对比，供「上下分组」拆分
      const aboveOpenList = timeLineData.map((data) => {
        const line = data?.line || [];
        if (line.length === 0) return null;
        return isAboveOpenPrice(line[0]?.last_px, line[line.length - 1]?.last_px);
      });

      const resilienceMap = new Map(
        (batchRes.data?.resilience || []).map((item) => [item.code, item])
      );

      // 按涨幅从高到低排名分配颜色（每次轮询后动态重排，涨幅相近的股票取到相邻色相而非相近颜色）
      const rankColorList = buildColorsByChangeRank(stocksToFetch.map((s, idx) => {
        const line = alignedLines[idx];
        if (line && line.length > 0) return Number(line[line.length - 1].change || 0);
        return s.change != null ? Number(s.change) : NaN;
      }));

      const infoList = stocksToFetch.map((s, idx) => {
        const line = alignedLines[idx];
        const finalChange = line && line.length > 0
          ? (line[line.length - 1].change || 0).toFixed(2)
          : (s.change != null ? Number(s.change).toFixed(2) : '0.00');
        const resilience = resilienceMap.get(s.code);
        const isIndex = INDEX_CODE_SET.has(s.code);
        const hasValidResilience = resilience && !resilience.error && !isIndex;
        const meta = hasValidResilience
          ? getResilienceMeta(resilience.resilienceScore || 0)
          : { label: isIndex ? '基准指数' : '--', color: '#8c8c8c', bg: '#fafafa' };
        return {
          code: s.code,
          stockName: s.stockName || timeLineData[idx]?.stockName || s.code,
          color: rankColorList[idx],
          finalChange,
          resilienceScore: hasValidResilience ? resilience.resilienceScore : (isIndex ? 0 : null),
          resilienceLabel: resilience?.status || meta.label,
          resilienceColor: meta.color,
          resilienceBg: meta.bg,
          benchmarkName: resilience?.benchmarkName || (isIndex ? (s.stockName || s.code) : '--'),
        };
      });
      // 鼠标按住右侧 label 期间冻结分时图：轮询继续，但暂不应用新数据，避免 label 随涨幅变化乱跑
      if (chartPausedRef.current) return;
      setStockInfoList(infoList);
      setChartData({ alignedLines, infoList, aboveOpenList });

    } catch (error) {
      console.error('获取分时数据失败:', error);
      if (fetchId === fetchIdRef.current) {
        if (shouldShowLoading) {
          setStockInfoList(buildFallbackInfoList(stocksToFetch));
        }
      }
    } finally {
      endTimelineRefresh();
      if (fetchId === fetchIdRef.current && shouldShowLoading) setLoading(false);
    }
  }, [currentStocks, beginTimelineRefresh, endTimelineRefresh]);

  // 手动刷新：重新拉取当前叠加股票的分时数据并重绘图表，同时刷新主力资金
  // 刷新期间在组件内容上显示蒙层，避免重复点击
  const handleRefresh = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      await Promise.all([
        fetchMainFund(),
        fetchTimeLineData(currentStocks),
      ]);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [currentStocks, fetchMainFund, fetchTimeLineData]);

  // 按住右侧 label：高亮对应折线（效果同悬浮 tag），并冻结分时图更新，避免 label 随涨幅变化乱跑；松开后恢复
  const handleLabelMouseDown = (e, code) => {
    if (e.button !== 0) return;
    e.preventDefault(); // 防止按住拖动时选中文字
    let fired = false;
    const timer = window.setTimeout(() => {
      fired = true;
      chartPausedRef.current = true;
      hoveredCodeRef.current = code;
      setHoveredCode(code);
      applyHoverHighlight(code);
    }, 200);
    const release = () => {
      window.removeEventListener('mouseup', release);
      window.removeEventListener('blur', release);
      if (timer) window.clearTimeout(timer);
      if (!fired) return;
      chartPausedRef.current = false;
      hoveredCodeRef.current = null;
      setHoveredCode(null);
      applyHoverHighlight(null);
      // 松开后立即恢复正常刷新分时图数据
      if (replayMode) {
        setReplayVersion(v => v + 1);
      } else if (currentStocks.length > 0) {
        fetchTimeLineData();
      }
    };
    window.addEventListener('mouseup', release);
    window.addEventListener('blur', release);
  };

  // 坐标轴放大模式：右侧价格轴固定为各股票当前（最新分时点）涨幅的最小值~最大值，
  // 使涨幅相近的股票最大限度在可视区纵向展开；随每次轮询重算，历史高低点超出范围即被裁掉。
  // 全部涨幅相同时向两侧各扩 0.5%，避免 min===max 的无效区间
  const computeForcedPriceRange = (lines) => {
    if (!axisZoomInRef.current) return null;
    const lastChanges = lines
      .map(line => (line && line.length > 0 ? Number(line[line.length - 1].change) : null))
      .filter(v => v != null && Number.isFinite(v));
    if (lastChanges.length === 0) return null;
    const maxChange = Math.max(...lastChanges);
    const minChange = Math.min(...lastChanges);
    const pad = (maxChange - minChange) < 1e-9 ? 0.5 : 0;
    return { minValue: minChange - pad, maxValue: maxChange + pad };
  };

  // 完整重建图表（仅在必要时：首次创建、股票数量变化、弹窗/折叠/轴缩放/上下分组导致容器切换）。
  // 原实现每次轮询（3s）都 remove + createChart 整个图表并重新订阅事件，长时间盯盘会
  // 累积大量 canvas 内存与 GC 压力（Chrome 标签页内存可达 2GB），现改为默认增量更新
  const rebuildChart = (slotIdx, alignedLines, infoList) => {
    const slot = slotRefs.current[slotIdx];
    const container = getSlotContainer(slotIdx);
    if (!container) return;

    if (slot.chart) {
      try { slot.chart.remove(); } catch { /* noop */ }
      slot.chart = null;
    }
    slot.series = [];
    slot.equilibriumPriceLine = null;
    setSlotLabels((prev) => {
      const next = [...prev];
      next[slotIdx] = [];
      return next;
    });

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#6b7890',
        fontSize: 11,
      },
      width: container.clientWidth || 800,
      height: container.clientHeight || 400,
      grid: {
        vertLines: { color: 'rgba(157, 176, 207, 0.12)', style: LineStyle.Dotted },
        horzLines: { color: 'rgba(157, 176, 207, 0.12)', style: LineStyle.Dotted },
      },
      timeScale: {
        borderColor: '#D1D4DC',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time) => {
          if (typeof time === 'number') {
            return dayjs.unix(time).format('HH:mm');
          }
          return time;
        },
      },
      localization: {
        locale: 'zh-CN',
        timeFormatter: (time) => {
          if (typeof time === 'number') {
            return dayjs.unix(time).format('HH:mm');
          }
          return time;
        },
      },
      rightPriceScale: {
        borderColor: '#D1D4DC',
        autoScale: true,
        minimumWidth: 170,
        scaleMargins: {
          top: 0.1,
          bottom: 0.1,
        },
      },
      handleScroll: false,
      handleScale: false,
      crosshair: {
        mode: 1,
        vertLine: {
          width: 1,
          color: '#94a3b8',
          style: LineStyle.Dotted,
          labelBackgroundColor: '#1e293b',
          labelBorderColor: '#475569',
        },
        horzLine: {
          width: 1,
          color: '#94a3b8',
          style: LineStyle.Dotted,
          labelBackgroundColor: '#1e293b',
          labelBorderColor: '#475569',
        },
      },
    });

    slot.chart = chart;

    alignedLines.forEach((line, idx) => {
      const stockInfo = infoList[idx];
      const isIndex = stockInfo && INDEX_CODE_SET.has(stockInfo.code);
      const lineSeries = chart.addLineSeries({
        color: stockInfo ? stockInfo.color : '#888888',
        lineWidth: 2,
        lineStyle: isIndex ? LineStyle.Dashed : LineStyle.Solid,
        priceFormat: {
          type: 'custom',
          formatter: (value) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`,
        },
        lastValueVisible: false,
        // 坐标轴范围：坐标轴放大模式返回固定范围；展示均衡线时把 5% 纳入范围，
        // 保证红线与右侧 label 可见，不展示时保持默认缩放
        autoscaleInfoProvider: (original) => {
          const baseRange = slot.forcedPriceRange
            ? { priceRange: { ...slot.forcedPriceRange } }
            : original();
          if (!baseRange || !baseRange.priceRange) return baseRange;
          if (!slot.showEquilibrium) return baseRange;
          return {
            ...baseRange,
            priceRange: {
              minValue: Math.min(baseRange.priceRange.minValue, EQUILIBRIUM_CHANGE),
              maxValue: Math.max(baseRange.priceRange.maxValue, EQUILIBRIUM_CHANGE),
            },
          };
        },
      });

      lineSeries.setData(formatSeriesData(line));
      slot.series.push(lineSeries);
    });

    // 5% 赔率胜率均衡线：仅个股最大涨幅 >= 3% 时显示
    if (slot.series.length > 0) {
      slot.equilibriumPriceLine = slot.series[0].createPriceLine({
        price: EQUILIBRIUM_CHANGE,
        color: EQUILIBRIUM_LINE_COLOR,
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        lineVisible: slot.showEquilibrium,
        axisLabelVisible: false,
        title: '',
      });
    }

    chart.timeScale().fitContent();

    chart.timeScale().applyOptions({
      fixLeftEdge: true,
      fixRightEdge: true,
      lockVisibleTimeRangeOnResize: true,
      rightOffset: 0,
    });

    // crosshair tooltip 每张图只挂一次（序列/信息经 slot 读取，增量更新后仍取最新值）
    attachCrosshairTooltip(chart, slotIdx);
  };

  // 将某只股票的分时序列格式化为 lightweight-charts 数据（时间排序 + 去重）
  const formatSeriesData = (line) => {
    const formatted = line.map(item => ({
      time: formatTimestamp(item.minute),
      value: item.change,
    }));
    formatted.sort((a, b) => a.time - b.time);
    const deduplicated = [];
    for (let i = 0; i < formatted.length; i++) {
      if (i === 0 || formatted[i].time !== formatted[i - 1].time) {
        deduplicated.push(formatted[i]);
      } else {
        deduplicated[deduplicated.length - 1] = formatted[i];
      }
    }
    return deduplicated;
  };

  // 给图表挂 crosshair tooltip（每张图只挂一次；序列/信息经 slot 读取，增量更新后仍取最新值）
  const attachCrosshairTooltip = (chart, slotIdx) => {
    const slot = slotRefs.current[slotIdx];
    const TOOLTIP_MARGIN = 15;
    chart.subscribeCrosshairMove(param => {
      const container = getSlotContainer(slotIdx);
      const tooltip = getSlotTooltip(slotIdx);
      if (
        !param.point ||
        !param.time ||
        !container ||
        !tooltip ||
        param.point.x < 0 ||
        param.point.x > container.clientWidth ||
        param.point.y < 0 ||
        param.point.y > container.clientHeight
      ) {
        if (tooltip) tooltip.style.display = 'none';
      } else {
        tooltip.style.display = 'block';
        const seriesData = [];

        slot.series.forEach((series, idx) => {
          const data = param.seriesData.get(series);
          if (data) {
            const stockInfo = slot.infoList[idx];
            seriesData.push({
              name: stockInfo.stockName,
              value: data.value,
              color: stockInfo.color,
            });
          }
        });

        const timeStr = typeof param.time === 'number' ? dayjs.unix(param.time).format('HH:mm') : param.time;
        let tooltipContent = `<div class="mtlm-lw-tooltip-header">${timeStr}</div>`;
        seriesData.forEach(item => {
          const sign = item.value > 0 ? '+' : '';
          tooltipContent += `
            <div class="mtlm-lw-tooltip-item">
              <span class="mtlm-lw-tooltip-dot" style="background: ${item.color}"></span>
              <span class="mtlm-lw-tooltip-name">${item.name}</span>
              <span class="mtlm-lw-tooltip-value" style="color: ${item.color}">${sign}${item.value.toFixed(2)}%</span>
            </div>
          `;
        });

        tooltip.innerHTML = tooltipContent;

        // 动态测量tooltip实际尺寸
        const tooltipWidth = tooltip.offsetWidth;
        const tooltipHeight = tooltip.offsetHeight;
        const containerWidth = container.clientWidth;
        const containerHeight = container.clientHeight;

        let x = param.point.x;
        let y = param.point.y;

        // 水平定位：默认右侧，靠近右边界时放左侧
        let left;
        if (x + TOOLTIP_MARGIN + tooltipWidth > containerWidth) {
          // 放鼠标左侧
          left = x - TOOLTIP_MARGIN - tooltipWidth;
        } else {
          // 放鼠标右侧
          left = x + TOOLTIP_MARGIN;
        }
        // 左边界兜底
        if (left < 0) left = 4;
        if (left + tooltipWidth > containerWidth) left = containerWidth - tooltipWidth - 4;

        // 垂直定位：默认偏上，靠近上/下边界时翻转
        let top = y - tooltipHeight / 2;
        if (top < 4) top = 4;
        if (top + tooltipHeight > containerHeight - 4) {
          top = containerHeight - tooltipHeight - 4;
        }

        tooltip.style.left = `${left}px`;
        tooltip.style.right = 'auto';
        tooltip.style.top = `${top}px`;
      }
    });
  };

  // 应用最新分时数据：默认增量更新（仅 setData + 颜色重排），force 或容器变化时整体重建
  const updateChart = (data, force = false) => {
    const slotDataList = buildSlotData(data, splitByOpen);

    slotRefs.current.forEach((slot, slotIdx) => {
      const slotData = slotDataList[slotIdx];
      if (!slotData) {
        // 该槽位未渲染（未开启上下分组）：释放可能残留的图表实例
        if (slot.chart) {
          try { slot.chart.remove(); } catch { /* noop */ }
          slot.chart = null;
        }
        slot.series = [];
        slot.infoList = [];
        slot.lastValues = [];
        slot.minuteDelta = [];
        slot.forcedPriceRange = null;
        slot.equilibriumPriceLine = null;
        slot.showEquilibrium = false;
        return;
      }
      const container = getSlotContainer(slotIdx);
      if (!container) return;

      const { lines, infoList } = slotData;
      // 保存当前 infoList 和各序列最新值，供右侧坐标轴标签计算使用
      slot.infoList = infoList;
      slot.lastValues = lines.map(line =>
        line && line.length > 0 ? line[line.length - 1].change : null
      );
      slot.minuteDelta = lines.map(line =>
        line && line.length >= 2 ? line[line.length - 1].change - line[line.length - 2].change : null
      );
      slot.forcedPriceRange = computeForcedPriceRange(lines);
      slot.showEquilibrium = slot.lastValues.some(v => v != null && Number.isFinite(Number(v)) && Number(v) >= EQUILIBRIUM_VISIBLE_THRESHOLD);

      // 容器为空说明图表随 renderBody 在卡片/弹窗间迁移后 React 换了新容器节点，需要重建
      const containerIsEmpty = container.childElementCount === 0;
      const needRebuild = force
        || containerIsEmpty
        || !slot.chart
        || slot.series.length !== lines.length;

      if (needRebuild) {
        rebuildChart(slotIdx, lines, infoList);
      } else {
        // 增量更新：仅刷新颜色（按涨幅排名动态重排）与数据，不重建图表实例
        slot.series.forEach((series, idx) => {
          const stockInfo = infoList[idx];
          if (stockInfo) {
            series.applyOptions({ color: stockInfo.color });
          }
          series.setData(formatSeriesData(lines[idx] || []));
        });
        if (slot.equilibriumPriceLine) {
          slot.equilibriumPriceLine.applyOptions({ lineVisible: slot.showEquilibrium });
        }
        slot.chart.timeScale().fitContent();
      }
    });

    // 恢复悬浮高亮状态（增量刷新会重置颜色，需在其后重新应用）
    if (hoveredCodeRef.current) {
      applyHoverHighlight(hoveredCodeRef.current);
    }

    requestAnimationFrame(() => updateAllAxisLabels());
  };

  // 容器尺寸变化：更新图表宽高并重算右侧标签（窗口缩放、批量面板展开/收起、上下分组都会触发）
  useEffect(() => {
    const handleResize = () => {
      slotRefs.current.forEach((slot, slotIdx) => {
        const container = getSlotContainer(slotIdx);
        if (slot.chart && container) {
          slot.chart.applyOptions({
            width: container.clientWidth,
            height: container.clientHeight,
          });
          requestAnimationFrame(() => updateRightAxisLabels(slotIdx));
        }
      });
    };
    window.addEventListener('resize', handleResize);
    const observer = new ResizeObserver(handleResize);
    [0, 1].forEach((slotIdx) => {
      const container = getSlotContainer(slotIdx);
      if (container) observer.observe(container);
    });
    return () => {
      window.removeEventListener('resize', handleResize);
      observer.disconnect();
    };
  }, [getSlotContainer, updateRightAxisLabels, splitByOpen]);

  // 组件卸载：移除图表实例，释放 canvas 内存
  useEffect(() => {
    const slots = slotRefs.current;
    return () => {
      slots.forEach((slot) => {
        if (slot.chart) {
          try { slot.chart.remove(); } catch { /* noop */ }
          slot.chart = null;
        }
        slot.series = [];
      });
    };
  }, []);

  const fetchWatchlist = async () => {
    setWatchlistLoading(true);
    try {
      const res = await axios.get(`/get_all_stock_data`);
      const stocks = includeDefaultIndex
        ? mergeUniqueStocks(DEFAULT_INDEX_STOCKS, res.data || [])
        : (res.data || []).filter(s => !INDEX_CODE_SET.has(s.code));
      setWatchlist(stocks);
    } catch (error) {
      console.error('获取自选股列表失败:', error);
    } finally {
      setWatchlistLoading(false);
    }
  };

  const handleToggleBatchPanel = () => {
    if (!showBatchPanel) {
      if (replayMode) {
        const stocks = replayStocks
          ? (includeDefaultIndex
              ? mergeUniqueStocks(DEFAULT_INDEX_STOCKS, replayStocks.map(s => ({ code: s.code, stockName: s.stockName })))
              : replayStocks.map(s => ({ code: s.code, stockName: s.stockName })).filter(s => !INDEX_CODE_SET.has(s.code)))
          : (includeDefaultIndex ? [...DEFAULT_INDEX_STOCKS] : []);
        setWatchlist(stocks);
        setWatchlistLoading(false);
      } else {
        fetchWatchlist();
      }
    }
    const nextShowBatchPanel = !showBatchPanel;
    setShowBatchPanel(nextShowBatchPanel);
    // 通知外部（盯盘页）批量添加侧边栏的展开状态：展开时收起旁边模块，让分时图占满整行
    onBatchPanelChange?.(nextShowBatchPanel);
  };

  const filteredWatchlist = panelSearch
    ? watchlist.filter(s => {
        const q = panelSearch.toLowerCase();
        const localHit =
          (s.stockName || '').toLowerCase().includes(q) ||
          (s.code || '').toLowerCase().includes(q);
        // 用户把自选股名称写了错字/形近字时，由同花顺 /search_stock 接口纠正后把对应自选股一并捞回
        const remoteHit = watchlistCorrectedCodeSet.has(s.code);
        return localHit || remoteHit;
      })
    : watchlist;

  // 批量添加面板远程搜索：输入关键词后调用 /search_stock，把非自选股一并纳入可选项。
  // 回放模式下图表仅取回放数据集内的股票，搜索到的外部股票无法出图，故回放模式不启用该兜底。
  const remoteQuery = showBatchPanel && !replayMode ? panelSearch.trim() : '';

  useEffect(() => {
    if (!remoteQuery) {
      setWatchlistCorrectedCodeSet(prev => (prev.size === 0 ? prev : new Set()));
      return undefined;
    }
    // 本地子串能命中时不需要纠错兜底
    const localHit = watchlist.some(s =>
      (s.stockName || '').toLowerCase().includes(remoteQuery.toLowerCase()) ||
      (s.code || '').toLowerCase().includes(remoteQuery.toLowerCase())
    );
    if (localHit) {
      setWatchlistCorrectedCodeSet(prev => (prev.size === 0 ? prev : new Set()));
      return undefined;
    }
    const seq = ++remoteSearchSeqRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const res = await axios.get(`/search_stock`, { params: { query: remoteQuery } });
        if (seq !== remoteSearchSeqRef.current) return;
        const remoteList = res.data?.data || [];
        const watchlistCodeSet = new Set(watchlist.map(s => s.code));
        const correctedCodes = new Set(
          remoteList.filter(r => watchlistCodeSet.has(r.code)).map(r => r.code)
        );
        setWatchlistCorrectedCodeSet(correctedCodes);
        setRemoteResults({ query: remoteQuery, list: remoteList });
      } catch (error) {
        console.error('搜索股票失败:', error);
        if (seq === remoteSearchSeqRef.current) setRemoteResults({ query: remoteQuery, list: [] });
      } finally {
        if (seq === remoteSearchSeqRef.current) setRemoteSearching(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      remoteSearchSeqRef.current += 1; // 查询词已变，作废在途请求
    };
  }, [remoteQuery]);

  // 面板展示列表 = 命中搜索词的自选股 + 搜索接口返回的非自选股（去重后标记「非自选」）
  // 结果与查询词配对，避免上一个查询词的结果在新查询返回前短暂串显
  const remoteList = remoteQuery && remoteResults.query === remoteQuery ? remoteResults.list : [];
  const watchlistCodeSet = new Set(watchlist.map(s => s.code));
  const remoteSearchStocks = remoteList
    .filter(s => !watchlistCodeSet.has(s.code))
    .map(s => ({ code: s.code, stockName: s.name || s.code, isSearchResult: true }));
  const panelStocks = [...filteredWatchlist, ...remoteSearchStocks];
  const selectedNewCount = Object.keys(selectedNewStocks).length;

  const closeBatchPanel = () => {
    setShowBatchPanel(false);
    onBatchPanelChange?.(false);
  };

  const handleConfirmBatchAdd = () => {
    const selectedStocks = Object.values(selectedNewStocks);
    if (replayMode) {
      const current = readReplayOverlayCodes();
      const newCodes = [...new Set([...current, ...selectedStocks.map(s => s.code)])];
      writeReplayOverlayCodes(newCodes);
      setSelectedNewStocks({});
      closeBatchPanel();
      setReplayVersion(v => v + 1);
      return;
    }
    const newStocks = selectedStocks
      .filter(s => !currentStocks.some(c => c.code === s.code))
      .map(s => (s.isSearchResult
        ? { code: s.code, stockName: s.stockName }
        : { code: s.code, stockName: s.stockName, change: s.change }));
    if (newStocks.length > 0) {
      setCurrentStocks(prev => [...prev, ...newStocks]);
    }
    setSelectedNewStocks({});
    closeBatchPanel();
  };

  const handleRemoveStock = (code) => {
    hoveredCodeRef.current = null;
    setHoveredCode(null);
    if (replayMode) {
      const remaining = readReplayOverlayCodes().filter(c => c !== code);
      writeReplayOverlayCodes(remaining);
      setReplayVersion(v => v + 1);
      return;
    }
    setCurrentStocks(prev => prev.filter(s => s.code !== code));
  };

  const getChangeClass = (value) => {
    const num = parseFloat(value);
    if (num > 0) return 'up';
    if (num < 0) return 'down';
    return 'neutral';
  };

  // 各槽位当前应展示的分时数据（上下分组开启时拆成上下两组）
  const slotDataList = useMemo(
    () => (chartData ? buildSlotData(chartData, splitByOpen) : [null, null]),
    [chartData, splitByOpen]
  );

  // 自适应高度（增高第三态）：统计所有选中股票全部分时点的最低涨幅与最高涨幅（含 5% 均衡线），
  // 结合涨幅区间（每 1% 给 30px 纵向空间）和股票数量（右侧标签最小间距 18px + 上下留白）计算容器高度，
  // 保证所有股票曲线与右侧标签都能完整展示，底部不会因标签挤压被遮挡
  const adaptiveHeight = useMemo(() => {
    if (!chartData?.alignedLines?.length) return 430;
    const calcGroupHeight = (lines) => {
      let minC = Infinity;
      let maxC = -Infinity;
      (lines || []).forEach((line) => {
        (line || []).forEach((p) => {
          const v = Number(p?.change);
          if (Number.isFinite(v)) {
            if (v < minC) minC = v;
            if (v > maxC) maxC = v;
          }
        });
      });
      if (!Number.isFinite(minC)) return 430;
      const showEq = maxC >= EQUILIBRIUM_VISIBLE_THRESHOLD;
      if (showEq) maxC = Math.max(maxC, EQUILIBRIUM_CHANGE);
      const range = Math.max(maxC - minC, 1);
      const labelCount = (lines?.length || 0) + (showEq ? 1 : 0);
      const labelNeed = Math.max(0, labelCount - 1) * 18 + 60;
      const rangeNeed = range * 30 + 80;
      return Math.ceil(Math.max(430, labelNeed, rangeNeed));
    };
    if (!splitByOpen) return calcGroupHeight(chartData.alignedLines);
    const upLines = [];
    const downLines = [];
    chartData.alignedLines.forEach((line, idx) => {
      (chartData.aboveOpenList?.[idx] === true ? upLines : downLines).push(line);
    });
    return Math.max(620, Math.max(calcGroupHeight(upLines), calcGroupHeight(downLines)) * 2 + 8);
  }, [chartData, splitByOpen]);

  // 单个分时图槽位：图表容器 + crosshair tooltip + 右侧坐标轴标签 + 加载/空数据占位
  const renderChartBlock = (slotIdx) => {
    const slotData = slotDataList[slotIdx];
    const isSlotEmpty = !slotData || slotData.infoList.length === 0;
    return (
      <div className="mtlm-chart-block">
        {splitByOpen && (
          <div className={`mtlm-chart-block-title ${slotIdx === 0 ? 'up' : 'down'}`}>
            {slotIdx === 0 ? '高于开盘价' : '低于开盘价'}
            <span className="mtlm-chart-block-count">{slotData ? slotData.infoList.length : 0}</span>
          </div>
        )}
        <div className="mtlm-lw-chart-container">
          <div ref={slotIdx === 0 ? containerRefTop : containerRefBottom} className="mtlm-lw-chart" />
          <div ref={slotIdx === 0 ? tooltipRefTop : tooltipRefBottom} className="mtlm-lw-tooltip" />
          <div className="mtlm-right-axis-labels">
            {slotLabels[slotIdx].map(label => (
              label.isEquilibrium ? (
                <div
                  key={label.key}
                  className="mtlm-right-label label-equilibrium"
                  style={{ top: `${label.y}px`, borderColor: label.color }}
                >
                  <span className="mtlm-right-label-name" style={{ color: '#ffffff' }}>
                    {label.name}
                  </span>
                </div>
              ) : (
                <div
                  key={label.key}
                  className={`mtlm-right-label ${label.isImportant ? 'label-important' : ''} ${hoveredCode && hoveredCode !== label.key ? 'label-dimmed' : ''} ${hoveredCode === label.key ? 'label-highlighted' : ''}`}
                  style={{ top: `${label.y}px`, borderColor: label.color }}
                  onMouseDown={(e) => handleLabelMouseDown(e, label.key)}
                  onDoubleClick={() => onStockClick({
                    code: label.key,
                    stockName: label.name,
                    name: label.name,
                    change: label.changeStr,
                  })}
                >
                  <span className="mtlm-right-label-name" style={label.isImportant ? { color: '#ffffff', background: label.color } : { color: label.color }}>
                    {label.rank && <span className={`mtlm-right-label-rank rank-${label.rank}`}>{label.rank}</span>}
                    {label.name.length > 4 ? label.name.slice(0, 4) : label.name}
                  </span>
                  <span className={`mtlm-right-label-change ${label.changeClass}`}>
                    {label.changeStr}
                  </span>
                  {label.fundStr && (
                    <span className={`mtlm-right-label-fund ${label.fundClass}`}>
                      {label.fundStr}
                    </span>
                  )}
                </div>
              )
            ))}
          </div>
        </div>
        {loading && (
          <div className="mtlm-loading">
            <Spin size="large" tip="加载中..." />
          </div>
        )}
        {!loading && isSlotEmpty && (
          <div className="mtlm-empty">
            暂无分时数据
          </div>
        )}
      </div>
    );
  };

  const renderBody = (isFullscreen = false) => {
    const displayInfoList = hideIndexTags
      ? stockInfoList.filter((item) => !INDEX_CODE_SET.has(item.code))
      : stockInfoList;
    return (
    <div className="multi-stock-timeline-modal">
      {refreshing && (
        <div className="mtlm-refresh-mask">
          <Spin size="large" tip="刷新中..." />
        </div>
      )}
      <div className="mtlm-stock-tags-wrapper">
        {!tagsCollapsed && (
          <div className="mtlm-stock-tags">
            {displayInfoList.map((item) => (
          <div
            key={item.code}
            className={`mtlm-tag-item ${hoveredCode === item.code ? 'tag-highlighted' : ''} ${hoveredCode && hoveredCode !== item.code ? 'tag-dimmed' : ''}`}
            style={{ cursor: onStockClick ? 'pointer' : 'default' }}
            onMouseEnter={() => {
              hoveredCodeRef.current = item.code;
              setHoveredCode(item.code);
              applyHoverHighlight(item.code);
            }}
            onMouseLeave={() => {
              hoveredCodeRef.current = null;
              setHoveredCode(null);
              applyHoverHighlight(null);
            }}
            onClick={() => {
              if (clickTimerRef.current) {
                clearTimeout(clickTimerRef.current);
                clickTimerRef.current = null;
                return;
              }
              clickTimerRef.current = setTimeout(() => {
                clickTimerRef.current = null;
                if (onStockClick) {
                  onStockClick({
                    code: item.code,
                    stockName: item.stockName,
                    name: item.stockName,
                    change: item.finalChange,
                  });
                }
              }, 300);
            }}
            onDoubleClick={() => {
              if (clickTimerRef.current) {
                clearTimeout(clickTimerRef.current);
                clickTimerRef.current = null;
              }
              handleRemoveStock(item.code);
            }}
          >
            <span
              className="mtlm-tag-name"
              style={{ color: item.color }}
            >
              {item.stockName}
            </span>
            <span className={`mtlm-tag-change ${getChangeClass(item.finalChange)}`}>
              {parseFloat(item.finalChange) > 0 ? '+' : ''}{item.finalChange}%
            </span>
            </div>
        ))}
          </div>
        )}
      </div>

      <div className="mtlm-body">
        <div className="mtlm-chart-area">
          <div
            className={`mtlm-chart-inner ${tagsCollapsed ? 'collapsed' : ''} ${isFullscreen ? 'fullscreen' : ''} ${splitByOpen ? 'split' : ''} ${heightMode === 'fixed' ? 'taller' : ''} ${heightMode === 'adaptive' ? 'adaptive' : ''}`}
            style={heightMode === 'adaptive' && !isFullscreen ? { '--mtlm-adaptive-h': `${adaptiveHeight}px` } : undefined}
          >
            {renderChartBlock(0)}
            {splitByOpen && renderChartBlock(1)}
          </div>
        </div>

        {showBatchPanel && (
          <div className="mtlm-panel">
            <div className="mtlm-panel-header">
              <div className="mtlm-panel-title">
                自选股列表
                <span className="mtlm-panel-count">{selectedNewCount}</span>
              </div>
              <div className="mtlm-panel-search">
                <Input
                  placeholder={replayMode ? '搜索股票名称或代码' : '搜索名称或代码，可添加非自选股'}
                  prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                  allowClear
                  size="small"
                  value={panelSearch}
                  onChange={(e) => setPanelSearch(e.target.value)}
                />
              </div>
            </div>
            <div className="mtlm-panel-body">
              {watchlistLoading ? (
                <div className="mtlm-panel-loading">
                  <Spin size="small" />
                </div>
              ) : panelStocks.length === 0 ? (
                remoteQuery && remoteSearching ? (
                  <div className="mtlm-panel-loading">
                    <Spin size="small" />
                  </div>
                ) : (
                  <div className="mtlm-panel-empty">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={panelSearch.trim() ? '无匹配股票' : '暂无股票'} />
                  </div>
                )
              ) : (
                panelStocks.map(s => {
                  const alreadyAdded = currentStocks.some(c => c.code === s.code);
                  const changeVal = s.change || 0;
                  return (
                    <div
                      key={s.code}
                      className={`mtlm-panel-item ${alreadyAdded ? 'mtlm-panel-item-disabled' : ''}`}
                    >
                      <div className="mtlm-panel-checkbox">
                        <Checkbox
                          checked={!!selectedNewStocks[s.code]}
                          disabled={alreadyAdded}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedNewStocks(prev => ({ ...prev, [s.code]: s }));
                            } else {
                              setSelectedNewStocks(prev => {
                                const next = { ...prev };
                                delete next[s.code];
                                return next;
                              });
                            }
                          }}
                        />
                      </div>
                      <span className="mtlm-panel-stock-name">{s.stockName || s.code}</span>
                      {alreadyAdded ? (
                        <Tag className="mtlm-panel-tag">已叠加</Tag>
                      ) : s.isSearchResult ? (
                        <Tag className="mtlm-panel-tag mtlm-panel-tag-remote">非自选</Tag>
                      ) : (
                        <span className={`mtlm-panel-change ${getChangeClass(changeVal)}`}>
                          {changeVal > 0 ? '+' : ''}{changeVal.toFixed(2)}%
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            <div className="mtlm-panel-footer">
              <Button
                size="small"
                className="mtlm-panel-btn"
                onClick={closeBatchPanel}
              >
                取消
              </Button>
              <Button
                size="small"
                type="primary"
                className="mtlm-panel-btn"
                disabled={selectedNewCount === 0}
                onClick={handleConfirmBatchAdd}
              >
                确定（{selectedNewCount}）
              </Button>
            </div>
          </div>
        )}</div>
      </div>
    );
  };

  // 放大查看弹窗：宽高各占屏幕 90%，分时图填满弹窗内容区
  // 注意 renderBody（含图表容器 ref）同一时间只能渲染一处：弹窗打开时渲染在弹窗内，卡片显示占位
  // 弹窗内容由 rc-motion 延迟挂载，打开动画结束后（容器已可见）再触发图表在新容器重建；
  // 关闭时在 onCancel 里立即触发图表移回卡片容器重建
  const handleCloseFullscreen = () => {
    setFullscreenOpen(false);
    setChartReloadVersion(v => v + 1);
  };
  const renderFullscreenModal = () => (
    <Modal
      title={
        <span>
          <FullscreenOutlined style={{ color: getThemeColor(), marginRight: '8px' }} />
          {title}（放大视图）
        </span>
      }
      open={fullscreenOpen}
      onCancel={handleCloseFullscreen}
      afterOpenChange={(open) => {
        if (open) setChartReloadVersion(v => v + 1);
      }}
      footer={null}
      width="90vw"
      centered
      zIndex={10000}
      styles={{ body: { height: 'calc(90vh - 56px)', padding: 12, overflow: 'hidden' } }}
    >
      <div className="mtlm-fullscreen-body">
        {fullscreenOpen && (
          curveTab === 'fund'
            ? <BlockMoneyCurve onRefreshingChange={setFundCurveRefreshing} />
            : curveTab === 'sector'
              ? <BlockChangeCurve onRefreshingChange={setBlockChangeCurveRefreshing} />
              : renderBody(true)
        )}
      </div>
    </Modal>
  );

  // tag 折叠按钮：放在「上下分组」按钮左侧
  const hasDisplayTags = hideIndexTags
    ? stockInfoList.some((item) => !INDEX_CODE_SET.has(item.code))
    : stockInfoList.length > 0;

  const renderTagsToggle = () => (
    hasDisplayTags && (
      <Button
        className="mtlm-tags-toggle-btn"
        icon={tagsCollapsed ? <CaretDownOutlined /> : <CaretUpOutlined />}
        title={tagsCollapsed ? '展开股票标签' : '折叠股票标签'}
        onClick={() => {
          setTagsCollapsed((v) => !v);
          // 折叠/展开后整体重建图表，避免展示样式异常
          setChartReloadVersion((v) => v + 1);
        }}
      />
    )
  );

  // 上下分组按钮：分时图拆成上下两张（上方高于开盘价、下方低于开盘价），容器高度 +170px；再点一次恢复
  const renderSplitToggle = () => (
    <Button
      className={`mtlm-split-btn${splitByOpen ? ' active' : ''}`}
      icon={<GroupOutlined />}
      title={splitByOpen
        ? '已开启上下分组（上方高于开盘价、下方低于开盘价），点击恢复单张分时图'
        : '上下分组：分时图拆成上下两张，上方为当前价高于开盘价的股票，下方为低于开盘价的股票'}
      onClick={() => {
        setSplitByOpen((v) => !v);
        // 切换后容器结构变化，整体重建图表
        setChartReloadVersion((v) => v + 1);
      }}
    >
      上下分组
    </Button>
  );

  // 增高按钮：重复点击循环切换三种模式（恢复原状 → 固定增高 → 自适应所有股票高度）
  const renderTallerToggle = () => {
    const titleMap = {
      normal: '当前恢复原状，点击增高到固定高度（与上下分组一致）',
      fixed: '已增高到固定高度，点击切换为自适应所有股票高度',
      adaptive: '自适应所有股票高度（按选中股票最低~最高涨幅自动撑高），点击恢复原状',
    };
    return (
      <Button
        className={`mtlm-taller-btn${heightMode !== 'normal' ? ' active' : ''}`}
        icon={<VerticalAlignTopOutlined />}
        title={titleMap[heightMode]}
        onClick={() => {
          setHeightMode((prev) => {
            const idx = HEIGHT_MODE_ORDER.indexOf(prev);
            return HEIGHT_MODE_ORDER[(idx + 1) % HEIGHT_MODE_ORDER.length];
          });
          // 切换后容器高度变化，整体重建图表
          setChartReloadVersion((v) => v + 1);
        }}
      >
        {heightMode === 'adaptive' ? '自适应' : '增高'}
      </Button>
    );
  };

  if (embedded) {
    return (
      <>
        <Card
          title={
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
              <span>
                <LineChartOutlined style={{ color: getThemeColor(), marginRight: '8px' }} />
                {title}
                <span style={{ fontSize: 13, color: 'red', fontWeight: 'bold' }}>&nbsp;{desc}</span>
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {enableFundCurve && (
                  <div
                    className="mtlm-curve-tabs"
                    role="tablist"
                    title="点击切换曲线视图，再次点击当前选中项返回叠加分时图"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={curveTab === 'fund'}
                      className={`mtlm-curve-tab${curveTab === 'fund' ? ' active' : ''}`}
                      onClick={() => handleCurveTabClick('fund')}
                    >
                      资金曲线
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={curveTab === 'sector'}
                      className={`mtlm-curve-tab${curveTab === 'sector' ? ' active' : ''}`}
                      onClick={() => handleCurveTabClick('sector')}
                    >
                      板块曲线
                    </button>
                  </div>
                )}
                <Button
                  icon={axisZoomIn ? <ZoomOutOutlined /> : <ZoomInOutlined />}
                  title={axisZoomIn
                    ? '坐标轴已放大（按当前涨幅范围展开，点击恢复自动缩放）'
                    : '坐标轴放大：Y轴范围固定为当前涨幅最小~最大，便于区分涨幅相近的股票'}
                  onClick={() => {
                    setAxisZoomIn((v) => {
                      localStorage.setItem('die_jia_fen_shi_guan_cha_axis_zoomin', Number(!v))
                      return !v;
                    });
                    // 切换后重建图表以应用/取消固定坐标轴范围
                    setChartReloadVersion((v) => v + 1);
                  }}
                  className={`mtlm-axis-zoom-btn${axisZoomIn ? ' active' : ''}`}
                />
                <Button
                  icon={<FullscreenOutlined />}
                  title="放大查看分时图"
                  onClick={() => setFullscreenOpen(true)}
                  className="mtlm-fullscreen-btn"
                />
                <Button
                  icon={<ReloadOutlined spin={
                    curveTab === 'fund'
                      ? fundCurveRefreshing
                      : curveTab === 'sector'
                        ? blockChangeCurveRefreshing
                        : timelineRefreshing
                  } />}
                  title={
                    curveTab === 'fund'
                      ? '刷新实时板块资金数据'
                      : curveTab === 'sector'
                        ? '刷新实时板块涨幅数据'
                        : '刷新全部叠加分时数据'
                  }
                  onClick={() => {
                    if (curveTab === 'fund') {
                      // 资金曲线模式下：刷新实时的板块资金数据
                      fundCurveRef.current?.refresh();
                    } else if (curveTab === 'sector') {
                      // 板块曲线模式下：刷新实时的板块涨幅数据
                      blockChangeCurveRef.current?.refresh();
                    } else {
                      handleRefresh();
                    }
                  }}
                  className="mtlm-refresh-btn"
                />
                {renderTagsToggle()}
                {renderSplitToggle()}
                {renderTallerToggle()}
                <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={handleToggleBatchPanel}
                      className="mtlm-add-btn"
                    >
                      {showBatchPanel ? '收起批量添加' : '批量添加'}
                </Button>
              </div>
            </div>
          }
          className={`monitor-card mtlm-embedded-card${compactHeader ? ' mtlm-compact-header' : ''}`}
          variant="borderless"
          bodyStyle={{ padding: '16px 20px' }}
        >
          {fullscreenOpen ? (
            <div className="mtlm-fullscreen-placeholder">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  curveTab === 'fund'
                    ? '板块资金图已在放大弹窗中显示，关闭弹窗后恢复'
                    : curveTab === 'sector'
                      ? '板块涨幅图已在放大弹窗中显示，关闭弹窗后恢复'
                      : '分时图已在放大弹窗中显示，关闭弹窗后恢复'
                }
              />
            </div>
          ) : curveTab === 'fund' ? (
            // 资金曲线模式：卡片体切换为板块资金趋势折线图（重新挂载即自动拉取最新数据）
            <BlockMoneyCurve ref={fundCurveRef} onRefreshingChange={setFundCurveRefreshing} />
          ) : curveTab === 'sector' ? (
            // 板块曲线模式：卡片体切换为板块涨幅合并视图折线（默认选中板块自动解析）
            <BlockChangeCurve ref={blockChangeCurveRef} onRefreshingChange={setBlockChangeCurveRefreshing} />
          ) : renderBody()}
        </Card>
        {renderFullscreenModal()}
      </>
    );
  }

  return (
    <>
      <Modal
        title={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
            <span><LineChartOutlined style={{ color: getThemeColor(), marginRight: '8px' }} />{title}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {renderTagsToggle()}
              {renderSplitToggle()}
              <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={handleToggleBatchPanel}
                    className="mtlm-add-btn"
                  >
                    {showBatchPanel ? '收起批量添加' : '批量添加'}
              </Button>
            </div>
          </div>
        }
        open={visible}
        onCancel={onCancel}
        footer={null}
        width={showBatchPanel ? 1200 : 950}
        centered
        bodyStyle={{ padding: '20px 24px', minHeight: '520px', background: 'linear-gradient(180deg, #f8fafc 0%, #ffffff 100%)' }}
        zIndex={10000}
      >
        {renderBody()}
      </Modal>
    </>
  );
};

export default MultiStockTimeLineModal;