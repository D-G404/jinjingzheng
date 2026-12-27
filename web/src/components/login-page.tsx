import {
  CarOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  LockOutlined,
  MobileOutlined,
  SafetyCertificateOutlined,
  UserAddOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Alert, Button, Form, Input, Segmented, Typography } from 'antd';
import { useState } from 'react';
import { appPath } from '../base-path';

export type LoginMode = 'login' | 'register';

export interface PortalLoginValues {
  mode: LoginMode;
  password: string;
  phone: string;
}

interface LoginPageProps {
  /** Render the administrator form (username + password) instead of the portal one. */
  adminOnly?: boolean;
  error: string;
  loading: boolean;
  onAdminSubmit?: (username: string, password: string) => Promise<void>;
  onSubmit: (values: PortalLoginValues) => Promise<void>;
}

interface LoginValues {
  password: string;
  username: string;
}

interface PortalValues {
  password: string;
  phone: string;
}

export function LoginPage({
  adminOnly = false,
  error,
  loading,
  onAdminSubmit,
  onSubmit,
}: LoginPageProps) {
  const [form] = Form.useForm<LoginValues & PortalValues>();
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [mode, setMode] = useState<LoginMode>('login');

  const handleFinish = (values: LoginValues & PortalValues) => {
    if (adminOnly) {
      void onAdminSubmit?.(values.username.trim(), values.password);
      return;
    }
    void onSubmit({
      mode,
      password: values.password,
      phone: values.phone.trim(),
    });
  };

  const heading = adminOnly
    ? { eyebrow: '管理后台', title: '欢迎回来', hint: '请输入管理员账号和密码继续访问' }
    : mode === 'register'
      ? {
          eyebrow: '开通自动续签',
          title: '注册新账号',
          hint: '填写北京通手机号与密码，我们会立即验证一次',
        }
      : {
          eyebrow: '进京证自动续签',
          title: '登录你的账号',
          hint: '使用注册时的手机号与北京通密码登录',
        };

  return (
    <main className="login-shell">
      <section aria-label="Auto Beijing Pass" className="login-brand-panel">
        <div className="login-brand-content">
          <div className="login-brand-mark"><CarOutlined /></div>
          <p className="login-eyebrow">AUTO BJ PASS</p>
          <h1>让每一次进京，<br />都从容有序。</h1>
          <p className="login-brand-description">
            进京证到期前自动续签，办理结果邮件通知，车辆与证件状态随时可查。
          </p>
          <div className="login-security-note">
            <SafetyCertificateOutlined />
            <span>
              <strong>密码仅用于登录北京通</strong>
              服务端加密存储，不会返回浏览器，也不会写入日志
            </span>
          </div>
        </div>
        <div className="login-brand-orbit login-brand-orbit-one" />
        <div className="login-brand-orbit login-brand-orbit-two" />
      </section>

      <section className="login-form-panel">
        <div className="login-card">
          <div className="login-mobile-brand">
            <div className="login-brand-mark"><CarOutlined /></div>
            <strong>AUTO BJ PASS</strong>
          </div>
          <div className="login-heading">
            <span>{heading.eyebrow}</span>
            <h2>{heading.title}</h2>
            <p>{heading.hint}</p>
          </div>

          {!adminOnly ? (
            <Segmented
              block
              onChange={(value) => setMode(value as LoginMode)}
              options={[
                { label: '登录', value: 'login' },
                { label: '注册', value: 'register' },
              ]}
              style={{ marginBottom: 22 }}
              value={mode}
            />
          ) : null}

          {error ? (
            <Alert className="login-alert" message={error} showIcon type="error" />
          ) : null}

          <Form
            autoComplete="on"
            form={form}
            layout="vertical"
            onFinish={handleFinish}
            requiredMark={false}
          >
            {adminOnly ? (
              <Form.Item
                label="管理员账号"
                name="username"
                rules={[{ message: '请输入管理员账号', required: true }]}
              >
                <Input
                  autoComplete="username"
                  autoFocus
                  disabled={loading}
                  placeholder="请输入账号"
                  prefix={<UserOutlined />}
                  size="large"
                />
              </Form.Item>
            ) : (
              <Form.Item
                label="手机号"
                name="phone"
                rules={[
                  { message: '请输入手机号', required: true },
                  { message: '请输入 11 位手机号', pattern: /^1\d{10}$/ },
                ]}
              >
                <Input
                  autoComplete="username"
                  autoFocus
                  disabled={loading}
                  inputMode="numeric"
                  maxLength={11}
                  placeholder="北京通绑定的手机号"
                  prefix={<MobileOutlined />}
                  size="large"
                />
              </Form.Item>
            )}

            <Form.Item
              extra={
                !adminOnly && mode === 'register'
                  ? '这是北京通的登录密码，至少 8 位'
                  : undefined
              }
              label={!adminOnly && mode === 'register' ? '设置登录密码' : '登录密码'}
              name="password"
              rules={[
                { message: '请输入密码', required: true },
                ...(!adminOnly && mode === 'register'
                  ? [{ message: '密码至少 8 位', min: 8 }]
                  : []),
              ]}
            >
              <Input.Password
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                disabled={loading}
                iconRender={(visible) => visible ? <EyeOutlined /> : <EyeInvisibleOutlined />}
                onPressEnter={() => form.submit()}
                placeholder="请输入密码"
                prefix={<LockOutlined />}
                size="large"
                visibilityToggle={{
                  onVisibleChange: setPasswordVisible,
                  visible: passwordVisible,
                }}
              />
            </Form.Item>

            <Button
              block
              className="login-submit"
              htmlType="submit"
              icon={
                !adminOnly && mode === 'register' ? <UserAddOutlined /> : undefined
              }
              loading={loading}
              size="large"
              type="primary"
            >
              {adminOnly
                ? '登录管理后台'
                : mode === 'register'
                  ? '注册并验证'
                  : '登录'}
            </Button>
          </Form>

          <p className="login-help">
            {adminOnly ? (
              <>
                账号由服务器部署配置提供，忘记密码请联系系统管理员。
                <br />
                回到<a href={appPath('/')}>用户登录</a>
              </>
            ) : mode === 'register' ? (
              <>
                注册时会用该密码登录一次北京通，用于验证并读取车辆信息。
                <br />
                注册后可免费长期使用，邮件通知可稍后自行设置。
              </>
            ) : (
              <>还没有账号？切换到「注册」即可开通。</>
            )}
          </p>

          {!adminOnly ? (
            <Typography.Paragraph
              style={{ marginBottom: 0, marginTop: 12, textAlign: 'center' }}
              type="secondary"
            >
              <a href={appPath('/admin')}>管理员登录</a>
            </Typography.Paragraph>
          ) : null}
        </div>
      </section>
    </main>
  );
}
