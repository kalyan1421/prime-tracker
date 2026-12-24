/**
 * Website forms waiting for a project. What matters: an empty list takes no room, nothing
 * can be added without a project, and only an inquiry about a known page offers to
 * remember the choice.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WebsiteInquiriesPanel } from './WebsiteInquiriesPanel';

const hooks = {
  items: [] as any[],
  assign: vi.fn().mockResolvedValue({}),
  dismiss: vi.fn().mockResolvedValue({}),
};

vi.mock('../hooks/useApi', () => ({
  useWebsiteInquiries: () => ({ data: hooks.items }),
  useAssignWebsiteInquiry: () => ({ mutateAsync: hooks.assign, isPending: false }),
  useDismissWebsiteInquiry: () => ({ mutateAsync: hooks.dismiss, isPending: false }),
}));

const inquiry = (over = {}) => ({
  id: 'q1', form: 'invest', name: 'Asha Rao', email: 'asha@example.com', phone: null, message: 'Tell me more',
  details: { investmentTrack: 'Equity' }, propertySlug: null, propertyName: null, unitLabel: null, buildingLabel: null,
  submittedAt: '2026-12-20T15:00:00.000Z', ...over,
});
const PROJECTS = [{ id: 'p1', name: 'POW Leander' }];

beforeEach(() => {
  hooks.items = [];
  hooks.assign.mockClear();
  hooks.dismiss.mockClear();
});

describe('WebsiteInquiriesPanel', () => {
  it('renders nothing when no inquiry is waiting', () => {
    const { container } = render(<WebsiteInquiriesPanel projects={PROJECTS} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows what the form said and needs a project before it can be added', () => {
    hooks.items = [inquiry()];
    render(<WebsiteInquiriesPanel projects={PROJECTS} />);
    expect(screen.getByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('Investment')).toBeInTheDocument();
    expect(screen.getByText('Investment track: Equity')).toBeInTheDocument();
    expect(screen.getByText('Tell me more')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to leads' })).toBeDisabled();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('offers to remember the project only when the form named a page', () => {
    hooks.items = [inquiry({ propertySlug: 'spur-plaza', propertyName: 'Spur Plaza', unitLabel: '4' })];
    render(<WebsiteInquiriesPanel projects={PROJECTS} />);
    expect(screen.getByText('Spur Plaza · Unit 4')).toBeInTheDocument();
    expect(screen.getByText('Always use it for Spur Plaza')).toBeInTheDocument();
  });

  it('dismisses the one that was clicked', async () => {
    hooks.items = [inquiry()];
    render(<WebsiteInquiriesPanel projects={PROJECTS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss inquiry from Asha Rao' }));
    await waitFor(() => expect(hooks.dismiss).toHaveBeenCalledWith('q1'));
  });
});
