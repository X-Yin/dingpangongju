import { useState, useEffect, useCallback, useRef, useImperativeHandle, forwardRef } from 'react';
import { Button, Input, Spin } from 'antd';
import {
  CheckOutlined,
  ClearOutlined,
  WarningOutlined,
  ThunderboltOutlined,
  RadarChartOutlined,
  HistoryOutlined,
  AimOutlined,
  RiseOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import toast from '../../components/Toast';
import { extractJsonFromText } from './promptBuilder';
import { buildHistoryPrompt, HISTORY_JSON_SCHEMA_TEXT } from './historyPromptBuilder';
import { normalizeHistoryResult } from './normalizeHistoryResult';
import { HistoryKLineChart, HistoryIntradayChart } from './historyCharts';

const { TextArea } = Input;
const EMPTY_ARRAY = [];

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

const formatDateLabel = (date) => {
  const s = String(date ?? '').replace(/\D/g, '');
  if (s.length < 8) return s || '--';
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
};

const directionClassOf = (text) => {
  const s = String(text || '');
  if (/净流入|高开|上冲|高潮|放量/.test(s)) return 'up';
  if (/净流出|低开|回落|退潮|缩量/.test(s)) return 'down';
  if (/震荡|平开|持平/.test(s)) return 'warn';
  return '';
};

const EmptyHint = ({ text }) => (
  <div className="as-empty">
    <div className="as-empty-icon"><RadarChartOutlined /></div>
    <div className="as-empty-text">{text}</div>
  </div>
);

const SimilarDayView = ({
  similarDay,
  context,
  dayTline,
  dayTlineLoading,
  activeDate,
  onDateClick,
}) => {
  const markDate = similarDay.date;
  const markLabel = formatDateLabel(markDate);
  const activeLabel = formatDateLabel(activeDate || markDate);
  const cybKline = context?.indexKline100?.['创业板指'] || EMPTY_ARRAY;
  const kcKline = context?.indexKline100?.['科创50'] || EMPTY_ARRAY;
  const klineDates = cybKline.map((r) => String(r.date));
  const markInRange = !!markDate && klineDates.includes(String(markDate));

  const fallbackDay = context?.indexTlineHistory5m?.data?.[String(activeDate || markDate)] || null;
  const cybSeries = dayTline?.indices?.['创业板指']?.series || fallbackDay?.['创业板指'] || EMPTY_ARRAY;
  const kcSeries = dayTline?.indices?.['科创50']?.series || fallbackDay?.['科创50'] || EMPTY_ARRAY;
  const usingFallback = !dayTline?.indices?.['创业板指']?.series && !!fallbackDay;

  return (
    <div className="as-h-similar">
      <div className="as-h-hero">
        <div className="as-h-hero-main">
          <div className="as-h-hero-label">历史最相似交易日</div>
          <div className="as-h-hero-date">{markLabel}</div>
          {similarDay.summary && <div className="as-h-hero-summary">{similarDay.summary}</div>}
        </div>
        {similarDay.similarity != null && (
          <div className="as-confidence">
            <div className="as-confidence-num">{similarDay.similarity}<span>%</span></div>
            <div className="as-confidence-label">相似度</div>
            <div className="as-confidence-bar">
              <i style={{ width: `${similarDay.similarity}%` }} />
            </div>
          </div>
        )}
      </div>

      {similarDay.dimensions?.length > 0 && (
        <div className="as-reasons">
          {similarDay.dimensions.map((d, idx) => (
            <div className="as-reason-card" key={idx}>
              <div className="as-reason-head">
                <span className="as-reason-dim">{d.dimension || '综合分析'}</span>
              </div>
              <div className="as-reason-evidence">{d.evidence || '--'}</div>
            </div>
          ))}
        </div>
      )}

      {(similarDay.commonPoints?.length > 0 || similarDay.differences?.length > 0) && (
        <div className="as-h-compare-grid">
          {similarDay.commonPoints?.length > 0 && (
            <div className="as-h-compare-card">
              <div className="as-h-compare-title"><CheckOutlined /> 共同点</div>
              <ul>
                {similarDay.commonPoints.map((p, idx) => <li key={idx}>{p}</li>)}
              </ul>
            </div>
          )}
          {similarDay.differences?.length > 0 && (
            <div className="as-h-compare-card diff">
              <div className="as-h-compare-title"><WarningOutlined /> 不同点</div>
              <ul>
                {similarDay.differences.map((p, idx) => <li key={idx}>{p}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="as-h-section">
        <div className="as-sub-title"><AimOutlined /> 创业板指 / 科创50 近 100 日 K 线（标注相似日）</div>
        {!markInRange && markDate && (
          <div className="as-h-note"><WarningOutlined /> 相似日 {markLabel} 不在当前 100 日 K 线区间内，K 线图无法标注该日期</div>
        )}
        <div className="as-h-chart-grid">
          <HistoryKLineChart title="创业板指" data={cybKline} markDate={markDate} onDateClick={onDateClick} height={300} />
          <HistoryKLineChart title="科创50" data={kcKline} markDate={markDate} onDateClick={onDateClick} height={300} />
        </div>
        <div className="as-h-note as-h-click-tip">点击上方任意一根 K 线，下方分时图会切换为对应日期的分时（未点击时默认展示相似日 {markLabel}）</div>
      </div>

      <div className="as-h-section">
        <div className="as-sub-title">
          <HistoryOutlined /> 分时图（{activeLabel}）
          {activeDate && String(activeDate) !== String(markDate) && (
            <span className="as-h-sub-hint">当前查看点击日期，推荐相似日为 {markLabel}</span>
          )}
        </div>
        {dayTlineLoading ? (
          <div className="as-h-inline-loading"><Spin size="small" /> 正在加载 {activeLabel} 分时数据…</div>
        ) : (cybSeries.length > 0 || kcSeries.length > 0) ? (
          <>
            {usingFallback && (
              <div className="as-h-note">完整分时不可用，当前展示 5 分钟采样分时</div>
            )}
            <div className="as-h-chart-grid">
              <HistoryIntradayChart title={`创业板指 ${activeLabel}`} date={activeDate || markDate} series={cybSeries} height={260} />
              <HistoryIntradayChart title={`科创50 ${activeLabel}`} date={activeDate || markDate} series={kcSeries} height={260} />
            </div>
          </>
        ) : (
          <div className="as-h-note"><WarningOutlined /> 未获取到 {activeLabel} 的分时数据</div>
        )}
      </div>
    </div>
  );
};

const PredictCard = ({ label, block, valueKey = 'main', secondaryKey = 'secondary' }) => (
  <div className="as-h-predict-card">
    <div className="as-h-predict-label">{label}</div>
    <div className={`as-h-predict-main ${directionClassOf(block?.[valueKey])}`}>
      {block?.[valueKey] || '--'}
    </div>
    {block?.[secondaryKey] && (
      <div className="as-h-predict-sub">{block[secondaryKey]}</div>
    )}
    {block?.reason && (
      <div className="as-h-predict-reason">
        <span>依据</span>
        {block.reason}
      </div>
    )}
  </div>
);

const TodayOutlookView = ({ todayOutlook }) => (
  <div className="as-h-outlook">
    <div className="as-h-outlook-hero">
      <div className="as-h-outlook-hero-main">
        <div className="as-h-outlook-label">今日剩余走势判断</div>
        <div className="as-h-outlook-summary">{todayOutlook.summary || '--'}</div>
        {todayOutlook.trend && (
          <div className="as-h-outlook-trend">走势节奏：{todayOutlook.trend}</div>
        )}
      </div>
      {todayOutlook.confidence != null && (
        <div className="as-confidence">
          <div className="as-confidence-num">{todayOutlook.confidence}<span>%</span></div>
          <div className="as-confidence-label">判断置信度</div>
          <div className="as-confidence-bar">
            <i style={{ width: `${todayOutlook.confidence}%` }} />
          </div>
        </div>
      )}
    </div>

    <div className="as-h-predict-grid two">
      <PredictCard label="资金净流入 / 净流出" block={todayOutlook.fundFlow} />
      <PredictCard label="放量 / 缩量" block={todayOutlook.volume} />
    </div>

    {todayOutlook.keyPoints?.length > 0 && (
      <div className="as-h-list-card">
        <div className="as-h-list-title"><ThunderboltOutlined /> 关键观察点</div>
        <ul>
          {todayOutlook.keyPoints.map((p, idx) => <li key={idx}>{p}</li>)}
        </ul>
      </div>
    )}

    {todayOutlook.risks?.length > 0 && (
      <div className="as-warnings">
        <div className="as-warnings-title"><WarningOutlined /> 风险提示</div>
        <ul>
          {todayOutlook.risks.map((w, idx) => <li key={idx}>{w}</li>)}
        </ul>
      </div>
    )}
  </div>
);

const TomorrowOutlookView = ({ tomorrowOutlook }) => (
  <div className="as-h-outlook">
    <div className="as-h-outlook-hero">
      <div className="as-h-outlook-hero-main">
        <div className="as-h-outlook-label">明日走势判断</div>
        <div className="as-h-outlook-summary">{tomorrowOutlook.summary || '--'}</div>
      </div>
      {tomorrowOutlook.confidence != null && (
        <div className="as-confidence">
          <div className="as-confidence-num">{tomorrowOutlook.confidence}<span>%</span></div>
          <div className="as-confidence-label">判断置信度</div>
          <div className="as-confidence-bar">
            <i style={{ width: `${tomorrowOutlook.confidence}%` }} />
          </div>
        </div>
      )}
    </div>

    <div className="as-h-predict-grid four">
      <PredictCard label="早上竞价" block={tomorrowOutlook.auction} />
      <PredictCard label="开盘前半小时" block={tomorrowOutlook.firstHalfHour} />
      <PredictCard label="明日情绪" block={tomorrowOutlook.sentiment} valueKey="main" />
      <PredictCard label="成交量" block={tomorrowOutlook.volume} />
    </div>

    {tomorrowOutlook.keyPoints?.length > 0 && (
      <div className="as-h-list-card">
        <div className="as-h-list-title"><ThunderboltOutlined /> 关键观察点</div>
        <ul>
          {tomorrowOutlook.keyPoints.map((p, idx) => <li key={idx}>{p}</li>)}
        </ul>
      </div>
    )}

    {tomorrowOutlook.watchSignals?.length > 0 && (
      <div className="as-section-block">
        <div className="as-sub-title"><RiseOutlined /> 观察信号</div>
        <div className="as-signal-list">
          {tomorrowOutlook.watchSignals.map((s, idx) => (
            <span className="as-signal-chip" key={idx}>{s}</span>
          ))}
        </div>
      </div>
    )}

    {tomorrowOutlook.risks?.length > 0 && (
      <div className="as-warnings">
        <div className="as-warnings-title"><WarningOutlined /> 风险提示</div>
        <ul>
          {tomorrowOutlook.risks.map((w, idx) => <li key={idx}>{w}</li>)}
        </ul>
      </div>
    )}
  </div>
);

const HistoryExplorer = forwardRef((_, ref) => {
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(false);
  const [rawText, setRawText] = useState('');
  const [parsed, setParsed] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [saving, setSaving] = useState(false);
  const [parseError, setParseError] = useState('');
  const [showSchema, setShowSchema] = useState(false);
  const [dayTline, setDayTline] = useState(null);
  const [dayTlineLoading, setDayTlineLoading] = useState(false);
  const [clickedDate, setClickedDate] = useState('');

  const loadContext = useCallback(async (showToast = false) => {
    setLoading(true);
    try {
      const res = await axios.get('/ai_strategy/history_context', { timeout: 60000 });
      if (res.data?.success && res.data.data) {
        setContext(res.data.data);
        if (showToast) toast.success('历史探查数据已刷新');
      } else {
        throw new Error(res.data?.message || '返回数据为空');
      }
    } catch (e) {
      console.error('加载历史探查数据失败:', e);
      toast.error(`加载历史探查数据失败：${e.message || '未知错误'}`);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadState = useCallback(async () => {
    try {
      const res = await axios.get('/ai_strategy/history_state');
      const result = res.data?.data?.result;
      if (result) {
        setRawText(result.raw || '');
        setParsed(result.parsed || null);
        setUpdatedAt(result.updatedAt || null);
      }
    } catch (e) {
      console.error('加载历史探查状态失败:', e);
    }
  }, []);

  useEffect(() => {
    loadContext();
    loadState();
  }, [loadContext, loadState]);

  const handleDownload = useCallback(async () => {
    try {
      const res = await axios.get('/ai_strategy/history_context', { timeout: 60000 });
      const ctx = res.data?.data;
      if (!ctx) throw new Error('市场数据为空');
      setContext(ctx);
      const text = buildHistoryPrompt(ctx);
      const now = new Date();
      const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}`;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `历史探查提示词_${ctx.date || 'data'}_${stamp}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(`已下载 txt 文件（约 ${Math.max(1, Math.round(text.length / 1024))} KB），发给 AI 提问后粘贴返回的 JSON`);
    } catch (e) {
      console.error('下载历史探查提示词失败:', e);
      toast.error(`下载失败：${e.message || '未知错误'}`);
    }
  }, []);

  useImperativeHandle(ref, () => ({
    refresh: () => loadContext(true),
    download: handleDownload,
  }), [loadContext, handleDownload]);

  const parseAndRender = async (text) => {
    setParseError('');
    const content = String(text ?? '');
    if (!content.trim()) {
      setParseError('请先粘贴 AI 返回的 JSON');
      return false;
    }
    let normalized;
    try {
      const obj = extractJsonFromText(content);
      normalized = normalizeHistoryResult(obj);
    } catch (e) {
      setParseError(e.message || 'JSON 解析失败');
      toast.error('JSON 解析失败，请检查粘贴内容');
      return false;
    }
    setParsed(normalized);
    setClickedDate('');
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const res = await axios.post('/ai_strategy/history_state', {
        result: { raw: content, parsed: normalized, updatedAt: nowIso },
      });
      setUpdatedAt(res.data?.data?.result?.updatedAt || nowIso);
      toast.success('解析成功，已渲染历史探查结果');
      return true;
    } catch (e) {
      console.error('保存历史探查结果失败:', e);
      toast.error('解析成功，但保存失败（刷新后可能丢失）');
      return true;
    } finally {
      setSaving(false);
    }
  };

  const handleParse = () => parseAndRender(rawText);

  const handleClear = async () => {
    setRawText('');
    setParsed(null);
    setClickedDate('');
    setParseError('');
    setUpdatedAt(null);
    try {
      await axios.post('/ai_strategy/history_state', { result: null });
      toast.success('已清空历史探查结果');
    } catch {
      toast.error('清空失败，请重试');
    }
  };

  const similarDate = parsed?.similarDay?.date || '';
  const activeDate = clickedDate || similarDate;
  const dayTlineReqRef = useRef(0);
  useEffect(() => {
    if (!activeDate) {
      setDayTline(null);
      setDayTlineLoading(false);
      return undefined;
    }
    const reqId = ++dayTlineReqRef.current;
    setDayTlineLoading(true);
    axios.get('/ai_strategy/history_tline', { params: { date: activeDate }, timeout: 30000 })
      .then((res) => {
        if (reqId !== dayTlineReqRef.current) return;
        setDayTline(res.data?.success ? res.data.data : null);
      })
      .catch(() => {
        if (reqId !== dayTlineReqRef.current) return;
        setDayTline(null);
      })
      .finally(() => {
        if (reqId === dayTlineReqRef.current) setDayTlineLoading(false);
      });
    return undefined;
  }, [activeDate]);

  const overview = context?.overview;
  const latestTech = overview?.latestTech;
  const latestFund = overview?.latestFund;
  const indices = overview?.indices || [];

  return (
    <div className="as-history">
      <div className="as-paste-card">
        <div className="as-paste-head">
          <div className="as-paste-title">
            <ThunderboltOutlined /> 粘贴 AI 返回的 JSON
            <span className="as-paste-title-sub">包含 similarDay（相似历史日） / todayOutlook（今日剩余走势） / tomorrowOutlook（明日走势），解析后一次渲染下方三个模块</span>
          </div>
          <div className="as-paste-head-right">
            {updatedAt && <span className="as-updated">上次解析 {formatTime(updatedAt)}</span>}
            <Button type="link" size="small" onClick={() => setShowSchema((v) => !v)}>
              {showSchema ? '收起 JSON 格式说明' : '查看 JSON 格式说明'}
            </Button>
          </div>
        </div>
        {showSchema && <pre className="as-schema">{HISTORY_JSON_SCHEMA_TEXT}</pre>}
        <TextArea
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder='把 AI 返回的 JSON 粘贴到这里（支持 ```json 代码块或前后带解释文字）...'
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
          <span className="as-paste-hint">点击右上角「下载提示词 + 数据」保存 txt 文件，发给 AI 提问后把返回的 JSON 粘贴到这里</span>
        </div>
      </div>

      {loading && !context ? (
        <div className="as-loading"><Spin size="large" tip="正在汇总历史探查数据（首次需读取 100 天分时缓存）..." /></div>
      ) : (
        <>
          {context && (
            <div className="as-overview">
              <div className="as-ov-card">
                <div className="as-ov-label">今日科技情绪指数</div>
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
                <div className="as-ov-label">今日大盘主力资金</div>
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
                  {indices.map((idx) => (
                    <div className="as-ov-index-row" key={idx.label}>
                      <span className="as-ov-index-name">{idx.label}</span>
                      <span className="as-ov-index-close">{idx.close ?? '--'}</span>
                      <span className={`as-ov-index-chg ${colorClassOf(idx.change)}`}>{fmtPct(idx.change)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <section className="as-module">
            <div className="as-module-head">
              <div className="as-module-index">01</div>
              <div className="as-module-titles">
                <div className="as-module-title">当下走势与历史最相似的一天</div>
                <div className="as-module-sub">综合 K 线走势、竞价与盘中分时走势、科技情绪变化规律、大盘成交量变化规律、资金流入流出变化规律匹配</div>
              </div>
              {parsed?.similarDay?.date && (
                <div className="as-module-phase-tag stalemate">{formatDateLabel(parsed.similarDay.date)}</div>
              )}
            </div>
            <div className="as-module-body">
              {parsed?.similarDay ? (
                <SimilarDayView
                  similarDay={parsed.similarDay}
                  context={context}
                  dayTline={dayTline}
                  dayTlineLoading={dayTlineLoading}
                  activeDate={activeDate}
                  onDateClick={setClickedDate}
                />
              ) : (
                <EmptyHint text="尚未解析相似历史日：点击右上角「下载提示词 + 数据」保存 txt，发给 AI 提问后把返回的 JSON 粘贴到上方输入框并点击「解析并渲染」" />
              )}
            </div>
          </section>

          <section className="as-module">
            <div className="as-module-head">
              <div className="as-module-index">02</div>
              <div className="as-module-titles">
                <div className="as-module-title">今日剩余走势预测</div>
                <div className="as-module-sub">根据历史走势规律预测今日剩余时段的资金净流入 / 净流出、放量 / 缩量</div>
              </div>
            </div>
            <div className="as-module-body">
              {parsed?.todayOutlook ? (
                <TodayOutlookView todayOutlook={parsed.todayOutlook} />
              ) : (
                <EmptyHint text="尚未解析今日剩余走势预测：与相似历史日共用同一份 JSON，解析一次即可同时渲染本模块" />
              )}
            </div>
          </section>

          <section className="as-module">
            <div className="as-module-head">
              <div className="as-module-index">03</div>
              <div className="as-module-titles">
                <div className="as-module-title">明日走势预测</div>
                <div className="as-module-sub">竞价高开 / 低开 · 开盘前半小时上冲 / 回落 · 情绪高潮 / 退潮 / 震荡 · 缩量 / 放量</div>
              </div>
            </div>
            <div className="as-module-body">
              {parsed?.tomorrowOutlook ? (
                <TomorrowOutlookView tomorrowOutlook={parsed.tomorrowOutlook} />
              ) : (
                <EmptyHint text="尚未解析明日走势预测：与相似历史日共用同一份 JSON，解析一次即可同时渲染本模块" />
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
});

HistoryExplorer.displayName = 'HistoryExplorer';

export default HistoryExplorer;
