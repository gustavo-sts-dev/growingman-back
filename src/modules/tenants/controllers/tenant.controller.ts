import { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { tenantService } from '../services/tenant.service';

// Validador Zod
const onboardingSchema = z.object({
  adminName: z.string().min(3),
  adminEmail: z.string().email(),
  adminCpfCnpj: z.string().min(11),
  adminPassword: z.string().min(6),
  tenantName: z.string().min(3),
  tenantSlug: z.string().min(3).regex(/^[a-z0-9-]+$/, "O slug deve conter apenas letras minúsculas, números e hifens"),
});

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
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) {
      return reply.status(401).send({ message: 'Acesso não autorizado' });
    }
    
    const { prisma } = await import('../../../shared/plugins/prisma');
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
    const tenantId = (req.user as any)?.tenantId;
    if (!tenantId) {
      return reply.status(401).send({ message: 'Acesso não autorizado' });
    }
    const updated = await tenantService.updateMyTenant(tenantId, req.body as any);
    return reply.send(updated);
  }
}

export const tenantController = new TenantController();
