import { BookingStatus, Prisma } from "@prisma/client";
import { addMinutes } from "date-fns";
import { z } from "zod";
import { AppError } from "../../../shared/errors/AppError";
import {
  createBookingSchema,
  normalizeServiceIds,
} from "../schemas/booking.schema";
import {
  blockedSlotRepository,
  BlockedSlotRepository,
} from "../repositories/blocked-slot.repository";
import {
  IBookingRepository,
  bookingRepository,
  BookingTx,
} from "../repositories/booking.repository";
import {
  getBrazilianDayOfWeek,
  getBrazilianTimeParts,
  getBrazilianYMD,
  parseBrazilianDateTime,
} from "../../../shared/utils/timezone";
import {
  generateDaySlots,
  hoursForWeekday,
  type TenantSchedule,
} from "../utils/availability-grid";
import { checkoutService } from "./checkout.service";
import {
  scheduleBookingReminder,
  cancelBookingReminder,
} from "../jobs/booking-reminder.job";
import {
  notifyBookingCreated,
  notifyBookingCancelledByClient,
} from "../../push/booking-push";
import { runInBackground } from "../../../shared/utils/background";

// V1-S6 / LAN-B5: fonte ÚNICA da noção de "ocupado" na agenda de um barbeiro num dia.
// Um intervalo ocupado é expresso em MINUTOS DO DIA no fuso da barbearia
// (America/Sao_Paulo), o mesmo referencial usado pelos blocos (HH:mm) e pela grade
// de slots do availability. Assim `create` e `getAvailability` compartilham
// EXATAMENTE a mesma lógica e nunca divergem.
export interface BusyInterval {
  startMin: number;
  endMin: number;
  source: "BOOKING" | "BLOCK";
  label?: string | null;
}

// Sobreposição real de dois intervalos [aStart,aEnd) e [bStart,bEnd):
// aStart < bEnd AND aEnd > bStart. Fonte comum de create + availability.
export function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart < bEnd && aEnd > bStart;
}

// Impede agendamento no passado. Tolerância de 1 min absorve clock-skew.
const PAST_GRACE_MS = 60 * 1000;
/**
 * Janela máxima de antecedência, em dias de calendário.
 *
 * Sem teto dava para agendar para qualquer data no futuro — o que enche a agenda
 * de horários que ninguém vai honrar e, na página pública (sem login), é um
 * jeito barato de bloquear a agenda de um barbeiro meses à frente.
 */
export const MAX_ADVANCE_DAYS = 5;
const VALID_STATUSES: BookingStatus[] = [
  "PENDING_PAYMENT",
  "CONFIRMED",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
];
const DEFAULT_CANCELLATION_POLICY_HOURS = 2;
/** Passo da grade quando nenhum serviço foi escolhido (painel manda 'any'). */
const DEFAULT_SERVICE_DURATION_MIN = 30;
/** `id` é uuid no banco: filtra valores que fariam o Postgres rejeitar a query. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Regra de negócio de AGENDAMENTOS. SRP: conflito de agenda (fonte única via
 * getBusyIntervals + intervalsOverlap), regras de fuso/horário, política de
 * cancelamento e no-show, e orquestração do pagamento online. Depende de
 * `IBookingRepository` (DIP) — a atomicidade ($transaction) vive no repositório;
 * a REGRA de conflito é injetada nele via callback.
 */
export class BookingService {
  constructor(
    private readonly repo: IBookingRepository = bookingRepository,
    private readonly blockedSlotRepo: BlockedSlotRepository = blockedSlotRepository,
  ) {}

