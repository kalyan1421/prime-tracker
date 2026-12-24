import {
  CanActivate, ExecutionContext, Injectable, Logger, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verify } from '../website-sync/website-signature';

/**
 * Admits only requests the public website signed. It holds no tracker login: the secret it
 * shares with WebsiteSyncService can do this one thing and nothing a user can.
 */
@Injectable()
export class WebsiteSignatureGuard implements CanActivate {
  private readonly logger = new Logger(WebsiteSignatureGuard.name);

  constructor(private config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = (this.config.get<string>('WEBSITE_SYNC_SECRET') ?? '').trim();
    // The same "switched off" values WebsiteSyncService.target() reads. 503, so the website
    // keeps the enquiry and tries again rather than taking this for a wrong secret.
    if (secret.length < 32) throw new ServiceUnavailableException('Website enquiries are not configured');

    const req = context.switchToHttp().getRequest<Request & { rawBody?: Buffer }>();
    const failure = verify(
      secret, req.header(TIMESTAMP_HEADER), req.header(SIGNATURE_HEADER), req.originalUrl, req.rawBody ?? Buffer.alloc(0),
    );
    if (failure) {
      this.logger.warn(`Rejected website enquiry from ${req.ip}: signature ${failure}`);
      throw new UnauthorizedException('Invalid signature');
    }
    return true;
  }
}
