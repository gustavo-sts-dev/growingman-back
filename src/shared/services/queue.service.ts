import { Queue, Worker, Job, ConnectionOptions } from 'bullmq';
import Redis from 'ioredis';
import { env } from '../../config/env';
import { prisma, tenantStorage } from '../plugins/prisma';
import { asaasService } from '../../modules/payments/services/asaas.service';

// 1. Configuração do Redis connection (O BullMQ exige ioredis)
// Usamos a porta padrão 6379, mas caso estejamos em ambiente local com a porta alterada via Docker
// O cast é necessário por divergência de tipos entre a versão do ioredis embutida
// no bullmq e a instalada no projeto.
const redisConnection = new Redis(env.REDIS_URL || 'redis://localhost:6380', {
  maxRetriesPerRequest: null,
}) as unknown as ConnectionOptions;

// 2. Instanciação da Fila de Expiração de Bookings
export const bookingExpirationQueue = new Queue('booking-expiration', {
  connection: redisConnection,
});

// 3. Tipagem do Payload do Job
interface BookingExpirationPayload {
  bookingId: string;
  tenantId: string;
}

// 4. O Worker que consome a fila assincronamente
export const bookingExpirationWorker = new Worker<BookingExpirationPayload>(
  'booking-expiration',
  async (job: Job<BookingExpirationPayload>) => {
    const { bookingId, tenantId } = job.data;
    console.log(`[Worker] Verificando pagamento do booking: ${bookingId}`);

    // Injetamos o tenantId no contexto do Prisma para garantir RLS
    await tenantStorage.run({ tenantId }, async () => {
      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
        include: {
          payments: true,
          tenant: true,
        },
      });

      if (!booking) return;

      if (booking.status === 'CONFIRMED') {
        console.log(`[Worker] Pagamento já confirmado. Agendamento seguro.`);
        return;
      }

      if (booking.status === 'PENDING_PAYMENT') {
        console.log(`[Worker] Pagamento não detectado a tempo. Cancelando...`);

        // Deleta a cobrança no Asaas (se ela existir)
        const activePayment = booking.payments.find(p => p.status === 'PENDING');
        if (activePayment && activePayment.gateway_transaction_id) {
          try {
            // O serviço do Asaas agora deve usar a chave da barbearia
            const tenantApiKey = booking.tenant.asaas_wallet_id; 
            if (tenantApiKey) {
               await asaasService.deletePixPayment(activePayment.gateway_transaction_id, tenantApiKey);
            }
          } catch (error) {
            console.error(`Falha ao cancelar cobrança Asaas: ${error}`);
          }
        }

        // Exclui ou marca como cancelado no banco, liberando o slot
        await prisma.booking.update({
          where: { id: bookingId },
          data: { status: 'CANCELLED' },
        });

        console.log(`[Worker] Booking ${bookingId} cancelado. Horário liberado!`);
      }
    });
  },
  { connection: redisConnection }
);

bookingExpirationWorker.on('completed', job => {
  console.log(`Job finalizado com sucesso: ${job.id}`);
});
bookingExpirationWorker.on('failed', (job, err) => {
  console.error(`Job falhou: ${job?.id} com erro ${err.message}`);
});
