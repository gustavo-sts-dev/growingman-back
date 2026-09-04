import { prismaBase, tenantStorage } from '../../../shared/plugins/prisma';
import { availabilityService } from '../../bookings/services/availability.service';
import { bookingService } from '../../bookings/services/booking.service';
import { getBrazilianYMD } from '../../../shared/utils/timezone';

/**
 * Ferramentas do agente de atendimento.
 *
 * Nenhuma delas implementa regra: todas delegam para o serviço que a página
 * pública e o painel já usam. É condição para o agente ser confiável — se a
 * disponibilidade daqui divergisse da de lá, ele ofereceria horário que a
 * criação recusa, depois de já ter dito "confirmado" ao cliente.
 *
 * Todas rodam dentro de `tenantStorage`: o agente atende no WhatsApp de UMA
 * barbearia, e nenhum argumento vindo do modelo pode trocar de tenant.
 */

export interface ContextoAgente {
  tenantId: string;
  /** Telefone de quem está conversando — a identidade do cliente no sistema. */
  clientPhone: string;
  /** Nome, quando já cadastrado. O agente pergunta se não souber. */
  clientName?: string;
}

/** Resultado de uma ferramenta, sempre serializável para o modelo. */
type Resultado = Record<string, unknown>;

/**
 * Definições no formato da API. `strict: true` garante que os argumentos
 * chegam validados — sem isso, um `date` malformado desceria até o Prisma.
 */
export const FERRAMENTAS = [
  {
    name: 'listar_servicos',
    description:
      'Lista os serviços que a barbearia oferece, com duração e preço. Use antes de sugerir horários, porque a duração muda quais horários cabem.',
    input_schema: { type: 'object' as const, properties: {}, required: [], additionalProperties: false },
    strict: true,
  },
  {
    name: 'listar_barbeiros',
    description: 'Lista os barbeiros ativos da barbearia. Use quando o cliente não disser com quem quer cortar.',
    input_schema: { type: 'object' as const, properties: {}, required: [], additionalProperties: false },
    strict: true,
  },
  {
    name: 'consultar_horarios',
    description:
      'Horários livres de um barbeiro num dia. Sempre consulte antes de oferecer um horário — nunca invente, nunca ofereça o que não veio desta lista.',
    input_schema: {
      type: 'object' as const,
      properties: {
        barbeiro_id: { type: 'string', description: 'id vindo de listar_barbeiros' },
        data: { type: 'string', description: 'AAAA-MM-DD' },
        servico_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'ids de listar_servicos; a duração define quais horários cabem',
        },
      },
      required: ['barbeiro_id', 'data', 'servico_ids'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'criar_agendamento',
    description:
      'Marca o horário. Só chame depois de confirmar com o cliente o serviço, o barbeiro, o dia e a hora exata — isto grava na agenda de verdade.',
    input_schema: {
      type: 'object' as const,
      properties: {
        barbeiro_id: { type: 'string' },
        servico_ids: { type: 'array', items: { type: 'string' } },
        data: { type: 'string', description: 'AAAA-MM-DD' },
        hora: { type: 'string', description: 'HH:MM' },
        nome_cliente: { type: 'string', description: 'nome completo do cliente' },
      },
      required: ['barbeiro_id', 'servico_ids', 'data', 'hora', 'nome_cliente'],
      additionalProperties: false,
    },
    strict: true,
  },
];

export class AgentTools {
  /**
   * Executa uma ferramenta. Erro NUNCA sobe: vira `{ erro }` para o modelo, que
   * então explica ao cliente em vez de a conversa morrer sem resposta.
   */
  async executar(nome: string, args: Record<string, any>, ctx: ContextoAgente): Promise<Resultado> {
    try {
      return await tenantStorage.run({ tenantId: ctx.tenantId }, async () => {
        switch (nome) {
          case 'listar_servicos':
            return this.listarServicos(ctx);
          case 'listar_barbeiros':
            return this.listarBarbeiros(ctx);
          case 'consultar_horarios':
            return this.consultarHorarios(args as Parameters<typeof this.consultarHorarios>[0], ctx);
          case 'criar_agendamento':
            return this.criarAgendamento(args as Parameters<typeof this.criarAgendamento>[0], ctx);
          default:
            return { erro: `Ferramenta desconhecida: ${nome}` };
        }
      });
    } catch (erro) {
      console.error(`[Agente] Ferramenta ${nome} falhou:`, erro);
      return {
        erro:
          erro instanceof Error && 'statusCode' in erro
            ? erro.message
            : 'Não consegui completar essa ação agora.',
      };
    }
  }

  private async listarServicos(ctx: ContextoAgente): Promise<Resultado> {
    const itens = await prismaBase.catalogItem.findMany({
      where: { tenant_id: ctx.tenantId, type: 'SERVICE', is_active: true },
      select: { id: true, name: true, duration_minutes: true, base_price: true },
      orderBy: { name: 'asc' },
    });

    return {
      servicos: itens.map((i) => ({
        id: i.id,
        nome: i.name,
        duracao_min: i.duration_minutes,
        preco: Number(i.base_price),
      })),
    };
  }

  private async listarBarbeiros(ctx: ContextoAgente): Promise<Resultado> {
    const perfis = await prismaBase.barberProfile.findMany({
      where: { tenant_id: ctx.tenantId, is_active: true },
      select: { user: { select: { id: true, name: true } } },
    });

    // O id devolvido é o do USUÁRIO, não o do perfil: é o que consultar_horarios
    // e criar_agendamento esperam, como na página pública.
    return { barbeiros: perfis.map((p) => ({ id: p.user.id, nome: p.user.name })) };
  }

  private async consultarHorarios(
    args: { barbeiro_id: string; data: string; servico_ids: string[] },
    ctx: ContextoAgente,
  ): Promise<Resultado> {
    // Passado não é falha de agenda, é pedido impossível — e o modelo erra data
    // com frequência ("sábado" no fim do ano vira o sábado do ano passado).
    if (args.data < getBrazilianYMD()) {
      return { erro: 'Essa data já passou.', horarios: [] };
    }

    const horarios = await availabilityService.slotsLivres({
      tenantId: ctx.tenantId,
      barberId: args.barbeiro_id,
      date: args.data,
      serviceIds: args.servico_ids,
    });

    return { data: args.data, horarios };
  }

  private async criarAgendamento(
    args: {
      barbeiro_id: string;
      servico_ids: string[];
      data: string;
      hora: string;
      nome_cliente: string;
    },
    ctx: ContextoAgente,
  ): Promise<Resultado> {
    const booking = await bookingService.create(
      ctx.tenantId,
      {
        tenantId: ctx.tenantId,
        barberId: args.barbeiro_id,
        serviceIds: args.servico_ids,
        date: args.data,
        time: args.hora,
        customerName: args.nome_cliente,
        customerPhone: ctx.clientPhone,
      } as any,
      // Mesmas travas da página pública: sem sobreposição, sem passado, e o
      // telefone é obrigatório. O agente não ganha privilégio nenhum — quem
      // marca por ele está sujeito exatamente às regras de quem marca no site.
      { enforceAdvanceLimit: true, requirePhone: true },
    );

    return {
      ok: true,
      agendamento_id: (booking as { id?: string })?.id,
      confirmado_para: `${args.data} ${args.hora}`,
    };
  }
}

export const agentTools = new AgentTools();
