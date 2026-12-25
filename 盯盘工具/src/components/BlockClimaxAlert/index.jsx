// 板块高潮全局弹窗
// 后端开盘 9:30-9:50 每分钟、9:50 之后每 5 分钟判定一次板块高潮（个股数 >= 5、涨幅 > 8% >= 2 只、涨幅 > 5% >= 4 只、涨幅 > 11% >= 1 只、平均涨幅 >= 3%），
// 当板块从「上一轮未高潮」变为「本轮高潮」时经 WS（type:'block_climax'）推送；
// 弹窗展示命中的板块名称与全部成分股（按涨幅从高到低排序）。
import { useCallback, useEffect, useState, memo } from 'react';
import { Modal, Button, Tag, Empty } from 'antd';
import { FireOutlined } from '@ant-design/icons';
import { subscribeBlockClimaxPush } from '../../utils/buyPointWs';
import StockKLineModal from '../StockKLineModal';

const fmtPct = (v) => {
  const num = Number(v);
  if (!Number.isFinite(num)) return '--';
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
};

const changeColor = (v) => (Number(v) >= 0 ? '#dc2626' : '#16a34a');

const BlockClimaxAlert = () => {
  const [visible, setVisible] = useState(false);
  const [blocks, setBlocks] = useState([]);
  const [time, setTime] = useState('');
  const [mock, setMock] = useState(false);
  const [klineVisible, setKlineVisible] = useState(false);
  const [klineStock, setKlineStock] = useState(null);

  const close = useCallback(() => setVisible(false), []);

  useEffect(() => {
    const unsubscribe = subscribeBlockClimaxPush((msg) => {
      if (!msg || msg.open !== true || !msg.data) return;
      const list = Array.isArray(msg.data.blocks) ? msg.data.blocks : [];
      if (list.length === 0) return;
      setBlocks(list);
      setTime(msg.data.time || '');
      setMock(!!msg.mock);
      setVisible(true);
    });
    return unsubscribe;
  }, []);

  return (
    <>
      <Modal
        open={visible}
        onCancel={close}
        width={680}
        centered
        footer={[
          <Button key="ok" type="primary" onClick={close}>我知道了</Button>,
        ]}
        title={(
          <span>
            <FireOutlined style={{ color: '#dc2626', marginRight: 8 }} />
            板块高潮提醒
            {time && <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 400, color: '#94a3b8' }}>{time}</span>}
            {mock && <Tag color="orange" style={{ marginLeft: 8 }}>调试触发</Tag>}
          </span>
        )}
      >
        {blocks.length === 0 ? (
          <Empty description="暂无板块高潮数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <div style={{ maxHeight: '64vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {blocks.map((block) => (
              <div
                key={block.blockName}
                style={{
                  border: '1px solid #fecaca',
                  borderRadius: 12,
                  overflow: 'hidden',
                  background: '#fff',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 14px',
                    background: 'linear-gradient(135deg, #fef2f2 0%, #fff7ed 100%)',
                    borderBottom: '1px solid #fee2e2',
                  }}
                >
                  <span style={{ fontWeight: 800, fontSize: 15, color: '#b91c1c' }}>{block.blockName}</span>
                  <span style={{ fontWeight: 800, fontSize: 14, color: changeColor(block.avgChange) }}>
                    {fmtPct(block.avgChange)}
                  </span>
                  <span style={{ marginLeft: 'auto', fontSize: 12, color: '#94a3b8' }}>
                    共 {block.stockCount ?? block.stocks?.length ?? 0} 只 · 涨幅&gt;8% {block.over8Count ?? 0} 只 · 涨幅&gt;5% {block.over5Count ?? 0} 只 · 涨幅&gt;11% {block.over11Count ?? 0} 只
                  </span>
                </div>
                <div style={{ padding: '4px 14px 8px' }}>
                  {(block.stocks || []).map((stock) => (
                    <div
                      key={stock.code || stock.name}
                      onClick={() => {
                        setKlineStock(stock);
                        setKlineVisible(true);
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = '#fef2f2'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '5px 4px',
                        fontSize: 13,
                        borderBottom: '1px solid #f8fafc',
                        cursor: 'pointer',
                        borderRadius: 4,
                      }}
                    >
                      <span style={{ flex: 1, minWidth: 0, color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {stock.name}
                      </span>
                      <span style={{ width: 90, color: '#94a3b8', fontSize: 12, flexShrink: 0 }}>{stock.code}</span>
                      <span style={{ width: 76, textAlign: 'right', fontWeight: 700, color: changeColor(stock.change), flexShrink: 0 }}>
                        {fmtPct(stock.change)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <StockKLineModal
        visible={klineVisible}
        onCancel={() => setKlineVisible(false)}
        code={klineStock?.code}
        stockInfo={{ name: klineStock?.name, change: klineStock?.change }}
        zIndex={1100}
      />
    </>
  );
};

export default memo(BlockClimaxAlert);
