import { input, password as passwordPrompt } from '@inquirer/prompts';
import {
  getMutationUser,
  loadConfig,
  saveConfig,
  updateUser,
} from '../lib/config-manager.js';
import { getSmtpConfig, sendSmtpEmail } from '../lib/email-notifier.js';
import { createAuthenticatedApi } from '../lib/authenticated-api.js';
import { parseVehicle } from '../lib/models.js';
import { writeAuditEvent } from '../lib/audit-logger.js';
import { output, success, error } from '../output.js';
import { COMMAND_NAME } from '../constants.js';

const DEFAULT_SMTP_PORT = 465;

function configuredSmtp(config) {
  const smtp = getSmtpConfig(config);
  if (!smtp) throw new Error('尚未配置 SMTP 发信信息');
  return smtp;
}

async function getTestEmailPlate(user) {
  const vehicles = (await createAuthenticatedApi(user).listVehicles()).map(parseVehicle);
  return vehicles.find((vehicle) => vehicle.licenseNumber === user.preferred_vehicle)
    ?.licenseNumber || vehicles[0]?.licenseNumber || '该账号车辆';
}

export function registerEmailCommand(program) {
  const email = program.command('email').description('SMTP 邮件通知');

  email
    .command('configure')
    .description('交互式配置 SMTP 发信账号')
    .action(async () => {
      try {
        const current = loadConfig() || { users: [] };
        const host = await input({
          message: 'SMTP 服务地址:',
          default: current.smtp?.host || '',
          validate: (value) => value.trim() || 'SMTP 服务地址不能为空',
        });
        const port = await input({
          message: 'SMTP 端口:',
          default: String(current.smtp?.port || DEFAULT_SMTP_PORT),
          validate: (value) => /^\d+$/.test(value) || '端口必须是数字',
        });
        const from = await input({
          message: '已验证的发信地址:',
          default: current.smtp?.from || '',
          validate: (value) => /^\S+@\S+\.\S+$/.test(value) || '请输入有效邮箱地址',
        });
        const displayName = await input({
          message: '发件人显示名称:',
          default: current.smtp?.display_name || '进京证提醒',
          validate: (value) => value.trim() || '显示名称不能为空',
        });
        const smtpPassword = await passwordPrompt({
          message: 'SMTP 密码:',
          mask: '*',
          validate: (value) => value || 'SMTP 密码不能为空',
        });

        current.smtp = {
          host: host.trim(),
          port: Number(port),
          secure: Number(port) === 465,
          from: from.trim(),
          display_name: displayName.trim(),
          password: smtpPassword,
        };
        saveConfig(current);
        writeAuditEvent('smtp_configured', { result: 'success', host: host.trim(), port: Number(port) });
        output(success({ host: host.trim(), port: Number(port), from: from.trim() }, 'SMTP 配置已加密保存'));
      } catch (err) {
        output(error(`配置 SMTP 失败: ${err.message}`));
        process.exitCode = 1;
      }
    });

  email
    .command('set-recipient <address>')
    .description('为账号设置续签结果收件邮箱')
    .option('--account <account>', '指定账号名称、手机号或序号')
    .action((address, options) => {
      try {
        if (!/^\S+@\S+\.\S+$/.test(address)) throw new Error('请输入有效邮箱地址');
        const user = getMutationUser(options.account);
        if (!user) throw new Error(`尚未初始化，请先运行 ${COMMAND_NAME} init`);
        updateUser({ email_recipient: address.trim() }, user.bjt_phone);
        writeAuditEvent('email_recipient_configured', { result: 'success', account: user.name || user.bjt_phone });
        output(success({ account: user.name || user.bjt_phone, emailConfigured: true }, '续签结果收件邮箱已保存'));
      } catch (err) {
        output(error(`设置收件邮箱失败: ${err.message}`));
        process.exitCode = 1;
      }
    });

  email
    .command('test')
    .description('向指定账号的收件邮箱发送测试邮件')
    .option('--account <account>', '指定账号名称、手机号或序号')
    .action(async (options) => {
      try {
        const user = getMutationUser(options.account);
        if (!user) throw new Error(`尚未初始化，请先运行 ${COMMAND_NAME} init`);
        if (!user.email_recipient) throw new Error('该账号尚未设置收件邮箱');
        const smtp = configuredSmtp(loadConfig());
        const plate = await getTestEmailPlate(user);
        await sendSmtpEmail(
          smtp,
          user.email_recipient,
          `${plate}进京证收发提醒`,
          `${plate} 进京证通知测试，如果在垃圾邮箱请移出并添加发件人到通讯录`,
        );
        writeAuditEvent('email_tested', { result: 'success', account: user.name || user.bjt_phone });
        output(success({ account: user.name || user.bjt_phone }, '测试邮件已发送'));
      } catch (err) {
        output(error(`发送测试邮件失败: ${err.message}`));
        process.exitCode = 1;
      }
    });
}

export async function sendRenewalSummary(recipient, title, body) {
  const smtp = getSmtpConfig(loadConfig());
  if (!smtp) return false;
  await sendSmtpEmail(smtp, recipient, title, body);
  writeAuditEvent('renewal_email_sent', { result: 'success' });
  return true;
}
