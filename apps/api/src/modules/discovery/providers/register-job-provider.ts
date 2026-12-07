import { DiscoveryService } from '@nestjs/core';

/**
 * Marks a class as a job provider. Put it on a class that implements `JobProvider` and list the
 * class in a Nest module's `providers`; the `JobProviderRegistry` finds it when the app starts:
 *
 * ```ts
 * @RegisterJobProvider()
 * @Injectable()
 * export class ExampleProvider implements SinglePhaseJobProvider { ... }
 *
 * @Module({ providers: [ExampleProvider] })
 * export class ExampleSourceModule {}
 * ```
 *
 * Nest has no multi-provider tokens, so this discoverable decorator plays that role: any number of
 * modules can contribute providers without the registry knowing about them.
 */
export const RegisterJobProvider = DiscoveryService.createDecorator<undefined>();
