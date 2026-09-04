import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { env } from '../../config/env';

/**
 * Cifra de segredos guardados em repouso (SEC-6-1).
 *
 * Alvo imediato: os tokens do Mercado Pago no Tenant. O `mp_refresh_token` é uma
 * credencial de LONGA duração — quem o roubasse acessaria a conta MP do dono
 * indefinidamente. Um dump do banco não pode entregar isso em texto puro.
 *
 * AES-256-GCM: além de cifrar, AUTENTICA (a auth tag detecta adulteração do
 * ciphertext). IV aleatório por operação — cifrar o mesmo token duas vezes produz
 * saídas diferentes, então não dá para inferir nada comparando registros.
 *
 * Formato: base64(iv).base64(authTag).base64(ciphertext) — tudo num VarChar.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // recomendado para GCM
const PREFIX = 'enc:v1:'; // marca o que já está cifrado (ver isEncrypted)

/**
 * Deriva a chave de 32 bytes. Aceita ENCRYPTION_KEY em base64 (32 bytes exatos)
 * ou qualquer string, normalizada por SHA-256 — assim uma chave mal formatada não
 * derruba o boot, mas continua sendo 256 bits de verdade.
 */
function getKey(): Buffer {
  const raw = env.ENCRYPTION_KEY;
  if (!raw) {
    throw new Error(
      'ENCRYPTION_KEY não configurada — necessária para cifrar segredos (ex.: tokens do Mercado Pago).',
    );
  }

  const fromBase64 = Buffer.from(raw, 'base64');
  if (fromBase64.length === 32) return fromBase64;

  return createHash('sha256').update(raw).digest();
}

/**
 * Impressão determinística de um segredo, para BUSCA — nunca para guardar no
 * lugar do valor.
 *
 * Existe porque `encrypt` usa IV aleatório: cifrar o mesmo token duas vezes dá
 * saídas diferentes, então não dá para achar um registro pelo ciphertext. O
 * webhook da uazapi chega com o token da instância no corpo e precisa descobrir
 * de qual barbearia é — com o hash indexado isso é uma consulta, sem decifrar a
 * base inteira a cada evento.
 *
 * SHA-256 puro (sem sal) porque o valor de entrada é um token aleatório de alta
 * entropia, não senha de usuário: não há dicionário para atacar, e o sal
 * quebraria justamente a propriedade de que o mesmo token sempre dá o mesmo
 * hash — que é o ponto.
 */
export function fingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);

  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString('base64')}.${authTag.toString('base64')}.${ciphertext.toString('base64')}`;
}

/** True se o valor foi cifrado por nós (vs. um segredo legado, em plaintext). */
export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

/**
 * Decifra. Valor sem o prefixo é tratado como LEGADO (plaintext gravado antes
 * desta trilha) e devolvido como está — do contrário, tenants já conectados
 * parariam de receber pagamentos na hora do deploy.
 */
export function decrypt(value: string): string {
  if (!isEncrypted(value)) return value;

  const [ivB64, tagB64, dataB64] = value.slice(PREFIX.length).split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Valor cifrado malformado.');
  }

  const decipher = createDecipheriv(ALGORITHM, getKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));

  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
