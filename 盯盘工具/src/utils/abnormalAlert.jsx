import { Modal } from 'antd';
import axios from 'axios';
import { isTradingDay } from './tradingDay';

const API_BASE = ``;

// A 股严重异常波动（异动）指标：连续 10 个交易日累计偏离值达 +100% / 跌幅 -50%，
// 连续 30 个交易日累计偏离值达 +200% / 跌幅 -70%
// 交易所口径（2026-12-09 修正）：单日收盘价涨跌幅偏离值 = 个股当日涨跌幅 − 对应分类指数当日涨跌幅，
// 「连续 N 个交易日累计偏离值」= 窗口内每日偏离值算术求和（非端点复利差——连续涨停时
// 端点复利法会显著高估偏离值，如华丰科技 11/27、11/30 连续 20% 涨停会被高估约 10 个百分点）
export const ABNORMAL_ALERT_RULES = [
  { days: 10, up: 100, down: -50 },
  { days: 30, up: 200, down: -70 },
];
export const ABNORMAL_ALERT_NEAR_POINTS = 10; // 距阈值 10 个百分点以内视为「临近异动」

// 各板块对应的「分类指数」（交易所偏离值口径的基准）
export const INDEX_BENCHMARK_NAMES = {
  sh000001: '上证综指',
  sh000688: '科创50',
  sz399001: '深证成指',
  sz399006: '创业板指',
};

const formatPct = (v, { sign = true } = {}) => {
  if (v === undefined || v === null || Number.isNaN(Number(v))) return '--';
  const num = Number(v);
  const prefix = sign && num > 0 ? '+' : '';
  return `${prefix}${num.toFixed(2)}%`;
};

// 各股对应的「分类指数」（交易所偏离值口径）：沪市主板→上证综指、科创板→科创50、
// 深市主板→深证成指、创业板→创业板指
export const getBenchmarkIndexCode = (marketCode) => {
  const m = /^(sh|sz)(\d{6})$/.exec(String(marketCode || '').toLowerCase());
  if (!m) return null;
  const [, exchange, pureCode] = m;
  if (exchange === 'sh') return /^(688|689)/.test(pureCode) ? 'sh000688' : 'sh000001';
  if (/^399/.test(pureCode)) return 'sz399001';
  return /^(300|301)/.test(pureCode) ? 'sz399006' : 'sz399001';
};

