import { describe, it, expect, vi, beforeEach } from 'vitest';

const { findMany, count, findFirst, userFindMany } = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  findFirst: vi.fn(),
  userFindMany: vi.fn(),
}));

vi.mock('../../../shared/plugins/prisma', () => ({
  prisma: {
    aiConversation: { findMany, count, findFirst },
    user: { findMany: userFindMany },
  },
}));

import { ConversationLogService, falasDe } from './conversation-log.service';

const service = new ConversationLogService();

/** Histórico realista: texto do cliente, ferramenta no meio, texto do agente. */
const HISTORICO = [
  { role: 'user', content: 'quero cortar sábado' },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Deixa eu ver os horários.' },
      { type: 'tool_use', id: 'tu_1', name: 'consultar_horarios', input: { data: '2026-09-05' } },
    ],
  },
  {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '{"horarios":["14:00"]}' }],
  },
  { role: 'assistant', content: 'Tenho 14h. Serve?' },
];

describe('falasDe', () => {
  it('mantém o que foi dito e descarta a ferramenta', () => {
    // Chamada e resultado de ferramenta são ruído para quem quer saber o que
    // foi CONVERSADO, e expõem ids internos sem ganho nenhum.
    expect(falasDe(HISTORICO)).toEqual([
      { autor: 'cliente', texto: 'quero cortar sábado' },
      { autor: 'agente', texto: 'Deixa eu ver os horários.' },
      { autor: 'agente', texto: 'Tenho 14h. Serve?' },
    ]);
  });

  it('histórico ausente ou corrompido não quebra a tela', () => {
    expect(falasDe(null)).toEqual([]);
    expect(falasDe('nada disso')).toEqual([]);
    expect(falasDe([{ role: 'user' }, null, 42])).toEqual([]);
  });

  it('mensagem só com resultado de ferramenta não vira fala vazia', () => {
    const so = [{ role: 'user', content: [{ type: 'tool_result', content: '{}' }] }];
    expect(falasDe(so)).toEqual([]);
  });
});

describe('ConversationLogService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    count.mockResolvedValue(1);
    userFindMany.mockResolvedValue([]);
    findMany.mockResolvedValue([
      {
        id: 'c1',
        client_phone: '5511999999999',
        history: HISTORICO,
        turns: 2,
        converted: true,
        created_at: new Date('2026-09-04T10:00:00Z'),
        updated_at: new Date('2026-09-04T10:05:00Z'),
      },
    ]);
  });

  describe('listar', () => {
    it('usa a primeira fala do CLIENTE como prévia', async () => {
      // A do agente seria sempre parecida; a do cliente diz do que se trata.
      const { conversas } = await service.listar('t1');
      expect(conversas[0].preview).toBe('quero cortar sábado');
    });

    it('resolve o nome do cliente numa consulta só, não uma por linha', async () => {
      userFindMany.mockResolvedValue([{ phone: '5511999999999', name: 'João' }]);

      const { conversas } = await service.listar('t1');

      expect(userFindMany).toHaveBeenCalledTimes(1);
      expect(conversas[0].clientName).toBe('João');
    });

    it('cliente sem cadastro aparece com nome nulo, não some da lista', async () => {
      const { conversas } = await service.listar('t1');
      expect(conversas[0].clientName).toBeNull();
      expect(conversas[0].clientPhone).toBe('5511999999999');
    });

    it('não consulta usuários quando não há conversas', async () => {
      findMany.mockResolvedValue([]);
      count.mockResolvedValue(0);

      await service.listar('t1');

      expect(userFindMany).not.toHaveBeenCalled();
    });

    it('clampa o limit e calcula o skip', async () => {
      await service.listar('t1', { page: 3, limit: 999 });
      expect(findMany.mock.calls[0][0]).toMatchObject({ skip: 200, take: 100 });
    });
  });

  describe('transcricao', () => {
    it('escopa por tenant no where, não numa checagem depois', async () => {
      // Id de outra barbearia simplesmente não é encontrado.
      findFirst.mockResolvedValue(null);

      await expect(service.transcricao('t1', 'c-de-outro')).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'c-de-outro', tenant_id: 't1' });
    });

    it('devolve as falas legíveis', async () => {
      findFirst.mockResolvedValue({
        id: 'c1',
        client_phone: '5511999999999',
        history: HISTORICO,
        turns: 2,
        converted: true,
        created_at: new Date(),
        updated_at: new Date(),
      });

      const t = await service.transcricao('t1', 'c1');

      expect(t.falas).toHaveLength(3);
      expect(t.converted).toBe(true);
    });
  });
});
