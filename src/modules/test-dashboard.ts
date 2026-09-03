import { prismaBase as prisma } from '../shared/plugins/prisma';
import { dashboardService } from './dashboard/services/dashboard.service';

async function main() {
  const tenant = await prisma.tenant.findFirst();
  if (!tenant) return console.log('No tenant found');
  
  console.log(`Testing dashboard service for tenant: ${tenant.id}`);
  
  // As Admin
  const statsAdmin = await dashboardService.getOverviewStats(tenant.id);
  console.log('Stats for Admin:', statsAdmin);

  // As Barber (let's pick Diego Alves)
  const diego = await prisma.user.findFirst({ where: { name: { contains: 'Diego' }, role: 'BARBER' }});
  if (diego) {
    const statsDiego = await dashboardService.getOverviewStats(tenant.id, diego.id);
    console.log(`Stats for Diego Alves (${diego.id}):`, statsDiego);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
