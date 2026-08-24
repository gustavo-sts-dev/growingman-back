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

  /**
   * Template HTML do e-mail de verificação de conta enviado no onboarding.
   * Mesmo padrão visual do e-mail de reset de senha.
   */
  buildVerificationEmailHtml(name: string, link: string): string {
    return `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto;">
        <h2 style="color: #111;">Confirme seu e-mail</h2>
        <p>Olá, ${name}.</p>
        <p>Você iniciou o cadastro da sua barbearia na plataforma Growingman. Clique no botão abaixo para confirmar seu e-mail e concluir o cadastro. O link é válido por 24 horas.</p>
        <p style="text-align: center; margin: 32px 0;">
          <a href="${link}" style="background: #111; color: #fff; padding: 12px 24px; border-radius: 8px; text-decoration: none; display: inline-block;">Confirmar e-mail e criar conta</a>
        </p>
        <p style="color: #666; font-size: 13px;">Se você não iniciou este cadastro, ignore este e-mail — nenhuma conta será criada.</p>
        <p style="color: #666; font-size: 13px;">Ou copie e cole este link no navegador:<br><a href="${link}" style="color: #111; word-break: break-all;">${link}</a></p>
      </div>
    `;
  }
}

export const emailService = new EmailService();
