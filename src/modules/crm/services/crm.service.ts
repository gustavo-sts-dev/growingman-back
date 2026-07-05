import { prisma, tenantStorage } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';

export class CrmService {
  /**
   * Lista todos os clientes do tenant com informações de CRM
   */
  async listClients(tenantId: string) {
    // Busca todos os usuários do tipo CLIENT
    const clients = await prisma.user.findMany({
      where: {
        tenant_id: tenantId,
        role: 'CLIENT'
      },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        fidelity_points: true,
        no_show_count: true,
        created_at: true,
        // Busca o último agendamento para saber a data da última visita
        bookings: {
          where: { status: 'COMPLETED' },
          orderBy: { start_time: 'desc' },
          take: 1,
          select: { start_time: true }
        }
      },
      orderBy: { created_at: 'desc' }
    });

    return clients.map(client => {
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
  }
}

export const crmService = new CrmService();
