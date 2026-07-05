import "@fastify/jwt";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    // Payload assinado nos tokens (access/refresh). Campos opcionais porque o
    // refresh token carrega apenas id/type/nonce.
    payload: {
      sub?: string;
      id: string;
      tenantId?: string;
      role?: string;
      email?: string | null;
      nonce?: string;
      type: "access" | "refresh";
    };
    // Formato disponível em request.user após authenticate().
    user: {
      sub: string;
      tenantId: string;
      role: string;
      type?: string;
    };
  }
}
