import { describe, it, expect, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { resolveOptionalTenantId } from './resolve-tenant';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

/**
 * Monta um request falso. `verify` simula o `@fastify/jwt`: devolve o payload
 * para tokens conhecidos e LANÇA para qualquer outro — que é exatamente o que
 * acontece com assinatura inválida ou token expirado.
 */
function makeReq(opts: {
  user?: { tenantId?: string };
  cookies?: Record<string, string>;
  authorization?: string;
  validTokens?: Record<string, unknown>;
}) {
  const validTokens = opts.validTokens ?? {};
  return {
    user: opts.user,
    cookies: opts.cookies ?? {},
    headers: opts.authorization ? { authorization: opts.authorization } : {},
    server: {
      jwt: {
        verify: vi.fn((token: string) => {
          if (!(token in validTokens)) {
            throw new Error('invalid signature');
          }
          return validTokens[token];
        }),
      },
    },
  } as unknown as FastifyRequest;
}

describe('resolveOptionalTenantId — fronteira de isolamento entre barbearias', () => {
  it('a sessão autenticada tem prioridade sobre o tenantId enviado pelo cliente', () => {
    // O caso que importa: um usuário logado na barbearia A manda ?tenantId=B.
    // Se o explícito vencesse, ele leria dados de outra barbearia.
    const req = makeReq({ user: { tenantId: TENANT_A } });

    expect(resolveOptionalTenantId(req, TENANT_B)).toBe(TENANT_A);
  });

  it('o tenantId explícito vence o COOKIE — e isso é proposital', () => {
    // Só o `req.user` (posto por um hook de autenticação de verdade) tem
    // prioridade absoluta. O cookie vem depois do explícito porque estas rotas
    // são públicas: se o cookie vencesse, um dono logado que abrisse a página
    // pública de OUTRA barbearia veria os dados da própria.
    //
    // Não é escalada de privilégio: as rotas que usam este helper (barbeiros,
    // serviços, criar agendamento) já respondem a visitante anônimo com o mesmo
    // tenantId na query. A sessão não destrava nada além disso.
    const req = makeReq({
      cookies: { accessToken: 'tokenA' },
      validTokens: { tokenA: { tenantId: TENANT_A } },
    });

    expect(resolveOptionalTenantId(req, TENANT_B)).toBe(TENANT_B);
  });

  it('o cookie resolve o tenant quando o cliente não manda nenhum', () => {
    // É este o caso que existe no dashboard: o frontend chama /barbers sem
    // tenantId e o cookie precisa preencher.
    const req = makeReq({
      cookies: { accessToken: 'tokenA' },
      validTokens: { tokenA: { tenantId: TENANT_A } },
    });

    expect(resolveOptionalTenantId(req)).toBe(TENANT_A);
  });

  it('rejeita token forjado em vez de confiar no payload', () => {
    // Se algum dia trocarem verify() por decode(), este teste quebra: decode
    // devolveria { tenantId: TENANT_B } sem conferir a assinatura, e qualquer
    // pessoa poderia se passar por qualquer barbearia montando um JWT à mão.
    const req = makeReq({
      cookies: { accessToken: 'forjado' },
      validTokens: {}, // nenhum token válido → verify sempre lança
    });

    expect(resolveOptionalTenantId(req)).toBeUndefined();
  });

  it('rejeita Bearer forjado no header', () => {
    const req = makeReq({ authorization: 'Bearer forjado', validTokens: {} });

    expect(resolveOptionalTenantId(req)).toBeUndefined();
  });

  it('token expirado não derruba a requisição, apenas não resolve tenant', () => {
    // Rota pública: expirar a sessão deve degradar para "anônimo", não em 500.
    const req = makeReq({ cookies: { accessToken: 'expirado' }, validTokens: {} });

    expect(() => resolveOptionalTenantId(req)).not.toThrow();
  });

  it('sem nenhuma fonte, devolve undefined (o controller vira 400, não vazamento)', () => {
    expect(resolveOptionalTenantId(makeReq({}))).toBeUndefined();
  });

  it('aceita o tenantId explícito quando de fato não há sessão (página pública)', () => {
    // Este é o uso legítimo: a página /{slug} não tem sessão nenhuma.
    expect(resolveOptionalTenantId(makeReq({}), TENANT_B)).toBe(TENANT_B);
  });

  it('token válido sem tenantId no payload não vira tenant', () => {
    const req = makeReq({
      cookies: { accessToken: 'semTenant' },
      validTokens: { semTenant: { sub: 'user-1' } },
    });

    expect(resolveOptionalTenantId(req)).toBeUndefined();
  });
});
