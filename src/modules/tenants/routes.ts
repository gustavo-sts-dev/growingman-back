import { FastifyInstance } from 'fastify';
import { tenantController } from './controllers/tenant.controller';
import { tenantSlugParamsSchema } from './schemas/tenant.schema';

export async function tenantRoutes(app: FastifyInstance) {
  // ── Onboarding em duas etapas (verificação de e-mail antes de criar a conta) ──
  //
  // Passo 1: valida dados, salva no Redis e envia e-mail de confirmação.
  // Rota pública e cara (bcrypt + consulta ao banco + e-mail). Rate limit
  // agressivo: 5/hora por IP evita queimar vagas de lançamento e torrar CPU.
  app.post(
    '/onboarding/initiate',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    tenantController.initiateOnboarding,
  );

  // Passo 2: consome o token, cria tenant + user e dispara billing no Asaas.
  // Quem clica no link do e-mail cai aqui. Rate limit generoso (o token já é
  // o fator de autenticação), mas protege contra enumeração de tokens.
  app.get(
    '/onboarding/confirm',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    tenantController.confirmOnboarding,
  );

  // Reenvio do e-mail de verificação. Resposta genérica (não vaza pendências).
  // Rate limit restrito: 3/hora por IP para não virar vetor de spam.
  app.post(
    '/onboarding/resend',
    { config: { rateLimit: { max: 3, timeWindow: '1 hour' } } },
    tenantController.resendVerification,
  );

  app.get('/my', { onRequest: [app.authenticate] }, tenantController.getMyTenant);
  // Mensalidade da barbearia: base + adicional por profissional ativo.
  app.get('/my/subscription', { onRequest: [app.authenticate] }, tenantController.getMySubscription);
  // Programa de indicação. Restrito ao DONO: o código é o que credita o desconto,
  // e um barbeiro funcionário não tem por que ver a carteira de indicações.
  app.get(
    '/my/referrals',
    { onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])] },
    tenantController.getMyReferrals,
  );
  app.patch('/my', { onRequest: [app.authenticate, app.authorize(['TENANT_ADMIN'])] }, tenantController.updateMyTenant);

  // O slug vem da URL pública, então é entrada não confiável como qualquer
  // outra: validar aqui evita consultar o banco com lixo e devolve 400 em vez
  // de deixar o erro nascer lá embaixo.
  app.get(
    '/:slug',
    { schema: { params: tenantSlugParamsSchema } },
    tenantController.getBySlug,
  );
}
