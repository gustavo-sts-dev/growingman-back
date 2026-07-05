import { prisma } from '../../../shared/plugins/prisma';
import { asaasService } from '../../payments/services/asaas.service';
import { AppError } from '../../../shared/errors/AppError';
import bcrypt from 'bcryptjs';

export class TenantService {
  async onboardSaaS(data: any) {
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
      }
    });

    if (!tenant) {
      throw new AppError('Barbearia não encontrada ou inativa', 404);
    }

    return tenant;
  }
  async updateMyTenant(tenantId: string, data: {
    name?: string;
    slug?: string;
    theme_bg?: string;
    theme_card?: string;
    theme_text?: string;
    theme_title?: string;
    theme_button_bg?: string;
    theme_button_text?: string;
    theme_accent?: string;
    font_family?: string;
    logo_url?: string;
    cancellation_policy_hours?: number;
    global_commission_rate?: number;
    privacy_policy_url?: string;
    terms_of_service_url?: string;
    site_preset?: string;
    address?: string;
    page_headline?: string;
    page_subheadline?: string;
    hero_layout?: string;
    hero_image_url?: string;
    show_stats?: boolean;
    show_team?: boolean;
    show_reviews?: boolean;
    stat_clients?: string;
    stat_rating?: string;
    stat_experience?: string;
    // Credenciais Mercado Pago do DONO da barbearia (ativa pagamento PIX do cliente).
    // TODO(SEC-6-1): mp_access_token é um SEGREDO — deve ser CIFRADO em repouso
    // (hoje é persistido em plaintext no banco). Nunca devolver o token cru em respostas.
    mp_access_token?: string | null;
    mp_user_id?: string | null;
  }) {
    // Se está trocando o slug, verifica conflito
    if (data.slug) {
      const existing = await prisma.tenant.findFirst({
        where: { slug: data.slug, NOT: { id: tenantId } },
      });
      if (existing) {
        throw new AppError('Este slug já está em uso por outra barbearia.', 409);
      }
    }

    const updated = await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        ...(data.name                     && { name: data.name }),
        ...(data.slug                     && { slug: data.slug }),
        ...(data.theme_bg                 && { theme_bg: data.theme_bg }),
        ...(data.theme_card               && { theme_card: data.theme_card }),
        ...(data.theme_text               && { theme_text: data.theme_text }),
        ...(data.theme_title              && { theme_title: data.theme_title }),
        ...(data.theme_button_bg          && { theme_button_bg: data.theme_button_bg }),
        ...(data.theme_button_text        && { theme_button_text: data.theme_button_text }),
        ...(data.theme_accent             && { theme_accent: data.theme_accent }),
        ...(data.font_family              && { font_family: data.font_family }),
        ...(data.logo_url   !== undefined && { logo_url: data.logo_url }),
        ...(data.cancellation_policy_hours !== undefined && { cancellation_policy_hours: data.cancellation_policy_hours }),
        ...(data.global_commission_rate !== undefined && { global_commission_rate: data.global_commission_rate }),
        ...(data.privacy_policy_url !== undefined && { privacy_policy_url: data.privacy_policy_url }),
        ...(data.terms_of_service_url !== undefined && { terms_of_service_url: data.terms_of_service_url }),
        ...(data.site_preset !== undefined && { site_preset: data.site_preset }),
        ...(data.address !== undefined && { address: data.address }),
        ...(data.page_headline !== undefined && { page_headline: data.page_headline }),
        ...(data.page_subheadline !== undefined && { page_subheadline: data.page_subheadline }),
        ...(data.hero_layout !== undefined && { hero_layout: data.hero_layout }),
        ...(data.hero_image_url !== undefined && { hero_image_url: data.hero_image_url }),
        ...(data.show_stats !== undefined && { show_stats: data.show_stats }),
        ...(data.show_team !== undefined && { show_team: data.show_team }),
        ...(data.show_reviews !== undefined && { show_reviews: data.show_reviews }),
        ...(data.stat_clients !== undefined && { stat_clients: data.stat_clients }),
        ...(data.stat_rating !== undefined && { stat_rating: data.stat_rating }),
        ...(data.stat_experience !== undefined && { stat_experience: data.stat_experience }),
        // Mercado Pago (segredo do dono). Aceita string (conectar/trocar) ou null (desconectar).
        ...(data.mp_access_token !== undefined && { mp_access_token: data.mp_access_token }),
        ...(data.mp_user_id !== undefined && { mp_user_id: data.mp_user_id }),
      },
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