// 异动阈值基准（窗口内每日个股/指数涨跌幅的算术和等统计量），后端按自然日缓存
// basis 形状（w10/w30 同构）：
//   stockSum/indexSum   窗口内每日涨跌幅的算术和（窗口 = 日 K 最后一天往前的 N 个单日涨跌）
//   dropStock/dropIndex 盘中实时替换时需丢弃的边界日偏离
//                       （日 K 已含今日 → 丢弃今日的 K 线部分偏离；未含今日 → 丢弃窗口最旧一天）
//   oldestStock/oldestIndex 窗口最旧一天的偏离，用于测算「明日触发所需涨幅」（窗口明日滑动）
//   livePrevClose/indexLivePrevClose 今日前一交易日收盘价（实时单日涨跌幅的基准）
// 请求失败（网络抖动 / 后端 500）自动重试，降低瞬时故障导致的「暂无基准数据」概率
export const fetchAbnormalBasis = async (marketCodes) => {
  const codes = [...new Set((Array.isArray(marketCodes) ? marketCodes : [marketCodes])
    .map((c) => String(c || '').trim().toLowerCase())
    .filter((c) => /^(sh|sz)\d{6}$/.test(c)))];
  if (codes.length === 0) return {};
  const request = () => axios.get(`${API_BASE}/theme_monitor_alert_basis`, { params: { codes: codes.join(',') }, timeout: 20000 });
  let res = null;
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    try {
      res = (await request()).data || {};
      break;
    } catch (error) {
      lastErr = error;
      if (i < 2) await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  if (!res) throw lastErr || new Error('获取异动基准失败');
  return res;
};

// 兜底：用前端已加载的日 K 数据本地计算异动基准（口径与后端 fetchAbnormalBasis 一致）。
// 无法取指数数据（indexSum 为 null），偏离值会退化为仅个股单日涨跌幅累计，展示时已扣除指数涨幅显示 '--'
export const buildBasisFromKlines = (klineData, marketCode) => {
  const klines = (Array.isArray(klineData) ? klineData : [])
    .map((item) => ({ trade_date: Number(item.trade_date), close_px: Number(item.close_px) }))
    .filter((item) => Number.isFinite(item.trade_date) && Number.isFinite(item.close_px) && item.close_px > 0)
    .sort((a, b) => a.trade_date - b.trade_date);
  if (klines.length < 12) return null;
  const todayYmd = Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(/\D/g, ''));
  const klineHasToday = klines[klines.length - 1].trade_date === todayYmd;
  const stockPctAt = (i) => (klines[i].close_px / klines[i - 1].close_px - 1) * 100;
  const buildWindow = (n) => {
    if (klines.length < n + 2) return null;
    const start = klines.length - n;
    let stockSum = 0;
    for (let i = start; i < klines.length; i++) stockSum += stockPctAt(i);
    const dropIdx = klineHasToday ? klines.length - 1 : start;
    const oldestIdx = klineHasToday ? start : start + 1;
    return {
      stockSum,
      indexSum: null,
      dropStock: stockPctAt(dropIdx),
      dropIndex: null,
      oldestStock: stockPctAt(oldestIdx),
      oldestIndex: null,
    };
  };
  const w10 = buildWindow(10);
  const w30 = buildWindow(30);
  if (!w10 && !w30) return null;
  // 今日前一交易日收盘（实时单日涨跌幅基准）；找不到时按窗口边界退化
  let livePrevClose = null;
  for (let i = klines.length - 1; i >= 0; i--) {
    if (klines[i].trade_date < todayYmd) {
      livePrevClose = klines[i].close_px;
      break;
    }
  }
  if (!Number.isFinite(livePrevClose) || livePrevClose <= 0) {
    livePrevClose = klineHasToday ? klines[klines.length - 2]?.close_px : klines[klines.length - 1].close_px;
  }
  const lastItem = klines[klines.length - 1];
  return {
    indexCode: getBenchmarkIndexCode(marketCode),
    lastDate: lastItem.trade_date,
    lastClose: lastItem.close_px,
    klineHasToday,
    livePrevClose,
    indexLivePrevClose: null,
    indexLastClose: null,
    w10,
    w30,
  };
};

// 基准指数实时点位（上证综指 / 深证成指 / 创业板指 / 科创50）
export const fetchIndexQuotes = async () => {
  const res = await axios.get(`${API_BASE}/theme_monitor_index_quotes`);
  return res.data || {};
};

// 当前是否处于交易时段（含 9:15 竞价起），用于决定是否用实时价替换窗口边界日
const isLiveSessionNow = () => {
  const now = new Date();
  const timeVal = now.getHours() * 60 + now.getMinutes();
  return isTradingDay(now) && timeVal >= 555;
};

// 今日实时单日涨跌幅（实时价 vs 今日前一交易日收盘）
const getLiveStockPct = (basis, price) => {
  const prev = Number(basis?.livePrevClose);
  const last = Number(price);
  if (!Number.isFinite(prev) || prev <= 0 || !Number.isFinite(last) || last <= 0) return null;
  return (last / prev - 1) * 100;
};

// 今日指数实时单日涨跌幅：优先用实时点位，取不到时退回指数最近收盘点位
const getLiveIndexPct = (basis, indexQuote) => {
  const prev = Number(basis?.indexLivePrevClose);
  if (!Number.isFinite(prev) || prev <= 0) return null;
  const live = Number(indexQuote?.price);
  const current = Number.isFinite(live) && live > 0 ? live : Number(basis?.indexLastClose);
  if (!Number.isFinite(current) || current <= 0) return null;
  return (current / prev - 1) * 100;
};

