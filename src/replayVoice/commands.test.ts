import { describe, expect, it } from 'vitest';
import { commandGrammar, parseVoiceCommand, startsWithWakeWord, stripWakeWord } from './commands';

describe('replay voice commands', () => {
  it.each([
    ['выбери заказ пять', 5], ['Выбери заказ три', 3], ['выбери второй заказ', 2],
    ['выбери заказ номер двенадцать', 12], ['выбери заказ 7', 7], ['выбери пятый заказ', 5],
  ])('"%s" selects order %i', (text, value) => {
    expect(parseVoiceCommand(text)).toEqual({ kind: 'select', value });
  });

  it('recognizes shift and confirmation phrases', () => {
    expect(parseVoiceCommand('начать смену')).toEqual({ kind: 'start' });
    expect(parseVoiceCommand('закрой смену')).toEqual({ kind: 'end' });
    expect(parseVoiceCommand('статус смены')).toEqual({ kind: 'status' });
    expect(parseVoiceCommand('выбери первый заказ')).toEqual({ kind: 'selectFirst' });
    expect(parseVoiceCommand('да')).toEqual({ kind: 'confirm' });
    expect(parseVoiceCommand('отмена')).toEqual({ kind: 'cancel' });
  });

  it('takes and hides the open order with a single word', () => {
    expect(parseVoiceCommand('Принять')).toEqual({ kind: 'take' });
    expect(parseVoiceCommand('прими')).toEqual({ kind: 'take' });
    expect(parseVoiceCommand('скрыть')).toEqual({ kind: 'hide' });
    expect(parseVoiceCommand('скрой')).toEqual({ kind: 'hide' });
    const grammar = JSON.parse(commandGrammar) as string[];
    expect(grammar).toEqual(expect.arrayContaining(['принять', 'скрыть', 'прими', 'скрой']));
  });

  it('rejects incomplete or unknown input', () => {
    expect(parseVoiceCommand('выбери заказ')).toBeUndefined();
    expect(parseVoiceCommand('выбери заказ [unk]')).toBeUndefined();
    expect(parseVoiceCommand('выбери заказ ноль')).toBeUndefined();
    expect(parseVoiceCommand('привет')).toBeUndefined();
  });

  it('knows the wake word and a grammar containing the select phrases', () => {
    expect(startsWithWakeWord('бадди выбери заказ три')).toBe(true);
    expect(stripWakeWord('Бадди, выбери заказ три')).toBe('выбери заказ три');
    expect(startsWithWakeWord('выбери заказ три')).toBe(false);
    expect(JSON.parse(commandGrammar)).toContain('выбери заказ три');
  });
});
