import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    environment: 'node',
    // Só rodamos os specs do fonte; ignoramos os .js compilados em dist/
    include: ['src/**/*.{test,spec}.ts'],
    exclude: ['**/node_modules/**', 'dist/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
    },
    // Executar testes antes do deploy é o objetivo, então vamos garantir que eles sejam rápidos
    testTimeout: 10000,
  },
});
