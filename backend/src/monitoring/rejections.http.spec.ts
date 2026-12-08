import {
  CanActivate,
  Controller,
  Get,
  INestApplication,
  Injectable,
  Param,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AllExceptionsFilter } from '../common/all-exceptions.filter';
import { MonitoringService, TrafficEvent } from './monitoring.service';
import {
  NO_ROUTE,
  recordRejections,
  TrafficInterceptor,
} from './traffic.interceptor';

/// Local only (never pushed). Through a real Nest + Express pipeline: a
/// guard's refusal and an unknown route are recorded once each, with the
/// route template; a handled request is recorded by the interceptor only.

@Injectable()
class TokenGuard implements CanActivate {
  canActivate(ctx: import('@nestjs/common').ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string> }>();
    if (req.headers.authorization !== 'Bearer ok') {
      throw new UnauthorizedException('Your session has expired.');
    }
    return true;
  }
}

@Controller('rooms')
@UseGuards(TokenGuard)
class RoomsTestController {
  @Get(':id')
  detail(@Param('id') id: string) {
    return { id };
  }
}

describe('rejections through Nest and Express', () => {
  let app: INestApplication;
  const events: TrafficEvent[] = [];
  const monitoring = {
    isEnabled: () => true,
    record: async (e: TrafficEvent) => {
      events.push(e);
    },
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [RoomsTestController],
      providers: [
        TokenGuard,
        { provide: MonitoringService, useValue: monitoring },
        { provide: APP_INTERCEPTOR, useClass: TrafficInterceptor },
      ],
    }).compile();
    app = mod.createNestApplication({ logger: false });
    app.use(recordRejections(monitoring as never));
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    events.length = 0;
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('a guard’s 401: once, with the route template, as turned down before the handler', async () => {
    await request(app.getHttpServer()).get('/api/rooms/abc').expect(401);
    await settle();
    expect(events).toEqual([
      expect.objectContaining({ route: '/api/rooms/:id', status: 401, preHandler: true }),
    ]);
  });

  it('a handled request: once, by the interceptor', async () => {
    await request(app.getHttpServer())
      .get('/api/rooms/abc')
      .set('Authorization', 'Bearer ok')
      .expect(200);
    await settle();
    expect(events).toEqual([expect.objectContaining({ route: '/api/rooms/:id', status: 200 })]);
    expect(events[0].preHandler).toBeUndefined();
  });

  it('an unknown route: once, under one label', async () => {
    await request(app.getHttpServer()).get('/api/wp-admin/setup.php').expect(404);
    await settle();
    expect(events).toEqual([
      expect.objectContaining({ route: NO_ROUTE, status: 404, preHandler: true }),
    ]);
  });
});
