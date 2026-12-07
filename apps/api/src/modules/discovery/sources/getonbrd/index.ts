import { Module } from '@nestjs/common';
import { GetOnBrdProvider } from './provider.js';

@Module({ providers: [GetOnBrdProvider] })
export class GetOnBrdSourceModule {}