const numOr0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// 个股在指定窗口的累计偏离值（交易所逐日求和口径）：
// 窗口内每日偏离值算术求和；交易时段用「今日实时单日涨跌幅」替换窗口边界日。
// 返回 { stockPct, indexCum, deviationPct, oldestDev }，无窗口数据时返回 null
const getDeviation = (basis, price, days, indexQuote) => {
  const w = days === 10 ? basis?.w10 : basis?.w30;
  if (!w || !Number.isFinite(Number(w.stockSum))) return null;
  let stockPct = Number(w.stockSum);
  let indexCum = Number.isFinite(Number(w.indexSum)) ? Number(w.indexSum) : null;
  const liveStock = isLiveSessionNow() ? getLiveStockPct(basis, price) : null;
  if (liveStock != null) {
    stockPct = stockPct - numOr0(w.dropStock) + liveStock;
    if (indexCum != null) {
      const liveIdx = getLiveIndexPct(basis, indexQuote);
      indexCum = indexCum - numOr0(w.dropIndex) + (liveIdx == null ? 0 : liveIdx);
    }
  }
  // 窗口最旧一天的偏离（明日窗口滑动时移出）：个股部分 − 指数部分（无指数数据时退化为个股部分）
  const oldestDev = numOr0(w.oldestStock) - numOr0(w.oldestIndex);
  return { stockPct, indexCum, deviationPct: indexCum == null ? stockPct : stockPct - indexCum, oldestDev };
};

// 结合「窗口每日偏离值求和 + 当前实时价/指数点位」计算某只个股的异动状态
// 返回 { level: 'trigger' | 'near', days, threshold, deviationPct, stockPct, indexCum, targetPrice, gap }，未临近时返回 null
export const getAbnormalAlert = (basis, price, indexQuote) => {
  const last = Number(price);
  if (!basis || !Number.isFinite(last) || last <= 0) return null;
  const candidates = [];
  ABNORMAL_ALERT_RULES.forEach(({ days, up, down }) => {
    const calc = getDeviation(basis, last, days, indexQuote);
    if (!calc) return;
    const { deviationPct, stockPct, indexCum, oldestDev } = calc;
    [up, down].forEach((threshold) => {
      const dir = threshold > 0 ? 1 : -1;
      const gap = dir > 0 ? threshold - deviationPct : deviationPct - threshold;
      // 未来异动价：假设明日指数不涨不跌、窗口滑过最旧一天后，
      // 明日个股涨幅 x 使累计偏离值恰达阈值（x = 阈值 − 当前累计 + 最旧一天偏离）
      const needPct = threshold - deviationPct + oldestDev;
      const targetPrice = last * (1 + needPct / 100);
      const item = { days, threshold, deviationPct, stockPct, indexCum, targetPrice, gap };
      if (gap <= 0) candidates.push({ ...item, level: 'trigger', gap: 0 });
      else if (gap <= ABNORMAL_ALERT_NEAR_POINTS) candidates.push({ ...item, level: 'near' });
    });
  });
  if (candidates.length === 0) return null;
  const triggered = candidates.filter((c) => c.level === 'trigger');
  if (triggered.length > 0) return triggered.sort((a, b) => a.days - b.days)[0];
  return candidates.sort((a, b) => a.gap - b.gap)[0];
};

