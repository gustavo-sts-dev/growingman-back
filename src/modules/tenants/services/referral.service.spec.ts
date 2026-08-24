import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReferralService } from './referral.service';
import { prismaBase } from '../../../shared/plugins/prisma';

vi.mock('../../../shared/plugins/prisma', () => ({
  prismaBase: {
    tenant: { findUnique: vi.fn(), update: vi.fn() },
    referral: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    referralDiscount: {
      count: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
  },
}));

const prisma = vi.mocked(prismaBase, true);

const REFERRER = 'tenant-indicador';
const REFERRED = 'tenant-indicado';

describe('ReferralService', () => {
  let service: ReferralService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new ReferralService();
  });

  describe('getOrCreateCode', () => {
    it('devolve o código existente sem gerar outro', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ referral_code: 'ABC12345' } as any);

      expect(await service.getOrCreateCode(REFERRER)).toBe('ABC12345');
      expect(prisma.tenant.update).not.toHaveBeenCalled();
    });

    it('gera na primeira vez, sem caracteres ambíguos', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ referral_code: null } as any);
      prisma.tenant.update.mockResolvedValue({} as any);

      const code = await service.getOrCreateCode(REFERRER);

      expect(code).toHaveLength(8);
      // O código é ditado por telefone e copiado de print: O/0, I/1 e L saem
      // do alfabeto justamente para não virar suporte.
      expect(code).not.toMatch(/[O0I1L]/);
      expect(code).toMatch(/^[A-Z2-9]+$/);
    });

    it('tenta outro código quando o sorteado já existe', async () => {
      // A proteção real é o UNIQUE da coluna, não a sorte do sorteio.
      prisma.tenant.findUnique.mockResolvedValue({ referral_code: null } as any);
      prisma.tenant.update
        .mockRejectedValueOnce(new Error('P2002'))
        .mockResolvedValue({} as any);

      await expect(service.getOrCreateCode(REFERRER)).resolves.toHaveLength(8);
      expect(prisma.tenant.update).toHaveBeenCalledTimes(2);
    });
  });

  describe('registerReferral', () => {
    it('vincula o indicado a quem detém o código', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ id: REFERRER } as any);
      prisma.referral.create.mockResolvedValue({ id: 'ref-1' } as any);

      expect(await service.registerReferral('abc12345', REFERRED)).toBe('ref-1');
      // Códigos são comparados em caixa alta: quem digitar minúsculo perderia
      // o desconto de quem o indicou.
      expect(prisma.tenant.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { referral_code: 'ABC12345' } }),
      );
    });

    it('dá o bônus de boas-vindas a quem FOI indicado, já ativo', async () => {
      // O bônus de quem entra só faz sentido se aparecer na PRIMEIRA fatura —
      // é o incentivo para assinar. Por isso nasce aqui, e não na confirmação
      // do pagamento como a recompensa de quem indica.
      prisma.tenant.findUnique.mockResolvedValue({ id: REFERRER } as any);
      prisma.referral.create.mockResolvedValue({ id: 'ref-1' } as any);

      await service.registerReferral('ABC12345', REFERRED);

      const data = (prisma.referralDiscount.create as any).mock.calls[0][0].data;
      expect(data.tenant_id).toBe(REFERRED);
      expect(data.kind).toBe('FIXED');
      expect(Number(data.amount)).toBe(15);
      expect(data.status).toBe('ACTIVE');
      expect(data.expires_at).toBeInstanceOf(Date);
    });

    it('o bônus de quem entra NÃO premia quem indicou', async () => {
      // A recompensa do indicador depende do primeiro pagamento; concedê-la aqui
      // permitiria zerar a própria mensalidade com barbearias fantasma.
      prisma.tenant.findUnique.mockResolvedValue({ id: REFERRER } as any);
      prisma.referral.create.mockResolvedValue({ id: 'ref-1' } as any);

      await service.registerReferral('ABC12345', REFERRED);

      const criados = (prisma.referralDiscount.create as any).mock.calls;
      expect(criados).toHaveLength(1);
      expect(criados[0][0].data.tenant_id).not.toBe(REFERRER);
    });

    it('código inexistente devolve null, sem lançar', async () => {
      // Um código digitado errado não pode derrubar um cadastro correto.
      prisma.tenant.findUnique.mockResolvedValue(null as any);

      expect(await service.registerReferral('NAOEXISTE', REFERRED)).toBeNull();
      expect(prisma.referral.create).not.toHaveBeenCalled();
    });

    it('ninguém indica a si mesmo', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ id: REFERRED } as any);

      expect(await service.registerReferral('ABC12345', REFERRED)).toBeNull();
      expect(prisma.referral.create).not.toHaveBeenCalled();
    });

    it('barbearia já indicada por outro não é reivindicada de novo', async () => {
      // `referred_tenant_id` é UNIQUE: sem isso a plataforma pagaria dois
      // descontos pela mesma barbearia nova.
      prisma.tenant.findUnique.mockResolvedValue({ id: REFERRER } as any);
      prisma.referral.create.mockRejectedValue(new Error('P2002'));

      expect(await service.registerReferral('ABC12345', REFERRED)).toBeNull();
    });
  });

  describe('confirmReferral', () => {
    const agora = new Date('2026-06-01T12:00:00Z');

    it('cria o desconto ATIVO quando há vaga, com prazo de 3 meses', async () => {
      prisma.referral.findUnique.mockResolvedValue({
        id: 'ref-1',
        referrer_tenant_id: REFERRER,
        confirmed_at: null,
      } as any);
      prisma.referralDiscount.count.mockResolvedValue(2 as any);

      await service.confirmReferral(REFERRED, agora);

      const data = (prisma.referralDiscount.create as any).mock.calls[0][0].data;
      expect(data.status).toBe('ACTIVE');
      expect(data.percent).toBe(10);
      expect(data.activated_at).toEqual(agora);
      expect(data.expires_at).toEqual(new Date('2026-09-01T12:00:00Z'));
    });

    it('com as 5 vagas ocupadas, entra em FILA e sem prazo', async () => {
      // É aqui que "o prazo só corre quando está ativo" vira código: quem
      // indicasse seis no mesmo mês veria o sexto expirar sem valer um dia.
      prisma.referral.findUnique.mockResolvedValue({
        id: 'ref-6',
        referrer_tenant_id: REFERRER,
        confirmed_at: null,
      } as any);
      prisma.referralDiscount.count.mockResolvedValue(5 as any);

      await service.confirmReferral(REFERRED, agora);

      const data = (prisma.referralDiscount.create as any).mock.calls[0][0].data;
      expect(data.status).toBe('PENDING');
      expect(data.activated_at).toBeNull();
      expect(data.expires_at).toBeNull();
    });

    it('reprocessar o webhook NÃO gera um segundo desconto', async () => {
      // O Asaas reenvia, e a cobrança se repete todo mês. Sem esta guarda,
      // quem indicou uma barbearia acumularia um desconto por mês.
      prisma.referral.findUnique.mockResolvedValue({
        id: 'ref-1',
        referrer_tenant_id: REFERRER,
        confirmed_at: new Date('2026-05-01'),
      } as any);

      await service.confirmReferral(REFERRED, agora);

      expect(prisma.referralDiscount.create).not.toHaveBeenCalled();
    });

    it('barbearia sem indicação é ignorada', async () => {
      prisma.referral.findUnique.mockResolvedValue(null as any);

      await service.confirmReferral(REFERRED, agora);

      expect(prisma.referralDiscount.create).not.toHaveBeenCalled();
    });
  });

  describe('sweepDiscounts', () => {
    const agora = new Date('2026-06-01T12:00:00Z');

    it('expira o vencido e promove a fila, no mesmo tenant', async () => {
      prisma.referralDiscount.findMany
        .mockResolvedValueOnce([{ tenant_id: REFERRER }] as any)
        // 2ª chamada: bônus em reais vencidos (nenhum aqui).
        .mockResolvedValueOnce([] as any)
        .mockResolvedValueOnce([
          {
            id: 'velho',
            status: 'ACTIVE',
            expires_at: new Date('2026-05-31'),
            created_at: new Date('2026-03-01'),
          },
          {
            id: 'fila',
            status: 'PENDING',
            expires_at: null,
            created_at: new Date('2026-04-01'),
          },
        ] as any);

      const afetados = await service.sweepDiscounts(agora);

      expect(afetados).toEqual([REFERRER]);
      const [expirar, ativar] = (prisma.referralDiscount.updateMany as any).mock.calls;
      expect(expirar[0].where.id.in).toEqual(['velho']);
      expect(ativar[0].where.id.in).toEqual(['fila']);
      // O promovido recebe os 3 meses INTEIROS a partir de agora.
      expect(ativar[0].data.expires_at).toEqual(new Date('2026-09-01T12:00:00Z'));
    });

    it('sem nada vencido, não escreve no banco', async () => {
      prisma.referralDiscount.findMany.mockResolvedValue([] as any);

      expect(await service.sweepDiscounts(agora)).toEqual([]);
      expect(prisma.referralDiscount.updateMany).not.toHaveBeenCalled();
    });

    it('expira o bônus em reais quando os 3 meses acabam', async () => {
      // Ele não tem fila (é um por barbearia), então não passa pela promoção.
      // Sem baixa explícita ficaria ATIVO para sempre, abatendo R$ 15 eternos.
      prisma.referralDiscount.findMany
        .mockResolvedValueOnce([] as any) // nenhum percentual vencido
        .mockResolvedValueOnce([{ id: 'bonus-1', tenant_id: REFERRED }] as any);

      const afetados = await service.sweepDiscounts(agora);

      expect(afetados).toEqual([REFERRED]);
      const [baixa] = (prisma.referralDiscount.updateMany as any).mock.calls;
      expect(baixa[0].where.id.in).toEqual(['bonus-1']);
      expect(baixa[0].data.status).toBe('EXPIRED');
    });

    it('avalia cada barbearia isoladamente', async () => {
      // O teto de 5 é POR barbearia; misturar descontos de donos diferentes
      // daria a vaga de um ao outro.
      prisma.referralDiscount.findMany
        .mockResolvedValueOnce([{ tenant_id: 'a' }, { tenant_id: 'b' }] as any)
        .mockResolvedValueOnce([] as any) // sem bônus em reais vencidos
        .mockResolvedValue([
          {
            id: 'x',
            status: 'ACTIVE',
            expires_at: new Date('2026-05-01'),
            created_at: new Date('2026-02-01'),
          },
        ] as any);

      const afetados = await service.sweepDiscounts(agora);

      expect(afetados).toEqual(['a', 'b']);
      // Pula as duas primeiras (candidatos e bônus vencidos).
      const consultas = (prisma.referralDiscount.findMany as any).mock.calls.slice(2);
      expect(consultas.map((c: any) => c[0].where.tenant_id)).toEqual(['a', 'b']);
    });
  });
});
