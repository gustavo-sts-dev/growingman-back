"use strict";
/**
 * Utilitários para garantir o uso correto do fuso horário brasileiro (UTC-3)
 * em todos os ambientes, independente do fuso do servidor (Cloudflare/Vercel usam UTC).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.getBrazilianYMD = getBrazilianYMD;
exports.parseBrazilianDate = parseBrazilianDate;
exports.getBrazilianDayStart = getBrazilianDayStart;
exports.getBrazilianDayEnd = getBrazilianDayEnd;
exports.getBrazilianNow = getBrazilianNow;
exports.createBrazilianDate = createBrazilianDate;
/**
 * Obtém a string ISO (YYYY-MM-DD) correspondente à data no Brasil.
 * @param date Data base (default: agora)
 */
function getBrazilianYMD(date = new Date()) {
    // Converte para String Locale do Brasil para extrair os componentes corretos
    // independente do servidor ser UTC.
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
/**
 * Converte uma string de data (YYYY-MM-DD) para um objeto Date
 * representando a Meia-Noite no Brasil (00:00:00-03:00).
 * Isso resulta em T03:00:00Z no servidor (ou T00:00:00-03:00).
 */
function parseBrazilianDate(dateString) {
    // Força o offset -03:00 para garantir que seja interpretado como hora Brasil
    // Formato aceito pelo construtor Date: YYYY-MM-DDT00:00:00.000-03:00
    return new Date(`${dateString}T00:00:00.000-03:00`);
}
/**
 * Obtém o início do dia (00:00:00 BRT) para uma data dada.
 */
function getBrazilianDayStart(date = new Date()) {
    const ymd = getBrazilianYMD(date);
    return new Date(`${ymd}T00:00:00.000-03:00`);
}
/**
 * Obtém o fim do dia (23:59:59.999 BRT) para uma data dada.
 */
function getBrazilianDayEnd(date = new Date()) {
    const ymd = getBrazilianYMD(date);
    return new Date(`${ymd}T23:59:59.999-03:00`);
}
/**
 * Obtém a data/hora atual absoluta (wrapper simples para new Date, pois Date é absoluto).
 * Se precisar apenas do valor visual "Agora no Brasil", use getBrazilianYMD.
 */
function getBrazilianNow() {
    return new Date();
}
/**
 * @deprecated Use parseBrazilianDate se tiver string, ou getBrazilianDayStart se tiver Date.
 * Mantido para compatibilidade se algo usar, mas refatorado para ser seguro.
 */
function createBrazilianDate(date = new Date()) {
    if (typeof date === 'string') {
        return parseBrazilianDate(date);
    }
    return date;
}
