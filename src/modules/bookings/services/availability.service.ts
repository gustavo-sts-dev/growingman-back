import { bookingService, intervalsOverlap } from './booking.service';
import {
  generateDaySlots,
  hoursForWeekday,
  type TenantSchedule,
} from '../utils/availability-grid';
import {
  getBrazilianDayOfWeek,
  getBrazilianTimeParts,
  getBrazilianYMD,
} from '../../../shared/utils/timezone';

/**
 * "Quais horários estão livres?" — uma resposta só, para todos que perguntam.
 *
 * Nasceu dentro do controller de `GET /bookings/availability`, servindo a página
 * pública e o painel. Saiu de lá quando o agente de IA passou a precisar da
 * mesma resposta: uma segunda implementação divergiria da primeira no primeiro
 * ajuste de regra, e o agente ofereceria horário que a criação recusa — o pior
 * jeito de errar, porque o cliente já ouviu "confirmado".
 *
 * O controller agora delega para cá. A lógica é a mesma, linha por linha.
 */

/**
 * Expediente-padrão (fallback) — reproduz a grade histórica: 08:00–18:00, almoço
 * 12:00–13:00, slots de 30min. Usado só se o tenant do barbeiro não for
 * resolvido: o fallback não pode fechar a agenda de quem ele nem identificou.
 */
export const DEFAULT_BUSINESS_HOURS: TenantSchedule = {
  opening_time: '08:00',
  closing_time: '18:00',
  lunch_start: '12:00',
  lunch_end: '13:00',
  slot_interval_minutes: 30,
  open_weekdays: [0, 1, 2, 3, 4, 5, 6],
};

export interface ConsultaDisponibilidade {
  tenantId: string;
  /** User id do barbeiro (não o barber_profile_id). */
  barberId: string;
  /** AAAA-MM-DD no fuso da barbearia. */
  date: string;
  /** Vazio = duração padrão. A duração muda quais slots cabem. */
  serviceIds?: string[];
}

export class AvailabilityService {
  /**
   * Horários livres em 'HH:mm'. Lista vazia é resposta legítima: barbeiro
   * inexistente, dia fechado, ou agenda cheia — nenhum deles é erro.
   *
   * Precisa rodar DENTRO do contexto de tenant (tenantStorage), porque as
   * consultas abaixo são escopadas.
   */
  async slotsLivres(consulta: ConsultaDisponibilidade): Promise<string[]> {
    const { tenantId, barberId, date, serviceIds = [] } = consulta;

    // Âncora ao meio-dia BR do dia pedido, para não virar a data em UTC.
    const dayAnchor = new Date(`${date}T12:00:00.000-03:00`);

    // Disponibilidade e criação precisam falar do MESMO barbeiro: o chamador
    // manda o User id, e getBusyIntervals precisa do barber_profile_id.
    const [barberProfileId, businessHours] = await Promise.all([
      bookingService.getBarberProfileId(barberId, tenantId),
      bookingService.getBusinessHoursByBarber(barberId),
    ]);
    if (!barberProfileId) return [];

    // Expediente do DIA pedido: a barbearia pode não abrir nesse dia da semana,
    // ou ter horário próprio de sábado. O dia da semana sai do fuso da
    // barbearia, não do fuso do servidor.
    const diaDaSemana = getBrazilianDayOfWeek(dayAnchor);
    const expedienteDoDia = hoursForWeekday(
      businessHours ?? DEFAULT_BUSINESS_HOURS,
      diaDaSemana,
    );
    if (!expedienteDoDia) return [];

    const allSlots = generateDaySlots(expedienteDoDia);

    // A DURAÇÃO importa: um slot só está livre se [slot, slot+duração) não
    // sobrepõe nada. Comparar só o início deixaria marcar um corte de 1h às
    // 17:30 numa barbearia que fecha às 18h.
    const durationMin = await bookingService.getServicesDuration(serviceIds, tenantId);

    // Fonte ÚNICA de "ocupado" (agendamentos + bloqueios), a mesma do create.
    const busy = await bookingService.getBusyIntervals(barberProfileId, dayAnchor);

    // "Hoje" e "agora" no fuso da barbearia, via Intl — não o fuso do servidor.
    const now = new Date();
    const isToday = date === getBrazilianYMD(now);
    const { hours: currentHour, minutes: currentMinute } = getBrazilianTimeParts(now);
    const nowMin = currentHour * 60 + currentMinute;

    return allSlots.filter((slot) => {
      const [h, m] = slot.split(':').map(Number);
      const slotStart = h * 60 + m;
      const slotEnd = slotStart + durationMin;

      // Passado (só hoje): o slot precisa começar depois do horário atual.
      if (isToday && slotStart <= nowMin) return false;

      return !busy.some((b) => intervalsOverlap(slotStart, slotEnd, b.startMin, b.endMin));
    });
  }
}

export const availabilityService = new AvailabilityService();
