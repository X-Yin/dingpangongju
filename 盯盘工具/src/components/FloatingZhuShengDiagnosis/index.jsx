// 主升诊断悬浮窗（2026-12-18 用户新增；2026-12-19 改造为抽屉）：
//   右侧悬浮球点击打开抽屉，抽屉分左右两部分：
//   左侧：复制数据按钮 + 粘贴 AI 返回的标准 JSON（解析后按自定义模块渲染：主升结论 / 逐条条件核查 /
//         关键信号与风险 / 操作建议），解析结果按交易日持久化到后端 data/zhusheng_diagnosis_state.json；
//   右侧：提示词 textarea（可编辑，blur 自动保存到后端 data/zhusheng_diagnosis_prompt.json）。
//   复制内容 = 六类实时数据 + 右侧最新提示词 + 标准 JSON 输出格式要求（用户粘贴到豆包/千问提问）。
//   自动触发：每个交易日 9:35 自动打开抽屉并复制数据到剪贴板（每天仅一次，localStorage 去重；
//   浏览器拦截无手势剪贴板写入时仅提示手动复制）。
//
//   复制数据内容：
//     1. 上证 / 创业板指 / 科创50 指数分时涨幅（/data_center/indexes_tline，与指数叠加分时同源）
//     2. 当前持仓股分时涨幅（/get_stock_position + /get_stocks_tline，昨日拿先手的标的）
//     3. 重点板块（光通信/半导体/MPO/CCL/PCB）实时涨幅分时 + 板块内个股实时涨幅快照
//        （/block_history/today 与 MainFund 板块涨幅 Tab 同源；/block 为成分股实时涨幅）
//     4. 外盘涨跌监控（纳指期货/韩国综合指数/日经225，/rihan_data）+ 美股暗盘全部数据（/us_perp_dark_snapshot）
//     5. 判断规则与提示词（右侧可编辑文案）
//     6. 标准 JSON 输出格式要求（供外部 AI 输出后粘贴回左侧解析渲染）
import { useState, useEffect, useRef } from 'react';
import { Drawer, Button, Spin, Typography, Input } from 'antd';
import {
  DashboardOutlined,
  CopyOutlined,
  CheckOutlined,
  ClearOutlined,
  WarningOutlined,
  ProfileOutlined,
  AimOutlined,
  RiseOutlined,
  ThunderboltOutlined,
  RadarChartOutlined,
  RobotOutlined,
  ClockCircleOutlined,
  LoadingOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { isTradingDay } from '../../utils/tradingDay';
import { subscribePush } from '../../utils/buyPointWs';
import { extractJsonFromText } from '../../pages/aiStrategy/promptBuilder';
import toast from '../Toast';
import './index.scss';

const { Text } = Typography;
const { TextArea } = Input;

const INDEX_CODES = [
  { code: 'sh000001', label: '上证指数' },
  { code: 'sz399006', label: '创业板指' },
  { code: 'sh000688', label: '科创50' },
];
// 重点板块涨幅分时取这五个板块（与 MainFund 板块涨幅 Tab 同一数据源 /block_history/today）
const TARGET_BLOCKS = ['光通信', '半导体', 'MPO', 'CCL', 'PCB'];
const OUTSIDE_NAMES = ['纳指期货', '韩国综合指数', '日经225'];
const AI_PLATFORM_LABEL = { doubao: '豆包', qwen: '千问' };
// 每个交易日 9:35 自动打开抽屉并复制数据的开关（2026-12-25 用户要求先关闭，改回 true 即恢复）
const AUTO_OPEN_ENABLED = false;

// 提示词默认文案（后端未保存过自定义文案时使用；保存后以后端文案为准，可在抽屉右侧 textarea 中修改）
const DEFAULT_PROMPT = `以下是当日主升的前提条件，请根据上方提供的数据逐条比对，分析当前是否满足「当日主升」的条件；如果不满足，请逐条列举哪些条件不满足，并给出对应的数据依据；最后给出明确结论（当日是否主升日、当前是否允许盘中买入）：
1. 前一日买的先手如果早上因为下跌而卖掉了，那么当日盘中的这种急拉而触发的资金 + 量能阈值，这种情况要非常小心。
2. 10:30 之前的急拉往往有问题，最好不要因为这段时间内的急拉而上当。
3. 光通信和半导体在大涨日不可能一个涨一个跌，如果早上一个涨一个跌，那大概率是拉一个出另外一个，这一天必然不是大涨日。
4. 要观察板块内其他股票的表现，不能只盯着那个涨的最多的股票。比如半导体板块内，如果中科飞测在指数急拉的时候，直线拉升到 5%，但是板块内的其他股票还在 1% - 3% 晃悠，甚至有一些涨幅还是负的，这种就不行。
5. 半导体和光通信的股票在竞价都要是正的，不能有一个负反馈的出现。开盘之后都要直线拉升，不过一个涨一个跌。同板块内的股票竞价 + 开盘的表现也是如此。
6. 周四和周五要尤其谨慎，一般来说大涨日出现在周一到周三的概率高一点。
7. 隔夜美股不能大跌，永续实时涨幅不能大跌，当日的韩国和日本不能大跌，甚至要上涨。
8. 尤其忌讳一点：早上的先手仓位因为开盘之后下跌而卖掉了。结果盘中出现了一次急拉，因为担心害怕踏空（前一日 A，今天有可能是 B），所以早上没有等资金 + 成交量 + 板块内所有个股的涨幅同时出现信号，而提前买入，变成了拿先手。要记住，拿先手只有两种类型：一个是早上开盘之后的冰点反弹，一个是尾盘翘尾的时候买。在盘中买入只有做主升，没有拿先手。因为前一日 A，次日不是 B 就是 D。如果在盘中急拉的时候追高买入，一旦当日博弈失败，那么当日不是 B，就必然是 D，当日就会冲高回落被套住很多，次日再竞价低开往下砸，就会非常被动。`;

// 主升诊断标准输出 JSON 结构（复制内容将这份结构发给外部 AI，AI 按此输出后粘贴回左侧解析渲染）
const ZHUSHENG_JSON_SCHEMA_TEXT = `{
  "isMainUprise": true,
  "allowBuy": false,
  "confidence": 75,
  "verdict": "一句话总结论：当日是否主升日、当前是否允许盘中买入",
  "checks": [
    {
      "no": 1,
      "rule": "条件简述，对应提示词中的第 1 条",
      "status": "pass | fail | warn | unknown",
      "evidence": "引用具体数据说明是否满足",
      "advice": "对应的应对建议"
    }
  ],
  "highlights": ["支持结论的关键信号"],
  "risks": ["风险提示"],
  "operation": {
    "action": "观望 | 轻仓试错 | 按信号介入 | 立即介入",
    "buyPoint": "买点触发条件",
    "position": "建议仓位",
    "stopLoss": "止损纪律"
  }
}`;

const ZHUSHENG_OUTPUT_REQUIREMENT = `## 七、输出格式要求（必须严格遵守）
请只输出一个合法的 JSON 对象，不要输出任何解释文字，不要使用 Markdown 代码块。
严禁在 JSON 之前或之后输出任何寒暄、总结、追问、建议或后续服务提议（例如「需要我帮你……吗」「好的，帮我……」这类内容），JSON 输出结束立即停止，不要附加任何其他文字或选项。结构如下：
${ZHUSHENG_JSON_SCHEMA_TEXT}

字段说明：
- isMainUprise：布尔值，当日是否为「主升日」。
- allowBuy：布尔值，当前是否允许盘中买入。
- confidence：0-100 的整数，判断置信度。
- verdict：一句话总结论（当日是否主升日、当前是否允许盘中买入）。
- checks：逐条核查提示词中的全部前提条件（no 对应条件序号），status 只能取 "pass"（满足）/ "fail"（不满足）/ "warn"（存疑）/ "unknown"（数据不足），evidence 引用具体数据依据，advice 给出应对建议。
- highlights：支持结论的关键信号数组。
- risks：风险提示数组。
- operation：操作建议，包含 action（观望 / 轻仓试错 / 按信号介入 / 立即介入）、buyPoint（买点触发条件）、position（建议仓位）、stopLoss（止损纪律）。`;

const fmtPct = (v, digits = 2) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}`;
};

// 分时 minute 字段兼容数字（930 → 09:30）与字符串（"09:30"）两种格式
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

// 分时点列表转文本：每行 8 个点，紧凑排版便于粘贴到大模型对话框
const chunkSeriesText = (points) => {
  if (!points.length) return '（无数据）';
  const lines = [];
  for (let i = 0; i < points.length; i += 8) {
    lines.push(points.slice(i, i + 8).join(' | '));
  }
  return lines.join('\n');
};

// 分时 line 数组（{minute, change, last_px...}）→ 分钟涨幅序列文本
const formatTlineSeries = (line) => {
  const pts = (line || [])
    .filter(p => p && p.minute != null && p.change != null && Number.isFinite(Number(p.change)))
    .map(p => `${fmtMinute(p.minute)} ${fmtPct(p.change)}`);
  return chunkSeriesText(pts);
};

const copyToClipboard = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 非安全上下文兜底：隐藏 textarea + execCommand
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
};

const pad2 = (n) => String(n).padStart(2, '0');
const formatTime = (value) => {
  if (!value) return '--';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const formatDuration = (ms) => {
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return '--';
  const totalSec = num / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)} 秒`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  return `${mins} 分 ${secs.toFixed(1)} 秒`;
};

