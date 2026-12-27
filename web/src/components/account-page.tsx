import {
  ArrowLeftOutlined,
  DeleteOutlined,
  EditOutlined,
  EnvironmentOutlined,
  KeyOutlined,
  MoreOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Dropdown,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useState } from 'react';

import type {
  Account,
  AccountCreateInput,
  AccountUpdateInput,
  MapConfig,
  SelectableTripProfileMode,
  TripProfile,
  TripProfileUpdateInput,
} from '../types';
import { TripProfileFields, tripProfileToInput } from './trip-profile-fields';

function formatBeijingDateTime(value?: string | null) {
  if (!value) return '未刷新';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date).replaceAll('/', '-');
}

interface AccountPageProps {
  accounts: Account[];
  defaultTripProfile: TripProfile | null;
  loading: boolean;
  mapConfig: MapConfig;
  onAdd: (values: AccountCreateInput) => Promise<void>;
  onRefreshStatus: (account: Account) => Promise<void>;
  onTestEmail: (account: Account) => Promise<void>;
  onDelete: (account: Account) => Promise<void>;
  onRelogin: (account: Account, password: string) => Promise<void>;
  onToggle: (account: Account, checked: boolean) => Promise<void>;
  onUpdate: (account: Account, values: AccountUpdateInput) => Promise<void>;
  onUpdateTripProfile: (
    account: Account,
    values: TripProfileUpdateInput,
  ) => Promise<void>;
}

function DefaultTripProfileSummary({ profile }: { profile: TripProfile }) {
  return (
    <div className="default-trip-profile-summary">
      <div>
        <span>在京地址</span>
        <strong>{profile.in_beijing_address.address}</strong>
      </div>
      <div>
        <span>进京目的地</span>
        <strong>{profile.destination.address}</strong>
      </div>
      <div>
        <span>目的地区县 / 进京目的</span>
        <strong>{profile.destination.area} · {profile.purpose.name}</strong>
      </div>
    </div>
  );
}

function TripProfileModeSelector({
  defaultTripProfile,
}: {
  defaultTripProfile: TripProfile | null;
}) {
  const form = Form.useFormInstance();
  const mode = Form.useWatch('tripProfileMode', form) as SelectableTripProfileMode;
  return (
    <>
      <Form.Item
        label="出行配置"
        name="tripProfileMode"
        rules={[{ required: true, message: '请选择出行配置方式' }]}
      >
        <Radio.Group className="trip-profile-mode-group">
          <Radio value="default">
            <strong>使用系统默认配置（推荐）</strong>
            <span>使用系统设置中的在京地址、进京目的地和进京目的</span>
          </Radio>
          <Radio value="custom">
            <strong>自定义出行配置</strong>
            <span>为这个账号单独设置地址、目的地和进京目的</span>
          </Radio>
        </Radio.Group>
      </Form.Item>
      {mode === 'default' && (defaultTripProfile ? (
        <DefaultTripProfileSummary profile={defaultTripProfile} />
      ) : '系统默认出行信息尚未配置，配置后才会自动续签。')}
    </>
  );
}

