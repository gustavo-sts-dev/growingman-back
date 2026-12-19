import { handleSchedule } from '@vercel/schedules';
import { app } from '../../src/app';
import { runSubscriptionSweep } from '../../src/modules/tenants/jobs/subscription-sweep.job';

export const POST = handleSchedule(async (metadata) => {
  app.log.info(
    {
      schedule: metadata.name,
      executionId: metadata.executionId,
      scheduledAt: metadata.scheduledAt.toISOString(),
    },
    'Iniciando varredura agendada de assinaturas (Vercel Schedules).',
  );

  await runSubscriptionSweep(app.log);
});
