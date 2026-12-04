/**
 * Delivery adapters. "log" (the default without SMTP_URL, always in demo
 * unless SMTP is configured explicitly) makes no network request at all; it
 * only records that the e-mail would have been sent. "smtp" uses nodemailer.
 * Error messages are cleaned of the SMTP password and URL.
 */

import type { NotifyTransportConfig } from "../server/config";

export interface OutgoingMail {
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailTransport {
  readonly kind: "smtp" | "log";
  send(mail: OutgoingMail): Promise<void>;
  close(): void;
}

/** "s***@example.com" — enough to recognise, not a full address in logs. */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${address[0]}***${address.slice(at)}`;
}

export function createLogTransport(log: (line: string) => void = (line) => console.log(line)): MailTransport {
  return {
    kind: "log",
    async send(mail) {
      log(`[safiri] e-mail not sent (log-only transport): ${mail.id} to ${maskAddress(mail.to)} · ${mail.subject}`);
    },
    close() {},
  };
}

export function scrub(message: string, config: NotifyTransportConfig): string {
  let out = message;
  if (config.kind === "smtp" && config.password && config.password.length >= 3) {
    out = out.split(config.password).join("[redacted]");
    out = out.split(encodeURIComponent(config.password)).join("[redacted]");
  }
  const raw = process.env.SMTP_URL;
  if (raw) out = out.split(raw).join("[SMTP_URL]");
  return out.replace(/smtps?:\/\/[^\s'"]+/gi, "[SMTP_URL]").slice(0, 500);
}

export async function createSmtpTransport(config: Extract<NotifyTransportConfig, { kind: "smtp" }>): Promise<MailTransport> {
  const nodemailer = await import("nodemailer");
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTls,
    ignoreTLS: !config.secure && !config.requireTls,
    auth: config.user ? { user: config.user, pass: config.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    logger: false,
    debug: false,
  });
  return {
    kind: "smtp",
    async send(mail) {
      try {
        await transporter.sendMail({
          from: config.from,
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          // Stable per notification: a receiving system can drop a duplicate
          // if a crash made us send the same message twice.
          messageId: `<${mail.id.replace(/[^A-Za-z0-9._-]/g, ".")}@notify.safiri>`,
          headers: { "X-Safiri-Notification-Id": mail.id, "Auto-Submitted": "auto-generated" },
        });
      } catch (error) {
        const e = error as { message?: string; code?: string; responseCode?: number };
        const detail = [e.code, e.responseCode].filter(Boolean).join(" ");
        throw new Error(scrub(`${e.message ?? String(error)}${detail ? ` (${detail})` : ""}`, config));
      }
    },
    close() {
      transporter.close();
    },
  };
}

export async function createTransport(config: NotifyTransportConfig): Promise<MailTransport> {
  return config.kind === "smtp" ? createSmtpTransport(config) : createLogTransport();
}
