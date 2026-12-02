import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import axios from 'axios';
import dayjs from 'dayjs';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';
import { Spin, Button } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { local_ip } from '../../../constant';
import { isTradingDay } from '../../../utils/tradingDay';
import './index.scss';

const API_BASE = ``;
const POLL_INTERVAL = 3000;

const UP_COLOR = '#f5222d';
const DOWN_COLOR = '#52c41a';
const AVG_COLOR = '#faad14';
const MONO_FONT = "'SF Mono', 'JetBrains Mono', Monaco, Consolas, monospace";

const REALTIME_INDEX_LIST = [
  { code: 'sh000001', name: '上证指数' },
  { code: 'sz399001', name: '深证成指' },
  { code: 'sz399006', name: '创业板指' },
  { code: 'sh000688', name: '科创50' },
];

// 交易分钟网格：9:30（含竞价点）-11:30 + 13:01-15:00，全天空位用 whitespace 占位，折线随时间向右生长
const GRID_MINUTES = (() => {
  const arr = [];
  for (let h = 9; h <= 11; h++) {
    for (let m = 0; m <= 59; m++) {
      if ((h === 9 && m < 30) || (h === 11 && m > 30)) continue;
      arr.push(h * 100 + m);
    }
  }
  for (let h = 13; h <= 15; h++) {
    for (let m = 0; m <= 59; m++) {
      if (h === 13 && m === 0) continue;
      if (h === 15 && m > 0) continue;
      arr.push(h * 100 + m);
    }
  }
  return arr;
})();

