import { describe, it, expect } from 'vitest';
import { PUBLIC_TENANT_SELECT } from './tenant.repository';

/**
 * O que a página pública recebe.
 *
 * Vale um teste porque a falha aqui é silenciosa: tirar um campo do select não
 * quebra compilação — o tipo `PublicTenant` apenas encolhe, e quem consome com
 * campo opcional continua compilando. Foi assim que a política de privacidade
 * ficou preenchida no painel e invisível no site por não estar nesta lista.
 */
describe('PUBLIC_TENANT_SELECT', () => {
  it('inclui os documentos legais — sem eles o aviso da LGPD não tem o que exibir', () => {
    // Art. 9º: o titular precisa ser informado no momento da coleta, e o link
    // do documento é parte disso.
    expect(PUBLIC_TENANT_SELECT).toMatchObject({
      privacy_policy_url: true,
      terms_of_service_url: true,
    });
  });

  it('NÃO expõe segredo do gateway de pagamento', () => {
    // Contraprova do teste acima: ampliar o select público é fácil demais, e o
    // token do Mercado Pago mora na mesma tabela.
    expect(PUBLIC_TENANT_SELECT).not.toHaveProperty('mp_access_token');
    expect(PUBLIC_TENANT_SELECT).not.toHaveProperty('mp_refresh_token');
  });

  it('NÃO expõe dados internos de cobrança da barbearia', () => {
    expect(PUBLIC_TENANT_SELECT).not.toHaveProperty('global_commission_rate');
    expect(PUBLIC_TENANT_SELECT).not.toHaveProperty('trial_ends_at');
  });
});
