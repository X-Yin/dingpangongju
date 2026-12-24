// AI 战略 - 历史探查：把过去 100 天指数 K 线/分时与全部历史情绪、成交量、资金数据拼装成提示词
// 用户点击下载 txt 文件，把整段文本交给 AI，返回标准 JSON 后粘贴解析渲染

const fmtPct = (v) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(2)}%`;
};

const fmtSigned = (v, digits = 2) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}`;
};

const fmtMinute = (minute) => {
  if (minute == null) return '--';
  const s = String(minute);
  if (s.includes(':')) return s.padStart(5, '0');
  const num = parseInt(s, 10);
  if (!Number.isFinite(num)) return s;
  const h = Math.floor(num / 100);
  const m = num % 100;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

// 集合竞价开盘涨跌幅：分时序列 09:30 附近的首个点（相对昨收）
const openGapOfSeries = (series) => {
  if (!Array.isArray(series) || series.length === 0) return null;
  const first = series.find((p) => p && p.t != null && p.v != null && Number.isFinite(Number(p.v)));
  if (!first) return null;
  const minute = Number(String(fmtMinute(first.t)).replace(':', ''));
  if (!Number.isFinite(minute) || minute > 935) return null;
  return Number(first.v);
};

const describeOpenGap = (v) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '竞价数据缺失';
  if (num > 0.05) return `高开 ${num.toFixed(2)}%`;
  if (num < -0.05) return `低开 ${Math.abs(num).toFixed(2)}%`;
  return `平开 ${num.toFixed(2)}%`;
};

const formatSeriesCompact = (points, { perLine = 12, withSign = true } = {}) => {
  if (!Array.isArray(points) || points.length === 0) return '（无数据）';
  const tokens = points
    .filter((p) => p && p.t != null && p.v != null && Number.isFinite(Number(p.v)))
    .map((p) => {
      const n = Number(p.v);
      const val = withSign ? `${n >= 0 ? '+' : ''}${n.toFixed(2)}` : n.toFixed(2);
      return `${fmtMinute(p.t)}:${val}`;
    });
  if (tokens.length === 0) return '（无数据）';
  const lines = [];
  for (let i = 0; i < tokens.length; i += perLine) {
    lines.push(tokens.slice(i, i + perLine).join(' '));
  }
  return lines.join('\n');
};

const formatKlineRows = (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) return '（无数据）';
  return rows
    .map((r) => {
      const amountYi = r.amount != null && Number.isFinite(Number(r.amount))
        ? ` 成交额${(Number(r.amount) / 1e8).toFixed(0)}亿`
        : '';
      return `${r.date} 开${r.open} 高${r.high} 低${r.low} 收${r.close} 涨跌${fmtPct(r.change)} MA5:${r.ma5 ?? '--'} MA10:${r.ma10 ?? '--'} MA20:${r.ma20 ?? '--'}${amountYi}`;
    })
    .join('\n');
};

const formatTechEmotionAll = (list) => {
  if (!Array.isArray(list) || list.length === 0) return '（无数据）';
  return list
    .map((item) => {
      const avg = item.avgChange != null ? ` 平均涨幅${fmtPct(item.avgChange)}` : '';
      const ice = item.hasIce ? ' 冰点' : '';
      return `${item.date} 情绪${Number(item.emotion).toFixed(2)}${avg}${ice}`;
    })
    .join('\n');
};

const formatFundAll = (list) => {
  if (!Array.isArray(list) || list.length === 0) return '（无数据）';
  return list
    .map((item) => {
      const main = item.mainMoney != null ? `${fmtSigned(item.mainMoney)}亿` : '--';
      const diff = item.amountChangeDiff != null ? `${fmtSigned(item.amountChangeDiff)}亿` : '--';
      const total = item.totalAmount != null ? `${item.totalAmount}亿` : '--';
      return `${item.date} 主力净流入${main} 较昨日成交额变化${diff} 两市成交额${total}`;
    })
    .join('\n');
};

const formatHistoryTline = (history) => {
  const dates = history?.dates || [];
  const data = history?.data || {};
  if (dates.length === 0) return '（无数据）';
  const blocks = dates.map((date) => {
    const day = data[date] || {};
    const gaps = Object.entries(day)
      .map(([label, series]) => `${label}${describeOpenGap(openGapOfSeries(series))}`)
      .join('；');
    const parts = Object.entries(day).map(([label, series]) => {
      const last = series.length ? series[series.length - 1] : null;
      const lastText = last ? `（收盘${fmtPct(last.v)}）` : '';
      return `#### ${label}${lastText}\n${formatSeriesCompact(series)}`;
    });
    return `### ${date}${gaps ? `（竞价：${gaps}）` : ''}\n${parts.join('\n') || '（无数据）'}`;
  });
  return `说明：以下为每个交易日 09:30-15:00 分时涨跌幅的 5 分钟采样（相对昨收，单位 %），每个交易日标题中的「竞价」即 09:30 首个点对应的开盘涨跌幅。\n${blocks.join('\n')}`;
};