// 异动查询用的双窗口明细：固定返回 10 日 / 30 日两组，各自标注是否触发
// 只展示未触发窗口会让「已触发 10 日、未触发 30 日」的个股看起来只有 30 日口径
export const getAbnormalWindowRows = (basis, price, indexQuote) => {
  const last = Number(price);
  if (!basis || !Number.isFinite(last) || last <= 0) return [];
  return ABNORMAL_ALERT_RULES.map(({ days, up }) => {
    const calc = getDeviation(basis, last, days, indexQuote);
    const deviationPct = calc ? calc.deviationPct : null;
    const indexCum = calc ? calc.indexCum : null;
    const stockPct = calc ? calc.stockPct : null;
    const triggered = deviationPct != null && deviationPct >= up;
    const gap = deviationPct == null ? null : up - deviationPct;
    // 未来异动价（交易所逐日累加口径，路径依赖）：假设明日指数不涨不跌、窗口滑过最旧一天后，
    // 明日个股涨幅 x 使累计偏离值恰达阈值（x = 阈值 − 当前累计 + 最旧一天偏离）
    const needPct = deviationPct != null ? up - deviationPct + calc.oldestDev : null;
    const targetPrice = needPct != null ? last * (1 + needPct / 100) : null;
    return {
      days,
      threshold: up,
      deviationPct,
      stockPct,
      indexCum,
      targetPrice,
      needPct,
      triggered,
      near: !triggered && gap != null && gap <= ABNORMAL_ALERT_NEAR_POINTS,
    };
  });
};

// 涨停幅度：创业板 / 科创板 20%，北交所 30%，主板 ST 股 5%，其余主板 10%
export const getLimitUpPct = (marketCode, name) => {
  const raw = String(marketCode || '').toLowerCase();
  // 纯 6 位代码按沪深规则补前缀，避免创业板 / 科创板被误判为主板 10%
  const pure = /^(\d{6})$/.exec(raw);
  const code = pure ? `${pure[1].startsWith('6') ? 'sh' : 'sz'}${pure[1]}` : raw;
  if (code === 'sh000688' || code === 'sz399006') return 20;
  if (/^bj/.test(code)) return 30;
  const indexCode = getBenchmarkIndexCode(code);
  if (indexCode === 'sh000688' || indexCode === 'sz399006') return 20;
  if (/^\*?\s*st/i.test(String(name || '').trim())) return 5;
  return 10;
};

// 「假设明日涨停」测算：个股按涨停价收盘、所跟踪指数维持今日不变，
// 计算明日收盘后的累计偏离值，以及距触发异动还差多少个百分点
export const getLimitUpForecast = (basis, price, indexQuote, limitUpPct) => {
  const last = Number(price);
  const limit = Number(limitUpPct);
  if (!basis || !Number.isFinite(last) || last <= 0 || !Number.isFinite(limit) || limit <= 0) return null;
  const limitPrice = last * (1 + limit / 100);
  const windows = ABNORMAL_ALERT_RULES.map(({ days, up }) => {
    const calc = getDeviation(basis, last, days, indexQuote);
    if (!calc) return null;
    // 明日窗口滑过最旧一天、指数维持不变 → 明日偏离值 = 当前累计 − 最旧一天偏离 + 涨停幅度
    const devTomorrow = calc.deviationPct - calc.oldestDev + limit;
    const gap = up - devTomorrow;
    // 明日触发所需涨幅（指数持平）；与明日涨停价比较得额外还需涨幅
    const needPct = up - calc.deviationPct + calc.oldestDev;
    const targetPrice = needPct != null ? last * (1 + needPct / 100) : null;
    return {
      days,
      threshold: up,
      deviationPct: devTomorrow,
      gap,
      triggered: gap <= 0,
      // 明涨停价离异动价还差多少（%），已触发时为负数
      extraPct: targetPrice != null ? (targetPrice / limitPrice - 1) * 100 : null,
    };
  }).filter(Boolean);
  if (windows.length === 0) return null;
  return { limitUpPct: limit, limitPrice, windows };
};

