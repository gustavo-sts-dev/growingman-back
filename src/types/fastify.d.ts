import "@fastify/jwt";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: {
      id: string;
      role?: "admin" | "barber"; 
      email?: string;
      nonce?: string;
      type: "access" | "refresh";
    };
    user: {
      id: string;
      role: "admin" | "barber";
      email: string;
      type: "access" | "refresh";
    };
  }
}
