import type { PluginCategory, SettingsSchema } from '$slick';

export const id = 'SlackEmail';
export const pluginName = 'Slack Email';
export const description = "Shows a person's Slack email on their profile, above Phone, using Slack Extra's /se info";
export const category: PluginCategory = 'hackclub';

export const settings = {
  hideUntilClicked: {
    type: 'boolean',
    label: 'Hide emails until clicked',
    description:
      'An email you have already looked up is covered again the next time you open that profile, so it stays off screen shares. Click it to show it.',
    default: true,
  },
  autoLookup: {
    type: 'boolean',
    label: 'Look up automatically',
    description:
      'Looks the email up as soon as a profile opens, instead of when you click Show. Every lookup runs /se info in your DM with Slack Extra, so this sends a lot more of them.',
    default: false,
  },
} as const satisfies SettingsSchema;
