import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { tenantService } from '../services/tenant.service';
import { referralService } from '../services/referral.service';
import { requireTenantId } from '../../../shared/utils/require-tenant';
import { onboardingSchema, updateMyTenantSchema } from '../schemas/tenant.schema';

const resendSchema = z.object({ email: z.string().trim().toLowerCase().email() });

export class TenantController {
  /**
   * POST /onboarding/initiate
   * Valida dados, salva payload no Redis e envia e-mail de verificação.
   * O tenant/user NÃO são criados aqui.
   */
  initiateOnboarding = async (req: FastifyRequest, reply: FastifyReply) => {
    const parsedData = onboardingSchema.safeParse(req.body);

    if (!parsedData.success) {
      return reply.code(400).send({
        message: 'Dados de entrada inválidos',
        errors: parsedData.error.format(),
      });
    }

    const result = await tenantService.initiateOnboarding(parsedData.data);
    return reply.code(200).send(result);
  };

  /**
   * GET /onboarding/confirm?token=<token>
   * Consome o token do Redis, cria o tenant + user e dispara o billing.
   */
  confirmOnboarding = async (
    req: FastifyRequest<{ Querystring: { token?: string } }>,
    reply: FastifyReply,
  ) => {
    const { token } = req.query;
    if (!token || typeof token !== 'string' || token.length < 10) {
      return reply.code(400).send({ message: 'Token inválido.' });
    }

    const result = await tenantService.confirmOnboarding(token);
    return reply.code(201).send(result);
  };

  /**
   * POST /onboarding/resend
   * Reenvia o e-mail de verificação (resposta genérica — não vaza pendências).
   */
  resendVerification = async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = resendSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: 'E-mail inválido.' });
    }

    const result = await tenantService.resendVerification(parsed.data.email);
    return reply.code(200).send(result);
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
  };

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
  };
}

export const tenantController = new TenantController();
