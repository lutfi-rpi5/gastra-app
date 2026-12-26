/* Seed awal GASTRA.
 * Membuat 1 akun admin bakery + 1 baris AppSetting default.
 * Jalankan: npm run seed
 */
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const username = process.env.SEED_ADMIN_USER || 'admin';
  const password = process.env.SEED_ADMIN_PASS || 'admin123';

  const passwordHash = await bcrypt.hash(password, 10);

  const user = await prisma.user.upsert({
    where: { username },
    update: {},
    create: { username, passwordHash, mustChangePassword: true },
  });

  const setting = await prisma.appSetting.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, loggerEnabled: true, logIntervalSec: 5 },
  });

  console.log(`[seed] user: ${user.username} (mustChangePassword=${user.mustChangePassword})`);
  console.log(`[seed] logger: enabled=${setting.loggerEnabled} interval=${setting.logIntervalSec}s`);
  console.log(`[seed] password default: ${password} — segera ganti via menu Setting.`);
}

main()
  .catch((e) => {
    console.error('[seed] gagal:', e.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
