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
  // 情绪预判（techEmotionPredict）：每次打开弹窗自动重新计算
  const [prediction, setPrediction] = useState(null);
  const [predLoading, setPredLoading] = useState(false);
  const [predError, setPredError] = useState(null);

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

  // 情绪预判模块（数据来自 /tech_emotion_predict，每次打开弹窗实时计算）
  const PREDICT_MODE_LABELS = { auction: '竞价模式', intraday: '盘中模式', afterClose: '次日预判' };
  const PATTERN_ORDER = ['高举高打', '高开低走', '冲高回落', '探底回升', '开盘诱多全天回落尾盘翘尾'];
  const pctText = (v) => `${Math.round(Number(v) * 100)}%`;
  const signedText = (v) => (v > 0 ? `+${v}` : `${v}`);

  const renderCycleChip = (cycleItem, tag) => (
    cycleItem ? (
      <span key={tag} className={`fte-predict-cycle-chip fte-predict-cycle-${(cycleItem.code || '').toLowerCase()}`}>
        {tag}{cycleItem.name} {pctText(cycleItem.probability)}
      </span>
    ) : null
  );

  const renderPatternBars = (probabilities) => (
    <div className="fte-predict-patterns">
      {PATTERN_ORDER.map((name) => {
        const p = probabilities?.[name] || 0;
        return (
          <div key={name} className="fte-predict-pattern-row">
            <span className="fte-predict-pattern-name">{name}</span>
            <div className="fte-predict-pattern-bar-wrap">
              <div className="fte-predict-pattern-bar" style={{ width: `${Math.min(100, Number(p) * 100)}%` }} />
            </div>
            <span className="fte-predict-pattern-pct">{pctText(p)}</span>
          </div>
        );
      })}
    </div>
  );

  const renderPredictionModule = () => {
    const isAfterClose = prediction?.mode === 'afterClose';
    const pred = isAfterClose ? prediction?.nextDay : prediction;
    return (
      <div className="fte-predict">
        <div className="fte-predict-header">
          <span className="fte-predict-title">情绪预判</span>
          {prediction?.mode && (
            <span className={`fte-predict-mode fte-predict-mode-${prediction.mode}`}>
              {PREDICT_MODE_LABELS[prediction.mode] || prediction.mode}
            </span>
          )}
          {prediction?.asOf && <span className="fte-predict-time">{`${String(prediction.asOf).slice(0, 2)}:${String(prediction.asOf).slice(2)}`}</span>}
          <button
            className="fte-predict-refresh"
            onClick={(e) => { e.stopPropagation(); fetchPrediction(); }}
            title="重新预测计算"
          >
            <ReloadOutlined style={{ fontSize: 12 }} spin={predLoading} />
          </button>
        </div>

        {predLoading && !prediction && <div className="fte-predict-loading">预测计算中…</div>}
        {predError && <div className="fte-predict-error">{predError}</div>}

        {!predLoading && prediction && pred && (
          <div className="fte-predict-body">
            <div className="fte-predict-main">
              <div className="fte-predict-point">
                <span className={`fte-predict-point-value ${pred.prediction.point > 0 ? 'positive' : pred.prediction.point < 0 ? 'negative' : ''}`}>
                  {signedText(pred.prediction.point)}
                </span>
                <span className="fte-predict-point-label">
                  {isAfterClose ? '次日科技情绪指数预判' : '今日收盘科技情绪指数预判'}
                </span>
              </div>
              <div className="fte-predict-meta">
                <div className="fte-predict-interval">
                  80% 区间 {signedText(pred.prediction.interval.p10)} ~ {signedText(pred.prediction.interval.p90)}
                  <span className="fte-predict-mae">（历史平均误差约 {pred.prediction.modelMae}）</span>
                </div>
                <div className="fte-predict-conf-row">
                  <span className={`fte-predict-conf fte-predict-conf-${pred.prediction.confidence?.level || 'none'}`}>
                    可信度：{pred.prediction.confidence?.label || '--'}
                  </span>
                  {typeof pred.prediction.upProbability === 'number' && (
                    <span className="fte-predict-up">收在 0 上方概率 {pctText(pred.prediction.upProbability)}</span>
                  )}
                </div>
                <div className="fte-predict-cycle-row">
                  {renderCycleChip(pred.cycle?.primary, '主判 ')}
                  {renderCycleChip(pred.cycle?.alternative, '备判 ')}
                </div>
              </div>
            </div>

            <div className="fte-predict-section-title">走势形态预判（主判「{pred.pattern?.primary?.name}」 {pctText(pred.pattern?.primary?.probability || 0)}）</div>
            {renderPatternBars(pred.pattern?.probabilities)}

            {!isAfterClose && pred.conditional && (
              <div className="fte-predict-conditional">
                历史同类情形「{pred.conditional.condition}」共 {pred.conditional.n} 次：收盘情绪均值 {signedText(pred.conditional.mean)}，
                收在退潮区（&lt;-20）的比例 {pctText(pred.conditional.belowMinus20)}，收在高潮区（&gt;20）的比例 {pctText(pred.conditional.above20)}
              </div>
            )}

            {isAfterClose && Array.isArray(prediction.techOpenScenarios) && prediction.techOpenScenarios.length > 0 && (
              <>
                <div className="fte-predict-section-title">次日科技板块开盘强弱对照（今日情绪状态下，历史同类情形的收盘分布）</div>
                <div className="fte-predict-scenarios">
                  {prediction.techOpenScenarios.map((s) => (
                    <div key={s.techOpenPct} className="fte-predict-scenario-row">
                      <span className="fte-predict-scenario-gap">{s.techOpenPct < 0 ? `低开${Math.abs(s.techOpenPct)}%` : s.techOpenPct > 0 ? `高开${s.techOpenPct}%` : '平开'}</span>
                      <span className={`fte-predict-scenario-emo ${s.mean > 0 ? 'positive' : s.mean < 0 ? 'negative' : ''}`}>{signedText(s.mean)}</span>
                      <span className="fte-predict-scenario-pattern">历史 {s.n} 次 · 退潮区 {pctText(s.belowMinus20)} · 高潮区 {pctText(s.above20)}</span>
                      <span className={`fte-predict-cycle-label fte-cycle-${(s.cycle?.primary?.code || '').toLowerCase()}`}>{s.cycle?.primary?.name} {pctText(s.cycle?.primary?.probability)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {isAfterClose && Array.isArray(prediction.auctionScenarios) && prediction.auctionScenarios.length > 0 && (
              <>
                <div className="fte-predict-section-title">次日竞价情景推演</div>
                <div className="fte-predict-scenarios">
                  {prediction.auctionScenarios.map((s) => (
                    <div key={s.label} className="fte-predict-scenario-row">
                      <span className="fte-predict-scenario-gap">{s.label}</span>
                      <span className={`fte-predict-scenario-emo ${s.emotion > 0 ? 'positive' : s.emotion < 0 ? 'negative' : ''}`}>{signedText(s.emotion)}</span>
                      <span className={`fte-predict-cycle-label fte-cycle-${(s.cycle?.primary?.code || '').toLowerCase()}`}>{s.cycle?.primary?.name} {pctText(s.cycle?.primary?.probability)}</span>
                      <span className="fte-predict-scenario-pattern">{s.pattern?.primary?.name} {pctText(s.pattern?.primary?.probability)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {Array.isArray(pred.drivers) && pred.drivers.length > 0 && (
              <ul className="fte-predict-drivers">
                {pred.drivers.map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    );
  };


  const fetchPrediction = async () => {
    setPredLoading(true);
    setPredError(null);
    try {
      const res = await axios.get(`/tech_emotion_predict`);
      // 防御：代理异常时 vite 可能返回 index.html（字符串）而非 JSON，直接判错避免渲染崩溃
      const data = res.data;
      if (!data || typeof data !== 'object' || !data.mode || !data.prediction && !data.nextDay) {
        throw new Error('预判接口返回格式异常');
      }
      setPrediction(data);
    } catch (err) {
      console.error('Fetch tech emotion prediction failed:', err);
      setPredError(err?.response?.data?.message || '预判计算失败');
    } finally {
      setPredLoading(false);
    }
  };

  const handleClick = () => {
    setChartModalOpen(true);
    fetchDailyHistory();
    fetchPrediction();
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
          {renderPredictionModule()}
        </div>
      </Modal>
    </>
  );
};

export default memo(FloatingTechEmotion);
