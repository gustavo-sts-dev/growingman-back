import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BookingService } from "./booking.service";
import { AppError } from "../../../shared/errors/AppError";
import { prisma } from "../../../shared/plugins/prisma";
import { blockedSlotRepository } from "../repositories/blocked-slot.repository";
import { mercadoPagoService } from "../../payments/services/mercadopago.service";
import { checkoutService } from "./checkout.service";
import * as reminderJob from "../jobs/booking-reminder.job";

// Mock do Prisma (client estendido usado pelo service)
// LAN-C2: create agora roda o recheck de conflito + booking.create dentro de
// prisma.$transaction(cb). O mock executa o callback passando o PRÓPRIO mock como `tx`,
// de modo que tx.bookingItem/tx.booking reutilizam os mesmos stubs (mesmo padrão do
// checkout.service.spec). Isso também permite asseverar que a transação foi usada.
vi.mock("../../../shared/plugins/prisma", () => {
  const prismaMock: any = {
    catalogItem: {
      findFirst: vi.fn(),
      // findServicesByIds: o create passou a buscar N serviços de uma vez.
      findMany: vi.fn(),
      // Baixa de estoque de produto (feita no checkout, nunca aqui).
      update: vi.fn(),
    },
    user: {
      findFirst: vi.fn(),
      create: vi.fn(),
      // LAN-C5: updateStatus incrementa no_show_count do cliente no NO_SHOW.
      update: vi.fn(),
    },
    bookingItem: {
      // LAN-B5: getBusyIntervals usa findMany (bookings do dia); create faz o recheck.
      findMany: vi.fn(),
    },
    booking: {
      create: vi.fn(),
      // LAN-C5: updateStatus lê (findFirst) e grava (update) o status.
      findFirst: vi.fn(),
      update: vi.fn(),
      // Exclusão de cancelado (deleteCancelled).
      deleteMany: vi.fn(),
    },
    tenant: {
      findUnique: vi.fn(),
    },
    payment: {
      create: vi.fn(),
    },
    $transaction: vi.fn((cb: any) => cb(prismaMock)),
  };
  return { prisma: prismaMock };
});

// Mock do repositório de bloqueios (usado no create para rejeitar horários bloqueados)
vi.mock("../repositories/blocked-slot.repository", () => ({
  blockedSlotRepository: {
    findByBarberAndDate: vi.fn(),
  },
}));

// Mock do gateway Mercado Pago (pagamento PIX do cliente — LAN-A5).
vi.mock("../../payments/services/mercadopago.service", () => ({
  mercadoPagoService: {
    createPixPayment: vi.fn(),
  },
}));

const mockedPrisma = vi.mocked(prisma, true);
const mockedBlockedSlotRepository = vi.mocked(blockedSlotRepository, true);
const mockedMercadoPago = vi.mocked(mercadoPagoService, true);

const TENANT_ID = "tenant-1";

const validData = {
  serviceId: "service-id",
  barberId: "barber-id",
  customerName: "Customer Name",
  customerPhone: "11999999999",
  date: "2026-02-03",
  time: "14:00",
};

const mockService = {
  id: "service-id",
  tenant_id: TENANT_ID,
  type: "SERVICE",
  name: "Corte",
  base_price: 50,
  duration_minutes: 30,
};

const mockBarber = {
  id: "barber-id",
  tenant_id: TENANT_ID,
  role: "BARBER",
  name: "Barber Name",
  barber_profile: {
    id: "barber-profile-id",
    default_commission_rate: 50,
  },
};

// Constrói um bookingItem no formato que getBusyIntervals espera (booking com
// start_time/end_time como instantes BR + client). As horas são interpretadas no fuso
// da barbearia (America/Sao_Paulo, -03:00), coerente com o restante do módulo.
function bookingItemAt(
  startHHmm: string,
  endHHmm: string,
  clientName = "Other Client",
) {
  return {
    id: `item-${startHHmm}`,
    booking: {
      start_time: new Date(`${validData.date}T${startHHmm}:00.000-03:00`),
      end_time: new Date(`${validData.date}T${endHHmm}:00.000-03:00`),
      client: { name: clientName },
    },
  };
}

