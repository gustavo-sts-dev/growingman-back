import { prisma } from '../../../shared/plugins/prisma';

export class RetentionJob {
  /**
   * Função executada periodicamente (ex: diariamente às 10h)
   * Busca clientes inativos há exatos 30 dias e envia mensagem.
   */
  async processInactiveClients() {
    console.log('[RetentionJob] Iniciando varredura de clientes inativos...');
    
    // Calcula a data exata de 30 dias atrás
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    // Para pegar agendamentos do dia exato (ignora hora)
    const startOfDay = new Date(thirtyDaysAgo.setHours(0, 0, 0, 0));
    const endOfDay = new Date(thirtyDaysAgo.setHours(23, 59, 59, 999));

    // Busca tenants ativos (para poder enviar via WhatsApp usando as credenciais do tenant se houvesse no banco)
    const tenants = await prisma.tenant.findMany({
      where: { is_active: true }
    });

    let messagesSent = 0;

    for (const tenant of tenants) {
      // Clientes cujo ÚLTIMO agendamento completo foi há 30 dias
      const clients = await prisma.user.findMany({
        where: {
          tenant_id: tenant.id,
          role: 'CLIENT',
          bookings: {
            some: {
              status: 'COMPLETED',
              start_time: {
                gte: startOfDay,
                lte: endOfDay
              }
            }
          }
        },
        include: {
          bookings: {
            where: { status: 'COMPLETED' },
            orderBy: { start_time: 'desc' }
          }
        }
      });

      if (clients.length === 0) continue;

      // PERF: em vez de um findFirst por cliente dentro do loop (N+1: uma query
      // extra para CADA cliente candidato, em CADA tenant), busca de uma vez só
      // quais desses clientes têm agendamento futuro pendente/confirmado.
      const clientIds = clients.map((c) => c.id);
      const futureBookings = await prisma.booking.findMany({
        where: {
          client_id: { in: clientIds },
          start_time: { gt: new Date() },
          status: { in: ['PENDING_PAYMENT', 'CONFIRMED'] }
        },
        select: { client_id: true }
      });
      const clientsWithFutureBooking = new Set(futureBookings.map((b) => b.client_id));

      for (const client of clients) {
        // Valida se o agendamento de 30 dias atrás foi realmente o ÚLTIMO
        // E valida se ele não tem agendamentos futuros marcados
        const lastBooking = client.bookings[0];
        const hasFutureBooking = clientsWithFutureBooking.has(client.id);

        if (!hasFutureBooking && lastBooking && lastBooking.start_time >= startOfDay && lastBooking.start_time <= endOfDay) {
          // Cliente elegível para a mensagem de retenção!
          await this.sendWhatsAppMessage(client, tenant);
          messagesSent++;
        }
      }
    }

    console.log(`[RetentionJob] Finalizado. ${messagesSent} mensagens enviadas.`);
  }

  private async sendWhatsAppMessage(client: any, tenant: any) {
    const message = `Olá, ${client.name}! Faz 30 dias desde o seu último corte na ${tenant.name}. Que tal dar um trato no visual? Acesse: https://${tenant.slug || 'app'}.agende.app e use seus ${client.fidelity_points} pontos acumulados!`;

    // LGPD: o log NÃO leva telefone nem nome. Log de aplicação vai para serviço
    // de terceiro e costuma ficar retido muito além do necessário — virava dado
    // pessoal espalhado num lugar que ninguém trata como base de dados.
    // O id basta para investigar qualquer problema.
    console.log(`[Z-API STUB] Mensagem de retenção preparada para o cliente ${client.id}.`);
    void message;

    // ATENÇÃO ANTES DE LIGAR ISTO (ver roadmap de LGPD, Fase 2):
    // mensagem promocional exige base legal própria — consentimento (Art. 7º, I)
    // — e um opt-out respeitado aqui dentro. Hoje não existe nem um nem outro,
    // e este job não é agendado em lugar nenhum. Ligar sem isso cria passivo.
    //
    // if (env.ZAPI_INSTANCE_ID && env.ZAPI_TOKEN && env.ZAPI_CLIENT_TOKEN) {
    //   await fetch(`https://api.z-api.io/instances/${env.ZAPI_INSTANCE_ID}/token/${env.ZAPI_TOKEN}/send-text`, { ... })
    // }
  }
}

export const retentionJob = new RetentionJob();
