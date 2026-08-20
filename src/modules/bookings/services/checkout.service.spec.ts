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
    },
    user: {
      update: vi.fn(),
    },
    cashRegister: {
      findFirst: vi.fn(),
    },
    transaction: {
      create: vi.fn(),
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
