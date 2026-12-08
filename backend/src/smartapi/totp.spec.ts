import { base32Bytes, totp } from './totp';

describe('totp (otplib 13)', () => {
  it('matches RFC 6238 (SHA-1, last 6 digits)', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
    expect(totp(secret, 59)).toBe('287082');
    expect(totp(secret, 1111111109)).toBe('081804');
    expect(totp(secret, 1234567890)).toBe('005924');
    expect(totp(secret, 2000000000)).toBe('279037');
  });

  it('gives the codes otplib 12 gave (made-up secrets)', () => {
    // A 26-character key whose 2 leftover bits are not zero: otplib 13's own
    // decoder throws on it.
    expect(totp('KIBZ6Y2QCOH7EHBXUKZPHL5NYJ', 1764700000)).toBe('310927');
    expect(totp('KIBZ6Y2QCOH7EHBXUKZPHL5NYJ', 1764700030)).toBe('919409');
    expect(totp('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', 1764700000)).toBe('374466');
    // 10 bytes: under otplib 13's default 16-byte minimum.
    expect(totp('JBSWY3DPEHPK3PXP', 1893456000)).toBe('098407');
  });

  it('ignores case, spaces and padding', () => {
    expect(totp('kibz 6y2q coh7 ehbx ukzp hl5n yj', 1764700000)).toBe('310927');
    expect(totp('KIBZ6Y2QCOH7EHBXUKZPHL5NYJ======', 1764700000)).toBe('310927');
  });

  it('rejects a secret that is not base32 or is too short', () => {
    expect(() => base32Bytes('NOT-BASE32!')).toThrow('not base32');
    expect(() => totp('JBSWY3DP')).toThrow();
  });
});
