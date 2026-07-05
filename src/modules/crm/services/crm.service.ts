import { prisma } from '../../../shared/plugins/prisma';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

export interface ListClientsParams {
  page?: number;
  limit?: number;
}

export class CrmService {
  /**
   * Lista os clientes do tenant com informações de CRM, PAGINADO.
   * Antes retornava TODOS os clientes do tenant — em bases grandes isso
   * transferia milhares de registros (cada um com uma subquery de último
   * agendamento) numa só resposta. Agora pagina no banco.
   */
  async listClients(tenantId: string, params: ListClientsParams = {}) {
    const page = params.page && params.page > 0 ? Math.floor(params.page) : 1;
    const rawLimit = params.limit && params.limit > 0 ? Math.floor(params.limit) : DEFAULT_PAGE_SIZE;
    const limit = Math.min(rawLimit, MAX_PAGE_SIZE);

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
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);

    const clients = rows.map(client => {
      const lastVisit = client.bookings[0]?.start_time || null;
      
      // Calcula dias ausente
      let daysAbsent = null;
      if (lastVisit) {
        const diffTime = Math.abs(new Date().getTime() - lastVisit.getTime());
        daysAbsent = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      } else {
        // Se nunca teve COMPLETED, usa a data de criação ou null
        const diffTime = Math.abs(new Date().getTime() - client.created_at.getTime());
        daysAbsent = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      }

      return {
        id: client.id,
        name: client.name,
        phone: client.phone,
        email: client.email,
        points: client.fidelity_points,
        no_shows: client.no_show_count,
        last_visit: lastVisit,
        days_absent: daysAbsent
      };
    });

    return {
      clients,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(Math.ceil(total / limit), 1),
      },
    };
  }
}

export const crmService = new CrmService();
