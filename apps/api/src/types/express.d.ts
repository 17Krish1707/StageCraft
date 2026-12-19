import type { UserRole } from '../generated/prisma/enums.js';

export interface AuthenticatedUser {
  userId: string;
  role: UserRole;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthenticatedUser;
  }
}
