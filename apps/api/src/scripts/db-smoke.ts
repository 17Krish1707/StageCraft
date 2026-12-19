import { disconnectPrisma, prisma } from '../config/prisma.js';

async function runSmokeTest(): Promise<void> {
  const testEmail = `smoke-${Date.now()}@stagecraft.local`;

  console.log('1. Connecting to PostgreSQL...');
  const ping = await prisma.$queryRaw<Array<{ ok: number; db_time: Date }>>`
    SELECT 1 AS ok, NOW() AS db_time
  `;
  console.log('2. Simple query result:', ping[0]);

  console.log('3. Creating temporary smoke-test user...');
  const created = await prisma.user.create({
    data: {
      email: testEmail,
      passwordHash: 'smoke-test-not-a-real-hash',
      name: 'Smoke Test User',
    },
    select: {
      id: true,
      email: true,
      role: true,
      createdAt: true,
    },
  });
  console.log('   Created:', created);

  console.log('4. Reading temporary user back...');
  const fetched = await prisma.user.findUnique({
    where: { id: created.id },
    select: { id: true, email: true, role: true },
  });
  if (!fetched) {
    throw new Error('Smoke-test user was not found after creation.');
  }
  console.log('   Fetched:', fetched);

  console.log('5. Cleaning up temporary user...');
  await prisma.user.delete({
    where: { id: created.id },
  });
  console.log('   Cleanup complete.');
}

runSmokeTest()
  .then(() => {
    console.log('6. Disconnecting safely...');
  })
  .catch((error) => {
    console.error('Database smoke test failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
  });
