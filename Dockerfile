# syntax=docker/dockerfile:1.7

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

# Sem isto o corepack pode ficar esperando confirmação ao baixar o pnpm e o
# build trava em silêncio — não há TTY para responder. CI=true põe as demais
# ferramentas em modo não-interativo pela mesma razão.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
ENV CI=true

RUN corepack enable && corepack prepare pnpm@10.24.0 --activate

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app


FROM base AS dependencies

COPY package.json pnpm-lock.yaml ./

# `--reporter=append-only`: o padrão do pnpm é um spinner de TTY, que no log do
# Render não imprime nada. São 590 pacotes — sem isto o passo fica minutos mudo
# e é impossível distinguir "instalando" de "travado".
#
# `--ignore-scripts`: neste estágio só existem package.json e o lockfile. O
# `postinstall` do projeto roda `prisma generate`, que precisa de prisma/schema
# — copiado apenas no estágio seguinte. A geração acontece lá, explicitamente.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --reporter=append-only


FROM dependencies AS builder

# 1536 era mais do que o builder do plano free tem, então o V8 crescia até ser
# abortado em vez de coletar lixo. Depois de trocar o barril `googleapis` pelo
# pacote com escopo, o build passa com 512 — 1024 deixa folga com margem.
ENV NODE_OPTIONS=--max-old-space-size=1024

COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json tsconfig.typecheck.json ./
COPY src ./src

RUN pnpm prisma:generate
RUN pnpm build
RUN pnpm prune --prod


FROM base AS runner

ENV NODE_ENV=production
ENV PORT=3333

RUN apt-get update \
    && apt-get install -y --no-install-recommends dumb-init \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/prisma ./prisma
COPY --from=builder --chown=node:node /app/prisma.config.ts ./prisma.config.ts

USER node

EXPOSE 3333

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3333}/health/ready`).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

STOPSIGNAL SIGTERM
ENTRYPOINT ["dumb-init", "--"]

# As migrations rodam aqui, e não num pre-deploy do host, porque o plano free do
# Render não executa `preDeployCommand`. `migrate deploy` é idempotente: em start
# sem novidade ele não faz nada. Se o banco estiver fora, o container sai e o
# Render tenta de novo — melhor do que servir com o schema atrasado.
#
# O `exec` é essencial: sem ele o `sh` continua como PID do processo e engole o
# SIGTERM, quebrando o graceful shutdown implementado no server.ts.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && exec node dist/server.js"]
