import { useEffect, useState, useRef, useMemo } from 'react';
import { Card, Typography, Spin, Alert, Row, Col, Divider, Button, Tag, Tabs, DatePicker, Table, Collapse, Radio, Modal, Space } from 'antd';
import { CoffeeOutlined, LineChartOutlined, AreaChartOutlined, ReloadOutlined, AppstoreOutlined, CloseOutlined, BarChartOutlined, DownloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { createChart, ColorType } from 'lightweight-charts';
import dayjs from 'dayjs';
import { isAfterMarketClose } from '../../utils/tradingDay';
import { local_ip, statusCodeColorMap, statusCodeLabelMap } from '../../constant';
import StockKLine from '../../components/StockKLine';
import { getThemeColor } from '../../utils/theme';
import StockKLineModal from '../../components/StockKLineModal';
import CustomKLineChart, { calcAvgSlope } from '../../components/CustomKLineChart';
import './index.scss';
import toast from '../../components/Toast';

const { Title, Text } = Typography;

// 是否已收盘（统一来自 utils/tradingDay，非交易日视为已收盘，交易日 9:15 前或 14:59 及以后）

const formatDateStr = (dateStr) => {
  const str = String(dateStr);
  return `${str.substring(0, 4)}-${str.substring(4, 6)}-${str.substring(6, 8)}`;
};



const toneClassMap = {
  up: 'tone-up',
  down: 'tone-down',
  neutral: 'tone-neutral',
};

const toneTagColorMap = {
  up: 'red',
  down: 'green',
  neutral: 'gold',
};

const moneyTrendTextMap = {
  increasing: '资金加速流入',
  decreasing: '资金持续流出',
  stable: '资金流平稳',
};

const changeTrendTextMap = {
  improving: '板块表现改善',
  deteriorating: '板块表现走弱',
  stable: '板块表现平稳',
};

const formatSignedNumber = (value, digits = 2) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '--';
  }
  const num = Number(value);
  return `${num > 0 ? '+' : ''}${num.toFixed(digits)}`;
};

const formatChartDate = (dateValue) => {
  const dateStr = String(dateValue);
  return `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`;
};

