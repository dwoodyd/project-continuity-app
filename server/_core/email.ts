/**
 * Email sending helper using Resend.
 *
 * All outbound emails for Continuary go through this module.
 * The FROM address is hello@continuary.app.
 *
 * Usage:
 *   import { sendEmail } from "./_core/email";
 *   await sendEmail({ to: "user@example.com", subject: "...", html: "..." });
 */
import { Resend } from "resend";

const FROM_ADDRESS = "Continuary <hello@continuary.app>";

let _resend: Resend | null = null;

function getResend(): Resend {
  if (!_resend) {
    const key = process.env.RESEND_API_KEY;
    if (!key) throw new Error("RESEND_API_KEY is not configured");
    _resend = new Resend(key);
  }
  return _resend;
}

export interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
}

/**
 * Send a transactional email via Resend.
 * Returns true on success, false on failure (logs the error).
 */
export async function sendEmail(opts: SendEmailOptions): Promise<boolean> {
  try {
    const resend = getResend();
    const { error } = await resend.emails.send({
      from: FROM_ADDRESS,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      replyTo: opts.replyTo,
    });
    if (error) {
      console.error("[Email] Resend error:", error);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[Email] Failed to send email:", err);
    return false;
  }
}

// ── Email templates ───────────────────────────────────────────────────────────

/**
 * Founding member approval email — sent when admin approves an application.
 *
 * Deep-link CTA: continuary.app/invite/<CODE>
 * The code is also shown as plain text fallback.
 * Expires in 30 days.
 */
export function buildInviteCodeEmail(opts: {
  recipientName: string;
  inviteCode: string;
  appUrl: string;
}): { subject: string; html: string } {
  // Deep links go to the app subdomain (not the marketing site)
  const canonicalBase = "https://app.continuary.app";
  const deepLink = `${canonicalBase}/invite/${encodeURIComponent(opts.inviteCode)}`;
  const fallbackSignin = `${canonicalBase}/invite-gate`;
  const freeStartLink = `${canonicalBase}/sign-in`;
  const subject = "Your seat is ready — welcome to Continuary";

  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#080a0f;font-family:'Georgia',serif;color:#f0ede6;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#080a0f;padding:48px 16px;">
    <tr>
      <td align="center">
        <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;">

          <!-- Eyebrow -->
          <tr>
            <td style="padding-bottom:32px;">
              <p style="margin:0;font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:rgba(245,166,35,0.7);font-family:'Arial',sans-serif;">SILICON WREN · CONTINUARY</p>
            </td>
          </tr>

          <!-- Headline + body -->
          <tr>
            <td style="padding-bottom:32px;border-bottom:1px solid rgba(255,255,255,0.08);">
              <h1 style="margin:0 0 20px;font-size:32px;font-weight:400;line-height:1.2;color:#f0ede6;">
                We're glad you're here.
              </h1>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                Hi ${opts.recipientName},
              </p>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                Your personal invite code is ready. You can also Start free without a code.
              </p>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                First 100 members get 90 days of Pro, no card, and a locked founding rate. Your founding rate stays locked for as long as you stay subscribed. Paid founding plans are <strong style="color:#f0ede6;">$4.99/mo Pro</strong> or <strong style="color:#f0ede6;">$9.99/mo Keeper</strong> (or $39.99&nbsp;/&nbsp;$79.99 yearly).
              </p>
              <p style="margin:0;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                Start free below to sign in to Continuary. Your personal invite code can be redeemed separately. Wren will introduce herself and walk you to your first check-in.
              </p>
            </td>
          </tr>

          <!-- CTA button -->
          <tr>
            <td style="padding:36px 0 24px;text-align:center;">
              <a href="${freeStartLink}"
                 style="display:inline-block;background:#f5a623;color:#080a0f;text-decoration:none;font-family:'Arial',sans-serif;font-size:16px;font-weight:700;padding:18px 40px;border-radius:100px;letter-spacing:0.02em;">
                Start free
              </a>
              <p style="margin:16px 0 0;font-size:12px;color:rgba(240,237,230,0.35);font-family:'Arial',sans-serif;">
                To redeem your optional personal invite, your code is
                <span style="font-family:'Courier New',monospace;color:rgba(245,166,35,0.8);letter-spacing:0.08em;">${opts.inviteCode}</span>
                — <a href="${deepLink}" style="color:rgba(245,166,35,0.6);">redeem your invite</a> or enter it at <a href="${fallbackSignin}" style="color:rgba(245,166,35,0.6);">${fallbackSignin}</a>.
              </p>
            </td>
          </tr>

          <!-- Notes section -->
          <tr>
            <td style="padding-bottom:32px;border-top:1px solid rgba(255,255,255,0.08);padding-top:28px;">
              <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:rgba(245,166,35,0.6);font-family:'Arial',sans-serif;">A few things worth knowing</p>
              <ul style="margin:12px 0 0;padding:0 0 0 20px;font-size:14px;line-height:1.9;color:rgba(240,237,230,0.6);font-family:'Arial',sans-serif;">
                <li>Continuary is a Progressive Web App. After your first session, install it to your home screen (iOS, Android, or desktop) and it runs like a native app.</li>
                <li>We'll send a short founding-member welcome note in a few days with the community invite and the office-hours schedule. You can ignore it or join — both are fine.</li>
                <li>If something breaks, looks off, or could be better, just reply to this email. It's a real inbox.</li>
              </ul>
            </td>
          </tr>

          <!-- Sign-off -->
          <tr>
            <td style="padding-bottom:32px;">
              <p style="margin:0;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.65);font-family:'Arial',sans-serif;">
                Thanks for trusting us with your thread.<br/>
                <em style="color:#f0ede6;">— DeWayne &amp; Wren</em>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="border-top:1px solid rgba(255,255,255,0.08);padding-top:20px;">
              <p style="margin:0;font-size:11px;color:rgba(240,237,230,0.25);font-family:'Arial',sans-serif;line-height:1.6;">
                This personal invite is unique to you and expires in 30 days. A code is not required for Free access. If you did not request this email, you can ignore it.<br/>
                Silicon Wren · <a href="https://continuary.app" style="color:rgba(245,166,35,0.4);">continuary.app</a>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();

  return { subject, html };
}

/**
 * Application confirmation email — sent immediately after someone applies.
 * Uses the exact copy from the approved template.
 */
export function buildApplicationConfirmationEmail(opts: {
  recipientName: string;
}): { subject: string; html: string } {
  const subject = "Start free — Continuary";
  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#080a0f;font-family:'Georgia',serif;color:#f0ede6;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#080a0f;padding:48px 16px;">
    <tr>
      <td align="center">
        <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;">

          <!-- Eyebrow -->
          <tr>
            <td style="padding-bottom:32px;">
              <p style="margin:0;font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:rgba(245,166,35,0.7);font-family:'Arial',sans-serif;">SILICON WREN · CONTINUARY</p>
            </td>
          </tr>

          <!-- Headline + body -->
          <tr>
            <td style="padding-bottom:32px;border-bottom:1px solid rgba(255,255,255,0.08);">
              <h1 style="margin:0 0 20px;font-size:32px;font-weight:400;line-height:1.2;color:#f0ede6;">
                Your story is already worth keeping.
              </h1>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                Hi ${opts.recipientName},
              </p>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                We received your message. You can Start free now.
              </p>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                First 100 members get 90 days of Pro, no card, and a locked founding rate.
              </p>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.75);font-family:'Arial',sans-serif;">
                No application approval is required to Start free. If founding seats are full, you can still use Free and the waitlist is optional.
              </p>
            </td>
          </tr>

          <!-- What happens next -->
          <tr>
            <td style="padding:28px 0 32px;">
              <p style="margin:0 0 12px;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:rgba(245,166,35,0.6);font-family:'Arial',sans-serif;">WHAT HAPPENS NEXT</p>
              <p style="margin:0;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.65);font-family:'Arial',sans-serif;">
                Your founding rate stays locked for as long as you stay subscribed. <a href="https://app.continuary.app/sign-in" style="color:#f5a623;">Start free</a>. Your message does not reserve a founding seat.
              </p>
              <p style="margin:16px 0 0;font-size:15px;line-height:1.8;color:rgba(240,237,230,0.65);font-family:'Arial',sans-serif;">
                In the meantime, if anything comes to mind — questions, second thoughts, or something you forgot to mention — just reply here. This goes to a real inbox.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="border-top:1px solid rgba(255,255,255,0.08);padding-top:20px;">
              <p style="margin:0;font-size:11px;color:rgba(240,237,230,0.25);font-family:'Arial',sans-serif;line-height:1.6;">
                You are receiving this because you sent Continuary a founding-member enquiry. No approval is needed for Free access.<br/>
                Silicon Wren · <a href="https://continuary.app" style="color:rgba(245,166,35,0.4);">continuary.app</a>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();

  return { subject, html };
}
