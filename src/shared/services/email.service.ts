import { Resend } from 'resend';
import { env } from '../../config/env';

// Valor default (placeholder) do env quando a Resend NÃO foi configurada de verdade.
const PLACEHOLDER_API_KEY = 're_123456789';

export class EmailService {
  private client: Resend | null = null;

  private get isConfigured() {
    return !!env.RESEND_API_KEY && env.RESEND_API_KEY !== PLACEHOLDER_API_KEY;
  }

  private getClient(): Resend | null {
    if (!this.isConfigured) return null;
    if (!this.client) {
      this.client = new Resend(env.RESEND_API_KEY);
    }
    return this.client;
  }

  /**
   * Envia um e-mail via Resend. Se a Resend não estiver configurada (dev),
   * loga o assunto/conteúdo no console e retorna false — o chamador NÃO deve
   * tratar isso como erro (fluxo de reset de senha responde 200 genérico).
   */
  async send(params: {
    to: string;
    subject: string;
    html: string;
    text?: string;
  }): Promise<boolean> {
    const client = this.getClient();

    if (!client) {
      if (env.NODE_ENV !== 'production') {
        console.warn(
          `[Email][dev] Resend não configurada. E-mail NÃO enviado para ${params.to}. Assunto: "${params.subject}".`,
        );
      }
      return false;
    }

    try {
      const { error } = await client.emails.send({
        from: env.RESEND_FROM_EMAIL,
        to: params.to,
        subject: params.subject,
        html: params.html,
        ...(params.text ? { text: params.text } : {}),
      });

      if (error) {
        console.error('[Resend Error]:', error);
        return false;
      }

      return true;
    } catch (error) {
      console.error('[Resend Exception]:', error);
      return false;
    }
  }
}

export const emailService = new EmailService();
