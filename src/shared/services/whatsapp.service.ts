import { env } from '../../config/env';
import { prismaBase } from '../plugins/prisma';
import { decrypt } from '../utils/crypto';
import { baseUrlDosTenants } from './uazapi-admin.service';
import {
  ledgerMensagens,
  type LedgerMensagens,
  type CategoriaMensagem,
  type OrigemMensagem,
} from './whatsapp-ledger.service';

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

/** Credenciais de uma instância uazapi — a do sistema ou a de uma barbearia. */
export interface RemetenteUazapi {
  baseUrl: string;
  token: string;
}

/**
 * ABSTRAÇÃO da leitura das credenciais da barbearia (DIP): o serviço de envio
 * não conhece Prisma, e o teste injeta um leitor de mentira sem tocar no banco.
 */
export interface LeitorCredenciaisTenant {
  /** `null` quando a barbearia não conectou número próprio. */
  paraTenant(tenantId: string): Promise<RemetenteUazapi | null>;
}

/**
 * Leitor de produção.
 *
 * O que muda por tenant é só o TOKEN: o endereço é o do servidor onde as
 * instâncias das barbearias foram criadas (o mesmo do sistema, por padrão, ou
 * outro se UAZAPI_TENANT_BASE_URL apontar para lá). O token é decifrado aqui e
 * em nenhum outro lugar.
 */
export class LeitorCredenciaisPrisma implements LeitorCredenciaisTenant {
  async paraTenant(tenantId: string): Promise<RemetenteUazapi | null> {
    // O endereço das barbearias, que pode ser outro servidor que não o do
    // número do sistema — a instância dela foi CRIADA lá, então é lá que o
    // token dela vale.
    const baseUrl = baseUrlDosTenants();
    if (!baseUrl) return null;

    // `prismaBase`, não `prisma`: o único chamador hoje é o worker de lembretes,
    // que roda fora de requisição e portanto sem tenantStorage. Na prática o
    // cliente estendido também passaria (Tenant não tem coluna tenant_id, então
    // não entra em TENANT_SCOPED_MODELS), mas depender disso é frágil — se o
    // modelo ganhasse a coluna um dia, o lembrete quebraria no worker.
    const tenant = await prismaBase.tenant.findUnique({
      where: { id: tenantId },
      select: { wa_instance_token: true, wa_addon_enabled: true },
    });
    if (!tenant?.wa_instance_token) return null;

    // Trava de cobrança lida no ENVIO, e não só na tela de conectar: parar de
    // pagar devolve as mensagens ao número do sistema sozinho, sem ninguém
    // precisar desconectar a instância na mão. A instância continua existindo —
    // religar o add-on volta a usá-la sem novo pareamento.
    if (!tenant.wa_addon_enabled) return null;

    return { baseUrl, token: decrypt(tenant.wa_instance_token) };
  }
}

export class WhatsappService {
  constructor(
    private readonly credenciais: LeitorCredenciaisTenant = new LeitorCredenciaisPrisma(),
    private readonly ledger: LedgerMensagens = ledgerMensagens,
  ) {}

