import { Queue, Worker, type Job, type ConnectionOptions } from 'bullmq';
import Redis from 'ioredis';
import { env } from '../../../config/env';
import { prismaBase } from '../../../shared/plugins/prisma';
import { whatsappService } from '../../../shared/services/whatsapp.service';

/**
 * Lembrete de WhatsApp enviado pouco antes do atendimento.
 *
 * Base legal (LGPD): é execução do contrato que o próprio cliente pediu ao
 * agendar (Art. 7º, V) — NÃO é marketing e por isso não depende de
 * consentimento nem de opt-in. Isso o separa da mensagem de retenção de 30
 * dias, que é promocional e precisa de base própria. Manter os dois em
 * arquivos distintos é de propósito: quando o opt-out de marketing existir,
 * ele não pode desligar este lembrete por engano.
 */
export const REMINDER_MINUTES_BEFORE = 15;

const QUEUE_NAME = 'booking-reminder';

/**
 * A fila só existe quando há Redis configurado.
 *
 * O Redis é OPCIONAL neste app (o rate limit cai para memória sem ele). Se este
 * módulo abrisse conexão no import, todo ambiente sem Redis — inclusive os
 * testes — ganharia um socket tentando reconectar para sempre. Sem Redis, os
 * lembretes ficam desligados e isso é registrado no log, em vez de derrubar o
 * boot ou falhar em silêncio.
 */
let queue: Queue<ReminderPayload> | null = null;
let worker: Worker<ReminderPayload> | null = null;
let connection: Redis | null = null;
/**
 * Logger guardado no start, para `scheduleBookingReminder` e
 * `cancelBookingReminder` poderem relatar falha. Elas não recebem `request`
 * (rodam a partir do service), então não têm `req.log` à mão.
 */
let logger: JobLogger | null = null;

interface JobLogger {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
}

interface ReminderPayload {
  bookingId: string;
  tenantId: string;
}

/**
 * Id determinístico do job: reagendar não duplica, e dá para cancelar sem buscar.
 *
 * É o próprio id do agendamento, SEM prefixo. O BullMQ usa `:` como separador
 * das chaves no Redis e recusa id customizado que o contenha — o prefixo
 * `reminder:` que existia aqui fazia TODO enfileiramento falhar com
 * "Custom Id cannot contain :". Prefixo também seria redundante: a chave final
 * já nasce como `bull:booking-reminder:<id>`, com o nome da fila embutido.
 *
 * O id do agendamento é uuid, então serve sozinho como identificador único.
 */
export const jobIdFor = (bookingId: string) => bookingId;

/**
 * Quanto falta até a hora de lembrar. `null` quando essa hora já passou.
 *
 * Separado do enfileiramento para ser testável sem Redis — é onde mora a borda
 * que importa: agendamento feito com menos de 15 minutos de antecedência não
 * deve gerar lembrete nenhum. Mandar "faltam 15 minutos" para um corte que
 * começa em 2 é pior do que não mandar nada.
 */
export function reminderDelayMs(startTime: Date, now: number = Date.now()): number | null {
  const delay = startTime.getTime() - REMINDER_MINUTES_BEFORE * 60_000 - now;
  return delay > 0 ? delay : null;
}

/**
 * Sobe fila e worker. Chamado uma vez no boot (server.ts).
 * Idempotente: chamar duas vezes não cria duas instâncias.
 */
export function startBookingReminders(log: JobLogger): void {
  if (queue) return;
  logger = log;

  if (!env.REDIS_URL) {
    log.warn(
      { feature: 'booking-reminder' },
      'REDIS_URL ausente: lembretes de agendamento desligados.',
    );
    return;
  }

  // maxRetriesPerRequest: null é exigência do BullMQ para o comando BRPOPLPUSH.
  connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const conn = connection as unknown as ConnectionOptions;

  // O ioredis NÃO lança quando o Redis está inalcançável — ele reconecta em
  // segundo plano, calado. Sem estes handlers o boot anunciava "lembretes
  // ativos" e nada funcionava, sem uma linha de log explicando o porquê.
  connection.on('error', (err) => {
    log.error(
      { feature: 'booking-reminder', err: err.message },
      'Redis inacessível: lembretes NÃO serão enviados.',
    );
  });
  connection.on('ready', () => {
    log.info({ feature: 'booking-reminder' }, 'Redis conectado.');
  });

  queue = new Queue<ReminderPayload>(QUEUE_NAME, { connection: conn });

  worker = new Worker<ReminderPayload>(
    QUEUE_NAME,
    async (job: Job<ReminderPayload>) => {
      await sendReminder(job.data, log);
    },
    { connection: conn },
  );

  worker.on('failed', (job, err) => {
    log.error(
      { jobId: job?.id, bookingId: job?.data?.bookingId, err: err.message },
      'Falha ao enviar lembrete de agendamento.',
    );
  });

  // "iniciando" e não "ativos": neste ponto a conexão ainda nem foi tentada.
  // Quem confirma que está de pé é o evento `ready` acima.
  log.info(
    { feature: 'booking-reminder' },
    'Lembretes de agendamento iniciando (aguardando Redis).',
  );
}

