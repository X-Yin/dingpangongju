const axios = require('axios');

// ========== 配置项 ==========
const WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/107cc21e-c391-426a-b3f2-052091cc3883";
// ============================

// 通用发送飞书交互卡片（card 已按 schema 2.0 组装）
async function sendFeishuCard(card) {
  const payload = {
    msg_type: "interactive",
    card,
  };
  try {
    const res = await axios.post(WEBHOOK_URL, payload, {
      headers: { "Content-Type": "application/json" },
    });
    return { success: true, data: res.data };
  } catch (err) {
    console.error("❌飞书卡片发送失败：", err.response?.data || err.message);
    return { success: false, error: err.response?.data || err.message };
  }
}

// 发送纯文本消息（msg_type: text）
async function sendFeishuText(content) {
  const payload = {
    msg_type: "text",
    content: { text: content },
  };
  try {
    const res = await axios.post(WEBHOOK_URL, payload, {
      headers: { "Content-Type": "application/json" },
    });
    return { success: true, data: res.data };
  } catch (err) {
    console.error("❌飞书文本消息发送失败：", err.response?.data || err.message);
    return { success: false, error: err.response?.data || err.message };
  }
}

// 构建盘中市场快照纯文本消息：纯罗列数据
// 资金：xxx、成交量：xxx、创业指数：xxx、科创指数：xxx、科技情绪：xxx
function buildMarketSnapshotText({ mainMoney, amountChangeDiff, chuangyeban, kechuangban, techEmotion }) {
  const formatIndex = (item) => {
    if (!item || item.close_px == null || isNaN(item.close_px)) return '--';
    let text = `${Number(item.close_px).toFixed(2)}`;
    if (item.change != null && !isNaN(item.change)) {
      const p = Number(item.change);
      text += `(${p > 0 ? '+' : ''}${p.toFixed(2)}%)`;
    }
    return text;
  };

  const emotionText = (techEmotion !== null && techEmotion !== undefined && !isNaN(Number(techEmotion)))
    ? `${Number(techEmotion) > 0 ? '+' : ''}${Number(techEmotion).toFixed(2)}`
    : '--';

  return `资金：${mainMoney || '--'}、成交量：${amountChangeDiff || '--'}、创业指数：${formatIndex(chuangyeban)}、科创指数：${formatIndex(kechuangban)}、科技情绪：${emotionText}`;
}

// 卡片时间标注（2026-11-15 用户要求）：明确区分
//   买点诊断触发时间（调度真正开始诊断的时刻，通常是 3/5 分钟整数倍）
//   卡片数据生成时间（诊断 + 选股全部跑完、构建卡片的时刻）
const formatBuyPointTimeLines = (triggerTime, timestamp) => {
  const generatedAt = timestamp || '--';
  const triggeredAt = triggerTime || generatedAt;
  return `> 买点诊断触发：${triggeredAt}\n> 卡片数据生成：${generatedAt}`;
};

