import { expect, it } from 'vitest';
import { resolveDriverCommand } from './commandResolver';
import { serializeLogCsv } from '../core/logger';
import { parseNumber } from './mockFilterCommands';

it.each(['примени фильтр не дальше двух километров сбрось фильтры',
  'установи максимальную дистанцию подачи две тысячи метров беру',
  'примени фильтр от трехста рублей все', 'не пропустить'])(
  'does not apply a partial or negated action for %s',
  text => expect(resolveDriverCommand(text).status).not.toBe('resolved'),
);

it.each([
  ['примени фильтр от трёхсот рублей', { kind: 'price', value: 300 }],
  ['показывай заказы от трёхсот рублей', { kind: 'price', value: 300 }],
  ['примени фильтр от трехста рублей', { kind: 'price', value: 300 }],
  ['примени фильтр не больше двух километров', { kind: 'distance', value: 2000 }],
  ['не дальше двух километров', { kind: 'distance', value: 2000 }],
  ['установи максимальную дистанцию подачи две тысячи метров', { kind: 'distance', value: 2000 }],
  ['пропустить', { kind: 'skip' }],
  ['пропусти', { kind: 'skip' }],
  ['бери', { kind: 'accept' }],
  ['из ключи зона тридцать семь', { kind: 'zone', value: 37, exclude: true }],
  ['пассажиров салоне', { kind: 'passenger', enabled: true }],
  ['бери бери', { kind: 'accept', repeated: true }],
  ['минимальная цена триста рублей', { kind: 'price', value: 300 }],
  ['минимум триста', { kind: 'price', value: 300 }],
  ['от трёхсот рублей', { kind: 'price', value: 300 }],
  ['дешевле трёхсот не показывай', { kind: 'price', value: 300 }],
  ['поставь минималку триста', { kind: 'price', value: 300 }],
  ['не дальше двух километров', { kind: 'distance', value: 2000 }],
  ['подача максимум два километра', { kind: 'distance', value: 2000 }],
  ['не дальше полутора километров', { kind: 'distance', value: 1500 }],
  ['максимум пятьсот метров', { kind: 'distance', value: 500 }],
  ['не дальше 1,25 км', { kind: 'distance', value: 1250 }],
  ['исключи зону тридцать семь', { kind: 'zone', value: 37, exclude: true }],
  ['из ключи зону тридцать семь', { kind: 'zone', value: 37, exclude: true }],
  ['исклучи зону 37', { kind: 'zone', value: 37, exclude: true }],
  ['убери тридцать седьмую зону', { kind: 'zone', value: 37, exclude: true }],
  ['не показывай заказы в зону 37', { kind: 'zone', value: 37, exclude: true }],
  ['не хочу ехать в зону 37', { kind: 'zone', value: 37, exclude: true }],
  ['верни зону тридцать семь', { kind: 'zone', value: 37, exclude: false }],
  ['сбрось фильтры', { kind: 'reset' }],
  ['убери все ограничения', { kind: 'reset' }],
  ['очисти фильтры', { kind: 'reset' }],
  ['бери', { kind: 'accept' }],
  ['ставь 500', { kind: 'bid', value: 500 }],
  ['Ставь пятьсот', { kind: 'bid', value: 500 }],
  ['Поставь пятьсот', { kind: 'bid', value: 500 }],
  ['Поставь 500 рублей', { kind: 'bid', value: 500 }],
  ['поставь две тысячи пятьсот тридцать семь рублей', { kind: 'bid', value: 2537 }],
  ['предложи 520р', { kind: 'bid', value: 520 }],
  ['ставка 450', { kind: 'bid', value: 450 }],
  ['включи тихий режим', { kind: 'passenger', enabled: true }],
  ['выключи тихий режим', { kind: 'passenger', enabled: false }],
  ['пассажир в салоне', { kind: 'passenger', enabled: true }],
  ['пассажир вышел', { kind: 'passenger', enabled: false }],
  ['включи тихие режим', { kind: 'passenger', enabled: true }],
  ['включи тихие режима', { kind: 'passenger', enabled: true }],
  ['выключи тихие режим', { kind: 'passenger', enabled: false }],
  ['пассажиры вышел', { kind: 'passenger', enabled: false }],
  ['пропусти', { kind: 'skip' }],
  ['сколько я заработал?', { kind: 'earnings' }],
])('resolves %s', (text, intent) => {
  expect(resolveDriverCommand(text)).toMatchObject({ status: 'resolved', intent });
});

