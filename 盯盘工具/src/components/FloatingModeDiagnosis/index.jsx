// 右侧「模式诊断」悬浮窗（2026-12-26 用户新增，替代已隐藏的主升诊断悬浮窗）：
//   包含「板块高潮」「冰点反弹」两个入口，对应开盘实战页的两个模式：
//     1. 板块集体高潮5%（block_climax_snapshot）：重点板块高潮判定 + 5%-8% 区间选股
//     2. 冰点反弹-率先冲击5%（ice_rebound_snapshot）：情绪冰点门禁 + 率先冲击 5% 买入
//   点击后携带 refresh=1 请求后端：重新拉取全量数据并即时重算一次诊断（板块平均涨幅、
//   个股分时数据、科技情绪等全部现算，不等后台 15s/30s 定时 tick），然后打开弹窗展示
//   不满足的条件；若全部满足（当日已命中买点）则直接展示命中的个股。
import { useState, useEffect, useRef, memo } from 'react';
import { Modal, Button, Spin, Empty, Table, Tag } from 'antd';
import { ExperimentOutlined, ReloadOutlined } from '@ant-design/icons';
import axios from 'axios';
import './index.scss';

const fmtPct = (v, digits = 2) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}%`;
};
const changeColor = (v) => (Number(v) >= 0 ? '#dc2626' : '#16a34a');
// HHMM（如 950）→ '09:50'
const fmtMinute = (m) => {
  const n = Number(m);
  if (m == null || !Number.isFinite(n)) return '--';
  return `${String(Math.floor(n / 100)).padStart(2, '0')}:${String(n % 100).padStart(2, '0')}`;
};

// 冰点反弹：根据快照逐条推导「满足 / 未满足」条件（与开盘实战页汇总口径一致）
const buildIceConditions = (snap) => {
  if (!snap) return [];
  const list = [];
  if (snap.error) {
    list.push({ title: '诊断数据加载', passed: false, value: '--', reason: snap.error });
    return list;
  }
  const gates = snap.gates || {};
  const iceSeq = gates.iceSeq || {};
  list.push({
    title: '情绪门禁（满足其一：昨日情绪 ≤ -20 且近两日 < 20；近三日依次递减且昨日 < -20）',
    passed: snap.gateOpen === true,
    value: gates.prevTechEmotion != null ? `昨日科技情绪 ${Number(gates.prevTechEmotion).toFixed(2)}` : '--',
    reason: snap.gateOpen === true
      ? '情绪门禁已通过'
      : `${iceSeq.reason || '近三日情绪不满足冰点路径'}；近三日科技情绪 ${(iceSeq.seq || []).map((x) => `${x.date?.slice(4)} ${x.value != null ? Number(x.value).toFixed(2) : '--'}`).join(' / ')}`,
  });
  list.push({
    title: '候选池非空（置顶板块成分股 ∩ 当日自选股，剔除黑名单）',
    passed: (snap.poolSize ?? 0) > 0,
    value: `候选池 ${snap.poolSize ?? 0} 只`,
    reason: (snap.poolSize ?? 0) > 0 ? '' : '候选池为空（板块成分股与自选股无交集）',
  });
  const dayEvt = snap.dayEvent;
  const inBand = (snap.candidates || []).filter((c) => c.pct != null && c.pct >= 5 && c.pct <= 8);
  list.push({
    title: '个股率先冲击 +5%（触发涨幅 ≤ +8%、未涨停、总市值 ≥ 300 亿、触发时情绪 < 30、板块门禁）',
    passed: dayEvt != null,
    value: dayEvt
      ? `${dayEvt.name}（${dayEvt.code}）于 ${fmtMinute(dayEvt.event?.minute)} 冲击 ${fmtPct(dayEvt.event?.pct)}`
      : `当前涨幅 5%-8% 候选 ${inBand.length} 只`,
    reason: dayEvt ? '' : '等待候选池中个股盘中涨幅率先达到 +5%（命中即推送）',
  });
  return list;
};

// 板块集体高潮：根据快照逐条推导「满足 / 未满足」条件（与开盘实战页汇总口径一致）
const buildBcConditions = (snap) => {
  if (!snap) return [];
  const list = [];
  if (snap.error) {
    list.push({ title: '诊断数据加载', passed: false, value: '--', reason: snap.error });
    return list;
  }
  list.push({
    title: '竞价开盘门禁（9:30 科技情绪指数 < 30，≥ 30 当日不买）',
    passed: snap.techEmoGateBlocked !== true,
    value: snap.openTechEmotion != null ? `9:30 科技情绪 ${Number(snap.openTechEmotion).toFixed(2)}` : '--',
    reason: snap.techEmoGateBlocked === true ? `9:30 科技情绪指数 ${snap.openTechEmotion != null ? Number(snap.openTechEmotion).toFixed(2) : '--'} ≥ 30，当日跳过不买` : '',
  });
  list.push({
    title: '买点时段 10:30-14:30',
    passed: snap.inBuyWindow === true,
    value: snap.minute != null ? `当前诊断桶 ${fmtMinute(snap.minute)}` : '--',
    reason: snap.inBuyWindow === true ? '' : '当前不在买点时段（10:30-14:30），仅展示候选',
  });
  const blocks = snap.climaxBlocks || [];
  list.push({
    title: '重点板块达到集体高潮（有效个股 ≥5、涨幅>8% ≥2、涨幅>5% ≥4、涨幅>11% ≥1、板块均涨 ≥3%）',
    passed: blocks.length > 0,
    value: blocks.length > 0 ? blocks.map((b) => `${b.blockName} ${fmtPct(b.avgChange)}`).join('、') : '暂无',
    reason: blocks.length > 0 ? `${blocks.length} 个重点板块处于高潮` : '暂无重点板块达到高潮（判定与盯盘页重点板块一致）',
  });
  const bandCands = (snap.candidates || []).filter((c) => c.inClimax && !c.skipReason);
  list.push({
    title: '高潮板块内存在 5%-8% 区间候选（买板块内涨幅最大的中段个股）',
    passed: bandCands.length > 0,
    value: `区间候选 ${bandCands.length} 只`,
    reason: bandCands.length > 0 ? '' : '高潮板块内暂无 5%-8% 候选（或均已推送过）',
  });
  const dayEvt = snap.dayEvent;
  list.push({
    title: '个股命中买入（按 5 分钟桶分时价买入区间内涨幅最大个股，涨停买不进顺延下一档）',
    passed: dayEvt != null,
    value: dayEvt
      ? `${dayEvt.name}（${dayEvt.code}）${fmtMinute(dayEvt.event?.minute)} ${fmtPct(dayEvt.event?.pct)} · ${dayEvt.blockName || '--'}`
      : '等待高潮板块出现区间候选',
    reason: dayEvt ? '' : '尚未选出可买个股（5 分钟桶粒度判定）',
  });
  return list;
};

const FloatingModeDiagnosis = () => {
  const [pos, setPos] = useState({ x: window.innerWidth - 76, y: Math.round(window.innerHeight / 2 - 28 - 112) });
  const dragRef = useRef({ dragging: false, offsetX: 0, offsetY: 0 });
  const containerRef = useRef(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // 当前诊断模式：'ice_rebound'（冰点反弹-率先冲击5%）| 'block_climax'（板块集体高潮5%）
  const [mode, setMode] = useState('ice_rebound');
  const [snap, setSnap] = useState(null);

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

  // 即时诊断：携带 refresh=1，后端即时重算——情绪指数与个股/板块涨幅分时全部实时重新拉取现算，
  // 估值（总市值/历史日K）走缓存不重拉（2026-12-26 用户要求：估值可用缓存，涨幅/情绪必须实时）
  const runDiagnose = async (m) => {
    setMode(m);
    setModalOpen(true);
    setLoading(true);
    try {
      const api = m === 'ice_rebound' ? '/ice_rebound_snapshot' : '/block_climax_snapshot';
      const res = await axios.get(api, { params: { refresh: 1 }, timeout: 600000 });
      setSnap(res.data?.data || null);
    } catch (e) {
      console.error('模式诊断即时诊断失败:', e);
      setSnap({ error: e.message || '即时诊断请求失败' });
    } finally {
      setLoading(false);
    }
  };

  const isIce = mode === 'ice_rebound';
  const conditions = isIce ? buildIceConditions(snap) : buildBcConditions(snap);
  // 命中口径与开盘实战页一致：当日已选出买点个股（dayEvent）或当日已有推送记录（fired）
  const hit = !!(snap && !snap.error && ((snap.dayEvent != null) || (snap.fired || []).length > 0));
  const modalTitle = isIce ? '冰点反弹-率先冲击5% · 即时买点诊断' : '板块集体高潮5% · 即时买点诊断';
  const updatedAt = snap?.updatedAt;
  const dataDate = snap?.dataDate || snap?.date;

  const candidateColumns = isIce
    ? [
      { title: '股票', dataIndex: 'name', render: (name, row) => (
        <span>{name}<span style={{ marginLeft: 6, fontSize: 11, color: '#94a3b8' }}>{String(row.code || '').replace(/^(sh|sz|bj)/i, '')}</span></span>
      ) },
      { title: '当前涨幅', dataIndex: 'pct', width: 90, align: 'right', render: (v) => <span style={{ color: changeColor(v), fontWeight: 600 }}>{fmtPct(v)}</span> },
      { title: '触发时间', dataIndex: 'event', width: 90, align: 'center', render: (e) => fmtMinute(e?.minute) },
      { title: '触发涨幅', dataIndex: 'event', width: 90, align: 'right', render: (e) => (e?.pct != null ? <span style={{ color: changeColor(e.pct) }}>{fmtPct(e.pct)}</span> : '--') },
      { title: '总市值(亿)', dataIndex: 'stockCapYi', width: 96, align: 'right', render: (v) => (v != null ? Number(v).toFixed(0) : '--') },
      { title: '状态', dataIndex: 'isBuy', width: 92, render: (isBuy, row) => (isBuy
        ? <Tag color="red">命中买入</Tag>
        : (row.skipReason ? <Tag>{row.skipReason}</Tag> : <Tag>监控中</Tag>)) },
    ]
    : [
      { title: '股票', dataIndex: 'name', render: (name, row) => (
        <span>{name}<span style={{ marginLeft: 6, fontSize: 11, color: '#94a3b8' }}>{String(row.code || '').replace(/^(sh|sz|bj)/i, '')}</span></span>
      ) },
      { title: '所属板块', dataIndex: 'blockName', width: 110 },
      { title: '当前涨幅', dataIndex: 'pct', width: 90, align: 'right', render: (v) => <span style={{ color: changeColor(v), fontWeight: 600 }}>{fmtPct(v)}</span> },
      { title: '高潮中', dataIndex: 'inClimax', width: 80, align: 'center', render: (v) => (v ? <Tag color="red">高潮</Tag> : <Tag>否</Tag>) },
      { title: '状态', dataIndex: 'isBuy', width: 92, render: (isBuy, row) => (isBuy
        ? <Tag color="red">命中买入</Tag>
        : (row.skipReason ? <Tag>{row.skipReason}</Tag> : <Tag>监控中</Tag>)) },
    ];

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
        onCancel={() => setModalOpen(false)}
        width={680}
        centered
        footer={[
          <Button
            key="refresh"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => runDiagnose(mode)}
          >
            重新即时诊断
          </Button>,
          <Button key="close" type="primary" onClick={() => setModalOpen(false)}>关闭</Button>,
        ]}
      >
        {loading ? (
          <div className="fmd-loading">
            <Spin />
            <div>实时诊断中：情绪指数与个股/板块涨幅分时全部重新在线拉取后现算；估值（总市值/历史日K）走缓存不重拉（约需 1-3 分钟）…</div>
          </div>
        ) : !snap ? (
          <Empty description="暂无诊断数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <div className="fmd-body">
            <div className="fmd-meta">
              <span>数据日期 {dataDate || '--'}</span>
              <span>诊断时间 {updatedAt || '--'}</span>
              {snap.fallback === true && <Tag color="orange">非盘中 · 最近交易日展示数据</Tag>}
            </div>

            {/* 结论横幅：全部满足 → 命中个股；否则展示不满足的条件 */}
            {hit ? (
              <div className="fmd-verdict hit">
                ✅ 买点条件全部满足，命中个股：
                {snap.dayEvent && (
                  <span className="fmd-hit-stock">
                    {snap.dayEvent.name}（{snap.dayEvent.code}）
                    {' '}于 {fmtMinute(snap.dayEvent.event?.minute)} 按分时价
                    {' '}{snap.dayEvent.event?.px != null ? Number(snap.dayEvent.event.px).toFixed(2) : '--'} 元
                    {' '}（{fmtPct(snap.dayEvent.event?.pct)}）买入
                    {!isIce && snap.dayEvent.blockName ? ` · 所属高潮板块 ${snap.dayEvent.blockName}` : ''}
                    {isIce && snap.dayEvent.stockCapYi != null ? ` · 总市值 ${Number(snap.dayEvent.stockCapYi).toFixed(0)} 亿` : ''}
                  </span>
                )}
                {!snap.dayEvent && (snap.fired || []).length > 0 && (
                  <span className="fmd-hit-stock">今日已触发并推送（{(snap.fired || []).join('、')}），继续监控后续候选</span>
                )}
              </div>
            ) : (
              <div className="fmd-verdict miss">❌ 买点条件未全部满足，未满足项如下：</div>
            )}

            {/* 逐条条件：通过 / 未通过 + 数值与原因 */}
            {conditions.map((c, i) => (
              <div key={i} className={`fmd-check ${c.passed ? 'passed' : 'failed'}`}>
                <div className="fmd-check-head">
                  <span className="fmd-check-title">{c.title}</span>
                  <span className={`fmd-check-badge ${c.passed ? 'passed' : 'failed'}`}>{c.passed ? '已满足' : '未满足'}</span>
                </div>
                {(c.value || c.reason) && (
                  <div className="fmd-check-detail">
                    {c.value ? <b>{c.value}</b> : null}
                    {c.reason ? <span>{c.reason}</span> : null}
                  </div>
                )}
              </div>
            ))}

            {/* 命中时展示后端逐条判定明细（checks） */}
            {hit && (snap.checks || []).length > 0 && (
              <>
                <div className="fmd-section-title">后端逐条判定明细</div>
                {snap.checks.map((c) => (
                  <div key={c.id} className={`fmd-check ${c.passed ? 'passed' : 'failed'}`}>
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
              </>
            )}

            {/* 区间候选池（个股分时数据上下文） */}
            {(snap.candidates || []).length > 0 && (
              <>
                <div className="fmd-section-title">
                  {isIce ? '候选池（率先冲击 +5% 记录 / 当前 5%-8% 区间）' : '高潮板块 5%-8% 区间候选'}
                </div>
                <Table
                  size="small"
                  rowKey="code"
                  columns={candidateColumns}
                  dataSource={snap.candidates}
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
