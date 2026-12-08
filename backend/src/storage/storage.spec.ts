import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  explainFailure,
  parseR2Address,
} from '../newsroom/media/media-storage.service';
import { LocalStore, TooLargeError } from './local-store';
import { incomingKey, mediaContentType } from './media-keys';
import { completeConnection } from './storage.service';

const UUID = '0b6f2c1e-4d5a-4f3b-9c8d-7e6f5a4b3c2d';

describe('media keys', () => {
  it('serves library files and their copies, nothing else', () => {
    expect(mediaContentType(`media/2026/11/${UUID}.jpg`)).toBe('image/jpeg');
    expect(mediaContentType(`media/2026/11/${UUID}-w480.webp`)).toBe(
      'image/webp',
    );
    for (const key of [
      incomingKey(UUID),
      `media/2026/11/${UUID}.svg`,
      `media/2026/11/${UUID}.jpg.html`,
      `media/2026/11/../${UUID}.jpg`,
      `media/2026/11/x.jpg`,
      `health/probe-${UUID}.txt`,
    ]) {
      expect(mediaContentType(key)).toBeNull();
    }
  });
});

describe('LocalStore', () => {
  const store = new LocalStore(mkdtempSync(join(tmpdir(), 'sv-local-store-')));

  it('keeps every key inside its folder', () => {
    expect(store.path('media/2026/11/a.jpg')).toBe(
      join(store.root, 'media', '2026', '11', 'a.jpg'),
    );
    for (const key of [
      '../etc/passwd',
      'media/../../x',
      'media/./x',
      '/abs/path',
      'media\\..\\x',
      'media//x',
      'Media/x',
    ]) {
      expect(() => store.path(key)).toThrow(/Refused storage key/);
    }
  });

  it('writes, reads and deletes, and stops a body that is too large', async () => {
    await store.put('media/2026/11/a.jpg', Buffer.from('hello'));
    expect(await store.stat('media/2026/11/a.jpg')).toMatchObject({ bytes: 5 });
    expect((await store.getBytes('media/2026/11/a.jpg')).toString()).toBe(
      'hello',
    );
    await store.delete('media/2026/11/a.jpg');
    expect(await store.stat('media/2026/11/a.jpg')).toBeNull();
    await store.delete('media/2026/11/a.jpg');

    expect(
      await store.putStream(
        incomingKey(UUID),
        Readable.from([Buffer.alloc(600), Buffer.alloc(400)]),
        1000,
      ),
    ).toBe(1000);
    await expect(
      store.putStream(
        'incoming/big',
        Readable.from([Buffer.alloc(600), Buffer.alloc(600)]),
        1000,
      ),
    ).rejects.toBeInstanceOf(TooLargeError);
    expect(await store.stat('incoming/big')).toBeNull();
    expect((await store.status()).writable).toBe(true);
  });
});

describe('R2 connection', () => {
  it('needs an account (or endpoint), bucket and both keys', () => {
    const full = {
      accountId: 'a'.repeat(32),
      endpoint: '',
      bucket: 'news',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
    };
    expect(completeConnection(full)).toEqual(full);
    expect(completeConnection({ ...full, accountId: '' })).toBeNull();
    expect(
      completeConnection({ ...full, accountId: '', endpoint: 'https://x' }),
    ).not.toBeNull();
    expect(completeConnection({ ...full, secretAccessKey: '' })).toBeNull();
  });

  it('explains a failed check step in plain words', () => {
    const at = {
      endpoint: 'https://abc.r2.cloudflarestorage.com',
      bucket: 'news',
    };
    const coded = (code: string) => Object.assign(new Error(''), { code });
    const http = (status: number, name = 'Error') =>
      Object.assign(new Error(''), {
        name,
        $metadata: { httpStatusCode: status },
      });
    expect(
      explainFailure(
        'connect',
        Object.assign(new AggregateError([coded('ECONNREFUSED')]), {
          errors: [coded('ECONNREFUSED')],
        }),
        at,
      ),
    ).toBe('https://abc.r2.cloudflarestorage.com refused the connection.');
    expect(explainFailure('connect', coded('ENOTFOUND'), at)).toBe(
      "abc.r2.cloudflarestorage.com wasn't found. Check the account ID.",
    );
    expect(
      explainFailure('connect', new DOMException('x', 'TimeoutError'), at),
    ).toMatch(/^No answer from .* within 10 seconds\.$/);
    expect(explainFailure('connect', http(404, 'NotFound'), at)).toBe(
      'There\'s no bucket named "news" in this account.',
    );
    expect(explainFailure('connect', http(403), at)).toMatch(
      /^Cloudflare refused these keys/,
    );
    expect(explainFailure('write', http(403), at)).toMatch(
      /Object Read & Write/,
    );
    expect(explainFailure('read', new Error('mismatch'), at)).toMatch(
      /differs/,
    );
  });

  it('takes apart the S3 API address as Cloudflare shows it', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(
      parseR2Address(`https://${id}.r2.cloudflarestorage.com/sv-media`),
    ).toEqual({ accountId: id, endpoint: '', bucket: 'sv-media' });
    expect(parseR2Address(`${id}.eu.r2.cloudflarestorage.com`)).toEqual({
      accountId: id,
      endpoint: `https://${id}.eu.r2.cloudflarestorage.com`,
      bucket: '',
    });
    expect(
      parseR2Address('https://evil.example.com/r2.cloudflarestorage.com'),
    ).toBeNull();
  });
});
