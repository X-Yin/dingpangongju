import { useState } from 'react';
import { Select, Button, Tag, Popconfirm, Modal, Checkbox, Tooltip } from 'antd';
import { CalendarOutlined, WalletOutlined, ApartmentOutlined, ReloadOutlined, SwapOutlined, FilterOutlined } from '@ant-design/icons';
import TrainingCampGroupModal from '../TrainingCampGroupModal';
import StockIndexCompareDrawer from '../StockIndexCompareDrawer';
import {
  MODE_MULTI,
  CAMP_MODE_OPTIONS,
  CAMP_MULTI_CHECKABLE_OPTIONS,
  getCampModeLabel,
  setCampMode,
  setCampModes,
  useCampMode,
  useCampModes,
} from '../../utils/campStrategyMode';
import toast from '../../../../components/Toast';

// 多选模式弹窗：勾选回放时需要同时诊断的模式（独立缓存到训练营自己的后端文件）
const CampMultiModeModal = ({ open, onClose }) => {
  const modes = useCampModes();
  const [checked, setChecked] = useState([]);

  const handleOpen = () => setChecked(modes.length > 0 ? [...modes] : []);

  const handleSave = () => {
    if (checked.length === 0) {
      toast.warning('请至少勾选一种模式');
      return;
    }
    const list = setCampModes(checked);
    toast.success(`训练营已启用多选模式：同时诊断 ${list.length} 种（${list.map(getCampModeLabel).join('、')}）`);
    onClose();
  };

  return (
    <Modal
      title="训练营 · 多选模式"
      open={open}
      afterOpenChange={(v) => { if (v) handleOpen(); }}
      onCancel={onClose}
      onOk={handleSave}
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: checked.length === 0 }}
      width={420}
      destroyOnClose
    >
      <div style={{ color: 'rgba(0,0,0,0.55)', fontSize: 12, marginBottom: 12 }}>
        勾选后，回放每一天时按全部勾选模式的买点/卖点规则同时出卡片提醒（诊断口径与线上完全一致）。
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {CAMP_MULTI_CHECKABLE_OPTIONS.map((o) => (
          <Checkbox
            key={o.value}
            checked={checked.includes(o.value)}
            onChange={(e) => setChecked((prev) => (e.target.checked ? [...prev, o.value] : prev.filter((m) => m !== o.value)))}
          >
            {o.label}
          </Checkbox>
        ))}
      </div>
    </Modal>
  );
};

const formatDateDisplay = (d) => {
  if (!d || d.length !== 8) return d;
  return `${d.substring(0, 4)}-${d.substring(4, 6)}-${d.substring(6, 8)}`;
};

const TopBar = ({ dates, groups, selectedDate, onDateChange, onGroupsChange, simPositionCount = 0, onOpenSimPositions, onReset, watchlistOptions = [] }) => {
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [multiModalOpen, setMultiModalOpen] = useState(false);
  // 模式筛选（训练营独立存储）：多选生效时下拉回填「多选模式」
  const campMode = useCampMode();
  const campModes = useCampModes();
  const isMulti = campModes.length > 0;

  const handleCampModeSelect = (v) => {
    if (v === MODE_MULTI) {
      setMultiModalOpen(true);
      return;
    }
    // 选具体模式时关闭多选，回放只按该模式诊断
    if (campModes.length > 0) setCampModes([]);
    setCampMode(v);
  };
  // 当前应用的分组：应用后下拉列表仅显示该分组日期
  const [appliedGroup, setAppliedGroup] = useState(null);

  // 应用分组：切换到分组首个日期，并将下拉列表限定为该分组日期
  const handleApplyGroup = (group) => {
    if (group.dates && group.dates.length > 0) {
      setAppliedGroup(group);
      onDateChange(group.dates[0]);
      toast.success(`已应用分组「${group.name}」，下拉列表仅显示该分组日期`);
      setGroupModalOpen(false);
    }
  };

  // 点击 x 还原：恢复全部日期
  const handleClearGroup = () => {
    setAppliedGroup(null);
    toast.info('已还原为全部日期');
  };

  const selectOptions = appliedGroup && appliedGroup.dates && appliedGroup.dates.length > 0
    ? appliedGroup.dates.map(d => ({ label: formatDateDisplay(d), value: d }))
    : dates.map(d => ({ label: formatDateDisplay(d), value: d }));

  return (
    <div className="training-camp-topbar">
      <div className="topbar-section">
        <CalendarOutlined style={{ color: '#1677ff' }} />
        <span className="topbar-label">回放日期</span>
        <Select
          value={selectedDate || undefined}
          onChange={onDateChange}
          style={{ width: 180 }}
          placeholder="选择日期"
          showSearch
          optionFilterProp="label"
          options={selectOptions}
        />
        {appliedGroup && (
          <Tag
            color="purple"
            closable
            onClose={handleClearGroup}
            style={{ marginLeft: 8, display: 'flex', alignItems: 'center', gap: 4 }}
          >
            分组：{appliedGroup.name}
          </Tag>
        )}

        <span style={{ width: 1, height: 18, background: 'rgba(18,33,58,0.12)', margin: '0 4px' }} />
        <FilterOutlined style={{ color: '#722ed1' }} />
        <span className="topbar-label">模式</span>
        <Tooltip title="回放时按所选模式的买点/卖点规则出卡片提醒（诊断口径与线上完全一致）">
          <Select
            value={isMulti ? MODE_MULTI : campMode}
            onChange={handleCampModeSelect}
            style={{ width: 170 }}
            options={CAMP_MODE_OPTIONS}
            popupMatchSelectWidth={false}
          />
        </Tooltip>
        {isMulti && (
          <Tag color="geekblue" style={{ marginLeft: 4 }}>
            同时诊断 {campModes.length} 种
          </Tag>
        )}
      </div>

      <div className="topbar-section" style={{ marginLeft: 'auto' }}>
        <Button
          icon={<WalletOutlined />}
          onClick={() => onOpenSimPositions?.()}
          style={{ color: '#1677ff', borderColor: '#1677ff' }}
        >
          查看模拟持仓{simPositionCount > 0 ? `（${simPositionCount}）` : ''}
        </Button>
        <Popconfirm
          title="重置回放"
          description="将清空日期、时间桶进度、模拟持仓等所有缓存，并回到最新一天，确定重置吗？"
          okText="重置"
          cancelText="取消"
          onConfirm={() => onReset?.()}
        >
          <Button icon={<ReloadOutlined />} danger>
            重置
          </Button>
        </Popconfirm>
        <Button
          type="primary"
          icon={<ApartmentOutlined />}
          onClick={() => setGroupModalOpen(true)}
        >
          分组
        </Button>
        <Button
          type="primary"
          icon={<SwapOutlined />}
          onClick={() => setCompareOpen(true)}
          style={{ background: '#1677ff', borderColor: '#1677ff' }}
        >
          个股指数对照
        </Button>
      </div>

      <TrainingCampGroupModal
        open={groupModalOpen}
        onClose={() => setGroupModalOpen(false)}
        dates={dates}
        groups={groups}
        onGroupsChange={onGroupsChange}
        onApplyGroup={handleApplyGroup}
      />

      <StockIndexCompareDrawer
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        stockOptions={watchlistOptions}
      />

      <CampMultiModeModal open={multiModalOpen} onClose={() => setMultiModalOpen(false)} />
    </div>
  );
};

export default TopBar;
