export { classifyDatabaseFailure, DatabaseBusyError } from './database-failure.js';
// Shared database infrastructure: the Prisma client as a Nest provider, plus the generated model
// types and enums. Import them from here rather than from `src/generated/prisma`.
export { DatabaseModule } from './database.module.js';
export { PrismaService } from './prisma.service.js';
export {
  ApplicationEventType,
  ApplicationStatus,
  DatePrecision,
  Prisma,
  SalaryPeriod,
  ScrapeRunStatus,
  WorkMode,
} from '../generated/prisma/client.js';
export type {
  Application,
  ApplicationEvent,
  Contact,
  JobOffer,
  JobOfferLocation,
  JobOfferMatch,
  ScrapeRun,
  SearchProfile,
} from '../generated/prisma/client.js';
