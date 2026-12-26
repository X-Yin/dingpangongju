import { useState, useEffect, memo } from 'react';
import { Drawer, Card, Button, Space, Typography, InputNumber, TimePicker } from 'antd';
import {
  BugOutlined, SyncOutlined, CheckCircleFilled, WarningFilled, RocketOutlined, FallOutlined, ClockCircleOutlined,
  BulbOutlined, ThunderboltOutlined, BellOutlined, CompassOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import { local_ip } from '../../constant';
import { sendRaw, subscribeDebugWs } from '../../utils/buyPointWs';
import {
  PERIOD_THINKING_TIME_KEY, PERIOD_THINKING_TIME_CHANGED, PERIOD_THINKING_TEST, readPeriodThinkingTime,
} from '../../utils/periodThinking';
import toast from '../Toast';

const { Text, Paragraph } = Typography;

// WS 双向自检间隔（每轮结束后等待 5s 再开始下一轮）
const WS_CHECK_INTERVAL_MS = 5000;
// 每轮等待双向完成的窗口（后端在收到前端 ping 后 1s 才推送）
const WS_ROUND_WINDOW_MS = 2500;

// 调试面板：右侧悬浮「debug」按钮（位于「看股」下方），点击打开抽屉
const DebugPanel = () => {
  const [pos] = useState({ x: window.innerWidth - 76, y: window.innerHeight / 2 - 28 + 100 + 80 + 64 });
  const [drawerOpen, setDrawerOpen] = useState(false);
  // WS 稳定性：testing | ok | error
  const [wsStatus, setWsStatus] = useState('testing');
  const [buyMocking, setBuyMocking] = useState(false);
  const [provisionalMocking, setProvisionalMocking] = useState(false);
  const [sellMocking, setSellMocking] = useState(false);
  const [iceMocking, setIceMocking] = useState(false);
  // 首板起爆 MOCK：auction_buy | burst_buy | sell
  const [fwbMocking, setFwbMocking] = useState(null);
  // 二板起爆 MOCK：buy | sell
  const [sbwMocking, setSbwMocking] = useState(null);
  // 策略中心命中提醒 MOCK
  const [strategySignalMocking, setStrategySignalMocking] = useState(false);
  const [resonanceMocking, setResonanceMocking] = useState(false);
  // 买点预热 MOCK：tech | extreme_win | wash_fusion（2026-11-15）
  const [preheatMocking, setPreheatMocking] = useState(null);
  // 10 分钟监控卡片 MOCK（2026-11-21）
  const [monitorSnapshotMocking, setMonitorSnapshotMocking] = useState(false);
  // 冰点反弹 MOCK：buy | sell（2026-11-28）
  const [irMocking, setIrMocking] = useState(null);
  const [irAuctionMocking, setIrAuctionMocking] = useState(false);
  // 板块高潮 MOCK
  const [blockClimaxMocking, setBlockClimaxMocking] = useState(false);
  // 板块预高潮 MOCK
  const [blockPreClimaxMocking, setBlockPreClimaxMocking] = useState(false);
  // 周期思考提醒弹窗时间（默认 14:30，存 localStorage）
  const [periodThinkingTime, setPeriodThinkingTime] = useState(() => {
    const [h, m] = readPeriodThinkingTime().split(':').map(Number);
    return dayjs().hour(h).minute(m).second(0);
  });

  // 盯盘页自动跳转专注交易停留上限（分钟）：持久化在后端 data/dingpan_settings.json
  const [stayLimitMinutes, setStayLimitMinutes] = useState(1);
  const [stayLimitLoading, setStayLimitLoading] = useState(false);
  const [stayLimitSaving, setStayLimitSaving] = useState(false);

  const fetchStayLimit = async () => {
    setStayLimitLoading(true);
    try {
      const res = await axios.get(`/api/dingpan_settings`);
      const n = Number(res.data?.data?.stayLimitMinutes);
      if (Number.isFinite(n) && n > 0) setStayLimitMinutes(n);
    } catch (e) {
      toast.error(`读取跳转设置失败：${e.message}`);
    } finally {
      setStayLimitLoading(false);
    }
  };

  // 抽屉打开时加载当前设置
  useEffect(() => {
    if (drawerOpen) fetchStayLimit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawerOpen]);

  const saveStayLimit = async () => {
    const n = stayLimitMinutes;
    if (!Number.isFinite(n) || n < 1 || n > 120) {
      toast.error('停留上限需在 1 ~ 120 分钟之间');
      return;
    }
    setStayLimitSaving(true);
    try {
      const res = await axios.post(`/api/dingpan_settings`, { stayLimitMinutes: n });
      if (res.data?.success) {
        toast.success(`已保存：盯盘页停留 ${n} 分钟后自动跳转专注交易`);
        // 通知盯盘页立即生效
        window.dispatchEvent(new CustomEvent('dingpan-stay-limit-changed'));
      } else {
        toast.error(res.data?.message || '保存失败');
      }
    } catch (e) {
      toast.error(`保存请求失败：${e.response?.data?.message || e.message}`);
    } finally {
      setStayLimitSaving(false);
    }
  };

  // 模块一：WS 双向对等自检
  //   每轮流程：前端发 debug_ping → 后端回 debug_pong（方向一）；
  //             1s 后后端主动推 debug_ping → 前端回 debug_pong → 后端回 debug_pong_ack（方向二）；
  //   两个方向都收到才算通过；每 5s 自动重复一轮。
  useEffect(() => {
    if (!drawerOpen) return undefined;
    let cancelled = false;
    const timers = [];
    let seq = 0;
    const schedule = (fn, delay) => {
      const t = setTimeout(fn, delay);
      timers.push(t);
      return t;
    };

    const runRound = () => {
      seq += 1;
      const cur = seq;
      const got = { pong: false, serverPing: false, ack: false };
      setWsStatus('testing');
      const unsub = subscribeDebugWs((msg) => {
        if (!msg || msg.seq !== cur) return;
        if (msg.type === 'debug_pong' && msg.src === 'server') got.pong = true;
        else if (msg.type === 'debug_ping' && msg.src === 'server') got.serverPing = true;
        else if (msg.type === 'debug_pong_ack') got.ack = true;
      });
      const startedAt = Date.now();
      // 连接可能尚未就绪，短间隔重试发送；发出后进入 2.5s 判定窗口
      const trySend = () => {
        if (cancelled) return;
        if (sendRaw({ type: 'debug_ping', seq: cur, src: 'client' })) {
          schedule(() => {
            unsub();
            if (cancelled) return;
            setWsStatus(got.pong && got.serverPing && got.ack ? 'ok' : 'error');
            schedule(runRound, WS_CHECK_INTERVAL_MS);
          }, WS_ROUND_WINDOW_MS);
        } else if (Date.now() - startedAt < 3000) {
          schedule(trySend, 250);
        } else {
          unsub();
          if (cancelled) return;
          setWsStatus('error');
          schedule(runRound, WS_CHECK_INTERVAL_MS);
        }
      };
      trySend();
    };

    // 第一秒开始第一次检测
    schedule(runRound, 1000);
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [drawerOpen]);

  const triggerMock = async (kind) => {
    const setLoading = kind === 'buy' ? setBuyMocking : setSellMocking;
    setLoading(true);
    try {
      const res = await axios.post(`/debug/mock_${kind}_point`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟${kind === 'buy' ? '买点' : '卖点'}命中：${d.target?.name}（${d.target?.code}）`);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  // 科技进攻 10s 兜底临时命中卡片 MOCK：不带候选股，只说明命中模式，
  // 用于调试前端特殊样式（橙色警示卡 + 人工查看提示）与飞书临时通知
  const triggerProvisionalMock = async () => {
    setProvisionalMocking(true);
    try {
      const res = await axios.post(`/debug/mock_buy_point_provisional`);
      const d = res.data;
      if (d?.success) {
        toast.success('已模拟 10s 兜底命中卡片（不带候选股）', 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setProvisionalMocking(false);
    }
  };

  // 冰点转折延时观察 MOCK：只广播等待卡片，不发飞书、不影响真实延时状态
  const triggerIceMock = async () => {
    setIceMocking(true);
    try {
      const res = await axios.post(`/debug/mock_ice_delay`);
      const d = res.data;
      if (d?.success) {
        toast.success('已模拟冰点转折延时观察提示');
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setIceMocking(false);
    }
  };

  // 首板起爆 MOCK：与线上同一条 WS 推送 + 飞书链路（竞价买点 / 开盘 +8% 买点 / 卖点）
  const triggerFirstBoardWashMock = async (kind) => {
    if (fwbMocking) return;
    setFwbMocking(kind);
    const label = kind === 'auction_buy' ? '竞价买点' : (kind === 'burst_buy' ? '开盘买点（+8%）' : '卖点');
    try {
      const res = await axios.post(`/debug/mock_first_board_wash_${kind}`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟首板起爆${label}命中：${d.target?.name}（${d.target?.code}）`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setFwbMocking(null);
    }
  };

  // 二板起爆 MOCK：与线上同一条 WS 推送 + 飞书链路（盘中 +8% 买点 / 卖点）
  const triggerSecondBoardWashMock = async (kind) => {
    if (sbwMocking) return;
    setSbwMocking(kind);
    const label = kind === 'buy' ? '买点' : '卖点';
    try {
      const res = await axios.post(`/debug/mock_second_board_wash_${kind}`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟二板起爆${label}命中：${d.target?.name}（${d.target?.code}）`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setSbwMocking(null);
    }
  };

  // 大盘 × 板块情绪共振 MOCK：构造大盘温度 ≥60 且板块全面高潮/一致加速的数据，
  // 经 WS（type:'emotion_resonance'）推送前端全局共振弹窗
  const triggerResonanceMock = async () => {
    if (resonanceMocking) return;
    setResonanceMocking(true);
    try {
      const res = await axios.post(`/debug/mock_emotion_resonance`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟情绪共振：${(d.blocks || []).join('、')}`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setResonanceMocking(false);
    }
  };

  // 策略中心命中提醒 MOCK：随机取一个内置策略构造命中信号，经 WS（type:'strategy_signal'）
  // 推送前端全局卡片；不写策略记录、不发飞书
  const triggerStrategySignalMock = async () => {
    if (strategySignalMocking) return;
    setStrategySignalMocking(true);
    try {
      const res = await axios.post(`/debug/mock_strategy_signal`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟策略命中：${d.target?.name}`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setStrategySignalMocking(false);
    }
  };

  // 买点预热 MOCK（2026-11-15）：绕过预热条件与当日去重，经 WS（type:'buy_point_preheat'）直接弹预热卡片
  const triggerPreheatMock = async (kind) => {
    if (preheatMocking) return;
    setPreheatMocking(kind);
    try {
      const res = await axios.post(`/debug/mock_preheat`, { kind });
      const d = res.data;
      if (d?.success) {
        const label = kind === 'tech' ? '科技进攻' : kind === 'extreme_win' ? '极致胜率' : '极致赔率';
        toast.success(`已模拟${label}买点预热提醒`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setPreheatMocking(null);
    }
  };

  // 10 分钟监控卡片 MOCK：后端生成一条监控快照并经 WS（type:'monitor_snapshot'）推送，
  // 前端右下角弹出监控卡片（不写入当日缓存，不重复弹历史）
  const triggerMonitorSnapshotMock = async () => {
    if (monitorSnapshotMocking) return;
    setMonitorSnapshotMocking(true);
    try {
      const res = await axios.post(`/debug/mock_monitor_snapshot`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟 ${d.data?.time || ''} 监控卡片`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setMonitorSnapshotMocking(false);
    }
  };

  // 冰点反弹 MOCK（2026-11-28）：买点 = 率先冲击 +5% 触发（线上同一 ice_rebound_buy WS + 飞书链路）；
  // 卖点 = 通用卖点 + 低于成本价即卖（costLinePct=0、禁竞价自救），按 5 分钟桶口径
  const triggerIceReboundMock = async (kind) => {
    if (irMocking) return;
    setIrMocking(kind);
    const label = kind === 'buy' ? '买点' : '卖点';
    try {
      const res = await axios.post(`/debug/mock_ice_rebound_${kind}`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟冰点反弹${label}命中：${d.target?.name}（${d.target?.code}）`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setIrMocking(null);
    }
  };

  // 冰点反弹 9:26 竞价命中检查（2026-12-26 用户新增）：绕过时间窗按当前实时竞价行情重算，
  // 经线上同一 WS（type:'ice_rebound_auction'）广播，前端弹出「竞价命中检查」全局弹窗（带 mock 标记）
  const triggerIceAuctionCheck = async () => {
    if (irAuctionMocking) return;
    setIrAuctionMocking(true);
    try {
      const res = await axios.post(`/ice_rebound_auction_check`, { mock: true });
      const d = res.data;
      if (d?.success) {
        const buyCount = d.buyCount || 0;
        toast.success(`已触发 9:26 竞价命中检查：命中（9:30 买入）${buyCount} 只，弹窗已推送`, 4);
      } else {
        toast.error(d?.error || '竞价命中检查触发失败');
      }
    } catch (e) {
      toast.error(`竞价命中检查请求失败：${e.message}`);
    } finally {
      setIrAuctionMocking(false);
    }
  };

  // 板块高潮 MOCK：经与实盘一致的 WS 链路（type:'block_climax'）推送，前端弹出板块高潮全局弹窗
  const triggerBlockClimaxMock = async () => {
    if (blockClimaxMocking) return;
    setBlockClimaxMocking(true);
    try {
      const res = await axios.post(`/debug/mock_block_climax`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟板块高潮：${(d.blocks || []).join('、')}`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setBlockClimaxMocking(false);
    }
  };

  // 板块预高潮 MOCK：经与实盘一致的 WS 链路（type:'block_pre_climax'）推送，前端弹出预高潮全局弹窗
  const triggerBlockPreClimaxMock = async () => {
    if (blockPreClimaxMocking) return;
    setBlockPreClimaxMocking(true);
    try {
      const res = await axios.post(`/debug/mock_block_pre_climax`);
      const d = res.data;
      if (d?.success) {
        toast.success(`已模拟板块预高潮：${(d.blocks || []).join('、')}`, 4);
      } else {
        toast.error(d?.error || 'mock 触发失败');
      }
    } catch (e) {
      toast.error(`mock 请求失败：${e.message}`);
    } finally {
      setBlockPreClimaxMocking(false);
    }
  };

  // 周期思考提醒：保存弹出时间（HH:mm），广播事件让 App 内组件立即重排调度
  const savePeriodThinkingTime = () => {
    if (!periodThinkingTime) {
      toast.error('请先选择弹出时间');
      return;
    }
    const time = periodThinkingTime.format('HH:mm');
    try {
      localStorage.setItem(PERIOD_THINKING_TIME_KEY, time);
    } catch (e) {
      toast.error(`保存失败：${e.message}`);
      return;
    }
    window.dispatchEvent(new CustomEvent(PERIOD_THINKING_TIME_CHANGED));
    toast.success(`已保存：每个交易日 ${time} 弹出周期思考弹窗`);
  };

  const statusView = {
    testing: { color: '#1677ff', bg: 'rgba(22, 119, 255, 0.08)', icon: <SyncOutlined spin />, text: '正在检测 WS 服务稳定性…' },
    ok: { color: '#52c41a', bg: 'rgba(82, 196, 26, 0.10)', icon: <CheckCircleFilled />, text: 'WS 服务正常' },
    error: { color: '#ff4d4f', bg: 'rgba(255, 77, 79, 0.10)', icon: <WarningFilled />, text: 'WS 通信异常，请重启服务' },
  }[wsStatus] || {};

  return (
    <>
      <div
        className="floating-stock-viewer"
        style={{ left: pos.x, top: pos.y }}
        onClick={() => setDrawerOpen(true)}
      >
        <div className="fsv-content">
          <div className="fsv-icon-wrap">
            <BugOutlined className="fsv-icon" />
          </div>
          <span className="fsv-label">debug</span>
        </div>
      </div>

      <Drawer
        title={<span><BugOutlined style={{ color: '#fa8c16', marginRight: 8 }} />调试面板</span>}
        placement="right"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width={560}
        className="debug-panel-drawer"
        destroyOnClose={false}
      >
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          {/* 模块一：WS 服务稳定性 */}
          <Card size="small" title="1. WS 服务稳定性">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              每 5s 自动执行一次双向对等自检：前端发请求→后端响应，随后后端主动推送→前端响应；
              两个方向均正常才判定服务正常。
            </Paragraph>
            <div
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '10px 14px', borderRadius: 8,
                color: statusView.color, background: statusView.bg,
                fontWeight: 600, fontSize: 14,
              }}
            >
              <span style={{ display: 'inline-flex', color: statusView.color }}>{statusView.icon}</span>
              <span>{statusView.text}</span>
            </div>
          </Card>

          {/* 模块二：买点诊断 MOCK */}
          <Card size="small" title="2. 买点诊断 Mock 卡片">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              从全量自选股随机取一只，模拟命中买点诊断：向后端推送 WS 消息（打开弹窗/抽屉）并发送飞书卡片，
              飞书卡片中会标注为 MOCK 测试。
              <br />
              「10s 兜底」按钮模拟候选股尚未算完的临时命中卡片：<b>不带候选股</b>，只说明命中了什么模式，
              并提示立即前往交易页面人工查看。
            </Paragraph>
            <Space wrap>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                loading={buyMocking}
                onClick={() => triggerMock('buy')}
              >
                触发 Mock 买点命中
              </Button>
              <Button
                icon={<ClockCircleOutlined />}
                loading={provisionalMocking}
                onClick={triggerProvisionalMock}
                style={{ background: '#c2410c', borderColor: '#c2410c', color: '#fff' }}
              >
                触发 10s 兜底命中卡片
              </Button>
            </Space>
          </Card>

          {/* 模块三：卖点诊断 MOCK */}
          <Card size="small" title="3. 卖点诊断 Mock 卡片">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              优先从当前持仓随机取一仓（无持仓则从全量自选股随机取一只），模拟命中卖点诊断：
              向后端推送 WS 消息（打开弹窗/抽屉）并发送飞书卡片，飞书卡片中会标注为 MOCK 测试。
            </Paragraph>
            <Button
              type="primary"
              danger
              icon={<FallOutlined />}
              loading={sellMocking}
              onClick={() => triggerMock('sell')}
            >
              触发 Mock 卖点命中
            </Button>
          </Card>

          {/* 模块四：冰点转折延时触发 MOCK */}
          <Card size="small" title="4. 冰点转折延时触发">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              模拟冰点转折买点触发：向后端推送 WS 消息，打开全局「冰点转折 · 延时观察」提示卡片
              （含买点触发时间与 15 分钟后的计划买入时间）；仅展示等待提示，不发送飞书。
            </Paragraph>
            <Button
              type="primary"
              icon={<ClockCircleOutlined />}
              loading={iceMocking}
              onClick={triggerIceMock}
              style={{ background: '#d97706', borderColor: '#d97706' }}
            >
              触发冰点转折延时提示
            </Button>
          </Card>

          {/* 模块五：首板起爆 买点 / 卖点 MOCK */}
          <Card size="small" title="5. 首板起爆 买点 / 卖点 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              标的优先取自首板起爆候选股（非交易日 / 盘前取上一交易日候选），无候选则从全量自选股随机取一只。
              卡片中的买入时间与买入条件（竞价 ≥ 5% → 9:30 直接买入；9:30-9:40 分时 +8%、最多 1 次回落、起爆价 ≥ 平台高点 ×0.80）
              及卖出条件（跌破 5 日线、成本 -3% 连续 5 分钟 / -5% 立即、盘中 ≤ -9%、涨停次日收盘未涨停、次日竞价低开）
              均使用线上真实阈值；触发后通过 WS 推送并发送飞书。
            </Paragraph>
            <Space wrap>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                loading={fwbMocking === 'auction_buy'}
                onClick={() => triggerFirstBoardWashMock('auction_buy')}
              >
                竞价买点诊断
              </Button>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                loading={fwbMocking === 'burst_buy'}
                onClick={() => triggerFirstBoardWashMock('burst_buy')}
              >
                开盘买点诊断
              </Button>
              <Button
                danger
                icon={<FallOutlined />}
                loading={fwbMocking === 'sell'}
                onClick={() => triggerFirstBoardWashMock('sell')}
              >
                卖点诊断
              </Button>
            </Space>
          </Card>

          {/* 模块六：二板起爆 买点 / 卖点 MOCK */}
          <Card size="small" title="6. 二板起爆 买点 / 卖点 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              标的优先取自二板起爆候选股（非交易日 / 盘前取上一交易日候选），无候选则从全量自选股随机取一只。
              卡片中的买入条件（竞价必须高开、9:30-14:30 分时 +8% 首次触发）及卖出条件（跌破 5 日线、成本 -3% 连续 5 分钟 /
              -5% 立即、盘中 ≤ -9%、未拉开 +20% 前竞价低开 -3% → 9:30 卖出、收盘未涨停 → 收盘卖出）
              均使用线上真实阈值；触发后通过 WS 推送并发送飞书。
            </Paragraph>
            <Space wrap>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                loading={sbwMocking === 'buy'}
                onClick={() => triggerSecondBoardWashMock('buy')}
              >
                买点诊断
              </Button>
              <Button
                danger
                icon={<FallOutlined />}
                loading={sbwMocking === 'sell'}
                onClick={() => triggerSecondBoardWashMock('sell')}
              >
                卖点诊断
              </Button>
            </Space>
          </Card>

          {/* 模块八：策略中心命中提醒 MOCK */}
          <Card size="small" title="8. 策略中心命中提醒 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              随机取一个内置策略构造命中信号，经与实盘完全一致的 WebSocket 链路（type:'strategy_signal'）
              推送，前端右下角弹出「策略命中提醒」全局卡片（样式同买点诊断卡片）。
              实盘由后端策略轮询（每分钟）命中新信号时自动推送；MOCK 不写策略记录、不发飞书。
            </Paragraph>
            <Button
              type="primary"
              icon={<BulbOutlined />}
              loading={strategySignalMocking}
              onClick={triggerStrategySignalMock}
              style={{ background: '#a16207', borderColor: '#a16207' }}
            >
              触发策略命中提醒
            </Button>
          </Card>

          {/* 模块九：大盘 × 板块情绪共振 MOCK */}
          <Card size="small" title="9. 大盘 × 板块情绪共振 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              构造大盘情绪温度 ≥60、板块处于「全面高潮 / 一致加速」的共振数据，
              经与实盘完全一致的 WebSocket 链路（type:'emotion_resonance'）推送，前端弹出全局共振提示。
              实盘由 block_amount_poll 每 5 分钟触发后端即时情绪周期运算，满足条件时自动推送。
            </Paragraph>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={resonanceMocking}
              onClick={triggerResonanceMock}
              style={{ background: '#d97706', borderColor: '#d97706' }}
            >
              触发情绪共振提示
            </Button>
          </Card>

          {/* 模块十：买点预热提醒 MOCK */}
          <Card size="small" title="10. 买点预热提醒 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              经与实盘一致的 WebSocket 链路（type:'buy_point_preheat'）推送预热卡片：
              科技进攻 = 指数斜率门禁通过 + 资金净流入 ≥ 10 亿；极致胜率 = 候选股强度−差劲 ≥ 15；
              极致赔率 = 盘中候选股涨幅 ≥ 5%（不含首板竞价）。MOCK 绕过条件与当日去重，不发飞书。
            </Paragraph>
            <Space wrap>
              <Button
                type="primary"
                icon={<ThunderboltOutlined />}
                loading={preheatMocking === 'tech'}
                onClick={() => triggerPreheatMock('tech')}
                style={{ background: '#0891b2', borderColor: '#0891b2' }}
              >
                科技进攻预热
              </Button>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                loading={preheatMocking === 'extreme_win'}
                onClick={() => triggerPreheatMock('extreme_win')}
                style={{ background: '#7c3aed', borderColor: '#7c3aed' }}
              >
                极致胜率预热
              </Button>
              <Button
                type="primary"
                icon={<BulbOutlined />}
                loading={preheatMocking === 'wash_fusion'}
                onClick={() => triggerPreheatMock('wash_fusion')}
                style={{ background: '#d97706', borderColor: '#d97706' }}
              >
                极致赔率预热
              </Button>
            </Space>
          </Card>

          {/* 模块十一：盯盘页自动跳转专注交易设置 */}
          <Card size="small" title="11. 盯盘页自动跳转专注交易">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              交易日交易时段内，停留在盯盘页超过设定分钟数后自动跳转到专注交易页（/opening_battle）。
              支持自定义停留上限（1-120 分钟），保存在后端，所有页面通用、重启后仍生效。
            </Paragraph>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ fontSize: 13, color: '#595959' }}>停留上限：</span>
              <InputNumber
                min={1}
                max={120}
                step={1}
                value={stayLimitMinutes}
                loading={stayLimitLoading}
                onChange={(v) => { if (v != null) setStayLimitMinutes(v); }}
                style={{ width: 110 }}
                suffix="分钟"
              />
              <Button type="primary" loading={stayLimitSaving} onClick={saveStayLimit}>
                保存设置
              </Button>
            </div>
          </Card>

          {/* 模块十二：10 分钟监控卡片 MOCK */}
          <Card size="small" title="12. 10 分钟监控卡片 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              读取当前板块涨幅 / 资金 / 成交量分时缓存，生成一条「近 10 分钟前 5 / 后 5」监控快照，
              经与实盘一致的 WebSocket 链路（type:'monitor_snapshot'）推送，前端右下角弹出监控卡片。
              实盘由后端每整 10 分钟自动生成并写入当日缓存；MOCK 不写入当日缓存。
            </Paragraph>
            <Button
              type="primary"
              icon={<BellOutlined />}
              loading={monitorSnapshotMocking}
              onClick={triggerMonitorSnapshotMock}
              style={{ background: '#4f46e5', borderColor: '#4f46e5' }}
            >
              触发监控卡片
            </Button>
          </Card>

          {/* 模块十三：大盘放量急拉 · 重点板块监控弹窗 */}
          <Card size="small" title="13. 大盘放量急拉 · 重点板块监控">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              实盘触发条件：当日两市成交额较昨日同期放量 ≥ 500 亿，且创业板指 1 分钟涨幅 ≥ 0.2%
              （或科创50 1 分钟涨幅 ≥ 0.3%）。触发后弹出全局弹窗，实时并行重算 20 个重点板块的平均涨幅，
              并用后端板块分时文件（1 分钟一帧）中 1 分钟前的均值即时算出近 1 分钟涨幅变化。
              此按钮直接弹出调试弹窗。
            </Paragraph>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => window.dispatchEvent(new CustomEvent('market-surge-alert-test'))}
              style={{ background: '#dc2626', borderColor: '#dc2626' }}
            >
              触发放量急拉弹窗
            </Button>
          </Card>

          {/* 模块十四：冰点反弹 买点 / 卖点 MOCK */}
          <Card size="small" title="14. 冰点反弹 买点 / 卖点 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              标的优先取自冰点反弹实时候选（当日信号 → 候选池），无候选则从全量自选股随机取一只。
              买点模拟「盘中率先冲击 +5%」触发（触发分钟仅限上午 9:30-11:30、涨幅窗口 [+5%, +8%)，
              经线上同一 WS（type:'ice_rebound_buy'）推送全局买点卡片并发飞书；
              卖点模拟通用卖点 + 低于成本价即卖（不等 -2%、9:30 开盘低于成本线直接卖，无竞价自救窗口），
              命中「均线破位」+「跌破成本线」，经 type:'sell_point' 推送并发飞书。
              买点线上为 1 分钟维度诊断、卖点为 5 分钟桶维度诊断。
              「9:26 竞价命中检查」：线上每个交易日 9:26（竞价 9:25 结束后）按当日竞价结果判定是否有
              个股会在 9:30 一开盘就命中率先冲击 +5% 买点（不管有没有命中都弹窗），
              此按钮绕过时间窗按当前实时竞价行情重算并弹出同一弹窗（带 MOCK 标记）。
            </Paragraph>
            <Space wrap>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                loading={irMocking === 'buy'}
                onClick={() => triggerIceReboundMock('buy')}
                style={{ background: '#0e7490', borderColor: '#0e7490' }}
              >
                买点诊断
              </Button>
              <Button
                danger
                icon={<FallOutlined />}
                loading={irMocking === 'sell'}
                onClick={() => triggerIceReboundMock('sell')}
              >
                卖点诊断
              </Button>
              <Button
                icon={<ClockCircleOutlined />}
                loading={irAuctionMocking}
                onClick={triggerIceAuctionCheck}
                style={{ background: '#0f766e', borderColor: '#0f766e', color: '#fff' }}
              >
                9:26 竞价命中检查
              </Button>
            </Space>
          </Card>

          {/* 模块十五：周期思考提醒弹窗 */}
          <Card size="small" title="15. 周期思考提醒弹窗">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              每个交易日到达设定时间后自动弹出全局弹窗（默认 14:30），内容为「思考当下周期」与
              「是否需要在某个板块拿先手迂回绕后」。弹出时间保存在 localStorage，修改后立即生效，
              当日同一时间只弹一次。
            </Paragraph>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
              <span style={{ fontSize: 13, color: '#595959' }}>弹出时间：</span>
              <TimePicker
                format="HH:mm"
                minuteStep={1}
                allowClear={false}
                value={periodThinkingTime}
                onChange={(v) => { if (v) setPeriodThinkingTime(v); }}
                style={{ width: 110 }}
              />
              <Button type="primary" onClick={savePeriodThinkingTime}>
                保存设置
              </Button>
            </div>
            <Button
              type="primary"
              icon={<CompassOutlined />}
              onClick={() => window.dispatchEvent(new CustomEvent(PERIOD_THINKING_TEST))}
              style={{ background: '#7c3aed', borderColor: '#7c3aed' }}
            >
              立即弹出周期思考
            </Button>
          </Card>

          {/* 模块十六：大盘跳水风险预警弹窗 */}
          <Card size="small" title="16. 大盘跳水风险预警弹窗">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              实盘触发条件：交易日 10:00 后（至 15:00），每 30s 监测最近 5 分钟——大盘主力资金
              5min 净流出 ≥ 20 亿，或量能（今日成交额较昨日同期差值）5min 降低 ≥ 100 亿，即弹窗提示
              「大盘有向下跳水的风险，请及时减仓」。数据源 /amount_history（后端 10s 轮询落盘）。
              此按钮直接弹出调试弹窗。
            </Paragraph>
            <Button
              type="primary"
              icon={<FallOutlined />}
              onClick={() => window.dispatchEvent(new CustomEvent('market-dive-alert-test'))}
              style={{ background: '#dc2626', borderColor: '#dc2626' }}
            >
              触发大盘跳水预警弹窗
            </Button>
          </Card>

          {/* 模块十七：板块高潮弹窗 */}
          <Card size="small" title="17. 板块高潮弹窗 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              实盘规则：板块内个股数 ≥ 5、涨幅 &gt; 8% 的个股 ≥ 2 只、涨幅 &gt; 5% 的个股 ≥ 4 只、
              涨幅 &gt; 11% 的个股 ≥ 1 只、板块平均涨幅 ≥ 3% 时判定为板块高潮。
              后端开盘 9:30-9:50 每分钟、9:50 之后每 5 分钟判定一次，
              仅在「上一轮未高潮 → 本轮高潮」时
              经 WS（type:'block_climax'）推送，前端弹出全局弹窗展示板块名称与全部成分股（涨幅从高到低）。
              此按钮直接经同一 WS 链路推送一条调试弹窗，不改动判定状态。
            </Paragraph>
            <Button
              type="primary"
              icon={<BellOutlined />}
              loading={blockClimaxMocking}
              onClick={triggerBlockClimaxMock}
              style={{ background: '#b91c1c', borderColor: '#b91c1c' }}
            >
              触发板块高潮弹窗
            </Button>
          </Card>

          {/* 模块十八：板块预高潮弹窗 */}
          <Card size="small" title="18. 板块预高潮弹窗 Mock">
            <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
              实盘规则：板块内个股数 ≥ 5、涨幅 &gt; 5% 的个股 ≥ 3 只、板块平均涨幅 ≥ 3%，
              且未达到全面高潮时判定为板块预高潮。后端开盘 9:30-9:50 每分钟、9:50 之后每 5 分钟判定一次，
              仅在「上一轮未预高潮 → 本轮预高潮」时
              经 WS（type:'block_pre_climax'）推送，前端弹出全局弹窗展示板块名称与全部成分股（涨幅从高到低）。
              此按钮直接经同一 WS 链路推送一条调试弹窗，不改动判定状态。
            </Paragraph>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={blockPreClimaxMocking}
              onClick={triggerBlockPreClimaxMock}
              style={{ background: '#7c3aed', borderColor: '#7c3aed' }}
            >
              触发板块预高潮弹窗
            </Button>
          </Card>

          <Text type="secondary" style={{ fontSize: 12 }}>
            提示：MOCK 触发不受 5 分钟时间桶频控限制，点击即刻推送。
          </Text>
        </Space>
      </Drawer>
    </>
  );
};

export default memo(DebugPanel);
