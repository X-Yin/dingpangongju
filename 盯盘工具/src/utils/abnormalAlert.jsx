import { Modal } from 'antd';
import axios from 'axios';

const API_BASE = ``;

// A 股严重异常波动（异动）指标：连续 10 个交易日累计偏离值达 +100% / 跌幅 -50%，
// 连续 30 个交易日累计偏离值达 +200% / 跌幅 -70%
// 交易所口径的「收盘价涨跌幅偏离值累计值」=（个股期末价/期初前收盘价-1）-（对应分类指数期末点位/期初前收盘点位-1），
// 即个股区间涨跌幅要扣掉对应指数区间涨跌幅，不能只看个股自身涨幅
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

// 异动阈值基准（个股 + 对应指数的 10/30 交易日基准点位），后端按自然日缓存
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
// 无法取指数基准（indexBase10/30 为空），偏离值会退化为仅个股区间涨跌幅，展示时已扣除指数涨幅显示 '--'
export const buildBasisFromKlines = (klineData, marketCode) => {
  const klines = (Array.isArray(klineData) ? klineData : [])
    .map((item) => ({ trade_date: Number(item.trade_date), close_px: Number(item.close_px) }))
    .filter((item) => Number.isFinite(item.trade_date) && Number.isFinite(item.close_px) && item.close_px > 0)
    .sort((a, b) => a.trade_date - b.trade_date);
  if (klines.length < 11) return null;
  // 盘中且日 K 尚未包含当日（数据源未生成当日 K）时，窗口起点前移一个交易日，保证期初与实时期末相隔 N 个交易日
  const todayYmd = Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(/\D/g, ''));
  const now = new Date();
  const timeVal = now.getHours() * 60 + now.getMinutes();
  const weekday = now.getDay() >= 1 && now.getDay() <= 5;
  const offset = weekday && timeVal >= 555 && klines[klines.length - 1].trade_date !== todayYmd ? 1 : 0;
  const closeBack = (back) => {
    const v = Number(klines[klines.length - 1 - back]?.close_px);
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const base10 = closeBack(10 - offset);
  const base30 = closeBack(30 - offset);
  if (!base10 && !base30) return null;
  const lastItem = klines[klines.length - 1];
  const lastClose = Number(lastItem.close_px);
  return {
    base10,
    base30,
    lastDate: lastItem.trade_date,
    lastClose: Number.isFinite(lastClose) && lastClose > 0 ? lastClose : null,
    indexCode: getBenchmarkIndexCode(marketCode),
    indexBase10: null,
    indexBase30: null,
    indexLastClose: null,
  };
};

// 基准指数实时点位（上证综指 / 深证成指 / 创业板指 / 科创50）
export const fetchIndexQuotes = async () => {
  const res = await axios.get(`${API_BASE}/theme_monitor_index_quotes`);
  return res.data || {};
};

// 对应分类指数的区间累计涨跌幅（%）：优先用实时点位，取不到时退回最近收盘点位
const getIndexCumPct = (basis, days, indexQuote) => {
  const indexBase = Number(days === 10 ? basis?.indexBase10 : basis?.indexBase30);
  if (!Number.isFinite(indexBase) || indexBase <= 0) return null;
  const live = Number(indexQuote?.price);
  const current = Number.isFinite(live) && live > 0 ? live : Number(basis?.indexLastClose);
  if (!Number.isFinite(current) || current <= 0) return null;
  return (current / indexBase - 1) * 100;
};

// 个股在指定窗口的累计偏离值：个股区间涨跌幅 - 对应指数区间涨跌幅
const getDeviation = (basis, price, days, indexQuote) => {
  const base = Number(days === 10 ? basis?.base10 : basis?.base30);
  const last = Number(price);
  if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(last) || last <= 0) return null;
  const stockPct = (last / base - 1) * 100;
  const indexCum = getIndexCumPct(basis, days, indexQuote);
  return { stockPct, indexCum, deviationPct: indexCum == null ? stockPct : stockPct - indexCum };
};

// 结合「历史基准收盘价 + 对应指数基准点位 + 当前实时价/指数点位」计算某只个股的异动状态
// 返回 { level: 'trigger' | 'near', days, threshold, deviationPct, stockPct, indexCum, targetPrice, gap }，未临近时返回 null
export const getAbnormalAlert = (basis, price, indexQuote) => {
  const last = Number(price);
  if (!basis || !Number.isFinite(last) || last <= 0) return null;
  const candidates = [];
  ABNORMAL_ALERT_RULES.forEach(({ days, up, down }) => {
    const calc = getDeviation(basis, last, days, indexQuote);
    if (!calc) return;
    const { deviationPct, stockPct, indexCum } = calc;
    const base = Number(days === 10 ? basis.base10 : basis.base30);
    [up, down].forEach((threshold) => {
      const dir = threshold > 0 ? 1 : -1;
      const gap = dir > 0 ? threshold - deviationPct : deviationPct - threshold;
      // 异动价：偏离值刚好达到阈值时的个股价格（按当前指数区间涨幅折算）
      const targetPrice = base * (1 + (threshold + (indexCum || 0)) / 100);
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
    const base = Number(days === 10 ? basis.base10 : basis.base30);
    const deviationPct = calc ? calc.deviationPct : null;
    const indexCum = calc ? calc.indexCum : null;
    const stockPct = calc ? calc.stockPct : null;
    const triggered = deviationPct != null && deviationPct >= up;
    const gap = deviationPct == null ? null : up - deviationPct;
    // 异动价：偏离值刚好达到阈值时的个股价格（按当前指数区间涨幅折算）
    const targetPrice = Number.isFinite(base) && base > 0
      ? base * (1 + (up + (indexCum || 0)) / 100)
      : null;
    const needPct = targetPrice ? (targetPrice / last - 1) * 100 : null;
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
    const calc = getDeviation(basis, limitPrice, days, indexQuote);
    if (!calc) return null;
    const base = Number(days === 10 ? basis.base10 : basis.base30);
    const targetPrice = Number.isFinite(base) && base > 0
      ? base * (1 + (up + (calc.indexCum || 0)) / 100)
      : null;
    const gap = up - calc.deviationPct;
    return {
      days,
      threshold: up,
      deviationPct: calc.deviationPct,
      gap,
      triggered: gap <= 0,
      // 明涨停价离异动价还差多少（%），已触发时为负数
      extraPct: targetPrice ? (targetPrice / limitPrice - 1) * 100 : null,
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
              个股区间涨跌幅 {formatPct(row.stockPct)}，
              已扣除{indexName || '对应指数'}区间涨跌幅 {formatPct(row.indexCum)}
            </div>
            {!row.triggered && row.targetPrice != null && (
              <div style={{ fontSize: 12, color: '#8c8c8c' }}>
                未来异动价 <b style={{ color: '#595959' }}>{row.targetPrice.toFixed(2)}</b>，
                还需涨幅 <b style={{ color: '#cf1322' }}>{formatPct(row.needPct)}</b>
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
