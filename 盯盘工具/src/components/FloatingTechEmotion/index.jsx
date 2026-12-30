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
import TrendDetailModal from './TrendDetailModal';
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
  // 「最可能走势」图
  const trendContainerRef = useRef(null);
  // 走势预演口径：turning=拐点情景（拐点状态下默认），pattern=主判形态
  const [trendMode, setTrendMode] = useState('turning');
  // 点击参考日期打开的详情弹窗（该日双创分时 + K 线）
  const [detailDate, setDetailDate] = useState(null);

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
  const monthDay = (d) => `${String(d).slice(4, 6)}-${String(d).slice(6, 8)}`;
  // 表格空间有限，过长的形态名用简称（完整名称放在 title 里）
  const PATTERN_SHORT = { 开盘诱多全天回落尾盘翘尾: '诱多回落翘尾' };

  // 历史相似情绪段：最近 N 天情绪走势与历史同长度序列比对，列出最相似的几段及其之后一天的表现
  const renderAnalog = (analog) => {
    if (!analog || !Array.isArray(analog.refs) || analog.refs.length === 0) return null;
    const n = analog.refs.length;
    return (
      <section className="fte-block">
        <div className="fte-block-head">
          <span className="fte-block-title">历史相似情绪段</span>
          <span className="fte-block-sub">
            {`近 ${analog.days} 天 [${(analog.targetSequence || []).join(', ')}] · 最相似 ${n} 段`}
          </span>
        </div>
        <div className="fte-analog-summary">
          <span>相似段之后一天：情绪均值 <strong>{signedText(analog.mean)}</strong></span>
          <span className="fte-analog-up">爆发(&gt;20) {analog.burstCount}/{n}</span>
          <span className="fte-analog-down">退潮(&lt;-20) {analog.ebbCount}/{n}</span>
          <span>收在 0 上方 {analog.upCount}/{n}</span>
        </div>
        <div className="fte-analog-list">
          {analog.refs.map((r, i) => (
            <div key={r.nextDate} className={`fte-analog-row${i === 0 ? ' is-top' : ''}`}>
              <span className="fte-analog-seg">
                {i === 0 && <span className="fte-analog-rank">最相似</span>}
                <span className="fte-analog-range">{`${monthDay(r.fromDate)} ~ ${monthDay(r.toDate)}`}</span>
                <span className="fte-analog-seq">{r.sequence.map((v) => Math.round(Number(v))).join(' · ')}</span>
              </span>
              <span className="fte-analog-next">
                <span className="fte-analog-arrow">→</span>
                <button
                  className="fte-trend-ref-chip fte-analog-date"
                  onClick={(e) => { e.stopPropagation(); setDetailDate(String(r.nextDate)); }}
                  title="查看当日创业板 / 科创板分时与 K 线"
                >
                  {monthDay(r.nextDate)}
                </button>
                <span className={`fte-analog-emo ${r.nextEmotion > 0 ? 'positive' : r.nextEmotion < 0 ? 'negative' : ''}`}>
                  {signedText(r.nextEmotion)}
                </span>
                <span className="fte-analog-pattern" title={r.nextPattern || ''}>
                  {PATTERN_SHORT[r.nextPattern] || r.nextPattern || '--'}
                </span>
              </span>
            </div>
          ))}
        </div>
      </section>
    );
  };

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

  // 情绪预判（数据来自 /tech_emotion_predict，每次打开弹窗实时计算）
  const isAfterClose = prediction?.mode === 'afterClose';
  const pred = isAfterClose ? prediction?.nextDay : prediction;
  const analog = prediction?.analog;
  const turningPoint = prediction?.turningPoint;
  // 拐点情景曲线（拐点状态下后端把 trend 设为拐点口径，patternTrend 保留主判形态口径）
  const turningTrend = prediction?.trend?.source === 'turningPoint'
    ? prediction.trend
    : (prediction?.patternTrend?.source === 'turningPoint' ? prediction.patternTrend : null);
  const patternTrend = prediction?.patternTrend?.source === 'pattern'
    ? prediction.patternTrend
    : (prediction?.trend?.source === 'pattern' ? prediction.trend : null);
  const activeTrend = turningTrend && trendMode === 'turning' ? turningTrend : (patternTrend || turningTrend || null);

  // 情绪拐点：冰点/高潮拐点区的历史次日反弹概率、幅度与形态分布
  const renderTurningPoint = (tp) => {
    if (!tp || !tp.state || !tp.stats) return null;
    const s = tp.stats;
    const isTrough = tp.state === 'trough';
    const flags = [];
    if (tp.flags?.deep) flags.push('深度冰点<-40');
    if (tp.flags?.extreme) flags.push('极端冰点<-50');
    if (tp.flags?.secondDip) flags.push('二次探底');
    if (tp.flags?.sustained) flags.push('持续压抑');
    if (tp.flags?.highPeak) flags.push('高位连续');
    return (
      <section className="fte-block fte-turning">
        <div className="fte-block-head">
          <span className="fte-block-title">情绪拐点</span>
          <span className={`fte-turning-chip fte-turning-${tp.state}`}>{tp.label}</span>
          {flags.map((f) => <span key={f} className="fte-turning-flag">{f}</span>)}
        </div>
        <div className="fte-turning-summary">
          <span>历史同类 <strong>{s.n}</strong> 次</span>
          {isTrough ? (
            <>
              <span className="fte-turning-up">次日高于今日 <strong>{s.higherCount}/{s.n}</strong></span>
              <span>次日情绪均值 <strong>{signedText(s.mean)}</strong>（较今日 {signedText(s.expectedChange)}）</span>
              <span>收在 0 上方 {s.upCount}/{s.n}</span>
              <span className="fte-turning-up">爆发(&gt;20) {s.burstCount}/{s.n}</span>
              <span className="fte-turning-down">继续退潮(&lt;-20) {s.ebbCount}/{s.n}</span>
            </>
          ) : (
            <>
              <span className="fte-turning-down">次日低于今日 <strong>{s.lowerCount}/{s.n}</strong></span>
              <span>次日情绪均值 <strong>{signedText(s.mean)}</strong>（较今日 {signedText(s.expectedChange)}）</span>
              <span>收在 0 上方 {s.upCount}/{s.n}</span>
              <span className="fte-turning-down">继续退潮(&lt;-20) {s.ebbCount}/{s.n}</span>
            </>
          )}
        </div>
        <div className="fte-turning-note">
          {isTrough
            ? `冰点后次日平均走势为早盘下探后回升（探底回升型）；反弹形态（高举高打/探底回升）历史占比 ${pctText(s.reboundPatternProb)}，但单日形态仍以「${pred?.pattern?.primary?.name || '冲高回落'}」${pctText(pred?.pattern?.primary?.probability || 0)} 居多。`
            : `高位后次日平均走势偏回落；主判形态「${pred?.pattern?.primary?.name || '--'}」${pctText(pred?.pattern?.primary?.probability || 0)}。`}
        </div>
        {tp.patternDist && (
          <div className="fte-turning-patterns">
            <span className="fte-turning-patterns-label">拐点后次日形态</span>
            {PATTERN_ORDER.map((name) => (
              <span key={name} className="fte-turning-pattern-item">
                {PATTERN_SHORT[name] || name} <strong>{pctText(tp.patternDist[name] || 0)}</strong>
              </span>
            ))}
          </div>
        )}
      </section>
    );
  };

  const renderPredictHeader = () => (
    <div className="fte-predict-header">
      <span className="fte-predict-title">情绪预判</span>
      {prediction?.mode && (
        <span className={`fte-predict-mode fte-predict-mode-${prediction.mode}`}>
          {PREDICT_MODE_LABELS[prediction.mode] || prediction.mode}
        </span>
      )}
      {prediction?.asOf && <span className="fte-predict-time">{`${String(prediction.asOf).slice(0, 2)}:${String(prediction.asOf).slice(2)}`}</span>}
      {prediction?.basedOnDate && (
        <span className="fte-predict-time">
          {`基于 ${prediction.basedOnDate} 行情${prediction?.mode && prediction.mode !== 'afterClose' ? ' + 今日实时' : ''}`}
        </span>
      )}
      <button
        className="fte-predict-refresh"
        onClick={(e) => { e.stopPropagation(); fetchPrediction(); }}
        title="重新预测计算"
      >
        <ReloadOutlined style={{ fontSize: 12 }} spin={predLoading} />
      </button>
    </div>
  );

  // 左列（预判数值 + 形态概率 + 判断依据）
  const renderPredictLeft = () => (
    <>
      <section className="fte-block">
        <div className="fte-block-head">
          <span className="fte-block-title">
            {isAfterClose ? '次日科技情绪指数预判' : '今日收盘科技情绪指数预判'}
          </span>
          <span className="fte-block-sub">
            {`历史平均误差 ${pred.prediction.modelMae}${isAfterClose && analog ? ' · 已融合相似情绪段' : ''}`}
          </span>
        </div>
        <div className="fte-core">
          <span className={`fte-core-value ${pred.prediction.point > 0 ? 'positive' : pred.prediction.point < 0 ? 'negative' : ''}`}>
            {signedText(pred.prediction.point)}
          </span>
          <div className="fte-core-meta">
            <div className="fte-core-interval">
              80% 区间 {signedText(pred.prediction.interval.p10)} ~ {signedText(pred.prediction.interval.p90)}
            </div>
            <div className="fte-predict-conf-row">
              <span className={`fte-predict-conf fte-predict-conf-${pred.prediction.confidence?.level || 'none'}`}>
                可信度：{pred.prediction.confidence?.label || '--'}
              </span>
              {typeof pred.prediction.upProbability === 'number' && (
                <span className="fte-predict-up">收在 0 上方概率 {pctText(pred.prediction.upProbability)}</span>
              )}
            </div>
          </div>
        </div>
        <div className="fte-predict-cycle-row">
          {renderCycleChip(pred.cycle?.primary, '主判 ')}
          {renderCycleChip(pred.cycle?.alternative, '备判 ')}
        </div>
      </section>

      <section className="fte-block">
        <div className="fte-block-head">
          <span className="fte-block-title">走势形态概率</span>
          <span className="fte-block-sub">主判「{pred.pattern?.primary?.name}」 {pctText(pred.pattern?.primary?.probability || 0)}</span>
        </div>
        {renderPatternBars(pred.pattern?.probabilities)}
      </section>

      {!isAfterClose && pred.conditional && (
        <div className="fte-predict-conditional">
          历史同类情形「{pred.conditional.condition}」共 {pred.conditional.n} 次：收盘情绪均值 {signedText(pred.conditional.mean)}，
          收在退潮区（&lt;-20）的比例 {pctText(pred.conditional.belowMinus20)}，收在高潮区（&gt;20）的比例 {pctText(pred.conditional.above20)}
        </div>
      )}

      {Array.isArray(pred.drivers) && pred.drivers.length > 0 && (
        <ul className="fte-predict-drivers">
          {pred.drivers.map((d, i) => <li key={i}>{d}</li>)}
        </ul>
      )}
    </>
  );

  // 右列（情绪拐点 + 最可能走势 + 参考日期 + 次日情景）
  const renderPredictRight = () => (
    <>
      {renderTurningPoint(turningPoint)}
      <section className="fte-block">
        <div className="fte-block-head">
          <span className="fte-trend-title-group">
            <span className="fte-block-title">最可能走势预演</span>
            {Array.isArray(activeTrend?.refs) && activeTrend.refs[0]?.date != null && (
              <button
                className="fte-trend-ref-chip fte-trend-primary-ref"
                onClick={(e) => { e.stopPropagation(); setDetailDate(String(activeTrend.refs[0].date)); }}
                title={`最相似参考日（曲线为 ${activeTrend.sampleSize} 个同类日逐分钟平均，此为匹配度最高的一天）· 点击查看当日分时与 K 线`}
              >
                <span className="fte-trend-ref-date">{`${String(activeTrend.refs[0].date).slice(4, 6)}-${String(activeTrend.refs[0].date).slice(6, 8)}`}</span>
                {activeTrend.refs[0].closePct !== null && activeTrend.refs[0].closePct !== undefined && (
                  <span className={`fte-trend-ref-pct ${Number(activeTrend.refs[0].closePct) >= 0 ? 'positive' : 'negative'}`}>
                    {`${Number(activeTrend.refs[0].closePct) > 0 ? '+' : ''}${Number(activeTrend.refs[0].closePct).toFixed(2)}%`}
                  </span>
                )}
              </button>
            )}
          </span>
          <span className="fte-block-sub">
            {activeTrend
              ? (activeTrend.source === 'turningPoint'
                ? `${activeTrend.label}次日平均走势 · 历史同类 ${activeTrend.sampleSize} 次${activeTrend.liveBlended ? ' · 已含今日实时' : ''}`
                : `${activeTrend.pattern} · 历史同类 ${activeTrend.sampleSize} 次${activeTrend.liveBlended ? ' · 已含今日实时' : ''}`)
              : '暂无同类形态样本'}
          </span>
        </div>
        {turningTrend && patternTrend && (
          <div className="fte-trend-tabs">
            <button
              className={`fte-trend-tab${activeTrend?.source === 'turningPoint' ? ' is-active' : ''}`}
              onClick={(e) => { e.stopPropagation(); setTrendMode('turning'); }}
            >
              拐点情景
            </button>
            <button
              className={`fte-trend-tab${activeTrend?.source === 'pattern' ? ' is-active' : ''}`}
              onClick={(e) => { e.stopPropagation(); setTrendMode('pattern'); }}
            >
              主判形态
            </button>
          </div>
        )}
        <div className="fte-trend-chart" ref={trendContainerRef}>
          {(!activeTrend || !Array.isArray(activeTrend.curve) || activeTrend.curve.length < 2) && (
            <div className="fte-chart-empty">暂无走势数据</div>
          )}
        </div>
        <div className="fte-trend-caption">
          {activeTrend?.liveBlended
            ? `实线部分为今日双创等权实时涨幅（截至 ${String(activeTrend.actualUntil).slice(0, 2)}:${String(activeTrend.actualUntil).slice(2)}），其后沿${activeTrend.source === 'turningPoint' ? `历史${turningPoint?.label || '拐点'}次日` : '参考日'}曲线的相对节奏外推、起点对齐今日实际位置。点击参考日期可查看当日分时与 K 线。`
            : activeTrend?.source === 'turningPoint'
              ? `历史${turningPoint?.label || '拐点'}次日平均走势（双创等权涨幅，${activeTrend.sampleSize} 个参考日逐分钟平均）；当前处于${turningPoint?.label || '拐点'}，情绪水平上大概率反弹，但主判形态仍为「${pred?.pattern?.primary?.name || '--'}」${pctText(pred?.pattern?.primary?.probability || 0)}。`
              : `双创等权涨幅（${activeTrend.sampleSize} 个同类参考日逐分钟平均，非单一日期走势；标题旁为匹配度最高的参考日）。点击参考日期可查看当日创业板 / 科创板分时与 K 线。`}
        </div>
        {Array.isArray(activeTrend?.refs) && activeTrend.refs.length > 0 && (
          <div className="fte-trend-refs">
            <span className="fte-trend-refs-label">参考日期</span>
            {activeTrend.refs.map((r, idx) => {
              const pct = r.closePct === null || r.closePct === undefined ? null : Number(r.closePct);
              return (
                <button
                  key={r.date}
                  className={`fte-trend-ref-chip${idx === 0 ? ' is-primary' : ''}`}
                  onClick={(e) => { e.stopPropagation(); setDetailDate(String(r.date)); }}
                  title={`当日科技情绪 ${r.emotion}${r.pattern ? ` · ${r.pattern}` : ''}${r.gap === null || r.gap === undefined ? '' : ` · 双创竞价 ${r.gap > 0 ? '+' : ''}${r.gap}%`}${idx === 0 ? ' · 最相似参考日' : ''}`}
                >
                  <span className="fte-trend-ref-date">{`${String(r.date).slice(4, 6)}-${String(r.date).slice(6, 8)}`}</span>
                  {pct !== null && (
                    <span className={`fte-trend-ref-pct ${pct >= 0 ? 'positive' : 'negative'}`}>
                      {`${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {renderAnalog(analog)}

      {isAfterClose && Array.isArray(prediction.techOpenScenarios) && prediction.techOpenScenarios.length > 0 && (
        <section className="fte-block">
          <div className="fte-block-head">
            <span className="fte-block-title">次日科技板块开盘强弱对照</span>
            <span className="fte-block-sub">历史同类情形收盘分布</span>
          </div>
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
        </section>
      )}

      {isAfterClose && Array.isArray(prediction.auctionScenarios) && prediction.auctionScenarios.length > 0 && (
        <section className="fte-block">
          <div className="fte-block-head">
            <span className="fte-block-title">次日竞价情景推演</span>
            <span className="fte-block-sub">按竞价缺口分档推演</span>
          </div>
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
        </section>
      )}
    </>
  );

  // 最可能走势图：拐点情景 / 主判形态的历史参考日双创等权涨幅，逐分钟平均成一条曲线
  useEffect(() => {
    if (!chartModalOpen) return undefined;
    const container = trendContainerRef.current;
    const curve = activeTrend?.curve;
    if (!container || !Array.isArray(curve) || curve.length < 2) return undefined;

    const minutes = curve.map((item) => Number(item[0]));
    const points = curve.map((item, i) => ({ time: i, value: Number(item[1]) }));
    const fmtMinute = (t) => {
      const m = minutes[t];
      if (m === undefined) return '';
      return `${String(Math.floor(m / 100)).padStart(2, '0')}:${String(m % 100).padStart(2, '0')}`;
    };
    const pctFormatter = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;

    container.querySelectorAll('.fte-chart-tooltip').forEach((el) => el.remove());

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#5b6474',
        fontSize: 11,
      },
      width: container.clientWidth || 480,
      height: 220,
      grid: {
        vertLines: { color: '#f2f4f8' },
        horzLines: { color: '#f2f4f8' },
      },
      timeScale: {
        borderColor: '#e5e7eb',
        fixLeftEdge: true,
        fixRightEdge: true,
        tickMarkFormatter: (time) => fmtMinute(time),
      },
      rightPriceScale: {
        borderColor: '#e5e7eb',
        autoScale: true,
        scaleMargins: { top: 0.18, bottom: 0.18 },
        priceFormat: { type: 'custom', minMove: 0.01, formatter: pctFormatter },
      },
      localization: { timeFormatter: (time) => fmtMinute(time) },
      handleScroll: false,
      handleScale: false,
    });

    const areaSeries = chart.addAreaSeries({
      lineColor: '#722ed1',
      topColor: 'rgba(114, 46, 209, 0.22)',
      bottomColor: 'rgba(114, 46, 209, 0.02)',
      lineWidth: 2,
      lastValueVisible: false,
      priceLineVisible: false,
      priceFormat: { type: 'custom', minMove: 0.01, formatter: pctFormatter },
    });
    areaSeries.setData(points);
    areaSeries.createPriceLine({ price: 0, color: '#9ca3af', lineWidth: 1, lineStyle: 2, axisLabelVisible: true });

    const tooltip = document.createElement('div');
    tooltip.className = 'fte-chart-tooltip';
    container.appendChild(tooltip);

    chart.subscribeCrosshairMove((param) => {
      const idx = typeof param.time === 'number' ? param.time : null;
      if (
        param.point === undefined || idx === null || idx < 0 || idx >= points.length
        || param.point.x < 0 || param.point.y < 0
        || param.point.x > container.clientWidth || param.point.y > container.clientHeight
      ) {
        tooltip.style.display = 'none';
        return;
      }
      const value = points[idx].value;
      tooltip.style.display = 'block';
      tooltip.innerHTML = `
        <div class="fte-chart-tooltip-date">${fmtMinute(idx)}</div>
        <div class="fte-chart-tooltip-row">
          <span>双创综合涨幅</span>
          <strong style="color:${value >= 0 ? '#f5222d' : '#52c41a'}">${pctFormatter(value)}</strong>
        </div>
      `;
      let x = param.point.x + 14;
      if (x + tooltip.offsetWidth > container.clientWidth - 8) x = param.point.x - tooltip.offsetWidth - 14;
      let y = param.point.y + 14;
      if (y + tooltip.offsetHeight > container.clientHeight - 8) y = param.point.y - tooltip.offsetHeight - 14;
      tooltip.style.left = `${Math.max(4, x)}px`;
      tooltip.style.top = `${Math.max(4, y)}px`;
    });

    chart.timeScale().fitContent();

    const handleResize = () => {
      if (container.clientWidth > 0) chart.applyOptions({ width: container.clientWidth });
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
  }, [chartModalOpen, activeTrend]);

  const fetchPrediction = async () => {
    setPredLoading(true);
    setPredError(null);
    try {
      const res = await axios.get(`/tech_emotion_predict`, { timeout: 30000 });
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
        title={`科技情绪指数 · 近 ${CHART_DAYS} 日与情绪预判`}
        open={chartModalOpen}
        onCancel={() => setChartModalOpen(false)}
        width={1240}
        centered
        footer={null}
        className="fte-chart-modal"
        styles={{ body: { maxHeight: '80vh', overflowY: 'auto' } }}
      >
        <div className="fte-chart-modal-body fte-predict fte-predict--dash">
          {renderPredictHeader()}
          {predLoading && !prediction && <div className="fte-predict-loading">预测计算中…</div>}
          {predError && <div className="fte-predict-error">{predError}</div>}
          <div className="fte-modal-grid">
            <div className="fte-modal-col">
              <section className="fte-block">
                <div className="fte-block-head">
                  <span className="fte-block-title">近 {CHART_DAYS} 日情绪指数</span>
                  <span className="fte-block-sub">
                    {cycle ? `${cycle.name} · ` : ''}当前 {displayValue}
                  </span>
                </div>
                <div className="fte-chart-container" ref={chartContainerRef}>
                  {dailySeries.length === 0 && <div className="fte-chart-empty">暂无数据</div>}
                </div>
                <div className="fte-chart-legend">
                  <span><i className="fte-legend-line" />科技情绪指数</span>
                  <span><i className="fte-legend-dash fte-legend-dash--zero" />0 轴</span>
                  <span><i className="fte-legend-dash fte-legend-dash--high" />20（高潮阈值）</span>
                  <span><i className="fte-legend-dash fte-legend-dash--low" />-20（退潮阈值）</span>
                </div>
              </section>
              {prediction && pred ? renderPredictLeft() : null}
            </div>
            <div className="fte-modal-col">
              {prediction && pred ? renderPredictRight() : (
                <section className="fte-block">
                  <div className="fte-chart-empty">暂无预判数据</div>
                </section>
              )}
            </div>
          </div>
        </div>
      </Modal>

      <TrendDetailModal
        open={!!detailDate}
        date={detailDate}
        onClose={() => setDetailDate(null)}
      />
    </>
  );
};

export default memo(FloatingTechEmotion);
