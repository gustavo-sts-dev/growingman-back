import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BookingController } from './booking.controller';
import { bookingService } from '../services/booking.service';
import { AppError } from '../../../shared/errors/AppError';

vi.mock('../services/booking.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/booking.service')>();
  return {
    ...actual,
    bookingService: {
      getById: vi.fn(),
      getAll: vi.fn(),
    },
  };
});

const mockedService = vi.mocked(bookingService, true);

const TENANT_MEU = '11111111-1111-4111-8111-111111111111';
const TENANT_ALHEIO = '22222222-2222-4222-8222-222222222222';

function makeReq(overrides: Record<string, unknown>) {
  return { params: {}, query: {}, ...overrides } as any;
}

function makeReply() {
  const reply: any = {
    payload: undefined,
    headers: {} as Record<string, string>,
    header: vi.fn(function (this: any, k: string, v: string) {
      this.headers[k] = v;
      return this;
    }),
    send: vi.fn(function (this: any, p: any) {
      this.payload = p;
      return this;
    }),
    code: vi.fn(function (this: any) {
      return this;
    }),
  };
  return reply;
}

/**
 * Isolamento entre barbearias é O invariante deste SaaS: um agendamento contém
 * nome e telefone do cliente. Estes testes travam o contrato de que o tenant sai
 * SEMPRE do token — nunca de algo que o cliente escolhe.
 */
describe('BookingController — isolamento entre barbearias', () => {
  let controller: BookingController;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new BookingController();
  });

  describe('getById', () => {
    it('ignora ?tenantId= e usa o tenant do token', async () => {
      // REGRESSÃO: o controller tinha `req.user?.tenantId || req.query.tenantId`.
      // O guard da rota tornava o fallback inalcançável hoje, mas bastava alguém
      // tornar a rota pública para virar leitura de dados de outra barbearia.
      mockedService.getById.mockResolvedValue({ id: 'b1' } as any);
      const req = makeReq({
        params: { bookingId: 'b1' },
        query: { tenantId: TENANT_ALHEIO },
        user: { tenantId: TENANT_MEU, role: 'TENANT_ADMIN', sub: 'u1' },
      });

      await controller.getById(req, makeReply());

      expect(mockedService.getById).toHaveBeenCalledWith('b1', TENANT_MEU);
    });

    it('sem sessão, falha com 400 em vez de aceitar o tenantId da query', async () => {
      const req = makeReq({
        params: { bookingId: 'b1' },
        query: { tenantId: TENANT_ALHEIO },
        user: undefined,
      });

      await expect(controller.getById(req, makeReply())).rejects.toBeInstanceOf(AppError);
      expect(mockedService.getById).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    beforeEach(() => {
      mockedService.getAll.mockResolvedValue({
        bookings: [],
        pagination: { total: 0, totalPages: 0, page: 1, limit: 20 },
      } as any);
    });

    it('ignora ?tenantId= e lista apenas a barbearia do token', async () => {
      const req = makeReq({
        query: { tenantId: TENANT_ALHEIO },
        user: { tenantId: TENANT_MEU, role: 'TENANT_ADMIN', sub: 'u1' },
      });

      await controller.list(req, makeReply());

      expect(mockedService.getAll).toHaveBeenCalledWith(TENANT_MEU, expect.anything());
    });

    it('sem sessão, falha com 400 em vez de aceitar o tenantId da query', async () => {
      const req = makeReq({ query: { tenantId: TENANT_ALHEIO }, user: undefined });

      await expect(controller.list(req, makeReply())).rejects.toBeInstanceOf(AppError);
      expect(mockedService.getAll).not.toHaveBeenCalled();
    });

    it('BARBER não consegue ver a agenda de outro barbeiro forçando ?barberId=', async () => {
      // Contenção de privilégio dentro da MESMA barbearia: o filtro enviado é
      // sobrescrito pelo id de quem está logado.
      const req = makeReq({
        query: { barberId: 'barbeiro-alheio' },
        user: { tenantId: TENANT_MEU, role: 'BARBER', sub: 'barbeiro-logado' },
      });

      await controller.list(req, makeReply());

      expect(mockedService.getAll).toHaveBeenCalledWith(
        TENANT_MEU,
        expect.objectContaining({ barberId: 'barbeiro-logado' }),
      );
    });

    it('TENANT_ADMIN mantém o filtro de barbeiro que escolheu', async () => {
      // Contraprova: a sobrescrita acima vale só para BARBER, senão o painel do
      // dono perderia o filtro por profissional.
      const req = makeReq({
        query: { barberId: 'barbeiro-x' },
        user: { tenantId: TENANT_MEU, role: 'TENANT_ADMIN', sub: 'u1' },
      });

      await controller.list(req, makeReply());

      expect(mockedService.getAll).toHaveBeenCalledWith(
        TENANT_MEU,
        expect.objectContaining({ barberId: 'barbeiro-x' }),
      );
    });
  });
});