// ==================== AI 返回 JSON 的宽松归一化 ====================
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

const normalizeBool = (value) => {
  if (typeof value === 'boolean') return value;
  if (value == null) return null;
  const s = String(value).trim().toLowerCase();
  if (!s) return null;
  if (/^(true|yes|1|是|满足|可以|允许|主升日|是主升日)$/.test(s)) return true;
  if (/^(false|no|0|否|不满足|不可以|不允许|不是主升日)$/.test(s)) return false;
  if (/不是|不满足|不允许|不可以|不能|否/.test(s)) return false;
  if (/是|满足|允许|可以|主升/.test(s)) return true;
  return null;
};

const normalizeStatus = (item) => {
  const raw = item.status ?? item.passed ?? item.pass ?? item.result ?? item.satisfied ?? item.met ?? item.ok ?? item.judgement ?? item.conclusion;
  if (typeof raw === 'boolean') return raw ? 'pass' : 'fail';
  const s = toText(raw);
  if (!s) return 'unknown';
  if (/不满足|未满足|不通过|未通过|不成立|失败|不达标|fail|false/i.test(s) || /^否$|^no$/i.test(s)) return 'fail';
  if (/存疑|部分满足|部分|待观察|谨慎|警告|warn|partial/i.test(s)) return 'warn';
  if (/数据不足|未知|无法判断|unknown|n\/a/i.test(s)) return 'unknown';
  if (/满足|通过|成立|达标|pass|true/i.test(s) || /^是$|^yes$/i.test(s)) return 'pass';
  return 'unknown';
};

const STATUS_META = {
  pass: { label: '满足', cls: 'pass' },
  fail: { label: '不满足', cls: 'fail' },
  warn: { label: '存疑', cls: 'warn' },
  unknown: { label: '数据不足', cls: 'unknown' },
};