  async getAll(
    tenantId: string,
    filters: z.infer<typeof createBookingSchema> | any = {},
  ) {
    const { bookings, total, page, limit } = await this.repo.findManyPaginated(
      tenantId,
      filters,
    );
    return {
      bookings,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(Math.ceil(total / limit), 1),
      },
    };
  }

  async getById(id: string, tenantId: string) {
    const booking = await this.repo.findByIdFull(id, tenantId);
    if (!booking) throw new AppError("Booking not found", 404);
    return booking;
  }

  /**
   * Duração TOTAL dos serviços escolhidos (min).
   *
   * A grade de horários precisa disto: um combo de corte + barba ocupa a soma,
   * e oferecer um slot que só cabe o corte faria o cliente reservar em cima do
   * próximo. Lista vazia (ou só a sentinela 'any' do painel) cai na duração
   * padrão, que é o passo histórico da grade.
   */
  async getServicesDuration(
    serviceIds: string[],
    tenantId?: string,
  ): Promise<number> {
    const validos = serviceIds.filter((id) => UUID_RE.test(id));
    if (validos.length === 0) return DEFAULT_SERVICE_DURATION_MIN;

    const duracoes = await Promise.all(
      validos.map((id) => this.getServiceDuration(id, tenantId)),
    );
    return duracoes.reduce((soma, d) => soma + d, 0);
  }

  // LAN-B5: duração de um serviço (min). Serviço inexistente ('any' do painel) → 30.
  async getServiceDuration(
    serviceId: string,
    tenantId?: string,
  ): Promise<number> {
    // A grade do painel manda serviceId='any' (nenhum serviço escolhido ainda).
    // `id` é uuid no Postgres: consultar com 'any' NÃO retorna null — o banco
    // rejeita a query (P2007) e a rota inteira virava 500, o que fazia o front
    // cair no catch, receber [] e pintar TODOS os horários como "Bloqueado".
    if (!UUID_RE.test(serviceId)) return DEFAULT_SERVICE_DURATION_MIN;

    const duration = await this.repo.getServiceDurationById(
      serviceId,
      tenantId,
    );
    return duration ?? DEFAULT_SERVICE_DURATION_MIN;
  }

  /** Tenant dono do barbeiro — usado pela rota pública para abrir o contexto. */
  async getTenantIdByBarber(barberUserId: string): Promise<string | null> {
    return this.repo.getTenantIdByBarberUser(barberUserId);
  }

  // LAN-B5: resolve o barber_profile_id a partir do User id do barbeiro.
  async getBarberProfileId(
    barberUserId: string,
    tenantId?: string,
  ): Promise<string | null> {
    return this.repo.getBarberProfileIdByUser(barberUserId, tenantId);
  }

  // Expediente do tenant dono do barbeiro (grade de availability, rota pública).
  /**
   * Grade de horários de UM dia, para a agenda do painel.
   *
   * Usa exatamente as mesmas funções que resolvem a disponibilidade da página
   * pública (`hoursForWeekday` + `generateDaySlots`). É de propósito: o painel
   * tinha a grade escrita à mão no frontend — 08:00 às 17:30, de 30 em 30, com o
   * almoço fixo — e por isso ignorava o expediente que a barbearia configurou.
   * Duas grades separadas divergem na primeira mudança de horário; uma só, não.
   *
   * `open: false` quando a barbearia não abre nesse dia da semana.
   */
  async getDayGrid(tenantId: string, date: string) {
    const schedule = await this.repo.getScheduleByTenant(tenantId);
    if (!schedule) return { open: false, slots: [], intervalMinutes: 30 };

    // Meio-dia para ancorar o dia sem risco de virada por fuso.
    const weekday = getBrazilianDayOfWeek(new Date(`${date}T12:00:00.000-03:00`));
    const hours = hoursForWeekday(schedule, weekday);

    if (!hours) {
      return { open: false, slots: [], intervalMinutes: schedule.slot_interval_minutes };
    }

    return {
      open: true,
      slots: generateDaySlots(hours),
      // O painel usa o intervalo para sugerir o fim de um bloqueio novo; sem
      // ele voltaria a assumir 30 minutos e a contradizer a grade ao lado.
      intervalMinutes: hours.slot_interval_minutes,
    };
  }

  async getBusinessHoursByBarber(
    barberUserId: string,
  ): Promise<TenantSchedule | null> {
    return this.repo.getBusinessHoursByBarber(barberUserId);
  }

  /**
   * V1-S6 / LAN-B5: intervalos OCUPADOS (bookings + bloqueios) de um barbeiro num
   * dia, em minutos do dia no fuso BR. Fonte única de `create` e `getAvailability`.
   * `tx` permite o recheck de corrida dentro da transação de criação.
   */
  async getBusyIntervals(
    barberProfileId: string,
    dayAnchor: Date,
    tx?: BookingTx,
  ): Promise<BusyInterval[]> {
    const items = await this.repo.findBusyBookingItems(
      barberProfileId,
      dayAnchor,
      tx,
    );

    const busy: BusyInterval[] = items.map((item) => {
      const start = getBrazilianTimeParts(item.startTime);
      const end = getBrazilianTimeParts(item.endTime);
      return {
        startMin: start.hours * 60 + start.minutes,
        endMin: end.hours * 60 + end.minutes,
        source: "BOOKING" as const,
        label: item.clientName,
      };
    });

    // Bloqueios (pontuais + recorrentes) — janelas 'HH:mm' locais da barbearia.
    const blockedSlots = await this.blockedSlotRepo.findByBarberAndDate(
      barberProfileId,
      dayAnchor,
    );
    const toMinutes = (hhmm: string) => {
      const [h, m] = hhmm.split(":").map(Number);
      return h * 60 + m;
    };
    for (const slot of blockedSlots) {
      busy.push({
        startMin: toMinutes(slot.start_time),
        endMin: toMinutes(slot.end_time),
        source: "BLOCK",
        label: slot.reason ?? null,
      });
    }

    return busy;
  }

  /**
   * Primeiro nome do cliente já cadastrado com este telefone (ou null).
   *
   * SEC: devolve SÓ o primeiro nome, nunca o sobrenome. A rota que consome isto
   * é pública, então quem souber o tenantId pode varrer faixas de telefone;
   * entregar "Gustavo" em vez de "Gustavo Silva Santos" derruba muito o valor do
   * que vaza sem tirar o "bem-vindo de volta" de quem está agendando.
   *
   * Por isso o retorno NÃO serve para preencher o campo de nome: o create
   * sobrescreve o cadastro com o nome enviado, e devolver um nome truncado ao
   * formulário apagaria o sobrenome do cliente no banco.
   */
  async findClientFirstNameByPhone(
    tenantId: string,
    phone: string,
  ): Promise<string | null> {
    const client = await this.repo.findClientByPhone(phone, tenantId);
    const firstName = client?.name?.trim().split(/\s+/)[0];
    return firstName || null;
  }

  /**
   * Apaga da agenda um agendamento CANCELADO.
   *
   * Só cancelados: apagar um confirmado seria desmarcar sem que o cliente
   * soubesse, e apagar um concluído levaria embora receita já lançada.
   *
   * A recusa por resíduo financeiro não é zelo excessivo. O `Payment` cascateia
   * do `Booking` e o `CommissionLedger` cascateia do item, então um delete cru
   * leva junto o registro de um sinal que o cliente PAGOU e a barbearia reteve
   * (ver a regra de `depositForfeited` em updateStatus) — o dinheiro continua na
   * conta e o comprovante some. Já o `Transaction` é SetNull: sobrevive, mas
   * órfão, virando uma linha no caixa que ninguém consegue explicar.
   *
   * Nesses casos o cancelado fica no histórico, que é o lugar dele.
   */
  async deleteCancelled(bookingId: string, tenantId: string) {
    const info = await this.repo.findDeletionInfo(bookingId, tenantId);
    if (!info) throw new AppError("Agendamento não encontrado", 404);

    if (info.status !== "CANCELLED") {
      throw new AppError("Só é possível excluir agendamentos cancelados.", 409);
    }

    if (info.depositPaid > 0 || info.pagamentosLiquidados > 0) {
      throw new AppError(
        "Este agendamento tem pagamento registrado e não pode ser excluído. Ele fica no histórico como comprovante.",
        409,
      );
    }

    if (info.lancamentosNoCaixa > 0) {
      throw new AppError(
        "Este agendamento tem lançamento no caixa e não pode ser excluído. Ele fica no histórico para o caixa fechar.",
        409,
      );
    }

    const apagou = await this.repo.deleteBooking(bookingId, tenantId);
    if (!apagou) throw new AppError("Agendamento não encontrado", 404);

    return { id: bookingId };
  }

  /**
   * @param options.enforceAdvanceLimit Aplica a janela de MAX_ADVANCE_DAYS e
   *   recusa agendar em dia que a barbearia não abre. As duas regras andam
   *   juntas porque valem para o mesmo público: quem agenda pela página. No
   *   painel o dono precisa poder encaixar alguém num domingo fechado.
   *   Padrão `true` (fail-closed): quem pode dispensar precisa dizer que pode.
   *   O painel dispensa — lá a data do agendamento é a data que a recepção está
   *   navegando na agenda, e limitar isso quebraria o uso normal do dono.
   * @param options.requirePhone Exige telefone de quem ainda não tem cadastro.
   *   Vale para a página pública, onde o telefone É o cliente: é por ele que o
   *   lembrete chega, que o nome é reconhecido na próxima vez e que se entra em
   *   "Meus agendamentos". O painel dispensa porque quem atende no balcão está
   *   olhando para a pessoa. Padrão `true`, como as demais.
   * @param options.allowOverlap Encaixe: aceita sobrepor um horário ocupado.
   *   É a única forma de espremer quem chegou sem hora marcada entre dois
   *   atendimentos. Também `false` por padrão — sobreposição acidental na
   *   página pública é exatamente o que a checagem de conflito existe para
   *   impedir; aqui ela é dispensada porque alguém decidiu dispensá-la.
   * @param options.allowPast Encaixe: aceita horário que já passou. Quem chega
   *   sem hora marcada costuma ser REGISTRADO depois de atendido — a recepção
   *   lança às 15h10 o encaixe que começou às 15h. Sem isso, era preciso
   *   inventar um horário futuro, e a agenda passava a mentir sobre o que
   *   aconteceu. `false` por padrão, e como `allowOverlap` só vem do painel.
   */
  async create(
    tenantId: string,
    data: z.infer<typeof createBookingSchema>,
    options: {
      enforceAdvanceLimit?: boolean;
      allowOverlap?: boolean;
      allowPast?: boolean;
      requirePhone?: boolean;
    } = {},
  ) {
    // PERF: as buscas iniciais são independentes → Promise.all.
    // O cliente vem por UM dos dois caminhos: `clientId` (o painel escolheu alguém
    // já cadastrado) ou telefone (página pública — o telefone é a identidade).
    const serviceIds = normalizeServiceIds(data);

    const productIds = data.productIds ?? [];

    const [services, produtos, barber, existingClient] = await Promise.all([
      this.repo.findServicesByIds(serviceIds, tenantId),
      this.repo.findProductsByIds(productIds, tenantId),
      this.repo.findBarberById(data.barberId, tenantId),
      // Sem clientId e sem telefone não há por onde reconhecer alguém: dois
      // "João" no balcão são duas pessoas até prova em contrário. Procurar por
      // nome juntaria clientes distintos num cadastro só.
      data.clientId
        ? this.repo.findClientById(data.clientId, tenantId)
        : data.customerPhone
          ? this.repo.findClientByPhone(data.customerPhone, tenantId)
          : null,
    ]);

    // Compara a CONTAGEM, não só "achou algum": pedir três serviços e receber
    // dois significa que um não existe ou é de outra barbearia, e seguir assim
    // cobraria a menos e reservaria menos tempo do que o cliente escolheu.
    if (services.length !== serviceIds.length) {
      throw new AppError("Service not found", 404);
    }
    if (!barber) throw new AppError("Barber not found", 404);

    // Mesma checagem por CONTAGEM dos serviços: id que não é produto ativo deste
    // tenant simplesmente não volta da consulta, e seguir sem ele cobraria a menos.
    if (produtos.length !== productIds.length) {
      throw new AppError("Produto não encontrado ou indisponível.", 404);
    }

    // Estoque conferido no momento do agendamento, mas só descontado na
    // conclusão — ver `checkoutService`. Aqui a checagem evita prometer ao
    // cliente algo que a prateleira já não tem.
    const semEstoque = produtos.find((p) => p.stockQuantity < 1);
    if (semEstoque) {
      throw new AppError(`"${semEstoque.name}" está sem estoque.`, 409);
    }

    // Painel: o cliente escolhido na lista tem que existir de verdade neste tenant.
    if (data.clientId && !existingClient) {
      throw new AppError("Cliente não encontrado", 404);
    }

    if ((options.requirePhone ?? true) && !data.clientId && !data.customerPhone) {
      throw new AppError("Informe o telefone para agendar.", 400);
    }

    // O telefone é a identidade do cliente (findClientByPhone). O nome é apenas
    // um rótulo corrigível: se o cadastro existe mas veio um nome diferente, o
    // informado agora vence — antes ele era descartado em silêncio e o booking
    // saía atribuído ao nome antigo.
    let client = existingClient;
    if (client) {
      const newName = data.customerName?.trim();
      if (newName && newName !== client.name) {
        await this.repo.updateClientName(client.id, newName);
        client = { ...client, name: newName };
      }
    } else {
      client = await this.repo.createClient(
        tenantId,
        data.customerName!,
        data.customerPhone ?? null,
      );
    }

    // LAN-A3: data+hora no fuso da barbearia (-03:00). parseBrazilianDateTime monta
    // o instante correto. TODO: fuso por-tenant quando existir.
    const startTime = parseBrazilianDateTime(data.date, data.time);
    // Duração e preço passam a ser a SOMA dos serviços escolhidos. É isso que
    // impede um combo de 90 min de ser encaixado num slot de 30 e atropelar o
    // cliente seguinte.
    const totalDuration = services.reduce((soma, s) => soma + s.durationMinutes, 0);
    const endTime = addMinutes(startTime, totalDuration);

    // SEC: impede agendamento no passado (comparação fuso-agnóstica).
    //
    // O encaixe dispensa a regra: ele quase sempre é lançado DEPOIS de o
    // atendimento começar. Continua valendo para todo o resto — inclusive para
    // o painel, quando ninguém marcou a opção.
    if (!options.allowPast && startTime.getTime() < Date.now() - PAST_GRACE_MS) {
      throw new AppError(
        "Não é possível agendar em um horário no passado.",
        400,
      );
    }

    // Teto de antecedência (só na página pública; ver options). A comparação é
    // por DATA no fuso da barbearia, não por instante: o cliente raciocina em
    // dias de calendário, e comparar as strings AAAA-MM-DD evita a borda de
    // "23h de hoje" contra "1h do sexto dia". O formato já vem do schema.
    if (options.enforceAdvanceLimit ?? true) {
      const maxDate = getBrazilianYMD(
        new Date(Date.now() + MAX_ADVANCE_DAYS * 24 * 60 * 60 * 1000),
      );
      if (data.date > maxDate) {
        throw new AppError(
          `Agendamentos são permitidos com no máximo ${MAX_ADVANCE_DAYS} dias de antecedência.`,
          400,
        );
      }
    }

    // Dia em que a barbearia não abre.
    //
    // A grade de horários já não oferece nada nesses dias, mas a grade é UI: um
    // POST direto na rota pública passaria por cima dela. Como todo o resto que
    // vem do cliente, o dia também é conferido aqui.
    if (options.enforceAdvanceLimit ?? true) {
      const schedule = await this.repo.getScheduleByTenant(tenantId);
      if (schedule && !hoursForWeekday(schedule, getBrazilianDayOfWeek(startTime))) {
        throw new AppError("A barbearia não abre neste dia da semana.", 400);
      }
    }

    const startParts = getBrazilianTimeParts(startTime);
    const endParts = getBrazilianTimeParts(endTime);
    const newStartMin = startParts.hours * 60 + startParts.minutes;
    const newEndMin = endParts.hours * 60 + endParts.minutes;

    // Regra de conflito: sobreposição real com QUALQUER intervalo ocupado.
    const assertFree = (busy: BusyInterval[]) => {
      const clash = busy.find((b) =>
        intervalsOverlap(newStartMin, newEndMin, b.startMin, b.endMin),
      );
      if (!clash) return;
      if (clash.source === "BLOCK") {
        throw new AppError(
          `Este horário está bloqueado na agenda de ${barber.name}${clash.label ? ` (${clash.label})` : ""}. Escolha outro horário.`,
          409,
        );
      }
      throw new AppError(
        `Este horário já está ocupado. ${barber.name} já tem um agendamento às ${data.time} com ${clash.label || "outro cliente"}.`,
        409,
      );
    };

    // No encaixe a checagem inteira é dispensada — inclusive contra bloqueios.
    // Sobrepor é o objetivo declarado, e um encaixe no meio do almoço é o dono
    // decidindo trabalhar no intervalo dele. A regra continua de pé para todo o
    // resto: `allowOverlap` só chega aqui vindo do painel, com sessão conferida.
    const conflitoImporta = !options.allowOverlap;

    // Pré-checagem fora da transação (feedback rápido / caminho comum).
    if (conflitoImporta) {
      assertFree(await this.getBusyIntervals(barber.barberProfileId, startTime));
    }

    // LAN-C2: recheck de conflito + create numa $transaction (encurta a janela de
    // corrida). A REGRA de conflito é injetada; a transação vive no repositório.
    const booking = await this.repo.createBookingWithConflictCheck(
      {
        tenantId,
        clientId: client.id,
        startTime,
        endTime,
        // Produtos entram no total: é o valor que o cliente viu e o que o
        // checkout vai lançar no caixa.
        totalAmount: [...services, ...produtos].reduce(
          (soma, i) => soma.add(i.basePrice),
          new Prisma.Decimal(0),
        ),
        notes: data.notes || null,
        barberProfileId: barber.barberProfileId,
        commissionRate: barber.defaultCommissionRate,
        items: [
          ...services.map((s) => ({
            serviceId: s.id,
            priceCharged: s.basePrice,
          })),
          // Produto é venda de balcão, não serviço prestado: entra a 0% de
          // comissão. Se a barbearia quiser comissionar venda, isso vira
          // configuração — não dá para adivinhar e criar um passivo sozinho.
          ...produtos.map((p) => ({
            serviceId: p.id,
            priceCharged: p.basePrice,
            commissionRate: 0,
          })),
        ],
      },
      async (tx) => {
        if (!conflitoImporta) return;
        assertFree(
          await this.getBusyIntervals(barber.barberProfileId, startTime, tx),
        );
      },
    );

    // Lembrete de WhatsApp pouco antes do horário. Fora da transação e sem
    // await no caminho de erro (a função engole falhas): o agendamento já está
    // gravado, e perder o lembrete não pode desfazê-lo.
    await scheduleBookingReminder({
      bookingId: booking.id,
      tenantId,
      startTime,
    });

    // Push para a EQUIPE (barbeiro do horário + admins). Best-effort: não
    // bloqueia a resposta nem quebra o agendamento; na Vercel usa `waitUntil`.
    runInBackground(notifyBookingCreated(booking.id, tenantId));

    // Reservar não cobra: o pagamento nasce somente no fechamento do atendimento.
    return { booking, payment: null };
  }

  /** Agendamentos do próprio cliente autenticado. */
  async listForClient(clientId: string, tenantId: string) {
    return this.repo.findByClient(clientId, tenantId);
  }

  /**
   * Cancelamento feito pelo PRÓPRIO cliente.
   *
   * Separado de `updateStatus` de propósito. Aquele é do painel: aceita qualquer
   * status e confia em quem chamou. Aqui o chamador é anônimo do ponto de vista
   * do negócio — quem manda o id do agendamento é o navegador do cliente — então
   * cada regra precisa ser verificada no servidor:
   *
   *  - o agendamento tem que ser DELE (id de dono vindo do token, nunca do body);
   *  - tem que estar em estado cancelável;
   *  - e não pode já ter acontecido.
   *
   * Fora do prazo da política o cancelamento AINDA acontece, e a resposta diz que
   * foi fora do prazo. Bloquear empurraria o cliente a simplesmente não aparecer,
   * que é pior para a barbearia: o horário fica preso até o fim.
   */
  async cancelAsClient(bookingId: string, clientId: string, tenantId: string) {
    const dono = await this.repo.findOwnership(bookingId, tenantId);

    // Mesma resposta para "não existe" e "não é seu": responder diferente
    // transformaria a rota num detector de agendamentos alheios.
    if (!dono || dono.clientId !== clientId) {
      throw new AppError("Agendamento não encontrado.", 404);
    }

    if (dono.status === "CANCELLED") {
      throw new AppError("Este agendamento já foi cancelado.", 409);
    }
    if (dono.status === "COMPLETED" || dono.status === "NO_SHOW") {
      throw new AppError(
        "Este atendimento já aconteceu. Fale com a barbearia.",
        409,
      );
    }
    if (dono.startTime.getTime() <= Date.now()) {
      throw new AppError(
        "O horário já passou. Fale com a barbearia.",
        409,
      );
    }

    // Reusa a transição do painel: ela já calcula a política, retém o sinal
    // quando é tardio e desfaz o que houver a desfazer.
    const result = await this.updateStatus(bookingId, tenantId, "cancelled");

    // Push para a equipe. Fica AQUI, e não no genérico `updateStatus`, porque
    // quem cancela é o cliente — cancelamento feito no painel não deve avisar
    // quem o fez. Best-effort: na Vercel usa `waitUntil` após a resposta.
    runInBackground(notifyBookingCancelledByClient(bookingId, tenantId));

    return result;
  }

  /**
   * Atualiza o status. NO_SHOW e CANCELLED têm regras extras (LAN-C5). O retorno
   * inclui withinPolicy/depositForfeited para o chamador saber o efeito, sem
   * NUNCA bloquear a transição.
   */
  async updateStatus(id: string, tenantId: string, status: string) {
    const newStatus = status.toUpperCase().replace("-", "_") as BookingStatus;
    if (!VALID_STATUSES.includes(newStatus)) {
      throw new AppError("Invalid status", 400);
    }

    const booking = await this.repo.findByIdBasic(id, tenantId);
    if (!booking) throw new AppError("Booking not found", 404);

    // Qualquer status que tire o agendamento do ar dispensa o lembrete. Sem
    // isso, cancelar às 14h um corte das 15h ainda dispararia "seu horário é
    // daqui a pouco" às 14h45.
    if (newStatus !== "CONFIRMED") {
      await cancelBookingReminder(id);
    }

    if (newStatus === "NO_SHOW") {
      const updated = await this.repo.markNoShow(id, booking.client_id);
      return { booking: updated, withinPolicy: null, depositForfeited: false, reversal: null };
    }

    if (newStatus === "CANCELLED") {
      const policyHours =
        (await this.repo.getTenantCancellationPolicyHours(tenantId)) ??
        DEFAULT_CANCELLATION_POLICY_HOURS;

      const MS_PER_HOUR = 1000 * 60 * 60;
      const hoursUntilStart =
        (new Date(booking.start_time).getTime() - Date.now()) / MS_PER_HOUR;
      const withinPolicy = hoursUntilStart >= policyHours;

      const depositPaid = Number(booking.deposit_paid);
      // Cancelamento tardio COM sinal → sinal retido. No prazo/sem sinal → nada.
      const depositForfeited = !withinPolicy && depositPaid > 0;

      // Cancelar um atendimento JÁ FINALIZADO precisa desfazer o que o checkout
      // gravou. Sem isso o valor continuava no caixa, a comissão seguia devida
      // ao barbeiro e o cliente ficava com os pontos de um corte que não houve.
      const reversal =
        booking.status === "COMPLETED"
          ? await checkoutService.reverseFinalizedBooking(id)
          : null;

      const updated = await this.repo.updateStatus(id, newStatus);
      // TODO (estorno real): withinPolicy && deposit > 0 → devolver via gateway
      // (assíncrono, no webhook REFUNDED). Aqui só sinalizamos.
      return { booking: updated, withinPolicy, depositForfeited, reversal };
    }

    const updated = await this.repo.updateStatus(id, newStatus);
    return { booking: updated, withinPolicy: null, depositForfeited: false, reversal: null };
  }
}

export const bookingService = new BookingService();
