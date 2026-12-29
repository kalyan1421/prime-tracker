import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardBody, useDisclosure } from '@heroui/react';
import { FiShield } from 'react-icons/fi';
import api from '../lib/api';
import { useMfaStepUpStore } from '../store/mfaStepUpStore';
import MfaSetupModal from '../components/MfaSetupModal';
import { ErrorState, LoadingState } from '../components/ui';
import WebsiteApp from '../website/WebsiteApp';

interface WebsiteStatus {
  /** Off until the server is told where the website is. */
  enabled: boolean;
  siteUrl: string;
  codeNeeded: boolean;
  codeSetUp: boolean;
}

/**
 * The public website's editor, behind a code from the person's authenticator app once a day
 * (Kalyan, 26 Dec 2026). The server refuses every website request without one; this only says
 * so before the first screen rather than after it.
 */
export default function WebsitePage() {
  const qc = useQueryClient();
  const requestCode = useMfaStepUpStore((s) => s.requestStepUp);
  const { isOpen, onOpen, onClose } = useDisclosure();
  const { data: status, isError, refetch } = useQuery<WebsiteStatus>({
    queryKey: ['website-status'],
    queryFn: () => api.get('/website/status').then((r) => r.data),
    refetchOnWindowFocus: false,
  });

  // Once open, it stays open. When the day runs out mid-edit the next save asks for a code on
  // its own (lib/api); closing the editor here would throw away what was typed.
  const [opened, setOpened] = useState(false);
  const ready = !!status?.enabled && status.codeSetUp && !status.codeNeeded;
  useEffect(() => { if (ready) setOpened(true); }, [ready]);

  const askForCode = async () => {
    try {
      await requestCode();
      await qc.invalidateQueries({ queryKey: ['website-status'] });
    } catch { /* they closed the prompt; the button is still there */ }
  };
  // Asked for straight away the first time, so a day starts with one step and not two.
  const asked = useRef(false);
  const askNow = !!status?.enabled && status.codeSetUp && status.codeNeeded;
  useEffect(() => {
    if (!askNow || asked.current) return;
    asked.current = true;
    void askForCode();
  }, [askNow]); // eslint-disable-line react-hooks/exhaustive-deps

  if (isError) return <ErrorState message="The website editor could not be opened. Reload the page to try again." />;
  if (!status) return <LoadingState />;
  if (!status.enabled) return <ErrorState message="Website editing is not switched on for this tracker yet." />;
  if (opened) return <WebsiteApp siteUrl={status.siteUrl} />;

  return (
    <>
      <Card className="max-w-lg border border-gray-200" shadow="none">
        <CardBody className="gap-3 p-5">
          <h1 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
            <FiShield className="text-gray-500" aria-hidden />
            {status.codeSetUp ? 'Enter today’s code' : 'Set up two-step sign-in first'}
          </h1>
          <p className="text-sm text-gray-600">
            {status.codeSetUp
              ? 'Changes here go live on the public website, so it asks for a code from your authenticator app once a day.'
              : 'Changes here go live on the public website, so everyone who edits it needs an authenticator app on their phone. It takes a minute, and after that you enter a code once a day.'}
          </p>
          <div>
            <Button size="sm" color="primary" onPress={status.codeSetUp ? askForCode : onOpen}>
              {status.codeSetUp ? 'Enter code' : 'Set it up'}
            </Button>
          </div>
        </CardBody>
      </Card>
      <MfaSetupModal isOpen={isOpen} onClose={() => { onClose(); void refetch(); }} />
    </>
  );
}
