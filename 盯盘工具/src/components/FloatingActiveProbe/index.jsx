// 右侧「主动」悬浮窗
// 两个入口：
//   1. 板块主动：按大盘放量急拉同口径实时重算全部一级板块（与 key_blocks 页面板块列表一致），展示当前平均涨幅与近 1 分钟涨幅变化
//   2. 个股主动：全量自选股强势榜，强势分 = 竞价涨幅 × 0.4 + 开盘前两分钟涨幅 × 0.6
import { useState, useEffect, useRef, useCallback, memo } from 'react';
import { Modal, Button, Table, Spin, Empty, Typography, Switch, Popover } from 'antd';
import {
  RiseOutlined, ReloadOutlined, FireOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import { SURGE_TARGET_BLOCKS } from '../../constant';
import StockKLineModal from '../StockKLineModal';
import './index.scss';

const { Text } = Typography;

const BLOCK_REFRESH_INTERVAL = 60 * 1000; // 板块弹窗打开期间每 1 分钟刷新，对应「近 1 分钟变化」

const fmtPct = (v, digits = 2) => {
  const num = Number(v);
  if (v == null || !Number.isFinite(num)) return '--';
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}%`;
};
const changeColor = (v) => (Number(v) >= 0 ? '#dc2626' : '#16a34a');
// 数值排序：缺失值始终排在末尾（antd 对 descend 会取反，这里按方向返回保证升降序都排最后）
const numericSorter = (key) => (a, b, sortOrder) => {
  const avRaw = a?.[key];
  const bvRaw = b?.[key];
  const av = Number(avRaw);
  const bv = Number(bvRaw);
  const aOk = avRaw != null && Number.isFinite(av);
  const bOk = bvRaw != null && Number.isFinite(bv);
  if (!aOk && !bOk) return 0;
  const missingFirst = sortOrder === 'descend' ? -1 : 1;
  if (!aOk) return missingFirst;
  if (!bOk) return -missingFirst;
  return av - bv;
};
const fmtDate = (dateNum) => {
  const str = String(dateNum || '');
  if (!/^\d{8}$/.test(str)) return str || '--';
  return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
};

const FloatingActiveProbe = () => {
  const [pos, setPos] = useState({ x: window.innerWidth - 76, y: Math.round(window.innerHeight / 2 - 28 + 82) });
  const dragRef = useRef({ dragging: false, offsetX: 0, offsetY: 0 });
  const containerRef = useRef(null);

  const [blockModalOpen, setBlockModalOpen] = useState(false);
  const [blockLoading, setBlockLoading] = useState(false);
  const [blocks, setBlocks] = useState([]);
  const [blockHistoryTime, setBlockHistoryTime] = useState(null);
  const [blockUpdated, setBlockUpdated] = useState(null);
  // 重点监控板块开关：打开后只看 20 个急拉板块，关闭时看全部一级板块
  const [focusMode, setFocusMode] = useState(false);

  const [stockModalOpen, setStockModalOpen] = useState(false);
  const [stockLoading, setStockLoading] = useState(false);
  const [stocks, setStocks] = useState([]);
  const [stockDate, setStockDate] = useState(null);
  const [stockUpdated, setStockUpdated] = useState(null);
  // 只看重点股：默认打开，仅展示全量自选股中被标记为重点的个股
  const [onlyImportant, setOnlyImportant] = useState(true);
  const [klineVisible, setKlineVisible] = useState(false);
  const [klineStock, setKlineStock] = useState(null);

  // 拖拽：仅标题区域可拖动，避免影响按钮点击
  useEffect(() => {
    const handleMove = (e) => {
      if (!dragRef.current.dragging || !containerRef.current) return;
      const x = e.clientX - dragRef.current.offsetX;
      const y = e.clientY - dragRef.current.offsetY;
      const newX = Math.max(0, Math.min(x, window.innerWidth - 76));
      const newY = Math.max(0, Math.min(y, window.innerHeight - 90));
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

  // onlyFocus=true 时仅监控 20 个急拉板块，否则监控 /block 返回的全部一级板块
  const fetchBlocks = useCallback(async (onlyFocus = focusMode) => {
    setBlockLoading(true);
    try {
      let names;
      if (onlyFocus) {
        names = SURGE_TARGET_BLOCKS;
      } else {
        // 监控范围 = /block 返回的全部一级板块（与 key_blocks 页面一致，含粮食、医药等）
        const allRes = await axios.get(`/block`, { timeout: 60000 });
        names = (Array.isArray(allRes.data) ? allRes.data : [])
          .map((block) => block?.blockName)
          .filter((name) => typeof name === 'string' && name.trim())
          .map((name) => name.trim());
      }
      if (names.length === 0) {
        setBlocks([]);
        setBlockHistoryTime(null);
        setBlockUpdated(new Date());
        return;
      }
      // 去重后交给大盘急拉同一套实时重算逻辑
      const uniqueNames = Array.from(new Set(names));
      const res = await axios.get(`/api/key_blocks_realtime`, {
        params: { names: uniqueNames.join(',') },
        timeout: 120000,
      });
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      setBlocks(list);
      setBlockHistoryTime(res.data?.historyTime || null);
      setBlockUpdated(new Date());
    } catch (e) {
      console.error('获取重点板块实时涨幅失败:', e.message);
    } finally {
      setBlockLoading(false);
    }
  }, [focusMode]);

  const fetchStocks = useCallback(async (refresh = false) => {
    setStockLoading(true);
    try {
      // 榜单接口与自选股全量数据并行请求：后者用于补全「重点股」标记，避免接口缓存不同步
      const [res, allRes] = await Promise.all([
        axios.get(`/api/active_stock_ranking`, {
          params: refresh ? { refresh: 1 } : {},
          timeout: 180000,
        }),
        axios.get(`/get_all_stock_data`, { timeout: 30000 }).catch(() => null),
      ]);
      const importantMap = new Map(
        (Array.isArray(allRes?.data) ? allRes.data : []).map((item) => [item.code, !!item.isImportant])
      );
      const items = (Array.isArray(res.data?.items) ? res.data.items : []).map((item) => ({
        ...item,
        isImportant: item.isImportant === undefined ? !!importantMap.get(item.code) : item.isImportant,
      }));
      setStocks(items);
      setStockDate(res.data?.date || null);
      setStockUpdated(new Date());
    } catch (e) {
      console.error('获取个股主动强势榜失败:', e.message);
    } finally {
      setStockLoading(false);
    }
  }, []);

  const openBlockModal = () => {
    setBlockModalOpen(true);
    fetchBlocks();
  };

  // 切换「重点监控板块」：打开后只看 20 个急拉板块，关闭看全部一级板块，立即重新拉取
  const handleToggleFocus = (checked) => {
    setFocusMode(checked);
    fetchBlocks(checked);
  };

  const openStockModal = () => {
    setStockModalOpen(true);
    fetchStocks();
  };

  // 板块弹窗打开期间每分钟刷新一次（近 1 分钟变化依赖后端分时记录滚动）
  useEffect(() => {
    if (!blockModalOpen) return undefined;
    const timer = setInterval(() => fetchBlocks(), BLOCK_REFRESH_INTERVAL);
    return () => clearInterval(timer);
  }, [blockModalOpen, fetchBlocks]);

  // 默认按近 1 分钟变化从高到低（表格内也可切换为按当前涨幅排序）
  const blockRows = [...blocks].sort((a, b) => {
    const av = a?.delta1m != null && Number.isFinite(Number(a.delta1m)) ? Number(a.delta1m) : -Infinity;
    const bv = b?.delta1m != null && Number.isFinite(Number(b.delta1m)) ? Number(b.delta1m) : -Infinity;
    return bv - av;
  });

  const blockColumns = [
    {
      title: '板块',
      dataIndex: 'blockName',
      render: (name, row) => {
        const stockList = Array.isArray(row.stocks) ? row.stocks : [];
        return (
          <Popover
            trigger="hover"
            placement="right"
            mouseEnterDelay={0.2}
            mouseLeaveDelay={0.1}
            overlayClassName="block-stock-popover"
            title={(
              <span style={{ fontSize: 13, fontWeight: 600 }}>
                {name} · 成分股涨跌幅（{row.stockCount ?? stockList.length} 只）
              </span>
            )}
            content={stockList.length === 0 ? (
              <div style={{ color: '#94a3b8', fontSize: 12 }}>暂无成分股数据</div>
            ) : (
              <div className="block-stock-list">
                {stockList.map((stock, index) => (
                  <div
                    className="block-stock-item clickable"
                    key={stock.code || index}
                    onClick={(e) => {
                      e.stopPropagation();
                      // 点击悬浮列表中的股票 → 打开通用 K 线弹窗
                      setKlineStock({ code: stock.code, stockName: stock.name, change: stock.change });
                      setKlineVisible(true);
                    }}
                  >
                    <span className="block-stock-name">{stock.name}</span>
                    <span className={`block-stock-change ${stock.change == null ? '' : Number(stock.change) >= 0 ? 'up' : 'down'}`}>
                      {fmtPct(stock.change)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          >
            <span className="fap-block-name">
              {name}
              <span className="fap-block-count">{row.stockCount ?? stockList.length} 只</span>
            </span>
          </Popover>
        );
      },
    },
    {
      title: '当前涨幅',
      dataIndex: 'avgChange',
      width: 100,
      align: 'right',
      sorter: numericSorter('avgChange'),
      render: (v) => <span style={{ fontWeight: 700, color: changeColor(v) }}>{fmtPct(v)}</span>,
    },
    {
      title: '近 1 分钟变化',
      dataIndex: 'delta1m',
      width: 118,
      align: 'right',
      sorter: numericSorter('delta1m'),
      defaultSortOrder: 'descend',
      render: (v) => <span style={{ fontWeight: 700, color: changeColor(v) }}>{fmtPct(v)}</span>,
    },
  ];

  const stockColumns = [
    {
      title: '排名',
      width: 56,
      align: 'center',
      render: (_, __, index) => (
        <span className={`fap-rank ${index < 3 ? 'is-top' : ''}`}>{index + 1}</span>
      ),
    },
    {
      title: '股票',
      dataIndex: 'stockName',
      render: (name, row) => (
        <span className="fap-stock-name">
          {name}
          <span className="fap-stock-code">{String(row.code || '').replace(/^(sh|sz|bj)/i, '')}</span>
        </span>
      ),
    },
    {
      title: '强势分',
      dataIndex: 'strength',
      width: 90,
      align: 'right',
      render: (v) => (
        <span style={{ fontWeight: 800, color: '#7c3aed' }}>{v == null ? '--' : Number(v).toFixed(2)}</span>
      ),
    },
    {
      title: '当前涨幅',
      dataIndex: 'change',
      width: 96,
      align: 'right',
      render: (v) => <span style={{ fontWeight: 600, color: changeColor(v) }}>{fmtPct(v)}</span>,
    },
    {
      title: '竞价涨幅',
      dataIndex: 'auctionChange',
      width: 96,
      align: 'right',
      render: (v) => <span style={{ fontWeight: 600, color: changeColor(v) }}>{fmtPct(v)}</span>,
    },
    {
      title: '9:32 拉升',
      dataIndex: 'surge932',
      width: 100,
      align: 'right',
      render: (v) => <span style={{ fontWeight: 600, color: changeColor(v) }}>{fmtPct(v)}</span>,
    },
  ];

  // 「只看重点股」过滤后的榜单数据
  const stockRows = onlyImportant ? stocks.filter((item) => item.isImportant) : stocks;

  return (
    <>
      <div
        ref={containerRef}
        className="floating-active-probe"
        style={{ left: pos.x, top: pos.y }}
      >
        <div className="fap-header" onMouseDown={handleMouseDown}>
          <span className="fap-header-text">主动</span>
        </div>
        <div className="fap-action fap-action--block" onClick={openBlockModal}>板块</div>
        <div className="fap-action fap-action--stock" onClick={openStockModal}>个股</div>
      </div>

      <Modal
        title={(
          <span>
            <FireOutlined style={{ color: '#dc2626', marginRight: 8 }} />
            板块主动 · 重点板块实时监控
          </span>
        )}
        open={blockModalOpen}
        onCancel={() => setBlockModalOpen(false)}
        width={640}
        centered
        footer={[<Button key="ok" type="primary" onClick={() => setBlockModalOpen(false)}>关闭</Button>]}
      >
        <div className="fap-modal-toolbar">
          <Text type="secondary" style={{ fontSize: 12 }}>
            按大盘放量急拉同口径实时重算，默认按近 1 分钟变化从高到低
            {blockHistoryTime ? `（对比 ${blockHistoryTime}）` : ''}
          </Text>
          <span className="fap-mode-switch" title="打开后只看 20 个急拉板块">
            <Switch size="small" checked={focusMode} onChange={handleToggleFocus} />
            <span>重点监控板块</span>
          </span>
          <span className="fap-updated">
            {blockUpdated ? `刷新于 ${blockUpdated.toLocaleTimeString('zh-CN')}` : '加载中…'}
          </span>
          <Button size="small" icon={<ReloadOutlined />} loading={blockLoading} onClick={() => fetchBlocks()}>
            刷新
          </Button>
        </div>
        {blockLoading && blockRows.length === 0 ? (
          <div className="fap-loading"><Spin /><div>实时重算中…</div></div>
        ) : blockRows.length === 0 ? (
          <Empty description="暂无板块数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <Table
            size="small"
            rowKey="blockName"
            columns={blockColumns}
            dataSource={blockRows}
            pagination={false}
            scroll={{ y: 460 }}
          />
        )}
      </Modal>

      <Modal
        title={(
          <span>
            <RiseOutlined style={{ color: '#7c3aed', marginRight: 8 }} />
            个股主动 · 全量自选股强势榜
          </span>
        )}
        open={stockModalOpen}
        onCancel={() => setStockModalOpen(false)}
        width={760}
        centered
        footer={[<Button key="ok" type="primary" onClick={() => setStockModalOpen(false)}>关闭</Button>]}
      >
        <div className="fap-modal-toolbar">
          <Text type="secondary" style={{ fontSize: 12 }}>
            强势分 = 竞价涨幅 × 0.4 + 开盘前两分钟涨幅（9:30→9:32）× 0.6，点击个股打开 K 线
            {stockDate ? `；数据日期 ${fmtDate(stockDate)}` : ''}
          </Text>
          <span className="fap-mode-switch" title="只展示被标记为重点的自选股">
            <Switch size="small" checked={onlyImportant} onChange={setOnlyImportant} />
            <span>只看重点股</span>
          </span>
          <span className="fap-updated">
            {stockUpdated ? `刷新于 ${stockUpdated.toLocaleTimeString('zh-CN')}` : '加载中…'}
          </span>
          <Button size="small" icon={<ReloadOutlined />} loading={stockLoading} onClick={() => fetchStocks(true)}>
            刷新
          </Button>
        </div>
        {stockLoading && stocks.length === 0 ? (
          <div className="fap-loading"><Spin /><div>正在拉取全量自选股分时并计算…</div></div>
        ) : stocks.length === 0 ? (
          <Empty description="暂无自选股数据" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : stockRows.length === 0 ? (
          <Empty description="当前没有重点股，可关闭「只看重点股」查看全部自选股" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <Table
            size="small"
            rowKey="code"
            columns={stockColumns}
            dataSource={stockRows}
            pagination={false}
            scroll={{ y: 500 }}
            onRow={(row) => ({
              style: { cursor: 'pointer' },
              onClick: () => {
                setKlineStock(row);
                setKlineVisible(true);
              },
            })}
          />
        )}
      </Modal>

      {/* 点击个股行/板块悬浮列表打开通用 K 线弹窗（1600 高于板块成分股悬浮窗 1500） */}
      <StockKLineModal
        visible={klineVisible}
        onCancel={() => setKlineVisible(false)}
        code={klineStock?.code}
        stockInfo={{ name: klineStock?.stockName, change: klineStock?.change }}
        zIndex={1600}
      />
    </>
  );
};

export default memo(FloatingActiveProbe);
