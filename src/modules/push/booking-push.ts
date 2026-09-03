import { Role } from '@prisma/client';
import { prismaBase } from '../../shared/plugins/prisma';
import { pushLogger, sendToUsers, type PushPayload } from './push.service';

/**
 * Notificações push de agendamento para a EQUIPE (não para o cliente — este já
 * recebe WhatsApp). Destinatários: o barbeiro do horário + os admins do tenant.
 *
 * Best-effort por natureza: chamado com `void` a partir do `booking.service`,
 * nunca bloqueia nem quebra a criação/cancelamento do agendamento. Qualquer
 * falha fica no log; perder um push é aborrecido, perder o agendamento é grave.
 */

const URL_AGENDA = '/dashboard/agenda';

/** Hora do atendimento no fuso de Brasília — mesmo padrão do booking-reminder. */
function formatHora(start: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(start);
}

interface BookingContext {
  hora: string;
  clienteNome: string;
  /** Ids de User: barbeiro(s) do agendamento + admins do tenant, deduplicados. */
  recipientUserIds: string[];
}

/**
 * Resolve quem recebe e os dados da notificação, com `prismaBase` (fora de
 * requisição) e filtro explícito por tenant. Devolve `null` quando o
 * agendamento não existe ou não há ninguém para avisar.
 */
async function loadContext(
  bookingId: string,
  tenantId: string,
): Promise<BookingContext | null> {
  const booking = await prismaBase.booking.findFirst({
    where: { id: bookingId, tenant_id: tenantId },
    select: {
      start_time: true,
      client: { select: { name: true } },
      items: { select: { barber_profile: { select: { user_id: true } } } },
    },
  });
  if (!booking) return null;

  const admins = await prismaBase.user.findMany({
    where: { tenant_id: tenantId, role: Role.TENANT_ADMIN },
    select: { id: true },
  });

  const barberUserIds = booking.items.map((i) => i.barber_profile.user_id);
  const recipientUserIds = [
    ...new Set([...admins.map((a) => a.id), ...barberUserIds]),
  ];
  if (recipientUserIds.length === 0) return null;

  const primeiroNome = booking.client?.name?.trim().split(/\s+/)[0] ?? 'Cliente';

  return {
    hora: formatHora(booking.start_time),
    clienteNome: primeiroNome,
    recipientUserIds,
  };
}

async function notify(
  bookingId: string,
  tenantId: string,
  build: (ctx: BookingContext) => PushPayload,
): Promise<void> {
  try {
    const ctx = await loadContext(bookingId, tenantId);
    if (!ctx) return;
    await sendToUsers(ctx.recipientUserIds, build(ctx));
  } catch (err) {
    pushLogger()?.error(
      { bookingId, err: (err as Error).message },
      'Falha ao notificar equipe sobre agendamento.',
    );
  }
}

/** Novo agendamento criado (rota pública). */
export function notifyBookingCreated(
  bookingId: string,
  tenantId: string,
): Promise<void> {
  return notify(bookingId, tenantId, (ctx) => ({
    title: 'Novo agendamento',
    body: `${ctx.clienteNome} agendou para as ${ctx.hora}.`,
    url: URL_AGENDA,
  }));
}

/** Cancelamento feito pelo PRÓPRIO cliente na página pública. */
export function notifyBookingCancelledByClient(
  bookingId: string,
  tenantId: string,
): Promise<void> {
  return notify(bookingId, tenantId, (ctx) => ({
    title: 'Agendamento cancelado',
    body: `${ctx.clienteNome} cancelou o horário das ${ctx.hora}.`,
    url: URL_AGENDA,
  }));
}
