import webpush, { type PushSubscription as WebPushSubscription } from 'web-push';
import { env } from '../../config/env';
import { prismaBase } from '../../shared/plugins/prisma';

/**
 * Web Push do painel (PWA): guarda as inscrições dos navegadores de admins e
 * barbeiros e entrega notificações a elas.
 *
 * Espelha a filosofia do `booking-reminder.job`: o recurso é OPCIONAL. Sem as
 * chaves VAPID, o envio vira no-op registrado no log — nunca derruba o boot nem
 * o fluxo de agendamento que o dispara.
 *
 * Usa `prismaBase` (sem escopo de tenant) de propósito: o envio roda a partir do
 * service de bookings, fora de requisição, então não há `tenantStorage`. O
 * filtro por tenant/usuário é sempre explícito.
 */

interface Logger {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
}

let logger: Logger | null = null;
let configured = false;

/** Payload que o service worker do frontend recebe no evento `push`. */
export interface PushPayload {
  title: string;
  body: string;
  /** Rota aberta ao clicar na notificação (ex.: /dashboard/agenda). */
  url?: string;
}

/**
 * Configura o VAPID uma vez, no boot (server.ts). No-op com aviso quando faltam
 * as chaves — igual ao Redis ausente nos lembretes.
 */
export function setVapid(log: Logger): void {
  logger = log;

  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    log.warn(
      { feature: 'web-push' },
      'VAPID_PUBLIC_KEY/PRIVATE_KEY ausentes: notificações push desligadas.',
    );
    return;
  }

  webpush.setVapidDetails(
    env.VAPID_SUBJECT,
    env.VAPID_PUBLIC_KEY,
    env.VAPID_PRIVATE_KEY,
  );
  configured = true;
  log.info({ feature: 'web-push' }, 'Notificações push ativas.');
}

/** Guarda (ou atualiza) a inscrição de um navegador. Upsert pelo endpoint. */
export async function saveSubscription(params: {
  tenantId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}): Promise<void> {
  await prismaBase.pushSubscription.upsert({
    where: { endpoint: params.endpoint },
    // O mesmo navegador pode reinscrever para outro usuário (logout/login na
    // mesma máquina): o update reescreve o dono, não deixa a inscrição órfã.
    create: {
      tenant_id: params.tenantId,
      user_id: params.userId,
      endpoint: params.endpoint,
      p256dh: params.p256dh,
      auth: params.auth,
      user_agent: params.userAgent ?? null,
    },
    update: {
      tenant_id: params.tenantId,
      user_id: params.userId,
      p256dh: params.p256dh,
      auth: params.auth,
      user_agent: params.userAgent ?? null,
    },
  });
}

/** Remove a inscrição de um navegador (desativar / logout). */
export async function deleteSubscription(endpoint: string): Promise<void> {
  await prismaBase.pushSubscription.deleteMany({ where: { endpoint } });
}

/**
 * Envia `payload` a TODAS as inscrições dos usuários informados.
 *
 * Nunca lança: uma falha de push não pode quebrar quem chamou (criar/cancelar
 * agendamento). Inscrição morta (404/410 do push service) é removida na hora,
 * senão o banco acumula endpoints que nunca mais entregam.
 */
export async function sendToUsers(
  userIds: string[],
  payload: PushPayload,
): Promise<void> {
  if (!configured) {
    logger?.warn({ feature: 'web-push' }, 'Push não enviado: VAPID não configurado.');
    return;
  }
  if (userIds.length === 0) return;

  const subs = await prismaBase.pushSubscription.findMany({
    where: { user_id: { in: userIds } },
    select: { endpoint: true, p256dh: true, auth: true },
  });
  if (subs.length === 0) return;

  const body = JSON.stringify(payload);

  await Promise.allSettled(
    subs.map(async (s) => {
      const subscription: WebPushSubscription = {
        endpoint: s.endpoint,
        keys: { p256dh: s.p256dh, auth: s.auth },
      };
      try {
        await webpush.sendNotification(subscription, body);
      } catch (err) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        // 404/410: o navegador descartou a inscrição (permissão revogada, app
        // desinstalado). Some com ela; qualquer outro erro é transitório e só
        // fica no log.
        if (statusCode === 404 || statusCode === 410) {
          await prismaBase.pushSubscription
            .deleteMany({ where: { endpoint: s.endpoint } })
            .catch(() => {});
        } else {
          logger?.error(
            { feature: 'web-push', statusCode, err: (err as Error).message },
            'Falha ao enviar notificação push.',
          );
        }
      }
    }),
  );
}

/** Logger do módulo (definido no boot), para camadas acima registrarem falha. */
export function pushLogger(): Logger | null {
  return logger;
}

export const pushService = {
  setVapid,
  saveSubscription,
  deleteSubscription,
  sendToUsers,
};
