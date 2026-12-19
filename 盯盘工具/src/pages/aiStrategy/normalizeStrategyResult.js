// AI 战略：对 AI 返回的 JSON 做宽松归一化，兼容字段命名差异，避免前端渲染崩溃

const PHASE_KEY_MAP = {
  attack: 'attack',
  offense: 'attack',
  offensive: 'attack',
  '进攻': 'attack',
  '战略进攻': 'attack',
  stalemate: 'stalemate',
  standoff: 'stalemate',
  '相持': 'stalemate',
  '战略相持': 'stalemate',
  defense: 'defense',
  defence: 'defense',
  defensive: 'defense',
  '防御': 'defense',
  '战略防御': 'defense',
};

export const PHASE_NAME_MAP = {
  attack: '战略进攻',
  stalemate: '战略相持',
  defense: '战略防御',
};

export const mapPhaseKey = (value) => {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (PHASE_KEY_MAP[s]) return PHASE_KEY_MAP[s];
  const lower = s.toLowerCase();
  if (PHASE_KEY_MAP[lower]) return PHASE_KEY_MAP[lower];
  if (s.includes('进攻')) return 'attack';
  if (s.includes('相持')) return 'stalemate';
  if (s.includes('防御')) return 'defense';
  return '';
};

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
    } catch (e) {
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

const normalizePhase = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const phaseKey = mapPhaseKey(src.phase ?? src.phaseKey ?? src.phaseName ?? src.stage ?? src.strategyPhase ?? src.name);
  const phaseName = toText(src.phaseName ?? src.phase_name ?? src.stageName) || PHASE_NAME_MAP[phaseKey] || (phaseKey ? PHASE_NAME_MAP[phaseKey] : '') || toText(src.phase) || '未知阶段';
  const confidence = toNumberOrNull(src.confidence ?? src.score ?? src.probability);
  const reasons = toArray(src.reasons ?? src.reason ?? src.analysis ?? src.evidences ?? src.evidence).map((item) => {
    if (item == null) return null;
    if (typeof item === 'string') {
      return { dimension: '综合分析', signal: '', evidence: item.trim() };
    }
    if (typeof item !== 'object') {
      return { dimension: '综合分析', signal: '', evidence: toText(item) };
    }
    return {
      dimension: toText(item.dimension ?? item.name ?? item.title ?? item.aspect ?? item.category ?? item.type) || '综合分析',
      signal: toText(item.signal ?? item.verdict ?? item.judgement ?? item.judge ?? item.stance ?? item.trend ?? item.direction),
      evidence: toText(item.evidence ?? item.reason ?? item.detail ?? item.description ?? item.content ?? item.analysis ?? item.summary),
    };
  }).filter((item) => item && (item.evidence || item.dimension));

  return {
    phaseKey,
    phaseName,
    confidence: confidence == null ? null : Math.max(0, Math.min(100, Math.round(confidence))),
    summary: toText(src.summary ?? src.conclusion ?? src.overview ?? src.description),
    reasons,
    similarCases: normalizeStringList(src.similarCases ?? src.cases ?? src.referenceCases ?? src.similar),
    riskWarnings: normalizeStringList(src.riskWarnings ?? src.risks ?? src.warnings ?? src.risk),
  };
};

const normalizePositionPlan = (value) => {
  if (value == null) return null;
  if (typeof value === 'string') {
    return { totalPosition: value, buyPlan: '', sellPlan: '', stopLoss: '' };
  }
  if (typeof value !== 'object') return null;
  return {
    totalPosition: toText(value.totalPosition ?? value.total ?? value.position ?? value.overall ?? value.total_position),
    buyPlan: toText(value.buyPlan ?? value.buy ?? value.buying ?? value.entry ?? value.buy_plan),
    sellPlan: toText(value.sellPlan ?? value.sell ?? value.selling ?? value.exit ?? value.sell_plan),
    stopLoss: toText(value.stopLoss ?? value.stop_loss ?? value.stop ?? value.stoploss ?? value.riskControl),
  };
};

