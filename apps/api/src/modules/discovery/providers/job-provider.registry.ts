import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryService } from '@nestjs/core';
import { type JobSource, type JobSourceMetadata, JobSourceMetadataSchema } from '@yajob/shared';
import { z } from 'zod';

import type { Env } from '../../../config/env.js';
import type { JobProvider } from './job-provider.js';
import { JobSourceDisabledError, UnknownJobSourceError } from './job-provider.errors.js';
import { RegisterJobProvider } from './register-job-provider.js';

/** A registered source as the CLI and dashboard list it. */
export interface JobSourceStatus {
  readonly metadata: JobSourceMetadata;
  /** Whether runs use this source. A restricted source is enabled only when named in config. */
  readonly enabled: boolean;
}

interface Registration {
  readonly provider: JobProvider;
  readonly enabled: boolean;
}

/**
 * Every job provider in the app, by source id. It collects the classes marked with
 * `@RegisterJobProvider()` from all modules when the app starts, so adding a source never changes
 * this class.
 *
 * Enabling follows `ENABLED_JOB_SOURCES`: unset enables every source except the opt-in restricted
 * ones, set enables exactly the listed ones. A restricted source is therefore never enabled unless
 * the user named it. Showing its notice before it runs is up to the caller (CLI, dashboard).
 *
 * The app refuses to start when two providers claim the same source, when a provider's metadata is
 * invalid, or when `ENABLED_JOB_SOURCES` names a source nobody registered (most likely a typo).
 */
@Injectable()
export class JobProviderRegistry implements OnModuleInit {
  private readonly logger = new Logger(JobProviderRegistry.name);
  private readonly registrations = new Map<JobSource, Registration>();

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit(): void {
    const providers = this.discoverProviders();
    const configured = this.config.get('ENABLED_JOB_SOURCES', { infer: true });

    for (const provider of providers) {
      const { source, restriction } = provider.metadata;
      if (this.registrations.has(source)) {
        throw new Error(`Two job providers are registered for the source "${source}".`);
      }
      const enabled = configured === null ? restriction === null : configured.includes(source);
      this.registrations.set(source, { provider, enabled });
    }

    const unknown = (configured ?? []).filter((source) => !this.registrations.has(source));
    if (unknown.length > 0) {
      throw new Error(
        `ENABLED_JOB_SOURCES names unknown job sources: ${unknown.join(', ')}. Registered sources: ${this.sourceIds().join(', ') || 'none'}.`,
      );
    }

    for (const { metadata, enabled } of this.sources()) {
      if (enabled && metadata.restriction !== null) {
        this.logger.warn(
          `Opt-in restricted job source "${metadata.source}" is enabled. ${metadata.restriction.notice}`,
        );
      }
    }
    this.logger.log(
      `Job sources: ${
        this.sources()
          .map(
            ({ metadata, enabled }) => `${metadata.source} (${enabled ? 'enabled' : 'disabled'})`,
          )
          .join(', ') || 'none registered'
      }`,
    );
  }

  /** Every registered source with its status, sorted by source id. */
  sources(): JobSourceStatus[] {
    return this.sourceIds().map((source) => {
      const { provider, enabled } = this.registration(source);
      return { metadata: provider.metadata, enabled };
    });
  }

  /** The providers runs should use, sorted by source id. */
  enabledProviders(): JobProvider[] {
    return this.sourceIds()
      .map((source) => this.registration(source))
      .filter(({ enabled }) => enabled)
      .map(({ provider }) => provider);
  }

  /**
   * The provider for a source id (for example one typed in the CLI). Throws
   * `UnknownJobSourceError` when no provider has it and `JobSourceDisabledError` when it is not
   * enabled, so a disabled restricted source can never run by accident.
   */
  resolve(source: string): JobProvider {
    const registration = this.registrations.get(source as JobSource);
    if (registration === undefined) {
      throw new UnknownJobSourceError(source, this.sourceIds());
    }
    const { provider, enabled } = registration;
    if (!enabled) {
      throw new JobSourceDisabledError(
        provider.metadata.source,
        provider.metadata.restriction !== null,
        provider.metadata.restriction?.notice ?? null,
      );
    }
    return provider;
  }

  private sourceIds(): JobSource[] {
    return [...this.registrations.keys()].sort();
  }

  private registration(source: JobSource): Registration {
    const registration = this.registrations.get(source);
    if (registration === undefined) {
      throw new UnknownJobSourceError(source, this.sourceIds());
    }
    return registration;
  }

  private discoverProviders(): JobProvider[] {
    return this.discovery.getProviders({ metadataKey: RegisterJobProvider.KEY }).map((wrapper) => {
      const name = String(wrapper.name as unknown);
      const instance: unknown = wrapper.instance;
      if (
        !wrapper.isDependencyTreeStatic() ||
        wrapper.isTransient ||
        typeof instance !== 'object' ||
        instance === null
      ) {
        throw new Error(
          `Job provider ${name} must be a singleton class provider (no request or transient scope).`,
        );
      }
      return assertJobProvider(instance, name);
    });
  }
}

/** Checks the shape the type system cannot guarantee for a discovered instance. */
function assertJobProvider(instance: object, name: string): JobProvider {
  const candidate = instance as Partial<Record<keyof JobProvider, unknown>>;
  if (typeof candidate.search !== 'function') {
    throw new Error(`Job provider ${name} has no search() method.`);
  }
  if (candidate.fetchDetail !== undefined && typeof candidate.fetchDetail !== 'function') {
    throw new Error(`Job provider ${name} has a fetchDetail that is not a method.`);
  }
  const metadata = JobSourceMetadataSchema.safeParse(candidate.metadata);
  if (!metadata.success) {
    throw new Error(
      `Job provider ${name} has invalid metadata:\n${z.prettifyError(metadata.error)}`,
    );
  }
  return instance as JobProvider;
}