export function AccountPage({
  accounts,
  defaultTripProfile,
  loading,
  mapConfig,
  onAdd,
  onRefreshStatus,
  onTestEmail,
  onDelete,
  onRelogin,
  onToggle,
  onUpdate,
  onUpdateTripProfile,
}: AccountPageProps) {
  const [addForm] = Form.useForm<AccountCreateInput>();
  const [editForm] = Form.useForm<AccountUpdateInput>();
  const [loginForm] = Form.useForm<{ password: string }>();
  const [emailForm] = Form.useForm<{ emailRecipient: string }>();
  const [tripForm] = Form.useForm<TripProfileUpdateInput>();
  const [addOpen, setAddOpen] = useState(false);
  const [addStep, setAddStep] = useState<'account' | 'trip'>('account');
  const [deleteAccount, setDeleteAccount] = useState<Account | null>(null);
  const [editAccount, setEditAccount] = useState<Account | null>(null);
  const [loginAccount, setLoginAccount] = useState<Account | null>(null);
  const [emailAccount, setEmailAccount] = useState<Account | null>(null);
  const [tripAccount, setTripAccount] = useState<Account | null>(null);
  const addTripProfileMode = Form.useWatch('tripProfileMode', addForm);
  const tripProfileMode = Form.useWatch('tripProfileMode', tripForm);

  useEffect(() => {
    if (editAccount) {
      editForm.setFieldsValue({
        autoRenew: editAccount.autoRenew,
        entryType: editAccount.entryType,
        name: editAccount.name,
      });
    }
  }, [editAccount, editForm]);

  useEffect(() => {
    if (tripAccount) {
      tripForm.setFieldsValue({
        ...tripProfileToInput(
          tripAccount.tripProfileMode === 'custom' ? tripAccount.tripProfile : null,
        ),
        tripProfileMode: tripAccount.tripProfileMode === 'default'
          ? 'default'
          : 'custom',
      });
    }
  }, [tripAccount, tripForm]);

  const closeAddModal = () => {
    addForm.resetFields();
    setAddStep('account');
    setAddOpen(false);
  };

  const openEmailModal = (account: Account) => {
    emailForm.setFieldsValue({ emailRecipient: account.emailRecipient || '' });
    setEmailAccount(account);
  };

  const columns: ColumnsType<Account> = [
    {
      dataIndex: 'name',
      key: 'name',
      render: (name: string) => (
        <span className="account-name-cell" title={name}>{name}</span>
      ),
      title: '账号名称',
      width: 140,
    },
    {
      dataIndex: 'phone',
      key: 'phone',
      render: (phone: string) => <span className="account-phone-cell">{phone}</span>,
      title: '手机号',
      width: 128,
    },
    {
      key: 'login',
      render: (_, account) =>
        account.error ? <Tag color="error">状态异常</Tag> : <Tag color="success">已登录</Tag>,
      title: '登录状态',
      width: 96,
    },
    { dataIndex: 'entryType', key: 'entryType', title: '进京证类型', width: 110 },
    {
      key: 'tripProfile',
      render: (_, account) => account.tripProfileMode === 'default'
        ? <Tag color="blue">系统默认</Tag>
        : <Tag color="success">自定义</Tag>,
      title: '出行配置',
      width: 110,
    },
    {
      key: 'refresh',
      render: (_, account) => (
        <div className="account-refresh-cell" title={account.error || undefined}>
          <span>{formatBeijingDateTime(account.lastRefreshedAt)}</span>
          {account.error ? <Tag color="error">刷新失败</Tag> : <Tag color="success">正常</Tag>}
        </div>
      ),
      title: '状态刷新',
      width: 160,
    },
    {
      key: 'email',
      render: (_, account) => (
        <div className="account-email-cell">
          {account.emailRecipient ? (
            <>
              <span>{account.emailRecipient}</span>
              <Tag
                color={account.emailTest?.status === 'success' ? 'success' : 'warning'}
              >
                {account.emailTest?.status === 'success' ? '已验证' : '待测试'}
              </Tag>
            </>
          ) : (
            <Tag>未设置（不发送邮件）</Tag>
          )}
          <Button
            disabled={loading}
            onClick={() => openEmailModal(account)}
            size="small"
            type="link"
          >
            {account.emailRecipient ? '修改邮箱' : '设置邮箱'}
          </Button>
          <Button
            disabled={loading}
            onClick={() => onRefreshStatus(account)}
            size="small"
            type="link"
          >
            刷新状态
          </Button>
          {account.emailRecipient ? (
            <Button
              disabled={loading}
              onClick={() => onTestEmail(account)}
              size="small"
              type="link"
            >
              发送测试邮件
            </Button>
          ) : null}
        </div>
      ),
      title: '邮件通知',
      width: 230,
    },
    {
      key: 'vehicles',
      render: (_, account) => `${account.vehicles.length} 辆`,
      title: '关联车辆',
      width: 90,
    },
    {
      key: 'autoRenew',
      render: (_, account) => (
        <Switch
          checked={account.autoRenew}
          disabled={loading}
          onChange={(checked) => onToggle(account, checked)}
          size="small"
        />
      ),
      title: '自动续签',
      width: 100,
    },
    {
      fixed: 'right',
      key: 'actions',
      render: (_, account) => {
        const items = [
          {
            icon: <KeyOutlined />,
            key: 'password',
            label: '修改京通密码',
          },
          { type: 'divider' as const },
          {
            danger: true,
            disabled: loading,
            icon: <DeleteOutlined />,
            key: 'delete',
            label: '删除账号',
          },
        ];

        return (
          <Space className="account-actions" size={4}>
            <Button
              icon={<EnvironmentOutlined />}
              onClick={() => setTripAccount(account)}
              size="small"
              type="text"
            >
              出行配置
            </Button>
            <Button
              icon={<EditOutlined />}
              onClick={() => setEditAccount(account)}
              size="small"
              type="text"
            >
              编辑
            </Button>
            <Dropdown
              menu={{
                items,
                onClick: ({ key }) => {
                  if (key === 'password') setLoginAccount(account);
                  if (key === 'delete') setDeleteAccount(account);
                },
              }}
              trigger={['click']}
            >
              <Button icon={<MoreOutlined />} size="small" type="text">
                更多
              </Button>
            </Dropdown>
          </Space>
        );
      },
      title: '操作',
      width: 280,
    },
  ];

  return (
    <div className="page-shell">
      <div className="page-heading">
        <div>
          <h1>账号管理</h1>
          <p>管理北京通业务账号和自动续签配置</p>
        </div>
        <Button
          icon={<PlusOutlined />}
          onClick={() => setAddOpen(true)}
          type="primary"
        >
          添加账号
        </Button>
      </div>
      <Card styles={{ body: { padding: 0 } }}>
        <Table
          columns={columns}
          dataSource={accounts}
          locale={{ emptyText: '尚未添加北京通账号' }}
          pagination={false}
          rowKey="id"
          scroll={{ x: 1234 }}
        />
      </Card>

      <Modal
        cancelButtonProps={{ disabled: loading }}
        cancelText="取消"
        centered
        className="account-delete-modal"
        closable={!loading}
        destroyOnClose
        keyboard={!loading}
        maskClosable={!loading}
        okButtonProps={{ danger: true, loading }}
        okText="确认删除账号"
        onCancel={() => setDeleteAccount(null)}
        onOk={async () => {
          if (!deleteAccount) return;
          await onDelete(deleteAccount);
          setDeleteAccount(null);
        }}
        open={Boolean(deleteAccount)}
        title={(
          <Space size={10}>
            <DeleteOutlined className="account-delete-modal-icon" />
            <span>确认删除账号？</span>
          </Space>
        )}
        width={520}
      >
        <Alert
          description="删除后，该账号的自动续签将立即停止。"
          message="这是一个重要操作，请确认账号信息"
          showIcon
          type="error"
        />
        <div className="account-delete-summary">
          <div>
            <span>账号名称</span>
            <strong>{deleteAccount?.name || '—'}</strong>
          </div>
          <div>
            <span>手机号</span>
            <strong>{deleteAccount?.phone || '—'}</strong>
          </div>
          <div>
            <span>关联车辆</span>
            <strong>{deleteAccount?.vehicles.length || 0} 辆</strong>
          </div>
        </div>
        <p className="account-delete-note">
          账号及关联车辆会从本管理后台移除，但不会删除北京交管平台中的车辆和进京证记录。重新添加账号后，车辆会再次显示。
        </p>
      </Modal>

      <Modal
        centered
        destroyOnClose
        maskClosable={!loading}
        okButtonProps={{ loading }}
        okText={addStep === 'account' && addTripProfileMode === 'custom'
          ? '下一步：填写出行信息'
          : '登录并添加'}
        onCancel={closeAddModal}
        onOk={async () => {
          if (addStep === 'account' && addTripProfileMode === 'custom') {
            await addForm.validateFields();
            addForm.setFieldsValue({ purposeCode: '06', purposeName: '其它' });
            setAddStep('trip');
            return;
          }
          addForm.submit();
        }}
        open={addOpen}
        title={addStep === 'trip' ? '填写自定义出行信息' : '添加北京通账号'}
        width={addStep === 'trip' ? 720 : 600}
      >
        <Form
          className={addStep === 'trip' ? 'trip-profile-form' : undefined}
          form={addForm}
          initialValues={{ tripProfileMode: 'default' }}
          layout="vertical"
          onFinish={async (values) => {
            await onAdd(values);
            closeAddModal();
          }}
        >
          {addStep === 'account' ? (
            <>
              <Form.Item
                extra="填写账号使用人的姓名，留空时使用北京通手机号。"
                label="账号名称（选填）"
                name="name"
              >
                <Input maxLength={40} placeholder="例如：张三" />
              </Form.Item>
              <Form.Item
                label="北京通手机号"
                name="phone"
                normalize={(value) => String(value || '').trim()}
                rules={[
                  { required: true, message: '请输入北京通手机号' },
                  { pattern: /^1\d{10}$/, message: '请输入有效的 11 位手机号' },
                ]}
              >
                <Input autoComplete="username" inputMode="numeric" maxLength={11} />
              </Form.Item>
              <Form.Item
                label="北京通密码"
                name="password"
                rules={[{ required: true, message: '请输入北京通密码' }]}
              >
                <Input.Password autoComplete="new-password" maxLength={256} />
              </Form.Item>
              <Alert
                description="系统会先读取北京交管账号已有车辆；已有车辆时会直接使用第一辆。只有账号没有车辆时，才会使用以下资料绑定一辆车。"
                message="车辆资料（账号无已绑定车辆时必填）"
                showIcon
                type="info"
              />
              <div className="form-grid">
                <Form.Item
                  label="车牌号码"
                  name="licenseNumber"
                  normalize={(value) => String(value || '').trim().toUpperCase()}
                  rules={[]}
                >
                  <Input maxLength={8} placeholder="无已绑定车辆时必填，例如：京A12345" />
                </Form.Item>
                <Form.Item
                  label="号牌种类"
                  name="licensePlateType"
                  initialValue="02"
                  rules={[]}
                >
                  <Select options={[
                    { label: '小型汽车', value: '02' },
                    { label: '小型新能源汽车', value: '52' },
                    { label: '大型汽车', value: '01' },
                    { label: '大型新能源汽车', value: '51' },
                    { label: '外籍汽车', value: '06' },
                    { label: '低速车', value: '13' },
                  ]} />
                </Form.Item>
                <Form.Item
                  label="发动机号后 6 位"
                  name="engineNumber"
                  rules={[]}
                >
                  <Input maxLength={32} placeholder="A12B34" />
                </Form.Item>
                <Form.Item
                  label="品牌型号"
                  name="brand"
                  rules={[]}
                >
                  <Input maxLength={64} placeholder="按行驶证填写" />
                </Form.Item>
                <Form.Item
                  label="注册日期"
                  name="registrationDate"
                  rules={[]}
                >
                  <Input type="date" />
                </Form.Item>
                <Form.Item
                  label="车辆类型"
                  name="vehicleType"
                  initialValue="01"
                  rules={[]}
                >
                  <Select options={[
                    { label: '客车', value: '01' },
                    { label: '货车', value: '02' },
                  ]} />
                </Form.Item>
              </div>
              <Form.Item
                label="进京证状态收件邮箱"
                name="emailRecipient"
                rules={[
                  { required: true, message: '请输入收件邮箱' },
                  { type: 'email', message: '请输入有效邮箱地址' },
                ]}
              >
                <Input autoComplete="email" placeholder="例如：name@example.com" />
              </Form.Item>
              <TripProfileModeSelector defaultTripProfile={defaultTripProfile} />
              <Alert
                message="账号添加成功后将默认开启自动续签，进京证类型使用六环外；之后可在账号管理中修改。"
                showIcon
                type="info"
              />
            </>
          ) : (
            <>
              <Button
                className="trip-profile-back"
                icon={<ArrowLeftOutlined />}
                onClick={() => setAddStep('account')}
                type="link"
              >
                返回账号信息
              </Button>
              <Alert
                className="modal-inline-alert"
                message="该出行信息仅用于当前账号，保存后仍可在账号管理中修改或恢复系统默认。"
                showIcon
                type="info"
              />
              <TripProfileFields mapConfig={mapConfig} />
            </>
          )}
        </Form>
      </Modal>

      <Modal
        centered
        destroyOnClose
        maskClosable={!loading}
        okButtonProps={{ loading }}
        okText="保存出行配置"
        onCancel={() => setTripAccount(null)}
        onOk={() => tripForm.submit()}
        open={Boolean(tripAccount)}
        title={`出行配置 · ${tripAccount?.name || ''}`}
        width={720}
      >
        <Alert
          className="modal-inline-alert"
          message="定时续签会使用当前选择的配置；手动执行时仍可临时修改。"
          showIcon
          type={tripAccount?.tripProfileConfigured ? 'info' : 'warning'}
        />
        <Form
          className="trip-profile-form"
          form={tripForm}
          layout="vertical"
          onFinish={async (values) => {
            if (!tripAccount) return;
            await onUpdateTripProfile(tripAccount, values);
            setTripAccount(null);
          }}
          preserve={false}
        >
          <TripProfileModeSelector defaultTripProfile={defaultTripProfile} />
          {tripProfileMode === 'custom' ? (
            <TripProfileFields mapConfig={mapConfig} />
          ) : null}
        </Form>
      </Modal>

      <Modal
        centered
        destroyOnClose
        maskClosable={!loading}
        okButtonProps={{ loading }}
        okText="保存修改"
        onCancel={() => setEditAccount(null)}
        onOk={() => editForm.submit()}
        open={Boolean(editAccount)}
        title="编辑账号"
      >
        <Form
          form={editForm}
          layout="vertical"
          onFinish={async (values) => {
            if (!editAccount) return;
            await onUpdate(editAccount, values);
            setEditAccount(null);
          }}
          preserve={false}
        >
          <Form.Item
            label="账号名称"
            name="name"
            rules={[{ required: true, message: '请输入账号名称' }]}
          >
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item label="手机号">
            <Input disabled value={editAccount?.phone} />
          </Form.Item>
          <Form.Item label="进京证类型" name="entryType">
            <Select options={['六环外', '六环内'].map((value) => ({ value }))} />
          </Form.Item>
          <Form.Item label="自动续签" name="autoRenew" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        centered
        destroyOnClose
        maskClosable={!loading}
        okButtonProps={{ loading }}
        okText="确认修改"
        onCancel={() => setLoginAccount(null)}
        onOk={() => loginForm.submit()}
        open={Boolean(loginAccount)}
        title={`修改京通密码 · ${loginAccount?.name || ''}`}
      >
        <p className="modal-description">
          手机号：{loginAccount?.phone}。新密码验证成功后才会替换当前凭据。
        </p>
        <Form
          form={loginForm}
          layout="vertical"
          onFinish={async ({ password }) => {
            if (!loginAccount) return;
            await onRelogin(loginAccount, password);
            loginForm.resetFields();
            setLoginAccount(null);
          }}
          preserve={false}
        >
          <Form.Item
            label="北京通密码"
            name="password"
            rules={[{ required: true, message: '请输入北京通密码' }]}
          >
            <Input.Password autoComplete="current-password" maxLength={256} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        centered
        destroyOnClose
        maskClosable={!loading}
        okButtonProps={{ loading }}
        okText="保存"
        onCancel={() => setEmailAccount(null)}
        onOk={() => emailForm.submit()}
        open={Boolean(emailAccount)}
        title={`通知邮箱 · ${emailAccount?.name || ''}`}
      >
        <p className="modal-description">
          续签结果会发送到该邮箱。留空则关闭邮件通知，不影响自动续签。
        </p>
        <Form
          form={emailForm}
          layout="vertical"
          onFinish={async ({ emailRecipient }) => {
            if (!emailAccount) return;
            await onUpdate(emailAccount, {
              autoRenew: emailAccount.autoRenew,
              emailRecipient: emailRecipient?.trim() || '',
              entryType: emailAccount.entryType,
              name: emailAccount.name,
            });
            emailForm.resetFields();
            setEmailAccount(null);
          }}
          preserve={false}
        >
          <Form.Item
            extra="填写后建议先点「发送测试邮件」确认能收到"
            label="收件邮箱"
            name="emailRecipient"
            rules={[
              {
                message: '请输入有效的邮箱地址',
                validator: async (_, value: string) => {
                  const address = String(value || '').trim();
                  // Empty is valid: it disables email notifications.
                  if (!address) return;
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
    </div>
  );
}
