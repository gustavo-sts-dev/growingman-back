import { subscriptionService } from '../services/subscription.service';
import { referralService } from '../services/referral.service';

/**
 * Varredura que suspende barbearias cuja carência acabou.
 *
 * Por que uma rotina e não um webhook: o Asaas avisa quando a cobrança VENCE,
 * mas não avisa de novo quando o prazo de tolerância termina — esse momento não
 * é um evento do gateway, é uma passagem de tempo do nosso lado. Sem alguém
 * olhando o relógio, `OVERDUE` nunca viraria `SUSPENDED` e a inadimplência
 * seguiria indefinidamente com a página pública no ar.
 *
 * `setInterval` em vez de fila: isto não depende do Redis (opcional neste app) e
 * roda no processo do servidor, que na Render é único e não hiberna no plano
 * atual. Se um dia houver mais de uma instância, todas rodam — inofensivo,
 * porque `suspendExpired` é um `updateMany` idempotente.
 */

/**
 * Uma vez por hora. A granularidade que importa é de DIAS (a carência), então
 * de hora em hora o atraso máximo é irrelevante e o custo é uma consulta
 * indexada que quase sempre não retorna nada.
 */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export type SweepLogger = {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
};

let timer: NodeJS.Timeout | null = null;

/**
 * Executa uma passagem da varredura (suspensão por inadimplência + vencimento
 * de descontos de indicação). Idempotente — pode rodar em qualquer scheduler
 * (intervalo local em `server.ts` ou Vercel Schedules em `api/schedules/`).
 */
export async function runSubscriptionSweep(log: SweepLogger): Promise<void> {
  const suspensos = await subscriptionService.suspendExpired();
  if (suspensos.length > 0) {
    log.info(
      { count: suspensos.length, tenantIds: suspensos },
      'Barbearias suspensas por inadimplência.',
    );
  }

  // Descontos de indicação que venceram, e a fila que entra no lugar deles.
  //
  // Mesma justificativa da suspensão: o fim dos 3 meses é tempo passando, não
  // evento de ninguém. Sem esta passagem, um desconto expirado continuaria
  // valendo para sempre e a fila jamais andaria.
  const reajustados = await referralService.sweepDiscounts();
  for (const tenantId of reajustados) {
    // A mensalidade mudou: precisa chegar ao Asaas, senão a barbearia segue
    // sendo cobrada pelo valor com desconto que já expirou.
    await subscriptionService.syncValue(tenantId, log);
  }
  if (reajustados.length > 0) {
    log.info(
      { count: reajustados.length, tenantIds: reajustados },
      'Descontos de indicação reavaliados.',
    );
  }
}

async function sweep(log: SweepLogger) {
  try {
    await runSubscriptionSweep(log);
  } catch (error) {
    // Nunca deixa escapar no processo persistente: uma exceção aqui viraria
    // unhandledRejection e, pelo handler do server.ts, derrubaria a API inteira.
    log.error({ err: error }, 'Falha na varredura de assinaturas vencidas.');
  }
}

export function startSubscriptionSweep(log: SweepLogger): void {
  if (timer) return;

  // Roda uma vez no boot: um deploy no meio da noite não deve adiar em uma hora
  // a suspensão de quem já passou do prazo.
  void sweep(log);

  timer = setInterval(() => void sweep(log), SWEEP_INTERVAL_MS);
  // Não segura o processo vivo no shutdown.
  timer.unref();
}

export function stopSubscriptionSweep(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
