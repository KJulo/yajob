import { oc } from '@orpc/contract';
import { z } from 'zod';

const status = z.enum(['saved', 'applied', 'interviewing', 'offer', 'rejected', 'withdrawn']);
const date = z.iso.datetime();
const application = z.object({
  id: z.string(),
  jobOfferId: z.string().nullable(),
  url: z.string(),
  title: z.string().nullable(),
  company: z.string().nullable(),
  source: z.string().nullable(),
  salaryExpectation: z.string().nullable(),
  status,
  appliedAt: date.nullable(),
  followUpAt: date.nullable(),
  createdAt: date,
  updatedAt: date,
});
const event = z.object({
  id: z.string(),
  applicationId: z.string(),
  type: z.enum(['created', 'status_changed', 'note', 'job_offer_linked']),
  fromStatus: status.nullable(),
  toStatus: status.nullable(),
  note: z.string().nullable(),
  jobOfferId: z.string().nullable(),
  createdAt: date,
});
const contact = z.object({
  id: z.string(),
  applicationId: z.string(),
  name: z.string(),
  role: z.string().nullable(),
  email: z.string().nullable(),
  linkedinUrl: z.string().nullable(),
  createdAt: date,
});
const errors = {
  UNAUTHORIZED: {},
  BAD_REQUEST: {},
  NOT_FOUND: { data: z.object({ resource: z.enum(['application', 'job', 'contact']) }) },
  CONFLICT: {
    data: z
      .object({
        reason: z.enum(['url', 'offer', 'already-linked', 'offer-taken']),
        applicationId: z.string().optional(),
        jobOfferId: z.string().optional(),
      })
      .optional(),
  },
  UNPROCESSABLE_CONTENT: {},
  SERVICE_UNAVAILABLE: {},
};
const id = z.string().min(1);
const text = z.string().refine((value) => value.trim().length > 0);
const route = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: `/${string}`,
  summary: string,
  successStatus?: number,
) => ({ method, path, summary, tags: ['applications'], ...(successStatus && { successStatus }) });
export const applicationsContract = {
  list: oc
    .route(route('GET', '/applications', 'List applications'))
    .input(
      z.object({
        status: z.preprocess(
          (v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]),
          z.array(status).optional(),
        ),
        updatedSince: z.iso.datetime({ offset: true }).optional(),
      }),
    )
    .output(z.object({ items: z.array(application) }))
    .errors(errors),
  get: oc
    .route(route('GET', '/applications/{id}', 'Get an application'))
    .input(z.object({ id }))
    .output(application.extend({ events: z.array(event), contacts: z.array(contact) }))
    .errors(errors),
  apply: oc
    .route({ ...route('POST', '/applications', 'Apply to a job'), outputStructure: 'detailed' })
    .input(
      z
        .object({
          url: z.url({ protocol: /^https?$/ }).optional(),
          jobId: id.optional(),
          status: z.enum(['saved', 'applied']).default('applied'),
          note: text.optional(),
        })
        .refine((v) => (v.url === undefined) !== (v.jobId === undefined)),
    )
    .output(
      z.union([
        z.object({
          status: z.literal(201),
          body: z.object({
            kind: z.literal('created'),
            application,
            offerOwner: z.object({ id, status }).optional(),
          }),
        }),
        z.object({
          status: z.literal(200),
          body: z.object({
            kind: z.literal('linked'),
            application,
            statusChange: z.object({ from: status, to: status }).optional(),
            statusKept: status.optional(),
          }),
        }),
      ]),
    )
    .errors(errors),
  changeStatus: oc
    .route(route('POST', '/applications/{id}/status', 'Change application status'))
    .input(z.object({ id, status, note: text.optional() }))
    .output(z.object({ application, previousStatus: status }))
    .errors(errors),
  addNote: oc
    .route(route('POST', '/applications/{id}/notes', 'Add an application note', 201))
    .input(z.object({ id, text }))
    .output(event)
    .errors(errors),
  setFollowUp: oc
    .route(route('PUT', '/applications/{id}/follow-up', 'Set or clear follow-up'))
    .input(
      z.object({
        id,
        delayMs: z.number().int().positive().max(315_360_000_000).nullable(),
      }),
    )
    .output(application)
    .errors(errors),
  addContact: oc
    .route(route('POST', '/applications/{id}/contacts', 'Add an application contact', 201))
    .input(
      z.object({
        id,
        name: text,
        role: z.string().nullable().optional(),
        email: z.email().nullable().optional(),
        linkedinUrl: z
          .url({ protocol: /^https?$/ })
          .nullable()
          .optional(),
      }),
    )
    .output(contact)
    .errors(errors),
  updateContact: oc
    .route(
      route('PATCH', '/applications/{id}/contacts/{contactId}', 'Update an application contact'),
    )
    .input(
      z
        .object({
          id,
          contactId: id,
          name: text.optional(),
          role: z.string().nullable().optional(),
          email: z.email().nullable().optional(),
          linkedinUrl: z
            .url({ protocol: /^https?$/ })
            .nullable()
            .optional(),
        })
        .refine(
          (v) =>
            v.name !== undefined ||
            v.role !== undefined ||
            v.email !== undefined ||
            v.linkedinUrl !== undefined,
        ),
    )
    .output(contact)
    .errors(errors),
  removeContact: oc
    .route({
      ...route(
        'DELETE',
        '/applications/{id}/contacts/{contactId}',
        'Remove an application contact',
        204,
      ),
      outputStructure: 'detailed',
      successDescription: 'No Content',
    })
    .input(z.object({ id, contactId: id }))
    .output(z.object({ status: z.literal(204) }))
    .errors(errors),
  linkJobOffer: oc
    .route(route('POST', '/applications/{id}/job-offer', 'Link a job offer to an application'))
    .input(z.object({ id, jobOfferId: text }))
    .output(application)
    .errors(errors),
};
