import crypto from 'crypto';

/**
 * Validação da assinatura (x-signature) dos webhooks do Mercado Pago.
 *
 * Algoritmo (doc oficial MP — Webhooks/IPN):
 *  - Header `x-signature`: `ts=<timestamp>,v1=<hash-hex>`
 *  - Header `x-request-id`: id da requisição
 *  - Manifesto assinado: `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
 *    (o `data.id` alfanumérico é comparado em minúsculas pelo MP; ids puramente
 *    numéricos ficam inalterados — normalizamos para minúsculas por segurança)
 *  - Assinatura esperada = HMAC-SHA256(secret, manifesto), hex.
 *  - Comparação em tempo constante (timing-safe) contra o `v1` recebido.
 *
 * Retorna `true` só quando a assinatura confere. Qualquer parte ausente/malformada
 * resulta em `false` — o chamador decide a política (rejeitar quando o secret
 * está configurado; prosseguir apenas em dev sem secret).
 */
export function verifyMercadoPagoSignature(params: {
  secret: string;
  signatureHeader: string | undefined;
  requestId: string | undefined;
  dataId: string | undefined;
}): boolean {
  const { secret, signatureHeader, requestId, dataId } = params;

  if (!secret || !signatureHeader || !dataId) return false;

  // Parseia "ts=...,v1=..." em pares chave/valor (ordem/whitespace tolerantes).
  const parts = signatureHeader.split(',');
  let ts: string | undefined;
  let v1: string | undefined;
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === 'ts') ts = value;
    else if (key === 'v1') v1 = value;
  }

  if (!ts || !v1) return false;

  // Manifesto exatamente na forma esperada pelo MP. `request-id` pode faltar em
  // algumas notificações; nesse caso o segmento é omitido conforme a doc.
  const normalizedId = String(dataId).toLowerCase();
  const manifest =
    `id:${normalizedId};` +
    (requestId ? `request-id:${requestId};` : '') +
    `ts:${ts};`;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(manifest)
    .digest('hex');

  // timingSafeEqual exige buffers do mesmo tamanho; se o v1 recebido tiver
  // comprimento diferente, já é inválido (e evita exceção do timingSafeEqual).
  const expectedBuf = Buffer.from(expected, 'hex');
  const receivedBuf = Buffer.from(v1, 'hex');
  if (expectedBuf.length !== receivedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}
