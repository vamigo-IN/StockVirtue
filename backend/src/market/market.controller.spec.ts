import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import configuration, {
  DEFAULT_LOGO_URL_TEMPLATE,
} from '../config/configuration';
import { RedisService } from '../redis/redis.service';
import { CompanyDirectoryService } from './company-directory.service';
import { HolidaysService } from './holidays.service';
import { MarketController } from './market.controller';
import { MarketService } from './market.service';
import { ScripMasterService } from './scrip-master.service';

/// The app reads its company-logo source from `/market/company-names`, so
/// the template must ride along with both the full and the unchanged reply.
describe('MarketController company-names', () => {
  const snapshot = {
    version: 1,
    source: 'bundled',
    updatedAt: '2026-10-18T00:00:00.000Z',
    count: 2,
    names: { TCS: 'Tata Consultancy Services', INFY: 'Infosys' },
  };

  async function controller(logoEnv?: string) {
    const prev = process.env.LOGO_URL_TEMPLATE;
    if (logoEnv === undefined) delete process.env.LOGO_URL_TEMPLATE;
    else process.env.LOGO_URL_TEMPLATE = logoEnv;
    try {
      const mod = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            load: [configuration],
            ignoreEnvFile: true,
          }),
        ],
        controllers: [MarketController],
        providers: [
          { provide: MarketService, useValue: {} },
          { provide: ScripMasterService, useValue: {} },
          { provide: HolidaysService, useValue: {} },
          { provide: RedisService, useValue: {} },
          {
            provide: CompanyDirectoryService,
            useValue: { snapshot: () => snapshot },
          },
        ],
      }).compile();
      return mod.get(MarketController);
    } finally {
      if (prev === undefined) delete process.env.LOGO_URL_TEMPLATE;
      else process.env.LOGO_URL_TEMPLATE = prev;
    }
  }

  it('serves the default logo CDN with the directory', async () => {
    const res = (await controller()).companyNames();
    expect(res).toMatchObject({
      count: 2,
      logoUrlTemplate: DEFAULT_LOGO_URL_TEMPLATE,
    });
  });

  it('honours LOGO_URL_TEMPLATE, including on an unchanged reply', async () => {
    const c = await controller('https://cdn.example.com/{symbol}.png');
    expect(c.companyNames(`${snapshot.updatedAt}#${snapshot.count}`)).toEqual({
      unchanged: true,
      updatedAt: snapshot.updatedAt,
      count: 2,
      logoUrlTemplate: 'https://cdn.example.com/{symbol}.png',
    });
  });
});
