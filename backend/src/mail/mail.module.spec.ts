import 'reflect-metadata';
import { DynamicModule } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { MailModule } from './mail.module';
import { MAIL_MODULE_OPTIONS, MailModuleOptions } from './mail.processor';

// firebase-admin/auth pulls in an ESM-only package Jest can't load; the
// modules only need the class as a provider token here.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

/** The lanes a root module's MailModule.forRoot(...) consumes. */
function lanesOf(root: object): MailModuleOptions['consume'] {
  const imports =
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, root) as unknown[]) ?? [];
  const mail = imports.find(
    (m) => (m as DynamicModule)?.module === MailModule,
  ) as DynamicModule | undefined;
  if (!mail) throw new Error('MailModule.forRoot is not imported');
  const opts = (mail.providers ?? []).find(
    (p) => (p as { provide?: unknown }).provide === MAIL_MODULE_OPTIONS,
  ) as { useValue: MailModuleOptions };
  return opts.useValue.consume;
}

describe('who sends which email', () => {
  it('the worker works both lanes (bulk only runs there)', async () => {
    const { WorkerModule } = await import('../worker/worker.module');
    expect(lanesOf(WorkerModule)).toEqual(['priority', 'bulk']);
  });

  it('the API works the code lane only', async () => {
    const { AppModule } = await import('../app.module');
    expect(lanesOf(AppModule)).toEqual(['priority']);
  });
});
