export interface MailerConfig {
  resendApiKey?: string;
  emailFrom?: string;
  publicUrl: string;
  quiet?: boolean;
}

export interface MailResult {
  sent: boolean;
  error?: string;
}

/** Sends transactional email through Resend when configured. */
export class Mailer {
  constructor(private readonly config: MailerConfig) {}

  get configured(): boolean {
    return Boolean(this.config.resendApiKey);
  }

  async send(to: string, subject: string, text: string): Promise<MailResult> {
    if (!this.config.resendApiKey) return { sent: false, error: 'not_configured' };
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: this.config.emailFrom ?? 'Quantz <onboarding@resend.dev>',
          to: [to],
          subject,
          text,
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        return { sent: false, error: `resend_http_${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}` };
      }
      return { sent: true };
    } catch (error) {
      return { sent: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