const minuteToTime = (dateStr, minute) => {
  const d = String(dateStr || dayjs().format('YYYYMMDD'));
  const hh = String(Math.floor(minute / 100)).padStart(2, '0');
  const mm = String(minute % 100).padStart(2, '0');
  return dayjs(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${hh}:${mm}`).unix();
};

const formatTime = (time) => (typeof time === 'number' ? dayjs.unix(time).format('HH:mm') : String(time));

const formatPrice = (v) => (Number.isFinite(v) ? v.toFixed(2) : '--');
const formatSigned = (v, digits = 2) => {
  if (!Number.isFinite(v)) return '--';
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
};
const formatVolume = (shares) => {
  if (!Number.isFinite(shares)) return '--';
  const lots = shares / 100; // 股 → 手
  if (lots >= 1e8) return `${(lots / 1e8).toFixed(2)}亿手`;
  if (lots >= 1e4) return `${(lots / 1e4).toFixed(lots >= 1e6 ? 0 : 1)}万手`;
  return `${lots.toFixed(0)}手`;
};
const formatAmount = (yuan) => (Number.isFinite(yuan) ? `${(yuan / 1e8).toFixed(2)}亿` : '--');

// 交易时段（含集合竞价与收盘缓冲）才轮询，其余时间数据已定型不重复请求
const isInPollingWindow = () => {
  const now = dayjs();
  if (!isTradingDay(now.toDate())) return false;
  const t = now.hour() * 100 + now.minute();
  return t >= 915 && t <= 1505;
};

// 把分时原始数据映射到固定网格，输出：涨跌幅折线 / 均价折线 / 每分钟量能柱（红涨绿跌）+ 实时统计
const buildChartData = (tline) => {
  const rawLine = Array.isArray(tline?.line) ? tline.line : [];
  const date = tline?.date;
  const byMinute = new Map();
  rawLine.forEach((item) => {
    if (item && item.minute != null) {
      // 9:30 前的竞价点并入首格
      const minute = Math.max(930, Number(item.minute));
      byMinute.set(minute, item);
    }
  });

  const firstItem = byMinute.get(930) || byMinute.values().next().value;
  let preclose = Number(tline?.preclose_px);
  if (!Number.isFinite(preclose) || preclose <= 0) {
    preclose = Number(firstItem?.last_px) - Number(firstItem?.change_px);
  }
  if (!Number.isFinite(preclose) || preclose <= 0) preclose = Number(firstItem?.last_px) || 0;

  const line = [];
  const avg = [];
  const volume = [];
  const stats = { open: null, high: -Infinity, low: Infinity, latest: null, changePx: null, changePct: null, amount: 0, volume: 0 };
  let prevPx = preclose || null;
  let maxAbs = 0;

  GRID_MINUTES.forEach((minute) => {
    const time = minuteToTime(date, minute);
    const item = byMinute.get(minute);
    const px = Number(item?.last_px);
    if (!item || !Number.isFinite(px) || px <= 0) {
      line.push({ time });
      avg.push({ time });
      volume.push({ time });
      return;
    }
    const changePct = item.change != null ? Number(item.change) : (preclose > 0 ? (px / preclose - 1) * 100 : 0);
    const changePx = item.change_px != null ? Number(item.change_px) : (preclose > 0 ? px - preclose : 0);
    const avPx = Number(item.av_px);
    const avgChange = avPx > 0 && preclose > 0 ? (avPx / preclose - 1) * 100 : changePct;

    line.push({ time, value: changePct });
    avg.push(avPx > 0 && preclose > 0 ? { time, value: avgChange } : { time });
    volume.push({
      time,
      value: Number(item.business_amount) || 0,
      up: prevPx == null || px >= prevPx,
    });

    if (stats.open == null) stats.open = px;
    stats.high = Math.max(stats.high, px);
    stats.low = Math.min(stats.low, px);
    stats.latest = px;
    stats.changePx = changePx;
    stats.changePct = changePct;
    stats.amount += Number(item.business_balance) || 0;
    stats.volume += Number(item.business_amount) || 0;
    maxAbs = Math.max(maxAbs, Math.abs(changePct), Math.abs(avgChange));
    prevPx = px;
  });

  // 量能柱以图表中线（0%）为基线：红柱向上、绿柱向下，最高柱拉到半个纵轴的 85%
  // （柱子与涨跌幅共用同一纵轴，按比例换算成百分比单位绘制；
  //   纵轴范围是 ±maxAbs*1.15，因此最高柱约占图表高度的 85%/2/1.15 ≈ 37%）
  const maxVol = volume.reduce((m, d) => Math.max(m, d.value || 0), 0);
  const barScale = maxVol > 0 ? (Math.max(maxAbs, 0.1) * 0.85) / maxVol : 0;
  const volumeLookup = new Map();
  const volumeBars = volume.map((d) => {
    if (d.value == null) return { time: d.time };
    volumeLookup.set(d.time, d.value);
    return {
      time: d.time,
      value: d.up ? d.value * barScale : -d.value * barScale,
      color: (d.up ? UP_COLOR : DOWN_COLOR) + 'CC',
    };
  });

  return { date, preclose, line, avg, volume: volumeBars, volumeLookup, stats, maxAbs };
};

const RealtimeIndex = ({ active = true }) => {
  const [selectedCode, setSelectedCode] = useState('sz399006'); // 默认定位创业板指
  // tlineMap: { code: 分时原始数据 }
  const [tlineMap, setTlineMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const containerRef = useRef(null);
  const tooltipRef = useRef(null);
  const chartRef = useRef(null);
  const priceSeriesRef = useRef(null);
  const avgSeriesRef = useRef(null);
  const volumeSeriesRef = useRef(null);
  const zeroSeriesRef = useRef(null);
  const volumeLookupRef = useRef(null);
  const chartDataRef = useRef(null);

  const poll = useCallback(async () => {
    const results = await Promise.all(REALTIME_INDEX_LIST.map(async ({ code }) => {
      try {
        const res = await axios.get(`${API_BASE}/get_stock_tline?code=${code}`);
        return [code, res.data];
      } catch (e) {
        console.error(`获取指数 ${code} 分时数据失败:`, e);
        return [code, null];
      }
    }));
    const next = {};
    let okCount = 0;
    results.forEach(([code, data]) => {
      if (data && Array.isArray(data.line) && data.line.length > 0) {
        next[code] = data;
        okCount += 1;
      }
    });
    setTlineMap((prev) => ({ ...prev, ...next }));
    setLoading(false);
    setError(okCount === 0);
    if (okCount > 0) setUpdatedAt(dayjs().format('HH:mm:ss'));
  }, []);

  // 首次挂载立即拉取；交易时段内每 3s 轮询（拉取完成后再计时，避免请求堆叠）
  useEffect(() => {
    if (!active) return undefined;
    let timer = null;
    // 首次拉取无条件执行（收盘后也能展示当日分时），后续仅交易时段轮询
    const run = async (isFirst) => {
      if (isFirst || isInPollingWindow()) await poll();
      timer = setTimeout(() => run(false), POLL_INTERVAL);
    };
    run(true);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [active, poll, refreshTick]);

  // 3s 轮询涨跌闪光：对比本次与上次轮询的最新价，上涨闪红、下跌闪绿
  // 首次到达只记基线不闪烁；约 1s 后清除标记，保证下一次同方向变化仍能重新触发动画
  const [flashMap, setFlashMap] = useState({});
  const prevPricesRef = useRef({});
  useEffect(() => {
    const next = {};
    REALTIME_INDEX_LIST.forEach(({ code }) => {
      const rawLine = tlineMap[code]?.line || [];
      const price = Number(rawLine[rawLine.length - 1]?.last_px);
      if (!Number.isFinite(price)) return;
      const prev = prevPricesRef.current[code];
      if (Number.isFinite(prev) && price !== prev) {
        next[code] = price > prev ? 'up' : 'down';
      }
      prevPricesRef.current[code] = price;
    });
    if (Object.keys(next).length === 0) return undefined;
    setFlashMap(next);
    const t = setTimeout(() => setFlashMap({}), 1000);
    return () => clearTimeout(t);
  }, [tlineMap]);

  // 指数摘要：最新价 / 涨跌点 / 涨跌幅
  const indexSummaries = useMemo(() => REALTIME_INDEX_LIST.map(({ code, name }) => {
    const rawLine = tlineMap[code]?.line || [];
    const last = rawLine[rawLine.length - 1];
    return {
      code,
      name,
      price: Number(last?.last_px),
      changePct: last?.change != null ? Number(last.change) : NaN,
    };
  }), [tlineMap]);

  const chartData = useMemo(() => (tlineMap[selectedCode] ? buildChartData(tlineMap[selectedCode]) : null), [tlineMap, selectedCode]);
  useEffect(() => {
    chartDataRef.current = chartData;
  }, [chartData]);

  const stats = chartData?.stats;
  const trendCls = stats ? (stats.changePct > 0 ? 'up' : stats.changePct < 0 ? 'down' : 'neutral') : 'neutral';
  const hasData = Boolean(stats && stats.latest != null);

  const applyChartData = useCallback((data) => {
    if (!chartRef.current || !data) return;
    const { line, avg, volume, volumeLookup, maxAbs, stats } = data;
    // 涨跌幅轴以 0 为中心对称（即图表中线），留 15% 上下边距；量能柱不参与纵轴缩放
    const limit = Math.max(0.1, maxAbs * 1.15);
    const rangeProvider = () => ({ priceRange: { minValue: -limit, maxValue: limit } });
    priceSeriesRef.current.applyOptions({
      color: (stats.changePct ?? 0) >= 0 ? UP_COLOR : DOWN_COLOR,
      autoscaleInfoProvider: rangeProvider,
    });
    volumeSeriesRef.current.applyOptions({ autoscaleInfoProvider: () => null });
    volumeLookupRef.current = volumeLookup;
    priceSeriesRef.current.setData(line);
    avgSeriesRef.current.setData(avg);
    volumeSeriesRef.current.setData(volume);
    zeroSeriesRef.current.setData([{ time: line[0].time, value: 0 }, { time: line[line.length - 1].time, value: 0 }]);
  }, []);

  // 图表只创建一次，数据更新走 setData
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#64748b',
        fontSize: 11,
        fontFamily: MONO_FONT,
      },
      width: container.clientWidth || 800,
      height: container.clientHeight || 400,
      grid: {
        vertLines: { color: 'rgba(157, 176, 207, 0.14)', style: LineStyle.Dotted },
        horzLines: { color: 'rgba(157, 176, 207, 0.14)', style: LineStyle.Dotted },
      },
      timeScale: {
        borderColor: 'rgba(18, 33, 58, 0.1)',
        timeVisible: true,
        secondsVisible: false,
        fixLeftEdge: true,
        fixRightEdge: true,
        rightOffset: 0,
        tickMarkFormatter: formatTime,
      },
      rightPriceScale: {
        borderColor: 'rgba(18, 33, 58, 0.1)',
        scaleMargins: { top: 0.08, bottom: 0.08 },
      },
      crosshair: {
        mode: 0,
        vertLine: { width: 1, color: '#94a3b8', style: LineStyle.Dashed, labelBackgroundColor: '#1e293b' },
        horzLine: { width: 1, color: '#94a3b8', style: LineStyle.Dashed, labelBackgroundColor: '#1e293b' },
      },
      handleScroll: false,
      handleScale: false,
    });
    chartRef.current = chart;

    // 量能柱：与涨跌幅共用右侧纵轴，以 0%（图表中线）为基线，红柱向上、绿柱向下
    volumeSeriesRef.current = chart.addHistogramSeries({
      base: 0,
      lastValueVisible: false,
      priceLineVisible: false,
      priceFormat: { type: 'custom', formatter: (v) => formatSigned(v) },
    });

    // 均价线（黄）
    avgSeriesRef.current = chart.addLineSeries({
      color: AVG_COLOR,
      lineWidth: 1,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      priceFormat: { type: 'custom', formatter: (v) => formatSigned(v) },
    });

    // 涨跌幅折线
    priceSeriesRef.current = chart.addLineSeries({
      lineWidth: 2,
      lastValueVisible: true,
      priceLineVisible: false,
      priceFormat: { type: 'custom', formatter: (v) => formatSigned(v) },
    });

    // 0% 基准虚线
    zeroSeriesRef.current = chart.addLineSeries({
      color: '#b6c2d6',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    });

    const tooltip = tooltipRef.current;
    const TOOLTIP_MARGIN = 15;
    chart.subscribeCrosshairMove((param) => {
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (
        !param.point || !param.time
        || param.point.x < 0 || param.point.x > cw
        || param.point.y < 0 || param.point.y > ch
      ) {
        tooltip.style.display = 'none';
        return;
      }
      const price = param.seriesData.get(priceSeriesRef.current)?.value;
      const avgValue = param.seriesData.get(avgSeriesRef.current)?.value;
      const vol = volumeLookupRef.current?.get(param.time);
      if (price == null) {
        tooltip.style.display = 'none';
        return;
      }
      const pctCls = price > 0 ? 'up' : price < 0 ? 'down' : 'neutral';
      const color = price > 0 ? '#cf1322' : price < 0 ? '#389e0d' : '#64748b';
      tooltip.innerHTML = `
        <div class="ri-tooltip-header">${formatTime(param.time)}</div>
        <div class="ri-tooltip-item"><span class="ri-tooltip-name">涨跌幅</span><span class="ri-tooltip-value ${pctCls}">${formatSigned(price)}%</span></div>
        <div class="ri-tooltip-item"><span class="ri-tooltip-name">均价涨幅</span><span class="ri-tooltip-value">${avgValue == null ? '--' : `${formatSigned(avgValue)}%`}</span></div>
        <div class="ri-tooltip-item"><span class="ri-tooltip-name">分钟成交</span><span class="ri-tooltip-value" style="color:${color}">${formatVolume(vol)}</span></div>
      `;
      tooltip.style.display = 'block';
      const tw = tooltip.offsetWidth;
      const th = tooltip.offsetHeight;
      let left = param.point.x + TOOLTIP_MARGIN + tw > cw ? param.point.x - TOOLTIP_MARGIN - tw : param.point.x + TOOLTIP_MARGIN;
      if (left < 0) left = 4;
      let top = param.point.y - th / 2;
      if (top < 4) top = 4;
      if (top + th > ch - 4) top = ch - th - 4;
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    });

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry && entry.width > 0 && entry.height > 0) {
        chart.applyOptions({ width: entry.width, height: entry.height });
      }
    });
    resizeObserver.observe(container);

    applyChartData(chartDataRef.current);
    chart.timeScale().fitContent();

    return () => {
      resizeObserver.disconnect();
      try { chart.remove(); } catch { /* noop */ }
      chartRef.current = null;
    };
  }, [applyChartData, hasData]);
  // 数据轮询更新后仅刷新各序列，不重建图表
  useEffect(() => {
    applyChartData(chartData);
  }, [chartData, applyChartData]);

  return (
    <div className="realtime-index">
      <div className="realtime-index-body">
        <div className="ri-index-list">
          <div className="ri-panel-header">
            <span className="ri-panel-title">指数列表</span>
            <span className="ri-panel-sub">3s 刷新</span>
          </div>
          <div className="ri-index-items">
            {indexSummaries.map((item) => {
              const cls = item.changePct > 0 ? 'up' : item.changePct < 0 ? 'down' : 'neutral';
              const flash = flashMap[item.code];
              return (
                <div
                  key={item.code}
                  className={`ri-index-item ${cls} ${item.code === selectedCode ? 'active' : ''}${flash ? ` flash-${flash}` : ''}`}
                  onClick={() => setSelectedCode(item.code)}
                >
                  <div className="ri-index-left">
                    <div className="ri-index-name">{item.name}</div>
                    <div className="ri-index-code">{item.code.replace(/^(sh|sz)/, '')}</div>
                  </div>
                  <div className="ri-index-right">
                    <div className="ri-index-pct">{formatSigned(item.changePct)}%</div>
                    <div className="ri-index-price">{formatPrice(item.price)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="ri-chart-section">
          <div className="ri-panel-header">
            <span className="ri-panel-title">
              {REALTIME_INDEX_LIST.find((i) => i.code === selectedCode)?.name}
            </span>
            <span className="ri-panel-sub">
              {updatedAt ? `更新 ${updatedAt}` : ''}
              <ReloadOutlined className="ri-refresh-icon" onClick={() => setRefreshTick((t) => t + 1)} />
            </span>
          </div>

          {hasData ? (
            <div className="ri-quote">
              <div className="ri-quote-main">
                <span className={`ri-quote-price ${trendCls}`}>{formatPrice(stats.latest)}</span>
                <span className={`ri-quote-change ${trendCls}`}>
                  <span>{formatSigned(stats.changePx)}</span>
                  <span>{formatSigned(stats.changePct)}%</span>
                </span>
              </div>
              <div className="ri-quote-grid">
                <span className="ri-quote-item"><span className="ri-quote-label">高</span>{formatPrice(stats.high)}</span>
                <span className="ri-quote-item"><span className="ri-quote-label">开</span>{formatPrice(stats.open)}</span>
                <span className="ri-quote-item"><span className="ri-quote-label">量</span>{formatVolume(stats.volume)}</span>
                <span className="ri-quote-item"><span className="ri-quote-label">低</span>{formatPrice(stats.low)}</span>
                <span className="ri-quote-item"><span className="ri-quote-label">昨收</span>{formatPrice(chartData.preclose)}</span>
                <span className="ri-quote-item"><span className="ri-quote-label">额</span>{formatAmount(stats.amount)}</span>
              </div>
            </div>
          ) : null}

          <div className="ri-chart-wrapper">
            {hasData ? (
              <div ref={containerRef} className="ri-chart-container" />
            ) : (
              <div className="ri-chart-placeholder" />
            )}
            {loading ? (
              <div className="chart-overlay">
                <Spin />
                <div className="loading-text">加载指数分时数据...</div>
              </div>
            ) : null}
            {!loading && !hasData && (
              <div className="chart-overlay error-overlay">
                <div className="error-text">{error ? '获取指数数据失败，请检查后端服务' : '暂无分时数据'}</div>
                <Button size="small" icon={<ReloadOutlined />} onClick={() => { setLoading(true); setRefreshTick((t) => t + 1); }}>
                  重试
                </Button>
              </div>
            )}
            <div ref={tooltipRef} className="ri-tooltip" />
          </div>
        </div>
      </div>
    </div>
  );
};

export default RealtimeIndex;
