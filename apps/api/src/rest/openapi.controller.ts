import { Controller, Get, Inject } from '@nestjs/common';
import { OpenAPIGenerator } from '@orpc/openapi';
import { ZodToJsonSchemaConverter } from '@orpc/zod/zod4';
import { contract } from '@yajob/shared';
const OPENAPI = 'OPENAPI';
export const openApiProvider = {
  provide: OPENAPI,
  useFactory: () =>
    new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] }).generate(
      contract,
      { info: { title: 'YaJob API', version: '1.0.0' } },
    ),
};
@Controller()
export class OpenApiController {
  constructor(@Inject(OPENAPI) private readonly document: object) {}
  @Get('openapi.json') get() {
    return this.document;
  }
}
