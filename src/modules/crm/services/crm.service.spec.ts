import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CrmService } from './crm.service';
import {
  ICrmRepository,
  CrmClientRow,
  Paginated,
  UpdateClientData,
} from '../repositories/crm.repository';

class InMemoryCrmRepository implements ICrmRepository {
  clients: CrmClientRow[] = [];
  lastCall?: { skip: number; take: number };

  updated?: { clientId: string; data: UpdateClientData };
  telefonesDeOutros = new Set<string>();

  async listClients(_tenantId: string, skip: number, take: number): Promise<Paginated<CrmClientRow>> {
    this.lastCall = { skip, take };
    return { rows: this.clients.slice(skip, skip + take), total: this.clients.length };
  }

  async updateClient(_tenantId: string, clientId: string, data: UpdateClientData) {
    if (!this.clients.some((c) => c.id === clientId)) return false;
    this.updated = { clientId, data };
    return true;
  }

  async phoneTakenByOther(_tenantId: string, _clientId: string, phone: string) {
    return this.telefonesDeOutros.has(phone);
  }

  agendamentosPorCliente = new Map<string, number>();
  apagados: string[] = [];
  anonimizados: string[] = [];

  async countBookings(_tenantId: string, clientId: string) {
    return this.agendamentosPorCliente.get(clientId) ?? 0;
  }

  async deleteClient(_tenantId: string, clientId: string) {
    if (!this.clients.some((c) => c.id === clientId)) return false;
    this.clients = this.clients.filter((c) => c.id !== clientId);
    this.apagados.push(clientId);
    return true;
  }

  async anonymizeClient(_tenantId: string, clientId: string) {
    if (!this.clients.some((c) => c.id === clientId)) return false;
    this.anonimizados.push(clientId);
    return true;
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

  describe('updateClient', () => {
    beforeEach(() => {
      repo.clients = [makeClient({ id: 'c1' })];
    });

    it('grava nome, telefone e e-mail sem os espaços das pontas', async () => {
      await service.updateClient('t1', 'c1', {
        name: '  Ana Paula  ',
        phone: ' 11988887777 ',
        email: ' ana@x.com ',
      });
      expect(repo.updated?.data).toEqual({
        name: 'Ana Paula',
        phone: '11988887777',
        email: 'ana@x.com',
      });
    });

    it('campo vazio vira NULL, não string vazia', async () => {
      // Duas strings vazias colidiriam no índice @@unique([tenant_id, phone]);
      // dois NULLs convivem. É a diferença entre "sem telefone" e "telefone ''".
      await service.updateClient('t1', 'c1', { name: 'Ana', phone: '', email: '   ' });
      expect(repo.updated?.data.phone).toBeNull();
      expect(repo.updated?.data.email).toBeNull();
    });

    it('recusa telefone que já é de outro cliente (409, não 500 do banco)', async () => {
      repo.telefonesDeOutros.add('11977776666');
      await expect(
        service.updateClient('t1', 'c1', { name: 'Ana', phone: '11977776666', email: null }),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(repo.updated).toBeUndefined();
    });

    it('apagar o telefone não dispara a checagem de duplicidade', async () => {
      repo.telefonesDeOutros.add('');
      await expect(
        service.updateClient('t1', 'c1', { name: 'Ana', phone: '', email: null }),
      ).resolves.toMatchObject({ phone: null });
    });

    it('404 quando o id não existe neste tenant', async () => {
      await expect(
        service.updateClient('t1', 'fantasma', { name: 'Ana', phone: null, email: null }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  describe('deleteClient', () => {
    beforeEach(() => {
      repo.clients = [makeClient({ id: 'c1' })];
    });

    it('apaga de verdade o cliente que nunca teve agendamento', async () => {
      await expect(service.deleteClient('t1', 'c1')).resolves.toEqual({ anonymized: false });
      expect(repo.apagados).toEqual(['c1']);
      expect(repo.anonimizados).toEqual([]);
    });

    it('anonimiza (não apaga) quem já tem histórico', async () => {
      // Booking.client_id é ON DELETE SET NULL: apagar não quebraria o banco,
      // deixaria o atendimento órfão no relatório. Por isso a linha sobrevive.
      repo.agendamentosPorCliente.set('c1', 3);
      await expect(service.deleteClient('t1', 'c1')).resolves.toEqual({ anonymized: true });
      expect(repo.anonimizados).toEqual(['c1']);
      expect(repo.apagados).toEqual([]);
    });

    it('404 quando o id não existe neste tenant, sem apagar nada', async () => {
      await expect(service.deleteClient('t1', 'fantasma')).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(repo.apagados).toEqual([]);
      expect(repo.anonimizados).toEqual([]);
    });

    it('404 também quando o id existe mas só tem histórico (id de outro tenant)', async () => {
      repo.agendamentosPorCliente.set('fantasma', 5);
      await expect(service.deleteClient('t1', 'fantasma')).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(repo.anonimizados).toEqual([]);
    });
  });
});
