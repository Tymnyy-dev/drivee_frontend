import { parseMockFilterCommand } from '../assistant/mockFilterCommands';

export function hasCompleteEndpointHint(partial: string): boolean {
  const text = partial.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
  if (text === 'сбрось фильтры') return true;
  const filter = parseMockFilterCommand(text);
  if (!filter || filter.value === undefined) return false;
  if (filter.kind === 'price') return /(?:рублей|рубля|рубль)$/.test(text);
  if (filter.kind === 'distance') return /(?:километр(?:а|ов)?|метр(?:а|ов)?)$/.test(text);
  // Zone numbers can continue after any valid prefix.
  return false;
}