const normalizeZhuShengResult = (raw) => {
  let root = raw && typeof raw === 'object' ? raw : {};
  if (root.diagnosis && typeof root.diagnosis === 'object') root = root.diagnosis;
  else if (root.result && typeof root.result === 'object') root = root.result;
  else if (root['主升诊断'] && typeof root['主升诊断'] === 'object') root = root['主升诊断'];

  const isMainUprise = normalizeBool(
    root.isMainUprise ?? root.isMainUprising ?? root.isMainDay ?? root.mainUprise ?? root.isMain升日 ?? root.isMainPromotion
  );
  const allowBuy = normalizeBool(
    root.allowBuy ?? root.canBuy ?? root.buyAllowed ?? root.allowIntradayBuy ?? root.intradayBuyAllowed
  );
  const confidenceRaw = toNumberOrNull(root.confidence ?? root.score ?? root.probability);
  const verdict = toText(root.verdict ?? root.summary ?? root.conclusion ?? root.overall ?? root.conclusionText);

  const checks = toArray(root.checks ?? root.items ?? root.conditions ?? root.rules ?? root.criteria ?? root.checklist)
    .map((item, idx) => {
      if (item == null) return null;
      if (typeof item === 'string') {
        return { no: idx + 1, rule: item.trim(), status: 'unknown', evidence: '', advice: '' };
      }
      if (typeof item !== 'object') return null;
      const noRaw = toNumberOrNull(item.no ?? item.index ?? item.step ?? item.ruleNo ?? item.id);
      return {
        no: noRaw != null ? noRaw : idx + 1,
        rule: toText(item.rule ?? item.name ?? item.title ?? item.condition ?? item.criterion ?? item.ruleName ?? item.item) || `条件 ${idx + 1}`,
        status: normalizeStatus(item),
        evidence: toText(item.evidence ?? item.reason ?? item.basis ?? item.data ?? item.explanation ?? item.detail ?? item.analysis),
        advice: toText(item.advice ?? item.suggestion ?? item.countermeasure ?? item.action ?? item.tip ?? item.response),
      };
    })
    .filter(Boolean);

  const highlights = toArray(root.highlights ?? root.keySignals ?? root.signals ?? root.strengths ?? root.positives)
    .map(toText)
    .filter(Boolean);
  const risks = toArray(root.risks ?? root.riskWarnings ?? root.warnings ?? root.risk)
    .map(toText)
    .filter(Boolean);

  const opRaw = root.operation ?? root.operationAdvice ?? root.operationPlan ?? root.actionPlan ?? root.advicePlan ?? root.plan;
  let operation = null;
  if (typeof opRaw === 'string') {
    operation = { action: opRaw.trim(), buyPoint: '', position: '', stopLoss: '' };
  } else if (opRaw && typeof opRaw === 'object') {
    operation = {
      action: toText(opRaw.action ?? opRaw.advice ?? opRaw.conclusion ?? opRaw.actionName ?? opRaw.operation),
      buyPoint: toText(opRaw.buyPoint ?? opRaw.buy ?? opRaw.entry ?? opRaw.trigger ?? opRaw.entryCondition ?? opRaw.buyCondition),
      position: toText(opRaw.position ?? opRaw.positionAdvice ?? opRaw.allocation ?? opRaw.weight),
      stopLoss: toText(opRaw.stopLoss ?? opRaw.stop_loss ?? opRaw.stop ?? opRaw.stoploss ?? opRaw.riskControl),
    };
  }

  const hasOperation = operation && (operation.action || operation.buyPoint || operation.position || operation.stopLoss);
  if (isMainUprise == null && allowBuy == null && !verdict && !checks.length && !hasOperation && !highlights.length && !risks.length) {
    throw new Error('JSON 中未找到主升诊断字段（isMainUprise / allowBuy / verdict / checks / operation）');
  }

  return {
    isMainUprise,
    allowBuy,
    confidence: confidenceRaw == null ? null : Math.max(0, Math.min(100, Math.round(confidenceRaw))),
    verdict,
    checks,
    highlights,
    risks,
    operation: hasOperation ? operation : null,
  };
};

// ==================== 自定义模块渲染 ====================
const EmptyHint = ({ text }) => (
  <div className="fzsd-empty">
    <div className="fzsd-empty-icon"><RadarChartOutlined /></div>
    <div className="fzsd-empty-text">{text}</div>
  </div>
);

