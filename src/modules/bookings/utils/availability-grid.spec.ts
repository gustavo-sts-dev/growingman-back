import { describe, it, expect } from 'vitest';
import {
  generateDaySlots,
  hhmmToMinutes,
  minutesToHHmm,
  type BusinessHours,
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
