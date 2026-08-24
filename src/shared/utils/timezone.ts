/**
 * Formatadores criados UMA vez, no módulo.
 *
 * Construir um `Intl.DateTimeFormat` é ordens de grandeza mais caro do que
 * chamá-lo: ele carrega e resolve dados de localidade e fuso a cada `new`.
 * Estas funções criavam um formatador por chamada, e a página de análise as
 * chama TRÊS vezes por agendamento (dia, hora, dia da semana). Num período de
 * um ano com 10 mil atendimentos isso eram ~30 mil construções — medido em 11
 * segundos de resposta, com as consultas SQL somando menos de 100 ms.
 *
 * Reusar a instância não muda resultado algum: `format` é puro e sem estado.
 */
const FMT_DATA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const FMT_HORA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const FMT_DIA_SEMANA = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  weekday: 'short',
});

const DIAS_SEMANA: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

export function getBrazilianYMD(date: Date = new Date()): string {
  const parts = FMT_DATA.formatToParts(date);

  const day = parts.find(p => p.type === 'day')?.value;
  const month = parts.find(p => p.type === 'month')?.value;
  const year = parts.find(p => p.type === 'year')?.value;

  return `${year}-${month}-${day}`;
}


export function parseBrazilianDate(dateString: string): Date {
  return new Date(`${dateString}T00:00:00.000-03:00`);
}


export function getBrazilianDayStart(date: Date = new Date()): Date {
  const ymd = getBrazilianYMD(date);
  return new Date(`${ymd}T00:00:00.000-03:00`);
}


export function getBrazilianDayEnd(date: Date = new Date()): Date {
  const ymd = getBrazilianYMD(date);
  return new Date(`${ymd}T23:59:59.999-03:00`);
}


export function getBrazilianNow(): Date {
  return new Date();
}


// Extrai hora/minuto de um instante NO fuso America/Sao_Paulo.
// Necessário porque, após a correção do fuso, os instantes de agendamento
// representam o horário local da barbearia — comparar via getUTC* estaria errado.
// Usa Intl (timeZone) por ser robusto a mudanças de offset/DST, em vez de assumir -03:00.
// TODO: aceitar o fuso por-tenant quando existir; hoje fixo em America/Sao_Paulo.
export function getBrazilianTimeParts(date: Date): { hours: number; minutes: number } {
  const parts = FMT_HORA.formatToParts(date);

  const hours = Number(parts.find(p => p.type === 'hour')?.value ?? '0');
  const minutes = Number(parts.find(p => p.type === 'minute')?.value ?? '0');

  return { hours, minutes };
}


// Dia da semana (0=domingo … 6=sábado) de um instante NO fuso America/Sao_Paulo.
// Compatível com Date.getDay()/BlockedSlot.recurring_days. Usa Intl para não depender
// do fuso do servidor. TODO: fuso por-tenant quando existir.
export function getBrazilianDayOfWeek(date: Date): number {
  const weekday = FMT_DIA_SEMANA.format(date);
  return DIAS_SEMANA[weekday] ?? 0;
}


// 'HH:mm' de um instante no fuso America/Sao_Paulo (para exibição/comparação de slots).
export function getBrazilianHHmm(date: Date): string {
  const { hours, minutes } = getBrazilianTimeParts(date);
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
}


// Constrói um instante a partir de 'YYYY-MM-DD' + 'HH:mm' interpretados no fuso da
// barbearia (America/Sao_Paulo, UTC-03:00 fixo — sem DST atualmente).
// TODO: derivar o offset do fuso por-tenant quando existir, em vez de -03:00 fixo.
export function parseBrazilianDateTime(dateString: string, timeString: string): Date {
  return new Date(`${dateString}T${timeString}:00.000-03:00`);
}


export function createBrazilianDate(date: string | Date = new Date()): Date {
  if (typeof date === 'string') {
    return parseBrazilianDate(date);
  }
  return date;
}
