import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export type Bucket = 'submissions' | 'feedback';

/** Long enough for a slow connection to start the download, short enough that a shared link dies. */
const DOWNLOAD_SECONDS = 300;

/** The bucket only sees the type the browser claims, so the name is checked here: no `essay.pdf.exe`. */
export const uploadUrlBody = z.strictObject({
  fileName: z
    .string()
    .trim()
    .max(255)
    .regex(/\.(pdf|docx?)$/i, 'Choose a PDF or Word document'),
});

export type UploadUrlBody = z.infer<typeof uploadUrlBody>;

export interface UploadTarget {
  bucket: Bucket;
  /** Sent back to the API to confirm the upload. */
  path: string;
  /** Where the browser PUTs the file. It can't overwrite an existing one. */
  signedUrl: string;
}

export interface FileLink {
  /** Works for 5 minutes. */
  url: string;
  fileName: string;
}

export interface Storage {
  /** `ownerId` is the folder: only that student, or that review's mentor, can confirm the file. */
  createUpload: (bucket: Bucket, ownerId: string, fileName: string) => Promise<UploadTarget>;
  createDownload: (bucket: Bucket, path: string, fileName: string) => Promise<FileLink>;
  exists: (bucket: Bucket, path: string) => Promise<boolean>;
}

/** Supabase Storage over HTTP, with the secret key. The buckets enforce file size and type. */
export function createStorage(supabaseUrl: string, secretKey: string | undefined): Storage {
  const base = `${supabaseUrl}/storage/v1`;

  async function call(path: string, init?: RequestInit): Promise<Response> {
    if (!secretKey) throw new Error('SUPABASE_SECRET_KEY is not set, so file uploads and downloads are off');
    return fetch(`${base}${path}`, {
      ...init,
      headers: { apikey: secretKey, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
  }

  async function sign(path: string, body: object = {}): Promise<string> {
    const res = await call(path, { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`Storage refused to sign a link (${res.status})`);
    const { url, signedURL } = (await res.json()) as { url?: string; signedURL?: string };
    return `${base}${url ?? signedURL}`;
  }

  return {
    createUpload: async (bucket, ownerId, fileName) => {
      const path = newUploadPath(ownerId, fileName);
      return { bucket, path, signedUrl: await sign(`/object/upload/sign/${bucket}/${path}`) };
    },
    createDownload: async (bucket, path, fileName) => {
      const url = await sign(`/object/sign/${bucket}/${path}`, { expiresIn: DOWNLOAD_SECONDS });
      // Always a download: a student's file never renders in the mentor's browser.
      return { url: `${url}&download=${encodeURIComponent(fileName)}`, fileName };
    },
    exists: async (bucket, path) => {
      const res = await call(`/object/info/${bucket}/${path}`);
      // Storage answers 400 for a missing object.
      if (!res.ok && res.status !== 400 && res.status !== 404) throw new Error(`Storage lookup failed (${res.status})`);
      return res.ok;
    },
  };
}

/** `{owner}/{upload id}/{safe name}`: made here, never by the browser (section 8, O4). */
export function newUploadPath(ownerId: string, fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const base = fileName
    .slice(0, dot)
    .normalize('NFKD') // é becomes e plus an accent, which the next line drops
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-|-$/g, '');
  return `${ownerId}/${randomUUID()}/${base || 'file'}${fileName.slice(dot).toLowerCase()}`;
}

/** The file name when `path` is one newUploadPath made for this owner, otherwise null. */
export function uploadedFileName(ownerId: string, path: string): string | null {
  const [owner, id, name, ...rest] = path.split('/');
  const valid =
    owner === ownerId && /^[0-9a-f-]{36}$/.test(id ?? '') && /^[a-z0-9-]{1,80}\.(pdf|docx?)$/.test(name ?? '') && rest.length === 0;
  return valid && name ? name : null;
}
