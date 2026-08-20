# Deploy do backend na EC2

O stack de produção executa API, PostgreSQL 15, Redis 7 e MinIO em Docker. O
Caddy já existente no host termina o HTTPS e encaminha somente a API e os
arquivos públicos. PostgreSQL e Redis não publicam portas; API e MinIO escutam
apenas em `127.0.0.1`.

## Estrutura instalada

- Diretório: `/home/ec2-user/growingman`
- Compose: `compose.ec2.yml`
- Segredos: `.env.production` com permissão `600`
- API: `https://grow.gustavo-s-sts.com.br`
- Caddy do host: `/home/ec2-user/Caddyfile`
- Backup anterior do Caddy: `/home/ec2-user/Caddyfile.backup-before-growingman`
- Backups diários: `/home/ec2-user/growingman/runtime-backups`

Os volumes `growingman-backend_postgres-data` e
`growingman-backend_minio-data` são externos ao Compose. Assim, até um
`docker compose down -v` não remove os dados principais.

## Pré-requisitos

- Docker e Docker Compose;
- DNS `grow.gustavo-s-sts.com.br` apontando para a EC2;
- portas 80/443 liberadas no Security Group;
- volumes externos criados antes do primeiro `up`:

```bash
docker volume create growingman-backend_postgres-data
docker volume create growingman-backend_minio-data
```

## Configuração

Gere `.env.production` a partir do ambiente atual:

```bash
node deploy/prepare-ec2-env.mjs .env .env.production
chmod 600 .env.production
docker compose --env-file .env.production -f compose.ec2.yml config --quiet
```

Como frontend e API estão em sites diferentes, produção usa cookies `Secure`
com `SameSite=None` e permite exclusivamente `https://growingman.vercel.app`
no CORS.

## Build

Em uma máquina com memória suficiente, use o Dockerfile principal:

```bash
docker build --target runner -t growingman-backend:ec2 .
```

Na EC2 pequena, compile o TypeScript antes da transferência e use a imagem
prebuilt multi-stage, que economiza memória e espaço:

```bash
pnpm typecheck
pnpm build
docker build -f deploy/Dockerfile.prebuilt -t growingman-backend:ec2 .
```

## Deploy e validação

O serviço `migrate` usa a mesma imagem da API, executa `prisma migrate deploy` e
precisa terminar com código zero antes de o serviço `app` iniciar.

```bash
cd /home/ec2-user/growingman
docker compose --env-file .env.production -f compose.ec2.yml up -d --wait
docker compose --env-file .env.production -f compose.ec2.yml ps
curl --fail https://grow.gustavo-s-sts.com.br/health/live
curl --fail https://grow.gustavo-s-sts.com.br/health/ready
```

Para logs:

```bash
docker compose --env-file .env.production -f compose.ec2.yml logs -f --tail=200 app
```

## Backup

`deploy/backup-ec2.sh` cria dumps compactados do PostgreSQL e do volume MinIO,
valida o dump e grava hashes SHA-256. Na EC2 ele roda diariamente às 06:15 UTC
(03:15 de Brasília), com retenção de sete dias.

Backup manual:

```bash
/home/ec2-user/growingman/deploy/backup-ec2.sh
```

Esses backups locais protegem contra alterações acidentais, mas não contra a
perda completa da instância. Quando houver um bucket AWS real, copie também os
backups para fora da EC2.

## Atualização segura

```bash
cd /home/ec2-user/growingman
./deploy/backup-ec2.sh
docker build -f deploy/Dockerfile.prebuilt -t growingman-backend:next .
docker tag growingman-backend:next growingman-backend:ec2
docker compose --env-file .env.production -f compose.ec2.yml up -d --wait
curl --fail https://grow.gustavo-s-sts.com.br/health/ready
```

O banco restaurado registra a migration
`20260801164243_july_version`, igual ao histórico atual do repositório.
