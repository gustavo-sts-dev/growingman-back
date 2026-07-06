import { prisma } from '../../../shared/plugins/prisma';

/** Cliente cru vindo da persistência (campos + último agendamento concluído). */
export interface CrmClientRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  fidelity_points: number;
  no_show_count: number;
  created_at: Date;
  lastVisit: Date | null;
}

export interface Paginated<T> {
  rows: T[];
  total: number;
}

/**
 * ABSTRAÇÃO de acesso a dados de CRM (DIP). Encapsula a consulta paginada de
 * clientes e a subquery do último agendamento — o serviço não conhece Prisma.
 */
export interface ICrmRepository {
  listClients(tenantId: string, skip: number, take: number): Promise<Paginated<CrmClientRow>>;
}

export class PrismaCrmRepository implements ICrmRepository {
  async listClients(tenantId: string, skip: number, take: number): Promise<Paginated<CrmClientRow>> {
    const where = { tenant_id: tenantId, role: 'CLIENT' as const };

    const [rows, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          fidelity_points: true,
          no_show_count: true,
          created_at: true,
          // Último agendamento COMPLETED → data da última visita.
          bookings: {
            where: { status: 'COMPLETED' },
            orderBy: { start_time: 'desc' },
            take: 1,
            select: { start_time: true },
          },
        },
        orderBy: { created_at: 'desc' },
        skip,
        take,
      }),
      prisma.user.count({ where }),
    ]);

    return {
      rows: rows.map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email,
        fidelity_points: c.fidelity_points,
        no_show_count: c.no_show_count,
        created_at: c.created_at,
        lastVisit: c.bookings[0]?.start_time ?? null,
      })),
      total,
    };
  }
}

export const crmRepository = new PrismaCrmRepository();
