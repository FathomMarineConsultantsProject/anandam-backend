import fs from "fs";
import path from "path";
import { randomBytes } from "crypto";
import nodemailer, { type SendMailOptions } from "nodemailer";


const smtp = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 465),
  secure: process.env.SMTP_SECURE === "true",

  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

const capture = nodemailer.createTransport({ jsonTransport: true });


function outboxDirectory() {
  if (process.env.NODE_ENV === "production") return null;
  return process.env.MAIL_OUTBOX_DIR || null;
}


export function mailAvailable() {
  return Boolean(outboxDirectory() || process.env.SMTP_HOST);
}


const transporter = {
  async sendMail(options: SendMailOptions) {
    const directory = outboxDirectory();

    if (!directory) {
      return smtp.sendMail(options);
    }

    const info = await capture.sendMail(options);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, `${Date.now()}-${randomBytes(4).toString("hex")}.json`),
      String(info.message)
    );
    return info;
  },
};


const MAIL_TIME_ZONE =
  process.env.REPORT_TIME_ZONE ||
  "Asia/Kolkata";


function escapeHtml(
  value: string
) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}


function formatCompletedAt(
  value: Date | string
) {
  const date =
    value instanceof Date
      ? value
      : new Date(value);


  if (
    Number.isNaN(
      date.getTime()
    )
  ) {
    return String(value);
  }


  const datePart =
    date.toLocaleDateString(
      "en-GB",
      {
        day: "2-digit",
        month: "long",
        year: "numeric",
        timeZone: MAIL_TIME_ZONE,
      }
    );


  const timePart =
    date.toLocaleTimeString(
      "en-US",
      {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
        timeZone: MAIL_TIME_ZONE,
      }
    );


  return `${datePart}, ${timePart}`;
}


export const sendPasswordResetEmail = async (
  email: string,
  otp: string
) => {
  try {
    const info = await transporter.sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: "Your Anandum Password Reset Code",

      html: `
        <div
          style="
            max-width: 520px;
            margin: 0 auto;
            padding: 32px;
            font-family: Arial, Helvetica, sans-serif;
            color: #20283A;
            background: #FCF9F5;
            border-radius: 12px;
          "
        >
          <h2
            style="
              margin-bottom: 16px;
              color: #712E1E;
            "
          >
            Reset Your Password
          </h2>

          <p>
            We received a request to reset your Anandum password.
          </p>

          <p>
            Use the verification code below:
          </p>

          <div
            style="
              margin: 28px 0;
              font-size: 34px;
              font-weight: 700;
              letter-spacing: 10px;
              color: #712E1E;
            "
          >
            ${otp}
          </div>

          <p>
            This code will expire in <strong>10 minutes</strong>.
          </p>

          <p>
            If you didn't request a password reset, you can safely ignore
            this email.
          </p>

          <hr
            style="
              margin: 28px 0;
              border: none;
              border-top: 1px solid #E5E5E5;
            "
          />

          <p
            style="
              font-size: 12px;
              color: #8897AD;
            "
          >
            Anandum by Fathom
          </p>
        </div>
      `,
    });

    console.log(
      "Password reset email sent:",
      info.messageId
    );

    return info;
  } catch (error) {
    console.error(
      "Password reset email error:",
      error
    );

    throw error;
  }
};


type PsychometricResultEmailInput = {
  to: string;
  participantName: string;
  participantEmail: string;
  assessmentTitle: string;
  attemptNumber: number;
  completedAt: Date | string;
  pdfFilename: string;
  pdfBuffer: Buffer;
};


