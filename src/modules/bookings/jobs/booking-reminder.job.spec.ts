import { describe, it, expect } from 'vitest';
import { reminderDelayMs, REMINDER_MINUTES_BEFORE } from './booking-reminder.job';

const MIN = 60_000;
const AGORA = new Date('2026-02-03T14:00:00.000-03:00').getTime();

/** Instante `minutos` à frente de AGORA. */
const daquiA = (minutos: number) => new Date(AGORA + minutos * MIN);

describe('reminderDelayMs', () => {
  it('agenda para 15 minutos antes do horário', () => {
    // Corte às 15h (60 min à frente) → lembrete em 45 min.
    expect(reminderDelayMs(daquiA(60), AGORA)).toBe(45 * MIN);
  });

  it('usa a constante, não um 15 solto no cálculo', () => {
    // Trava a coerência: mudar REMINDER_MINUTES_BEFORE muda o resultado.
    const emDuasHoras = daquiA(120);
    expect(reminderDelayMs(emDuasHoras, AGORA)).toBe(
      (120 - REMINDER_MINUTES_BEFORE) * MIN,
    );
  });

  it.each([
    ['exatamente na hora do lembrete', 15],
    ['com menos de 15 min de antecedência', 10],
    ['daqui a um minuto', 1],
  ])('não agenda quando o corte é %s', (_caso, minutos) => {
    // A hora de lembrar já passou. Mandar "faltam 15 minutos" para um corte que
    // começa em 2 é pior do que não mandar nada.
    expect(reminderDelayMs(daquiA(minutos), AGORA)).toBeNull();
  });

  it('não agenda para horário no passado', () => {
    expect(reminderDelayMs(daquiA(-30), AGORA)).toBeNull();
  });

  it('aguenta agendamento distante sem estourar', () => {
    // Cinco dias é o teto da janela de antecedência (MAX_ADVANCE_DAYS).
    const cincoDias = daquiA(5 * 24 * 60);
    expect(reminderDelayMs(cincoDias, AGORA)).toBe(
      (5 * 24 * 60 - REMINDER_MINUTES_BEFORE) * MIN,
    );
  });
});
