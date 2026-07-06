import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CrmService } from './crm.service';
import { ICrmRepository, CrmClientRow, Paginated } from '../repositories/crm.repository';

class InMemoryCrmRepository implements ICrmRepository {
  clients: CrmClientRow[] = [];
  lastCall?: { skip: number; take: number };

  async listClients(_tenantId: string, skip: number, take: number): Promise<Paginated<CrmClientRow>> {
    this.lastCall = { skip, take };
    return { rows: this.clients.slice(skip, skip + take), total: this.clients.length };
  }
}

function makeClient(over: Partial<CrmClientRow> = {}): CrmClientRow {
  return {
    id: 'c1',
    name: 'Cliente',
    phone: '11999999999',
    email: null,
    fidelity_points: 0,
    no_show_count: 0,
    created_at: new Date('2026-01-01T12:00:00Z'),
    lastVisit: null,
    ...over,
  };
}

describe('CrmService (repositório em memória — sem Prisma)', () => {
  let repo: InMemoryCrmRepository;
  let service: CrmService;

  beforeEach(() => {
    repo = new InMemoryCrmRepository();
    service = new CrmService(repo);
    // Congela "agora" para tornar days_absent determinístico.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-11T12:00:00Z'));
  });

  afterEach(() => vi.useRealTimers());

  it('clampa o limit ao máximo (200) e calcula skip corretamente', async () => {
    await service.listClients('t1', { page: 3, limit: 999 });
    expect(repo.lastCall).toEqual({ skip: 400, take: 200 }); // (3-1)*200
  });

  it('usa defaults (page 1, limit 50) quando não informados', async () => {
    await service.listClients('t1');
    expect(repo.lastCall).toEqual({ skip: 0, take: 50 });
  });

  it('days_absent a partir da ÚLTIMA VISITA quando existe', async () => {
    repo.clients = [makeClient({ lastVisit: new Date('2026-01-01T12:00:00Z') })];
    const { clients } = await service.listClients('t1');
    expect(clients[0].days_absent).toBe(10); // 10 dias entre 01/01 e 11/01
    expect(clients[0].last_visit).toEqual(new Date('2026-01-01T12:00:00Z'));
  });

  it('days_absent cai na data de CADASTRO quando nunca houve visita', async () => {
    repo.clients = [makeClient({ lastVisit: null, created_at: new Date('2026-01-06T12:00:00Z') })];
    const { clients } = await service.listClients('t1');
    expect(clients[0].days_absent).toBe(5);
    expect(clients[0].last_visit).toBeNull();
  });

  it('devolve metadados de paginação corretos', async () => {
    repo.clients = Array.from({ length: 120 }, (_, i) => makeClient({ id: `c${i}` }));
    const { pagination } = await service.listClients('t1', { page: 2, limit: 50 });
    expect(pagination).toEqual({ page: 2, limit: 50, total: 120, totalPages: 3 });
  });
});