  /**
   * Registra o envio sem NUNCA derrubá-lo.
   *
   * O ledger existe para medir; se ele virar motivo de lembrete não entregue,
   * inverteu a prioridade. Falha aqui é log e segue.
   */
  private async registrar(
    tenantId: string | undefined,
    categoria: CategoriaMensagem,
    origem: OrigemMensagem,
    enviada: boolean,
  ): Promise<void> {
    if (!tenantId) return;
    try {
      await this.ledger.registrar({ tenantId, categoria, origem, enviada });
    } catch (erro) {
      console.error('[WhatsApp] Falha ao registrar envio no ledger:', erro);
    }
  }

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
  private async enviarPelaUazapi(
    remetente: RemetenteUazapi,
    phone: string,
    message: string,
  ): Promise<Tentativa> {
    try {
      const response = await fetch(`${remetente.baseUrl}/send/text`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          token: remetente.token,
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

  /**
   * A instância uazapi da GROWINGMAN, das envs globais. É por ela que sai tudo
   * que é da plataforma (PIN de login, avisos) e o agendamento de barbearia que
   * ainda não conectou número próprio.
   */
  private remetenteSistema(): RemetenteUazapi | null {
    if (!this.uazapiConfigurada) return null;
    // Sem a barra final duplicada caso a env venha com "/" no fim.
    const baseUrl = (env.UAZAPI_BASE_URL || '').replace(/\/+$/, '');
    return { baseUrl, token: env.UAZAPI_TOKEN || '' };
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
   * Mensagem da PLATAFORMA, pelo número da Growingman.
   *
   * É a porta para o que não é da barbearia: PIN de login, avisos do sistema.
   * O PIN mora aqui de propósito — se ele saísse pelo número da barbearia, uma
   * barbearia que desconectasse o WhatsApp trancaria os próprios clientes para
   * fora do login, e o suporte da falha seria da Growingman de qualquer jeito.
   *
   * Tenta a Z-API e, se ela estiver desconectada, falhar OU não estiver
   * configurada, cai para a uazapi. Cada envio é uma notificação isolada (PIN de
   * login, lembrete de agendamento) — repetir na reserva não gera duplicidade,
   * porque só chegamos lá quando o primeiro provedor não confirmou o envio.
   *
   * O número deve estar no formato DDI + DDD + Número (ex: 5511999999999).
   */
  async sendFromSystem(
    phone: string,
    message: string,
    registro?: { tenantId?: string; categoria?: CategoriaMensagem },
  ): Promise<boolean> {
    const enviada = await this.enviarPeloSistema(phone, message);
    await this.registrar(registro?.tenantId, registro?.categoria ?? 'UTILITY', 'SYSTEM', enviada);
    return enviada;
  }

  /**
   * O envio pelo número do sistema, SEM registrar.
   *
   * Separado porque `sendFromTenant` cai aqui quando a instância da barbearia
   * falha — e aí quem registra é ele, com origem SYSTEM. Se este método
   * registrasse por conta própria, o fallback gravaria duas linhas para uma
   * mensagem só e o volume medido sairia inflado justamente nas barbearias com
   * instância instável.
   */
  private async enviarPeloSistema(phone: string, message: string): Promise<boolean> {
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

    const sistema = this.remetenteSistema();
    if (!sistema) return false;

    const reserva = await this.enviarPelaUazapi(sistema, numero, message);
    if (reserva.ok) return true;

    console.error('[uazapi Error]:', reserva.motivo);
    return false;
  }

  /**
   * Mensagem da BARBEARIA para o cliente dela — confirmação e lembrete de
   * agendamento. Sai pelo número que a barbearia conectou.
   *
   * Existir como método separado de `sendFromSystem` é a regra virando código:
   * quem escreve um envio novo precisa escolher de qual número ele sai, e a
   * escolha fica legível no call site. Um `sendText(phone, msg, tenantId?)` com
   * o tenant opcional seria esquecido em silêncio, e a mensagem sairia pelo
   * número errado sem nada quebrar.
   *
   * Sem número próprio conectado — ou com a instância dela fora do ar — cai no
   * número do sistema. Lembrete que chega de um número desconhecido é pior que
   * lembrete da barbearia, mas é muito melhor que cliente faltando por não ter
   * sido avisado; e é exatamente o comportamento de hoje, então quem não aderir
   * não perde nada.
   */
  async sendFromTenant(
    tenantId: string,
    phone: string,
    message: string,
    categoria: CategoriaMensagem,
  ): Promise<boolean> {
    const proprio = await this.credenciais.paraTenant(tenantId).catch((erro) => {
      // Falha ao ler/decifrar credencial não pode engolir o lembrete.
      console.error('[WhatsApp] Falha ao resolver credencial do tenant:', erro);
      return null;
    });

    if (proprio) {
      const tentativa = await this.enviarPelaUazapi(
        proprio,
        this.normalizarTelefone(phone),
        message,
      );
      if (tentativa.ok) {
        await this.registrar(tenantId, categoria, 'TENANT', true);
        return true;
      }

      console.error('[WhatsApp] Instância da barbearia falhou:', tentativa.motivo);
      console.warn('[WhatsApp] Caindo para o número do sistema.');
    }

    // Origem SYSTEM porque é dela que a mensagem saiu de fato. Registrar TENANT
    // aqui esconderia exatamente o que se quer enxergar: a barbearia cuja
    // instância vive caindo.
    const enviada = await this.enviarPeloSistema(phone, message);
    await this.registrar(tenantId, categoria, 'SYSTEM', enviada);
    return enviada;
  }
}

export const whatsappService = new WhatsappService();