const normalizeTactic = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const phaseKey = mapPhaseKey(src.phase ?? src.phaseKey ?? src.phaseName ?? src.stage ?? src.strategyPhase);
  const phaseName = toText(src.phaseName ?? src.phase_name ?? src.stageName) || PHASE_NAME_MAP[phaseKey] || (phaseKey ? PHASE_NAME_MAP[phaseKey] : '') || toText(src.phase) || '';

  const focusBlocks = toArray(src.focusBlocks ?? src.blocks ?? src.watchBlocks ?? src.sectors ?? src.focusSectors ?? src.watchSectors).map((item, idx) => {
    if (item == null) return null;
    if (typeof item === 'string') {
      return { name: item.trim(), role: '', strength: null, position: '', reason: '', action: '' };
    }
    if (typeof item !== 'object') return null;
    const strength = toNumberOrNull(item.strength ?? item.score ?? item.rating);
    return {
      name: toText(item.name ?? item.block ?? item.blockName ?? item.sector ?? item.title) || `板块${idx + 1}`,
      role: toText(item.role ?? item.type ?? item.category ?? item.positionRole ?? item.tag),
      strength: strength == null ? null : Math.max(0, Math.min(100, Math.round(strength))),
      position: toText(item.position ?? item.positionAdvice ?? item.allocation ?? item.weight ?? item.仓位),
      reason: toText(item.reason ?? item.logic ?? item.why ?? item.basis ?? item.catalyst),
      action: toText(item.action ?? item.operation ?? item.strategy ?? item.plan ?? item.response),
    };
  }).filter(Boolean);

  const operations = toArray(src.operations ?? src.steps ?? src.actions ?? src.methods ?? src.operationSteps ?? src.operationList).map((item, idx) => {
    if (item == null) return null;
    if (typeof item === 'string') {
      return { step: idx + 1, timeWindow: '', action: item.trim(), detail: '', risk: '' };
    }
    if (typeof item !== 'object') return null;
    const stepNum = toNumberOrNull(item.step ?? item.order ?? item.no ?? item.index);
    return {
      step: stepNum != null ? stepNum : idx + 1,
      timeWindow: toText(item.timeWindow ?? item.time ?? item.window ?? item.timing ?? item.period),
      action: toText(item.action ?? item.title ?? item.operation ?? item.name ?? item.method),
      detail: toText(item.detail ?? item.description ?? item.content ?? item.details ?? item.note),
      risk: toText(item.risk ?? item.caution ?? item.warning ?? item.attention),
    };
  }).filter((item) => item && (item.action || item.detail || item.timeWindow));

  return {
    phaseKey,
    phaseName,
    summary: toText(src.summary ?? src.overview ?? src.strategy ?? src.conclusion ?? src.mainIdea ?? src.tacticSummary),
    focusBlocks,
    operations,
    positionPlan: normalizePositionPlan(src.positionPlan ?? src.position_plan ?? src.position ?? src.positions ?? src.positionAdvice),
    watchSignals: normalizeStringList(src.watchSignals ?? src.signals ?? src.observeSignals ?? src.keySignals ?? src.monitorSignals),
    riskWarnings: normalizeStringList(src.riskWarnings ?? src.risks ?? src.warnings ?? src.risk),
  };
};

export const normalizeStrategyResult = (parsed) => {
  const root = parsed && typeof parsed === 'object' ? parsed : {};
  let phaseRaw = null;
  let tacticRaw = null;

  if (root.phase && typeof root.phase === 'object') phaseRaw = root.phase;
  if (root.tactic && typeof root.tactic === 'object') tacticRaw = root.tactic;
  if (!phaseRaw && root.phaseResult && typeof root.phaseResult === 'object') phaseRaw = root.phaseResult;
  if (!tacticRaw && root.tacticResult && typeof root.tacticResult === 'object') tacticRaw = root.tacticResult;
  if (!tacticRaw && root.tacticPlan && typeof root.tacticPlan === 'object') tacticRaw = root.tacticPlan;
  if (!phaseRaw && (typeof root.phase === 'string' || root.reasons || root.similarCases)) phaseRaw = root;
  if (!tacticRaw && (root.focusBlocks || root.operations || root.positionPlan)) tacticRaw = root;

  const phase = phaseRaw ? normalizePhase(phaseRaw) : null;
  const tactic = tacticRaw ? normalizeTactic(tacticRaw) : null;

  if (!phase && !tactic) {
    throw new Error('JSON 中未找到 phase 或 tactic 字段');
  }
  return { phase, tactic };
};
