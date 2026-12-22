import { useState, useEffect, useCallback, useRef } from 'react';
import { Button, Input, Spin, Tooltip } from 'antd';
import {
  ClockCircleOutlined,
  RobotOutlined,
  CopyOutlined,
  ReloadOutlined,
  CheckOutlined,
  ThunderboltOutlined,
  WarningOutlined,
  ClearOutlined,
  AimOutlined,
  RadarChartOutlined,
  RiseOutlined,
  FundOutlined,
  DownloadOutlined,
  GlobalOutlined,
  HistoryOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import toast from '../../components/Toast';
import { buildStrategyPrompt, extractJsonFromText, STRATEGY_JSON_SCHEMA_TEXT } from './promptBuilder';
import { normalizeStrategyResult } from './normalizeStrategyResult';
import HistoryExplorer from './HistoryExplorer';
import { subscribePush } from '../../utils/buyPointWs';
import './index.scss';

const AI_PLATFORM_LABEL = { doubao: '豆包', qwen: '千问' };

const { TextArea } = Input;

const copyToClipboard = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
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

const phaseClassOf = (key) => {
  if (key === 'attack') return 'attack';
  if (key === 'stalemate') return 'stalemate';
  if (key === 'defense') return 'defense';
  return 'unknown';
};

const signalClassOf = (signal) => {
  const s = String(signal || '');
  if (/看多|偏多|利好|积极|偏强|进攻|positive|bull/i.test(s)) return 'pos';
  if (/看空|偏空|利空|消极|偏弱|防御|negative|bear/i.test(s)) return 'neg';
  return 'neutral';
};

const roleClassOf = (role) => {
  const s = String(role || '');
  if (/主线/.test(s)) return 'main';
  if (/埋伏/.test(s)) return 'ambush';
  if (/回避/.test(s)) return 'avoid';
  return 'side';
};

const fmtPct = (v) => {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return '--';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
};

const fmtSigned = (v, digits = 2) => {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return '--';
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}`;
};

const colorClassOf = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  if (n > 0) return 'up';
  if (n < 0) return 'down';
  return '';
};

const pad2 = (n) => String(n).padStart(2, '0');
const formatTime = (iso) => {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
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

const EmptyHint = ({ text }) => (
  <div className="as-empty">
    <div className="as-empty-icon"><RadarChartOutlined /></div>
    <div className="as-empty-text">{text}</div>
  </div>
);

const PhaseView = ({ phase }) => {
  const cls = phaseClassOf(phase.phaseKey);
  return (
    <div className="as-phase-view">
      <div className={`as-phase-hero ${cls}`}>
        <div className="as-phase-hero-main">
          <div className="as-phase-label">当前阶段</div>
          <div className="as-phase-name">{phase.phaseName || '未知阶段'}</div>
          {phase.summary && <div className="as-phase-summary">{phase.summary}</div>}
          {phase.similarCases?.length > 0 && (
            <div className="as-phase-cases">
              <span className="as-phase-cases-label">参考案例</span>
              {phase.similarCases.map((c, idx) => (
                <span className="as-case-chip" key={idx}>{c}</span>
              ))}
            </div>
          )}
        </div>
        {phase.confidence != null && (
          <div className="as-confidence">
            <div className="as-confidence-num">{phase.confidence}<span>%</span></div>
            <div className="as-confidence-label">判断置信度</div>
            <div className="as-confidence-bar">
              <i style={{ width: `${phase.confidence}%` }} />
            </div>
          </div>
        )}
      </div>

      {phase.reasons?.length > 0 ? (
        <div className="as-reasons">
          {phase.reasons.map((r, idx) => (
            <div className="as-reason-card" key={idx}>
              <div className="as-reason-head">
                <span className="as-reason-dim">{r.dimension || '综合分析'}</span>
                {r.signal && <span className={`as-signal ${signalClassOf(r.signal)}`}>{r.signal}</span>}
              </div>
              <div className="as-reason-evidence">{r.evidence || '--'}</div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyHint text="AI 未返回阶段判断原因（reasons 为空）" />
      )}

      {phase.riskWarnings?.length > 0 && (
        <div className="as-warnings">
          <div className="as-warnings-title"><WarningOutlined /> 风险提示</div>
          <ul>
            {phase.riskWarnings.map((w, idx) => <li key={idx}>{w}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
};

const TacticView = ({ tactic }) => {
  const cls = phaseClassOf(tactic.phaseKey);
  const plan = tactic.positionPlan;
  const planItems = plan ? [
    { label: '总仓位', value: plan.totalPosition },
    { label: '买入计划', value: plan.buyPlan },
    { label: '卖出计划', value: plan.sellPlan },
    { label: '止损纪律', value: plan.stopLoss },
  ].filter((item) => item.value) : [];

  return (
    <div className="as-tactic-view">
      <div className={`as-tactic-hero ${cls}`}>
        <div className="as-tactic-hero-head">
          <span className="as-tactic-hero-title">战术总纲</span>
          {tactic.phaseName && <span className={`as-phase-badge ${cls}`}>{tactic.phaseName}</span>}
        </div>
        <div className="as-tactic-summary">{tactic.summary || '--'}</div>
      </div>

      {tactic.focusBlocks?.length > 0 && (
        <div className="as-section-block">
          <div className="as-sub-title"><AimOutlined /> 关注板块</div>
          <div className="as-blocks-grid">
            {tactic.focusBlocks.map((b, idx) => (
              <div className="as-block-card" key={idx}>
                <div className="as-block-top">
                  <div className="as-block-name">{b.name}</div>
                  {b.role && <span className={`as-role-tag ${roleClassOf(b.role)}`}>{b.role}</span>}
                </div>
                {b.strength != null && (
                  <div className="as-strength">
                    <div className="as-strength-bar"><i style={{ width: `${b.strength}%` }} /></div>
                    <span className="as-strength-num">{b.strength}</span>
                  </div>
                )}
                {b.position && <div className="as-block-position">建议仓位：{b.position}</div>}
                {b.reason && (
                  <div className="as-block-text">
                    <span className="as-block-text-label">理由</span>
                    <span>{b.reason}</span>
                  </div>
                )}
                {b.action && (
                  <div className="as-block-text">
                    <span className="as-block-text-label">应对</span>
                    <span>{b.action}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tactic.operations?.length > 0 && (
        <div className="as-section-block">
          <div className="as-sub-title"><ThunderboltOutlined /> 具体操作方法</div>
          <div className="as-operations">
            {tactic.operations.map((op, idx) => (
              <div className="as-op-item" key={idx}>
                <div className="as-op-step">{op.step ?? idx + 1}</div>
                <div className="as-op-content">
                  <div className="as-op-head">
                    {op.timeWindow && <span className="as-op-time">{op.timeWindow}</span>}
                    <span className="as-op-action">{op.action || '操作'}</span>
                  </div>
                  {op.detail && <div className="as-op-detail">{op.detail}</div>}
                  {op.risk && <div className="as-op-risk"><WarningOutlined /> {op.risk}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {planItems.length > 0 && (
        <div className="as-section-block">
          <div className="as-sub-title"><FundOutlined /> 仓位与纪律</div>
          <div className="as-plan-grid">
            {planItems.map((item, idx) => (
              <div className="as-plan-cell" key={idx}>
                <div className="as-plan-label">{item.label}</div>
                <div className="as-plan-value">{item.value}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tactic.watchSignals?.length > 0 && (
        <div className="as-section-block">
          <div className="as-sub-title"><RiseOutlined /> 观察信号</div>
          <div className="as-signal-list">
            {tactic.watchSignals.map((s, idx) => (
              <span className="as-signal-chip" key={idx}>{s}</span>
            ))}
          </div>
        </div>
      )}

      {tactic.riskWarnings?.length > 0 && (
        <div className="as-warnings">
          <div className="as-warnings-title"><WarningOutlined /> 风险提示</div>
          <ul>
            {tactic.riskWarnings.map((w, idx) => <li key={idx}>{w}</li>)}
          </ul>
        </div>
      )}

      {!tactic.focusBlocks?.length && !tactic.operations?.length && !tactic.summary && (
        <EmptyHint text="AI 未返回战术内容（tactic 为空）" />
      )}
    </div>
  );
};

const AiStrategy = () => {
  const [activeTab, setActiveTab] = useState('global');
  const historyRef = useRef(null);
  const [historyAction, setHistoryAction] = useState('');
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [rawText, setRawText] = useState('');
  const [parsed, setParsed] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [saving, setSaving] = useState(false);
  const [parseError, setParseError] = useState('');
  const [showSchema, setShowSchema] = useState(false);
  // AI 转发（豆包 / 千问）：{ platform, reqId, phase: 'preparing' | 'waiting', startedAt }
  const [aiTask, setAiTask] = useState(null);
  // 最近一次豆包/千问分析整体耗时：{ platform, durationMs, ok, finishedAt }
  const [aiElapsed, setAiElapsed] = useState(null);
  const [aiNow, setAiNow] = useState(() => Date.now());
  const aiTaskRef = useRef(null);
  const handledAiReqRef = useRef(new Set());
  const parseAndRenderRef = useRef(null);

  const loadContext = useCallback(async (showToast = false) => {
    setLoading(true);
    try {
      const res = await axios.get('/ai_strategy/context');
      if (res.data?.success && res.data.data) {
        setContext(res.data.data);
        if (showToast) toast.success('市场数据已刷新');
      } else {
        throw new Error(res.data?.message || '返回数据为空');
      }
    } catch (e) {
      console.error('加载AI战略数据失败:', e);
      toast.error(`加载市场数据失败：${e.message || '未知错误'}`);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadState = useCallback(async () => {
    try {
      const res = await axios.get('/ai_strategy/state');
      const result = res.data?.data?.result;
      if (result) {
        setRawText(result.raw || '');
        setParsed(result.parsed || null);
        setUpdatedAt(result.updatedAt || null);
      }
    } catch (e) {
      console.error('加载AI战略分析状态失败:', e);
    }
  }, []);

  useEffect(() => {
    loadContext();
    loadState();
  }, [loadContext, loadState]);

  const handleCopy = async () => {
    setCopying(true);
    try {
      const res = await axios.get('/ai_strategy/context');
      const ctx = res.data?.data;
      if (!ctx) throw new Error('市场数据为空');
      setContext(ctx);
      const text = buildStrategyPrompt(ctx);
      await copyToClipboard(text);
      toast.success(`已复制提示词 + 市场数据（约 ${Math.max(1, Math.round(text.length / 1024))} KB）`);
    } catch (e) {
      console.error('复制失败:', e);
      toast.error(`复制失败：${e.message || '未知错误'}`);
    } finally {
      setCopying(false);
    }
  };

  // 解析 AI 返回的 JSON → 归一化 → 渲染阶段与战术两个模块 → 保存
  // 手动粘贴解析与插件自动回传结果共用同一套流程
  const parseAndRender = async (text, { successMessage = '解析成功，已渲染阶段与战术两个模块' } = {}) => {
    setParseError('');
    const content = String(text ?? '');
    if (!content.trim()) {
      setParseError('请先粘贴 AI 返回的 JSON');
      return false;
    }
    let normalized;
    try {
      const obj = extractJsonFromText(content);
      normalized = normalizeStrategyResult(obj);
    } catch (e) {
      setParseError(e.message || 'JSON 解析失败');
      toast.error('JSON 解析失败，请检查粘贴内容');
      return false;
    }
    setParsed(normalized);
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const res = await axios.post('/ai_strategy/state', {
        result: { raw: content, parsed: normalized, updatedAt: nowIso },
      });
      setUpdatedAt(res.data?.data?.result?.updatedAt || nowIso);
      toast.success(successMessage);
      return true;
    } catch (e) {
      console.error('保存分析结果失败:', e);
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

  // 豆包 / 千问分析：拉取最新市场数据 → 组装提示词 → 后端经 WS 广播给「AI 转发」插件 → 回传结果自动解析渲染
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
      const ctxRes = await axios.get('/ai_strategy/context', { timeout: 30000 });
      const ctx = ctxRes.data?.data;
      if (!ctx) throw new Error('市场数据为空');
      setContext(ctx);
      const text = buildStrategyPrompt(ctx);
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

  // 订阅插件回传的 AI 分析结果 / 失败消息（经后端 WS 广播，仅处理本页面发起的请求）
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
      if (!currentTask) return;
      if (reqId && currentTask.reqId && currentTask.reqId !== reqId) return;
      if (reqId && handledAiReqRef.current.has(reqId)) return;
      if (reqId) handledAiReqRef.current.add(reqId);
      const platform = msg?.platform || currentTask.platform || '';
      const label = AI_PLATFORM_LABEL[platform] || 'AI';
      recordAiElapsed(currentTask, platform, true);
      clearMatchingTask(reqId);
      const content = String(msg?.content || '').trim();
      if (!content) {
        toast.error(`${label}返回内容为空，请打开对应窗口查看`);
        return;
      }
      setRawText(content);
      await parseAndRenderRef.current?.(content, { successMessage: `已收到${label}分析结果，并完成解析渲染` });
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

  // 等待 AI 返回超时兜底（10 分钟）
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

  const handleClear = async () => {
    setRawText('');
    setParsed(null);
    setParseError('');
    setUpdatedAt(null);
    try {
      await axios.post('/ai_strategy/state', { result: null });
      toast.success('已清空分析结果');
    } catch (e) {
      toast.error('清空失败，请重试');
    }
  };

  const handleHistoryRefresh = async () => {
    setHistoryAction('refresh');
    try {
      await historyRef.current?.refresh?.();
    } finally {
      setHistoryAction('');
    }
  };

  const handleHistoryDownload = async () => {
    setHistoryAction('download');
    try {
      await historyRef.current?.download?.();
    } finally {
      setHistoryAction('');
    }
  };

  const overview = context?.overview;
  const latestTech = overview?.latestTech;
  const latestFund = overview?.latestFund;
  const topBlocks = (overview?.blocks || []).slice(0, 3);

  return (
    <div className="ai-strategy-page">
      <div className="as-header">
        <div className="as-header-left">
          <div className="as-header-icon"><RobotOutlined /></div>
          <div className="as-header-titles">
            <div className="as-header-title">AI 战略</div>
            <div className="as-header-sub">战略进攻 · 战略相持 · 战略防御 — 市场数据采集、AI 分析与操作应对</div>
          </div>
        </div>
        <div className="as-header-right">
          {activeTab === 'global' ? (
            <>
              <div className="as-data-meta">
                <span>数据时间 {context?.generatedAt || '--'}</span>
                <span>研报 {overview?.researchReportCount ?? '--'} 篇 / {overview?.researchFolderCount ?? '--'} 天</span>
              </div>
              <Button icon={<ReloadOutlined />} onClick={() => loadContext(true)} loading={loading}>
                刷新数据
              </Button>
              <Tooltip title="复制完整提示词与全部市场数据，粘贴到豆包 / 千问，返回的 JSON 粘贴到下方输入框即可同时渲染两个模块">
                <Button type="primary" icon={<CopyOutlined />} loading={copying} onClick={handleCopy} className="as-copy-btn">
                  复制提示词 + 市场数据
                </Button>
              </Tooltip>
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
            </>
          ) : (
            <>
              <div className="as-data-meta">
                <span>历史探查 · 三大指数过去 100 天 K 线 / 分时</span>
                <span>全部历史科技情绪 · 成交量 · 资金净流入流出</span>
              </div>
              <Button icon={<ReloadOutlined />} onClick={handleHistoryRefresh} loading={historyAction === 'refresh'}>
                刷新数据
              </Button>
              <Tooltip title="下载完整提示词与历史数据 txt 文件，发给 AI 提问，返回的 JSON 粘贴到下方输入框即可渲染三个模块">
                <Button
                  type="primary"
                  icon={<DownloadOutlined />}
                  loading={historyAction === 'download'}
                  onClick={handleHistoryDownload}
                  className="as-copy-btn"
                >
                  下载提示词 + 数据
                </Button>
              </Tooltip>
            </>
          )}
        </div>
      </div>

      <div className="as-tabs">
        <button
          type="button"
          className={`as-tab ${activeTab === 'global' ? 'active' : ''}`}
          onClick={() => setActiveTab('global')}
        >
          <GlobalOutlined /> 全局战略
        </button>
        <button
          type="button"
          className={`as-tab ${activeTab === 'history' ? 'active' : ''}`}
          onClick={() => setActiveTab('history')}
        >
          <HistoryOutlined /> 历史探查
        </button>
      </div>

      {activeTab === 'history' ? (
        <HistoryExplorer ref={historyRef} />
      ) : (
        <>
      <div className="as-paste-card">
        <div className="as-paste-head">
          <div className="as-paste-title">
            <ThunderboltOutlined /> 粘贴 AI 返回的 JSON
            <span className="as-paste-title-sub">一份 JSON 同时包含 phase（阶段判断）与 tactic（战术制定），解析后一次渲染下方两个模块</span>
          </div>
          <div className="as-paste-head-right">
            {aiTask ? (
              <span className="as-ai-status">
                {aiTask.phase === 'waiting'
                  ? `正在等待${AI_PLATFORM_LABEL[aiTask.platform] || ''}分析返回…（已耗时 ${formatDuration(Math.max(0, aiNow - (aiTask.startedAt || aiNow)))}）`
                  : `正在整理数据并发送分析请求…（已耗时 ${formatDuration(Math.max(0, aiNow - (aiTask.startedAt || aiNow)))}）`}
              </span>
            ) : aiElapsed && (
              <span className="as-ai-elapsed" title={`完成时间：${formatTime(aiElapsed.finishedAt)}`}>
                <ClockCircleOutlined />
                上次{AI_PLATFORM_LABEL[aiElapsed.platform] || 'AI'}分析整体耗时：{formatDuration(aiElapsed.durationMs)}
                {aiElapsed.ok ? '' : '（失败）'}
              </span>
            )}
            {updatedAt && <span className="as-updated">上次解析 {formatTime(updatedAt)}</span>}
            <Button type="link" size="small" onClick={() => setShowSchema((v) => !v)}>
              {showSchema ? '收起 JSON 格式说明' : '查看 JSON 格式说明'}
            </Button>
          </div>
        </div>
        {showSchema && <pre className="as-schema">{STRATEGY_JSON_SCHEMA_TEXT}</pre>}
        <TextArea
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder='把豆包 / 千问返回的 JSON 粘贴到这里（支持 ```json 代码块或前后带解释文字）...'
          autoSize={{ minRows: 2, maxRows: 6 }}
          className="as-paste-input"
        />
        {parseError && <div className="as-parse-error"><WarningOutlined /> {parseError}</div>}
        <div className="as-paste-footer">
          <Button type="primary" icon={<CheckOutlined />} loading={saving} onClick={handleParse} disabled={!rawText.trim()}>
            解析并渲染
          </Button>
          <Button icon={<ClearOutlined />} onClick={handleClear} disabled={!rawText && !parsed}>
            清空
          </Button>
          <span className="as-paste-hint">只需复制一次、粘贴一次，两个模块同时渲染</span>
        </div>
      </div>

      {loading && !context ? (
        <div className="as-loading"><Spin size="large" tip="正在汇总市场数据..." /></div>
      ) : (
        <>
          {overview && (
            <div className="as-overview">
              <div className="as-ov-card">
                <div className="as-ov-label">科技情绪指数</div>
                <div className={`as-ov-value ${colorClassOf(latestTech?.emotion)}`}>
                  {latestTech?.emotion != null ? fmtSigned(latestTech.emotion) : '--'}
                </div>
                <div className="as-ov-sub">
                  {latestTech?.date || '--'}
                  {latestTech?.avgChange != null ? ` · 平均涨幅 ${fmtPct(latestTech.avgChange)}` : ''}
                  {latestTech?.hasIce ? ' · 冰点' : ''}
                </div>
              </div>
              <div className="as-ov-card">
                <div className="as-ov-label">大盘主力资金</div>
                <div className={`as-ov-value ${colorClassOf(latestFund?.mainMoney)}`}>
                  {latestFund?.mainMoney != null ? `${fmtSigned(latestFund.mainMoney)} 亿` : '--'}
                </div>
                <div className="as-ov-sub">
                  {latestFund?.date || '--'}
                  {latestFund?.amountChangeDiff != null ? ` · 量能变化 ${fmtSigned(latestFund.amountChangeDiff)} 亿` : ''}
                  {latestFund?.totalAmount != null ? ` · 成交 ${latestFund.totalAmount} 亿` : ''}
                </div>
              </div>
              <div className="as-ov-card">
                <div className="as-ov-label">三大指数</div>
                <div className="as-ov-indices">
                  {(overview.indices || []).map((idx) => (
                    <div className="as-ov-index-row" key={idx.label}>
                      <span className="as-ov-index-name">{idx.label}</span>
                      <span className="as-ov-index-close">{idx.close ?? '--'}</span>
                      <span className={`as-ov-index-chg ${colorClassOf(idx.change)}`}>{fmtPct(idx.change)}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="as-ov-card">
                <div className="as-ov-label">重点板块今日领涨</div>
                <div className="as-ov-blocks">
                  {topBlocks.length > 0 ? topBlocks.map((b) => {
                    const val = b.todayAvgChange ?? b.lastDayAvgChange;
                    return (
                      <div className="as-ov-block-row" key={b.name}>
                        <span className="as-ov-block-name">{b.name}</span>
                        <span className={`as-ov-block-chg ${colorClassOf(val)}`}>{fmtPct(val)}</span>
                      </div>
                    );
                  }) : <div className="as-ov-sub">暂无板块数据</div>}
                </div>
              </div>
            </div>
          )}

          <section className="as-module">
            <div className="as-module-head">
              <div className="as-module-index">01</div>
              <div className="as-module-titles">
                <div className="as-module-title">当前战略阶段</div>
                <div className="as-module-sub">当前处于战略进攻 / 战略相持 / 战略防御中的哪个阶段，以及原因分析</div>
              </div>
              {parsed?.phase && (
                <div className={`as-module-phase-tag ${phaseClassOf(parsed.phase.phaseKey)}`}>
                  {parsed.phase.phaseName}
                </div>
              )}
            </div>
            <div className="as-module-body">
              {parsed?.phase
                ? <PhaseView phase={parsed.phase} />
                : <EmptyHint text="尚未解析阶段分析：点击顶部「复制提示词 + 市场数据」，粘贴到豆包 / 千问，再把返回的 JSON 粘贴到上方输入框并点击「解析并渲染」" />}
            </div>
          </section>

          <section className="as-module">
            <div className="as-module-head">
              <div className="as-module-index">02</div>
              <div className="as-module-titles">
                <div className="as-module-title">当前战术</div>
                <div className="as-module-sub">当前阶段关注哪些板块、具体操作方法（1 / 2 / 3 / 4…）与仓位纪律</div>
              </div>
              {parsed?.tactic?.phaseName && (
                <div className={`as-module-phase-tag ${phaseClassOf(parsed.tactic.phaseKey)}`}>
                  {parsed.tactic.phaseName}
                </div>
              )}
            </div>
            <div className="as-module-body">
              {parsed?.tactic
                ? <TacticView tactic={parsed.tactic} />
                : <EmptyHint text="尚未解析战术分析：与阶段分析共用同一份 JSON，解析一次即可同时渲染本模块" />}
            </div>
          </section>
        </>
      )}
        </>
      )}
    </div>
  );
};

export default AiStrategy;
