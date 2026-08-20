import { BlockedSlot } from '@prisma/client';
import { prisma } from '../../../shared/plugins/prisma';
import { getBrazilianYMD, getBrazilianDayOfWeek } from '../../../shared/utils/timezone';

export interface CreateBlockedSlotData {
  tenantId: string;
  barberProfileId: string;
  date?: string;
  startTime: string;
  endTime: string;
  isRecurring?: boolean;
  recurringDays?: number[];
  reason?: string;
}

export class BlockedSlotRepository {
  async create(data: CreateBlockedSlotData): Promise<BlockedSlot> {
    return await prisma.blockedSlot.create({
      data: {
        tenant_id: data.tenantId,
        barber_profile_id: data.barberProfileId,
        // LAN-A3: âncora ao meio-dia BR (-03:00) para que o dia da data específica
        // seja o mesmo dia percebido pela barbearia (evita virada de data em UTC).
        date: data.date ? new Date(`${data.date}T12:00:00.000-03:00`) : null,
        start_time: data.startTime,
        end_time: data.endTime,
        is_recurring: data.isRecurring || false,
        recurring_days: data.recurringDays || [],
        reason: data.reason
      }
    });
  }

  async findByBarberAndDate(barberId: string, date: Date) {
    // LAN-A3: `date` é um instante que representa o horário BR do agendamento.
    // Derivamos o dia (YMD) e o dia-da-semana NO fuso BR — não via getDay()/toISOString(),
    // que dependem do fuso do servidor / UTC e podem cair no dia errado.
    const dayOfWeek = getBrazilianDayOfWeek(date);
    const ymd = getBrazilianYMD(date);
    const specificDate = new Date(`${ymd}T12:00:00.000-03:00`);

    return await prisma.blockedSlot.findMany({
      where: {
        barber_profile_id: barberId,
        OR: [
          { date: specificDate },
          { is_recurring: true, recurring_days: { has: dayOfWeek } }
        ]
      }
    });
  }

  async delete(id: string) {
    return await prisma.blockedSlot.delete({
      where: { id }
    }).catch(() => null);
  }

  async findManagedById(id: string, tenantId: string) {
    return prisma.blockedSlot.findFirst({
      where: { id, tenant_id: tenantId },
      include: {
        barber_profile: { select: { user_id: true } },
      },
    });
  }

  async deleteManaged(id: string, tenantId: string) {
    const result = await prisma.blockedSlot.deleteMany({
      where: { id, tenant_id: tenantId },
    });
    return result.count > 0;
  }
}

export const blockedSlotRepository = new BlockedSlotRepository();
