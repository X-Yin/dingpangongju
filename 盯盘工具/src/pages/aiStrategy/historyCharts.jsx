import { useEffect, useRef } from 'react';
import { createChart, ColorType, LineStyle } from 'lightweight-charts';

const dateToTimeStr = (date) => {
  const s = String(date ?? '').replace(/\D/g, '');
  if (s.length < 8) return '';
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
};

const minuteToTimestamp = (date, minute) => {
  const s = String(date ?? '').replace(/\D/g, '');
  if (s.length < 8) return null;
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(4, 6));
  const day = Number(s.slice(6, 8));
  const m = Number(minute);
  if (!Number.isFinite(m)) return null;
  const hh = Math.floor(m / 100);
  const mm = m % 100;
  const ts = new Date(year, month - 1, day, hh, mm).getTime();
  return Number.isFinite(ts) ? Math.floor(ts / 1000) : null;
};

const buildAllSessionTimestamps = (date) => {
  const s = String(date ?? '').replace(/\D/g, '');
  if (s.length < 8) return [];
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(4, 6));
  const day = Number(s.slice(6, 8));
  const out = [];
  const pushRange = (startH, startM, endH, endM) => {
    let cur = new Date(year, month - 1, day, startH, startM, 0, 0);
    const end = new Date(year, month - 1, day, endH, endM, 0, 0);
    while (cur.getTime() <= end.getTime()) {
      out.push(Math.floor(cur.getTime() / 1000));
      cur = new Date(cur.getTime() + 60 * 1000);
    }
  };
  pushRange(9, 30, 11, 30);
  pushRange(13, 0, 15, 0);
  return out;
};

export const HistoryKLineChart = ({ title, data = [], markDate, onDateClick, height = 300 }) => {
  const containerRef = useRef(null);
  const onDateClickRef = useRef(onDateClick);

  useEffect(() => {
    onDateClickRef.current = onDateClick;
  }, [onDateClick]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !Array.isArray(data) || data.length === 0) return undefined;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#64748b',
        fontSize: 11,
      },
      width: el.clientWidth || 600,
      height,
      grid: {
        vertLines: { color: '#f1f5f9' },
        horzLines: { color: '#f1f5f9' },
      },
      rightPriceScale: { borderColor: '#e2e8f0' },
      timeScale: {
        borderColor: '#e2e8f0',
        timeVisible: false,
        secondsVisible: false,
        tickMarkFormatter: (time) => {
          if (typeof time === 'string') {
            const parts = time.split('-');
            return `${parts[1]}/${parts[2]}`;
          }
          return time;
        },
      },
      handleScroll: false,
      handleScale: false,
    });

    const candlestick = chart.addCandlestickSeries({
      upColor: '#f5222d',
      downColor: '#52c41a',
      borderVisible: false,
      wickUpColor: '#f5222d',
      wickDownColor: '#52c41a',
    });

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
    });
    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.84, bottom: 0 },
    });

    const ma5Series = chart.addLineSeries({ color: '#ff9800', lineWidth: 1, lastValueVisible: false, priceLineVisible: false });
    const ma10Series = chart.addLineSeries({ color: '#2196f3', lineWidth: 1, lastValueVisible: false, priceLineVisible: false });
    const ma20Series = chart.addLineSeries({ color: '#9c27b0', lineWidth: 1, lastValueVisible: false, priceLineVisible: false });

    const sorted = [...data]
      .filter((r) => r && r.date != null)
      .sort((a, b) => Number(a.date) - Number(b.date));

    const klineData = [];
    const volumeData = [];
    const ma5Data = [];
    const ma10Data = [];
    const ma20Data = [];

    sorted.forEach((r) => {
      const time = dateToTimeStr(r.date);
      if (!time) return;
      const open = Number(r.open);
      const high = Number(r.high);
      const low = Number(r.low);
      const close = Number(r.close);
      if (![open, high, low, close].every(Number.isFinite)) return;
      klineData.push({ time, open, high, low, close });
      const chg = Number(r.change);
      const volColor = Number.isFinite(chg)
        ? (chg > 0 ? 'rgba(245, 34, 45, 0.45)' : chg < 0 ? 'rgba(82, 196, 26, 0.45)' : 'rgba(148, 163, 184, 0.45)')
        : (close >= open ? 'rgba(245, 34, 45, 0.45)' : 'rgba(82, 196, 26, 0.45)');
      volumeData.push({ time, value: Number(r.amount) || 0, color: volColor });
      if (Number.isFinite(Number(r.ma5))) ma5Data.push({ time, value: Number(r.ma5) });
      if (Number.isFinite(Number(r.ma10))) ma10Data.push({ time, value: Number(r.ma10) });
      if (Number.isFinite(Number(r.ma20))) ma20Data.push({ time, value: Number(r.ma20) });
    });

    candlestick.setData(klineData);
    volumeSeries.setData(volumeData);
    ma5Series.setData(ma5Data);
    ma10Series.setData(ma10Data);
    ma20Series.setData(ma20Data);

    const markTime = dateToTimeStr(markDate);
    if (markTime && klineData.some((d) => d.time === markTime)) {
      candlestick.setMarkers([
        {
          time: markTime,
          position: 'aboveBar',
          color: '#722ed1',
          shape: 'arrowDown',
          text: `相似日 ${markTime}`,
        },
      ]);
    }

    chart.timeScale().fitContent();

    const handleClick = (param) => {
      const time = param?.time;
      if (!time) return;
      if (typeof time === 'string') {
        const digits = time.replace(/\D/g, '');
        if (digits.length === 8) onDateClickRef.current?.(digits);
      } else if (typeof time === 'object' && time.year) {
        const y = String(time.year);
        const m = String(time.month).padStart(2, '0');
        const d = String(time.day).padStart(2, '0');
        onDateClickRef.current?.(`${y}${m}${d}`);
      }
    };
    chart.subscribeClick(handleClick);

    const handleResize = () => {
      if (!containerRef.current) return;
      chart.applyOptions({ width: containerRef.current.clientWidth || 600 });
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, [data, markDate, height]);

  return (
    <div className="as-chart-box">
      {title && <div className="as-chart-title">{title}</div>}
      <div ref={containerRef} className="as-chart-canvas" style={{ height }} />
    </div>
  );
};

