/**
 * Geração da grade de horários (slots) de um dia a partir do expediente do tenant.
 *
 * Substitui a antiga grade hardcoded (DEFAULT_AVAILABILITY_SLOTS). É pura e
 * testável: recebe os campos de expediente do Tenant e devolve os horários de
 * INÍCIO de slot ('HH:mm'), no fuso da barbearia.
 *
 * Regras (idênticas à grade anterior quando alimentada com os defaults do
 * schema: 08:00–18:00, almoço 12:00–13:00, intervalo 30):
 *  - Um slot de início `s` entra na grade se:
 *      s >= opening  E  s + interval <= closing   (cabe antes do fechamento)
 *      E não sobrepõe o almoço: [s, s+interval) ∩ [lunch_start, lunch_end) = ∅
 *  - Se lunch_start/lunch_end forem nulos/ausentes, não há pausa de almoço.
 */

export interface BusinessHours {
  opening_time: string; // 'HH:mm'
  closing_time: string; // 'HH:mm'
  lunch_start?: string | null;
  lunch_end?: string | null;
  slot_interval_minutes: number;
}

/** Converte 'HH:mm' em minutos do dia (0..1439). Lança se o formato for inválido. */
export function hhmmToMinutes(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`Horário inválido (esperado HH:mm): "${hhmm}"`);
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours > 23 || minutes > 59) throw new Error(`Horário fora do intervalo: "${hhmm}"`);
  return hours * 60 + minutes;
}

/** Converte minutos do dia em 'HH:mm'. */
export function minutesToHHmm(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Gera os horários de início de slot para o expediente informado.
 * `slotDurationMin` é a DURAÇÃO efetiva a caber antes do fechamento — por padrão
 * usa o próprio intervalo da grade; getAvailability pode passar a duração real do
 * serviço se quiser (mas historicamente a grade usa o passo, e o filtro por
 * duração do serviço acontece depois, na checagem de sobreposição).
 */
export function generateDaySlots(
  hours: BusinessHours,
  slotDurationMin?: number,
): string[] {
  const open = hhmmToMinutes(hours.opening_time);
  const close = hhmmToMinutes(hours.closing_time);
  const interval = hours.slot_interval_minutes > 0 ? hours.slot_interval_minutes : 30;
  const duration = slotDurationMin && slotDurationMin > 0 ? slotDurationMin : interval;

  // Almoço só é aplicado se AMBOS os limites forem válidos.
  let lunchStart: number | null = null;
  let lunchEnd: number | null = null;
  if (hours.lunch_start && hours.lunch_end) {
    lunchStart = hhmmToMinutes(hours.lunch_start);
    lunchEnd = hhmmToMinutes(hours.lunch_end);
    if (lunchEnd <= lunchStart) {
      // Intervalo de almoço malformado: ignora (sem pausa) em vez de quebrar.
      lunchStart = null;
      lunchEnd = null;
    }
  }

  const slots: string[] = [];
  for (let s = open; s + duration <= close; s += interval) {
    // Remove slots que sobrepõem o almoço [lunchStart, lunchEnd).
    if (lunchStart !== null && lunchEnd !== null) {
      const overlapsLunch = s < lunchEnd && s + duration > lunchStart;
      if (overlapsLunch) continue;
    }
    slots.push(minutesToHHmm(s));
  }
  return slots;
}
