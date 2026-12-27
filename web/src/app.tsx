import {
  CarOutlined,
  FileTextOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SettingOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import {
  App as AntApp,
  Avatar,
  Badge,
  Button,
  Layout,
  Menu,
  Skeleton,
  Space,
  Spin,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { dashboardApi } from './api';
import { appPath, logicalPath } from './base-path';
import { AccountPage } from './components/account-page';
import { LoginPage, type PortalLoginValues } from './components/login-page';
import {
  AuditPage,
  SystemPage,
} from './components/secondary-pages';
import { VehicleDrawer } from './components/vehicle-drawer';
import { VehiclePage } from './components/vehicle-page';
import type {
  Account,
  AccountCreateInput,
  AccountUpdateInput,
  AppView,
  AuditPageData,
  AuditQuery,
  Dashboard,
  TripProfileInput,
  TripProfileUpdateInput,
  Vehicle,
} from './types';

const { Content, Header, Sider } = Layout;

const viewPaths: Record<AppView, string> = {
  accounts: '/accounts',
  audit: '/logs',
  system: '/system',
  vehicles: '/vehicles',
};

/** Administrator routes are namespaced under /admin. */
const adminViewPaths: Record<AppView, string> = {
  accounts: '/admin/accounts',
  audit: '/admin/logs',
  system: '/admin/system',
  vehicles: '/admin/vehicles',
};

export type AccessRole = 'admin' | 'portal';

function isAdminPath(pathname: string) {
  const path = logicalPath(pathname);
  return path === '/admin' || path.startsWith('/admin/');
}

function getViewFromPathname(pathname: string): AppView {
  const normalizedPathname = logicalPath(pathname).replace(/\/+$/, '') || '/';
  if (normalizedPathname === '/audit') return 'audit';
  const matchedView = Object.entries(viewPaths).find(
    ([, path]) => path === normalizedPathname,
  );
  return (matchedView?.[0] as AppView | undefined) || 'accounts';
}

function getAdminViewFromPathname(pathname: string): AppView {
  const normalized = logicalPath(pathname).replace(/\/+$/, '') || '/admin';
  if (normalized === '/admin/audit' || normalized === '/admin/logs') {
    return 'audit';
  }
  const matched = Object.entries(adminViewPaths).find(
    ([, path]) => path === normalized,
  );
  return (matched?.[0] as AppView | undefined) || 'accounts';
}

export function App() {
  return (
    <AntApp>
      <Application />
    </AntApp>
  );
}

function Application() {
  const { message } = AntApp.useApp();
  const [authStatus, setAuthStatus] = useState<'checking' | 'authenticated' | 'unauthenticated'>('checking');
  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [role, setRole] = useState<AccessRole>('portal');
  const [username, setUsername] = useState('');

  useEffect(() => {
    let active = true;
    dashboardApi.getSession()
      .then((session) => {
        if (!active) return;
        setUsername(session.username);
        setRole(session.role === 'admin' ? 'admin' : 'portal');
        setAuthStatus(session.authenticated ? 'authenticated' : 'unauthenticated');
      })
      .catch(() => {
        if (active) setAuthStatus('unauthenticated');
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const handleUnauthorized = () => {
      setUsername('');
      setLoginError('登录状态已失效，请重新登录');
      setAuthStatus('unauthenticated');
    };
    window.addEventListener('auto-bj-pass:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('auto-bj-pass:unauthorized', handleUnauthorized);
  }, []);

  /** Portal entry: 北京通 phone + password, or self-registration. */
  const handlePortalLogin = async (values: PortalLoginValues) => {
    setLoginLoading(true);
    setLoginError('');
    try {
      const session = await dashboardApi.portalAuth(values);
      setUsername(session.username);
      const nextRole: AccessRole = session.role === 'admin' ? 'admin' : 'portal';
      setRole(nextRole);
      window.history.replaceState(
        null,
        '',
        appPath(nextRole === 'admin' ? adminViewPaths.accounts : '/'),
      );
      setAuthStatus('authenticated');
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : '登录失败，请稍后重试');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleAdminLogin = async (nextUsername: string, password: string) => {
    setLoginLoading(true);
    setLoginError('');
    try {
      const session = await dashboardApi.login(nextUsername, password);
      setUsername(session.username);
      setRole(session.role === 'admin' ? 'admin' : 'portal');
      window.history.replaceState(null, '', appPath(adminViewPaths.accounts));
      setAuthStatus('authenticated');
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : '登录失败，请稍后重试');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await dashboardApi.logout();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '退出失败');
      return;
    }
    const wasAdmin = isAdminPath(window.location.pathname);
    setUsername('');
    setLoginError('');
    setAuthStatus('unauthenticated');
    if (wasAdmin) window.history.replaceState(null, '', appPath('/admin'));
  };

  if (authStatus === 'checking') {
    return (
      <div className="auth-loading">
        <div className="auth-loading-mark"><CarOutlined /></div>
        <Spin size="large" />
        <span>正在建立安全连接…</span>
      </div>
    );
  }

  if (authStatus === 'unauthenticated') {
    return (
      <LoginPage
        adminOnly={isAdminPath(window.location.pathname)}
        error={loginError}
        loading={loginLoading}
        onAdminSubmit={handleAdminLogin}
        onSubmit={handlePortalLogin}
      />
    );
  }

  return (
    <DashboardApplication
      onLogout={handleLogout}
      role={role}
      username={username}
    />
  );
}

interface DashboardApplicationProps {
  onLogout: () => Promise<void>;
  role: AccessRole;
  username: string;
}

function DashboardApplication({ onLogout, role, username }: DashboardApplicationProps) {
  const { message } = AntApp.useApp();
  const isAdmin = role === 'admin';
  const [activeView, setActiveView] = useState<AppView>(() =>
    isAdmin ? getAdminViewFromPathname(window.location.pathname) : 'vehicles',
  );
  const [audit, setAudit] = useState<AuditPageData>({
    items: [],
    page: 1,
    pageSize: 20,
    total: 0,
  });
  const [auditLoading, setAuditLoading] = useState(false);
  const auditRequestId = useRef(0);
  const [collapsed, setCollapsed] = useState(false);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [mutationLoading, setMutationLoading] = useState(false);
  const [selectedVehicle, setSelectedVehicle] = useState<Vehicle | null>(null);

  const navigateTo = useCallback((view: AppView, { replace = false } = {}) => {
    // Portal users have a single-page experience and never touch the URL.
    if (!isAdmin) {
      setActiveView(view);
      return;
    }
    const path = appPath(adminViewPaths[view]);
    if (window.location.pathname !== path) {
      window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
    }
    setActiveView(view);
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    const initialView = getAdminViewFromPathname(window.location.pathname);
    if (window.location.pathname !== appPath(adminViewPaths[initialView])) {
      navigateTo(initialView, { replace: true });
    }

    const handlePopState = () => {
      setActiveView(getAdminViewFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isAdmin, navigateTo]);

  useEffect(() => {
    if (activeView !== 'vehicles') setSelectedVehicle(null);
  }, [activeView]);

  const findVehicle = useCallback((data: Dashboard, current: Vehicle) => {
    return (
      data.accounts
        .flatMap((account) => account.vehicles)
        .find(
          (vehicle) =>
            vehicle.accountId === current.accountId &&
            vehicle.vehicleId === current.vehicleId,
        ) || null
    );
  }, []);

  const loadData = useCallback(
    async ({ quiet = false }: { quiet?: boolean } = {}) => {
      if (!quiet) setLoading(true);
      try {
        const nextDashboard = await dashboardApi.getDashboard();
        setDashboard(nextDashboard);
        setSelectedVehicle((current) => {
          if (current) return findVehicle(nextDashboard, current);
          return null;
        });
      } catch (error) {
        console.error(error);
        message.error(error instanceof Error ? error.message : '数据加载失败');
      } finally {
        setLoading(false);
      }
    },
    [findVehicle, message],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadAudit = useCallback(
    async (query: AuditQuery) => {
      const requestId = auditRequestId.current + 1;
      auditRequestId.current = requestId;
      setAuditLoading(true);
      try {
        const nextAudit = await dashboardApi.getAudit(query);
        if (requestId === auditRequestId.current) setAudit(nextAudit);
      } catch (error) {
        if (requestId === auditRequestId.current) {
          console.error(error);
          message.error(error instanceof Error ? error.message : '运行记录加载失败');
        }
      } finally {
        if (requestId === auditRequestId.current) setAuditLoading(false);
      }
    },
    [message],
  );

  const selectedAccount = useMemo(() => {
    if (!dashboard || !selectedVehicle) return null;
    return (
      dashboard.accounts.find(
        (account) => account.id === selectedVehicle.accountId,
      ) || null
    );
  }, [dashboard, selectedVehicle]);

  const handleMutation = useCallback(
    async (action: () => Promise<unknown>, successMessage: string) => {
      setMutationLoading(true);
      try {
        await action();
        message.success(successMessage);
        await loadData({ quiet: true });
      } catch (error) {
        console.error(error);
        message.error(error instanceof Error ? error.message : '操作失败');
        throw error;
      } finally {
        setMutationLoading(false);
      }
    },
    [loadData, message],
  );

  const handleAddAccount = async (values: AccountCreateInput) => {
    await handleMutation(
      () => dashboardApi.addAccount(values),
      `账号 ${values.name?.trim() || values.phone} 已保存；测试邮件状态请在账号列表查看`,
    );
  };

  const handleRefreshAccountStatus = async (account: Account) => {
    await handleMutation(
      () => dashboardApi.refreshAccountStatus(account.id),
      `账号 ${account.name} 的进京证状态已更新`,
    );
  };

  const handleTestAccountEmail = async (account: Account) => {
    await handleMutation(
      () => dashboardApi.testAccountEmail(account.id),
      `已向 ${account.emailRecipient} 发送测试邮件`,
    );
  };

  const handleRefreshStatuses = async () => {
    await handleMutation(
      async () => {
        const result = await dashboardApi.refreshStatuses();
        if (result.failed > 0) {
          throw new Error(`状态刷新完成：${result.succeeded} 个成功，${result.failed} 个失败`);
        }
      },
      '所有账号状态已刷新',
    );
  };

  const handleEditAccount = async (
    account: Account,
    values: AccountUpdateInput,
  ) => {
    await handleUpdateAccount(account.id, { ...values }, '账号配置已更新');
  };

  const handleUpdateTripProfile = async (
    account: Account,
    values: TripProfileUpdateInput,
  ) => {
    await handleMutation(
      () => dashboardApi.updateTripProfile(account.id, values),
      `账号 ${account.name} 的出行配置已保存`,
    );
  };

  const handleUpdateDefaultTripProfile = async (
    values: TripProfileInput,
  ) => {
    await handleMutation(
      () => dashboardApi.updateDefaultTripProfile(values),
      '系统默认出行配置已更新，使用系统默认的账号将在下次执行时使用新配置',
    );
  };

  const handleReloginAccount = async (account: Account, password: string) => {
    await handleMutation(
      () => dashboardApi.reloginAccount(account.id, password),
      `账号 ${account.name} 的京通密码已更新`,
    );
  };

  const handleDeleteAccount = async (account: Account) => {
    await handleMutation(
      () => dashboardApi.deleteAccount(account.id),
      `账号 ${account.name} 已从本机配置删除`,
    );
  };

  const handleUpdateAccount = async (
    accountId: string,
    values: AccountUpdateInput | Record<string, boolean | string>,
    successMessage: string,
  ) => {
    await handleMutation(
      () => dashboardApi.updateAccount(accountId, values),
      successMessage,
    );
  };

  const handleSaveEmail = async (account: Account, email: string) => {
    await handleMutation(
      () =>
        dashboardApi.updateAccount(account.id, {
          emailRecipient: email,
        }),
      email ? '邮件通知地址已保存' : '邮件通知已关闭',
    );
  };

  const handleToggleAutoRenew = async (account: Account, checked: boolean) => {
    await handleUpdateAccount(
      account.id,
      { autoRenew: checked },
      checked ? '自动续签已开启' : '自动续签已关闭',
    );
  };

  const handleRenewVehicle = async (
    vehicle: Vehicle,
    tripProfile: TripProfileInput,
    saveAsDefault: boolean,
  ) => {
    setMutationLoading(true);
    try {
      if (saveAsDefault) {
        await dashboardApi.updateTripProfile(vehicle.accountId, {
          ...tripProfile,
          tripProfileMode: 'custom',
        });
      }
      const result = await dashboardApi.renewVehicle(
        vehicle.accountId,
        vehicle.licenseNumber,
        tripProfile,
      );
      message.success(result.message || '检查完成');
      await loadData({ quiet: true });
      return true;
    } catch (error) {
      console.error(error);
      message.error(error instanceof Error ? error.message : '续签执行失败');
      return false;
    } finally {
      setMutationLoading(false);
    }
  };

  const adminMenuItems = [
    { icon: <TeamOutlined />, key: 'accounts', label: '账号管理' },
    { icon: <CarOutlined />, key: 'vehicles', label: '车辆管理' },
    { icon: <FileTextOutlined />, key: 'audit', label: '运行记录' },
    { icon: <SettingOutlined />, key: 'system', label: '系统设置' },
  ];
  // Portal users get a single read-only page: their vehicle permits.
  const portalMenuItems = [
    { icon: <CarOutlined />, key: 'vehicles', label: '我的进京证' },
  ];
  const menuItems = isAdmin ? adminMenuItems : portalMenuItems;

  const renderContent = () => {
    if (!dashboard) {
      return (
        <div className="initial-loading">
          <Skeleton active paragraph={{ rows: 8 }} />
        </div>
      );
    }
    if (activeView === 'audit') {
      return (
        <AuditPage
          accounts={dashboard.accounts}
          data={audit}
          loading={auditLoading}
          onQuery={loadAudit}
        />
      );
    }
    // Portal users have no audit or system pages; anything they cannot reach
    // from the menu falls back to their vehicle list.
    if (!isAdmin && (activeView === 'system')) {
      return (
        <VehiclePage
          dashboard={dashboard}
          hideActions
          loading={loading}
          onRefresh={() => { void loadData(); }}
          onSaveEmail={handleSaveEmail}
          onSelect={setSelectedVehicle}
          onToggleAutoRenew={handleToggleAutoRenew}
          selectedVehicleId={selectedVehicle?.vehicleId || null}
        />
      );
    }
    // The account page is administrator-only; portal users have no menu entry
// for it, and any stale view falls through to their vehicle list below.
    if (activeView === 'accounts' && isAdmin) {
      return (
        <AccountPage
          accounts={dashboard.accounts}
          defaultTripProfile={dashboard.defaultTripProfile}
          loading={mutationLoading}
          mapConfig={dashboard.mapConfig}
          onAdd={handleAddAccount}
          onRefreshStatus={handleRefreshAccountStatus}
          onTestEmail={handleTestAccountEmail}
          onDelete={handleDeleteAccount}
          onRelogin={handleReloginAccount}
          onToggle={handleToggleAutoRenew}
          onUpdate={handleEditAccount}
          onUpdateTripProfile={handleUpdateTripProfile}
        />
      );
    }
    if (activeView === 'system') {
      return (
        <SystemPage
          dashboard={dashboard}
          loading={loading}
          onRefresh={() => loadData()}
          onUpdateDefaultTripProfile={handleUpdateDefaultTripProfile}
          onViewLogs={() => navigateTo('audit')}
          saving={mutationLoading}
        />
      );
    }
    return (
      <VehiclePage
        dashboard={dashboard}
        loading={loading}
        onRefresh={() => {
          // The bulk refresh endpoint is administrator-only; a portal user
          // refreshes the single account they own.
          const ownAccount = dashboard.accounts[0];
          if (isAdmin) {
            void handleRefreshStatuses();
          } else if (ownAccount) {
            void handleRefreshAccountStatus(ownAccount);
          } else {
            void loadData();
          }
        }}
        hideActions={!isAdmin}
        onSaveEmail={isAdmin ? undefined : handleSaveEmail}
        onSelect={setSelectedVehicle}
        onToggleAutoRenew={handleToggleAutoRenew}
        selectedVehicleId={selectedVehicle?.vehicleId || null}
      />
    );
  };

  return (
    <Layout className="app-layout">
      <Sider
        breakpoint="lg"
        className="app-sider"
        collapsed={collapsed}
        collapsedWidth={72}
        onBreakpoint={setCollapsed}
        trigger={null}
        width={208}
      >
        <div className="brand-lockup">
          <div className="brand-icon"><CarOutlined /></div>
          {!collapsed ? (
            <div>
              <strong>AUTO BJ PASS</strong>
              <span>{isAdmin ? '车辆续签管理' : '我的进京证'}</span>
            </div>
          ) : null}
        </div>
        <Menu
          className="side-menu"
          items={menuItems}
          mode="inline"
          onClick={({ key }) => {
            navigateTo(key as AppView);
          }}
          selectedKeys={[activeView]}
          theme="dark"
        />
        <button
          aria-label={collapsed ? '展开菜单' : '收起菜单'}
          className="collapse-button"
          onClick={() => setCollapsed((value) => !value)}
          type="button"
        >
          {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          {!collapsed ? <span>收起菜单</span> : null}
        </button>
      </Sider>
      <Layout>
        {/* The sider is hidden below 768px; this tab bar replaces it there. */}
        <nav className="mobile-tabbar">
          {menuItems.map((item) => (
            <button
              className={item.key === activeView ? 'is-active' : ''}
              key={item.key}
              onClick={() => navigateTo(item.key as AppView)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </nav>
        <Header className="app-header">
          <Space className="header-breadcrumb" size={8}>
            <Typography.Text type="secondary">
              {menuItems.find((item) => item.key === activeView)?.label}
            </Typography.Text>
            {activeView === 'vehicles' ? (
              <>
                <span>/</span>
                <Typography.Text>车辆续签管理</Typography.Text>
              </>
            ) : null}
          </Space>
          <Space size={20}>
            <Badge status="success" text="服务在线" />
            <Space className="operator-profile" size={8}>
              <Avatar icon={<UserOutlined />} size="small" />
              <span className="operator-name">
                {username || (isAdmin ? '运营管理员' : '用户')}
              </span>
              <Button
                aria-label="退出登录"
                className="logout-button"
                icon={<LogoutOutlined />}
                onClick={() => void onLogout()}
                size="small"
                type="text"
              >
                退出
              </Button>
            </Space>
          </Space>
        </Header>
        <Content
          className={`app-content ${
            selectedVehicle && activeView === 'vehicles' ? 'has-detail' : ''
          }`}
        >
          {renderContent()}
        </Content>
      </Layout>

      <VehicleDrawer
        account={selectedAccount}
        loading={mutationLoading}
        mapConfig={dashboard?.mapConfig || {
          enabled: false,
          key: '',
          securityCode: '',
        }}
        onClose={() => setSelectedVehicle(null)}
        onRenew={handleRenewVehicle}
        onUpdate={handleUpdateAccount}
        open={isAdmin && Boolean(selectedVehicle) && activeView === 'vehicles'}
        vehicle={selectedVehicle}
      />
    </Layout>
  );
}
