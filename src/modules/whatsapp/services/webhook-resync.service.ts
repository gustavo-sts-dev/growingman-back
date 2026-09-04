import { prismaBase } from '../../../shared/plugins/prisma';
import { decrypt } from '../../../shared/utils/crypto';
import { env } from '../../../config/env';
import { segredoWebhookTenants } from '../../notifications/segredo-webhook';
import {
  uazapiAdminService,
  UazapiAdminService,
} from '../../../shared/services/uazapi-admin.service';

/**
 * Re-registra o webhook de todas as instâncias de barbearia já existentes.
 *
 * Existe por dois motivos, e o primeiro é o que dói:
 *
 * 1. ROTAÇÃO DO SEGREDO. A URL carrega o segredo do servidor DAS BARBEARIAS no
 *    caminho e é gravada DENTRO da instância, no servidor da uazapi, no momento
 *    em que ela é criada. Trocar o segredo no nosso .env não avisa ninguém: as
 *    instâncias seguem postando para a URL antiga, que passa a devolver 404, e
 *    os eventos de conexão somem em silêncio. O painel continua funcionando
 *    (ele consulta status durante o pareamento), então a falha não aparece —
 *    só deixa de detectar a barbearia que caiu de madrugada.
 *
 * 2. REGISTRO QUE FALHOU NA CRIAÇÃO. Registrar o webhook é best-effort no fluxo
 *    de conexão, de propósito: falhar ali e abortar deixaria a barbearia sem
 *    conseguir conectar de jeito nenhum. O preço é que pode haver instância no
 *    ar sem webhook, e esta rotina é quem conserta.
 *
 * Idempotente: registrar de novo a mesma URL é um no-op do lado da uazapi, então
 * rodar sem necessidade não causa dano.
 */

export interface ResultadoResync {
  /** Instâncias encontradas no banco. */
  total: number;
  /** Re-registradas com sucesso. */
  ok: number;
  /** Falharam — o log traz o motivo de cada uma. */
  falhas: number;
  /** Ids dos tenants que falharam, para conferência manual. */
  tenantsComFalha: string[];
}

export type ResyncLogger = {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
};

/**
 * Quantas instâncias reconfiguramos ao mesmo tempo.
 *
 * Baixo de propósito: o servidor uazapi é o mesmo que atende os envios de
 * verdade, e uma rajada de dezenas de requisições concorrentes para consertar
 * webhook não vale atrapalhar o lembrete de alguém saindo agora.
 */
const CONCORRENCIA = 4;

export class WebhookResyncService {
  constructor(private readonly uazapi: UazapiAdminService = uazapiAdminService) {}

  /**
   * URL atual. Deliberadamente recalculada aqui, e não lida de lugar nenhum:
   * é o valor NOVO do segredo que precisa chegar às instâncias.
   */
  private urlWebhook(): string | null {
    const base = (env.PUBLIC_API_URL || '').replace(/\/+$/, '');
    // Segredo do servidor DAS BARBEARIAS: é nele que estas instâncias vivem, e
    // cada servidor uazapi tem o seu.
    const segredo = segredoWebhookTenants();
    if (!base || !segredo) return null;
    return `${base}/api/webhooks/uazapi/${segredo}`;
  }

  async executar(log: ResyncLogger): Promise<ResultadoResync> {
    const vazio: ResultadoResync = { total: 0, ok: 0, falhas: 0, tenantsComFalha: [] };

    if (!this.uazapi.configurado) {
      log.warn({}, 'Resync ignorado: servidor uazapi de tenants não configurado.');
      return vazio;
    }

    const url = this.urlWebhook();
    if (!url) {
      // Sem isto reconfiguraríamos todas as instâncias para uma URL quebrada —
      // pior que não fazer nada, porque desfaz registros que estavam certos.
      log.error({}, 'Resync abortado: PUBLIC_API_URL ou UAZAPI_TENANT_WEBHOOK_SECRET ausente.');
      return vazio;
    }

    const tenants = await prismaBase.tenant.findMany({
      where: { wa_instance_token: { not: null } },
      select: { id: true, slug: true, wa_instance_token: true },
    });

    const resultado: ResultadoResync = {
      total: tenants.length,
      ok: 0,
      falhas: 0,
      tenantsComFalha: [],
    };

    if (!tenants.length) {
      log.info({}, 'Nenhuma barbearia com WhatsApp próprio: nada a re-registrar.');
      return resultado;
    }

    // Fila simples com N trabalhadores em paralelo. Sem dependência nova: o
    // BullMQ do projeto é para trabalho recorrente, e isto roda sob demanda.
    const fila = [...tenants];
    const trabalhador = async () => {
      for (;;) {
        const tenant = fila.shift();
        if (!tenant) return;

        try {
          // Falha de decifração é um caso à parte: significa ENCRYPTION_KEY
          // trocada, e aí NENHUMA instância será recuperável. Deixar explodir
          // por tenant faria o relatório mostrar "todas falharam" sem dizer por quê.
          const token = decrypt(tenant.wa_instance_token!);
          await this.uazapi.registrarWebhook(token, url);
          resultado.ok += 1;
        } catch (erro) {
          resultado.falhas += 1;
          resultado.tenantsComFalha.push(tenant.id);
          log.error(
            { tenantId: tenant.id, slug: tenant.slug, erro: String(erro) },
            'Falha ao re-registrar webhook da barbearia.',
          );
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCORRENCIA, tenants.length) }, trabalhador),
    );

    log.info(
      { total: resultado.total, ok: resultado.ok, falhas: resultado.falhas },
      'Re-registro de webhooks concluído.',
    );

    return resultado;
  }
}

export const webhookResyncService = new WebhookResyncService();
