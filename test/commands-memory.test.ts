/**
 * The installed CLI uses the authenticated project API for notes and a private
 * storage URL only for a download the caller explicitly requested.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  tempDir,
  type FakeOptions,
} from './helpers.js';

const projectId = 'project-7';
const collection = `${BASE}/projects/${projectId}/memory`;
const item = `${collection}/m1`;
const media = {
  kind: 'video',
  fileName: 'signup.mp4',
  sizeBytes: 4,
  mimeType: 'video/mp4',
};
const entry = {
  id: 'm1',
  projectId,
  content: 'Keep the signup form short.',
  createdAt: '2026-09-10T09:00:00.000Z',
  updatedAt: '2026-10-25T05:30:00.000Z',
  version: 3,
  media,
};
const signed = {
  ...entry,
  media: {
    ...media,
    url: 'https://storage.example.com/private?signature=temporary',
  },
};
const get = route('GET', item, () => json(signed));

/** Run the public command parser with a selected project and in-memory transport. */
async function memory(args: string[], options: FakeOptions = {}) {
  const f = makeRuntime({
    ...options,
    env: {
      GROWCODES_API_URL: API,
      GROWCODES_TOKEN: 'grow_hpt_test',
      GROWCODES_TOKEN_STORE: 'file',
    },
  });
  const code = await main(['--project', projectId, 'memory', ...args], f.rt);
  return {
    code,
    out: f.stdout(),
    err: f.stderr(),
    requests: f.requests,
    home: f.home,
  };
}

describe('memory list and get', () => {
  it('shows all commands in help', async () => {
    const { code, out } = await memory(['--help']);
    expect(code).toBe(0);
    for (const name of ['list', 'get', 'create', 'update', 'delete'])
      expect(out).toContain(`memory ${name}`);
  });

  it('shows both timestamps, version, note, media, permissions and the next page', async () => {
    const page = { items: [entry], nextCursor: 'next', canEdit: false };
    const routes = [route('GET', collection, () => json(page))];
    const { code, out, requests } = await memory(
      ['list', '--limit', '10', '--cursor', 'a+b='],
      { routes },
    );
    expect(code).toBe(0);
    expect(Object.fromEntries(requests[0].url.searchParams)).toEqual({
      limit: '10',
      cursor: 'a+b=',
    });
    expect(requests[0].headers.get('authorization')).toBe(
      'Bearer grow_hpt_test',
    );
    for (const text of [
      'Read-only',
      'm1 (version 3)',
      entry.createdAt,
      entry.updatedAt,
      entry.content,
      'video: signup.mp4',
      '--cursor next',
    ])
      expect(out).toContain(text);
    expect(
      JSON.parse((await memory(['list', '--json'], { routes })).out),
    ).toEqual(page);
  });

  it('shows empty states and protects the terminal from control sequences and tokens', async () => {
    const routes = [
      route('GET', collection, () =>
        json({ items: [], canEdit: true, nextCursor: null }),
      ),
      route('GET', item, () =>
        json({ ...signed, content: '\u001b[31mred\u001b[0m grow_hpt_test' }),
      ),
    ];
    expect((await memory(['list'], { routes })).out).toContain(
      'No project memories',
    );
    const { out, requests } = await memory(['get', 'm1'], { routes });
    expect(out).toContain('red grow_hpt_[redacted]');
    expect(out).not.toContain('\u001b');
    expect(out).not.toContain('signature');
    expect(requests).toHaveLength(1);
  });

  it('saves only to the local path given, without forwarding credentials or printing signed URLs', async () => {
    const routes = [get, route('GET', '/private', () => new Response('file'))];
    const { code, home, requests, out, err } = await memory(
      ['get', 'm1', '--out', 'local/out.mp4', '--json'],
      { routes },
    );
    expect(code).toBe(0);
    expect(requests).toHaveLength(2);
    expect(requests[1].url.href).toBe(signed.media.url);
    expect(requests[1].headers.has('authorization')).toBe(false);
    expect(JSON.parse(out)).toEqual(entry);
    expect(err).toBe('');
    expect(fs.readFileSync(path.join(home, 'local/out.mp4'), 'utf8')).toBe(
      'file',
    );
  });

  it('never overwrites an existing file', async () => {
    const out = path.join(tempDir(), 'saved.mp4');
    fs.writeFileSync(out, 'existing');
    const routes = [get, route('GET', '/private', () => new Response('file'))];
    const result = await memory(['get', 'm1', '-o', out], { routes });
    expect(result.code).toBe(2);
    expect(fs.readFileSync(out, 'utf8')).toBe('existing');
  });

  it.each(['short', 'long', 'expired', 'redirect', 'http'])(
    'rejects a %s download without partial files or link leakage',
    async (failure) => {
      const routes = [
        failure === 'http'
          ? route('GET', item, () =>
              json({
                ...entry,
                media: {
                  ...media,
                  url: signed.media.url.replace('https:', 'http:'),
                },
              }),
            )
          : get,
        route('GET', '/private', () => {
          if (failure === 'expired') throw new Error(signed.media.url);
          if (failure === 'redirect')
            return Response.redirect('https://example.com/other');
          return new Response(failure === 'short' ? 'a' : 'abcde');
        }),
      ];
      const { code, home, err, requests } = await memory(
        ['get', 'm1', '--out', 'video.mp4', '--json'],
        { routes },
      );
      expect(code).toBe(1);
      expect(JSON.parse(err).error.code).toBe('project_memory_download_failed');
      expect(err).not.toContain('signature');
      expect(fs.existsSync(path.join(home, 'video.mp4'))).toBe(false);
      expect(requests).toHaveLength(failure === 'http' ? 1 : 2);
    },
  );
});

