import { Injectable } from '@nestjs/common';
import { SocialHttp, type FetchFn, type Sleep } from './http';
import { LinkedInClient } from './linkedin';
import { MetaClient } from './meta';
import { TelegramClient } from './telegram';
import { ThreadsClient } from './threads';
import { XClient } from './x';

/** One client per network over one HTTP helper. */
@Injectable()
export class SocialClients {
  http!: SocialHttp;
  x!: XClient;
  meta!: MetaClient;
  linkedin!: LinkedInClient;
  threads!: ThreadsClient;
  telegram!: TelegramClient;

  constructor() {
    this.build();
  }

  /** For tests: a fake fetch, and a sleep that doesn't wait. */
  static with(fetchFn: FetchFn, sleep?: Sleep): SocialClients {
    const c = new SocialClients();
    c.build(fetchFn, sleep);
    return c;
  }

  private build(fetchFn?: FetchFn, sleep?: Sleep) {
    this.http = new SocialHttp(fetchFn);
    this.x = new XClient(this.http);
    this.meta = new MetaClient(this.http, sleep);
    this.linkedin = new LinkedInClient(this.http);
    this.threads = new ThreadsClient(this.http, sleep);
    this.telegram = new TelegramClient(this.http);
  }
}
