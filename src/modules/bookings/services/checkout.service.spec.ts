import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CheckoutService } from './checkout.service';
import { prisma, tenantStorage } from '../../../shared/plugins/prisma';

// Mock do Prisma (client estendido usado pelo service) + tenantStorage.
// O checkout roda dentro de prisma.$transaction(cb) e o `tx` expõe os mesmos
// modelos usados pelo service; aqui o `tx` reaproveita o próprio mock do prisma.
vi.mock('../../../shared/plugins/prisma', () => {
  const prismaMock: any = {
    booking: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    barberItemOverride: {
      findMany: vi.fn(),
    },
    commissionLedger: {
      create: vi.fn(),
      // Estorno: comissão paga é preservada, pendente é removida.
      count: vi.fn(),
      deleteMany: vi.fn(),
    },
    bookingItem: {
      findMany: vi.fn(),
    },
    user: {
      update: vi.fn(),
    },
    cashRegister: {
      findFirst: vi.fn(),
    },
    // Baixa e devolução de estoque dos produtos levados.
    catalogItem: {
      update: vi.fn(),
    },
    transaction: {
      create: vi.fn(),
      findMany: vi.fn(),
      delete: vi.fn(),
    },
    // Executa o callback passando o próprio mock como `tx`.
    $transaction: vi.fn((cb: any) => cb(prismaMock)),
  };

  return {
    prisma: prismaMock,
    tenantStorage: {
      getStore: vi.fn(),
    },
  };
});

const mockedPrisma = vi.mocked(prisma, true);
const mockedTenantStorage = vi.mocked(tenantStorage, true);

const TENANT_ID = 'tenant-1';
const BOOKING_ID = 'booking-id';

// Booking CONFIRMED com um item: preço 100, comissão 50% → amount_due 50.
// O catalog_item concede 10 pontos de fidelidade.
const confirmedBooking = {
  id: BOOKING_ID,
  status: 'CONFIRMED',
  client_id: 'client-id',
  total_amount: 100,
  // Sem Payment APPROVED = pagou no balcão → checkout exige paymentMethod.
  payments: [] as { status: string }[],
  items: [
    {
      id: 'item-1',
      barber_profile_id: 'barber-profile-id',
      catalog_item_id: 'catalog-item-id',
      price_charged: 100,
      commission_rate_applied: 50,
      catalog_item: { fidelity_points_earned: 10 },
      barber_profile: { id: 'barber-profile-id' },
    },
  ],
};

const OPEN_REGISTER = { id: 'register-1', status: 'OPEN' };

