import { CanActivate, ExecutionContext, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { MFA_REQUIRED_MESSAGE } from '@prime-tracker/shared';
import { WebsiteClient } from './website-client';

/** How long one authenticator code covers the website (Kalyan, 26 Dec 2026: once a day). */
export const WEBSITE_CODE_MS = 24 * 60 * 60 * 1000;

export interface WebsiteUser {
  sub: string;
  email: string;
  permissions: string[];
  mfaEnabled?: boolean;
  /** When this sign-in last proved its code, in ms. Survives token refreshes. */
  mfaVerifiedAt?: number | null;
}

export function codeIsFresh(user: Pick<WebsiteUser, 'mfaEnabled' | 'mfaVerifiedAt'> | undefined, now = Date.now()): boolean {
  return !!user?.mfaEnabled && !!user.mfaVerifiedAt && now - user.mfaVerifiedAt < WEBSITE_CODE_MS;
}

/**
 * Every website route needs the feature switched on and a code given in the last 24 hours.
 * MfaGuard's rule is stricter (it lapses with the 15-minute access token) because it guards
 * money; someone writing a news post for an hour should not be asked four times.
 */
@Injectable()
export class WebsiteAccessGuard implements CanActivate {
  constructor(private website: WebsiteClient) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.website.target()) throw new ServiceUnavailableException('Editing the website from here is switched off.');
    // The message the web app answers with its "Verify it's you" prompt.
    if (!codeIsFresh(context.switchToHttp().getRequest().user)) throw new ForbiddenException(MFA_REQUIRED_MESSAGE);
    return true;
  }
}
