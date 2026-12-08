import { maskPhone } from './mask-phone';

describe('app user phone masking', () => {
  it('keeps only the last four digits', () => {
    expect(maskPhone('+919876543210')).toBe('••••••••3210');
    expect(maskPhone('98765 43210')).toBe('••••••3210');
    expect(maskPhone('123')).toBe('••••');
    expect(maskPhone(null)).toBeNull();
  });
});
