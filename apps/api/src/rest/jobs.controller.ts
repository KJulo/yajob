import { Controller, Res } from '@nestjs/common';
import { Implement, implement, ORPCError } from '@orpc/nest';
import { contract } from '@yajob/shared';
interface Response {
  setHeader(name: string, value: string): unknown;
}
import {
  JobOfferQueryService,
  JobProviderRegistry,
  type QueriedJobOffer,
} from '../modules/discovery/index.js';
import { mapRestError } from './errors.js';

function serialize(row: QueriedJobOffer) {
  return {
    ...row,
    tags: [...row.tags],
    publishedAt: row.publishedAt?.toISOString() ?? null,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
  };
}
function decode(value: string) {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
    const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      !('firstSeenAt' in decoded) ||
      !('id' in decoded) ||
      typeof decoded.firstSeenAt !== 'string' ||
      typeof decoded.id !== 'string' ||
      !decoded.id ||
      ('total' in decoded &&
        (!Number.isSafeInteger(decoded.total) || (decoded.total as number) < 0)) ||
      Object.keys(decoded).some((key) => !['firstSeenAt', 'id', 'total'].includes(key)) ||
      new Date(decoded.firstSeenAt).toISOString() !== decoded.firstSeenAt ||
      Buffer.from(JSON.stringify(decoded)).toString('base64url') !== value
    )
      throw new Error();
    return {
      firstSeenAt: new Date(decoded.firstSeenAt),
      id: decoded.id,
      ...('total' in decoded ? { total: decoded.total as number } : {}),
    };
  } catch {
    throw new ORPCError('BAD_REQUEST', { message: 'Invalid cursor', data: { field: 'cursor' } });
  }
}
@Controller()
export class JobsController {
  constructor(
    private readonly query: JobOfferQueryService,
    private readonly registry: JobProviderRegistry,
  ) {}
  @Implement(contract.jobs.list)
  list(@Res({ passthrough: true }) response: Response) {
    return implement(contract.jobs.list).handler(async ({ input }) => {
      try {
        const validSources = this.registry.sources().map(({ metadata }) => metadata.source);
        if (input.source?.some((source) => !validSources.some((valid) => valid === source)))
          throw new ORPCError('BAD_REQUEST', {
            message: `Invalid source. Valid sources: ${validSources.join(', ') || 'none'}.`,
            data: { field: 'source' },
          });
        const result = await this.query.query({
          ...(input.source && { sources: input.source }),
          ...(input.since && { since: new Date(input.since) }),
          ...(input.keyword && { keywords: input.keyword }),
          ...(input.new !== undefined && { onlyNew: input.new }),
          ...(input.includeAll !== undefined && { includeAll: input.includeAll }),
          ...(input.workMode && { workModes: input.workMode }),
          ...(input.profile && { profileId: input.profile }),
          limit: input.limit,
          ...(input.cursor && { cursor: decode(input.cursor) }),
        });
        return {
          items: result.offers.map(serialize),
          total: result.total,
          nextCursor: result.nextCursor
            ? Buffer.from(
                JSON.stringify({
                  firstSeenAt: result.nextCursor.firstSeenAt.toISOString(),
                  id: result.nextCursor.id,
                  ...(result.nextCursor.total !== undefined && { total: result.nextCursor.total }),
                }),
              ).toString('base64url')
            : null,
        };
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.jobs.get)
  get(@Res({ passthrough: true }) response: Response) {
    return implement(contract.jobs.get).handler(async ({ input }) => {
      try {
        const row = await this.query.getDetails(input.id);
        if (!row) throw new ORPCError('NOT_FOUND', { data: { resource: 'job' } });
        return { ...serialize(row), description: row.description, companyUrl: row.companyUrl };
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
}
