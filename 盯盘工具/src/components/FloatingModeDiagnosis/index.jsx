// 右侧「模式诊断」悬浮窗（2026-12-26 用户新增，替代已隐藏的主升诊断悬浮窗）：
//   包含「板块高潮」「冰点反弹」两个入口，对应开盘实战页的两个模式：
//     1. 板块集体高潮5%（回测策略 block_climax_5）
//     2. 冰点反弹-率先冲击5%（回测策略 ice_rebound_first_hit_5）
//   2026-12-26 用户改：点击后不再走独立的实时快照重算接口，而是直接复用训练营买卖点回测引擎——
//   POST /training_camp/backtest（startDate = endDate = 最近一个有数据的交易日，force + noCache）做
//   「当日实时回测」：周末/节假日自动回退到最近交易日（/training_camp/dates 最新日期）；交易日盘中按
//   当日实时分时数据现算（今天已在可用日期内，分时盘中不走缓存），
//   保证悬浮窗给出的买入股票与训练营回测完全对齐（同引擎、同代码路径、同口径）。
//   noCache：盘中半日快照不读写回测缓存，避免污染 BacktestDrawer 的常规缓存结果。
//   展示：当日买入（已卖出交易 + 持仓中）→ 命中；否则展示引擎结果信息（无回测数据 / 未触发买入）。
import { useState, useEffect, useRef, memo } from 'react';
import { Modal, Button, Spin, Empty, Table, Tag } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import './index.scss';

// 诊断模式 → 回测策略 id（与训练营买卖点回测完全同一个策略）
const STRATEGY_BY_MODE = {
  ice_rebound: 'ice_rebound_first_hit_5',
  block_climax: 'block_climax_5',
};

