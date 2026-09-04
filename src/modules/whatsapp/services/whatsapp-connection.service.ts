import { prisma } from '../../../shared/plugins/prisma';
import { encrypt, decrypt, fingerprint } from '../../../shared/utils/crypto';
import { AppError } from '../../../shared/errors/AppError';
import { env } from '../../../config/env';
import { segredoWebhookTenants } from '../../notifications/segredo-webhook';
import { aiQuotaService } from '../../ai/services/ai-quota.service';
import {
  uazapiAdminService,
  UazapiAdminService,
  UazapiError,
  type EstadoConexao,
} from '../../../shared/services/uazapi-admin.service';

/** O que o painel precisa saber para desenhar o cartão de conexão. */
export interface StatusWhatsapp {
  /** A barbearia já tem instância criada (mesmo que ainda não pareada)? */
  provisionado: boolean;
  conectado: boolean;
  /** Número pareado, quando conectado. */
  numero: string | null;
  /** QR em base64 para escanear, quando aguardando pareamento. */
  qrcode?: string;
  /** Código de pareamento, alternativa ao QR. */
  paircode?: string;
  /** Desligado no servidor (sem admintoken): o painel esconde o cartão. */
  disponivel: boolean;
  /** Agente de atendimento: `null` quando a barbearia não contratou. */
  ia: { limite: number; usadas: number; restantes: number } | null;
}

/**
 * Conexão do WhatsApp PRÓPRIO da barbearia.
 *
 * Fluxo, com as duas credenciais da uazapi (ver uazapi-admin.service.ts):
 *
 *   1. POST /instance/init      (admintoken) → cria a instância, devolve o token dela
 *   2. POST /webhook            (token)      → aponta os eventos para o nosso receptor
 *   3. POST /instance/connect   (token)      → devolve QR ou código de pareamento
 *   4. o dono pareia no celular; o webhook avisa que conectou
 *
 * O token da instância é cifrado ANTES de encostar no banco. O passo 2 vem antes
 * do 3 de propósito: se o pareamento acontecesse antes do webhook existir, o
 * evento de conexão se perderia e o painel ficaria "aguardando" para sempre.
 */
export class WhatsappConnectionService {
  constructor(private readonly uazapi: UazapiAdminService = uazapiAdminService) {}

  /**
   * URL que a instância desta barbearia deve chamar. É o MESMO receptor que já
   * atende o número do sistema — o segredo está no caminho e o tenant é
   * descoberto pelo token que a uazapi manda no corpo.
   */
  private urlWebhook(): string | null {
    const base = (env.PUBLIC_API_URL || '').replace(/\/+$/, '');
    // Em dev PUBLIC_API_URL é localhost, que a uazapi não alcança — daí o
    // registro do webhook ser best-effort e o painel também consultar status.
    // Segredo do servidor DAS BARBEARIAS: é nele que estas instâncias vivem, e
    // cada servidor uazapi tem o seu.
    const segredo = segredoWebhookTenants();
    if (!base || !segredo) return null;
    return `${base}/api/webhooks/uazapi/${segredo}`;
  }

  /**
   * Estado do agente para o painel. `null` quando não contratado — o cartão
   * então nem menciona IA, em vez de mostrar "0 de 0".
   */
  private async estadoIa(tenantId: string) {
    const cota = await aiQuotaService.estado(tenantId).catch(() => null);
    if (!cota || cota.limite <= 0) return null;
    return { limite: cota.limite, usadas: cota.usadas, restantes: cota.restantes };
  }

