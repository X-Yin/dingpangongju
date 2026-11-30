import { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import axios from 'axios';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import dayjs from 'dayjs';
import { local_ip } from '../../../../constant';
import { isAfterMarketClose } from '../../../../utils/tradingDay';
import './index.scss';

// 板块资金折线图颜色数组（与主力资金页板块资金 tab 保持一致）
const BLOCK_LINE_COLORS = [
  '#1890ff', '#52c41a', '#faad14', '#f5222d',
  '#722ed1', '#eb2f96', '#13c2c2', '#fa8c16',
  '#a0d911', '#2f54eb',
];

// 板块资金默认选中板块（与主力资金页板块资金 tab 的默认板块保持一致）
const DEFAULT_SELECTED_BLOCKS = [
  'PCB', '半导体概念', '光通信模块', '创新药', '银行Ⅱ', '存储芯片',
  '液冷服务器', '黄金概念', '人形机器人', '商业航天', '短剧互动游戏'
];

const hexToRgba = (hex, alpha = 1) => {
  if (!hex || !hex.startsWith('#')) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

// 盯盘页「资金曲线」：主力资金页板块资金 tab 的板块资金趋势折线图（默认叠加模式），
// 仅保留默认折线 + 右侧轴标签 + tooltip + 手动刷新实时板块资金，不含热力图/批量添加/相比 N 分钟前
const BlockMoneyCurve = ({ onRefreshingChange }, ref) => {
  const [framesData, setFramesData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // 手动刷新拉到的实时板块资金帧：仅叠加到折线图展示，不写入分时数据；轮询拿到更新的帧后自动失效
  const [realtimeFrame, setRealtimeFrame] = useState(null);
  const [rightAxisLabels, setRightAxisLabels] = useState([]);
  const [hoveredBlock, setHoveredBlock] = useState(null);
  const hoveredBlockRef = useRef(null);

  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const tooltipRef = useRef(null);
  const seriesRef = useRef([]);
  const infoListRef = useRef([]);
  const lastValuesRef = useRef([]);
  const dummySeriesRef = useRef(null);

  // 获取板块资金分时数据
  const fetchTimeData = useCallback(async () => {
    try {
      const resp = await axios.get(`http://${local_ip}:3000/get_block_money_change_time`);
      const newData = resp.data || [];
      setFramesData(newData.filter(i => Number(i.time) > 93000));
    } catch (err) {
      console.error('获取板块资金分时数据失败:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  // 手动刷新：拉取最新实时快照（/get_block_money_change，服务端 10s 轮询的那份数据），
  // 仅叠加到折线图上展示，不写入分时数据；后面每次轮询拿到最新的 n 分钟间隔帧后自动被覆盖
  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    onRefreshingChange?.(true);
    try {
      const resp = await axios.get(`http://${local_ip}:3000/get_block_money_change`);
      const list = resp.data || [];
      if (list.length) {
        let time = dayjs().format('HHmmss');
        // 非交易时段的时间夹到最近的交易时间点，避免折线图时间轴越界
        if (time > '113000' && time < '130000') time = '113000';
        else if (time > '150000') time = '150000';
        else if (time < '093000') time = '093000';
        setRealtimeFrame({ time, data: list });
      }
    } catch (err) {
      console.error('手动刷新板块资金失败:', err);
    } finally {
      setRefreshing(false);
      onRefreshingChange?.(false);
    }
  }, [refreshing, onRefreshingChange]);

  useImperativeHandle(ref, () => ({ refresh: handleRefresh }), [handleRefresh]);

  // 分时数据轮询：每 30 秒拉取一次，仅在交易时段内（与主力资金页板块资金 tab 一致）
  useEffect(() => {
    fetchTimeData();
    let timer = null;
    const schedulePoll = () => {
      timer = setTimeout(() => {
        if (!isAfterMarketClose()) {
          fetchTimeData();
          schedulePoll();
        }
      }, 30000);
    };
    if (!isAfterMarketClose()) {
      schedulePoll();
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [fetchTimeData]);

  // 折线图数据帧：11:30 前按原有序列展示，11:30 后（午后）按 5min 维度聚合，再叠加手动刷新的实时帧
  const blockChartFrames = useMemo(() => {
    if (!framesData.length) return [];
    const morning = [];
    const afternoon = [];
    framesData.forEach(frame => {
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
    if (realtimeFrame && realtimeFrame.time > lastFrameTime) {
      frames.push({ time: realtimeFrame.time, data: realtimeFrame.data });
    }
    return frames;
  }, [framesData, realtimeFrame]);

  const updateRightAxisLabels = useCallback(() => {
    if (!chartRef.current || !containerRef.current) return;
    const containerHeight = containerRef.current.clientHeight;
    const infoList = infoListRef.current;
    const lastValues = lastValuesRef.current;

    const labels = [];
    seriesRef.current.forEach((series, idx) => {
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
    setRightAxisLabels(labels);
  }, []);

  // 长按右侧 label 时高亮对应板块折线（加粗实线），其他板块折线虚化（与主力资金页板块资金 tab 交互一致）
  const applyHoverHighlight = useCallback((blockName) => {
    seriesRef.current.forEach((series, idx) => {
      const info = infoListRef.current[idx];
      if (!info) return;
      if (blockName && info.name === blockName) {
        series.applyOptions({ visible: true, color: info.color, lineWidth: 3, lineStyle: LineStyle.Solid });
      } else if (blockName) {
        series.applyOptions({ visible: true, color: hexToRgba(info.color, 0.12), lineWidth: 1, lineStyle: LineStyle.Solid });
      } else {
        series.applyOptions({ visible: true, color: info.color, lineWidth: 2, lineStyle: LineStyle.Solid });
      }
    });
    requestAnimationFrame(() => updateRightAxisLabels());
  }, [updateRightAxisLabels]);

  const handleLabelMouseDown = (e, blockName) => {
    if (e.button !== 0) return;
    e.preventDefault(); // 防止按住拖动时选中文字
    let fired = false;
    const timer = window.setTimeout(() => {
      fired = true;
      hoveredBlockRef.current = blockName;
      setHoveredBlock(blockName);
      applyHoverHighlight(blockName);
    }, 200);
    const release = () => {
      window.removeEventListener('mouseup', release);
      window.removeEventListener('blur', release);
      if (timer) window.clearTimeout(timer);
      if (!fired) return;
      hoveredBlockRef.current = null;
      setHoveredBlock(null);
      applyHoverHighlight(null);
    };
    window.addEventListener('mouseup', release);
    window.addEventListener('blur', release);
  };

  // 渲染板块资金叠加折线图
  const renderChart = useCallback(() => {
    if (!containerRef.current) return;
    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
    }
    seriesRef.current = [];
    setRightAxisLabels([]);

    const container = containerRef.current;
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
    chartRef.current = chart;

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
    dummySeriesRef.current = dummySeries;

    // 为每个默认板块添加折线
    const infoList = [];
    const lastValues = [];
    DEFAULT_SELECTED_BLOCKS.forEach((blockName, idx) => {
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
      seriesRef.current.push(series);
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

    infoListRef.current = infoList;
    lastValuesRef.current = lastValues;
    requestAnimationFrame(() => updateRightAxisLabels());

    // 图表重建后恢复长按高亮状态
    if (hoveredBlockRef.current) {
      applyHoverHighlight(hoveredBlockRef.current);
    }

    // tooltip 悬浮显示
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
        seriesRef.current.forEach((series, idx) => {
          const data = param.seriesData.get(series);
          if (data) {
            const info = infoListRef.current[idx];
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
  }, [blockChartFrames, updateRightAxisLabels, applyHoverHighlight]);

  // 折线图渲染 effect
  useEffect(() => {
    if (containerRef.current) {
      renderChart();
    }
    return () => {
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
      }
    };
  }, [renderChart]);

  // 容器尺寸变化：更新图表宽高并重算右侧标签。
  // 用 ResizeObserver 兜底「隐藏容器中挂载」的场景（如放大弹窗二次打开时弹层 wrap 仍为 display:none，
  // 首次 createChart 读到 0×0），容器从 0 恢复为非 0 尺寸时自动应用新宽高，避免图表/坐标轴消失
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const handleResize = () => {
      if (chartRef.current && containerRef.current) {
        const w = containerRef.current.clientWidth;
        const h = containerRef.current.clientHeight;
        if (w > 0 && h > 0) {
          chartRef.current.applyOptions({ width: w, height: h });
          requestAnimationFrame(() => updateRightAxisLabels());
        }
      }
    };
    window.addEventListener('resize', handleResize);
    const observer = new ResizeObserver(handleResize);
    observer.observe(container);
    return () => {
      window.removeEventListener('resize', handleResize);
      observer.disconnect();
    };
  }, [updateRightAxisLabels]);

  return (
    <div className="block-money-curve">
      <div className="block-money-curve-header">
        <span className="block-money-curve-title">板块资金趋势</span>
        <span className="block-money-curve-subtitle">实时监控各板块资金净流入变化</span>
      </div>
      <div className="bmc-chart-wrapper">
        {loading && (
          <div className="bmc-chart-overlay">
            <div className="loading-spinner"></div>
            <span className="loading-text">加载中...</span>
          </div>
        )}
        <div className="bmc-chart-container">
          <div ref={containerRef} className="bmc-chart" />
          <div ref={tooltipRef} className="block-tooltip" />
          <div className="block-right-axis-labels">
            {rightAxisLabels.map(label => (
              <div
                key={label.key}
                className={`block-right-label ${hoveredBlock === label.key ? 'label-highlighted' : ''} ${hoveredBlock && hoveredBlock !== label.key ? 'label-dimmed' : ''}`}
                style={{ top: `${label.y}px`, borderColor: label.color }}
                onMouseDown={(e) => handleLabelMouseDown(e, label.key)}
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
    </div>
  );
};

export default forwardRef(BlockMoneyCurve);
