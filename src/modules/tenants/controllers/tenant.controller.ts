import { FastifyReply, FastifyRequest } from 'fastify';
import { tenantService } from '../services/tenant.service';
import { referralService } from '../services/referral.service';
import { requireTenantId } from '../../../shared/utils/require-tenant';
import { onboardingSchema, updateMyTenantSchema } from '../schemas/tenant.schema';

export class TenantController {
  onboarding = async (req: FastifyRequest, reply: FastifyReply) => {
    // 1. Validação dos dados
    const parsedData = onboardingSchema.safeParse(req.body);
    
    if (!parsedData.success) {
      return reply.code(400).send({
        message: 'Dados de entrada inválidos',
        errors: parsedData.error.format()
      });
    }

    // 2. Chama o Serviço
    const result = await tenantService.onboardSaaS(parsedData.data);

    // 3. Retorna Sucesso (com QR Code Pix da Assinatura)
    return reply.code(201).send(result);
  };

  getBySlug = async (req: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply) => {
    const { slug } = req.params;
    const tenant = await tenantService.getBySlug(slug);
    return reply.send(tenant);
  };

  getMyTenant = async (req: FastifyRequest, reply: FastifyReply) => {
    const tenantId = requireTenantId(req);
    const tenant = await tenantService.getMyTenant(tenantId);
    if (!tenant) {
      return reply.status(404).send({ message: 'Tenant não encontrado' });
    }
    return reply.send(tenant);
  }

  getMySubscription = async (req: FastifyRequest, reply: FastifyReply) => {
    const tenantId = requireTenantId(req);
    const pricing = await tenantService.getSubscriptionPricing(tenantId);
    return reply.send(pricing);
  };

  /**
   * Programa de indicação do dono: código, descontos e quem ele já trouxe.
   *
   * O tenant sai do token (`requireTenantId`), nunca do body ou da query — senão
   * qualquer dono leria o código e a carteira de indicações de outra barbearia.
   */
  getMyReferrals = async (req: FastifyRequest, reply: FastifyReply) => {
    const tenantId = requireTenantId(req);
    return reply.send(await referralService.summaryFor(tenantId));
  };

  updateMyTenant = async (req: FastifyRequest, reply: FastifyReply) => {
    const tenantId = requireTenantId(req);
    // SEC: valida + filtra o body pela allowlist do schema (mass-assignment safe)
    // antes de chegar ao service. Substitui o antigo `req.body as any` sem validação.
    const data = updateMyTenantSchema.parse(req.body);
    const updated = await tenantService.updateMyTenant(tenantId, data);
    return reply.send(updated);
  }
}

export const tenantController = new TenantController();