describe("BookingService", () => {
  let bookingService: BookingService;

  beforeEach(() => {
    vi.clearAllMocks();
    // SEC: create() agora recusa agendamento no passado. As fixtures usam a data
    // fixa 2026-02-03 (para asserts de instante absoluto). Congela "agora" no
    // início desse dia BR, ANTES do horário 14:00 das fixtures, para que os
    // slots do teste caiam no futuro relativo ao relógio congelado.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-03T00:05:00.000-03:00"));
    bookingService = new BookingService();
    // Por padrão, nenhum bloqueio na agenda (testes que precisam sobrescrevem).
    mockedBlockedSlotRepository.findByBarberAndDate.mockResolvedValue(
      [] as any,
    );
    // Por padrão, agenda vazia de bookings (getBusyIntervals via findMany).
    mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
    // $transaction reexecuta o callback com o próprio mock como tx (vi.clearAllMocks
    // limpa a implementação definida no factory, então reponta aqui).
    (mockedPrisma.$transaction as any).mockImplementation((cb: any) =>
      cb(mockedPrisma),
    );
  });

  afterEach(() => {
    // Restaura o relógio real: os testes de availability usam offsets relativos a
    // Date.now() e não devem herdar o tempo congelado dos testes de create.
    vi.useRealTimers();
  });

  describe("create", () => {
    it("should create a booking successfully when there is no conflict", async () => {
      const mockCustomer = {
        id: "customer-id",
        tenant_id: TENANT_ID,
        role: "CLIENT",
        name: validData.customerName,
        phone: validData.customerPhone,
        email: null,
      };

      const mockCreatedBooking = {
        id: "booking-id",
        tenant_id: TENANT_ID,
        client_id: mockCustomer.id,
        status: "PENDING_PAYMENT",
        client: mockCustomer,
        items: [],
      };

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        // 1ª chamada: busca do barbeiro
        .mockResolvedValueOnce(mockBarber as any)
        // 2ª chamada: busca do cliente (não existe ainda)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue(mockCustomer as any);
      // Sem conflito de horário
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      mockedPrisma.booking.create.mockResolvedValue(mockCreatedBooking as any);

      const result = await bookingService.create(TENANT_ID, validData as any);

      expect(result).toEqual({ booking: mockCreatedBooking, payment: null });
      expect(mockedPrisma.booking.create).toHaveBeenCalledTimes(1);
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Janela de antecedência. O relógio está congelado em 2026-02-03 (ver
    // beforeEach), então o último dia aceito é 2026-02-08 (+5).
    // ─────────────────────────────────────────────────────────────────────────
    describe("janela de MAX_ADVANCE_DAYS", () => {
      /** Mocks do caminho feliz até o booking.create. */
      function mockCaminhoFeliz() {
        mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
        mockedPrisma.user.findFirst
          .mockResolvedValueOnce(mockBarber as any)
          .mockResolvedValueOnce(null as any);
        mockedPrisma.user.create.mockResolvedValue({ id: "customer-id" } as any);
        mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
        mockedPrisma.booking.create.mockResolvedValue({
          id: "booking-id",
          client: {},
          items: [],
        } as any);
      }

      /** Só o necessário para chegar até a checagem da janela. */
      function mockAteAChecagem() {
        mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
        mockedPrisma.user.findFirst
          .mockResolvedValueOnce(mockBarber as any)
          .mockResolvedValueOnce(null as any);
      }

      it("aceita o último dia da janela (hoje + 5)", async () => {
        mockCaminhoFeliz();

        await expect(
          bookingService.create(TENANT_ID, { ...validData, date: "2026-02-08" } as any),
        ).resolves.toBeDefined();
      });

      it("recusa o dia seguinte ao limite (hoje + 6)", async () => {
        mockAteAChecagem();

        await expect(
          bookingService.create(TENANT_ID, { ...validData, date: "2026-02-09" } as any),
        ).rejects.toThrow(AppError);
        expect(mockedPrisma.booking.create).not.toHaveBeenCalled();
      });

      it("recusa data muito distante", async () => {
        mockAteAChecagem();

        await expect(
          bookingService.create(TENANT_ID, { ...validData, date: "2027-06-15" } as any),
        ).rejects.toThrow(/5 dias/);
      });

      it("o painel agenda além da janela quando dispensa o limite", async () => {
        // A recepção marca pela data que está navegando na agenda; limitar isso
        // quebraria o uso normal do dono da barbearia.
        mockCaminhoFeliz();

        await expect(
          bookingService.create(
            TENANT_ID,
            { ...validData, date: "2026-03-20" } as any,
            { enforceAdvanceLimit: false },
          ),
        ).resolves.toBeDefined();
      });

      it("sem opção explícita o limite VALE (fail-closed)", async () => {
        // Se o padrão fosse "não aplicar", qualquer chamador novo perderia a
        // proteção só por esquecer de passar a opção.
        mockAteAChecagem();

        await expect(
          bookingService.create(TENANT_ID, { ...validData, date: "2026-03-20" } as any),
        ).rejects.toThrow(AppError);
      });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // LGPD: o cadastro nascido de um agendamento NÃO carimba consentimento.
    //
    // O campo recebia `new Date()` em toda criação de usuário, registrando um
    // consentimento que ninguém deu — e campo preenchido é prova documental de
    // algo que não aconteceu, o que é pior do que a lacuna.
    //
    // A base legal do atendimento é execução de contrato (Art. 7º, V): dispensa
    // consentimento e, ao contrário dele, não é revogável isoladamente. Se fosse
    // consentimento, revogar derrubaria o próprio agendamento que o cliente pediu.
    // ─────────────────────────────────────────────────────────────────────────
    it("agenda o lembrete de WhatsApp para o horário criado", async () => {
      const agendar = vi
        .spyOn(reminderJob, "scheduleBookingReminder")
        .mockResolvedValue(undefined);

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue({ id: "customer-id" } as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      mockedPrisma.booking.create.mockResolvedValue({
        id: "booking-id",
        client: {},
        items: [],
      } as any);

      await bookingService.create(TENANT_ID, validData as any);

      expect(agendar).toHaveBeenCalledWith({
        bookingId: "booking-id",
        tenantId: TENANT_ID,
        // O mesmo instante gravado no agendamento — 14:00 no fuso da barbearia.
        startTime: new Date("2026-02-03T14:00:00.000-03:00"),
      });

      agendar.mockRestore();
    });

    it("não registra consentimento ao criar o cliente do agendamento", async () => {
      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue({ id: "customer-id" } as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      mockedPrisma.booking.create.mockResolvedValue({
        id: "booking-id",
        client: {},
        items: [],
      } as any);

      await bookingService.create(TENANT_ID, validData as any);

      const payload = (mockedPrisma.user.create as any).mock.calls[0][0];
      expect(payload.data).not.toHaveProperty("lgpd_consent_at");
      // Contraprova: o cadastro continua sendo criado, só sem o carimbo falso.
      expect(payload.data).toMatchObject({
        role: "CLIENT",
        name: validData.customerName,
        phone: validData.customerPhone,
      });
    });

    // LAN-C2: a criação do booking (recheck de conflito + booking.create) deve rodar
    // dentro de prisma.$transaction para reduzir a janela de corrida (double-booking).
    // Não é possível reproduzir a corrida real em unit test; asseveramos que a
    // atomicidade está em uso e que o create ocorre DENTRO da transação.
    it("should run the conflict recheck and booking.create inside a $transaction (LAN-C2)", async () => {
      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue({ id: "customer-id" } as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);

      // booking.create só é considerado válido se chamado enquanto a transação corre.
      let insideTransaction = false;
      (mockedPrisma.$transaction as any).mockImplementation(async (cb: any) => {
        insideTransaction = true;
        try {
          return await cb(mockedPrisma);
        } finally {
          insideTransaction = false;
        }
      });
      mockedPrisma.booking.create.mockImplementation((() => {
        expect(insideTransaction).toBe(true);
        return Promise.resolve({ id: "booking-id" });
      }) as any);

      await bookingService.create(TENANT_ID, validData as any);

      expect(mockedPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockedPrisma.booking.create).toHaveBeenCalledTimes(1);
      // getBusyIntervals roda ao menos 2x: pré-checagem + recheck dentro da transação.
      expect(
        mockedPrisma.bookingItem.findMany.mock.calls.length,
      ).toBeGreaterThanOrEqual(2);
    });

    it("should reuse an existing customer instead of creating a new one", async () => {
      const existingCustomer = {
        id: "existing-customer-id",
        tenant_id: TENANT_ID,
        role: "CLIENT",
        name: "Existing",
        phone: validData.customerPhone,
        email: null,
      };

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(existingCustomer as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      mockedPrisma.booking.create.mockResolvedValue({
        id: "booking-id",
      } as any);

      await bookingService.create(TENANT_ID, validData as any);

      expect(mockedPrisma.user.create).not.toHaveBeenCalled();
      expect(mockedPrisma.booking.create).toHaveBeenCalledTimes(1);
    });

    it("should throw AppError 404 when service is not found", async () => {
      mockedPrisma.catalogItem.findFirst.mockResolvedValue(null as any);

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toMatchObject({ statusCode: 404 });

      expect(mockedPrisma.booking.create).not.toHaveBeenCalled();
    });

    it("should throw AppError 404 when barber is not found", async () => {
      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst.mockResolvedValueOnce(null as any);

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toMatchObject({ statusCode: 404 });

      expect(mockedPrisma.booking.create).not.toHaveBeenCalled();
    });

    it("should throw AppError 404 when barber has no barber_profile", async () => {
      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst.mockResolvedValueOnce({
        ...mockBarber,
        barber_profile: null,
      } as any);

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it("should throw AppError 409 when the time slot is already occupied", async () => {
      // Booking existente 14:00–14:30 BR colide com o novo agendamento das 14:00.
      const conflicting = bookingItemAt("14:00", "14:30", "Other Client");

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      // findFirst é chamado para o barbeiro e depois para o cliente; o barbeiro
      // deve ser sempre resolvido, então usamos uma implementação por argumentos.
      mockedPrisma.user.findFirst.mockImplementation((args: any) => {
        // Quem é barbeiro passou a ser definido pelo PERFIL, não pelo papel de acesso
          // (o dono atende sem deixar de ser TENANT_ADMIN). Ver EH_BARBEIRO.
          if (args?.where?.barber_profile)
          return Promise.resolve(mockBarber) as any;
        return Promise.resolve(null) as any;
      });
      mockedPrisma.user.create.mockResolvedValue({
        id: "customer-id",
        name: validData.customerName,
      } as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([conflicting] as any);

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toMatchObject({ statusCode: 409 });

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toThrow(/já está ocupado/);

      expect(mockedPrisma.booking.create).not.toHaveBeenCalled();
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Encaixe. Sobrepor é o objetivo, não o acidente: o teste acima prova que
    // 409 continua sendo a resposta padrão, e estes provam que `allowOverlap`
    // é a única coisa que muda isso.
    // ─────────────────────────────────────────────────────────────────────────
    describe("encaixe (allowOverlap)", () => {
      const comAgendaOcupada = () => {
        mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
        mockedPrisma.user.findFirst.mockImplementation((args: any) => {
          // Quem é barbeiro passou a ser definido pelo PERFIL, não pelo papel de acesso
          // (o dono atende sem deixar de ser TENANT_ADMIN). Ver EH_BARBEIRO.
          if (args?.where?.barber_profile)
            return Promise.resolve(mockBarber) as any;
          return Promise.resolve(null) as any;
        });
        mockedPrisma.user.create.mockResolvedValue({
          id: "customer-id",
          name: validData.customerName,
        } as any);
        mockedPrisma.booking.create.mockResolvedValue({ id: "b1", items: [] } as any);
      };

      it("cria em cima de um horário JÁ OCUPADO", async () => {
        comAgendaOcupada();
        mockedPrisma.bookingItem.findMany.mockResolvedValue([
          bookingItemAt("14:00", "14:30", "Other Client"),
        ] as any);

        await expect(
          bookingService.create(TENANT_ID, validData as any, { allowOverlap: true }),
        ).resolves.toBeTruthy();
        expect(mockedPrisma.booking.create).toHaveBeenCalledTimes(1);
      });

      it("cria em cima de um horário BLOQUEADO (dono trabalhando no intervalo)", async () => {
        comAgendaOcupada();
        mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
        mockedBlockedSlotRepository.findByBarberAndDate.mockResolvedValue([
          { start_time: "14:00", end_time: "15:00", reason: "Almoço" },
        ] as any);

        await expect(
          bookingService.create(TENANT_ID, validData as any, { allowOverlap: true }),
        ).resolves.toBeTruthy();
      });

      it("sem a opção, o conflito VALE (fail-closed)", async () => {
        comAgendaOcupada();
        mockedPrisma.bookingItem.findMany.mockResolvedValue([
          bookingItemAt("14:00", "14:30", "Other Client"),
        ] as any);

        await expect(
          bookingService.create(TENANT_ID, validData as any),
        ).rejects.toMatchObject({ statusCode: 409 });
      });
    });

    describe("encaixe (allowPast)", () => {
      /**
       * Adianta o relógio para DEPOIS do horário da fixture (14:00). O mesmo
       * agendamento que é válido nos outros testes passa a estar no passado,
       * sem precisar mexer em data — o que evitaria também a janela de
       * antecedência e a checagem de dia fechado, e mudaria o que se testa.
       */
      const comAtendimentoJaComecado = () => {
        vi.setSystemTime(new Date("2026-02-03T15:00:00.000-03:00"));
        mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
        mockedPrisma.user.findFirst.mockImplementation((args: any) => {
          // Quem é barbeiro passou a ser definido pelo PERFIL, não pelo papel de acesso
          // (o dono atende sem deixar de ser TENANT_ADMIN). Ver EH_BARBEIRO.
          if (args?.where?.barber_profile)
            return Promise.resolve(mockBarber) as any;
          return Promise.resolve(null) as any;
        });
        mockedPrisma.user.create.mockResolvedValue({
          id: "customer-id",
          name: validData.customerName,
        } as any);
        mockedPrisma.booking.create.mockResolvedValue({ id: "b1", items: [] } as any);
      };

      it("cria em horário que JÁ PASSOU", async () => {
        comAtendimentoJaComecado();

        await expect(
          bookingService.create(TENANT_ID, validData as any, { allowPast: true }),
        ).resolves.toBeTruthy();
        expect(mockedPrisma.booking.create).toHaveBeenCalledTimes(1);
      });

      it("sem a opção, o passado é RECUSADO (fail-closed)", async () => {
        comAtendimentoJaComecado();

        await expect(
          bookingService.create(TENANT_ID, validData as any),
        ).rejects.toMatchObject({ statusCode: 400 });
        expect(mockedPrisma.booking.create).not.toHaveBeenCalled();
      });

      it("allowPast não afeta o conflito: encaixe no passado ainda respeita ocupação", async () => {
        comAtendimentoJaComecado();
        mockedPrisma.bookingItem.findMany.mockResolvedValue([
          bookingItemAt("14:00", "14:30", "Other Client"),
        ] as any);

        await expect(
          bookingService.create(TENANT_ID, validData as any, { allowPast: true }),
        ).rejects.toMatchObject({ statusCode: 409 });
      });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Cliente sem telefone (encaixe de balcão).
    // ─────────────────────────────────────────────────────────────────────────
    describe("cliente sem telefone", () => {
      const semTelefone = () => {
        const { customerPhone, ...resto } = validData as any;
        return resto;
      };

      it("a página pública CONTINUA exigindo telefone (fail-closed)", async () => {
        mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
        mockedPrisma.user.findFirst.mockResolvedValue(mockBarber as any);

        // Sem opções = sem sessão de painel. O telefone é a identidade do
        // cliente na página pública: lembrete, PIN e reconhecimento dependem dele.
        await expect(
          bookingService.create(TENANT_ID, semTelefone()),
        ).rejects.toMatchObject({ statusCode: 400 });
        expect(mockedPrisma.user.create).not.toHaveBeenCalled();
      });

      it("cria o cliente com phone NULL, não com string vazia", async () => {
        mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
        mockedPrisma.user.findFirst.mockImplementation((args: any) => {
          // Quem é barbeiro passou a ser definido pelo PERFIL, não pelo papel de acesso
          // (o dono atende sem deixar de ser TENANT_ADMIN). Ver EH_BARBEIRO.
          if (args?.where?.barber_profile)
            return Promise.resolve(mockBarber) as any;
          return Promise.resolve(null) as any;
        });
        mockedPrisma.user.create.mockResolvedValue({ id: "c1", name: "X" } as any);
        mockedPrisma.booking.create.mockResolvedValue({ id: "b1", items: [] } as any);

        await bookingService.create(TENANT_ID, semTelefone(), {
          requirePhone: false,
        });

        expect(mockedPrisma.user.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ phone: null }),
          }),
        );
      });

      it("não procura cliente existente quando não há telefone", async () => {
        // Buscar por telefone indefinido devolveria o primeiro sem telefone do
        // tenant — dois "João" de balcão viravam o mesmo cadastro.
        mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
        mockedPrisma.user.findFirst.mockImplementation((args: any) => {
          // Quem é barbeiro passou a ser definido pelo PERFIL, não pelo papel de acesso
          // (o dono atende sem deixar de ser TENANT_ADMIN). Ver EH_BARBEIRO.
          if (args?.where?.barber_profile)
            return Promise.resolve(mockBarber) as any;
          return Promise.resolve(null) as any;
        });
        mockedPrisma.user.create.mockResolvedValue({ id: "c1", name: "X" } as any);
        mockedPrisma.booking.create.mockResolvedValue({ id: "b1", items: [] } as any);

        await bookingService.create(TENANT_ID, semTelefone(), {
          requirePhone: false,
        });

        // A busca do BARBEIRO é a que pede `barber_profile`; qualquer outra
        // seria a busca de cliente que este teste garante não acontecer.
        const buscasDeCliente = mockedPrisma.user.findFirst.mock.calls.filter(
          ([args]: any) => !args?.where?.barber_profile,
        );
        expect(buscasDeCliente).toHaveLength(0);
      });
    });

    // V1-S6-0 / LAN-B5: sobreposição parcial. Existente 13:45–14:15 vs. novo 14:00–14:30.
    // A checagem unificada (getBusyIntervals + intervalsOverlap em minutos do dia BR)
    // detecta a sobreposição mesmo quando o existente COMEÇA antes do novo agendamento.
    it("should throw AppError 409 on partial overlap (existing 13:45-14:15 vs new 14:00)", async () => {
      const conflicting = bookingItemAt("13:45", "14:15", "Other Client");

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue({
        id: "customer-id",
        name: validData.customerName,
      } as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([conflicting] as any);

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toMatchObject({ statusCode: 409 });

      // A busca de bookings do dia filtra pelo perfil do barbeiro e por status
      // agendável (fora CANCELLED/NO_SHOW). LAN-A3: horários no fuso BR.
      const whereArg: any =
        mockedPrisma.bookingItem.findMany.mock.calls[0]?.[0]?.where;
      expect(whereArg.barber_profile_id).toBe(mockBarber.barber_profile.id);
      expect(whereArg.booking.status).toEqual({
        notIn: ["CANCELLED", "NO_SHOW"],
      });
      expect(mockedPrisma.booking.create).not.toHaveBeenCalled();
    });

    // LAN-B5: existente que NÃO sobrepõe (15:00–15:30 vs novo 14:00–14:30) deve passar.
    // Garante que getBusyIntervals não gera falso-positivo de conflito.
    it("should create the booking when an existing booking does not overlap", async () => {
      const nonOverlapping = bookingItemAt("15:00", "15:30", "Other Client");

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue({
        id: "customer-id",
        name: validData.customerName,
      } as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([
        nonOverlapping,
      ] as any);
      mockedPrisma.booking.create.mockResolvedValue({
        id: "booking-id",
      } as any);

      await bookingService.create(TENANT_ID, validData as any);

      expect(mockedPrisma.booking.create).toHaveBeenCalledTimes(1);
    });

    // V1-S6-1: agendamento sobre um blocked slot deve retornar 409.
    it("should throw AppError 409 when the time slot is blocked", async () => {
      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue({
        id: "customer-id",
        name: validData.customerName,
      } as any);
      // Sem conflito de booking existente.
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      // Bloqueio 13:45–14:15 cobre o agendamento das 14:00.
      mockedBlockedSlotRepository.findByBarberAndDate.mockResolvedValue([
        {
          id: "block-1",
          start_time: "13:45",
          end_time: "14:15",
          reason: "Almoço",
        },
      ] as any);

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toMatchObject({ statusCode: 409 });

      await expect(
        bookingService.create(TENANT_ID, validData as any),
      ).rejects.toThrow(/bloqueado/);

      // Consulta pelo id do BarberProfile (não pelo user id).
      expect(
        mockedBlockedSlotRepository.findByBarberAndDate,
      ).toHaveBeenCalledWith(mockBarber.barber_profile.id, expect.any(Date));
      expect(mockedPrisma.booking.create).not.toHaveBeenCalled();
    });

    // V1-S6-1: bloqueio existente mas fora da janela do agendamento → passa.
    it("should create the booking when a blocked slot does not overlap", async () => {
      const mockCustomer = {
        id: "customer-id",
        tenant_id: TENANT_ID,
        role: "CLIENT",
        name: validData.customerName,
        phone: validData.customerPhone,
        email: null,
      };
      const mockCreatedBooking = {
        id: "booking-id",
        tenant_id: TENANT_ID,
        client_id: mockCustomer.id,
        status: "PENDING_PAYMENT",
        client: mockCustomer,
        items: [],
      };

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue(mockCustomer as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      // Bloqueio 15:00–16:00 não colide com o agendamento 14:00–14:30.
      mockedBlockedSlotRepository.findByBarberAndDate.mockResolvedValue([
        {
          id: "block-2",
          start_time: "15:00",
          end_time: "16:00",
          reason: null,
        },
      ] as any);
      mockedPrisma.booking.create.mockResolvedValue(mockCreatedBooking as any);

      const result = await bookingService.create(TENANT_ID, validData as any);

      expect(result).toEqual({ booking: mockCreatedBooking, payment: null });
      expect(mockedPrisma.booking.create).toHaveBeenCalledTimes(1);
    });

    // LAN-A3 (trava de fuso): agendar às 14:00 deve gravar um start_time cujo horário
    // NO fuso da barbearia (America/Sao_Paulo) é 14:00 — e não 11:00, como acontecia
    // quando a data+hora era interpretada como UTC. Verificamos o instante persistido
    // relendo-o no fuso BR via Intl (independe do fuso do servidor de teste).
    it("should persist start_time at 14:00 in the barbershop timezone (not shifted to 11:00)", async () => {
      const mockCustomer = {
        id: "customer-id",
        tenant_id: TENANT_ID,
        role: "CLIENT",
        name: validData.customerName,
        phone: validData.customerPhone,
        email: null,
      };

      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(null as any);
      mockedPrisma.user.create.mockResolvedValue(mockCustomer as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      mockedPrisma.booking.create.mockResolvedValue({
        id: "booking-id",
      } as any);

      await bookingService.create(TENANT_ID, validData as any);

      const createArg: any = mockedPrisma.booking.create.mock.calls[0]?.[0];
      const startTime: Date = createArg.data.start_time;
      const endTime: Date = createArg.data.end_time;

      // 14:00 BR == 17:00Z (UTC-03:00).
      expect(startTime.toISOString()).toBe("2026-02-03T17:00:00.000Z");

      // Relê a hora no fuso da barbearia: deve ser exatamente 14:00 (não 11:00).
      const brHHmm = new Intl.DateTimeFormat("pt-BR", {
        timeZone: "America/Sao_Paulo",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(startTime);
      expect(brHHmm).toBe("14:00");

      // endTime = start + 30min de serviço → 14:30 BR (17:30Z).
      expect(endTime.toISOString()).toBe("2026-02-03T17:30:00.000Z");
    });

    // ── LAN-A5: pagamento online do cliente via Mercado Pago ──────────────
    const mockCustomerWithEmail = {
      id: "customer-id",
      tenant_id: TENANT_ID,
      role: "CLIENT",
      name: validData.customerName,
      phone: validData.customerPhone,
      email: "cliente@example.com",
    };
    const mockCreatedBooking = {
      id: "booking-id",
      tenant_id: TENANT_ID,
      client_id: "customer-id",
      status: "PENDING_PAYMENT",
      client: mockCustomerWithEmail,
      items: [],
    };

    function primeSuccessfulCreate() {
      mockedPrisma.catalogItem.findMany.mockResolvedValue([mockService] as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(mockCustomerWithEmail as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      mockedPrisma.booking.create.mockResolvedValue(mockCreatedBooking as any);
    }

    /**
     * `catalogItem.findMany` serve a DUAS consultas (serviços e produtos), e o
     * que as separa é o `type` no where. Responder por tipo é o que torna
     * possível afirmar que um id de serviço mandado como produto é recusado.
     */
    function primeComProdutos(produtos: any[]) {
      mockedPrisma.catalogItem.findMany.mockImplementation(((args: any) =>
        Promise.resolve(
          args?.where?.type === 'PRODUCT' ? produtos : [mockService],
        )) as any);
      mockedPrisma.user.findFirst
        .mockResolvedValueOnce(mockBarber as any)
        .mockResolvedValueOnce(mockCustomerWithEmail as any);
      mockedPrisma.bookingItem.findMany.mockResolvedValue([] as any);
      mockedPrisma.booking.create.mockResolvedValue(mockCreatedBooking as any);
    }

    const produtoEmEstoque = {
      id: "produto-1",
      tenant_id: TENANT_ID,
      type: "PRODUCT",
      name: "Pomada",
      base_price: 40,
      stock_quantity: 3,
    };

    describe("produtos levados junto", () => {
      it("soma o preço do produto ao total do agendamento", async () => {
        primeComProdutos([produtoEmEstoque]);

        await bookingService.create(TENANT_ID, {
          ...validData,
          productIds: ["produto-1"],
        } as any);

        // 50 do corte + 40 da pomada.
        const data = (mockedPrisma.booking.create as any).mock.calls[0][0].data;
        expect(Number(data.total_amount)).toBe(90);
      });

      it("produto entra como item com comissão ZERO", async () => {
        // Venda de balcão não é serviço prestado; comissionar por engano criaria
        // um passivo com o barbeiro que o dono nunca combinou.
        primeComProdutos([produtoEmEstoque]);

        await bookingService.create(TENANT_ID, {
          ...validData,
          productIds: ["produto-1"],
        } as any);

        const itens = (mockedPrisma.booking.create as any).mock.calls[0][0].data
          .items.create;
        const doProduto = itens.find((i: any) => i.catalog_item_id === "produto-1");
        const doServico = itens.find((i: any) => i.catalog_item_id === "service-id");

        expect(Number(doProduto.commission_rate_applied)).toBe(0);
        // E o serviço segue com a taxa do barbeiro.
        expect(Number(doServico.commission_rate_applied)).toBeGreaterThan(0);
      });

      it("recusa produto que não existe neste tenant", async () => {
        primeComProdutos([]);

        await expect(
          bookingService.create(TENANT_ID, {
            ...validData,
            productIds: ["nao-existe"],
          } as any),
        ).rejects.toThrow(/Produto não encontrado/i);
      });

      it("recusa id de SERVIÇO mandado como produto", async () => {
        // Sem o filtro por tipo, um serviço seria vendido como produto: sem
        // reservar horário e descontando de um estoque que ele nem tem.
        primeComProdutos([]);

        await expect(
          bookingService.create(TENANT_ID, {
            ...validData,
            productIds: ["service-id"],
          } as any),
        ).rejects.toThrow(/Produto não encontrado/i);
      });

      it("recusa produto sem estoque", async () => {
        primeComProdutos([{ ...produtoEmEstoque, stock_quantity: 0 }]);

        await expect(
          bookingService.create(TENANT_ID, {
            ...validData,
            productIds: ["produto-1"],
          } as any),
        ).rejects.toThrow(/sem estoque/i);
      });

      it("NÃO desconta estoque no agendamento", async () => {
        // A baixa é no checkout: reservar item para horário que pode ser
        // cancelado tiraria da prateleira algo que ninguém levou.
        primeComProdutos([produtoEmEstoque]);

        await bookingService.create(TENANT_ID, {
          ...validData,
          productIds: ["produto-1"],
        } as any);

        expect(mockedPrisma.catalogItem.update).not.toHaveBeenCalled();
      });

      it("sem produtos, nada muda", async () => {
        primeComProdutos([]);

        await bookingService.create(TENANT_ID, validData as any);

        const data = (mockedPrisma.booking.create as any).mock.calls[0][0].data;
        expect(Number(data.total_amount)).toBe(50);
        expect(data.items.create).toHaveLength(1);
      });
    });

    it("should never create payment during booking, even if a legacy client sends payNow", async () => {
      primeSuccessfulCreate();

      const result = await bookingService.create(TENANT_ID, {
        ...validData,
        payNow: true,
      } as any);

      expect(mockedMercadoPago.createPixPayment).not.toHaveBeenCalled();
      expect(mockedPrisma.payment.create).not.toHaveBeenCalled();
      expect(result.payment).toBeNull();
      expect(result.booking).toEqual(mockCreatedBooking);
    });

    it("should NOT create any payment when payNow is false/absent", async () => {
      primeSuccessfulCreate();

      const result = await bookingService.create(TENANT_ID, validData as any);

      expect(result.payment).toBeNull();
      // Antes isto era `tenant.findUnique` nunca chamado, usado como prova de
      // que as credenciais do Mercado Pago não foram buscadas. O create passou a
      // ler o expediente do tenant pela mesma função, então o proxy deixou de
      // valer — a afirmação agora é sobre o que realmente importa: nenhuma
      // leitura de credencial.
      const leuCredencial = (mockedPrisma.tenant.findUnique as any).mock.calls.some(
        (c: any[]) => c[0]?.select?.mp_access_token,
      );
      expect(leuCredencial).toBe(false);
      expect(mockedMercadoPago.createPixPayment).not.toHaveBeenCalled();
      expect(mockedPrisma.payment.create).not.toHaveBeenCalled();
    });
  });

  // ── LAN-C5: política de cancelamento + no-show ─────────────────────────
  describe("updateStatus", () => {
    const BOOKING_ID = "booking-1";

    // Booking base: começa daqui a `hoursFromNow` horas, com o depósito informado.
    function bookingStartingIn(hoursFromNow: number, overrides: any = {}) {
      return {
        id: BOOKING_ID,
        tenant_id: TENANT_ID,
        client_id: "client-1",
        start_time: new Date(Date.now() + hoursFromNow * 60 * 60 * 1000),
        deposit_paid: 0,
        status: "CONFIRMED",
        ...overrides,
      };
    }

    it("cancelamento no prazo (faltam mais horas que a política) → withinPolicy true, depositForfeited false", async () => {
      // Política 2h; faltam 5h → dentro da política. Há depósito, mas não é retido.
      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(5, { deposit_paid: 50 }) as any,
      );
      mockedPrisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        cancellation_policy_hours: 2,
      } as any);
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "CANCELLED",
      } as any);

      const result = await bookingService.updateStatus(
        BOOKING_ID,
        TENANT_ID,
        "cancelled",
      );

      expect(result.withinPolicy).toBe(true);
      expect(result.depositForfeited).toBe(false);
      expect(result.booking).toMatchObject({ status: "CANCELLED" });
      expect(mockedPrisma.booking.update).toHaveBeenCalledWith({
        where: { id: BOOKING_ID },
        data: { status: "CANCELLED" },
      });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Cancelar um atendimento JÁ FINALIZADO precisa desfazer o financeiro.
    // Antes, o valor continuava no caixa, a comissão seguia devida ao barbeiro
    // e o cliente ficava com os pontos de um corte que não aconteceu.
    // ─────────────────────────────────────────────────────────────────────────
    it("cancelar remove o lembrete agendado", async () => {
      // Sem isso, cancelar às 14h um corte das 15h ainda dispararia
      // "seu horário é daqui a pouco" às 14h45.
      const cancelar = vi
        .spyOn(reminderJob, "cancelBookingReminder")
        .mockResolvedValue(undefined);

      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(5, { status: "CONFIRMED" }) as any,
      );
      mockedPrisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        cancellation_policy_hours: 2,
      } as any);
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "CANCELLED",
      } as any);

      await bookingService.updateStatus(BOOKING_ID, TENANT_ID, "cancelled");

      expect(cancelar).toHaveBeenCalledWith(BOOKING_ID);
      cancelar.mockRestore();
    });

    it("no-show também remove o lembrete", async () => {
      const cancelar = vi
        .spyOn(reminderJob, "cancelBookingReminder")
        .mockResolvedValue(undefined);

      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(-1, { status: "CONFIRMED" }) as any,
      );
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "NO_SHOW",
      } as any);

      await bookingService.updateStatus(BOOKING_ID, TENANT_ID, "no-show");

      expect(cancelar).toHaveBeenCalledWith(BOOKING_ID);
      cancelar.mockRestore();
    });

    it("cancelar atendimento FINALIZADO estorna o que o checkout gravou", async () => {
      const estorno = vi
        .spyOn(checkoutService, "reverseFinalizedBooking")
        .mockResolvedValue({
          estornado: 100,
          pontosRevertidos: 10,
          comissoesPagasMantidas: 0,
        } as any);

      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(-2, { status: "COMPLETED" }) as any,
      );
      mockedPrisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        cancellation_policy_hours: 2,
      } as any);
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "CANCELLED",
      } as any);

      const result = await bookingService.updateStatus(
        BOOKING_ID,
        TENANT_ID,
        "cancelled",
      );

      expect(estorno).toHaveBeenCalledWith(BOOKING_ID);
      expect(result.reversal).toMatchObject({ estornado: 100 });

      estorno.mockRestore();
    });

    it("cancelar atendimento NÃO finalizado não mexe no financeiro", async () => {
      // Contraprova: sem checkout não há receita, comissão nem pontos a desfazer.
      const estorno = vi.spyOn(checkoutService, "reverseFinalizedBooking");

      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(5, { status: "CONFIRMED" }) as any,
      );
      mockedPrisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        cancellation_policy_hours: 2,
      } as any);
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "CANCELLED",
      } as any);

      const result = await bookingService.updateStatus(
        BOOKING_ID,
        TENANT_ID,
        "cancelled",
      );

      expect(estorno).not.toHaveBeenCalled();
      expect(result.reversal).toBeNull();

      estorno.mockRestore();
    });

    it("cancelamento tardio com depósito → withinPolicy false, depositForfeited true", async () => {
      // Política 2h; falta 1h → fora da política. Depósito > 0 → sinal retido.
      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(1, { deposit_paid: 50 }) as any,
      );
      mockedPrisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        cancellation_policy_hours: 2,
      } as any);
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "CANCELLED",
      } as any);

      const result = await bookingService.updateStatus(
        BOOKING_ID,
        TENANT_ID,
        "cancelled",
      );

      expect(result.withinPolicy).toBe(false);
      expect(result.depositForfeited).toBe(true);
      // O cancelamento NÃO é bloqueado mesmo fora da política.
      expect(mockedPrisma.booking.update).toHaveBeenCalledTimes(1);
    });

    it("cancelamento tardio SEM depósito → withinPolicy false, depositForfeited false", async () => {
      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(1, { deposit_paid: 0 }) as any,
      );
      mockedPrisma.tenant.findUnique.mockResolvedValue({
        id: TENANT_ID,
        cancellation_policy_hours: 2,
      } as any);
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "CANCELLED",
      } as any);

      const result = await bookingService.updateStatus(
        BOOKING_ID,
        TENANT_ID,
        "cancelled",
      );

      expect(result.withinPolicy).toBe(false);
      expect(result.depositForfeited).toBe(false);
    });

    it("NO_SHOW com client_id → incrementa user.no_show_count atomicamente", async () => {
      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(-1, { client_id: "client-1" }) as any,
      );
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "NO_SHOW",
      } as any);
      mockedPrisma.user.update.mockResolvedValue({ id: "client-1" } as any);

      const result = await bookingService.updateStatus(
        BOOKING_ID,
        TENANT_ID,
        "no-show",
      );

      // Rodou dentro de uma transação (atomicidade status + contador).
      expect(mockedPrisma.$transaction).toHaveBeenCalledTimes(1);
      // Incrementou o contador do cliente correto.
      expect(mockedPrisma.user.update).toHaveBeenCalledWith({
        where: { id: "client-1" },
        data: { no_show_count: { increment: 1 } },
      });
      expect(mockedPrisma.booking.update).toHaveBeenCalledWith({
        where: { id: BOOKING_ID },
        data: { status: "NO_SHOW" },
      });
      expect(result.booking).toMatchObject({ status: "NO_SHOW" });
    });

    it("NO_SHOW sem client_id → não tenta incrementar no_show_count", async () => {
      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(-1, { client_id: null }) as any,
      );
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "NO_SHOW",
      } as any);

      await bookingService.updateStatus(BOOKING_ID, TENANT_ID, "no-show");

      expect(mockedPrisma.user.update).not.toHaveBeenCalled();
      expect(mockedPrisma.booking.update).toHaveBeenCalledTimes(1);
    });

    it("transição normal (CONFIRMED) → comportamento inalterado, sem política/no-show", async () => {
      mockedPrisma.booking.findFirst.mockResolvedValue(
        bookingStartingIn(5) as any,
      );
      mockedPrisma.booking.update.mockResolvedValue({
        id: BOOKING_ID,
        status: "CONFIRMED",
      } as any);

      const result = await bookingService.updateStatus(
        BOOKING_ID,
        TENANT_ID,
        "confirmed",
      );

      expect(mockedPrisma.booking.update).toHaveBeenCalledWith({
        where: { id: BOOKING_ID },
        data: { status: "CONFIRMED" },
      });
      // Não consulta política nem mexe no contador de no-show.
      expect(mockedPrisma.tenant.findUnique).not.toHaveBeenCalled();
      expect(mockedPrisma.user.update).not.toHaveBeenCalled();
      expect(result.withinPolicy).toBeNull();
      expect(result.depositForfeited).toBe(false);
    });

    it("status inválido → AppError 400", async () => {
      await expect(
        bookingService.updateStatus(BOOKING_ID, TENANT_ID, "bogus"),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(mockedPrisma.booking.update).not.toHaveBeenCalled();
    });

    it("booking inexistente → AppError 404", async () => {
      mockedPrisma.booking.findFirst.mockResolvedValue(null as any);
      await expect(
        bookingService.updateStatus(BOOKING_ID, TENANT_ID, "cancelled"),
      ).rejects.toMatchObject({ statusCode: 404 });
      expect(mockedPrisma.booking.update).not.toHaveBeenCalled();
    });
  });

  // A grade do painel manda serviceId='any'. Como `id` é uuid no Postgres, tocar o
  // banco com essa string derrubava a rota de availability com 500 (P2007) — e o
  // front, no catch, pintava TODOS os horários como "Bloqueado".
  describe("getServiceDuration", () => {
    it("não consulta o banco com serviceId='any' e devolve a duração padrão", async () => {
      const duration = await bookingService.getServiceDuration(
        "any",
        TENANT_ID,
      );

      expect(duration).toBe(30);
      expect(mockedPrisma.catalogItem.findFirst).not.toHaveBeenCalled();
    });

    it("usa a duração real quando o serviceId é um uuid existente", async () => {
      mockedPrisma.catalogItem.findFirst.mockResolvedValue({
        duration_minutes: 45,
      } as any);

      const duration = await bookingService.getServiceDuration(
        "4d1ff803-33a3-4bb0-964a-079511a6adcc",
        TENANT_ID,
      );

      expect(duration).toBe(45);
      expect(mockedPrisma.catalogItem.findFirst).toHaveBeenCalled();
    });

    it("cai na duração padrão quando o uuid é válido mas não existe", async () => {
      mockedPrisma.catalogItem.findFirst.mockResolvedValue(null as any);

      const duration = await bookingService.getServiceDuration(
        "00000000-0000-0000-0000-000000000000",
        TENANT_ID,
      );

      expect(duration).toBe(30);
    });
  });
});

