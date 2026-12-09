import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  CurrentTradingAccount,
  TradingAccount,
  TradingAccountGuard,
} from '../tournaments/trading-account';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { serializeWallet } from './wallet.serializer';
import { WalletService } from './wallet.service';

@Controller('wallet')
@UseGuards(JwtAuthGuard, TradingAccountGuard)
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get()
  async get(@CurrentTradingAccount() account: TradingAccount) {
    const wallet = await this.wallet.getOrCreate(account.userId);
    return serializeWallet(wallet);
  }
}
