import { Module } from '@nestjs/common';

import { DiscoveryModule } from '../../../modules/discovery/index.js';
import {
  ProfileAddCommand,
  ProfileCommand,
  ProfileListCommand,
  ProfileRemoveCommand,
  ProfileShowCommand,
} from './profile.command.js';

@Module({
  imports: [DiscoveryModule],
  providers: [
    ProfileCommand,
    ProfileAddCommand,
    ProfileListCommand,
    ProfileShowCommand,
    ProfileRemoveCommand,
  ],
})
export class ProfileCommandModule {}