const formatTodayTline = (indexTlineToday) => {
  const entries = Object.entries(indexTlineToday || {});
  if (entries.length === 0) return '（无数据）';
  return entries
    .map(([label, obj]) => {
      const series = obj?.series || [];
      const last = series.length ? series[series.length - 1] : null;
      const lastText = last ? `（最新 ${fmtPct(last.v)}）` : '';
      const gap = openGapOfSeries(series);
      const gapText = gap != null ? `竞价${describeOpenGap(gap)} ` : '';
      return `### ${label}（${obj?.date ?? '--'}）${gapText}${lastText}\n${formatSeriesCompact(series)}`;
    })
    .join('\n');
};

export const HISTORY_JSON_SCHEMA_TEXT = `{
  "similarDay": {
    "date": "YYYYMMDD",
    "similarity": 85,
    "summary": "当下走势与历史最相似一天的一句话结论",
    "dimensions": [
      { "dimension": "K线走势", "evidence": "引用具体数据说明相似点" },
      { "dimension": "分时走势", "evidence": "对比今日与历史日的竞价开盘方向与幅度、盘中分时曲线形态的相似点" },
      { "dimension": "科技情绪", "evidence": "引用具体数据说明相似点" },
      { "dimension": "成交量", "evidence": "引用具体数据说明相似点" },
      { "dimension": "资金流向", "evidence": "引用具体数据说明相似点" }
    ],
    "commonPoints": ["共同点1", "共同点2"],
    "differences": ["不同点1", "不同点2"]
  },
  "todayOutlook": {
    "summary": "今天接下来走势的一句话结论",
    "trend": "震荡上行 | 冲高回落 | 震荡下行 | 单边上涨 | 单边下跌 等",
    "fundFlow": {
      "direction": "净流入 | 净流出 | 持平",
      "magnitude": "预计金额区间，如 净流入 200~400 亿",
      "reason": "判断依据（引用历史规律与今日数据）"
    },
    "volume": {
      "direction": "放量 | 缩量 | 持平",
      "magnitude": "预计量能变化，如 放量 500~1000 亿",
      "reason": "判断依据"
    },
    "confidence": 70,
    "keyPoints": ["关键观察点"],
    "risks": ["风险提示"]
  },
  "tomorrowOutlook": {
    "summary": "明天走势的一句话结论",
    "auction": {
      "direction": "高开 | 低开 | 平开",
      "magnitude": "预计幅度，如 高开 0.3%~0.8%",
      "reason": "判断依据"
    },
    "firstHalfHour": {
      "direction": "上冲 | 回落 | 震荡",
      "detail": "开盘前半小时的具体节奏描述",
      "reason": "判断依据"
    },
    "sentiment": {
      "state": "高潮 | 退潮 | 震荡",
      "detail": "明天科技情绪的具体判断",
      "reason": "判断依据"
    },
    "volume": {
      "direction": "放量 | 缩量 | 持平",
      "magnitude": "预计量能变化",
      "reason": "判断依据"
    },
    "confidence": 70,
    "keyPoints": ["关键观察点"],
    "watchSignals": ["需要盯住的观察信号"],
    "risks": ["风险提示"]
  }
}`;