// 买点诊断卡片：绿色主题，列出「开盘实战」页自选股 3 日涨幅榜前三，并点出其中的买点候选
//   mock=true 时为调试面板触发的 MOCK 测试卡片，卡片中额外标注说明
//   provisional=true 时为「10 秒兜底」临时命中卡片（2026-11-15 用户要求）：
//     橙色警告主题、不携带任何候选股，只说明命中了什么模式，提示立即去交易页面人工查看并自行决策；
//     候选股计算完成后由后端补发一张完整的绿色卡片
//   positionHint：买入仓位提示（与回测仓位管理一致的口径）
function buildBuyPointCard({ buyStocks, topStocks, timestamp, triggerTime, mock, provisional, modeLabel, positionHint, grabWarn }) {
  const list = Array.isArray(buyStocks) ? buyStocks : (Array.isArray(topStocks) ? topStocks : []);
  const fmtPct = (v) => (v == null || isNaN(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);

  // 10 秒兜底：不带候选股，只发命中模式 + 人工查看说明
  if (provisional) {
    const elements = [
      {
        tag: "markdown",
        content: `**⚡【买点诊断】已命中${modeLabel ? ` · ${modeLabel}` : ''}**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
      },
    ];
    if (mock) {
      elements.push({ tag: "markdown", content: "**🧪【MOCK 测试卡片】本条为调试用途，非实盘信号**" });
    }
    elements.push({ tag: "hr" });
    elements.push({
      tag: "markdown",
      content: "**⏳ 候选股票仍在计算中，本卡片不携带候选股。**\n\n请**立即前往交易页面人工查看**哪些标的命中，并自行决策，无需等待本卡片。\n\n候选股计算完成后会**自动补发一张带候选股的完整卡片**。",
    });
    elements.push({
      tag: "markdown",
      content: "**分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**",
    });
    return {
      schema: "2.0",
      config: { wide_screen_mode: true },
      header: {
        template: "orange",
        title: { tag: "plain_text", content: mock ? "⚡ 买点诊断已命中（候选计算中 · MOCK）" : "⚡ 买点诊断已命中（候选计算中）" },
      },
      body: { elements },
    };
  }
  const elements = [
    {
      tag: "markdown",
      content: `**🎯【买点诊断】命中买点**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
    },
  ];
  if (mock) {
    elements.push({ tag: "markdown", content: "**🧪【MOCK 测试卡片】本条为调试用途，非实盘信号**" });
  }
  elements.push({ tag: "hr" });
  if (positionHint) {
    elements.push({ tag: "markdown", content: `**📦 建议买入仓位：${positionHint}**` });
  }
  if (grabWarn) {
    // 「科技进攻抢仓」提醒（攻防兼备模式，2026-10-20 用户新增）：先卖出非科技连板持仓、再买入科技股
    elements.push({ tag: "markdown", content: grabWarn });
  }

  if (list.length === 0) {
    elements.push({ tag: "markdown", content: "当前自选股 3 日涨幅榜无可展示标的（创业板指 / 科创50 均不满足买点门槛）。" });
  } else {
    elements.push({ tag: "markdown", content: "**自选股 3 日涨幅榜前三**（与开盘实战页榜单一致）" });
    list.forEach((s, i) => {
      const resilience = (s.resilienceScore == null || isNaN(Number(s.resilienceScore)))
        ? '--'
        : Number(s.resilienceScore).toFixed(2);
      const candidateTag = s.isCandidate ? '　🎯**买点候选**' : '';
      elements.push({
        tag: "div",
        fields: [
          { is_short: true, text: { tag: "lark_md", content: `**${i + 1}. ${s.stockName || '--'}**（${s.code || '--'}）${candidateTag}` } },
          { is_short: true, text: { tag: "lark_md", content: `市场：${s.market || '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `当日：${fmtPct(s.change)}` } },
          { is_short: true, text: { tag: "lark_md", content: `3日：${fmtPct(s.change3d)}　抗分歧：${resilience}` } },
        ],
      });
    });
    if (list.some((s) => s.isCandidate)) {
      elements.push({ tag: "markdown", content: "**🎯 买点候选：榜单内满足买点资格且未封涨停的标的。**" });
    }
  }

  elements.push({
    tag: "markdown",
    content: "**分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "green",
      title: { tag: "plain_text", content: mock ? "🔔 买点诊断触发提醒（MOCK 测试）" : "🔔 买点诊断触发提醒" },
    },
    body: { elements },
  };
}

// 情绪游资-极致胜率买点卡片：绿色主题，列出「情绪游资-龙头列表」中的完整买点标的
//   positionHint：买入仓位提示（顺周期腿半仓，与回测双腿结构一致）
function buildHotMoneyLeaderCard({ buyStocks, timestamp, triggerTime, positionHint, holdOnlyWarn }) {
  const list = Array.isArray(buyStocks) ? buyStocks : [];
  const fmtPct = (v) => (v == null || isNaN(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
  const fmtNum = (v) => (v == null || isNaN(Number(v)) ? '--' : Number(v).toFixed(2));
  const elements = [
    {
      tag: "markdown",
      content: `**🎯【情绪游资-极致胜率】龙头列表出现完整买点标的**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
    },
    {
      tag: "hr",
    },
  ];
  if (positionHint) {
    elements.push({ tag: "markdown", content: `**📦 建议买入仓位：${positionHint}**` });
  }
  if (holdOnlyWarn) {
    // 「仅提醒不买入」提示（攻防兼备模式，2026-10-20 用户新增）：已有科技持仓时情绪游资不建仓
    elements.push({ tag: "markdown", content: holdOnlyWarn });
  }

  if (list.length === 0) {
    elements.push({ tag: "markdown", content: "龙头列表当前无完整买点标的。" });
  } else {
    elements.push({ tag: "markdown", content: "**情绪游资-龙头列表 · 完整买点标的**（强度分 − 差劲分 ≥ 30 且上证 3 日线斜率为正、未封涨停）" });
    list.forEach((s, i) => {
      elements.push({
        tag: "div",
        fields: [
          { is_short: true, text: { tag: "lark_md", content: `**${i + 1}. ${s.stockName || s.name || '--'}**（${s.code || '--'}）🎯**买点触发**` } },
          { is_short: true, text: { tag: "lark_md", content: `连板：${s.lianbanCount != null ? `${s.lianbanCount} 连板` : '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `当日：${fmtPct(s.change)}` } },
          { is_short: true, text: { tag: "lark_md", content: `强度−差劲：${fmtNum(s.delta)}` } },
        ],
      });
    });
  }

  elements.push({
    tag: "markdown",
    content: "**分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "green",
      title: { tag: "plain_text", content: "🔔 情绪游资-极致胜率 买点触发提醒" },
    },
    body: { elements },
  };
}

// 情绪游资-反向抱团龙头（逆周期）买点卡片：红色主题，列出反向抱团池中已触发择时的买点标的
//   positionHint：买入仓位提示（逆周期腿半仓，与回测双腿结构一致）
function buildHotMoneyReverseLeaderCard({ buyStocks, timing, timestamp, triggerTime, positionHint, holdOnlyWarn }) {
  const list = Array.isArray(buyStocks) ? buyStocks : [];
  const fmtPct = (v) => (v == null || isNaN(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
  const fmtNum = (v) => (v == null || isNaN(Number(v)) ? '--' : Number(v).toFixed(2));
  const elements = [
    {
      tag: "markdown",
      content: `**🎯【情绪游资-反向抱团龙头】逆周期择时触发反向抱团买点**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
    },
    {
      tag: "hr",
    },
  ];
  if (positionHint) {
    elements.push({ tag: "markdown", content: `**📦 建议买入仓位：${positionHint}**` });
  }
  if (holdOnlyWarn) {
    // 「仅提醒不买入」提示（攻防兼备模式，2026-10-20 用户新增）：已有科技持仓时情绪游资不建仓
    elements.push({ tag: "markdown", content: holdOnlyWarn });
  }

  if (timing) {
    const slopeText = timing.slopeClose == null ? '--' : fmtNum(timing.slopeClose);
    const dayText = timing.daysSinceTurnNeg == null ? '--' : `连续为负第 ${timing.daysSinceTurnNeg + 1} 天`;
    elements.push({
      tag: "markdown",
      content: `**大盘择时**：上证 3 日线斜率（收盘口径）${slopeText}，${dayText}；当日上证跌幅 ${fmtPct(timing.indexChange)}（门槛 ≤ ${timing.indexDropPct != null ? timing.indexDropPct : -0.5}%）`,
    });
  }

  if (list.length === 0) {
    elements.push({ tag: "markdown", content: "反向抱团池当前无已触发买点标的。" });
  } else {
    elements.push({ tag: "markdown", content: "**反向抱团池 · 逆周期买点标的**（窗口内盘中强度分累计命中第 2 次且未封涨停）" });
    list.forEach((s, i) => {
      elements.push({
        tag: "div",
        fields: [
          { is_short: true, text: { tag: "lark_md", content: `**${i + 1}. ${s.stockName || s.name || '--'}**（${s.code || '--'}）🎯**逆周期买点触发**` } },
          { is_short: true, text: { tag: "lark_md", content: `连板：${s.lianbanCount != null ? `${s.lianbanCount} 连板` : '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `当日：${fmtPct(s.change)}` } },
          { is_short: true, text: { tag: "lark_md", content: `强度分：${fmtNum(s.strengthScore)}（命中 ${s.hitCount != null ? s.hitCount : '--'} 次）` } },
        ],
      });
    });
  }

  elements.push({
    tag: "markdown",
    content: "**逆周期反向抱团为左侧博弈，波动更大，务必控制仓位、严守止损。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "red",
      title: { tag: "plain_text", content: "🔔 情绪游资-反向抱团龙头 买点触发提醒" },
    },
    body: { elements },
  };
}

// 卖点诊断卡片：红色主题，列出每个触发卖点的持仓股及触发原因
//   mock=true 时为调试面板触发的 MOCK 测试卡片，卡片中额外标注说明
function buildSellPointCard({ sellStocks, timestamp, mock }) {
  const elements = [
    {
      tag: "markdown",
      content: `**⚠️【卖点诊断】以下持仓已触发卖出条件**\n> ${timestamp || '--'}`,
    },
  ];
  if (mock) {
    elements.push({ tag: "markdown", content: "**🧪【MOCK 测试卡片】本条为调试用途，非实盘信号**" });
  }
  elements.push({ tag: "hr" });

  (sellStocks || []).forEach((s, i) => {
    const reasons = (s.reasons || []).join('\n');
    elements.push({
      tag: "div",
      fields: [
        {
          is_short: false,
          text: {
            tag: "lark_md",
            content: `**${i + 1}. ${s.stockName || '--'}（${s.code || '--'}）**\n现价：${s.closePrice ?? '--'}　触发条件：\n${reasons || '--'}`,
          },
        },
      ],
    });
  });

  elements.push({
    tag: "markdown",
    content: "**请及时关注并考虑减仓或卖出。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "red",
      title: { tag: "plain_text", content: mock ? "⚠️ 卖点诊断触发提醒（MOCK 测试）" : "⚠️ 卖点诊断触发提醒" },
    },
    body: { elements },
  };
}

// 首板洗盘-起爆拉升买点卡片：绿色主题，列出触发买点的候选股（竞价 ≥ 5% 直接买入 / 盘中 +8% 触发）
//   positionHint：买入仓位提示（账户拆两份、每份半仓，最多同时持有 2 只不同股票）
function buildFirstBoardWashBuyCard({ buyStocks, timestamp, triggerTime, positionHint, mock }) {
  const list = Array.isArray(buyStocks) ? buyStocks : [];
  const fmtPct = (v) => (v == null || isNaN(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
  const fmtNum = (v) => (v == null || isNaN(Number(v)) ? '--' : Number(v).toFixed(2));
  const elements = [
    {
      tag: "markdown",
      content: `**🎯【首板洗盘-起爆拉升】买点触发${mock ? '（MOCK 测试）' : ''}**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
    },
    { tag: "hr" },
  ];
  if (positionHint) {
    elements.push({ tag: "markdown", content: `**📦 建议买入仓位：${positionHint}**` });
  }

  if (list.length === 0) {
    elements.push({ tag: "markdown", content: "当前无触发买点的首板起爆候选股。" });
  } else {
    list.forEach((s, i) => {
      const w = s.washout || {};
      const washText = w.washDays != null
        ? `洗盘 ${w.washDays} 日，幅度 ${fmtPct(w.rangePct)}，平台高点 ${fmtNum(w.platformHigh)}`
        : '--';
      elements.push({
        tag: "markdown",
        content: `**${i + 1}. ${s.stockName || s.name || '--'}（${s.code || '--'}）**${s.board ? `　${s.board}` : ''}\n买点：${s.modeText || '--'}`,
      });
      elements.push({
        tag: "div",
        fields: [
          { is_short: true, text: { tag: "lark_md", content: `触发时间：${s.minute || '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `买价：${fmtNum(s.price)}` } },
          { is_short: true, text: { tag: "lark_md", content: `涨幅：${fmtPct(s.change)}` } },
          { is_short: true, text: { tag: "lark_md", content: `竞价涨幅：${fmtPct(s.auctionGap)}` } },
          { is_short: true, text: { tag: "lark_md", content: `流通市值：${s.floatMvYi != null ? `${fmtNum(s.floatMvYi)} 亿` : '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `洗盘形态：${washText}` } },
        ],
      });
    });
  }

  elements.push({
    tag: "markdown",
    content: "**9:40 之后不再买入；分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "green",
      title: { tag: "plain_text", content: mock ? "🔔 首板洗盘-起爆拉升 买点触发提醒（MOCK 测试）" : "🔔 首板洗盘-起爆拉升 买点触发提醒" },
    },
    body: { elements },
  };
}

// 情绪游资-极致赔率买点卡片（2026-11-01 用户要求）：绿色主题，sourceLabel 区分首板起爆 / 二板起爆
//   positionHint：买入仓位提示（账户拆两份、每份半仓，最多同时持有 2 只不同股票）
function buildWashFusionBuyCard({ buyStocks, timestamp, triggerTime, positionHint, sourceLabel, mock }) {
  const list = Array.isArray(buyStocks) ? buyStocks : [];
  const label = sourceLabel || '首板起爆';
  const fmtPct = (v) => (v == null || isNaN(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
  const fmtNum = (v) => (v == null || isNaN(Number(v)) ? '--' : Number(v).toFixed(2));
  const elements = [
    {
      tag: "markdown",
      content: `**🎯【情绪游资-极致赔率 · ${label}】买点触发${mock ? '（MOCK 测试）' : ''}**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
    },
    { tag: "hr" },
  ];
  if (positionHint) {
    elements.push({ tag: "markdown", content: `**📦 建议买入仓位：${positionHint}**` });
  }

  if (list.length === 0) {
    elements.push({ tag: "markdown", content: `当前无触发买点的${label}候选股。` });
  } else {
    list.forEach((s, i) => {
      const w = s.washout || {};
      const washText = w.washDays != null
        ? `洗盘 ${w.washDays} 日，幅度 ${fmtPct(w.rangePct)}，平台高点 ${fmtNum(w.platformHigh)}`
        : '--';
      elements.push({
        tag: "markdown",
        content: `**${i + 1}. ${s.stockName || s.name || '--'}（${s.code || '--'}）**${s.board ? `　${s.board}` : ''}\n买点：${s.modeText || '--'}`,
      });
      elements.push({
        tag: "div",
        fields: [
          { is_short: true, text: { tag: "lark_md", content: `触发时间：${s.minute || '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `买价：${fmtNum(s.price)}` } },
          { is_short: true, text: { tag: "lark_md", content: `涨幅：${fmtPct(s.change)}` } },
          { is_short: true, text: { tag: "lark_md", content: `竞价涨幅：${fmtPct(s.auctionGap)}` } },
          { is_short: true, text: { tag: "lark_md", content: `总市值：${s.totalMvYi != null ? `${fmtNum(s.totalMvYi)} 亿` : '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `洗盘形态：${washText}` } },
        ],
      });
    });
  }

  elements.push({
    tag: "markdown",
    content: label === '二板起爆'
      ? "**14:30 之后不再买入；分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**"
      : "**9:40 之后不再买入；分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "green",
      title: { tag: "plain_text", content: mock ? `🔔 情绪游资-极致赔率 · ${label} 买点触发提醒（MOCK 测试）` : `🔔 情绪游资-极致赔率 · ${label} 买点触发提醒` },
    },
    body: { elements },
  };
}

// 冰点反弹-率先冲击5% 买点卡片（2026-11-28 用户新增）：模仿 buildWashFusionBuyCard，绿色主题
//   文案包含：触发分钟、触发涨幅、1分钟回溯买价、个股总市值、前一日情绪、买点时段 9:30–11:30、
//   卖点为通用卖点 + 低于成本价即卖 + 9:30 低于成本线直接卖
function buildIceReboundBuyCard({ buyStocks, timestamp, triggerTime, prevTechEmotion, mock }) {
  const list = Array.isArray(buyStocks) ? buyStocks : [];
  const fmtPct = (v) => (v == null || isNaN(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
  const fmtNum = (v) => (v == null || isNaN(Number(v)) ? '--' : Number(v).toFixed(2));
  const mockTag = mock === true ? '（MOCK 测试）' : '';
  const elements = [
    {
      tag: "markdown",
      content: `**🎯【冰点反弹-率先冲击5%】买点触发${mockTag}**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
    },
    { tag: "hr" },
  ];
  if (list.length === 0) {
    elements.push({ tag: "markdown", content: "当前无触发买点的冰点反弹候选股。" });
  } else {
    list.forEach((s, i) => {
      elements.push({
        tag: "markdown",
        content: `**${i + 1}. ${s.stockName || s.name || '--'}（${s.code || '--'}）**\n买点：${fmtMinuteSafe(s.minute)} 率先盘中涨幅达到 +5%（触发涨幅 ${fmtPct(s.change)} ≤ +8%）`,
      });
      elements.push({
        tag: "div",
        fields: [
          { is_short: true, text: { tag: "lark_md", content: `触发分钟：${s.minute || '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `触发涨幅：${fmtPct(s.change)}` } },
          { is_short: true, text: { tag: "lark_md", content: `买价（1分钟回溯）：${fmtNum(s.price)}` } },
          { is_short: true, text: { tag: "lark_md", content: `个股总市值：${s.stockCapYi != null ? `${fmtNum(s.stockCapYi)} 亿` : '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `昨日科技情绪：${prevTechEmotion != null ? Number(prevTechEmotion).toFixed(2) : '--'}（门禁满足其一：≤ -20 冰点；或近三日依次递减且 < -20）` } },
          { is_short: true, text: { tag: "lark_md", content: `买点时段：9:30-11:30（仅上午）` } },
        ],
      });
    });
  }

  elements.push({
    tag: "markdown",
    content: "**卖点：通用卖点 + 低于成本价即卖（不等 -2%）；9:30 开盘价低于成本线直接卖（无竞价低开自救窗口）。分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "green",
      title: { tag: "plain_text", content: `🔔 冰点反弹-率先冲击5% 买点触发提醒${mockTag}` },
    },
    body: { elements },
  };
}

// 板块集体高潮5% 买点卡片（2026-12-25 用户新增）：模仿 buildIceReboundBuyCard，红色高潮主题
//   文案包含：触发分钟、买入涨幅、买价、所属高潮板块、高潮板块判定明细、买点时段 10:30–14:30、
//   卖点为通用卖点 + 低于成本价即卖 + 被套次日竞价低开 09:50 卖出
function buildBlockClimaxBuyCard({ buyStocks, timestamp, triggerTime, climaxBlocks, mock }) {
  const list = Array.isArray(buyStocks) ? buyStocks : [];
  const fmtPct = (v) => (v == null || isNaN(Number(v)) ? '--' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
  const fmtNum = (v) => (v == null || isNaN(Number(v)) ? '--' : Number(v).toFixed(2));
  const mockTag = mock === true ? '（MOCK 测试）' : '';
  const climaxText = (Array.isArray(climaxBlocks) ? climaxBlocks : [])
    .map((b) => `${b.blockName}(均涨 ${fmtPct(b.avgChange)}，>8% ${b.over8Count}只，>5% ${b.over5Count}只，>11% ${b.over11Count}只)`)
    .join('、') || '--';
  const elements = [
    {
      tag: "markdown",
      content: `**🎯【板块集体高潮5%】买点触发${mockTag}**\n${formatBuyPointTimeLines(triggerTime, timestamp)}`,
    },
    { tag: "hr" },
  ];
  if (list.length === 0) {
    elements.push({ tag: "markdown", content: "当前无触发买点的板块集体高潮候选股。" });
  } else {
    list.forEach((s, i) => {
      elements.push({
        tag: "markdown",
        content: `**${i + 1}. ${s.stockName || s.name || '--'}（${s.code || '--'}）**\n买点：${fmtMinuteSafe(s.minute)} 重点板块处于板块高潮（${climaxText}），买入其中当下涨幅 ${fmtPct(s.change)}（5%–8% 区间涨幅最大者）`,
      });
      elements.push({
        tag: "div",
        fields: [
          { is_short: true, text: { tag: "lark_md", content: `触发分钟：${fmtMinuteSafe(s.minute)}` } },
          { is_short: true, text: { tag: "lark_md", content: `买入涨幅：${fmtPct(s.change)}` } },
          { is_short: true, text: { tag: "lark_md", content: `买价（5分钟桶分时价）：${fmtNum(s.price)}` } },
          { is_short: true, text: { tag: "lark_md", content: `所属高潮板块：${s.blockName || '--'}` } },
          { is_short: true, text: { tag: "lark_md", content: `高潮板块：${climaxText}` } },
          { is_short: true, text: { tag: "lark_md", content: `买点时段：10:30-14:30（10:30 之后才看高潮）` } },
        ],
      });
    });
  }

  elements.push({
    tag: "markdown",
    content: "**卖点：通用卖点 + 盘中大跌 -7% 强卖 + 低于成本价即卖（不等 -2%，禁用竞价低开自救）；买入当日被套且次日竞价低开 → 次日 09:50 卖出。分仓管理是最后一道防火墙，谨防尾盘大盘跳水。**",
  });

  return {
    schema: "2.0",
    config: { wide_screen_mode: true },
    header: {
      template: "red",
      title: { tag: "plain_text", content: `🔔 板块集体高潮5% 买点触发提醒${mockTag}` },
    },
    body: { elements },
  };
}

// HHMM 数字 → HH:MM 文案（buildIceReboundBuyCard 用；缺失返回 '--')
function fmtMinuteSafe(m) {
  const n = Number(m);
  if (!Number.isFinite(n)) return '--';
  return `${String(Math.floor(n / 100)).padStart(2, '0')}:${String(n % 100).padStart(2, '0')}`;
}

module.exports = { sendFeishuCard, sendFeishuText, buildBuyPointCard, buildHotMoneyLeaderCard, buildHotMoneyReverseLeaderCard, buildSellPointCard, buildMarketSnapshotText, buildFirstBoardWashBuyCard, buildWashFusionBuyCard, buildIceReboundBuyCard, buildBlockClimaxBuyCard };