const ResultView = ({ result }) => {
  const mainCls = result.isMainUprise === true ? 'yes' : result.isMainUprise === false ? 'no' : 'unknown';
  const allowCls = result.allowBuy === true ? 'yes' : result.allowBuy === false ? 'no' : 'unknown';
  const opItems = result.operation ? [
    { label: '操作动作', icon: <ThunderboltOutlined />, value: result.operation.action },
    { label: '买点触发条件', icon: <AimOutlined />, value: result.operation.buyPoint },
    { label: '建议仓位', icon: <ProfileOutlined />, value: result.operation.position },
    { label: '止损纪律', icon: <WarningOutlined />, value: result.operation.stopLoss },
  ].filter((item) => item.value) : [];

  return (
    <div className="fzsd-result">
      {/* 01 主升结论 */}
      <section className="fzsd-module">
        <div className="fzsd-module-head">
          <div className="fzsd-module-index">01</div>
          <div className="fzsd-module-titles">
            <div className="fzsd-module-title">主升结论</div>
            <div className="fzsd-module-sub">当日是否主升日、当前是否允许盘中买入</div>
          </div>
        </div>
        <div className="fzsd-module-body">
          <div className={`fzsd-hero ${mainCls}`}>
            <div className="fzsd-hero-main">
              <div className="fzsd-hero-badges">
                <span className={`fzsd-verdict-badge ${mainCls}`}>
                  当日主升日：{result.isMainUprise === true ? '是' : result.isMainUprise === false ? '否' : '待判断'}
                </span>
                <span className={`fzsd-verdict-badge ${allowCls}`}>
                  盘中买入：{result.allowBuy === true ? '允许' : result.allowBuy === false ? '不允许' : '待判断'}
                </span>
              </div>
              {result.verdict && <div className="fzsd-hero-verdict">{result.verdict}</div>}
              {result.highlights.length > 0 && (
                <div className="fzsd-highlights">
                  <div className="fzsd-highlights-title"><RiseOutlined /> 关键信号</div>
                  <div className="fzsd-chip-list">
                    {result.highlights.map((h, idx) => <span className="fzsd-chip up" key={idx}>{h}</span>)}
                  </div>
                </div>
              )}
              {result.risks.length > 0 && (
                <div className="fzsd-risks">
                  <div className="fzsd-risks-title"><WarningOutlined /> 风险提示</div>
                  <ul>
                    {result.risks.map((r, idx) => <li key={idx}>{r}</li>)}
                  </ul>
                </div>
              )}
            </div>
            {result.confidence != null && (
              <div className="fzsd-confidence">
                <div className="fzsd-confidence-num">{result.confidence}<span>%</span></div>
                <div className="fzsd-confidence-label">判断置信度</div>
                <div className="fzsd-confidence-bar">
                  <i style={{ width: `${result.confidence}%` }} />
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 02 逐条条件核查 */}
      <section className="fzsd-module">
        <div className="fzsd-module-head">
          <div className="fzsd-module-index">02</div>
          <div className="fzsd-module-titles">
            <div className="fzsd-module-title">逐条条件核查</div>
            <div className="fzsd-module-sub">逐条比对主升前提条件，并给出数据依据与应对建议</div>
          </div>
          {result.checks.length > 0 && (
            <div className="fzsd-checks-summary">
              满足 {result.checks.filter((c) => c.status === 'pass').length} / {result.checks.length}
            </div>
          )}
        </div>
        <div className="fzsd-module-body">
          {result.checks.length > 0 ? (
            <div className="fzsd-check-list">
              {result.checks.map((c, idx) => {
                const meta = STATUS_META[c.status] || STATUS_META.unknown;
                return (
                  <div className={`fzsd-check-card ${meta.cls}`} key={`${c.no}-${idx}`}>
                    <div className="fzsd-check-head">
                      <span className="fzsd-check-no">条件 {c.no}</span>
                      <span className="fzsd-check-rule">{c.rule}</span>
                      <span className={`fzsd-check-status ${meta.cls}`}>{meta.label}</span>
                    </div>
                    {c.evidence && (
                      <div className="fzsd-check-row">
                        <span className="fzsd-check-label">数据依据</span>
                        <span className="fzsd-check-text">{c.evidence}</span>
                      </div>
                    )}
                    {c.advice && (
                      <div className="fzsd-check-row">
                        <span className="fzsd-check-label">应对建议</span>
                        <span className="fzsd-check-text">{c.advice}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyHint text="AI 未返回逐条条件核查（checks 为空）" />
          )}
        </div>
      </section>

      {/* 03 操作建议 */}
      <section className="fzsd-module">
        <div className="fzsd-module-head">
          <div className="fzsd-module-index">03</div>
          <div className="fzsd-module-titles">
            <div className="fzsd-module-title">操作建议</div>
            <div className="fzsd-module-sub">操作动作、买点条件、建议仓位与止损纪律</div>
          </div>
        </div>
        <div className="fzsd-module-body">
          {opItems.length > 0 ? (
            <div className="fzsd-op-grid">
              {opItems.map((item, idx) => (
                <div className="fzsd-op-cell" key={idx}>
                  <div className="fzsd-op-label">{item.icon} {item.label}</div>
                  <div className="fzsd-op-value">{item.value}</div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyHint text="AI 未返回操作建议（operation 为空）" />
          )}
        </div>
      </section>
    </div>
  );
};

const FloatingZhuShengDiagnosis = () => {
  const [pos, setPos] = useState({ x: window.innerWidth - 76, y: Math.round(window.innerHeight / 2 - 28 - 112) });
  const dragRef = useRef({ dragging: false, moved: false, startX: 0, startY: 0, offsetX: 0, offsetY: 0 });
  const containerRef = useRef(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerOpenRef = useRef(false);
  // 插件结果回传后由前端直接打开抽屉时，跳过打开瞬间的 state 回读，避免用旧数据覆盖刚解析的内容
  const skipNextStateFetchRef = useRef(false);
  useEffect(() => {
    drawerOpenRef.current = drawerOpen;
  }, [drawerOpen]);
  const [copying, setCopying] = useState(false);
  const [copiedAt, setCopiedAt] = useState(null);
  const [resultLoading, setResultLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  // 左侧：AI 返回 JSON 粘贴与解析结果
  const [rawText, setRawText] = useState('');
  const [parsed, setParsed] = useState(null);
  const [parseError, setParseError] = useState('');
  const [showSchema, setShowSchema] = useState(false);
  // 右侧：提示词（可编辑，blur 时与后端已保存文案对比、有变更才自动保存）
  const [promptText, setPromptText] = useState(DEFAULT_PROMPT);
  const [promptUpdatedAt, setPromptUpdatedAt] = useState(null);
  const [promptSaving, setPromptSaving] = useState(false);
  const savedPromptRef = useRef(DEFAULT_PROMPT);
  // AI 转发（豆包 / 千问）：{ platform, reqId, phase: 'preparing' | 'waiting' }
  const [aiTask, setAiTask] = useState(null);
  // 最近一次豆包/千问分析整体耗时：{ platform, durationMs, ok, finishedAt }
  const [aiElapsed, setAiElapsed] = useState(null);
  const [aiNow, setAiNow] = useState(() => Date.now());
  const aiTaskRef = useRef(null);
  const handledAiReqRef = useRef(new Set());
  const parseAndRenderRef = useRef(null);

  // 拖拽：仅标题区域可拖动
  useEffect(() => {
    const handleMove = (e) => {
      if (!dragRef.current.dragging || !containerRef.current) return;
      if (
        Math.abs(e.clientX - dragRef.current.startX) > 3
        || Math.abs(e.clientY - dragRef.current.startY) > 3
      ) {
        dragRef.current.moved = true;
      }
      const x = e.clientX - dragRef.current.offsetX;
      const y = e.clientY - dragRef.current.offsetY;
      const newX = Math.max(0, Math.min(x, window.innerWidth - 76));
      const newY = Math.max(0, Math.min(y, window.innerHeight - 100));
      containerRef.current.style.left = `${newX}px`;
      containerRef.current.style.top = `${newY}px`;
    };
    const handleUp = () => {
      if (!dragRef.current.dragging) return;
      dragRef.current.dragging = false;
      document.body.style.userSelect = '';
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        setPos({ x: rect.left, y: rect.top });
      }
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, []);

  const handleMouseDown = (e) => {
    dragRef.current = {
      dragging: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - pos.x,
      offsetY: e.clientY - pos.y,
    };
    document.body.style.userSelect = 'none';
  };

  // 点击标题（非拖动）打开主升诊断弹窗
  const handleHeaderClick = () => {
    if (dragRef.current?.moved) return;
    setResultLoading(true);
    setDrawerOpen(true);
  };

  // 抽屉打开：读取后端已保存的提示词文案 + 当日已解析的诊断结果
  useEffect(() => {
    if (!drawerOpen) return undefined;
    let cancelled = false;

    axios.get('/zhusheng_diagnosis/prompt')
      .then(r => {
        if (cancelled) return;
        const content = r.data?.content || DEFAULT_PROMPT;
        setPromptText(content);
        savedPromptRef.current = content;
        setPromptUpdatedAt(r.data?.updatedAt || null);
      })
      .catch(() => {
        if (!cancelled) {
          setPromptText(DEFAULT_PROMPT);
          savedPromptRef.current = DEFAULT_PROMPT;
        }
      });

    if (skipNextStateFetchRef.current) {
      // 插件结果刚回传并已完成解析渲染，弹窗自动打开时不再回读旧 state
      skipNextStateFetchRef.current = false;
      setResultLoading(false);
    } else {
      axios.get('/zhusheng_diagnosis/state', { params: { date: dayjs().format('YYYY-MM-DD') } })
        .then(r => {
          if (cancelled) return;
          const result = r.data?.data?.result;
          if (result) {
            setRawText(result.raw || '');
            setParsed(result.parsed || null);
            setUpdatedAt(result.updatedAt || null);
          } else {
            setRawText('');
            setParsed(null);
            setUpdatedAt(null);
          }
        })
        .catch(() => {
          if (cancelled) return;
          setRawText('');
          setParsed(null);
          setUpdatedAt(null);
        })
        .finally(() => {
          if (!cancelled) setResultLoading(false);
        });
    }

    return () => { cancelled = true; };
  }, [drawerOpen]);

  // 解析 AI 返回的 JSON → 归一化 → 自定义模块渲染 → 按交易日保存
  // 手动粘贴解析与插件自动回传结果共用同一套流程
  const parseAndRender = async (text, { successMessage = '解析成功，已渲染主升诊断模块' } = {}) => {
    setParseError('');
    const content = String(text ?? '');
    if (!content.trim()) {
      setParseError('请先粘贴 AI 返回的 JSON');
      return false;
    }
    let normalized;
    try {
      const obj = extractJsonFromText(content);
      normalized = normalizeZhuShengResult(obj);
    } catch (e) {
      setParseError(e.message || 'JSON 解析失败');
      toast.error('JSON 解析失败，请检查粘贴内容');
      return false;
    }
    setParsed(normalized);
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const res = await axios.post('/zhusheng_diagnosis/state', {
        date: dayjs().format('YYYY-MM-DD'),
        result: { raw: content, parsed: normalized, updatedAt: nowIso },
      });
      setUpdatedAt(res.data?.data?.result?.updatedAt || nowIso);
      toast.success(successMessage);
      return true;
    } catch (e) {
      console.error('保存主升诊断结果失败:', e);
      toast.error('解析成功，但保存失败（刷新后可能丢失）');
      return true;
    } finally {
      setSaving(false);
    }
  };
  const handleParse = () => parseAndRender(rawText);

  // 保持 WS 回调中始终调用最新的解析函数
  useEffect(() => {
    parseAndRenderRef.current = parseAndRender;
  });

  const handleClear = async () => {
    setRawText('');
    setParsed(null);
    setParseError('');
    setUpdatedAt(null);
    try {
      await axios.post('/zhusheng_diagnosis/state', { date: dayjs().format('YYYY-MM-DD'), result: null });
      toast.success('已清空主升诊断结果');
    } catch {
      toast.error('清空失败，请重试');
    }
  };

  // 提示词失焦自动保存：与后端已保存文案对比，有变更才提交（避免每次 blur 都写盘）
  const handlePromptBlur = () => {
    const current = promptText;
    if (current === savedPromptRef.current) return;
    setPromptSaving(true);
    axios.post('/zhusheng_diagnosis/prompt', { content: current })
      .then(r => {
        savedPromptRef.current = current;
        setPromptUpdatedAt(r.data?.updatedAt || new Date().toISOString());
        toast.success('提示词已自动保存');
      })
      .catch(() => toast.error('提示词保存失败，请重试'))
      .finally(() => setPromptSaving(false));
  };

  // 组装复制文本：六类数据（Markdown）+ 判断规则与提示词 + 标准 JSON 输出格式要求
  const buildCopyText = ({ indexes, positions, stocksTline, blocks, blockList, rihan, usDark, prompt }) => {
    const now = dayjs().format('YYYY-MM-DD HH:mm:ss');
    const parts = [];

    parts.push(`# 主升诊断数据（采集时间 ${now}）`);

    // 一、指数分时
    const indexParts = INDEX_CODES.map(({ code, label }) => {
      const tline = indexes?.[code];
      if (!tline || tline.__error) return `### ${label}(${code})\n（无数据）`;
      return `### ${label}(${code})\n${formatTlineSeries(tline.line)}`;
    });
    parts.push(`## 一、指数分时涨幅（%，相对昨收，分钟级）\n${indexParts.join('\n\n')}`);

    // 二、持仓股分时
    let positionText;
    if (!positions || positions.length === 0) {
      positionText = '当前无持仓';
    } else {
      positionText = positions.map(p => {
        const tline = stocksTline?.[p.code];
        const meta = [
          `成本 ${p.costPrice ?? '--'}`,
          `买入日期 ${p.buyDate || '--'}`,
          p.buyTime ? `买入时间 ${p.buyTime}` : '',
          `仓位 ${p.weight ?? '--'}%`,
        ].filter(Boolean).join('，');
        return `### ${p.name}(${p.code})：${meta}\n${tline ? formatTlineSeries(tline.line) : '（分时无数据）'}`;
      }).join('\n\n');
    }
    parts.push(`## 二、当前持仓股分时涨幅（%，相对昨收，昨日拿先手的标的）\n${positionText}`);

    // 三、重点板块涨幅分时（与 MainFund 板块涨幅 Tab 同源）+ 板块内个股实时涨幅快照（/block 同源）
    const blockParts = TARGET_BLOCKS.map(label => {
      const key = label.toLowerCase();
      const pts = [];
      (blocks || []).forEach(frame => {
        const row = (frame?.blockData || []).find(b => String(b?.blockName || '').trim().toLowerCase() === key);
        if (row && row.avgChange != null && Number.isFinite(Number(row.avgChange))) {
          pts.push(`${frame.time} ${fmtPct(row.avgChange)}`);
        }
      });
      // 板块内各个股票的当下实时涨幅（只取快照，不带分时），按涨幅从高到低
      const blockRow = (blockList || []).find(b => String(b?.blockName || '').trim().toLowerCase() === key);
      let stockText = '（无数据）';
      if (blockRow && Array.isArray(blockRow.data) && blockRow.data.length) {
        stockText = blockRow.data
          .map(s => `- ${s.name || s.code}(${s.code})：${s.noMarketData ? '无行情数据' : fmtPct(s.change)}`)
          .join('\n');
      }
      return `### ${label}\n分时涨幅：\n${chunkSeriesText(pts)}\n\n板块内个股实时涨幅：\n${stockText}`;
    });
    parts.push(`## 三、重点板块实时涨幅（%，板块成分股平均涨幅分时 + 板块内个股当下实时涨幅快照）\n${blockParts.join('\n\n')}`);

    // 四、外盘涨跌监控
    const rihanText = OUTSIDE_NAMES.map(name => {
      const row = (rihan || []).find(i => i.name === name);
      if (!row) return `- ${name}：无数据`;
      return `- ${name}：现价 ${row.value ?? '--'}，涨幅 ${row.change ?? '--'}`;
    }).join('\n');
    parts.push(`## 四、外盘涨跌监控\n${rihanText}`);

    // 五、美股暗盘（永续）
    const usRows = (usDark?.rows || []);
    const usText = [
      '| 代码 | 名称 | 前一日涨幅% | 夜盘涨幅% | 永续涨幅% |',
      '| --- | --- | --- | --- | --- |',
      ...(usRows.length
        ? usRows.map(r => `| ${r.symbol} | ${r.name || r.symbol} | ${fmtPct(r.prevPct)} | ${fmtPct(r.nightPct)} | ${fmtPct(r.perpPct)} |`)
        : ['| -- | -- | -- | -- | -- |']),
    ].join('\n');
    parts.push(`## 五、美股暗盘（永续）监控（全部标的）\n${usText}`);

    // 六、判断规则与提示词（右侧 textarea 最新文案，可编辑）
    parts.push(`## 六、判断规则与提示词\n${(prompt || promptText || '').trim() || '（提示词为空）'}`);

    // 七、标准 JSON 输出格式要求（AI 按此返回，粘贴回左侧解析即自动渲染模块）
    parts.push(ZHUSHENG_OUTPUT_REQUIREMENT);

    return parts.join('\n\n');
  };

  // 取后端最新提示词 + 并行拉取六类数据源 → 组装完整提问文本（复制数据与豆包/千问分析共用）
  const collectDiagnosisText = async () => {
    // 抽屉未打开时 state 可能还是默认文案，每次复制前先取后端最新提示词（取失败沿用当前文案）
    let prompt = promptText;
    try {
      const pr = await axios.get('/zhusheng_diagnosis/prompt', { timeout: 10000 });
      if (pr.data?.content) {
        prompt = pr.data.content;
        setPromptText(prompt);
        savedPromptRef.current = prompt;
        setPromptUpdatedAt(pr.data?.updatedAt || null);
      }
    } catch (e) {
      console.error('获取最新提示词失败，沿用当前文案:', e);
    }

    const [indexesRes, positionRes, blocksRes, blockListRes, rihanRes, usDarkRes] = await Promise.allSettled([
      axios.post('/data_center/indexes_tline', { codes: INDEX_CODES.map(c => c.code) }, { timeout: 15000 }),
      axios.get('/get_stock_position', { timeout: 15000 }),
      axios.get('/block_history/today', { timeout: 15000 }),
      axios.get('/block', { timeout: 30000 }),
      axios.get('/rihan_data', { timeout: 15000 }),
      axios.get('/us_perp_dark_snapshot', { timeout: 30000 }),
    ]);
    const indexes = indexesRes.status === 'fulfilled' ? indexesRes.value.data?.data : null;

    let positions = positionRes.status === 'fulfilled' ? positionRes.value.data : [];
    if (!Array.isArray(positions)) positions = [];
    // 持仓股分时：批量拉取（失败不影响其余数据段）
    let stocksTline = null;
    const codes = positions.map(p => p.code).filter(Boolean);
    if (codes.length) {
      try {
        const r = await axios.get('/get_stocks_tline', { params: { codes: codes.join(',') }, timeout: 15000 });
        stocksTline = r.data?.data || null;
      } catch (e) {
        console.error('获取持仓股分时失败:', e);
      }
    }

    const blocks = blocksRes.status === 'fulfilled' ? (blocksRes.value.data?.data || []) : [];
    const blockList = blockListRes.status === 'fulfilled' ? (blockListRes.value.data || []) : [];
    const rihan = rihanRes.status === 'fulfilled' ? (rihanRes.value.data || []) : [];
    const usDark = usDarkRes.status === 'fulfilled' ? usDarkRes.value.data : null;

    return buildCopyText({ indexes, positions, stocksTline, blocks, blockList, rihan, usDark, prompt });
  };

  // 复制数据：组装 Markdown → 写入剪贴板
  // silent=true（9:35 自动触发）时失败只提示手动复制，不弹错误打断
  const runCopy = async ({ silent = false } = {}) => {
    setCopying(true);
    try {
      const text = await collectDiagnosisText();
      await copyToClipboard(text);
      setCopiedAt(new Date());
      if (silent) {
        toast.success('今日 9:35 主升诊断已自动复制数据到剪贴板，可粘贴到豆包/千问提问');
      } else {
        toast.success('主升诊断数据 + 提示词 + JSON 输出要求已复制到剪贴板，可粘贴到豆包/千问提问');
      }
    } catch (e) {
      console.error('主升诊断复制数据失败:', e);
      if (silent) {
        toast.warning('9:35 自动复制失败（可能被浏览器拦截），请在主升诊断抽屉中手动点击「复制数据」');
      } else {
        toast.error('复制数据失败，请重试');
      }
    } finally {
      setCopying(false);
    }
  };

  // 新增「豆包分析 / 千问分析」：组装同一份提问文本 → POST 后端 → 后端经 WS 广播给「AI 转发」插件；
  // 插件打开平台新对话、发送并等待完成后回传结果，前端收到 zhusheng_ai_result 自动解析渲染
  const handleAiAnalyze = async (platform) => {
    if (aiTaskRef.current) {
      toast.warning('已有 AI 分析任务进行中，请等待返回');
      return;
    }
    const label = AI_PLATFORM_LABEL[platform] || platform;
    const startedAt = Date.now();
    const preparing = { platform, reqId: '', phase: 'preparing', startedAt };
    aiTaskRef.current = preparing;
    setAiTask(preparing);
    try {
      const text = await collectDiagnosisText();
      const res = await axios.post('/zhusheng_diagnosis/ai_request', { platform, prompt: text }, { timeout: 15000 });
      if (!res.data?.success) throw new Error(res.data?.message || '发送 AI 分析请求失败');
      const waiting = { platform, reqId: res.data.reqId || '', phase: 'waiting', startedAt };
      aiTaskRef.current = waiting;
      setAiTask(waiting);
      if (res.data.extensionConnected === false) {
        toast.warning(`未检测到「AI 转发」浏览器插件连接本地服务，请确认插件已安装并启用；${label}分析请求已发送`);
      } else {
        toast.success(`已发送到${label}分析，完成后将自动回填并渲染`);
      }
    } catch (e) {
      console.error('发起 AI 分析失败:', e);
      aiTaskRef.current = null;
      setAiTask(null);
      toast.error(e.message || `发起${label}分析失败，请检查后端服务与「AI 转发」插件`);
    }
  };

  // 订阅插件回传的 AI 分析结果 / 失败消息（经后端 WS 广播）
  useEffect(() => {
    const clearMatchingTask = (reqId) => {
      const current = aiTaskRef.current;
      if (!current) return;
      if (!reqId || !current.reqId || current.reqId === reqId) {
        aiTaskRef.current = null;
        setAiTask(null);
      }
    };

    const recordAiElapsed = (task, platform, ok) => {
      if (!task?.startedAt) return;
      const finishedAt = Date.now();
      setAiElapsed({
        platform: platform || task.platform || '',
        durationMs: Math.max(0, finishedAt - task.startedAt),
        ok,
        finishedAt,
      });
    };

    const unsubscribeResult = subscribePush('zhusheng_ai_result', async (msg) => {
      const reqId = String(msg?.reqId || '');
      const currentTask = aiTaskRef.current;
      // 只处理本抽屉发起的请求，忽略 AI 战略页等其他场景的广播结果
      if (!currentTask) return;
      if (reqId && currentTask.reqId && currentTask.reqId !== reqId) return;
      if (reqId && handledAiReqRef.current.has(reqId)) return;
      if (reqId) handledAiReqRef.current.add(reqId);
      const matchedTask = currentTask;
      const platform = msg?.platform || currentTask.platform || '';
      const label = AI_PLATFORM_LABEL[platform] || 'AI';
      recordAiElapsed(matchedTask, platform, true);
      clearMatchingTask(reqId);
      const content = String(msg?.content || '').trim();
      if (!content) {
        toast.error(`${label}返回内容为空，请打开对应窗口查看`);
        return;
      }
      setRawText(content);
      try {
        await parseAndRenderRef.current?.(content, { successMessage: `已收到${label}分析结果，并完成解析渲染` });
      } finally {
        // 完整 JSON 已返回并完成解析后再自动打开弹窗（等待期间不打开）
        if (!drawerOpenRef.current) {
          skipNextStateFetchRef.current = true;
          setResultLoading(false);
          setDrawerOpen(true);
        }
      }
    });

    const unsubscribeError = subscribePush('zhusheng_ai_error', (msg) => {
      const reqId = String(msg?.reqId || '');
      const currentTask = aiTaskRef.current;
      if (!currentTask) return;
      if (reqId && currentTask.reqId && currentTask.reqId !== reqId) return;
      const platform = msg?.platform || currentTask.platform || '';
      const label = AI_PLATFORM_LABEL[platform] || 'AI';
      recordAiElapsed(currentTask, platform, false);
      clearMatchingTask(reqId);
      toast.error(`${label}分析失败：${msg?.error || '未知错误'}`);
    });

    return () => {
      unsubscribeResult();
      unsubscribeError();
    };
  }, []);

  // AI 分析等待期间实时刷新耗时显示
  useEffect(() => {
    if (!aiTask?.startedAt) return undefined;
    setAiNow(Date.now());
    const timer = setInterval(() => setAiNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [aiTask]);

  // 等待 AI 返回超时兜底（6 分钟）
  useEffect(() => {
    if (!aiTask || aiTask.phase !== 'waiting') return undefined;
    const timer = setTimeout(() => {
      if (aiTaskRef.current?.reqId === aiTask.reqId) {
        aiTaskRef.current = null;
        setAiTask(null);
        toast.warning('等待 AI 返回超时，请查看豆包/千问窗口或手动复制结果');
      }
    }, 10 * 60 * 1000);
    return () => clearTimeout(timer);
  }, [aiTask]);

  // 自动触发：每个交易日 9:35:00~9:40:00 窗口内自动打开抽屉并复制数据（每天仅一次）
  // 通过 ref 调用最新 runCopy，避免闭包过期；localStorage 记录当日已触发，防止页面刷新重复弹窗
  // 目前 AUTO_OPEN_ENABLED=false，自动触发已关闭（仅保留手动点击悬浮球打开）
  const runCopyRef = useRef(null);
  useEffect(() => { runCopyRef.current = runCopy; });
  useEffect(() => {
    if (!AUTO_OPEN_ENABLED) return undefined;
    const AUTO_KEY_PREFIX = 'zhusheng_auto_';
    const check = () => {
      const now = new Date();
      if (!isTradingDay(now)) return;
      const mins = now.getHours() * 60 + now.getMinutes();
      if (mins < 9 * 60 + 35 || mins > 9 * 60 + 40) return;
      const dateStr = dayjs(now).format('YYYYMMDD');
      let done = false;
      try { done = localStorage.getItem(`${AUTO_KEY_PREFIX}${dateStr}`) === '1'; } catch { /* 忽略读取失败 */ }
      if (done) return;
      try { localStorage.setItem(`${AUTO_KEY_PREFIX}${dateStr}`, '1'); } catch { /* 忽略写入失败 */ }
      setResultLoading(true);
      setDrawerOpen(true);
      runCopyRef.current?.({ silent: true });
    };
    const timer = setInterval(check, 20 * 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <div
        ref={containerRef}
        className="floating-zhusheng-diagnosis"
        style={{ left: pos.x, top: pos.y }}
      >
        <div
          className="fzsd-header"
          onMouseDown={handleMouseDown}
          onClick={handleHeaderClick}
          title="点击打开主升诊断，按住可拖动"
        >
          <span className="fzsd-header-text">主升诊断</span>
        </div>
        <div className="fzsd-actions">
          <div
            className={`fzsd-action${aiTask?.platform === 'doubao' ? ' is-loading' : ''}${aiTask || copying ? ' is-disabled' : ''}`}
            onClick={() => { if (!aiTask && !copying) handleAiAnalyze('doubao'); }}
            title="豆包分析（不打开弹窗，结果返回后自动打开）"
          >
            {aiTask?.platform === 'doubao' && <LoadingOutlined spin />}
            <span>豆包</span>
          </div>
          <div
            className={`fzsd-action${aiTask?.platform === 'qwen' ? ' is-loading' : ''}${aiTask || copying ? ' is-disabled' : ''}`}
            onClick={() => { if (!aiTask && !copying) handleAiAnalyze('qwen'); }}
            title="千问分析（不打开弹窗，结果返回后自动打开）"
          >
            {aiTask?.platform === 'qwen' && <LoadingOutlined spin />}
            <span>千问</span>
          </div>
        </div>
      </div>

      <Drawer
        className="fzsd-drawer"
        title={(
          <span className="fzsd-drawer-title">
            <DashboardOutlined style={{ color: '#d97706', marginRight: 8 }} />
            主升诊断
            {updatedAt && (
              <span className="fzsd-drawer-sub">
                上次解析：{formatTime(updatedAt)}
              </span>
            )}
          </span>
        )}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width="92vw"
        zIndex={2000}
        destroyOnHidden
        styles={{ body: { padding: 0, display: 'flex', overflow: 'hidden' } }}
      >
        <div className="fzsd-layout">
          {/* 左侧：复制数据 + 粘贴解析 + 自定义模块渲染 */}
          <div className="fzsd-left">
            <div className="fzsd-toolbar">
              <Button
                type="primary"
                icon={<CopyOutlined />}
                loading={copying}
                onClick={() => runCopy()}
              >
                复制数据 + 提示词 + 输出要求
              </Button>
              <Button
                icon={<RobotOutlined />}
                loading={aiTask?.platform === 'doubao'}
                disabled={!!aiTask || copying}
                onClick={() => handleAiAnalyze('doubao')}
              >
                豆包分析
              </Button>
              <Button
                icon={<RobotOutlined />}
                loading={aiTask?.platform === 'qwen'}
                disabled={!!aiTask || copying}
                onClick={() => handleAiAnalyze('qwen')}
              >
                千问分析
              </Button>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {aiTask
                  ? (aiTask.phase === 'waiting'
                    ? `正在等待${AI_PLATFORM_LABEL[aiTask.platform] || ''}分析返回…（已耗时 ${formatDuration(Math.max(0, aiNow - (aiTask.startedAt || aiNow)))}）`
                    : `正在整理数据并发送分析请求…（已耗时 ${formatDuration(Math.max(0, aiNow - (aiTask.startedAt || aiNow)))}）`)
                  : '复制后粘贴到豆包/千问提问，或点击「豆包分析 / 千问分析」由 AI 转发插件自动完成并回填'}
                {copiedAt ? `（上次复制 ${copiedAt.toLocaleTimeString('zh-CN')}）` : ''}
              </Text>
              {aiElapsed && !aiTask && (
                <span className="fzsd-ai-elapsed" title={`完成时间：${formatTime(aiElapsed.finishedAt)}`}>
                  <ClockCircleOutlined />
                  上次{AI_PLATFORM_LABEL[aiElapsed.platform] || 'AI'}分析整体耗时：{formatDuration(aiElapsed.durationMs)}
                  {aiElapsed.ok ? '' : '（失败）'}
                </span>
              )}
            </div>

            <div className="fzsd-paste-card">
              <div className="fzsd-paste-head">
                <div className="fzsd-paste-title">
                  <ThunderboltOutlined /> 粘贴 AI 返回的 JSON
                  <span className="fzsd-paste-title-sub">一份 JSON 同时包含结论、逐条条件核查与操作建议</span>
                </div>
                <div className="fzsd-paste-head-right">
                  <Button type="link" size="small" onClick={() => setShowSchema((v) => !v)}>
                    {showSchema ? '收起 JSON 格式说明' : '查看 JSON 格式说明'}
                  </Button>
                </div>
              </div>
              {showSchema && <pre className="fzsd-schema">{ZHUSHENG_JSON_SCHEMA_TEXT}</pre>}
              <TextArea
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder='把豆包 / 千问返回的 JSON 粘贴到这里（支持 ```json 代码块或前后带解释文字）...'
                autoSize={{ minRows: 4, maxRows: 10 }}
                className="fzsd-paste-input"
              />
              {parseError && <div className="fzsd-parse-error"><WarningOutlined /> {parseError}</div>}
              <div className="fzsd-paste-footer">
                <Button
                  type="primary"
                  icon={<CheckOutlined />}
                  loading={saving}
                  onClick={handleParse}
                  disabled={!rawText.trim()}
                >
                  解析并渲染
                </Button>
                <Button icon={<ClearOutlined />} onClick={handleClear} disabled={!rawText && !parsed}>
                  清空
                </Button>
              </div>
            </div>

            <Spin spinning={resultLoading} tip="正在加载当日诊断结果……">
              {parsed
                ? <ResultView result={parsed} />
                : (
                  <div className="fzsd-placeholder">
                    <EmptyHint text="尚未解析主升诊断：可点击上方「豆包分析 / 千问分析」由 AI 转发插件自动完成并回填，或点击「复制数据 + 提示词 + 输出要求」粘贴到豆包 / 千问，再把返回的 JSON 粘贴到输入框并点击「解析并渲染」" />
                  </div>
                )}
            </Spin>
          </div>

          {/* 右侧：可编辑提示词文案 */}
          <div className="fzsd-right">
            <div className="fzsd-prompt-header">
              <span className="fzsd-prompt-title">提示词</span>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {promptSaving ? '保存中…' : '修改后失焦自动保存'}
                {promptUpdatedAt ? `（上次保存 ${formatTime(promptUpdatedAt)}）` : ''}
              </Text>
            </div>
            <TextArea
              className="fzsd-prompt-textarea"
              value={promptText}
              onChange={e => setPromptText(e.target.value)}
              onBlur={handlePromptBlur}
              spellCheck={false}
            />
          </div>
        </div>
      </Drawer>
    </>
  );
};

export default FloatingZhuShengDiagnosis;
