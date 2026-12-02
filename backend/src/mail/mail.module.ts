import { DynamicModule, Global, Module } from '@nestjs/common';
import { MailDeliveries } from './mail-deliveries';
import { MailQueue } from './mail-queue';
import { MailTransport } from './mail-transport';
import {
  MAIL_MODULE_OPTIONS,
  MailJobProcessor,
  MailModuleOptions,
  MailWorkers,
} from './mail.processor';
import { MailService } from './mail.service';

/**
 * Global so any feature can send transactional email without re-importing.
 * `consume` names the lanes this process sends from: the API takes the code
 * lane (`['priority']`), so one-time codes go out even while the worker is
 * down; the worker takes both (`['priority', 'bulk']`). Both keep the
 * delivery log (MailDeliveries); the API's Email delivery page reads it
 * (MailAdminModule).
 */
@Global()
@Module({})
export class MailModule {
  static forRoot(options: MailModuleOptions): DynamicModule {
    return {
      module: MailModule,
      global: true,
      providers: [
        { provide: MAIL_MODULE_OPTIONS, useValue: options },
        MailTransport,
        MailQueue,
        MailDeliveries,
        MailService,
        MailJobProcessor,
        MailWorkers,
      ],
      exports: [MailService, MailQueue, MailDeliveries],
    };
  }
}
