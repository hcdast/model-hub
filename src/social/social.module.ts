import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BullModule } from '@nestjs/bull';
import { DatabaseModule } from '../database/database.module';
import { PortalAuthModule } from '../portal-auth/portal-auth.module';
import { LinkConversionConfigModule } from '../admin/link-conversion-config.module';
import { WorkflowAsset, WorkflowAssetSchema } from '../database/schemas/workflow-asset.schema';
import * as schemas from '../database/schemas/social.schema';
import { S3WorkflowAssetStorageService } from '../workflow/s3-workflow-asset-storage.service';
import { WorkflowAssetService } from '../workflow/workflow-asset.service';
import { SocialCryptoService } from './social-crypto.service';
import { SocialMediaService } from './social-media.service';
import { SocialAccountsService } from './social-accounts.service';
import { SocialAdapterService } from './social-adapter.service';
import { SocialPublishingService } from './social-publishing.service';
import { SocialCallbackController, SocialController } from './social.controller';
import { SocialProcessor, SocialScheduler } from './social-runtime.service';
import { resolveProcessType } from '../common/process-type.util';
import { SocialAuthGuard } from './social-auth.guard';
import { SocialOperationsService } from './social-operations.service';
import { SystemEventsModule } from '../notification/events/system-events.module';

const processType = resolveProcessType(process.env.PROCESS_TYPE);
const portalProcess = ['api', 'monolith'].includes(processType);
@Module({
  imports: [DatabaseModule, SystemEventsModule, ...(portalProcess ? [PortalAuthModule] : []), LinkConversionConfigModule,
    MongooseModule.forFeature([
      { name: schemas.SocialAccount.name, schema: schemas.SocialAccountSchema },
      { name: schemas.SocialCredential.name, schema: schemas.SocialCredentialSchema },
      { name: schemas.SocialPost.name, schema: schemas.SocialPostSchema },
      { name: schemas.SocialPublishTarget.name, schema: schemas.SocialPublishTargetSchema },
      { name: schemas.SocialPublishAttempt.name, schema: schemas.SocialPublishAttemptSchema },
      { name: schemas.SocialMetricSnapshot.name, schema: schemas.SocialMetricSnapshotSchema },
      { name: schemas.SocialControl.name, schema: schemas.SocialControlSchema },
      { name: WorkflowAsset.name, schema: WorkflowAssetSchema },
    ]), BullModule.registerQueue({ name: 'social-publish' })],
  providers: [...(portalProcess ? [SocialAuthGuard] : []), SocialOperationsService, SocialCryptoService, SocialAdapterService, SocialAccountsService, SocialMediaService, SocialPublishingService, WorkflowAssetService, S3WorkflowAssetStorageService,
    ...(['worker', 'monolith'].includes(processType) ? [SocialProcessor] : []), ...(['scheduler', 'monolith'].includes(processType) ? [SocialScheduler] : [])],
  controllers: portalProcess ? [SocialController, SocialCallbackController] : [],
  exports: [SocialAccountsService, SocialPublishingService, SocialOperationsService],
})
export class SocialModule {}