describe('memory writes', () => {
  const created = route('POST', collection, () => json(entry, 201));
  const updated = route('PATCH', item, () => json({ ...entry, version: 4 }));
  const routes = [get, created, updated];

  it('sends content from stdin, a file or a flag and includes the optional lease', async () => {
    const file = path.join(tempDir(), 'text.txt');
    fs.writeFileSync(file, 'Note\n');
    for (const flags of [
      ['--content', 'Note\n'],
      ['--file', file],
      ['-f', '-'],
    ]) {
      const { code, out, requests } = await memory(
        ['create', ...flags, '--lease-id', 'L1'],
        { routes, stdin: 'Note\n' },
      );
      expect(code).toBe(0);
      expect(JSON.parse(requests[0].body!)).toEqual({
        content: 'Note\n',
        leaseId: 'L1',
      });
      expect(out).toContain('m1 (version 3)');
      expect(out).not.toContain('Note');
    }
  });

  it.each([
    ['png', 'image/png'],
    ['JPEG', 'image/jpeg'],
    ['webp', 'image/webp'],
    ['gif', 'image/gif'],
    ['mp4', 'video/mp4'],
    ['webm', 'video/webm'],
  ])(
    'uploads a local %s file without leaking its local path',
    async (ext, mimeType) => {
      const fileName = `reference.${ext}`;
      const local = path.join(tempDir(), fileName);
      fs.writeFileSync(local, 'data');
      const { code, out, requests } = await memory(
        ['create', '--media', local, '--json'],
        { routes },
      );
      expect(code).toBe(0);
      expect(JSON.parse(requests[0].body!)).toEqual({
        content: '',
        media: { fileName, mimeType, base64: 'ZGF0YQ==' },
      });
      expect(JSON.parse(out)).toEqual(entry);
    },
  );

  it('sends the original base version, preserves omitted media and supports explicit removal', async () => {
    for (const remove of [false, true]) {
      const flags = remove ? ['--remove-media', '--yes'] : [];
      const { code, out, requests } = await memory(
        ['update', 'm1', '--content', 'Edit', '--base-version', '3', ...flags],
        { routes },
      );
      expect(code).toBe(0);
      expect(out).toContain('version 4');
      expect(requests).toHaveLength(1);
      expect(JSON.parse(requests[0].body!)).toEqual({
        content: 'Edit',
        baseVersion: 3,
        ...(remove ? { media: null } : {}),
      });
    }
  });

  it('requires explicit confirmation to clear a caption even while replacing the attachment', async () => {
    const local = path.join(tempDir(), 'new.mp4');
    fs.writeFileSync(local, 'data');
    const update = [
      'update',
      'm1',
      '--base-version',
      '3',
      '--content',
      '',
      '--media',
      local,
    ];
    const refused = await memory(update, { routes });
    expect(refused.code).toBe(2);
    expect(refused.requests).toHaveLength(0);
    const saved = await memory([...update, '--yes'], { routes });
    expect(saved.code).toBe(0);
    expect(JSON.parse(saved.requests[0].body!)).toMatchObject({
      content: '',
      baseVersion: 3,
      media: { fileName: 'new.mp4' },
    });
  });

  it('preserves the caption when changing only media, refusing stale edits before uploading', async () => {
    const local = path.join(tempDir(), 'new.mp4');
    fs.writeFileSync(local, 'data');
    const update = (version: string) =>
      memory(['update', 'm1', '--media', local, '--base-version', version], {
        routes,
      });
    const { code, requests } = await update('3');
    expect(code).toBe(0);
    expect(requests.map((r) => r.method)).toEqual(['GET', 'PATCH']);
    expect(JSON.parse(requests[1].body!)).toEqual({
      content: entry.content,
      baseVersion: 3,
      media: { fileName: 'new.mp4', mimeType: 'video/mp4', base64: 'ZGF0YQ==' },
    });
    const stale = await update('2');
    expect(stale.code).toBe(1);
    expect(stale.err).toContain('project_memory_conflict');
    expect(stale.requests).toHaveLength(1);
  });

  it('requires confirmation and sends the version and lease in the delete query', async () => {
    const { code, requests, out } = await memory(
      [
        'delete',
        'm1',
        '--base-version',
        '3',
        '--yes',
        '--lease-id',
        'L1',
        '--json',
      ],
      {
        routes: [route('DELETE', item, () => json({ deleted: true }))],
      },
    );
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ deleted: true });
    expect(Object.fromEntries(requests[0].url.searchParams)).toEqual({
      baseVersion: '3',
      confirm: 'true',
      leaseId: 'L1',
    });
    expect(requests[0].body).toBeNull();
  });

  it.each(['update', 'delete'])(
    'reports %s conflicts without retrying stale changes',
    async (action) => {
      const traceId = 'b'.repeat(32);
      const flags = action === 'update' ? ['--content', 'Edit'] : ['--yes'];
      const method = action === 'update' ? 'PATCH' : 'DELETE';
      const { code, requests, err } = await memory(
        [action, 'm1', '--base-version', '3', '--json', ...flags],
        {
          routes: [
            route(method, item, () =>
              json({ code: 'project_memory_conflict' }, 409, {
                'x-trace-id': traceId,
              }),
            ),
          ],
        },
      );
      expect(code).toBe(1);
      expect(requests).toHaveLength(1);
      expect(JSON.parse(err).error).toMatchObject({
        code: 'project_memory_conflict',
        status: 409,
        traceId,
        message: expect.stringContaining('memory get'),
      });
    },
  );

  it('preserves permission failures', async () => {
    const { code, err } = await memory(
      ['update', 'm1', '--base-version', '3', '--content', 'note', '--json'],
      {
        routes: [
          route('PATCH', item, () =>
            json(
              { code: 'forbidden_project', message: 'Permission denied' },
              403,
            ),
          ),
        ],
      },
    );
    expect(code).toBe(1);
    expect(JSON.parse(err).error).toMatchObject({
      code: 'forbidden_project',
      status: 403,
    });
  });

  it('rejects invalid arguments, oversized files and unconfirmed removals before any API call', async () => {
    const huge = path.join(tempDir(), 'huge.mp4');
    fs.writeFileSync(huge, '');
    fs.truncateSync(huge, 15 * 1024 * 1024 + 1);
    for (const args of [
      ['get', '..'],
      ['get'],
      ['list', '--limit', '51'],
      ['list', '--limit', '1.5'],
      ['create'],
      ['create', '--content', ' '],
      ['create', '--content', 'x'.repeat(20001)],
      ['create', '--content', 'x', '--file', '-'],
      ['create', '--media', 'photo.svg'],
      ['create', '--media', huge],
      ['create', '--media', 'missing.png'],
      ['update', 'm1', '--content', 'text'],
      ['update', 'm1', '--base-version', '1'],
      ['update', 'm1', '--base-version', '2.1', '--content', 'text'],
      ['update', 'm1', '--base-version', '1', '--content', ''],
      ['update', 'm1', '--base-version', '1', '--remove-media'],
      [
        'update',
        'm1',
        '--base-version',
        '1',
        '--remove-media',
        '--yes',
        '--media',
        'test.jpg',
      ],
      ['delete', 'm1', '--yes'],
      ['delete', 'm1', '--base-version', '0', '--yes'],
      ['delete', 'm1', '--base-version', '1'],
    ]) {
      const { code, requests } = await memory(args);
      expect(code, args[0]).toBe(2);
      expect(requests).toHaveLength(0);
    }
  });
});
