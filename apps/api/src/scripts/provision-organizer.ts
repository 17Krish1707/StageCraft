import { disconnectPrisma } from '../config/prisma.js';
import '../config/env.js';
import { provisionOrganizerAccount } from '../modules/auth/provision-organizer.js';

async function main(): Promise<void> {
  const name = process.env.ORGANIZER_SEED_NAME ?? '';
  const email = process.env.ORGANIZER_SEED_EMAIL ?? '';
  const password = process.env.ORGANIZER_SEED_PASSWORD ?? '';

  if (!name || !email || !password) {
    throw new Error(
      'ORGANIZER_SEED_NAME, ORGANIZER_SEED_EMAIL, and ORGANIZER_SEED_PASSWORD must all be set in the environment.',
    );
  }

  const result = await provisionOrganizerAccount({ name, email, password });

  // Never log passwords or sensitive credentials
  console.log(`Organizer provisioning ${result.outcome}:`, {
    id: result.user.id,
    email: result.user.email,
    role: result.user.role,
  });
}

main()
  .catch((error) => {
    const message = error instanceof Error ? error.message : 'Provisioning failed.';
    console.error('Organizer provisioning error:', message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
  });
