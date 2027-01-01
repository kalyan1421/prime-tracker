import { NotificationType } from '@prisma/client';
import { NotificationsService } from './notifications.service';

/**
 * send() is awaited inside the request that raised the alert. Emails must not hold that
 * request open, must leave one at a time, and one failure must not stop the rest.
 */
function makeService() {
  const prisma: any = {
    notificationPreference: { findMany: jest.fn().mockResolvedValue([]) },
    notification: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    user: {
      findMany: jest.fn().mockImplementation(({ where }: any) =>
        Promise.resolve(where.id.in.map((id: string) => ({ id, email: `${id}@x.test`, name: id })))),
    },
  };
  const service = new NotificationsService(prisma, { get: (_k: string, d?: string) => d } as any, { emitToUser: jest.fn() } as any);
  const sent: string[] = [];
  const release: Array<(err?: Error) => void> = [];
  (service as any).mailer = {
    sendMail: jest.fn((msg: { to: string }) => {
      sent.push(msg.to);
      return new Promise<void>((resolve, reject) => release.push((err) => (err ? reject(err) : resolve())));
    }),
  };
  const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
  return { service, sent, release, warn };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const send = (service: NotificationsService) =>
  service.send({ userIds: ['u1', 'u2', 'u3'], type: NotificationType.PAYMENT_OVERDUE, title: 'T', body: 'B', dedupeKey: 'k' });

describe('NotificationsService: emails leave behind the request', () => {
  it('returns while the first email is still going out, and sends one at a time', async () => {
    const { service, sent, release } = makeService();
    await send(service); // would hang here if send() waited for the mail server
    await settle();
    expect(sent).toEqual(['u1@x.test']);

    release[0]();
    await settle();
    expect(sent).toEqual(['u1@x.test', 'u2@x.test']);
  });

  it('a refused email is logged by user id and the next one still goes', async () => {
    const { service, sent, release, warn } = makeService();
    await send(service);
    await settle();
    release[0](new Error('refused'));
    await settle();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('to user u1'));
    expect(sent).toEqual(['u1@x.test', 'u2@x.test']);
  });
});