// SEC: a rota /client-lookup é pública e responde a qualquer um que saiba o
// tenantId. O sobrenome não pode sair daqui.
describe("findClientFirstNameByPhone — não vaza sobrenome", () => {
  function serviceWith(name: string | null) {
    const repo: any = {
      findClientByPhone: vi.fn().mockResolvedValue(name === null ? null : { id: "c1", name }),
    };
    return new BookingService(repo);
  }

  it.each([
    ["Gustavo Silva Santos", "Gustavo"],
    ["Maria da Silva", "Maria"],
    ["  Ana   Paula  ", "Ana"],
  ])("de %s devolve só %s", async (nomeCompleto, esperado) => {
    const svc = serviceWith(nomeCompleto);
    await expect(svc.findClientFirstNameByPhone("t1", "11987654321")).resolves.toBe(esperado);
  });

  it("nome de uma palavra só passa inteiro (não há sobrenome a esconder)", async () => {
    await expect(
      serviceWith("Gustavo").findClientFirstNameByPhone("t1", "11987654321"),
    ).resolves.toBe("Gustavo");
  });

  it("telefone sem cadastro devolve null — não distingue de nome vazio", async () => {
    await expect(
      serviceWith(null).findClientFirstNameByPhone("t1", "11987654321"),
    ).resolves.toBeNull();
  });

  it("cadastro com nome em branco devolve null, não string vazia", async () => {
    await expect(
      serviceWith("   ").findClientFirstNameByPhone("t1", "11987654321"),
    ).resolves.toBeNull();
  });
});

