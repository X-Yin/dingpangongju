import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { Spin, Empty, Select, Switch as AntSwitch, Modal, Checkbox, Tooltip } from 'antd';
import {
  RocketOutlined, RiseOutlined, FallOutlined, StockOutlined,
  CrownOutlined, RadarChartOutlined, WarningOutlined,
  ReloadOutlined, BgColorsOutlined, QuestionCircleOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { isAfterMarketClose, isTradingDay } from '../../utils/tradingDay';
import { local_ip } from '../../constant';
import { parseMoneyValue, formatDisplayTime, aggregateFundByInterval } from '../../utils/fundAggregation';
import { fetchAbnormalBasis, fetchIndexQuotes, getAbnormalWindowRows } from '../../utils/abnormalAlert';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import StockKLineModal from '../../components/StockKLineModal';
import StrategyRuleModal from '../../components/StrategyRuleModal';
import { createPortal } from 'react-dom';
import { useStrategyMode, useStrategyModes, setStrategyMode, getStrategyMode, STRATEGY_MODE_OPTIONS, MULTI_CHECKABLE_OPTIONS, MODE_EXTREME_WIN, MODE_ATTACK_DEFENSE, MODE_WASH_FUSION, MODE_ICE_REBOUND, MODE_BLOCK_CLIMAX, MODE_HIGHEST_3D_GAIN, MODE_MULTI, getStrategyModes, cacheStrategyModes, setStrategyModes, refreshModesFromBackend } from '../../utils/strategyMode';
import { subscribeBuyPointPush, subscribeSellPointPush, subscribeWashFusionCandidatesPush, subscribeWashFusionBuyPush, subscribeIceReboundCandidatesPush, subscribeIceReboundBuyPush, subscribeBlockClimaxCandidatesPush, fetchStrategyModes } from '../../utils/buyPointWs';
import ThemeColorModal from './components/ThemeColorModal';
import { DEFAULT_THEME_COLOR, buildDiyVars, hasDiyFields } from './utils/themeColor';
import { buildPackVars, getPackTone, getThemePacks, setRemoteThemePacks } from './utils/themePacks';
import './index.scss';
import toast from '../../components/Toast';

// 首屏「旧数据秒开」：各诊断模块把最近一次结果写入 localStorage，页面重新挂载时先用缓存渲染，
// 请求返回后覆盖；仅使用当日缓存，避免跨日展示过期榜单/诊断。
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
  } catch {
    // localStorage 写入失败（容量/隐私模式）时忽略，不影响主流程
  }
};

// 手动刷新的最短 loading 展示时长：后端命中缓存时可能几十毫秒返回，不加下限用户会以为没触发
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ==================== 网络检测轮询 ====================
// 每 3s 探测一次外网（百度），单次请求超过 1s 未返回即判定为网络差/断网，
// 由「正常」转为「异常」时通过浏览器通知提醒（持续断网不重复弹窗，恢复后再次异常会重新提醒）
// 说明：用图片探测而非 fetch —— 图片加载不受跨域限制（fetch 抓百度首页 HTML 会被浏览器
//       跨域保护 ORB 拦截而恒定失败），且只能用图片类资源：把 HTML 页面当图片加载必然报错。
//       故探测百度静态图片资源（favicon，同属百度域名：www.baidu.com）
const NET_PROBE_URL = 'https://www.baidu.com/favicon.ico';
const NET_PROBE_INTERVAL_MS = 3000;
const NET_PROBE_TIMEOUT_MS = 1000;

// 单次探测：图片 onload 视为网络正常；onerror / 1s 超时视为网络异常
const probeNetworkOnce = () => new Promise((resolve) => {
  const img = new Image();
  let settled = false;
  const finish = (ok) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    img.onload = null;
    img.onerror = null;
    resolve(ok);
  };
  const timer = setTimeout(() => finish(false), NET_PROBE_TIMEOUT_MS);
  img.onload = () => finish(true);
  img.onerror = () => finish(false);
  img.src = `${NET_PROBE_URL}?t=${Date.now()}`;
});

const useNetworkWatch = () => {
  const offlineRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    // 提前申请通知权限，保证检测到断网时能立即弹出提醒
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => { });
    }

    const notifyOffline = () => {
      try {
        if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
        new Notification('网络异常', { body: '当前网络较差，请检查网络状况' });
      } catch (e) {
        // 通知发送失败不影响后续轮询
      }
    };

    const probe = async () => {
      const ok = await probeNetworkOnce();
      if (cancelled) return;
      if (!ok && !offlineRef.current) notifyOffline();
      offlineRef.current = !ok;
    };

    probe();
    const interval = setInterval(probe, NET_PROBE_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);
};

// 是否已收盘（统一来自 utils/tradingDay，非交易日视为已收盘，交易日 9:15 前或 14:59 及以后）

const formatSignedPercent = (value) => {
  if (value === undefined || value === null || Number.isNaN(Number(value))) return '--';
  const num = Number(value);
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
};

// 冰点反弹 event.minute（如 937）→ '09:37'；无效值返回 '--'
const formatEventMinute = (m) => {
  const n = Number(m);
  if (m == null || !Number.isFinite(n) || n <= 0) return '--';
  return `${String(Math.floor(n / 100)).padStart(2, '0')}:${String(Math.round(n % 100)).padStart(2, '0')}`;
};

// 判断数据中是否包含 11:30 之后的时间点，用于决定是否按1分钟聚合
const shouldAggregateByOneMin = (rawData) => {
  if (!rawData || rawData.length === 0) return false;
  return rawData.some(item => {
    const timeStr = Array.isArray(item) ? item[0] : (item.rawTime || item.time);
    if (!timeStr || timeStr.length < 4) return false;
    const h = parseInt(timeStr.substring(0, 2));
    const m = parseInt(timeStr.substring(2, 4));
    return h > 11 || (h === 11 && m >= 30);
  });
};