  private async tenantDe(tenantId: string) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        slug: true,
        wa_instance_id: true,
        wa_instance_token: true,
        wa_number: true,
        wa_addon_enabled: true,
      },
    });
    if (!tenant) throw new AppError('Barbearia não encontrada', 404);
    return tenant;
  }

  /**
   * Estado atual, para o painel. Nunca estoura por causa do provedor: se a
   * uazapi estiver fora do ar, o cartão mostra "não conectado" em vez de
   * derrubar a tela de configurações inteira.
   */
  async status(tenantId: string): Promise<StatusWhatsapp> {
    if (!this.uazapi.configurado) {
      return { provisionado: false, conectado: false, numero: null, disponivel: false, ia: null };
    }

    const [tenant, ia] = await Promise.all([this.tenantDe(tenantId), this.estadoIa(tenantId)]);

    // Quem tem instância continua vendo o cartão mesmo com o add-on desligado —
    // é como consegue desconectar. Esconder deixaria a barbearia presa a uma
    // instância que ela não vê e não usa.
    const disponivel = tenant.wa_addon_enabled || !!tenant.wa_instance_token;
    if (!disponivel) {
      return { provisionado: false, conectado: false, numero: null, disponivel: false, ia };
    }

    if (!tenant.wa_instance_token) {
      return { provisionado: false, conectado: false, numero: null, disponivel: true, ia };
    }

    try {
      const estado = await this.uazapi.status(decrypt(tenant.wa_instance_token));
      await this.registrarEstado(tenantId, estado);
      return {
        provisionado: true,
        conectado: estado.conectado,
        numero: estado.numero ?? tenant.wa_number,
        qrcode: estado.qrcode,
        paircode: estado.paircode,
        disponivel: true,
        ia,
      };
    } catch (erro) {
      console.error('[WhatsApp] Falha ao consultar status da instância:', erro);
      return {
        provisionado: true,
        conectado: false,
        numero: tenant.wa_number,
        disponivel: true,
        ia,
      };
    }
  }

  /**
   * Começa (ou retoma) a conexão e devolve o QR/código para o painel exibir.
   *
   * Idempotente: chamar de novo com instância já criada NÃO cria outra — só pede
   * um QR novo. Criar instância duplicada consumiria vaga do plano e deixaria
   * sessão órfã pendurada no servidor.
   */
  async conectar(tenantId: string, phone?: string): Promise<StatusWhatsapp> {
    if (!this.uazapi.configurado) {
      throw new AppError(
        'Conexão de WhatsApp próprio indisponível: servidor não configurado.',
        503,
      );
    }

    const tenant = await this.tenantDe(tenantId);

    // 403 e não 503: não é o servidor que está fora, é esta barbearia que não
    // contratou. A mensagem precisa dizer isso, senão vira chamado de suporte.
    if (!tenant.wa_addon_enabled) {
      throw new AppError(
        'O WhatsApp próprio não está incluído no seu plano. Fale com o suporte para ativar.',
        403,
      );
    }

    let tokenInstancia = tenant.wa_instance_token
      ? decrypt(tenant.wa_instance_token)
      : null;

    if (!tokenInstancia) {
      await this.assertVagaNoPlano();

      const instancia = await this.traduzirErro(() =>
        this.uazapi.criarInstancia(`growingman-${tenant.slug}`),
      );
      tokenInstancia = instancia.token;

      // Grava ANTES de qualquer outra chamada: se o processo morrer entre criar
      // e conectar, a instância já existe no servidor e ficaria órfã — sem o
      // token no banco, a próxima tentativa criaria outra e queimaria vaga.
      await prisma.tenant.update({
        where: { id: tenantId },
        data: {
          wa_instance_id: instancia.id,
          wa_instance_token: encrypt(instancia.token),
          // Chave pela qual o webhook desta instância acha esta barbearia.
          wa_instance_token_hash: fingerprint(instancia.token),
          whatsapp_session_status: 'PENDING',
        },
      });

      const url = this.urlWebhook();
      if (url) {
        // Best-effort: sem webhook o pareamento ainda funciona, só não avisa
        // sozinho — o painel descobre pelo status. Falhar aqui e abortar seria
        // pior, deixaria a barbearia sem conseguir conectar de jeito nenhum.
        await this.uazapi
          .registrarWebhook(tokenInstancia, url)
          .catch((erro) => console.error('[WhatsApp] Falha ao registrar webhook:', erro));
      } else {
        console.warn(
          '[WhatsApp] PUBLIC_API_URL ou UAZAPI_TENANT_WEBHOOK_SECRET ausente: instância criada sem webhook.',
        );
      }
    }

    const estado = await this.traduzirErro(() => this.uazapi.conectar(tokenInstancia!, phone));
    await this.registrarEstado(tenantId, estado);

    return {
      provisionado: true,
      conectado: estado.conectado,
      numero: estado.numero ?? tenant.wa_number,
      qrcode: estado.qrcode,
      paircode: estado.paircode,
      disponivel: true,
      ia: await this.estadoIa(tenantId),
    };
  }

  /**
   * Desliga o número próprio. Os agendamentos voltam a sair pelo número do
   * sistema no envio seguinte, sem nada mais a fazer — é o mesmo caminho de quem
   * nunca conectou (ver WhatsappService.sendFromTenant).
   */
  async desconectar(tenantId: string): Promise<void> {
    const tenant = await this.tenantDe(tenantId);
    if (!tenant.wa_instance_token) return;

    // Limpa o banco PRIMEIRO. Se a uazapi estiver fora do ar, o dono ainda
    // consegue desligar do lado dele — o contrário deixaria a barbearia presa a
    // uma instância que ela não quer mais.
    await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        wa_instance_id: null,
        wa_instance_token: null,
        wa_instance_token_hash: null,
        wa_number: null,
        wa_connected_at: null,
        whatsapp_session_status: 'DISCONNECTED',
      },
    });

    await this.uazapi
      .desconectar(decrypt(tenant.wa_instance_token))
      .catch((erro) => console.error('[WhatsApp] Falha ao desconectar no provedor:', erro));
  }

  /** Reflete no banco o que o provedor respondeu. */
  private async registrarEstado(tenantId: string, estado: EstadoConexao): Promise<void> {
    await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        whatsapp_session_status: estado.conectado ? 'CONNECTED' : 'PENDING',
        ...(estado.conectado
          ? { wa_number: estado.numero ?? null, wa_connected_at: new Date() }
          : {}),
      },
    });
  }

  /**
   * O plano tem vaga para mais uma instância?
   *
   * Contamos as NOSSAS (tenants com token gravado), não `/instance/all`: o
   * servidor pode hospedar instâncias de outros usos, e o número que interessa
   * é quantas barbearias já ocupam vaga. Sem teto configurado, não barra nada.
   */
  private async assertVagaNoPlano(): Promise<void> {
    const teto = env.UAZAPI_MAX_INSTANCES;
    if (!teto) return;

    const usadas = await prisma.tenant.count({ where: { wa_instance_token: { not: null } } });
    if (usadas >= teto) {
      throw new AppError(
        'Limite de números de WhatsApp do plano atingido. Fale com o suporte para liberar mais.',
        409,
      );
    }
  }

  /** Erro do provedor vira mensagem que o dono da barbearia entende. */
  private async traduzirErro<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (erro) {
      if (erro instanceof UazapiError) {
        console.error('[WhatsApp] uazapi recusou:', erro.message, erro.corpo);
        throw new AppError(
          'Não foi possível falar com o servidor de WhatsApp. Tente de novo em instantes.',
          502,
        );
      }
      throw erro;
    }
  }
}

export const whatsappConnectionService = new WhatsappConnectionService();
