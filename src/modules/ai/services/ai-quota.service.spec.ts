import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { tenantFindUnique, convCount, convCreate, convFindFirst, barberFindFirst } = vi.hoisted(
  () => ({
    tenantFindUnique: vi.fn(),
    convCount: vi.fn(),
    convCreate: vi.fn(),
    convFindFirst: vi.fn(),
    barberFindFirst: vi.fn(),
  }),
);

vi.mock('../../../shared/plugins/prisma', () => ({
  prismaBase: {
    tenant: { findUnique: tenantFindUnique },
    aiConversation: { count: convCount, create: convCreate, findFirst: convFindFirst },
    barberProfile: { findFirst: barberFindFirst },
  },
}));

vi.mock('../../../config/env', () => ({
  env: { get SITE_URL() { return 'https://growingman.com'; } },
}));

import { AiQuotaService } from './ai-quota.service';

const service = new AiQuotaService();

describe('AiQuotaService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tenantFindUnique.mockResolvedValue({ ai_monthly_quota: 300 });
    convCount.mockResolvedValue(0);
    convCreate.mockResolvedValue({ id: 'conv-1' });
    barberFindFirst.mockResolvedValue(null);
  });

  describe('estado', () => {
    it('cota 0 significa agente desligado, sem nem contar conversas', async () => {
      tenantFindUnique.mockResolvedValue({ ai_monthly_quota: 0 });

      await expect(service.estado('t1')).resolves.toMatchObject({
        limite: 0,
        podeAtender: false,
      });
      // O COUNT é a consulta mais cara aqui; não vale pagá-la para quem não usa.
      expect(convCount).not.toHaveBeenCalled();
    });

    it('conta apenas o mês corrente', async () => {
      await service.estado('t1');

      const where = convCount.mock.calls[0][0].where;
      const desde: Date = where.created_at.gte;
      // Dia 1 do mês, no fuso da barbearia. Cortar em UTC daria um dia de graça:
      // o mês viraria às 21h do último dia.
      expect(desde.toISOString()).toMatch(/-01T03:00:00/);
    });

    it('restantes nunca fica negativo', async () => {
      convCount.mockResolvedValue(350);
      await expect(service.estado('t1')).resolves.toMatchObject({
        usadas: 350,
        restantes: 0,
        podeAtender: false,
      });
    });
  });

  describe('abrirConversa', () => {
    it('não abre conversa nem gasta token quando a cota acabou', async () => {
      convCount.mockResolvedValue(300);

      await expect(service.abrirConversa('t1', '5511999999999')).resolves.toBeNull();
      expect(convCreate).not.toHaveBeenCalled();
    });

    it('abre e consome uma unidade quando há cota', async () => {
      await expect(service.abrirConversa('t1', '5511999999999')).resolves.toEqual({
        id: 'conv-1',
      });
    });
  });

  describe('conversaAberta', () => {
    it('reaproveita diálogo recente do mesmo número', async () => {
      // Sem isto, "oi" + "quero cortar" + "sábado" gastariam três conversas de
      // uma que é uma só.
      convFindFirst.mockResolvedValue({ id: 'conv-existente' });

      await expect(service.conversaAberta('t1', '5511999999999')).resolves.toMatchObject({
        id: 'conv-existente',
      });
      const where = convFindFirst.mock.calls[0][0].where;
      expect(where.client_phone).toBe('5511999999999');
      expect(where.updated_at.gte).toBeInstanceOf(Date);
    });
  });

  describe('mensagemDeFallback', () => {
    const tenant = { name: 'Barbearia X', slug: 'barbearia-x', custom_domain: null };

    it('sempre oferece o link, mesmo sem nenhum barbeiro com telefone', async () => {
      tenantFindUnique.mockResolvedValue(tenant);

      const msg = await service.mensagemDeFallback('t1');

      expect(msg).toContain('https://growingman.com/barbearia-x/agendar');
      expect(msg).toContain('Barbearia X');
    });

    it('usa o domínio próprio quando existe', async () => {
      // Link estranho num WhatsApp parece golpe; o domínio que o cliente
      // reconhece é o da barbearia.
      tenantFindUnique.mockResolvedValue({ ...tenant, custom_domain: 'barbeariax.com.br' });

      await expect(service.mensagemDeFallback('t1')).resolves.toContain(
        'https://barbeariax.com.br/agendar',
      );
    });

    it('inclui o barbeiro, com telefone formatado para humano', async () => {
      tenantFindUnique.mockResolvedValue(tenant);
      barberFindFirst.mockResolvedValue({
        user: { name: 'João', phone: '5511988887777' },
      });

      const msg = await service.mensagemDeFallback('t1');

      expect(msg).toContain('(11) 98888-7777');
      expect(msg).toContain('João');
    });

    it('só considera barbeiro ATIVO e com telefone', async () => {
      // Mandar o cliente procurar quem saiu da equipe é pior que não dar número.
      tenantFindUnique.mockResolvedValue(tenant);
      await service.mensagemDeFallback('t1');

      const where = barberFindFirst.mock.calls[0][0].where;
      expect(where.is_active).toBe(true);
      expect(where.user.phone).toEqual({ not: null });
    });

    it('prefere o barbeiro da conversa quando o agente sabe de quem se trata', async () => {
      tenantFindUnique.mockResolvedValue(tenant);
      barberFindFirst.mockResolvedValueOnce({
        user: { name: 'Pedro', phone: '5511977776666' },
      });

      const msg = await service.mensagemDeFallback('t1', 'barber-42');

      expect(barberFindFirst.mock.calls[0][0].where.id).toBe('barber-42');
      expect(msg).toContain('Pedro');
      // Achou o alvo: não precisa procurar outro.
      expect(barberFindFirst).toHaveBeenCalledTimes(1);
    });

    it('cai para qualquer barbeiro ativo se o da conversa não tem telefone', async () => {
      tenantFindUnique.mockResolvedValue(tenant);
      barberFindFirst
        .mockResolvedValueOnce({ user: { name: 'Pedro', phone: null } })
        .mockResolvedValueOnce({ user: { name: 'Ana', phone: '5511966665555' } });

      await expect(service.mensagemDeFallback('t1', 'barber-42')).resolves.toContain('Ana');
    });
  });
});
