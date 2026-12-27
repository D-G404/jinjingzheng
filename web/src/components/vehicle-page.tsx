import {
  CarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useMemo, useState } from 'react';

import {
  formatDateTime,
  getLatestRecord,
  getVehicleFailureReason,
  getVehicleStatus,
} from '../status';
import type { Account, Dashboard, Vehicle } from '../types';

function formatRenewalDate(value: string, generatedAt: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value;
  const currentYear = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
  }).format(new Date(generatedAt));
  return match[1] === currentYear
    ? `${match[2]}/${match[3]}`
    : `${match[1]}/${match[2]}/${match[3]}`;
}

function NextRenewalCell({
  account,
  dashboard,
  vehicle,
}: {
  account: Account;
  dashboard: Dashboard;
  vehicle: Vehicle;
}) {
  const record = getLatestRecord(vehicle);
  let detail = '暂无进京证有效期';
  let value = '待检查';
  if (!account.autoRenew) {
    detail = '自动续签已关闭';
    value = '未开启';
  } else if (!dashboard.schedule.active) {
    detail = '定时任务未启用';
    value = '未排期';
  } else if (record?.validTo) {
    const date = formatRenewalDate(record.validTo, dashboard.generatedAt);
    if (dashboard.schedule.randomWindow) {
      detail = '到期日内随机';
      value = `${date} ${dashboard.schedule.randomWindow.replace('-', '–')}`;
    } else if (dashboard.schedule.dailyTime) {
      detail = '到期日定时检查';
      value = `${date} ${dashboard.schedule.dailyTime}`;
    } else {
      detail = dashboard.schedule.description || '按当前计划执行';
      value = date;
    }
  }
  return (
    <div className="next-renewal-cell">
      <span>{value}</span>
      <small>{detail}</small>
    </div>
  );
}

interface VehiclePageProps {
  dashboard: Dashboard;
  /** Portal users get a read-only table: no action column, no way to open the drawer. */
  hideActions?: boolean;
  loading: boolean;
  onRefresh: () => void;
  /** Portal-only: set the account's notification address. */
  onSaveEmail?: (account: Account, email: string) => Promise<void>;
  onSelect: (vehicle: Vehicle) => void;
  onToggleAutoRenew: (account: Account, checked: boolean) => Promise<void>;
  selectedVehicleId: string | null;
}

/** Narrow viewports render a card list instead of a horizontally scrolling table. */
function useIsMobile(query = '(max-width: 767px)') {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const handler = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(mql.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, [query]);
  return matches;
}

function formatRenewalRange(vehicle: Vehicle) {
  const record = getLatestRecord(vehicle);
  if (!record?.validFrom || !record?.validTo) return '';
  return `${record.validFrom} 至 ${record.validTo}`;
}

/**
 * Portal users configure their notification address here instead of the
 * account page they no longer have. An empty value turns email off.
 */
