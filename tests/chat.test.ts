import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..');

test('the launcher ignores a .env in the working folder, as video-titles does', () => {
  // Bun loads the cwd's .env before index.ts reads the clone's, and dotenv never overrides it.
  expect(readFileSync(join(repo, 'video-description'), 'utf8')).toContain('bun --no-env-file run');
});

// Runs the CLI with mocked prompts and fetch, plus a fake transcribe and pbcopy on PATH,
// so nothing real is called and the clipboard is never touched.
function runChat(name: string, { reply, transcribeExit, srt }: { reply: string; transcribeExit?: number; srt?: boolean }) {
  const temp = mkdtempSync(join(tmpdir(), `${name}-chat-`));
  const clone = join(temp, 'clone');
  mkdirSync(clone, { recursive: true });
  cpSync(join(repo, 'index.ts'), join(clone, 'index.ts'));
  cpSync(join(repo, 'lib'), join(clone, 'lib'), { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(clone, 'node_modules'), 'junction');
  writeFileSync(join(clone, '.env'), 'OPENROUTER_API_KEY=test-local-key\n');
  const bin = join(temp, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'transcribe'), `#!/bin/sh\necho 'transcribe: ffmpeg failed' >&2\nexit ${transcribeExit ?? 0}\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'pbcopy'), '#!/bin/sh\ncat > /dev/null\n', { mode: 0o755 });
  const video = join(temp, 'clip.mp4');
  writeFileSync(video, '');
  if (srt) writeFileSync(join(temp, 'clip.srt'), '1\n00:00:00,000 --> 00:00:01,000\nBuilding a backend\n');
  const preload = join(clone, 'mock.ts');
  writeFileSync(preload, `
    import { mock } from 'bun:test';
    mock.module('@inquirer/prompts', () => ({
      confirm: async () => true,
      select: async () => { throw new Error('unexpected select'); },
      input: async () => 'quit',
    }));
    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: ${JSON.stringify(reply)} } }] });
  `);
  const env: Record<string, string | undefined> = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  delete env.OPENROUTER_API_KEY;
  const result = Bun.spawnSync([process.execPath, '--no-env-file', '--preload', preload, join(clone, 'index.ts'), video], { cwd: temp, env });
  return { temp, result };
}

test.skipIf(process.platform === 'win32')('a failed transcribe carries on without a transcript instead of crashing', () => {
  const { temp, result } = runChat('video-description', { reply: 'Some output', transcribeExit: 3 });
  try {
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain('continuing without');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('an empty model reply is an error, not a saved exchange', () => {
  const { temp, result } = runChat('video-description', { reply: '', srt: true });
  try {
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toContain('Empty reply');
    expect(existsSync(join(temp, 'clip-description.txt'))).toBe(false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
