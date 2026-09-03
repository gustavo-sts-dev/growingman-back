import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BookingController } from './booking.controller';
import { bookingService } from '../services/booking.service';
import * as resolveTenant from '../../../shared/utils/resolve-tenant';

// O encaixe atravessa a checagem de conflito. Quem pode pedi-lo é, portanto,
// uma questão de segurança: a rota POST /bookings é PÚBLICA (sem
// app.authenticate), então `encaixe: true` num curl qualquer não pode virar
// permissão de marcar em cima de um horário ocupado.
vi.mock('../services/booking.service', () => ({
  bookingService: { create: vi.fn().mockResolvedValue({ id: 'b1' }) },
  intervalsOverlap: vi.fn(),
}));

vi.mock('../../../shared/utils/resolve-tenant', () => ({
  resolveOptionalTenantId: vi.fn(() => 'tenant-1'),
  verifiedSessionPayload: vi.fn(),
}));

const mockedService = vi.mocked(bookingService, true);
const mockedResolve = vi.mocked(resolveTenant, true);

function makeReply() {
  const reply: any = { code: vi.fn(() => reply), send: vi.fn(() => reply) };
  return reply;
}

const body = { barberId: 'b', serviceIds: ['s'], date: '2026-02-03', time: '14:00' };

describe('BookingController.create — quem pode encaixar', () => {
  const controller = new BookingController();

  beforeEach(() => vi.clearAllMocks());

  const opcoesDaChamada = () => mockedService.create.mock.calls[0][2];

  it('página pública: encaixe:true no corpo NÃO libera a sobreposição', async () => {
    mockedResolve.verifiedSessionPayload.mockReturnValue(null);

    await controller.create({ body: { ...body, encaixe: true } } as any, makeReply());

    expect(opcoesDaChamada()).toMatchObject({ allowOverlap: false, allowPast: false });
  });

  it('painel com sessão válida e encaixe:true libera', async () => {
    mockedResolve.verifiedSessionPayload.mockReturnValue({ tenantId: 'tenant-1' } as any);

    await controller.create({ body: { ...body, encaixe: true } } as any, makeReply());

    expect(opcoesDaChamada()).toMatchObject({ allowOverlap: true, allowPast: true });
  });

  it('painel sem pedir encaixe continua sujeito ao conflito', async () => {
    mockedResolve.verifiedSessionPayload.mockReturnValue({ tenantId: 'tenant-1' } as any);

    await controller.create({ body } as any, makeReply());

    expect(opcoesDaChamada()).toMatchObject({ allowOverlap: false, allowPast: false });
  });

  it('só o painel dispensa o telefone', async () => {
    mockedResolve.verifiedSessionPayload.mockReturnValue({ tenantId: 'tenant-1' } as any);
    await controller.create({ body } as any, makeReply());
    expect(opcoesDaChamada()).toMatchObject({ requirePhone: false });
  });

  it('página pública continua exigindo telefone', async () => {
    mockedResolve.verifiedSessionPayload.mockReturnValue(null);
    await controller.create({ body } as any, makeReply());
    expect(opcoesDaChamada()).toMatchObject({ requirePhone: true });
  });

  it('valor que não é o booleano true não conta como encaixe', async () => {
    mockedResolve.verifiedSessionPayload.mockReturnValue({ tenantId: 'tenant-1' } as any);

    await controller.create({ body: { ...body, encaixe: 'sim' } } as any, makeReply());

    expect(opcoesDaChamada()).toMatchObject({ allowOverlap: false, allowPast: false });
  });
});
