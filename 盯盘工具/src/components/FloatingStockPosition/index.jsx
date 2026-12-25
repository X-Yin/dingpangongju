import { useState, useEffect, useCallback, useRef, memo } from 'react';
import { Button, Spin, Tooltip, Tag, Drawer, InputNumber, Select, Modal, DatePicker } from 'antd';
import { PlusOutlined, DeleteOutlined, FolderOpenOutlined, WarningOutlined, RadarChartOutlined, CheckCircleOutlined, CloseCircleOutlined, ThunderboltOutlined, ExperimentOutlined, ReloadOutlined, ClockCircleOutlined, DownOutlined, BookOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import dayjs from 'dayjs';
import { isTradingDay, isAfterMarketClose } from '../../utils/tradingDay';
import { local_ip } from '../../constant';
import StockKLineModal from '../StockKLineModal';
import StockFundFlowModal from '../StockFundFlowModal';
import BuyPointDiagnosisDrawer from '../FloatingBuyPointDiagnosis';
import { useStrategyMode } from '../../utils/strategyMode';
import { subscribeSellPointPush } from '../../utils/buyPointWs';
import './index.scss';
import toast from '../Toast';

// 首屏缓存：FloatingStockPosition 是全页最先展示的组件，刷新时持仓列表/涨幅/量能差先用
// 当日 localStorage 缓存秒出，接口返回后覆盖。仅当日缓存，避免跨日展示过期数据。
const POS_CACHE_KEY = 'fsp_positions_cache';
const CHANGE_CACHE_KEY = 'fsp_change_cache';
const VOLDIFF_CACHE_KEY = 'fsp_voldiff_cache';

const readTodayLocalCache = (key) => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const cached = JSON.parse(raw);
    if (!cached || cached.date !== dayjs().format('YYYYMMDD')) return null;
    return cached.value;
  } catch {
    return null;
  }
};
const writeLocalCache = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify({ date: dayjs().format('YYYYMMDD'), value, ts: Date.now() }));
  } catch { /* 忽略 */ }
};

const ALERT_THRESHOLD = 0.15;

// 统一卖点策略（2026-11-01 用户要求）：每笔持仓显式指定卖点诊断口径，取代原「顺/逆周期」下拉框。
//   该选择只决定卖点诊断走哪套规则；未设置时后端按当前全局策略模式回退。
const SELL_STRATEGY_OPTIONS = [
  { value: 'tech_attack', label: '科技进攻' },
  // 3日涨幅最大（2026-12-16 用户要求）：通用 7 条件卖点 + 盘中大跌强卖，不含快进快出强卖（与回测 highest_3d_gain 一致）
  { value: 'highest_3d_gain', label: '3日涨幅最大' },
  { value: 'extreme_win_pro', label: '极致胜率顺周期' },
  { value: 'extreme_win_reverse', label: '极致胜率逆周期' },
  { value: 'first_board_wash', label: '首板起爆' },
  { value: 'second_board_wash', label: '二板起爆' },
  // 冰点反弹（2026-11-28 用户要求）：通用卖点 + 低于成本价即卖（costLinePct=0）+ 禁用竞价低开自救
  { value: 'ice_rebound', label: '冰点反弹' },
  // 板块集体高潮5%（2026-12-25 用户要求）：通用卖点 + 盘中大跌强卖 + 跌破成本线 -2% 即卖（已禁用「连续三日抗分歧弱势」）+ 被套次日竞价低开 09:50 卖出
  { value: 'block_climax', label: '板块集体高潮' },
  // 游击战（2026-12-22 用户要求）：独立卖点集合——跌破成本线即卖 / 竞价低开即卖 / 竞价高开+盘中翻绿即卖 / 科技情绪指数 < -20 大盘退潮即卖
  { value: 'guerrilla', label: '游击战' },
];
const SELL_STRATEGY_LABELS = Object.fromEntries(SELL_STRATEGY_OPTIONS.map((o) => [o.value, o.label]));

const formatSignedPercent = (value) => {
  if (value === undefined || value === null || Number.isNaN(Number(value))) return '--';
  const num = Number(value);
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
};

const formatFundText = (value) => {
  if (value === undefined || value === null || Number.isNaN(Number(value))) return '--';
  const num = Number(value);
  return `${num > 0 ? '+' : ''}${num}亿`;
};

// 单笔持仓的卖点诊断：同一股票的不同仓位各自独立诊断（各自买入日期 / 成本线 / 仓位）。
// 每笔持仓以 id 区分，买入当日不诊断、次日起生效，按各笔自身买入日期判断。
const diagnosePositionSellPoint = async (stock, todayStr, mode) => {
  const base = {
    positionId: stock.id || stock.code,
    code: stock.code,
    stockName: stock.name,
    weight: stock.weight != null ? stock.weight : null,
    buyDate: stock.buyDate || null,
    buyTime: stock.buyTime || null,
    costPrice: stock.costPrice != null && Number.isFinite(Number(stock.costPrice)) ? Number(stock.costPrice) : null,
  };
  if (stock.buyDate === todayStr) {
    return { ...base, buyToday: true };
  }
  try {
    // mode='hot_money_extreme_win' 时后端返回「情绪游资-极致胜率」11 条龙头战法卖点（含⑪冲高回落 / ⑫开盘自救）；buyDate 供「持仓第 3 日未拉开 +10%」判定
    // mode 仅作为 sellStrategy 未设置时的回退口径；显式设置的 sellStrategy 优先生效
    const res = await axios.post(`/check_single_stock_sell_point`, {
      code: stock.code,
      costPrice: stock.costPrice,
      buyDate: stock.buyDate || null,
      mode,
      // 顺逆周期标记：旧口径回退用（sellStrategy 未设置时后端据此决定⑪⑫是否启用）
      cycle: stock.cycle || 'pro',
      // 统一卖点策略：科技进攻 / 极致胜率顺周期 / 极致胜率逆周期 / 首板起爆 / 二板起爆 / 冰点反弹 / 游击战（2026-11-01 用户要求）
      sellStrategy: stock.sellStrategy || null,
    });
    return { ...res.data, ...base };
  } catch (error) {
    return { ...base, error: '诊断失败' };
  }
};

// 卖出提示文案：卖出 xx 股票的 xx 仓位（在 xx 时间买入，成本线为 xx）
const buildSellHint = (result) => {
  const weightText = result.weight != null ? `${result.weight}%` : '半仓';
  const buyAt = result.buyDate ? (result.buyTime ? `${result.buyDate} ${result.buyTime}` : result.buyDate) : '--';
  const costText = result.costPrice != null ? result.costPrice.toFixed(2) : '--';
  return `建议卖出 ${result.stockName} ${weightText} 仓位（在 ${buyAt} 买入，成本线为 ${costText}）`;
};

// 卖点诊断结果排序：命中卖点的持仓置顶（同组内保持原顺序）
const sortSellResults = (list) => [...(list || [])].sort((a, b) => (b.isSell ? 1 : 0) - (a.isSell ? 1 : 0));

