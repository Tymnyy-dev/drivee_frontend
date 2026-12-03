import { resolveDriverCommand } from '../assistant/commandResolver';

export function hasCompleteEndpointHint(partial: string): boolean {
  const text = partial.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
  if (text === 'сбрось фильтры') return true;
  const command = resolveDriverCommand(text);
  if (command.status !== 'resolved') return false;
  if (command.intent.kind === 'price') return /(?:рублей|рубля|рубль)$/.test(text);
  if (command.intent.kind === 'distance') return /(?:километр(?:а|ов)?|метр(?:а|ов)?)$/.test(text);
  // Zone numbers can continue after any valid prefix.
  return false;
}
