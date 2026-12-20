import { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import axios from 'axios';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import dayjs from 'dayjs';
import { isAfterMarketClose } from '../../../../utils/tradingDay';
import './index.scss';

// 板块涨幅折线颜色数组（与主力资金页板块涨幅合并视图保持一致）
const BLOCK_LINE_COLORS = [
  '#1890ff', '#52c41a', '#faad14', '#f5222d',
  '#722ed1', '#eb2f96', '#13c2c2', '#fa8c16',
  '#a0d911', '#2f54eb',
];

// 板块曲线默认选中的板块（按去空格小写包含匹配解析为真实板块名）
const DEFAULT_SELECTED_BLOCKS = ['物理AI', '光通信', 'PCB', '银行', '半导体'];

const hexToRgba = (hex, alpha = 1) => {
  if (!hex || !hex.startsWith('#')) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const normalizeBlockName = (name) => String(name || '').replace(/\s+/g, '').toLowerCase();

// HH:mm → 连续交易分钟（跨午休跳过），用于按时间顺序排序去重
const toTradingMinuteFromHHmm = (hhmm) => {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const [hStr, mStr] = hhmm.split(':');
  if (!hStr || !mStr) return null;
  const h = Number(hStr), m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  const totalMin = h * 60 + m;
  if (totalMin <= 11 * 60 + 30) return totalMin - (9 * 60 + 30);
  return 120 + (totalMin - 13 * 60);
};

// 盯盘页「板块曲线」：主力资金页板块涨幅 tab 的合并视图折线（多个板块 avgChange 叠加），
// 仅保留默认选中板块的折线 + 右侧轴标签 + 图例 + tooltip + 手动刷新实时板块涨幅
const BlockChangeCurve = ({ onRefreshingChange }, ref) => {
  const [framesData, setFramesData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [axisLabels, setAxisLabels] = useState([]);
  const [hoveredBlock, setHoveredBlock] = useState(null);

  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const tooltipRef = useRef(null);
  const seriesMapRef = useRef(new Map());
  const infoListRef = useRef([]);
  const lastValuesRef = useRef([]);

  // 获取当日板块 avgChange 分时数据（后端 pollBlockHistory 每分钟快照）
  const fetchData = useCallback(async () => {
    try {
      const resp = await axios.get(`/block_history/today`);
      const payload = resp.data || {};
      setFramesData(payload.data || []);
    } catch (err) {
      console.error('获取板块涨幅分时数据失败:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  // 手动刷新：与主力资金页板块涨幅一致性处理，先强制刷新重点板块成分股行情，再重拉涨幅分时数据
  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    onRefreshingChange?.(true);
    try {
      await axios.post(`/api/block/refresh`);
      await fetchData();
    } catch (err) {
      console.error('刷新板块涨幅失败:', err);
    } finally {
      setRefreshing(false);
      onRefreshingChange?.(false);
    }
  }, [refreshing, fetchData, onRefreshingChange]);

  useImperativeHandle(ref, () => ({ refresh: handleRefresh }), [handleRefresh]);

  // 分时数据轮询：每 10 秒拉取一次，仅在交易时段内
  useEffect(() => {
    fetchData();
    let timer = null;
    const schedulePoll = () => {
      timer = setTimeout(() => {
        if (!isAfterMarketClose()) {
          fetchData();
          schedulePoll();
        }
      }, 10000);
    };
    if (!isAfterMarketClose()) {
      schedulePoll();
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [fetchData]);

  // 所有出现过的板块（历史所有帧并集），用于把关键词解析为真实板块名
  const allBlocks = useMemo(() => {
    const set = new Set();
    (framesData || []).forEach(frame => {
      (frame.blockData || []).forEach(item => {
        if (item && item.blockName) set.add(item.blockName);
      });
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [framesData]);

  // 默认选中板块关键词解析（精确匹配优先，否则按去空格小写包含匹配），并按名称去重
  const resolvedBlocks = useMemo(() => {
    const resolveName = (keyword) => {
      if (allBlocks.includes(keyword)) return keyword;
      const kw = normalizeBlockName(keyword);
      return allBlocks.find(b => normalizeBlockName(b).includes(kw)) || null;
    };
    const seen = new Set();
    const result = [];
    DEFAULT_SELECTED_BLOCKS.forEach((keyword) => {
      const name = resolveName(keyword);
      if (name && !seen.has(name)) {
        seen.add(name);
        result.push({ keyword, name });
      }
    });
    return result;
  }, [allBlocks]);

  // 断网 / 行情接口拉取失败时后端会把整帧 avgChange 记成 0（所有板块同时归零），
  // 识别这类大面积归零的脏帧，构建折线点时整帧跳过
  const brokenTimes = useMemo(() => {
    const broken = new Set();
    (framesData || []).forEach((frame) => {
      if (!frame || !frame.time || !Array.isArray(frame.blockData)) return;
      const values = frame.blockData
        .map(item => Number(item && item.avgChange))
        .filter(v => Number.isFinite(v));
      if (values.length < 3) return;
      const zeroCount = values.filter(v => v === 0).length;
      if (zeroCount / values.length >= 0.5) broken.add(frame.time);
    });
    return broken;
  }, [framesData]);

  // 为单个板块构建清洗后的 1min 折线点（排序去重 + 0 值平滑 + 孤立突刺平滑）
  const buildBlockChangePoints = useCallback((blockName) => {
    if (!framesData.length) return [];
    const today = dayjs().format('YYYY-MM-DD');
    const rawPoints = [];
    framesData.forEach(frame => {
      if (brokenTimes.has(frame.time)) return;
      const blockItem = (frame.blockData || []).find(b => b.blockName === blockName);
      if (!blockItem) return;
      const [hh, mm] = String(frame.time).split(':').map(Number);
      if (Number.isNaN(hh) || Number.isNaN(mm)) return;
      const tMin = toTradingMinuteFromHHmm(frame.time);
      if (tMin === null) return;
      const value = Number(blockItem.avgChange);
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
    const dedup = [];
    for (const p of rawPoints) {
      if (dedup.length && dedup[dedup.length - 1].tradingMinute === p.tradingMinute) dedup[dedup.length - 1] = p;
      else dedup.push(p);
    }

    // 0 值平滑：板块涨幅极少精确等于 0.00%，严格等于 0 的点基本是脏数据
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

    // 孤立突刺平滑：单个点明显异常、前后邻居都正常时用前后邻居中位数替换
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
  }, [framesData, brokenTimes]);

  // 合并视图折线数据
  const seriesList = useMemo(() => resolvedBlocks.map((item, idx) => {
    const cleaned = buildBlockChangePoints(item.name);
    return {
      name: item.name,
      keyword: item.keyword,
      color: BLOCK_LINE_COLORS[idx % BLOCK_LINE_COLORS.length],
      points: cleaned.map(p => ({ time: p.time, value: p.value })),
      latest: cleaned.length ? cleaned[cleaned.length - 1].value : null,
    };
  }), [resolvedBlocks, buildBlockChangePoints]);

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

  // 悬浮高亮：选中的折线加粗，其他虚化（与主力资金页板块涨幅合并视图交互一致）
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

    // crosshair tooltip 悬浮显示（值为 % 涨跌幅）
    const tooltip = tooltipRef.current;
    const TOOLTIP_MARGIN = 15;
    chart.subscribeCrosshairMove(param => {
      if (
        !param.point || !param.time ||
        param.point.x < 0 || param.point.x > container.clientWidth ||
        param.point.y < 0 || param.point.y > container.clientHeight
      ) {
        if (tooltip) tooltip.style.display = 'none';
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
        let content = `<div class="bcc-tooltip-header">${timeStr}</div>`;
        seriesData.forEach(item => {
          const sign = item.value > 0 ? '+' : '';
          content += `<div class="bcc-tooltip-item"><span class="bcc-tooltip-dot" style="background: ${item.color}"></span><span class="bcc-tooltip-name">${item.name}</span><span class="bcc-tooltip-value" style="color: ${item.color}">${sign}${item.value.toFixed(2)}%</span></div>`;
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

  // seriesList 变化（轮询更新）：移除多余 series、新增缺失 series、刷新数据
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
    <div className="block-change-curve">
      <div className="block-change-curve-header">
        <span className="block-change-curve-title">板块曲线</span>
        <span className="block-change-curve-subtitle">板块涨幅合并视图（分时 avgChange 1min）</span>
      </div>
      <div className="bcc-chart-wrapper">
        {loading && (
          <div className="bcc-chart-overlay">
            <div className="loading-spinner"></div>
            <span className="loading-text">加载中...</span>
          </div>
        )}
        {!loading && seriesList.length === 0 && (
          <div className="bcc-chart-overlay">
            <span className="loading-text">暂无板块涨幅数据</span>
          </div>
        )}
        <div className="bcc-chart-container">
          <div ref={containerRef} className="bcc-chart" />
          <div ref={tooltipRef} className="bcc-tooltip" />
          <div className="bcc-legend">
            {seriesList.map(s => (
              <div key={s.name} className="bcc-legend-item">
                <span className="bcc-legend-dot" style={{ background: s.color }} />
                <span className="bcc-legend-name" style={{ color: s.color }}>{s.name}</span>
                <span className={`bcc-legend-value ${s.latest >= 0 ? 'up' : 'down'}`}>
                  {s.latest === null || s.latest === undefined ? '--' : `${s.latest > 0 ? '+' : ''}${s.latest.toFixed(2)}%`}
                </span>
              </div>
            ))}
          </div>
          <div className="bcc-right-axis-labels">
            {axisLabels.map(label => (
              <div
                key={label.name}
                className={`bcc-right-label ${hoveredBlock === label.name ? 'label-highlighted' : ''} ${hoveredBlock && hoveredBlock !== label.name ? 'label-dimmed' : ''}`}
                style={{ top: `${label.y}px`, borderColor: label.color }}
                onMouseEnter={() => { setHoveredBlock(label.name); applyHighlight(label.name); }}
                onMouseLeave={() => { setHoveredBlock(null); applyHighlight(null); }}
              >
                <span className="bcc-right-label-name" style={{ color: label.color }}>
                  {label.name}
                </span>
                <span className={`bcc-right-label-value ${label.value > 0 ? 'up' : label.value < 0 ? 'down' : 'neutral'}`}>
                  {`${label.value > 0 ? '+' : ''}${label.value.toFixed(2)}%`}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default forwardRef(BlockChangeCurve);
