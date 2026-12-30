import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { DataDetectiveController, DataDetectiveAdminGuard } from './data-detective.controller.js';

@Module({
  imports: [IdentityModule],
  controllers: [DataDetectiveController],
  providers: [DataDetectiveAdminGuard],
})
export class DataDetectiveModule {}