/**
 * Grade do dia da agenda do painel.
 *
 * Existia escrita à mão no frontend — 08:00 às 17:30, de 30 em 30, com o almoço
 * fixo — e por isso ignorava o expediente configurado pela barbearia. Estes
 * testes fixam que a grade sai do MESMO lugar que a disponibilidade pública.
 */
describe("BookingService.getDayGrid", () => {
  const TERCA = "2026-08-25"; // terça-feira
  const SABADO = "2026-08-29";
  const DOMINGO = "2026-08-30";

  const expediente = (over: Record<string, unknown> = {}) => ({
    opening_time: "08:00",
    closing_time: "18:00",
    lunch_start: "12:00",
    lunch_end: "13:00",
    slot_interval_minutes: 30,
    open_weekdays: [1, 2, 3, 4, 5, 6],
    saturday_opening_time: null,
    saturday_closing_time: null,
    saturday_lunch_start: null,
    saturday_lunch_end: null,
    ...over,
  });

  // Instância própria: a do describe externo vive no escopo dele.
  let servico: BookingService;

  beforeEach(() => {
    vi.clearAllMocks();
    servico = new BookingService();
  });

  it("respeita abertura, fechamento e intervalo do tenant", async () => {
    mockedPrisma.tenant.findUnique.mockResolvedValue(
      expediente({ opening_time: "09:00", closing_time: "12:00", lunch_start: null, lunch_end: null, slot_interval_minutes: 60 }) as any,
    );

    const r = await servico.getDayGrid(TENANT_ID, TERCA);

    expect(r.open).toBe(true);
    expect(r.slots).toEqual(["09:00", "10:00", "11:00"]);
    expect(r.intervalMinutes).toBe(60);
  });

  it("remove os horários do almoço", async () => {
    mockedPrisma.tenant.findUnique.mockResolvedValue(
      expediente({ opening_time: "11:00", closing_time: "14:00" }) as any,
    );

    const r = await servico.getDayGrid(TENANT_ID, TERCA);

    expect(r.slots).toEqual(["11:00", "11:30", "13:00", "13:30"]);
  });

  it("dia fechado devolve grade vazia", async () => {
    // Domingo fora de open_weekdays: a agenda não deve oferecer linha nenhuma.
    mockedPrisma.tenant.findUnique.mockResolvedValue(expediente() as any);

    const r = await servico.getDayGrid(TENANT_ID, DOMINGO);

    expect(r).toMatchObject({ open: false, slots: [] });
  });

  it("sábado usa o horário próprio quando configurado", async () => {
    mockedPrisma.tenant.findUnique.mockResolvedValue(
      expediente({ saturday_opening_time: "09:00", saturday_closing_time: "11:00" }) as any,
    );

    const r = await servico.getDayGrid(TENANT_ID, SABADO);

    // E sem o almoço geral: o sábado próprio não herda a pausa.
    expect(r.slots).toEqual(["09:00", "09:30", "10:00", "10:30"]);
  });

  it("tenant inexistente não quebra a tela", async () => {
    mockedPrisma.tenant.findUnique.mockResolvedValue(null as any);

    const r = await servico.getDayGrid(TENANT_ID, TERCA);

    expect(r).toEqual({ open: false, slots: [], intervalMinutes: 30 });
  });
});

