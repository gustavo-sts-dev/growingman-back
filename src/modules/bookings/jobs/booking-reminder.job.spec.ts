import { describe, it, expect } from 'vitest';
import {
  reminderDelayMs,
  REMINDER_MINUTES_BEFORE,
  jobIdFor,
} from './booking-reminder.job';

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

/**
 * REGRESSÃO: o id do job levava o prefixo "reminder:", e o BullMQ recusa id
 * customizado que contenha dois-pontos — é o separador das chaves dele no
 * Redis. Resultado: TODO enfileiramento falhava com "Custom Id cannot contain
 * :", e o catch vazio de então engolia o erro. A fila ficou vazia sem uma única
 * linha de log dizendo por quê.
 */
describe('jobIdFor', () => {
  const BOOKING_ID = '250be64e-9eaf-418c-817a-7826ce163ff3';

  it('não contém dois-pontos — o BullMQ recusa', () => {
    expect(jobIdFor(BOOKING_ID)).not.toContain(':');
  });

  it('é determinístico: o mesmo agendamento gera sempre o mesmo id', () => {
    // É disso que dependem a não-duplicação ao reagendar e a remoção no cancelamento.
    expect(jobIdFor(BOOKING_ID)).toBe(jobIdFor(BOOKING_ID));
  });

  it('distingue agendamentos diferentes', () => {
    expect(jobIdFor(BOOKING_ID)).not.toBe(jobIdFor('outro-id'));
  });
});