describe('CheckoutService', () => {
  let checkoutService: CheckoutService;

  beforeEach(() => {
    vi.clearAllMocks();
    checkoutService = new CheckoutService();
    mockedTenantStorage.getStore.mockReturnValue({ tenantId: TENANT_ID });
    // Por padrão nenhum override específico de barbeiro (usa a taxa do item).
    // PERF-1-1: finalizeBooking agora pré-carrega TODOS os overrides em uma
    // única query (findMany) em vez de um findUnique por item no loop.
    mockedPrisma.barberItemOverride.findMany.mockResolvedValue([] as any);
    // Caixa aberto por padrão: a receita do corte precisa de um caixa.
    mockedPrisma.cashRegister.findFirst.mockResolvedValue(OPEN_REGISTER as any);
  });

  it('should finalize a CONFIRMED booking: set COMPLETED, ledger commission and fidelity points', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue(confirmedBooking as any);

    const result = await checkoutService.finalizeBooking(BOOKING_ID, 'CASH');

    // (a) booking vira COMPLETED
    expect(mockedPrisma.booking.update).toHaveBeenCalledWith({
      where: { id: BOOKING_ID },
      data: { status: 'COMPLETED' },
    });

    // (b) CommissionLedger.create com amount_due correto (100 * 50% = 50)
    expect(mockedPrisma.commissionLedger.create).toHaveBeenCalledWith({
      data: {
        tenant_id: TENANT_ID,
        booking_item_id: 'item-1',
        barber_profile_id: 'barber-profile-id',
        amount_due: 50,
      },
    });

    // (c) fidelity_points incrementado com os pontos do item
    expect(mockedPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'client-id' },
      data: { fidelity_points: { increment: 10 } },
    });

    expect(result).toEqual({
      message: 'Checkout realizado com sucesso e comissões registradas.',
      paidOnline: false,
      paymentMethod: 'CASH',
    });
  });

  it('should apply the barber override commission rate when present', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue(confirmedBooking as any);
    // Override 30% prevalece sobre os 50% do item → 100 * 30% = 30.
    mockedPrisma.barberItemOverride.findMany.mockResolvedValue([
      {
        barber_profile_id: 'barber-profile-id',
        catalog_item_id: 'catalog-item-id',
        custom_commission_rate: 30,
      },
    ] as any);

    await checkoutService.finalizeBooking(BOOKING_ID, 'CASH');

    expect(mockedPrisma.commissionLedger.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amount_due: 30 }),
      })
    );
  });

  it('lança a receita do corte no caixa aberto com o método informado', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue(confirmedBooking as any);

    await checkoutService.finalizeBooking(BOOKING_ID, 'CREDIT_CARD');

    expect(mockedPrisma.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenant_id: TENANT_ID,
        cash_register_id: OPEN_REGISTER.id,
        type: 'INCOME',
        amount: 100,
        payment_method: 'CREDIT_CARD',
      }),
    });
  });

  it('exige a forma de pagamento quando o corte NÃO foi pago online', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue(confirmedBooking as any);

    await expect(
      checkoutService.finalizeBooking(BOOKING_ID)
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('bloqueia o checkout quando não há caixa aberto', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue(confirmedBooking as any);
    mockedPrisma.cashRegister.findFirst.mockResolvedValue(null as any);

    await expect(
      checkoutService.finalizeBooking(BOOKING_ID, 'CASH')
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
  });

  // Corte pago online: o webhook do PIX já lançou o INCOME. Repetir aqui contaria
  // o mesmo dinheiro 2× no fechamento do dia.
  it('NÃO duplica a receita quando o corte já foi pago online', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue({
      ...confirmedBooking,
      payments: [{ status: 'APPROVED' }],
    } as any);

    const result = await checkoutService.finalizeBooking(BOOKING_ID);

    expect(result.paidOnline).toBe(true);
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
    // ...mas o corte fecha normalmente: status + comissão continuam.
    expect(mockedPrisma.booking.update).toHaveBeenCalledWith({
      where: { id: BOOKING_ID },
      data: { status: 'COMPLETED' },
    });
    expect(mockedPrisma.commissionLedger.create).toHaveBeenCalled();
  });

  it('pago online dispensa caixa aberto e método de pagamento', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue({
      ...confirmedBooking,
      payments: [{ status: 'APPROVED' }],
    } as any);
    mockedPrisma.cashRegister.findFirst.mockResolvedValue(null as any);

    await expect(checkoutService.finalizeBooking(BOOKING_ID)).resolves.toMatchObject({
      paidOnline: true,
    });
  });

  it('should throw AppError 400 when the booking is not CONFIRMED', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue({
      ...confirmedBooking,
      status: 'PENDING_PAYMENT',
    } as any);

    await expect(
      checkoutService.finalizeBooking(BOOKING_ID)
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockedPrisma.commissionLedger.create).not.toHaveBeenCalled();
  });

  it('should throw AppError 400 when the booking is already COMPLETED', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue({
      ...confirmedBooking,
      status: 'COMPLETED',
    } as any);

    await expect(
      checkoutService.finalizeBooking(BOOKING_ID)
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('should throw AppError 404 when the booking does not exist', async () => {
    mockedPrisma.booking.findUnique.mockResolvedValue(null as any);

    await expect(
      checkoutService.finalizeBooking(BOOKING_ID)
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('should throw AppError 500 when tenantId is missing from context', async () => {
    mockedTenantStorage.getStore.mockReturnValue(undefined as any);

    await expect(
      checkoutService.finalizeBooking(BOOKING_ID)
    ).rejects.toMatchObject({ statusCode: 500 });

    expect(mockedPrisma.booking.findUnique).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Estorno: cancelar um atendimento JÁ FINALIZADO precisa desfazer o que o
// checkout gravou. Antes disso o valor continuava no caixa, a comissão seguia
// devida ao barbeiro e o cliente ficava com pontos de um corte que não houve.
// ─────────────────────────────────────────────────────────────────────────────
describe('CheckoutService.reverseFinalizedBooking', () => {
  let service: CheckoutService;

  /** Receita de R$100 lançada num caixa com o status informado. */
  function receitaEm(status: 'OPEN' | 'CLOSED') {
    return {
      id: 'tx-1',
      amount: 100,
      barber_profile_id: 'barber-profile-id',
      payment_method: 'CASH',
      cash_register: { id: 'caixa-1', status },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    service = new CheckoutService();
    mockedTenantStorage.getStore.mockReturnValue({ tenantId: TENANT_ID } as any);
    (mockedPrisma.$transaction as any).mockImplementation((cb: any) => cb(mockedPrisma));

    // Padrões: sem comissão paga, um item que concedeu 10 pontos, cliente com 30.
    mockedPrisma.commissionLedger.count.mockResolvedValue(0 as any);
    mockedPrisma.commissionLedger.deleteMany.mockResolvedValue({ count: 1 } as any);
    mockedPrisma.bookingItem.findMany.mockResolvedValue([
      { catalog_item: { fidelity_points_earned: 10 } },
    ] as any);
    mockedPrisma.booking.findUnique.mockResolvedValue({
      client_id: 'client-id',
      client: { fidelity_points: 30 },
    } as any);
  });

  it('caixa ABERTO: apaga o lançamento em vez de deixar o valor no caixa', async () => {
    mockedPrisma.transaction.findMany.mockResolvedValue([receitaEm('OPEN')] as any);

    const resultado = await service.reverseFinalizedBooking(BOOKING_ID);

    expect(mockedPrisma.transaction.delete).toHaveBeenCalledWith({ where: { id: 'tx-1' } });
    expect(mockedPrisma.transaction.create).not.toHaveBeenCalled();
    expect(resultado.estornado).toBe(100);
  });

  it('caixa FECHADO: lança contra-lançamento em vez de reescrever o fechamento', async () => {
    // Apagar aqui mudaria os números de um caixa já conferido contra a gaveta.
    mockedPrisma.transaction.findMany.mockResolvedValue([receitaEm('CLOSED')] as any);
    mockedPrisma.cashRegister.findFirst.mockResolvedValue({ id: 'caixa-hoje' } as any);

    await service.reverseFinalizedBooking(BOOKING_ID);

    expect(mockedPrisma.transaction.delete).not.toHaveBeenCalled();
    expect(mockedPrisma.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'EXPENSE',
          amount: 100,
          cash_register_id: 'caixa-hoje',
          booking_id: BOOKING_ID,
        }),
      }),
    );
  });

  it('caixa fechado e nenhum caixa aberto hoje: contra-lançamento sem caixa', async () => {
    mockedPrisma.transaction.findMany.mockResolvedValue([receitaEm('CLOSED')] as any);
    mockedPrisma.cashRegister.findFirst.mockResolvedValue(null as any);

    await service.reverseFinalizedBooking(BOOKING_ID);

    expect(mockedPrisma.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cash_register_id: null }),
      }),
    );
  });

  it('remove só a comissão PENDENTE — a paga é dinheiro que já saiu', async () => {
    mockedPrisma.transaction.findMany.mockResolvedValue([] as any);
    mockedPrisma.commissionLedger.count.mockResolvedValue(1 as any);

    const resultado = await service.reverseFinalizedBooking(BOOKING_ID);

    expect(mockedPrisma.commissionLedger.deleteMany).toHaveBeenCalledWith({
      where: { booking_item: { booking_id: BOOKING_ID }, status: 'UNPAID' },
    });
    // Devolve a contagem para o dono resolver com o profissional.
    expect(resultado.comissoesPagasMantidas).toBe(1);
  });

  it('devolve os pontos de fidelidade concedidos', async () => {
    mockedPrisma.transaction.findMany.mockResolvedValue([] as any);

    const resultado = await service.reverseFinalizedBooking(BOOKING_ID);

    expect(mockedPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'client-id' },
      data: { fidelity_points: 20 }, // 30 - 10
    });
    expect(resultado.pontosRevertidos).toBe(10);
  });

  it('pontos não ficam negativos se o cliente já resgatou', async () => {
    mockedPrisma.transaction.findMany.mockResolvedValue([] as any);
    mockedPrisma.booking.findUnique.mockResolvedValue({
      client_id: 'client-id',
      client: { fidelity_points: 4 }, // menos do que os 10 concedidos
    } as any);

    await service.reverseFinalizedBooking(BOOKING_ID);

    expect(mockedPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'client-id' },
      data: { fidelity_points: 0 },
    });
  });

  it('atendimento pago online (sem receita no caixa) não quebra o estorno', async () => {
    mockedPrisma.transaction.findMany.mockResolvedValue([] as any);

    const resultado = await service.reverseFinalizedBooking(BOOKING_ID);

    expect(resultado.estornado).toBe(0);
    expect(mockedPrisma.transaction.delete).not.toHaveBeenCalled();
  });
});

