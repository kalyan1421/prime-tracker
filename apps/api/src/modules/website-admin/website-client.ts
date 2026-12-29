import { BadGatewayException, HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import {
  ADMIN_ACTOR_HEADER, ADMIN_DIGEST_HEADER, ADMIN_NONCE_HEADER, ADMIN_SIGNATURE_HEADER, ADMIN_TIMESTAMP_HEADER,
  WebsiteActor, bodyDigest, encodeActor, signAdmin, uploadDigest,
} from './website-admin-signature';

const TIMEOUT_MS = 30_000;
/** An image is resized into every size the site uses before the website answers. */
const UPLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_PUBLIC_URL = 'https://theprimedeveloper.com';

/** Only this machine: the website refuses a signed edit that came in from outside, and so do we. */
const LOOPBACK_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//;

/** A website answer passed on as it is. Anything else means the website itself is in trouble. */
const PASSED_ON = new Set([400, 403, 404, 409, 413, 415, 422, 429]);

export interface UploadFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
}

export interface WebsiteRequest {
  method: string;
  /** Under the website's /api, with its query: `/admin/properties?…`. */
  path: string;
  actor: WebsiteActor;
  /** JSON bytes, sent on exactly as they arrived so the digest is of what the person sent. */
  body?: Buffer | string;
  upload?: { folder: string; file: UploadFile };
}

/** Calls the public website's admin API for a person signed in here. */
@Injectable()
export class WebsiteClient {
  private readonly logger = new Logger(WebsiteClient.name);

  constructor(private config: ConfigService) {}

  private read(key: string): string {
    const value = (this.config.get<string>(key) ?? '').trim();
    return value === 'REPLACE_ME' ? '' : value;
  }

  /** The website API on this server, or null while editing from here is switched off. */
  target(): { api: string; secret: string } | null {
    if (this.read('WEBSITE_EDITOR_ENABLED') !== 'true') return null;
    // The unit push already knows where the website is, and shares its secret.
    const url = this.read('WEBSITE_SYNC_URL');
    const secret = this.read('WEBSITE_SYNC_SECRET');
    if (!LOOPBACK_URL.test(url) || secret.length < 32) return null;
    return { api: new URL(url).origin, secret };
  }

  /** The address visitors use, for links, photos and 3D files. */
  publicUrl(): string {
    try {
      return new URL(this.read('WEBSITE_PUBLIC_URL') || DEFAULT_PUBLIC_URL).origin;
    } catch {
      return DEFAULT_PUBLIC_URL;
    }
  }

  async send<T = unknown>(request: WebsiteRequest): Promise<T> {
    const target = this.target();
    if (!target) throw new ServiceUnavailableException('Editing the website from here is switched off.');
    const { method, actor, upload } = request;
    const path = `/api${request.path}`;

    const parts = {
      timestamp: String(Date.now()),
      nonce: randomUUID(),
      method,
      target: path,
      actor: encodeActor(actor),
      digest: upload ? uploadDigest(upload.folder, upload.file.buffer) : bodyDigest(request.body ?? ''),
    };
    const headers: Record<string, string> = {
      [ADMIN_SIGNATURE_HEADER]: signAdmin(target.secret, parts),
      [ADMIN_TIMESTAMP_HEADER]: parts.timestamp,
      [ADMIN_NONCE_HEADER]: parts.nonce,
      [ADMIN_ACTOR_HEADER]: parts.actor,
      [ADMIN_DIGEST_HEADER]: parts.digest,
    };

    let body: BodyInit | undefined;
    if (upload) {
      const form = new FormData();
      form.append('folder', upload.folder);
      form.append('file', new Blob([new Uint8Array(upload.file.buffer)], { type: upload.file.mimetype }), upload.file.originalname);
      body = form;
    } else if (request.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = typeof request.body === 'string' ? request.body : new Uint8Array(request.body);
    }

    let res: Response;
    try {
      res = await fetch(`${target.api}${path}`, {
        method, headers, body,
        // Signed for this address only.
        redirect: 'error',
        signal: AbortSignal.timeout(upload ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS),
      });
    } catch (err) {
      this.logger.error(`Website ${method} ${request.path.split('?')[0]} got no answer: ${(err as Error).message}`);
      throw new ServiceUnavailableException(
        method === 'GET'
          ? 'The website is not answering. Try again in a minute.'
          : 'The website did not answer, so this may not have been saved. Reload the page to check before trying again.',
      );
    }

    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON: a proxy's error page, which the status already covers */
    }
    if (res.ok) return data as T;

    if (PASSED_ON.has(res.status)) {
      throw new HttpException(data ?? { statusCode: res.status, message: `The website refused this (${res.status}).` }, res.status);
    }
    // Never a 401 from here: the browser would read it as this person's own session having ended.
    this.logger.error(`Website ${method} ${request.path.split('?')[0]} answered ${res.status}: ${text.slice(0, 300)}`);
    throw new BadGatewayException(
      res.status === 401
        ? 'The website refused the tracker\'s signature. Ask an administrator to check the connection.'
        : 'Something went wrong on the website. Try again in a minute.',
    );
  }
}
