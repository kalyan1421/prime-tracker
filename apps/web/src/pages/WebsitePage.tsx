import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { ErrorState, LoadingState } from '../components/ui';
import WebsiteApp from '../website/WebsiteApp';

interface WebsiteStatus {
  /** Off until the server is told where the website is. */
  enabled: boolean;
  siteUrl: string;
}

/** The public website's editor, for anyone signed in with a website permission. */
export default function WebsitePage() {
  const { data: status, isError } = useQuery<WebsiteStatus>({
    queryKey: ['website-status'],
    queryFn: () => api.get('/website/status').then((r) => r.data),
    refetchOnWindowFocus: false,
  });

  // A failed refresh must not close an open editor: that would throw away what was typed.
  if (!status) return isError ? <ErrorState message="The website editor could not be opened. Reload the page to try again." /> : <LoadingState />;
  if (!status.enabled) return <ErrorState message="Website editing is not switched on for this tracker yet." />;
  return <WebsiteApp siteUrl={status.siteUrl} />;
}
