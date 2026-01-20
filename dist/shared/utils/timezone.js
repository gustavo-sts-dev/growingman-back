"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getBrazilianYMD = getBrazilianYMD;
exports.parseBrazilianDate = parseBrazilianDate;
exports.getBrazilianDayStart = getBrazilianDayStart;
exports.getBrazilianDayEnd = getBrazilianDayEnd;
exports.getBrazilianNow = getBrazilianNow;
exports.createBrazilianDate = createBrazilianDate;
function getBrazilianYMD(date = new Date()) {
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
function parseBrazilianDate(dateString) {
    return new Date(`${dateString}T00:00:00.000-03:00`);
}
function getBrazilianDayStart(date = new Date()) {
    const ymd = getBrazilianYMD(date);
    return new Date(`${ymd}T00:00:00.000-03:00`);
}
function getBrazilianDayEnd(date = new Date()) {
    const ymd = getBrazilianYMD(date);
    return new Date(`${ymd}T23:59:59.999-03:00`);
}
function getBrazilianNow() {
    return new Date();
}
function createBrazilianDate(date = new Date()) {
    if (typeof date === 'string') {
        return parseBrazilianDate(date);
    }
    return date;
}
