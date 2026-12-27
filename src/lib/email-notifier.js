import nodemailer from 'nodemailer';

const SMTP_TIMEOUT_MS = 15_000;

export function getSmtpConfig(config) {
  const smtp = config?.smtp;
  if (!smtp?.host || !smtp?.port || !smtp?.from || !smtp?.password) {
    return null;
  }
  return smtp;
}

export async function sendSmtpEmail(smtp, recipient, title, body, {
  createTransport = nodemailer.createTransport,
} = {}) {
  if (!smtp || !recipient) return false;

  const transporter = createTransport({
    host: smtp.host,
    port: Number(smtp.port),
    secure: smtp.secure === true,
    auth: {
      user: smtp.from,
      pass: smtp.password,
    },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  });

  try {
    await transporter.sendMail({
      from: {
        name: smtp.display_name || '进京证提醒',
        address: smtp.from,
      },
      to: recipient,
      subject: title,
      text: body,
    });
    return true;
  } finally {
    transporter.close();
  }
}
