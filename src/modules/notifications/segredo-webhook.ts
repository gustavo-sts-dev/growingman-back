import { env } from '../../config/env';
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

/**
 * Segredo do webhook do servidor DAS BARBEARIAS.
 *
 * Cai para o do sistema quando não configurado — o caso de quem roda tudo num
 * servidor só. Função, e não constante, porque os testes trocam o env entre
 * casos.
 */
export function segredoWebhookTenants(): string | undefined {
  return env.UAZAPI_TENANT_WEBHOOK_SECRET || env.UAZAPI_WEBHOOK_SECRET;
}

/**
 * O caminho recebido bate com ALGUM dos nossos segredos?
 *
 * Os dois servidores postam para a mesma rota, e ambos os segredos são nossos —
 * qual deles chegou não muda nada, porque a identidade do evento vem do token no
 * corpo, não do caminho. Sempre compara os dois, sem sair no primeiro acerto:
 * um curto-circuito reintroduziria pelo tempo de resposta exatamente o
 * vazamento que `segredoConfere` existe para evitar.
 */
export function algumSegredoConfere(recebido: string): boolean {
  const candidatos = [env.UAZAPI_WEBHOOK_SECRET, env.UAZAPI_TENANT_WEBHOOK_SECRET].filter(
    (s): s is string => !!s,
  );
  if (!candidatos.length) return false;

  return candidatos.reduce<boolean>((ok, esperado) => segredoConfere(recebido, esperado) || ok, false);
}
