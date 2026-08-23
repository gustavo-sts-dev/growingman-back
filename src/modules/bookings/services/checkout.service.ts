import { prisma, tenantStorage } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';

export type CheckoutPaymentMethod = 'CASH' | 'PIX' | 'CREDIT_CARD' | 'DEBIT_CARD' | 'OTHER';

export class CheckoutService {
  /**
   * Finaliza um agendamento e registra a comissão devida no ledger interno.
   *
   * `paymentMethod` diz como o cliente pagou NO BALCÃO e vira uma Transaction
   * INCOME no caixa aberto. Corte já pago online (Payment APPROVED) não recebe
   * método e NÃO gera receita aqui: o webhook do PIX já lançou o INCOME, e
   * repetir contaria o mesmo dinheiro duas vezes no fechamento do dia.
   */
  async finalizeBooking(bookingId: string, paymentMethod?: CheckoutPaymentMethod, amount?: number) {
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
        },
        payments: true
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

    // Pago online? O webhook já registrou a receita — aqui só fecha o corte.
    const paidOnline = booking.payments.some((p) => p.status === 'APPROVED');

    const finalAmount = paidOnline ? Number(booking.total_amount) : (amount ?? Number(booking.total_amount));

    let cashRegisterId: string | null = null;

    if (!paidOnline) {
      if (!paymentMethod) {
        throw new AppError('Informe a forma de pagamento para finalizar o atendimento', 400);
      }

      // Toda receita precisa cair num caixa, senão o fechamento do dia não bate.
      const openRegister = await prisma.cashRegister.findFirst({
        where: { tenant_id: store.tenantId, status: 'OPEN' },
        orderBy: { opened_at: 'desc' },
      });

      if (!openRegister) {
        throw new AppError('Abra o caixa antes de finalizar atendimentos', 400);
      }

      cashRegisterId = openRegister.id;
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
        const priceCharged = booking.items.length === 1
          ? finalAmount
          : (Number(item.price_charged) / Number(booking.total_amount || 1)) * finalAmount;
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

      // c2) Baixa do estoque dos PRODUTOS levados.
      //
      // Aqui, e não na criação do agendamento: reservar item para um horário que
      // pode ser cancelado tiraria da prateleira algo que ninguém levou, e o
      // estoque só voltaria se alguém lembrasse de devolver. Na conclusão, o
      // cliente está com o produto na mão.
      const produtos = booking.items.filter((i) => i.catalog_item?.type === 'PRODUCT');
      for (const item of produtos) {
        await tx.catalogItem.update({
          where: { id: item.catalog_item_id },
          data: { stock_quantity: { decrement: 1 } },
        });
      }

      // d) Atualiza os pontos de fidelidade do cliente
      if (booking.client_id && pointsEarned > 0) {
        await tx.user.update({
          where: { id: booking.client_id },
          data: { fidelity_points: { increment: pointsEarned } }
        });
      }

      // e) Receita do corte no caixa. Só quando NÃO foi pago online — nesse caso
      // o webhook já lançou o INCOME e duplicar inflaria o faturamento do dia.
      if (!paidOnline && paymentMethod && cashRegisterId) {
        if (amount !== undefined) {
          await tx.booking.update({
            where: { id: bookingId },
            data: { total_amount: finalAmount },
          });
          if (booking.items.length === 1) {
            await tx.bookingItem.update({
              where: { id: booking.items[0].id },
              data: { price_charged: finalAmount },
            });
          }
        }
        await tx.transaction.create({
          data: {
            tenant_id: store.tenantId,
            cash_register_id: cashRegisterId,
            barber_profile_id: booking.items[0]?.barber_profile_id ?? null,
            // Vínculo com o atendimento: é o que permite desfazer esta receita
            // se o agendamento for cancelado depois de finalizado.
            booking_id: bookingId,
            type: 'INCOME',
            amount: finalAmount,
            payment_method: paymentMethod,
            description: 'Atendimento finalizado (checkout)',
          },
        });
      }
    });

    return {
      message: 'Checkout realizado com sucesso e comissões registradas.',
      paidOnline,
      paymentMethod: paidOnline ? null : paymentMethod,
    };
  }

  /**
   * Desfaz o que o checkout gravou, quando um atendimento finalizado é cancelado.
   *
   * Mora aqui de propósito: é a metade inversa do finalizeBooking, e manter as
   * duas no mesmo arquivo evita que alguém acrescente um lançamento no checkout
   * e esqueça de desfazê-lo aqui.
   *
   * Desfaz três coisas — receita, comissão e pontos:
   *
   * 1. RECEITA. Se o caixa que recebeu ainda está ABERTO, o lançamento é
   *    apagado: para o dono, cancelar um atendimento é desfazer a venda, e um
   *    caixa aberto ainda não foi conferido contra o dinheiro da gaveta.
   *    Se o caixa já foi FECHADO, apagar reescreveria um fechamento já
   *    conferido — aí entra um contra-lançamento (EXPENSE) no caixa aberto de
   *    hoje, que é como se corrige isso na prática.
   *
   * 2. COMISSÃO. Só as ainda não pagas. Comissão já paga é dinheiro que saiu do
   *    caixa de verdade; apagar o registro esconderia esse pagamento. Fica e é
   *    devolvida no relatório para o dono resolver com o profissional.
   *
   * 3. PONTOS de fidelidade, recalculados dos mesmos itens que os concederam.
   */
  async reverseFinalizedBooking(bookingId: string) {
    const store = tenantStorage.getStore();
    if (!store?.tenantId) {
      throw new AppError('TenantId não encontrado no contexto', 500);
    }

    return prisma.$transaction(async (tx) => {
      const receitas = await tx.transaction.findMany({
        where: { booking_id: bookingId, type: 'INCOME' },
        include: { cash_register: { select: { id: true, status: true } } },
      });

      let caixaAberto: { id: string } | null = null;
      let estornado = 0;

      for (const receita of receitas) {
        const valor = Number(receita.amount);
        estornado += valor;

        if (receita.cash_register?.status !== 'CLOSED') {
          await tx.transaction.delete({ where: { id: receita.id } });
          continue;
        }

        // Caixa fechado: contra-lançamento em vez de reescrever o histórico.
        if (caixaAberto === null) {
          caixaAberto = await tx.cashRegister.findFirst({
            where: { tenant_id: store.tenantId, status: 'OPEN' },
            select: { id: true },
          });
        }

        await tx.transaction.create({
          data: {
            tenant_id: store.tenantId,
            cash_register_id: caixaAberto?.id ?? null,
            barber_profile_id: receita.barber_profile_id,
            booking_id: bookingId,
            type: 'EXPENSE',
            amount: valor,
            payment_method: receita.payment_method,
            description: 'Estorno de atendimento cancelado',
          },
        });
      }

      // Comissões: some as pendentes, preserve as já pagas.
      const comissoesPagas = await tx.commissionLedger.count({
        where: { booking_item: { booking_id: bookingId }, status: { not: 'UNPAID' } },
      });
      await tx.commissionLedger.deleteMany({
        where: { booking_item: { booking_id: bookingId }, status: 'UNPAID' },
      });

      // Pontos: recalcula dos mesmos itens que os concederam no checkout.
      const itens = await tx.bookingItem.findMany({
        where: { booking_id: bookingId },
        select: {
          catalog_item_id: true,
          catalog_item: { select: { fidelity_points_earned: true, type: true } },
        },
      });

      // Estoque volta para a prateleira: o checkout deu baixa, e o atendimento
      // cancelado significa que o produto não saiu. Sem isto, cada
      // conclusão-e-cancelamento sumiria com uma unidade do inventário.
      const produtosDevolvidos = itens.filter((i) => i.catalog_item?.type === 'PRODUCT');
      for (const item of produtosDevolvidos) {
        await tx.catalogItem.update({
          where: { id: item.catalog_item_id },
          data: { stock_quantity: { increment: 1 } },
        });
      }
      const pontos = itens.reduce(
        (total, item) => total + (item.catalog_item?.fidelity_points_earned ?? 0),
        0,
      );

      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        select: { client_id: true, client: { select: { fidelity_points: true } } },
      });

      if (booking?.client_id && pontos > 0) {
        // `decrement` puro deixaria o saldo negativo se o cliente já tivesse
        // resgatado os pontos deste atendimento. Piso em zero.
        const atuais = booking.client?.fidelity_points ?? 0;
        await tx.user.update({
          where: { id: booking.client_id },
          data: { fidelity_points: Math.max(0, atuais - pontos) },
        });
      }

      return {
        estornado,
        pontosRevertidos: pontos,
        comissoesPagasMantidas: comissoesPagas,
        produtosDevolvidos: produtosDevolvidos.length,
      };
    });
  }
}

export const checkoutService = new CheckoutService();
