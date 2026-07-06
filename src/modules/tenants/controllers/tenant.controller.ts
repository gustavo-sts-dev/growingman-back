import { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../../../shared/plugins/prisma';
import { tenantService } from '../services/tenant.service';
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

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        slug: true,
        is_active: true,
        theme_bg: true,
        theme_card: true,
        theme_text: true,
        theme_title: true,
        theme_button_bg: true,
        theme_button_text: true,
        theme_accent: true,
        font_family: true,
        logo_url: true,
        cancellation_policy_hours: true,
        global_commission_rate: true,
        privacy_policy_url: true,
        terms_of_service_url: true,
        site_preset: true,
        address: true,
        page_headline: true,
        page_subheadline: true,
        hero_layout: true,
        hero_image_url: true,
        show_stats: true,
        show_team: true,
        show_reviews: true,
        stat_clients: true,
        stat_rating: true,
        stat_experience: true,
        // Expediente / grade de horários (dashboard do dono edita esses campos).
        opening_time: true,
        closing_time: true,
        lunch_start: true,
        lunch_end: true,
        slot_interval_minutes: true,
        // Mercado Pago: selecionamos só para derivar `mp_connected`; NÃO expomos o token cru.
        // TODO(SEC-6-1): cifrar o token em repouso e nunca devolver o valor em respostas.
        mp_access_token: true,
      }
    });

    if (!tenant) {
      return reply.status(404).send({ message: 'Tenant não encontrado' });
    }

    // Deriva estado "conectado" e remove o segredo do payload de resposta.
    const { mp_access_token, ...safe } = tenant;
    return reply.send({ ...safe, mp_connected: Boolean(mp_access_token) });
  }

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