it('keeps the original recognition text in CSV while resolving an error', () => {
  const text = 'из ключи зону тридцать семь';
  const entry = { ts: 'virtual', speaker: 'driver', order_id: null,
    action: 'command', bid: null, text, real_ts: 'real' } as const;
  expect(resolveDriverCommand(entry.text)).toMatchObject({
    status: 'resolved', intent: { kind: 'zone', value: 37 }, reason: 'known-vosk-split',
  });
  expect(serializeLogCsv([entry])).toBe(
    'ts,speaker,order_id,action,bid,text,real_ts\nvirtual,driver,,command,,из ключи зону тридцать семь,real\n',
  );
});

it.each([
  ['не дальше двух километров', 2000],
  ['не больше двух километров', 2000],
  ['не более двух километров', 2000],
  ['максимум два километра', 2000],
  ['до двух километров', 2000],
  ['подача не больше двух километров', 2000],
  ['подача максимум два километра', 2000],
])('composes maximum distance from %s', (text, value) => {
  expect(resolveDriverCommand(text)).toMatchObject({ status: 'resolved', intent: { kind: 'distance', value } });
});

it.each([
  ['минимум пятьсот', 500], ['ставь минимум пятьсот', 500], ['поставь минимум пятьсот', 500],
  ['минималка пятьсот', 500], ['от пятисот рублей', 500], ['не меньше пятисот рублей', 500],
  ['только от пятисот рублей', 500], ['заказы от пятисот рублей', 500], ['от тысячи рублей', 1000],
])('composes minimum price from %s', (text, value) => {
  expect(resolveDriverCommand(text)).toMatchObject({ status: 'resolved', intent: { kind: 'price', value } });
});

it.each([
  ['тысяча', 1000], ['тысячу', 1000], ['тысячи', 1000], ['одна тысяча', 1000], ['полторы тысячи', 1500],
  ['тысяча двести', 1200], ['две тысячи', 2000], ['две тысячи пятьсот', 2500], ['десять тысяч', 10000],
])('parses %s in the extended number parser', (text, value) => {
  expect(parseNumber(text, false, true)).toBe(value);
  expect(parseNumber(text)).toBeUndefined();
});

it.each(['две тысяч', 'один тысяча', 'две тысяча', 'тыщща', 'тысяча тысяча', 'полторы тысячи двести',
  'не включай тихий режим', 'пассажир не вышел', 'возьми заказ если выгодно', 'минимум 2147483648',
  'не больше 2147483648 метров'])('does not resolve %s', (text) => {
  expect(resolveDriverCommand(text).status).not.toBe('resolved');
});

it.each([
  ['минимальная цена за рублей', 'missing', { parameter: 'amount' }],
  ['минимум ты', 'missing', { parameter: 'amount' }],
  ['не дальше двух', 'missing', { parameter: 'unit' }],
  ['исключи зону', 'missing', { parameter: 'zone' }],
  ['не бери заказ', 'ambiguous', { reason: 'negated' }],
  ['не показывай заказы из зоны 37', 'unsupported', { intent: 'origin-zone' }],
  ['отмени уточнение', 'cancelled', {}],
  ['не исключай зону тридцать семь', 'ambiguous', { reason: 'negated' }],
  ['не дальше двух или пяти километров', 'ambiguous', { reason: 'invalid-parameter' }],
  ['можно взять заказ?', 'ambiguous', { reason: 'question' }],
  ['есть включи из от', 'unknown', {}],
  ['включи зону 37', 'unknown', {}],
  ['мы обсуждали как принять заказ', 'unknown', {}],
  ['ставь 500 и потом передумай', 'unknown', {}],
  ['случайная речь за окном', 'unknown', {}],
  ['став пятьсот', 'ambiguous', { reason: 'price-or-bid' }],
  ['из ключи зону', 'missing', { intent: 'zone', parameter: 'zone' }],
  ['минимум тельца', 'ambiguous', { reason: 'invalid-parameter' }],
  ['отмена', 'cancelled', {}],
])('does not resolve %s', (text, status, extra) => {
  expect(resolveDriverCommand(text)).toEqual(expect.objectContaining({ status, ...extra }));
});

it.each([
  'включи тихий и шайн', 'тихий режим', 'давай то', 'тридцать семь',
  'выключить все серии шри', 'давай с', 'есть включи зону', 'не даже', 'обмена', 'папа сти',
  'ставь', 'поставь тельца', 'ставь пятьсот или шестьсот', 'ставь пятьсот шестьсот',
  'ставь 5.50', 'ставь 9007199254740992', 'ставь пятьсотр',
  'поставь тысячи рублей', 'ставь тысячи две',
])('leaves an incomplete or distorted command unresolved: %s', text => {
  expect(resolveDriverCommand(text).status).not.toBe('resolved');
});
