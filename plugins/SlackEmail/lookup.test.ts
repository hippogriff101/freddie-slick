import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EmailLookup, readReply, SLACK_EXTRA, textOf } from './lookup.ts';

// Shaped like Slack Extra's real `/se info` reply, with made-up values.
const reply = (userId: string, email: string) =>
  `*User Info for <@${userId}>:*\n` +
  '- :globe_with_meridians: *Timezone:* Europe/London\n' +
  `- :slack: *Slack Email:* ${email}\n` +
  '- :slack: *Slack Username:* sam\n' +
  `- :slack: *Slack ID:* ${userId}\n` +
  '- :bust_in_silhouette: *IDV:* Verified eligible\n';

test('readReply: the email, plain or as a mailto link', () => {
  assert.deepEqual(readReply(reply('U1', 'sam@example.com'), 'U1'), { email: 'sam@example.com' });
  assert.deepEqual(readReply(reply('U1', '<mailto:sam@example.com|sam@example.com>'), 'U1'), { email: 'sam@example.com' });
});

test('readReply: no email on record', () => {
  assert.deepEqual(readReply(reply('U1', 'N/A'), 'U1'), { email: null });
  assert.deepEqual(readReply(reply('U1', ''), 'U1'), { email: null });
});

test('readReply: ignores anything that is not about this person', () => {
  assert.equal(readReply(reply('U2', 'other@example.com'), 'U1'), undefined);
  // U1 is only the start of U12's ID.
  assert.equal(readReply(reply('U12', 'other@example.com'), 'U1'), undefined);
  assert.equal(readReply('*Slack Email:* sneaky@example.com', 'U1'), undefined);
  assert.equal(readReply('hello', 'U1'), undefined);
});

test('readReply: Slack Extra could not find them', () => {
  const failed = '*User Info for <@U1>:*\n- Could not fetch user info from Slack API.\n';
  assert.deepEqual(readReply(failed, 'U1'), { error: "Slack Extra couldn't look that person up." });
});

test('textOf: plain text and section blocks', () => {
  assert.deepEqual(textOf({ text: 'a', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'b' } }, { type: 'divider' }] }), ['a', 'b']);
  assert.deepEqual(textOf({}), []);
});

type Call = { method: string; params: Record<string, string> };

/** A stand-in for Slick's API: records calls, and lets a test deliver websocket events. */
function fake(options: { slackEmail?: string; onCommand?: (deliver: (event: object) => void, call: Call) => void; failCommand?: boolean }) {
  const calls: Call[] = [];
  const listeners = new Set<(event: any) => void>();
  const deliver = (event: object) => [...listeners].forEach((listener) => listener(event));
  const api = {
    signal: new AbortController().signal,
    rtm: {
      on(_type: string, listener: (event: any) => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    async userAPI(method: string, params: Record<string, string> = {}) {
      const call = { method, params };
      calls.push(call);
      if (method === 'users.info') return { ok: true, user: { profile: options.slackEmail ? { email: options.slackEmail } : {} } };
      if (method === 'conversations.open') return { ok: true, channel: { id: 'D1' } };
      if (method === 'conversations.mark') return { ok: true };
      if (method === 'chat.command') {
        if (options.failCommand) throw new Error('not_allowed');
        options.onCommand?.(deliver, call);
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return { api: api as any, calls, listeners };
}

const ephemeral = (text: string, channel = 'D1') => ({ type: 'message', subtype: 'bot_message', channel, is_ephemeral: true, ts: '111.000100', text });

test('EmailLookup: uses Slack when Slack answers, without Slack Extra', async () => {
  const { api, calls } = fake({ slackEmail: 'me@example.com' });
  assert.deepEqual(await new EmailLookup(api).get('U1'), { email: 'me@example.com' });
  assert.deepEqual(calls.map((call) => call.method), ['users.info']);
});

test('EmailLookup: runs /se info in the Slack Extra DM and reads the reply', async () => {
  const { api, calls, listeners } = fake({
    onCommand: (deliver) =>
      setTimeout(() => {
        deliver(ephemeral(reply('U1', 'wrong-channel@example.com'), 'C9'));
        deliver({ ...ephemeral(reply('U1', 'not-ephemeral@example.com')), is_ephemeral: false });
        deliver(ephemeral(reply('U2', 'someone-else@example.com')));
        deliver(ephemeral(reply('U1', 'sam@example.com')));
      }, 5),
  });
  const lookup = new EmailLookup(api);
  assert.deepEqual(await lookup.get('U1'), { email: 'sam@example.com' });
  assert.deepEqual(calls[1], { method: 'conversations.open', params: { users: SLACK_EXTRA } });
  assert.deepEqual(calls[2], { method: 'chat.command', params: { channel: 'D1', command: '/se', text: 'info U1' } });
  assert.equal(listeners.size, 0, 'stops listening once it has the answer');
  // Only the reply we used is marked read, so the DM doesn't keep an unread badge.
  assert.deepEqual(calls.slice(3), [{ method: 'conversations.mark', params: { channel: 'D1', ts: '111.000100' } }]);

  // Remembered: asking again sends nothing.
  assert.deepEqual(lookup.peek('U1'), { email: 'sam@example.com' });
  await lookup.get('U1');
  assert.equal(calls.length, 4);
});

test('EmailLookup: two asks for the same person share one lookup', async () => {
  const { api, calls } = fake({ onCommand: (deliver) => setTimeout(() => deliver(ephemeral(reply('U1', 'sam@example.com'))), 5) });
  const lookup = new EmailLookup(api);
  const [a, b] = await Promise.all([lookup.get('U1'), lookup.get('U1')]);
  assert.deepEqual(a, b);
  assert.equal(calls.filter((call) => call.method === 'chat.command').length, 1);
});

test('EmailLookup: no reply times out, and is not remembered', async () => {
  const { api, calls, listeners } = fake({});
  const lookup = new EmailLookup(api, () => {}, 20);
  assert.deepEqual(await lookup.get('U1'), { error: "Slack Extra didn't answer. Try again." });
  assert.equal(listeners.size, 0);
  assert.equal(lookup.peek('U1'), undefined);
  await lookup.get('U1');
  assert.equal(calls.filter((call) => call.method === 'chat.command').length, 2);
});

test('EmailLookup: a failed command says so', async () => {
  const { api } = fake({ failCommand: true });
  assert.deepEqual(await new EmailLookup(api, () => {}, 20).get('U1'), { error: "Couldn't run /se info (not_allowed)." });
});

test('EmailLookup: "no email" is an answer, and is remembered', async () => {
  const { api, calls } = fake({ onCommand: (deliver) => setTimeout(() => deliver(ephemeral(reply('U1', 'N/A'))), 5) });
  const lookup = new EmailLookup(api);
  assert.deepEqual(await lookup.get('U1'), { email: null });
  await lookup.get('U1');
  assert.equal(calls.filter((call) => call.method === 'chat.command').length, 1);
});