export async function sendPsychometricResultEmail({
  to,
  participantName,
  participantEmail,
  assessmentTitle,
  attemptNumber,
  completedAt,
  pdfFilename,
  pdfBuffer,
}: PsychometricResultEmailInput) {
  const completedText =
    formatCompletedAt(
      completedAt
    );


  const subject =
    `Anandum Assessment Completed - ${assessmentTitle} - ${participantName}`;


  const text = [
    "A psychometric assessment has been completed in Anandum.",
    "",
    `Participant: ${participantName}`,
    `Email: ${participantEmail}`,
    `Assessment: ${assessmentTitle}`,
    `Attempt: ${attemptNumber}`,
    `Completed: ${completedText}`,
    "",
    "The participant's result report is attached.",
  ].join("\n");


  const html = `
    <div
      style="
        max-width: 620px;
        margin: 0 auto;
        padding: 32px;
        font-family: Arial, Helvetica, sans-serif;
        color: #20283A;
        background: #FFFFFF;
      "
    >
      <p style="margin: 0 0 24px; line-height: 1.6;">
        A psychometric assessment has been completed in Anandum.
      </p>

      <table
        role="presentation"
        cellspacing="0"
        cellpadding="0"
        style="
          width: 100%;
          border-collapse: collapse;
          margin-bottom: 24px;
        "
      >
        <tr>
          <td style="padding: 7px 14px 7px 0; color: #60657C; width: 120px;">
            Participant:
          </td>
          <td style="padding: 7px 0; font-weight: 600;">
            ${escapeHtml(participantName)}
          </td>
        </tr>

        <tr>
          <td style="padding: 7px 14px 7px 0; color: #60657C;">
            Email:
          </td>
          <td style="padding: 7px 0;">
            <a
              href="mailto:${escapeHtml(participantEmail)}"
              style="color: #712E1E;"
            >
              ${escapeHtml(participantEmail)}
            </a>
          </td>
        </tr>

        <tr>
          <td style="padding: 7px 14px 7px 0; color: #60657C;">
            Assessment:
          </td>
          <td style="padding: 7px 0;">
            ${escapeHtml(assessmentTitle)}
          </td>
        </tr>

        <tr>
          <td style="padding: 7px 14px 7px 0; color: #60657C;">
            Attempt:
          </td>
          <td style="padding: 7px 0;">
            ${attemptNumber}
          </td>
        </tr>

        <tr>
          <td style="padding: 7px 14px 7px 0; color: #60657C;">
            Completed:
          </td>
          <td style="padding: 7px 0;">
            ${escapeHtml(completedText)}
          </td>
        </tr>
      </table>

      <p style="margin: 0; line-height: 1.6;">
        The participant's result report is attached.
      </p>
    </div>
  `;


  const info =
    await transporter.sendMail({
      from: process.env.SMTP_FROM,
      to,
      subject,
      text,
      html,
      attachments: [
        {
          filename: pdfFilename,
          content: pdfBuffer,
          contentType: "application/pdf",
        },
      ],
    });


  console.log(
    "Psychometric result email sent:",
    {
      messageId:
        info.messageId,
      recipient:
        to,
      participantEmail,
      assessmentTitle,
      attemptNumber,
    }
  );


  return info;
}


const frame = (title: string, body: string) => `
  <div style="max-width: 520px; margin: 0 auto; padding: 32px; font-family: Arial, Helvetica, sans-serif; color: #20283A; background: #FCF9F5; border-radius: 12px;">
    <h2 style="margin-bottom: 16px; color: #712E1E;">${escapeHtml(title)}</h2>
    ${body}
    <hr style="margin: 28px 0; border: none; border-top: 1px solid #E5E5E5;" />
    <p style="font-size: 12px; color: #8897AD;">Anandum by Fathom</p>
  </div>
`;


export async function sendLoginCodeEmail(email: string, code: string, minutes: number) {
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "Your Anandum sign-in code",
    text: `Your Anandum sign-in code is ${code}. It expires in ${minutes} minutes. If this wasn't you, change your password.`,
    html: frame("Confirm your sign-in", `
      <p>Use this code to finish signing in:</p>
      <div style="margin: 28px 0; font-size: 34px; font-weight: 700; letter-spacing: 10px; color: #712E1E;">${escapeHtml(code)}</div>
      <p>This code expires in <strong>${minutes} minutes</strong> and works once.</p>
      <p>If you didn't try to sign in, you can ignore this email, and we suggest changing your password.</p>
    `),
  });
}


export async function sendSignupCodeEmail(email: string, code: string, minutes: number) {
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "Verify your email for Anandum",
    text: `Your Anandum verification code is ${code}. It expires in ${minutes} minutes.`,
    html: frame("Verify your email", `
      <p>Use this code to finish creating your Anandum account:</p>
      <div style="margin: 28px 0; font-size: 34px; font-weight: 700; letter-spacing: 10px; color: #712E1E;">${escapeHtml(code)}</div>
      <p>This code expires in <strong>${minutes} minutes</strong> and works once.</p>
      <p>If you didn't ask for this, you can ignore this email.</p>
    `),
  });
}


export async function sendAccountExistsEmail(email: string) {
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "You already have an Anandum account",
    text: "Someone tried to create an Anandum account with this email, but you already have one. Sign in, or use Forgot password if you can't remember it. If this wasn't you, no action is needed.",
    html: frame("You already have an account", `
      <p>Someone tried to create an Anandum account with this email address, but you already have one.</p>
      <p>Sign in, or choose <strong>Forgot password</strong> if you can't remember your password.</p>
      <p>If this wasn't you, no action is needed.</p>
    `),
  });
}

