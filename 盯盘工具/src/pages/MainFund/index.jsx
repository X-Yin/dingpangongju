import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import axios from 'axios';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import dayjs from 'dayjs';
import { isAfterMarketClose } from '../../utils/tradingDay';
import { Tabs, Switch as AntSwitch, Select, Spin, Button, Modal, Checkbox, Input, Tag } from 'antd';
import { RobotOutlined, CopyOutlined, ThunderboltOutlined, LineChartOutlined, AppstoreOutlined, PlusOutlined, SearchOutlined, CloseOutlined, ReloadOutlined } from '@ant-design/icons';
import { marked } from 'marked';
import { local_ip } from '../../constant';
import BuyPointDiagnosisDrawer from '../../components/FloatingBuyPointDiagnosis';
import BlockVolumeRatio from '../../components/BlockVolumeRatio';
import BlockStrengthPanel from '../../components/BlockStrengthPanel';
import RealtimeIndex from './RealtimeIndex';
import { subscribeBuyPointPush } from '../../utils/buyPointWs';
import '../../components/FloatingBuyPointDiagnosis/index.scss';
import './index.scss';
import toast from '../../components/Toast';

marked.setOptions({ breaks: true, gfm: true });

const { Option } = Select;

// 是否已收盘（统一来自 utils/tradingDay，非交易日视为已收盘，交易日 9:15 前或 14:59 及以后）

const parseMoneyValue = (val) => {
  if (typeof val === 'number') return val;
  if (!val) return 0;
  let str = String(val);
  const sign = str.startsWith('-') ? -1 : 1;
  if (str.startsWith('+') || str.startsWith('-')) str = str.slice(1);
  let num = parseFloat(str.replace(/亿|万/g, '')) || 0;
  if (String(val).indexOf('万') !== -1) {
    num = num / 10000;
  }
  return sign * num;
};

const timeStrToMinutes = (timeStr) => {
  const h = parseInt(timeStr.substring(0, 2));
  const m = parseInt(timeStr.substring(2, 4));
  return h * 60 + m;
};

const minutesToTimeStr = (totalMin) => {
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}00`;
};

const formatDisplayTime = (timeStr) => {
  if (timeStr.length >= 6) {
    return `${timeStr.substring(0, 2)}:${timeStr.substring(2, 4)}:${timeStr.substring(4, 6)}`;
  }
  return timeStr;
};

// 转换为连续交易分钟（9:30=0，11:30=120，13:00=120，15:00=240），用于跨午休回溯 N 分钟前
const toTradingMinute = (timeStr) => {
  const h = parseInt(timeStr.substring(0, 2));
  const m = parseInt(timeStr.substring(2, 4));
  const totalMin = h * 60 + m;
  if (totalMin <= 11 * 60 + 30) return totalMin - (9 * 60 + 30);
  return 120 + (totalMin - 13 * 60);
};

// 分区模式为全部板块分配颜色（黄金角取色，输出 hex 以兼容 lightweight-charts）
const getPartitionBlockColor = (index) => {
  const hue = (index * 137.508) % 360;
  const s = 0.7;
  const l = 0.45;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
};

// hex 转rgba（虚化其他折线时降低透明度用）
const hexToRgba = (hex, alpha = 1) => {
  if (!hex || !hex.startsWith('#')) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const aggregateToInterval = (data, intervalMinutes) => {
  if (!data || data.length === 0) return [];
  const sortedData = [...data].sort((a, b) => {
    const ta = Array.isArray(a) ? a[0] : a.time;
    const tb = Array.isArray(b) ? b[0] : b.time;
    return ta.localeCompare(tb);
  });

  const buckets = {};
  const tradingSlots = [];
  const morningStart = 9 * 60 + 30;
  const morningEnd = 11 * 60 + 30;
  const afternoonStart = 13 * 60;
  const afternoonEnd = 15 * 60;

  // tradingSlots 为每个间隔窗的结束边界（标签）：例如 5min 时 9:35, 9:40, ... 15:00
  for (let t = morningStart + intervalMinutes; t <= morningEnd; t += intervalMinutes) tradingSlots.push(t);
  for (let t = afternoonStart + intervalMinutes; t <= afternoonEnd; t += intervalMinutes) tradingSlots.push(t);

  sortedData.forEach((item) => {
    const timeStr = Array.isArray(item) ? item[0] : (item.rawTime || item.time);
    const val = Array.isArray(item) ? item[1] : item;
    const totalMin = timeStrToMinutes(timeStr);
    let bucketMin = null;
    // 归属到「不小于该时间的下一个结束边界」对应的窗口：例如 9:35~9:39 计入标签 9:40
    for (const slot of tradingSlots) {
      if (totalMin < slot) {
        bucketMin = slot;
        break;
      }
    }
    if (bucketMin === null && tradingSlots.length > 0) {
      bucketMin = tradingSlots[tradingSlots.length - 1];
    }
    if (bucketMin !== null) {
      // 主力和成交量为累计值，取窗口内最新一条作为该窗口值；末值相对上一窗口的增量由展示端计算
      buckets[bucketMin] = {
        lastMain: Array.isArray(val) ? parseMoneyValue(val[1]?.mainMoney) : parseMoneyValue(val.mainMoney),
        lastAmount: Array.isArray(val) ? parseMoneyValue(val[1]?.amountChangeDiff) : parseMoneyValue(val.amountChangeDiff),
        rawTime: timeStr,
      };
    }
  });

  const result = [];
  tradingSlots.forEach((slot) => {
    const entry = buckets[slot];
    if (entry) {
      const bucketTimeStr = minutesToTimeStr(slot);
      result.push({
        time: bucketTimeStr,
        displayTime: formatDisplayTime(bucketTimeStr),
        mainMoney: entry.lastMain,
        amountChangeDiff: entry.lastAmount,
        rawTime: entry.rawTime,
      });
    }
  });
  return result;
};

// Tab 首次挂载时面板可能仍是 display:none，clientWidth/clientHeight 为 0。
// 此时 fitContent 会让 lightweight-charts 以宽度 0 计算柱间距并留下错误的可见范围；
// 等容器真正可见、尺寸同步到图表后再 fit 一次，避免折线挤在右侧或 canvas 宽度为 0。
const fitMainFundChart = (chart, container) => {
  if (!chart || !container || container.clientWidth <= 0 || container.clientHeight <= 0) return;
  chart.resize(container.clientWidth, container.clientHeight);
  chart.timeScale().fitContent();
};

const normalizeHistoryData = (fund5min, amount10min) => {
  const map = new Map();
  (fund5min || []).forEach(item => {
    map.set(item.time, {
      time: item.time,
      displayTime: formatDisplayTime(item.time),
      mainMoney: parseMoneyValue(item.mainMoney),
      amountChangeDiff: null,
    });
  });
  (amount10min || []).forEach(item => {
    const existing = map.get(item.time);
    if (existing) {
      existing.amountChangeDiff = parseMoneyValue(item.amountChangeDiff);
    } else {
      map.set(item.time, {
        time: item.time,
        displayTime: formatDisplayTime(item.time),
        mainMoney: null,
        amountChangeDiff: parseMoneyValue(item.amountChangeDiff),
      });
    }
  });
  const sorted = Array.from(map.values()).sort((a, b) => a.time.localeCompare(b.time));
  let lastFund = 0;
  let lastAmount = 0;
  sorted.forEach(item => {
    if (item.mainMoney !== null && item.mainMoney !== undefined) {
      lastFund = item.mainMoney;
    } else {
      item.mainMoney = lastFund;
    }
    if (item.amountChangeDiff !== null && item.amountChangeDiff !== undefined) {
      lastAmount = item.amountChangeDiff;
    } else {
      item.amountChangeDiff = lastAmount;
    }
  });
  return sorted;
};


// 板块资金折线图颜色数组
const BLOCK_LINE_COLORS = [
  '#1890ff', '#52c41a', '#faad14', '#f5222d',
  '#722ed1', '#eb2f96', '#13c2c2', '#fa8c16',
  '#a0d911', '#2f54eb',
];

// 板块涨幅「合并视图」默认叠加的板块关键词（按去空格小写包含匹配解析为真实板块名）
const DEFAULT_MERGED_BLOCK_KEYWORDS = ['物理AI', 'AI局', '光模块', '光通信', 'PCB', '证券', '银行', '半导体'];

// 板块资金默认选中板块
const DEFAULT_SELECTED_BLOCKS = [
  'PCB', '半导体概念', '光通信模块', '创新药', '银行Ⅱ', '存储芯片',
  '液冷服务器', '黄金概念', '人形机器人', '商业航天', '短剧互动游戏'
];

// 热力图最小面积占比（百分比）
const MIN_AREA_PERCENT = 2;

const getSizeClass = (areaPercent) => {
  if (areaPercent >= 15) return 'size-xl';
  if (areaPercent >= 10) return 'size-lg';
  if (areaPercent >= 7) return 'size-md';
  if (areaPercent >= 4) return 'size-sm';
  if (areaPercent >= 2.5) return 'size-s';
  return 'size-xs';
};

// 按比例瓜分总面积（100%），同时保证每个板块不小于最小面积
const allocateAreas = (values, minPercent) => {
  const n = values.length;
  if (n === 0) return [];
  const effectiveMin = Math.min(minPercent, 100 / n);
  const absValues = values.map(v => Math.abs(v));
  const total = absValues.reduce((a, b) => a + b, 0);
  const totalArea = 100;
  if (total <= 0) {
    return new Array(n).fill(totalArea / n);
  }
  const clamped = new Array(n).fill(false);
  let changed = true;
  while (changed) {
    changed = false;
    const clampedCount = clamped.filter(Boolean).length;
    const remainingArea = totalArea - clampedCount * effectiveMin;
    let remainingTotal = 0;
    for (let i = 0; i < n; i++) {
      if (!clamped[i]) remainingTotal += absValues[i];
    }
    if (remainingTotal <= 0 || remainingArea <= 0) break;
    for (let i = 0; i < n; i++) {
      if (clamped[i]) continue;
      const proportional = (absValues[i] / remainingTotal) * remainingArea;
      if (proportional < effectiveMin) {
        clamped[i] = true;
        changed = true;
      }
    }
  }
  const areas = new Array(n);
  const clampedCount = clamped.filter(Boolean).length;
  const remainingArea = totalArea - clampedCount * effectiveMin;
  let remainingTotal = 0;
  for (let i = 0; i < n; i++) {
    if (clamped[i]) {
      areas[i] = effectiveMin;
    } else {
      remainingTotal += absValues[i];
    }
  }
  const unclampedCount = n - clampedCount;
  for (let i = 0; i < n; i++) {
    if (!clamped[i]) {
      areas[i] = remainingTotal > 0
        ? (absValues[i] / remainingTotal) * remainingArea
        : remainingArea / unclampedCount;
    }
  }
  return areas;
};

// Squarified treemap 算法
const squarify = (items, rect) => {
  const results = [];
  const { x: startX, y: startY, w: startW, h: startH } = rect;
  if (items.length === 0 || startW <= 0 || startH <= 0) return results;
  const sorted = [...items].sort((a, b) => b.area - a.area);
  const totalItemArea = sorted.reduce((s, it) => s + it.area, 0);
  if (totalItemArea <= 0) {
    const n = sorted.length;
    sorted.forEach((it, i) => {
      results.push({ index: it.index, x: startX, y: startY + (startH / n) * i, w: startW, h: startH / n });
    });
    return results;
  }
  const containerArea = startW * startH;
  const scaleFactor = containerArea / totalItemArea;
  const scaled = sorted.map(it => ({ ...it, area: it.area * scaleFactor }));
  const worstRatio = (rowAreas, side) => {
    if (rowAreas.length === 0 || side <= 0) return Infinity;
    const sum = rowAreas.reduce((a, b) => a + b, 0);
    if (sum <= 0) return Infinity;
    const max = Math.max(...rowAreas);
    const min = Math.min(...rowAreas);
    if (min <= 0) return Infinity;
    const s2 = side * side;
    return Math.max((s2 * max) / (sum * sum), (sum * sum) / (s2 * min));
  };
  const process = (remaining, x, y, w, h) => {
    if (remaining.length === 0) return;
    if (remaining.length === 1) {
      results.push({ index: remaining[0].index, x, y, w, h });
      return;
    }
    if (w <= 0 || h <= 0) return;
    const isHorizontal = w >= h;
    const side = Math.min(w, h);
    const rowItems = [];
    const rowAreas = [];
    let bestWorst = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const trialAreas = [...rowAreas, remaining[i].area];
      const trialWorst = worstRatio(trialAreas, side);
      if (rowItems.length === 0 || trialWorst <= bestWorst) {
        rowItems.push(remaining[i]);
        rowAreas.push(remaining[i].area);
        bestWorst = trialWorst;
      } else {
        break;
      }
    }
    const rest = remaining.slice(rowItems.length);
    const rowArea = rowAreas.reduce((a, b) => a + b, 0);
    if (isHorizontal) {
      const stripWidth = h > 0 ? rowArea / h : 0;
      let cy = y;
      for (const it of rowItems) {
        const itemH = stripWidth > 0 ? it.area / stripWidth : 0;
        results.push({ index: it.index, x, y: cy, w: stripWidth, h: itemH });
        cy += itemH;
      }
      process(rest, x + stripWidth, y, w - stripWidth, h);
    } else {
      const stripHeight = w > 0 ? rowArea / w : 0;
      let cx = x;
      for (const it of rowItems) {
        const itemW = stripHeight > 0 ? it.area / stripHeight : 0;
        results.push({ index: it.index, x: cx, y, w: itemW, h: stripHeight });
        cx += itemW;
      }
      process(rest, x, y + stripHeight, w, h - stripHeight);
    }
  };
  process(scaled, startX, startY, startW, startH);
  return results;
};

// 给定一组数值，计算 treemap 布局
const computeTreemapLayout = (values) => {
  const n = values.length;
  if (n === 0) return [];
  const areas = allocateAreas(values, MIN_AREA_PERCENT);
  const treemapItems = areas.map((area, index) => ({ area, index }));
  const layout = squarify(treemapItems, { x: 0, y: 0, w: 100, h: 100 });
  const layoutMap = new Map();
  layout.forEach(l => layoutMap.set(l.index, l));
  return areas.map((_area, index) => {
    const pos = layoutMap.get(index);
    const areaPercent = (pos.w * pos.h) / 100;
    return {
      tileX: pos.x,
      tileY: pos.y,
      tileW: pos.w,
      tileH: pos.h,
      areaPercent,
      sizeClass: getSizeClass(areaPercent),
    };
  });
};

// 构建热力图数据项
const buildHeatmapItems = (dataList, valueKey = 'money') => {
  if (!dataList || dataList.length === 0) return [];
  const sortedItems = [...dataList].sort((a, b) => Math.abs(b[valueKey]) - Math.abs(a[valueKey]));
  const maxAbsValue = sortedItems.length > 0 ? Math.abs(sortedItems[0][valueKey] || 0) : 0;
  const values = sortedItems.map(item => Math.abs(item[valueKey] || 0));
  const layouts = computeTreemapLayout(values);
  return sortedItems.map((item, index) => {
    const value = item[valueKey] || 0;
    const absValue = Math.abs(value);
    const intensity = maxAbsValue > 0 ? absValue / maxAbsValue : 0;
    const isPositive = value >= 0;
    const layout = layouts[index];
    const areaPercent = layout.areaPercent;
    const saturation = 0.25 + intensity * 0.65;
    const brightness = isPositive ? `rgba(245, 34, 45, ${saturation})` : `rgba(82, 196, 26, ${saturation})`;
    const borderLightness = isPositive ? 'rgba(220, 20, 60, 0.45)' : 'rgba(67, 160, 71, 0.45)';
    const shouldUseWhiteText = intensity >= 0.4 || areaPercent >= 8;
    return {
      ...item,
      rank: index + 1,
      intensity,
      value,
      toneClass: isPositive ? 'positive' : 'negative',
      sizeClass: layout.sizeClass,
      tileX: layout.tileX,
      tileY: layout.tileY,
      tileW: layout.tileW,
      tileH: layout.tileH,
      areaPercent,
      heatColor: brightness,
      borderColor: borderLightness,
      textColor: shouldUseWhiteText ? '#ffffff' : '#1f2937',
      subTextColor: shouldUseWhiteText ? 'rgba(255, 255, 255, 0.85)' : 'rgba(75, 85, 99, 0.8)',
    };
  });
};

// 分区模式：单个板块的独立折线图卡片（主力资金 亿 口径）
const BlockPartitionChart = ({ blockName, color, points, latest, delta, windowLabel }) => {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);

  // 图表只创建一次，后续轮询仅更新数据，避免全部板块的图表被反复重建
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#6b7890',
        fontSize: 10,
      },
      width: container.clientWidth,
      height: container.clientHeight,
      grid: {
        vertLines: { color: 'rgba(18, 33, 58, 0.04)' },
        horzLines: { color: 'rgba(18, 33, 58, 0.04)' },
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: 'rgba(18, 33, 58, 0.08)',
        tickMarkFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      localization: {
        timeFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      rightPriceScale: {
        borderColor: 'rgba(18, 33, 58, 0.08)',
        scaleMargins: { top: 0.15, bottom: 0.15 },
      },
      handleScroll: false,
      handleScale: false,
    });
    chartRef.current = chart;
    seriesRef.current = chart.addLineSeries({
      color: 'transparent',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: {
        type: 'custom',
        formatter: (value) => `${value > 0 ? '+' : ''}${value.toFixed(2)}亿`,
      },
    });

    const resize = () => chart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize);
      observer.observe(container);
    } else {
      window.addEventListener('resize', resize);
    }

    return () => {
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', resize);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || !points.length) return;
    series.applyOptions({ color });
    series.setData(points);
    chart.timeScale().fitContent();
    chart.timeScale().applyOptions({ fixLeftEdge: true, fixRightEdge: true, rightOffset: 0 });
  }, [points, color]);

  return (
    <div className="block-partition-card">
      <div className="block-partition-card-header">
        <span className="block-partition-card-name" style={{ color }}>{blockName}</span>
        <span className="block-partition-card-value">
          {latest >= 0 ? '+' : ''}{latest.toFixed(2)}亿
        </span>
        <span
          className={`block-partition-card-delta ${delta === null ? 'neutral' : delta >= 0 ? 'up' : 'down'}`}
          title={delta === null ? `缺少${windowLabel}的数据` : `相比${windowLabel}`}
        >
          {delta === null ? '--' : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)}亿`}
        </span>
      </div>
      <div ref={containerRef} className="block-partition-card-body" />
    </div>
  );
};

