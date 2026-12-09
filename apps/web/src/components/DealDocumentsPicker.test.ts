import { describe, it, expect, vi, beforeEach } from 'vitest';

const post = vi.fn();
vi.mock('../lib/api', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));

import {
  uploadDealDocuments, coversCategories, defaultSaleDocCategory, failedUploadsMessage,
  type PendingDealDoc,
} from './DealDocumentsPicker';

const doc = (name: string, category: string): PendingDealDoc => ({
  key: name, category, file: new File(['x'], name, { type: 'application/pdf' }),
});

describe('uploadDealDocuments', () => {
  beforeEach(() => post.mockReset());

  it('files each document against the sale with its chosen category', async () => {
    post.mockResolvedValue({ data: {} });
    const failed = await uploadDealDocuments([doc('loi.pdf', 'LOI'), doc('deed.pdf', 'DEED')], { saleId: 's1' });
    expect(failed).toEqual([]);
    expect(post).toHaveBeenCalledTimes(2);
    const fd = post.mock.calls[0][1] as FormData;
    expect(post.mock.calls[0][0]).toBe('/documents');
    expect(fd.get('saleId')).toBe('s1');
    expect(fd.get('category')).toBe('LOI');
    expect((fd.get('file') as File).name).toBe('loi.pdf');
  });

  it('files a lease document on its unit and project and skips empty ids', async () => {
    post.mockResolvedValue({ data: {} });
    await uploadDealDocuments([doc('lease.pdf', 'CONTRACT')], { projectId: 'p1', unitId: 'u1', buildingId: undefined });
    const fd = post.mock.calls[0][1] as FormData;
    expect(fd.get('projectId')).toBe('p1');
    expect(fd.get('unitId')).toBe('u1');
    expect(fd.has('buildingId')).toBe(false);
  });

  it('keeps going after a failure and reports which files failed', async () => {
    post.mockRejectedValueOnce(new Error('415')).mockResolvedValue({ data: {} });
    const failed = await uploadDealDocuments([doc('bad.exe', 'GENERAL'), doc('ok.pdf', 'LOI')], { saleId: 's1' });
    expect(failed).toEqual(['bad.exe']);
    expect(post).toHaveBeenCalledTimes(2);
  });
});

describe('helpers', () => {
  it('coversCategories needs every required category', () => {
    const docs = [doc('a', 'DEED'), doc('b', 'NOC')];
    expect(coversCategories(docs, ['DEED', 'NOC'])).toBe(true);
    expect(coversCategories(docs, ['DEED', 'NOC', 'POSSESSION_CERTIFICATE'])).toBe(false);
    expect(coversCategories([], [])).toBe(true);
  });

  it('defaults the document type to the paperwork the stage usually has', () => {
    expect(defaultSaleDocCategory('PROSPECT')).toBe('LOI');
    expect(defaultSaleDocCategory('UNDER_CONTRACT')).toBe('BOOKING_AGREEMENT');
    expect(defaultSaleDocCategory('CLOSED')).toBe('DEED');
  });

  it('words the partial-failure message for one and many files', () => {
    expect(failedUploadsMessage('sale', ['deed.pdf'])).toContain('"deed.pdf" didn\'t upload');
    expect(failedUploadsMessage('lease', ['a', 'b'])).toContain('2 files didn\'t upload');
  });
});
