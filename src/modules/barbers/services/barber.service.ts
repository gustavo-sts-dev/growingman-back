import { subscriptionService } from '../../tenants/services/subscription.service';
import { AppError } from '../../../shared/errors/AppError';
import * as bcrypt from 'bcryptjs';
import {
  IBarberRepository,
  barberRepository,
  BarberWithProfile,
} from '../repositories/barber.repository';
import type {
  CreateBarberInput,
  UpdateBarberInput,
  BarberFilterInput,
} from '../schemas/barber.schema';

const BCRYPT_SALT_ROUNDS = 10;

/**
 * Regra de negócio de BARBEIROS/PROFISSIONAIS.
 *
 * SRP: só decisões de negócio — unicidade de e-mail, hashing de senha, fallback
 * da comissão para a taxa global do tenant, soft-vs-hard delete, e a montagem do
 * DTO público. Depende de `IBarberRepository` (DIP), não do Prisma.
 *
 * SEC: a resposta NUNCA contém password_hash — o repositório só retorna campos
 * públicos (BarberWithProfile) e o DTO reforça isso.
 *
 * Integridade financeira / LGPD: um barbeiro com histórico de agendamentos ou
 * comissões NÃO é deletado fisicamente — vira soft-delete (is_active = false).
 */
export class BarberService {
  constructor(
    private readonly repo: IBarberRepository = barberRepository,
    /**
     * Sincroniza a mensalidade quando a contagem de profissionais muda.
     *
     * Injetado, e não importado direto, pelo mesmo motivo do repositório: este
     * serviço não conhece Prisma nem gateway de pagamento, e os testes rodam
     * inteiros em memória. Chamar o singleton aqui dentro faria cada teste de
     * barbeiro abrir conexão com o banco.
     */
    private readonly syncSubscription: (tenantId: string) => Promise<void> = (tenantId) =>
      subscriptionService.syncValue(tenantId),
  ) {}

  /** Mapeia o barbeiro (User público + profile) para o DTO de resposta. */
  private toBarberDto(barber: BarberWithProfile, globalRate: number) {
    return {
      id: barber.id,
      name: barber.name,
      email: barber.email,
      phone: barber.phone,
      isActive: barber.barber_profile?.is_active ?? false,
      commissionPercentage: barber.barber_profile?.default_commission_rate ?? globalRate,
      avatarUrl: barber.barber_profile?.avatar_url ?? null,
    };
  }

  async getAll(tenantId: string, filters: BarberFilterInput = {} as BarberFilterInput) {
    const [barbers, globalRate] = await Promise.all([
      this.repo.findMany(tenantId, {
        isActive: filters.isActive,
        search: filters.search,
        page: filters.page,
        limit: filters.limit,
      }),
      this.repo.getGlobalCommissionRate(tenantId),
    ]);
    return barbers.map((b) => this.toBarberDto(b, globalRate));
  }

  async getById(id: string, tenantId: string) {
    const [barber, globalRate] = await Promise.all([
      this.repo.findById(id, tenantId),
      this.repo.getGlobalCommissionRate(tenantId),
    ]);
    if (!barber) throw new AppError('Barbeiro não encontrado', 404);
    return this.toBarberDto(barber, globalRate);
  }

  /**
   * Estatísticas de desempenho de um barbeiro (painel do admin).
   * `estimatedCommission` é soma de produtos por-linha (price * rate/100), feita
   * em memória de propósito (agregados do Prisma não expressam isso; endpoint de
   * baixa frequência). Contagem é POR ITEM, como na versão original.
   */
  async getStats(barberUserId: string, tenantId: string, startDate?: string, endDate?: string) {
    const profile = await this.repo.getProfileForStats(barberUserId, tenantId);
    if (!profile) throw new AppError('Barbeiro não encontrado', 404);
    const profileRate = profile.commissionRate;

    const items = await this.repo.findStatItems(barberUserId, tenantId, startDate, endDate);

    let totalBookings = 0;
    let completedBookings = 0;
    let cancelledBookings = 0;
    let noShowBookings = 0;
    let totalRevenue = 0;
    let estimatedCommission = 0;

    for (const item of items) {
      totalBookings += 1;
      if (item.status === 'COMPLETED') {
        completedBookings += 1;
        const price = Number(item.price_charged ?? 0);
        const rate = Number(item.commission_rate_applied ?? profileRate ?? 0);
        totalRevenue += price;
        estimatedCommission += price * (rate / 100);
      } else if (item.status === 'CANCELLED') {
        cancelledBookings += 1;
      } else if (item.status === 'NO_SHOW') {
        noShowBookings += 1;
      }
    }

    return {
      totalBookings,
      completedBookings,
      cancelledBookings,
      noShowBookings,
      totalRevenue,
      commissionRate: Number(profileRate ?? 0),
      estimatedCommission,
    };
  }