/**
 * Agenda o lembrete para `REMINDER_MINUTES_BEFORE` minutos antes do horário.
 *
 * Silencioso por natureza: falha aqui NÃO pode derrubar a criação do
 * agendamento. Perder um lembrete é aborrecido; perder o agendamento porque o
 * Redis piscou é bem pior.
 */
export async function scheduleBookingReminder(params: {
  bookingId: string;
  tenantId: string;
  startTime: Date;
}): Promise<void> {
  if (!queue) {
    logger?.warn(
      { bookingId: params.bookingId },
      'Lembrete não agendado: fila não iniciada (sem Redis?).',
    );
    return;
  }

  const delay = reminderDelayMs(params.startTime);
  if (delay === null) {
    // Não é erro: é a regra de negócio (menos de 15 min de antecedência).
    // Mas precisa aparecer, senão "nenhum lembrete" e "lembrete quebrado"
    // ficam indistinguíveis de fora.
    logger?.info(
      { bookingId: params.bookingId, startTime: params.startTime.toISOString() },
      `Lembrete dispensado: faltam menos de ${REMINDER_MINUTES_BEFORE} min para o horário.`,
    );
    return;
  }

  try {
    await queue.add(
      'send',
      { bookingId: params.bookingId, tenantId: params.tenantId },
      {
        delay,
        jobId: jobIdFor(params.bookingId),
        removeOnComplete: true,
        // Guarda as falhas para investigação, sem encher o Redis.
        removeOnFail: 100,
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
      },
    );
    logger?.info(
      { bookingId: params.bookingId, emMs: delay },
      'Lembrete de agendamento enfileirado.',
    );
  } catch (err) {
    // NÃO relança: o agendamento já está gravado e não pode ser desfeito por
    // causa do lembrete. Mas engolir sem registrar deixava a falha invisível —
    // era o que impedia de saber por que a fila estava vazia.
    logger?.error(
      { bookingId: params.bookingId, err: (err as Error).message },
      'Falha ao enfileirar lembrete de agendamento.',
    );
  }
}

/**
 * Remove o lembrete de um agendamento que não vai mais acontecer.
 *
 * Sem isso, cancelar às 14h um corte das 15h ainda dispararia "seu horário é
 * daqui a pouco" às 14h45.
 */
export async function cancelBookingReminder(bookingId: string): Promise<void> {
  if (!queue) return;

  try {
    const job = await queue.getJob(jobIdFor(bookingId));
    await job?.remove();
  } catch (err) {
    // Idem: cancelar o agendamento não pode falhar por causa do lembrete —
    // mas a falha fica registrada, senão sobra um lembrete fantasma sem rastro.
    logger?.warn(
      { bookingId, err: (err as Error).message },
      'Falha ao remover lembrete de agendamento cancelado.',
    );
  }
}

/**
 * Reconfere o estado ANTES de enviar.
 *
 * O job foi enfileirado horas antes; nesse meio-tempo o agendamento pode ter
 * sido cancelado, remarcado ou já atendido. A remoção na hora do cancelamento
 * cobre o caminho normal, mas não cobre mudança feita direto no banco nem job
 * que estava em retry — por isso a checagem acontece nos dois lugares.
 *
 * Usa `prismaBase` (sem escopo de tenant): o worker roda fora de requisição,
 * então não existe tenantStorage. O filtro por tenant_id é explícito.
 */
async function sendReminder(
  payload: ReminderPayload,
  log: { info: (obj: unknown, msg?: string) => void },
): Promise<void> {
  const booking = await prismaBase.booking.findFirst({
    where: { id: payload.bookingId, tenant_id: payload.tenantId },
    select: {
      status: true,
      start_time: true,
      client: { select: { name: true, phone: true } },
      tenant: { select: { name: true } },
      items: {
        select: { catalog_item: { select: { name: true } } },
        take: 1,
      },
    },
  });

  if (!booking || booking.status !== 'CONFIRMED') {
    log.info(
      { bookingId: payload.bookingId, status: booking?.status ?? 'inexistente' },
      'Lembrete descartado: agendamento não está mais confirmado.',
    );
    return;
  }

  if (!booking.client?.phone) return;

  const hora = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(booking.start_time);

  const primeiroNome = booking.client.name?.trim().split(/\s+/)[0] ?? '';
  const servico = booking.items[0]?.catalog_item?.name;

  const mensagem =
    `Olá, ${primeiroNome}! Seu horário na ${booking.tenant.name} é às ${hora}` +
    (servico ? ` (${servico})` : '') +
    `.\nAté já!`;

  // Mensagem de AGENDAMENTO: sai pelo número da barbearia quando ela conectou o
  // dela, senão pelo número do sistema (ver sendFromTenant).
  await whatsappService.sendFromTenant(
    payload.tenantId,
    booking.client.phone,
    mensagem,
    'UTILITY',
  );
}

/** Encerra fila, worker e conexão no shutdown. */
export async function stopBookingReminders(): Promise<void> {
  await worker?.close();
  await queue?.close();
  connection?.disconnect();
  worker = null;
  queue = null;
  connection = null;
}