/**
 * Produtos levados junto com o atendimento.
 *
 * O momento da baixa é a regra que importa: descontar na criação do agendamento
 * tiraria da prateleira algo que ninguém levou (o horário pode ser cancelado), e
 * o estoque só voltaria se alguém lembrasse de devolver.
 */
describe('CheckoutService — estoque de produtos', () => {
  let service: CheckoutService;

  const comProduto = {
    ...confirmedBooking,
    items: [
      ...confirmedBooking.items,
      {
        id: 'item-produto',
        barber_profile_id: 'barber-profile-id',
        catalog_item_id: 'produto-1',
        price_charged: 40,
        commission_rate_applied: 0,
        catalog_item: { fidelity_points_earned: 0, type: 'PRODUCT' },
        barber_profile: { id: 'barber-profile-id' },
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service = new CheckoutService();
    vi.mocked(tenantStorage.getStore).mockReturnValue({ tenantId: TENANT_ID } as never);
    vi.mocked(prisma.barberItemOverride.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.cashRegister.findFirst).mockResolvedValue(OPEN_REGISTER as never);
    vi.mocked(prisma.booking.update).mockResolvedValue({} as never);
  });

  it('dá baixa de UMA unidade por produto ao concluir', async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(comProduto as never);

    await service.finalizeBooking(BOOKING_ID, 'CASH');

    expect(prisma.catalogItem.update).toHaveBeenCalledTimes(1);
    expect(prisma.catalogItem.update).toHaveBeenCalledWith({
      where: { id: 'produto-1' },
      data: { stock_quantity: { decrement: 1 } },
    });
  });

  it('NÃO mexe no estoque de serviços', async () => {
    // Serviço não tem prateleira; decrementar criaria estoque negativo do nada.
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(confirmedBooking as never);

    await service.finalizeBooking(BOOKING_ID, 'CASH');

    expect(prisma.catalogItem.update).not.toHaveBeenCalled();
  });

  it('o valor do produto entra no caixa junto com o do serviço', async () => {
    // 100 do corte + 40 do produto: um lançamento só, do total.
    vi.mocked(prisma.booking.findUnique).mockResolvedValue({
      ...comProduto,
      total_amount: 140,
    } as never);

    await service.finalizeBooking(BOOKING_ID, 'CASH');

    const lancamento = vi.mocked(prisma.transaction.create).mock.calls[0][0] as any;
    expect(lancamento.data.type).toBe('INCOME');
    expect(Number(lancamento.data.amount)).toBe(140);
  });

  it('cancelar depois de concluído devolve o produto à prateleira', async () => {
    // Sem isto, cada conclusão-e-cancelamento sumiria com uma unidade.
    vi.mocked(prisma.transaction.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.commissionLedger.count).mockResolvedValue(0 as never);
    vi.mocked(prisma.bookingItem.findMany).mockResolvedValue([
      { catalog_item_id: 'produto-1', catalog_item: { fidelity_points_earned: 0, type: 'PRODUCT' } },
      { catalog_item_id: 'catalog-item-id', catalog_item: { fidelity_points_earned: 10, type: 'SERVICE' } },
    ] as never);
    vi.mocked(prisma.booking.findUnique).mockResolvedValue({
      client_id: 'client-id',
      client: { fidelity_points: 10 },
    } as never);

    const r = await service.reverseFinalizedBooking(BOOKING_ID);

    expect(r.produtosDevolvidos).toBe(1);
    expect(prisma.catalogItem.update).toHaveBeenCalledWith({
      where: { id: 'produto-1' },
      data: { stock_quantity: { increment: 1 } },
    });
  });
});
