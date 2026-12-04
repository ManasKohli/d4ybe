import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newUploadPath, uploadedFileName } from './storage.js';

const owner = randomUUID();

describe('upload paths', () => {
  it.each([
    ['My Essay (final).PDF', 'my-essay-final-.pdf'],
    ['../../etc/passwd', 'etc-passwd'],
    ['履歴.pdf', 'pdf'],
    ['???', 'file'],
    [`${'a'.repeat(300)}.docx`, `${'a'.repeat(95)}.docx`],
  ])('cleans %s, and accepts the path back from its owner only', (fileName, safe) => {
    const path = newUploadPath(owner, fileName);
    expect(uploadedFileName(owner, path)).toBe(safe);
    expect(uploadedFileName(randomUUID(), path)).toBeNull();
  });

  it.each(['', owner, `${owner}/x/a.pdf`, `${owner}/${randomUUID()}/`, `${owner}/${randomUUID()}/..`, `${owner}/${randomUUID()}/a/b.pdf`, `${owner}/${randomUUID()}/a.pdf?x`])(
    'refuses %s',
    (path) => {
      expect(uploadedFileName(owner, path)).toBeNull();
    },
  );
});