export const buildHistoryPrompt = (ctx) => {
  if (!ctx) return '';
  const now = ctx.generatedAt || '';
  const today = ctx.today || {};
  const parts = [];

  parts.push(`# AI 战略 - 历史探查（相似历史日 + 今日剩余走势 + 明日走势预测）\n\n你是一位经验丰富的 A 股指数与市场节奏分析师。请根据下面提供的「三大指数过去 100 个交易日 K 线与分时数据」「全部历史科技情绪指数」「全部历史大盘成交量与主力资金净流入流出数据」以及「今日实时数据」，完成三项分析：\n1. 找出当下走势与历史最相似的是哪一天。必须综合分析 K 线走势、科技情绪变化规律、大盘成交量变化规律、资金流入流出变化规律，同时必须结合「分时数据」来匹配，不能只看单一维度。分时匹配要重点比较两项：① 竞价开盘方向与幅度（高开 / 低开 / 平开），今日与历史日的竞价方向必须一致、幅度必须接近；② 盘中分时走势形态（09:30 至当前时刻的分时曲线节奏，如低开高走、高开低走、冲高回落、单边下行、震荡等）的相似度。例如今天竞价低开 -1%，匹配出的历史日也必须是低开且幅度接近（如低开 -0.8% ~ -1.2%），绝不能选竞价高开 +1% 这种方向相反、幅度差别很大的日子；\n2. 根据历史过去走势规律，预测今天接下来的走势，重点包括资金净流入还是净流出、放量还是缩量；\n3. 根据历史过去走势规律，预测明天的走势，详细包括：早上竞价高开还是低开、开盘前半小时是上冲还是回落、明天情绪是高潮还是退潮又或者是震荡、明天是缩量还是放量。`);

  parts.push(`## 一、输出要求（必须严格遵守）\n请只输出一个合法的 JSON 对象，不要输出任何解释文字，不要使用 Markdown 代码块。JSON 结构如下：\n${HISTORY_JSON_SCHEMA_TEXT}\n\n字段说明：\n- similarDay.date 必须是下方历史数据中出现过的交易日（YYYYMMDD 字符串），similarity 为 0-100 的整数；dimensions 至少覆盖 K线走势、分时走势、科技情绪、成交量、资金流向五个维度，每条 evidence 必须引用具体日期和数字。\n- 分时匹配是筛选相似日的硬性前提：必须优先从竞价方向（高开 / 低开 / 平开）与今日一致的历史日中挑选，且竞价幅度要接近（一般相差不超过 0.5 个百分点），再比较盘中分时走势形态的相似度；竞价方向相反或幅度差距过大的日期一律不能作为最相似日。分时走势维度的 evidence 必须同时写出今日和历史日的竞价涨跌幅（如「今日竞价低开 -1.02%，20261105 竞价低开 -0.95%」）以及盘中分时走势的相似描述。\n- 只有在所有历史候选日的竞价方向都与今日不一致时，才允许选择盘中分时走势最接近的一天，并且必须在 differences 的第一条明确写出竞价方向差异。\n- todayOutlook.fundFlow.direction 只能取 "净流入" / "净流出" / "持平"；todayOutlook.volume.direction 只能取 "放量" / "缩量" / "持平"；并给出预计 magnitude 与 reason。\n- tomorrowOutlook.auction.direction 只能取 "高开" / "低开" / "平开"；firstHalfHour.direction 只能取 "上冲" / "回落" / "震荡"；sentiment.state 只能取 "高潮" / "退潮" / "震荡"；volume.direction 只能取 "放量" / "缩量" / "持平"。\n- 所有结论必须基于下方数据，尽量引用具体日期、点位、涨跌幅、情绪值、成交额、主力资金金额。\n- 注意区分「今天」与「明天」：todayOutlook 是今天剩余时段（若今日已收盘，则总结今日并说明已收盘），tomorrowOutlook 是下一个交易日。`);

  parts.push(`## 二、历史数据（采集时间 ${now}，数据日期 ${ctx.date || '--'}）`);

  parts.push(`### 1. 三大指数过去 100 个交易日 K 线数据（日期升序）\n${Object.entries(ctx.indexKline100 || {}).map(([label, rows]) => `#### ${label}（${rows?.length || 0} 根）\n${formatKlineRows(rows)}`).join('\n\n') || '（无数据）'}`);

  parts.push(`### 2. 三大指数过去 100 个交易日分时数据（5 分钟采样，含竞价开盘，日期升序）\n${formatHistoryTline(ctx.indexTlineHistory5m)}`);

  parts.push(`### 3. 科技情绪指数全部历史数据（日期升序，共 ${ctx.techEmotionAll?.length || 0} 天）\n${formatTechEmotionAll(ctx.techEmotionAll)}`);

  parts.push(`### 4. 大盘成交量与主力资金净流入流出全部历史数据（日期升序，共 ${ctx.marketFundAll?.length || 0} 天）\n${formatFundAll(ctx.marketFundAll)}`);

  parts.push(`### 5. 今日三大指数实时分时数据（${today.date || '--'}，1 分钟）\n${formatTodayTline(ctx.indexTlineToday)}`);

  const latestTech = today.techEmotion;
  const latestFund = today.fund;
  parts.push(`### 6. 今日科技情绪指数、成交量、资金净流入流出\n- 科技情绪指数：${latestTech ? `${latestTech.date} 情绪 ${Number(latestTech.emotion).toFixed(2)}${latestTech.avgChange != null ? `，平均涨幅 ${fmtPct(latestTech.avgChange)}` : ''}${latestTech.hasIce ? '，冰点' : ''}` : '（无数据）'}\n- 成交量与资金：${latestFund ? `${latestFund.date} 两市成交额 ${latestFund.totalAmount ?? '--'} 亿，较昨日成交额变化 ${latestFund.amountChangeDiff != null ? `${fmtSigned(latestFund.amountChangeDiff)} 亿` : '--'}，主力资金净流入 ${latestFund.mainMoney != null ? `${fmtSigned(latestFund.mainMoney)} 亿` : '--'}` : '（无数据）'}\n- 三大指数最新：${(today.indices || []).map((i) => `${i.label} ${i.close ?? '--'}（${fmtPct(i.change)}）`).join('；') || '（无数据）'}`);

  return parts.join('\n\n');
};
