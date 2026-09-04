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
  /** Quantos agendamentos deste tenant apontam para o cliente. */
  countBookings(tenantId: string, clientId: string): Promise<number>;
  /** Apaga a linha do cliente. @returns `false` se não existia neste tenant. */
  deleteClient(tenantId: string, clientId: string): Promise<boolean>;
  /** Descaracteriza o cadastro, mantendo a linha. @returns `false` se não existia. */
  anonymizeClient(tenantId: string, clientId: string): Promise<boolean>;
}

export class PrismaCrmRepository implements ICrmRepository {
  async listClients(tenantId: string, skip: number, take: number): Promise<Paginated<CrmClientRow>> {
    // Anonimizados ficam fora da lista: a linha só continua existindo para o
    // histórico dos agendamentos não perder a referência. Quem opera o balcão
    // não tem o que fazer com um cadastro sem nome nem telefone.
    const where = {
      tenant_id: tenantId,
      role: 'CLIENT' as const,
      lgpd_anonymized_at: null,
    };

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

  async countBookings(tenantId: string, clientId: string): Promise<number> {
    return prisma.booking.count({ where: { tenant_id: tenantId, client_id: clientId } });
  }

  /**
   * SEC: mesmo `where` composto do update — dentro do tenant E com papel CLIENT.
   * Sem o `role`, um id de barbeiro ou do próprio dono passaria por aqui e a
   * tela de CRM viraria um jeito de apagar a conta da barbearia.
   *
   * As inscrições Web Push somem por cascata (PushSubscription.user).
   */
  async deleteClient(tenantId: string, clientId: string): Promise<boolean> {
    const { count } = await prisma.user.deleteMany({
      where: { id: clientId, tenant_id: tenantId, role: 'CLIENT' },
    });
    return count > 0;
  }

  /**
   * Descaracteriza o cadastro preservando a linha (LGPD Art. 18, VI): os
   * agendamentos continuam apontando para ela, então o financeiro que a lei
   * fiscal manda guardar não perde o vínculo.
   *
   * `phone` e `email` viram NULL — não string vazia — porque ambos são únicos
   * (@@unique([tenant_id, phone]) e email @unique) e o Postgres não considera
   * NULLs iguais: dois clientes anonimizados colidiriam com ''.
   *
   * `password_hash` cai junto e as inscrições push são removidas na mesma
   * transação: um cadastro anonimizado que ainda faz login e ainda recebe
   * notificação não foi removido de verdade.
   */
  async anonymizeClient(tenantId: string, clientId: string): Promise<boolean> {
    const [{ count }] = await prisma.$transaction([
      prisma.user.updateMany({
        where: { id: clientId, tenant_id: tenantId, role: 'CLIENT' },
        data: {
          name: 'Cliente removido',
          phone: null,
          email: null,
          password_hash: null,
          lgpd_anonymized_at: new Date(),
        },
      }),
      // O mesmo filtro de papel do updateMany, repetido de propósito: os dois
      // statements da transação rodam incondicionalmente, então sem `user.role`
      // aqui um id de barbeiro perderia as inscrições push mesmo com o
      // updateMany acima acertando zero linhas.
      prisma.pushSubscription.deleteMany({
        where: { user_id: clientId, tenant_id: tenantId, user: { role: 'CLIENT' } },
      }),
    ]);
    return count > 0;
  }
}

export const crmRepository = new PrismaCrmRepository();
