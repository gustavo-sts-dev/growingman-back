/**
 * Seleciona apenas as propriedades de `source` cujo valor NÃO é `undefined`,
 * filtradas por uma allowlist de `keys`.
 *
 * Uso principal: construir o `data` de um `prisma.*.update()` a partir de um
 * payload parcial (PATCH), garantindo que:
 *  1. Campos não enviados pelo cliente não apareçam no update (evita resetar
 *     valores para `undefined`).
 *  2. Apenas campos explicitamente permitidos sejam aceitos (mass-assignment
 *     protection — o chamador define o allowlist).
 *
 * @example
 * ```ts
 * const updateData = pickDefined(req.body, ['name', 'slug', 'theme_bg']);
 * await prisma.tenant.update({ where: { id }, data: updateData });
 * ```
 */
export function pickDefined<T extends Record<string, unknown>>(
  source: T,
  keys: readonly (keyof T)[],
): Partial<T> {
  const result: Partial<T> = {};

  for (const key of keys) {
    if (source[key] !== undefined) {
      result[key] = source[key];
    }
  }

  return result;
}
