/**
 * GET /units/lease-income carries tenant names and rent, and the API refuses it without
 * lease:view. The hook must not ask then, or every Units tab a Construction user opens
 * would raise a "Missing permissions" message.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import api from '../lib/api';
import { useAuthStore } from '../store/authStore';
import { useMonthlyLeaseIncome } from './useApi';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);
const signIn = (...permissions: string[]) => useAuthStore.setState({ user: { permissions } as any });

describe('useMonthlyLeaseIncome', () => {
  const get = vi.spyOn(api, 'get');
  beforeEach(() => get.mockReset().mockResolvedValue({ data: { total: 500 } } as any));

  it('does not call the API with unit:view alone', () => {
    signIn('unit:view');
    const { result } = renderHook(() => useMonthlyLeaseIncome('p1'), { wrapper });
    expect(result.current.fetchStatus).toBe('idle');
    expect(get).not.toHaveBeenCalled();
  });

  it('loads it with lease:view', async () => {
    signIn('unit:view', 'lease:view');
    const { result } = renderHook(() => useMonthlyLeaseIncome('p1'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ total: 500 }));
  });
});
