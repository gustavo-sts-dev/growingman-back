import bcrypt from 'bcryptjs';

(async () =>
  console.log(
    await bcrypt.compare(
      "igornatal1998",
      "2b$12$RM7sxRn165WdqPLjHtRk2ufj5R9u0m3f6k8zIdMcnUmt52bza/61a",
    ),
  ))();