const FloatingStockPosition = () => {
  const navigate = useNavigate();
  const mode = useStrategyMode();
  // 统一卖点策略列（2026-11-01 用户要求）：始终展示，取代原顺/逆周期标记列
  const [sellStrategyUpdating, setSellStrategyUpdating] = useState({});
  // 首屏秒开：先用当日 localStorage 缓存渲染，接口返回后覆盖
  const [positions, setPositions] = useState(() => readTodayLocalCache(POS_CACHE_KEY) || []);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newStock, setNewStock] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [watchlistStocks, setWatchlistStocks] = useState([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [selectedStock, setSelectedStock] = useState(null);
  const [fundFlowVisible, setFundFlowVisible] = useState(false);
  const [fundFlowStock, setFundFlowStock] = useState(null);
  const [changeMap, setChangeMap] = useState(() => readTodayLocalCache(CHANGE_CACHE_KEY) || {});
  const changeMapRef = useRef(changeMap); // 与 changeMap 同步，用于「值未变化时跳过 setState + localStorage 写入」
  const [volumeDiffPercentMap, setVolumeDiffPercentMap] = useState(() => readTodayLocalCache(VOLDIFF_CACHE_KEY) || {});
  // 卖点诊断抽屉：抽屉内每个持仓股为一张大卡片，卡片内含该股的卖点诊断条件卡片
  const [sellDrawerOpen, setSellDrawerOpen] = useState(false);
  const [sellDrawerLoading, setSellDrawerLoading] = useState(false);
  const [sellDrawerResults, setSellDrawerResults] = useState([]);
  // 持仓成本线价格输入框本地值（key: 股票代码），失焦时保存
  const [costInputs, setCostInputs] = useState({});
  // 买入时间编辑弹窗（2026-11-28 用户要求）：点击某笔持仓的买入时间打开，可设置年月日时分，含「此刻」快捷按钮
  const [buyTimeModal, setBuyTimeModal] = useState(null); // 正在编辑的持仓 { id, name, code }
  const [buyTimeValue, setBuyTimeValue] = useState(null); // dayjs 对象
  const [buyTimeSaving, setBuyTimeSaving] = useState(false);
  const [buyPointDrawerOpen, setBuyPointDrawerOpen] = useState(false);
  const [pos, setPos] = useState({ x: 20, y: window.innerHeight - 320 });
  const dragRef = useRef({ dragging: false, moved: false, offsetX: 0, offsetY: 0, startX: 0, startY: 0 });
  const containerRef = useRef(null);
  const positionsRef = useRef([]);
  // 持仓数据刷新中：任一轮询/手动请求进行中时为 true，刷新按钮跟随转动，全部数据返回后恢复静止
  const [dataRefreshing, setDataRefreshing] = useState(false);
  const dataRefreshCountRef = useRef(0);

  // 持仓管理弹窗
  const [positionManageModalVisible, setPositionManageModalVisible] = useState(false);
  const [operationGuideCollapsed, setOperationGuideCollapsed] = useState(true);
  // 仓位下拉框本地值（key: 持仓 id），修改时提交后端
  const [weightInputs, setWeightInputs] = useState({});
  const [weightUpdating, setWeightUpdating] = useState({});

  // 仓位可选项：25% / 50% / 75% / 100%
  const POSITION_WEIGHT_OPTIONS = [25, 50, 75, 100];

  const openPositionManageModal = () => {
    // 自选股列表仅在点「添加持仓」时拉取，避免每次打开抽屉都请求全量股票数据拖慢打开速度
    setPositionManageModalVisible(true);
  };

  const fetchWatchlistStocks = async () => {
    try {
      const res = await axios.get(`/get_all_stock_data`);
      setWatchlistStocks(res.data || []);
    } catch (error) {
      console.error('获取自选股列表失败:', error);
    }
  };

  // 修改某笔持仓的仓位（25/50/75/100）
  const handleWeightChange = async (stock, weight) => {
    const key = stock.id || stock.code;
    const prev = stock.weight != null ? Number(stock.weight) : 50;
    if (Number(weight) === prev) return;
    setWeightInputs((prevMap) => ({ ...prevMap, [key]: weight }));
    setWeightUpdating((prevMap) => ({ ...prevMap, [key]: true }));
    try {
      const res = await axios.post(`/update_stock_position_weight`, { id: stock.id, weight });
      if (res.data.success) {
        toast.success(`${stock.name} 仓位已更新为 ${weight}%`);
      } else {
        toast.warning(res.data.message || '更新失败');
        setWeightInputs((prevMap) => ({ ...prevMap, [key]: prev }));
      }
    } catch (error) {
      console.error('更新仓位失败:', error);
      toast.error('更新失败');
      setWeightInputs((prevMap) => ({ ...prevMap, [key]: prev }));
    } finally {
      setWeightUpdating((prevMap) => {
        const next = { ...prevMap };
        delete next[key];
        return next;
      });
      await fetchPositions();
    }
  };

  // 修改某笔持仓的统一卖点策略（科技进攻 / 极致胜率顺周期 / 极致胜率逆周期 / 首板起爆 / 二板起爆 / 冰点反弹 / 游击战）
  //   sellStrategy=null（清空）时后端回退到当前全局策略模式
  const handleSellStrategyChange = async (stock, sellStrategy) => {
    const key = stock.id || stock.code;
    const prev = stock.sellStrategy || null;
    if ((sellStrategy || null) === prev) return;
    setSellStrategyUpdating((prevMap) => ({ ...prevMap, [key]: true }));
    try {
      const res = await axios.post(`/update_stock_position_sell_strategy`, { id: stock.id, sellStrategy });
      if (res.data.success) {
        toast.success(`${stock.name} 卖点策略已设为${SELL_STRATEGY_LABELS[sellStrategy] || '跟随模式'}`);
      } else {
        toast.warning(res.data.message || '更新失败');
      }
    } catch (error) {
      console.error('更新卖点策略失败:', error);
      toast.error('更新失败');
    } finally {
      setSellStrategyUpdating((prevMap) => {
        const next = { ...prevMap };
        delete next[key];
        return next;
      });
      await fetchPositions();
    }
  };

  // 持仓买入时间展示：买入日期 + 时分
  const formatBuyAt = (stock) => {
    if (!stock.buyDate) return '--';
    return stock.buyTime ? `${stock.buyDate} ${stock.buyTime}` : stock.buyDate;
  };

  // 打开买入时间编辑弹窗：以该笔持仓现有买入日期+时分回填（缺失/非法时回填当前时刻）
  const openBuyTimeModal = (stock) => {
    const parsed = stock.buyDate ? dayjs(`${stock.buyDate} ${stock.buyTime || '09:30'}`) : null;
    setBuyTimeValue(parsed && parsed.isValid() ? parsed : dayjs());
    setBuyTimeModal({ id: stock.id, name: stock.name, code: stock.code });
  };

  // 保存买入时间：后端按 YYYY-MM-DD + HH:mm 存储（买入时间决定卖点诊断何时生效：买入当日不诊断、次日起生效）
  const handleBuyTimeSave = async () => {
    if (!buyTimeModal || !buyTimeValue) return;
    setBuyTimeSaving(true);
    try {
      const res = await axios.post(`/update_stock_position_buy_time`, {
        id: buyTimeModal.id,
        buyDate: buyTimeValue.format('YYYY-MM-DD'),
        buyTime: buyTimeValue.format('HH:mm'),
      });
      if (res.data?.success) {
        toast.success(`${buyTimeModal.name} 买入时间已更新为 ${buyTimeValue.format('YYYY-MM-DD HH:mm')}`);
        setBuyTimeModal(null);
        await fetchPositions();
      } else {
        toast.warning(res.data?.message || '更新失败');
      }
    } catch (error) {
      console.error('更新买入时间失败:', error);
      toast.error(error.response?.data?.message || '更新失败');
    } finally {
      setBuyTimeSaving(false);
    }
  };

  const handleHeaderClick = () => {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    openPositionManageModal();
  };

  const handleHeaderMouseDown = (e) => {
    if (e.target.closest('.fsp-action-icon')) return;
    const box = e.currentTarget.parentElement.getBoundingClientRect();
    dragRef.current = {
      dragging: true,
      moved: false,
      offsetX: e.clientX - box.left,
      offsetY: e.clientY - box.top,
      startX: e.clientX,
      startY: e.clientY,
    };
    document.body.style.userSelect = 'none';
  };

  useEffect(() => {
    const handleMove = (e) => {
      if (!dragRef.current.dragging) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        dragRef.current.moved = true;
      }
      const x = e.clientX - dragRef.current.offsetX;
      const y = e.clientY - dragRef.current.offsetY;
      const maxX = window.innerWidth - 40;
      const maxY = window.innerHeight - 40;
      setPos({
        x: Math.max(0, Math.min(x, maxX)),
        y: Math.max(0, Math.min(y, maxY)),
      });
    };
    const handleUp = () => {
      if (dragRef.current.dragging) {
        dragRef.current.dragging = false;
        document.body.style.userSelect = '';
      }
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, []);

  // 刷新中计数：任一持仓数据请求开始 +1、结束 -1，归零后按钮恢复静止
  const beginDataRefresh = useCallback(() => {
    dataRefreshCountRef.current += 1;
    setDataRefreshing(true);
  }, []);
  const endDataRefresh = useCallback(() => {
    dataRefreshCountRef.current = Math.max(0, dataRefreshCountRef.current - 1);
    if (dataRefreshCountRef.current === 0) {
      setDataRefreshing(false);
    }
  }, []);

  const fetchPositions = useCallback(async () => {
    beginDataRefresh();
    try {
      setLoading(true);
      const res = await axios.get(`/get_stock_position`);
      const fresh = res.data || [];
      setPositions(fresh);
      writeLocalCache(POS_CACHE_KEY, fresh);
    } catch (error) {
      console.error('获取持仓失败:', error);
    } finally {
      setLoading(false);
      endDataRefresh();
    }
  }, [beginDataRefresh, endDataRefresh]);

  const fetchStockChanges = useCallback(async () => {
    const currentPositions = positionsRef.current;
    if (currentPositions.length === 0) return;
    beginDataRefresh();
    try {
      const results = await Promise.all(
        currentPositions.map(async (stock) => {
          try {
            const res = await axios.get(`/stock_tline_data`, {
              params: { code: stock.code },
            });
            const line = res.data?.line || [];
            const latest = line[line.length - 1];
            return {
              code: stock.code,
              change: latest ? latest.change : null,
            };
          } catch (error) {
            return { code: stock.code, change: null };
          }
        })
      );
      const newChangeMap = {};
      results.forEach((item) => {
        newChangeMap[item.code] = item.change;
      });
      // 涨幅值全部与上一轮相同时跳过 setState 与 localStorage 写入，
      // 避免每轮轮询都触发整个持仓面板重渲染 + 缓存序列化
      const prevMap = changeMapRef.current;
      const codes = Object.keys(newChangeMap);
      const changed = Object.keys(prevMap).length !== codes.length
        || codes.some((c) => prevMap[c] !== newChangeMap[c]);
      if (changed) {
        changeMapRef.current = newChangeMap;
        setChangeMap(newChangeMap);
        writeLocalCache(CHANGE_CACHE_KEY, newChangeMap);
      }
    } catch (error) {
      console.error('获取涨幅失败:', error);
    } finally {
      endDataRefresh();
    }
  }, [beginDataRefresh, endDataRefresh]);

  const fetchVolumeDiff = useCallback(async () => {
    if (positionsRef.current.length === 0) return;
    beginDataRefresh();
    try {
      const res = await axios.get(`/diff2_day_stock_tline`);
      const list = res.data || [];
      const map = {};
      list.forEach((item) => {
        if (item && item.code != null) {
          map[item.code] = item.volumeDiffPercent;
        }
      });
      setVolumeDiffPercentMap(map);
      writeLocalCache(VOLDIFF_CACHE_KEY, map);
    } catch (error) {
      console.error('获取量能差失败:', error);
    } finally {
      endDataRefresh();
    }
  }, [beginDataRefresh, endDataRefresh]);

  // 手动刷新：立刻重新拉取持仓列表、涨幅与量能差数据
  const handleRefreshPositionData = useCallback(() => {
    fetchPositions();
    fetchStockChanges();
    fetchVolumeDiff();
  }, [fetchPositions, fetchStockChanges, fetchVolumeDiff]);

  // 拉取全部持仓股的卖点诊断结果（抽屉内容数据）
  const fetchAllSellDiagnosis = async () => {
    const currentPositions = positionsRef.current;
    if (currentPositions.length === 0) {
      toast.warning('暂无持仓股票');
      return;
    }
    const todayStr = dayjs().format('YYYY-MM-DD');
    setSellDrawerLoading(true);
    setSellDrawerResults([]);
    try {
      // 每笔持仓各自独立诊断（同一股票的多笔仓位会分别产生一张卡片）
      const results = await Promise.all(
        currentPositions.map((stock) => diagnosePositionSellPoint(stock, todayStr, mode))
      );
      setSellDrawerResults(sortSellResults(results));
    } catch (error) {
      console.error('卖点诊断失败:', error);
      toast.error('卖点诊断失败');
    } finally {
      setSellDrawerLoading(false);
    }
  };

  // 卖点诊断：点击后打开抽屉，抽屉内每个持仓股为一张大卡片
  const handleSellDiagnosis = () => {
    setSellDrawerOpen(true);
    fetchAllSellDiagnosis();
  };

  // 回测诊断：跳转到个股诊断/回测诊断页面
  const handleBacktestDiagnosis = (code, name) => {
    navigate(`/stock_diagnosis?backtest=1&code=${encodeURIComponent(code)}&name=${encodeURIComponent(name)}&days=10&autoBacktest=1`);
  };

  // 14:50 自动把所有持仓加入回测并跳转的功能已下线（2026-11-28 用户要求先干掉）；
  // 回测诊断改为仅通过每笔持仓的「回测诊断」按钮手动触发

  useEffect(() => {
    positionsRef.current = positions;
    if (positions.length === 0) {
      changeMapRef.current = {};
      setChangeMap({});
      setVolumeDiffPercentMap({});
    } else {
      fetchStockChanges();
    }
  }, [positions]);

  useEffect(() => {
    fetchPositions();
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
    schedulePoll(fetchPositions, 30000);
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [fetchPositions]);

  useEffect(() => {
    fetchStockChanges();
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
    // 后端该接口带 5s TTL 缓存：5s 轮询每轮都能拿到一次新鲜值，更高频率只会拿到
    // 相同旧值，徒增请求量、setState 重渲染与 localStorage 写入（原为 1s 轮询）
    schedulePoll(fetchStockChanges, 5000);
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [fetchStockChanges]);

  useEffect(() => {
    fetchVolumeDiff();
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
    schedulePoll(fetchVolumeDiff, 5000);
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [fetchVolumeDiff]);

  // 买点诊断抽屉：不再随 WS 推送自动弹开（2026-10-21 用户调整）——命中提醒改由 App.jsx 全局诊断卡片
  //（GlobalDiagnosisAlert）弹出，抽屉仅通过 header 闪电图标手动打开，打开时自行拉取最新诊断数据。

  // 快进快出「资金净流入阈值动态调节」：阈值文案由后端买点诊断条件卡片随 buy_point WS 推送更新
  //（fund_inflow 检查标题/理由带动态阈值），此处无需单独展示（2026-10-21 用户调整：不在 header 展示阈值）

  // 卖点诊断：由后端 WebSocket 集中推送（每 10s 一次），前端不再轮询
  //   - 每条消息更新抽屉内诊断数据（命中卖点的持仓置顶展示），抽屉打开即有最新数据
  //   - 不再自动弹开（2026-10-21 用户调整）：命中提醒改由 App.jsx 全局诊断卡片弹出，
  //     抽屉仅通过 header 雷达图标 / 持仓管理卖点分析图标手动打开
  useEffect(() => {
    const unsubscribe = subscribeSellPointPush((msg) => {
      const results = msg?.data?.results;
      if (Array.isArray(results)) setSellDrawerResults(sortSellResults(results));
    });
    return unsubscribe;
  }, []);

  const autoRecordOperation = async (action, stockName, stockCode, position) => {
    const todayStr = dayjs().format('YYYY-MM-DD');
    const currentTime = dayjs().format('HH:mm');
    const newOp = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      action,
      stockName,
      stockCode: stockCode || '',
      position: position !== undefined ? position : '',
      time: currentTime,
    };

    try {
      const res = await axios.get(`/get_position_returns`);
      const returns = res.data || [];
      const existing = returns.find((r) => r.date === todayStr);
      const operations = existing?.operations ? [...existing.operations, newOp] : [newOp];

      await axios.post(`/save_position_return`, {
        date: todayStr,
        operations,
        totalReturn: existing?.totalReturn ?? null,
        principleViolated: existing?.principleViolated ?? false,
        score: existing?.score ?? null,
        review: existing?.review ?? '',
      });
    } catch (error) {
      console.error('自动记录操作失败:', error);
    }
  };

  const handleAdd = async () => {
    if (!newStock) {
      toast.warning('请选择一只股票');
      return;
    }
    try {
      setSubmitting(true);
      const res = await axios.post(`/add_stock_position`, {
        code: newStock.code,
        name: newStock.stockName,
        weight: 50,
      });
      if (res.data.success) {
        toast.success('添加成功');
        // 新持仓立即上屏：优先用接口回传的记录；服务端未回传时用轻量 /stock_positions
        //（直接读存储文件，不调外部资金接口）补齐 id，避免等 /get_stock_position 慢接口
        let created = res.data.position;
        if (!created?.id) {
          try {
            const listRes = await axios.get(`/stock_positions`);
            const existIds = new Set(positionsRef.current.map((s) => s.id));
            created = (listRes.data || []).find((s) => s.code === newStock.code && !existIds.has(s.id)) || null;
          } catch (error) {
            console.error('读取持仓列表失败:', error);
          }
        }
        if (created?.id) {
          const nextList = [...positionsRef.current, { ...created, mainFund: null }];
          positionsRef.current = nextList;
          setPositions(nextList);
          writeLocalCache(POS_CACHE_KEY, nextList);
        }
        autoRecordOperation('buy', newStock.stockName, newStock.code);
        setNewStock(null);
        setAdding(false);
        // 后台刷新补齐主力资金等字段，不阻塞列表展示
        fetchPositions();
      } else {
        toast.warning(res.data.message || '添加失败');
      }
    } catch (error) {
      console.error('添加失败:', error);
      toast.error('添加失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id, name, code) => {
    // 乐观删除：先本地移除并写回当日缓存，接口失败再回滚。
    // 避免「等删除请求 + 操作记录 + 持仓刷新」串行完成后列表才消失。
    const snapshot = positionsRef.current;
    const nextList = snapshot.filter((s) => (id ? s.id !== id : s.code !== code));
    positionsRef.current = nextList;
    setPositions(nextList);
    writeLocalCache(POS_CACHE_KEY, nextList);
    const rollback = () => {
      positionsRef.current = snapshot;
      setPositions(snapshot);
      writeLocalCache(POS_CACHE_KEY, snapshot);
    };
    try {
      const res = await axios.post(`/delete_stock_position`, { id });
      if (res.data.success) {
        toast.success(`已删除 ${name}`);
        // 操作记录与列表刷新均放到后台，不阻塞列表更新
        autoRecordOperation('sell', name, code);
        fetchPositions();
      } else {
        rollback();
        toast.warning(res.data.message || '删除失败，未找到该持仓');
      }
    } catch (error) {
      console.error('删除失败:', error);
      rollback();
      toast.error('删除失败');
    }
  };

  // 持仓成本线价格输入框失焦时保存（按持仓 id 区分，同一股票的多笔持仓各自独立）
  const handleCostBlur = async (stock) => {
    const key = stock.id || stock.code;
    const raw = costInputs[key];
    const prev = stock.costPrice != null && Number.isFinite(Number(stock.costPrice)) ? Number(stock.costPrice) : null;
    const num = raw !== undefined && raw !== null && raw !== '' ? Number(raw) : null;
    // 无效输入或数值未变化：本地输入值恢复为后端存储的成本价
    if (num === null || !Number.isFinite(num) || num <= 0) {
      if (num !== null) toast.warning('请输入有效的成本价');
      setCostInputs((prevInputs) => ({ ...prevInputs, [key]: prev }));
      return;
    }
    if (prev !== null && Math.abs(num - prev) < 0.001) {
      setCostInputs((prevInputs) => ({ ...prevInputs, [key]: prev }));
      return;
    }
    try {
      const res = await axios.post(`/update_stock_position_cost`, {
        id: stock.id,
        costPrice: num,
      });
      if (res.data.success) {
        toast.success(`${stock.name} 成本线已更新`);
        setCostInputs((prevInputs) => ({ ...prevInputs, [key]: num }));
      } else {
        toast.warning(res.data.message || '更新失败');
        setCostInputs((prevInputs) => ({ ...prevInputs, [key]: prev }));
      }
    } catch (error) {
      console.error('更新成本价失败:', error);
      toast.error('更新失败');
      setCostInputs((prevInputs) => ({ ...prevInputs, [key]: prev }));
    } finally {
      await fetchPositions();
    }
  };

  const handleStockClick = (stock) => {
    setSelectedStock(stock);
    setModalVisible(true);
  };

  const handleFundClick = (stock) => {
    setFundFlowStock(stock);
    setFundFlowVisible(true);
  };

  const handleCancelAdd = () => {
    setAdding(false);
    setNewStock(null);
  };

  const hasPositions = positions.length > 0;

  // 收缩态列表按 code 去重后的持仓股票个数：达到 5 个及以上时悬浮窗整体上移 35px，
  // 避免窗口变高后遮挡其下方的情绪指数悬浮窗（2026-12-24 用户要求）
  const collapsedStockCount = new Set(positions.map((s) => s.code)).size;
  const prevOverThresholdRef = useRef(false);
  useEffect(() => {
    const isOver = collapsedStockCount >= 5;
    if (prevOverThresholdRef.current !== isOver) {
      setPos((p) => ({ ...p, y: Math.max(0, p.y + (isOver ? -35 : 35)) }));
      prevOverThresholdRef.current = isOver;
    }
  }, [collapsedStockCount]);

  const stopProp = (e) => e.stopPropagation();

  return (
    <div
      ref={containerRef}
      className={`floating-stock-position collapsed ${!hasPositions ? 'no-positions' : ''}`}
      style={{ left: pos.x, top: pos.y, bottom: 'auto' }}
    >
      {/* 头部标题栏 - 点击打开持仓管理弹窗，可拖拽 */}
      <div className="fsp-header" onMouseDown={handleHeaderMouseDown} onClick={handleHeaderClick}>
        <div className="fsp-title">
          <FolderOpenOutlined className="fsp-title-icon" />
          <span className="fsp-title-text">持仓</span>
        </div>
        <div className="fsp-header-actions" onClick={stopProp}>
          <Tooltip title="买点诊断">
            <ThunderboltOutlined
              className="fsp-action-icon fsp-buy-diagnosis-icon"
              onClick={(e) => { e.stopPropagation(); setBuyPointDrawerOpen(true); }}
            />
          </Tooltip>
          <Tooltip title="卖点诊断">
            <RadarChartOutlined
              className="fsp-action-icon fsp-sell-diagnosis-icon"
              onClick={(e) => { e.stopPropagation(); handleSellDiagnosis(); }}
            />
          </Tooltip>
        </div>
      </div>

      {/* 收缩状态下的股票概览列表 */}
      {hasPositions && (
        <div className="fsp-collapsed-list">
          {positions
            // 缩略框内同一股票（按 code）只合并展示一行
            .filter((stock, idx, arr) => arr.findIndex((s) => s.code === stock.code) === idx)
            .map((stock) => {
            const change = changeMap[stock.code];
            const changeNum = change !== null && change !== undefined ? parseFloat(change) : null;
            const changeClass = changeNum === null ? 'neutral' : (changeNum > 0 ? 'up' : changeNum < 0 ? 'down' : 'neutral');
            // 镜像持仓（回测自动添加）以灰色标题展示，与手动添加的持仓区分
            const isAutoMirror = !!stock.mirror;
            return (
              <div key={stock.id || stock.code} className="fsp-collapsed-item">
                <span
                  className={`fsp-collapsed-name${isAutoMirror ? ' is-auto-mirror' : ''}`}
                  onClick={() => handleStockClick(stock)}
                >
                  {stock.name}

                </span>
                <span className={`fsp-collapsed-change ${changeClass}`} onClick={() => handleStockClick(stock)}>
                  {formatSignedPercent(changeNum)}
                </span>
                {/* <Tooltip title="刷新持仓数据" placement="top">
                  <span
                    className="fsp-icon-btn fsp-backtest-icon-btn"
                    onClick={(e) => { e.stopPropagation(); handleRefreshPositionData(); }}
                  >
                    <ReloadOutlined spin={dataRefreshing} />
                  </span>
                </Tooltip> */}
              </div>
            );
          })}
        </div>
      )}

      <StockKLineModal
        visible={modalVisible}
        onCancel={() => setModalVisible(false)}
        code={selectedStock?.code}
        stockInfo={{
          name: selectedStock?.name,
        }}
      />

      <StockFundFlowModal
        visible={fundFlowVisible}
        onCancel={() => setFundFlowVisible(false)}
        code={fundFlowStock?.code}
        stockInfo={{
          name: fundFlowStock?.name,
        }}
      />

      {/* 买入时间编辑弹窗（2026-11-28 用户要求）：设置具体年月日时分 + 「此刻」快捷按钮 */}
      <Modal
        title={<span><ClockCircleOutlined style={{ color: '#0284c7', marginRight: 8 }} />设置买入时间</span>}
        open={!!buyTimeModal}
        onCancel={() => { if (!buyTimeSaving) setBuyTimeModal(null); }}
        onOk={handleBuyTimeSave}
        okText="保存"
        cancelText="取消"
        confirmLoading={buyTimeSaving}
        okButtonProps={{ disabled: !buyTimeValue }}
        destroyOnHidden
        width={420}
      >
        {buyTimeModal && (
          <div className="fsp-buytime-modal">
            <div className="fsp-buytime-target">
              {buyTimeModal.name}
              <span className="fsp-buytime-code">{buyTimeModal.code}</span>
            </div>
            <div className="fsp-buytime-row">
              <DatePicker
                showTime={{ format: 'HH:mm' }}
                format="YYYY-MM-DD HH:mm"
                value={buyTimeValue}
                onChange={(v) => setBuyTimeValue(v)}
                allowClear={false}
                style={{ flex: 1 }}
                placeholder="选择买入日期与时分"
              />
              <Button onClick={() => setBuyTimeValue(dayjs())}>此刻</Button>
            </div>
            <div className="fsp-buytime-tip">
              买入时间影响卖点诊断生效时间：买入当日不诊断卖点，次日起生效。
            </div>
          </div>
        )}
      </Modal>

      {/* 卖点诊断抽屉：每个持仓股为一张大卡片，卡片内含该股的卖点诊断条件卡片 */}
      <Drawer
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <RadarChartOutlined style={{ color: '#fa8c16', fontSize: 20 }} />
            <span style={{ fontSize: 16, fontWeight: 600 }}>卖点诊断</span>
            {sellDrawerResults.length > 0 && (
              <span style={{ fontSize: 12, color: '#8c8c8c' }}>{sellDrawerResults.length} 笔持仓</span>
            )}
            {sellDrawerResults.some((r) => r.isSell === true) && (
              <span style={{ fontSize: 12, color: '#cf1322', fontWeight: 600 }}>
                命中：{sellDrawerResults.filter((r) => r.isSell === true).map((r) => r.stockName).join('、')}
              </span>
            )}
          </div>
        }
        placement="right"
        open={sellDrawerOpen}
        onClose={() => setSellDrawerOpen(false)}
        width={820}
        destroyOnHidden
        extra={
          <Tooltip title="刷新诊断">
            <ReloadOutlined
              style={{ color: '#1677ff', fontSize: 18, cursor: 'pointer' }}
              spin={sellDrawerLoading}
              onClick={() => fetchAllSellDiagnosis()}
            />
          </Tooltip>
        }
        wdith
      >
        {sellDrawerLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
            <Spin size="large" />
          </div>
        ) : sellDrawerResults.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            {sellDrawerResults.map((result, idx) => (
              // 持仓大卡片（同一股票的多笔仓位各一张，按仓位/买入时间/成本线区分）
              <div
                key={result.positionId || result.code || idx}
                style={{
                  background: '#fff',
                  borderRadius: 14,
                  border: `1px solid ${result.error ? '#ffd591' : result.buyToday ? '#d9d9d9' : result.isSell ? '#ffa39e' : '#91caff'}`,
                  boxShadow: '0 2px 10px rgba(0,0,0,0.06)',
                  overflow: 'hidden',
                  flexShrink: 0,
                }}
              >
                {/* 大卡片头部：股票信息 */}
                <div
                  style={{
                    padding: '12px 16px',
                    background: result.error ? '#fff7e6' : result.buyToday ? '#fafafa' : result.isSell ? '#fff1f0' : '#f0f9ff',
                    borderBottom: `1px solid ${result.error ? '#ffd591' : result.buyToday ? '#d9d9d9' : result.isSell ? '#ffa39e' : '#91caff'}`,
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                  }}
                >
                  <span style={{ fontWeight: 700, fontSize: 16, color: '#12213a' }}>{result.stockName}</span>
                  <span style={{ fontSize: 12, color: '#8c8c8c', fontFamily: 'monospace' }}>{result.code}</span>
                  {result.detail?.change !== undefined && (
                    <span style={{
                      color: result.detail.change >= 0 ? '#e11d48' : '#059669',
                      fontWeight: 700,
                      fontSize: 15,
                    }}>
                      {result.detail.change >= 0 ? '+' : ''}{result.detail.change?.toFixed(2)}%
                    </span>
                  )}
                  {result.weight != null && (
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#4f46e5', background: 'rgba(99,102,241,0.1)', borderRadius: 6, padding: '1px 8px' }}>仓位 {result.weight}%</span>
                  )}
                  <span style={{ fontSize: 12, color: '#6b7890' }}>
                    买入 {result.buyDate || '--'}{result.buyTime ? ` ${result.buyTime}` : ''}
                  </span>
                  {result.costPrice != null && (
                    <span style={{ fontSize: 12, color: '#6b7890' }}>成本线 {Number(result.costPrice).toFixed(2)}</span>
                  )}
                  {result.error ? (
                    <Tag color="warning" style={{ marginLeft: 'auto' }}>诊断失败</Tag>
                  ) : result.buyToday ? (
                    <Tag color="default" style={{ marginLeft: 'auto' }}>买入当日</Tag>
                  ) : result.isSell ? (
                    <Tag color="error" style={{ marginLeft: 'auto' }}>建议卖出</Tag>
                  ) : (
                    <Tag color="processing" style={{ marginLeft: 'auto' }}>建议持有</Tag>
                  )}
                </div>

                {/* 大卡片主体：该股的卖点诊断条件卡片 */}
                <div style={{ padding: '14px 16px' }}>
                  {result.error ? (
                    <div style={{ fontSize: 13, color: '#ad8b00' }}>{result.error}</div>
                  ) : result.buyToday ? (
                    <div style={{ fontSize: 13, color: '#8c8c8c' }}>
                      买入当日卖点诊断不生效，次日起生效
                    </div>
                  ) : (
                    <>
                      {/* 条件卡片 */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {result.conditions && result.conditions.length > 0 ? result.conditions.map((cond, cidx) => (
                          <div
                            key={cidx}
                            style={{
                              borderRadius: 10,
                              padding: '10px 12px',
                              background: cond.satisfied ? '#fff1f0' : cond.exempted ? '#f9f0ff' : cond.pending ? '#fff7e6' : '#f6ffed',
                              border: `1px solid ${cond.satisfied ? '#ffa39e' : cond.exempted ? '#d3adf7' : cond.pending ? '#ffd591' : '#b7eb8f'}`,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: cond.subConditions?.length ? 6 : 0 }}>
                              {cond.satisfied ? (
                                <CloseCircleOutlined style={{ color: '#cf1322', fontSize: 16, flexShrink: 0 }} />
                              ) : cond.exempted ? (
                                <CheckCircleOutlined style={{ color: '#722ed1', fontSize: 16, flexShrink: 0 }} />
                              ) : cond.pending ? (
                                <ClockCircleOutlined style={{ color: '#fa8c16', fontSize: 16, flexShrink: 0 }} />
                              ) : (
                                <CheckCircleOutlined style={{ color: '#389e0d', fontSize: 16, flexShrink: 0 }} />
                              )}
                              <span style={{ fontWeight: 600, fontSize: 13, color: cond.satisfied ? '#cf1322' : cond.exempted ? '#722ed1' : cond.pending ? '#fa8c16' : '#389e0d' }}>
                                {cond.name}
                              </span>
                              <span style={{
                                marginLeft: 'auto',
                                fontSize: 12,
                                fontWeight: 600,
                                padding: '1px 8px',
                                borderRadius: 999,
                                background: cond.satisfied ? '#ff4d4f' : cond.exempted ? '#722ed1' : cond.pending ? '#fa8c16' : '#52c41a',
                                color: '#fff',
                              }}>
                                {cond.satisfied ? '触发' : cond.exempted ? '已豁免' : cond.pending ? `确认中 ${cond.pendingMinutes || 0}/5min` : '未触发'}
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: '#595959', marginLeft: 24, marginBottom: cond.subConditions?.length ? 6 : 0 }}>
                              {cond.detail}
                            </div>
                            {cond.subConditions && cond.subConditions.length > 0 && (
                              <div style={{
                                marginLeft: 24,
                                display: 'grid',
                                gridTemplateColumns: 'repeat(2, 1fr)',
                                gap: '4px 16px',
                                fontSize: 11,
                              }}>
                                {cond.subConditions.map((sub, sidx) => (
                                  <div key={sidx} style={{ display: 'flex', gap: 4 }}>
                                    <span style={{ color: '#8c8c8c' }}>{sub.label}:</span>
                                    <span style={{ color: '#12213a', fontWeight: 600, fontFamily: '\'SF Mono\', monospace' }}>{sub.value}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )) : (
                          <div style={{ fontSize: 12, color: '#8c8c8c', textAlign: 'center', padding: '8px 0' }}>暂无诊断条件</div>
                        )}
                      </div>

                      {/* 结论卡片 */}
                      <div
                        style={{
                          borderRadius: 10,
                          padding: '12px 14px',
                          marginTop: 12,
                          background: result.isSell ? '#fff1f0' : '#f0f9ff',
                          border: `1px solid ${result.isSell ? '#ffa39e' : '#91caff'}`,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 10,
                        }}
                      >
                        {result.isSell ? (
                          <WarningOutlined style={{ color: '#cf1322', fontSize: 18, flexShrink: 0, marginTop: 1 }} />
                        ) : (
                          <CheckCircleOutlined style={{ color: '#1677ff', fontSize: 18, flexShrink: 0, marginTop: 1 }} />
                        )}
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 14, color: result.isSell ? '#cf1322' : '#1677ff', marginBottom: 3 }}>
                            {result.isSell ? '⚠️ 建议卖出' : '✅ 建议持有'}
                          </div>
                          {result.isSell && (
                            <div style={{ fontWeight: 700, fontSize: 13, color: '#cf1322', marginBottom: 3 }}>
                              {buildSellHint(result)}
                            </div>
                          )}
                          <div style={{ fontSize: 13, color: result.isSell ? '#a8071a' : '#0958d9', lineHeight: '20px' }}>
                            {result.conclusion}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: '60px 0', color: '#8c8c8c' }}>
            暂无持仓股票
          </div>
        )}
      </Drawer>

      <BuyPointDiagnosisDrawer
        open={buyPointDrawerOpen}
        onClose={() => setBuyPointDrawerOpen(false)}
        onStockClick={(stock) => { handleStockClick(stock); }}
        mode={mode}
        defaultTab="reports"
      />

      {/* 持仓管理抽屉 */}
      <Drawer
        width={1080}
        open={positionManageModalVisible}
        onClose={() => setPositionManageModalVisible(false)}
        destroyOnHidden
        title={
          <div className="pmm-header">
            <span className="pmm-header-icon">
              <FolderOpenOutlined />
            </span>
            <span className="pmm-header-text">
              <span className="pmm-header-title">持仓管理</span>
              <span className="pmm-header-sub">{positions.length} 笔持仓 · 成本 / 仓位 / 卖点策略可直接编辑</span>
            </span>
          </div>
        }
        className="position-manage-drawer"
        appendToBody={false}
      >
        <div className="pmm-content">
          {/* 左侧列：持仓管理 */}
          <div className="pmm-left">
            {/* 操作指南（可折叠，默认折叠） */}
            <div className={`pmm-guide${operationGuideCollapsed ? ' is-collapsed' : ''}`}>
              <div
                className="pmm-guide-head"
                onClick={() => setOperationGuideCollapsed((v) => !v)}
              >
                <span className="pmm-guide-badge">
                  <BookOutlined />
                </span>
                <span className="pmm-guide-title">操作指南</span>
                <span className="pmm-guide-sub">买卖纪律 · 分批建仓 · 分两天卖出</span>
                <span className="pmm-guide-toggle">
                  {operationGuideCollapsed ? '展开' : '收起'}
                  <DownOutlined className={operationGuideCollapsed ? '' : 'is-open'} />
                </span>
              </div>
              {!operationGuideCollapsed && (
                <ol className="pmm-guide-list">
                  <li>操作两个股票，不要满仓单吊一个股票，两个股票各占一半仓位</li>
                  <li><span className="pmm-guide-strong">买点系统：</span>当符合买点的情况下，两个股票各自先买入 1/4 仓位。然后视尾盘的情况，再决定是否可以尾盘加仓。如果当日尾盘不跳水，那么就在尾盘再各自加 1/4 仓位，当天将全部仓位直接打满；如果当天尾盘回落，那么次日大概率竞价要低开跳水，这样就在次日竞价直接将所有持仓卖掉，这样亏的只是前一日的半仓的仓位</li>
                  <li><span className="pmm-guide-strong">买入注意事项：</span>正常情况下两天内全部建仓完成，只要后面趋势不走坏就继续持有，最好把持仓的股票从头做到尾，不要中间追涨杀跌来回频繁更换股票。就算手中持仓的股票中间有一天走的比较弱势，只要没有达到卖点就继续持有，等待后面轮动上涨。<span className="pmm-guide-danger">在大盘的一段上涨趋势当中，个股的涨幅其实都大差不差，有的三十个点，有的四十个点，相差不了多少，但是如果频繁更换股票，可能连二十个点都吃不到。前面两天通过让渡一部分利润来防止假突破，那么这一轮上涨中总共能吃到 20 - 30 个点左右就差不多了，其实也就是对应一个月的总收益为这个数字。</span></li>
                  <li><span className="pmm-guide-strong">卖点系统：</span>当某个股票触发了卖点诊断，不要一次性在当天将所有仓位全部卖掉，因为这样有可能会造成卖飞，而是要先卖掉该股票仓位的一半。然后次日看能否开盘快速拉升反包，如果能快速反包，那么甚至还需要将前一日卖掉的仓位加回来。因为这种情况说明前一天是错杀，或者是资金在主动洗盘，而非真正的出货。如果次日开盘低开并且往下直接兑现，又或者是再次触发卖点系统，这种情况才说明是真正的趋势走坏，这个时候再把剩下的仓位都卖掉</li>
                  <li><span className="pmm-guide-strong">卖点注意事项：</span>上涨和下跌本来就要设计成非对称的结构，这样才能做到收益无上限，风险有下限。上涨趋势中要尽可能降低自己的空仓时间，而下跌趋势中要尽可能降低自己的持仓时间。卖点系统中如果一旦某一天触发了卖点就要全部清仓，那么实际上就会降低自己的持仓时间，非常容易卖飞。所以需要将卖点分成两天，而不能一天内就全部清仓。</li>
                  <li><span className="pmm-guide-strong">亏损最大的情况：</span>第一，震荡期/退潮期频繁全仓试错（试错只能用小仓位试错，通过分批建仓，强制让自己避开高开低走/冲高回落的套人行情），少则亏两三个点，多则亏七八个点，前期的利润慢慢就亏完了；第二，退潮期死扛，下跌找利好，破位了也不走。</li>
                </ol>
              )}
            </div>

            {/* 持仓列表 */}
            <div className="pmm-section">
              <div className="pmm-section-head">
                <span className="pmm-section-title">持仓列表</span>
                <span className="pmm-section-count">{positions.length}</span>
                <span className="pmm-section-hint">同一股票的多笔仓位分行展示</span>
              </div>
              {loading && positions.length === 0 ? (
                <div className="fsp-loading"><Spin size="small" /></div>
              ) : positions.length === 0 ? (
                <div className="fsp-empty">暂无持仓</div>
              ) : (
                <>
                  <div className="fsp-list-header has-sell-strategy">
                    <span className="col-name">股票名称</span>
                    <span className="col-change">涨幅</span>
                    <span className="col-fund">资金净流入</span>
                    <span className="col-voldiff">量比</span>
                    <span className="col-cost">持仓成本</span>
                    <span className="col-weight">仓位</span>
                    <span className="col-strategy">卖点策略</span>
                    <span className="col-buytime">买入时间</span>
                    <span className="col-actions">操作</span>
                  </div>
                  <div className="fsp-list">
                    {positions.map((stock) => {
                      const posKey = stock.id || stock.code;
                      const fund = parseFloat(stock.mainFund);
                      const fundClass = isNaN(fund) ? 'neutral' : (fund > 0 ? 'up' : fund < 0 ? 'down' : 'neutral');
                      const change = changeMap[stock.code];
                      const changeNum = change !== null && change !== undefined ? parseFloat(change) : null;
                      const changeClass = changeNum === null ? 'neutral' : (changeNum > 0 ? 'up' : changeNum < 0 ? 'down' : 'neutral');
                      const volDiffPercent = volumeDiffPercentMap[stock.code];
                      const volDiffNum = volDiffPercent !== null && volDiffPercent !== undefined ? parseFloat(volDiffPercent) : null;
                      const volDiffClass = volDiffNum === null ? 'neutral' : (volDiffNum > 0 ? 'up' : volDiffNum < 0 ? 'down' : 'neutral');
                      // 镜像持仓（回测自动添加）以灰色标题展示，与手动添加的持仓区分
                      const isAutoMirror = !!stock.mirror;
                      return (
                        <div key={posKey} className="fsp-item">
                          <div className="fsp-item-row has-sell-strategy">
                            <div className="fsp-item-main" onClick={() => handleStockClick(stock)}>
                              <span className={`fsp-item-name${isAutoMirror ? ' is-auto-mirror' : ''}`}>
                                {stock.name}
                              </span>
                              <span className={`fsp-item-change ${changeClass}`}>
                                {formatSignedPercent(changeNum)}
                              </span>
                              <span
                                className={`fsp-item-fund ${fundClass} ${!isNaN(fund) ? 'clickable' : ''}`}
                                onClick={(e) => {
                                  if (!isNaN(fund)) {
                                    e.stopPropagation();
                                    handleFundClick(stock);
                                  }
                                }}
                              >
                                {formatFundText(fund)}
                              </span>
                              <span className={`fsp-item-voldiff ${volDiffClass}`}>
                                {formatSignedPercent(volDiffNum)}
                              </span>
                              <span className="fsp-item-cost" onClick={stopProp}>
                                <InputNumber
                                  size="small"
                                  className="fsp-cost-input"
                                  value={costInputs[posKey] !== undefined ? costInputs[posKey] : (stock.costPrice != null && Number.isFinite(Number(stock.costPrice)) ? Number(stock.costPrice) : undefined)}
                                  onChange={(val) => setCostInputs((prev) => ({ ...prev, [posKey]: val }))}
                                  onBlur={() => handleCostBlur(stock)}
                                  min={0.01}
                                  precision={2}
                                  step={0.01}
                                  placeholder="成本线"
                                  controls={false}
                                />
                              </span>
                              <span className="fsp-item-weight" onClick={stopProp}>
                                <Select
                                  size="small"
                                  className="fsp-weight-select"
                                  value={weightInputs[posKey] !== undefined ? weightInputs[posKey] : (stock.weight != null ? Number(stock.weight) : 50)}
                                  loading={!!weightUpdating[posKey]}
                                  onChange={(val) => handleWeightChange(stock, val)}
                                  options={POSITION_WEIGHT_OPTIONS.map((w) => ({ value: w, label: `${w}%` }))}
                                />
                              </span>
                              <span className="fsp-item-strategy" onClick={stopProp}>
                                <Select
                                  size="small"
                                  className={`fsp-strategy-select${stock.sellStrategy ? ` is-${stock.sellStrategy}` : ''}`}
                                  value={stock.sellStrategy || undefined}
                                  placeholder="跟随模式"
                                  allowClear
                                  loading={!!sellStrategyUpdating[posKey]}
                                  onChange={(val) => handleSellStrategyChange(stock, val || null)}
                                  options={SELL_STRATEGY_OPTIONS}
                                />
                              </span>
                              {/* 买入时间（2026-11-28 用户要求）：悬浮为 pointer，点击打开弹窗修改年/月/日/时分 */}
                              <span
                                className="fsp-item-buytime fsp-buytime-editable"
                                title={`${formatBuyAt(stock)}（点击修改买入时间）`}
                                onClick={(e) => { e.stopPropagation(); openBuyTimeModal(stock); }}
                              >
                                {formatBuyAt(stock)}
                              </span>
                            </div>
                            <div className="fsp-item-actions">
                              <Tooltip title="卖点分析">
                                <span
                                  className="fsp-icon-btn fsp-sell-icon-btn"
                                  onClick={(e) => { e.stopPropagation(); handleSellDiagnosis(); }}
                                >
                                  <RadarChartOutlined />
                                </span>
                              </Tooltip>
                              <Tooltip title="回测诊断">
                                <span
                                  className="fsp-icon-btn fsp-backtest-icon-btn"
                                  onClick={(e) => { e.stopPropagation(); handleBacktestDiagnosis(stock.code, stock.name); }}
                                >
                                  <ExperimentOutlined />
                                </span>
                              </Tooltip>
                              <Tooltip title="删除">
                                <DeleteOutlined
                                  className="fsp-item-delete"
                                  onClick={(e) => { e.stopPropagation(); handleDelete(stock.id, stock.name, stock.code); }}
                                />
                              </Tooltip>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {adding ? (
                <div className="fsp-add-form" style={{ marginTop: 12 }}>
                  <Select
                    size="small"
                    showSearch
                    placeholder="输入股票名称搜索自选股"
                    value={newStock?.code}
                    onChange={(code) => {
                      const stock = watchlistStocks.find((s) => s.code === code);
                      setNewStock(stock || null);
                    }}
                    style={{ width: '100%' }}
                    filterOption={(input, option) =>
                      (option?.stockName || '').toLowerCase().includes(input.toLowerCase())
                    }
                    options={watchlistStocks.map((s) => ({
                      value: s.code,
                      label: `${s.stockName} (${s.code})`,
                      stockName: s.stockName,
                      code: s.code,
                    }))}
                  />
                  {newStock && (
                    <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 4 }}>
                      已选：{newStock.stockName} ({newStock.code})
                    </div>
                  )}
                  <div className="fsp-add-actions">
                    <Button size="small" type="primary" loading={submitting} onClick={handleAdd} disabled={!newStock}>
                      确认
                    </Button>
                    <Button size="small" onClick={handleCancelAdd}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  size="small"
                  type="dashed"
                  block
                  icon={<PlusOutlined />}
                  onClick={() => {
                    setAdding(true);
                    fetchWatchlistStocks();
                  }}
                  className="fsp-add-btn"
                  style={{ marginTop: 12 }}
                >
                  添加持仓
                </Button>
              )}
            </div>
          </div>
        </div>
      </Drawer>

    </div>
  );
};

export default memo(FloatingStockPosition);
