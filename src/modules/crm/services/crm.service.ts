import { ICrmRepository, crmRepository, CrmClientRow } from '../repositories/crm.repository';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const MS_PER_DAY = 1000 * 60 * 60 * 24;

export interface ListClientsParams {
  page?: number;
  limit?: number;
}

/**
 * Regra de negócio de CRM. SRP: política de paginação (clamp de page/limit),
 * cálculo de "dias ausente" e montagem do DTO. Depende de `ICrmRepository` (DIP).
 */
export class CrmService {
  constructor(private readonly repo: ICrmRepository = crmRepository) {}

  async listClients(tenantId: string, params: ListClientsParams = {}) {
    const page = params.page && params.page > 0 ? Math.floor(params.page) : 1;
    const rawLimit = params.limit && params.limit > 0 ? Math.floor(params.limit) : DEFAULT_PAGE_SIZE;
    const limit = Math.min(rawLimit, MAX_PAGE_SIZE);

    const { rows, total } = await this.repo.listClients(tenantId, (page - 1) * limit, limit);

    const clients = rows.map((c) => this.toClientDto(c));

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

  /** Monta o DTO do cliente com a métrica de "dias ausente". */
  private toClientDto(client: CrmClientRow) {
    // Referência para "dias ausente": última visita concluída, ou (se nunca houve)
    // a data de cadastro. Ambos medidos até agora.
    const reference = client.lastVisit ?? client.created_at;
    const daysAbsent = Math.ceil(Math.abs(Date.now() - reference.getTime()) / MS_PER_DAY);

    return {
      id: client.id,
      name: client.name,
      phone: client.phone,
      email: client.email,
      points: client.fidelity_points,
      no_shows: client.no_show_count,
      last_visit: client.lastVisit,
      days_absent: daysAbsent,
    };
  }
}

export const crmService = new CrmService();
