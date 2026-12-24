// Finds someone's Slack email.
//
// Slack only hands emails to admins here, so for everyone else this runs Slack Extra's
// `/se info <id>` in your DM with Slack Extra and reads its reply, which only you can see.
// The DM is marked read after each reply, so lookups don't leave a badge on it.
// Answers are kept in memory until Slack restarts and are never saved.

import type { RtmEvent, SlickAPI } from '$slick';

/** Slack Extra's bot user in the Hack Club workspace. */
export const SLACK_EXTRA = 'U09Q93K2SMU';

export type Result =
  | { email: string }
  /** Looked up fine, but there's no email on record. */
  | { email: null }
  | { error: string };

type Api = Pick<SlickAPI, 'userAPI' | 'rtm' | 'signal'>;

const EMAIL = /^[^\s@<>|]+@[^\s@<>|]+\.[^\s@<>|]+$/;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Reads Slack Extra's `/se info` reply. Returns undefined when the text isn't a reply about
 * this person, so other messages in the DM are ignored.
 */
export function readReply(text: string, userId: string): Result | undefined {
  if (!new RegExp(`User Info for <@${escape(userId)}(\\|[^>]*)?>`).test(text)) return undefined;
  const line = text.match(/\*Slack Email:\*[ \t]*([^\n]*)/);
  if (!line) return { error: "Slack Extra couldn't look that person up." };
  // Slack turns an address into <mailto:a@b.c|a@b.c> in some copies of the message.
  const value = line[1].trim().replace(/^<mailto:([^|>]+)(\|[^>]*)?>$/i, '$1');
  return { email: EMAIL.test(value) ? value : null };
}

/** The message's words: its plain text, and the text of its section blocks. */
export function textOf(event: RtmEvent): string[] {
  const texts: string[] = [];
  if (typeof event.text === 'string') texts.push(event.text);
  if (Array.isArray(event.blocks)) {
    for (const block of event.blocks) {
      if (typeof block?.text?.text === 'string') texts.push(block.text.text);
    }
  }
  return texts;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 80);

export class EmailLookup {
  private known = new Map<string, Result>();
  private pending = new Map<string, Promise<Result>>();
  private line: Promise<unknown> = Promise.resolve();
  private dm: string | null = null;

  private api: Api;
  private log: (...args: unknown[]) => void;
  private timeoutMs: number;

  constructor(api: Api, log: (...args: unknown[]) => void = () => {}, timeoutMs = 10_000) {
    this.api = api;
    this.log = log;
    this.timeoutMs = timeoutMs;
  }

  /** What's already known this session, without asking anyone. Safe during a render. */
  peek(userId: string): Result | undefined {
    return this.known.get(userId);
  }

  /** Looks someone up, once. Failures aren't remembered, so asking again tries again. */
  get(userId: string): Promise<Result> {
    const known = this.known.get(userId);
    if (known) return Promise.resolve(known);
    let pending = this.pending.get(userId);
    if (!pending) {
      // One at a time, so Slack Extra never gets a burst from us.
      pending = this.line.then(() => this.find(userId));
      this.line = pending;
      this.pending.set(userId, pending);
      void pending.then((result) => {
        this.pending.delete(userId);
        if (!('error' in result)) this.known.set(userId, result);
      });
    }
    return pending;
  }

  private async find(userId: string): Promise<Result> {
    try {
      const email = await this.fromSlack(userId);
      return email ? { email } : await this.fromSlackExtra(userId);
    } catch (error) {
      this.log(`could not look up ${userId}`, error);
      return { error: "Couldn't look that up. Try again." };
    }
  }

  /** Slack itself: answers for admins and for your own profile, otherwise there's no email in it. */
  private async fromSlack(userId: string): Promise<string | null> {
    try {
      const response = await this.api.userAPI<{ user?: { profile?: { email?: string } } }>(
        'users.info',
        { user: userId },
        { signal: this.api.signal },
      );
      const email = response.user?.profile?.email?.trim();
      return email && EMAIL.test(email) ? email : null;
    } catch {
      return null;
    }
  }

  private async fromSlackExtra(userId: string): Promise<Result> {
    let channel: string;
    try {
      channel = this.dm ??= await this.openDm();
    } catch (error) {
      this.log('could not open the DM with Slack Extra', error);
      return { error: "Couldn't open a DM with Slack Extra." };
    }

    return new Promise<Result>((resolve) => {
      let done = false;
      const finish = (result: Result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stopListening();
        this.api.signal.removeEventListener('abort', stopped);
        resolve(result);
      };
      const stopped = () => finish({ error: 'The plugin was turned off.' });
      const timer = setTimeout(() => finish({ error: "Slack Extra didn't answer. Try again." }), this.timeoutMs);
      // Listening only while a lookup is running. The reply is ephemeral: only you get it.
      const stopListening = this.api.rtm.on('message', (event) => {
        if (event.channel !== channel || event.is_ephemeral !== true) return;
        for (const text of textOf(event)) {
          const reply = readReply(text, userId);
          if (!reply) continue;
          this.markRead(channel, event.ts);
          return finish(reply);
        }
      });
      this.api.signal.addEventListener('abort', stopped, { once: true });

      this.api
        .userAPI('chat.command', { channel, command: '/se', text: `info ${userId}` }, { signal: this.api.signal })
        .catch((error: unknown) => {
          this.log('could not run /se info', error);
          finish({ error: `Couldn't run /se info (${reason(error)}).` });
        });
    });
  }

  /**
   * Every reply counts as an unread mention in the Slack Extra DM, which shows as a red badge.
   * Marking the DM read up to the reply clears it straight away. Nothing waits on this.
   */
  private markRead(channel: string, ts: unknown) {
    if (typeof ts !== 'string') return;
    this.api
      .userAPI('conversations.mark', { channel, ts }, { signal: this.api.signal })
      .catch((error: unknown) => this.log('could not mark the Slack Extra DM as read', error));
  }

  private async openDm(): Promise<string> {
    const response = await this.api.userAPI<{ channel?: { id?: string } }>(
      'conversations.open',
      { users: SLACK_EXTRA },
      { signal: this.api.signal },
    );
    const id = response.channel?.id;
    if (!id) throw new Error('no channel in the reply');
    return id;
  }
}
