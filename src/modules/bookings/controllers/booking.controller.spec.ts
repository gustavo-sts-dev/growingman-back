import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BookingController } from './booking.controller';
import { bookingService } from '../services/booking.service';
import type { BusyInterval } from '../services/booking.service';

// LAN-B5: exercita getAvailability isolando a lógica de grade + duração + passado.
// Mantemos intervalsOverlap REAL (função pura, fonte comum com o create) e apenas
// stubamos os métodos do bookingService que tocam o banco.
vi.mock('../services/booking.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/booking.service')>();
  return {
    ...actual, // preserva intervalsOverlap e a classe
    bookingService: {
      getBarberProfileId: vi.fn(),
      // Rota pública resolve o tenant pelo barbeiro antes de abrir o contexto.
      getTenantIdByBarber: vi.fn(),
      getServiceDuration: vi.fn(),
      // A grade agora soma a duração de TODOS os serviços escolhidos.
      getServicesDuration: vi.fn(),
      getBusyIntervals: vi.fn(),
      getBusinessHoursByBarber: vi.fn(),
    },
  };
});

// Controla "hoje"/"agora" para tornar o filtro de horário passado determinístico.
vi.mock('../../../shared/utils/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/utils/timezone')>();
  return {
    ...actual,
    // Um dia diferente do pedido nos testes → nunca é "hoje" (sem filtro de passado),
    // exceto no teste específico de passado, que sobrescreve estes mocks.
    getBrazilianYMD: vi.fn(() => '2000-01-01'),
    getBrazilianTimeParts: vi.fn(() => ({ hours: 0, minutes: 0 })),
  };
});

const mockedService = vi.mocked(bookingService, true);
import * as tz from '../../../shared/utils/timezone';
const mockedTz = vi.mocked(tz, true);

function makeReq(query: any) {
  return { query, user: undefined } as any;
}