// 异动查询明细：单个弹窗与批量股票卡片共用，保证两种入口展示的口径和内容完全一致
// quote: { price }，basis: 后端基准数据，indexQuote: 对应指数的实时点位
// code / name：用于判断涨停幅度（板块 + ST），缺省时按基准指数推断
export const AbnormalQueryContent = ({ quote, basis, indexQuote, code, name }) => {
  const price = Number(quote?.price);
  const hasPrice = Number.isFinite(price) && price > 0;
  const rows = getAbnormalWindowRows(basis, hasPrice ? price : null, indexQuote);
  const indexName = basis?.indexCode ? INDEX_BENCHMARK_NAMES[basis.indexCode] || basis.indexCode : null;
  const forecast = getLimitUpForecast(
    basis,
    hasPrice ? price : null,
    indexQuote,
    getLimitUpPct(code || basis?.indexCode, name)
  );
  const forecastMap = new Map((forecast?.windows || []).map((item) => [item.days, item]));
  if (!hasPrice) {
    return <div>当前无实时行情（停牌或未开盘），暂无法计算异动偏离值。</div>;
  }
  if (rows.length === 0) {
    return <div>暂无历史基准数据，无法计算异动偏离值。</div>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        当前价：<b>{price.toFixed(2)}</b>{indexName ? `，对应基准指数：${indexName}` : ''}
        {forecast ? <>，明日涨停价 <b style={{ color: '#cf1322' }}>{forecast.limitPrice.toFixed(2)}</b>（+{forecast.limitUpPct}%）</> : ''}
      </div>
      <div style={{ fontSize: 12, color: '#8c8c8c' }}>
        偏离值口径：窗口内每日（个股涨幅 − {indexName || '指数'}涨幅）算术求和
      </div>
      {rows.map((row) => {
        const fc = forecastMap.get(row.days);
        return (
          <div key={row.days} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div>
              连续 {row.days} 个交易日累计偏离值达 {formatPct(row.threshold, { sign: false })}：
              {row.triggered
                ? <b style={{ color: '#cf1322' }}>已触发</b>
                : <b style={{ color: row.near ? '#d46b08' : '#595959' }}>{row.near ? '临近（未触发）' : '未触发'}</b>}
              <span style={{ marginLeft: 8 }}>当前偏离值 <b>{formatPct(row.deviationPct)}</b></span>
            </div>
            <div style={{ fontSize: 12, color: '#8c8c8c' }}>
              个股单日涨跌幅累计 {formatPct(row.stockPct)}，
              已扣除{indexName || '对应指数'}单日涨跌幅累计 {formatPct(row.indexCum)}
            </div>
            {!row.triggered && row.targetPrice != null && (
              <div style={{ fontSize: 12, color: '#8c8c8c' }}>
                {row.needPct > 0 ? (
                  <>
                    未来异动价 <b style={{ color: '#595959' }}>{row.targetPrice.toFixed(2)}</b>
                    （假设明日{indexName || '指数'}不涨不跌），
                    还需涨幅 <b style={{ color: '#cf1322' }}>{formatPct(row.needPct)}</b>
                  </>
                ) : (
                  <>假设明日{indexName || '指数'}不涨不跌，明日不涨也可能触发异动（窗口滑过最旧一天后偏离值上升）</>
                )}
              </div>
            )}
            {fc && (
              <div style={{ fontSize: 12, color: '#8c8c8c' }}>
                假设明日涨停（所跟踪指数维持今日不变）：偏离值 <b style={{ color: '#595959' }}>{formatPct(fc.deviationPct)}</b>，
                {fc.triggered
                  ? <b style={{ color: '#cf1322' }}>{row.triggered ? '仍高于异动阈值' : '明日涨停即触发异动'}</b>
                  : (
                    <>
                      距异动还差 <b style={{ color: '#cf1322' }}>{fc.gap.toFixed(2)} 个百分点</b>
                      {fc.extraPct != null && fc.extraPct > 0 ? `（需自明日涨停价再涨 ${fc.extraPct.toFixed(2)}%）` : ''}
                    </>
                  )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

// 「异动查询」弹窗：同时展示 10 日 / 30 日两个窗口的触发状态
// stock: { name, code }，quote: { price }，basis: 后端基准数据，indexQuote: 对应指数的实时点位
export const showAbnormalQuery = (stock, quote, basis, indexQuote) => {
  Modal.info({
    title: `${stock?.name || '个股'} 异动查询`,
    content: <AbnormalQueryContent quote={quote} basis={basis} indexQuote={indexQuote} code={stock?.code} name={stock?.name} />,
    okText: '知道了',
  });
};
