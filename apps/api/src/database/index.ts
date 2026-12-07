// Shared database infrastructure: the Prisma client as a Nest provider, plus the generated model
// types and enums. Import them from here rather than from `src/generated/prisma`.
export { DatabaseModule } from './database.module.js';
export { PrismaService } from './prisma.service.js';
export {
  DatePrecision,
  Prisma,
  SalaryPeriod,
  ScrapeRunStatus,
  WorkMode,
} from '../generated/prisma/client.js';
export type {
  JobOffer,
  JobOfferLocation,
  JobOfferMatch,
  ScrapeRun,
  SearchProfile,
} from '../generated/prisma/client.js';
