import { describe, expect, it } from 'vitest';
import { wibNow } from '../src/shared/utils/wibNow.js';

// The container runs in UTC for part of the day, so a naive Date format would
// give the model yesterday's date and a time 7 hours off.
describe('wibNow', () => {
  it('formats in WIB, not the machine zone', () => {
    expect(wibNow(new Date('2026-12-01T13:34:00Z'))).toBe('Selasa, 01 Desember 2026 pukul 20.34 WIB');
  });

  it('rolls the date over at WIB midnight, not UTC midnight', () => {
    // 17:30 UTC is already the next day in Jakarta.
    expect(wibNow(new Date('2026-12-01T17:30:00Z'))).toBe('Rabu, 02 Desember 2026 pukul 00.30 WIB');
  });

  it('prints midnight as 00, not 24', () => {
    expect(wibNow(new Date('2026-12-01T17:00:00Z'))).toContain('pukul 00.00 WIB');
  });
});