/**
 * Cancelamento pelo próprio cliente.
 *
 * Quem chama esta rota é o navegador de um cliente, e o id do agendamento vem
 * de lá. Toda a autorização é do servidor: papel não basta, porque todo cliente
 * tem o mesmo papel — o que separa um do outro é ser DONO do agendamento.
 */
describe("BookingService.cancelAsClient", () => {
  const BOOKING_ID = "booking-1";
  const DONO = "cliente-dono";
  const OUTRO = "cliente-alheio";
  const amanha = () => new Date(Date.now() + 24 * 60 * 60 * 1000);

  let servico: BookingService;

  beforeEach(() => {
    vi.clearAllMocks();
    servico = new BookingService();
  });

  /*
    `findOwnership` e `updateStatus` leem pelo MESMO `findFirst`, então um objeto
    só precisa satisfazer os dois: dono e status para a autorização, e id, data e
    sinal para a transição.
  */
  const primeDono = (over: Record<string, unknown> = {}) => {
    mockedPrisma.booking.findFirst.mockResolvedValue({
      id: BOOKING_ID,
      tenant_id: TENANT_ID,
      client_id: DONO,
      status: "CONFIRMED",
      start_time: amanha(),
      deposit_paid: 0,
      ...over,
    } as any);
  };

  it("cancela o agendamento do próprio cliente", async () => {
    primeDono();
    mockedPrisma.booking.update.mockResolvedValue({ id: BOOKING_ID } as any);

    const r = await servico.cancelAsClient(BOOKING_ID, DONO, TENANT_ID);

    expect(r.booking).toBeDefined();
    expect(mockedPrisma.booking.update).toHaveBeenCalled();
  });

  it("NÃO deixa cancelar agendamento de outra pessoa", async () => {
    // O caso que a rota existe para impedir: id chutado ou copiado.
    primeDono();

    await expect(
      servico.cancelAsClient(BOOKING_ID, OUTRO, TENANT_ID),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(mockedPrisma.booking.update).not.toHaveBeenCalled();
  });

  it("responde 404 igual para inexistente e para alheio", async () => {
    // Respostas diferentes transformariam a rota num detector de agendamentos
    // alheios: bastaria varrer ids e ver qual devolve 403 em vez de 404.
    mockedPrisma.booking.findFirst.mockResolvedValue(null as any);
    const inexistente = await servico
      .cancelAsClient(BOOKING_ID, DONO, TENANT_ID)
      .catch((e) => e);

    primeDono();
    const alheio = await servico
      .cancelAsClient(BOOKING_ID, OUTRO, TENANT_ID)
      .catch((e) => e);

    expect(inexistente.statusCode).toBe(alheio.statusCode);
    expect(inexistente.message).toBe(alheio.message);
  });

  it("recusa cancelar o que já aconteceu", async () => {
    primeDono({ status: "COMPLETED" });

    await expect(
      servico.cancelAsClient(BOOKING_ID, DONO, TENANT_ID),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("recusa cancelar duas vezes", async () => {
    primeDono({ status: "CANCELLED" });

    await expect(
      servico.cancelAsClient(BOOKING_ID, DONO, TENANT_ID),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("recusa cancelar horário que já passou", async () => {
    primeDono({ start_time: new Date(Date.now() - 60_000) });

    await expect(
      servico.cancelAsClient(BOOKING_ID, DONO, TENANT_ID),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

});

describe("BookingService.deleteCancelled", () => {
  const TENANT_ID = "tenant-del";
  let servico: BookingService;

  beforeEach(() => {
    vi.clearAllMocks();
    servico = new BookingService();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Exclusão de cancelados. O valor está nas RECUSAS: um delete cru cascateia
  // Payment (e CommissionLedger via item) e deixa Transaction órfã.
  // ───────────────────────────────────────────────────────────────────────────
  const ID = "11111111-1111-1111-1111-111111111111";

  const comAgendamento = (over: any = {}) => {
    mockedPrisma.booking.findFirst.mockResolvedValue({
      status: "CANCELLED",
      deposit_paid: 0,
      _count: { payments: 0, transactions: 0 },
      ...over,
    } as any);
    mockedPrisma.booking.deleteMany.mockResolvedValue({ count: 1 } as any);
  };

  it("apaga um cancelado sem resíduo financeiro", async () => {
    comAgendamento();

    await expect(
      servico.deleteCancelled(ID, TENANT_ID),
    ).resolves.toEqual({ id: ID });

    // O recorte por tenant vai no WHERE, não numa checagem em memória.
    expect(mockedPrisma.booking.deleteMany).toHaveBeenCalledWith({
      where: { id: ID, tenant_id: TENANT_ID },
    });
  });

  it("recusa quem não está cancelado", async () => {
    comAgendamento({ status: "CONFIRMED" });

    await expect(
      servico.deleteCancelled(ID, TENANT_ID),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(mockedPrisma.booking.deleteMany).not.toHaveBeenCalled();
  });

  it("recusa quando houve sinal pago — o comprovante sumiria com o Payment", async () => {
    comAgendamento({ deposit_paid: 30 });

    await expect(
      servico.deleteCancelled(ID, TENANT_ID),
    ).rejects.toThrow(/pagamento registrado/);
    expect(mockedPrisma.booking.deleteMany).not.toHaveBeenCalled();
  });

  it("recusa quando há pagamento liquidado", async () => {
    comAgendamento({ _count: { payments: 1, transactions: 0 } });

    await expect(
      servico.deleteCancelled(ID, TENANT_ID),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("recusa quando há lançamento no caixa — a linha ficaria órfã", async () => {
    comAgendamento({ _count: { payments: 0, transactions: 2 } });

    await expect(
      servico.deleteCancelled(ID, TENANT_ID),
    ).rejects.toThrow(/lançamento no caixa/);
  });

  it("404 quando o id é de outra barbearia (mesmo erro de inexistente)", async () => {
    mockedPrisma.booking.findFirst.mockResolvedValue(null as any);

    await expect(
      servico.deleteCancelled(ID, TENANT_ID),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(mockedPrisma.booking.deleteMany).not.toHaveBeenCalled();
  });
});
