// AI 战略 - 历史探查：对 AI 返回的 JSON 做宽松归一化，兼容字段命名差异，避免前端渲染崩溃

const toArray = (value) => {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
};

const toText = (value) => {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(toText).filter(Boolean).join('；');
  if (typeof value === 'object') {
    const picked = value.text ?? value.content ?? value.detail ?? value.description ?? value.evidence ?? value.reason ?? value.name ?? value.title;
    if (picked != null) return toText(picked);
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return '';
};

const toNumberOrNull = (value) => {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

const normalizeStringList = (value) => toArray(value).map(toText).filter(Boolean);

const normalizeDate = (value) => {
  const s = String(value ?? '').trim();
  const m = s.match(/(\d{4})\D*(\d{1,2})\D*(\d{1,2})/);
  if (m) {
    return `${m[1]}${String(m[2]).padStart(2, '0')}${String(m[3]).padStart(2, '0')}`;
  }
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 8) return digits.slice(0, 8);
  return digits;
};

const normalizeBlock = (raw, keys) => {
  if (raw == null) return { main: '', secondary: '', reason: '' };
  if (typeof raw === 'string' || typeof raw === 'number') {
    return { main: toText(raw), secondary: '', reason: '' };
  }
  if (typeof raw !== 'object') return { main: '', secondary: '', reason: '' };
  const pick = (list) => {
    for (const k of list) {
      if (raw[k] != null && raw[k] !== '') return toText(raw[k]);
    }
    return '';
  };
  return {
    main: pick(keys.main || []),
    secondary: pick(keys.secondary || []),
    reason: pick(keys.reason || []),
  };
};

const normalizeSimilarDay = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const similarity = toNumberOrNull(src.similarity ?? src.score ?? src.confidence ?? src.matchScore);
  const dimensions = toArray(src.dimensions ?? src.reasons ?? src.analysis ?? src.evidences ?? src.evidence).map((item) => {
    if (item == null) return null;
    if (typeof item === 'string') {
      return { dimension: '综合分析', evidence: item.trim() };
    }
    if (typeof item !== 'object') return null;
    return {
      dimension: toText(item.dimension ?? item.name ?? item.title ?? item.aspect ?? item.category ?? item.type) || '综合分析',
      evidence: toText(item.evidence ?? item.reason ?? item.detail ?? item.description ?? item.content ?? item.analysis ?? item.summary),
    };
  }).filter((item) => item && (item.dimension || item.evidence));

  return {
    date: normalizeDate(src.date ?? src.similarDate ?? src.day ?? src.tradeDate ?? src.dateStr),
    similarity: similarity == null ? null : Math.max(0, Math.min(100, Math.round(similarity))),
    summary: toText(src.summary ?? src.conclusion ?? src.overview ?? src.description),
    dimensions,
    commonPoints: normalizeStringList(src.commonPoints ?? src.commonalities ?? src.similarities ?? src.samePoints),
    differences: normalizeStringList(src.differences ?? src.diff ?? src.differencesPoints ?? src.divergences),
  };
};

const normalizeTodayOutlook = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fund = normalizeBlock(src.fundFlow ?? src.fund ?? src.moneyFlow ?? src.mainFund ?? src.capitalFlow, {
    main: ['direction', 'trend', 'type', 'state'],
    secondary: ['magnitude', 'amount', 'range', 'scale'],
    reason: ['reason', 'basis', 'evidence', 'detail', 'description'],
  });
  const volume = normalizeBlock(src.volume ?? src.volumeChange ?? src.turnover ?? src.volumeTrend, {
    main: ['direction', 'trend', 'type', 'state'],
    secondary: ['magnitude', 'amount', 'range', 'scale'],
    reason: ['reason', 'basis', 'evidence', 'detail', 'description'],
  });
  const confidence = toNumberOrNull(src.confidence ?? src.score ?? src.probability);
  return {
    summary: toText(src.summary ?? src.conclusion ?? src.overview ?? src.description),
    trend: toText(src.trend ?? src.direction ?? src.path ?? src.outlook),
    fundFlow: fund,
    volume,
    confidence: confidence == null ? null : Math.max(0, Math.min(100, Math.round(confidence))),
    keyPoints: normalizeStringList(src.keyPoints ?? src.keypoints ?? src.points ?? src.watchPoints),
    risks: normalizeStringList(src.risks ?? src.riskWarnings ?? src.warnings ?? src.risk),
  };
};

