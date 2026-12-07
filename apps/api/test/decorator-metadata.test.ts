import { Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

@Injectable()
class Clock {
  now(): number {
    return 0;
  }
}

@Injectable()
class Greeter {
  // No `@Inject()`: Nest finds `Clock` through the emitted `design:paramtypes` metadata only.
  constructor(readonly clock: Clock) {}
}

@Module({ providers: [Clock, Greeter] })
class GreeterModule {}

// Guards the test toolchain: if the TypeScript transform (Oxc, see `vitest.config.ts`) stops
// emitting decorator metadata, constructor injection breaks in tests while the real build works.
describe('decorator metadata', () => {
  it('lets Nest inject constructor dependencies by type', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [GreeterModule] }).compile();

    expect(moduleRef.get(Greeter).clock).toBeInstanceOf(Clock);
  });
});