export async function sendFamilyInviteEmail(email: string, input: { inviter: string; family: string; relation: string; path: string }) {
  const origin = (process.env.FRONTEND_URL || "https://anandam-frontend-nine.vercel.app").replace(/\/$/, "");
  const link = origin + input.path;
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: `${input.inviter} invited you to join their family on Anandüm`,
    text: `${input.inviter} invited you to join "${input.family}" on Anandüm as ${input.relation}.\n\nJoin here: ${link}\n\nThe link works for 14 days. If you don't know ${input.inviter}, ignore this email.`,
    html: frame("Join a family on Anandüm", `
      <p><strong>${escapeHtml(input.inviter)}</strong> invited you to join <strong>${escapeHtml(input.family)}</strong> on Anandüm.</p>
      <p><a href="${link}">Join the family</a></p>
      <p>The link works for 14 days. If you don't know ${escapeHtml(input.inviter)}, ignore this email.</p>
    `),
  });
}

export async function sendPlatformInviteEmail(email: string, input: { name: string; invitedAs: string; message: string; token: string; days: number }) {
  const origin = (process.env.FRONTEND_URL || "https://anandam-frontend-nine.vercel.app").replace(/\/$/, "");
  const api = (process.env.API_PUBLIC_URL || "https://anandam-backend.vercel.app").replace(/\/$/, "");
  const link = `${origin}/signup?ref=${encodeURIComponent(input.token)}`;
  const pixel = `${api}/api/invitations/open/${encodeURIComponent(input.token)}`;
  const role = ({ USER: "a member", FAMILY: "a family member", PRACTITIONER: "a practitioner", RESORT: "a resort partner" } as Record<string, string>)[input.invitedAs] || "a member";
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "You're invited to Anandüm",
    text: `Hi ${input.name},\n\nYou're invited to join Anandüm as ${role}.\n\n${input.message ? `${input.message}\n\n` : ""}Create your account: ${link}\n\nThe link works for ${input.days} days.`,
    html: frame("You're invited to Anandüm", `
      <p>Hi ${escapeHtml(input.name)},</p>
      <p>You're invited to join Anandüm as ${escapeHtml(role)}.</p>
      ${input.message ? `<p>${escapeHtml(input.message).replace(/\n/g, "<br>")}</p>` : ""}
      <p><a href="${link}">Create your account</a></p>
      <p>The link works for ${input.days} days.</p>
      <img src="${pixel}" width="1" height="1" alt="" style="display:none">
    `),
  });
}


export async function sendCompanyApprovedEmail(email: string, input: { name: string; company: string; plan: string; signInUrl: string; activateUrl: string | null }) {
  const action = input.activateUrl
    ? { text: `Create your account with this email and activate your admin access: ${input.activateUrl}`, html: `<p><a href="${input.activateUrl}">Create your account and activate admin access</a></p><p>Sign up with this email address (${escapeHtml(email)}), then open the link again if asked.</p>` }
    : { text: `Sign in to open your company dashboard: ${input.signInUrl}`, html: `<p><a href="${input.signInUrl}">Sign in to your company dashboard</a></p>` };
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: `${input.company} is approved on Anandüm Fleet Care`,
    text: `Hi ${input.name},\n\nYour ${input.plan.toLowerCase()} Fleet Care plan for ${input.company} is approved.\n\n${action.text}`,
    html: frame("Your Fleet Care plan is approved", `
      <p>Hi ${escapeHtml(input.name)},</p>
      <p>Your <strong>${escapeHtml(input.plan.toLowerCase())}</strong> Fleet Care plan for <strong>${escapeHtml(input.company)}</strong> is approved.</p>
      ${action.html}
    `),
  });
}

export async function sendCompanyInviteEmail(email: string, input: { name: string; company: string; inviter: string; link: string; message?: string | null }) {
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: `${input.company} invited you to Anandüm`,
    text: `Hi ${input.name},\n\n${input.inviter} at ${input.company} invited you to join the company's wellbeing plan on Anandüm.${input.message ? `\n\n"${input.message}"` : ""}\n\nJoin here: ${input.link}\n\nIf you don't know ${input.company}, ignore this email.`,
    html: frame("You're invited to join your company on Anandüm", `
      <p>Hi ${escapeHtml(input.name)},</p>
      <p><strong>${escapeHtml(input.inviter)}</strong> at <strong>${escapeHtml(input.company)}</strong> invited you to join the company's wellbeing plan on Anandüm.</p>
      ${input.message ? `<p><em>${escapeHtml(input.message)}</em></p>` : ""}
      <p><a href="${input.link}">Join ${escapeHtml(input.company)}</a></p>
      <p>If you don't know ${escapeHtml(input.company)}, ignore this email.</p>
    `),
  });
}


type CreatorInviteInput = { subject: string; greeting: string; paragraphs: string[]; link: string; token: string; days: number; imageUrl?: string | null; sender: string; templateKey?: string };

