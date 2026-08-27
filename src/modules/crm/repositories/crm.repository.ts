import { prisma } from '../../../shared/plugins/prisma';

/** Cliente cru vindo da persistência (campos + último agendamento concluído). */
export interface CrmClientRow {
  id: string;
  name: string;
  phone: string | null;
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
export interface UpdateClientData {
  name: string;
  /** `null` apaga o telefone; `undefined` não é aceito aqui (ver controller). */
  phone: string | null;
  email: string | null;
}

export interface ICrmRepository {
  listClients(tenantId: string, skip: number, take: number): Promise<Paginated<CrmClientRow>>;
  /** @returns `false` quando nada foi atualizado (id inexistente ou de outro tenant). */
  updateClient(tenantId: string, clientId: string, data: UpdateClientData): Promise<boolean>;
  /** Outro cliente DESTE tenant já usa este telefone? */
  phoneTakenByOther(tenantId: string, clientId: string, phone: string): Promise<boolean>;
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

  /**
   * SEC: `updateMany` em vez de `update`.
   *
   * `update` exige um where ÚNICO, o que aqui seria só o `id` — e um id de outra
   * barbearia (ou de um administrador desta) passaria. O where composto abaixo
   * é a garantia: dentro do tenant E com papel CLIENT. Sem o `role`, esta tela
   * de CRM viraria um jeito de reescrever nome e telefone do dono da conta.
   */
  async updateClient(
    tenantId: string,
    clientId: string,
    data: UpdateClientData,
  ): Promise<boolean> {
    const { count } = await prisma.user.updateMany({
      where: { id: clientId, tenant_id: tenantId, role: 'CLIENT' },
      data: { name: data.name, phone: data.phone, email: data.email },
    });
    return count > 0;
  }

  async phoneTakenByOther(
    tenantId: string,
    clientId: string,
    phone: string,
  ): Promise<boolean> {
    const outro = await prisma.user.findFirst({
      where: { tenant_id: tenantId, phone, id: { not: clientId } },
      select: { id: true },
    });
    return outro !== null;
  }
}

export const crmRepository = new PrismaCrmRepository();
