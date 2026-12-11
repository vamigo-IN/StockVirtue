import {
  clip,
  field,
  idText,
  SocialApiError,
  SocialHttp,
  text,
  type HttpAnswer,
  type SocialErrorKind,
} from './http';

/**
 * A Telegram channel (or group), posted to by a bot the owner made with
 * @BotFather and added to the channel as an administrator allowed to post.
 * No developer app or sign-in: the bot token is the credential. The bot
 * token sits in the request path, so addresses are never logged.
 */
const API = 'https://api.telegram.org';

export interface TelegramChannel {
  /** The chat id Telegram uses (e.g. -1001234567890). */
  chatId: string;
  title: string;
  username: string | null;
  botUsername: string;
}

/** A bot token as @BotFather gives it: "<digits>:<35 characters>". */
export const BOT_TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;

/**
 * What staff type for the channel → what Telegram takes: "@name",
 * "t.me/name" and "https://t.me/name" become "@name"; a numeric id stays.
 */
export function channelRef(input: string): string | null {
  const s = input.trim();
  if (/^-?\d{5,20}$/.test(s)) return s;
  const m =
    /^(?:https?:\/\/)?(?:t(?:elegram)?\.me\/)?@?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(
      s,
    );
  return m ? `@${m[1]}` : null;
}

export class TelegramClient {
  constructor(private readonly http: SocialHttp) {}

  /**
   * Checks the bot and that it may post in the channel; the channel's id,
   * title and public name.
   */
  async verify(botToken: string, channel: string): Promise<TelegramChannel> {
    const me = await this.call(botToken, 'getMe', {});
    const botId = idText(field(me, 'id'));
    const chat = await this.call(botToken, 'getChat', { chat_id: channel });
    const chatId = idText(field(chat, 'id'));
    if (!chatId) {
      throw new SocialApiError(
        'Telegram didn’t find that channel.',
        'rejected',
      );
    }
    const member = await this.call(botToken, 'getChatMember', {
      chat_id: chatId,
      user_id: botId,
    });
    const status = text(field(member, 'status'));
    const type = text(field(chat, 'type'));
    const canPost =
      status === 'creator' ||
      (status === 'administrator' &&
        (type !== 'channel' || field(member, 'can_post_messages') === true)) ||
      (type !== 'channel' && status === 'member');
    if (!canPost) {
      throw new SocialApiError(
        type === 'channel'
          ? 'The bot isn’t an administrator of the channel with permission to post messages. Add it in the channel’s settings (Administrators), then try again.'
          : 'The bot can’t post in that chat. Add it to the chat, then try again.',
        'rejected',
      );
    }
    return {
      chatId,
      title:
        text(field(chat, 'title')) || text(field(chat, 'username')) || chatId,
      username: text(field(chat, 'username')) || null,
      botUsername: text(field(me, 'username')),
    };
  }

  /** The message, with a large preview of the story's link. */
  async post(
    botToken: string,
    chatId: string,
    p: { text: string; link: string; username: string | null },
  ): Promise<{ externalId: string; url: string | null }> {
    const msg = await this.call(botToken, 'sendMessage', {
      chat_id: chatId,
      text: p.text,
      link_preview_options: {
        url: p.link,
        prefer_large_media: true,
        show_above_text: false,
      },
    });
    const id = idText(field(msg, 'message_id'));
    if (!id) {
      throw new SocialApiError('Telegram sent no message id.', 'temporary');
    }
    return {
      externalId: id,
      url: p.username
        ? `https://t.me/${encodeURIComponent(p.username)}/${id}`
        : null,
    };
  }

  private async call(
    botToken: string,
    method: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const res = await this.http.request(`${API}/bot${botToken}/${method}`, {
      json: body,
    });
    if (!res.ok || field(res.json, 'ok') !== true) {
      throw telegramError(res);
    }
    return field(res.json, 'result');
  }
}

/** Telegram's { ok: false, error_code, description, parameters: { retry_after } }. */
export function telegramError(res: HttpAnswer): SocialApiError {
  const code = Number(field(res.json, 'error_code')) || res.status;
  const description = text(field(res.json, 'description')) || `HTTP ${code}`;
  const wait = Number(field(field(res.json, 'parameters'), 'retry_after'));
  let kind: SocialErrorKind = 'rejected';
  // A revoked bot token, or the bot was removed from the channel.
  if (code === 401 || code === 403 || code === 404) kind = 'auth';
  else if (code === 429) kind = 'rate';
  else if (code >= 500) kind = 'temporary';
  else if (/chat not found/i.test(description)) kind = 'auth';
  return new SocialApiError(
    `Telegram: ${clip(description)}`,
    kind,
    code,
    Number.isFinite(wait) && wait > 0 ? wait * 1000 : null,
  );
}
