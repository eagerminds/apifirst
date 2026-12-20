import type { Rule } from '../rule.js';

/** Lowercase words separated by dots (resource.action), each word optionally kebab-case. */
const DEFAULT_EVENT_NAME = '^[a-z][a-z0-9]*(-[a-z0-9]+)*(\\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$';

export const eventName: Rule = {
  id: 'event-name',
  description:
    'Event names (the keys of webhooks) follow the corporate convention: lowercase words separated by dots, such as order.placed. Option "pattern" sets another regular expression and "convention" describes it in the messages.',
  severity: 'error',
  check({ model, options, report }) {
    const pattern = typeof options.pattern === 'string' ? options.pattern : DEFAULT_EVENT_NAME;
    const convention = typeof options.convention === 'string' ? options.convention : typeof options.pattern === 'string' ? `match ${pattern}` : 'be lowercase words separated by dots (resource.action)';
    const regex = new RegExp(pattern, 'u');
    for (const event of model.events) {
      if (!regex.test(event.name)) report(event.pointer, `Event name "${event.name}" must ${convention}.`);
    }
  },
};

export const eventSummary: Rule = {
  id: 'event-summary',
  description: 'Each event has a summary, like operations: it documents the generated handler and publisher methods.',
  severity: 'error',
  check({ model, report }) {
    for (const event of model.events) {
      if (!event.summary) report(event.pointer, `Event "${event.name}" (${event.id}) must have a summary.`);
    }
  },
};
