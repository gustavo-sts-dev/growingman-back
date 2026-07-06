import { prisma } from '../../../shared/plugins/prisma';
import { asaasService } from '../../payments/services/asaas.service';
import { AppError } from '../../../shared/errors/AppError';
import { pickDefined } from '../../../shared/utils/pick-defined';
import bcrypt from 'bcryptjs';
import type { UpdateMyTenantInput, OnboardingInput } from '../schemas/tenant.schema';

// SEC (mass-assignment): allowlist EXPLÍCITA dos campos que o dono pode atualizar
// via PATCH /tenants/my. Qualquer chave fora destas listas é ignorada — o cliente
// não consegue setar plan_tier, asaas_wallet_id, is_active, etc.
//
// Duas listas para PRESERVAR a semântica original:
//  - TRUTHY_FIELDS: só aplicados se truthy (string vazia é IGNORADA — não deixa
//    o dono "apagar" o nome/tema com "").
//  - DEFINED_FIELDS: aplicados se !== undefined (string vazia/null É gravada —
//    permite limpar logo_url, políticas, credenciais MP, etc.).
const TENANT_TRUTHY_FIELDS = [
  'name', 'slug',
  'theme_bg', 'theme_card', 'theme_text', 'theme_title',
  'theme_button_bg', 'theme_button_text', 'theme_accent', 'font_family',
] as const;

const TENANT_DEFINED_FIELDS = [
  'logo_url', 'cancellation_policy_hours', 'global_commission_rate',
  'privacy_policy_url', 'terms_of_service_url', 'site_preset', 'address',
  'page_headline', 'page_subheadline', 'hero_layout', 'hero_image_url',
  'show_stats', 'show_team', 'show_reviews',
  'stat_clients', 'stat_rating', 'stat_experience',
  'mp_access_token', 'mp_user_id',
  // Expediente (lunch_start/end aceitam null → semântica de "definido").
  'opening_time', 'closing_time', 'lunch_start', 'lunch_end', 'slot_interval_minutes',
] as const;

export class TenantService {
  async onboardSaaS(data: OnboardingInput) {
    const {
      adminName,
      adminEmail,
      adminCpfCnpj,
      adminPassword,
      tenantName,
      tenantSlug,
    } = data;

    // 1. Checa se o slug já existe
    const existingTenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (existingTenant) {
      throw new AppError('Este slug já está em uso por outra barbearia.', 400);
    }

    // 2. Cria a Subconta Asaas (Pode falhar se o CPF for inválido no ambiente de produção Asaas)
    let asaasWalletId = null;
    let asaasApiKey = null;
    try {
      const subaccount = await asaasService.createTenantSubaccount(
        tenantName,
        adminCpfCnpj,
        adminEmail
      );
      asaasWalletId = subaccount.walletId;
      asaasApiKey = subaccount.apiKey; // Poderiamos salvar isso criptografado se precisasse usar fora do nosso serviço
    } catch (err: any) {
      // Se estivermos em Sandbox e der erro de validação de CPF, não impedimos a criação do tenant para testes
      // Mas em Produção, isso deve ser um throw error.
      console.warn(`[Asaas] Falha ao criar subconta: ${err.message}. Ignorando em ambiente dev.`);
    }

    // 3. Transação atômica para salvar o Banco
    const { tenant, user } = await prisma.$transaction(async (tx) => {
      // a) Cria o Tenant
      const newTenant = await tx.tenant.create({
        data: {
          name: tenantName,
          slug: tenantSlug,
          asaas_wallet_id: asaasWalletId,
          plan_tier: 'PRO',
        },
      });

      // b) Criptografa a senha
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(adminPassword, salt);

      // c) Cria o Usuário Administrador vinculado ao novo Tenant
      const newUser = await tx.user.create({
        data: {
          tenant_id: newTenant.id,
          role: 'TENANT_ADMIN',
          name: adminName,
          email: adminEmail,
          phone: adminCpfCnpj, // Placeholder, na vida real teríamos um campo de telefone
          password_hash: passwordHash,
          lgpd_consent_at: new Date(),
        },
      });

      return { tenant: newTenant, user: newUser };
    });

    // 4. Cria a Fatura Pix da Assinatura (SaaS) na conta Master
    let paymentData = null;
    try {
      // Cria o customer do dono da barbearia na Conta Master
      const customer = await asaasService.createCustomer(
        adminName,
        '00000000000', // Phone placeholder
        adminEmail,
        adminCpfCnpj
      );

      // Gera a cobrança Pix de R$ 299,00, sem passar tenantApiKey (cai na Master)
      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 3); // Vence em 3 dias
      
      const pixPayment = await asaasService.createPixPayment(
        customer.id,
        299.00,
        dueDate,
        `Assinatura Icon Premium - ${tenantName}`,
        undefined // undefined for master key
      );

      const qrCode = await asaasService.getPixQrCode(pixPayment.id);
      
      paymentData = {
        paymentId: pixPayment.id,
        invoiceUrl: pixPayment.invoiceUrl,
        qrCodeBase64: qrCode.encodedImage,
        qrCodePayload: qrCode.payload
      };
    } catch (err: any) {
      console.warn(`[Asaas] Falha ao gerar pagamento da assinatura: ${err.message}`);
    }

