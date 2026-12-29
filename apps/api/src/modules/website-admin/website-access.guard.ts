import { CanActivate, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { WebsiteClient } from './website-client';

export interface WebsiteUser {
  sub: string;
  email: string;
  permissions: string[];
}

/**
 * Every website route needs the feature switched on. Signing in and the website permissions
 * are the only other checks: the once-a-day authenticator code was removed at Kalyan's request
 * (29 Dec 2026). Sign-ins still record when a code was given, so it can be asked for again here.
 */
@Injectable()
export class WebsiteAccessGuard implements CanActivate {
  constructor(private website: WebsiteClient) {}

  canActivate(): boolean {
    if (!this.website.target()) throw new ServiceUnavailableException('Editing the website from here is switched off.');
    return true;
  }
}