const normalizeTomorrowOutlook = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const auction = normalizeBlock(src.auction ?? src.callAuction ?? src.opening ?? src.open ?? src.openingAuction, {
    main: ['direction', 'trend', 'type', 'state'],
    secondary: ['magnitude', 'range', 'amount', 'scale'],
    reason: ['reason', 'basis', 'evidence', 'detail', 'description'],
  });
  const firstHalfHour = normalizeBlock(src.firstHalfHour ?? src.first30Min ?? src.openHalfHour ?? src.halfHour ?? src.opening30min, {
    main: ['direction', 'trend', 'type', 'state'],
    secondary: ['detail', 'description', 'rhythm', 'pattern'],
    reason: ['reason', 'basis', 'evidence', 'detail', 'description'],
  });
  const sentiment = normalizeBlock(src.sentiment ?? src.emotion ?? src.mood ?? src.emotionTrend, {
    main: ['state', 'direction', 'trend', 'type'],
    secondary: ['detail', 'description', 'level', 'magnitude'],
    reason: ['reason', 'basis', 'evidence', 'detail', 'description'],
  });
  const volume = normalizeBlock(src.volume ?? src.volumeChange ?? src.turnover ?? src.volumeTrend, {
    main: ['direction', 'trend', 'type', 'state'],
    secondary: ['magnitude', 'amount', 'range', 'scale'],
    reason: ['reason', 'basis', 'evidence', 'detail', 'description'],
  });
  const confidence = toNumberOrNull(src.confidence ?? src.score ?? src.probability);
  return {
    summary: toText(src.summary ?? src.conclusion ?? src.overview ?? src.description),
    auction,
    firstHalfHour,
    sentiment,
    volume,
    confidence: confidence == null ? null : Math.max(0, Math.min(100, Math.round(confidence))),
    keyPoints: normalizeStringList(src.keyPoints ?? src.keypoints ?? src.points ?? src.watchPoints),
    watchSignals: normalizeStringList(src.watchSignals ?? src.signals ?? src.observeSignals ?? src.keySignals ?? src.monitorSignals),
    risks: normalizeStringList(src.risks ?? src.riskWarnings ?? src.warnings ?? src.risk),
  };
};

export const normalizeHistoryResult = (parsed) => {
  const root = parsed && typeof parsed === 'object' ? parsed : {};
  let similarRaw = null;
  let todayRaw = null;
  let tomorrowRaw = null;

  if (root.similarDay && typeof root.similarDay === 'object') similarRaw = root.similarDay;
  if (root.todayOutlook && typeof root.todayOutlook === 'object') todayRaw = root.todayOutlook;
  if (root.tomorrowOutlook && typeof root.tomorrowOutlook === 'object') tomorrowRaw = root.tomorrowOutlook;
  if (!similarRaw && root.similar && typeof root.similar === 'object') similarRaw = root.similar;
  if (!similarRaw && root.similarHistory && typeof root.similarHistory === 'object') similarRaw = root.similarHistory;
  if (!similarRaw && root.matchDay && typeof root.matchDay === 'object') similarRaw = root.matchDay;
  if (!todayRaw && root.today && typeof root.today === 'object') todayRaw = root.today;
  if (!todayRaw && root.todayPrediction && typeof root.todayPrediction === 'object') todayRaw = root.todayPrediction;
  if (!tomorrowRaw && root.tomorrow && typeof root.tomorrow === 'object') tomorrowRaw = root.tomorrow;
  if (!tomorrowRaw && root.tomorrowPrediction && typeof root.tomorrowPrediction === 'object') tomorrowRaw = root.tomorrowPrediction;

  if (!similarRaw && (root.date || root.similarity || root.dimensions)) similarRaw = root;
  if (!todayRaw && (root.fundFlow || root.trend) && !root.tomorrowOutlook) todayRaw = root;
  if (!tomorrowRaw && (root.auction || root.firstHalfHour || root.sentiment)) tomorrowRaw = root;

  const similarDay = similarRaw ? normalizeSimilarDay(similarRaw) : null;
  const todayOutlook = todayRaw ? normalizeTodayOutlook(todayRaw) : null;
  const tomorrowOutlook = tomorrowRaw ? normalizeTomorrowOutlook(tomorrowRaw) : null;

  if (!similarDay && !todayOutlook && !tomorrowOutlook) {
    throw new Error('JSON 中未找到 similarDay / todayOutlook / tomorrowOutlook 字段');
  }
  return { similarDay, todayOutlook, tomorrowOutlook };
};
