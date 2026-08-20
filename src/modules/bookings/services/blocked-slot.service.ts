
import { blockedSlotRepository } from '../repositories/blocked-slot.repository';
import { prisma } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import type { BlockedSlotFilterInput, CreateBlockedSlotInput } from '../schemas/blocked-slot.schema';

interface BlockedSlotActor {
  userId: string;
  tenantId: string;
  role: string;
}

const REASON_LABELS: Record<CreateBlockedSlotInput['reason'], string> = {
  lunch: 'Almoço',
  break: 'Pausa',
  meeting: 'Reunião',
  personal: 'Compromisso pessoal',
  maintenance: 'Manutenção',
  other: 'Outro',
};

export class BlockedSlotService {
  private assertCanManageBarber(actor: BlockedSlotActor, barberUserId: string) {
    if (actor.role === 'BARBER' && actor.userId !== barberUserId) {
      throw new AppError('Você só pode bloquear horários da sua própria agenda.', 403, 'FORBIDDEN');
    }
  }

  private async resolveBarberProfile(barberUserId: string, tenantId: string) {
    const barber = await prisma.barberProfile.findFirst({
      where: { user_id: barberUserId, tenant_id: tenantId, is_active: true },
      select: { id: true, user_id: true },
    });
    if (!barber) throw new AppError('Barbeiro não encontrado.', 404);
    return barber;
  }

  async create(data: CreateBlockedSlotInput, actor: BlockedSlotActor) {
    this.assertCanManageBarber(actor, data.barberId);
    const barber = await this.resolveBarberProfile(data.barberId, actor.tenantId);

    const dayAnchor = new Date(`${data.date}T12:00:00.000-03:00`);
    const start = new Date(`${data.date}T${data.startTime}:00.000-03:00`);
    const end = new Date(`${data.date}T${data.endTime}:00.000-03:00`);
    const [bookingConflict, existingBlocks] = await Promise.all([
      prisma.bookingItem.findFirst({
        where: {
          tenant_id: actor.tenantId,
          barber_profile_id: barber.id,
          booking: {
            status: { notIn: ['CANCELLED', 'NO_SHOW'] },
            start_time: { lt: end },
            end_time: { gt: start },
          },
        },
        select: { id: true },
      }),
      blockedSlotRepository.findByBarberAndDate(barber.id, dayAnchor),
    ]);
    if (bookingConflict) {
      throw new AppError('Esse período já possui um agendamento.', 409, 'SCHEDULE_CONFLICT');
    }
    if (existingBlocks.some((slot) => slot.start_time < data.endTime && slot.end_time > data.startTime)) {
      throw new AppError('Esse período já está bloqueado.', 409, 'SCHEDULE_CONFLICT');
    }

    const created = await blockedSlotRepository.create({
      tenantId: actor.tenantId,
      barberProfileId: barber.id,
      date: data.isRecurring ? undefined : data.date,
      startTime: data.startTime,
      endTime: data.endTime,
      isRecurring: data.isRecurring,
      recurringDays: data.isRecurring ? [...new Set(data.recurringDays)] : [],
      reason: data.description?.trim() || REASON_LABELS[data.reason],
    });
    return this.toDto(created, data.barberId);
  }

  async list(filters: BlockedSlotFilterInput, actor: BlockedSlotActor) {
    this.assertCanManageBarber(actor, filters.barberId);
    const barber = await this.resolveBarberProfile(filters.barberId, actor.tenantId);
    const dayAnchor = new Date(`${filters.date}T12:00:00.000-03:00`);
    const slots = await blockedSlotRepository.findByBarberAndDate(barber.id, dayAnchor);
    return slots.map((slot) => this.toDto(slot, filters.barberId));
  }

  async delete(id: string, actor: BlockedSlotActor) {
    const slot = await blockedSlotRepository.findManagedById(id, actor.tenantId);
    if (!slot) throw new AppError('Bloqueio não encontrado.', 404);
    this.assertCanManageBarber(actor, slot.barber_profile.user_id);
    if (!(await blockedSlotRepository.deleteManaged(id, actor.tenantId))) {
      throw new AppError('Bloqueio não encontrado.', 404);
    }
  }

  private toDto(slot: {
    id: string;
    date: Date | null;
    start_time: string;
    end_time: string;
    is_recurring: boolean;
    recurring_days: number[];
    reason: string | null;
  }, barberId: string) {
    return {
      id: slot.id,
      barberId,
      date: slot.date ? slot.date.toISOString().slice(0, 10) : null,
      startTime: slot.start_time,
      endTime: slot.end_time,
      isRecurring: slot.is_recurring,
      recurringDays: slot.recurring_days,
      reason: slot.reason,
    };
  }
}

export const blockedSlotService = new BlockedSlotService();
