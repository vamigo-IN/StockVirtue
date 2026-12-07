import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { createPrismaAdapter } from './prisma-adapter';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    // DATABASE_URL is in process.env by now: ConfigModule.forRoot loads .env
    // when the app module is defined, before any provider is built.
    super({
      adapter: createPrismaAdapter(),
      // Interactive transactions ($transaction(async tx => …)): wait up to
      // 5 s for a connection (Prisma's default 2 s failed order fills during
      // short bursts) and run at most 10 s (default 5 s) before rolling back.
      transactionOptions: { maxWait: 5_000, timeout: 10_000 },
    });
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('PostgreSQL connected');
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
