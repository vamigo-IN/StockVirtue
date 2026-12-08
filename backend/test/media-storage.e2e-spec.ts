/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// ^ supertest response bodies are untyped JSON; FakeMail mirrors async APIs.
import {
  type Dirent,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CreateBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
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
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { StaffModule } from '../src/staff/staff.module';
import { mediaFiles } from '../src/storage/media-files';
import { StorageModule } from '../src/storage/storage.module';
import { StorageService } from '../src/storage/storage.service';
import { MaintenanceProcessor } from '../src/worker/maintenance.processor';
import { withFakeMarket } from './newsroom-market-fakes';

// firebase-admin/auth pulls in an ESM-only package Jest can't load; these
// tests never sign anyone in through Firebase.
jest.mock('../src/firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

/**
 * Media storage: uploads stay on this server until Cloudflare R2 is connected
 * in the portal, then go to the bucket; both are served at /media. Real
 * Postgres and Redis, with SeaweedFS standing in for R2. Wipes newsroom
 * tables, so it only runs locally:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:sv@localhost:55432/sv \
 *   REDIS_PORT=56379 E2E_S3_ENDPOINT=http://localhost:59000 \
 *   npx jest --config ./test/jest-e2e.json media-storage
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;
jest.setTimeout(60_000);

const PW = 'correct-horse-battery';
const S3 = process.env.E2E_S3_ENDPOINT ?? 'http://localhost:59000';
const BUCKET = 'sv-media-storage-e2e';
const KEY_ID = 'e2e-access';
const SECRET = 'e2e-secret-key-not-shown';
const ST = '/api/v1/staff/media-storage';
const IMMUTABLE = 'public, max-age=31536000, immutable';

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

const jpeg = (width: number, height: number, marker = 'NO-MARKER') =>
  sharp({
    create: { width, height, channels: 3, background: '#2563eb' },
  })
    .jpeg()
    .withExifMerge({ IFD0: { Copyright: marker } })
    .toBuffer();

const pathOf = (url: string) => new URL(url).pathname;

describeDb('media storage (real Postgres + Redis + S3)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let http: () => ReturnType<typeof request>;
  let dir: string;
  let s3: S3Client;
  const tokens: Record<string, string> = {};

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
      del: (url: string) => http().delete(url).set('x-staff-session', t),
    };
  };
  const msg = (res: request.Response) =>
    (res.body.message?.message ?? res.body.message) as string;

  /** The portal's upload: start, send the bytes to this server, complete. */
  async function upload(who: string, bytes: Buffer, contentType: string) {
    const start = await as(who)
      .post('/api/v1/staff/media/uploads')
      .send({ filename: 'chart', contentType, bytes: bytes.length })
      .expect(201);
    const id = start.body.asset.id as string;
    expect(start.body.upload.target).toBe('server');
    const sent = await as(who)
      .put(`/api/v1/staff/media/${id}/content`)
      .set('content-type', contentType)
      .send(bytes)
      .expect(200);
    const done = await as(who)
      .post(`/api/v1/staff/media/${id}/complete`)
      .expect(200);
    // Finished when the bytes arrived; "complete" just reports it.
    expect(done.body).toEqual(sent.body);
    return { start: start.body, done: done.body };
  }

  /** Every file kept on this server's disk, by path. */
  const filesOnDisk = () =>
    (readdirSync(dir, { recursive: true, withFileTypes: true }) as Dirent[])
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name));

  const bucketCors = (origins: string[]) =>
    s3.send(
      new PutBucketCorsCommand({
        Bucket: BUCKET,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: origins,
              AllowedMethods: ['PUT', 'GET'],
              AllowedHeaders: ['content-type'],
            },
          ],
        },
      }),
    );

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.REDIS_HOST ??= 'localhost';
    process.env.JWT_ACCESS_SECRET ??= 'e2e-access-secret-0123456789-abcdefghij';
    dir = mkdtempSync(join(tmpdir(), 'sv-media-storage-e2e-'));
    process.env.MEDIA_LOCAL_DIR = dir;
    process.env.API_PUBLIC_URL = 'https://api.sv.test';
    process.env.MEDIA_MAX_UPLOAD_MB = '1';
    delete process.env.NEWSROOM_PORTAL_URL;

    s3 = new S3Client({
      region: 'auto',
      endpoint: S3,
      forcePathStyle: true,
      credentials: { accessKeyId: KEY_ID, secretAccessKey: SECRET },
    });
    await s3
      .send(new CreateBucketCommand({ Bucket: BUCKET }))
      .catch(() => undefined);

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
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "media_assets", "media_storage_settings" CASCADE',
    );
    await prisma.role.deleteMany({ where: { isSystem: false } });
    await app.get(RedisService).client.flushdb();
    await app.init();
    http = () => request(app.getHttpServer());

    await makeStaff('chief@sv.test', 'SUPER_ADMIN', 'Aditi Rao');
    await makeStaff('admin@sv.test', 'ADMIN', 'Kiran Shah');
    await makeStaff('writer@sv.test', 'CONTENT_WRITER', 'Neha Kapoor');
    await makeStaff('writer2@sv.test', 'CONTENT_WRITER', 'Arjun Mehta');
    for (const who of ['chief', 'admin', 'writer', 'writer2']) {
      tokens[who] = await signIn(`${who}@sv.test`);
    }
  });

  afterAll(async () => {
    await app?.close();
    s3?.destroy();
  });

  it('keeps uploads on this server while R2 is not connected, and serves them at /media', async () => {
    const view = await as('chief').get(ST).expect(200);
    expect(view.body).toMatchObject({
      uploadsTo: 'LOCAL',
      r2: { connected: false, hasSecret: false, uploadToR2: false },
      images: { r2: 0, server: 0 },
      publicBaseUrl: 'https://api.sv.test/media',
      maxUploadBytes: 1024 * 1024,
      lastCheck: null,
    });
    expect(view.body.server).toMatchObject({ writable: true, problem: null });
    // Super Admin only by default.
    await as('admin').get(ST).expect(403);
    await as('writer').get(ST).expect(403);

    // Sent as a PNG but really a JPEG carrying camera details: stored only
    // as WebP, without them, with smaller copies. The file as sent is kept
    // nowhere.
    const photo = await jpeg(1600, 900, 'SECRET-GPS-SERIAL');
    const { start, done } = await upload('writer', photo, 'image/png');
    expect(start.upload).toEqual({
      target: 'server',
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
    });
    expect(start.asset).toMatchObject({ store: 'LOCAL', url: null });
    expect(done).toMatchObject({
      status: 'READY',
      store: 'LOCAL',
      mimeType: 'image/webp',
      sourceType: 'image/jpeg',
      sourceBytes: photo.length,
    });
    expect(done.bytes).toBeLessThan(photo.length);
    expect(done.url).toMatch(
      /^https:\/\/api\.sv\.test\/media\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.webp$/,
    );
    expect(done.thumbUrl).toMatch(/-w480\.webp$/);

    const res = await http().get(pathOf(done.url)).expect(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe(IMMUTABLE);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const bytes = res.body as Buffer;
    expect(bytes.toString('latin1', 0, 4)).toBe('RIFF');
    expect(bytes.toString('latin1', 8, 12)).toBe('WEBP');
    expect(bytes.includes('SECRET-GPS-SERIAL')).toBe(false);
    await http()
      .get(pathOf(done.url))
      .set('if-none-match', res.headers.etag)
      .expect(304);
    await http()
      .head(pathOf(done.thumbUrl))
      .expect(200)
      .expect('content-type', 'image/webp');
    // A failed precondition or an impossible range keeps its own status and
    // is never cached in place of the image.
    const pre = await http()
      .get(pathOf(done.url))
      .set('if-match', '"not-this-one"')
      .expect(412);
    expect(pre.headers['cache-control']).toBe('no-store');
    expect(pre.headers.etag).toBeUndefined();
    await http()
      .get(pathOf(done.url))
      .set('range', 'bytes=99999999-')
      .expect(416);

    // On this server's disk, as WebP files only: the upload never was.
    const key = pathOf(done.url).slice(1);
    expect(existsSync(join(dir, ...key.split('/')))).toBe(true);
    expect(existsSync(join(dir, 'incoming', start.asset.id))).toBe(false);
    const files = filesOnDisk();
    expect(files).toHaveLength(3);
    expect(files.every((f) => f.endsWith('.webp'))).toBe(true);

    // Only library files are served.
    await http().get('/media/2026/11/not-a-file.jpg').expect(404);
    await http().get(`/media/%2e%2e/incoming/${start.asset.id}`).expect(404);
    await http().get('/media/').expect(404);
    await http().post(pathOf(done.url)).expect(405);

    // Too big (MEDIA_MAX_UPLOAD_MB=1), someone else's upload, a second body.
    const pending = await as('writer')
      .post('/api/v1/staff/media/uploads')
      .send({ filename: 'big.jpg', contentType: 'image/jpeg', bytes: 1000 })
      .expect(201);
    const content = `/api/v1/staff/media/${pending.body.asset.id}/content`;
    // Refused before the body is read. Node's fetch (the website's server)
    // reads such an early answer; supertest would see a reset connection.
    const server = (app.getHttpServer() as unknown as Server).listen(0);
    const port = (server.address() as AddressInfo).port;
    const tooBig = await fetch(`http://127.0.0.1:${port}${content}`, {
      method: 'PUT',
      headers: {
        'x-staff-session': tokens.writer,
        'content-type': 'image/jpeg',
      },
      body: new Uint8Array(1_100_000).fill(1),
    });
    expect(tooBig.status).toBe(413);
    const tooBigBody = (await tooBig.json()) as {
      message: { message: string };
    };
    expect(tooBigBody.message.message).toMatch(/up to 1 MB/);
    await as('writer2')
      .put(content)
      .set('content-type', 'image/jpeg')
      .send(photo)
      .expect(403);
    await as('writer')
      .put(`/api/v1/staff/media/${start.asset.id}/content`)
      .set('content-type', 'image/jpeg')
      .send(photo)
      .expect(409);

    // A nearly full disk takes no more uploads.
    const local = app.get(StorageService).local;
    const realFree = local.freeBytes.bind(local);
    local.freeBytes = () => Promise.resolve(512 * 1024 * 1024);
    try {
      const full = await as('writer')
        .put(content)
        .set('content-type', 'image/jpeg')
        .send(photo)
        .expect(507);
      expect(msg(full)).toMatch(/nearly out of disk space/);
    } finally {
      local.freeBytes = realFree;
    }

    // An empty file is refused as it arrives, and the upload is cancelled.
    const empty = await as('writer')
      .post('/api/v1/staff/media/uploads')
      .send({ filename: 'empty.jpg', contentType: 'image/jpeg', bytes: 10 })
      .expect(201);
    const emptySent = await as('writer')
      .put(`/api/v1/staff/media/${empty.body.asset.id}/content`)
      .set('content-type', 'image/jpeg')
      .send(Buffer.alloc(0))
      .expect(400);
    expect(msg(emptySent)).toMatch(/That file is empty/);
    await as('writer')
      .post(`/api/v1/staff/media/${empty.body.asset.id}/complete`)
      .expect(400);
    // So is a file that only claims to be an image.
    const fake = await as('writer')
      .post('/api/v1/staff/media/uploads')
      .send({ filename: 'page.png', contentType: 'image/png', bytes: 30 })
      .expect(201);
    const fakeSent = await as('writer')
      .put(`/api/v1/staff/media/${fake.body.asset.id}/content`)
      .set('content-type', 'image/png')
      .send(Buffer.from('<html><script>alert(1)</script></html>'))
      .expect(400);
    expect(msg(fakeSent)).toMatch(/isn't a JPEG, PNG, WebP, GIF or AVIF/);
    expect(filesOnDisk().every((f) => f.endsWith('.webp'))).toBe(true);
    const list = await as('writer').get('/api/v1/staff/media').expect(200);
    expect(list.body).toMatchObject({ store: 'LOCAL', maxBytes: 1024 * 1024 });
  });

  it('checks an R2 connection the way Bulava does, and saves none that fails', async () => {
    const bad = await as('chief')
      .post(`${ST}/check`)
      .send({
        endpoint: 'http://localhost:59999',
        bucket: BUCKET,
        accessKeyId: KEY_ID,
        secretAccessKey: SECRET,
      })
      .expect(200);
    expect(bad.body.ok).toBe(false);
    expect(
      bad.body.steps.map((s: { key: string; ok: boolean | null }) => [
        s.key,
        s.ok,
      ]),
    ).toEqual([
      ['connect', false],
      ['write', null],
      ['read', null],
      ['delete', null],
    ]);
    // Jest's sandbox drops Node's error code, so the wording is unit-tested.
    expect(bad.body.steps[0].detail).toBeTruthy();

    const refused = await as('chief')
      .put(ST)
      .send({
        endpoint: 'http://localhost:59999',
        bucket: BUCKET,
        accessKeyId: KEY_ID,
        secretAccessKey: SECRET,
        uploadToR2: true,
      })
      .expect(400);
    expect(msg(refused)).toMatch(/^Not saved\. Connect to the bucket: /);
    expect(refused.body.message.check.ok).toBe(false);

    // Uploads come through this server, so the bucket needs no CORS rule.
    await bucketCors(['https://other.example']);
    const fine = await as('chief')
      .post(`${ST}/check`)
      .send({
        endpoint: S3,
        bucket: BUCKET,
        accessKeyId: KEY_ID,
        secretAccessKey: SECRET,
      })
      .expect(200);
    expect(
      fine.body.steps.map((s: { key: string; ok: boolean }) => [s.key, s.ok]),
    ).toEqual([
      ['connect', true],
      ['write', true],
      ['read', true],
      ['delete', true],
    ]);
    expect(await prisma.mediaStorageSettings.count()).toBe(0);

    // Typed values are checked before anything connects.
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ endpoint: 'https://evil.example.com' }, /must be an R2 address/],
      [{ endpoint: 'http://169.254.169.254' }, /must be an R2 address/],
      [{ accountId: 'not-an-id' }, /32-character code/],
      [{ bucket: 'Bad_Bucket' }, /lowercase letters/],
      [{ uploadToR2: true }, /Fill in the account ID/],
    ];
    for (const [body, error] of cases) {
      const r = await as('chief')
        .put(ST)
        .send({ uploadToR2: false, ...body })
        .expect(400);
      expect(msg(r)).toMatch(error);
    }
    await as('admin').post(`${ST}/check`).send({ endpoint: S3 }).expect(403);
  });

  it('connects R2 from the portal: new uploads go to the bucket, older files keep loading', async () => {
    const saved = await as('chief')
      .put(ST)
      .send({
        endpoint: S3,
        bucket: BUCKET,
        accessKeyId: KEY_ID,
        secretAccessKey: SECRET,
        uploadToR2: true,
      })
      .expect(200);
    expect(saved.body.check.ok).toBe(true);
    expect(saved.body.settings).toMatchObject({
      uploadsTo: 'R2',
      r2: {
        connected: true,
        hasSecret: true,
        uploadToR2: true,
        bucket: BUCKET,
        endpoint: S3,
      },
      lastCheck: { ok: true },
    });
    expect(JSON.stringify(saved.body)).not.toContain(SECRET);
    const row = await prisma.mediaStorageSettings.findUniqueOrThrow({
      where: { id: 'default' },
    });
    expect(row.secretAccessKey).toMatch(/^sb1:/);
    const probes = await s3.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: 'health/' }),
    );
    expect(probes.KeyCount ?? 0).toBe(0);

    const photo = await jpeg(1200, 800, 'R2-CAMERA-SERIAL');
    const disk = filesOnDisk().length;
    const { start, done } = await upload('writer', photo, 'image/jpeg');
    expect(start.asset.store).toBe('R2');
    expect(done).toMatchObject({
      status: 'READY',
      store: 'R2',
      mimeType: 'image/webp',
      sourceType: 'image/jpeg',
    });
    const key = pathOf(done.url).slice(1);
    expect(existsSync(join(dir, ...key.split('/')))).toBe(false);
    // Nothing of it on this server's disk; in the bucket, only WebP files.
    expect(filesOnDisk()).toHaveLength(disk);
    const listed = await s3.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: 'media/' }),
    );
    const base = key.replace(/\.webp$/, '');
    const mine = (listed.Contents ?? [])
      .map((o) => o.Key!)
      .filter((k) => k.startsWith(base))
      .sort();
    expect(mine).toEqual([`${base}-w480.webp`, `${base}.webp`]);
    const res = await http().get(pathOf(done.url)).expect(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe(IMMUTABLE);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect((res.body as Buffer).includes('R2-CAMERA-SERIAL')).toBe(false);
    expect(res.headers.etag).toBeTruthy();
    await http()
      .get(pathOf(done.url))
      .set('if-none-match', res.headers.etag)
      .expect(304);
    await http().head(pathOf(done.thumbUrl)).expect(200);
    await expect(
      s3.send(
        new HeadObjectCommand({
          Bucket: BUCKET,
          Key: `incoming/${start.asset.id}`,
        }),
      ),
    ).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });

    // The image kept on this server before R2 was connected still loads.
    const older = await prisma.mediaAsset.findFirstOrThrow({
      where: { store: 'LOCAL', status: 'READY' },
    });
    await http().get(`/${older.storageKey}`).expect(200);

    // R2 images load through this connection: it can't be removed or broken.
    const keep = await as('chief').del(ST).expect(409);
    expect(msg(keep)).toMatch(/1 image is stored in R2/);
    await as('chief')
      .put(ST)
      .send({ bucket: '', uploadToR2: false })
      .expect(409);
    // ...nor moved to another bucket; the access keys can still be replaced.
    const elsewhere = await as('chief')
      .put(ST)
      .send({ bucket: 'another-bucket', uploadToR2: true })
      .expect(409);
    expect(msg(elsewhere)).toMatch(
      /stored in the bucket "sv-media-storage-e2e"/,
    );
    const rotated = await as('chief')
      .put(ST)
      .send({
        accessKeyId: 'e2e-access-rotated',
        secretAccessKey: 'e2e-secret-key-rotated',
        uploadToR2: true,
      })
      .expect(200);
    expect(rotated.body.check.ok).toBe(true);

    // A saved key that can't be read (the secrets key changed): R2 images
    // answer "unavailable", never a cacheable "not found".
    const sealed = (
      await prisma.mediaStorageSettings.findUniqueOrThrow({
        where: { id: 'default' },
      })
    ).secretAccessKey!;
    await prisma.mediaStorageSettings.update({
      where: { id: 'default' },
      data: { secretAccessKey: sealed.replace(/^sb1:[^:]+:/, 'sb1:00000000:') },
    });
    app.get(StorageService).invalidate();
    const down = await http().get(pathOf(done.url)).expect(503);
    expect(down.headers['cache-control']).toBe('no-store');
    const page = await as('chief').get(ST).expect(200);
    expect(page.body.r2.problem).toMatch(/different encryption key/);
    await prisma.mediaStorageSettings.update({
      where: { id: 'default' },
      data: { secretAccessKey: sealed },
    });
    app.get(StorageService).invalidate();
    await http().get(pathOf(done.url)).expect(200);

    // Back to this server for new uploads; R2 files keep loading.
    const off = await as('chief')
      .put(ST)
      .send({ uploadToR2: false })
      .expect(200);
    expect(off.body.check).toBeNull();
    expect(off.body.settings).toMatchObject({
      uploadsTo: 'LOCAL',
      images: { r2: 1, server: 1 },
    });
    const next = await upload('writer', await jpeg(800, 600), 'image/jpeg');
    expect(next.start.upload.target).toBe('server');
    await http().get(pathOf(done.url)).expect(200);

    // Deleting the R2 image removes it from the bucket; then R2 can go.
    await as('writer').del(`/api/v1/staff/media/${done.id}`).expect(200);
    await http().get(pathOf(done.url)).expect(404);
    const gone = await as('chief').del(ST).expect(200);
    expect(gone.body).toMatchObject({
      uploadsTo: 'LOCAL',
      r2: { connected: false, hasSecret: false },
    });

    const audit = await prisma.auditLog.findMany({
      where: { action: { startsWith: 'media.storage.' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'media.storage.update',
      'media.storage.update',
      'media.storage.update',
      'media.storage.disconnect',
    ]);
    expect(audit[0].after).toMatchObject({ secretChanged: true });
    expect(JSON.stringify(audit)).not.toContain(SECRET);
  });

  it('removes abandoned uploads after a day', async () => {
    // Started, but the file never came.
    const pending = await as('writer')
      .post('/api/v1/staff/media/uploads')
      .send({ filename: 'left.jpg', contentType: 'image/jpeg', bytes: 2000 })
      .expect(201);
    const id = pending.body.asset.id as string;
    // And the leftover of an interrupted write from before uploads were
    // kept in memory.
    mkdirSync(join(dir, 'incoming'), { recursive: true });
    const stray = join(dir, 'incoming', `${id}.stray.part`);
    writeFileSync(stray, 'x');
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
    utimesSync(stray, twoDaysAgo, twoDaysAgo);

    // The retention sweep isn't part of this test.
    const cleaner = new MaintenanceProcessor(
      prisma,
      app.get(StorageService),
      null as never,
    );
    expect(await cleaner.cleanupUploads(new Date())).toBe(0);
    const later = new Date(Date.now() + 25 * 3_600_000);
    expect(await cleaner.cleanupUploads(later)).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(dir, 'incoming', id))).toBe(false);
    expect(existsSync(stray)).toBe(false);
    const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('DELETED');
  });
});