// ==================== 模块（供其他页面复用，未在本页渲染） ====================
// 开盘拉升 vs 下跌 + 斜率前5
export const OpeningSurgeModule = ({ stockList }) => {
  const { surgeList, declineList, surgeCount, declineCount } = useMemo(() => {
    const all = [];
    let surgeCount = 0;
    let declineCount = 0;
    (Array.isArray(stockList) ? stockList : []).forEach((item) => {
      const openPx = parseFloat(item.open_px);
      const closePx = parseFloat(item.close_px);
      const change = parseFloat(item.change);
      if (!Number.isFinite(openPx) || !Number.isFinite(closePx) || openPx <= 0) return;
      const curChange = Number.isFinite(change) ? change : 0;
      // 涨幅差 = 当前涨幅 - 开盘涨幅
      // 开盘涨幅 = (开盘价 - 昨收) / 昨收 * 100
      // 昨收 = 当前价 / (1 + 当前涨幅/100)
      const prevClose = curChange !== 0 ? closePx / (1 + curChange / 100) : closePx;
      const openChange = prevClose > 0 ? ((openPx - prevClose) / prevClose) * 100 : 0;
      const changeDiff = curChange - openChange;
      // 价差用于排序
      const slope = closePx - openPx;
      all.push({
        name: item.name || item.stockName,
        code: item.code,
        change: curChange,
        changeDiff,
        openChange,
        openPx,
        closePx,
      });
      if (slope >= 0) surgeCount++;
      else declineCount++;
    });
    // 按涨幅差排序：最高前5从高到低，最低前5从低到高
    const sorted = [...all].sort((a, b) => b.changeDiff - a.changeDiff);
    return {
      surgeList: sorted.slice(0, 5),
      declineList: sorted.slice(-5).reverse(),
      surgeCount,
      declineCount,
    };
  }, [stockList]);

  return (
    <div className="ob-module">
      <div className="ob-module-header">
        <div className="ob-module-title">
          <RocketOutlined className="ob-module-icon" />
          <span>开盘攻防</span>
        </div>
        <div className="ob-count-pair">
          <span className="ob-up ob-count-num">拉升 {surgeCount}</span>
          <span className="ob-vs">vs</span>
          <span className="ob-down ob-count-num">下跌 {declineCount}</span>
        </div>
      </div>
      <div className="ob-slope-body">
        <div className="ob-slope-col">
          <div className="ob-slope-col-title ob-up">
            <RiseOutlined /> 拉升斜率最高前5
          </div>
          <div className="ob-slope-head">
            <span></span>
            <span>股票</span>
            <span>涨幅</span>
            <span>涨幅差</span>
            <span>开盘涨幅</span>
          </div>
          {surgeList.length === 0 ? (
            <div className="ob-empty-mini">暂无数据</div>
          ) : surgeList.map((s, idx) => (
            <div className="ob-slope-row" key={`s-${s.code}-${idx}`}>
              <span className={`ob-rank ${idx < 3 ? 'ob-rank-top' : ''}`}>{idx + 1}</span>
              <span className="ob-stock-name">{s.name}</span>
              <span className={`ob-change-cell ${s.change >= 0 ? 'ob-up' : 'ob-down'}`}>
                {s.change >= 0 ? '+' : ''}{s.change.toFixed(2)}%
              </span>
              <span className={`ob-change-cell ${s.changeDiff >= 0 ? 'ob-up' : 'ob-down'}`}>
                {s.changeDiff >= 0 ? '+' : ''}{s.changeDiff.toFixed(2)}%
              </span>
              <span className={`ob-change-cell ${s.openChange >= 0 ? 'ob-up' : 'ob-down'}`}>
                {s.openChange >= 0 ? '+' : ''}{s.openChange.toFixed(2)}%
              </span>
            </div>
          ))}
        </div>
        <div className="ob-slope-divider" />
        <div className="ob-slope-col">
          <div className="ob-slope-col-title ob-down">
            <FallOutlined /> 拉升斜率最低前5
          </div>
          <div className="ob-slope-head">
            <span></span>
            <span>股票</span>
            <span>涨幅</span>
            <span>涨幅差</span>
            <span>开盘涨幅</span>
          </div>
          {declineList.length === 0 ? (
            <div className="ob-empty-mini">暂无数据</div>
          ) : declineList.map((s, idx) => (
            <div className="ob-slope-row" key={`d-${s.code}-${idx}`}>
              <span className="ob-rank">{idx + 1}</span>
              <span className="ob-stock-name">{s.name}</span>
              <span className={`ob-change-cell ${s.change >= 0 ? 'ob-up' : 'ob-down'}`}>
                {s.change >= 0 ? '+' : ''}{s.change.toFixed(2)}%
              </span>
              <span className={`ob-change-cell ${s.changeDiff >= 0 ? 'ob-up' : 'ob-down'}`}>
                {s.changeDiff >= 0 ? '+' : ''}{s.changeDiff.toFixed(2)}%
              </span>
              <span className={`ob-change-cell ${s.openChange >= 0 ? 'ob-up' : 'ob-down'}`}>
                {s.openChange >= 0 ? '+' : ''}{s.openChange.toFixed(2)}%
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

// 开盘攻防统计
export const WatchlistUpDownModule = ({ stockList }) => {
  const {
    surgeCount, declineCount, surgePercent, declinePercent,
    posCount, negCount, posPercent, negPercent,
    avgSurge, avgDecline,
  } = useMemo(() => {
    let surgeCount = 0;
    let declineCount = 0;
    let surgeSum = 0;
    let declineSum = 0;
    let posCount = 0;
    let negCount = 0;
    (Array.isArray(stockList) ? stockList : []).forEach((item) => {
      const openPx = parseFloat(item.open_px);
      const closePx = parseFloat(item.close_px);
      const change = parseFloat(item.change);
      if (!Number.isFinite(openPx) || !Number.isFinite(closePx) || openPx <= 0) return;
      const curChange = Number.isFinite(change) ? change : 0;
      // 涨幅差 = 当前涨幅 - 开盘涨幅（百分比）
      // 昨收 = 当前价 / (1 + 当前涨幅/100)
      const prevClose = curChange !== 0 ? closePx / (1 + curChange / 100) : closePx;
      const openChange = prevClose > 0 ? ((openPx - prevClose) / prevClose) * 100 : 0;
      const changeDiff = curChange - openChange;
      // 开盘拉升/下跌：基于涨幅差
      if (changeDiff >= 0) { surgeCount++; surgeSum += changeDiff; }
      else { declineCount++; declineSum += changeDiff; }
      // 开盘涨幅为正/负：基于 change 字段
      if (curChange > 0) posCount++;
      else if (curChange < 0) negCount++;
    });
    const total = surgeCount + declineCount;
    return {
      surgeCount,
      declineCount,
      surgePercent: total > 0 ? (surgeCount / total) * 100 : 0,
      declinePercent: total > 0 ? (declineCount / total) * 100 : 0,
      posCount,
      negCount,
      posPercent: total > 0 ? (posCount / total) * 100 : 0,
      negPercent: total > 0 ? (negCount / total) * 100 : 0,
      avgSurge: surgeCount > 0 ? surgeSum / surgeCount : 0,
      avgDecline: declineCount > 0 ? declineSum / declineCount : 0,
    };
  }, [stockList]);

  return (
    <div className="ob-module">
      <div className="ob-module-header">
        <div className="ob-module-title">
          <StockOutlined className="ob-module-icon" />
          <span>开盘统计</span>
        </div>
      </div>
      <div className="ob-stat-body">
        <div className="ob-stat-row">
          <div className="ob-stat-label">开盘拉升 vs 开盘下跌</div>
          <div className="ob-stat-pair">
            <span className="ob-up"><em>{surgePercent.toFixed(0)}%</em><small>{surgeCount}只</small></span>
            <span className="ob-vs">vs</span>
            <span className="ob-down"><em>{declinePercent.toFixed(0)}%</em><small>{declineCount}只</small></span>
          </div>
        </div>
        <div className="ob-stat-row">
          <div className="ob-stat-label">涨幅为正 vs 为负</div>
          <div className="ob-stat-pair">
            <span className="ob-up"><em>{posPercent.toFixed(0)}%</em><small>{posCount}只</small></span>
            <span className="ob-vs">vs</span>
            <span className="ob-down"><em>{negPercent.toFixed(0)}%</em><small>{negCount}只</small></span>
          </div>
        </div>
        <div className="ob-stat-row">
          <div className="ob-stat-label">平均拉升 vs 平均下跌</div>
          <div className="ob-stat-pair">
            <span className="ob-up">
              {surgeCount > 0 ? `+${avgSurge.toFixed(2)}%` : '--'}
            </span>
            <span className="ob-vs">vs</span>
            <span className="ob-down">
              {declineCount > 0 ? `${avgDecline.toFixed(2)}%` : '--'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

// ==================== 主力资金 & 成交量（左列窄容器适配） ====================
const FundChartModule = ({ chartTone = 'dark' }) => {
  // 首屏秒开：先用当日 localStorage 缓存渲染，接口返回后覆盖（后端 getAmountHistory 读本地 JSON 本应很快，
  // 但首次渲染要等接口往返；加缓存后刷新即显）
  const FUND_CACHE_KEY = 'ob_fund_amount_cache';
  const [data, setData] = useState(() => readTodayLocalCache(FUND_CACHE_KEY) || []);
  // 默认只看变化（筛选掉 diff === 0 的条目），不再提供开关
  const [fiveMinAggEnabled, setFiveMinAggEnabled] = useState(true);

  const chartContainerRef = useRef(null);
  const chartRef = useRef(null);
  const volumeChartContainerRef = useRef(null);
  const volumeChartRef = useRef(null);

  const fetchData = async () => {
    try {
      const response = await axios.get(`/amount_history`);
      const fresh = response.data || [];
      setData(fresh);
      writeLocalCache(FUND_CACHE_KEY, fresh);
    } catch (err) {
      console.error('Fetch main fund data failed:', err);
    }
  };

  useEffect(() => {
    fetchData();
    const timers = [];
    const schedulePoll = (callback, delay) => {
      const timer = setTimeout(() => {
        if (!isAfterMarketClose()) {
          callback();
          schedulePoll(callback, delay);
        }
      }, delay);
      timers.push(timer);
    };
    if (!isAfterMarketClose()) schedulePoll(fetchData, 3000);
    return () => timers.forEach(clearTimeout);
  }, []);

  // 图表数据：始终按 5min 聚合
  const todayChartData = useMemo(() => {
    if (!data || data.length === 0) return [];
    return aggregateFundByInterval(data, 5);
  }, [data]);

  // 表格数据：根据开关决定是否聚合（保持原始数据逻辑）
  const todayTableData = useMemo(() => {
    if (!data || data.length === 0) return [];
    if (fiveMinAggEnabled) {
      return aggregateFundByInterval(data, 5);
    }
    // 过了11:30后按1分钟聚合，避免数据过多展示不下
    if (shouldAggregateByOneMin(data)) {
      return aggregateFundByInterval(data, 1);
    }
    const sorted = [...data].sort((a, b) => a[0].localeCompare(b[0]));
    return sorted.map(([timeStr, item]) => ({
      time: timeStr,
      displayTime: formatDisplayTime(timeStr),
      mainMoney: parseMoneyValue(item.mainMoney),
      amountChangeDiff: parseMoneyValue(item.amountChangeDiff),
      rawTime: timeStr,
    }));
  }, [data, fiveMinAggEnabled]);

  const renderChartToContainers = useCallback((chartData, mainContainer, volContainer) => {
    if (chartRef.current) { chartRef.current.remove(); chartRef.current = null; }
    if (volumeChartRef.current) { volumeChartRef.current.remove(); volumeChartRef.current = null; }
    if (!mainContainer) return;

    const sortedData = chartData && chartData.length > 0
      ? [...chartData].sort((a, b) => {
        const ta = a.rawTime || a.time;
        const tb = b.rawTime || b.time;
        return ta.localeCompare(tb);
      })
      : [];

    const today = dayjs().format('YYYY-MM-DD');
    // 浅色主题包下把坐标轴 / 网格 / 参考线从浅色改为深色，避免在白底或浅黄底上看不清
    const lightTone = chartTone === 'light';
    const axisTextColor = lightTone ? 'rgba(15, 23, 42, 0.72)' : 'rgba(255, 255, 255, 0.75)';
    const gridColor = lightTone ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.09)';
    const axisBorderColor = lightTone ? 'rgba(15, 23, 42, 0.2)' : 'rgba(255, 255, 255, 0.18)';
    const priceLineColor = lightTone ? 'rgba(15, 23, 42, 0.35)' : 'rgba(255, 255, 255, 0.35)';
    const mainLineColor = lightTone ? '#4f46e5' : '#a5b4fc';
    const mainTopColor = lightTone ? 'rgba(79, 70, 229, 0.28)' : 'rgba(165, 180, 252, 0.45)';
    const mainBottomColor = lightTone ? 'rgba(79, 70, 229, 0.02)' : 'rgba(165, 180, 252, 0.02)';
    const volLineColor = lightTone ? '#0891b2' : '#67e8f9';
    const volTopColor = lightTone ? 'rgba(8, 145, 178, 0.26)' : 'rgba(103, 232, 249, 0.4)';
    const volBottomColor = lightTone ? 'rgba(8, 145, 178, 0.02)' : 'rgba(103, 232, 249, 0.02)';

    const baseOpts = {
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: axisTextColor, fontSize: 10 },
      grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: axisBorderColor,
        tickMarkFormatter: (time) => {
          return dayjs.unix(time).format('HH:mm');
        },
      },
      localization: {
        timeFormatter: (time) => {
          return dayjs.unix(time).format('HH:mm');
        },
      },
      rightPriceScale: { borderColor: axisBorderColor, autoScale: true, scaleMargins: { top: 0.12, bottom: 0.12 } },
      handleScroll: false,
      handleScale: false,
    };

    const chart = createChart(mainContainer, { ...baseOpts, width: mainContainer.clientWidth, height: mainContainer.clientHeight });
    chartRef.current = chart;

    // 添加一个隐藏的辅助系列，用于锁定 X 轴范围从 09:30 到 15:00
    const dummySeries = chart.addLineSeries({
      color: 'transparent',
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    // 生成全天的时间点 (09:30-11:30, 13:00-15:00)
    const allTimePoints = [];

    // 上午 09:30 - 11:30
    let curr = dayjs(`${today} 09:30`);
    const amEnd = dayjs(`${today} 11:30`);
    while (curr.isBefore(amEnd) || curr.isSame(amEnd)) {
      allTimePoints.push(curr.unix());
      curr = curr.add(1, 'minute');
    }

    // 下午 13:00 - 15:00
    curr = dayjs(`${today} 13:00`);
    const pmEnd = dayjs(`${today} 15:00`);
    while (curr.isBefore(pmEnd) || curr.isSame(pmEnd)) {
      allTimePoints.push(curr.unix());
      curr = curr.add(1, 'minute');
    }

    // 填充隐藏系列，确保 X 轴拥有全天所有的"坑位"
    dummySeries.setData(allTimePoints.map(t => ({ time: t, value: 0 })));

    const series = chart.addAreaSeries({
      lineColor: mainLineColor, topColor: mainTopColor, bottomColor: mainBottomColor,
      lineWidth: 2.5, priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });
    const cData = sortedData.map((item) => {
      const timeStr = item.rawTime || item.time;
      const hh = timeStr.substring(0, 2);
      const mm = timeStr.substring(2, 4);
      const ss = timeStr.substring(4, 6);
      return { time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(), value: parseMoneyValue(item.mainMoney) };
    });
    series.setData(cData);
    series.createPriceLine({ price: -100, color: priceLineColor, lineStyle: LineStyle.Dashed });
    if (cData.length > 0) chart.timeScale().fitContent();

    if (volContainer) {
      const volumeChart = createChart(volContainer, { ...baseOpts, width: volContainer.clientWidth, height: volContainer.clientHeight });
      volumeChartRef.current = volumeChart;

      // 添加一个隐藏的辅助系列，用于锁定 X 轴范围从 09:30 到 15:00
      const volDummySeries = volumeChart.addLineSeries({
        color: 'transparent',
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });

      // 填充隐藏系列，确保 X 轴拥有全天所有的"坑位"
      volDummySeries.setData(allTimePoints.map(t => ({ time: t, value: 0 })));

      const volumeSeries = volumeChart.addAreaSeries({
        lineColor: volLineColor, topColor: volTopColor, bottomColor: volBottomColor,
        lineWidth: 2.5, priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      });
      const vData = sortedData.map((item) => {
        const timeStr = item.rawTime || item.time;
        const hh = timeStr.substring(0, 2);
        const mm = timeStr.substring(2, 4);
        const ss = timeStr.substring(4, 6);
        return { time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(), value: parseMoneyValue(item.amountChangeDiff) };
      });
      volumeSeries.setData(vData);
      if (vData.length > 0) volumeChart.timeScale().fitContent();
    }
  }, [chartTone]);

  useEffect(() => {
    if (chartContainerRef.current) {
      renderChartToContainers(todayChartData, chartContainerRef.current, volumeChartContainerRef.current);
    }
  }, [todayChartData, renderChartToContainers]);

  useEffect(() => {
    const handleResize = () => {
      if (chartRef.current && chartContainerRef.current) chartRef.current.applyOptions({ width: chartContainerRef.current.clientWidth });
      if (volumeChartRef.current && volumeChartContainerRef.current) volumeChartRef.current.applyOptions({ width: volumeChartContainerRef.current.clientWidth });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const renderTableData = () => {
    if (!todayTableData || todayTableData.length === 0) return null;
    const sorted = [...todayTableData].sort((a, b) => (b.rawTime || b.time).localeCompare(a.rawTime || a.time));
    return sorted.map((item, index) => {
      const timeStr = item.rawTime || item.time;
      const mainMoney = parseMoneyValue(item.mainMoney);
      // 与盯盘页口径一致：增量 = 本桶累计值 − 相邻上一桶（更早）累计值
      const prevItem = index + 1 < sorted.length ? sorted[index + 1] : null;
      const diff = prevItem ? mainMoney - parseMoneyValue(prevItem.mainMoney) : 0;
      if (!fiveMinAggEnabled && diff === 0) return null;
      const dt = item.displayTime || formatDisplayTime(timeStr);
      const isBigOutflow = diff <= -4;
      const isBigInflow = diff >= 4;
      return (
        <div key={timeStr} className={`data-item ${mainMoney >= 0 ? 'up' : 'down'} ${isBigOutflow ? 'big-outflow' : ''} ${isBigInflow ? 'big-inflow' : ''}`}>
          <span className="item-time">{dt}</span>
          <span className={`item-value ${mainMoney >= 0 ? 'up' : 'down'}`}>
            {mainMoney >= 0 ? '+' : ''}{mainMoney.toFixed(2)}
            {diff !== 0 && (
              <span className={`item-diff ${diff >= 0 ? 'up' : 'down'} ${isBigOutflow ? 'big-outflow-text' : ''} ${isBigInflow ? 'big-inflow-text' : ''}`}>
                {diff >= 0 ? '+' : ''}{diff.toFixed(2)}
              </span>
            )}
          </span>
        </div>
      );
    });
  };

  const latestToday = todayChartData.length ? todayChartData[todayChartData.length - 1] : null;
  const latestMainMoney = latestToday ? latestToday.mainMoney : null;
  const latestVolume = latestToday ? latestToday.amountChangeDiff : null;

  return (
    <div className="ob-module ob-fund-module">
      {/* 第一行：主力资金 + 资金明细 + 成交量（三列同行） */}
      <div className="ob-fund-row">
        <div className="ob-fund-chart-card ob-fund-chart-main">
          <div className="ob-fund-chart-header">
            <span className="ob-fund-chart-title">主力资金</span>
            <span className="ob-fund-chart-value" style={{ color: '#fde68a' }}>
              {latestMainMoney !== null && latestMainMoney !== undefined ? `${latestMainMoney >= 0 ? '+' : ''}${latestMainMoney.toFixed(2)}` : '-'}
            </span>
          </div>
          <div className="ob-fund-chart-body">
            <div ref={chartContainerRef} style={{ width: '100%', height: '100%' }} />
          </div>
        </div>
        <div className="ob-fund-detail">
          <div className="ob-fund-detail-header">
            <span className="ob-fund-detail-title">资金数据</span>
            <div className="ob-fund-filter-row">
              <label className="ob-fund-switch-label">
                <AntSwitch size="small" checked={fiveMinAggEnabled} onChange={setFiveMinAggEnabled} />
                <span>5min</span>
              </label>
            </div>
          </div>
          <div className="ob-fund-table-wrapper">
            {renderTableData()}
          </div>
        </div>
        <div className="ob-fund-chart-card ob-fund-chart-volume">
          <div className="ob-fund-chart-header">
            <span className="ob-fund-chart-title">成交量</span>
            <span className="ob-fund-chart-value" style={{ color: '#a5f3fc' }}>
              {latestVolume !== null && latestVolume !== undefined ? `${latestVolume >= 0 ? '+' : ''}${latestVolume.toFixed(2)}` : '-'}
            </span>
          </div>
          <div className="ob-fund-chart-body">
            <div ref={volumeChartContainerRef} style={{ width: '100%', height: '100%' }} />
          </div>
        </div>
      </div>
    </div>
  );
};

// ==================== 自选股 3 日涨幅前五（创业板+主板 / 科创板 上下分行） ====================
const formatSlope = (v) => (
  v === null || v === undefined || Number.isNaN(Number(v))
    ? '--'
    : `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}°`
);

// 指数 3 日线斜率状态文案：正斜率披露由负转正第几天，负斜率披露由正转负第几天
const slopeTurnText = (gate) => {
  if (!gate || gate.slope === null || gate.slope === undefined) return '指数 3 日线斜率数据不足';
  const slope = Number(gate.slope);
  if (slope >= 0) {
    if (gate.turnedPosToday) return '指数今日由负转正';
    const d = gate.daysSinceTurnPos;
    if (d === null || d === undefined) return '指数处于正斜率区间';
    return d === 0 ? '指数今日由负转正' : `指数由负转正第 ${d} 天`;
  }
  if (gate.turnedNegToday) return '指数今日由正转负';
  const d = gate.daysSinceTurnNeg;
  if (d === null || d === undefined) return '指数处于负斜率区间';
  return d === 0 ? '指数今日由正转负' : `指数由正转负第 ${d} 天`;
};

// ==================== 多选模式弹窗 ====================
// 勾选当下需要同时使用的策略模式，保存后缓存到后端（strategy_mode.json），
// 后端买点诊断按全部勾选模式并行执行；卖点诊断不受影响（按每笔持仓自身策略独立诊断）
const MultiModeModal = ({ open, onClose, onSaved }) => {
  const [checked, setChecked] = useState([]);
  const [saving, setSaving] = useState(false);

  // 打开时回显：优先后端持久化配置，失败回退本地缓存
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetchStrategyModes().then((modes) => {
      if (!alive) return;
      setChecked(cacheStrategyModes(modes || getStrategyModes()));
    });
    return () => { alive = false; };
  }, [open]);

  const toggleMode = (value, isChecked) => {
    setChecked((prev) => (isChecked ? [...prev, value] : prev.filter((m) => m !== value)));
  };

  const handleSave = async () => {
    if (checked.length === 0) {
      toast.warning('请至少勾选一种模式');
      return;
    }
    setSaving(true);
    try {
      const list = setStrategyModes(checked); // 本地缓存 + 广播 + POST /set_strategy_modes 缓存到后端
      setStrategyMode(MODE_MULTI); // 下拉显示「多选模式」；后端多选列表已由上一行单独缓存
      toast.success(`多选模式已保存：同时诊断 ${list.length} 种模式（${list.map((m) => STRATEGY_MODE_OPTIONS.find((o) => o.value === m)?.label || m).join('、')}）`);
      onSaved?.();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="多选模式 · 勾选需要同时诊断的策略"
      open={open}
      onCancel={onClose}
      onOk={handleSave}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      okButtonProps={{ disabled: checked.length === 0 }}
      width={440}
      destroyOnClose
    >
      <div style={{ color: 'rgba(0,0,0,0.55)', fontSize: 12, marginBottom: 12 }}>
        保存后缓存到后端：以后买点诊断统计会同时按勾选的全部模式并行执行；卖点诊断仍按每笔持仓自身所属模式独立进行。
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {MULTI_CHECKABLE_OPTIONS.map((o) => (
          <Checkbox
            key={o.value}
            checked={checked.includes(o.value)}
            onChange={(e) => toggleMode(o.value, e.target.checked)}
          >
            {o.label}
          </Checkbox>
        ))}
      </div>
    </Modal>
  );
};

// 单个模式的股票列表模块（按传入 mode 独立取数 / 渲染）：
//   tech_attack            → 科技进攻 · 3日涨幅榜
//   highest_3d_gain        → 3日涨幅最大 · 3日涨幅榜（选股不含「涨幅接近按抗分歧优先」，与回测 highest_3d_gain 同口径）
//   hot_money_extreme_win  → 情绪游资-极致胜率 · 龙头列表（顺周期 + 逆周期）
//   attack_defense         → 攻防兼备 · 涨幅榜 / 龙头列表（双列并示）
//   wash_fusion_extreme_odds → 情绪游资-极致赔率 · 首板/二板候选池
// 多选模式下由 TopChange3dModule 按勾选列表逐个渲染本模块（showModeSwitch 仅首个模块展示模式下拉）
// 开盘实战模式 → 回测页策略 id（策略说明弹窗复用回测页内容，2026-11-04）
const HELP_STRATEGY_MAP = {
  tech_attack: 'highest_3d_gain',
  [MODE_HIGHEST_3D_GAIN]: 'highest_3d_gain',
  attack_defense: 'highest_3d_gain',
  hot_money_extreme_win: 'hot_money_extreme_win',
  wash_fusion_extreme_odds: 'wash_fusion_extreme_odds',
  ice_rebound: 'ice_rebound_first_hit_5',
  [MODE_BLOCK_CLIMAX]: 'block_climax_5',
};

// 两组候选列表的展示顺序（2026-11-04 用户要求）：
//   某组为空 → 空组排最后，有内容的排最前；
//   两组都有内容 → 数量少的一组排最前。
// 返回 [A 组 order, B 组 order]（flex order 值，1 在前 2 在后）
const computeGroupOrders = (aCount, bCount) => {
  if (aCount === 0 && bCount === 0) return [1, 2];
  if (aCount === 0) return [2, 1];
  if (bCount === 0) return [1, 2];
  return aCount <= bCount ? [1, 2] : [2, 1];
};

// 候选股排名口径（2026-11-14 用户要求）：顺周期 / 逆周期均按「强度分 − 差劲分」（delta）降序排名，
// 缺失 delta 的排在最后；临近异动（10/30 日窗口剩余涨幅 ≤ 10%）的个股已由后端过滤，前端不再处理
const deltaRankValue = (s) => {
  const v = s?.delta;
  return v != null && Number.isFinite(Number(v)) ? Number(v) : -Infinity;
};
const byDeltaDesc = (a, b) => deltaRankValue(b) - deltaRankValue(a);

const ModeStockModule = ({ mode: modeProp, buyPointHit = false, showModeSwitch = true, multiLabel = '' }) => {
  const mode = modeProp;
  const isExtreme = mode === MODE_EXTREME_WIN;
  const isDefense = mode === MODE_ATTACK_DEFENSE;
  const isWashFusion = mode === MODE_WASH_FUSION;
  const isIceRebound = mode === MODE_ICE_REBOUND;
  // 板块集体高潮5%（2026-12-25 用户新增）：候选列表来自 block_climax 快照接口与 WS，不拉涨幅榜/龙头列表
  const isBlockClimax = mode === MODE_BLOCK_CLIMAX;
  // 3日涨幅最大（2026-12-16）：候选列表与科技进攻同源（3 日涨幅榜），但唯一买点候选
  // 不含「涨幅接近按抗分歧优先」（由 mode 参数通知后端关闭），选股口径对齐回测 highest_3d_gain
  const isPureGain = mode === MODE_HIGHEST_3D_GAIN;
  // 策略说明弹窗：当前打开的说明所对应的回测策略 id（null 表示关闭）
  const [helpStrategy, setHelpStrategy] = useState(null);
  // 2026-11-14 用户要求：候选股列表卡片不走任何本地缓存，进入页面即实时请求最新数据
  const [data, setData] = useState(null);        // 科技进攻：自选股 3 日涨幅榜
  const [leaderData, setLeaderData] = useState(null); // 情绪游资-极致胜率：龙头列表
  // 龙头列表 10 日 / 30 日异动基准与分类指数实时点位（与龙二波抽屉口径一致）
  const [abnormalBasis, setAbnormalBasis] = useState({});
  const [indexQuotes, setIndexQuotes] = useState({});
  // 点击股票名称打开 K 线弹窗
  const [selectedStock, setSelectedStock] = useState(null);
  const [klineVisible, setKlineVisible] = useState(false);
  // 卡片右上角手动刷新：强制重拉涨幅榜 + 龙头列表（含指数斜率），不用缓存
  const [refreshing, setRefreshing] = useState(false);
  // 首屏加载态（2026-11-14 用户要求）：进入页面加载完成前展示 loading，而不是先闪一个「暂无数据」空态
  const [loading, setLoading] = useState(true);
  // 只看符合条件：开启后仅展示完全符合条件的个股（后端 qualifiedTop，按 3 日涨幅降序），默认关闭
  const [onlyQualified, setOnlyQualified] = useState(true);
  // 显示涨幅开关（2026-11-03 用户要求）：科技进攻 / 极致胜率默认展示今日涨幅列
  const [showChange, setShowChange] = useState(true);
  // 涨幅列隐藏时同步收缩表格网格列数，保持单元格对齐
  const techGrid = showChange ? undefined : '22px minmax(0, 1fr) 54px';
  const ewGrid = showChange ? undefined : '22px minmax(0, 1fr) 54px 58px 58px';
  const revGrid = showChange ? '22px minmax(0, 1fr) 58px 54px 58px 58px' : '22px minmax(0, 1fr) 54px 58px 58px';

  // 10/30 日异动列：与龙二波抽屉一致，交易所逐日求和口径（每日「个股涨幅 − 对应指数涨幅」算术求和），
  // needPct 为假设明日指数不涨不跌时，明日触发异动还需的涨幅（已触发单独标注）
  const getAbnormalCols = (s) => {
    const basis = abnormalBasis[String(s?.code || '').toLowerCase()];
    const price = Number(s?.px);
    if (!basis || !Number.isFinite(price) || price <= 0) return { d10: null, d30: null };
    const idxQuote = indexQuotes?.[basis.indexCode];
    const rows = getAbnormalWindowRows(basis, price, idxQuote);
    return {
      d10: rows.find((r) => r.days === 10) || null,
      d30: rows.find((r) => r.days === 30) || null,
    };
  };
  const renderAbnormalCell = (row, title) => {
    if (!row || row.needPct == null) return <span className="ob-col-abn" title={title}>--</span>;
    if (row.triggered) return <span className="ob-col-abn triggered" title={title}>已触发</span>;
    return (
      <span className={`ob-col-abn ${row.near ? 'near' : ''}`} title={title}>
        {`${Math.round(row.needPct)}%`}
      </span>
    );
  };
  // 情绪游资-极致赔率：双候选池（首板起爆 / 二板起爆），实时请求 + 后端 3s WS 推送刷新（不读本地缓存）
  const [wfData, setWfData] = useState(null);
  const [wfRefreshing, setWfRefreshing] = useState(false);
  // 冰点反弹-率先冲击5%：快照（门禁/候选池/当日信号），5s 轮询 + WS 推送刷新（不读本地缓存）
  const [irData, setIrData] = useState(null);
  const [irRefreshing, setIrRefreshing] = useState(false);
  // 板块集体高潮5%：快照（高潮板块/区间候选/当日信号），5s 轮询 + WS 推送刷新（不读本地缓存）
  const [bcData, setBcData] = useState(null);
  const [bcRefreshing, setBcRefreshing] = useState(false);
  // 多选模式弹窗（2026-11-04 新增）：下拉选择「多选模式」时打开，勾选的模式列表缓存到后端
  const [multiModalOpen, setMultiModalOpen] = useState(false);
  // 模式下拉统一入口：选「多选模式」打开勾选弹窗（不动当前单模式）；其余照常切换单模式
  const handleModeSelect = useCallback((v) => {
    if (v === MODE_MULTI) {
      setMultiModalOpen(true);
      return;
    }
    setStrategyMode(v);
  }, []);
  const cybPassed = data?.cybGate?.passed === true;
  const starPassed = data?.starGate?.passed === true;

  // 2026-11-14 用户要求：不限时段实时轮询（收盘 / 非交易时间也每 5s 请求最新数据），不依赖任何缓存
  //   tech_attack            → /top_gainers_by_market（limit=10，每市场最多 10 只，合并后展示前十）
  //   hot_money_extreme_win  → /hot_money_leader_list（除 delta≥30 与上证斜率>0 外全部买点条件满足）
  //   attack_defense         → 两个接口同时拉（科技进攻 + 情绪游资双策略并示）
  const fetchStocks = useCallback(async () => {
    // 情绪游资-极致赔率：候选池来自 wash_fusion 专属接口与 WS，不拉涨幅榜/龙头列表
    if (isWashFusion) return;
    // 冰点反弹：候选池来自 ice_rebound 快照接口与 WS，不拉涨幅榜/龙头列表
    if (isIceRebound) return;
    // 板块集体高潮：候选池来自 block_climax 快照接口与 WS，不拉涨幅榜/龙头列表
    if (isBlockClimax) return;
    // 2026-11-14 用户要求：所有请求都让后端强制重算、绕过缓存直接拿最新数据
    const refreshFlag = 1;
    // 攻防兼备需要同时拉两份数据，改为并行请求（原先串行等待两个接口，首屏耗时翻倍）
    const tasks = [];
    if (isExtreme || isDefense) {
      tasks.push(
        axios.post(`/hot_money_leader_list`, { limit: 50, force: refreshFlag })
          .then(async (res) => {
            const d = res.data?.data || null;
            setLeaderData(d);
            // 10/30 日异动列：顺周期 + 逆周期个股的异动基准与分类指数实时点位
            const codes = [...(d?.stocks || []), ...(d?.reverse?.stocks || [])]
              .map((s) => String(s?.code || '').toLowerCase())
              .filter((c) => /^(sh|sz)\d{6}$/.test(c));
            if (codes.length > 0) {
              const [basisData, quotes] = await Promise.all([
                fetchAbnormalBasis(codes).catch(() => ({})),
                fetchIndexQuotes().catch(() => ({})),
              ]);
              setAbnormalBasis(basisData || {});
              setIndexQuotes(quotes || {});
            }
          })
          .catch((err) => console.error('获取情绪游资龙头列表失败:', err))
      );
    }
    if (!isExtreme) {
      tasks.push(
        // mode 透传后端：「3日涨幅最大」模式下唯一买点候选不含「涨幅接近按抗分歧优先」（其余模式忽略）
        axios.post(`/top_gainers_by_market`, { limit: 10, force: refreshFlag, mode })
          .then((res) => {
            setData(res.data?.data || null);
          })
          .catch((err) => console.error('获取自选股 3 日涨幅榜失败:', err))
      );
    }
    try {
      await Promise.all(tasks);
    } finally {
      // 无论成功失败都结束首屏 loading，避免接口全部失败时卡片一直转圈
      setLoading(false);
    }
  }, [mode, isExtreme, isDefense, isWashFusion, isIceRebound, isBlockClimax]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    const startedAt = Date.now();
    try {
      await fetchStocks();
      // 保证刷新有可感知的卡片级 loading（后端命中缓存时可能几十毫秒返回）
      await sleep(Math.max(0, 500 - (Date.now() - startedAt)));
    } finally {
      setRefreshing(false);
    }
  }, [fetchStocks]);

  // 情绪游资-极致赔率：首次加载 / 手动刷新拉快照（含实时价/竞价/状态），之后由 WS 每 3s 覆盖
  const fetchWashFusion = useCallback(async () => {
    try {
      // 不走任何缓存，每次都让后端强制重算返回最新候选池
      const res = await axios.get(`/wash_fusion_extreme_odds_snapshot`, {
        params: { refresh: 1 },
      });
      const d = res.data?.data;
      if (d) setWfData(d);
    } catch (err) {
      console.error('获取情绪游资-极致赔率候选池失败:', err);
    } finally {
      // 无论成功失败都结束首屏 loading，避免接口异常时卡片一直转圈
      setLoading(false);
    }
  }, []);

  const handleWfRefresh = useCallback(async () => {
    setWfRefreshing(true);
    const startedAt = Date.now();
    try { await fetchWashFusion(); } finally {
      // 保证刷新有可感知的 loading（后端缓存命中时可能几十毫秒返回）
      await sleep(Math.max(0, 500 - (Date.now() - startedAt)));
      setWfRefreshing(false);
    }
  }, [fetchWashFusion]);

  useEffect(() => {
    if (!isWashFusion) return undefined;
    fetchWashFusion();
    const unsub = subscribeWashFusionCandidatesPush((msg) => {
      if (!msg?.data) return;
      setWfData(msg.data);
    });
    return unsub;
  }, [isWashFusion, fetchWashFusion]);

  // 冰点反弹-率先冲击5%：5s 轮询快照（门禁/候选池/当日信号）+ WS 推送刷新，不读本地缓存
  const fetchIceRebound = useCallback(async () => {
    try {
      const res = await axios.get(`/ice_rebound_snapshot`);
      const d = res.data?.data;
      if (d) setIrData(d);
    } catch (err) {
      console.error('获取冰点反弹快照失败:', err);
    } finally {
      // 无论成功失败都结束首屏 loading，避免接口异常时卡片一直转圈
      setLoading(false);
    }
  }, []);

  const handleIrRefresh = useCallback(async () => {
    setIrRefreshing(true);
    const startedAt = Date.now();
    try { await fetchIceRebound(); } finally {
      // 保证刷新有可感知的 loading（后端缓存命中时可能几十毫秒返回）
      await sleep(Math.max(0, 500 - (Date.now() - startedAt)));
      setIrRefreshing(false);
    }
  }, [fetchIceRebound]);

  useEffect(() => {
    if (!isIceRebound) return undefined;
    fetchIceRebound();
    const timer = setInterval(fetchIceRebound, 5000);
    const unsub = subscribeIceReboundCandidatesPush((msg) => {
      if (!msg?.data) return;
      setIrData(msg.data);
    });
    return () => {
      clearInterval(timer);
      unsub();
    };
  }, [isIceRebound, fetchIceRebound]);

  // 板块集体高潮5%：5s 轮询快照（高潮板块/区间候选/当日信号）+ WS 推送刷新，不读本地缓存
  const fetchBlockClimax = useCallback(async () => {
    try {
      const res = await axios.get(`/block_climax_snapshot`);
      const d = res.data?.data;
      if (d) setBcData(d);
    } catch (err) {
      console.error('获取板块集体高潮快照失败:', err);
    } finally {
      // 无论成功失败都结束首屏 loading，避免接口异常时卡片一直转圈
      setLoading(false);
    }
  }, []);

  const handleBcRefresh = useCallback(async () => {
    setBcRefreshing(true);
    const startedAt = Date.now();
    try { await fetchBlockClimax(); } finally {
      // 保证刷新有可感知的 loading（后端缓存命中时可能几十毫秒返回）
      await sleep(Math.max(0, 500 - (Date.now() - startedAt)));
      setBcRefreshing(false);
    }
  }, [fetchBlockClimax]);

  useEffect(() => {
    if (!isBlockClimax) return undefined;
    fetchBlockClimax();
    const timer = setInterval(fetchBlockClimax, 5000);
    const unsub = subscribeBlockClimaxCandidatesPush((msg) => {
      if (!msg?.data) return;
      setBcData(msg.data);
    });
    return () => {
      clearInterval(timer);
      unsub();
    };
  }, [isBlockClimax, fetchBlockClimax]);

  // 后端实时推送按「全局策略模式」运行：进入页面时与后端对账一次（2026-11-16 用户反馈）。
  // 本地显示极致赔率而后端仍停留在其他模式时，后端不轮询也不推送（列表看着实时，实际不会更新），
  // 这里自动把后端模式纠偏为当前页面模式。
  // 2026-11-16 补充：仅在后端多选列表为空（纯单模式状态）时才纠偏——多选列表非空时线上诊断
  // 集合由弹窗勾选列表决定，此处不得用单选回传覆盖（原实现会触发后端 setMode，误伤多选配置）
  useEffect(() => {
    if (!isWashFusion || getStrategyMode() !== MODE_WASH_FUSION) return undefined;
    let cancelled = false;
    axios.get(`/get_strategy_modes`)
      .then((res) => {
        const modes = Array.isArray(res.data?.data?.modes) ? res.data.data.modes : [];
        if (!cancelled && modes.length === 0) setStrategyMode(MODE_WASH_FUSION);
      })
      .catch(() => { /* 对账失败不影响展示 */ });
    return () => { cancelled = true; };
  }, [isWashFusion]);

  // 合并榜单：后端已按门槛筛选市场、按 3 日涨幅降序取前十，并补充 excludeReason（2026-10-22）
  const mergedList = useMemo(() => data?.mergedTop || [], [data]);
  // 只看符合条件榜单：后端全量扫描得到的完全符合条件个股，已按 3 日涨幅降序，首位即买点候选
  const qualifiedList = useMemo(() => data?.qualifiedTop || [], [data]);
  // 集合竞价阶段（交易日 9:15-9:30）：当日分时不足 5 分钟，抗分歧指数必然算不出，
  // 后端会把所有个股标注为「抗分歧缺失 / 抗分歧<9」，导致「只看符合条件」榜单恒为空（2026-11-16 用户反馈）。
  // 竞价阶段改为回退展示全部候选（当日涨幅已由后端实时快照补齐为竞价涨幅），开盘后自动恢复严格筛选。
  const auctionNow = dayjs();
  const auctionHHmm = Number(auctionNow.format('HHmm'));
  const isAuctionPhase = isTradingDay(auctionNow.toDate()) && auctionHHmm >= 915 && auctionHHmm < 930;
  const techAuctionFallback = onlyQualified && isAuctionPhase && qualifiedList.length === 0;
  // 科技进攻列当前展示的榜单（开关开启时只展示完全符合条件的个股；竞价阶段无符合条件个股时回退展示全部候选）
  const techList = techAuctionFallback || !onlyQualified ? mergedList : qualifiedList;

  // 情绪游资龙头列表（后端已按 delta 降序返回全部达标股；attack_defense 模式下也计算，供顺周期列展示）
  const showEwCols = isExtreme || isDefense;
  const leaderList = useMemo(() => (showEwCols ? (leaderData?.stocks || []) : []), [showEwCols, leaderData]);
  // 逆周期（反向抱团龙头）：池全部 + 择时状态（列表下半部分）
  const reverse = leaderData?.reverse || null;
  const reverseList = useMemo(() => (showEwCols ? (reverse?.stocks || []) : []), [showEwCols, reverse]);
  // 临近异动过滤已下沉到后端（/hot_money_leader_list），这里只按「强度分 − 差劲分」降序排名
  const leaderVisible = leaderList.slice().sort(byDeltaDesc);
  // 逆周期排序（2026-11-16 用户要求）：已命中 1/2 的排最前、0/2 的靠后，各分组内部按「强度分 − 差劲分」降序
  const byHitThenDeltaDesc = (a, b) =>
    ((b.hitCount || 0) - (a.hitCount || 0)) || (deltaRankValue(b) - deltaRankValue(a));
  const reverseVisible = reverseList.slice().sort(byHitThenDeltaDesc);
  // 顺周期 / 逆周期两组：为空者置后；两组都有内容时内容少的在前；
  // 任一组 ≤ 2 只时不做均分高度，直接由内容撑开（2026-11-04 用户要求）
  const [ewOrder, reverseOrder] = computeGroupOrders(leaderVisible.length, reverseVisible.length);
  const ewSplit = leaderVisible.length > 2 && reverseVisible.length > 2;
  const indexSlope = leaderData?.indexSlope;
  const slopeOk = indexSlope != null && Number(indexSlope) > 0;
  const reverseSlope = reverse?.slopeClose ?? null;
  const reverseSlopeOk = reverse?.eligible === true;

  useEffect(() => {
    fetchStocks();
    const timer = setInterval(fetchStocks, 5000);
    return () => clearInterval(timer);
  }, [fetchStocks]);

  // 切换策略模式时重新进入首屏加载态：避免先闪出上一模式（或空）的列表，等新数据返回再渲染
  useEffect(() => {
    setLoading(true);
  }, [mode]);

  // 全局唯一推荐标的：后端 pickCode（已应用市场门槛、3日涨幅过热剔除与「涨幅领先但当日爆发力不足」顺延）；
  // 未入选买点的原因见行内 excludeReason
  const globalPick = useMemo(() => {
    if (data?.pickCode) return mergedList.find(s => s.code === data.pickCode) || null;
    return mergedList.find(s => s.isCandidate) || null;
  }, [mergedList, data]);

  // ==================== 情绪游资-极致赔率：首板起爆 / 二板起爆 双列表 ====================
  if (isWashFusion) {
    const firstList = wfData?.firstBoard || [];
    const secondList = wfData?.secondBoard || [];
    // 首板 / 二板两组：为空者置后；两组都有内容时内容少的在前；
    // 任一组 ≤ 2 只时不做均分高度，直接由内容撑开（2026-11-04 用户要求）
    const [fbOrder, sbOrder] = computeGroupOrders(firstList.length, secondList.length);
    const wfSplit = firstList.length > 2 && secondList.length > 2;
    const rules = wfData?.rules || {};
    const pct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
      ? '--'
      : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
    // 候选行 tag 最多展示 4 个字，超出部分用「...」省略
    const wfTag = (text) => {
      const str = text == null ? '' : String(text);
      return str.length > 4 ? `${str.slice(0, 4)}...` : str;
    };
    const wfRow = (s, idx, keyPrefix) => {
      // 只认后端真实命中标记（hit）：status 仅用于涨停等展示，不再据此判断买点触发
      const buyHit = s.hit === true;
      return (
      <div className="ob-gainer-row ob-gainer-row-wf ob-gainer-row-wf-nostatus" key={`${keyPrefix}-${s.code}-${idx}`}>
        <span className={`ob-rank ${idx < 3 ? 'ob-rank-' + (idx + 1) : ''}`}>{idx + 1}</span>
        <span className="ob-gainer-name-cell">
          <span
            className="ob-stock-name ob-stock-name-clickable"
            title="点击查看K线"
            onClick={() => { setSelectedStock({ code: s.code, stockName: s.name, change: s.change }); setKlineVisible(true); }}
          >{s.name}</span>
          {/* 买点触发时隐藏板块 tag，避免股票名称被挤成「利...」 */}
          {!buyHit && <span className="ob-gainer-market cyb">{wfTag(s.board ? `${s.board} 板` : '--')}</span>}
          {buyHit ? <span className="ob-gainer-buyflag">买点触发</span> : null}
          {s.status === 'limit_open' && <span className="ob-gainer-limitup">涨停</span>}
          {s.washout?.washDays != null && <span className="ob-gainer-reason">洗盘 {s.washout.washDays} 日</span>}
        </span>
        <span className={`ob-change-cell ${Number(s.change) >= 0 ? 'ob-up' : 'ob-down'}`}>
          {pct(s.change)}
        </span>
        <span className={`ob-change-cell ${Number(s.auctionGap) >= 0 ? 'ob-up' : 'ob-down'}`}>
          {pct(s.auctionGap)}
        </span>
        <span className="ob-gainer-resilience">
          {s.totalMvYi != null ? `${Number(s.totalMvYi).toFixed(2)}亿` : '--'}
        </span>
      </div>
      );
    };

    return (
      <div className="ob-module ob-rank3-module">
        {wfRefreshing && (
          <div className="ob-refresh-mask">
            <Spin size="large" />
          </div>
        )}
        <div className="ob-module-header">
          <div className="ob-module-title" title="情绪游资-极致赔率 · 首板/二板候选池">
            <CrownOutlined className="ob-module-icon" />
            <span>情绪游资-极致赔率</span>
            <Tooltip title="策略说明">
              <QuestionCircleOutlined
                className="ob-help-icon"
                onClick={() => setHelpStrategy(HELP_STRATEGY_MAP[MODE_WASH_FUSION])}
              />
            </Tooltip>
          </div>
          <div className="ob-module-actions">
            {wfData?.pushing === false && (
              <Tooltip title="后端当前未在极致赔率模式运行：候选列表不会实时刷新，也不会推送买点卡片">
                <span className="ob-total-tag ob-wf-no-push">实时推送未开启</span>
              </Tooltip>
            )}
            {showModeSwitch && (
              <Select
                size="small"
                className="ob-mode-switch"
                // 多选模式下每个卡片按各自模式取数，但下拉需回填「多选模式」而不是首个勾选模式
                value={multiLabel ? MODE_MULTI : mode}
                options={STRATEGY_MODE_OPTIONS}
                onSelect={handleModeSelect}
                popupMatchSelectWidth={false}
                style={{ fontSize: 12 }}
                title="切换策略模式"
                classNames={{ popup: { root: 'ob-mode-dropdown' } }}
              />
            )}
            <button className="ob-refresh-btn" onClick={handleWfRefresh} disabled={wfRefreshing} title="刷新候选池">
              <ReloadOutlined spin={wfRefreshing} />
            </button>
          </div>
        </div>
        <div className={`ob-gainer-body defense ${wfSplit ? 'split' : 'single'}`}>
          <div className="ob-gainer-col" style={{ order: fbOrder }}>
            <div className="ob-gainer-col-head ob-gainer-col-head-between">
              <span className="ob-gainer-section-label">首板起爆 · {firstList.length}</span>
              <span className="ob-total-tag">9:25-9:30 每 {rules.auctionRemindSeconds ?? 30}s 提醒</span>
            </div>
            <div className="ob-gainer-head ob-gainer-head-wf ob-gainer-head-wf-nostatus">
              <span>#</span>
              <span>股票</span>
              <span>当日</span>
              <span>竞价</span>
              <span>总市值</span>
            </div>
            {loading ? (
              <div className="ob-empty-mini ob-gainer-empty"><Spin size="small" /></div>
            ) : firstList.length === 0 ? (
              <div className="ob-empty-mini ob-gainer-empty">暂无首板起爆候选</div>
            ) : firstList.map((s, idx) => wfRow(s, idx, 'fb'))}
          </div>
          <div className="ob-gainer-col" style={{ order: sbOrder }}>
            <div className="ob-gainer-col-head ob-gainer-col-head-between">
              <span className="ob-gainer-section-label">二板起爆 · {secondList.length}</span>
              <span className="ob-total-tag">9:30-14:30 盘中 +{rules.buyTriggerPct ?? 8}% 触发</span>
            </div>
            <div className="ob-gainer-head ob-gainer-head-wf ob-gainer-head-wf-nostatus">
              <span>#</span>
              <span>股票</span>
              <span>当日</span>
              <span>竞价</span>
              <span>总市值</span>
            </div>
            {loading ? (
              <div className="ob-empty-mini ob-gainer-empty"><Spin size="small" /></div>
            ) : secondList.length === 0 ? (
              <div className="ob-empty-mini ob-gainer-empty">暂无二板起爆候选</div>
            ) : secondList.map((s, idx) => wfRow(s, idx, 'sb'))}
          </div>
        </div>
        <StockKLineModal
          visible={klineVisible}
          onCancel={() => setKlineVisible(false)}
          code={selectedStock?.code}
          stockInfo={{ name: selectedStock?.stockName, change: selectedStock?.change }}
        />
        {showModeSwitch && <MultiModeModal open={multiModalOpen} onClose={() => setMultiModalOpen(false)} />}
        <StrategyRuleModal
          open={!!helpStrategy}
          onClose={() => setHelpStrategy(null)}
          strategy={helpStrategy}
          label={STRATEGY_MODE_OPTIONS.find((o) => o.value === (helpStrategy === 'highest_3d_gain' ? 'tech_attack' : helpStrategy))?.label || ''}
        />
      </div>
    );
  }

  // ==================== 冰点反弹 · 率先冲击5%：情绪门禁横幅 + 候选池单列（按涨幅/市值筛选，展示全部） ====================
  if (isIceRebound) {
    // minute(如 937) → '09:37'
    const irFmtMinute = (m) => {
      const n = Number(m);
      if (m == null || !Number.isFinite(n) || n <= 0) return '--';
      return `${String(Math.floor(n / 100)).padStart(2, '0')}:${String(Math.round(n % 100)).padStart(2, '0')}`;
    };
    const irPct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
      ? '--'
      : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
    const gates = irData?.gates || {};
    const gateOpen = irData?.gateOpen === true;
    const dayEvent = irData?.dayEvent || null;
    // 非交易日/非盘中：后端用最近交易日数据生成展示快照（fallback=true），列表照常展示
    const isFallback = irData?.fallback === true;
    const dataDate = irData?.dataDate;
    const irDateText = (d) => {
      const s = String(d || '');
      return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '--';
    };
    // 候选列表与门禁解耦：后端不受情绪门禁/时间门禁影响，始终按「首次（或最新）涨幅 +5%~+8% 且总市值 ≥300 亿」
    // 返回当前候选池中的全部个股（2026-11-29 用户要求），前端不再截断条数
    const candidates = irData?.candidates || [];
    return (
      <div className="ob-module ob-rank3-module">
        {irRefreshing && (
          <div className="ob-refresh-mask">
            <Spin size="large" />
          </div>
        )}
        <div className="ob-module-header">
          <div className="ob-module-title" title="冰点反弹-率先冲击5% · 候选池">
            <CrownOutlined className="ob-module-icon" />
            <span>冰点反弹 · 率先冲击5%</span>
            <Tooltip title="策略说明">
              <QuestionCircleOutlined
                className="ob-help-icon"
                onClick={() => setHelpStrategy(HELP_STRATEGY_MAP[MODE_ICE_REBOUND])}
              />
            </Tooltip>
          </div>
          <div className="ob-module-actions">
            {irData?.pushing === false && (
              <Tooltip title="后端当前未在冰点反弹模式运行：候选列表不会实时刷新，也不会推送买点卡片">
                <span className="ob-total-tag ob-wf-no-push">实时推送未开启</span>
              </Tooltip>
            )}
            {showModeSwitch && (
              <Select
                size="small"
                className="ob-mode-switch"
                // 多选模式下每个卡片按各自模式取数，但下拉需回填「多选模式」而不是首个勾选模式
                value={multiLabel ? MODE_MULTI : mode}
                options={STRATEGY_MODE_OPTIONS}
                onSelect={handleModeSelect}
                popupMatchSelectWidth={false}
                style={{ fontSize: 12 }}
                title="切换策略模式"
                classNames={{ popup: { root: 'ob-mode-dropdown' } }}
              />
            )}
            <button className="ob-refresh-btn" onClick={handleIrRefresh} disabled={irRefreshing} title="刷新候选池">
              <ReloadOutlined spin={irRefreshing} />
            </button>
          </div>
        </div>
        {/* 情绪门禁横幅：gateOpen 决定今日可出手 / 不买；门禁未过时候选列表仍照常展示 */}
        <div className={`ob-gainer-gate-note ${gateOpen ? 'both' : 'none'}`}>
          {isFallback ? `非实时快照 · 最近交易日 ${irDateText(dataDate)} · ` : ''}
          {gateOpen
            ? `情绪冰点 · 今日可出手（昨日 ${gates.prevTechEmotion ?? '--'} ≤ -20，或近三日情绪依次递减）`
            : `情绪门禁未过 · 今日不买（满足其一：昨日情绪 ≤ -20 且近两日 < 20；近三日依次递减且昨日 < -20${gates.iceSeq?.reason ? `；递减路径：${gates.iceSeq.reason}` : ''}）· 候选列表不受门禁影响`}
        </div>
        {dayEvent && (
          <div className="ob-ice-signal" title="今日已触发的买点信号">
            今日信号：{dayEvent.name}（{dayEvent.code}） {irFmtMinute(dayEvent.event?.minute)} {irPct(dayEvent.event?.pct)}
          </div>
        )}
        <div className="ob-gainer-body single">
          <div className="ob-gainer-col">
            <div className="ob-gainer-col-head ob-gainer-col-head-between">
              <span className="ob-gainer-section-label">候选池 · {candidates.length}{irData?.poolSize != null ? ` / 池 ${irData.poolSize}` : ''}</span>
              <span className="ob-total-tag">首次冲击 +5%~+8% · 总市值 ≥300 亿</span>
            </div>
            <div className="ob-gainer-head ob-gainer-head-ice">
              <span>#</span>
              <span>股票</span>
              <span>当日</span>
              <span>触发</span>
              <span>总市值</span>
              <span>状态</span>
            </div>
            {loading ? (
              <div className="ob-empty-mini ob-gainer-empty"><Spin size="small" /></div>
            ) : candidates.length === 0 ? (
              <div className="ob-empty-mini ob-gainer-empty">暂无涨幅 / 市值符合条件的候选</div>
            ) : candidates.map((s, idx) => {
              // 当日买点信号股：状态列高亮「买点触发」；其余按顺延原因（skipReason）展示灰色 tag
              const isDayEvent = dayEvent != null && s.code === dayEvent.code;
              return (
                <div className="ob-gainer-row ob-gainer-row-ice" key={`${s.code}-${idx}`}>
                  <span className={`ob-rank ${idx < 3 ? 'ob-rank-' + (idx + 1) : ''}`}>{idx + 1}</span>
                  <span className="ob-gainer-name-cell">
                    <span
                      className="ob-stock-name ob-stock-name-clickable"
                      title="点击查看K线"
                      onClick={() => { setSelectedStock({ code: s.code, stockName: s.name, change: s.pct }); setKlineVisible(true); }}
                    >{s.name}</span>
                  </span>
                  <span className={`ob-change-cell ${Number(s.pct) >= 0 ? 'ob-up' : 'ob-down'}`}>
                    {irPct(s.pct)}
                  </span>
                  <span className="ob-ice-minute">{irFmtMinute(s.event?.minute)}</span>
                  <span className="ob-gainer-resilience">{s.stockCapYi != null ? `${s.stockCapYi}亿` : '--'}</span>
                  <span className="ob-ice-status-cell">
                    {isDayEvent ? (
                      <span className="ob-ice-status-tag hit">买点触发</span>
                    ) : s.skipReason ? (
                      <span className="ob-ice-status-tag skip" title={s.skipReason}>{s.skipReason}</span>
                    ) : (
                      '--'
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        <StockKLineModal
          visible={klineVisible}
          onCancel={() => setKlineVisible(false)}
          code={selectedStock?.code}
          stockInfo={{ name: selectedStock?.stockName, change: selectedStock?.change }}
        />
        {showModeSwitch && <MultiModeModal open={multiModalOpen} onClose={() => setMultiModalOpen(false)} />}
        <StrategyRuleModal
          open={!!helpStrategy}
          onClose={() => setHelpStrategy(null)}
          strategy={helpStrategy}
          label={STRATEGY_MODE_OPTIONS.find((o) => o.value === (helpStrategy === 'ice_rebound_first_hit_5' ? MODE_ICE_REBOUND : helpStrategy))?.label || ''}
        />
      </div>
    );
  }

  // ==================== 板块集体高潮 · 5%：高潮板块横幅 + 5%-8% 区间候选单列 ====================
  if (isBlockClimax) {
    const bcFmtMinute = (m) => {
      const n = Number(m);
      if (m == null || !Number.isFinite(n) || n <= 0) return '--';
      return `${String(Math.floor(n / 100)).padStart(2, '0')}:${String(Math.round(n % 100)).padStart(2, '0')}`;
    };
    const bcPct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
      ? '--'
      : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
    const bcDateText = (d) => {
      const s = String(d || '');
      return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '--';
    };
    const climaxBlocks = bcData?.climaxBlocks || [];
    const dayEvent = bcData?.dayEvent || null;
    const inBuyWindow = bcData?.inBuyWindow === true;
    const isFallback = bcData?.fallback === true;
    // 候选列表与高潮解耦：后端返回重点板块成分股中当下涨幅 5%-8% 的全部个股（标 inClimax），
    // 命中高潮时的买入标的标 isBuy；前端不再截断条数
    const candidates = bcData?.candidates || [];
    return (
      <div className="ob-module ob-rank3-module">
        {bcRefreshing && (
          <div className="ob-refresh-mask">
            <Spin size="large" />
          </div>
        )}
        <div className="ob-module-header">
          <div className="ob-module-title" title="板块集体高潮5% · 重点板块高潮判定与 5%-8% 区间候选">
            <CrownOutlined className="ob-module-icon" />
            <span>板块集体高潮 · 5%</span>
            <Tooltip title="策略说明">
              <QuestionCircleOutlined
                className="ob-help-icon"
                onClick={() => setHelpStrategy(HELP_STRATEGY_MAP[MODE_BLOCK_CLIMAX])}
              />
            </Tooltip>
          </div>
          <div className="ob-module-actions">
            {bcData?.pushing === false && (
              <Tooltip title="后端当前未在板块集体高潮模式运行：候选列表不会实时刷新，也不会推送买点卡片">
                <span className="ob-total-tag ob-wf-no-push">实时推送未开启</span>
              </Tooltip>
            )}
            {showModeSwitch && (
              <Select
                size="small"
                className="ob-mode-switch"
                // 多选模式下每个卡片按各自模式取数，但下拉需回填「多选模式」而不是首个勾选模式
                value={multiLabel ? MODE_MULTI : mode}
                options={STRATEGY_MODE_OPTIONS}
                onSelect={handleModeSelect}
                popupMatchSelectWidth={false}
                style={{ fontSize: 12 }}
                title="切换策略模式"
                classNames={{ popup: { root: 'ob-mode-dropdown' } }}
              />
            )}
            <button className="ob-refresh-btn" onClick={handleBcRefresh} disabled={bcRefreshing} title="刷新候选池">
              <ReloadOutlined spin={bcRefreshing} />
            </button>
          </div>
        </div>
        {/* 高潮板块横幅：判定方法与盯盘页重点板块完全一致；买点只看 10:30 之后（10:30-14:30） */}
        <div className={`ob-gainer-gate-note ${climaxBlocks.length > 0 && inBuyWindow ? 'both' : 'none'}`}>
          {isFallback ? `非实时快照 · 最近交易日 ${bcDateText(bcData?.dataDate)} · ` : ''}
          {climaxBlocks.length > 0
            ? `${inBuyWindow ? '' : '当前不在买点时段（10:30-14:30）· '}高潮板块：${climaxBlocks.map((b) => `${b.blockName}（均涨 ${bcPct(b.avgChange)}，>8% ${b.over8Count} 只，>5% ${b.over5Count} 只，>11% ${b.over11Count} 只）`).join('、')}`
            : `暂无重点板块处于板块高潮（判定与盯盘页重点板块一致：有效个股 ≥5、涨幅>8% ≥2、涨幅>5% ≥4、涨幅>11% ≥1、板块均涨 ≥3%）· 买点时段 10:30-14:30，只买高潮板块中当下涨幅 5%-8% 的个股`}
        </div>
        {dayEvent && (
          <div className="ob-ice-signal" title="今日已触发的买点信号">
            今日信号：{dayEvent.name}（{dayEvent.code}） {bcFmtMinute(dayEvent.event?.minute)} {bcPct(dayEvent.event?.pct)} · {dayEvent.blockName || '--'}
          </div>
        )}
        <div className="ob-gainer-body single">
          <div className="ob-gainer-col">
            <div className="ob-gainer-col-head ob-gainer-col-head-between">
              <span className="ob-gainer-section-label">区间候选 · {candidates.length}{bcData?.poolSize != null ? ` / 池 ${bcData.poolSize}` : ''}</span>
              <span className="ob-total-tag">重点板块 5%-8% 涨幅区间 · 10:30-14:30</span>
            </div>
            <div className="ob-gainer-head ob-gainer-head-ice">
              <span>#</span>
              <span>股票</span>
              <span>当日</span>
              <span>所属板块</span>
              <span>状态</span>
            </div>
            {loading ? (
              <div className="ob-empty-mini ob-gainer-empty"><Spin size="small" /></div>
            ) : candidates.length === 0 ? (
              <div className="ob-empty-mini ob-gainer-empty">暂无涨幅 5%-8% 的重点板块成分候选</div>
            ) : candidates.map((s, idx) => {
              // 当日买点信号股：状态列高亮「买点触发」；非高潮板块的区间内个股标「板块非高潮」；已推送过的标顺延原因
              const isDayEvent = dayEvent != null && s.code === dayEvent.code;
              return (
                <div className="ob-gainer-row ob-gainer-row-ice" key={`${s.code}-${idx}`}>
                  <span className={`ob-rank ${idx < 3 ? 'ob-rank-' + (idx + 1) : ''}`}>{idx + 1}</span>
                  <span className="ob-gainer-name-cell">
                    <span
                      className="ob-stock-name ob-stock-name-clickable"
                      title="点击查看K线"
                      onClick={() => { setSelectedStock({ code: s.code, stockName: s.name, change: s.pct }); setKlineVisible(true); }}
                    >{s.name}</span>
                  </span>
                  <span className={`ob-change-cell ${Number(s.pct) >= 0 ? 'ob-up' : 'ob-down'}`}>
                    {bcPct(s.pct)}
                  </span>
                  <span className="ob-ice-minute" title={s.blockName || ''}>{s.blockName || '--'}</span>
                  <span className="ob-ice-status-cell">
                    {isDayEvent ? (
                      <span className="ob-ice-status-tag hit">买点触发</span>
                    ) : s.skipReason ? (
                      <span className="ob-ice-status-tag skip" title={s.skipReason}>{s.skipReason}</span>
                    ) : s.inClimax ? (
                      <span className="ob-ice-status-tag">板块高潮</span>
                    ) : (
                      <span className="ob-ice-status-tag skip">板块非高潮</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        <StockKLineModal
          visible={klineVisible}
          onCancel={() => setKlineVisible(false)}
          code={selectedStock?.code}
          stockInfo={{ name: selectedStock?.stockName, change: selectedStock?.change }}
        />
        {showModeSwitch && <MultiModeModal open={multiModalOpen} onClose={() => setMultiModalOpen(false)} />}
        <StrategyRuleModal
          open={!!helpStrategy}
          onClose={() => setHelpStrategy(null)}
          strategy={helpStrategy}
          label={STRATEGY_MODE_OPTIONS.find((o) => o.value === (helpStrategy === 'block_climax_5' ? MODE_BLOCK_CLIMAX : helpStrategy))?.label || ''}
        />
      </div>
    );
  }

  return (
    <div className="ob-module ob-rank3-module">
      {refreshing && (
        <div className="ob-refresh-mask">
          <Spin size="large" />
        </div>
      )}
      <div className="ob-module-header">
        <div className="ob-module-title" title={
          isExtreme ? '情绪游资-极致胜率 · 龙头列表'
            : isDefense ? '攻防兼备 · 涨幅榜 / 龙头列表'
              : isPureGain ? '3日涨幅最大 · 3日涨幅榜（选股与回测 highest_3d_gain 同口径）'
                : '自选股 · 3日涨幅前十'
        }>
          <CrownOutlined className="ob-module-icon" />
          <span>{multiLabel
            ? (isExtreme
              ? multiLabel
              : `${multiLabel} · ${isDefense ? '涨幅榜/龙头' : isPureGain ? '3日涨幅榜' : '3日涨幅前十'}`)
            : isExtreme ? '情绪游资-极致胜率' : isDefense ? '涨幅榜/龙头' : isPureGain ? '3日涨幅最大' : '自选股 · 3日涨幅前十'}</span>
          <Tooltip title="策略说明">
            <QuestionCircleOutlined
              className="ob-help-icon"
              onClick={() => setHelpStrategy(HELP_STRATEGY_MAP[mode])}
            />
          </Tooltip>
        </div>
        <div className="ob-module-actions">
          <label
            className="ob-gainer-filter-row"
            style={{ marginRight: 4, marginBottom: 0 }}
            title="开启后展示候选列表中的今日涨幅 / 3 日涨幅列"
          >
            <AntSwitch size="small" checked={showChange} onChange={setShowChange} />
            <span>显示涨幅</span>
          </label>
          {showModeSwitch && (
            <Select
              size="small"
              className="ob-mode-switch"
              // 多选模式下每个卡片按各自模式取数，但下拉需回填「多选模式」而不是首个勾选模式
              value={multiLabel ? MODE_MULTI : mode}
              options={STRATEGY_MODE_OPTIONS}
              onSelect={handleModeSelect}
              popupMatchSelectWidth={false}
              style={{ fontSize: 12 }}
              title="切换策略模式"
              classNames={{ popup: { root: 'ob-mode-dropdown' } }}
            />
          )}
          <button className="ob-refresh-btn" onClick={handleRefresh} disabled={refreshing} title="刷新卡片数据">
            <ReloadOutlined spin={refreshing} />
          </button>
        </div>
      </div>
      {data?.gainTie && (
        <div className={`ob-gainer-gate-note ${data.gainTie.swapped ? 'both' : 'partial'}`}>
          {data.gainTie.swapped
            ? `3日涨幅第一名与第二名相差 ${Number(data.gainTie.gap).toFixed(2)} 个百分点（≤ ${data.gainTie.threshold}），按当日抗分歧优先：${data.gainTie.picked.stockName}（抗分歧 ${data.gainTie.picked.resilienceScore != null ? Number(data.gainTie.picked.resilienceScore).toFixed(2) : '--'}）优先于 ${data.gainTie.dropped.stockName}（抗分歧 ${data.gainTie.dropped.resilienceScore != null ? Number(data.gainTie.dropped.resilienceScore).toFixed(2) : '--'}）`
            : `3日涨幅第一名与第二名相差 ${Number(data.gainTie.gap).toFixed(2)} 个百分点（≤ ${data.gainTie.threshold}），但抗分歧分数缺失或第一名不低于第二名，保持原涨幅排名：${data.gainTie.picked.stockName} 优先于 ${data.gainTie.dropped.stockName}`}
        </div>
      )}
      <div className={`ob-gainer-body ${isDefense ? 'defense' : ''} ${isExtreme ? (ewSplit ? 'split' : 'single') : ''}`}>
        {/* 科技进攻列（tech_attack / attack_defense） */}
        {!isExtreme && (
          <div className="ob-gainer-col ob-gainer-col-tech">
            <div className="ob-gainer-col-head ob-gainer-col-head-between">
              <div className="ob-gainer-gates">
                {isDefense && <span className="ob-gainer-section-label">科技进攻 · {techList.length}</span>}
                {[
                  { name: '创业板指', gate: data?.cybGate, passed: cybPassed },
                  { name: '科创50', gate: data?.starGate, passed: starPassed },
                ].map(({ name, gate, passed }) => (
                  <div key={name} className={`ob-gainer-gate ${passed ? 'passed' : 'failed'}`}>
                    <span className="ob-gainer-gate-slope">{name} {formatSlope(gate?.slope)}</span>
                    <span className="ob-gainer-gate-turn">{slopeTurnText(gate)}</span>
                    <span className="ob-gainer-gate-badge">{passed ? '满足买点门槛' : '不满足买点门槛'}</span>
                  </div>
                ))}
              </div>
              <label className="ob-gainer-filter-row ob-gainer-filter-row-end">
                <AntSwitch size="small" checked={onlyQualified} onChange={setOnlyQualified} />
                <span>只看符合条件</span>
              </label>
            </div>
            {data?.dataMissingCount > 0 && (
              <div className="ob-gainer-missing">
                数据仍在严格重试（同花顺→财联社），暂未入榜 {data.dataMissingCount} 只：
                {(data.dataMissing || []).slice(0, 5).map((s) => s.stockName).join('、')}
                {data.dataMissingCount > 5 ? ' 等' : ''}；本轮不冻结快照，下一轮继续重试
              </div>
            )}
            {techAuctionFallback && (
              <div className="ob-gainer-missing">
                集合竞价阶段（9:15–9:30）：当日涨幅为竞价实时值；抗分歧需开盘后计算，暂按 3 日涨幅展示全部候选，9:30 起自动恢复「只看符合条件」
              </div>
            )}
            <div className="ob-gainer-head" style={{ gridTemplateColumns: techGrid }}>
              <>
                <span>#</span>
                <span>股票</span>
                {showChange && <span>当日</span>}
                <span>抗分歧</span>
                {showChange && <span>3日涨幅</span>}
              </>
            </div>
            {loading ? (
              <div className="ob-empty-mini ob-gainer-empty"><Spin size="small" /></div>
            ) : techList.length === 0 ? (
              <div className="ob-empty-mini ob-gainer-empty">
                {onlyQualified && !techAuctionFallback ? '暂无完全符合条件的标的（可关闭「只看符合条件」查看全部候选）' : '暂无数据'}
              </div>
            ) : techList.map((s, idx) => {
              // 买点候选以后端唯一推荐标的为准；符合条件榜单不再把首位强制标成候选
              const isPick = globalPick != null && s.code === globalPick.code;
              return (
                <div className="ob-gainer-row" key={`${s.code}-${idx}`} style={{ gridTemplateColumns: techGrid }}>
                  <span className={`ob-rank ${idx < 3 ? 'ob-rank-' + (idx + 1) : ''}`}>{idx + 1}</span>
                  <span className="ob-gainer-name-cell">
                    <span
                      className="ob-stock-name ob-stock-name-clickable"
                      title="点击查看K线"
                      onClick={() => { setSelectedStock(s); setKlineVisible(true); }}
                    >{s.stockName}</span>
                    <span className={`ob-gainer-market ${s.isSh688 ? 'star' : 'cyb'}`}>{s.isSh688 ? '科创' : '创业/主板'}</span>
                    {s.isLimitUp && <span className="ob-gainer-limitup">涨停</span>}
                    {!isPick && s.excludeReason && s.excludeReason !== '涨停' && (
                      <span className="ob-gainer-reason">
                        {techAuctionFallback && /^抗分歧/.test(s.excludeReason) ? '抗分歧待开盘' : s.excludeReason}
                      </span>
                    )}
                    {isPick && <span className="ob-gainer-buyflag">{buyPointHit ? '买点触发' : '买点候选'}</span>}
                  </span>
                  {showChange && (
                    <span className={`ob-change-cell ${s.change >= 0 ? 'ob-up' : 'ob-down'}`}>
                      {s.change !== null && s.change !== undefined ? `${s.change >= 0 ? '+' : ''}${Number(s.change).toFixed(2)}%` : '--'}
                    </span>
                  )}
                  <span className="ob-gainer-resilience">
                    {isAuctionPhase
                      ? '--'
                      : (s.resilienceScore !== null && s.resilienceScore !== undefined ? Number(s.resilienceScore).toFixed(2) : '--')}
                  </span>
                  {showChange && (
                    <span className={`ob-change-cell ${s.change3d >= 0 ? 'ob-up' : 'ob-down'}`}>
                      {s.change3d !== null && s.change3d !== undefined ? `${s.change3d >= 0 ? '+' : ''}${Number(s.change3d).toFixed(2)}%` : '--'}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {/* 顺周期列（hot_money_extreme_win / attack_defense） */}
        {showEwCols && (
          <div className="ob-gainer-col ob-gainer-col-ew" style={{ order: ewOrder }}>
            <div className="ob-gainer-col-head ob-gainer-col-head-between">
              <span className="ob-gainer-section-label">顺周期 · 极致胜率 {leaderVisible.length}</span>
              <div className={`ob-gainer-gate ${slopeOk ? 'passed' : 'failed'}`}>
                <span className="ob-gainer-gate-slope">上证指数 {formatSlope(indexSlope)}</span>
                <span className="ob-gainer-gate-turn">3 日线分时斜率</span>
                <span className="ob-gainer-gate-badge">{slopeOk ? '满足买点门槛' : '不满足买点门槛'}</span>
              </div>
            </div>
            <div className="ob-gainer-head ob-gainer-head-ew" style={{ gridTemplateColumns: ewGrid }}>
              <>
                <span>#</span>
                <span>股票</span>
                {showChange && <span>当日</span>}
                <span>强度−差劲</span>
                <span>10日异动</span>
                <span>30日异动</span>
              </>
            </div>
            {loading ? (
              <div className="ob-empty-mini ob-gainer-empty"><Spin size="small" /></div>
            ) : leaderVisible.length === 0 ? (
              <div className="ob-empty-mini ob-gainer-empty">暂无数据</div>
            ) : leaderVisible.map((s, idx) => {
              const { d10, d30 } = getAbnormalCols(s);
              return (
              <div className="ob-gainer-row ob-gainer-row-ew" key={`${s.code}-${idx}`} style={{ gridTemplateColumns: ewGrid }}>
                <span className={`ob-rank ${idx < 3 ? 'ob-rank-' + (idx + 1) : ''}`}>{idx + 1}</span>
                <span className="ob-gainer-name-cell">
                  <span
                    className="ob-stock-name ob-stock-name-clickable"
                    title="点击查看K线"
                    onClick={() => { setSelectedStock({ code: s.code, stockName: s.stockName, change: s.change }); setKlineVisible(true); }}
                  >{s.stockName}</span>
                  {s.isLimitUp && <span className="ob-gainer-limitup">涨停</span>}
                  {s.buyPointHit && <span className="ob-gainer-buyflag">买点触发</span>}
                </span>
                {showChange && (
                  <span className={`ob-change-cell ${s.change >= 0 ? 'ob-up' : 'ob-down'}`}>
                    {s.change !== null && s.change !== undefined ? `${s.change >= 0 ? '+' : ''}${Number(s.change).toFixed(2)}%` : '--'}
                  </span>
                )}
                <span className={`ob-gainer-resilience ${s.delta != null && s.delta >= 30 ? 'ob-up' : ''}`}>
                  {s.delta !== null && s.delta !== undefined ? Number(s.delta).toFixed(2) : '--'}
                </span>
                {renderAbnormalCell(d10, '距离触发10日异动（连续10个交易日累计偏离值≥+100%）还差的涨幅')}
                {renderAbnormalCell(d30, '距离触发30日异动（连续30个交易日累计偏离值≥+200%）还差的涨幅')}
              </div>
              );
            })}
          </div>
        )}
        {showEwCols && (
          <div className={`ob-gainer-col ob-gainer-col-reverse ${reverseSlopeOk ? 'active' : ''}`} style={{ order: reverseOrder }}>
            <div className="ob-gainer-col-head ob-gainer-col-head-between">
              <span className="ob-gainer-section-label reverse">逆周期 · 反向抱团 {reverseVisible.length}</span>
              <div className={`ob-gainer-gate ${reverseSlopeOk ? 'passed' : 'failed'}`}>
                <span className="ob-gainer-gate-slope">上证指数 {formatSlope(reverseSlope)}</span>
                <span className="ob-gainer-gate-turn">{reverse && reverse.slopeDayNo != null ? `连续为负第 ${reverse.slopeDayNo} 天` : '3 日线收盘口径斜率'}</span>
                <span className="ob-gainer-gate-badge">{reverseSlopeOk ? '逆周期窗口已开启' : '未进入逆周期窗口'}</span>
              </div>
            </div>
            <div className="ob-gainer-head ob-gainer-head-reverse" style={{ gridTemplateColumns: revGrid }}>
              <span>#</span>
              <span>股票</span>
              {showChange && <span>当日</span>}
              <span>强度−差劲</span>
              <span>10日异动</span>
              <span>30日异动</span>
            </div>
            {loading ? (
              <div className="ob-empty-mini ob-gainer-empty"><Spin size="small" /></div>
            ) : reverseVisible.length === 0 ? (
              <div className="ob-empty-mini ob-gainer-empty">暂无满足条件的反向抱团标的</div>
            ) : reverseVisible.map((s, idx) => {
              const { d10, d30 } = getAbnormalCols(s);
              return (
              <div className="ob-gainer-row ob-gainer-row-reverse" key={`rev-${s.code}-${idx}`} style={{ gridTemplateColumns: revGrid }}>
                <span className={`ob-rank ${idx < 3 ? 'ob-rank-' + (idx + 1) : ''}`}>{idx + 1}</span>
                <span className="ob-gainer-name-cell">
                  <span
                    className="ob-stock-name ob-stock-name-clickable"
                    title="点击查看K线"
                    onClick={() => { setSelectedStock({ code: s.code, stockName: s.stockName, change: s.change }); setKlineVisible(true); }}
                  >{s.stockName}</span>
                  {/* 逆周期命中进度 tag：x/y = 窗口内已命中次数 / 需命中次数（2 次命中才可买，2/2 即进入购买状态） */}
                  {(() => {
                    const y = reverse?.hitRequired ?? 2;
                    const x = Math.min(Number.isFinite(Number(s.hitCount)) ? Number(s.hitCount) : 0, y);
                    return (
                      <span
                        className={`ob-gainer-hitcount ${x >= y ? 'full' : ''}`}
                        title={`逆周期窗口内已命中 ${x}/${y} 次（需命中 ${y} 次才可买）`}
                      >{`${x}/${y}`}</span>
                    );
                  })()}
                  {s.isLimitUp && <span className="ob-gainer-limitup">涨停</span>}
                  {s.timingPassed && <span className="ob-gainer-buyflag">逆周期买点</span>}
                </span>
                {showChange && (
                  <span className={`ob-change-cell ${s.change >= 0 ? 'ob-up' : 'ob-down'}`}>
                    {s.change !== null && s.change !== undefined ? `${s.change >= 0 ? '+' : ''}${Number(s.change).toFixed(2)}%` : '--'}
                  </span>
                )}
                <span className={`ob-gainer-resilience ${s.delta != null && s.delta >= 30 ? 'ob-up' : ''}`}>
                  {s.delta !== null && s.delta !== undefined ? Number(s.delta).toFixed(2) : '--'}
                </span>
                {renderAbnormalCell(d10, '距离触发10日异动（连续10个交易日累计偏离值≥+100%）还差的涨幅')}
                {renderAbnormalCell(d30, '距离触发30日异动（连续30个交易日累计偏离值≥+200%）还差的涨幅')}
              </div>
              );
            })}
          </div>
        )}
      </div>

      <StockKLineModal
        visible={klineVisible}
        onCancel={() => setKlineVisible(false)}
        code={selectedStock?.code}
        stockInfo={{ name: selectedStock?.stockName, change: selectedStock?.change }}
      />
      {showModeSwitch && <MultiModeModal open={multiModalOpen} onClose={() => setMultiModalOpen(false)} />}
      <StrategyRuleModal
        open={!!helpStrategy}
        onClose={() => setHelpStrategy(null)}
        strategy={helpStrategy}
        // 说明弹窗标签按当前模式取（helpStrategy 恒为 HELP_STRATEGY_MAP[mode]）：科技进攻与
        // 「3日涨幅最大」都映射到回测策略 highest_3d_gain，按模式区分展示名
        label={STRATEGY_MODE_OPTIONS.find((o) => o.value === mode)?.label || ''}
      />
    </div>
  );
};

// ==================== 股票列表模块入口 ====================
// 单模式：按当前模式展示对应股票列表模块；
// 多选模式（2026-11-04 用户新增）：勾选的每个模式各渲染一个独立模块，全部同屏分模块展示
const TopChange3dModule = ({ buyPointHit }) => {
  const mode = useStrategyMode();
  const multiModes = useStrategyModes();
  const [multiModalOpen, setMultiModalOpen] = useState(false);
  // 进入页面时与后端多选列表对账一次（2026-11-16 用户反馈）：本地展示覆盖为后端实际
  // 持久化的勾选列表，杜绝「页面按旧本地缓存渲染多张候选卡片、后端实际只诊断一个模式」的误导
  useEffect(() => {
    refreshModesFromBackend();
  }, []);
  const handleModeSelect = useCallback((v) => {
    if (v === MODE_MULTI) {
      // 已有勾选列表时切回多选视图（各模式卡片同屏），同时打开弹窗便于调整勾选
      if (multiModes.length > 0) setStrategyMode(MODE_MULTI);
      setMultiModalOpen(true);
      return;
    }
    setStrategyMode(v);
  }, []);
  if (mode !== MODE_MULTI) {
    return <ModeStockModule mode={mode} buyPointHit={buyPointHit} />;
  }
  if (multiModes.length === 0) {
    return (
      <div className="ob-module ob-rank3-module">
        <div className="ob-module-header">
          <div className="ob-module-title">
            <CrownOutlined className="ob-module-icon" />
            <span>股票列表 · 多选模式</span>
          </div>
          <div className="ob-module-actions">
            <Select
              size="small"
              className="ob-mode-switch"
              value={mode}
              options={STRATEGY_MODE_OPTIONS}
              onSelect={handleModeSelect}
              popupMatchSelectWidth={false}
              style={{ fontSize: 12 }}
              title="切换策略模式"
              classNames={{ popup: { root: 'ob-mode-dropdown' } }}
            />
          </div>
        </div>
        <div className="ob-empty-mini" style={{ padding: '32px 0', textAlign: 'center' }}>
          尚未勾选任何策略模式，请点击右上角下拉选择「多选模式」勾选需要同时展示的模式
        </div>
        <MultiModeModal open={multiModalOpen} onClose={() => setMultiModalOpen(false)} />
      </div>
    );
  }
  return (
    <div className="ob-multi-modules">
      {multiModes.map((m, i) => (
        <ModeStockModule
          key={m}
          mode={m}
          buyPointHit={buyPointHit}
          showModeSwitch={i === 0}
          multiLabel={STRATEGY_MODE_OPTIONS.find((o) => o.value === m)?.label || ''}
        />
      ))}
    </div>
  );
};

// ==================== 买点诊断卡片（自动运行） ====================
// 命中弹窗已移除（2026-10-21 用户调整）：命中提醒改由 App.jsx 全局诊断卡片（GlobalDiagnosisAlert）负责，
// 本卡片仅负责诊断数据展示与命中状态上报

// 指定模式诊断结果的「命中」口径（与单模式一致）：攻防兼备任一策略命中即命中；
// 情绪游资-极致胜率逆周期（反向抱团）择时触发也算命中
const modeResultHit = (m, result) => {
  if (m === MODE_ATTACK_DEFENSE) {
    return result?.tech?.allPassed === true || result?.allPassed === true || result?.reverse?.allPassed === true;
  }
  if (m === MODE_EXTREME_WIN) {
    return result?.allPassed === true || result?.reverse?.allPassed === true;
  }
  return result?.allPassed === true;
};

// 单个模式的买点诊断展示视图（条件分组 / 命中口径 / 结论 / 建议仓位）：
// 单模式渲染一节；多选模式按勾选顺序逐模式各渲染一节（2026-11-04）
const buildBuyModeView = (m, d) => {
  const sortChecks = (list) => [...(list || [])].sort((a, b) => a.passed - b.passed);
  const isExtreme = m === MODE_EXTREME_WIN;
  const isDefense = m === MODE_ATTACK_DEFENSE;
  let checkGroups;
  if (isDefense) {
    const revItems = sortChecks(d?.reverseChecks || []);
    checkGroups = [
      { label: '科技进攻 · 快进快出', items: sortChecks(d?.tech?.checks || []) },
      { label: '顺周期 · 情绪游资-极致胜率', items: sortChecks(d?.checks || []) },
      ...(revItems.length > 0
        ? [{ label: '逆周期 · 反向抱团龙头', items: revItems, reverse: true }]
        : []),
    ];
  } else {
    const checks = sortChecks(d?.checks || []);
    const reverseChecks = isExtreme ? (d?.reverseChecks || []) : [];
    checkGroups = [
      { label: isExtreme ? '顺周期 · 情绪游资-极致胜率' : '', items: checks },
      ...(reverseChecks.length > 0
        ? [{ label: '逆周期 · 反向抱团龙头', items: sortChecks(reverseChecks), reverse: true }]
        : []),
    ];
  }
  // 顺周期前置全部通过（attack_defense 时 data 顶层即情绪游资顺周期结果）
  const allPassed = d?.allPassed === true;
  // 科技进攻全部通过（tech_attack 时即 allPassed；attack_defense 时读 tech 嵌套）
  const techAllPassed = isDefense ? d?.tech?.allPassed === true : allPassed;
  const hit = isDefense
    ? (techAllPassed || allPassed || d?.reverse?.allPassed === true)
    : allPassed;
  // 建议买入仓位提示（与回测仓位管理完全一致）：
  //   科技进攻——快进快出日首次半仓、次日补足第二份半仓（次日10:00强卖），普通日全仓；
  //   情绪游资——双腿结构，顺/逆周期各半仓；攻防兼备下两策略同时触发时科技进攻优先
  const quickOutHint = (isDefense ? (d?.tech?.checks || []) : (d?.checks || []))
    .find((c) => c.id === 'quick_out_buy_hint')?.value;
  const isQuickOutDay = typeof quickOutHint === 'string' && quickOutHint.includes('快进快出');
  const isPureGain = m === MODE_HIGHEST_3D_GAIN;
  const posHints = [];
  if (!isExtreme) {
    posHints.push({
      ew: false,
      text: isPureGain
        // 3日涨幅最大（2026-12-16）：全仓单持仓，不含快进快出半仓 / 强卖机制（与回测 highest_3d_gain 一致）
        ? '📦 3日涨幅最大建议仓位：全仓（100%）——普通单股策略，买点触发时买入 3 日涨幅最大的一只自选科技股'
        : `📦 科技进攻建议仓位：${isQuickOutDay
          ? '半仓（50%）——快进快出日：首次买入半仓，次日买点再次触发时补足第二份半仓，该笔次日 10:00 强卖'
          : '全仓（100%）——普通买入日'}${isDefense ? '；两策略同时触发时科技进攻（快进快出）优先' : ''}`,
    });
  }
  if (isExtreme || isDefense) {
    posHints.push({
      ew: true,
      text: `📦 情绪游资建议仓位：半仓（50%）——双腿结构，顺周期、逆周期各半仓${isDefense ? '；若科技进攻（快进快出）同时触发则其优先，本笔情绪游资暂缓，待上一笔完全结束后再考虑' : ''}`,
    });
  }
  return {
    mode: m,
    label: STRATEGY_MODE_OPTIONS.find((o) => o.value === m)?.label || m,
    checkGroups,
    hit,
    conclusionText: isDefense
      ? `科技进攻：${d?.tech?.conclusion || '--'}｜情绪游资：${d?.conclusion || '--'}`
      : d?.conclusion,
    posHints,
  };
};

// 买点 / 卖点诊断详情弹窗：默认沿用诊断卡的渐变玻璃底色；
// 主题包 / DIY 生效时改由挂载在弹窗上的 --ob-* 变量接管表面与文字颜色
const DEFAULT_DIAGNOSIS_MODAL_BG =
  'radial-gradient(118% 86% at 8% -8%, rgba(162, 124, 255, 0.95) 0%, rgba(162, 124, 255, 0) 62%), '
  + 'radial-gradient(108% 94% at 106% 8%, rgba(48, 197, 210, 0.92) 0%, rgba(48, 197, 210, 0) 58%), '
  + 'radial-gradient(130% 110% at -8% 108%, rgba(132, 94, 255, 0.9) 0%, rgba(132, 94, 255, 0) 64%), '
  + 'linear-gradient(116deg, #7b4dff 0%, #4d55d8 46%, #1ba7c6 100%)';

const DIAGNOSIS_MODAL_STYLES = {
  container: {
    padding: 0,
    overflow: 'hidden',
    borderRadius: 'var(--ob-card-radius, 22px)',
    background: `var(--ob-card-bg, ${DEFAULT_DIAGNOSIS_MODAL_BG})`,
  },
  header: { background: 'transparent', margin: 0, padding: '18px 22px 4px', borderBottom: 'none' },
  title: { color: 'var(--ob-title-color, #fff)', fontWeight: 800 },
  body: { padding: 0 },
  close: { color: 'var(--ob-desc-color, rgba(255, 255, 255, 0.85))' },
};

// 诊断弹窗统一的样式入参：主题变量挂到弹窗内容层，内容区标记为 ob-theme-scope 以命中主题覆盖层
const buildDiagnosisModalTheme = ({ themeVars, themeClass, themeTone }) => {
  const active = !!(themeClass && themeVars);
  const container = active
    ? {
        ...DIAGNOSIS_MODAL_STYLES.container,
        ...themeVars,
        // 与主题包卡片同口径：边框 / 阴影 / 文字色也取主题 token
        border: 'var(--ob-card-border-width, 0px) solid var(--ob-card-border-color, transparent)',
        boxShadow: 'var(--ob-card-shadow, 0 22px 48px -26px rgba(49, 46, 129, 0.6))',
        color: 'var(--ob-item-title-color, #fff)',
      }
    : DIAGNOSIS_MODAL_STYLES.container;
  return {
    styles: { ...DIAGNOSIS_MODAL_STYLES, container },
    bodyClassName: `ob-diagnosis-modal-body${active ? ` ob-theme-scope ${themeClass}` : ''}${active && themeTone === 'light' ? ' ob-tone-light' : ''}`,
  };
};

const BuyPointDiagnosisCard = ({ onResultChange, themeVars, themeClass, themeTone }) => {
  const mode = useStrategyMode();
  const multiModes = useStrategyModes(); // 多选模式勾选列表（持久化于后端，弹窗保存后同步）
  const isExtreme = mode === MODE_EXTREME_WIN;
  const isDefense = mode === MODE_ATTACK_DEFENSE;
  const isWashFusion = mode === MODE_WASH_FUSION;
  const isIceRebound = mode === MODE_ICE_REBOUND;
  // 板块集体高潮5%：不走科技进攻集中诊断，改由 block_climax 快照 + WS 推送
  const isBlockClimax = mode === MODE_BLOCK_CLIMAX;
  const isMulti = mode === MODE_MULTI;
  const buyCacheKey = `ob_buy_point_cache_${mode}`;
  const cachedBuyDiagnosis = useMemo(() => readTodayLocalCache(buyCacheKey), [buyCacheKey]);
  // 记录当前诊断数据对应的策略模式，避免切换模式时把旧模式数据写进新模式缓存
  const dataModeRef = useRef(cachedBuyDiagnosis ? mode : null);
  // 首屏直接用当日缓存的诊断结果渲染，接口/WS 返回后再覆盖，避免每次进入页面都等 1~3 秒
  const [data, setData] = useState(cachedBuyDiagnosis || null);
  // 多选模式（2026-11-04）：按模式分桶维护诊断数据（WS 推送 / REST 刷新各自落到对应模式），
  // 首屏用各模式当日缓存秒开
  const [multiData, setMultiData] = useState(() => {
    if (getStrategyMode() !== MODE_MULTI) return {};
    const init = {};
    getStrategyModes().forEach((m) => {
      const cached = readTodayLocalCache(`ob_buy_point_cache_${m}`);
      if (cached) init[m] = cached;
    });
    return init;
  });
  // 情绪游资-极致赔率：最近一次买点命中（wash_fusion_buy）与候选池（wash_fusion_candidates，3s 推送）
  const [wfSignal, setWfSignal] = useState(null);
  const [wfCandidates, setWfCandidates] = useState(null);
  // 冰点反弹-率先冲击5%：候选池快照（ice_rebound_snapshot 5s 轮询 + ice_rebound_candidates 推送）
  const [irCandidates, setIrCandidates] = useState(null);
  // 板块集体高潮5%：候选快照（block_climax_snapshot 5s 轮询 + block_climax_candidates 推送）
  const [bcSnapshot, setBcSnapshot] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  // 标题旁实时时钟：每秒跳动，便于对照 3 分钟整点（9:30 / 9:33 / 9:36 …）判断下一次自动诊断时机
  const [now, setNow] = useState(() => dayjs());
  // 详细条件弹窗：卡片只展示汇总信息，点击卡片后弹窗展示逐条诊断条件
  const [detailOpen, setDetailOpen] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(dayjs()), 1000);
    return () => clearInterval(timer);
  }, []);

  // 手动 / 初始一次性刷新：仅拉取当前最新诊断数据用于展示，不发飞书、不弹窗（这些由后端集中处理）
  const run = useCallback(async (force = false) => {
    // 情绪游资-极致赔率：不走科技进攻集中诊断，改由 wash_fusion 快照 + WS 推送
    if (isWashFusion) return;
    // 冰点反弹-率先冲击5%：不走科技进攻集中诊断，改由 ice_rebound 快照 + WS 推送
    if (isIceRebound) {
      try {
        const res = await axios.get(`/ice_rebound_snapshot`);
        if (res.data?.data) setIrCandidates(res.data.data);
      } catch (err) { console.error('获取冰点反弹快照失败:', err); }
      return;
    }
    // 板块集体高潮5%：不走科技进攻集中诊断，改由 block_climax 快照 + WS 推送
    if (isBlockClimax) {
      try {
        const res = await axios.get(`/block_climax_snapshot`);
        if (res.data?.data) setBcSnapshot(res.data.data);
      } catch (err) { console.error('获取板块集体高潮快照失败:', err); }
      return;
    }
    // 多选模式（2026-11-04）：对勾选的每个模式分别拉取最新诊断（wash_fusion / ice_rebound 各走候选池快照）
    if (isMulti) {
      const list = getStrategyModes();
      await Promise.all(list.map(async (m) => {
        if (m === MODE_WASH_FUSION) {
          try {
            const res = await axios.get(`/wash_fusion_extreme_odds_snapshot`);
            if (res.data?.data) setWfCandidates(res.data.data);
          } catch (err) { console.error('获取极致赔率候选池失败:', err); }
          return;
        }
        if (m === MODE_ICE_REBOUND) {
          try {
            const res = await axios.get(`/ice_rebound_snapshot`);
            if (res.data?.data) setIrCandidates(res.data.data);
          } catch (err) { console.error('获取冰点反弹快照失败:', err); }
          return;
        }
        if (m === MODE_BLOCK_CLIMAX) {
          try {
            const res = await axios.get(`/block_climax_snapshot`);
            if (res.data?.data) setBcSnapshot(res.data.data);
          } catch (err) { console.error('获取板块集体高潮快照失败:', err); }
          return;
        }
        try {
          const res = await axios.post(`/buy_point_checks`, { refresh: 1, force: force ? 1 : 0, mode: m });
          const result = res.data?.data;
          if (!result) return;
          setMultiData((prev) => ({ ...prev, [m]: result }));
          writeLocalCache(`ob_buy_point_cache_${m}`, result);
          onResultChange?.(modeResultHit(m, result));
        } catch (err) {
          console.error(`买点诊断刷新失败(${m}):`, err);
        }
      }));
      return;
    }
    try {
      // force=true：手动刷新按钮传入，绕过后端 30 秒重度刷新节流，随时点击随时真正重拉
      const res = await axios.post(`/buy_point_checks`, { refresh: 1, force: force ? 1 : 0, mode });
      const result = res.data?.data;
      if (!result) return;
      dataModeRef.current = mode;
      setData(result);
      // 命中口径：攻防兼备模式下科技进攻 / 顺周期 / 逆周期任一命中即算命中；
      // 情绪游资模式下逆周期（反向抱团）择时触发也算命中
      const techHit = isDefense && result.tech?.allPassed === true;
      const forwardHit = result.allPassed === true;
      const reverseHit = (isExtreme || isDefense) && result.reverse?.allPassed === true;
      // 向上层汇报买点是否命中，供 3 日涨幅榜决定是否高亮展示
      onResultChange?.(techHit || forwardHit || reverseHit);
    } catch (err) {
      console.error('买点诊断刷新失败:', err);
    }
  }, [onResultChange, mode, isExtreme, isDefense, isWashFusion, isIceRebound, isBlockClimax, isMulti]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    const startedAt = Date.now();
    try {
      if (isMulti) {
        await run(true); // 多选模式：逐模式拉取最新诊断 + 极致赔率候选池快照
      } else if (isWashFusion) {
        const res = await axios.get(`/wash_fusion_extreme_odds_snapshot`, { params: { refresh: 1 } });
        if (res.data?.data) setWfCandidates(res.data.data);
      } else {
        await run(true);
      }
    } finally {
      // 快照类模式（极致赔率 / 冰点反弹 / 板块集体高潮）后端可能几十毫秒返回，加最短展示时长避免「点了没反应」的错觉
      if (isWashFusion || isIceRebound || isBlockClimax) await sleep(Math.max(0, 500 - (Date.now() - startedAt)));
      setRefreshing(false);
    }
  }, [run, isWashFusion, isIceRebound, isBlockClimax, isMulti]);

  // 最近一次诊断结果按「数据所属模式」落 localStorage，供下次进入页面秒开
  useEffect(() => {
    if (!data || !dataModeRef.current) return;
    writeLocalCache(`ob_buy_point_cache_${dataModeRef.current}`, data);
  }, [data]);

  // 买点诊断：由后端 WebSocket 集中推送（每 10s 一次），前端不再轮询
  //   - 每条消息更新诊断数据（供卡片展示）
  //   - 命中弹窗不再由本组件处理（改由 App.jsx 全局诊断卡片弹出）
  //   - 初次挂载仍一次性拉取一次（非交易时段也能展示最近交易日的诊断结果）
  useEffect(() => {
    // 情绪游资-极致赔率：候选池 3s 推送 + 买点命中推送（不限频控，命中即展示）
    if (isWashFusion) {
      axios.get(`/wash_fusion_extreme_odds_snapshot`)
        .then((res) => { if (res.data?.data) setWfCandidates(res.data.data); })
        .catch((err) => console.error('获取极致赔率候选池失败:', err));
      const unsubCandidates = subscribeWashFusionCandidatesPush((msg) => {
        if (msg?.data) setWfCandidates(msg.data);
      });
      const unsubBuy = subscribeWashFusionBuyPush((msg) => {
        if (msg?.open !== true || !msg.data) return;
        setWfSignal(msg.data);
        onResultChange?.(true);
      });
      return () => { unsubCandidates(); unsubBuy(); };
    }
    // 冰点反弹-率先冲击5%：快照 5s 轮询 + 候选池推送（买点命中弹卡由 GlobalDiagnosisAlert 全局处理）
    if (isIceRebound) {
      const fetchIr = () => {
        axios.get(`/ice_rebound_snapshot`)
          .then((res) => { if (res.data?.data) setIrCandidates(res.data.data); })
          .catch((err) => console.error('获取冰点反弹快照失败:', err));
      };
      fetchIr();
      const timer = setInterval(fetchIr, 5000);
      const unsubCandidates = subscribeIceReboundCandidatesPush((msg) => {
        if (msg?.data) setIrCandidates(msg.data);
      });
      return () => { clearInterval(timer); unsubCandidates(); };
    }
    // 板块集体高潮5%：快照 5s 轮询 + 候选推送（买点命中弹卡由 GlobalDiagnosisAlert 全局处理）
    if (isBlockClimax) {
      const fetchBc = () => {
        axios.get(`/block_climax_snapshot`)
          .then((res) => { if (res.data?.data) setBcSnapshot(res.data.data); })
          .catch((err) => console.error('获取板块集体高潮快照失败:', err));
      };
      fetchBc();
      const timer = setInterval(fetchBc, 5000);
      const unsubCandidates = subscribeBlockClimaxCandidatesPush((msg) => {
        if (msg?.data) setBcSnapshot(msg.data);
      });
      return () => { clearInterval(timer); unsubCandidates(); };
    }
    // 多选模式（2026-11-04）：后端逐模式广播 buy_point（消息自带 mode），按模式分桶落到对应模式；
    // 勾选了极致赔率 / 冰点反弹时另订阅其候选池推送（极致赔率另含买点命中推送）
    if (isMulti) {
      run(false);
      const handleBuyPointMsg = (msg) => {
        const result = msg?.data;
        const m = msg?.mode;
        if (!result || !m || m === MODE_WASH_FUSION || m === MODE_ICE_REBOUND || m === MODE_BLOCK_CLIMAX) return;
        setMultiData((prev) => ({ ...prev, [m]: result }));
        writeLocalCache(`ob_buy_point_cache_${m}`, result);
        onResultChange?.(modeResultHit(m, result));
      };
      if (multiModes.includes(MODE_WASH_FUSION) || multiModes.includes(MODE_ICE_REBOUND) || multiModes.includes(MODE_BLOCK_CLIMAX)) {
        const unsubs = [];
        if (multiModes.includes(MODE_WASH_FUSION)) {
          axios.get(`/wash_fusion_extreme_odds_snapshot`)
            .then((res) => { if (res.data?.data) setWfCandidates(res.data.data); })
            .catch((err) => console.error('获取极致赔率候选池失败:', err));
          unsubs.push(subscribeWashFusionCandidatesPush((msg) => {
            if (msg?.data) setWfCandidates(msg.data);
          }));
          unsubs.push(subscribeWashFusionBuyPush((msg) => {
            if (msg?.open !== true || !msg.data) return;
            setWfSignal(msg.data);
            onResultChange?.(true);
          }));
        }
        if (multiModes.includes(MODE_ICE_REBOUND)) {
          axios.get(`/ice_rebound_snapshot`)
            .then((res) => { if (res.data?.data) setIrCandidates(res.data.data); })
            .catch((err) => console.error('获取冰点反弹快照失败:', err));
          unsubs.push(subscribeIceReboundCandidatesPush((msg) => {
            if (msg?.data) setIrCandidates(msg.data);
          }));
        }
        if (multiModes.includes(MODE_BLOCK_CLIMAX)) {
          axios.get(`/block_climax_snapshot`)
            .then((res) => { if (res.data?.data) setBcSnapshot(res.data.data); })
            .catch((err) => console.error('获取板块集体高潮快照失败:', err));
          unsubs.push(subscribeBlockClimaxCandidatesPush((msg) => {
            if (msg?.data) setBcSnapshot(msg.data);
          }));
        }
        const unsubscribe = subscribeBuyPointPush(handleBuyPointMsg);
        return () => { unsubs.forEach((u) => u()); unsubscribe(); };
      }
      return subscribeBuyPointPush(handleBuyPointMsg);
    }
    run(false);
    const unsubscribe = subscribeBuyPointPush((msg) => {
      const result = msg?.data;
      if (!result) return;
      dataModeRef.current = msg?.mode || mode;
      setData(result);
      const techHit = isDefense && result.tech?.allPassed === true;
      const forwardHit = result.allPassed === true;
      const reverseHit = (isExtreme || isDefense) && result.reverse?.allPassed === true;
      onResultChange?.(techHit || forwardHit || reverseHit);
    });
    return unsubscribe;
  }, [run, onResultChange, isExtreme, isDefense, isWashFusion, isIceRebound, isBlockClimax, isMulti, multiModes, mode]);

  // 情绪游资-极致赔率候选池统计（极致赔率视图的结论与头部徽标使用）
  const wfFirstCount = (wfCandidates?.firstBoard || []).length;
  const wfSecondCount = (wfCandidates?.secondBoard || []).length;

  // 逐模式构建展示视图（2026-11-04 多选模式）：单模式渲染一节（视觉与原来一致）；
  // 多选模式按勾选顺序每个模式各渲染一节（含模式名分组标题），极致赔率用 3s 推送信号
  const sortChecks = (list) => [...(list || [])].sort((a, b) => a.passed - b.passed);
  const views = (() => {
    const list = [];
    const pushWfView = () => {
      // 第一行：模式名 + 满足 / 未满足；第二行：未满足时的补充说明（2026-12-25 用户要求）
      const wfState = wfSignal
        ? { stateLabel: '已满足', stateDesc: '' }
        : wfCandidates == null
          ? { stateLabel: '诊断中…', stateDesc: '' }
          : { stateLabel: '未满足', stateDesc: `等待买点触发（首板 ${wfFirstCount} / 二板 ${wfSecondCount} 候选）` };
      list.push({
        mode: MODE_WASH_FUSION,
        label: STRATEGY_MODE_OPTIONS.find((o) => o.value === MODE_WASH_FUSION)?.label,
        checkGroups: [
          {
            label: wfSignal ? `${wfSignal.sourceLabel || '极致赔率'} · 买点诊断（3s 时间桶，不限频控）` : '',
            items: sortChecks(wfSignal?.checks || []),
          },
        ],
        hit: wfSignal != null,
        stateLabel: wfState.stateLabel,
        stateDesc: wfState.stateDesc,
        conclusionText: wfSignal
          ? `${wfSignal.sourceLabel || '极致赔率'}买点命中：${(wfSignal.stocks || []).map((s) => `${s.stockName}（${s.code}）`).join('、')}；${wfSignal.positionHint || ''}`
          : `等待买点触发：首板起爆 ${wfFirstCount} 只、二板起爆 ${wfSecondCount} 只候选；盘中每 3 秒扫描一次，命中即推送（不限频控）`,
        posHints: [
          {
            ew: true,
            text: `📦 极致赔率建议仓位：半仓（50%）——账户拆两份、每份半仓，最多同时持有 2 只不同股票${wfSignal?.positionHint ? `；${wfSignal.positionHint.replace(/^半仓（50%）——/, '')}` : ''}`,
          },
        ],
      });
    };
    // 冰点反弹-率先冲击5%：检查项来自 ice_rebound_snapshot 的 checks（命中当日买点后由后端给出逐条判定）
    // 汇总状态不再用「检查项条数为 0」判诊断中（未命中时后端本就返回空 checks，会出现整天显示「诊断中」），
    // 改为按快照里的门禁 / 候选池 / 当日已推送状态直接给「已满足 / 未满足 + 原因」（2026-12-25 用户要求）
    const pushIceView = () => {
      const snap = irCandidates;
      const dayEvt = snap?.dayEvent || null;
      const gateOpen = snap?.gateOpen === true;
      // 推送后该股会被后端加入排除集合，dayEvent 随之变空——用当日已推送列表补「今日已触发」口径
      const firedCount = (snap?.fired || []).length;
      const hitToday = dayEvt != null || firedCount > 0;
      // 第一行「已满足 / 未满足 / 诊断中」，第二行只在未满足时给出原因（情绪门禁 / 等待冲击 5% / 诊断失败）
      const irState = hitToday
        ? { stateLabel: '已满足', stateDesc: '' }
        : !snap
          ? { stateLabel: '诊断中…', stateDesc: '' }
          : snap.error
            ? { stateLabel: '未满足', stateDesc: `诊断失败：${snap.error}` }
            : !gateOpen
              ? { stateLabel: '未满足', stateDesc: '情绪门禁未过 · 今日不买' }
              : { stateLabel: '未满足', stateDesc: `等待率先冲击 5%（候选 ${snap.poolSize ?? 0} 只）` };
      list.push({
        mode: MODE_ICE_REBOUND,
        label: STRATEGY_MODE_OPTIONS.find((o) => o.value === MODE_ICE_REBOUND)?.label,
        checkGroups: [
          { label: '', items: sortChecks(snap?.checks || []) },
        ],
        hit: hitToday,
        stateLabel: irState.stateLabel,
        stateDesc: irState.stateDesc,
        conclusionText: dayEvt
          ? `今日买点已触发：${dayEvt.name}（${dayEvt.code}） ${formatEventMinute(dayEvt.event?.minute)} ${formatSignedPercent(dayEvt.event?.pct)}`
          : firedCount > 0
            ? `今日买点已触发并已推送（共 ${firedCount} 只：${(snap.fired || []).join('、')}）；当前仍在监控后续候选，命中即继续推送`
            : !snap
              ? '等待首次诊断结果（进入页面后会立即拉取快照并每 5 秒刷新）'
              : snap.error
                ? `诊断失败：${snap.error}（每 15 秒重试一次，无需手动刷新）`
                : !gateOpen
                  ? `情绪门禁未过 · 今日不买（满足其一：昨日情绪 ≤ -20 且近两日 < 20；近三日依次递减且昨日 < -20${snap?.gates?.iceSeq?.reason ? `；递减路径：${snap.gates.iceSeq.reason}` : ''}）`
                  : `等待触发：候选池 ${snap?.poolSize ?? 0} 只；盘中涨幅率先冲击 5% 即推送买点（5s 轮询 + 实时推送）`,
        posHints: [],
      });
    };
    // 板块集体高潮5%：检查项来自 block_climax_snapshot 的 checks（触发桶命中时给出逐条判定）
    // 汇总状态同冰点反弹：按竞价情绪门禁 / 买点时段 / 高潮板块 / 区间候选给出「已满足 / 未满足 + 原因」
    const pushBcView = () => {
      const snap = bcSnapshot;
      const dayEvt = snap?.dayEvent || null;
      const climaxBlocks = snap?.climaxBlocks || [];
      const inBuyWindow = snap?.inBuyWindow === true;
      const firedCount = (snap?.fired || []).length;
      const hitToday = dayEvt != null || firedCount > 0;
      // 第一行「已满足 / 未满足 / 诊断中」，第二行只在未满足时给出原因（竞价门禁 / 买点时段 / 高潮板块 / 区间候选）
      const bcState = hitToday
        ? { stateLabel: '已满足', stateDesc: '' }
        : !snap
          ? { stateLabel: '诊断中…', stateDesc: '' }
          : snap.error
            ? { stateLabel: '未满足', stateDesc: `诊断失败：${snap.error}` }
            : snap.techEmoGateBlocked === true
              ? { stateLabel: '未满足', stateDesc: '竞价开盘情绪门禁未过（9:30 科技情绪 ≥ 30）' }
              : !inBuyWindow
                ? { stateLabel: '未满足', stateDesc: '不在买点时段（10:30-14:30）' }
                : climaxBlocks.length === 0
                  ? { stateLabel: '未满足', stateDesc: '暂无重点板块达到高潮' }
                  : { stateLabel: '未满足', stateDesc: '高潮板块内暂无 5%-8% 候选' };
      list.push({
        mode: MODE_BLOCK_CLIMAX,
        label: STRATEGY_MODE_OPTIONS.find((o) => o.value === MODE_BLOCK_CLIMAX)?.label,
        checkGroups: [
          { label: '', items: sortChecks(snap?.checks || []) },
        ],
        hit: hitToday,
        stateLabel: bcState.stateLabel,
        stateDesc: bcState.stateDesc,
        conclusionText: dayEvt
          ? `今日买点已触发：${dayEvt.name}（${dayEvt.code}） ${formatEventMinute(dayEvt.event?.minute)} ${formatSignedPercent(dayEvt.event?.pct)} · 所属高潮板块 ${dayEvt.blockName || '--'}`
          : firedCount > 0
            ? `今日买点已触发并已推送（共 ${firedCount} 只：${(snap.fired || []).join('、')}）；当前仍在监控后续桶，命中即继续推送`
            : !snap
              ? '等待首次诊断结果（进入页面后会立即拉取快照并每 5 秒刷新）'
              : snap.error
                ? `诊断失败：${snap.error}（每 30 秒重试一次，无需手动刷新）`
                : snap.techEmoGateBlocked === true
                  ? `竞价开盘门禁未过：9:30 科技情绪指数 ${snap.openTechEmotion != null ? Number(snap.openTechEmotion).toFixed(2) : '--'} ≥ 30，当日跳过不买（候选仅展示）`
                  : climaxBlocks.length > 0
                    ? `${inBuyWindow ? '' : '当前不在买点时段（10:30-14:30）· '}高潮板块：${climaxBlocks.map((b) => `${b.blockName}（均涨 ${formatSignedPercent(b.avgChange)}）`).join('、')}；区间（5%-8%）内暂无可买候选或均已推送过`
                    : `等待重点板块进入集体高潮（判定与盯盘页重点板块一致，板块均涨 ≥3% 等五项同时满足）；买点时段 10:30-14:30，命中高潮后买入板块内涨幅 5%-8% 最大个股（5 分钟桶粒度诊断）`,
        posHints: [],
      });
    };
    if (isMulti) {
      getStrategyModes().forEach((m) => {
        if (m === MODE_WASH_FUSION) {
          pushWfView();
          return;
        }
        if (m === MODE_ICE_REBOUND) {
          pushIceView();
          return;
        }
        if (m === MODE_BLOCK_CLIMAX) {
          pushBcView();
          return;
        }
        list.push(buildBuyModeView(m, multiData[m]));
      });
    } else if (isWashFusion) {
      pushWfView();
    } else if (isIceRebound) {
      pushIceView();
    } else if (isBlockClimax) {
      pushBcView();
    } else {
      list.push(buildBuyModeView(mode, data));
    }
    return list;
  })();
  const totalCheckCount = views.reduce((n, v) => n + v.checkGroups.reduce((x, g) => x + g.items.length, 0), 0);
  const totalPassedCount = views.reduce((n, v) => n + v.checkGroups.reduce((x, g) => x + g.items.filter(c => c.passed).length, 0), 0);
  const hit = views.some((v) => v.hit);
  const modalTheme = buildDiagnosisModalTheme({ themeVars, themeClass, themeTone });

  // 详细条件（弹窗内容）：条件分组 + 结论 + 建议仓位
  const renderDetail = () => (
    <>
      {views.map((v) => (
        <div key={v.mode}>
          {isMulti && (
            <div className="ob-check-group-label">{v.label}</div>
          )}
          {v.checkGroups.map((g, gi) => [
            g.label
              ? <div key={`g-${gi}`} className={`ob-check-group-label${g.reverse ? ' reverse' : ''}`}>{g.label}</div>
              : null,
            ...g.items.map((c) => (
              <div key={c.id} className={`ob-buy-check ${c.exempted ? 'exempted' : c.passed ? 'passed' : 'failed'}`}>
                <span className="ob-buy-check-name">{c.title}</span>
                <span className={`ob-buy-check-badge ${c.exempted ? 'exempted' : c.passed ? 'passed' : 'failed'}`}>
                  {c.exempted ? '已豁免' : c.passed ? '通过' : '未通过'}
                </span>
                {(c.value || !c.passed) && (
                  <span className="ob-buy-check-detail">
                    {c.value ? <b>{c.value}</b> : null}
                    {!c.passed && c.reason ? <span>{c.reason}</span> : null}
                  </span>
                )}
              </div>
            )),
          ])}
          <div className={`ob-conclusion ${v.hit ? 'hit' : ''}`}>
            {v.conclusionText}
          </div>
          {(v.posHints || []).map((p, pi) => (
            <div key={pi} className={`ob-position-hint${p.ew ? ' ew' : ''}`}>{p.text}</div>
          ))}
        </div>
      ))}
    </>
  );

  return (
    <>
      <div
        className="ob-diagnosis-card ob-buy-card ob-summary-card"
        role="button"
        tabIndex={0}
        title="点击查看买点诊断详细条件"
        onClick={() => setDetailOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setDetailOpen(true);
          }
        }}
      >
      {refreshing && (
        <div className="ob-refresh-mask">
          <Spin size="large" />
        </div>
      )}
      <div className="ob-diagnosis-header">
        <div className="ob-module-title">
          <RadarChartOutlined className="ob-module-icon" />
          <span>买点诊断</span>
        </div>
        <div className="ob-diagnosis-actions" onClick={(e) => e.stopPropagation()}>
          <span className={`ob-status-badge ${hit ? 'hit' : ''}`}>
            {isWashFusion
              ? `${wfFirstCount + wfSecondCount} 候选 · ${hit ? '🎯 已命中' : '未触发'}`
              : isIceRebound
                ? `${irCandidates?.poolSize ?? 0} 候选 · ${hit ? '🎯 已触发' : '未触发'}`
                : isBlockClimax
                  ? `${bcSnapshot?.candidates?.length ?? 0} 候选 · ${hit ? '🎯 已触发' : '未触发'}`
                  : (isMulti && totalCheckCount === 0) ? '诊断中...' : (!data && !isWashFusion && !isIceRebound && !isBlockClimax && !isMulti) ? '诊断中...' : hit ? '🎯 已命中' : `未满足 ${totalPassedCount}/${totalCheckCount}`}
          </span>
          <button className="ob-refresh-btn" onClick={handleRefresh} disabled={refreshing} title="手动刷新">
            <ReloadOutlined />
          </button>
        </div>
      </div>
      {/* 汇总信息：当前时间 + 各模式是否满足（详细条件点击弹窗查看） */}
      <div className="ob-diagnosis-body ob-summary-body">
        {(!data && !isWashFusion && !isIceRebound && !isBlockClimax && !isMulti) ? (
          <div className="ob-diagnosis-loading"><Spin size="small" /></div>
        ) : (
          <>
            <div className="ob-summary-meta">
              <span className="ob-summary-label">当前时间</span>
              <span className="ob-summary-text">{now.format('HH:mm:ss')}</span>
            </div>
            <div className="ob-summary-mode-list">
              {views.map((v) => {
                const total = v.checkGroups.reduce((n, g) => n + g.items.length, 0);
                const passed = v.checkGroups.reduce((n, g) => n + g.items.filter((c) => c.passed).length, 0);
                // 第一行：模式名 + 满足 / 未满足；第二行：未满足时的补充说明（门禁未过 / 不在买点时段 / 通过条数）
                const stateLabel = v.stateLabel || (v.hit ? '已满足' : total === 0 ? '诊断中…' : '未满足');
                const stateDesc = v.stateDesc != null ? v.stateDesc : (v.hit || total === 0 ? '' : `通过 ${passed}/${total}`);
                return (
                  <div key={v.mode} className={`ob-summary-mode ${v.hit ? 'hit' : 'miss'}`}>
                    <div className="ob-summary-mode-row">
                      <span className="ob-summary-mode-name">{v.label}</span>
                      <span className="ob-summary-mode-state">{stateLabel}</span>
                    </div>
                    {stateDesc ? <div className="ob-summary-mode-desc">{stateDesc}</div> : null}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
      </div>
      {/* 弹窗放在卡片外层：避免关闭/点击弹窗时事件冒泡到卡片 onClick 又重新打开 */}
      <Modal
        open={detailOpen}
        onCancel={() => {
          setDetailOpen(false);
        }}
        title={`买点诊断 · 详细条件（${now.format('HH:mm:ss')}）`}
        footer={null}
        width={820}
        destroyOnClose
        styles={modalTheme.styles}
      >
        <div className={modalTheme.bodyClassName}>{renderDetail()}</div>
      </Modal>
    </>
  );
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
    // mode='hot_money_extreme_win' 时后端返回「情绪游资-极致胜率」11 条龙头战法卖点（含⑪冲高回落 / ⑫开盘自救）；
    // buyDate 供「持仓第 N 日未拉开 +10%」判定
    const res = await axios.post(`/check_single_stock_sell_point`, {
      code: stock.code,
      costPrice: stock.costPrice,
      buyDate: stock.buyDate || null,
      mode,
      // 持仓显式指定的统一卖点策略优先（首板起爆 / 二板起爆等），未设置时后端按模式回退
      sellStrategy: stock.sellStrategy || null,
      // 顺逆周期标记：逆周期持仓不启用⑪⑫「竞价大幅低开后冲高回落 / 开盘自救」
      cycle: stock.cycle || 'pro',
    });
    return { ...res.data, ...base };
  } catch (err) {
    return { ...base, error: '诊断失败' };
  }
};

// 卖出提示文案：卖出 xx 股票的 xx 仓位（在 xx 时间买入，成本线为 xx）
const buildSellHint = (result) => {
  const weightText = result.weight != null ? `${result.weight}%` : '半仓';
  const buyAt = result.buyDate ? (result.buyTime ? `${result.buyDate} ${result.buyTime}` : result.buyDate) : '--';
  const costText = result.costPrice != null ? Number(result.costPrice).toFixed(2) : '--';
  return `建议卖出 ${result.stockName} ${weightText} 仓位（在 ${buyAt} 买入，成本线为 ${costText}）`;
};

// ==================== 卖点诊断卡片（自动运行） ====================
// 命中弹窗已移除（2026-10-21 用户调整）：命中提醒改由 App.jsx 全局诊断卡片（GlobalDiagnosisAlert）负责，
// 本卡片仅负责诊断数据展示；命中时保留卡片背景闪烁提示
const SellPointDiagnosisCard = ({ themeVars, themeClass, themeTone }) => {
  const mode = useStrategyMode();
  const isExtreme = mode === MODE_EXTREME_WIN;
  const isWashFusion = mode === MODE_WASH_FUSION;
  const isBlockClimax = mode === MODE_BLOCK_CLIMAX;
  const [results, setResults] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  // 卖点提醒开关：默认打开；状态持久化在后端 sell_point_reminder.json
  // 关闭后后端不再发飞书消息、也不再广播 open:true，前端因此不再弹提醒卡片 / 闪烁
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [reminderSaving, setReminderSaving] = useState(false);
  // 命中闪烁：后端下发 open:true 时卡片背景闪烁提示，数秒后自动恢复
  const [flash, setFlash] = useState(false);
  const flashTimerRef = useRef(null);
  // 详细条件弹窗：卡片只汇总持仓命中情况，点击卡片后弹窗展示每笔持仓的逐条卖点条件
  const [detailOpen, setDetailOpen] = useState(false);

  // 初次挂载读取后端持久化的提醒开关状态
  useEffect(() => {
    axios.get(`/get_sell_point_reminder`)
      .then((res) => {
        const enabled = res.data?.data?.enabled;
        if (typeof enabled === 'boolean') setReminderEnabled(enabled);
      })
      .catch(() => { /* 读取失败保持默认打开 */ });
  }, []);

  const handleToggleReminder = useCallback(async (checked) => {
    setReminderEnabled(checked);
    setReminderSaving(true);
    try {
      const res = await axios.post(`/set_sell_point_reminder`, { enabled: checked });
      const saved = res.data?.data?.enabled;
      if (typeof saved === 'boolean') setReminderEnabled(saved);
    } catch {
      setReminderEnabled(!checked);
      toast.error('卖点提醒开关保存失败');
    } finally {
      setReminderSaving(false);
    }
  }, []);

  // 独立接口拉取最新卖点诊断数据（卡片刷新按钮 / 初次挂载使用；不发飞书、不触发弹窗）
  const run = useCallback(async () => {
    try {
      const posRes = await axios.get(`/get_stock_position`);
      const positions = posRes.data || [];
      if (positions.length === 0) {
        setResults([]);
        return;
      }
      const todayStr = dayjs().format('YYYY-MM-DD');
      // 每笔持仓各自独立诊断（同一股票的多笔仓位会分别产生一张卡片）
      const list = await Promise.all(
        positions.map((stock) => diagnosePositionSellPoint(stock, todayStr, mode))
      );
      setResults(list);
    } catch (err) {
      console.error('卖点诊断刷新失败:', err);
    }
  }, [mode]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await run(); } finally { setRefreshing(false); }
  }, [run]);

  // 卖点诊断：由后端 WebSocket 集中推送（每 10s 一次），前端不再轮询
  //   - 每条消息更新卡片诊断数据
  //   - 命中弹窗不再由本组件处理（改由 App.jsx 全局诊断卡片弹出）；命中时保留卡片闪烁
  //   - 卡片内刷新按钮仍走独立接口拉取最新数据（handleRefresh）
  //   - 初次挂载一次性拉取一次（非交易时段也能展示最近诊断结果）
  useEffect(() => {
    run();
    const unsubscribe = subscribeSellPointPush((msg) => {
      const list = msg?.data?.results;
      if (Array.isArray(list)) setResults(list);
      if (msg?.open === true) {
        setFlash(true);
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
        flashTimerRef.current = setTimeout(() => setFlash(false), 6000);
      }
    });
    return () => {
      unsubscribe();
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, [run]);

  const hitStocks = results.filter((r) => r.isSell === true);
  const modalTheme = buildDiagnosisModalTheme({ themeVars, themeClass, themeTone });

  // 详细条件（弹窗内容）：每笔持仓的逐条卖点条件与卖出提示
  const renderDetail = () => results.map((r) => (
    <div key={r.positionId || r.code} className={`ob-sell-stock ${r.isSell ? 'hit' : ''}`}>
      <div className="ob-sell-stock-header">
        {/* 第一行：股票名称 + 代码 */}
        <div className="ob-sell-header-row ob-sell-header-row--title">
          <div>
            <span className="ob-sell-stock-name">{r.stockName}</span>
            <span className="ob-sell-stock-code">{r.code}</span>
          </div>
          <span className={`ob-sell-stock-tag ${r.isSell ? 'hit' : 'safe'}`}>
            {r.buyToday ? '买入当日' : r.error ? '诊断失败' : r.isSell ? '建议卖出' : '建议持有'}
          </span>
        </div>
        {/* 第二行：仓位 / 买入时间 / 成本线 / 涨幅 / 状态 */}
        <div className="ob-sell-header-row">
          {r.weight != null && (
            <span className="ob-sell-stock-weight">仓位 {r.weight}%</span>
          )}
          <span className="ob-sell-stock-buytime">
            买入 {r.buyDate || '--'}{r.buyTime ? ` ${r.buyTime}` : ''}
          </span>
          {r.costPrice != null && (
            <span className="ob-sell-stock-cost">成本线 {Number(r.costPrice).toFixed(2)}</span>
          )}
          {r.detail?.change !== undefined && (
            <span className={`ob-sell-stock-change ${r.detail.change >= 0 ? 'ob-up' : 'ob-down'}`}>
              {formatSignedPercent(r.detail.change)}
            </span>
          )}
        </div>
      </div>
      <div className="ob-sell-stock-conds">
        {r.buyToday ? (
          <div className="ob-check-reason">买入当日卖点诊断不生效，次日起生效</div>
        ) : r.error ? (
          <div className="ob-check-reason">{r.error}</div>
        ) : (r.conditions && r.conditions.length > 0 ? r.conditions.sort((a, b) => (b.satisfied ? 3 : b.exempted ? 2 : b.pending ? 1 : 0) - (a.satisfied ? 3 : a.exempted ? 2 : a.pending ? 1 : 0)).map((cond, cidx) => (
          <div key={cidx} className={`ob-sell-cond ${cond.satisfied ? 'hit' : cond.exempted ? 'exempted' : cond.pending ? 'pending' : 'safe'}`}>
            <span className="ob-sell-cond-name">{cond.name}</span>
            <span className="ob-sell-cond-badge">
              {cond.satisfied ? '触发' : cond.exempted ? '已豁免' : cond.pending ? (cond.pendingMinutes != null ? `确认中 ${cond.pendingMinutes}/5min` : '确认中') : '未触发'}
            </span>
            <div className="ob-sell-cond-detail">{cond.detail}</div>
          </div>
        )) : (
          <div className="ob-check-reason">{r.conclusion}</div>
        ))}
        {r.isSell && !r.buyToday && !r.error && (
          <div className="ob-sell-hint">{buildSellHint(r)}</div>
        )}
      </div>
    </div>
  ));

  return (
    <>
      <div
        className={`ob-diagnosis-card ob-sell-card ob-summary-card ${flash ? 'is-flash' : ''}`}
        role="button"
        tabIndex={0}
        title="点击查看卖点诊断详细条件"
        onClick={() => setDetailOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setDetailOpen(true);
          }
        }}
      >
      {refreshing && (
        <div className="ob-refresh-mask">
          <Spin size="large" />
        </div>
      )}
      <div className="ob-diagnosis-header">
        <div className="ob-module-title" title={
          isWashFusion
            ? '卖点条件：首板起爆 5 条 / 二板起爆 7 条（按持仓「卖点类型」区分，1min 时间桶集中诊断；未设置时按首板起爆兜底）'
            : isExtreme
              ? '卖点条件：完整龙头战法 9 条 + 竞价大幅低开后「冲高回落 / 开盘自救」（共 11 条，情绪游资-极致胜率）'
              : isBlockClimax
                ? '卖点条件：通用 7 条件（已禁用「连续三日抗分歧弱势」「科技板块情绪退潮」）+ 盘中大跌强卖 -5%（2026-12-25 由 -7% 收紧）+ 跌破成本线-2%（2026-12-25 由 0 改为 -2%，禁用竞价低开自救）+ 被套次日竞价低开 09:50 卖出（板块集体高潮5%，5min 时间桶；未设置时按板块集体高潮兜底）'
                : '卖点条件：N 日涨幅最大策略'
        }>
          <WarningOutlined className="ob-module-icon" />
          <span>卖点诊断</span>
          {/* 2026-11-04：标题栏不再展示当前策略名称（策略由每笔持仓自身所属模式决定，见弹窗明细） */}
        </div>
        <div className="ob-diagnosis-actions" onClick={(e) => e.stopPropagation()}>
          <span className={`ob-status-badge ${hitStocks.length > 0 ? 'hit' : ''}`}>
            {results.length === 0 ? '暂无持仓' : hitStocks.length > 0 ? `⚠️ ${hitStocks.length} 笔命中` : `${results.length} 笔持仓 · 未触发`}
          </span>
          <button className="ob-refresh-btn" onClick={handleRefresh} title="手动刷新">
            <ReloadOutlined />
          </button>
        </div>
      </div>
      {/* 汇总信息：持仓笔数与命中情况（逐笔明细点击弹窗查看） */}
      <div className="ob-diagnosis-body ob-summary-body">
        <div className="ob-summary-meta">
          <span className="ob-summary-label">持仓</span>
          {/* <span className="ob-summary-text">
            {results.length === 0
              ? '暂无持仓'
              : `${results.length} 笔持仓 · ${hitStocks.length > 0 ? `${hitStocks.length} 笔命中卖点` : '暂无命中'}`}
          </span> */}
          <div
            className="ob-reminder-switch"
            title="关闭后不再发送飞书提醒，也不弹出提醒卡片"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="ob-reminder-switch-label">打开提醒</span>
            <AntSwitch
              size="small"
              checked={reminderEnabled}
              loading={reminderSaving}
              onChange={handleToggleReminder}
            />
          </div>
        </div>
        {results.length > 0 && (
          <div className="ob-summary-stock-list">
            {results.map((r) => (
              <div key={r.positionId || r.code} className={`ob-summary-stock ${r.isSell ? 'hit' : ''}`}>
                <span className="ob-summary-stock-name">
                  {r.stockName}
                  <i>{r.code}</i>
                </span>
                <span className={`ob-summary-stock-tag ${r.buyToday ? 'today' : r.error ? 'error' : r.isSell ? 'hit' : 'safe'}`}>
                  {r.buyToday ? '买入当日' : r.error ? '诊断失败' : r.isSell ? '建议卖出' : '建议持有'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      </div>
      {/* 弹窗放在卡片外层：避免关闭/点击弹窗时事件冒泡到卡片 onClick 又重新打开 */}
      <Modal
        open={detailOpen}
        onCancel={() => setDetailOpen(false)}
        title={`卖点诊断 · 详细条件（${results.length} 笔持仓）`}
        footer={null}
        width={820}
        destroyOnClose
        styles={modalTheme.styles}
      >
        <div className={modalTheme.bodyClassName}>{renderDetail()}</div>
      </Modal>
    </>
  );
};

// ==================== 主页面 ====================
const OpeningBattle = () => {
  const bannerRef = useRef(null);

  // 进入页面时直接定位到顶部横幅条：在浏览器绘制前设置滚动位置，
  // 不产生任何滚动动画，也不沿用上一页面遗留的滚动位置（路由切换或刷新都会重新触发）
  useLayoutEffect(() => {
    // 刷新时关闭浏览器自身的滚动位置恢复，避免先停在旧位置再跳动
    const prevRestoration = 'scrollRestoration' in window.history ? window.history.scrollRestoration : null;
    if (prevRestoration !== null) window.history.scrollRestoration = 'manual';

    const banner = bannerRef.current;
    if (banner) {
      const top = banner.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, Math.max(0, top));
    }

    return () => {
      if (prevRestoration !== null) window.history.scrollRestoration = prevRestoration;
    };
  }, []);

  // 网络检测轮询：每 3s 探测外网，超过 1s 未返回即通过浏览器通知提醒网络差
  useNetworkWatch();

  // 买点是否命中（由买点诊断卡片回调），命中时 3 日涨幅榜中唯一推荐标的的标签改为「买点触发」
  const [buyPointHit, setBuyPointHit] = useState(false);

  // ==================== 主题包 / DIY 主题色（与盯盘页同款功能体系） ====================
  // themeColor 结构: { pack, randomPlay, itemTitleColor, itemBorderColor, numberFontFamily, numberFontSize }
  // pack: 主题包 id（'' 为默认样式），生效时 DIY 字段禁用，样式由主题包 CSS 变量接管
  const [themeColor, setThemeColor] = useState(() => {
    try {
      const saved = localStorage.getItem('ob_themeColor');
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
  // 主题包列表：由后端 /ob_theme_packs/list 返回，加载失败时回退到本地静态列表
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

  // 主题包 CSS 变量（挂到 .opening-battle-container 上）
  const packVars = useMemo(
    () => (activeThemePack ? buildPackVars(activeThemePack) : undefined),
    [activeThemePack]
  );

  // 主题包明暗：浅色主题下需要把仍沿用深色渐变的浅色文字压深，保证可读性
  const packTone = useMemo(() => getPackTone(activeThemePack), [activeThemePack]);

  // 主题包未生效时的 DIY 变量（仅 DIY 已设置字段；与主题包互斥）
  const diyActive = useMemo(
    () => !activeThemePack && hasDiyFields(themeColorView),
    [activeThemePack, themeColorView]
  );
  const diyVars = useMemo(
    () => (diyActive ? buildDiyVars(themeColorView) : undefined),
    [diyActive, themeColorView]
  );

  // 监听主题色配置变化并存入 localStorage
  useEffect(() => {
    localStorage.setItem('ob_themeColor', JSON.stringify(themeColor));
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

  // 应用后端返回的主题包列表：同步到模块级缓存
  const applyThemePacks = (packs) => {
    if (!Array.isArray(packs)) return;
    setRemoteThemePacks(packs);
    setThemePacks(packs);
  };

  // 从后端加载主题包列表；失败时保留当前列表（首次加载失败则使用本地静态列表）
  const loadThemePacks = async () => {
    try {
      const res = await axios.get(`/ob_theme_packs/list`);
      if (res.data?.success) applyThemePacks(res.data.data);
    } catch (error) {
      console.error('加载主题包列表失败:', error);
    }
  };

  useEffect(() => {
    loadThemePacks();
    // 仅首次进入页面加载一次，之后由弹窗打开/增删操作刷新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 新增主题包：后端校验 JSON 结构，成功后刷新列表
  const handleAddThemePack = async (pack) => {
    const res = await axios.post(`/ob_theme_packs/add`, { pack });
    if (!res.data?.success) throw new Error(res.data?.message || '新增主题包失败');
    applyThemePacks(res.data.data);
    return res.data.data;
  };

  // 更新主题包（编辑颜色后保存）：后端按 token 合并，成功后刷新列表
  const handleUpdateThemePack = async (id, tokens) => {
    const res = await axios.post(`/ob_theme_packs/update`, { id, pack: { tokens } });
    if (!res.data?.success) throw new Error(res.data?.message || '更新主题包失败');
    applyThemePacks(res.data.data);
    return res.data.data;
  };

  // 删除主题包；若删除的是当前生效主题，则回退到默认主题
  const handleDeleteThemePack = async (id) => {
    const res = await axios.post(`/ob_theme_packs/delete`, { id });
    if (!res.data?.success) throw new Error(res.data?.message || '删除主题包失败');
    applyThemePacks(res.data.data);
    setThemeColor(prev => (prev.pack === id ? { ...prev, pack: '' } : prev));
    setThemePreviewPack(prev => (prev === id ? '' : prev));
    setThemePreviewPackData(prev => (prev?.id === id ? null : prev));
    return res.data.data;
  };

  const handleSaveThemeColor = (next) => {
    setThemeColor(next);
    setThemePreviewPack(null);
    setThemePreviewPackData(null);
    setThemeColorModalVisible(false);
  };

  // 关闭弹窗：未保存的预览失效，恢复已保存的主题
  const handleCancelThemeColor = () => {
    setThemePreviewPack(null);
    setThemePreviewPackData(null);
    setThemeColorModalVisible(false);
  };

  return (
    <div
      className={`opening-battle-container${activeThemePack ? ' pack-active' : ''}${activeThemePack && packTone === 'light' ? ' ob-tone-light' : ''}${diyActive ? ' diy-active' : ''}`}
      style={packVars || diyVars}
    >
      {/* 顶部交易纪律横幅：结构化出手 > 绝杀（2026-11-14 用户要求） */}
      <div className="ob-principle-banner" ref={bannerRef}>
        <RocketOutlined className="ob-principle-banner-icon" />
        <span className="ob-principle-banner-text">
          不管你打球再怎么随机应变，数据想要好看一定永远来自于高度结构化的出手分布，比如库里的无球跑动经挡拆掩护后的接球三分。结构化出手永远比绝杀更重要，不可被复制的出手机会宁可不要！宁可不要的前提是你愿意接受踏空！
        </span>
      </div>
      <div className="ob-layout">
        {/* 第一行：资金分时图 | 资金明细 | 成交量（左） + 买点诊断 / 卖点诊断汇总卡（右，与左侧模块等高） */}
        <div className="ob-row ob-row-first">
          <FundChartModule chartTone={packTone} />
          <div className="ob-summary-column">
            <BuyPointDiagnosisCard
              onResultChange={setBuyPointHit}
              themeVars={packVars || diyVars}
              themeClass={activeThemePack ? 'pack-active' : diyActive ? 'diy-active' : ''}
              themeTone={packTone}
            />
            <SellPointDiagnosisCard
              themeVars={packVars || diyVars}
              themeClass={activeThemePack ? 'pack-active' : diyActive ? 'diy-active' : ''}
              themeTone={packTone}
            />
          </div>
        </div>
        {/* 第二行：候选列表卡片（单模式一个卡片；多选模式每个勾选模式各一个卡片，平分宽度、等高、超内容滚动） */}
        {/* 重点板块涨跌幅前十已移除（2026-11-03 用户要求） */}
        <div className="ob-row ob-row-second">
          <TopChange3dModule buyPointHit={buyPointHit} />
        </div>
      </div>

      {/* 右下角固定主题切换按钮：渲染到 body 上，避免页面祖先（.content-inner 的 backdrop-filter）
          创建包含块，导致 position: fixed 相对长页面底部定位（2026-11-04 修复） */}
      {createPortal(
        <button
          type="button"
          className="ob-theme-fab"
          title="主题与 DIY 主题色设置"
          style={packVars || diyVars}
          onClick={() => setThemeColorModalVisible(true)}
        >
          <BgColorsOutlined />
        </button>,
        document.body
      )}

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
    </div>
  );
};

export default OpeningBattle;
