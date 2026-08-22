import { env } from '../../config/env';

/**
 * Tempo máximo por envio. Sem isto o fallback é decorativo: a falha típica da
 * Z-API é a instância fora do ar, e aí o `fetch` fica pendurado até o timeout
 * padrão do Node — o lembrete de agendamento já perdeu a janela quando a uazapi
 * finalmente é chamada.
 */
const TIMEOUT_MS = 10_000;

/**
 * A sondagem de status é mais curta que o envio de propósito: ela entra no
 * caminho da request de login por PIN, e o pior caso soma com o envio.
 */
const STATUS_TIMEOUT_MS = 4_000;

/**
 * Por quanto tempo o resultado de `/status` vale. Sem cache, todo envio pagaria
 * uma ida e volta extra; com uma janela longa demais, uma queda no meio dela
 * mandaria mensagens para o vazio. 30s é o meio-termo.
 */
const STATUS_TTL_MS = 30_000;

/** Resultado de uma tentativa isolada em um provedor. */
type Tentativa =
  | { ok: true }
  | { ok: false; motivo: unknown };

export class WhatsappService {
  /** Cache de `/status` da Z-API. Ver `zapiNoAr()`. */
  private statusZapi = { conectada: false, expiraEm: 0 };

  private get zapiConfigurada() {
    return !!(env.ZAPI_INSTANCE_ID && env.ZAPI_TOKEN && env.ZAPI_CLIENT_TOKEN);
  }

  private get uazapiConfigurada() {
    return !!(env.UAZAPI_BASE_URL && env.UAZAPI_TOKEN);
  }

  private get zapiBaseUrl() {
    return `https://api.z-api.io/instances/${env.ZAPI_INSTANCE_ID}/token/${env.ZAPI_TOKEN}`;
  }

  private get zapiHeaders() {
    return {
      'Content-Type': 'application/json',
      'Client-Token': env.ZAPI_CLIENT_TOKEN || '',
    };
  }

  /**
   * Normaliza para DDI + DDD + número (ex.: 5511999999999). Os dois provedores
   * esperam o mesmo formato, então a conversão é feita uma vez só.
   */
  private normalizarTelefone(phone: string): string {
    const limpo = phone.replace(/\D/g, '');
    return limpo.startsWith('55') ? limpo : `55${limpo}`;
  }

  /**
   * A Z-API está de fato conectada ao WhatsApp?
   *
   * ISTO NÃO É PARANOIA — é o buraco que torna o fallback inútil sem a checagem.
   * Com a instância DESCONECTADA, `POST /send-text` responde **200** com
   * `zaapId`/`messageId`, como se tivesse dado certo: ela só enfileira. Decidir
   * pelo status HTTP da resposta faz o envio parecer bem-sucedido e a reserva
   * nunca entra — a mensagem some em silêncio. `GET /status` é o único lugar
   * onde a desconexão aparece (`connected: false`).
   *
   * Falha na sondagem conta como fora do ar: sem resposta não dá para afirmar
   * que está no ar, e o custo de errar para o lado da reserva é uma mensagem
   * duplicada — contra uma mensagem perdida do outro lado.
   */
  private async zapiNoAr(): Promise<boolean> {
    const agora = Date.now();
    if (agora < this.statusZapi.expiraEm) return this.statusZapi.conectada;

    let conectada = false;
    try {
      const response = await fetch(`${this.zapiBaseUrl}/status`, {
        headers: this.zapiHeaders,
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      const data = (await response.json()) as { connected?: boolean };
      conectada = response.ok && data?.connected === true;
    } catch {
      conectada = false;
    }

    this.statusZapi = { conectada, expiraEm: agora + STATUS_TTL_MS };
    return conectada;
  }

  /** Provedor primário. */
  private async enviarPelaZapi(phone: string, message: string): Promise<Tentativa> {
    try {
      const response = await fetch(`${this.zapiBaseUrl}/send-text`, {
        method: 'POST',
        headers: this.zapiHeaders,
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
   *
   * Aqui o 200 vale como sucesso de verdade: a uazapi recusa na hora o que não
   * consegue entregar (número inexistente devolve 500 com o motivo).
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
   * Tenta a Z-API e, se ela estiver desconectada, falhar OU não estiver
   * configurada, cai para a uazapi. Cada envio é uma notificação isolada (PIN de
   * login, lembrete de agendamento) — repetir na reserva não gera duplicidade,
   * porque só chegamos lá quando o primeiro provedor não confirmou o envio.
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
      // Sem reserva para onde ir, a sondagem só somaria latência: o envio
      // aconteceria de qualquer jeito, conectado ou não. Ela existe para
      // DECIDIR entre provedores.
      const podeSondar = this.uazapiConfigurada;

      if (!podeSondar || (await this.zapiNoAr())) {
        const tentativa = await this.enviarPelaZapi(numero, message);
        if (tentativa.ok) return true;

        console.error('[Z-API Error]:', tentativa.motivo);
        if (!this.uazapiConfigurada) return false;
        console.warn('[WhatsApp] Z-API falhou, tentando a uazapi.');
      } else {
        console.warn('[WhatsApp] Z-API desconectada, indo direto para a uazapi.');
      }
    }

    const reserva = await this.enviarPelaUazapi(numero, message);
    if (reserva.ok) return true;

    console.error('[uazapi Error]:', reserva.motivo);
    return false;
  }
}

export const whatsappService = new WhatsappService();
