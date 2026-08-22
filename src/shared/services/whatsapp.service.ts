import { env } from '../../config/env';

/**
 * Tempo máximo por provedor. Sem isto o fallback é decorativo: a falha típica
 * da Z-API é a instância fora do ar, e aí o `fetch` fica pendurado até o
 * timeout padrão do Node — o lembrete de agendamento já perdeu a janela quando
 * a uazapi finalmente é chamada.
 */
const TIMEOUT_MS = 10_000;

/** Resultado de uma tentativa isolada em um provedor. */
type Tentativa =
  | { ok: true }
  | { ok: false; motivo: unknown };

export class WhatsappService {
  private get zapiConfigurada() {
    return !!(env.ZAPI_INSTANCE_ID && env.ZAPI_TOKEN && env.ZAPI_CLIENT_TOKEN);
  }

  private get uazapiConfigurada() {
    return !!(env.UAZAPI_BASE_URL && env.UAZAPI_TOKEN);
  }

  /**
   * Normaliza para DDI + DDD + número (ex.: 5511999999999). Os dois provedores
   * esperam o mesmo formato, então a conversão é feita uma vez só.
   */
  private normalizarTelefone(phone: string): string {
    const limpo = phone.replace(/\D/g, '');
    return limpo.startsWith('55') ? limpo : `55${limpo}`;
  }

  /** Provedor primário. */
  private async enviarPelaZapi(phone: string, message: string): Promise<Tentativa> {
    const baseUrl = `https://api.z-api.io/instances/${env.ZAPI_INSTANCE_ID}/token/${env.ZAPI_TOKEN}`;

    try {
      const response = await fetch(`${baseUrl}/send-text`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Client-Token': env.ZAPI_CLIENT_TOKEN || '',
        },
        body: JSON.stringify({ phone, message }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        return { ok: false, motivo: await this.lerCorpo(response) };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, motivo: error };
    }
  }

  /**
   * Provedor de reserva. Contrato diferente do da Z-API: o token da instância
   * vai no header `token` (não `Client-Token`) e os campos são `number`/`text`
   * (não `phone`/`message`).
   */
  private async enviarPelaUazapi(phone: string, message: string): Promise<Tentativa> {
    // Sem a barra final duplicada caso a env venha com "/" no fim.
    const baseUrl = (env.UAZAPI_BASE_URL || '').replace(/\/+$/, '');

    try {
      const response = await fetch(`${baseUrl}/send/text`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          token: env.UAZAPI_TOKEN || '',
        },
        body: JSON.stringify({ number: phone, text: message }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        return { ok: false, motivo: await this.lerCorpo(response) };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, motivo: error };
    }
  }

  /** O corpo de erro pode não ser JSON (502 de proxy, por exemplo). */
  private async lerCorpo(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      return { status: response.status };
    }
  }

  /**
   * Envia uma mensagem de texto para um número.
   * O número deve estar no formato DDI + DDD + Número (ex: 5511999999999)
   *
   * Tenta a Z-API e, se ela falhar OU não estiver configurada, cai para a
   * uazapi. Cada envio é uma notificação isolada (PIN de login, lembrete de
   * agendamento) — repetir na reserva não gera duplicidade, porque só chegamos
   * lá quando o primeiro provedor não confirmou o envio.
   */
  async sendText(phone: string, message: string): Promise<boolean> {
    if (!this.zapiConfigurada && !this.uazapiConfigurada) {
      console.warn(
        '[WhatsApp] Tentativa de envio bloqueada: nem Z-API nem uazapi configuradas no .env',
      );
      return false;
    }

    const numero = this.normalizarTelefone(phone);

    if (this.zapiConfigurada) {
      const tentativa = await this.enviarPelaZapi(numero, message);
      if (tentativa.ok) return true;

      console.error('[Z-API Error]:', tentativa.motivo);

      if (!this.uazapiConfigurada) return false;
      console.warn('[WhatsApp] Z-API falhou, tentando a uazapi.');
    }

    const reserva = await this.enviarPelaUazapi(numero, message);
    if (reserva.ok) return true;

    console.error('[uazapi Error]:', reserva.motivo);
    return false;
  }
}

export const whatsappService = new WhatsappService();
