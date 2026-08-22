/**
 * Cria (ou promove) o usuário SUPERADMIN que acessa o painel da plataforma.
 *
 * Local:      npx tsx src/scripts/create-superadmin.ts <email> <senha> ["Nome"] [slug]
 * Em produção: node dist/scripts/create-superadmin.js <email> <senha> ["Nome"] [slug]
 *
 * A forma de produção é diferente porque a imagem Docker copia apenas `dist/` —
 * `src/` não existe no container, e o `tsx` some no `pnpm prune --prod`. Este é
 * o ÚNICO script de `src/scripts/` versionado (ver .gitignore); os demais são
 * locais e não chegam ao servidor.
 *
 * Rodar de novo com o mesmo e-mail promove o usuário existente e troca a senha.
 *
 * LIMITAÇÃO DO SCHEMA: `User.tenant_id` é obrigatório, então não existe usuário
 * sem barbearia. O SUPERADMIN é vinculado a uma (a mais antiga, por padrão)
 * apenas para satisfazer a foreign key — o que dá acesso ao painel é o PAPEL,
 * não o vínculo: as rotas de /api/admin usam `prismaBase`, que ignora o
 * isolamento por tenant.
 *
 * Efeito colateral a conhecer: ele aparece na lista de usuários daquela
 * barbearia. Resolver de verdade exigiria tornar `tenant_id` nullable, o que
 * mexe na invariante central do multi-tenant e em todos os índices compostos.
 */
import bcrypt from 'bcryptjs';
import { prismaBase } from '../shared/plugins/prisma';

const BCRYPT_SALT_ROUNDS = 10;
const MIN_PASSWORD_LENGTH = 12;
/** `phone` é único por tenant; este marcador evita colidir com um cliente real. */
const SUPERADMIN_PHONE = 'superadmin';

async function main() {
  const [email, password, name = 'Superadmin', tenantSlug] = process.argv.slice(2);

  if (!email || !password) {
    throw new Error(
      'Uso: node dist/scripts/create-superadmin.js <email> <senha> ["Nome"] [slug]',
    );
  }
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('E-mail inválido.');
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`A senha precisa de pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
  const existing = await prismaBase.user.findFirst({ where: { email } });

  if (existing) {
    await prismaBase.user.update({
      where: { id: existing.id },
      data: { role: 'SUPERADMIN', password_hash: passwordHash, name },
    });
    console.log(`Usuário existente promovido a SUPERADMIN: ${email}`);
    return;
  }

  const tenant = tenantSlug
    ? await prismaBase.tenant.findUnique({ where: { slug: tenantSlug }, select: { id: true, slug: true } })
    : await prismaBase.tenant.findFirst({
        orderBy: { created_at: 'asc' },
        select: { id: true, slug: true },
      });

  if (!tenant) {
    throw new Error(
      tenantSlug
        ? `Barbearia "${tenantSlug}" não encontrada.`
        : 'Não há nenhuma barbearia cadastrada para vincular o SUPERADMIN.',
    );
  }

  const phoneTaken = await prismaBase.user.findFirst({
    where: { tenant_id: tenant.id, phone: SUPERADMIN_PHONE },
    select: { id: true },
  });
  if (phoneTaken) {
    throw new Error(
      `Já existe um usuário com o marcador "${SUPERADMIN_PHONE}" em "${tenant.slug}". ` +
        'Informe outra barbearia no último argumento.',
    );
  }

  await prismaBase.user.create({
    data: {
      tenant_id: tenant.id,
      email,
      name,
      role: 'SUPERADMIN',
      password_hash: passwordHash,
      phone: SUPERADMIN_PHONE,
    },
  });

  console.log(`SUPERADMIN criado: ${email} (vinculado a "${tenant.slug}")`);
}

main()
  .catch((error: Error) => {
    console.error(`Falhou: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => prismaBase.$disconnect());
