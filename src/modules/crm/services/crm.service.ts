import {
  ICrmRepository,
  crmRepository,
  CrmClientRow,
  UpdateClientData,
} from '../repositories/crm.repository';
import { AppError } from '../../../shared/errors/AppError';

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

  /**
   * Corrige o cadastro de um cliente.
   *
   * O telefone é a identidade do cliente no sistema (login por PIN, busca no
   * agendamento), então trocá-lo tem consequência real e a colisão precisa
   * virar mensagem, não erro de banco: sem esta checagem, dois cadastros com o
   * mesmo número estouram a restrição @@unique([tenant_id, phone]) como 500.
   */
  async updateClient(tenantId: string, clientId: string, data: UpdateClientData) {
    const name = data.name.trim();
    // String vazia vinda de um input não é "sem alteração", é "apagou o campo".
    // Guardar '' faria o telefone existir e não valer nada — e, pior, dois
    // clientes com '' colidiriam no índice único, coisa que NULL não faz.
    const phone = data.phone?.trim() || null;
    const email = data.email?.trim() || null;

    if (phone && (await this.repo.phoneTakenByOther(tenantId, clientId, phone))) {
      throw new AppError('Já existe um cliente com este telefone.', 409);
    }

    const ok = await this.repo.updateClient(tenantId, clientId, { name, phone, email });
    if (!ok) throw new AppError('Cliente não encontrado', 404);

    return { id: clientId, name, phone, email };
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