// 计算上证指数 3 日线斜率由负转正的日期集合（口径与服务端 indexGate 一致）：
//   MA3(i) = 近 3 日收盘价均值；slope(i) = MA3(i) − MA3(i−1)（MA3 切线方向）
//   由负转正：前一交易日 slope <= 0 且当日 slope > 0
const getShMa3TurnPosDates = (shData) => {
  const bars = (shData || [])
    .filter((item) => /^\d{8}$/.test(String(item.trade_date)) && item.close_px != null)
    .map((item) => ({ date: String(item.trade_date), close: Number(item.close_px) }))
    .filter((bar) => Number.isFinite(bar.close) && bar.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const turnDates = new Set();
  if (bars.length < 4) return turnDates;
  const ma3 = (i) => (bars[i - 2].close + bars[i - 1].close + bars[i].close) / 3;
  let prevSlope = null;
  for (let i = 3; i < bars.length; i++) {
    const slope = ma3(i) - ma3(i - 1);
    if (prevSlope !== null && prevSlope <= 0 && slope > 0) {
      turnDates.add(bars[i].date);
    }
    prevSlope = slope;
  }
  return turnDates;
};

/**
 * 板块分类分析查看器：左侧日期目录（含主线描述）+ 右侧详情
 */
const ClassifyViewer = ({ dailyResults, initialDate, onBlockClick }) => {
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const sidebarRef = useRef(null);

  // 数据加载完成后，定位到最新日期并滚动到对应位置
  useEffect(() => {
    if (initialDate) {
      setSelectedDate(initialDate);
      // 滚动到最新日期（最后一项）
      requestAnimationFrame(() => {
        const sidebar = sidebarRef.current;
        if (sidebar) {
          const activeItem = sidebar.querySelector('.sidebar-item.active');
          if (activeItem) {
            // activeItem.scrollIntoView({ behavior: 'auto', block: 'nearest' });
          }
        }
      });
    }
  }, [initialDate]);

  const day = dailyResults.find(d => d.date === selectedDate) || dailyResults[dailyResults.length - 1];

  return (
    <div className="classify-viewer">
      <div className="classify-sidebar" ref={sidebarRef}>
        {dailyResults.map((d) => {
          const mainLines = d.classification?.['主线'] || [];
          const description = mainLines.length > 0 ? `主线: ${mainLines.join('、')}` : '暂无主线';
          return (
            <div
              key={d.date}
              className={`sidebar-item ${d.date === selectedDate ? 'active' : ''}`}
              onClick={() => setSelectedDate(d.date)}
            >
              <div className="sidebar-date">{formatDateStr(d.date)}</div>
              <div className="sidebar-desc">{description}</div>
            </div>
          );
        })}
      </div>
      <div className="classify-detail">
        <ClassifyDayCard day={day} onBlockClick={onBlockClick} />
      </div>
    </div>
  );
};

/**
 * 单日分类详情卡片
 */
const ClassifyDayCard = ({ day, onBlockClick }) => {
  if (!day) return null;
  const { classification, breadth, marketJudgment } = day;
  const formattedDate = formatDateStr(day.date);

  return (
    <Card
      title={
        <div className="classify-card-title">
          <span>{formattedDate}</span>
          {marketJudgment && (
            <Tag color={marketJudgment.sentimentScore >= 60 ? 'red' : marketJudgment.sentimentScore >= 40 ? 'orange' : 'blue'}>
              {marketJudgment.sentimentEmoji} {marketJudgment.sentimentLabel} ({marketJudgment.sentimentScore}/100)
            </Tag>
          )}
        </div>
      }
      bordered={true}
      className="classify-day-card"
      style={{ border: '1px solid #d9d9d9' }}
    >
      <div className="classify-breadth">
        <Tag color="red">涨 {breadth.upCount}</Tag>
        <Tag color="green">跌 {breadth.downCount}</Tag>
        <Tag>平 {breadth.flatCount}</Tag>
        <Tag color={breadth.marketAvg >= 0 ? 'red' : 'green'}>
          均值 {breadth.marketAvg >= 0 ? '+' : ''}{breadth.marketAvg}%
        </Tag>
        <Tag color={breadth.upRatio >= 0.5 ? 'red' : 'green'}>
          上涨率 {(breadth.upRatio * 100).toFixed(1)}%
        </Tag>
      </div>

      <div className="classify-categories">
        {classification['主线']?.length > 0 && (
          <div className="classify-category">
            <span className="category-label main">主线</span>
            <div className="category-tags">
              {classification['主线'].map(name => (
                <Tag key={name} color="red" className="block-tag-clickable" onClick={() => onBlockClick(name)}>{name}</Tag>
              ))}
            </div>
          </div>
        )}
        {classification['轮动']?.length > 0 && (
          <div className="classify-category">
            <span className="category-label rotating">轮动</span>
            <div className="category-tags">
              {classification['轮动'].map(name => (
                <Tag key={name} color="orange" className="block-tag-clickable" onClick={() => onBlockClick(name)}>{name}</Tag>
              ))}
            </div>
          </div>
        )}
        {classification['退潮']?.length > 0 && (
          <div className="classify-category">
            <span className="category-label ebbing">退潮</span>
            <div className="category-tags">
              {classification['退潮'].map(name => (
                <Tag key={name} color="default" className="block-tag-clickable" onClick={() => onBlockClick(name)}>{name}</Tag>
              ))}
            </div>
          </div>
        )}
      </div>

      {marketJudgment?.summaryLines && (
        <div className="classify-judgment">
          {marketJudgment.summaryLines.map((line, idx) => (
            <div key={idx} className="judgment-line">{line}</div>
          ))}
        </div>
      )}
    </Card>
  );
};

const Sentiment = () => {
  const navigate = useNavigate();
  const [data, setData] = useState([]);
  const [indexKlineData, setIndexKlineData] = useState(null);
  const [techIndexData, setTechIndexData] = useState([]);
  const [classifyData, setClassifyData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [classifyLoading, setClassifyLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [klineBoard, setKlineBoard] = useState('chuangyeban');
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const techContainerRef = useRef(null);
  const techChartRef = useRef(null);
  const techIntradayContainerRef = useRef(null);
  const techIntradayChartRef = useRef(null);
  const [techIntradayData, setTechIntradayData] = useState([]);
  const [techIntraday5DayData, setTechIntraday5DayData] = useState({});
  // 大盘成交量日级数据（amountChangeDiff / totalAmount，单位亿）
  const [amountDayData, setAmountDayData] = useState([]);
  const amountContainerRef = useRef(null);
  const amountChartRef = useRef(null);
  // 赚钱效应：每日重点板块涨幅前三（成分股>=3）板块成分股次日上涨占比（%）
  const [moneyEffectData, setMoneyEffectData] = useState([]);
  const moneyEffectContainerRef = useRef(null);
  const moneyEffectChartRef = useRef(null);
  const [intradayMode, setIntradayMode] = useState('today');
  const [sumDateRange, setSumDateRange] = useState(null);
  const [emotionCycleData, setEmotionCycleData] = useState([]);
  const [emotionCycleLoading, setEmotionCycleLoading] = useState(false);
  const [klineModalVisible, setKlineModalVisible] = useState(false);
  const [selectedStock, setSelectedStock] = useState(null);
  const [activeTab, setActiveTab] = useState('realTime');
  const [showFullCycleData, setShowFullCycleData] = useState(false);
  const [hoveredEmotionData, setHoveredEmotionData] = useState(null);
  const [hoveredStrengthGap, setHoveredStrengthGap] = useState(0);
  const [isFixed, setIsFixed] = useState(false);

  // 按时间筛选范围过滤后的科技情绪数据：同时驱动折线图与统计卡片
  // 必须在依赖它的 useEffect 之前声明（避免 TDZ）
  const filteredTechIndexData = useMemo(() => {
    if (!sumDateRange || sumDateRange.length !== 2 || techIndexData.length === 0) {
      return techIndexData;
    }
    const [startDate, endDate] = sumDateRange;
    const startStr = startDate.format('YYYYMMDD');
    const endStr = endDate.format('YYYYMMDD');
    return techIndexData.filter(item => {
      const itemDate = String(item.date);
      return itemDate >= startStr && itemDate <= endStr;
    });
  }, [sumDateRange, techIndexData]);

  // 与科技情绪相同时间范围过滤的大盘成交量日级数据
  const filteredAmountDayData = useMemo(() => {
    if (!sumDateRange || sumDateRange.length !== 2 || amountDayData.length === 0) {
      return amountDayData;
    }
    const [startDate, endDate] = sumDateRange;
    const startStr = startDate.format('YYYYMMDD');
    const endStr = endDate.format('YYYYMMDD');
    return amountDayData.filter(item => {
      const itemDate = String(item.date);
      return itemDate >= startStr && itemDate <= endStr;
    });
  }, [sumDateRange, amountDayData]);

  // ============ 连板情绪 ============
  const [lianbanSeries, setLianbanSeries] = useState([]);
  const [lianbanHoverDate, setLianbanHoverDate] = useState(null);
  const [lianbanWindowDays, setLianbanWindowDays] = useState([]);
  const [lianbanWindowLoading, setLianbanWindowLoading] = useState(false);
  // 连板情绪趋势图的时间范围（YYYYMMDD 字符串），以及下载状态
  const [lianbanRange, setLianbanRange] = useState(null);
  const [lianbanDownloading, setLianbanDownloading] = useState(false);
  const [lianbanRefreshing, setLianbanRefreshing] = useState(false);
  const lianbanDayCacheRef = useRef({});
  // 上证指数 K 线图
  const shIndexContainerRef = useRef(null);
  const shIndexChartRef = useRef(null);
  const shIndexSeriesRef = useRef(null);
  const shIndexTooltipRef = useRef(null);
  const shIndexDataMapRef = useRef({});
  // 连板情绪折线图
  const lianbanWrapContainerRef = useRef(null);
  const lianbanChartRef = useRef(null);
  const lianbanLineSeriesRef = useRef(null);
  const lianbanTooltipRef = useRef(null);
  const lianbanDataMapRef = useRef({});

  // 首屏优先加载情绪数据，板块分类分析延后加载
  const fetchData = async () => {
    try {
      const emotionRes = await axios.get(`/emotion_data`);
      setData(emotionRes.data.emotionData || []);
      setIndexKlineData(emotionRes.data.indexKlineData || null);
      setTechIndexData(emotionRes.data.techIndexData || []);
    } catch (err) {
      console.error('Fetch emotion data failed:', err);
    } finally {
      setLoading(false);
    }
    // 大盘成交量日级历史（非阻塞加载，不影响首屏情绪数据展示）
    axios.get(`/amount_day_history`)
      .then(res => setAmountDayData(Array.isArray(res.data) ? res.data : []))
      .catch(err => console.error('Fetch amount day history failed:', err));
    // 赚钱效应（后端落盘数据，仅增量补新天，非阻塞加载）
    axios.get(`/money_effect`)
      .then(res => setMoneyEffectData(Array.isArray(res.data?.data) ? res.data.data : []))
      .catch(err => console.error('Fetch money effect failed:', err));
    // 首屏数据就绪后，再加载板块分类分析（页面底部，非首屏）
    // setClassifyLoading(true);
    // try {
    //   const classifyRes = await axios.get(`/classify_sector_blocks_daily`);
    //   setClassifyData(classifyRes.data || null);
    // } catch (err) {
    //   console.error('Fetch classify data failed:', err);
    // } finally {
    //   setClassifyLoading(false);
    // }
  };

  const handleUpdateEmotion = async () => {
    setUpdating(true);
    try {
      await axios.post(`/update_emotion_data`);
      toast.success('今日情绪数据更新成功');

      // 更新后检查当日分时是否达到冰点（<= -39），若是则标记 hasIce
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
        console.error('更新后检查冰点失败:', e);
      }

      fetchData();
    } catch (err) {
      console.error('Update emotion data failed:', err);
      toast.error('更新数据失败，请重试');
    } finally {
      setUpdating(false);
    }
  };

  const fetchEmotionCycle = async () => {
    setEmotionCycleLoading(true);
    try {
      const res = await axios.get(`/market_emotion_cycle`);
      const data = res.data || [];
      data.sort((a, b) => b.tradeDate - a.tradeDate);
      setEmotionCycleData(data);
    } catch (err) {
      console.error('Fetch emotion cycle failed:', err);
      setEmotionCycleData([]);
    } finally {
      setEmotionCycleLoading(false);
    }
  };

  const refreshEmotionCycle = async () => {
    setEmotionCycleLoading(true);
    try {
      const res = await axios.post(`/refresh_market_emotion_cycle`);
      const data = res.data.data || [];
      data.sort((a, b) => b.tradeDate - a.tradeDate);
      setEmotionCycleData(data);
      toast.success('情绪周期数据已刷新');
    } catch (err) {
      console.error('Refresh emotion cycle failed:', err);
      toast.error('刷新失败，请重试');
    } finally {
      setEmotionCycleLoading(false);
    }
  };

  const showKLine = (stock) => {
    setSelectedStock(stock);
    setKlineModalVisible(true);
  };

  // 拉取连板情绪序列（全部连板快照的每日情绪摘要）
  const fetchLianbanSeries = async () => {
    try {
      const res = await axios.get(`/lianban_sentiment_series`);
      setLianbanSeries(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Fetch lianban sentiment series failed:', err);
    }
  };

  useEffect(() => {
    fetchData();
    fetchEmotionCycle();
    fetchLianbanSeries();
  }, []);

  // 序列就绪后，默认选中全部时间范围
  useEffect(() => {
    if (!lianbanRange && lianbanSeries.length) {
      setLianbanRange([lianbanSeries[0].date, lianbanSeries[lianbanSeries.length - 1].date]);
    }
  }, [lianbanSeries, lianbanRange]);

  // 按时间范围过滤后的连板情绪序列（供趋势图渲染）
  const lianbanSeriesInRange = useMemo(() => {
    if (!lianbanRange) return lianbanSeries;
    const [start, end] = lianbanRange;
    return lianbanSeries.filter((d) => d.date >= start && d.date <= end);
  }, [lianbanSeries, lianbanRange]);

  // 下载该时间范围内全部连板题材数据（单日完整快照）为 JSON 文件
  const handleDownloadLianban = async () => {
    if (!lianbanRange) return;
    const [start, end] = lianbanRange;
    const dates = lianbanSeries.map((d) => d.date).filter((d) => d >= start && d <= end);
    if (!dates.length) {
      toast.warning('该时间范围内暂无连板题材数据');
      return;
    }
    setLianbanDownloading(true);
    try {
      const days = await Promise.all(dates.map(async (d) => {
        if (lianbanDayCacheRef.current[d]) return lianbanDayCacheRef.current[d];
        try {
          const res = await axios.get(`/lianban_day`, { params: { date: d } });
          lianbanDayCacheRef.current[d] = res.data;
          return res.data;
        } catch (e) {
          console.error(`Fetch lianban day ${d} failed:`, e);
          return null;
        }
      }));
      const validDays = days.filter(Boolean);
      const payload = {
        start,
        end,
        count: validDays.length,
        generatedAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        days: validDays,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lianban_${start}_${end}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`已下载 ${validDays.length} 个交易日的连板题材数据`);
    } catch (e) {
      console.error('下载连板题材数据失败:', e);
      toast.error('下载失败，请稍后重试');
    } finally {
      setLianbanDownloading(false);
    }
  };

  // 按当前所选时间范围刷新连板快照：后端仅补齐缺失日期（已存在的跳过），完成后重新拉取序列
  const handleRefreshLianban = async () => {
    if (!lianbanRange) {
      toast.warning('请先选择时间范围');
      return;
    }
    const [start, end] = lianbanRange;
    setLianbanRefreshing(true);
    try {
      const res = await axios.post(`/refresh_lianban_snapshot`, { start, end });
      const { refreshed = [], skipped = [], failed = [] } = res.data || {};
      if (refreshed.length > 0) {
        lianbanDayCacheRef.current = {}; // 失效日缓存，题材面板与下载重新拉取最新数据
        await fetchLianbanSeries();
        toast.success(
          `已刷新 ${refreshed.length} 个交易日` +
          (skipped.length ? `，${skipped.length} 个已存在跳过` : '') +
          (failed.length ? `，${failed.length} 个获取失败` : '')
        );
      } else if (failed.length > 0) {
        toast.error(`刷新失败：${failed.length} 个交易日未获取到数据`);
      } else {
        toast.info('该时间范围内数据已是最新，无需刷新');
      }
    } catch (err) {
      console.error('Refresh lianban snapshot failed:', err);
      toast.error('刷新失败，请重试');
    } finally {
      setLianbanRefreshing(false);
    }
  };

    useEffect(() => {
      window.scrollTo(0, 0);
    }, []);

  useEffect(() => {
    if (!loading) {
      if (data.length > 0 && containerRef.current) {
        renderChart(data);
      }
      if (techIndexData.length > 0 && techContainerRef.current) {
        renderTechChart(filteredTechIndexData);
      }
      if (filteredAmountDayData.length > 0 && amountContainerRef.current) {
        renderAmountChart(filteredAmountDayData);
      }
      if (techIndexData.length > 0 && !sumDateRange) {
        const dates = techIndexData.map(item => item.date).sort();
        const minDate = dayjs(formatChartDate(dates[0]));
        const maxDate = dayjs(formatChartDate(dates[dates.length - 1]));
        setSumDateRange([minDate, maxDate]);
      }
    }
  }, [loading, data, techIndexData, filteredTechIndexData, filteredAmountDayData, sumDateRange]);

  // 连板情绪 tab：渲染上证指数K线 + 连板情绪折线（数据就绪且 tab 激活时渲染）
  useEffect(() => {
    if (activeTab !== 'lianban') return;
    if (indexKlineData?.shangzhengData?.length && shIndexContainerRef.current) {
      renderShIndexChart(indexKlineData.shangzhengData);
    }
    if (lianbanSeriesInRange.length && lianbanWrapContainerRef.current) {
      renderLianbanChart(lianbanSeriesInRange);
    }
    return () => {
      if (shIndexChartRef.current) {
        shIndexChartRef.current.remove();
        shIndexChartRef.current = null;
      }
      if (lianbanChartRef.current) {
        lianbanChartRef.current.remove();
        lianbanChartRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, indexKlineData, lianbanSeriesInRange]);

  // 连板情绪 tab：hover 某日期时，按需拉取该日期及前四个交易日（带缓存）的完整题材数据
  useEffect(() => {
    if (activeTab !== 'lianban' || !lianbanHoverDate) return;
    const dates = lianbanSeries.map((d) => d.date);
    const idx = dates.indexOf(String(lianbanHoverDate).replace(/-/g, ''));
    if (idx === -1) {
      setLianbanWindowDays([]);
      return;
    }
    const windowDates = dates.slice(Math.max(0, idx - 4), idx + 1);
    let cancelled = false;
    setLianbanWindowLoading(true);
    Promise.all(windowDates.map(async (d) => {
      if (lianbanDayCacheRef.current[d]) return lianbanDayCacheRef.current[d];
      try {
        const res = await axios.get(`/lianban_day`, { params: { date: d } });
        lianbanDayCacheRef.current[d] = res.data;
        return res.data;
      } catch (e) {
        console.error(`Fetch lianban day ${d} failed:`, e);
        return null;
      }
    })).then((days) => {
      if (cancelled) return;
      // 当天在前，过去四天依次在后
      setLianbanWindowDays(days.filter(Boolean).reverse());
      setLianbanWindowLoading(false);
    });
    return () => { cancelled = true; };
  }, [activeTab, lianbanHoverDate, lianbanSeries]);

  // 处理窗口缩放
  useEffect(() => {
    const handleResize = () => {
      if (chartRef.current && containerRef.current) {
        chartRef.current.applyOptions({ width: containerRef.current.clientWidth });
      }
      if (techChartRef.current && techContainerRef.current) {
        techChartRef.current.applyOptions({ width: techContainerRef.current.clientWidth });
      }
      if (amountChartRef.current && amountContainerRef.current) {
        amountChartRef.current.applyOptions({ width: amountContainerRef.current.clientWidth });
      }
      if (techIntradayChartRef.current && techIntradayContainerRef.current) {
        techIntradayChartRef.current.applyOptions({ width: techIntradayContainerRef.current.clientWidth });
      }
      if (shIndexChartRef.current && shIndexContainerRef.current) {
        shIndexChartRef.current.applyOptions({ width: shIndexContainerRef.current.clientWidth });
      }
      if (lianbanChartRef.current && lianbanWrapContainerRef.current) {
        lianbanChartRef.current.applyOptions({ width: lianbanWrapContainerRef.current.clientWidth });
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // 拉取当日科技情绪分时数据 + 5日数据
  useEffect(() => {
    const fetchIntraday = async () => {
      try {
        const res = await axios.get(`/tech_emotion_intraday`);
        const today = dayjs().format('YYYYMMDD');
        const todayData = res.data?.data?.[today] || [];
        setTechIntradayData(todayData);

        // 检查当日分时是否达到冰点（<= -39），若是则标记 hasIce
        const hasIce = todayData.some(item =>
          item.value !== null && item.value !== undefined && !isNaN(item.value) && Number(item.value) <= -39
        );
        if (hasIce) {
          try {
            await axios.post(`/mark_tech_index_ice`);
          } catch (e) {
            console.error('标记冰点失败:', e);
          }
        }
      } catch (err) {
        console.error('Fetch tech emotion intraday failed:', err);
      }
    };

    const fetch5Day = async () => {
      try {
        const res = await axios.get(`/tech_emotion_intraday_5day`);
        setTechIntraday5DayData(res.data?.data || {});
      } catch (err) {
        console.error('Fetch tech emotion intraday 5day failed:', err);
      }
    };

    fetchIntraday();
    fetch5Day();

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

    schedulePoll(fetchIntraday, 60 * 1000);
    schedulePoll(fetch5Day, 60 * 1000);

    return () => {
      timers.forEach(clearTimeout);
    };
  }, []);

  // 渲染科技情绪分时图（当日或5日模式）
  useEffect(() => {
    if (intradayMode === 'today') {
      if (techIntradayData.length > 0 && techIntradayContainerRef.current) {
        renderTechIntradayChart(techIntradayData);
      }
    } else {
      const hasData = Object.keys(techIntraday5DayData).length > 0 &&
        Object.values(techIntraday5DayData).some(arr => arr && arr.length > 0);
      if (hasData && techIntradayContainerRef.current) {
        renderTechIntraday5DayChart(techIntraday5DayData);
      }
    }
  }, [intradayMode, techIntradayData, techIntraday5DayData]);

  const renderTechIntradayChart = (intradayData) => {
    if (techIntradayChartRef.current) {
      techIntradayChartRef.current.remove();
    }

    const chart = createBaseChart(techIntradayContainerRef.current, 300);
    techIntradayChartRef.current = chart;

    const today = dayjs().format('YYYY-MM-DD');

    const chartData = intradayData.map(item => {
      const timeStr = item.time;
      const hh = timeStr.substring(0, 2);
      const mm = timeStr.substring(2, 4);
      const value = parseFloat(item.value) || 0;
      return {
        time: dayjs(`${today} ${hh}:${mm}`).unix(),
        value: value,
        color: value >= 0 ? '#f5222d' : '#52c41a',
      };
    }).sort((a, b) => a.time - b.time);

    const series = chart.addLineSeries({
      color: '#722ed1',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });

    series.setData(chartData);

    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => {
        return dayjs.unix(time).format('HH:mm');
      },
      secondsVisible: false,
    });

    chart.applyOptions({
      localization: {
        timeFormatter: (time) => {
          return dayjs.unix(time).format('HH:mm');
        },
      },
    });

    chart.timeScale().fitContent();
  };

  // 渲染最近5日科技情绪分时图：使用 UNIX 时间戳拼接5天数据为连贯折线
  // 不同日期不同时间戳，避免多日数据在 0925-1500 轴上重叠
  const renderTechIntraday5DayChart = (dataMap) => {
    if (techIntradayChartRef.current) {
      techIntradayChartRef.current.remove();
    }

    const chart = createBaseChart(techIntradayContainerRef.current, 300);
    techIntradayChartRef.current = chart;

    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    techIntradayContainerRef.current.appendChild(tooltip);

    // 为每天分配一个颜色，便于区分
    const dayColors = ['#722ed1', '#1677ff', '#13c2c2', '#fa8c16', '#eb2f96'];
    const sortedDates = Object.keys(dataMap).sort();
    const dayColorMap = {};
    sortedDates.forEach((date, idx) => {
      dayColorMap[date] = dayColors[idx % dayColors.length];
    });

    const allData = [];
    sortedDates.forEach(date => {
      const records = dataMap[date] || [];
      records.forEach(item => {
        const timeStr = item.time;
        if (!timeStr || timeStr.length < 4) return;
        const hh = timeStr.substring(0, 2);
        const mm = timeStr.substring(2, 4);
        const value = parseFloat(item.value) || 0;
        const dateStr = `${date.substring(0, 4)}-${date.substring(4, 6)}-${date.substring(6, 8)}`;
        allData.push({
          time: dayjs(`${dateStr} ${hh}:${mm}`).unix(),
          value: value,
          color: value >= 0 ? '#f5222d' : '#52c41a',
          date: date,
          rawTime: timeStr,
          dayColor: dayColorMap[date],
        });
      });
    });

    // 排序并去重相同时间戳（轻量图表要求严格升序且无重复）
    allData.sort((a, b) => a.time - b.time);
    const deduped = [];
    let lastTime = null;
    allData.forEach(d => {
      if (d.time !== lastTime) {
        deduped.push(d);
        lastTime = d.time;
      }
    });

    const series = chart.addLineSeries({
      color: '#722ed1',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });

    series.setData(deduped);

    // 0 轴基准线
    const baselineSeries = chart.addLineSeries({
      color: '#ff4d4f',
      lineWidth: 1,
      lineStyle: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    baselineSeries.setData(deduped.map(d => ({ time: d.time, value: 0 })));

    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => {
        return dayjs.unix(time).format('MM-DD HH:mm');
      },
      secondsVisible: false,
    });

    chart.subscribeCrosshairMove((param) => {
      if (
        param.point === undefined ||
        !param.time ||
        param.point.x < 0 ||
        param.point.x > techIntradayContainerRef.current.clientWidth ||
        param.point.y < 0 ||
        param.point.y > 300
      ) {
        tooltip.style.display = 'none';
      } else {
        const dataPoint = deduped.find(d => d.time === param.time);
        if (dataPoint) {
          tooltip.style.display = 'block';
          const dateStr = `${dataPoint.date.substring(0, 4)}-${dataPoint.date.substring(4, 6)}-${dataPoint.date.substring(6, 8)}`;
          const hh = dataPoint.rawTime.substring(0, 2);
          const mm = dataPoint.rawTime.substring(2, 4);
          const value = dataPoint.value;
          tooltip.innerHTML = `
            <div class="tooltip-title">${dateStr} ${hh}:${mm}</div>
            <div class="tooltip-item">
              <span class="label">科技情绪:</span>
              <span class="value ${value >= 0 ? 'up' : 'down'}">${value.toFixed(2)}</span>
            </div>
          `;
          let x = param.point.x + 15;
          const y = param.point.y + 15;
          if (x > techIntradayContainerRef.current.clientWidth - 160) {
            x = param.point.x - 175;
          }
          tooltip.style.left = x + 'px';
          tooltip.style.top = y + 'px';
        }
      }
    });

    chart.applyOptions({
      localization: {
        timeFormatter: (time) => {
          return dayjs.unix(time).format('MM-DD HH:mm');
        },
      },
    });

    chart.timeScale().fitContent();
  };

  const createBaseChart = (container, height = 500) => {
    return createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#333',
        fontSize: 12,
      },
      width: container.clientWidth,
      height: height,
      grid: {
        vertLines: { color: '#f0f0f0' },
        horzLines: { color: '#f0f0f0' },
      },
      timeScale: {
        borderColor: '#D1D4DC',
        timeVisible: true,
        fixLeftEdge: true,
        fixRightEdge: true,
      },
      rightPriceScale: {
        borderColor: '#D1D4DC',
        autoScale: true,
      },
      handleScroll: false,
      handleScale: false,
      crosshair: {
        mode: 0,
      },
    });
  };

  // ============ 连板情绪图表（上证指数K线 + 连板情绪折线，双图联动 tooltip） ============

  // 复用/新建 tooltip 容器，避免多次渲染产生重复节点
  const ensureTooltip = (container, tooltipRef) => {
    container.querySelectorAll('.chart-tooltip').forEach((el) => el.remove());
    const el = document.createElement('div');
    el.className = 'chart-tooltip';
    container.appendChild(el);
    tooltipRef.current = el;
    return el;
  };

  // 将 tooltip 定位到数据点坐标附近，并做边界收敛
  const placeTooltip = (container, tooltip, x, y) => {
    if (!container || !tooltip || x === null || x === undefined) return;
    tooltip.style.display = 'block';
    const w = tooltip.offsetWidth || 170;
    const h = tooltip.offsetHeight || 110;
    let left = x + 14;
    if (left + w > container.clientWidth - 8) left = x - w - 14;
    if (left < 8) left = 8;
    let top = (y === null || y === undefined ? 20 : y) + 14;
    if (top + h > container.clientHeight - 8) {
      top = (y === null || y === undefined ? 20 : y) - h - 14;
    }
    if (top < 8) top = 8;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  const hideLianbanTooltips = () => {
    if (shIndexTooltipRef.current) shIndexTooltipRef.current.style.display = 'none';
    if (lianbanTooltipRef.current) lianbanTooltipRef.current.style.display = 'none';
  };

  const buildShIndexTooltip = (dateStr, point) => {
    const change = point.change;
    const changeText = change === null || change === undefined
      ? '--'
      : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`;
    const changeCls = change > 0 ? 'up' : change < 0 ? 'down' : '';
    return `
      <div class="tooltip-title">${dayjs(dateStr).format('YYYY-MM-DD')}</div>
      <div class="tooltip-item"><span class="label">开盘:</span><span class="value">${point.open.toFixed(2)}</span></div>
      <div class="tooltip-item"><span class="label">最高:</span><span class="value">${point.high.toFixed(2)}</span></div>
      <div class="tooltip-item"><span class="label">最低:</span><span class="value">${point.low.toFixed(2)}</span></div>
      <div class="tooltip-item"><span class="label">收盘:</span><span class="value">${point.close.toFixed(2)}</span></div>
      <div class="tooltip-item"><span class="label">涨跌:</span><span class="value ${changeCls}">${changeText}</span></div>
    `;
  };

  const buildLianbanTooltip = (dateStr, point) => {
    const { value, phase, summary } = point;
    return `
      <div class="tooltip-title">${dayjs(dateStr).format('YYYY-MM-DD')}</div>
      <div class="tooltip-item"><span class="label">连板情绪:</span><span class="value ${value >= 0 ? 'up' : 'down'}">${value}</span></div>
      ${phase ? `<div class="tooltip-item"><span class="label">阶段:</span><span class="value">${phase}</span></div>` : ''}
      <div class="tooltip-item"><span class="label">涨停数:</span><span class="value up">${summary?.totalCount ?? '--'}</span></div>
      <div class="tooltip-item"><span class="label">连板数:</span><span class="value">${summary?.lianbanCount ?? '--'}</span></div>
    `;
  };

  // 双图联动：在任一图表 hover 某日期时，两个图表同时展示该日期的 tooltip
  // 若某图表不存在该日期数据，则该图表不出 tooltip（连板情绪无反应）
  const applyLianbanHover = (dateStr) => {
    // 上证指数 tooltip
    const shPoint = shIndexDataMapRef.current[dateStr];
    const shTooltip = shIndexTooltipRef.current;
    if (shTooltip && shPoint && shIndexChartRef.current && shIndexSeriesRef.current) {
      const x = shIndexChartRef.current.timeScale().timeToCoordinate(dateStr);
      if (x !== null && x !== undefined) {
        shTooltip.innerHTML = buildShIndexTooltip(dateStr, shPoint);
        const y = shIndexSeriesRef.current.priceToCoordinate(shPoint.close);
        placeTooltip(shIndexContainerRef.current, shTooltip, x, y);
      } else {
        shTooltip.style.display = 'none';
      }
    } else if (shTooltip) {
      shTooltip.style.display = 'none';
    }

    // 连板情绪 tooltip
    const lbPoint = lianbanDataMapRef.current[dateStr];
    const lbTooltip = lianbanTooltipRef.current;
    if (lbTooltip && lbPoint && lianbanChartRef.current && lianbanLineSeriesRef.current) {
      const x = lianbanChartRef.current.timeScale().timeToCoordinate(dateStr);
      if (x !== null && x !== undefined) {
        lbTooltip.innerHTML = buildLianbanTooltip(dateStr, lbPoint);
        const y = lianbanLineSeriesRef.current.priceToCoordinate(lbPoint.value);
        placeTooltip(lianbanWrapContainerRef.current, lbTooltip, x, y);
      } else {
        lbTooltip.style.display = 'none';
      }
    } else if (lbTooltip) {
      lbTooltip.style.display = 'none';
    }

    // 仅当该日期存在连板数据时才更新题材面板，避免上证指数独有的日期导致面板无反应
    if (lbPoint && dateStr !== lianbanHoverDate) {
      setLianbanHoverDate(dateStr);
    }
  };

  // 上证指数 K 线图
  const renderShIndexChart = (data) => {
    const container = shIndexContainerRef.current;
    if (!container) return;
    if (shIndexChartRef.current) {
      shIndexChartRef.current.remove();
      shIndexChartRef.current = null;
    }

    const chart = createBaseChart(container, 350);
    shIndexChartRef.current = chart;
    ensureTooltip(container, shIndexTooltipRef);

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#f5222d',
      downColor: '#52c41a',
      borderVisible: false,
      wickUpColor: '#f5222d',
      wickDownColor: '#52c41a',
    });
    shIndexSeriesRef.current = candleSeries;

    const bars = [];
    data.forEach((item) => {
      const d = String(item.trade_date);
      if (!/^\d{8}$/.test(d)) return;
      if (item.open_px == null || item.high_px == null || item.low_px == null || item.close_px == null) return;
      const time = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
      bars.push({
        time,
        open: item.open_px,
        high: item.high_px,
        low: item.low_px,
        close: item.close_px,
        change: typeof item.change === 'number' ? item.change : null,
      });
    });
    bars.sort((a, b) => a.time.localeCompare(b.time));

    const map = {};
    const chartData = bars.map((bar, idx) => {
      if (bar.change === null && idx > 0 && bars[idx - 1].close) {
        bar.change = ((bar.close - bars[idx - 1].close) / bars[idx - 1].close) * 100;
      }
      map[bar.time] = bar;
      return { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
    });
    shIndexDataMapRef.current = map;
    candleSeries.setData(chartData);

    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => dayjs(time).format('MM-DD'),
    });
    chart.applyOptions({
      localization: { timeFormatter: (time) => dayjs(time).format('YYYY-MM-DD') },
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param || param.point === undefined || !param.time) {
        hideLianbanTooltips();
        return;
      }
      applyLianbanHover(String(param.time));
    });

    chart.timeScale().fitContent();
  };

  // 连板情绪折线图
  const renderLianbanChart = (series) => {
    const container = lianbanWrapContainerRef.current;
    if (!container) return;
    if (lianbanChartRef.current) {
      lianbanChartRef.current.remove();
      lianbanChartRef.current = null;
    }

    const chart = createBaseChart(container, 350);
    lianbanChartRef.current = chart;
    ensureTooltip(container, lianbanTooltipRef);

    const areaSeries = chart.addAreaSeries({
      lineColor: '#fa8c16',
      topColor: 'rgba(250, 140, 22, 0.25)',
      bottomColor: 'rgba(250, 140, 22, 0)',
      lineWidth: 3,
      priceFormat: { type: 'price', precision: 0, minMove: 1 },
    });
    lianbanLineSeriesRef.current = areaSeries;

    const map = {};
    const chartData = series
      .filter((d) => d.temperature !== null && d.temperature !== undefined)
      .map((d) => {
        const time = `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`;
        map[time] = { time, value: d.temperature, phase: d.phase, summary: d.summary };
        return { time, value: d.temperature };
      })
      .sort((a, b) => a.time.localeCompare(b.time));
    lianbanDataMapRef.current = map;
    areaSeries.setData(chartData);

    // 标识「上证指数 3 日线斜率由负转正」的交易日（仅落在连板情绪已有数据的日期上）
    const turnPosDates = getShMa3TurnPosDates(indexKlineData?.shangzhengData);
    const turnMarkers = chartData
      .filter((d) => turnPosDates.has(d.time.replace(/-/g, '')))
      .map((d) => ({
        time: d.time,
        position: 'belowBar',
        color: '#f5222d',
        shape: 'arrowUp',
        text: '指数转正',
        size: 2,
      }));
    if (turnMarkers.length) areaSeries.setMarkers(turnMarkers);

    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => dayjs(time).format('MM-DD'),
    });
    chart.applyOptions({
      localization: { timeFormatter: (time) => dayjs(time).format('YYYY-MM-DD') },
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param || param.point === undefined || !param.time) {
        hideLianbanTooltips();
        return;
      }
      applyLianbanHover(String(param.time));
    });

    chart.timeScale().fitContent();
  };

  // 渲染大盘成交量折线图：展示当日 amountChangeDiff（较昨日成交量增减，亿）
  const renderAmountChart = (amountData) => {
    if (amountChartRef.current) {
      amountChartRef.current.remove();
    }
    const chart = createBaseChart(amountContainerRef.current, 320);
    amountChartRef.current = chart;

    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    amountContainerRef.current.appendChild(tooltip);

    const chartData = amountData.map(item => {
      const diff = parseFloat(item.amountChangeDiff);
      const total = parseFloat(item.totalAmount);
      return {
        time: formatChartDate(item.date),
        value: Number.isFinite(diff) ? diff : 0,
        totalAmount: Number.isFinite(total) ? total : null,
      };
    }).sort((a, b) => a.time.localeCompare(b.time));

    const lineSeries = chart.addLineSeries({
      color: '#1677ff',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });
    lineSeries.setData(chartData);

    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => {
        return dayjs(time).format('MM-DD');
      },
    });

    chart.subscribeCrosshairMove((param) => {
      if (
        param.point === undefined ||
        !param.time ||
        param.point.x < 0 ||
        param.point.x > amountContainerRef.current.clientWidth ||
        param.point.y < 0 ||
        param.point.y > 320
      ) {
        tooltip.style.display = 'none';
      } else {
        const dateStr = param.time;
        const dataPoint = chartData.find(d => d.time === dateStr);

        if (dataPoint) {
          tooltip.style.display = 'block';
          const { value, totalAmount } = dataPoint;
          tooltip.innerHTML = `
             <div class="tooltip-title">${dayjs(dateStr).format('YYYY-MM-DD')}（周${'日一二三四五六'[dayjs(dateStr).day()]}）</div>
             <div class="tooltip-item">
               <span class="label">较昨日增减:</span>
               <span class="value ${value >= 0 ? 'up' : 'down'}">${value.toFixed(2)}亿</span>
             </div>
             ${totalAmount !== null && totalAmount !== undefined ? `
             <div class="tooltip-item">
               <span class="label">成交量:</span>
               <span class="value">${totalAmount.toFixed(2)}亿</span>
             </div>
             ` : ''}
           `;

          let x = param.point.x + 15;
          const y = param.point.y + 15;

          if (x > amountContainerRef.current.clientWidth - 150) {
            x = param.point.x - 165;
          }

          tooltip.style.left = x + 'px';
          tooltip.style.top = y + 'px';
        }
      }
    });

    chart.applyOptions({
      localization: {
        timeFormatter: (time) => {
          return dayjs(time).format('YYYY-MM-DD');
        },
      },
    });

    // 基准线（0 轴）
    const baselineSeries = chart.addLineSeries({
      color: '#ff4d4f',
      lineWidth: 1,
      lineStyle: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    baselineSeries.setData(chartData.map(d => ({ time: d.time, value: 0 })));

    chart.timeScale().fitContent();
  };

  // 渲染赚钱效应折线图：逐点着色，占比 > 50% 红色、< 50% 绿色（等于 50% 蓝色），并绘制 50% 基准虚线
  const renderMoneyEffectChart = (effectData) => {
    if (moneyEffectChartRef.current) {
      moneyEffectChartRef.current.remove();
    }
    const chart = createBaseChart(moneyEffectContainerRef.current, 320);
    moneyEffectChartRef.current = chart;

    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    moneyEffectContainerRef.current.appendChild(tooltip);

    const chartData = (effectData || [])
      .filter(item => item && item.pct != null && Number.isFinite(Number(item.pct)))
      .map(item => {
        const pct = Number(item.pct);
        return {
          time: formatChartDate(item.date),
          value: pct,
          color: pct > 50 ? '#ef232a' : pct < 50 ? '#089981' : '#1677ff',
          upCount: item.upCount,
          validCount: item.validCount,
          blockDate: item.blockDate,
          topBlocks: Array.isArray(item.topBlocks) ? item.topBlocks : [],
        };
      })
      .sort((a, b) => a.time.localeCompare(b.time));

    const lineSeries = chart.addLineSeries({
      color: '#1677ff',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: 1,
        minMove: 0.1,
      },
    });
    lineSeries.setData(chartData);

    // 50% 基准虚线
    const baselineSeries = chart.addLineSeries({
      color: '#8c8c8c',
      lineWidth: 1,
      lineStyle: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    baselineSeries.setData(chartData.map(d => ({ time: d.time, value: 50 })));

    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => dayjs(time).format('MM-DD'),
    });

    chart.subscribeCrosshairMove((param) => {
      if (
        param.point === undefined ||
        !param.time ||
        param.point.x < 0 ||
        param.point.x > moneyEffectContainerRef.current.clientWidth ||
        param.point.y < 0 ||
        param.point.y > 320
      ) {
        tooltip.style.display = 'none';
      } else {
        const dateStr = param.time;
        const dataPoint = chartData.find(d => d.time === dateStr);
        if (dataPoint) {
          tooltip.style.display = 'block';
          const { value, upCount, validCount, blockDate, topBlocks } = dataPoint;
          const blockDateStr = blockDate ? `${String(blockDate).substring(0, 4)}-${String(blockDate).substring(4, 6)}-${String(blockDate).substring(6, 8)}` : '--';
          const blockLines = topBlocks.map(b => `
             <div class="tooltip-item">
               <span class="label">${b.blockName}:</span>
               <span class="value ${Number(b.avgChange) >= 0 ? 'up' : 'down'}">
                 ${Number(b.avgChange) >= 0 ? '+' : ''}${Number(b.avgChange).toFixed(2)}%（${b.stockCount}股）
               </span>
             </div>
           `).join('');
          tooltip.innerHTML = `
             <div class="tooltip-title">${dayjs(dateStr).format('YYYY-MM-DD')}（周${'日一二三四五六'[dayjs(dateStr).day()]}）</div>
             <div class="tooltip-item">
               <span class="label">上涨占比:</span>
               <span class="value ${value >= 50 ? 'up' : 'down'}">${value.toFixed(1)}%</span>
             </div>
             <div class="tooltip-item">
               <span class="label">上涨/有效:</span>
               <span class="value">${upCount}/${validCount}</span>
             </div>
             <div class="tooltip-item">
               <span class="label">板块基准日:</span>
               <span class="value">${blockDateStr}</span>
             </div>
             ${blockLines}
           `;

          let x = param.point.x + 15;
          const y = param.point.y + 15;
          if (x > moneyEffectContainerRef.current.clientWidth - 200) {
            x = param.point.x - 215;
          }
          tooltip.style.left = x + 'px';
          tooltip.style.top = y + 'px';
        }
      }
    });

    chart.applyOptions({
      localization: {
        timeFormatter: (time) => dayjs(time).format('YYYY-MM-DD'),
      },
    });

    chart.timeScale().fitContent();
  };

  // 赚钱效应折线图（科技情绪 tab 底部）：数据就绪且 tab 激活时渲染
  useEffect(() => {
    if (activeTab !== 'realTime') return;
    if (moneyEffectData.length > 0 && moneyEffectContainerRef.current) {
      renderMoneyEffectChart(moneyEffectData);
    }
  }, [activeTab, moneyEffectData]);

  const renderTechChart = (techData) => {
    if (techChartRef.current) {
      techChartRef.current.remove();
    }
    const themeColor = getThemeColor();
    const chart = createBaseChart(techContainerRef.current);
    techChartRef.current = chart;

    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    techContainerRef.current.appendChild(tooltip);

    const chartData = techData.map(item => {
      const value = parseFloat(item.changeSumResult) || 0;
      return {
        time: formatChartDate(item.date),
        value: value,
      };
    }).sort((a, b) => a.time.localeCompare(b.time));

    const lineSeries = chart.addLineSeries({
      color: '#722ed1',
      lineWidth: 3,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });
    lineSeries.setData(chartData);

    let prevEma = null;
    const emaAlpha = 2 / (3 + 1);
    const ma3Data = chartData
      .map((item, index) => {
        if (index < 2) return null;
        if (prevEma === null) {
          prevEma = (chartData[index - 2].value + chartData[index - 1].value + item.value) / 3;
          return { time: item.time, value: prevEma };
        }
        const currentEma = (item.value - prevEma) * emaAlpha + prevEma;
        prevEma = currentEma;
        return { time: item.time, value: currentEma };
      })
      .filter(Boolean);

    const ma3Series = chart.addLineSeries({
      color: themeColor,
      lineWidth: 2,
      lineStyle: 2,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });
    ma3Series.setData(ma3Data);

    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => {
        return dayjs(time).format('MM-DD');
      },
    });

    chart.subscribeCrosshairMove((param) => {
      if (
        param.point === undefined ||
        !param.time ||
        param.point.x < 0 ||
        param.point.x > techContainerRef.current.clientWidth ||
        param.point.y < 0 ||
        param.point.y > 500
      ) {
        tooltip.style.display = 'none';
      } else {
        const dateStr = param.time;
        const dataPoint = chartData.find(d => d.time === dateStr);
        const ma3Point = ma3Data.find(d => d.time === dateStr);
        const phasePoint = emotionCycleData.find((d) => formatChartDate(d.tradeDate) === dateStr);

        if (dataPoint) {
          tooltip.style.display = 'block';
          const { value } = dataPoint;
          const ma3Value = ma3Point?.value;

          tooltip.innerHTML = `
             <div class="tooltip-title">${dayjs(dateStr).format('YYYY-MM-DD')}（周${'日一二三四五六'[dayjs(dateStr).day()]}）</div>
             <div class="tooltip-item">
               <span class="label">科技情绪指数:</span>
               <span class="value ${value >= 0 ? 'up' : 'down'}">${value.toFixed(2)}</span>
             </div>
             ${ma3Value !== undefined && ma3Value !== null ? `
             <div class="tooltip-item">
               <span class="label">三日EMA:</span>
               <span class="value ${ma3Value >= 0 ? 'up' : 'down'}">${ma3Value.toFixed(2)}</span>
             </div>
             ` : ''}
             
           `;

          let x = param.point.x + 15;
          const y = param.point.y + 15;

          if (x > techContainerRef.current.clientWidth - 150) {
            x = param.point.x - 165;
          }

          tooltip.style.left = x + 'px';
          tooltip.style.top = y + 'px';
        }
      }
    });

    chart.applyOptions({
      localization: {
        timeFormatter: (time) => {
          return dayjs(time).format('YYYY-MM-DD');
        },
      },
    });

    const baselineSeries = chart.addLineSeries({
      color: '#ff4d4f',
      lineWidth: 1,
      lineStyle: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    baselineSeries.setData(chartData.map(d => ({ time: d.time, value: 0 })));

    chart.timeScale().fitContent();
  };

  const renderChart = (historyData) => {
    if (chartRef.current) {
      chartRef.current.remove();
    }

    const themeColor = getThemeColor();
    const chart = createBaseChart(containerRef.current);
    chartRef.current = chart;

    // 创建 Tooltip 元素
    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    containerRef.current.appendChild(tooltip);

    const lineSeries = chart.addLineSeries({
      color: themeColor,
      lineWidth: 3,
      priceFormat: {
        type: 'price',
        precision: 2,
        minMove: 0.01,
      },
    });

    // 准备数据
    const chartData = historyData.map(item => {
      const dateStr = String(item.date);
      const year = dateStr.substring(0, 4);
      const month = dateStr.substring(4, 6);
      const day = dateStr.substring(6, 8);
      const formattedDate = `${year}-${month}-${day}`;

      return {
        time: formattedDate,
        value: parseFloat(item.emotion) || 0,
        // 保存原始数据供 tooltip 使用
        detail: item
      };
    }).sort((a, b) => a.time.localeCompare(b.time));

    lineSeries.setData(chartData);

    // 设置 X 轴日期格式化
    chart.timeScale().applyOptions({
      tickMarkFormatter: (time) => {
        return dayjs(time).format('MM-DD');
      },
    });

    // 订阅十字光标移动事件
    chart.subscribeCrosshairMove((param) => {
      if (
        param.point === undefined ||
        !param.time ||
        param.point.x < 0 ||
        param.point.x > containerRef.current.clientWidth ||
        param.point.y < 0 ||
        param.point.y > 500
      ) {
        tooltip.style.display = 'none';
      } else {
        const dateStr = param.time;
        const dataPoint = chartData.find(d => d.time === dateStr);

        if (dataPoint) {
          tooltip.style.display = 'block';
          const { detail, value } = dataPoint;
          const { up_num, down_num, up_ratio } = detail.originData;

          tooltip.innerHTML = `
             <div class="tooltip-title">${dayjs(dateStr).format('YYYY-MM-DD')}</div>
             <div class="tooltip-item">
               <span class="label">情绪指数:</span>
               <span class="value ${value >= 0 ? 'up' : 'down'}">${value.toFixed(2)}</span>
             </div>
             <div class="tooltip-item">
               <span class="label">涨停板:</span>
               <span class="value up">${up_num}</span>
             </div>
             <div class="tooltip-item">
               <span class="label">跌停板:</span>
               <span class="value down">${down_num}</span>
             </div>
             <div class="tooltip-item">
               <span class="label">封板率:</span>
               <span class="value">${up_ratio}%</span>
             </div>
           `;

          let x = param.point.x + 15;
          const y = param.point.y + 15;

          if (x > containerRef.current.clientWidth - 150) {
            x = param.point.x - 165;
          }

          tooltip.style.left = x + 'px';
          tooltip.style.top = y + 'px';
        }
      }
    });

    // 添加基准线 (0 轴)
    const baselineSeries = chart.addLineSeries({
      color: '#ff4d4f',
      lineWidth: 1,
      lineStyle: 2, // 虚线
      priceLineVisible: false,
      lastValueVisible: false,
    });

    baselineSeries.setData(chartData.map(d => ({ time: d.time, value: 0 })));

    chart.timeScale().fitContent();
  };

  const sumResult = useMemo(() => {
    if (!sumDateRange || sumDateRange.length !== 2 || techIndexData.length === 0) {
      return { sum: 0, count: 0, avg: 0 };
    }

    const [startDate, endDate] = sumDateRange;
    const startStr = startDate.format('YYYYMMDD');
    const endStr = endDate.format('YYYYMMDD');

    const filteredData = techIndexData.filter(item => {
      const itemDate = String(item.date);
      return itemDate >= startStr && itemDate <= endStr;
    });

    const sum = filteredData.reduce((acc, item) => {
      const value = parseFloat(item.changeSumResult) || 0;
      return acc + value;
    }, 0);

    const count = filteredData.length;
    const avg = count > 0 ? sum / count : 0;

    return { sum, count, avg };
  }, [sumDateRange, techIndexData]);

  const explanationBlock = (
    <Collapse defaultActiveKey={[]} className="emotion-cycle-explanation">
      <Collapse.Panel header="📖 说明解释" key="1">
        <ul className="explanation-list">
          <li><span className="explanation-label">上涨初期</span>：三日线斜率持续抬高，k 线也逐渐升高，例如20260615-20260617</li>
          <li><span className="explanation-label">上涨末期</span>：三日线斜率持续降低，k 线还在升高，例如20260618-20260622。说明后排有股票开始掉队了。这个时候往往是上涨的末期</li>
          <li><span className="explanation-label">高位横盘震荡期</span>：三日线斜率在下面，而紫色线强弱差距值先低后高。这说明现在并非全面普涨，而是结构型分化，部分股票在走二波上涨，而其他股票都已经开始下跌了。例如 20260617-20260630：这里其实是海外算力链掉队，而国产半导体在强势上涨导致的分化</li>
          <li><span className="explanation-label">全面退潮期</span>：三日线和强弱差距线同时掉头向下，也就是紫色线和蓝色线同时降低。例如20260701-20260702</li>
          <li><span className="explanation-label">低位横盘震荡期</span>：三日线蓝色线向上，强弱差距线紫色线向下。说明之前的高位强势股补跌，低位补涨上来，此时强弱差距值变小。而之前大跌的开始止跌，并且还有新的低位补涨顶上，所以整体三日线斜率开始向上。例如 20260717</li>
          <li className="explanation-summary">
            <span className="explanation-label">总结</span>：
            <div>1. 蓝色线和紫色线同时向上，说明是健康上涨。</div>
            <div>2. 蓝色线向下紫色线向上，说明结构型分化，有些开始掉队，其他的还在上涨，但是这种状态不可能持续，如果是高位最终一定是紫色和蓝色同时拐头向下，如果是低位高位股必须要补跌，最终导致的结果就是蓝色线和紫色线之间的距离变小。</div>
            <div>3. 蓝色线和紫色线同时向下，全面退潮。</div>
            <div>4. 蓝色线向上紫色线向下，说明高位股补跌，前期大跌的止跌企稳。</div>
          </li>
        </ul>
      </Collapse.Panel>
    </Collapse>
  );

  // 连板情绪：单日涨停题材（题材默认折叠，展开后展示涨停个股，点击股票打开公共 K 线组件）
  const renderLianbanDayThemes = (day) => (
    <div className="lianban-theme-day" key={day.date}>
      <div className="lianban-theme-day-header">
        <span className="lianban-theme-date">{day.pageDate || formatDateStr(day.date)}</span>
        {day.sentiment?.phase && <Tag color="purple">{day.sentiment.phase}</Tag>}
        <Tag color="orange">温度 {day.sentiment?.temperature ?? '--'}</Tag>
        <Tag color="red">涨停 {day.summary?.totalCount ?? 0}</Tag>
        <Tag>连板 {day.summary?.lianbanCount ?? 0}</Tag>
      </div>
      <Collapse
        size="small"
        className="lianban-theme-collapse"
        items={(day.themes || []).map((theme) => ({
          key: `${day.date}-${theme.rank}-${theme.board}`,
          label: (
            <div className="lianban-theme-label">
              <span className="lianban-theme-name">{theme.board}</span>
              <span className="lianban-theme-count">{theme.count} 只</span>
            </div>
          ),
          children: (
            <div className="lianban-stock-list">
              {(theme.stocks || []).map((stock) => (
                <div
                  key={stock.code}
                  className="lianban-stock-item"
                  onClick={() => showKLine({ code: stock.marketCode || stock.code, stockName: stock.name })}
                >
                  <span className="lianban-stock-name">{stock.name}</span>
                  <span className="lianban-stock-code">{stock.code}</span>
                  {stock.lianbanText && (
                    <Tag color={Number(stock.lianbanCount) >= 2 ? 'red' : 'default'}>{stock.lianbanText}</Tag>
                  )}
                  {stock.leader && <Tag color="gold">龙头</Tag>}
                  <span className="lianban-stock-concept">{stock.concepts || stock.concept || ''}</span>
                </div>
              ))}
            </div>
          ),
        }))}
      />
    </div>
  );

  return (
    <div className="sentiment-page">
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <Title level={2} style={{ marginBottom: 4 }}>
            <CoffeeOutlined style={{ marginRight: '12px', color: '#722ed1' }} />
            情绪复盘
          </Title>
          <Text type="secondary">基于涨跌停家数、炸板率等指标量化市场情绪走势</Text>
        </div>
        <Button
          type="primary"
          icon={<ReloadOutlined />}
          loading={updating}
          onClick={handleUpdateEmotion}
        >
          更新当日数据
        </Button>
      </div>

      <Row gutter={[24, 24]}>
        <Col span={24}>
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={[
              {
                key: 'realTime',
                label: '科技情绪',
              },
              {
                key: 'cycle',
                label: '情绪周期',
              },
              {
                key: 'lianban',
                label: '连板情绪',
              },
            ]}
            style={{ marginBottom: '24px' }}
            size="large"
          />
        </Col>

        {activeTab === 'realTime' && (
          <>
            {indexKlineData && (
              <Col span={24}>
                <Divider orientation="left"><AreaChartOutlined /> 指数行情回顾</Divider>
                <Row gutter={[16, 16]}>
                  <Col span={8}>
                    <Card title="上证指数" bordered={false} className="index-kline-card">
                      <StockKLine data={indexKlineData.shangzhengData} height={350} />
                    </Card>
                  </Col>
                  <Col span={8}>
                    <Card title="创业板指" bordered={false} className="index-kline-card">
                      <StockKLine data={indexKlineData.chuangyebanData} height={350} />
                    </Card>
                  </Col>
                  <Col span={8}>
                    <Card title="科创50" bordered={false} className="index-kline-card">
                      <StockKLine data={indexKlineData.kechuangbanData} height={350} />
                    </Card>
                  </Col>
                </Row>
              </Col>
            )}

            <Col span={24}>
              <Card
                title={
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <span><LineChartOutlined /> 科技情绪分时图</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <Radio.Group
                        value={intradayMode}
                        onChange={(e) => setIntradayMode(e.target.value)}
                        size="small"
                        optionType="button"
                        buttonStyle="solid"
                      >
                        <Radio.Button value="today">当日</Radio.Button>
                        <Radio.Button value="5day">最近五日</Radio.Button>
                      </Radio.Group>
                      <Button
                        type="primary"
                        icon={<ReloadOutlined />}
                        onClick={async () => {
                          try {
                            await axios.post(`/update_emotion_data`);
                            const [resToday, res5Day] = await Promise.all([
                              axios.get(`/tech_emotion_intraday`),
                              axios.get(`/tech_emotion_intraday_5day`),
                            ]);
                            const today = dayjs().format('YYYYMMDD');
                            const todayData = resToday.data?.data?.[today] || [];
                            setTechIntradayData(todayData);
                            setTechIntraday5DayData(res5Day.data?.data || {});

                            const hasIce = todayData.some(item =>
                              item.value !== null && item.value !== undefined && !isNaN(item.value) && Number(item.value) <= -39
                            );
                            if (hasIce) {
                              try {
                                await axios.post(`/mark_tech_index_ice`);
                              } catch (e) {
                                console.error('标记冰点失败:', e);
                              }
                            }

                            toast.success('科技情绪分时数据已刷新');
                          } catch (err) {
                            console.error('Refresh tech emotion intraday failed:', err);
                            toast.error('刷新失败，请重试');
                          }
                        }}
                        size="small"
                      >
                        刷新
                      </Button>
                    </div>
                  </div>
                }
                bordered={false}
                className="chart-card"
              >
                {intradayMode === 'today' ? (
                  techIntradayData.length > 0 ? (
                    <div ref={techIntradayContainerRef} className="chart-container chart-container-intraday" />
                  ) : (
                    <div className="chart-placeholder">
                      <div className="chart-placeholder-icon">📈</div>
                      <div className="chart-placeholder-text">暂无当日分时数据</div>
                      <div className="chart-placeholder-hint">交易时段内（9:25-11:30, 13:00-15:00）每分钟自动更新</div>
                    </div>
                  )
                ) : (
                  Object.keys(techIntraday5DayData).length > 0 && Object.values(techIntraday5DayData).some(arr => arr && arr.length > 0) ? (
                    <div ref={techIntradayContainerRef} className="chart-container chart-container-intraday" />
                  ) : (
                    <div className="chart-placeholder">
                      <div className="chart-placeholder-icon">📈</div>
                      <div className="chart-placeholder-text">暂无最近五日分时数据</div>
                      <div className="chart-placeholder-hint">收盘后（15:01）自动缓存当日数据，最多保留最近5天</div>
                    </div>
                  )
                )}
              </Card>
            </Col>

            <Col span={24}>
              <Card
                title={
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span><LineChartOutlined /> 科技板块情绪</span>
                    <Button
                      type="primary"
                      icon={<ReloadOutlined />}
                      loading={updating}
                      onClick={handleUpdateEmotion}
                      size="small"
                    >
                      更新
                    </Button>
                  </div>
                }
                bordered={false}
                className="chart-card"
              >
                {loading ? (
                  <div className="loading-container"><Spin tip="加载中..." /></div>
                ) : techIndexData.length > 0 ? (
                  <>
                    <div ref={techContainerRef} className="chart-container" />
                    <div style={{ margin: '12px 0 4px', fontSize: 13, fontWeight: 500, userSelect: 'none' }}>
                      大盘成交量（较昨日增减，亿）
                    </div>
                    <div ref={amountContainerRef} className="chart-container chart-container-amount" />
                    <div className="sentiment-sum-module">
                      <div className="sentiment-sum-header">
                        <span className="sentiment-sum-label">时间范围</span>
                        <DatePicker.RangePicker
                          value={sumDateRange}
                          onChange={setSumDateRange}
                          format="YYYY-MM-DD"
                          style={{ width: '320px' }}
                        />
                      </div>
                      <div className="sentiment-sum-result">
                        <div className="sentiment-sum-item">
                          <span className="sentiment-sum-item-label">数据天数</span>
                          <span className="sentiment-sum-item-value">{sumResult.count} 天</span>
                        </div>
                        <div className="sentiment-sum-item">
                          <span className="sentiment-sum-item-label">情绪总和</span>
                          <span className={`sentiment-sum-item-value ${sumResult.sum >= 0 ? 'up' : 'down'}`}>
                            {sumResult.sum >= 0 ? '+' : ''}{sumResult.sum.toFixed(2)}
                          </span>
                        </div>
                        <div className="sentiment-sum-item">
                          <span className="sentiment-sum-item-label">日均情绪</span>
                          <span className={`sentiment-sum-item-value ${sumResult.avg >= 0 ? 'up' : 'down'}`}>
                            {sumResult.avg >= 0 ? '+' : ''}{sumResult.avg.toFixed(2)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <Alert message="暂无科技板块情绪数据" type="info" showIcon />
                )}
              </Card>
            </Col>

            <Col span={24}>
              <Card
                title={<span><LineChartOutlined /> 赚钱效应</span>}
                bordered={false}
                className="chart-card"
              >
                {moneyEffectData.length > 0 ? (
                  <>
                    <div ref={moneyEffectContainerRef} className="chart-container chart-container-amount" />
                    <div style={{ marginTop: 8, fontSize: 12, color: '#999', lineHeight: 1.6 }}>
                      口径：取上一交易日重点板块（排除银行）中涨幅前三（成分股数量 ≥ 5）的板块——若前三板块当日涨幅未全部为正，当日数值直接记 0%；
                      否则统计其全部成分股在当日的上涨个股占比。大于 50% 红色、低于 50% 绿色。历史数据落盘后不随板块成员变动重算，仅按日增量追加。
                    </div>
                  </>
                ) : (
                  <Alert message="暂无赚钱效应数据" type="info" showIcon />
                )}
              </Card>
            </Col>


          </>
        )}

        {activeTab === 'cycle' && (
          <Col span={24}>
            <Card
              title={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span><LineChartOutlined /> 情绪周期分析（基于MA3斜率分布）</span>
                  <Button
                    type="primary"
                    icon={<ReloadOutlined />}
                    onClick={refreshEmotionCycle}
                    size="small"
                  >
                    刷新数据
                  </Button>
                </div>
              }
              bordered={false}
              className="chart-card"
            >
              {emotionCycleLoading ? (
                <div className="loading-container"><Spin tip="加载中..." /></div>
              ) : emotionCycleData.length > 0 ? (
                showFullCycleData ? (
                  <>
                    {explanationBlock}
                    <div style={{ marginBottom: 12 }}>
                      <Radio.Group
                        value={klineBoard}
                        onChange={(e) => setKlineBoard(e.target.value)}
                        size="small"
                        optionType="button"
                        buttonStyle="solid"
                      >
                        <Radio.Button value="chuangyeban">创业板</Radio.Button>
                        <Radio.Button value="kechuangban">科创板</Radio.Button>
                      </Radio.Group>
                    </div>
                    <CustomKLineChart
                      klineData={indexKlineData?.[`${klineBoard}Data`] || []}
                      emotionCycleData={emotionCycleData}
                      onStockClick={showKLine}
                      showFullData={true}
                      onToggleCompact={() => setShowFullCycleData(false)}
                      hoveredEmotionData={hoveredEmotionData}
                      setHoveredEmotionData={setHoveredEmotionData}
                      hoveredStrengthGap={hoveredStrengthGap}
                      setHoveredStrengthGap={setHoveredStrengthGap}
                      isFixed={isFixed}
                      setIsFixed={setIsFixed}
                    />
                  </>
                ) : (
                  <Row gutter={[16, 16]}>
                    <Col span={16} style={{ width: 'calc(66.6667% - 100px)' }}>
                      {explanationBlock}
                      <div style={{ marginTop: 12, marginBottom: 12 }}>
                        <Radio.Group
                          value={klineBoard}
                          onChange={(e) => setKlineBoard(e.target.value)}
                          size="small"
                          optionType="button"
                          buttonStyle="solid"
                        >
                          <Radio.Button value="chuangyeban">创业板</Radio.Button>
                          <Radio.Button value="kechuangban">科创板</Radio.Button>
                        </Radio.Group>
                      </div>
                      <CustomKLineChart
                        klineData={indexKlineData?.[`${klineBoard}Data`] || []}
                        emotionCycleData={emotionCycleData}
                        onStockClick={showKLine}
                        showFullData={false}
                        onToggleFullData={() => setShowFullCycleData(true)}
                        hoveredEmotionData={hoveredEmotionData}
                        setHoveredEmotionData={setHoveredEmotionData}
                        hoveredStrengthGap={hoveredStrengthGap}
                        setHoveredStrengthGap={setHoveredStrengthGap}
                        isFixed={isFixed}
                        setIsFixed={setIsFixed}
                      />
                    </Col>
                    <Col span={8} style={{ width: 'calc(33.3333% + 500px)' }}>
                      {(hoveredEmotionData || isFixed) && (() => {
                        const currentDate = hoveredEmotionData?.tradeDate;
                        const currentIndex = emotionCycleData.findIndex(d => d.tradeDate === currentDate);
                        const prevDayData = currentIndex >= 0 && currentIndex + 1 < emotionCycleData.length 
                          ? emotionCycleData[currentIndex + 1] 
                          : null;
                        
                        const currentAllStocks = [
                          ...(hoveredEmotionData?.strongStocks || []).map(s => ({ ...s, type: 'strong' })),
                          ...(hoveredEmotionData?.weakStocks || []).map(s => ({ ...s, type: 'weak' }))
                        ].sort((a, b) => parseFloat(b.slope) - parseFloat(a.slope));
                        
                        const prevAllStocks = [
                          ...(prevDayData?.strongStocks || []).map(s => ({ ...s, type: 'strong' })),
                          ...(prevDayData?.weakStocks || []).map(s => ({ ...s, type: 'weak' }))
                        ].sort((a, b) => parseFloat(b.slope) - parseFloat(a.slope));
                        
                        const getRankChange = (stockCode) => {
                          if (prevAllStocks.length === 0) return null;
                          const currentRank = currentAllStocks.findIndex(s => s.stockCode === stockCode);
                          const prevRank = prevAllStocks.findIndex(s => s.stockCode === stockCode);
                          if (prevRank === -1 || currentRank === -1) return null;
                          return prevRank - currentRank;
                        };
                        
                        const strongStocksWithChange = (hoveredEmotionData?.strongStocks || []).map((stock) => {
                          const currentRank = currentAllStocks.findIndex(s => s.stockCode === stock.stockCode);
                          return {
                            ...stock,
                            rankChange: getRankChange(stock.stockCode),
                            currentRank: currentRank >= 0 ? currentRank : stock.slope > 0 ? 0 : 999
                          };
                        });
                        
                        const weakStocksWithChange = (hoveredEmotionData?.weakStocks || []).map((stock) => {
                          const currentRank = currentAllStocks.findIndex(s => s.stockCode === stock.stockCode);
                          return {
                            ...stock,
                            rankChange: getRankChange(stock.stockCode),
                            currentRank: currentRank >= 0 ? currentRank : stock.slope > 0 ? 0 : 999
                          };
                        });
                        
                        return (
                        <div className="custom-kline-tooltip-card right-column-card">
                          <div className="tooltip-header">
                            <span className="tooltip-date">{hoveredEmotionData?.tradeDate ? formatDateStr(hoveredEmotionData.tradeDate) : '-'}</span>
                            <span className="tooltip-status-tag" style={{ backgroundColor: statusCodeColorMap[hoveredEmotionData?.statusCode] || '#a0aec0' }}>
                              {statusCodeLabelMap[hoveredEmotionData?.statusCode] || '-'}
                            </span>
                            <Button
                              type="text"
                              icon={<CloseOutlined />}
                              onClick={() => setIsFixed(!isFixed)}
                              className="tooltip-unfix-btn"
                            >
                              {isFixed ? '取消固定' : '固定'}
                            </Button>
                          </div>
                          <div className="tooltip-phase">{hoveredEmotionData?.phase || '-'}</div>
                          <div className="tooltip-stats">
                            <div className="tooltip-stat-item">
                              <span className="stat-label">上涨</span>
                              <span className="stat-value up">{hoveredEmotionData?.stats?.upRatio || '-'}</span>
                            </div>
                            <div className="tooltip-stat-item">
                              <span className="stat-label">下跌</span>
                              <span className="stat-value down">{hoveredEmotionData?.stats?.downRatio || '-'}</span>
                            </div>
                            <div className="tooltip-stat-item">
                              <span className="stat-label">三日线斜率</span>
                              <span className={`stat-value ${parseFloat(hoveredEmotionData?.stats?.avgMarketSlope) >= 0 ? 'up' : 'down'}`}>
                                {parseFloat(hoveredEmotionData?.stats?.avgMarketSlope) >= 0 ? '+' : ''}{hoveredEmotionData?.stats?.avgMarketSlope || '-'}°
                              </span>
                            </div>
                            <div className="tooltip-stat-item">
                              <span className="stat-label">强弱差距</span>
                              <span className={`stat-value ${hoveredStrengthGap >= 0 ? 'up' : 'down'}`}>
                                {hoveredStrengthGap >= 0 ? '+' : ''}{hoveredStrengthGap}°
                              </span>
                            </div>
                          </div>
                          <div className="tooltip-reasoning">{hoveredEmotionData?.reasoning || '暂无分析'}</div>
                          
                          <div className="tooltip-stock-container">
                            <div className="tooltip-stock-column">
                              <div className="stock-column-header up">
                                <span>🚀 强势股({hoveredEmotionData?.strongStocks?.length || 0})</span>
                                <span className="stock-column-avg-slope">平均斜率: {calcAvgSlope(hoveredEmotionData?.strongStocks || []).toFixed(2)}°</span>
                              </div>
                              <div className="stock-list-header up">
                                <span className="stock-list-header-name">股票名称</span>
                                <span className="stock-list-header-slope">斜率</span>
                                <span className="stock-list-header-change">变化</span>
                              </div>
                              <div className="stock-list">
                                {strongStocksWithChange.map((stock) => (
                                  <div
                                    key={stock.stockCode}
                                    className="stock-item up"
                                    onClick={() => showKLine && showKLine({ code: stock.stockCode, stockName: stock.stockName })}
                                  >
                                    <span className="stock-name">{stock.stockName}</span>
                                    <span className="stock-slope">{stock.slope}°</span>
                                    <span className="stock-change">
                                      {stock.rankChange !== null ? (
                                        stock.rankChange > 0 
                                          ? <span className="rank-up">↑{stock.rankChange}</span>
                                          : stock.rankChange < 0 
                                            ? <span className="rank-down">↓{Math.abs(stock.rankChange)}</span>
                                            : <span className="rank-same">—</span>
                                      ) : (
                                        <span className="rank-same">—</span>
                                      )}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                            <div className="tooltip-stock-column">
                              <div className="stock-column-header down">
                                <span>💧 弱势股({hoveredEmotionData?.weakStocks?.length || 0})</span>
                                <span className="stock-column-avg-slope">平均斜率: {calcAvgSlope(hoveredEmotionData?.weakStocks || []).toFixed(2)}°</span>
                              </div>
                              <div className="stock-list-header down">
                                <span className="stock-list-header-name">股票名称</span>
                                <span className="stock-list-header-slope">斜率</span>
                                <span className="stock-list-header-change">变化</span>
                              </div>
                              <div className="stock-list">
                                {weakStocksWithChange.map((stock) => (
                                  <div
                                    key={stock.stockCode}
                                    className="stock-item down"
                                    onClick={() => showKLine && showKLine({ code: stock.stockCode, stockName: stock.stockName })}
                                  >
                                    <span className="stock-name">{stock.stockName}</span>
                                    <span className="stock-slope">{stock.slope}°</span>
                                    <span className="stock-change">
                                      {stock.rankChange !== null ? (
                                        stock.rankChange > 0 
                                          ? <span className="rank-up">↑{stock.rankChange}</span>
                                          : stock.rankChange < 0 
                                            ? <span className="rank-down">↓{Math.abs(stock.rankChange)}</span>
                                            : <span className="rank-same">—</span>
                                      ) : (
                                        <span className="rank-same">—</span>
                                      )}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        </div>
                        );
                      })()}
                    </Col>
                  </Row>
                )
              ) : (
                <Alert message="暂无情绪周期数据" type="info" showIcon />
              )}
            </Card>
          </Col>
        )}

        {activeTab === 'lianban' && (
          <>
            <Col span={24}>
              <Card
                title={<span><AreaChartOutlined /> 上证指数 K 线图</span>}
                bordered={false}
                className="chart-card"
              >
                {indexKlineData?.shangzhengData?.length ? (
                  <div ref={shIndexContainerRef} className="chart-container" style={{ height: '350px' }} />
                ) : (
                  <Alert message="暂无上证指数K线数据" type="info" showIcon />
                )}
              </Card>
            </Col>

            <Col span={24}>
              <Card
                title={<span><LineChartOutlined /> 连板情绪趋势（短线温度）</span>}
                bordered={false}
                className="chart-card"
                extra={
                  <Space size={8}>
                    <DatePicker.RangePicker
                      size="small"
                      allowClear={false}
                      value={lianbanRange ? [dayjs(lianbanRange[0]), dayjs(lianbanRange[1])] : null}
                      onChange={(vals) => {
                        if (vals && vals[0] && vals[1]) {
                          setLianbanRange([vals[0].format('YYYYMMDD'), vals[1].format('YYYYMMDD')]);
                        }
                      }}
                    />
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      loading={lianbanRefreshing}
                      onClick={handleRefreshLianban}
                    >
                      刷新
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      icon={<DownloadOutlined />}
                      loading={lianbanDownloading}
                      onClick={handleDownloadLianban}
                    >
                      下载
                    </Button>
                  </Space>
                }
              >
                {lianbanSeriesInRange.length ? (
                  <div ref={lianbanWrapContainerRef} className="chart-container" style={{ height: '350px' }} />
                ) : (
                  <Alert message="暂无连板情绪数据" type="info" showIcon />
                )}
              </Card>
            </Col>

            <Col span={24}>
              <Card
                title={<span><AppstoreOutlined /> 涨停题材（当日及前四日）</span>}
                bordered={false}
                className="chart-card"
              >
                {lianbanHoverDate ? (
                  lianbanWindowLoading && lianbanWindowDays.length === 0 ? (
                    <div className="loading-container"><Spin tip="加载中..." /></div>
                  ) : lianbanWindowDays.length ? (
                    <div className="lianban-theme-groups">
                      {lianbanWindowDays.map(renderLianbanDayThemes)}
                    </div>
                  ) : (
                    <Alert message="该日期暂无连板题材数据" type="info" showIcon />
                  )
                ) : (
                  <div className="lianban-hover-hint">将鼠标悬停在上方任一图表的某个日期上，查看当天及过去四天的涨停题材</div>
                )}
              </Card>
            </Col>
          </>
        )}
      </Row>

      <StockKLineModal
        visible={klineModalVisible}
        onCancel={() => setKlineModalVisible(false)}
        code={selectedStock?.code}
        stockInfo={{
          name: selectedStock?.stockName,
          code: selectedStock?.code
        }}
      />


    </div>
  );
};

export default Sentiment;
