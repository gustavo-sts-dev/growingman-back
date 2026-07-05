import { prisma, tenantStorage } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';

export class CheckoutService {
  /**
   * Finaliza um agendamento (Checkout) e processa o Split de Comissões no Ledger
   */
  async finalizeBooking(bookingId: string) {
    const store = tenantStorage.getStore();
    if (!store?.tenantId) {
      throw new AppError('TenantId não encontrado no contexto', 500);
    }

    // 1. Busca o agendamento completo com relações
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        items: {
          include: {
            catalog_item: true,
            barber_profile: true
          }
        }
      }
    });

    if (!booking) {
      throw new AppError('Agendamento não encontrado', 404);
    }

    if (booking.status === 'COMPLETED') {
      throw new AppError('Agendamento já está finalizado', 400);
    }

    if (booking.status !== 'CONFIRMED') {
      throw new AppError('Apenas agendamentos confirmados podem ser finalizados', 400);
    }

    // PERF-1-1: pré-carrega TODOS os overrides dos itens em UMA query (em vez de
    // um findUnique por item dentro do loop/transação). Resolve em memória por Map
    // usando a mesma chave composta (barber_profile_id + catalog_item_id).
    const overridePairs = booking.items.map((item) => ({
      barber_profile_id: item.barber_profile_id,
      catalog_item_id: item.catalog_item_id,
    }));

    const overrides = overridePairs.length
      ? await prisma.barberItemOverride.findMany({
          where: {
            OR: overridePairs.map((pair) => ({
              barber_profile_id: pair.barber_profile_id,
              catalog_item_id: pair.catalog_item_id,
            })),
          },
        })
      : [];

    const overrideByKey = new Map(
      overrides.map((o) => [`${o.barber_profile_id}:${o.catalog_item_id}`, o]),
    );

    // 2. Transação Atômica: Muda o status e registra as comissões
    await prisma.$transaction(async (tx) => {
      // a) Atualiza o status do booking
      await tx.booking.update({
        where: { id: bookingId },
        data: { status: 'COMPLETED' }
      });

      let pointsEarned = 0;

      // b) Itera sobre os itens do agendamento e processa as comissões
      // (sem I/O em loop: o override já foi resolvido em memória acima)
      for (const item of booking.items) {
        if (item.catalog_item?.fidelity_points_earned) {
          pointsEarned += item.catalog_item.fidelity_points_earned;
        }

        // Determina a taxa de comissão a aplicar: prioriza a taxa já registrada no
        // item; se houver override específico do barbeiro, ele prevalece.
        const override = overrideByKey.get(`${item.barber_profile_id}:${item.catalog_item_id}`);

        const commissionRate = override?.custom_commission_rate ?? item.commission_rate_applied;

        // Calcula o valor real da comissão (percentual sobre o preço cobrado)
        const priceCharged = Number(item.price_charged);
        const rate = Number(commissionRate);
        const amountDue = (priceCharged * rate) / 100;

        // c) Registra no Ledger
        if (amountDue > 0) {
          await tx.commissionLedger.create({
            data: {
              tenant_id: store.tenantId,
              booking_item_id: item.id,
              barber_profile_id: item.barber_profile_id,
              amount_due: amountDue
            }
          });
        }
      }

      // d) Atualiza os pontos de fidelidade do cliente
      if (booking.client_id && pointsEarned > 0) {
        await tx.user.update({
          where: { id: booking.client_id },
          data: { fidelity_points: { increment: pointsEarned } }
        });
      }
    });

    return { message: 'Checkout realizado com sucesso e comissões registradas.' };
  }
}

export const checkoutService = new CheckoutService();