  async create(tenantId: string, data: CreateBarberInput) {
    if (await this.repo.emailInUse(tenantId, data.email)) {
      throw new AppError('E-mail já está em uso', 409);
    }

    const passwordHash = await bcrypt.hash(data.password, BCRYPT_SALT_ROUNDS);

    // Fallback: sem comissão explícita, usa a global do tenant.
    let commissionRate = data.commissionPercentage;
    if (commissionRate === undefined) {
      commissionRate = await this.repo.getGlobalCommissionRate(tenantId);
    }

    const created = await this.repo.create({
      tenantId,
      name: data.fullName,
      email: data.email,
      phone: data.phone,
      passwordHash,
      commissionRate,
      avatarUrl: data.avatarUrl,
    });

    // A mensalidade é base + valor por profissional ativo. Sem esta sincronização
    // a barbearia cresce e continua pagando o valor antigo, em silêncio.
    await this.syncSubscription(tenantId);

    return this.toBarberDto(created, commissionRate ?? 0);
  }

  async update(id: string, tenantId: string, data: UpdateBarberInput) {
    const existing = await this.repo.findById(id, tenantId);
    if (!existing) throw new AppError('Barbeiro não encontrado', 404);

    if (data.email && data.email !== existing.email) {
      if (await this.repo.emailInUse(tenantId, data.email, id)) {
        throw new AppError('E-mail já está em uso', 409);
      }
    }

    const updated = await this.repo.update(id, tenantId, {
      name: data.fullName,
      email: data.email,
      phone: data.phone,
      passwordHash: data.password ? await bcrypt.hash(data.password, BCRYPT_SALT_ROUNDS) : undefined,
      isActive: data.isActive,
      commissionRate: data.commissionPercentage,
      avatarUrl: data.avatarUrl,
    });

    // Só ativar/desativar mexe na contagem — trocar nome ou avatar não deve
    // gastar uma chamada ao Asaas.
    if (data.isActive !== undefined) {
      await this.syncSubscription(tenantId);
    }

    return this.toBarberDto(updated, await this.repo.getGlobalCommissionRate(tenantId));
  }

  /**
   * Remove um barbeiro. Com histórico de agendamentos/comissões → soft-delete
   * (desativa), preservando relatórios. Sem histórico → hard-delete atômico.
   */
  async delete(id: string, tenantId: string): Promise<{ softDeleted: boolean }> {
    if (!(await this.exists(id, tenantId))) {
      throw new AppError('Barbeiro não encontrado', 404);
    }

    // O dono agora aparece entre os profissionais, então esta rota alcança a
    // conta DELE. Sem este desvio, um dono sem histórico cairia no `hardDelete`
    // — que apaga o User — e ele perderia o próprio acesso ao painel tentando
    // apenas parar de atender. Para o dono, remover é sempre só o perfil.
    if (await this.repo.isTenantAdmin(id, tenantId)) {
      return this.disableSelfAsBarber(id, tenantId);
    }

    const history = await this.repo.countHistory(id, tenantId);
    if (history > 0) {
      await this.repo.deactivate(id, tenantId);
      await this.syncSubscription(tenantId);
      return { softDeleted: true };
    }

    await this.repo.hardDelete(id);
    await this.syncSubscription(tenantId);
    return { softDeleted: false };
  }


  /**
   * O DONO passa a atender.
   *
   * Não cria usuário: pendura um perfil de barbeiro na conta que ele já tem. Se
   * virasse um segundo cadastro, ele teria dois logins e a agenda não saberia
   * qual é ele. O papel continua `TENANT_ADMIN` — perder isso custaria o painel.
   *
   * Não muda a mensalidade: o dono já paga a base da barbearia, e cobrar o
   * adicional por ele seria cobrar duas vezes pela mesma pessoa (ver
   * PERFIL_COBRAVEL). Ainda assim sincroniza a assinatura, porque este é um
   * ponto em que o quadro de profissionais muda e deixar a fatura fora de
   * sincronia por outro motivo qualquer sairia caro.
   */
  async enableSelfAsBarber(userId: string, tenantId: string, commissionRate?: number) {
    if (!(await this.repo.isTenantAdmin(userId, tenantId))) {
      throw new AppError('Apenas o dono da barbearia pode se cadastrar por aqui.', 403);
    }
    if (await this.exists(userId, tenantId)) {
      throw new AppError('Você já está cadastrado como profissional.', 409);
    }

    // Mesmo fallback do cadastro comum: sem taxa explícita, a global do tenant.
    const commission = commissionRate ?? (await this.repo.getGlobalCommissionRate(tenantId));

    const criado = await this.repo.createProfileFor({ userId, tenantId, commissionRate: commission });
    await this.syncSubscription(tenantId);

    return this.toBarberDto(criado, commission);
  }

  /**
   * O dono deixa de atender.
   *
   * Nunca apaga a conta — só o perfil. Com histórico vira desativação, pela
   * mesma razão que vale para qualquer profissional: relatório de comissão que
   * perde o dono do atendimento é relatório quebrado.
   */
  async disableSelfAsBarber(userId: string, tenantId: string): Promise<{ softDeleted: boolean }> {
    if (!(await this.exists(userId, tenantId))) {
      throw new AppError('Você não está cadastrado como profissional.', 404);
    }

    const history = await this.repo.countHistory(userId, tenantId);
    if (history > 0) {
      await this.repo.deactivate(userId, tenantId);
      await this.syncSubscription(tenantId);
      return { softDeleted: true };
    }

    await this.repo.deleteProfileOnly(userId, tenantId);
    await this.syncSubscription(tenantId);
    return { softDeleted: false };
  }

  private async exists(id: string, tenantId: string): Promise<boolean> {
    return (await this.repo.findById(id, tenantId)) !== null;
  }
}

export const barberService = new BarberService();
