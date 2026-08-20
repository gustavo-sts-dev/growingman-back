import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../shared/plugins/prisma';
import { blockedSlotRepository } from '../repositories/blocked-slot.repository';
import { BlockedSlotService } from './blocked-slot.service';

vi.mock('../../../shared/plugins/prisma', () => ({
  prisma: {
    barberProfile: { findFirst: vi.fn() },
    bookingItem: { findFirst: vi.fn() },
  },
}));

vi.mock('../repositories/blocked-slot.repository', () => ({
  blockedSlotRepository: {
    create: vi.fn(),
    findByBarberAndDate: vi.fn(),
    findManagedById: vi.fn(),
    deleteManaged: vi.fn(),
  },
}));

const service = new BlockedSlotService();
const admin = { userId: '00000000-0000-4000-8000-000000000001', tenantId: 'tenant-a', role: 'TENANT_ADMIN' };
const barber = { userId: '00000000-0000-4000-8000-000000000002', tenantId: 'tenant-a', role: 'BARBER' };
const targetId = '00000000-0000-4000-8000-000000000003';

const input = {
  barberId: targetId,
  date: '2026-08-14',
  startTime: '13:00',
  endTime: '14:00',
  reason: 'personal' as const,
  description: 'Dentista',
  isRecurring: false,
  recurringDays: [],
};

describe('BlockedSlotService permissions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('allows the tenant admin to block a barber from the same tenant', async () => {
    vi.mocked(prisma.barberProfile.findFirst).mockResolvedValue({ id: 'profile-1', user_id: targetId } as never);
    vi.mocked(prisma.bookingItem.findFirst).mockResolvedValue(null);
    vi.mocked(blockedSlotRepository.findByBarberAndDate).mockResolvedValue([]);
    vi.mocked(blockedSlotRepository.create).mockResolvedValue({
      id: 'slot-1', date: new Date('2026-08-14T12:00:00-03:00'), start_time: '13:00', end_time: '14:00',
      is_recurring: false, recurring_days: [], reason: 'Dentista',
    } as never);

    await expect(service.create(input, admin)).resolves.toMatchObject({ barberId: targetId, reason: 'Dentista' });
    expect(prisma.barberProfile.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ user_id: targetId, tenant_id: 'tenant-a' }),
    }));
    expect(blockedSlotRepository.create).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-a', barberProfileId: 'profile-1',
    }));
  });

  it('allows a barber to block their own agenda', async () => {
    vi.mocked(prisma.barberProfile.findFirst).mockResolvedValue({ id: 'profile-self', user_id: barber.userId } as never);
    vi.mocked(prisma.bookingItem.findFirst).mockResolvedValue(null);
    vi.mocked(blockedSlotRepository.findByBarberAndDate).mockResolvedValue([]);
    vi.mocked(blockedSlotRepository.create).mockResolvedValue({
      id: 'slot-self', date: new Date('2026-08-14T12:00:00-03:00'), start_time: '13:00', end_time: '14:00',
      is_recurring: false, recurring_days: [], reason: 'Pausa',
    } as never);

    await expect(service.create({ ...input, barberId: barber.userId, description: undefined }, barber)).resolves.toMatchObject({
      barberId: barber.userId,
    });
  });

  it('rejects a barber trying to manage another barber', async () => {
    await expect(service.create(input, barber)).rejects.toMatchObject({ statusCode: 403 });
    expect(prisma.barberProfile.findFirst).not.toHaveBeenCalled();
  });

  it('does not expose a barber from another tenant', async () => {
    vi.mocked(prisma.barberProfile.findFirst).mockResolvedValue(null);
    await expect(service.create(input, admin)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('rejects a block that overlaps an appointment', async () => {
    vi.mocked(prisma.barberProfile.findFirst).mockResolvedValue({ id: 'profile-1', user_id: targetId } as never);
    vi.mocked(prisma.bookingItem.findFirst).mockResolvedValue({ id: 'booking-item-1' } as never);
    vi.mocked(blockedSlotRepository.findByBarberAndDate).mockResolvedValue([]);

    await expect(service.create(input, admin)).rejects.toMatchObject({ statusCode: 409 });
    expect(blockedSlotRepository.create).not.toHaveBeenCalled();
  });

  it('only deletes a slot owned by the current barber when role is BARBER', async () => {
    vi.mocked(blockedSlotRepository.findManagedById).mockResolvedValue({
      barber_profile: { user_id: targetId },
    } as never);

    await expect(service.delete('slot-1', barber)).rejects.toMatchObject({ statusCode: 403 });
    expect(blockedSlotRepository.deleteManaged).not.toHaveBeenCalled();
  });
});
