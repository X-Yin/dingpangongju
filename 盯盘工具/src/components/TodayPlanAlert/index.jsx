// 每日看盘计划全局弹窗
// 后端读取 todayplan.js，在计划日期交易日固定时间点（如竞价 09:26 / 10:00 / 11:30）
// 按双创指数与半导体/光通信实时行情判定「符合预期 / 不符合预期 / 需观察」，
// 经 WS（type:'today_plan_alert'）推送；本组件收到 open:true 即弹出全局弹窗。
import { useCallback, useEffect, useState, memo } from 'react';
import { Modal, Button, Tag } from 'antd';
import { CompassOutlined, CheckCircleFilled, CloseCircleFilled, ExclamationCircleFilled } from '@ant-design/icons';
import { subscribeTodayPlanAlertPush } from '../../utils/buyPointWs';

const fmtPct = (v) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
};

const changeColor = (v) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '#64748b';
  return num >= 0 ? '#dc2626' : '#16a34a';
};

const VERDICT_THEME = {
  match: { color: '#15803d', bg: 'linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%)', border: '#86efac', icon: <CheckCircleFilled /> },
  mismatch: { color: '#b91c1c', bg: 'linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%)', border: '#fca5a5', icon: <CloseCircleFilled /> },
  watch: { color: '#b45309', bg: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)', border: '#fcd34d', icon: <ExclamationCircleFilled /> },
};

const TodayPlanAlert = () => {
  const [visible, setVisible] = useState(false);
  const [data, setData] = useState(null);

  const close = useCallback(() => setVisible(false), []);

  useEffect(() => {
    const unsubscribe = subscribeTodayPlanAlertPush((msg) => {
      if (!msg || msg.open !== true || !msg.data) return;
      setData(msg.data);
      setVisible(true);
    });
    return unsubscribe;
  }, []);

  const theme = VERDICT_THEME[data?.verdict] || VERDICT_THEME.watch;
  const indexes = data?.metrics?.indexes || [];
  const blocks = data?.metrics?.blocks || [];

  return (
    <Modal
      open={visible}
      onCancel={close}
      width={720}
      centered
      footer={[
        <Button key="ok" type="primary" onClick={close}>我知道了</Button>,
      ]}
      title={(
        <span>
          <CompassOutlined style={{ color: '#7c3aed', marginRight: 8 }} />
          看盘计划提醒
          {data?.checkpointTitle && (
            <span style={{ marginLeft: 8, fontSize: 13, fontWeight: 600 }}>· {data.checkpointTitle}</span>
          )}
          {data?.checkpointTime && (
            <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 400, color: '#94a3b8' }}>{data.checkpointTime}</span>
          )}
          {data?.mock && <Tag color="orange" style={{ marginLeft: 8 }}>调试触发</Tag>}
        </span>
      )}
    >
      {!data ? null : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 判定结论 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              padding: '14px 16px',
              borderRadius: 12,
              border: `1px solid ${theme.border}`,
              background: theme.bg,
              color: theme.color,
            }}
          >
            <span style={{ fontSize: 22, lineHeight: 1.2 }}>{theme.icon}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 18, fontWeight: 800 }}>{data.verdictLabel || '需观察'}</span>
                {data.planTitle && (
                  <span style={{ fontSize: 12, fontWeight: 400, color: '#64748b' }}>{data.planTitle}</span>
                )}
              </div>
              <div style={{ marginTop: 4, fontSize: 14, fontWeight: 600, lineHeight: 1.6 }}>{data.headline}</div>
              {data.cycle?.summary && (
                <div style={{ marginTop: 4, fontSize: 12, color: '#64748b', lineHeight: 1.6 }}>{data.cycle.summary}</div>
              )}
            </div>
          </div>

          {/* 关键行情 */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
            {indexes.map((item) => (
              <div key={item.code} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 12px', background: '#fff' }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>{item.name}</div>
                <div style={{ fontSize: 20, fontWeight: 800, color: changeColor(item.change) }}>{fmtPct(item.change)}</div>
                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                  {item.high != null ? `日内高点 ${fmtPct(item.high)} · 回落 ${Number(item.pullback ?? 0).toFixed(2)} 点` : '竞价/盘前'}
                </div>
              </div>
            ))}
            {blocks.map((item) => (
              <div key={item.blockName} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 12px', background: '#fff' }}>
                <div style={{ fontSize: 12, color: '#64748b' }}>{item.blockName}</div>
                <div style={{ fontSize: 20, fontWeight: 800, color: changeColor(item.avgChange) }}>{fmtPct(item.avgChange)}</div>
                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>板块平均涨幅</div>
              </div>
            ))}
          </div>

          {/* 判定依据 */}
          {Array.isArray(data.reasons) && data.reasons.length > 0 && (
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#334155', marginBottom: 6 }}>判定依据</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {data.reasons.map((r, idx) => (
                  <div key={idx} style={{ fontSize: 12, color: '#475569', lineHeight: 1.6 }}>· {r}</div>
                ))}
              </div>
            </div>
          )}

          {/* 操作建议 */}
          {data.advice && (
            <div style={{ padding: '10px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#334155', marginBottom: 4 }}>操作提示</div>
              <div style={{ fontSize: 13, color: '#334155', lineHeight: 1.7 }}>{data.advice}</div>
            </div>
          )}

          {/* 计划原文 */}
          {data.rawText && (
            <details>
              <summary style={{ cursor: 'pointer', fontSize: 12, color: '#64748b', userSelect: 'none' }}>查看计划原文</summary>
              <div
                style={{
                  marginTop: 8,
                  padding: '10px 12px',
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                  fontSize: 12,
                  color: '#475569',
                  lineHeight: 1.8,
                  whiteSpace: 'pre-wrap',
                  maxHeight: 180,
                  overflowY: 'auto',
                }}
              >
                {data.rawText}
              </div>
            </details>
          )}

          {data.triggeredAt && (
            <div style={{ fontSize: 11, color: '#94a3b8', textAlign: 'right' }}>判定时间：{data.triggeredAt}</div>
          )}
        </div>
      )}
    </Modal>
  );
};

export default memo(TodayPlanAlert);