function creatorInviteHtml(input: CreatorInviteInput) {
  const layout = input.templateKey === "collaboration" ? "bold" : input.templateKey === "community" ? "warm" : input.templateKey === "short" ? "professional" : "minimal";
  const brand = "#712E1E";
  const paragraphs = input.paragraphs.map((item) => `<p style="margin:0 0 14px">${escapeHtml(item).replace(/\n/g, "<br>")}</p>`).join("");
  const image = input.imageUrl ? `<img src="${escapeHtml(input.imageUrl)}" alt="" style="width:100%;border-radius:8px;margin:0 0 18px;display:block">` : "";
  const steps = `
    <p style="margin:18px 0 6px;font-weight:700">Here is a quick overview of the next steps:</p>
    <p style="margin:0 0 6px"><b>1. Accept your invitation:</b> open the link below to start your creator account.</p>
    <p style="margin:0 0 14px"><b>2. Set up your profile:</b> add your details, links and a few photos so the community can get to know you.</p>`;
  const button = `<p style="margin:22px 0"><a href="${input.link}" style="display:inline-block;padding:13px 26px;background:${brand};color:#ffffff;border-radius:8px;text-decoration:none;font-weight:600">Join Anand\u00fcm</a></p>`;
  const foot = `
    <p style="margin:0 0 4px;font-size:13px;color:#5B6678">The link works for ${input.days} days.</p>
    <p style="margin:14px 0 0">Best regards,<br><b>${escapeHtml(input.sender)}</b></p>
    <p style="margin:22px 0 0;font-size:12px;color:#8897AD">This is an automated message. Please do not reply to this email.</p>`;
  const pixel = `<img src="${(process.env.API_PUBLIC_URL || "https://anandam-backend.vercel.app").replace(/\/$/, "")}/api/invitations/open/${encodeURIComponent(input.token)}" width="1" height="1" alt="" style="display:none">`;
  const font = "font-family:Arial,Helvetica,sans-serif;color:#20283A;line-height:1.55;font-size:15px";
  const hello = `<p style="margin:0 0 14px;font-weight:700">${escapeHtml(input.greeting)}</p>`;
  const logo = `<div style="font-size:20px;font-weight:700;color:${brand};margin:0 0 18px">Anand\u00fcm</div>`;

  if (layout === "bold") {
    return `<div style="max-width:600px;margin:0 auto;${font};background:#ffffff">
      <div style="background:${brand};color:#ffffff;padding:36px 32px;border-radius:12px 12px 0 0;text-align:center">
        <div style="font-size:30px;font-weight:800;line-height:1.2">Hey, Creator!<br>You are invited</div>
        <div style="margin-top:10px;font-size:15px;opacity:.9">A little invitation to something bigger</div>
      </div>
      <div style="padding:28px 32px;border:1px solid #EFE6DF;border-top:none;border-radius:0 0 12px 12px">${image}${hello}${paragraphs}${steps}${button}${foot}</div>${pixel}</div>`;
  }
  if (layout === "warm") {
    return `<div style="background:#F8F1E9;padding:24px 12px;${font}"><div style="max-width:600px;margin:0 auto;background:#FFFDF9;border:1px solid #EADFD3;border-radius:16px;padding:32px">
      ${logo}${image}${hello}${paragraphs}${steps}${button}${foot}</div>${pixel}</div>`;
  }
  if (layout === "professional") {
    return `<div style="max-width:600px;margin:0 auto;${font};background:#ffffff;border:1px solid #E5E5E5">
      <div style="background:${brand};color:#ffffff;padding:18px 28px;font-size:19px;font-weight:700">Anand\u00fcm</div>
      <div style="padding:28px">${image}<p style="margin:0 0 14px;font-size:17px;font-weight:700">Creator invitation</p>${hello}${paragraphs}${steps}${button}${foot}</div>${pixel}</div>`;
  }
  return `<div style="max-width:600px;margin:0 auto;${font};background:#ffffff;padding:32px">
    ${logo}<h2 style="margin:0 0 18px;font-size:22px;color:#20283A">Your invitation to join Anand\u00fcm.</h2>${image}${hello}${paragraphs}${steps}${button}${foot}${pixel}</div>`;
}

export async function sendCreatorInviteEmail(email: string, input: CreatorInviteInput) {
  return transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: input.subject,
    text: `${input.greeting}\n\n${input.paragraphs.join("\n\n")}\n\nNext steps:\n1. Accept your invitation.\n2. Set up your profile.\n\nJoin Anand\u00fcm: ${input.link}\n\nThe link works for ${input.days} days. Invited by ${input.sender}.`,
    html: creatorInviteHtml(input),
  });
}