function EmailSettingsModal({
  account,
  loading,
  onClose,
  onSave,
}: {
  account: Account | null;
  loading: boolean;
  onClose: () => void;
  onSave: (account: Account, email: string) => Promise<void>;
}) {
  const [form] = Form.useForm<{ emailRecipient: string }>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!account) return;
    form.setFieldsValue({ emailRecipient: account.emailRecipient || '' });
  }, [account, form]);

  const submit = async () => {
    if (!account) return;
    const values = await form.validateFields();
    setSaving(true);
    try {
      await onSave(account, values.emailRecipient?.trim() || '');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      centered
      destroyOnClose
      okButtonProps={{ loading: saving || loading }}
      okText="保存"
      onCancel={onClose}
      onOk={() => void submit()}
      open={Boolean(account)}
      title="邮件通知设置"
    >
      <p className="modal-description">
        进京证续签结果会发送到这个邮箱。留空则不接收邮件通知，
        不影响自动续签。
      </p>
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          label="收件邮箱"
          name="emailRecipient"
          rules={[
            {
              validator: async (_, value: string) => {
                const address = String(value || '').trim();
                if (!address) return; // Empty disables notifications.
                if (!/^\S+@\S+\.\S+$/.test(address)) {
                  throw new Error('请输入有效的邮箱地址');
                }
              },
            },
          ]}
        >
          <Input allowClear maxLength={254} placeholder="不填则不发送邮件" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

export function VehiclePage({
  dashboard,
  hideActions = false,
  loading,
  onRefresh,
  onSaveEmail,
  onSelect,
  onToggleAutoRenew,
  selectedVehicleId,
}: VehiclePageProps) {
  const isMobile = useIsMobile();
  const [accountFilter, setAccountFilter] = useState<string>();
  const [emailAccount, setEmailAccount] = useState<Account | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>();
  const vehicles = useMemo(
    () => dashboard.accounts.flatMap((account) => account.vehicles),
    [dashboard.accounts],
  );
  const accountMap = useMemo(
    () => new Map(dashboard.accounts.map((account) => [account.id, account])),
    [dashboard.accounts],
  );
  const filteredVehicles = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return vehicles.filter((vehicle) => {
      const matchesQuery =
        !keyword ||
        vehicle.licenseNumber.toLowerCase().includes(keyword) ||
        vehicle.accountName.toLowerCase().includes(keyword);
      const matchesAccount = !accountFilter || vehicle.accountId === accountFilter;
      const matchesStatus =
        !statusFilter || getVehicleStatus(vehicle).key === statusFilter;
      return matchesQuery && matchesAccount && matchesStatus;
    });
  }, [accountFilter, query, statusFilter, vehicles]);

  const activeCount = vehicles.filter(
    (vehicle) => getVehicleStatus(vehicle).key === 'active',
  ).length;
  const pendingCount = vehicles.filter(
    (vehicle) => getVehicleStatus(vehicle).key === 'pending',
  ).length;
  const attentionVehicles = vehicles.filter(
    (vehicle) => getVehicleStatus(vehicle).key === 'attention',
  );

  const columns: ColumnsType<Vehicle> = [
    {
      dataIndex: 'licenseNumber',
      key: 'licenseNumber',
      render: (licenseNumber: string, vehicle) => (
        <Space size={8}>
          <strong className="plate-number">{licenseNumber}</strong>
          {vehicle.preferred ? <Tag color="blue">首选</Tag> : null}
        </Space>
      ),
      title: '车牌号',
      width: 110,
    },
    {
      dataIndex: 'accountName',
      key: 'accountName',
      render: (accountName: string, vehicle) => {
        const account = accountMap.get(vehicle.accountId);
        return (
          <div className="account-cell">
            <strong>{accountName}</strong>
            <span>{account?.phone || '—'}</span>
          </div>
        );
      },
      title: '所属账号',
      width: 105,
    },
    {
      key: 'status',
      render: (_, vehicle) => {
        const status = getVehicleStatus(vehicle);
        const failureReason = status.key === 'attention'
          ? getVehicleFailureReason(vehicle)
          : '';
        const statusTag = <Tag color={status.color}>{status.label}</Tag>;
        return failureReason ? (
          <Tooltip title={failureReason}>{statusTag}</Tooltip>
        ) : statusTag;
      },
      title: '证件状态',
      width: 115,
    },
    {
      key: 'validity',
      render: (_, vehicle) => {
        const record = getLatestRecord(vehicle);
        return record ? (
          <div className="validity-cell">
            <span>{record.validFrom || '—'}</span>
            <span>至 {record.validTo || '—'}</span>
          </div>
        ) : (
          '—'
        );
      },
      title: '进京证有效期',
      width: 120,
    },
    {
      dataIndex: 'remainingTimes',
      key: 'remainingTimes',
      render: (remainingTimes: string) => remainingTimes || '—',
      title: '剩余次数',
      width: 65,
    },
    {
      key: 'autoRenew',
      render: (_, vehicle) => {
        const account = accountMap.get(vehicle.accountId);
        if (!account) return '—';
        // Portal users cannot toggle auto-renewal; they configure where the
        // notification email goes instead.
        if (hideActions) {
          return (
            <span onClick={(event) => event.stopPropagation()}>
              <Button
                disabled={loading}
                onClick={() => setEmailAccount(account)}
                size="small"
                type="link"
              >
                {account.emailRecipient ? '修改邮箱' : '设置邮箱'}
              </Button>
            </span>
          );
        }
        return (
          <Tooltip title="此开关对所属账号生效">
            <span onClick={(event) => event.stopPropagation()}>
              <Switch
                checked={account.autoRenew}
                disabled={loading}
                onChange={(checked) => onToggleAutoRenew(account, checked)}
                size="small"
              />
            </span>
          </Tooltip>
        );
      },
      title: hideActions ? '邮件通知' : '自动续签',
      width: hideActions ? 110 : 75,
    },
    {
      key: 'nextRenewal',
      render: (_, vehicle) => {
        const account = accountMap.get(vehicle.accountId);
        return account ? (
          <NextRenewalCell
            account={account}
            dashboard={dashboard}
            vehicle={vehicle}
          />
        ) : (
          '—'
        );
      },
      title: (
        <Tooltip title="按当前进京证有效期结束日和自动调度时段估算；系统会先检查状态，仅在符合条件时提交续签">
          预计下次续签
        </Tooltip>
      ),
      width: 135,
    },
    {
      key: 'lastExecution',
      render: (_, vehicle) => (
        <div className="last-run-cell">
          <span>{formatDateTime(vehicle.lastExecution?.timestamp)}</span>
          {vehicle.lastExecution ? (
            <small>{vehicle.lastExecution.result === 'failure' ? '执行失败' : '执行完成'}</small>
          ) : null}
        </div>
      ),
      title: '最近执行',
      width: 95,
    },
    ...(hideActions
      ? []
      : [
          {
            fixed: 'right' as const,
            key: 'action',
            render: (_: unknown, vehicle: Vehicle) => (
              <Button onClick={() => onSelect(vehicle)} type="link">
                查看
              </Button>
            ),
            title: '操作',
            width: 55,
          },
        ]),
  ];

  const metrics = [
    { color: 'blue', icon: <CarOutlined />, label: '全部车辆', value: vehicles.length },
    { color: 'green', icon: <CheckCircleOutlined />, label: '证件有效', value: activeCount },
    { color: 'orange', icon: <ClockCircleOutlined />, label: '待生效', value: pendingCount },
    { color: 'red', icon: <ExclamationCircleOutlined />, label: '需处理', value: attentionVehicles.length },
  ];

  return (
    <div className="page-shell vehicle-page">
      <div className="page-heading">
        <div>
          <h1>车辆续签管理</h1>
          <p>集中查看车辆证件状态，并在需要时执行续签</p>
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={onRefresh}>
            刷新
          </Button>
        </Space>
      </div>

      <div className="metric-grid">
        {metrics.map((metric) => (
          <Card className={`metric-card metric-${metric.color}`} key={metric.label}>
            <div className="metric-icon">{metric.icon}</div>
            <div>
              <span>{metric.label}</span>
              <strong>{metric.value}</strong>
            </div>
          </Card>
        ))}
      </div>

      <Card className="vehicle-table-card" styles={{ body: { padding: 0 } }}>
        <div className="table-toolbar">
          <Input
            allowClear
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索车牌 / 账号"
            prefix={<SearchOutlined />}
            value={query}
          />
          <Select
            allowClear
            onChange={(value) => setAccountFilter(value || undefined)}
            options={[
              { label: '全部账号', value: '' },
              ...dashboard.accounts.map((account) => ({
                label: account.name,
                value: account.id,
              })),
            ]}
            placeholder="全部账号"
            value={accountFilter}
          />
          <Select
            allowClear
            onChange={(value) => setStatusFilter(value || undefined)}
            options={[
              { label: '全部状态', value: '' },
              { label: '证件有效', value: 'active' },
              { label: '待生效 / 审核中', value: 'pending' },
              { label: '需要处理', value: 'attention' },
            ]}
            placeholder="全部状态"
            value={statusFilter}
          />
          <Button
            onClick={() => {
              setQuery('');
              setAccountFilter(undefined);
              setStatusFilter(undefined);
            }}
          >
            重置
          </Button>
        </div>
        {isMobile ? (
          <div className="vehicle-card-list">
            {filteredVehicles.length === 0 ? (
              <Empty description="没有符合条件的车辆" />
            ) : (
              filteredVehicles.map((vehicle) => {
                const account = accountMap.get(vehicle.accountId);
                const status = getVehicleStatus(vehicle);
                return (
                  <div
                    className="vehicle-mobile-card"
                    key={`${vehicle.accountId}-${vehicle.vehicleId}`}
                    onClick={hideActions ? undefined : () => onSelect(vehicle)}
                    role={hideActions ? undefined : 'button'}
                  >
                    <div className="vehicle-mobile-head">
                      <strong>{vehicle.licenseNumber}</strong>
                      <Tag
                        color={
                          status.color === 'success'
                            ? 'success'
                            : status.color === 'warning'
                              ? 'warning'
                              : 'error'
                        }
                      >
                        {status.label}
                      </Tag>
                    </div>
                    <div className="vehicle-mobile-row">
                      <span>有效期</span>
                      <span>
                        {formatRenewalRange(vehicle) || '暂无证件'}
                      </span>
                    </div>
                    <div className="vehicle-mobile-row">
                      <span>剩余次数</span>
                      <span>{vehicle.remainingTimes || '—'}</span>
                    </div>
                    <div className="vehicle-mobile-row">
                      <span>预计下次续签</span>
                      <span>
                        {account ? (
                          <NextRenewalCell
                            account={account}
                            dashboard={dashboard}
                            vehicle={vehicle}
                          />
                        ) : (
                          '—'
                        )}
                      </span>
                    </div>
                    {account ? (
                      <div className="vehicle-mobile-row">
                        <span>{hideActions ? '邮件通知' : '自动续签'}</span>
                        {hideActions ? (
                          <Button
                            disabled={loading}
                            onClick={() => setEmailAccount(account)}
                            size="small"
                            type="link"
                          >
                            {account.emailRecipient
                              ? account.emailRecipient
                              : '未设置，点击添加'}
                          </Button>
                        ) : (
                          <Switch
                            checked={account.autoRenew}
                            disabled={loading}
                            onChange={(checked) =>
                              void onToggleAutoRenew(account, checked)
                            }
                            size="small"
                          />
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <Table<Vehicle>
            columns={columns}
            dataSource={filteredVehicles}
            loading={loading}
            onRow={(vehicle) =>
              hideActions
                ? {}
                : { onClick: () => onSelect(vehicle) }
            }
            pagination={{
              hideOnSinglePage: true,
              pageSize: 20,
              showTotal: (total) => `共 ${total} 辆`,
            }}
            rowClassName={(vehicle) =>
              vehicle.vehicleId === selectedVehicleId ? 'selected-vehicle-row' : ''
            }
            rowKey={(vehicle) => `${vehicle.accountId}-${vehicle.vehicleId}`}
            scroll={{ x: 875 }}
            size="middle"
          />
        )}
      </Card>

      {onSaveEmail ? (
        <EmailSettingsModal
          account={emailAccount}
          loading={loading}
          onClose={() => setEmailAccount(null)}
          onSave={onSaveEmail}
        />
      ) : null}
    </div>
  );
}
