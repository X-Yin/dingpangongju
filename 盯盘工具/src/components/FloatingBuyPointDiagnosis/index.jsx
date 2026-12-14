import { useState, useEffect, useCallback, useRef, memo } from 'react';
import { Drawer, Empty, Button, Space, Spin, Modal, Tooltip, Segmented, Input } from 'antd';
import { ReloadOutlined, HistoryOutlined, CheckCircleFilled, CloseCircleFilled, StarFilled, InfoCircleOutlined, RobotOutlined, CopyOutlined, SnippetsOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import dayjs from 'dayjs';
import { local_ip } from '../../constant';
import { fetchAbnormalBasis, fetchIndexQuotes, getAbnormalWindowRows } from '../../utils/abnormalAlert';
import { MODE_TECH_ATTACK, MODE_EXTREME_WIN, MODE_ATTACK_DEFENSE } from '../../utils/strategyMode';
import './index.scss';
import toast from '../Toast';

const { TextArea } = Input;

// 指数 3 日线斜率格式化（与开盘实战页保持一致）
const formatSlope = (v) => (
  v === null || v === undefined || Number.isNaN(Number(v))
    ? '--'
    : `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}°`
);

// 逆周期（反向抱团）择时状态标签样式：已触发 / 涨停不可买 / 斜率未就绪 / 等待命中
const reverseTimingClass = (tag) => (
  tag === '已触发买点' ? 'rev-hit' : tag === '涨停不可买' ? 'rev-limitup' : tag === '斜率未就绪' ? 'rev-idle' : 'rev-wait'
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

// 标题栏实时时钟：独立小组件，每秒只重渲染自己，避免整个抽屉每秒重渲染
const LiveClock = memo(({ className }) => {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className={className}>{now.toLocaleTimeString('zh-CN', { hour12: false })}</span>;
});

const BuyPointDiagnosisDrawer = ({ open, onClose, onStockClick, mode = MODE_TECH_ATTACK, defaultTab = 'change' }) => {
  const navigate = useNavigate();
  const isExtreme = mode === MODE_EXTREME_WIN;
  // 攻防兼备：科技进攻（快进快出）+ 情绪游资（顺/逆周期）双策略并示
  const isDefense = mode === MODE_ATTACK_DEFENSE;
  // 打开抽屉时默认选中的 tab（极致胜率模式没有「研报覆盖」tab，回退到涨跌幅/龙头列表）
  const defaultActiveTab = isExtreme ? 'change' : defaultTab;

  const [checksData, setChecksData] = useState(null);
  const [stocksData, setStocksData] = useState(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [stocksLoading, setStocksLoading] = useState(false);
  const [jigouReports, setJigouReports] = useState([]);
  const [showGoodNewsModal, setShowGoodNewsModal] = useState(false);
  const [matchedReports, setMatchedReports] = useState([]);
  const [currentGoodNewsStock, setCurrentGoodNewsStock] = useState('');
  const [showOnlyGoodNews, setShowOnlyGoodNews] = useState(false);
  const [techEmotion, setTechEmotion] = useState(null);
  // 默认选中的 tab 由 defaultTab 决定（买点即时诊断默认「研报覆盖」）
  const [activeTab, setActiveTab] = useState(defaultActiveTab);
  const [reportDays, setReportDays] = useState(3); // 研报覆盖窗口天数：3 或 5
  // 涨跌幅 tab：优选个股（按指数门槛筛选市场后合并排名前十，含实时涨幅/抗分歧/3日涨幅与双指数斜率门禁）
  const [gainersData, setGainersData] = useState(null);
  const [gainersLoading, setGainersLoading] = useState(false);
  // 情绪游资-极致胜率模式：龙头列表（除「强度分 − 差劲分 ≥ 30」与「上证 3 日线斜率为正」外，其余买点条件全部满足）
  const [leaderData, setLeaderData] = useState(null);
  const [leaderLoading, setLeaderLoading] = useState(false);
  // 龙头列表 10 日 / 30 日异动基准与分类指数实时点位（与龙二波抽屉口径一致）
  const [abnormalBasis, setAbnormalBasis] = useState({});
  const [indexQuotes, setIndexQuotes] = useState({});
  // 「立刻可买」推荐那一行的 DOM 引用，用于数据就绪后滚动到可视区域
  const pickRefs = useRef({});

  const [aiLoading, setAiLoading] = useState(false);
  const [aiResults, setAiResults] = useState(null);
  const [aiContext, setAiContext] = useState(null);
  const [aiContextLoading, setAiContextLoading] = useState(false);
  const [pasteModalVisible, setPasteModalVisible] = useState(false);
  const [pasteText, setPasteText] = useState('');

  const fetchChecks = useCallback(async (refresh = false) => {
    setChecksLoading(true);
    try {
      // refresh=1 时同时带 force=1：与开盘实战页手动刷新一致，绕过后端 30s 重度刷新节流
      const response = await axios.post(`/buy_point_checks`, { refresh: refresh ? 1 : 0, force: refresh ? 1 : 0, mode });
      setChecksData(response.data);
    } catch (error) {
      console.error('Fetch buy point checks failed:', error);
    } finally {
      setChecksLoading(false);
    }
  }, [mode]);

  const fetchStocks = useCallback(async (sort, days = 3) => {
    setStocksLoading(true);
    try {
      const response = await axios.post(`/buy_point_stocks`, { sortBy: sort, days: sort === 'reports' ? days : undefined });
      setStocksData(response.data);
    } catch (error) {
      console.error('Fetch buy point stocks failed:', error);
    } finally {
      setStocksLoading(false);
    }
  }, []);

  // 涨跌幅 tab：拉取分市场的优选个股（limit=10，每市场最多 10 只，合并后展示前十）
  const fetchGainers = useCallback(async () => {
    setGainersLoading(true);
    try {
      const response = await axios.post(`/top_gainers_by_market`, { limit: 10 });
      setGainersData(response.data?.data || null);
    } catch (error) {
      console.error('Fetch top gainers by market failed:', error);
    } finally {
      setGainersLoading(false);
    }
  }, []);

  // 情绪游资-极致胜率模式：拉取龙头列表（limit 传大值以覆盖全部候选池达标标的）
  const fetchLeaders = useCallback(async () => {
    setLeaderLoading(true);
    try {
      const response = await axios.post(`/hot_money_leader_list`, { limit: 999 });
      const d = response.data?.data || null;
      setLeaderData(d);
      // 10/30 日异动列：拉取顺周期 + 逆周期个股的异动基准与分类指数实时点位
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
    } catch (error) {
      console.error('Fetch hot money leader list failed:', error);
    } finally {
      setLeaderLoading(false);
    }
  }, []);

  const fetchJigouReports = useCallback(async () => {
    try {
      const response = await axios.get(`/get_jigou_reports`);
      if (response.data && response.data.reports) {
        setJigouReports(response.data.reports);
      }
    } catch (error) {
      console.error('Fetch jigou reports failed:', error);
    }
  }, []);

  const fetchTechEmotion = useCallback(async () => {
    try {
      const response = await axios.get(`/latest_tech_emotion`);
      setTechEmotion(response.data?.value ?? null);
    } catch (error) {
      console.error('Fetch tech emotion failed:', error);
      setTechEmotion(null);
    }
  }, []);

  const fetchAiContext = useCallback(async () => {
    setAiContextLoading(true);
    try {
      const response = await axios.post(`/ai_stock_screen/context`);
      if (response.data?.success) {
        setAiContext(response.data.data);
        return response.data.data;
      }
    } catch (error) {
      console.error('Fetch AI context failed:', error);
      toast.error('获取AI上下文失败');
    } finally {
      setAiContextLoading(false);
    }
    return null;
  }, []);

  const fetchAiScreen = useCallback(async () => {
    setAiLoading(true);
    try {
      const response = await axios.post(`/ai_stock_screen/run`);
      if (response.data?.success) {
        setAiResults(response.data.data);
      } else {
        toast.error(response.data?.message || 'AI选股失败');
      }
    } catch (error) {
      console.error('Fetch AI screen failed:', error);
      toast.error('AI选股失败');
    } finally {
      setAiLoading(false);
    }
  }, []);

  const handleCopyContext = useCallback(async () => {
    let promptText = aiContext?.prompt;
    if (!promptText) {
      const data = await fetchAiContext();
      promptText = data?.prompt;
    }
    try {
      if (promptText) {
        await navigator.clipboard.writeText(promptText);
        toast.success('上下文已复制，可粘贴到豆包/千问等AI平台');
      } else {
        toast.warning('上下文为空，请稍后重试');
      }
    } catch (error) {
      console.error('Copy failed:', error);
      const textarea = document.createElement('textarea');
      textarea.value = promptText || '';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      toast.success('上下文已复制');
    }
  }, [aiContext, fetchAiContext]);

  const handlePasteResults = useCallback(() => {
    setPasteText('');
    setPasteModalVisible(true);
  }, []);

  const handlePasteConfirm = useCallback(() => {
    if (!pasteText.trim()) {
      toast.warning('请输入AI返回的JSON结果');
      return;
    }
    try {
      let parsed;
      try {
        parsed = JSON.parse(pasteText);
      } catch (e) {
        const jsonMatch = pasteText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          parsed = JSON.parse(jsonMatch[0]);
        } else {
          toast.error('JSON格式解析失败，请检查格式');
          return;
        }
      }
      if (!parsed.recommendations || !Array.isArray(parsed.recommendations)) {
        toast.error('JSON格式错误：缺少 recommendations 数组');
        return;
      }
      setAiResults({
        recommendations: parsed.recommendations,
        totalCount: parsed.recommendations.length,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        fromPaste: true,
      });
      setPasteModalVisible(false);
      setPasteText('');
      toast.success(`成功导入 ${parsed.recommendations.length} 条推荐`);
    } catch (error) {
      console.error('Parse paste failed:', error);
      toast.error('JSON解析失败');
    }
  }, [pasteText]);

  const hasGoodNews = useCallback((stockName) => {
    if (!stockName || !jigouReports.length) return false;
    return jigouReports.some(report => {
      const titleMatch = report.title && report.title.includes(stockName);
      const textMatch = report.text && report.text.includes(stockName);
      return titleMatch || textMatch;
    });
  }, [jigouReports]);

  const highlightStockName = (text, stockName) => {
    if (!text || !stockName) return text;
    const cleanedText = text.replace(/<e[^>]*>/g, '');
    const regex = new RegExp(`(${stockName})`, 'g');
    return cleanedText.replace(regex, '<span class="highlight-stock">$1</span>');
  };

  const handleViewGoodNews = (e, stockName) => {
    e.stopPropagation();
    if (!stockName) return;
    const matched = jigouReports.filter(report => {
      const titleMatch = report.title && report.title.includes(stockName);
      const textMatch = report.text && report.text.includes(stockName);
      return titleMatch || textMatch;
    });
    setCurrentGoodNewsStock(stockName);
    setMatchedReports(matched);
    setShowGoodNewsModal(true);
  };

  const refreshAll = useCallback(() => {
    fetchChecks(true);
    if (activeTab === 'change') {
      if (isExtreme) fetchLeaders();
      else if (isDefense) { fetchLeaders(); fetchGainers(); } // 攻防兼备：龙头列表 + 涨幅榜双拉
      else fetchGainers();
    } else if (activeTab === 'resilience' || activeTab === 'reports') {
      fetchStocks(activeTab, reportDays);
    } else if (activeTab === 'ai') {
      fetchAiScreen();
    }
    fetchTechEmotion();
  }, [fetchChecks, fetchStocks, fetchGainers, fetchLeaders, fetchAiScreen, fetchTechEmotion, activeTab, reportDays, isExtreme, isDefense]);

  useEffect(() => {
    if (open) {
      const initialTab = defaultActiveTab;
      setChecksData(null);
      setStocksData(null);
      setGainersData(null);
      setLeaderData(null);
      setShowOnlyGoodNews(false);
      setTechEmotion(null);
      setActiveTab(initialTab);
      setReportDays(3);
      setAiResults(null);
      setAiContext(null);
      fetchChecks(false);
      if (initialTab === 'reports') {
        fetchStocks('reports', 3);
      } else if (isExtreme) fetchLeaders();
      else if (isDefense) { fetchLeaders(); fetchGainers(); }
      else fetchGainers();
      fetchTechEmotion();
      fetchJigouReports();
    }
  }, [open, mode, isExtreme, isDefense, defaultActiveTab, fetchChecks, fetchStocks, fetchGainers, fetchLeaders, fetchTechEmotion, fetchJigouReports]);

  // 实时时间每秒更新已抽成 LiveClock 小组件（见文件头部）

  // 优选个股数据就绪后，把推荐买入行滚动到可视区域中部，打开抽屉即可直接下单
  // 列表不再内部滚动，滚动容器为抽屉 body
  useEffect(() => {
    if (activeTab !== 'change') return;
    if (!gainersData && !leaderData) return;
    Object.values(pickRefs.current).forEach((el) => {
      if (!el) return;
      const scroller = el.closest('.ant-drawer-body');
      if (!scroller) return;
      const delta = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTo({ top: scroller.scrollTop + delta - (scroller.clientHeight - el.clientHeight) / 2 });
    });
  }, [gainersData, leaderData, activeTab]);

  const checksResult = checksData?.data;
  const stocksResult = stocksData?.data;
  let matchedStocks = stocksResult?.matchedStocks || [];
  const backtestRecommendation = stocksResult?.backtestRecommendation || null;
  const isChangeMode = activeTab === 'change';
  const isReportMode = activeTab === 'reports';

  if (showOnlyGoodNews) {
    matchedStocks = matchedStocks.filter(stock => hasGoodNews(stock.stockName));
  }

  const allPassed = checksResult?.allPassed === true;
  // 科技进攻全部通过（tech_attack 即顶层 allPassed；attack_defense 读 tech 嵌套诊断）
  const techAllPassed = isDefense ? checksResult?.tech?.allPassed === true : allPassed;
  const checksList = checksResult?.checks || [];
  // 攻防兼备：科技进攻组检查项（tech 嵌套诊断）
  const techChecksList = isDefense ? (checksResult?.tech?.checks || []) : [];
  // 逆周期（反向抱团）一组条件（后端在 checks 之外单独返回），独立分组展示在顺周期之后
  const reverseChecks = (isExtreme || isDefense) ? (checksResult?.reverseChecks || []) : [];
  const checkGroups = isDefense
    ? [
      { key: 'tech', label: '科技进攻 · 快进快出', items: techChecksList },
      { key: 'forward', label: '顺周期 · 情绪游资-极致胜率', items: checksList },
      ...(reverseChecks.length > 0
        ? [{ key: 'reverse', label: '逆周期 · 反向抱团龙头', items: reverseChecks, reverse: true }]
        : []),
    ]
    : [
      {
        key: 'forward',
        label: isExtreme ? '顺周期 · 情绪游资-极致胜率' : '',
        items: checksList,
      },
      ...(reverseChecks.length > 0
        ? [{ key: 'reverse', label: '逆周期 · 反向抱团龙头', items: reverseChecks, reverse: true }]
        : []),
    ];
  const passedCount = checkGroups.reduce((n, g) => n + g.items.filter(c => c.passed).length, 0);
  const totalCheckCount = checkGroups.reduce((n, g) => n + g.items.length, 0);
  const conclusionText = isDefense
    ? `科技进攻：${checksResult?.tech?.conclusion || '--'}｜情绪游资：${checksResult?.conclusion || '--'}`
    : checksResult?.conclusion;
  // 建议买入仓位提示（与回测仓位管理完全一致）：
  //   科技进攻——快进快出日首次半仓、次日补足第二份半仓（次日10:00强卖），普通日全仓；
  //   情绪游资——双腿结构，顺/逆周期各半仓；攻防兼备下两策略同时触发时科技进攻优先
  const quickOutHint = (isDefense ? techChecksList : checksList).find(c => c.id === 'quick_out_buy_hint')?.value;
  const isQuickOutDay = typeof quickOutHint === 'string' && quickOutHint.includes('快进快出');
  const showTechPosition = !isExtreme; // tech_attack / attack_defense
  const showEwPosition = isExtreme || isDefense;
  // 任一策略命中（attack_defense：科技进攻 / 顺周期 / 逆周期任一；其余模式即顶层 allPassed）
  const anyHit = isDefense
    ? (techAllPassed || allPassed || checksResult?.reverse?.allPassed === true)
    : allPassed;

  // 单条买点条件卡片（顺周期 / 逆周期共用）
  const renderCheckCard = (check, idx) => (
    <div
      key={check.id}
      className={`fbd-check-card ${check.passed ? 'passed' : 'failed'}`}
    >
      <div className="fbd-card-header">
        <div className="fbd-title-row">
          <span className={`fbd-num ${check.passed ? 'num-pass' : 'num-fail'}`}>{idx + 1}</span>
          <span className="fbd-title">{check.title}</span>
        </div>
        {check.passed ? (
          <CheckCircleFilled className="fbd-status-icon pass-icon" />
        ) : (
          <CloseCircleFilled className="fbd-status-icon fail-icon" />
        )}
      </div>
      <div className="fbd-card-body">
        <div className="fbd-value-row">
          <span className="fbd-value-label">当前值</span>
          <span className={`fbd-value ${check.passed ? 'value-pass' : 'value-fail'}`}>{check.value}</span>
        </div>
        {check.detail && (
          <div className="fbd-detail-row">
            {check.id === 'fund_inflow' && check.detail.pastValue != null && check.detail.currentValue != null && (
              <span className="fbd-detail-item">
                资金 <b>{check.detail.pastValue >= 0 ? '+' : ''}{check.detail.pastValue.toFixed(2)}亿</b>
                <span className="fbd-arrow"> → </span>
                <b>{check.detail.currentValue >= 0 ? '+' : ''}{check.detail.currentValue.toFixed(2)}亿</b>
                <span className="fbd-detail-time">（{check.detail.pastTime} → {check.detail.currentTime}）</span>
              </span>
            )}
            {check.id === 'volume_expansion' && check.detail.prev5minVol != null && check.detail.last5minVol != null && (
              <span className="fbd-detail-item">
                量能变化 <b>{check.detail.prev5minVol.toFixed(2)}亿</b>
                <span className="fbd-arrow"> → </span>
                <b>{check.detail.last5minVol.toFixed(2)}亿</b>
                <span className="fbd-detail-time">（{check.detail.pastTime} → {check.detail.currentTime}）</span>
              </span>
            )}
          </div>
        )}
        <div className="fbd-reason">{check.reason}</div>
      </div>
    </div>
  );

  const handleStockItemClick = (item) => {
    if (onStockClick) {
      onStockClick({ code: item.code, name: item.stockName });
    }
  };

  const handleAiStockClick = (rec) => {
    if (onStockClick) {
      const code = rec.code || '';
      onStockClick({ code, name: rec.stockName });
    }
  };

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
    if (!row || row.needPct == null) return <span className="fbd-col-abn" title={title}>--</span>;
    if (row.triggered) return <span className="fbd-col-abn triggered" title={title}>已触发</span>;
    return (
      <span className={`fbd-col-abn ${row.near ? 'near' : ''}`} title={title}>
        {`${Math.round(row.needPct)}%`}
      </span>
    );
  };

  // 情绪游资-极致胜率：龙头列表（除「强度分 − 差劲分 ≥ 30」与「上证 3 日线斜率为正」外，其余买点条件全部满足）
  //   上半部分 = 顺周期；下半部分 = 逆周期（反向抱团龙头，池全部 + 择时状态）
  const renderExtremeLeaderList = () => {
    const leaderStocks = leaderData?.stocks || [];
    const slope = leaderData?.indexSlope;
    const slopeOk = slope != null && slope > 0;
    // 完整买点标的：龙头列表条件 + 强度−差劲 ≥ 30 + 上证 3 日线斜率为正 + 未封涨停
    const pick = leaderStocks.find((s) => s.buyPointHit && !s.isLimitUp) || null;
    const poolCount = leaderData?.poolCount ?? 0;

    // 逆周期（反向抱团龙头）
    const reverse = leaderData?.reverse || null;
    const reverseStocks = reverse?.stocks || [];
    const reverseSlope = reverse?.slopeClose ?? null;
    const reverseSlopeOk = reverse?.eligible === true;

    const gateNote = !leaderData
      ? '正在检测情绪游资-极致胜率买点门槛（上证 3 日线斜率）…'
      : `候选池共 ${poolCount} 只（过去 10 交易日连板准入：流通市值 > 100 亿元者出现过两连板 + 含该连板日 5 日累计涨幅 > 45%，其余连板数 ≥ 4；已剔除 ST / 创业板（30·301）/ 科创板（688）与科技自选股重叠者）；上证 3 日线斜率 ${formatSlope(slope)}，${slopeOk ? '满足「斜率为正」门槛' : '不满足「斜率为正」门槛，暂无完整买点标的，下列仅为候选龙头'}`;
    const reverseGateNote = !leaderData
      ? '正在检测逆周期（反向抱团）择时状态…'
      : !reverse
        ? '逆周期（反向抱团）数据获取失败，暂无法展示'
        : `当日上证跌幅 ${reverse.indexChange == null ? '--' : `${Number(reverse.indexChange).toFixed(2)}%`}（触发须 ≤ ${reverse.indexDropPct}%）；反向抱团池共 ${reverse.poolCount ?? 0} 只（过去 20 交易日连板 ≥ 2，剔除创业板/科创板/题材黑名单，近 20 日内滑动 10 日区间最大涨幅 ≥ 60%）`;

    return (
      <>
        {checksResult && !allPassed && (
          <div className="fbd-warning-tip" style={{ marginBottom: 10 }}>
            ⚠️ 前置条件未全部满足，龙头列表仅供参考，不建议盲目出手
          </div>
        )}
        {leaderLoading && !leaderData ? (
          <div className="fbd-panel-loading">
            <Spin size="small" tip="正在加载龙头列表..." />
          </div>
        ) : leaderData ? (
          <>
            <div className="fbd-market-block fbd-market-block-extreme">
              <div className="fbd-market-block-title">
                <span className="fbd-market-block-label">顺周期 · 情绪游资-极致胜率</span>
              </div>
              <div className={`fbd-gate-note ${slopeOk ? 'both' : 'none'}`}>{gateNote}</div>
              <div className="fbd-market-list">
                <div className="fbd-market-list-header">
                  <span>#</span>
                  <span>股票名称</span>
                  <span>连板</span>
                  <span>当日</span>
                  <span>强度−差劲</span>
                  <span>10日异动</span>
                  <span>30日异动</span>
                </div>
                {leaderStocks.length === 0 ? (
                  <div className="fbd-market-empty">暂无符合前置条件的龙头标的</div>
                ) : leaderStocks.map((item, idx) => {
                  const isPick = pick != null && item.code === pick.code;
                  const lianban = item.lianbanCount > 0 ? `${item.lianbanCount}板` : '--';
                  const { d10, d30 } = getAbnormalCols(item);
                  return (
                    <div
                      key={item.code}
                      ref={isPick ? (el) => { pickRefs.current.pick = el; } : null}
                      className="fbd-market-row"
                      onClick={() => handleStockItemClick(item)}
                    >
                      <span className={`fbd-market-rank ${idx < 3 ? 'top' : ''}`}>{idx + 1}</span>
                      <span className="fbd-market-name-cell">
                        <span className="fbd-market-name">{item.stockName}</span>
                        <span className="fbd-market-tag market-cyb">{lianban}</span>
                        {item.isLimitUp && <span className="fbd-market-tag limitup">涨停</span>}
                        {isPick && <span className="fbd-market-tag pick">买点触发</span>}
                      </span>
                      <span className="fbd-market-resilience">{lianban}</span>
                      <span className={`fbd-market-change ${item.change > 0 ? 'up' : item.change < 0 ? 'down' : ''}`}>
                        {item.change != null ? `${item.change > 0 ? '+' : ''}${Number(item.change).toFixed(2)}%` : '--'}
                      </span>
                      <span className="fbd-market-change">
                        {item.delta != null ? Number(item.delta).toFixed(2) : '--'}
                      </span>
                      {renderAbnormalCell(d10, '距离触发10日异动（连续10个交易日累计偏离值≥+100%）还差的涨幅')}
                      {renderAbnormalCell(d30, '距离触发30日异动（连续30个交易日累计偏离值≥+200%）还差的涨幅')}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="fbd-market-block fbd-market-block-extreme fbd-market-block-reverse">
              <div className="fbd-market-block-title">
                <span className="fbd-market-block-label reverse">逆周期 · 反向抱团龙头</span>
                <span className={`fbd-market-block-gate ${reverseSlopeOk ? 'pass' : 'fail'}`}>
                  上证 3 日线斜率（收盘口径）{formatSlope(reverseSlope)} · {reverse && reverse.slopeDayNo != null ? `连续为负第 ${reverse.slopeDayNo} 天` : '数据不足'}
                </span>
              </div>
              <div className={`fbd-gate-note ${reverseSlopeOk ? 'both' : 'none'}`}>{reverseGateNote}</div>
              <div className="fbd-market-list">
                <div className="fbd-market-list-header fbd-market-list-header-reverse">
                  <span>#</span>
                  <span>股票名称</span>
                  <span>连板</span>
                  <span>强度分</span>
                  <span>当日</span>
                  <span>逆周期择时</span>
                  <span>10日异动</span>
                  <span>30日异动</span>
                </div>
                {reverseStocks.length === 0 ? (
                  <div className="fbd-market-empty">暂无满足条件的反向抱团标的</div>
                ) : reverseStocks.map((item, idx) => {
                  const lianban = item.lianbanCount > 0 ? `${item.lianbanCount}板` : '--';
                  const { d10, d30 } = getAbnormalCols(item);
                  return (
                    <div
                      key={`rev-${item.code}`}
                      className="fbd-market-row fbd-market-row-reverse"
                      onClick={() => handleStockItemClick(item)}
                    >
                      <span className={`fbd-market-rank ${idx < 3 ? 'top' : ''}`}>{idx + 1}</span>
                      <span className="fbd-market-name-cell">
                        <span className="fbd-market-name">{item.stockName}</span>
                        <span className="fbd-market-tag market-cyb">{lianban}</span>
                        {item.isLimitUp && <span className="fbd-market-tag limitup">涨停</span>}
                        {item.timingPassed && <span className="fbd-market-tag pick">逆周期买点</span>}
                      </span>
                      <span className="fbd-market-resilience">{lianban}</span>
                      <span className="fbd-market-change">
                        {item.strengthScore != null ? Number(item.strengthScore).toFixed(2) : '--'}
                      </span>
                      <span className={`fbd-market-change ${item.change > 0 ? 'up' : item.change < 0 ? 'down' : ''}`}>
                        {item.change != null ? `${item.change > 0 ? '+' : ''}${Number(item.change).toFixed(2)}%` : '--'}
                      </span>
                      <span className="fbd-market-rev-timing">
                        <span className={`fbd-market-tag ${reverseTimingClass(item.timingTag)}`} title={item.timingDetail || ''}>
                          {item.timingTag || '--'}
                        </span>
                      </span>
                      {renderAbnormalCell(d10, '距离触发10日异动（连续10个交易日累计偏离值≥+100%）还差的涨幅')}
                      {renderAbnormalCell(d30, '距离触发30日异动（连续30个交易日累计偏离值≥+200%）还差的涨幅')}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="fbd-panel-empty">
            <Empty
              description={<span style={{ fontSize: 12, color: '#8c8c8c' }}>点击刷新加载龙头列表</span>}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          </div>
        )}
      </>
    );
  };

  // 涨跌幅 tab：按指数门槛筛选市场后合并排名的前十优选个股（与 OpeningBattle 3 日涨幅榜口径一致），
  // 未入选买点候选的个股在名称后标注原因
  const renderChangeModeByMarket = () => {
    const cybPassed = gainersData?.cybGate?.passed === true;
    const starPassed = gainersData?.starGate?.passed === true;
    // 买点条件全部满足时标签为「买点触发」，否则为「买点候选」（攻防兼备下读科技进攻 tech 嵌套结果）
    const pickLabel = techAllPassed ? '买点触发' : '买点候选';

    // 门槛说明（标题下方展示）：仅展示满足指数 3 日线斜率买点门槛的市场，按 3 日涨幅取前十；
    // 未入选买点候选的个股在名称后标注原因
    const gateNote = !gainersData
      ? '正在检测创业板指 / 科创50 的 3 日线斜率买点门槛…'
      : cybPassed && starPassed
        ? '创业板指、科创50 均满足买点门槛：两个市场合并按 3 日涨幅排名前十（未入选买点候选的个股在名称后标注原因）'
        : cybPassed
          ? '仅创业板指满足买点门槛：仅展示创业板 + 主板 3 日涨幅前十（未入选买点候选的个股在名称后标注原因）'
          : starPassed
            ? '仅科创50 满足买点门槛：仅展示科创板 3 日涨幅前十（未入选买点候选的个股在名称后标注原因）'
            : '创业板指、科创50 均不满足买点门槛：暂无可展示标的';

    // 合并榜单：后端已按门槛筛选市场、按 3 日涨幅降序取前十，并补充 excludeReason（2026-10-22）
    const mergedList = gainersData?.mergedTop || [];

    // 全局唯一推荐标的：优先使用后端 pickCode（已应用市场门槛、3日涨幅过热剔除与「涨幅领先但当日爆发力不足」顺延）
    const globalPick = (gainersData?.pickCode
      ? mergedList.find(i => i.code === gainersData.pickCode)
      : null) || mergedList.find(i => i.isCandidate) || null;

    return (
      <>
        {checksResult && !techAllPassed && (
          <div className="fbd-warning-tip" style={{ marginBottom: 10 }}>
            ⚠️ 前置条件未全部满足，个股列表仅供参考，不建议盲目出手
          </div>
        )}
        {gainersLoading && !gainersData ? (
          <div className="fbd-panel-loading">
            <Spin size="small" tip="正在加载个股..." />
          </div>
        ) : gainersData ? (
          <>
            <div className={`fbd-gate-note ${(cybPassed && starPassed) ? 'both' : (cybPassed || starPassed) ? 'partial' : 'none'}`}>
              {gateNote}
            </div>
            <div className="fbd-market-block">
              <div className="fbd-market-head">
                {[
                  { name: '创业板指', gate: gainersData.cybGate, passed: cybPassed },
                  { name: '科创50', gate: gainersData.starGate, passed: starPassed },
                ].map(({ name, gate, passed }) => (
                  <div key={name} className={`fbd-market-gate ${passed ? 'passed' : 'failed'}`}>
                    <span className="fbd-market-gate-slope">{name} {formatSlope(gate?.slope)}</span>
                    <span className="fbd-market-gate-turn">{slopeTurnText(gate)}</span>
                    <span className="fbd-market-gate-badge">{passed ? '满足买点门槛' : '不满足买点门槛'}</span>
                  </div>
                ))}
              </div>
              <div className="fbd-market-list">
                <div className="fbd-market-list-header">
                  <span>#</span>
                  <span>股票名称</span>
                  <span>抗分歧</span>
                  <span>当日</span>
                  <span>3日涨幅</span>
                </div>
                {mergedList.length === 0 ? (
                  <div className="fbd-market-empty">暂无数据</div>
                ) : mergedList.map((item, idx) => {
                  // 全局唯一推荐标的：只在名称旁打一个标签，不做整行高亮
                  const isPick = globalPick != null && item.code === globalPick.code;
                  return (
                    <div
                      key={item.code}
                      ref={isPick ? (el) => { pickRefs.current.pick = el; } : null}
                      className="fbd-market-row"
                      onClick={() => handleStockItemClick(item)}
                    >
                      <span className={`fbd-market-rank ${idx < 3 ? 'top' : ''}`}>{idx + 1}</span>
                      <span className="fbd-market-name-cell">
                        <span className="fbd-market-name">{item.stockName}</span>
                        <span className={`fbd-market-tag ${item.isSh688 ? 'market-star' : 'market-cyb'}`}>{item.isSh688 ? '科创' : '创业/主板'}</span>
                        {item.isLimitUp && <span className="fbd-market-tag limitup">涨停</span>}
                        {!isPick && item.excludeReason && item.excludeReason !== '涨停' && (
                          <span className="fbd-market-tag reason">{item.excludeReason}</span>
                        )}
                        {isPick && <span className="fbd-market-tag pick">{pickLabel}</span>}
                      </span>
                      <span className="fbd-market-resilience">
                        {item.resilienceScore != null ? Number(item.resilienceScore).toFixed(2) : '--'}
                      </span>
                      <span className={`fbd-market-change ${item.change > 0 ? 'up' : item.change < 0 ? 'down' : ''}`}>
                        {item.change != null ? `${item.change > 0 ? '+' : ''}${Number(item.change).toFixed(2)}%` : '--'}
                      </span>
                      <span className={`fbd-market-change ${item.change3d > 0 ? 'up' : item.change3d < 0 ? 'down' : ''}`}>
                        {item.change3d != null ? `${item.change3d > 0 ? '+' : ''}${Number(item.change3d).toFixed(2)}%` : '--'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="fbd-panel-empty">
            <Empty
              description={<span style={{ fontSize: 12, color: '#8c8c8c' }}>点击刷新加载个股</span>}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          </div>
        )}
      </>
    );
  };

  // 攻防兼备：科技进攻涨幅榜 + 情绪游资龙头列表（顺/逆周期）三段并示
  const renderStocksTab = () => (isChangeMode
    ? (isDefense
      ? (<>{renderChangeModeByMarket()}{renderExtremeLeaderList()}</>)
      : isExtreme
        ? renderExtremeLeaderList()
        : renderChangeModeByMarket())
    : (
    <>
      {checksResult && !allPassed && matchedStocks.length > 0 && (
        <div className="fbd-warning-tip" style={{ marginBottom: 10 }}>
          ⚠️ 前置条件未全部满足，个股列表仅供参考，不建议盲目出手
        </div>
      )}
      {/* {isChangeMode && backtestRecommendation && (
        <div
          className="fbd-warning-tip fbd-recommend-tip"
          style={{ marginBottom: 10 }}
          dangerouslySetInnerHTML={{ __html: `💡 ${backtestRecommendation}` }}
        />
      )} */}
      {stocksLoading && !stocksResult ? (
        <div className="fbd-panel-loading">
          <Spin size="small" tip="正在筛选个股..." />
        </div>
      ) : stocksResult ? (
        matchedStocks.length > 0 ? (
          <>
            {isReportMode && (
              <div style={{ marginBottom: 10 }}>
                <Segmented
                  size="small"
                  value={reportDays}
                  onChange={(val) => {
                    setReportDays(val);
                    fetchStocks('reports', val);
                  }}
                  options={[
                    { value: 3, label: '3日研报覆盖&3日涨幅' },
                    { value: 5, label: '5日研报覆盖&5日涨幅' },
                  ]}
                />
              </div>
            )}
            <div className="fbd-stock-list">
              <div className={`fbd-list-header ${isChangeMode ? 'change-mode' : ''}`}>
                <div className="col-rank">#</div>
                <div className="col-name">股票名称</div>
                {isReportMode && <div className="col-resilience" style={{ textAlign: 'center' }}>{reportDays}日研报覆盖</div>}
                {!isChangeMode && !isReportMode && <div className="col-resilience">抗分歧</div>}
                <div className="col-change" style={{ textAlign: 'center' }}>{isChangeMode ? '3日涨幅' : isReportMode ? `${reportDays}日涨幅` : '涨跌幅'}</div>
              </div>
              {matchedStocks.map((item, idx) => {
                const rankColors = ['#f5222d', '#fa8c16', '#faad14'];
                const rankStyle = idx < 3 ? { background: rankColors[idx], color: '#fff' } : {};
                const stockHasGoodNews = hasGoodNews(item.stockName);
                const displayChange = isChangeMode ? item.change3d : isReportMode ? item.changeNd : item.change;
                return (
                  <div
                    key={item.code}
                    className={`fbd-stock-item ${item.isImportant ? 'important' : ''} ${idx < 3 ? 'top-rank' : ''} ${isChangeMode ? 'change-mode' : ''}`}
                    onClick={() => handleStockItemClick(item)}
                  >
                    <div className="col-rank">
                      <span className="rank-num" style={rankStyle}>{idx + 1}</span>
                    </div>
                    <div className="col-name">
                      <div className="name-row">
                        <span className="stock-name">{item.stockName}</span>
                        {item.isImportant && <StarFilled className="star-icon" />}
                        {stockHasGoodNews && (
                          <span
                            className="fbd-good-news-badge"
                            onClick={(e) => handleViewGoodNews(e, item.stockName)}
                          >
                            (研报)
                          </span>
                        )}
                      </div>
                      {item.blockName && <span className="block-tag">{item.blockName}</span>}
                    </div>
                    {isReportMode && (
                      <div className="col-resilience">
                        <span className={`resilience-value ${item.reportCount > 0 ? 'high' : ''}`}>
                          {item.reportCount != null ? item.reportCount : '-'}
                        </span>
                      </div>
                    )}
                    {!isChangeMode && !isReportMode && (
                      <div className="col-resilience">
                        <span className={`resilience-value ${item.resilienceScore >= 10 ? 'high' : item.resilienceScore >= 8 ? 'medium' : ''}`}>
                          {item.resilienceScore != null ? item.resilienceScore.toFixed(2) : '-'}
                        </span>
                      </div>
                    )}
                    <div className="col-change" style={{ textAlign: 'center' }}>
                      <span className={`change-value ${displayChange > 0 ? 'up' : displayChange < 0 ? 'down' : ''}`}>
                        {displayChange != null ? `${(displayChange > 0 ? '+' : '')}${displayChange.toFixed(2)}%` : '-'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="fbd-panel-empty">
            <Empty
              description={<span style={{ fontSize: 12, color: '#8c8c8c' }}>{showOnlyGoodNews ? '暂无当日有研报且符合条件的个股' : isChangeMode ? '暂无符合条件的个股' : isReportMode ? '暂无研报覆盖数据' : '暂无抗分歧 > 8 且 MA10 斜率非负的个股'}</span>}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          </div>
        )
      ) : (
        <div className="fbd-panel-empty">
          <Empty
            description={<span style={{ fontSize: 12, color: '#8c8c8c' }}>点击刷新加载个股</span>}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        </div>
      )}
    </>
  ));

  const renderAiTab = () => {
    const recommendations = aiResults?.recommendations || [];

    return (
      <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <Button
            size="small"
            icon={<RobotOutlined />}
            onClick={fetchAiScreen}
            loading={aiLoading}
            type="primary"
          >
            AI选股
          </Button>
          <Button
            size="small"
            icon={<CopyOutlined />}
            onClick={handleCopyContext}
            loading={aiContextLoading}
          >
            {aiContext ? '复制上下文' : '获取上下文'}
          </Button>
          <Button
            size="small"
            icon={<SnippetsOutlined />}
            onClick={handlePasteResults}
          >
            粘贴结果
          </Button>
          {aiResults?.totalCount != null && (
            <span className="panel-badge neutral">{aiResults.totalCount} 只</span>
          )}
          {aiResults?.timestamp && (
            <span style={{ fontSize: 11, color: '#8c8c8c', marginLeft: 'auto' }}>
              {aiResults.fromPaste ? '手动导入' : (aiResults.model ? (aiResults.model + ' 分析') : '')} · {aiResults.timestamp}
            </span>
          )}
        </div>

        {aiResults?.marketOverview && (
          <div className="fbd-ai-market-overview">
            <span style={{ color: '#8c8c8c', marginRight: 12 }}>
              情绪: <b style={{ color: aiResults.marketOverview.sentiment === '强势' || aiResults.marketOverview.sentiment === '偏强' ? '#cf1322' : aiResults.marketOverview.sentiment === '弱势' || aiResults.marketOverview.sentiment === '偏弱' ? '#389e0d' : '#595959' }}>{aiResults.marketOverview.sentiment}</b>
            </span>
            <span style={{ color: '#8c8c8c', marginRight: 12 }}>
              涨停/跌停: <b style={{ color: '#cf1322' }}>{aiResults.marketOverview.limitUp}</b> / <b style={{ color: '#389e0d' }}>{aiResults.marketOverview.limitDown}</b>
            </span>
            <span style={{ color: '#8c8c8c', marginRight: 12 }}>
              站上5日线: <b>{aiResults.marketOverview.aboveMA5}</b>
            </span>
            <span style={{ color: '#8c8c8c' }}>
              站上10日线: <b>{aiResults.marketOverview.aboveMA10}</b>
            </span>
          </div>
        )}

        {aiLoading ? (
          <div className="fbd-panel-loading">
            <Spin size="small" tip="AI正在分析中..." />
          </div>
        ) : aiResults ? (
          recommendations.length > 0 ? (
            <div className="fbd-ai-recommendation-list">
              {recommendations.map((rec, idx) => {
                const rankClass = idx === 0 ? 'rank-gold' : idx === 1 ? 'rank-silver' : idx === 2 ? 'rank-bronze' : 'rank-normal';
                const changeVal = typeof rec.change === 'number' ? rec.change : parseFloat(rec.change);
                const changeColor = changeVal > 0 ? '#cf1322' : changeVal < 0 ? '#389e0d' : '#595959';
                const stockHasGoodNews = hasGoodNews(rec.stockName);
                return (
                  <div
                    key={`${rec.code || rec.stockName}_${idx}`}
                    className="fbd-ai-recommendation-item"
                    onClick={() => handleAiStockClick(rec)}
                  >
                    <div className="fbd-ai-rec-header">
                      <span className={`fbd-ai-rank ${rankClass}`}>{idx + 1}</span>
                      <span className="fbd-ai-rec-name">{rec.stockName}</span>
                      {rec.code && <span className="fbd-ai-rec-code">{rec.code}</span>}
                      {stockHasGoodNews && (
                        <span className="fbd-good-news-badge" onClick={(e) => handleViewGoodNews(e, rec.stockName)}>(研报)</span>
                      )}
                      <span className="fbd-ai-rec-change" style={{ color: changeColor }}>
                        {changeVal != null && !isNaN(changeVal) ? `${changeVal > 0 ? '+' : ''}${changeVal.toFixed(2)}%` : '--'}
                      </span>
                    </div>
                    <div className="fbd-ai-rec-reason">{rec.reason}</div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="fbd-panel-empty">
              <Empty
                description={<span style={{ fontSize: 12, color: '#8c8c8c' }}>AI未推荐个股，请调整筛选条件或稍后重试</span>}
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            </div>
          )
        ) : (
          <div className="fbd-panel-empty">
            <Empty
              description={<span style={{ fontSize: 12, color: '#8c8c8c' }}>点击"AI选股"开始分析，或点击"复制上下文"到豆包/千问获取结果后粘贴</span>}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          </div>
        )}
      </>
    );
  };

  return (
    <>
      <Drawer
        title={
          <span>
            买点即时诊断
            <LiveClock className="fbd-live-time" />
          </span>
        }
        placement="right"
        open={open}
        onClose={onClose}
        width={1000}
        className="buy-diagnosis-drawer"
        destroyOnClose={false}
        extra={
          <Space size="middle">
            <Button
              icon={<ReloadOutlined />}
              onClick={refreshAll}
              loading={checksLoading || stocksLoading || aiLoading}
              className="glass-btn refresh-btn"
            >
              刷新
            </Button>
            <Button
              icon={<HistoryOutlined />}
              onClick={() => {
                navigate('/stock_diagnosis');
                onClose?.();
              }}
              className="glass-btn history-btn"
            >
              回测历史
            </Button>
          </Space>
        }
      >
        <div className="drawer-split-container">
          {/* 左侧：诊断检查 */}
          <div className="drawer-left-panel">
            <div className="panel-header">
              <span className="panel-title">买点条件诊断</span>
              {checksResult && (
                <span className={`panel-badge ${anyHit ? 'pass' : 'fail'}`}>
                  {passedCount}/{totalCheckCount}
                </span>
              )}
            </div>

            {checksLoading && !checksResult ? (
              <div className="fbd-panel-loading">
                <Spin size="small" tip="正在诊断..." />
              </div>
            ) : checksResult ? (
              <>
                <div className="fbd-checks-list">
                  {checkGroups.map((g, gi) => [
                    g.label
                      ? <div key={`g-${gi}`} className={`fbd-group-label${g.reverse ? ' reverse' : ''}`}>{g.label}</div>
                      : null,
                    ...g.items.map((check, idx) => renderCheckCard(check, idx)),
                  ])}
                </div>

                {!isExtreme && (<>
                {/* 隔夜重大利好策略卡片（前端固定提示，无需后端） */}
                <div className="fbd-check-card fbd-strategy-card" style={{ marginTop: '8px' }}>
                  <div className="fbd-card-header">
                    <div className="fbd-title-row">
                      <span className="fbd-num strategy-num">💡</span>
                      <span className="fbd-title strategy-title">隔夜重大利好 · 低吸策略</span>
                    </div>
                    <span className="fbd-strategy-tag">策略提示</span>
                  </div>
                  <div className="fbd-card-body">
                    {/* <div className="fbd-strategy-desc">
                      隔夜出现重大利好事件（如英伟达财报公布、美联储议息会议等），
                      若开盘科技情绪未冲到 <b>50 以上</b>，且大部分个股保持正常 <b>1-2% 高开</b>（非 7-8% 高开），
                      则等待开盘后砸到 <b>零轴附近</b> 的位置，可考虑低吸入场。
                    </div> */}
                    <div className="fbd-strategy-conditions">
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">①</span>
                        <span>隔夜有重大利好事件（英伟达财报、美联储议息会议等）</span>
                      </div>
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">②</span>
                        <span>开盘科技情绪 <b className="warn">未突破 50</b></span>
                      </div>
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">③</span>
                        <span>个股正常高开，幅度大概在 <b className="warn">1-2%</b>，而非 7-8%</span>
                      </div>
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">④</span>
                        <span>等待开盘后指数砸到 <b className="warn">零轴附近</b> 再考虑低吸，一般在 9:50 之前会砸到零轴</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 隔夜重大利空策略卡片（前端固定提示，无需后端） */}
                <div className="fbd-check-card fbd-strategy-card" style={{ marginTop: '8px' }}>
                  <div className="fbd-card-header">
                    <div className="fbd-title-row">
                      <span className="fbd-num strategy-num">💡</span>
                      <span className="fbd-title strategy-title">隔夜重大利空 · 竞价冲高策略</span>
                    </div>
                    <span className="fbd-strategy-tag">策略提示</span>
                  </div>
                  <div className="fbd-card-body">
                    <div className="fbd-strategy-conditions">
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">①</span>
                        <span>隔夜有重大利空事件，尤其是美股大幅下跌之后</span>
                      </div>
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">②</span>
                        <span>今日开盘个股竞价 <b className="warn">平开</b></span>
                      </div>
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">③</span>
                        <span>开盘后股价 <b className="warn">直线往上冲</b>，无视前日美股利空</span>
                      </div>
                      <div className="fbd-strategy-item">
                        <span className="fbd-strategy-icon">④</span>
                        <span>这种情况下竞价冲高的时候，往往是一个 <b className="warn">买点</b></span>
                      </div>
                    </div>
                  </div>
                </div>
                </>)}

                <div className={`fbd-conclusion ${anyHit ? 'conclusion-pass' : 'conclusion-fail'}`}>
                  <div className={`fbd-conclusion-title ${anyHit ? 'title-pass' : 'title-fail'}`}>
                    {anyHit ? '🚀 诊断结果：可以出手' : '⚠️ 诊断结果：暂不可出手'}
                  </div>
                  <div className="fbd-conclusion-text">{conclusionText}</div>
                  {checksResult.timestamp && (
                    <div className="fbd-conclusion-time">诊断结果时间：{checksResult.timestamp}</div>
                  )}
                </div>

                {/* 建议买入仓位提示（与回测仓位管理完全一致；科技进攻橙色 / 情绪游资蓝色） */}
                {showTechPosition && (
                  <div className="fbd-buy-position-hint">
                    <div className="fbd-buy-position-title">📦 科技进攻建议仓位</div>
                    <div className="fbd-buy-position-text">
                      {isQuickOutDay
                        ? '半仓（50%）——快进快出日：首次买入半仓，次日买点再次触发时补足第二份半仓，该笔次日 10:00 强卖'
                        : '全仓（100%）——普通买入日'}
                      {isDefense ? '；两策略同时触发时科技进攻（快进快出）优先' : ''}
                    </div>
                  </div>
                )}
                {showEwPosition && (
                  <div className="fbd-buy-position-hint ew">
                    <div className="fbd-buy-position-title">📦 情绪游资建议仓位</div>
                    <div className="fbd-buy-position-text">
                      半仓（50%）——双腿结构，顺周期、逆周期各半仓
                      {isDefense ? '；若科技进攻（快进快出）同时触发则其优先，本笔情绪游资暂缓，待上一笔完全结束后再考虑' : ''}
                    </div>
                  </div>
                )}
                {!isExtreme && (isDefense ? techAllPassed : allPassed) && (
                  <div className={`fbd-position-tip ${techEmotion !== null && techEmotion < 0 ? 'position-tip-negative' : 'position-tip-positive'}`}>
                    <div className="fbd-position-tip-title">
                      科技情绪指数：{techEmotion !== null ? `${techEmotion > 0 ? '+' : ''}${techEmotion.toFixed(2)}` : '--'}
                    </div>
                    <div className="fbd-position-tip-text">
                      {techEmotion !== null && techEmotion < 0
                        ? '当前科技情绪为负数，题材风险仍在。当天尾盘不要加仓，单个股票最多 1/4 仓位即可，等待次日量金齐升信号再加。'
                        : '当前科技情绪为正数，题材保持强势。当天尾盘可以继续加仓 1/4 仓位，但注意控制总体仓位、避免追高冲高回落。'}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="fbd-panel-empty">
                <Empty
                  description={<span style={{ fontSize: 12, color: '#8c8c8c' }}>点击刷新开始诊断</span>}
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                />
              </div>
            )}
          </div>

          {/* 右侧：优选个股列表 */}
          <div className="drawer-right-panel">
            <div className="panel-header">
              <span className="panel-title">优选个股</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Segmented
                  size="small"
                  value={activeTab}
                  onChange={(val) => {
                    setActiveTab(val);
                    if (val === 'change') {
                      if (isDefense) { fetchGainers(); fetchLeaders(); } // 攻防兼备：涨幅榜 + 龙头列表双拉
                      else fetchGainers();
                    } else if (val === 'resilience' || val === 'reports') {
                      fetchStocks(val, reportDays);
                    } else if (val === 'ai') {
                      setAiResults(null);
                    }
                  }}
                  options={[
                    // 默认 tab 为「研报覆盖」时把它排到第一位，否则保持原有顺序
                    ...(isExtreme || defaultActiveTab !== 'reports' ? [] : [{ value: 'reports', label: '研报覆盖' }]),
                    {
                      value: 'change',
                      label: isDefense
                        ? '攻防列表'
                        : isExtreme
                          ? '龙头列表'
                          : '涨跌幅',
                    },
                    ...(isExtreme
                      ? []
                      : defaultActiveTab === 'reports'
                        ? [{ value: 'resilience', label: '抗分歧' }]
                        : [{ value: 'reports', label: '研报覆盖' }, { value: 'resilience', label: '抗分歧' }]),
                    { value: 'ai', label: <span><RobotOutlined /> AI筛选</span> },
                  ]}
                />
                {activeTab === 'ai' && aiResults && (
                  <span className="panel-badge neutral">{aiResults.totalCount} 只</span>
                )}
              </div>
            </div>

            {(activeTab === 'change' || activeTab === 'resilience' || activeTab === 'reports') ? renderStocksTab() : renderAiTab()}
          </div>
        </div>
      </Drawer>

      {/* 粘贴结果弹窗 */}
      <Modal
        title={
          <span>
            <SnippetsOutlined style={{ marginRight: 8 }} />
            粘贴AI分析结果
          </span>
        }
        open={pasteModalVisible}
        onCancel={() => setPasteModalVisible(false)}
        onOk={handlePasteConfirm}
        okText="解析并导入"
        cancelText="取消"
        width={600}
      >
        <div style={{ marginBottom: 12, fontSize: 12, color: '#8c8c8c' }}>
          将从豆包/千问等AI平台获取的JSON结果粘贴到下方，格式需包含 <code>recommendations</code> 数组
        </div>
        <TextArea
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder='粘贴格式：{"recommendations":[{"stockName":"股票名","code":"sh688xxx","change":5.23,"reason":"推荐理由"}]}'
          rows={10}
        />
      </Modal>

      {/* 研报弹窗 */}
      <Modal
        title={<span><span>📰</span> {currentGoodNewsStock} 利好消息</span>}
        open={showGoodNewsModal}
        onCancel={() => setShowGoodNewsModal(false)}
        footer={null}
        width={800}
        className="good-news-modal"
      >
        {matchedReports.length > 0 ? (
          <div className="good-news-list">
            {matchedReports.map((report, index) => (
              <div key={index} className="good-news-item">
                <div
                  className="good-news-title"
                  dangerouslySetInnerHTML={{ __html: highlightStockName(report.title, currentGoodNewsStock) }}
                />
                <div className="good-news-time">{report.createTime ? dayjs(report.createTime).format('YYYY-MM-DD HH:mm:ss') : ''}</div>
                <div
                  className="good-news-content"
                  dangerouslySetInnerHTML={{ __html: highlightStockName(report.text, currentGoodNewsStock) }}
                />
              </div>
            ))}
          </div>
        ) : (
          <Empty description="暂无匹配的利好消息" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        )}
      </Modal>
    </>
  );
};

export default BuyPointDiagnosisDrawer;