import { Controller, Get, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OpenAPIGenerator } from '@orpc/openapi';
import { ZodToJsonSchemaConverter } from '@orpc/zod/zod4';
import { API_BASE_PATH, contract } from '@yajob/shared';

import type { Env } from '../config/env.js';

const OPENAPI = 'OPENAPI';
export const openApiProvider = {
  provide: OPENAPI,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>) => {
    const hasAuth =
      config.get('AUTH_USERNAME', { infer: true }) !== undefined &&
      config.get('AUTH_PASSWORD', { infer: true }) !== undefined;
    return new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] }).generate(
      contract,
      {
        info: { title: 'YaJob API', version: '1.0.0' },
        servers: [{ url: API_BASE_PATH }],
        components: {
          securitySchemes: {
            basicAuth: { type: 'http', scheme: 'basic' },
          },
        },
        security: hasAuth ? [{ basicAuth: [] }] : [{}, { basicAuth: [] }],
      },
    );
  },
};
@Controller()
export class OpenApiController {
  constructor(@Inject(OPENAPI) private readonly document: object) {}
  @Get('openapi.json') get() {
    return this.document;
  }
}
