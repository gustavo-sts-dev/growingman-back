import { env } from '../../config/env';

export class WhatsappService {
  private get isConfigured() {
    return !!(env.ZAPI_INSTANCE_ID && env.ZAPI_TOKEN && env.ZAPI_CLIENT_TOKEN);
  }

  private get baseUrl() {
    return `https://api.z-api.io/instances/${env.ZAPI_INSTANCE_ID}/token/${env.ZAPI_TOKEN}`;
  }

  private get headers() {
    return {
      'Content-Type': 'application/json',
      'Client-Token': env.ZAPI_CLIENT_TOKEN || '',
    };
  }

  /**
   * Envia uma mensagem de texto para um número.
   * O número deve estar no formato DDI + DDD + Número (ex: 5511999999999)
   */
  async sendText(phone: string, message: string): Promise<boolean> {
    if (!this.isConfigured) {
      console.warn('[Z-API] Tentativa de envio bloqueada: Z-API não configurada no .env');
      return false;
    }

    try {
      // Limpa tudo que não for número
      let cleanPhone = phone.replace(/\D/g, '');
      if (!cleanPhone.startsWith('55')) {
        cleanPhone = `55${cleanPhone}`;
      }

      const response = await fetch(`${this.baseUrl}/send-text`, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({
          phone: cleanPhone,
          message
        })
      });

      const data = await response.json();
      
      if (!response.ok) {
        console.error('[Z-API Error]:', data);
        return false;
      }

      return true;
    } catch (error) {
      console.error('[Z-API Exception]:', error);
      return false;
    }
  }
}

export const whatsappService = new WhatsappService();
