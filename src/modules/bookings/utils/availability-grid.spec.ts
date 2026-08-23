import { describe, it, expect } from 'vitest';
import {
  generateDaySlots,
  hhmmToMinutes,
  minutesToHHmm,
  type BusinessHours,
  hoursForWeekday,
  SATURDAY,
} from './availability-grid';

// Grade histórica hardcoded que este helper substitui — a fonte da verdade do
// teste de regressão: com os defaults do schema, a grade DEVE ser idêntica.
const LEGACY_GRID = [
  '08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
  '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30',
  '17:00', '17:30',
];

const DEFAULTS: BusinessHours = {
  opening_time: '08:00',
  closing_time: '18:00',
  lunch_start: '12:00',
  lunch_end: '13:00',
  slot_interval_minutes: 30,
};

describe('availability-grid', () => {
  describe('hhmmToMinutes / minutesToHHmm', () => {
    it('converte ida e volta', () => {
      expect(hhmmToMinutes('08:00')).toBe(480);
      expect(hhmmToMinutes('12:30')).toBe(750);
      expect(minutesToHHmm(480)).toBe('08:00');
      expect(minutesToHHmm(1050)).toBe('17:30');
    });

    it('rejeita formato inválido', () => {
      expect(() => hhmmToMinutes('8:00')).toThrow();
      expect(() => hhmmToMinutes('25:00')).toThrow();
      expect(() => hhmmToMinutes('abc')).toThrow();
    });
  });

  describe('generateDaySlots', () => {
    it('REGRESSÃO: os defaults reproduzem EXATAMENTE a grade histórica', () => {
      expect(generateDaySlots(DEFAULTS)).toEqual(LEGACY_GRID);
    });

    it('sem almoço (lunch null) inclui os slots do meio-dia', () => {
      const noLunch = { ...DEFAULTS, lunch_start: null, lunch_end: null };
      const slots = generateDaySlots(noLunch);
      expect(slots).toContain('12:00');
      expect(slots).toContain('12:30');
      // Continua respeitando abertura/fechamento.
      expect(slots[0]).toBe('08:00');
      expect(slots[slots.length - 1]).toBe('17:30');
    });

    it('intervalo customizado (60min) gera slots de hora em hora', () => {
      const hourly = { ...DEFAULTS, slot_interval_minutes: 60 };
      expect(generateDaySlots(hourly)).toEqual([
        '08:00', '09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00',
      ]);
    });

    it('expediente reduzido (10:00–14:00, sem almoço)', () => {
      const short: BusinessHours = {
        opening_time: '10:00',
        closing_time: '14:00',
        lunch_start: null,
        lunch_end: null,
        slot_interval_minutes: 30,
      };
      expect(generateDaySlots(short)).toEqual([
        '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30',
      ]);
    });

    it('não gera slot cujo fim ultrapassa o fechamento', () => {
      const short: BusinessHours = {
        opening_time: '17:00',
        closing_time: '18:00',
        lunch_start: null,
        lunch_end: null,
        slot_interval_minutes: 45,
      };
      // 17:00 (fim 17:45 ≤ 18:00) entra; 17:45 (fim 18:30 > 18:00) não.
      expect(generateDaySlots(short)).toEqual(['17:00']);
    });

    it('almoço malformado (fim <= início) é ignorado, sem quebrar', () => {
      const bad = { ...DEFAULTS, lunch_start: '13:00', lunch_end: '12:00' };
      const slots = generateDaySlots(bad);
      // Sem pausa válida → grade completa 08:00..17:30 sem buraco.
      expect(slots).toContain('12:00');
      expect(slots).toHaveLength(20); // 08:00..17:30, passo 30 = 20 slots
    });
  });
});

describe('hoursForWeekday', () => {
  const base = {
    opening_time: '08:00',
    closing_time: '18:00',
    lunch_start: '12:00',
    lunch_end: '13:00',
    slot_interval_minutes: 30,
    open_weekdays: [1, 2, 3, 4, 5, 6],
  };

  it('devolve null no dia em que a barbearia não abre', () => {
    // Domingo (0) fora de open_weekdays.
    expect(hoursForWeekday(base, 0)).toBeNull();
  });

  it('devolve o expediente geral num dia comum', () => {
    expect(hoursForWeekday(base, 3)).toEqual({
      opening_time: '08:00',
      closing_time: '18:00',
      lunch_start: '12:00',
      lunch_end: '13:00',
      slot_interval_minutes: 30,
    });
  });

  it('sábado usa o horário próprio quando configurado', () => {
    const r = hoursForWeekday(
      { ...base, saturday_opening_time: '09:00', saturday_closing_time: '13:00' },
      SATURDAY,
    );
    expect(r).toMatchObject({ opening_time: '09:00', closing_time: '13:00' });
  });

  it('o almoço do sábado NÃO herda o geral', () => {
    // Uma barbearia que abre só das 9 às 13 no sábado perderia metade do
    // expediente para uma pausa que ela nunca configurou para esse dia.
    const r = hoursForWeekday(
      { ...base, saturday_opening_time: '09:00', saturday_closing_time: '13:00' },
      SATURDAY,
    );
    expect(r).toMatchObject({ lunch_start: null, lunch_end: null });
  });

  it('sábado aceita almoço próprio', () => {
    const r = hoursForWeekday(
      {
        ...base,
        saturday_opening_time: '08:00',
        saturday_closing_time: '16:00',
        saturday_lunch_start: '11:00',
        saturday_lunch_end: '11:30',
      },
      SATURDAY,
    );
    expect(r).toMatchObject({ lunch_start: '11:00', lunch_end: '11:30' });
  });

  it('meia configuração de sábado cai no expediente geral', () => {
    // Só abertura, sem fechamento: aceitar isso obrigaria a inventar o outro
    // limite, e a barbearia descobriria o palpite pela agenda.
    const r = hoursForWeekday({ ...base, saturday_opening_time: '09:00' }, SATURDAY);
    expect(r).toMatchObject({ opening_time: '08:00', closing_time: '18:00' });
  });

  it('sábado fechado vence o horário próprio', () => {
    const r = hoursForWeekday(
      {
        ...base,
        open_weekdays: [1, 2, 3, 4, 5],
        saturday_opening_time: '09:00',
        saturday_closing_time: '13:00',
      },
      SATURDAY,
    );
    expect(r).toBeNull();
  });

  it('a grade do sábado curto sai certa de ponta a ponta', () => {
    const r = hoursForWeekday(
      { ...base, saturday_opening_time: '09:00', saturday_closing_time: '11:00' },
      SATURDAY,
    );
    expect(generateDaySlots(r!)).toEqual(['09:00', '09:30', '10:00', '10:30']);
  });
});
