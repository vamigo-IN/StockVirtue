/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// ^ supertest response bodies are untyped JSON; FakeMail mirrors async APIs.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import sharp from 'sharp';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuditModule } from '../src/audit/audit.module';
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { MailService } from '../src/mail/mail.service';
import { NewsroomModule } from '../src/newsroom/newsroom.module';
import { ArticlePublisher } from '../src/newsroom/publishing/article-publisher';
import { publishJobId } from '../src/newsroom/publishing/publishing.queue';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { QUEUES } from '../src/queue/queue.module';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { StaffModule } from '../src/staff/staff.module';
import { mediaFiles } from '../src/storage/media-files';
import { StorageModule } from '../src/storage/storage.module';
import { StorageService } from '../src/storage/storage.service';
import { withFakeMarket } from './newsroom-market-fakes';

/**
 * Phase 4: the editorial lifecycle against REAL Postgres and Redis, with
 * images kept on disk (no R2 connection). Wipes newsroom tables, so it only
 * runs locally:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:sv@localhost:55432/sv \
 *   REDIS_PORT=56379 npx jest --config ./test/jest-e2e.json newsroom-editorial
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;
// Setup signs four people in (password hashing) and the image test encodes.
jest.setTimeout(60_000);

const PW = 'correct-horse-battery';

class FakeMail {
  codes: { to: string; code: string }[] = [];
  async sendStaffLoginCode(to: string, code: string) {
    this.codes.push({ to, code });
  }
  async sendStaffInvitation() {}
  lastCode(to: string): string {
    const hit = [...this.codes].reverse().find((c) => c.to === to);
    if (!hit) throw new Error(`no code mailed to ${to}`);
    return hit.code;
  }
}
const mail = new FakeMail();

@Global()
@Module({
  providers: [{ provide: MailService, useValue: mail }],
  exports: [MailService],
})
class FakeMailModule {}

const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const para = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});

describeDb('newsroom editorial lifecycle (real Postgres + Redis)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let queue: Queue;
  let publisher: ArticlePublisher;
  let http: () => ReturnType<typeof request>;
  const tokens: Record<string, string> = {};
  let marketsId = '';
  let storyId = '';
  let editorStoryId = '';

  async function makeStaff(email: string, role: string, name: string) {
    await prisma.user.create({
      data: {
        emailAlias: email,
        passwordHash: await hashPassword(PW),
        emailVerified: true,
        displayName: name,
      },
    });
    await grantStaffRole(prisma, { email, roleKey: role, displayName: name });
  }

  async function signIn(email: string): Promise<string> {
    const login = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email, password: PW })
      .expect(200);
    const verified = await http()
      .post('/api/v1/staff/auth/verify')
      .send({ challengeId: login.body.challengeId, code: mail.lastCode(email) })
      .expect(200);
    return verified.body.token as string;
  }

  const as = (who: string) => {
    const t = tokens[who];
    return {
      get: (url: string) => http().get(url).set('x-staff-session', t),
      post: (url: string) => http().post(url).set('x-staff-session', t),
      put: (url: string) => http().put(url).set('x-staff-session', t),
      patch: (url: string) => http().patch(url).set('x-staff-session', t),
      del: (url: string) => http().delete(url).set('x-staff-session', t),
    };
  };
  const A = (id: string, rest = '') => `/api/v1/staff/articles/${id}${rest}`;
  const version = async (who: string, id: string) =>
    (await as(who).get(A(id)).expect(200)).body.version as number;
  const msg = (res: request.Response) =>
    (res.body.message?.message ?? res.body.message) as string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.REDIS_HOST ??= 'localhost';
    process.env.JWT_ACCESS_SECRET ??= 'e2e-access-secret-0123456789-abcdefghij';
    // No R2 connection saved: images are kept in a throwaway folder.
    process.env.MEDIA_LOCAL_DIR = mkdtempSync(join(tmpdir(), 'sv-media-e2e-'));
    process.env.API_PUBLIC_URL = 'https://api.sv.test';

    const moduleRef = await withFakeMarket(
      Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            load: [configuration],
            ignoreEnvFile: true,
          }),
          PrismaModule,
          RedisModule,
          FakeMailModule,
          RbacModule,
          AuditModule,
          StorageModule,
          StaffModule,
          NewsroomModule,
        ],
        providers: [ArticlePublisher],
      }),
    ).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: VERSION_NEUTRAL,
    });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    app.use('/media', mediaFiles(app.get(StorageService)));
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    queue = app.get<Queue>(getQueueToken(QUEUES.publishing));
    publisher = app.get(ArticlePublisher);
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "news_articles", "news_categories", "news_tags", "news_authors", "media_assets", "media_storage_settings" CASCADE',
    );
    await prisma.role.deleteMany({ where: { isSystem: false } });
    await redis.client.flushdb();
    await app.init();
    http = () => request(app.getHttpServer());

    await makeStaff('chief@sv.test', 'SUPER_ADMIN', 'Aditi Rao');
    await makeStaff('editor@sv.test', 'EDITOR', 'Rahul Verma');
    await makeStaff('writer@sv.test', 'CONTENT_WRITER', 'Neha Kapoor');
    await makeStaff('writer2@sv.test', 'CONTENT_WRITER', 'Arjun Mehta');
    for (const who of ['chief', 'editor', 'writer', 'writer2']) {
      tokens[who] = await signIn(`${who}@sv.test`);
    }
  });

  beforeEach(async () => {
    // Rate-limit counters only; sessions live in Postgres.
    const keys = await redis.client.keys('*rl*');
    if (keys.length) await redis.client.del(...keys);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('sets up the desk: categories, tags and bylines', async () => {
    const cat = await as('chief')
      .post('/api/v1/staff/categories')
      .send({ name: 'Markets', description: 'Equities, indices and F&O' })
      .expect(201);
    expect(cat.body).toMatchObject({ slug: 'markets', articleCount: 0 });
    marketsId = cat.body.id;
    const clash = await as('chief')
      .post('/api/v1/staff/categories')
      .send({ name: 'Economy', slug: 'markets' })
      .expect(409);
    expect(msg(clash)).toMatch(/already uses that web address/);
    await as('writer')
      .post('/api/v1/staff/categories')
      .send({ name: 'X' })
      .expect(403);

    const tag = await as('writer')
      .post('/api/v1/staff/tags')
      .send({ name: 'Nifty 50' })
      .expect(201);
    expect(tag.body.slug).toBe('nifty-50');
    const again = await as('writer')
      .post('/api/v1/staff/tags')
      .send({ name: 'nifty  50' })
      .expect(201);
    expect(again.body.id).toBe(tag.body.id); // idempotent for writers
    await as('writer')
      .patch(`/api/v1/staff/tags/${tag.body.id}`)
      .send({ name: 'N50' })
      .expect(403);
  });

  it('lets a writer draft and save, refusing stale saves and unsafe content', async () => {
    const created = await as('writer')
      .post('/api/v1/staff/articles')
      .send({ title: 'Sensex jumps 900 points', categoryId: marketsId })
      .expect(201);
    storyId = created.body.id;
    expect(created.body.slug).toBe('sensex-jumps-900-points');

    const fresh = await as('writer').get(A(storyId)).expect(200);
    expect(fresh.body).toMatchObject({
      status: 'DRAFT',
      version: 1,
      author: { name: 'Neha Kapoor' }, // byline made from the writer's profile
      can: { edit: true, submit: true, publish: false, review: false },
    });

    const saved = await as('writer')
      .patch(A(storyId))
      .send({
        version: 1,
        content: doc(
          {
            type: 'heading',
            attrs: { level: 2 },
            content: [{ type: 'text', text: 'Banks lead' }],
          },
          para('HDFC Bank and ICICI Bank rose sharply.', [{ type: 'bold' }]),
          para('Read the circular', [
            { type: 'link', attrs: { href: 'javascript:alert(1)' } },
          ]),
        ),
      })
      .expect(200);
    expect(saved.body.version).toBe(2);
    const got = await as('writer').get(A(storyId)).expect(200);
    expect(got.body.contentHtml).toContain('<h2>Banks lead</h2>');
    expect(got.body.contentHtml).toContain('<strong>HDFC Bank');
    expect(got.body.contentHtml).not.toMatch(/javascript|<script/i);

    const auto = await as('writer')
      .patch(A(storyId))
      .send({ version: 2, autosave: true, subtitle: 'Banks drive the rally' })
      .expect(200);
    expect(auto.body.version).toBe(3);
    const stale = await as('writer')
      .patch(A(storyId))
      .send({ version: 2, title: 'Old' })
      .expect(409);
    expect(msg(stale)).toMatch(/Someone else saved this article/);
    const evil = await as('writer')
      .patch(A(storyId))
      .send({
        version: 3,
        content: doc({
          type: 'iframe',
          attrs: { src: 'https://evil.example' },
        }),
      })
      .expect(400);
    expect(msg(evil)).toBe('Unsupported content block: iframe.');

    // Other writers can't see it at all; nobody without news.publish can publish.
    await as('writer2').get(A(storyId)).expect(404);
    const list2 = await as('writer2').get('/api/v1/staff/articles').expect(200);
    expect(list2.body.items).toHaveLength(0);
    await as('writer')
      .post(A(storyId, '/publish'))
      .send({ version: 3 })
      .expect(403);
  });

  it('runs the review loop: submit, lock, request changes, resubmit', async () => {
    let v = await version('writer', storyId);
    await as('writer')
      .post(A(storyId, '/submit'))
      .send({ version: v })
      .expect(200);
    const locked = await as('writer')
      .patch(A(storyId))
      .send({ version: v + 1, title: 'Changed' })
      .expect(403);
    expect(msg(locked)).toMatch(/with the editors/);
    await as('writer')
      .post(A(storyId, '/withdraw'))
      .send({ version: v + 1 })
      .expect(200);
    v = await version('writer', storyId);
    await as('writer')
      .post(A(storyId, '/submit'))
      .send({ version: v })
      .expect(200);

    v = await version('editor', storyId);
    const noReason = await as('editor')
      .post(A(storyId, '/request-changes'))
      .send({ version: v })
      .expect(400);
    expect(msg(noReason)).toBe('Tell the writer what to change.');
    const changes = await as('editor')
      .post(A(storyId, '/request-changes'))
      .send({ version: v, comment: 'Add the closing levels.' })
      .expect(200);
    expect(changes.body.status).toBe('CHANGES_REQUESTED');
    expect(changes.body.reviews[0]).toMatchObject({
      decision: 'CHANGES_REQUESTED',
      comment: 'Add the closing levels.',
      reviewer: { displayName: 'Rahul Verma' },
    });

    v = await version('writer', storyId);
    await as('writer')
      .patch(A(storyId))
      .send({
        version: v,
        content: doc(
          para('Sensex closed at 81,200; Nifty at 24,850.'),
          para('Banks led the gains.'),
        ),
      })
      .expect(200);
    await as('writer')
      .post(A(storyId, '/submit'))
      .send({ version: v + 1 })
      .expect(200);
  });

  it('refuses to publish an incomplete story, then approves and publishes it', async () => {
    const v = await version('editor', storyId);
    const notReady = await as('editor')
      .post(A(storyId, '/publish'))
      .send({ version: v })
      .expect(400);
    expect(msg(notReady)).toBe('Before publishing, add a summary.');
    // Editors may copy-edit while reviewing.
    await as('editor')
      .patch(A(storyId))
      .send({
        version: v,
        summary: 'Banks lifted the indices to a record close.',
      })
      .expect(200);
    await as('editor')
      .post(A(storyId, '/approve'))
      .send({ version: v + 1 })
      .expect(200);
    const live = await as('editor')
      .post(A(storyId, '/publish'))
      .send({ version: v + 2 })
      .expect(200);
    expect(live.body).toMatchObject({ status: 'PUBLISHED' });
    expect(live.body.publishedAt).toBeTruthy();
    expect(live.body.firstPublishedAt).toBeTruthy();

    const versions = await as('writer')
      .get(A(storyId, '/versions'))
      .expect(200);
    const reasons = versions.body.map((x: { reason: string }) => x.reason);
    expect(reasons).toEqual(
      expect.arrayContaining(['MANUAL', 'SUBMIT', 'APPROVE', 'PUBLISH']),
    );

    const dash = await as('writer').get('/api/v1/staff/dashboard').expect(200);
    expect(dash.body.articles).toMatchObject({ scope: 'mine', published: 1 });
  });

  it('keeps editors from signing off their own stories', async () => {
    const mine = await as('editor')
      .post('/api/v1/staff/articles')
      .send({ title: 'RBI holds the repo rate', categoryId: marketsId })
      .expect(201);
    editorStoryId = mine.body.id;
    await as('editor')
      .patch(A(editorStoryId))
      .send({
        version: 1,
        summary: 'Policy unchanged.',
        content: doc(para('The MPC kept the repo rate at 6.5%.')),
      })
      .expect(200);
    await as('editor')
      .post(A(editorStoryId, '/submit'))
      .send({ version: 2 })
      .expect(200);
    const own = await as('editor')
      .post(A(editorStoryId, '/approve'))
      .send({ version: 3 })
      .expect(403);
    expect(msg(own)).toMatch(/another editor has to sign it off/);
    await as('chief')
      .post(A(editorStoryId, '/approve'))
      .send({ version: 3 })
      .expect(200);
  });

  it('schedules stories and the worker publishes them on time', async () => {
    const at = new Date(Date.now() + 2 * 60_000);
    const past = await as('chief')
      .post(A(editorStoryId, '/schedule'))
      .send({
        version: 4,
        scheduledAt: new Date(Date.now() - 1000).toISOString(),
      })
      .expect(400);
    expect(msg(past)).toBe('Pick a time at least a minute from now.');
    const scheduled = await as('chief')
      .post(A(editorStoryId, '/schedule'))
      .send({ version: 4, scheduledAt: at.toISOString() })
      .expect(200);
    expect(scheduled.body.status).toBe('SCHEDULED');
    const job = await queue.getJob(publishJobId(editorStoryId, at));
    expect(job?.opts.delay).toBeGreaterThan(60_000);

    // Unscheduling removes the job; scheduling again queues a new one.
    await as('chief')
      .post(A(editorStoryId, '/unschedule'))
      .send({ version: 5 })
      .expect(200);
    expect(await queue.getJob(publishJobId(editorStoryId, at))).toBeUndefined();
    await as('chief')
      .post(A(editorStoryId, '/schedule'))
      .send({ version: 6, scheduledAt: at.toISOString() })
      .expect(200);

    expect(await publisher.publishDue(new Date())).toBe(0); // not due yet
    expect(await publisher.publishDue(new Date(Date.now() + 3 * 60_000))).toBe(
      1,
    );
    const live = await as('editor').get(A(editorStoryId)).expect(200);
    expect(live.body.status).toBe('PUBLISHED');
    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'news.article.publish', entityId: editorStoryId },
    });
    expect(entry.actorEmail).toBe('scheduler');
    // Running the sweep again is harmless.
    expect(await publisher.publishScheduled(editorStoryId)).toBe(false);
  });

  it('edits, retracts and unpublishes a live story', async () => {
    let v = await version('editor', storyId);
    const slug = await as('editor')
      .patch(A(storyId))
      .send({ version: v, slug: 'new-address' })
      .expect(400);
    expect(msg(slug)).toMatch(
      /can't change once an article has been published/,
    );
    // Correction notes were retired (6 Nov 2026): an editor fixes a live
    // story by editing it, and readers see only its updated time.
    await as('editor')
      .post(A(storyId, '/correct'))
      .send({
        version: v,
        note: 'An earlier version misstated the Nifty close.',
      })
      .expect(404);
    const fixed = await as('editor')
      .patch(A(storyId))
      .send({ version: v, summary: 'Banks led the Sensex to its best day.' })
      .expect(200);
    expect(fixed.body.version).toBe(v + 1);
    const staffView = await as('editor').get(A(storyId)).expect(200);
    expect(staffView.body).not.toHaveProperty('correctionNote');
    for (const format of ['web', 'app']) {
      const pub = await http()
        .get(`/api/v1/news/${fixed.body.slug}?format=${format}`)
        .expect(200);
      expect(pub.body).not.toHaveProperty('correctionNote');
      expect(pub.body.updatedAt).toBeTruthy();
    }
    const retracted = await as('editor')
      .post(A(storyId, '/retract'))
      .send({
        version: v + 1,
        note: 'The figures came from an unverified source.',
      })
      .expect(200);
    expect(retracted.body.retractedAt).toBeTruthy();
    expect(retracted.body.status).toBe('PUBLISHED');
    const down = await as('editor')
      .post(A(storyId, '/unpublish'))
      .send({ version: v + 2 })
      .expect(200);
    expect(down.body).toMatchObject({ status: 'DRAFT', publishedAt: null });
    expect(down.body.firstPublishedAt).toBeTruthy();
    v = await version('writer', storyId);
    await as('writer')
      .patch(A(storyId))
      .send({ version: v, subtitle: 'Back to the desk' })
      .expect(200);
  });

  it('keeps every version and restores an old one', async () => {
    const versions = await as('writer')
      .get(A(storyId, '/versions'))
      .expect(200);
    expect(versions.body.length).toBeGreaterThanOrEqual(8);
    const firstSave = versions.body.find(
      (x: { version: number }) => x.version === 2,
    );
    const old = await as('writer')
      .get(A(storyId, `/versions/${firstSave.id}`))
      .expect(200);
    expect(old.body.snapshot.contentText).toContain(
      'HDFC Bank and ICICI Bank rose sharply.',
    );
    const v = await version('writer', storyId);
    const restored = await as('writer')
      .post(A(storyId, `/versions/${firstSave.id}/restore`))
      .send({ version: v })
      .expect(200);
    expect(restored.body.contentHtml).toContain('<h2>Banks lead</h2>');
    const after = await as('writer').get(A(storyId, '/versions')).expect(200);
    expect(after.body[0].reason).toBe('RESTORE');
  });

  it('threads comments and hands out assignments', async () => {
    const c = await as('writer')
      .post(A(storyId, '/comments'))
      .send({ body: 'Should we add the FII numbers?' })
      .expect(201);
    await as('writer2')
      .post(A(storyId, '/comments'))
      .send({ body: 'hi' })
      .expect(404);
    const reply = await as('editor')
      .post(A(storyId, '/comments'))
      .send({ body: 'Yes, from NSE provisional data.', parentId: c.body.id })
      .expect(201);
    await as('editor')
      .patch(`/api/v1/staff/comments/${c.body.id}`)
      .send({ resolved: true })
      .expect(200);
    await as('writer')
      .del(`/api/v1/staff/comments/${reply.body.id}`)
      .expect(403);
    const thread = await as('writer').get(A(storyId, '/comments')).expect(200);
    expect(thread.body).toHaveLength(2);
    expect(thread.body[0].resolvedAt).toBeTruthy();

    const dir = await as('editor').get('/api/v1/staff/directory').expect(200);
    const arjun = dir.body.find(
      (s: { displayName: string }) => s.displayName === 'Arjun Mehta',
    );
    await as('writer')
      .post(A(storyId, '/assignments'))
      .send({ assigneeId: arjun.id, role: 'WRITER' })
      .expect(403);
    const assigned = await as('editor')
      .post(A(storyId, '/assignments'))
      .send({
        assigneeId: arjun.id,
        role: 'WRITER',
        note: 'Add FII flows',
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .expect(201);
    const assignment = assigned.body.assignments.find(
      (x: { assignee: { id: string } }) => x.assignee.id === arjun.id,
    );
    // The assigned writer can now read and edit the story...
    const v = await version('writer2', storyId);
    await as('writer2')
      .patch(A(storyId))
      .send({ version: v, subtitle: 'With FII flows' })
      .expect(200);
    const work = await as('writer2').get('/api/v1/staff/my-work').expect(200);
    expect(work.body.assignments[0]).toMatchObject({
      role: 'WRITER',
      note: 'Add FII flows',
    });
    // ...and mark their part done, but not cancel it.
    await as('writer2')
      .patch(`/api/v1/staff/assignments/${assignment.id}`)
      .send({ status: 'CANCELLED' })
      .expect(403);
    await as('writer2')
      .patch(`/api/v1/staff/assignments/${assignment.id}`)
      .send({ status: 'DONE' })
      .expect(200);
  });

  it('deletes only never-published drafts and keeps categories in use', async () => {
    const draft = await as('writer')
      .post('/api/v1/staff/articles')
      .send({ title: 'Scratch pad' })
      .expect(201);
    await as('writer').del(A(draft.body.id, '?version=1')).expect(403); // writers can't delete
    await as('chief').del(A(draft.body.id, '?version=1')).expect(200);
    const v = await version('chief', storyId);
    const published = await as('chief')
      .del(A(storyId, `?version=${v}`))
      .expect(403);
    expect(msg(published)).toMatch(/archived, not deleted/);
    const inUse = await as('chief')
      .del(`/api/v1/staff/categories/${marketsId}`)
      .expect(409);
    expect(msg(inUse)).toMatch(/2 articles use this category/);
  });

  it('uploads images: checks the bytes, stores WebP only, makes smaller copies', async () => {
    const photo = await sharp({
      create: { width: 1600, height: 900, channels: 3, background: '#16a34a' },
    })
      .jpeg()
      .withExifMerge({ IFD0: { Copyright: 'SECRET-GPS-SERIAL' } })
      .toBuffer();
    expect(photo.includes('SECRET-GPS-SERIAL')).toBe(true);

    const start = await as('writer')
      .post('/api/v1/staff/media/uploads')
      .send({
        filename: 'nifty-chart.jpg',
        contentType: 'image/jpeg',
        bytes: photo.length,
      })
      .expect(201);
    expect(start.body.upload).toMatchObject({
      target: 'server',
      method: 'PUT',
    });
    await as('writer')
      .put(`/api/v1/staff/media/${start.body.asset.id}/content`)
      .set('content-type', 'image/jpeg')
      .send(photo)
      .expect(200);
    const done = await as('writer')
      .post(`/api/v1/staff/media/${start.body.asset.id}/complete`)
      .expect(200);
    expect(done.body).toMatchObject({
      status: 'READY',
      width: 1600,
      height: 900,
      mimeType: 'image/webp',
      sourceType: 'image/jpeg',
      sourceBytes: photo.length,
    });
    expect(done.body.url).toMatch(/\.webp$/);
    expect(done.body.thumbUrl).toMatch(/-w480\.webp$/);
    const stored = (
      await http().get(new URL(done.body.url).pathname).expect(200)
    ).body as Buffer;
    expect(stored.toString('latin1', 8, 12)).toBe('WEBP');
    expect(stored.includes('SECRET-GPS-SERIAL')).toBe(false);

    // A text file wearing an image's name is refused and thrown away.
    const fake = Buffer.from('<html><script>alert(1)</script></html>');
    const fakeStart = await as('writer')
      .post('/api/v1/staff/media/uploads')
      .send({
        filename: 'chart.png',
        contentType: 'image/png',
        bytes: fake.length,
      })
      .expect(201);
    const refused = await as('writer')
      .put(`/api/v1/staff/media/${fakeStart.body.asset.id}/content`)
      .set('content-type', 'image/png')
      .send(fake)
      .expect(400);
    expect(msg(refused)).toMatch(/isn't a JPEG, PNG, WebP, GIF or AVIF image/);
    await as('writer')
      .post(`/api/v1/staff/media/${fakeStart.body.asset.id}/complete`)
      .expect(400);
    await as('writer')
      .post('/api/v1/staff/media/uploads')
      .send({ filename: 'x.svg', contentType: 'image/svg+xml', bytes: 10 })
      .expect(400);

    // Used in a story: rendered with srcset, and it can't be deleted.
    const v = await version('writer', storyId);
    await as('writer')
      .patch(A(storyId))
      .send({
        version: v,
        content: doc(
          {
            type: 'image',
            attrs: {
              mediaId: done.body.id,
              alt: 'Nifty chart',
              caption: 'Nifty today',
            },
          },
          para('Text after the chart.'),
        ),
      })
      .expect(200);
    const withImage = await as('writer').get(A(storyId)).expect(200);
    expect(withImage.body.contentHtml).toContain(
      `<img src="${done.body.url}" alt="Nifty chart" width="1600" height="900" srcset=`,
    );
    expect(withImage.body.content.content[0].attrs.src).toBe(done.body.url);
    await as('writer2').del(`/api/v1/staff/media/${done.body.id}`).expect(403);
    const used = await as('writer')
      .del(`/api/v1/staff/media/${done.body.id}`)
      .expect(409);
    expect(msg(used)).toMatch(/used in 1 article/);
  });
});
