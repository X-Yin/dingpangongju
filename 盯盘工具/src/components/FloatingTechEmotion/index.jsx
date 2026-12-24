import { useState, useEffect, useRef, useMemo, memo } from 'react';
import { ArrowUpOutlined, ArrowDownOutlined, ReloadOutlined } from '@ant-design/icons';
import { useLocation } from 'react-router-dom';
import { Modal } from 'antd';
import { createChart, ColorType } from 'lightweight-charts';
import axios from 'axios';
import dayjs from 'dayjs';
import { isAfterMarketClose, isTradingDay } from '../../utils/tradingDay';
import { local_ip } from '../../constant';
import { replayTechEmotionStore } from '../../utils/replayTechEmotion';
import './index.scss';

// 是否已收盘（统一来自 utils/tradingDay，非交易日视为已收盘，交易日 9:15 前或 14:59 及以后）

const CHART_DAYS = 60;

const formatChartDate = (dateStr) => `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;

// 周期判定：
//   B 全面高潮期：今日 > 20
//   D 全面退潮期：今日 < -20
//   A 震荡修复期 / C 分化上涨期：今日处于 (-20, 20)，向前找最近一次 >20 或 <-20 的交易日，
//     最近一次为 B(>20) → C；最近一次为 D(<-20) → A（连续多日在区间内则延续同一周期）
const getCycle = (series) => {
  if (!series || series.length === 0) return null;
  const today = series[series.length - 1].value;
  if (today > 20) return { code: 'B', name: '全面高潮期' };
  if (today < -20) return { code: 'D', name: '全面退潮期' };
  for (let i = series.length - 2; i >= 0; i--) {
    const value = series[i].value;
    if (value > 20) return { code: 'C', name: '分化上涨期' };
    if (value < -20) return { code: 'A', name: '震荡修复期' };
  }
  return null;
};

const FloatingTechEmotion = () => {
  const location = useLocation();
  const isReplayMode = location.pathname === '/training_camp';
  const [currentValue, setCurrentValue] = useState(null);
  const [prevValue, setPrevValue] = useState(null);
  const prevValueRef = useRef(null);
  const [jxhcChange, setJxhcChange] = useState(null);
  const [refreshLoading, setRefreshLoading] = useState(false);
  const [dailyHistory, setDailyHistory] = useState([]);
  const [chartModalOpen, setChartModalOpen] = useState(false);
  const chartContainerRef = useRef(null);

  const fetchTechEmotion = async () => {
    try {
      const res = await axios.get(`/latest_tech_emotion`);
      const val = res.data.value;
      if (val !== null && val !== undefined) {
        prevValueRef.current = currentValue;
        setPrevValue(prevValueRef.current);
        setCurrentValue(val);
      }
    } catch (err) {
      console.error('Fetch tech emotion failed:', err);
    }
  };

  const fetchDailyHistory = async () => {
    try {
      const res = await axios.get(`/tech_emotion_daily_history`);
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      setDailyHistory(list);
    } catch (err) {
      console.error('Fetch tech emotion history failed:', err);
    }
  };

  const handleRefresh = async () => {
    setRefreshLoading(true);
    try {
      const res = await axios.post(`/update_emotion_data`);
      setCurrentValue(res.data.data);

      // 刷新后检查当日分时是否达到冰点（<= -39），若是则标记 hasIce
      try {
        const intraRes = await axios.get(`/tech_emotion_intraday`);
        const today = dayjs().format('YYYYMMDD');
        const todayData = intraRes.data?.data?.[today] || [];
        const hasIce = todayData.some(item =>
          item.value !== null && item.value !== undefined && !isNaN(item.value) && Number(item.value) <= -39
        );
        if (hasIce) {
          await axios.post(`/mark_tech_index_ice`);
        }
      } catch (e) {
        console.error('刷新后检查冰点失败:', e);
      }
      fetchDailyHistory();
    } catch (err) {
      console.error('Refresh tech emotion failed:', err);
    } finally {
      setRefreshLoading(false);
    }
  };

  useEffect(() => {
    fetchDailyHistory();

    if (isReplayMode) {
      const unsubscribe = replayTechEmotionStore.subscribe((val, prev) => {
        setCurrentValue(val);
        setPrevValue(prev);
      });
      const { value, prev } = replayTechEmotionStore.get();
      setCurrentValue(value);
      setPrevValue(prev);
      return () => {
        unsubscribe();
      };
    }

    fetchTechEmotion();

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

    schedulePoll(fetchTechEmotion, 10000);

    return () => {
      timers.forEach(clearTimeout);
    };
  }, [isReplayMode]);

  // 日线序列：以历史日线为底，用当前实时值覆盖/补齐当日数据点
  const dailySeries = useMemo(() => {
    const base = (dailyHistory || [])
      .filter(item => item && item.date != null && item.changeSumResult != null && !Number.isNaN(Number(item.changeSumResult)))
      .map(item => ({ date: String(item.date), value: Number(item.changeSumResult) }))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (isReplayMode || currentValue == null || Number.isNaN(Number(currentValue))) return base;

    const todayStr = dayjs().format('YYYYMMDD');
    const liveValue = Number(currentValue);
    const lastDate = base.length > 0 ? base[base.length - 1].date : '';

    if (lastDate === todayStr) {
      return [...base.slice(0, -1), { date: todayStr, value: liveValue }];
    }

    const now = dayjs();
    const afterAuctionStart = now.hour() * 60 + now.minute() >= 9 * 60 + 15;
    if (isTradingDay(now.toDate()) && afterAuctionStart && todayStr > lastDate) {
      return [...base, { date: todayStr, value: liveValue }];
    }
    return base;
  }, [dailyHistory, currentValue, isReplayMode]);

  const cycle = useMemo(() => getCycle(dailySeries), [dailySeries]);

  // 近 60 日折线图
  useEffect(() => {
    if (!chartModalOpen) return;
    const container = chartContainerRef.current;
    if (!container || dailySeries.length === 0) return;

    container.querySelectorAll('.fte-chart-tooltip').forEach(el => el.remove());

    const points = dailySeries.slice(-CHART_DAYS).map(item => ({
      time: formatChartDate(item.date),
      value: item.value,
    }));

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#333',
        fontSize: 12,
      },
      width: container.clientWidth || 720,
      height: 360,
      grid: {
        vertLines: { color: '#f0f0f0' },
        horzLines: { color: '#f0f0f0' },
      },
      timeScale: {
        borderColor: '#D1D4DC',
        fixLeftEdge: true,
        fixRightEdge: true,
        tickMarkFormatter: (time) => dayjs(time).format('MM-DD'),
      },
      rightPriceScale: {
        borderColor: '#D1D4DC',
        autoScale: true,
      },
      localization: {
        timeFormatter: (time) => dayjs(time).format('YYYY-MM-DD'),
      },
      handleScroll: false,
      handleScale: false,
    });

    const lineSeries = chart.addLineSeries({
      color: '#722ed1',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });
    lineSeries.setData(points);

    lineSeries.createPriceLine({ price: 0, color: '#ff4d4f', lineWidth: 1, lineStyle: 2, axisLabelVisible: true });
    lineSeries.createPriceLine({ price: 20, color: '#fa8c16', lineWidth: 1, lineStyle: 2, axisLabelVisible: true });
    lineSeries.createPriceLine({ price: -20, color: '#52c41a', lineWidth: 1, lineStyle: 2, axisLabelVisible: true });

    const tooltip = document.createElement('div');
    tooltip.className = 'fte-chart-tooltip';
    container.appendChild(tooltip);

    chart.subscribeCrosshairMove((param) => {
      if (
        param.point === undefined ||
        !param.time ||
        param.point.x < 0 ||
        param.point.y < 0 ||
        param.point.x > container.clientWidth ||
        param.point.y > container.clientHeight
      ) {
        tooltip.style.display = 'none';
        return;
      }
      const point = points.find(item => item.time === param.time);
      if (!point) {
        tooltip.style.display = 'none';
        return;
      }
      tooltip.style.display = 'block';
      tooltip.innerHTML = `
        <div class="fte-chart-tooltip-date">${dayjs(point.time).format('YYYY-MM-DD')}</div>
        <div class="fte-chart-tooltip-row">
          <span>科技情绪指数</span>
          <strong style="color:${point.value >= 0 ? '#f5222d' : '#52c41a'}">${point.value.toFixed(2)}</strong>
        </div>
      `;
      let x = param.point.x + 14;
      if (x + tooltip.offsetWidth > container.clientWidth - 8) {
        x = param.point.x - tooltip.offsetWidth - 14;
      }
      let y = param.point.y + 14;
      if (y + tooltip.offsetHeight > container.clientHeight - 8) {
        y = param.point.y - tooltip.offsetHeight - 14;
      }
      tooltip.style.left = `${Math.max(8, x)}px`;
      tooltip.style.top = `${Math.max(8, y)}px`;
    });

    chart.timeScale().fitContent();

    const handleResize = () => {
      if (chartContainerRef.current && chartContainerRef.current.clientWidth > 0) {
        chart.applyOptions({ width: chartContainerRef.current.clientWidth });
      }
    };
    window.addEventListener('resize', handleResize);
    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      if (resizeObserver) resizeObserver.disconnect();
      chart.remove();
      tooltip.remove();
    };
  }, [chartModalOpen, dailySeries]);

  const isPositive = currentValue !== null && currentValue > 0;
  const isNegative = currentValue !== null && currentValue < 0;
  const isUp = prevValue !== null && currentValue !== null && currentValue > prevValue;
  const isDown = prevValue !== null && currentValue !== null && currentValue < prevValue;

  const displayValue = currentValue !== null ? currentValue.toFixed(2) : '--';
  const jxhcDisplayValue = jxhcChange !== null ? jxhcChange.toFixed(2) : '--';
  const showJxhcAlert = jxhcChange !== null && jxhcChange < -2;

  const handleClick = () => {
    setChartModalOpen(true);
    fetchDailyHistory();
  };

  return (
    <>
      <div className="floating-tech-emotion" onClick={handleClick} style={{ bottom: isReplayMode ? '100px' : '20px' }}>
        <div className="fte-header">
          <div className="fte-title-row">
            <div className="fte-title-left">
              <span className="fte-badge" />
              <span className="fte-title">科技情绪指数{isReplayMode ? '（回放）' : ''}</span>
            </div>
            {!isReplayMode && (
              <button
                className="fte-refresh-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  handleRefresh();
                }}
              >
                <ReloadOutlined style={{ fontSize: 14 }} spin={refreshLoading} />
              </button>
            )}
          </div>
          <div className="fte-value-container">
            <span className={`fte-value ${isPositive ? 'positive' : isNegative ? 'negative' : ''}`}>
              {displayValue}
            </span>
            {isUp && <ArrowUpOutlined style={{ color: '#f5222d', fontSize: 14 }} />}
            {isDown && <ArrowDownOutlined style={{ color: '#52c41a', fontSize: 14 }} />}
            {cycle && (
              <span className={`fte-cycle-label fte-cycle-${cycle.code.toLowerCase()}`}>{cycle.name}</span>
            )}
          </div>
        </div>
      </div>

      <Modal
        title={`科技情绪指数 · 近 ${CHART_DAYS} 日`}
        open={chartModalOpen}
        onCancel={() => setChartModalOpen(false)}
        width={760}
        centered
        footer={null}
        className="fte-chart-modal"
      >
        <div className="fte-chart-modal-body">
          <div className="fte-chart-container" ref={chartContainerRef}>
            {dailySeries.length === 0 && <div className="fte-chart-empty">暂无数据</div>}
          </div>
          <div className="fte-chart-legend">
            <span><i className="fte-legend-line" />科技情绪指数</span>
            <span><i className="fte-legend-dash fte-legend-dash--zero" />0 轴</span>
            <span><i className="fte-legend-dash fte-legend-dash--high" />20（高潮阈值）</span>
            <span><i className="fte-legend-dash fte-legend-dash--low" />-20（退潮阈值）</span>
          </div>
        </div>
      </Modal>
    </>
  );
};

export default memo(FloatingTechEmotion);
