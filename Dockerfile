# Estágio de Build
FROM node:22-alpine AS builder

# Instala o pnpm globalmente
RUN corepack enable && corepack prepare pnpm@latest --activate

WORKDIR /usr/src/app

# Copia arquivos de definição de pacote
COPY package.json pnpm-lock.yaml ./

# Instala todas as dependências (incluindo devDependencies para o build)
RUN pnpm install --frozen-lockfile

# Copia o código fonte e configurações
COPY tsconfig.json ./
COPY src ./src

# Executa o build (compilação TypeScript)
RUN pnpm run build

# Remove dependências de dev para manter a imagem limpa, reinstalando apenas prod
RUN pnpm prune --prod

# ---

# Estágio de Produção
FROM node:22-alpine AS runner

WORKDIR /usr/src/app

# Definir NODE_ENV para produção
ENV NODE_ENV=production

# Cria usuário não-root (boa prática de segurança)
# A imagem alpine do node já vem com usuário 'node', vamos apenas garantir permissões corretas
RUN chown -R node:node /usr/src/app

# Copia apenas os arquivos necessários do estágio de build
COPY --from=builder --chown=node:node /usr/src/app/package.json ./
COPY --from=builder --chown=node:node /usr/src/app/node_modules ./node_modules
COPY --from=builder --chown=node:node /usr/src/app/dist ./dist

# Garante que scripts sejam executáveis
COPY --from=builder --chown=node:node /usr/src/app/package.json ./

# Define o usuário para executar a aplicação
USER node

# Expõe a porta que a aplicação usa (ajuste conforme necessário, padrão costuma ser 3000 ou definido via ENV)
EXPOSE 3333

# Comando para iniciar a aplicação
CMD ["node", "dist/server.js"]
