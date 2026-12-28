/**
 * `features context`, `memory`, `comments`, `comment` and `image` (GRO-3412).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { imageFiles } from '../src/commands/feature-notes.js';
import { main } from '../src/main.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  type FakeOptions,
} from './helpers.js';

const P = 'proj-1';
const FEATURE = `${BASE}/projects/${P}/features/f1`;

const MEMORY = {
  featureId: 'f1',
  content: '# Login\n\nThe code expires after 10 minutes.',
  version: 3,
  maxLength: 20000,
  updatedAt: '2026-12-28T10:00:00.000Z',
  updatedBy: { type: 'agent', name: 'Claude', userId: null },
};

const COMMENTS = {
  comments: [
    {
      id: 'c2',
      featureId: 'f1',
      body: 'Checked the wrong code: error shown.',
      author: { type: 'agent', name: 'Claude', userId: null },
      createdAt: '2026-12-28T11:00:00.000Z',
      canDelete: false,
    },
    {
      id: 'c1',
      featureId: 'f1',
      body: 'Please check the phone width.',
      author: { type: 'person', name: 'Sam Doe', userId: 'u1' },
      createdAt: '2026-12-28T09:00:00.000Z',
      canDelete: false,
    },
  ],
  total: 5,
  nextCursor: 'CUR_1',
};

const CONTEXT = {
  featureId: 'f1',
  title: 'Sign in with a code',
  status: 'working',
  memory: MEMORY,
  comments: COMMENTS,
  images: [
    {
      attachmentId: 'a1',
      fileName: 'login.png',
      mimeType: 'image/png',
      size: 12,
      description: 'Login page, phone',
      addedBy: 'Claude',
      own: true,
      createdAt: '2026-12-28T11:00:00.000Z',
    },
  ],
  files: 2,
  limit: 60,
};

/** Runs `growcodes features …` against fake routes. */
async function features(argv: string[], options: FakeOptions = {}) {
  const f = makeRuntime({
    ...options,
    env: {
      GROWCODES_API_URL: API,
      GROWCODES_TOKEN_STORE: 'file',
      GROWCODES_TOKEN: 'grow_hpt_PERSONALSECRET123',
    },
  });
  const code = await main(['features', ...argv, '-p', P], f.rt);
  return { code, f, out: f.stdout(), err: f.stderr() };
}

const contextRoutes = [route('GET', `${FEATURE}/context`, () => json(CONTEXT))];

describe('features context', () => {
  it('shows memory, comments and pictures, and the raw answer with --json', async () => {
    const plain = await features(['context', 'f1'], { routes: contextRoutes });
    expect(plain.code).toBe(0);
    for (const text of [
      '# Sign in with a code (working)',
      'Memory version 3, changed 2026-12-28T10:00:00.000Z by Claude (AI agent).',
      'The code expires after 10 minutes.',
      '[2026-12-28T11:00:00.000Z] Claude (AI agent)\nChecked the wrong code',
      '[2026-12-28T09:00:00.000Z] Sam Doe\nPlease check',
      '2 of 5 comments. Older ones: growcodes features comments f1 --cursor CUR_1',
      '## Pictures (2 of 60 files)',
      'growcodes features image f1 <attachmentId> --out <path>',
    ])
      expect(plain.out).toContain(text);
    expect(plain.out).toMatch(/a1\s+login\.png\s+Login page, phone\s+Claude/);

    const raw = await features(['context', 'f1', '--json'], {
      routes: contextRoutes,
    });
    expect(JSON.parse(raw.out)).toEqual(CONTEXT);
    expect((await features(['context'])).code).toBe(2);
  });

  it('says so when a feature has no notes', async () => {
    const { out } = await features(['context', 'f1'], {
      routes: [
        route('GET', `${FEATURE}/context`, () =>
          json({
            ...CONTEXT,
            memory: {
              ...MEMORY,
              content: '',
              version: 0,
              updatedAt: null,
              updatedBy: null,
            },
            comments: { comments: [], total: 0, nextCursor: null },
            images: [],
            files: 0,
          }),
        ),
      ],
    });
    expect(out).toContain('No memory saved yet (version 0).');
    expect(out).toContain('No comments yet.');
    expect(out).toContain('(none)');
    expect(out).not.toContain('features image');
  });
});

