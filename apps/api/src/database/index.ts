// Shared database infrastructure: the Prisma client as a Nest provider, database-failure helpers,
// and generated model types and enums. Import them here rather than from `src/generated/prisma`.
export {
  classifyDatabaseFailure,
  DatabaseBusyError,
  isDatabaseContention,
  isPrismaOrDriverError,
} from './database-failure.js';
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
