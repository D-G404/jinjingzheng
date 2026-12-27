import assert from 'node:assert/strict';
import test from 'node:test';

import { sendSmtpEmail } from '../src/lib/email-notifier.js';

test('sends a TLS SMTP notification with a plaintext email body', async () => {
  let transporterOptions;
  let message;
  let closed = false;

  const sent = await sendSmtpEmail(
    {
      host: 'smtp.example.test',
      port: 465,
      secure: true,
      from: 'sender@example.com',
      display_name: '进京证提醒',
      password: 'smtp-secret',
    },
    'recipient@example.com',
    '续签结果',
    '申请已提交',
    {
      createTransport: (options) => {
        transporterOptions = options;
        return {
          sendMail: async (value) => { message = value; },
          close: () => { closed = true; },
        };
      },
    },
  );

  assert.equal(sent, true);
  assert.deepEqual(transporterOptions, {
    host: 'smtp.example.test',
    port: 465,
    secure: true,
    auth: { user: 'sender@example.com', pass: 'smtp-secret' },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 15_000,
  });
  assert.deepEqual(message, {
    from: { name: '进京证提醒', address: 'sender@example.com' },
    to: 'recipient@example.com',
    subject: '续签结果',
    text: '申请已提交',
  });
  assert.equal(closed, true);
});
