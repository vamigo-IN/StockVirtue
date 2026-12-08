import { TestingModuleBuilder } from '@nestjs/testing';
import { CompanyDirectoryService } from '../src/market/company-directory.service';
import { HolidaysService } from '../src/market/holidays.service';
import { MarketService } from '../src/market/market.service';
import { ScripMasterService } from '../src/market/scrip-master.service';

/** A few NSE companies, so newsroom tests never download the real lists. */
export const FAKE_STOCKS: Record<string, string> = {
  INFY: 'Infosys Limited',
  TCS: 'Tata Consultancy Services Limited',
  HDFCBANK: 'HDFC Bank Limited',
};

const stem = (s: string) => s.toUpperCase().replace(/-EQ$/, '');

/**
 * The newsroom imports MarketModule for related stocks. Its real services
 * load the scrip master and call NSE on boot; these fakes answer the few
 * questions the newsroom asks, offline.
 */
export function withFakeMarket(builder: TestingModuleBuilder) {
  return builder
    .overrideProvider(ScripMasterService)
    .useValue({
      isReady: () => true,
      getEquity: (symbol: string) =>
        FAKE_STOCKS[stem(symbol)] ? { name: stem(symbol) } : null,
    })
    .overrideProvider(CompanyDirectoryService)
    .useValue({
      nameFor: (symbol: string) => FAKE_STOCKS[stem(symbol)] ?? null,
    })
    .overrideProvider(HolidaysService)
    .useValue({ getCachedHolidayDates: () => new Set<string>() })
    .overrideProvider(MarketService)
    .useValue({
      search: (q: string) =>
        Object.entries(FAKE_STOCKS)
          .filter(
            ([symbol, name]) =>
              symbol.includes(q.toUpperCase()) ||
              name.toUpperCase().includes(q.toUpperCase()),
          )
          .map(([symbol, companyName]) => ({
            symbol,
            exchange: 'NSE',
            type: 'EQUITY',
            companyName,
          })),
    });
}