export const HistoryIntradayChart = ({ title, date, series = [], height = 260 }) => {
  const containerRef = useRef(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !Array.isArray(series) || series.length === 0) return undefined;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#64748b',
        fontSize: 11,
      },
      width: el.clientWidth || 600,
      height,
      grid: {
        vertLines: { color: '#f1f5f9', style: LineStyle.Dotted },
        horzLines: { color: '#f1f5f9', style: LineStyle.Dotted },
      },
      rightPriceScale: {
        borderColor: '#e2e8f0',
        autoScale: true,
        priceFormat: {
          type: 'custom',
          minMove: 0.01,
          formatter: (value) => `${value >= 0 ? '+' : ''}${Number(value).toFixed(2)}%`,
        },
      },
      timeScale: {
        borderColor: '#e2e8f0',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time) => {
          if (typeof time === 'number') {
            const d = new Date(time * 1000);
            return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          }
          return time;
        },
      },
      localization: {
        locale: 'zh-CN',
        timeFormatter: (time) => {
          if (typeof time === 'number') {
            const d = new Date(time * 1000);
            return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          }
          return time;
        },
      },
      handleScroll: false,
      handleScale: false,
      crosshair: {
        mode: 0,
        vertLine: { color: '#94a3b8', style: LineStyle.Dashed },
        horzLine: { color: '#94a3b8', style: LineStyle.Dashed },
      },
    });

    const areaSeries = chart.addAreaSeries({
      lineColor: '#1677ff',
      topColor: 'rgba(22, 119, 255, 0.22)',
      bottomColor: 'rgba(22, 119, 255, 0.01)',
      lineWidth: 2,
      priceLineVisible: false,
      priceFormat: {
        type: 'custom',
        minMove: 0.01,
        formatter: (value) => `${value >= 0 ? '+' : ''}${Number(value).toFixed(2)}%`,
      },
    });

    areaSeries.createPriceLine({
      price: 0,
      color: '#94a3b8',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: false,
      title: '',
    });

    const dummySeries = chart.addLineSeries({
      color: 'transparent',
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    const allTimes = buildAllSessionTimestamps(date);
    if (allTimes.length > 0) {
      dummySeries.setData(allTimes.map((t) => ({ time: t, value: 0 })));
    }

    const map = new Map();
    series.forEach((p) => {
      if (!p || p.t == null || p.v == null) return;
      const value = Number(p.v);
      if (!Number.isFinite(value)) return;
      const ts = minuteToTimestamp(date, p.t);
      if (ts == null) return;
      map.set(ts, { time: ts, value });
    });
    const lineData = [...map.values()].sort((a, b) => a.time - b.time);
    areaSeries.setData(lineData);
    chart.timeScale().fitContent();

    const handleResize = () => {
      if (!containerRef.current) return;
      chart.applyOptions({ width: containerRef.current.clientWidth || 600 });
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, [date, series, height]);

  return (
    <div className="as-chart-box">
      {title && <div className="as-chart-title">{title}</div>}
      <div ref={containerRef} className="as-chart-canvas" style={{ height }} />
    </div>
  );
};
