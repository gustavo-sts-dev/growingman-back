


export function getBrazilianYMD(date: Date = new Date()): string {

  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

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


export function createBrazilianDate(date: string | Date = new Date()): Date {
  if (typeof date === 'string') {
    return parseBrazilianDate(date);
  }
  return date;
}
