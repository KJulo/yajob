import {
  ApplicationsService,
  JobOfferNotFoundError,
  normalizeNote,
  type InitialApplicationStatus,
} from '../modules/applications/index.js';
import { JobOfferQueryService } from '../modules/discovery/index.js';

/** The requested offer was absent during lookup, before attempting the write. */
export class ApplyOfferNotFoundError extends JobOfferNotFoundError {
  override readonly name = 'ApplyOfferNotFoundError';
}

export async function applyForJob(
  applications: ApplicationsService,
  offers: JobOfferQueryService,
  input: {
    url?: string | undefined;
    jobId?: string | undefined;
    status: InitialApplicationStatus;
    note?: string | undefined;
  },
) {
  normalizeNote(input.note);
  const matches = input.url !== undefined ? await offers.findAllByUrl(input.url) : undefined;
  const offer = matches ? matches[0] : await offers.findById(input.jobId ?? '');
  if (!matches && !offer) throw new ApplyOfferNotFoundError(input.jobId ?? '');
  const snapshot = (item: NonNullable<typeof offer>) => ({
    jobOfferId: item.id,
    title: item.title,
    company: item.company,
    source: item.source,
  });
  const result = await applications.apply({
    url: offer?.url ?? (input.url ? new URL(input.url).href : undefined) ?? '',
    status: input.status,
    ...(input.note !== undefined && { note: input.note }),
    ...(matches ? { offers: matches.map(snapshot) } : offer && { offer: snapshot(offer) }),
  });
  return { result, offer };
}
