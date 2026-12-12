const { Resend } = require('resend');

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildOtpEmailTemplate({
  name,
  otp,
  subject,
  heading,
  intro,
  warningHtml,
  textTitle,
  textClosing,
}) {
  const safeName = escapeHtml(name || 'Pilot');
  const safeOtp = escapeHtml(otp);
  const safeSubject = escapeHtml(subject);
  const safeHeading = escapeHtml(heading);
  const safeIntro = escapeHtml(intro);

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeSubject}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#03050A;color:#F8FAFC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#03050A;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#0A1020;border:1px solid #253B60;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="padding:24px 28px 18px;border-bottom:1px solid #1C2E4F;background:linear-gradient(135deg,#0D1A38 0%,#0A1020 100%);">
                <div style="font-size:11px;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;color:#60A5FA;margin-bottom:6px;">
                  AEROCLUB NITTE &middot; PILOT PORTAL
                </div>
                <h1 style="margin:0;font-size:20px;font-weight:700;color:#F8FAFC;line-height:1.3;">
                  ${safeHeading}
                </h1>
              </td>
            </tr>
            <tr>
              <td style="padding:26px 28px;">
                <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#CBD5E1;">
                  Hello ${safeName},
                </p>
                <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#94A3B8;">
                  ${safeIntro}
                </p>
                <div style="margin:0 0 22px;padding:18px 20px;border-radius:12px;background-color:#060A14;border:1px solid #3B82F6;text-align:center;">
                  <div style="font-family:'Courier New',Courier,monospace;font-size:32px;font-weight:700;letter-spacing:0.28em;color:#F8FAFC;padding-left:0.28em;">
                    ${safeOtp}
                  </div>
                </div>
                <p style="margin:0 0 12px;font-size:13px;line-height:1.55;color:#60A5FA;font-weight:600;">
                  This code expires in 5 minutes.
                </p>
                <div style="padding:12px 14px;border-radius:10px;background-color:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);">
                  <p style="margin:0;font-size:12px;line-height:1.55;color:#FECACA;">
                    ${warningHtml}
                  </p>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:14px 28px 20px;border-top:1px solid #1C2E4F;font-size:11px;color:#64748B;">
                AeroClub NITTE Pilot Portal &middot; Automated Security Notice
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    `AeroClub NITTE Pilot Portal — ${textTitle}`,
    ``,
    `Hello ${name || 'Pilot'},`,
    ``,
    `Your 6-digit verification code is: ${otp}`,
    ``,
    `This code expires in 5 minutes.`,
    ``,
    `SECURITY WARNING: Never share this verification code with anyone. AeroClub NITTE administrators will never ask for your OTP.`,
    textClosing,
  ].join('\n');

  return { subject, html, text };
}

function buildPasswordChangeOtpEmail({ name, otp }) {
  return buildOtpEmailTemplate({
    name,
    otp,
    subject: 'AeroClub NITTE Pilot Portal — Password Change Verification Code',
    heading: 'Password Change Verification',
    intro: 'Use the six-digit verification code below to authorize your Pilot Portal password change:',
    warningHtml:
      '<strong>Security Warning:</strong> Never share this verification code with anyone. AeroClub NITTE administrators will never ask for your OTP. If you did not request a password change, you can ignore this email and consider updating your password immediately.',
    textTitle: 'Password Change Verification',
    textClosing: 'If you did not request a password change, ignore this message.',
  });
}

function buildPasswordResetOtpEmail({ name, otp }) {
  return buildOtpEmailTemplate({
    name,
    otp,
    subject: 'AeroClub NITTE Pilot Portal — Password Reset Verification Code',
    heading: 'Password Reset Verification',
    intro: 'Use the six-digit verification code below to reset your AeroClub NITTE Pilot Portal password:',
    warningHtml:
      '<strong>Security Warning:</strong> Never share this verification code with anyone. AeroClub NITTE administrators will never ask for your OTP. If you did not request a password reset, you can safely ignore this email.',
    textTitle: 'Password Reset Verification',
    textClosing: 'If you did not request a password reset, you can safely ignore this email.',
  });
}

function createResendClient() {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    throw new Error('Email service is not configured on the server.');
  }
  return { resend: new Resend(apiKey), from };
}

async function sendOtpEmailWithTemplate({
  to,
  otp,
  emailContent,
  resendClient,
  fromAddress,
}) {
  if (!to || !otp) {
    throw new Error('Recipient email and OTP are required.');
  }

  let client = resendClient;
  let from = fromAddress || process.env.EMAIL_FROM;

  if (!client) {
    const initialized = createResendClient();
    client = initialized.resend;
    from = initialized.from;
  } else if (!from) {
    throw new Error('Sender email address is not configured.');
  }

  const { subject, html, text } = emailContent;
  const result = await client.emails.send({
    from,
    to,
    subject,
    html,
    text,
  });

  if (result && result.error) {
    throw new Error(result.error.message || 'Email provider rejected the delivery request.');
  }

  return result;
}

async function sendPasswordChangeOtpEmail({ to, name, otp, resendClient, fromAddress }) {
  return sendOtpEmailWithTemplate({
    to,
    otp,
    emailContent: buildPasswordChangeOtpEmail({ name, otp }),
    resendClient,
    fromAddress,
  });
}

async function sendPasswordResetOtpEmail({ to, name, otp, resendClient, fromAddress }) {
  return sendOtpEmailWithTemplate({
    to,
    otp,
    emailContent: buildPasswordResetOtpEmail({ name, otp }),
    resendClient,
    fromAddress,
  });
}

module.exports = {
  buildPasswordChangeOtpEmail,
  buildPasswordResetOtpEmail,
  sendPasswordChangeOtpEmail,
  sendPasswordResetOtpEmail,
};
