import { timingSafeEqual } from 'node:crypto';

/**
 * Compara em tempo constante.
 *
 * `===` em string vaza o tamanho do prefixo correto pelo tempo de resposta, o
 * que permite descobrir o segredo caractere a caractere. O buffer de tamanho
 * diferente é tratado antes porque `timingSafeEqual` lança nesse caso.
 *
 * Vive fora dos controllers porque Z-API e uazapi usam a mesma defesa — duas
 * cópias de uma comparação de segredo é como uma delas acaba virando `===`.
 */
export function segredoConfere(recebido: string, esperado: string): boolean {
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