// 板块涨幅 Tab：单个板块的独立折线图卡片（涨跌幅 % 口径，按 1min 维度）
const BlockChangePartitionChart = ({ blockName, color, points, latest, delta10, delta30, windowFilter }) => {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#6b7890',
        fontSize: 10,
      },
      width: container.clientWidth,
      height: container.clientHeight,
      grid: {
        vertLines: { color: 'rgba(18, 33, 58, 0.04)' },
        horzLines: { color: 'rgba(18, 33, 58, 0.04)' },
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: 'rgba(18, 33, 58, 0.08)',
        tickMarkFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      localization: {
        timeFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      rightPriceScale: {
        borderColor: 'rgba(18, 33, 58, 0.08)',
        scaleMargins: { top: 0.15, bottom: 0.15 },
      },
      handleScroll: false,
      handleScale: false,
    });
    chartRef.current = chart;
    seriesRef.current = chart.addLineSeries({
      color: 'transparent',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: {
        type: 'custom',
        formatter: (value) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`,
      },
    });

    const resize = () => chart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize);
      observer.observe(container);
    } else {
      window.addEventListener('resize', resize);
    }

    return () => {
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', resize);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || !points.length) return;
    series.applyOptions({ color });
    series.setData(points);
    chart.timeScale().fitContent();
    chart.timeScale().applyOptions({ fixLeftEdge: true, fixRightEdge: true, rightOffset: 0 });
  }, [points, color]);

  // 根据当前 filter 选要展示的 delta
  const deltaToShow = windowFilter === 'up30' ? delta30 : windowFilter === 'up10' ? delta10 : null;
  const deltaWindowLabel = windowFilter === 'up30' ? '30min' : windowFilter === 'up10' ? '10min' : null;

  return (
    <div className="block-partition-card">
      <div className="block-partition-card-header">
        <span className="block-partition-card-name" style={{ color }}>{blockName}</span>
        <span className={`block-partition-card-value ${latest >= 0 ? 'up' : latest < 0 ? 'down' : 'neutral'}`}>
          {latest === null || latest === undefined ? '--' : `${latest >= 0 ? '+' : ''}${latest.toFixed(2)}%`}
        </span>
        {deltaToShow !== null && deltaToShow !== undefined && (
          <span
            className={`block-partition-card-delta ${deltaToShow >= 0 ? 'up' : 'down'}`}
            title={`相比${deltaWindowLabel}前 avgChange 的变化`}
          >
            {deltaWindowLabel}前 {deltaToShow >= 0 ? '+' : ''}{deltaToShow.toFixed(2)}
          </span>
        )}
      </div>
      <div ref={containerRef} className="block-partition-card-body" />
    </div>
  );
};

// 板块涨幅「合并视图」：多个板块的 avgChange 折线叠加在同一张 lightweight-charts 图中
// 交互与板块资金 tab 的默认叠加折线图一致：crosshair tooltip + 右侧轴 label（悬浮 label 高亮对应折线、虚化其他）
const BlockChangeMergedChart = ({ seriesList }) => {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const tooltipRef = useRef(null);
  const seriesMapRef = useRef(new Map());
  const infoListRef = useRef([]);
  const lastValuesRef = useRef([]);
  const [axisLabels, setAxisLabels] = useState([]);
  const [hoveredBlock, setHoveredBlock] = useState(null);

  // 计算右侧轴 label 位置：按每条折线最新值的 y 坐标定位，带最小间距防重叠
  const updateAxisLabels = useCallback(() => {
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!chart || !container) return;
    const height = container.clientHeight;
    const labels = [];
    infoListRef.current.forEach((info, idx) => {
      const series = seriesMapRef.current.get(info.name);
      const lastValue = lastValuesRef.current[idx];
      if (!series || lastValue == null) return;
      const y = series.priceToCoordinate(lastValue);
      if (y == null) return;
      labels.push({ name: info.name, color: info.color, value: lastValue, y });
    });
    labels.sort((a, b) => a.y - b.y);
    const minGap = 18;
    for (let i = 1; i < labels.length; i++) {
      if (labels[i].y - labels[i - 1].y < minGap) {
        labels[i].y = labels[i - 1].y + minGap;
      }
    }
    labels.forEach(label => {
      label.y = Math.max(10, Math.min(height - 10, label.y));
    });
    setAxisLabels(labels);
  }, []);

  // 悬浮高亮：选中的折线加粗，其他虚化（与板块资金折线图交互一致）
  const applyHighlight = useCallback((blockName) => {
    seriesMapRef.current.forEach((series, name) => {
      const info = infoListRef.current.find(i => i.name === name);
      if (!info) return;
      if (blockName && name === blockName) {
        series.applyOptions({ color: info.color, lineWidth: 3 });
      } else if (blockName) {
        series.applyOptions({ color: hexToRgba(info.color, 0.12), lineWidth: 1 });
      } else {
        series.applyOptions({ color: info.color, lineWidth: 2 });
      }
    });
    requestAnimationFrame(() => updateAxisLabels());
  }, [updateAxisLabels]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#6b7890',
        fontSize: 11,
      },
      width: container.clientWidth,
      height: container.clientHeight,
      grid: {
        vertLines: { color: 'rgba(18, 33, 58, 0.04)' },
        horzLines: { color: 'rgba(18, 33, 58, 0.04)' },
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: 'rgba(18, 33, 58, 0.08)',
        tickMarkFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      localization: {
        timeFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      rightPriceScale: {
        borderColor: 'rgba(18, 33, 58, 0.08)',
        autoScale: true,
        minimumWidth: 130,
        scaleMargins: { top: 0.1, bottom: 0.1 },
      },
      handleScroll: false,
      handleScale: false,
      crosshair: {
        mode: 1,
        vertLine: { width: 1, color: '#94a3b8', style: LineStyle.Dotted, labelBackgroundColor: '#1e293b' },
        horzLine: { width: 1, color: '#94a3b8', style: LineStyle.Dotted, labelBackgroundColor: '#1e293b' },
      },
    });
    chartRef.current = chart;

    const resize = () => {
      chart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
      requestAnimationFrame(() => updateAxisLabels());
    };
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize);
      observer.observe(container);
    } else {
      window.addEventListener('resize', resize);
    }

    // tooltip 悬浮显示（口径与板块资金折线图一致，值为 % 涨跌幅）
    const tooltip = tooltipRef.current;
    const TOOLTIP_MARGIN = 15;
    chart.subscribeCrosshairMove(param => {
      if (
        !param.point || !param.time ||
        param.point.x < 0 || param.point.x > container.clientWidth ||
        param.point.y < 0 || param.point.y > container.clientHeight
      ) {
        tooltip.style.display = 'none';
      } else {
        tooltip.style.display = 'block';
        const seriesData = [];
        seriesMapRef.current.forEach((series, name) => {
          const data = param.seriesData.get(series);
          const info = infoListRef.current.find(i => i.name === name);
          if (data && info) {
            seriesData.push({ name, value: data.value, color: info.color });
          }
        });
        seriesData.sort((a, b) => b.value - a.value);
        const timeStr = typeof param.time === 'number' ? dayjs.unix(param.time).format('HH:mm:ss') : param.time;
        let content = `<div class="block-tooltip-header">${timeStr}</div>`;
        seriesData.forEach(item => {
          const sign = item.value > 0 ? '+' : '';
          content += `<div class="block-tooltip-item"><span class="block-tooltip-dot" style="background: ${item.color}"></span><span class="block-tooltip-name">${item.name}</span><span class="block-tooltip-value" style="color: ${item.color}">${sign}${item.value.toFixed(2)}%</span></div>`;
        });
        tooltip.innerHTML = content;
        const tw = tooltip.offsetWidth;
        const th = tooltip.offsetHeight;
        const cw = container.clientWidth;
        const ch = container.clientHeight;
        let left;
        if (param.point.x + TOOLTIP_MARGIN + tw > cw) {
          left = param.point.x - TOOLTIP_MARGIN - tw;
        } else {
          left = param.point.x + TOOLTIP_MARGIN;
        }
        if (left < 0) left = 4;
        if (left + tw > cw) left = cw - tw - 4;
        let top = param.point.y - th / 2;
        if (top < 4) top = 4;
        if (top + th > ch - 4) top = ch - th - 4;
        tooltip.style.left = `${left}px`;
        tooltip.style.right = 'auto';
        tooltip.style.top = `${top}px`;
      }
    });

    return () => {
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', resize);
      chart.remove();
      chartRef.current = null;
      seriesMapRef.current = new Map();
      infoListRef.current = [];
      lastValuesRef.current = [];
    };
  }, [updateAxisLabels]);

  // seriesList 变化（增删板块/轮询更新）：移除多余 series、新增缺失 series、刷新数据
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const map = seriesMapRef.current;
    const nameSet = new Set(seriesList.map(s => s.name));
    Array.from(map.entries()).forEach(([name, series]) => {
      if (!nameSet.has(name)) {
        chart.removeSeries(series);
        map.delete(name);
      }
    });
    const infoList = [];
    const lastValues = [];
    seriesList.forEach((s) => {
      let series = map.get(s.name);
      if (!series) {
        series = chart.addLineSeries({
          color: s.color,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          priceFormat: {
            type: 'custom',
            formatter: (value) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`,
          },
        });
        map.set(s.name, series);
      } else {
        series.applyOptions({ color: s.color, lineWidth: hoveredBlock === s.name ? 3 : 2 });
      }
      series.setData(s.points);
      infoList.push({ name: s.name, color: s.color });
      lastValues.push(s.points.length > 0 ? s.points[s.points.length - 1].value : null);
    });
    infoListRef.current = infoList;
    lastValuesRef.current = lastValues;
    // 时间轴随实际数据动态伸缩（与叠加分时观察一致）：折线最右端紧挨右侧 label，不锁全天范围
    chart.timeScale().fitContent();
    chart.timeScale().applyOptions({
      fixLeftEdge: true,
      fixRightEdge: true,
      lockVisibleTimeRangeOnResize: true,
      rightOffset: 0,
    });
    requestAnimationFrame(() => updateAxisLabels());
  }, [seriesList, updateAxisLabels, hoveredBlock]);

  return (
    <div className="block-change-merged-wrapper">
      <div ref={containerRef} className="block-change-merged-chart" />
      <div ref={tooltipRef} className="block-tooltip" />
      <div className="block-right-axis-labels">
        {axisLabels.map(label => (
          <div
            key={label.name}
            className={`block-right-label ${hoveredBlock === label.name ? 'label-highlighted' : ''} ${hoveredBlock && hoveredBlock !== label.name ? 'label-dimmed' : ''}`}
            style={{ top: `${label.y}px`, borderColor: label.color }}
            onMouseEnter={() => { setHoveredBlock(label.name); applyHighlight(label.name); }}
            onMouseLeave={() => { setHoveredBlock(null); applyHighlight(null); }}
          >
            <span className="block-right-label-name" style={{ color: label.color }}>
              {label.name}
            </span>
            <span className={`block-right-label-value ${label.value > 0 ? 'up' : label.value < 0 ? 'down' : 'neutral'}`}>
              {`${label.value > 0 ? '+' : ''}${label.value.toFixed(2)}%`}
            </span>
          </div>
        ))}
      </div>
      <div className="block-change-merged-legend">
        {seriesList.map(s => (
          <div key={s.name} className="block-change-merged-legend-item">
            <span className="legend-dot" style={{ background: s.color }} />
            <span className="legend-name" style={{ color: s.color }}>{s.name}</span>
            <span className={`legend-value ${s.latest >= 0 ? 'up' : 'down'}`}>
              {s.latest === null || s.latest === undefined ? '--' : `${s.latest > 0 ? '+' : ''}${s.latest.toFixed(2)}%`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const MainFundContent = () => {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // 明细数据固定为只看变化，5min 级别可勾选（默认开启）
  const [fiveMinAggEnabled, setFiveMinAggEnabled] = useState(true);
  // 买点诊断抽屉：点击控制栏「买点诊断」按钮手动打开，展示各条件是否符合
  const [buyPointDrawerOpen, setBuyPointDrawerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('block');
  const [availableDates, setAvailableDates] = useState([]);
  const [historyDate, setHistoryDate] = useState(null);
  const [historyData, setHistoryData] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState(null);
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
  const [aiSummaryResult, setAiSummaryResult] = useState(null);
  const [aiSummaryModalOpen, setAiSummaryModalOpen] = useState(false);
  const [aiContextLoading, setAiContextLoading] = useState(false);
  // 板块资金 tab 相关状态
  const [blockTimeSeriesData, setBlockTimeSeriesData] = useState([]);
  const [blockLoading, setBlockLoading] = useState(true);
  const [blockTab, setBlockTab] = useState('line');
  const [selectedBlocks, setSelectedBlocks] = useState(DEFAULT_SELECTED_BLOCKS);
  const [blockRightAxisLabels, setBlockRightAxisLabels] = useState([]);
  // 折线图分区模式：default=当前叠加现状，diff30/diff10=按相比 N 分钟前分区后每板块独立折线图
  const [blockChartMode, setBlockChartMode] = useState('default');
  // 手动刷新拉到的实时板块资金帧：仅叠加到折线图展示，不写入分时数据；轮询拿到更新的帧后自动失效
  const [blockRealtimeFrame, setBlockRealtimeFrame] = useState(null);
  const [blockRealtimeRefreshing, setBlockRealtimeRefreshing] = useState(false);
  // 板块折线图 hover 高亮 + 批量添加面板相关状态
  const [blockHoveredBlock, setBlockHoveredBlock] = useState(null);
  const blockHoveredBlockRef = useRef(null);
  const [showBlockBatchPanel, setShowBlockBatchPanel] = useState(false);
  const [blockPanelSearch, setBlockPanelSearch] = useState('');
  const [selectedNewBlocks, setSelectedNewBlocks] = useState([]);

  // 板块涨幅 Tab 相关状态
  const [blockChangeSeriesData, setBlockChangeSeriesData] = useState([]); // [{time:'HH:mm', blockData:[{blockName, avgChange}]}]
  const [blockChangeLoading, setBlockChangeLoading] = useState(true);
  const [blockChangeSearch, setBlockChangeSearch] = useState('');
  // 窗口涨幅排序：''=不排序 / 'up10'=按 10min 前涨升降序 / 'up30'=按 30min 前涨升降序
  const [blockChangeWindowSort, setBlockChangeWindowSort] = useState('');
  // 板块涨幅子视图：'split'=分拆（每板块独立折线图卡片）/ 'merged'=合并（多板块叠加同一折线图）；仅排序为「默认」时可用
  const [blockChangeViewMode, setBlockChangeViewMode] = useState('split');
  // 合并视图板块列表（存关键词/确切名，渲染前解析为真实板块名）
  const [blockChangeMergedBlocks, setBlockChangeMergedBlocks] = useState(DEFAULT_MERGED_BLOCK_KEYWORDS);
  // 板块涨幅 tab 手动刷新中状态（强制刷新重点板块成分股行情后重算涨幅）
  const [blockChangeRefreshing, setBlockChangeRefreshing] = useState(false);
  // 双击空格刷新的信号量：递增以触发对应 tab 子组件刷新
  const [volumeRefreshSignal, setVolumeRefreshSignal] = useState(0);
  const [strengthRefreshSignal, setStrengthRefreshSignal] = useState(0);

  const chartContainerRef = useRef(null);
  const chartRef = useRef(null);
  const volumeChartContainerRef = useRef(null);
  const volumeChartRef = useRef(null);
  const historyChartContainerRef = useRef(null);
  const historyChartRef = useRef(null);
  const historyVolumeChartContainerRef = useRef(null);
  const historyVolumeChartRef = useRef(null);
  // 板块资金图表相关 refs
  const blockChartContainerRef = useRef(null);
  const blockChartRef = useRef(null);
  const blockTooltipRef = useRef(null);
  const blockSeriesRef = useRef([]);
  const blockInfoListRef = useRef([]);
  const blockLastValuesRef = useRef([]);
  const blockDummySeriesRef = useRef(null);
  const blockTimeRangeRef = useRef(null);

  const fetchData = useCallback(async () => {
    try {
      const response = await axios.get(`/amount_history`);
      const newData = response.data || [];
      setData(newData);
      setError(null);
    } catch (err) {
      console.error('Fetch main fund data failed:', err);
      setError('获取主力资金数据失败，请检查后端服务是否正常运行');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchAvailableDates = useCallback(async () => {
    try {
      const resp = await axios.get(`/fund_snapshot/dates`);
      if (resp.data?.success) {
        const dates = resp.data.data || [];
        setAvailableDates(dates);
        if (dates.length > 0 && !historyDate) {
          setHistoryDate(dates[0]);
        }
      }
    } catch (err) {
      console.error('获取快照日期列表失败:', err);
    }
  }, [historyDate]);

  const fetchHistoryData = useCallback(async (date) => {
    if (!date) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const resp = await axios.get(`/fund_snapshot/data?date=${date}`);
      if (resp.data?.success) {
        setHistoryData(resp.data.data);
      } else {
        setHistoryError(resp.data?.message || '获取历史数据失败');
        setHistoryData(null);
      }
    } catch (err) {
      console.error('获取历史快照数据失败:', err);
      setHistoryError('获取历史数据失败，请检查后端服务');
      setHistoryData(null);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'history') {
      fetchAvailableDates();
    }
  }, [activeTab, fetchAvailableDates]);

  useEffect(() => {
    if (activeTab === 'history' && historyDate) {
      fetchHistoryData(historyDate);
    }
  }, [activeTab, historyDate, fetchHistoryData]);

  // 获取板块资金分时数据
  const fetchBlockTimeData = useCallback(async () => {
    try {
      const resp = await axios.get(`/get_block_money_change_time`);
      const newData = resp.data || [];
      setBlockTimeSeriesData(newData.filter(i => Number(i.time) > 93000));
    } catch (err) {
      console.error('获取板块资金分时数据失败:', err);
    } finally {
      setBlockLoading(false);
    }
  }, []);

  // 获取当日板块 avgChange 分时数据（后端 pollBlockHistory 每分钟快照）
  const fetchBlockChangeTimeData = useCallback(async () => {
    try {
      const resp = await axios.get(`/block_history/today`);
      const payload = resp.data || {};
      setBlockChangeSeriesData(payload.data || []);
    } catch (err) {
      console.error('获取板块涨幅分时数据失败:', err);
    } finally {
      setBlockChangeLoading(false);
    }
  }, []);

  // 板块涨幅分时数据轮询：每 10 秒拉一次（后端每 1min 追加一帧，前端提高频率降低延迟），仅在交易时段内
  useEffect(() => {
    if (activeTab !== 'blockChange') return;
    fetchBlockChangeTimeData();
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
    if (!isAfterMarketClose()) {
      schedulePoll(fetchBlockChangeTimeData, 10000);
    }
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [activeTab, fetchBlockChangeTimeData]);

  // 板块资金分时数据轮询：每 30 秒拉取一次，仅在交易时段内；today tab 也需要叠加板块数据
  useEffect(() => {
    if (activeTab !== 'block' && activeTab !== 'today') return;
    fetchBlockTimeData();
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
    if (!isAfterMarketClose()) {
      schedulePoll(fetchBlockTimeData, 30000);
    }
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [activeTab, fetchBlockTimeData]);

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
      return timer;
    };
    if (!isAfterMarketClose()) {
      schedulePoll(fetchData, 3000);
    }
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [fetchData]);

  // 买点诊断：由后端 WebSocket 集中推送（每 10s 一次），前端不再轮询
  //   命中且进入新的 5 分钟桶时后端下发 open:true（飞书与频控均由后端完成）；
  //   仅当前浏览器 tab 激活（可见）时才自动打开买点诊断抽屉（默认涨跌幅 tab，直接给出该买的个股）
  useEffect(() => {
    const unsubscribe = subscribeBuyPointPush((msg) => {
      if (msg?.open === true && document.visibilityState === 'visible' && !document.hidden) {
        setBuyPointDrawerOpen(true);
      }
    });
    return unsubscribe;
  }, []);

  const renderChartToContainers = useCallback((chartData, mainContainer, volContainer, mainChartRef, volChartRef) => {
    // chart 已存在且容器有效时，只更新 series 数据，避免轮询重建 chart 导致闪烁
    if (mainChartRef.current && mainContainer && mainContainer.querySelector('.tv-lightweight-charts')) {
      const chart = mainChartRef.current;
      const mainSeries = chart._mainSeries;
      const volChart = volChartRef.current;
      const volSeries = volChart ? volChart._volSeries : null;

      const sortedData = chartData && chartData.length > 0
        ? [...chartData].sort((a, b) => {
            const ta = a.rawTime || a.time;
            const tb = b.rawTime || b.time;
            return ta.localeCompare(tb);
          })
        : [];

      const today = dayjs().format('YYYY-MM-DD');

      // 更新主力资金数据
      if (mainSeries) {
        const cData = sortedData.map((item) => {
          const timeStr = item.rawTime || item.time;
          const hh = timeStr.substring(0, 2);
          const mm = timeStr.substring(2, 4);
          const ss = timeStr.substring(4, 6);
          const v = parseMoneyValue(item.mainMoney);
          return { time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(), value: v };
        });
        mainSeries.setData(cData);
      }

      // 更新成交量数据
      if (volSeries) {
        const vData = sortedData.map((item) => {
          const timeStr = item.rawTime || item.time;
          const hh = timeStr.substring(0, 2);
          const mm = timeStr.substring(2, 4);
          const ss = timeStr.substring(4, 6);
          const v = parseMoneyValue(item.amountChangeDiff);
          return { time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(), value: v };
        });
        volSeries.setData(vData);
      }

      // 数据更新后重新 fitContent，确保时间轴始终包含全天范围（dummy series 已覆盖 9:30-15:00）
      fitMainFundChart(chart, mainContainer);
      if (volChart) fitMainFundChart(volChart, volContainer);

      return;
    }

    // 以下为创建新 chart 的逻辑
    try {
      if (mainChartRef.current) {
        mainChartRef.current.remove();
      }
    } catch (e) {
      console.error('remove main chart failed:', e);
    }
    mainChartRef.current = null;
    try {
      if (volChartRef.current) {
        volChartRef.current.remove();
      }
    } catch (e) {
      console.error('remove volume chart failed:', e);
    }
    volChartRef.current = null;

    if (!mainContainer) return;

    // 显式清空容器内残留的 lightweight-charts DOM，避免 createChart 在旧 DOM 旁创建新实例
    if (mainContainer) mainContainer.innerHTML = '';
    if (volContainer) volContainer.innerHTML = '';

    const sortedData = chartData && chartData.length > 0
      ? [...chartData].sort((a, b) => {
          const ta = a.rawTime || a.time;
          const tb = b.rawTime || b.time;
          return ta.localeCompare(tb);
        })
      : [];

    const today = dayjs().format('YYYY-MM-DD');
    
    const chart = createChart(mainContainer, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#6b7890',
        fontSize: 11,
      },
      width: mainContainer.clientWidth,
      height: mainContainer.clientHeight,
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
    mainChartRef.current = chart;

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
      lineColor: '#7c3aed',
      topColor: 'rgba(124, 58, 237, 0.35)',
      bottomColor: 'rgba(124, 58, 237, 0.02)',
      lineWidth: 2.5,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });

    const cData = sortedData.map((item) => {
      const timeStr = item.rawTime || item.time;
      const hh = timeStr.substring(0, 2);
      const mm = timeStr.substring(2, 4);
      const ss = timeStr.substring(4, 6);
      const v = parseMoneyValue(item.mainMoney);
      return { time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(), value: v };
    });
    series.setData(cData);
    series.createPriceLine({ price: -100, color: 'red', lineStyle: LineStyle.Dashed });
    chart._mainSeries = series;

    // 仅在容器已有真实尺寸时适配；否则交给 ResizeObserver 在 Tab 可见后处理
    fitMainFundChart(chart, mainContainer);

    if (volContainer) {
      const volumeChart = createChart(volContainer, {
        layout: {
          background: { type: ColorType.Solid, color: 'transparent' },
          textColor: '#6b7890',
          fontSize: 11,
        },
        width: volContainer.clientWidth,
        height: volContainer.clientHeight,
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
      volChartRef.current = volumeChart;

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
        lineColor: '#1890ff',
        topColor: 'rgba(24, 144, 255, 0.35)',
        bottomColor: 'rgba(24, 144, 255, 0.02)',
        lineWidth: 2.5,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      });

      const vData = sortedData.map((item) => {
        const timeStr = item.rawTime || item.time;
        const hh = timeStr.substring(0, 2);
        const mm = timeStr.substring(2, 4);
        const ss = timeStr.substring(4, 6);
        const v = parseMoneyValue(item.amountChangeDiff);
        return { time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(), value: v };
      });
      volumeSeries.setData(vData);
      volumeChart._volSeries = volumeSeries;

      fitMainFundChart(volumeChart, volContainer);
    }
  }, []);

  const todayChartData = useMemo(() => {
    if (!data || data.length === 0) return [];
    return aggregateToInterval(data, 5);
  }, [data]);

  // 表格数据：勾选 5min 级别时按 5 分钟桶聚合，否则展示 1min 原始数据
  const todayTableData = useMemo(() => {
    if (!data || data.length === 0) return [];
    if (fiveMinAggEnabled) return aggregateToInterval(data, 5);
    return (data || []).map(item => {
      const timeStr = Array.isArray(item) ? item[0] : (item.rawTime || item.time);
      const val = Array.isArray(item) ? item[1] : item;
      return {
        time: timeStr,
        displayTime: formatDisplayTime(timeStr),
        mainMoney: parseMoneyValue(val?.mainMoney),
        amountChangeDiff: parseMoneyValue(val?.amountChangeDiff),
        rawTime: timeStr,
      };
    });
  }, [data, fiveMinAggEnabled]);

  const historyChartData = useMemo(() => {
    if (!historyData) return [];
    return normalizeHistoryData(historyData.fund5min, historyData.amount10min);
  }, [historyData]);

  // 用 ref 持有最新数据，chart 创建 effect 仅依赖 activeTab，避免轮询数据变化反复触发创建
  const todayChartDataRef = useRef(todayChartData);
  todayChartDataRef.current = todayChartData;

  // chart 创建/重建：仅依赖 activeTab，不依赖轮询数据
  // 同步创建，不放进 requestAnimationFrame：窗口被遮挡/最小化时 rAF 会被挂起，回调不执行导致折线图空白
  useEffect(() => {
    if (activeTab !== 'today') return;
    if (!chartContainerRef.current) return;
    try {
      renderChartToContainers(
        todayChartDataRef.current,
        chartContainerRef.current,
        volumeChartContainerRef.current,
        chartRef,
        volumeChartRef
      );
    } catch (e) {
      console.error('[MainFund] chart creation error:', e);
    }
  }, [activeTab, renderChartToContainers]);

  // 数据更新（轮询）：chart 已存在时只更新 series 数据，不会取消上面的创建 rAF
  useEffect(() => {
    if (activeTab !== 'today') return;
    if (!chartRef.current || !chartContainerRef.current) return;
    renderChartToContainers(
      todayChartData,
      chartContainerRef.current,
      volumeChartContainerRef.current,
      chartRef,
      volumeChartRef
    );
  }, [todayChartData, activeTab, renderChartToContainers]);

  useEffect(() => {
    if (activeTab !== 'history') return;
    if (!historyChartContainerRef.current) return;
    // 同步创建（同上，rAF 在被遮挡窗口中会挂起）
    renderChartToContainers(historyChartData, historyChartContainerRef.current, historyVolumeChartContainerRef.current, historyChartRef, historyVolumeChartRef);
  }, [historyChartData, activeTab, renderChartToContainers]);

  // 从最新一帧数据提取全部板块列表
  const allBlocks = useMemo(() => {
    if (!blockTimeSeriesData.length) return [];
    const latestFrame = blockTimeSeriesData[blockTimeSeriesData.length - 1];
    return (latestFrame.data || []).map(item => item.block);
  }, [blockTimeSeriesData]);

  // 板块折线图 tag 展示信息：板块名 + 颜色 + 最新一帧资金净流入(亿)
  const blockTagInfoList = useMemo(() => {
    if (!blockTimeSeriesData.length) return selectedBlocks.map((name, idx) => ({ name, color: BLOCK_LINE_COLORS[idx % BLOCK_LINE_COLORS.length], money: 0 }));
    const latestFrame = blockTimeSeriesData[blockTimeSeriesData.length - 1];
    return selectedBlocks.map((blockName, idx) => {
      const color = BLOCK_LINE_COLORS[idx % BLOCK_LINE_COLORS.length];
      const blockItem = latestFrame.data?.find(item => item.block === blockName);
      const money = blockItem ? blockItem.money / 100000000 : 0;
      return { name: blockName, color, money };
    });
  }, [blockTimeSeriesData, selectedBlocks]);

  // allBlocks 变化时同步 selectedBlocks
  useEffect(() => {
    if (!allBlocks.length) return;
    setSelectedBlocks(prev => {
      const validPrev = prev.filter(block => allBlocks.includes(block));
      if (validPrev.length > 0) return validPrev;
      const preferred = DEFAULT_SELECTED_BLOCKS.filter(block => allBlocks.includes(block));
      return preferred.length > 0 ? preferred : allBlocks.slice(0, Math.min(BLOCK_LINE_COLORS.length, allBlocks.length));
    });
  }, [allBlocks]);

  // 热力图数据：取最新一帧并按选中板块过滤，与折线图共用同一份选中状态
  const blockHeatmapItems = useMemo(() => {
    if (!blockTimeSeriesData.length) return [];
    const latestFrame = blockTimeSeriesData[blockTimeSeriesData.length - 1];
    const filtered = (latestFrame.data || []).filter(item => selectedBlocks.includes(item.block));
    return buildHeatmapItems(filtered, 'money');
  }, [blockTimeSeriesData, selectedBlocks]);

  // 手动刷新板块资金：拉取最新实时快照（/get_block_money_change，服务端 10s 轮询的那份数据），
  // 仅叠加到折线图上展示，不写入分时数据；后面每次轮询拿到最新的 n 分钟间隔帧后自动被覆盖
  const handleBlockRealtimeRefresh = useCallback(async () => {
    if (blockRealtimeRefreshing) return;
    setBlockRealtimeRefreshing(true);
    try {
      const resp = await axios.get(`/get_block_money_change`);
      const list = resp.data || [];
      if (list.length) {
        let time = dayjs().format('HHmmss');
        // 非交易时段的时间夹到最近的交易时间点，避免折线图时间轴越界
        if (time > '113000' && time < '130000') time = '113000';
        else if (time > '150000') time = '150000';
        else if (time < '093000') time = '093000';
        setBlockRealtimeFrame({ time, data: list });
      }
    } catch (err) {
      console.error('手动刷新板块资金失败:', err);
      toast.error('手动刷新板块资金失败');
    } finally {
      setBlockRealtimeRefreshing(false);
    }
  }, [blockRealtimeRefreshing]);

  // 板块涨幅 tab 手动刷新：与盯盘页板块涨幅前十的刷新按钮一致，
  // 先让后端强制请求所有重点板块成分股的最新行情（非缓存），再重新拉取涨幅分时数据
  const handleBlockChangeRefresh = useCallback(async () => {
    if (blockChangeRefreshing) return;
    setBlockChangeRefreshing(true);
    try {
      await axios.post(`/api/block/refresh`);
      await fetchBlockChangeTimeData();
      toast.success('板块涨幅已强制刷新');
    } catch (err) {
      console.error('刷新板块涨幅失败:', err);
      toast.error('板块涨幅刷新失败，请稍后重试');
    } finally {
      setBlockChangeRefreshing(false);
    }
  }, [blockChangeRefreshing, fetchBlockChangeTimeData]);

  // 连续两次 ↓ 刷新当前 tab 的数据：板块资金/板块涨幅走各自的手动刷新，
  // 板块成交量/板块强度通过递增 signal 触发子组件内部刷新；历史数据无刷新
  const handleTabDoubleDownRefresh = useCallback(() => {
    switch (activeTab) {
      case 'block':
        handleBlockRealtimeRefresh();
        break;
      case 'blockChange':
        handleBlockChangeRefresh();
        break;
      case 'blockVolume':
        setVolumeRefreshSignal((v) => v + 1);
        break;
      case 'blockStrength':
        setStrengthRefreshSignal((v) => v + 1);
        break;
      default:
        break;
    }
  }, [activeTab, handleBlockRealtimeRefresh, handleBlockChangeRefresh]);

  // 快捷键：←/→ 横向切换 tab；连续两次↓（500ms 内）刷新当前 tab 数据。
  // 输入框/文本域聚焦时不响应，避免打字与搜索时误触
  const lastDownPressTimeRef = useRef(0);
  useEffect(() => {
    const handleKeyDown = (e) => {
      const target = e.target;
      const tag = (target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const keys = ['block', 'blockChange', 'blockVolume', 'today', 'blockStrength', 'history'];
        const idx = keys.indexOf(activeTab);
        if (idx === -1) return;
        const nextIdx = e.key === 'ArrowRight' ? Math.min(idx + 1, keys.length - 1) : Math.max(idx - 1, 0);
        if (nextIdx !== idx) {
          setActiveTab(keys[nextIdx]);
        }
        return;
      }

      // 连续两次下箭头触发刷新（忽略按住不放的 repeat 事件）
      if (e.key === 'ArrowDown' && !e.repeat) {
        e.preventDefault();
        const now = Date.now();
        if (now - lastDownPressTimeRef.current <= 500) {
          lastDownPressTimeRef.current = 0;
          handleTabDoubleDownRefresh();
        } else {
          lastDownPressTimeRef.current = now;
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, handleTabDoubleDownRefresh]);

  // 折线图数据帧：11:30 前按原有序列展示，11:30 后（午后）按 5min 维度聚合
  const blockChartFrames = useMemo(() => {
    if (!blockTimeSeriesData.length) return [];
    const morning = [];
    const afternoon = [];
    blockTimeSeriesData.forEach(frame => {
      if (frame.time < '113000') {
        morning.push(frame);
      } else {
        afternoon.push(frame);
      }
    });

    // 午后按 5min 桶聚合，取每桶最新一帧的数据
    const slots = [];
    for (let t = 13 * 60; t <= 15 * 60; t += 5) slots.push(t);
    const buckets = {};
    afternoon.forEach(frame => {
      const hh = parseInt(frame.time.substring(0, 2));
      const mm = parseInt(frame.time.substring(2, 4));
      const totalMin = hh * 60 + mm;
      let bucket = null;
      for (const slot of slots) {
        if (totalMin <= slot + 2) { bucket = slot; break; }
      }
      if (bucket === null && totalMin > slots[slots.length - 1]) bucket = slots[slots.length - 1];
      if (bucket !== null) {
        const h = Math.floor(bucket / 60), m = bucket % 60;
        buckets[bucket] = {
          time: `${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}00`,
          data: frame.data,
        };
      }
    });
    const aggregatedAfternoon = slots
      .filter(slot => buckets[slot])
      .map(slot => buckets[slot]);

    const frames = [...morning, ...aggregatedAfternoon];

    // 叠加手动刷新的实时帧：仅当其时间比最新分时帧新时展示，轮询数据追上后自动失效（被覆盖）
    const lastFrameTime = frames.length ? frames[frames.length - 1].time : '';
    if (blockRealtimeFrame && blockRealtimeFrame.time > lastFrameTime) {
      frames.push({ time: blockRealtimeFrame.time, data: blockRealtimeFrame.data });
    }
    return frames;
  }, [blockTimeSeriesData, blockRealtimeFrame]);

  // 分区模式数据：展示全部板块，每个板块的资金序列 + 最新值与 N 分钟前的差值，按变化方向分组
  const blockPartitionData = useMemo(() => {
    if (blockChartMode === 'default' || !blockChartFrames.length || !allBlocks.length) {
      return { up: [], down: [], windowLabel: '' };
    }
    const windowMinutes = blockChartMode === 'diff30' ? 30 : 10;
    const windowLabel = `${windowMinutes}分钟前`;
    const today = dayjs().format('YYYY-MM-DD');

    const items = allBlocks.map((blockName, idx) => {
      const color = getPartitionBlockColor(idx);
      const rawPoints = [];
      blockChartFrames.forEach(frame => {
        const blockItem = frame.data?.find(item => item.block === blockName);
        if (!blockItem) return;
        const hh = frame.time.substring(0, 2);
        const mm = frame.time.substring(2, 4);
        const ss = frame.time.substring(4, 6);
        rawPoints.push({
          tradingMinute: toTradingMinute(frame.time),
          time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(),
          value: blockItem.money / 100000000,
        });
      });
      if (!rawPoints.length) return null;
      rawPoints.sort((a, b) => a.time - b.time);
      const points = [];
      rawPoints.forEach(point => {
        if (points.length && points[points.length - 1].time === point.time) {
          points[points.length - 1] = point;
        } else {
          points.push(point);
        }
      });

      const latestPoint = points[points.length - 1];
      const targetMinute = latestPoint.tradingMinute - windowMinutes;
      let basePoint = null;
      for (const point of points) {
        if (point.tradingMinute <= targetMinute) basePoint = point;
        else break;
      }

      return {
        name: blockName,
        color,
        points: points.map(point => ({ time: point.time, value: point.value })),
        latest: latestPoint.value,
        delta: basePoint ? latestPoint.value - basePoint.value : null,
      };
    }).filter(Boolean);

    return {
      windowLabel,
      items,
      up: items
        .filter(item => item.delta === null || item.delta >= 0)
        .sort((a, b) => (b.delta || 0) - (a.delta || 0)),
      down: items
        .filter(item => item.delta !== null && item.delta < 0)
        .sort((a, b) => a.delta - b.delta),
    };
  }, [blockChartMode, blockChartFrames, allBlocks]);

  // 板块资金排名：跟随分区模式展示
  // default=按板块资金当前净流入总量排名；diff30/diff10=按相比 N 分钟前的变化量排名
  const blockFundRanking = useMemo(() => {
    if (blockChartMode === 'default') {
      if (!blockChartFrames.length) return { items: [], metricLabel: '当前净流入' };
      const latestFrame = blockChartFrames[blockChartFrames.length - 1];
      const items = (latestFrame.data || [])
        .map(item => {
          const idx = allBlocks.indexOf(item.block);
          return {
            name: item.block,
            color: getPartitionBlockColor(idx >= 0 ? idx : 0),
            value: item.money / 100000000,
          };
        })
        .filter(item => item.name);
      return { items, metricLabel: '当前净流入' };
    }
    const items = (blockPartitionData.items || []).map(item => ({
      name: item.name,
      color: item.color,
      value: item.delta === null ? item.latest : item.delta,
    }));
    return { items, metricLabel: `相比${blockPartitionData.windowLabel}变化` };
  }, [blockChartMode, blockChartFrames, blockPartitionData, allBlocks]);

  // ========= 板块涨幅 Tab 派生数据 =========
  // 所有出现过的板块（取最新一帧 + 历史所有帧的并集，避免某个板块全天没在最新一帧出现时丢失）
  const blockChangeAllBlocks = useMemo(() => {
    const set = new Set();
    (blockChangeSeriesData || []).forEach(frame => {
      (frame.blockData || []).forEach(item => {
        if (item && item.blockName) set.add(item.blockName);
      });
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [blockChangeSeriesData]);

  // 搜索命中板块：支持逗号/空格/换行分隔多词；没搜索词时默认展示全部板块
  const blockChangeMatchedBlocks = useMemo(() => {
    const raw = (blockChangeSearch || '').trim();
    if (!raw) return blockChangeAllBlocks;
    const keywords = raw
      .split(/[\s,，、\n]+/)
      .map(k => k.trim().toLowerCase())
      .filter(Boolean);
    if (!keywords.length) return blockChangeAllBlocks;
    return blockChangeAllBlocks.filter(name => keywords.some(kw => name.toLowerCase().includes(kw)));
  }, [blockChangeSearch, blockChangeAllBlocks]);

  // HH:mm → 连续交易分钟（跨午休跳过），用于回溯 N 分钟前的帧
  const toTradingMinuteFromHHmm = useCallback((hhmm) => {
    if (!hhmm || typeof hhmm !== 'string') return null;
    const [hStr, mStr] = hhmm.split(':');
    if (!hStr || !mStr) return null;
    const h = Number(hStr), m = Number(mStr);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    // 复用 toTradingMinute 的口径：HHmmss → totalMin 再跨午休
    const totalMin = h * 60 + m;
    if (totalMin <= 11 * 60 + 30) return totalMin - (9 * 60 + 30);
    return 120 + (totalMin - 13 * 60);
  }, []);

  // 断网 / 行情接口拉取失败时，后端 pollBlockHistory 会把整帧 avgChange 记成 0
  // （所有板块在同一时刻一起归零），在折线图上就是所有折线同时扎到 0% 再弹回的突刺。
  // 这里先按时间维度识别这类「大面积归零」的脏帧，各板块构建折线点时整帧跳过。
  // 判定：该帧有效板块数 >= 3 且 0 值占比 >= 50%（正常帧的 0 值占比只有个位数）。
  const blockChangeBrokenTimes = useMemo(() => {
    const broken = new Set();
    (blockChangeSeriesData || []).forEach((frame) => {
      if (!frame || !frame.time || !Array.isArray(frame.blockData)) return;
      const values = frame.blockData
        .map(item => Number(item && item.avgChange))
        .filter(v => Number.isFinite(v));
      if (values.length < 3) return;
      const zeroCount = values.filter(v => v === 0).length;
      if (zeroCount / values.length >= 0.5) broken.add(frame.time);
    });
    return broken;
  }, [blockChangeSeriesData]);

  // 为单个板块构建清洗后的 1min 折线点（排序去重 + 0 值平滑 + 孤立突刺平滑），分拆/合并两种视图共用
  const buildBlockChangePoints = useCallback((blockName) => {
    if (!blockChangeSeriesData.length) return [];
    const today = dayjs().format('YYYY-MM-DD');
    const rawPoints = [];
    blockChangeSeriesData.forEach(frame => {
      // 整帧断网脏数据：对所有板块都不画
      if (blockChangeBrokenTimes.has(frame.time)) return;
      const blockItem = (frame.blockData || []).find(b => b.blockName === blockName);
      if (!blockItem) return;
      const [hh, mm] = String(frame.time).split(':').map(Number);
      if (Number.isNaN(hh) || Number.isNaN(mm)) return;
      const tMin = toTradingMinuteFromHHmm(frame.time);
      if (tMin === null) return;
      const value = Number(blockItem.avgChange);
      // 该帧里这个板块自身没拿到数据（NaN）时同样跳过，不落在图上
      if (!Number.isFinite(value)) return;
      rawPoints.push({
        tradingMinute: tMin,
        time: dayjs(`${today} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`).unix(),
        value,
        label: frame.time,
      });
    });
    if (!rawPoints.length) return [];
    rawPoints.sort((a, b) => a.tradingMinute - b.tradingMinute);
    // 去重相邻 tradingMinute
    const dedup = [];
    for (const p of rawPoints) {
      if (dedup.length && dedup[dedup.length - 1].tradingMinute === p.tradingMinute) dedup[dedup.length - 1] = p;
      else dedup.push(p);
    }

    // === 0 值平滑（断网 / 个别板块行情缺失造成的脏点） ===
    // 板块涨幅极少精确等于 0.00%，所以严格等于 0 的点基本是脏数据，统一做平滑而不是画出来：
    //   ① 前后都有正常点：用前后两个时间点涨幅的平均值替换
    //   ② 0 值就是最新那一帧（没有后一个点）：直接沿用上一个时间点的涨幅
    //   ③ 0 值出现在最前面（没有前一个点）：对称地沿用后一个时间点的涨幅
    // 连续多帧为 0 时视为同一段，整段用同一个填充值，避免逐点取均值反而凹出一个坑。
    const smoothed = dedup.map(p => ({ ...p }));
    for (let i = 0; i < smoothed.length; i++) {
      if (smoothed[i].value !== 0) continue;
      let end = i;
      while (end + 1 < smoothed.length && smoothed[end + 1].value === 0) end++;
      const prev = smoothed[i - 1];
      const next = smoothed[end + 1];
      let fill = 0;
      if (prev && next) fill = (prev.value + next.value) / 2;
      else if (prev) fill = prev.value;
      else if (next) fill = next.value;
      fill = Number(fill.toFixed(2));
      for (let k = i; k <= end; k++) smoothed[k] = { ...smoothed[k], value: fill };
      i = end;
    }

    // === 孤立突刺平滑（数据清洗兜底） ===
    // 后端理论上不会再往分时帧写 0 了，但历史数据里已存在的 v 形突刺需要前端拍平。
    // 只处理"单个点明显异常、前后邻居都正常"的场景：
    //   ① 有前后邻居（length >= 3）
    //   ② 同时满足相对差 + 绝对差双重门限（避免正常连续波动被误杀）
    //   ③ 用前后邻居的**中位数**替换（中位数比均值抗脏点）
    // 门限经验值：相对差 150% + 绝对差 2%，适合 avgChange 这种通常在 -5~+8 范围的指标
    const cleaned = [...smoothed];
    const REL_THRESHOLD = 1.5;
    const ABS_THRESHOLD = 2.0;
    for (let i = 1; i < cleaned.length - 1; i++) {
      const prev = cleaned[i - 1].value;
      const cur = cleaned[i].value;
      const next = cleaned[i + 1].value;
      const diffPrev = Math.abs(cur - prev);
      const diffNext = Math.abs(cur - next);
      const relPrev = diffPrev / Math.max(Math.abs(prev), 0.01);
      const relNext = diffNext / Math.max(Math.abs(next), 0.01);
      const isSpike =
        diffPrev > ABS_THRESHOLD && diffNext > ABS_THRESHOLD &&
        relPrev > REL_THRESHOLD && relNext > REL_THRESHOLD;
      if (isSpike) {
        const median = [prev, next].sort((a, b) => a - b)[1];
        cleaned[i] = { ...cleaned[i], value: median };
      }
    }
    return cleaned;
  }, [blockChangeSeriesData, blockChangeBrokenTimes, toTradingMinuteFromHHmm]);

  // 板块涨幅 Tab：为每个命中板块构建 1min 折线点 + 计算 latest 与 N 分钟前的涨升差值
  const blockChangePartitionData = useMemo(() => {
    if (!blockChangeMatchedBlocks.length) return [];
    return blockChangeMatchedBlocks.map((blockName) => {
      const cleaned = buildBlockChangePoints(blockName);
      if (!cleaned.length) {
        return { name: blockName, points: [], latest: null, delta10: null, delta30: null };
      }

      // 回溯函数：在 tradingMinute 维度上向前找 targetMinute 最近的那帧
      const findBaseByMinute = (offset) => {
        const latestTradingMinute = cleaned[cleaned.length - 1].tradingMinute;
        const targetMinute = latestTradingMinute - offset;
        let base = null;
        for (const p of cleaned) {
          if (p.tradingMinute <= targetMinute) base = p;
          else break;
        }
        return base;
      };

      const latestPoint = cleaned[cleaned.length - 1];
      const base10 = findBaseByMinute(10);
      const base30 = findBaseByMinute(30);

      const pointsForChart = cleaned.map(p => ({ time: p.time, value: p.value }));

      return {
        name: blockName,
        points: pointsForChart,
        latest: latestPoint.value,
        delta10: base10 ? latestPoint.value - base10.value : null,
        delta30: base30 ? latestPoint.value - base30.value : null,
      };
    });
  }, [blockChangeMatchedBlocks, buildBlockChangePoints]);

  // 合并视图：把板块关键词解析为真实板块名（精确匹配优先，否则按去空格小写包含匹配），并按名称去重
  const blockChangeMergedResolved = useMemo(() => {
    const resolveName = (keyword) => {
      if (blockChangeAllBlocks.includes(keyword)) return keyword;
      const kw = keyword.replace(/\s+/g, '').toLowerCase();
      return blockChangeAllBlocks.find(b => b.replace(/\s+/g, '').toLowerCase().includes(kw)) || null;
    };
    const seen = new Set();
    const result = [];
    blockChangeMergedBlocks.forEach((keyword) => {
      const name = resolveName(keyword);
      if (name && !seen.has(name)) {
        seen.add(name);
        result.push({ keyword, name });
      }
    });
    return result;
  }, [blockChangeMergedBlocks, blockChangeAllBlocks]);

  // 合并视图折线数据：仅在「分拆/合并 = 合并」且排序为「默认」时计算
  const blockChangeMergedSeries = useMemo(() => {
    if (blockChangeViewMode !== 'merged' || blockChangeWindowSort) return [];
    return blockChangeMergedResolved.map((item, idx) => {
      const cleaned = buildBlockChangePoints(item.name);
      return {
        name: item.name,
        keyword: item.keyword,
        color: BLOCK_LINE_COLORS[idx % BLOCK_LINE_COLORS.length],
        points: cleaned.map(p => ({ time: p.time, value: p.value })),
        latest: cleaned.length ? cleaned[cleaned.length - 1].value : null,
      };
    });
  }, [blockChangeViewMode, blockChangeWindowSort, blockChangeMergedResolved, buildBlockChangePoints]);

  // 合并视图：移除某个板块（按解析映射反查其对应的板块关键词，精确删除）
  const handleRemoveMergedBlock = useCallback((resolvedName) => {
    const keywordsFor = blockChangeMergedResolved
      .filter(r => r.name === resolvedName)
      .map(r => r.keyword);
    setBlockChangeMergedBlocks(prev => prev.filter(keyword => !keywordsFor.includes(keyword)));
  }, [blockChangeMergedResolved]);

  // 排序切到 10min/30min 时强制回到分拆视图（合并视图仅默认排序下可用）
  useEffect(() => {
    if (blockChangeWindowSort !== '') {
      setBlockChangeViewMode('split');
    }
  }, [blockChangeWindowSort]);

  // 最终渲染清单：名字命中 → 可选排序（全部展示，不截断）→ 重新分配颜色
  const blockChangeRenderedData = useMemo(() => {
    let list = blockChangePartitionData;
    if (!blockChangeWindowSort) {
      // 默认排序：按最新 avgChange 从高到低（涨幅最高的排前，跌幅最深的排后）
      list = [...list].sort((a, b) => {
        const aV = a.latest === null || a.latest === undefined ? -Infinity : a.latest;
        const bV = b.latest === null || b.latest === undefined ? -Infinity : b.latest;
        return bV - aV;
      });
    } else {
      const sortKey = blockChangeWindowSort === 'up30' ? 'delta30' : 'delta10';
      // 有对比数据的排在前，按 delta 降序；没有对比数据的按名字兜底
      const withDelta = list.filter(item => item[sortKey] !== null);
      const withoutDelta = list.filter(item => item[sortKey] === null);
      withDelta.sort((a, b) => (b[sortKey] || 0) - (a[sortKey] || 0));
      withoutDelta.sort((a, b) => a.name.localeCompare(b.name));
      list = [...withDelta, ...withoutDelta];
    }
    return list.map((item, idx) => ({
      ...item,
      color: BLOCK_LINE_COLORS[idx % BLOCK_LINE_COLORS.length],
    }));
  }, [blockChangePartitionData, blockChangeWindowSort]);


  const formatBlockMoney = (money) => {
    const yi = money / 100000000;
    const sign = money > 0 ? '+' : '';
    return `${sign}${yi.toFixed(1)}亿`;
  };

  const formatBlockLegendYi = (money) => {
    const yi = money / 100000000;
    if (Math.abs(yi) >= 10) return yi.toFixed(0);
    return yi.toFixed(1);
  };

  const handleBlockCircleClick = (url) => {
    if (url) window.open(url, '_blank');
  };

  // 移除某个已选板块
  const handleRemoveBlock = (blockName) => {
    setSelectedBlocks(prev => prev.filter(b => b !== blockName));
  };

  // 确认批量添加板块：不设数量上限，颜色循环使用
  const handleConfirmBlockBatchAdd = () => {
    const toAdd = allBlocks.filter(b => selectedNewBlocks.includes(b) && !selectedBlocks.includes(b));
    if (toAdd.length > 0) setSelectedBlocks(prev => [...prev, ...toAdd]);
    setSelectedNewBlocks([]);
    setShowBlockBatchPanel(false);
  };

  // 批量添加面板按搜索词过滤后的板块列表
  const filteredPanelBlocks = blockPanelSearch
    ? allBlocks.filter(b => b.toLowerCase().includes(blockPanelSearch.toLowerCase()))
    : allBlocks;

  // 计算板块折线图右侧轴标签位置
  const updateBlockRightAxisLabels = useCallback(() => {
    if (!blockChartRef.current || !blockChartContainerRef.current) return;
    const containerHeight = blockChartContainerRef.current.clientHeight;
    const infoList = blockInfoListRef.current;
    const lastValues = blockLastValuesRef.current;

    const labels = [];
    blockSeriesRef.current.forEach((series, idx) => {
      const info = infoList[idx];
      const lastValue = lastValues[idx];
      if (!info || lastValue == null) return;
      const y = series.priceToCoordinate(lastValue);
      if (y == null) return;
      labels.push({
        key: info.name,
        name: info.name,
        color: info.color,
        value: lastValue,
        valueStr: `${lastValue > 0 ? '+' : ''}${lastValue.toFixed(2)}亿`,
        valueClass: lastValue > 0 ? 'up' : lastValue < 0 ? 'down' : 'neutral',
        y,
      });
    });

    labels.sort((a, b) => a.y - b.y);
    const minGap = 18;
    for (let i = 1; i < labels.length; i++) {
      if (labels[i].y - labels[i - 1].y < minGap) {
        labels[i].y = labels[i - 1].y + minGap;
      }
    }
    labels.forEach(label => {
      label.y = Math.max(10, Math.min(containerHeight - 10, label.y));
    });
    setBlockRightAxisLabels(labels);
  }, []);

  // 长按右侧 label 时高亮对应板块折线（加粗实线），其他板块折线虚化（与叠加分时观察交互一致）
  const applyBlockHoverHighlight = useCallback((blockName) => {
    blockSeriesRef.current.forEach((series, idx) => {
      const info = blockInfoListRef.current[idx];
      if (!info) return;
      if (blockName && info.name === blockName) {
        series.applyOptions({ visible: true, color: info.color, lineWidth: 3, lineStyle: LineStyle.Solid });
      } else if (blockName) {
        series.applyOptions({ visible: true, color: hexToRgba(info.color, 0.12), lineWidth: 1, lineStyle: LineStyle.Solid });
      } else {
        series.applyOptions({ visible: true, color: info.color, lineWidth: 2, lineStyle: LineStyle.Solid });
      }
    });
    // dummy series 在独立不可见价格刻度上，保持可见以维持全天时间轴范围
    // 等待坐标轴自动调整后重新计算右侧标签位置
    requestAnimationFrame(() => updateBlockRightAxisLabels());
  }, [updateBlockRightAxisLabels]);

  // 长按右侧 label：按住 200ms 后高亮对应板块折线，其他板块虚化；松开后恢复（与叠加分时观察的按住 label 交互一致）
  const handleBlockLabelMouseDown = (e, blockName) => {
    if (e.button !== 0) return;
    e.preventDefault(); // 防止按住拖动时选中文字
    let fired = false;
    const timer = window.setTimeout(() => {
      fired = true;
      blockHoveredBlockRef.current = blockName;
      setBlockHoveredBlock(blockName);
      applyBlockHoverHighlight(blockName);
    }, 200);
    const release = () => {
      window.removeEventListener('mouseup', release);
      window.removeEventListener('blur', release);
      if (timer) window.clearTimeout(timer);
      if (!fired) return;
      blockHoveredBlockRef.current = null;
      setBlockHoveredBlock(null);
      applyBlockHoverHighlight(null);
    };
    window.addEventListener('mouseup', release);
    window.addEventListener('blur', release);
  };

  // 渲染板块资金叠加折线图
  const renderBlockOverlayChart = useCallback(() => {
    if (!blockChartContainerRef.current) return;
    if (blockChartRef.current) {
      blockChartRef.current.remove();
      blockChartRef.current = null;
    }
    blockSeriesRef.current = [];
    setBlockRightAxisLabels([]);

    const container = blockChartContainerRef.current;
    const today = dayjs().format('YYYY-MM-DD');

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#6b7890',
        fontSize: 11,
      },
      width: container.clientWidth,
      height: container.clientHeight,
      grid: {
        vertLines: { color: 'rgba(18, 33, 58, 0.05)' },
        horzLines: { color: 'rgba(18, 33, 58, 0.05)' },
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: 'rgba(18, 33, 58, 0.08)',
        tickMarkFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      localization: {
        timeFormatter: (time) => dayjs.unix(time).format('HH:mm'),
      },
      rightPriceScale: {
        borderColor: 'rgba(18, 33, 58, 0.08)',
        autoScale: true,
        minimumWidth: 130,
        scaleMargins: { top: 0.1, bottom: 0.1 },
      },
      handleScroll: false,
      handleScale: false,
      crosshair: {
        mode: 1,
        vertLine: { width: 1, color: '#94a3b8', style: LineStyle.Dotted, labelBackgroundColor: '#1e293b' },
        horzLine: { width: 1, color: '#94a3b8', style: LineStyle.Dotted, labelBackgroundColor: '#1e293b' },
      },
    });
    blockChartRef.current = chart;

    // 添加隐藏的辅助系列锁定 09:30-15:00 全天时间轴范围
    // 放到独立不可见价格刻度上，不参与右侧 Y 轴自适应缩放（避免 0 值压缩范围）
    const dummySeries = chart.addLineSeries({
      color: 'transparent',
      priceScaleId: 'dummy',
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    chart.priceScale('dummy').applyOptions({ visible: false });
    const allTimePoints = [];
    let curr = dayjs(`${today} 09:30`);
    const amEnd = dayjs(`${today} 11:30`);
    while (curr.isBefore(amEnd) || curr.isSame(amEnd)) {
      allTimePoints.push(curr.unix());
      curr = curr.add(1, 'minute');
    }
    curr = dayjs(`${today} 13:00`);
    const pmEnd = dayjs(`${today} 15:00`);
    while (curr.isBefore(pmEnd) || curr.isSame(pmEnd)) {
      allTimePoints.push(curr.unix());
      curr = curr.add(1, 'minute');
    }
    dummySeries.setData(allTimePoints.map(t => ({ time: t, value: 0 })));
    blockDummySeriesRef.current = dummySeries;

    // 为每个选中板块添加折线
    const infoList = [];
    const lastValues = [];
    selectedBlocks.forEach((blockName, idx) => {
      const color = BLOCK_LINE_COLORS[idx % BLOCK_LINE_COLORS.length];
      const lineData = [];
      blockChartFrames.forEach(frame => {
        const blockItem = frame.data?.find(item => item.block === blockName);
        if (blockItem) {
          const hh = frame.time.substring(0, 2);
          const mm = frame.time.substring(2, 4);
          const ss = frame.time.substring(4, 6);
          const yi = blockItem.money / 100000000;
          lineData.push({ time: dayjs(`${today} ${hh}:${mm}:${ss}`).unix(), value: yi });
        }
      });
      if (lineData.length === 0) return;
      lineData.sort((a, b) => a.time - b.time);
      // 去重相邻重复时间戳
      const deduplicated = [];
      for (let i = 0; i < lineData.length; i++) {
        if (i === 0 || lineData[i].time !== lineData[i - 1].time) {
          deduplicated.push(lineData[i]);
        } else {
          deduplicated[deduplicated.length - 1] = lineData[i];
        }
      }
      const series = chart.addLineSeries({
        color,
        lineWidth: 2,
        priceFormat: {
          type: 'custom',
          formatter: (value) => `${value > 0 ? '+' : ''}${value.toFixed(2)}亿`,
        },
        lastValueVisible: false,
      });
      series.setData(deduplicated);
      blockSeriesRef.current.push(series);
      infoList.push({ name: blockName, color });
      lastValues.push(deduplicated.length > 0 ? deduplicated[deduplicated.length - 1].value : null);
    });

    chart.timeScale().fitContent();
    chart.timeScale().applyOptions({
      fixLeftEdge: true,
      fixRightEdge: true,
      lockVisibleTimeRangeOnResize: true,
      rightOffset: 0,
    });

    // 缓存全天时间范围，悬浮时隐藏其他系列后用于显式锁定
    blockTimeRangeRef.current = chart.timeScale().getVisibleRange();

    blockInfoListRef.current = infoList;
    blockLastValuesRef.current = lastValues;
    requestAnimationFrame(() => updateBlockRightAxisLabels());

    // 图表重建后恢复悬浮高亮状态
    if (blockHoveredBlockRef.current) {
      applyBlockHoverHighlight(blockHoveredBlockRef.current);
    }

    // tooltip 悬浮显示
    const tooltip = blockTooltipRef.current;
    const TOOLTIP_MARGIN = 15;
    chart.subscribeCrosshairMove(param => {
      if (
        !param.point || !param.time ||
        param.point.x < 0 || param.point.x > container.clientWidth ||
        param.point.y < 0 || param.point.y > container.clientHeight
      ) {
        tooltip.style.display = 'none';
      } else {
        tooltip.style.display = 'block';
        const seriesData = [];
        blockSeriesRef.current.forEach((series, idx) => {
          const data = param.seriesData.get(series);
          if (data) {
            const info = blockInfoListRef.current[idx];
            seriesData.push({ name: info.name, value: data.value, color: info.color });
          }
        });
        const timeStr = typeof param.time === 'number' ? dayjs.unix(param.time).format('HH:mm:ss') : param.time;
        let content = `<div class="block-tooltip-header">${timeStr}</div>`;
        seriesData.forEach(item => {
          const sign = item.value > 0 ? '+' : '';
          content += `<div class="block-tooltip-item"><span class="block-tooltip-dot" style="background: ${item.color}"></span><span class="block-tooltip-name">${item.name}</span><span class="block-tooltip-value" style="color: ${item.color}">${sign}${item.value.toFixed(2)}亿</span></div>`;
        });
        tooltip.innerHTML = content;
        const tw = tooltip.offsetWidth;
        const th = tooltip.offsetHeight;
        const cw = container.clientWidth;
        const ch = container.clientHeight;
        let left;
        if (param.point.x + TOOLTIP_MARGIN + tw > cw) {
          left = param.point.x - TOOLTIP_MARGIN - tw;
        } else {
          left = param.point.x + TOOLTIP_MARGIN;
        }
        if (left < 0) left = 4;
        if (left + tw > cw) left = cw - tw - 4;
        let top = param.point.y - th / 2;
        if (top < 4) top = 4;
        if (top + th > ch - 4) top = ch - th - 4;
        tooltip.style.left = `${left}px`;
        tooltip.style.right = 'auto';
        tooltip.style.top = `${top}px`;
      }
    });
  }, [blockChartFrames, selectedBlocks, updateBlockRightAxisLabels, applyBlockHoverHighlight]);

  // 板块折线图渲染 effect（仅默认叠加模式）
  useEffect(() => {
    if (blockChartContainerRef.current && activeTab === 'block' && blockTab === 'line' && blockChartMode === 'default') {
      renderBlockOverlayChart();
    }
    return () => {
      if (blockChartRef.current) {
        blockChartRef.current.remove();
        blockChartRef.current = null;
      }
    };
  }, [activeTab, blockTab, blockChartMode, blockChartFrames, selectedBlocks, renderBlockOverlayChart]);

  useEffect(() => {
    const handleResize = () => {
      [
        { ref: chartRef, container: chartContainerRef },
        { ref: volumeChartRef, container: volumeChartContainerRef },
        { ref: historyChartRef, container: historyChartContainerRef },
        { ref: historyVolumeChartRef, container: historyVolumeChartContainerRef },
      ].forEach(({ ref, container }) => {
        // 同时恢复画布尺寸与全天时间范围；隐藏容器会被 helper 跳过
        fitMainFundChart(ref.current, container.current);
      });
      // 板块资金图表 resize
      if (blockChartRef.current && blockChartContainerRef.current) {
        blockChartRef.current.applyOptions({ width: blockChartContainerRef.current.clientWidth });
        requestAnimationFrame(() => updateBlockRightAxisLabels());
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [updateBlockRightAxisLabels]);

  // 监听当天/历史图表容器：Tab 从 display:none 切回可见时，ResizeObserver 会触发。
  // 除了恢复 canvas 尺寸，还必须重新 fitContent，纠正隐藏期间按 0 宽度算出的柱间距/偏移。
  useEffect(() => {
    const pairs = [
      { chartRef, containerRef: chartContainerRef },
      { chartRef: volumeChartRef, containerRef: volumeChartContainerRef },
      { chartRef: historyChartRef, containerRef: historyChartContainerRef },
      { chartRef: historyVolumeChartRef, containerRef: historyVolumeChartContainerRef },
    ];
    const prevSizes = pairs.map(({ containerRef }) => ({
      w: containerRef.current?.clientWidth || 0,
      h: containerRef.current?.clientHeight || 0,
    }));
    let frameId = null;
    let initialFitPending = true;

    const restoreVisibleCharts = () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      // 等本轮 DOM 布局完成后再读取尺寸，确保图表内部 timeScale 也能同步到新宽度
      frameId = requestAnimationFrame(() => {
        frameId = null;
        const refitCharts = [];
        pairs.forEach(({ chartRef: ref, containerRef: containerRefObject }, index) => {
          const container = containerRefObject.current;
          const chart = ref.current;
          const w = container?.clientWidth || 0;
          const h = container?.clientHeight || 0;
          const wasHidden = prevSizes[index].w === 0 || prevSizes[index].h === 0;
          const isVisible = w > 0 && h > 0;
          const sizeChanged = prevSizes[index].w !== w || prevSizes[index].h !== h;
          if (isVisible && (initialFitPending || wasHidden || sizeChanged)) {
            fitMainFundChart(chart, container);
            refitCharts.push({ chart, container });
          }
          prevSizes[index] = { w, h };
        });
        initialFitPending = false;
        // 图表内部价格轴/时间轴可能在首次绘制后才稳定，下一帧再 fit 一次避免首尾被裁切
        if (refitCharts.length > 0) {
          requestAnimationFrame(() => {
            refitCharts.forEach(({ chart, container }) => fitMainFundChart(chart, container));
          });
        }
      });
    };

    const observers = [];
    if (typeof ResizeObserver !== 'undefined') {
      pairs.forEach(({ containerRef }) => {
        if (!containerRef.current) return;
        const observer = new ResizeObserver(restoreVisibleCharts);
        observer.observe(containerRef.current);
        observers.push(observer);
      });
    } else {
      window.addEventListener('resize', restoreVisibleCharts);
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      observers.forEach(observer => observer.disconnect());
      if (observers.length === 0) window.removeEventListener('resize', restoreVisibleCharts);
    };
  }, []);

  const getAccelerationStatus = (currentValue, previousValue) => {
    if (currentValue > previousValue) return { status: '加速流入', color: '#f5222d', className: 'up' };
    if (currentValue < previousValue) return { status: '加速流出', color: '#52c41a', className: 'down' };
    return { status: '保持不变', color: '#999999', className: 'neutral' };
  };

  const getRecent5MinStatus = useCallback((sourceData) => {
    const dataToUse = sourceData || todayChartData;
    if (!dataToUse || dataToUse.length < 2) {
      return { status: '数据不足', color: '#999999', diff: 0, showWarning: false, className: 'neutral' };
    }
    const sorted = [...dataToUse].sort((a, b) => (a.rawTime || a.time).localeCompare(b.rawTime || b.time));
    const latest = sorted[sorted.length - 1];
    const latestVal = parseMoneyValue(latest.mainMoney);
    const latestTime = latest.rawTime || latest.time;
    const latestTotalMin = timeStrToMinutes(latestTime);

    let refValue = null;
    for (let i = sorted.length - 2; i >= 0; i--) {
      const item = sorted[i];
      const t = item.rawTime || item.time;
      const totalMin = timeStrToMinutes(t);
      if (latestTotalMin - totalMin >= 5) {
        refValue = parseMoneyValue(item.mainMoney);
        break;
      }
    }
    if (refValue === null) {
      return { status: '数据不足', color: '#999999', diff: 0, showWarning: false, className: 'neutral' };
    }
    const diff = latestVal - refValue;
    const sr = getAccelerationStatus(latestVal, refValue);
    const showWarning = sr.status === '加速流入' && diff < 60;
    return { ...sr, diff, showWarning };
  }, [todayChartData]);

  const fiveMinStatus = getRecent5MinStatus();

  const renderTableData = (sourceData, valueKey = 'mainMoney', filterUnchanged = false) => {
    if (!sourceData || sourceData.length === 0) return null;
    const sorted = [...sourceData].sort((a, b) => (b.rawTime || b.time).localeCompare(a.rawTime || a.time));
    const displayData = sorted;

    return displayData.map((item, index) => {
      const timeStr = item.rawTime || item.time;
      const currentValue = parseMoneyValue(item[valueKey]);
      let prevChangedVal = currentValue;
      for (let i = index + 1; i < sorted.length; i++) {
        const prevItem = sorted[i];
        const prevValue = parseMoneyValue(prevItem[valueKey]);
        if (i === index + 1) prevChangedVal = prevValue;
        let nextPrevVal = prevValue;
        if (i + 1 < sorted.length) {
          nextPrevVal = parseMoneyValue(sorted[i + 1][valueKey]);
        }
        if (prevValue !== nextPrevVal) {
          prevChangedVal = prevValue;
          break;
        }
      }
      const { status, className } = getAccelerationStatus(currentValue, prevChangedVal);
      const diff = currentValue - prevChangedVal;
      if (filterUnchanged && status === '保持不变') return null;
      const dt = item.displayTime || formatDisplayTime(timeStr);

      const isBigOutflow = diff <= -4;
      const isBigInflow = diff >= 4;

      return (
        <div key={timeStr} className={`data-item ${currentValue >= 0 ? 'up' : 'down'} ${isBigOutflow ? 'big-outflow' : ''} ${isBigInflow ? 'big-inflow' : ''}`}>
          <span className="item-time">{dt}</span>
          <span className={`item-value ${currentValue >= 0 ? 'up' : 'down'}`}>
            {currentValue >= 0 ? '+' : ''}{currentValue.toFixed(2)}
            {diff !== 0 && (
              <span className={`item-diff ${diff >= 0 ? 'up' : 'down'} ${isBigOutflow ? 'big-outflow-text' : ''} ${isBigInflow ? 'big-inflow-text' : ''}`}>
                ({diff >= 0 ? '+' : ''}{diff.toFixed(2)})
              </span>
            )}
          </span>
          <span className={`item-status ${className}`}>{status}</span>
        </div>
      );
    });
  };

  const handleDateChange = (dateStr) => {
    if (dateStr) {
      setHistoryDate(dateStr);
    }
  };

  const openAiSummaryModal = () => {
    setAiSummaryResult(null);
    setAiSummaryModalOpen(true);
  };

  const handleAiSummary = async () => {
    setAiSummaryLoading(true);
    setAiSummaryResult(null);
    try {
      const res = await axios.post(
        `/main_fund/ai_summary`,
        {},
        { timeout: 300000 }
      );
      if (res.data?.success) {
        setAiSummaryResult(res.data.data);
        toast.success('AI 总结完成');
      } else {
        toast.error(res.data?.message || 'AI 总结失败');
      }
    } catch (err) {
      toast.error('AI 总结失败: ' + (err.response?.data?.message || err.message));
    } finally {
      setAiSummaryLoading(false);
    }
  };

  const handleCopyAiContext = async () => {
    setAiContextLoading(true);
    try {
      const res = await axios.post(
        `/main_fund/ai_context`,
        {},
        { timeout: 300000 }
      );
      if (res.data?.success) {
        await navigator.clipboard.writeText(res.data.data.prompt);
        toast.success('上下文已复制，可粘贴到豆包/千问等 AI 平台');
      } else {
        toast.error(res.data?.message || '拷贝上下文失败');
      }
    } catch (err) {
      toast.error('拷贝上下文失败: ' + (err.response?.data?.message || err.message));
    } finally {
      setAiContextLoading(false);
    }
  };

  const renderTodayContent = () => {
    const latestToday = todayChartData.length ? todayChartData[todayChartData.length - 1] : null;
    const latestMainMoney = latestToday ? latestToday.mainMoney : null;
    const latestVolume = latestToday ? latestToday.amountChangeDiff : null;
    return (
    <div className="history-content">
      <div className="content-area">
        <div className="chart-section">
          <div className="chart-title-row">
            <div className="chart-left-section">
              <div className="chart-title">主力资金趋势</div>
              <div className="chart-subtitle">实时监控主力资金流入流出变化</div>
            </div>
            <div className="chart-right-section">
              {fiveMinStatus && (
                <span className={`chart-value ${fiveMinStatus.className}`}>
                  {fiveMinStatus.status}
                </span>
              )}
              <Button
                type="primary"
                icon={<RobotOutlined />}
                onClick={openAiSummaryModal}
                className="ai-summary-btn"
              >
                AI 总结
              </Button>
            </div>
          </div>
          <div className="chart-container-wrapper">
            {loading && (
              <div className="chart-overlay">
                <div className="loading-spinner"></div>
                <span className="loading-text">加载中...</span>
              </div>
            )}
            {error && (
              <div className="chart-overlay error-overlay">
                <span className="error-text">{error}</span>
              </div>
            )}
            <div className="crowd-chart-container">
              <div className="crowd-chart-card main-fund-chart-card">
                <div className="crowd-chart-header">
                  <div className="crowd-chart-title">主力资金</div>
                  <div className="crowd-chart-value">
                    <span className="crowd-value-number" style={{ color: '#7c3aed' }}>
                      {latestMainMoney !== null && latestMainMoney !== undefined ? `${latestMainMoney >= 0 ? '+' : ''}${latestMainMoney.toFixed(2)}` : '-'}
                    </span>
                  </div>
                </div>
                <div className="crowd-chart-body">
                  <div ref={chartContainerRef} className="crowd-chart"></div>
                </div>
              </div>
              <div className="crowd-chart-card">
                <div className="crowd-chart-header">
                  <div className="crowd-chart-title">成交量</div>
                  <div className="crowd-chart-value">
                    <span className="crowd-value-number" style={{ color: '#1890ff' }}>
                      {latestVolume !== null && latestVolume !== undefined ? `${latestVolume >= 0 ? '+' : ''}${latestVolume.toFixed(2)}` : '-'}
                    </span>
                  </div>
                </div>
                <div className="crowd-chart-body">
                  <div ref={volumeChartContainerRef} className="crowd-chart"></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="table-section">
          {/* 主力资金明细与成交量明细共用的控制栏：5min 级别开关（默认开启，可取消查看 1min 明细）+ 买点诊断按钮 */}
          <div className="table-header">
            <div className="filter-row">
              <label className="switch-label five-min-switch">
                <AntSwitch
                  size="small"
                  checked={fiveMinAggEnabled}
                  onChange={setFiveMinAggEnabled}
                />
                <span className="switch-text">5min级别</span>
              </label>
              <Button
                type="primary"
                size="small"
                icon={<ThunderboltOutlined />}
                onClick={() => setBuyPointDrawerOpen(true)}
              >
                买点诊断
              </Button>
            </div>
          </div>
          <div className="table-cards">
            <div className="detail-card detail-card-fund">
              <div className="detail-card-header">
                <span className="table-title">主力资金明细数据</span>
                <span className={`five-min-status ${fiveMinStatus.className}`}>
                  5min 内{fiveMinStatus.status} {fiveMinStatus.diff >= 0 ? '+' : ''}{fiveMinStatus.diff.toFixed(2)}亿
                </span>
              </div>
              <div className="table-wrapper">
                {renderTableData(todayTableData, 'mainMoney', true)}
              </div>
            </div>
            <div className="detail-card detail-card-volume">
              <div className="detail-card-header">
                <span className="table-title">成交量明细数据</span>
              </div>
              <div className="table-wrapper">
                {renderTableData(todayTableData, 'amountChangeDiff', true)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    );
  };

  const renderHistoryContent = () => {
    const latestHistory = historyChartData.length ? historyChartData[historyChartData.length - 1] : null;
    const hMainMoney = latestHistory ? latestHistory.mainMoney : null;
    const hVolume = latestHistory ? latestHistory.amountChangeDiff : null;
    return (
    <div className="history-content">
      <div className="history-toolbar">
        <div className="history-date-picker">
          <span className="toolbar-label">选择日期：</span>
          <Select
            value={historyDate}
            onChange={handleDateChange}
            style={{ width: 180 }}
            placeholder="选择日期"
            showSearch
            optionFilterProp="children"
          >
            {availableDates.map(d => (
              <Option key={d} value={d}>{d}</Option>
            ))}
          </Select>
        </div>
        {historyData && (
          <span className="history-update-time">数据日期: {historyData.date}</span>
        )}
      </div>
      <div className="content-area">
        <div className="chart-section">
          <div className="chart-title-row">
            <div className="chart-left-section">
              <div className="chart-title">主力资金趋势（5分钟级别）</div>
              <div className="chart-subtitle">历史快照数据 - {historyDate || '--'}</div>
            </div>
          </div>
          <div className="chart-container-wrapper">
            {historyLoading && (
              <div className="chart-overlay">
                <Spin size="large" />
                <span className="loading-text">加载中...</span>
              </div>
            )}
            {historyError && (
              <div className="chart-overlay error-overlay">
                <span className="error-text">{historyError}</span>
              </div>
            )}
            <div className="crowd-chart-container">
              <div className="crowd-chart-card main-fund-chart-card">
                <div className="crowd-chart-header">
                  <div className="crowd-chart-title">主力资金（5min）</div>
                  <div className="crowd-chart-value">
                    <span className="crowd-value-number" style={{ color: '#7c3aed' }}>
                      {hMainMoney !== null && hMainMoney !== undefined ? `${hMainMoney >= 0 ? '+' : ''}${hMainMoney.toFixed(2)}` : '-'}
                    </span>
                  </div>
                </div>
                <div className="crowd-chart-body">
                  <div ref={historyChartContainerRef} className="crowd-chart"></div>
                </div>
              </div>
              <div className="crowd-chart-card">
                <div className="crowd-chart-header">
                  <div className="crowd-chart-title">成交量（10min）</div>
                  <div className="crowd-chart-value">
                    <span className="crowd-value-number" style={{ color: '#1890ff' }}>
                      {hVolume !== null && hVolume !== undefined ? `${hVolume >= 0 ? '+' : ''}${hVolume.toFixed(2)}` : '-'}
                    </span>
                  </div>
                </div>
                <div className="crowd-chart-body">
                  <div ref={historyVolumeChartContainerRef} className="crowd-chart"></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="table-section">
          <div className="table-header">
            <div className="header-top">
              <span className="table-title">主力资金明细（5min）</span>
            </div>
          </div>
          <div className="table-wrapper">
            {historyLoading ? (
              <div className="table-loading"><Spin /></div>
            ) : !historyData || historyChartData.filter(d => d.mainMoney !== null).length === 0 ? (
              <div className="table-empty">暂无数据</div>
            ) : (
              renderTableData(historyChartData.filter(d => d.mainMoney !== null))
            )}
          </div>
        </div>
      </div>
    </div>
    );
  };

  // 渲染板块涨幅 tab
  const renderBlockChangeTab = () => {
    const latestFrame = blockChangeSeriesData.length ? blockChangeSeriesData[blockChangeSeriesData.length - 1] : null;
    const latestFrameTime = latestFrame?.time || '--';
    const renderedItems = blockChangeRenderedData;
    // 合并视图仅默认排序下可用；切到 10min/30min 排序时强制分拆
    const blockChangeEffectiveViewMode = blockChangeWindowSort ? 'split' : blockChangeViewMode;

    return (
      <div className="history-content">
        <div className="content-area">
          <div className="chart-section">
            <div className="chart-title-row">
              <div className="chart-left-section">
                <div className="chart-title">板块涨幅（分时 avgChange 1min）</div>
                <div className="chart-subtitle">
                  {blockChangeSeriesData.length > 0 ? `已记录 ${blockChangeSeriesData.length} 帧 · 最新 ${latestFrameTime}` : '暂无数据'}
                </div>
              </div>
              <div className="chart-right-section" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="block-change-window-buttons">
                  <span className="block-change-window-label">展示：</span>
                  <div className="block-change-window-group">
                    <Button
                      size="small"
                      type={blockChangeEffectiveViewMode === 'split' ? 'primary' : 'default'}
                      onClick={() => setBlockChangeViewMode('split')}
                    >
                      分拆
                    </Button>
                    <Button
                      size="small"
                      type={blockChangeEffectiveViewMode === 'merged' ? 'primary' : 'default'}
                      onClick={() => setBlockChangeViewMode('merged')}
                      disabled={blockChangeWindowSort !== ''}
                      title={blockChangeWindowSort !== '' ? '合并视图仅在排序为「默认」时可用' : undefined}
                    >
                      合并
                    </Button>
                  </div>
                </div>
                <div className="block-change-window-buttons">
                  <span className="block-change-window-label">排序：</span>
                  <div className="block-change-window-group">
                    <Button
                      size="small"
                      type={blockChangeWindowSort === '' ? 'primary' : 'default'}
                      onClick={() => setBlockChangeWindowSort('')}
                    >
                      默认
                    </Button>
                    <Button
                      size="small"
                      type={blockChangeWindowSort === 'up10' ? 'primary' : 'default'}
                      onClick={() => setBlockChangeWindowSort('up10')}
                    >
                      10min 前涨幅提升
                    </Button>
                    <Button
                      size="small"
                      type={blockChangeWindowSort === 'up30' ? 'primary' : 'default'}
                      onClick={() => setBlockChangeWindowSort('up30')}
                    >
                      30min 前涨幅提升
                    </Button>
                  </div>
                </div>
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={blockChangeRefreshing}
                  onClick={handleBlockChangeRefresh}
                >
                  刷新
                </Button>
                <Button
                  size="small"
                  onClick={() => {
                    // 重置：搜索 + 排序 全部回到初始态
                    setBlockChangeSearch('');
                    setBlockChangeWindowSort('');
                  }}
                >
                  重置
                </Button>
              </div>
            </div>

            {/* 搜索栏：支持逗号/空格/换行分隔的多关键词，任一命中即显示；没搜索词默认全量 */}
            <div className="block-change-search-row">
              <Input
                placeholder="输入一个或多个板块名（逗号/空格/换行分隔），支持模糊匹配；空则展示全部"
                prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                allowClear
                size="middle"
                value={blockChangeSearch}
                onChange={(e) => setBlockChangeSearch(e.target.value)}
              />
              {blockChangeAllBlocks.length > 0 && (
                <span className="block-change-search-hint">
                  共 {blockChangeAllBlocks.length} 个板块 ·
                  当前展示 <b style={{ color: '#f59e0b' }}>{blockChangeEffectiveViewMode === 'merged' ? blockChangeMergedSeries.length : renderedItems.length}</b>
                  {blockChangeWindowSort
                    ? <> · 按 <b style={{ color: '#22c55e' }}>{blockChangeWindowSort === 'up10' ? '10' : '30'}min 前涨升</b> 排序</>
                    : null}
                </span>
              )}
            </div>

            {/* 合并视图：板块管理（tag 列表 + 添加）+ 多板块叠加折线图 */}
            {blockChangeEffectiveViewMode === 'merged' ? (
              <>
                <div className="block-change-merged-toolbar">
                  <div className="block-tags block-tags-compact">
                    {blockChangeMergedSeries.map(item => (
                      <div key={item.name} className="block-tag-item">
                        <span className="block-tag-name" style={{ color: item.color }}>{item.name}</span>
                        <span className={`block-tag-money ${item.latest > 0 ? 'up' : item.latest < 0 ? 'down' : 'neutral'}`}>
                          {item.latest === null || item.latest === undefined ? '--' : `${item.latest > 0 ? '+' : ''}${item.latest.toFixed(2)}%`}
                        </span>
                        <span className="block-tag-close" onClick={() => handleRemoveMergedBlock(item.name)}>
                          <CloseOutlined />
                        </span>
                      </div>
                    ))}
                  </div>
                  <Select
                    showSearch
                    value={undefined}
                    placeholder="+ 添加板块"
                    style={{ minWidth: 160, flexShrink: 0 }}
                    size="small"
                    optionFilterProp="value"
                    onSelect={(name) => {
                      if (blockChangeMergedBlocks.includes(name)) return;
                      setBlockChangeMergedBlocks(prev => [...prev, name]);
                    }}
                  >
                    {blockChangeAllBlocks
                      .filter(name => !blockChangeMergedResolved.some(r => r.name === name))
                      .map(name => (
                        <Option key={name} value={name}>{name}</Option>
                      ))}
                  </Select>
                </div>

                <div className="block-change-merged-stage" style={{ marginTop: 12 }}>
                  {blockChangeLoading && blockChangeSeriesData.length === 0 ? (
                    <div className="table-empty">加载中...</div>
                  ) : blockChangeMergedSeries.length === 0 ? (
                    <div className="table-empty">暂无板块，请在上方添加</div>
                  ) : (
                    <BlockChangeMergedChart seriesList={blockChangeMergedSeries} />
                  )}
                </div>
              </>
            ) : (
            /* 分拆视图：单板块折线图卡片网格（全部命中板块） */
            <div className="block-partition-stage" style={{ marginTop: 16 }}>
              {blockChangeLoading && renderedItems.length === 0 ? (
                <div className="table-empty">加载中...</div>
              ) : blockChangeMatchedBlocks.length === 0 ? (
                <div className="table-empty">未找到匹配的板块</div>
              ) : renderedItems.length === 0 ? (
                <div className="table-empty">暂无数据</div>
              ) : (
                <div className="block-partition-grid">
                  {renderedItems.map(item => (
                    <BlockChangePartitionChart
                      key={item.name}
                      blockName={item.name}
                      color={item.color}
                      points={item.points}
                      latest={item.latest}
                      delta10={item.delta10}
                      delta30={item.delta30}
                      windowFilter={blockChangeWindowSort}
                    />
                  ))}
                </div>
              )}
            </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  // 板块资金排名双列表：上面从高到低（一眼看到流入最多），下面从低到高（一眼看到流出最多）
  const rankingDesc = useMemo(
    () => [...blockFundRanking.items].sort((a, b) => b.value - a.value),
    [blockFundRanking]
  );
  const rankingAsc = useMemo(
    () => [...rankingDesc].reverse(),
    [rankingDesc]
  );

  // 渲染板块资金 tab
  const renderBlockTab = () => {
    return (
      <div className="history-content">
        <div className="content-area">
          <div className="chart-section">
            <div className="chart-title-row">
              <div className="chart-left-section">
                <div className="chart-title">板块资金趋势</div>
                <div className="chart-subtitle">实时监控各板块资金净流入变化</div>
              </div>
              <div className="chart-right-section">
                <Button
                  type={blockTab === 'line' ? 'primary' : 'default'}
                  icon={<LineChartOutlined />}
                  onClick={() => setBlockTab('line')}
                  size="small"
                >
                  折线图
                </Button>
                <Button
                  type={blockTab === 'heatmap' ? 'primary' : 'default'}
                  icon={<AppstoreOutlined />}
                  onClick={() => setBlockTab('heatmap')}
                  size="small"
                >
                  热力图
                </Button>
                <Button
                  icon={<PlusOutlined />}
                  onClick={() => setShowBlockBatchPanel(!showBlockBatchPanel)}
                  size="small"
                  type={showBlockBatchPanel ? 'primary' : 'default'}
                >
                  {showBlockBatchPanel ? '收起批量添加' : '批量添加'}
                </Button>
                <Button
                  size="small"
                  icon={<ReloadOutlined spin={blockRealtimeRefreshing} />}
                  onClick={handleBlockRealtimeRefresh}
                  loading={blockRealtimeRefreshing}
                >
                  刷新
                </Button>
              </div>
            </div>

            {blockTab === 'line' && (
              <>
                {/* 分区模式：默认叠加现状 / 相比 N 分钟前（每板块独立折线图） */}
                <div className="block-mode-row">
                  <span className="block-mode-label">分区模式</span>
                  <div className="block-mode-switch">
                    <Button
                      size="small"
                      type={blockChartMode === 'default' ? 'primary' : 'default'}
                      onClick={() => setBlockChartMode('default')}
                    >
                      默认（现状）
                    </Button>
                    <Button
                      size="small"
                      type={blockChartMode === 'diff30' ? 'primary' : 'default'}
                      onClick={() => setBlockChartMode('diff30')}
                    >
                      相比30min前
                    </Button>
                    <Button
                      size="small"
                      type={blockChartMode === 'diff10' ? 'primary' : 'default'}
                      onClick={() => setBlockChartMode('diff10')}
                    >
                      相比10min前
                    </Button>
                  </div>
                </div>

                {/* tag 展示区：高亮状态由长按右侧 label 触发；分区模式下压缩为可滚动区域，避免挤占折线图列表空间 */}
                <div className={`block-tags ${blockChartMode !== 'default' ? 'block-tags-compact' : ''}`}>
                  {blockTagInfoList.map(item => (
                    <div
                      key={item.name}
                      data-block-name={item.name}
                      className={`block-tag-item ${blockHoveredBlock === item.name ? 'tag-highlighted' : ''} ${blockHoveredBlock && blockHoveredBlock !== item.name ? 'tag-dimmed' : ''}`}
                    >
                      <span className="block-tag-name" style={{ color: item.color }}>{item.name}</span>
                      <span className={`block-tag-money ${item.money > 0 ? 'up' : item.money < 0 ? 'down' : 'neutral'}`}>
                        {item.money > 0 ? '+' : ''}{item.money.toFixed(2)}亿
                      </span>
                      <span className="block-tag-close" onClick={(e) => { e.stopPropagation(); handleRemoveBlock(item.name); }}>
                        <CloseOutlined />
                      </span>
                    </div>
                  ))}
                </div>

                {/* 图表 + 批量添加面板并排 */}
                <div className="block-chart-body">
                  {blockChartMode === 'default' ? (
                  <div className="block-chart-wrapper">
                    {blockLoading && (
                      <div className="chart-overlay">
                        <div className="loading-spinner"></div>
                        <span className="loading-text">加载中...</span>
                      </div>
                    )}
                    <div className="block-chart-container">
                      <div ref={blockChartContainerRef} className="block-chart" />
                      <div ref={blockTooltipRef} className="block-tooltip" />
                      <div className="block-right-axis-labels">
                        {blockRightAxisLabels.map(label => (
                          <div
                            key={label.key}
                            className={`block-right-label ${blockHoveredBlock === label.key ? 'label-highlighted' : ''} ${blockHoveredBlock && blockHoveredBlock !== label.key ? 'label-dimmed' : ''}`}
                            style={{ top: `${label.y}px`, borderColor: label.color }}
                            onMouseDown={(e) => handleBlockLabelMouseDown(e, label.key)}
                          >
                            <span className="block-right-label-name" style={{ color: label.color }}>
                              {label.name}
                            </span>
                            <span className={`block-right-label-value ${label.valueClass}`}>
                              {label.valueStr}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                  ) : (
                  <div className="block-partition-stage">
                    {blockPartitionData.up.length === 0 && blockPartitionData.down.length === 0 ? (
                      <div className="table-empty">{blockLoading ? '加载中...' : '暂无数据'}</div>
                    ) : (
                      <>
                        {blockPartitionData.up.length > 0 && (
                          <div className="block-partition-group">
                            <div className="block-partition-group-title up">
                              相比{blockPartitionData.windowLabel}资金提升
                              <span className="block-partition-group-count">{blockPartitionData.up.length}</span>
                            </div>
                            <div className="block-partition-grid">
                              {blockPartitionData.up.map(item => (
                                <BlockPartitionChart
                                  key={item.name}
                                  blockName={item.name}
                                  color={item.color}
                                  points={item.points}
                                  latest={item.latest}
                                  delta={item.delta}
                                  windowLabel={blockPartitionData.windowLabel}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                        {blockPartitionData.down.length > 0 && (
                          <div className="block-partition-group">
                            <div className="block-partition-group-title down">
                              相比{blockPartitionData.windowLabel}资金下降
                              <span className="block-partition-group-count">{blockPartitionData.down.length}</span>
                            </div>
                            <div className="block-partition-grid">
                              {blockPartitionData.down.map(item => (
                                <BlockPartitionChart
                                  key={item.name}
                                  blockName={item.name}
                                  color={item.color}
                                  points={item.points}
                                  latest={item.latest}
                                  delta={item.delta}
                                  windowLabel={blockPartitionData.windowLabel}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  )}

                  {showBlockBatchPanel && (
                    <div className="block-batch-panel">
                      <div className="block-batch-header">
                        <span className="block-batch-title">板块列表 <span className="block-batch-count">{selectedNewBlocks.length}</span></span>
                        <Input
                          placeholder="搜索板块名称"
                          prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                          allowClear
                          size="small"
                          value={blockPanelSearch}
                          onChange={e => setBlockPanelSearch(e.target.value)}
                        />
                      </div>
                      <div className="block-batch-body">
                        {filteredPanelBlocks.length === 0 ? (
                          <div className="block-batch-empty">暂无板块</div>
                        ) : (
                          filteredPanelBlocks.map(b => {
                            const alreadyAdded = selectedBlocks.includes(b);
                            return (
                              <div key={b} className={`block-batch-item ${alreadyAdded ? 'disabled' : ''}`}>
                                <Checkbox
                                  checked={selectedNewBlocks.includes(b)}
                                  disabled={alreadyAdded}
                                  onChange={e => {
                                    if (e.target.checked) setSelectedNewBlocks(prev => [...prev, b]);
                                    else setSelectedNewBlocks(prev => prev.filter(x => x !== b));
                                  }}
                                />
                                <span className="block-batch-name">{b}</span>
                                {alreadyAdded ? <Tag className="block-batch-tag">已叠加</Tag> : null}
                              </div>
                            );
                          })
                        )}
                      </div>
                      <div className="block-batch-footer">
                        <Button size="small" onClick={() => setShowBlockBatchPanel(false)}>取消</Button>
                        <Button size="small" type="primary" disabled={selectedNewBlocks.length === 0} onClick={handleConfirmBlockBatchAdd}>
                          确定（{selectedNewBlocks.length}）
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {blockTab === 'heatmap' && (
              <div className="block-heatmap-stage">
                {blockHeatmapItems.length > 0 ? (
                  <div className="heatmap-panel">
                    <div className="heatmap-header">
                      <div className="heatmap-title">板块资金热力图</div>
                      <div className="heatmap-legend">
                        <span className="legend-item legend-positive">流入增强</span>
                        <span className="legend-item legend-neutral">矩形越大、颜色越深代表净额越强</span>
                        <span className="legend-item legend-negative">流出增强</span>
                      </div>
                    </div>
                    <div className="heatmap-board">
                      <div className="heatmap-treemap">
                        <div className="heatmap-treemap-caption">所有行业</div>
                        <div className="heatmap-treemap-area">
                          {blockHeatmapItems.map(item => (
                            <button
                              key={item.blockCode || item.block}
                              type="button"
                              className={`heatmap-tile ${item.toneClass} ${item.sizeClass}`}
                              style={{
                                '--tile-x': item.tileX,
                                '--tile-y': item.tileY,
                                '--tile-w': item.tileW,
                                '--tile-h': item.tileH,
                              }}
                              onClick={() => handleBlockCircleClick(item.jumpUrl)}
                              title={`${item.block} ${formatBlockMoney(item.money)}`}
                            >
                              <div
                                className="heatmap-tile-inner"
                                style={{
                                  '--tile-fill': item.heatColor,
                                  '--tile-border': item.borderColor,
                                  '--tile-text': item.textColor,
                                  '--tile-subtext': item.subTextColor,
                                }}
                              >
                                <div className="heatmap-tile-content">
                                  <div className="tile-block">{item.block}</div>
                                  <div className="tile-money">{formatBlockMoney(item.money)}</div>
                                  <div className="tile-meta">{item.money >= 0 ? '净流入' : '净流出'}</div>
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="heatmap-scale">
                        <div className="heatmap-scale-title">净额(亿)</div>
                        <div className="heatmap-scale-bar"></div>
                        <div className="heatmap-scale-labels">
                          {(() => {
                            const maxAbs = blockHeatmapItems.reduce((max, item) => Math.max(max, Math.abs(item.money || 0)), 0);
                            const vals = maxAbs > 0 ? [maxAbs, maxAbs / 2, 0, -maxAbs / 2, -maxAbs] : [0, 0, 0, 0, 0];
                            return vals.map((v, i) => (
                              <span key={i} className="heatmap-scale-label">{formatBlockLegendYi(v)}</span>
                            ));
                          })()}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="table-empty">{blockLoading ? '加载中...' : '暂无数据'}</div>
                )}
              </div>
            )}
          </div>

          <div className="table-section">
            <div className="table-header">
              <div className="header-top">
                <span className="table-title">板块资金排名</span>
                <span className="block-ranking-metric">{blockFundRanking.metricLabel}</span>
              </div>
            </div>
            <div className="table-wrapper block-ranking-split">
              {rankingDesc.length === 0 ? (
                <div className="table-empty">{blockLoading ? '加载中...' : '暂无数据'}</div>
              ) : (
                <>
                  <div className="block-ranking-group">
                    <div className="block-ranking-group-title high">高 → 低（流入最多在前）</div>
                    <div className="block-ranking-list">
                      {rankingDesc.map((item, idx) => (
                        <div key={`desc-${item.name}`} className="block-ranking-item">
                          <span className="block-ranking-rank">{idx + 1}</span>
                          <span className="block-ranking-name">{item.name}</span>
                          <span className={`block-ranking-value ${item.value > 0 ? 'up' : item.value < 0 ? 'down' : 'neutral'}`}>
                            {item.value > 0 ? '+' : ''}{item.value.toFixed(2)}亿
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="block-ranking-group">
                    <div className="block-ranking-group-title low">低 → 高（流出最多在前）</div>
                    <div className="block-ranking-list">
                      {rankingAsc.map((item, idx) => (
                        <div key={`asc-${item.name}`} className="block-ranking-item">
                          <span className="block-ranking-rank">{idx + 1}</span>
                          <span className="block-ranking-name">{item.name}</span>
                          <span className={`block-ranking-value ${item.value > 0 ? 'up' : item.value < 0 ? 'down' : 'neutral'}`}>
                            {item.value > 0 ? '+' : ''}{item.value.toFixed(2)}亿
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="main-fund-content">
      {/* 买点诊断抽屉：点击控制栏「买点诊断」手动打开，命中买点时自动打开（默认涨跌幅 tab，直接给出该买的个股） */}
      <BuyPointDiagnosisDrawer
        open={buyPointDrawerOpen}
        onClose={() => setBuyPointDrawerOpen(false)}
      />

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        className="main-fund-tabs"
        items={[
          {
            key: 'block',
            label: '板块资金',
            children: renderBlockTab(),
          },
          {
            key: 'blockChange',
            label: '板块涨幅',
            children: renderBlockChangeTab(),
          },
          {
            key: 'blockVolume',
            label: '板块成交量',
            children: <BlockVolumeRatio refreshSignal={volumeRefreshSignal} />,
          },
          {
            key: 'realtimeIndex',
            label: '实时指数',
            children: <RealtimeIndex active={activeTab === 'realtimeIndex'} />,
          },
          {
            key: 'today',
            label: '当天数据',
            children: renderTodayContent(),
            // 强制在初始渲染时挂载：否则首次切入时 pane 晚一拍才挂载，chart 创建 effect 读到 null ref 直接空跑，折线图永远画不出来
            forceRender: true,
          },
          {
            key: 'blockStrength',
            label: '板块强度',
            children: <BlockStrengthPanel mode="intraday" showAll refreshSignal={strengthRefreshSignal} />,
          },
          {
            key: 'history',
            label: '历史数据',
            children: renderHistoryContent(),
            forceRender: true,
          },
        ]}
      />

      <Modal
        title="AI 行情总结"
        open={aiSummaryModalOpen}
        onCancel={() => setAiSummaryModalOpen(false)}
        footer={null}
        width={820}
        className="ai-summary-modal"
      >
        <div className="ai-summary-actions">
          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            loading={aiSummaryLoading}
            onClick={handleAiSummary}
            className="ai-action-btn ai-action-summary"
          >
            开始总结
          </Button>
          <Button
            icon={<CopyOutlined />}
            loading={aiContextLoading}
            onClick={handleCopyAiContext}
            className="ai-action-btn ai-action-copy"
          >
            拷贝上下文
          </Button>
          <span className="ai-action-tip">拷贝上下文后可粘贴到豆包/千问等 AI 平台进行分析</span>
        </div>

        {aiSummaryLoading ? (
          <div className="ai-summary-loading">
            <Spin size="large" />
            <div className="loading-text">正在拉取历史分时数据并调用 AI 分析…</div>
            <div className="loading-sub">首次运行需拉取历史数据，请耐心等待</div>
          </div>
        ) : aiSummaryResult ? (
          <div className="ai-summary-content">
            <div className="ai-summary-meta">
              <span>分析时间: {aiSummaryResult.currentTime}</span>
              <span>模型: {aiSummaryResult.model}</span>
              {aiSummaryResult.dataInfo && (
                <span>
                  上下文: 创业板{aiSummaryResult.dataInfo.cybHistoryDays}天 + 科创{aiSummaryResult.dataInfo.kcbHistoryDays}天
                </span>
              )}
            </div>
            <div
              className="ai-summary-answer markdown-body"
              dangerouslySetInnerHTML={{ __html: marked.parse(aiSummaryResult.analysis || '') }}
            />
          </div>
        ) : (
          <div className="ai-summary-empty">
            <RobotOutlined className="empty-icon" />
            <div className="empty-title">点击「开始总结」生成 AI 行情分析</div>
            <div className="empty-desc">或点击「拷贝上下文」将数据粘贴到其他 AI 平台</div>
          </div>
        )}
      </Modal>
    </div>
  );
};

const MainFund = () => (
  <div className="main-fund-page">
    <MainFundContent />
  </div>
);

export default MainFund;
