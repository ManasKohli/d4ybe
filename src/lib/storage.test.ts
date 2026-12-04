import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newUploadPath, uploadedFileName, uploadUrlBody } from './storage.js';

const owner = randomUUID();

describe('upload paths', () => {
  it.each([
    ['My Essay (final).PDF', 'my-essay-final.pdf'],
    ['Résumé v2.1.doc', 'resume-v2-1.doc'],
    ['../../etc/passwd.pdf', 'etc-passwd.pdf'],
    ['履歴.pdf', 'file.pdf'],
    [`${'a'.repeat(240)}.docx`, `${'a'.repeat(80)}.docx`],
  ])('cleans %s, and accepts the path back from its owner only', (fileName, safe) => {
    const path = newUploadPath(owner, fileName);
    expect(uploadedFileName(owner, path)).toBe(safe);
    expect(uploadedFileName(randomUUID(), path)).toBeNull();
  });

  it.each(['', owner, `${owner}/x/a.pdf`, `${owner}/${randomUUID()}/`, `${owner}/${randomUUID()}/..`, `${owner}/${randomUUID()}/a.pdf.exe`, `${owner}/${randomUUID()}/a/b.pdf`, `${owner}/${randomUUID()}/a.pdf?x`])(
    'refuses %s',
    (path) => {
      expect(uploadedFileName(owner, path)).toBeNull();
    },
  );
});

it.each(['essay.pdf.exe', 'essay.html', 'essay.docm', 'essay', 'pdf'])('refuses to upload %s', (fileName) => {
  expect(uploadUrlBody.safeParse({ fileName }).success).toBe(false);
});