function makeReply() {
  const reply: any = {
    payload: undefined,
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

const BARBER_USER_ID = 'barber-user-id';
const BARBER_PROFILE_ID = 'barber-profile-id';
const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2026-02-03';

// Grade completa esperada (08:00–17:30, 30min, pausa 12:00).
const FULL_GRID = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30'];

const hhmmToMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

describe('BookingController.getAvailability', () => {
  let controller: BookingController;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new BookingController();
    mockedTz.getBrazilianYMD.mockReturnValue('2000-01-01');
    mockedTz.getBrazilianTimeParts.mockReturnValue({ hours: 0, minutes: 0 });
    mockedService.getTenantIdByBarber.mockResolvedValue(TENANT_ID);
    mockedService.getBarberProfileId.mockResolvedValue(BARBER_PROFILE_ID);
    mockedService.getServicesDuration.mockResolvedValue(30);
    mockedService.getBusyIntervals.mockResolvedValue([]);
    // null → o controller usa DEFAULT_BUSINESS_HOURS, que reproduz o FULL_GRID
    // (mesma grade histórica). Exercita também o caminho de fallback público.
    mockedService.getBusinessHoursByBarber.mockResolvedValue(null);
  });

  it('returns the full grid when nothing is busy', async () => {
    const reply = makeReply();
    await controller.getAvailability(
      makeReq({ barberId: BARBER_USER_ID, date: DATE, serviceId: 'svc' }),
      reply,
    );
    expect(reply.payload.availableSlots).toEqual(FULL_GRID);
  });

  it('returns no slots when the barber cannot be resolved', async () => {
    mockedService.getBarberProfileId.mockResolvedValue(null);
    const reply = makeReply();
    await controller.getAvailability(
      makeReq({ barberId: 'unknown', date: DATE, serviceId: 'svc' }),
      reply,
    );
    expect(reply.payload.availableSlots).toEqual([]);
    // Nem consulta a agenda se não há barbeiro válido.
    expect(mockedService.getBusyIntervals).not.toHaveBeenCalled();
  });

  it('removes a slot that exactly overlaps an existing booking', async () => {
    const busy: BusyInterval[] = [
      { startMin: hhmmToMin('14:00'), endMin: hhmmToMin('14:30'), source: 'BOOKING', label: 'X' },
    ];
    mockedService.getBusyIntervals.mockResolvedValue(busy);

    const reply = makeReply();
    await controller.getAvailability(
      makeReq({ barberId: BARBER_USER_ID, date: DATE, serviceId: 'svc' }),
      reply,
    );
    expect(reply.payload.availableSlots).not.toContain('14:00');
    // Slots adjacentes de 30min continuam disponíveis.
    expect(reply.payload.availableSlots).toContain('13:30');
    expect(reply.payload.availableSlots).toContain('14:30');
  });

  // LAN-B5 (bug corrigido): a DURAÇÃO importa. Serviço de 60min às 13:30 terminaria
  // 14:30 e invadiria um booking existente 14:00–14:30 → 13:30 fica INDISPONÍVEL,
  // mesmo o INÍCIO (13:30) não coincidindo com nenhum booking. Antes só o início era
  // comparado, então 13:30 aparecia como livre (double-booking).
  it('marks a slot unavailable when the service duration would overlap a later booking', async () => {
    mockedService.getServicesDuration.mockResolvedValue(60); // serviço de 1h
    const busy: BusyInterval[] = [
      { startMin: hhmmToMin('14:00'), endMin: hhmmToMin('14:30'), source: 'BOOKING', label: 'X' },
    ];
    mockedService.getBusyIntervals.mockResolvedValue(busy);

    const reply = makeReply();
    await controller.getAvailability(
      makeReq({ barberId: BARBER_USER_ID, date: DATE, serviceId: 'svc' }),
      reply,
    );

    // 13:30 (13:30–14:30 com 60min) invade o booking das 14:00 → indisponível.
    expect(reply.payload.availableSlots).not.toContain('13:30');
    // 14:00 (14:00–15:00) começa dentro do booking → indisponível.
    expect(reply.payload.availableSlots).not.toContain('14:00');
    // 14:30 (14:30–15:30) encosta no fim do booking (14:30) mas NÃO sobrepõe
    // (intervalo com fim exclusivo) → disponível.
    expect(reply.payload.availableSlots).toContain('14:30');
    // 13:00 (13:00–14:00) encosta no início do booking mas NÃO sobrepõe → disponível.
    expect(reply.payload.availableSlots).toContain('13:00');
    // 15:00 (15:00–16:00) está bem depois → disponível.
    expect(reply.payload.availableSlots).toContain('15:00');
  });

  it('removes slots overlapping a blocked interval', async () => {
    const busy: BusyInterval[] = [
      { startMin: hhmmToMin('09:00'), endMin: hhmmToMin('10:00'), source: 'BLOCK', label: 'Almoço' },
    ];
    mockedService.getBusyIntervals.mockResolvedValue(busy);

    const reply = makeReply();
    await controller.getAvailability(
      makeReq({ barberId: BARBER_USER_ID, date: DATE, serviceId: 'svc' }),
      reply,
    );
    expect(reply.payload.availableSlots).not.toContain('09:00');
    expect(reply.payload.availableSlots).not.toContain('09:30');
    expect(reply.payload.availableSlots).toContain('08:30'); // 08:30–09:00 encosta, não invade
    expect(reply.payload.availableSlots).toContain('10:00');
  });

  it('filters out past slots when the requested date is today', async () => {
    // Força "hoje" == a data pedida e "agora" == 10:00 BR.
    mockedTz.getBrazilianYMD.mockReturnValue(DATE);
    mockedTz.getBrazilianTimeParts.mockReturnValue({ hours: 10, minutes: 0 });

    const reply = makeReply();
    await controller.getAvailability(
      makeReq({ barberId: BARBER_USER_ID, date: DATE, serviceId: 'svc' }),
      reply,
    );

    // Tudo <= 10:00 sai; o primeiro slot futuro é 10:30.
    expect(reply.payload.availableSlots).not.toContain('09:30');
    expect(reply.payload.availableSlots).not.toContain('10:00');
    expect(reply.payload.availableSlots[0]).toBe('10:30');
  });

  it('uses default 30min duration when serviceId is "any" (dashboard)', async () => {
    // getServiceDuration devolve 30 quando o serviço não existe (ex.: 'any').
    mockedService.getServicesDuration.mockResolvedValue(30);
    const reply = makeReply();
    await controller.getAvailability(
      makeReq({ barberId: BARBER_USER_ID, date: DATE, serviceId: 'any' }),
      reply,
    );
    // A sentinela do painel agora chega dentro de um array: a grade passou a
    // somar a duração de todos os serviços escolhidos.
    // Rota pública agora resolve o tenant pelo barbeiro: a duração é consultada
    // DENTRO do tenant, não mais globalmente (antes ia `undefined`).
    expect(mockedService.getServicesDuration).toHaveBeenCalledWith(['any'], TENANT_ID);
    expect(reply.payload.availableSlots).toEqual(FULL_GRID);
  });
});
