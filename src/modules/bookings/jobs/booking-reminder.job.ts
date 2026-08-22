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

interface ReminderPayload {
  bookingId: string;
  tenantId: string;
}

/** Id determinístico: reagendar não duplica, e dá para cancelar sem buscar. */
const jobIdFor = (bookingId: string) => `reminder:${bookingId}`;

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
export function startBookingReminders(log: {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
}): void {
  if (queue) return;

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

  log.info({ feature: 'booking-reminder' }, 'Lembretes de agendamento ativos.');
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
  if (!queue) return;

  const delay = reminderDelayMs(params.startTime);
  if (delay === null) return;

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
  } catch {
    // Engolido de propósito — ver docblock.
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
  } catch {
    // Idem: cancelar o agendamento não pode falhar por causa do lembrete.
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

  await whatsappService.sendText(booking.client.phone, mensagem);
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