    return {
      success: true,
      tenantId: tenant.id,
      userId: user.id,
      payment: paymentData
    };
  }
  
  async getBySlug(slug: string) {
    const tenant = await prisma.tenant.findUnique({
      where: { slug, is_active: true },
      select: {
        id: true,
        name: true,
        slug: true,
        theme_bg: true,
        theme_card: true,
        theme_text: true,
        theme_title: true,
        theme_button_bg: true,
        theme_button_text: true,
        theme_accent: true,
        font_family: true,
        logo_url: true,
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
        // Expediente exibido na página pública (ex.: "Aberto 08:00–18:00").
        opening_time: true,
        closing_time: true,
        lunch_start: true,
        lunch_end: true,
        slot_interval_minutes: true,
      }
    });

    if (!tenant) {
      throw new AppError('Barbearia não encontrada ou inativa', 404);
    }

    return tenant;
  }
  async updateMyTenant(tenantId: string, data: UpdateMyTenantInput) {
    // Se está trocando o slug, verifica conflito
    if (data.slug) {
      const existing = await prisma.tenant.findFirst({
        where: { slug: data.slug, NOT: { id: tenantId } },
      });
      if (existing) {
        throw new AppError('Este slug já está em uso por outra barbearia.', 409);
      }
    }

    // Monta o `data` do update a partir das allowlists (mass-assignment safe).
    const source = data as Record<string, unknown>;
    const truthyPart: Record<string, unknown> = {};
    for (const key of TENANT_TRUTHY_FIELDS) {
      if (source[key]) truthyPart[key] = source[key];
    }
    const updateData = {
      ...truthyPart,
      ...pickDefined(source, TENANT_DEFINED_FIELDS as unknown as (keyof typeof source)[]),
    };

    const updated = await prisma.tenant.update({
      where: { id: tenantId },
      data: updateData,
      select: {
        id: true, name: true, slug: true,
        theme_bg: true, theme_card: true, theme_text: true,
        theme_title: true, theme_button_bg: true, theme_button_text: true, theme_accent: true,
        font_family: true, logo_url: true,
        cancellation_policy_hours: true,
        global_commission_rate: true,
        privacy_policy_url: true, terms_of_service_url: true,
        site_preset: true,
        address: true, page_headline: true, page_subheadline: true,
        hero_layout: true, show_stats: true, show_team: true, show_reviews: true,
        stat_clients: true, stat_rating: true, stat_experience: true,
        // Expediente / grade de horários.
        opening_time: true, closing_time: true, lunch_start: true, lunch_end: true,
        slot_interval_minutes: true,
        // SEGURANÇA: NÃO devolvemos `mp_access_token` cru. Selecionamos apenas para
        // derivar o booleano `mp_connected` abaixo e o removemos do payload de resposta.
        // TODO(SEC-6-1): cifrar o token em repouso; enquanto isso, jamais expor o valor.
        mp_access_token: true,
        mp_user_id: true,
      },
    });

    // Deriva estado "conectado" sem vazar o segredo de volta ao cliente.
    const { mp_access_token, ...safe } = updated;
    return { ...safe, mp_connected: Boolean(mp_access_token) };
  }
}

export const tenantService = new TenantService();
