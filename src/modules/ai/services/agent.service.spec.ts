import { describe, it, expect, vi, beforeEach } from 'vitest';

const { create, tenantFindUnique, userFindFirst, convUpdate } = vi.hoisted(() => ({
  create: vi.fn(),
  tenantFindUnique: vi.fn(),
  userFindFirst: vi.fn(),
  convUpdate: vi.fn(),
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create };
  },
}));

vi.mock('../../../shared/plugins/prisma', () => ({
  prismaBase: {
    tenant: { findUnique: tenantFindUnique },
    user: { findFirst: userFindFirst },
    aiConversation: { update: convUpdate },
  },
}));

vi.mock('../../../config/env', () => ({
  env: {
    get ANTHROPIC_API_KEY() { return process.env.__KEY; },
    get ANTHROPIC_BASE_URL() { return undefined; },
  },
}));

import { AgentService } from './agent.service';

/** Resposta do modelo: só texto, sem ferramenta. */
const soTexto = (texto: string) => ({
  content: [{ type: 'text', text: texto }],
  usage: { input_tokens: 100, output_tokens: 20 },
});

/** Resposta do modelo pedindo uma ferramenta. */
const pedeFerramenta = (name: string, input: Record<string, unknown> = {}) => ({
  content: [{ type: 'tool_use', id: 'tu_1', name, input }],
  usage: { input_tokens: 120, output_tokens: 30 },
});

function fakes(over: Record<string, unknown> = {}) {
  const quota = {
    conversaAberta: vi.fn(async () => null),
    abrirConversa: vi.fn(async () => ({ id: 'conv-1', history: [] })),
    mensagemDeFallback: vi.fn(async () => 'FALLBACK: link e telefone'),
    marcarConvertida: vi.fn(async () => {}),
    ...over,
  } as any;
  const tools = { executar: vi.fn(async () => ({ ok: true })) } as any;
  return { quota, tools, service: new AgentService(quota, tools) };
}

describe('AgentService.responder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.__KEY = 'sk-teste';
    tenantFindUnique.mockResolvedValue({ name: 'Barbearia X' });
    userFindFirst.mockResolvedValue({ name: 'João' });
    convUpdate.mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('sem cota, responde o fallback SEM chamar o modelo', async () => {
    // O ponto inteiro da cota: checar depois de responder já teria gasto o
    // token que a checagem existe para evitar.
    const { service, quota } = fakes({ abrirConversa: vi.fn(async () => null) });

    const r = await service.responder('t1', '5511999999999', 'oi');

    expect(r).toEqual({ texto: 'FALLBACK: link e telefone', usouModelo: false });
    expect(create).not.toHaveBeenCalled();
    expect(quota.mensagemDeFallback).toHaveBeenCalled();
  });

  it('sem chave da API, cai no fallback em vez de estourar', async () => {
    delete process.env.__KEY;
    const { service } = fakes();

    await expect(service.responder('t1', '5511999999999', 'oi')).resolves.toMatchObject({
      usouModelo: false,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('reaproveita conversa em andamento sem consumir cota nova', async () => {
    const { service, quota } = fakes({
      conversaAberta: vi.fn(async () => ({ id: 'conv-aberta', history: [] })),
    });
    create.mockResolvedValueOnce(soTexto('Oi! Quer marcar quando?'));

    await service.responder('t1', '5511999999999', 'oi');

    expect(quota.abrirConversa).not.toHaveBeenCalled();
  });

  it('executa a ferramenta e volta ao modelo com o resultado', async () => {
    const { service, tools } = fakes();
    create
      .mockResolvedValueOnce(pedeFerramenta('listar_servicos'))
      .mockResolvedValueOnce(soTexto('Temos corte e barba.'));

    const r = await service.responder('t1', '5511999999999', 'o que vocês fazem?');

    expect(tools.executar).toHaveBeenCalledWith('listar_servicos', {}, expect.objectContaining({
      tenantId: 't1',
      clientPhone: '5511999999999',
    }));
    expect(r.texto).toBe('Temos corte e barba.');
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('marca a conversa como convertida quando cria agendamento', async () => {
    // É o numerador da taxa de conversão — o dado que diz se cobrar por conversa
    // continua sendo o modelo certo de preço.
    const { service, quota } = fakes();
    create
      .mockResolvedValueOnce(pedeFerramenta('criar_agendamento', { hora: '14:00' }))
      .mockResolvedValueOnce(soTexto('Marcado!'));

    await service.responder('t1', '5511999999999', 'quero sábado 14h');

    expect(quota.marcarConvertida).toHaveBeenCalledWith('conv-1');
  });

  it('para no teto de rodadas em vez de rodar em laço', async () => {
    // Modelo repetindo a mesma ferramenta consumiria a conversa inteira de uma vez.
    const { service } = fakes();
    create.mockResolvedValue(pedeFerramenta('listar_servicos'));

    await service.responder('t1', '5511999999999', 'oi');

    expect(create).toHaveBeenCalledTimes(8);
  });

  it('modelo fora do ar vira fallback, nunca exceção', async () => {
    const { service } = fakes();
    create.mockRejectedValueOnce(new Error('529 overloaded'));

    await expect(service.responder('t1', '5511999999999', 'oi')).resolves.toEqual({
      texto: 'FALLBACK: link e telefone',
      usouModelo: false,
    });
  });

  it('acumula os tokens dos dois turnos na conversa', async () => {
    const { service } = fakes();
    create
      .mockResolvedValueOnce(pedeFerramenta('listar_servicos'))
      .mockResolvedValueOnce(soTexto('pronto'));

    await service.responder('t1', '5511999999999', 'oi');

    expect(convUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          input_tokens: { increment: 220 },
          output_tokens: { increment: 50 },
        }),
      }),
    );
  });

  it('cacheia o prefixo do sistema — é o que faz caber no preço', async () => {
    const { service } = fakes();
    create.mockResolvedValueOnce(soTexto('oi'));

    await service.responder('t1', '5511999999999', 'oi');

    const req = create.mock.calls[0][0];
    expect(req.model).toBe('claude-haiku-4-5');
    expect(req.system[0].cache_control).toEqual({ type: 'ephemeral' });
  });

  it('resposta vazia do modelo não deixa o cliente no vácuo', async () => {
    const { service } = fakes();
    create.mockResolvedValueOnce({
      content: [],
      usage: { input_tokens: 10, output_tokens: 0 },
    });

    await expect(service.responder('t1', '5511999999999', 'oi')).resolves.toMatchObject({
      texto: 'FALLBACK: link e telefone',
    });
  });

  it('corta o histórico gravado para não crescer sem teto', async () => {
    const { service } = fakes({
      conversaAberta: vi.fn(async () => ({
        id: 'conv-1',
        history: Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: `m${i}` })),
      })),
    });
    create.mockResolvedValueOnce(soTexto('ok'));

    await service.responder('t1', '5511999999999', 'oi');

    expect(convUpdate.mock.calls[0][0].data.history).toHaveLength(20);
  });
});
