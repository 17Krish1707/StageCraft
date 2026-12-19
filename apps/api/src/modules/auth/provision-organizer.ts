import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import { hashPassword, type SafeUserProfile } from './auth.service.js';

export const provisionOrganizerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Organizer name must be at least 2 characters long.')
    .max(100, 'Organizer name must not exceed 100 characters.'),
  email: z.string().trim().toLowerCase().email('Organizer email must be valid.'),
  password: z
    .string()
    .min(8, 'Organizer password must be at least 8 characters long.')
    .max(128, 'Organizer password must not exceed 128 characters.'),
});

export type ProvisionOrganizerInput = z.infer<typeof provisionOrganizerSchema>;

export interface ProvisionOrganizerResult {
  outcome: 'CREATED' | 'UNCHANGED';
  user: SafeUserProfile;
}

export async function provisionOrganizerAccount(
  rawInput: ProvisionOrganizerInput,
): Promise<ProvisionOrganizerResult> {
  const parsed = provisionOrganizerSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid organizer provisioning input.';
    throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
  }

  const { name, email, password } = parsed.data;

  const existing = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      createdAt: true,
    },
  });

  if (existing) {
    if (existing.role !== 'ORGANIZER') {
      throw new AppError(
        409,
        'ROLE_CONFLICT',
        `Account already exists with role ${existing.role}; refusing to promote or overwrite.`,
      );
    }

    // Safe to rerun: do not overwrite password or profile of an existing organizer
    return {
      outcome: 'UNCHANGED',
      user: existing,
    };
  }

  const passwordHash = await hashPassword(password);

  try {
    const created = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        role: 'ORGANIZER',
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
      },
    });

    return {
      outcome: 'CREATED',
      user: created,
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const raced = await prisma.user.findUnique({
        where: { email },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          createdAt: true,
        },
      });

      if (raced) {
        if (raced.role !== 'ORGANIZER') {
          throw new AppError(
            409,
            'ROLE_CONFLICT',
            `Account already exists with role ${raced.role}; refusing to promote or overwrite.`,
          );
        }

        return {
          outcome: 'UNCHANGED',
          user: raced,
        };
      }
    }

    throw error;
  }
}
