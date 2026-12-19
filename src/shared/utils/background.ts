import { waitUntil } from '@vercel/functions';

/**
 * Mantém uma tarefa em segundo plano viva após o envio da resposta HTTP.
 *
 * Na Vercel (Fluid Compute / serverless), delega para `waitUntil` para que o
 * runtime não congele a função antes de a Promise terminar; fora da Vercel
 * (`server.ts` / testes), `waitUntil` é no-op e a execução segue normalmente.
 */
export function runInBackground(
  task: Promise<unknown>,
  onError?: (error: unknown) => void,
): void {
  const safeTask = task.catch((error) => {
    if (onError) {
      onError(error);
      return;
    }
    console.error('[background] Unhandled background task error:', error);
  });

  waitUntil(safeTask);
}