describe('features memory', () => {
  it('prints the exact text on stdout and the version on stderr', async () => {
    const piped = await features(['memory', 'f1'], { routes: contextRoutes });
    expect(piped.code).toBe(0);
    expect(piped.out).toBe(MEMORY.content);
    expect(piped.err).toContain('Memory version 3');
    const terminal = await features(['memory', 'f1'], {
      routes: contextRoutes,
      stdoutIsTTY: true,
    });
    expect(terminal.out).toBe(`${MEMORY.content}\n`);
    const raw = await features(['memory', 'f1', '--json'], {
      routes: contextRoutes,
    });
    expect(JSON.parse(raw.out)).toEqual(MEMORY);
    expect(raw.err).toBe('');
  });

  it('replaces the text from a file or stdin, based on a version', async () => {
    const seen: unknown[] = [];
    const routes = [
      route('PUT', `${FEATURE}/memory`, (req) => {
        seen.push(JSON.parse(req.body ?? ''));
        return json({ ...MEMORY, version: 4 });
      }),
    ];
    const set = (stdin: string, ...flags: string[]) =>
      features(['memory', 'f1', ...flags], { routes, stdin });

    const file = path.join(makeRuntime().home, 'memory.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'From a file\n');
    const saved = await set('', '--set-file', file, '--base-version', '3');
    expect(saved.code).toBe(0);
    expect(saved.out).toContain('Saved. Memory version 4');
    expect(
      (await set('From stdin', '--set-file', '-', '--base-version', '0')).code,
    ).toBe(0);
    expect(seen).toEqual([
      { content: 'From a file\n', baseVersion: 3 },
      { content: 'From stdin', baseVersion: 0 },
    ]);

    // An empty text would clear the memory, for example after a failed pipe.
    const empty = await set('', '--set-file', '-', '--base-version', '3');
    expect(empty.code).toBe(2);
    expect(empty.err).toContain('confirmation_required');
    for (const [stdin, ...flags] of [
      ['x', '--set-file', '-'],
      ['x', '--base-version', '3'],
      ['x', '--set-file', '-', '--base-version', '1.5'],
      ['x'.repeat(20_001), '--set-file', '-', '--base-version', '3'],
      ['x', '--set-file', '/does/not/exist.md', '--base-version', '3'],
    ])
      expect((await set(stdin, ...flags)).code, flags.join(' ')).toBe(2);
    expect(seen).toHaveLength(2);

    expect(
      (await set('', '--set-file', '-', '--base-version', '3', '--yes')).code,
    ).toBe(0);
    expect(seen[2]).toEqual({ content: '', baseVersion: 3 });
  });

  it('a save on an old version fails with the code and the command to read again', async () => {
    const routes = [
      route('PUT', `${FEATURE}/memory`, () =>
        json(
          {
            statusCode: 409,
            error: 'Internal Server Error',
            code: 'feature_memory_conflict',
            message:
              'The memory of this feature changed since you read it. Nothing was saved.',
            details: { currentVersion: 5 },
          },
          409,
        ),
      ),
    ];
    const args = ['memory', 'f1', '--set-file', '-', '--base-version', '3'];
    const plain = await features(args, { routes, stdin: 'x' });
    expect(plain.code).toBe(1);
    expect(plain.err).toContain('Nothing was saved.');
    expect(plain.err).toContain('growcodes features memory f1');
    const raw = await features([...args, '--json'], { routes, stdin: 'x' });
    expect(JSON.parse(raw.err).error).toMatchObject({
      code: 'feature_memory_conflict',
      status: 409,
    });
  });
});

describe('features comments and comment', () => {
  it('lists a page of comments', async () => {
    const seen: string[] = [];
    const routes = [
      route('GET', new RegExp(`^${FEATURE}/comments`), (req) => {
        seen.push(new URL(req.url).search);
        return json(
          seen.length === 1
            ? COMMENTS
            : { comments: [], total: 5, nextCursor: null },
        );
      }),
    ];
    const list = (...flags: string[]) =>
      features(['comments', 'f1', ...flags], { routes });
    const first = await list('--limit', '2');
    expect(first.code).toBe(0);
    expect(first.out).toContain('Please check the phone width.');
    expect(first.out).toContain('--cursor CUR_1');
    expect((await list('--cursor', 'CUR_1')).out).toContain(
      'No older comments.',
    );
    expect(seen).toEqual(['?limit=2', '?cursor=CUR_1']);
    for (const limit of ['0', '101', '1.5'])
      expect((await list('--limit', limit)).code, limit).toBe(2);
  });

  it('adds a comment from a flag, a file or stdin', async () => {
    const seen: unknown[] = [];
    const routes = [
      route('POST', `${FEATURE}/comments`, (req) => {
        seen.push(JSON.parse(req.body ?? ''));
        return json({ ...COMMENTS.comments[0], id: 'c9' }, 201);
      }),
    ];
    const add = (stdin: string, ...flags: string[]) =>
      features(['comment', 'f1', ...flags], { routes, stdin });
    const done = await add('', '--body', 'Built and checked');
    expect(done.code).toBe(0);
    expect(done.out).toContain('Added comment c9.');
    expect((await add('Two\nlines\n', '--body-file', '-')).code).toBe(0);
    expect(seen).toEqual([
      { body: 'Built and checked' },
      { body: 'Two\nlines' },
    ]);
    for (const [stdin, ...flags] of [
      [''],
      ['x', '--body', 'a', '--body-file', '-'],
      [' \n', '--body-file', '-'],
      ['x'.repeat(10_001), '--body-file', '-'],
    ])
      expect((await add(stdin, ...flags)).code, flags.join(' ')).toBe(2);
    expect(seen).toHaveLength(2);
  });
});

describe('features image', () => {
  const PARTS = ['top of the page', 'bottom of the page'].map((text, i) => ({
    mimeType: 'image/webp',
    data: Buffer.from(text).toString('base64'),
    width: 1440,
    height: 1568 - i,
  }));
  const IMAGE = {
    attachmentId: 'a1',
    fileName: 'login.png',
    description: 'Login page, wide',
    addedBy: 'Claude',
    createdAt: '2026-12-28T11:00:00.000Z',
    width: 1440,
    height: 3135,
  };
  const routes = (parts: unknown[]) => [
    route('GET', `${FEATURE}/images/a1/view`, () => json({ ...IMAGE, parts })),
  ];

  it('writes each part as a file and prints paths and description, never base64', async () => {
    const dir = path.join(makeRuntime().home, 'pictures');
    const out = path.join(dir, 'login.png');
    const both = await features(['image', 'f1', 'a1', '--out', out], {
      routes: routes(PARTS),
    });
    expect(both.code).toBe(0);
    const files = [1, 2].map((n) => path.join(dir, `login-${n}.webp`));
    expect(files.map((file) => fs.readFileSync(file, 'utf8'))).toEqual([
      'top of the page',
      'bottom of the page',
    ]);
    for (const text of [...files, '1440x1567', 'Login page, wide'])
      expect(both.out).toContain(text);

    const one = await features(['image', 'f1', 'a1', '-o', dir, '--json'], {
      routes: routes(PARTS.slice(0, 1)),
    });
    const file = path.join(dir, 'a1.webp');
    expect(JSON.parse(one.out)).toEqual({
      ...IMAGE,
      files: [
        {
          path: file,
          mimeType: 'image/webp',
          width: 1440,
          height: 1568,
          bytes: 15,
        },
      ],
    });
    expect(fs.existsSync(file)).toBe(true);
    for (const { data } of PARTS)
      expect(both.out + both.err + one.out + one.err).not.toContain(data);
  });

  it('needs --out and refuses an unknown picture type without writing', async () => {
    expect((await features(['image', 'f1', 'a1'])).code).toBe(2);
    expect((await features(['image', 'f1', '--out', 'x'])).code).toBe(2);
    const dir = path.join(makeRuntime().home, 'none');
    const wrong = await features(
      ['image', 'f1', 'a1', '--out', path.join(dir, 'a')],
      { routes: routes([PARTS[0], { ...PARTS[1], mimeType: 'text/html' }]) },
    );
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain('feature_image_unreadable');
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('names files after the type of the picture', () => {
    const names = (out: string, mimeType: string, folder = false) =>
      imageFiles(
        out,
        { attachmentId: 'a1', parts: [{ ...PARTS[0], mimeType }] },
        folder,
      );
    expect(names('a', 'image/webp')).toEqual(['a.webp']);
    expect(names('a.v2', 'image/webp')).toEqual(['a.v2.webp']);
    expect(names('a.png', 'image/webp')).toEqual(['a.webp']);
    expect(names('a.JPEG', 'image/jpeg')).toEqual(['a.JPEG']);
    expect(names('shots.png', 'image/png', true)).toEqual([
      path.join('shots.png', 'a1.png'),
    ]);
  });
});
