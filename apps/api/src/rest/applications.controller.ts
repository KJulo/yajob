import { Controller, Res } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { contract } from '@yajob/shared';
import {
  ApplicationsService,
  JobOfferNotFoundError,
  type Application,
  type ApplicationEvent,
  type Contact,
} from '../modules/applications/index.js';
import { JobOfferQueryService } from '../modules/discovery/index.js';
import { applyForJob } from '../use-cases/apply.js';
import { mapRestError } from './errors.js';

interface Response {
  setHeader(name: string, value: string): unknown;
}
const serialize = (row: Application) => ({
  id: row.id,
  jobOfferId: row.jobOfferId,
  url: row.url,
  title: row.title,
  company: row.company,
  source: row.source,
  salaryExpectation: row.salaryExpectation,
  status: row.status,
  appliedAt: row.appliedAt?.toISOString() ?? null,
  followUpAt: row.followUpAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
const serializeEvent = (row: ApplicationEvent) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
});
const serializeContact = (row: Contact) => ({ ...row, createdAt: row.createdAt.toISOString() });
@Controller()
export class ApplicationsController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly offers: JobOfferQueryService,
  ) {}
  @Implement(contract.applications.list)
  list(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.list).handler(async ({ input }) => {
      try {
        const rows = await this.applications.list({
          ...(input.status && { statuses: input.status }),
          ...(input.updatedSince && { updatedSince: new Date(input.updatedSince) }),
        });
        return { items: rows.map(serialize) };
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.get)
  get(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.get).handler(async ({ input }) => {
      try {
        const row = await this.applications.get(input.id);
        return {
          ...serialize(row),
          events: row.events.map(serializeEvent),
          contacts: row.contacts.map(serializeContact),
        };
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.apply)
  apply(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.apply).handler(async ({ input }) => {
      try {
        const { result } = await applyForJob(this.applications, this.offers, input);
        if (result.kind === 'created')
          return {
            status: 201 as const,
            body: { ...result, application: serialize(result.application) },
          };
        return {
          status: 200 as const,
          body: { ...result, application: serialize(result.application) },
        };
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.changeStatus)
  changeStatus(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.changeStatus).handler(async ({ input }) => {
      try {
        const result = await this.applications.changeStatus(input.id, input.status, {
          ...(input.note !== undefined && { note: input.note }),
        });
        return { ...result, application: serialize(result.application) };
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.addNote)
  addNote(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.addNote).handler(async ({ input }) => {
      try {
        return serializeEvent(await this.applications.addNote(input.id, input.text));
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.setFollowUp)
  setFollowUp(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.setFollowUp).handler(async ({ input }) => {
      try {
        return serialize(await this.applications.setFollowUp(input.id, input.delayMs));
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.addContact)
  addContact(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.addContact).handler(async ({ input }) => {
      try {
        return serializeContact(
          await this.applications.addContact(input.id, {
            name: input.name,
            ...(input.role !== undefined && { role: input.role }),
            ...(input.email !== undefined && { email: input.email }),
            ...(input.linkedinUrl !== undefined && { linkedinUrl: input.linkedinUrl }),
          }),
        );
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.updateContact)
  updateContact(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.updateContact).handler(async ({ input }) => {
      try {
        return serializeContact(
          await this.applications.updateContact(input.id, input.contactId, {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.role !== undefined && { role: input.role }),
            ...(input.email !== undefined && { email: input.email }),
            ...(input.linkedinUrl !== undefined && { linkedinUrl: input.linkedinUrl }),
          }),
        );
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.removeContact)
  removeContact(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.removeContact).handler(async ({ input }) => {
      try {
        await this.applications.removeContact(input.id, input.contactId);
        return { status: 204 as const };
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
  @Implement(contract.applications.linkJobOffer)
  linkJobOffer(@Res({ passthrough: true }) response: Response) {
    return implement(contract.applications.linkJobOffer).handler(async ({ input }) => {
      try {
        await this.applications.get(input.id);
        const offer = await this.offers.findById(input.jobOfferId);
        if (!offer) throw new JobOfferNotFoundError(input.jobOfferId);
        return serialize(
          await this.applications.linkJobOffer(input.id, {
            jobOfferId: offer.id,
            title: offer.title,
            company: offer.company,
            source: offer.source,
          }),
        );
      } catch (error) {
        return mapRestError(error, () => response.setHeader('Retry-After', '1'));
      }
    });
  }
}