const fmtPct = (v, digits = 2) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}%`;
};
const changeColor = (v) => (Number(v) >= 0 ? '#dc2626' : '#16a34a');
const stripCode = (code) => String(code || '').replace(/^(sh|sz|bj)/i, '');

const FloatingModeDiagnosis = () => {
  const [pos, setPos] = useState({ x: window.innerWidth - 76, y: Math.round(window.innerHeight / 2 - 28 - 112) });
  const dragRef = useRef({ dragging: false, offsetX: 0, offsetY: 0 });
  const containerRef = useRef(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // 当前诊断模式：'ice_rebound'（冰点反弹-率先冲击5%）| 'block_climax'（板块集体高潮5%）
  const [mode, setMode] = useState('ice_rebound');
  const [result, setResult] = useState(null);      // 回测引擎返回的当日回测结果
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null);  // { current, total, date, status }
  const [elapsedSec, setElapsedSec] = useState(null);
  const [runDate, setRunDate] = useState(null);    // 实际回测的日期（周末/节假日自动回退到最近交易日）
  const pollRef = useRef(null);

  // 拖拽：仅标题区域可拖动，避免影响按钮点击
  useEffect(() => {
    const handleMove = (e) => {
      if (!dragRef.current.dragging || !containerRef.current) return;
      const x = e.clientX - dragRef.current.offsetX;
      const y = e.clientY - dragRef.current.offsetY;
      const newX = Math.max(0, Math.min(x, window.innerWidth - 76));
      const newY = Math.max(0, Math.min(y, window.innerHeight - 120));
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
      offsetX: e.clientX - pos.x,
      offsetY: e.clientY - pos.y,
    };
    document.body.style.userSelect = 'none';
  };

  const stopPolling = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };
  // 组件卸载时停止轮询
  useEffect(() => () => stopPolling(), []);

  const startPolling = (taskId) => {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const r = await axios.get(`/training_camp/backtest/status/${taskId}`);
        const s = r.data;
        if (s.elapsedSec != null) setElapsedSec(s.elapsedSec);
        if (s.status === 'running') {
          setProgress(s.progress || null);
        } else {
          stopPolling();
          setLoading(false);
          if (s.status === 'done' && s.result) {
            setResult(s.result);
          } else if (s.status === 'error') {
            setError(s.error || '当日回测失败');
          } else {
            setError('任务状态异常');
          }
        }
      } catch {
        // 忽略单次轮询失败，继续等待
      }
    }, 2000);
  };

  // 当日实时回测：直接复用训练营买卖点回测引擎；
  // 回测日期取「最近一个有数据的交易日」——周末/节假日 /training_camp/dates 的最新日期即上一交易日，
  // 拉取失败时退回今天（2026-12-26 用户要求：节假日/周末改为最近交易日实时回测）；
  // noCache=1（2026-12-26 新增）：盘中半日快照不读写回测缓存，避免污染常规回测结果
  const runDiagnose = async (m) => {
    stopPolling();
    setMode(m);
    setModalOpen(true);
    setLoading(true);
    setResult(null);
    setError(null);
    setProgress(null);
    setElapsedSec(null);
    setRunDate(null);
    let startDate = dayjs().format('YYYYMMDD');
    try {
      const dr = await axios.get('/training_camp/dates');
      const list = Array.isArray(dr.data) ? dr.data : [];
      if (list.length > 0 && /^\d{8}$/.test(String(list[0]))) startDate = String(list[0]);
    } catch { /* 可用日期拉取失败时退回今天 */ }
    setRunDate(startDate);
    try {
      const r = await axios.post('/training_camp/backtest', {
        startDate,
        endDate: startDate,
        strategy: STRATEGY_BY_MODE[m],
        force: true,
        noCache: true,
      });
      if (r.data?.success && r.data.taskId) {
        startPolling(r.data.taskId);
      } else if (r.data?.success && r.data.result) {
        setResult(r.data.result);
        setLoading(false);
      } else {
        setError(r.data?.message || '创建当日回测任务失败');
        setLoading(false);
      }
    } catch (e) {
      console.error('模式诊断当日回测失败:', e);
      setError(e.message || '当日回测请求失败，请检查后端服务');
      setLoading(false);
    }
  };

  const isIce = mode === 'ice_rebound';
  const runDateNum = runDate || dayjs().format('YYYYMMDD');
  const runDateDisplay = `${runDateNum.slice(0, 4)}-${runDateNum.slice(4, 6)}-${runDateNum.slice(6, 8)}`;

  // 当日买入 = 已完结交易（回测日期买入且已卖出）+ 持仓中（回测日期买入尚未卖出）
  const resultFailed = result && result.success === false;
  const todayTrades = (result?.trades || []).filter((t) => String(t.buyDate) === runDateNum);
  const holdingToday = (result?.currentHoldings || []).find((h) => String(h.buyDate) === runDateNum) || null;
  const hit = result?.success === true && (todayTrades.length > 0 || holdingToday != null);
  // 命中时展示引擎的逐条买点判定明细（buyChecks，与训练营回测「买入条件明细」同源）
  const buyChecks = (todayTrades[0] || holdingToday)?.buyChecks || [];
  const buyReason = (todayTrades[0] || holdingToday)?.buyReason || '';
  const skippedMsgs = (result?.skippedDates || []).map((s) => `${s.date || runDateDisplay}：${s.message || ''}`).filter(Boolean);

  // 交易表数据：已完结交易 + 当日持仓
  const tradeRows = [
    ...todayTrades.map((t) => ({ ...t, key: `t${t.seq ?? t.code}`, _holding: false })),
    ...(holdingToday ? [{ ...holdingToday, key: `h${holdingToday.code}`, _holding: true }] : []),
  ];

  const tradeColumns = [
    { title: '股票', dataIndex: 'stockName', render: (name, row) => (
      <span>{name}<span style={{ marginLeft: 6, fontSize: 11, color: '#94a3b8' }}>{stripCode(row.code)}</span></span>
    ) },
    { title: '买入时间', dataIndex: 'buyTime', width: 84, align: 'center' },
    { title: '买入价', dataIndex: 'buyPrice', width: 84, align: 'right', render: (v) => (v != null ? Number(v).toFixed(2) : '--') },
    { title: '买入涨幅', dataIndex: 'buyChange', width: 90, align: 'right', render: (v) => <span style={{ color: changeColor(v), fontWeight: 600 }}>{fmtPct(v)}</span> },
    { title: '卖出时间', dataIndex: 'sellTime', width: 84, align: 'center', render: (v, row) => (row._holding ? '--' : (v || '--')) },
    { title: '卖出价', dataIndex: 'sellPrice', width: 84, align: 'right', render: (v, row) => (row._holding ? '--' : (v != null ? Number(v).toFixed(2) : '--')) },
    { title: '收益率', dataIndex: 'returnRate', width: 90, align: 'right', render: (v, row) => (
      row._holding
        ? (row.buyReturn != null ? <span style={{ color: changeColor(row.buyReturn), fontWeight: 600 }}>{fmtPct(row.buyReturn)}<span style={{ fontSize: 11, color: '#94a3b8' }}>(浮动)</span></span> : '--')
        : (v != null ? <span style={{ color: changeColor(v), fontWeight: 600 }}>{fmtPct(v)}</span> : '--')
    ) },
    { title: '状态', dataIndex: '_holding', width: 84, render: (_holding, row) => (_holding
      ? <Tag color="red">持仓中</Tag>
      : <Tag color="green">已卖出</Tag>) },
  ];

  const modalTitle = isIce ? '冰点反弹-率先冲击5% · 当日实时回测' : '板块集体高潮5% · 当日实时回测';
  const strategyName = result?.strategy?.name || (isIce ? '冰点反弹-率先冲击5%' : '板块集体高潮5%');

  return (
    <>
      <div
        ref={containerRef}
        className="floating-mode-diagnosis"
        style={{ left: pos.x, top: pos.y }}
      >
        <div className="fmd-header" onMouseDown={handleMouseDown} title="点击打开模式诊断，按住可拖动">
          <span className="fmd-header-text">模式诊断</span>
        </div>
        <div className="fmd-action fmd-action--bc" onClick={() => runDiagnose('block_climax')}>板块高潮</div>
        <div className="fmd-action fmd-action--ice" onClick={() => runDiagnose('ice_rebound')}>冰点反弹</div>
      </div>

      <Modal
        title={modalTitle}
        open={modalOpen}
        onCancel={() => { setModalOpen(false); stopPolling(); }}
        width={680}
        centered
        footer={[
          <Button
            key="refresh"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => runDiagnose(mode)}
          >
            重新回测
          </Button>,
          <Button key="close" type="primary" onClick={() => { setModalOpen(false); stopPolling(); }}>关闭</Button>,
        ]}
      >
        {loading ? (
          <div className="fmd-loading">
            <Spin />
            <div>
              当日实时回测中：复用训练营买卖点回测引擎（{strategyName}），按当日实时分时数据现算，
              保证与回测买入完全对齐（约需 1-3 分钟）…
              {progress && progress.total > 0 && (
                <div style={{ marginTop: 6, color: '#64748b' }}>
                  进度 {progress.current}/{progress.total} {progress.date || ''} {progress.status || ''}
                </div>
              )}
            </div>
          </div>
        ) : !result ? (
          <Empty description={error || '暂无诊断数据'} image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <div className="fmd-body">
            <div className="fmd-meta">
              <span>策略 {strategyName}</span>
              <span>数据日期 {runDateDisplay}{runDateNum !== dayjs().format('YYYYMMDD') ? '（最近交易日）' : ''}</span>
              {elapsedSec != null && <span>耗时 {elapsedSec}s</span>}
            </div>

            {resultFailed ? (
              <div className="fmd-verdict miss">❌ 当日回测未执行：{result.message || '未知错误'}</div>
            ) : hit ? (
              <div className="fmd-verdict hit">
                ✅ 回测引擎当日已买入：
                {[
                  ...todayTrades,
                  ...(holdingToday ? [holdingToday] : []),
                ].map((t, i) => (
                  <span key={`${t.code}-${i}`} className="fmd-hit-stock">
                    {t.stockName}（{t.code}）于 {t.buyTime || '--'} 按分时价
                    {' '}{t.buyPrice != null ? Number(t.buyPrice).toFixed(2) : '--'} 元
                    {' '}（{fmtPct(t.buyChange)}）买入
                    {t._holding || t.sellDate == null ? '' : ` · 已于 ${t.sellTime || '--'} 卖出（${fmtPct(t.returnRate)}）`}
                    {!t.sellDate && '; 持仓中'}
                  </span>
                ))}
              </div>
            ) : (
              <div className="fmd-verdict miss">
                ❌ 回测引擎当日未触发买入
                {skippedMsgs.length > 0 ? `：${skippedMsgs.join('；')}` : '（买点条件未满足，或候选均被门禁/顺延过滤）'}
              </div>
            )}

            {/* 命中时展示引擎逐条买点判定明细（与训练营回测「买入条件明细」同源） */}
            {hit && buyChecks.length > 0 && (
              <>
                <div className="fmd-section-title">引擎逐条判定明细（与训练营回测同源）</div>
                {buyChecks.map((c) => (
                  <div key={c.id || c.title} className={`fmd-check ${c.passed ? 'passed' : 'failed'}`}>
                    <div className="fmd-check-head">
                      <span className="fmd-check-title">{c.title}</span>
                      <span className={`fmd-check-badge ${c.passed ? 'passed' : 'failed'}`}>{c.passed ? '通过' : '未通过'}</span>
                    </div>
                    {(c.value || c.reason) && (
                      <div className="fmd-check-detail">
                        {c.value ? <b>{c.value}</b> : null}
                        {c.reason ? <span>{c.reason}</span> : null}
                      </div>
                    )}
                  </div>
                ))}
                {buyReason && (
                  <div className="fmd-check-detail" style={{ marginTop: 8 }}>
                    <b>买入说明：</b>
                    <span>{buyReason}</span>
                  </div>
                )}
              </>
            )}

            {/* 当日交易明细（已完结 + 持仓中） */}
            {tradeRows.length > 0 && (
              <>
                <div className="fmd-section-title">当日交易明细</div>
                <Table
                  size="small"
                  columns={tradeColumns}
                  dataSource={tradeRows}
                  pagination={false}
                  scroll={{ y: 240 }}
                />
              </>
            )}
          </div>
        )}
      </Modal>
    </>
  );
};

export default memo(FloatingModeDiagnosis);
