import { parseNumber } from './mockFilterCommands';

type Intent =
  | { kind: 'price' | 'distance' | 'bid'; value: number }
  | { kind: 'zone'; value: number; exclude: boolean }
  | { kind: 'accept'; repeated?: boolean }
  | { kind: 'passenger' | 'sound'; enabled: boolean }
  | { kind: 'reset' | 'skip' | 'earnings' };

export type MissingParameter = { status: 'missing' } & (
  | { intent: 'price'; parameter: 'amount' }
  | { intent: 'distance'; parameter: 'distance' }
  | { intent: 'distance'; parameter: 'distance-value'; unit: string }
  | { intent: 'distance'; parameter: 'unit'; value: number }
  | { intent: 'zone'; parameter: 'zone'; exclude: boolean }
);

export type CommandResolution =
  | { status: 'resolved'; intent: Intent; reason: 'exact' | 'known-vosk-split' | 'bounded-zone-typo' | 'clarification' }
  | MissingParameter
  | { status: 'unsupported'; intent: 'origin-zone' }
  | { status: 'cancelled' }
  | { status: 'ambiguous'; reason: 'negated' | 'question' | 'invalid-parameter' | 'minimum-distance' | 'price-or-bid' | 'price-direction'; intent?: Intent['kind'] }
  | { status: 'unknown' };

const ordinals = new Map([
  ['первую', 'один'], ['вторую', 'два'], ['третью', 'три'], ['четвертую', 'четыре'],
  ['пятую', 'пять'], ['шестую', 'шесть'], ['седьмую', 'семь'], ['восьмую', 'восемь'],
  ['девятую', 'девять'], ['десятую', 'десять'],
]);

function isZoneVerbTypo(word: string): boolean {
  const expected = 'исключи';
  if (!word.startsWith('искл') || Math.abs(word.length - expected.length) > 1) return false;
  let prefix = 0;
  while (prefix < word.length && word[prefix] === expected[prefix]) prefix++;
  if (word.length === expected.length) return word.slice(prefix + 1) === expected.slice(prefix + 1);
  return word.length > expected.length
    ? word.slice(prefix + 1) === expected.slice(prefix)
    : word.slice(prefix) === expected.slice(prefix + 1);
}

const exact = (intent: Intent): CommandResolution => ({ status: 'resolved', intent, reason: 'exact' });
const invalid: CommandResolution = { status: 'ambiguous', reason: 'invalid-parameter' };
const normalize = (text: string) => text.trim().toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ');
const withoutPriceUnit = (text: string) => text.replace(/\s*(?:рублей|рубля|рубль|руб|р|₽)$/, '');
const distanceUnit = /(км|километр(?:а|ов)?|м|метр(?:а|ов)?)$/;
const maxFilterValue = 2_147_483_647;
const quantity = (text: string, decimal = false) => parseNumber(text, decimal, true);
const passengerState = new Map<string, boolean>([
  ['пассажир в салоне', true], ['пассажир салоне', true], ['пассажиров салоне', true], ['пассажир сел', true], ['пассажир вышел', false],
  ['включи режим пассажира', true], ['выключи режим пассажира', false],
  ['включи тихий режим', true], ['выключи тихий режим', false],
  ['включи тихие режим', true], ['включи тихие режима', true],
  ['выключи тихие режим', false], ['пассажиры вышел', false],
]);

function distanceIntent(value: number, unit: string): Intent | undefined {
  const meters = Math.round(unit.startsWith('м') ? value : value * 1000);
  return Number.isSafeInteger(meters) && meters <= maxFilterValue ? { kind: 'distance', value: meters } : undefined;
}

function resolveDistance(argument: string): CommandResolution {
  const unit = distanceUnit.exec(argument);
  const amount = unit ? argument.slice(0, unit.index).trimEnd() : argument;
  if (!amount) return { status: 'missing', intent: 'distance', parameter: 'distance' };
  const value = quantity(amount, true);
  if (value === undefined) {
    if (unit && /^(?:звук|дом)$/.test(amount)) {
      return { status: 'missing', intent: 'distance', parameter: 'distance-value', unit: unit[1] };
    }
    return invalid;
  }
  if (!unit) return { status: 'missing', intent: 'distance', parameter: 'unit', value };
  const intent = distanceIntent(value, unit[1]);
  return intent ? exact(intent) : invalid;
}

export function resolveClarification(raw: string, pending: MissingParameter): CommandResolution | undefined {
  if (raw.length > 500) return;
  const text = normalize(raw).replace(/[.!]+$/, '');
  let intent: Intent | undefined;
  switch (pending.parameter) {
    case 'amount': {
      const value = quantity(withoutPriceUnit(text));
      if (value !== undefined && value <= maxFilterValue) intent = { kind: 'price', value };
      break;
    }
    case 'zone': {
      const value = quantity(text);
      if (value !== undefined) intent = { kind: 'zone', value, exclude: pending.exclude };
      break;
    }
    case 'unit': {
      const unit = distanceUnit.exec(text);
      if (unit?.index === 0) intent = distanceIntent(pending.value, unit[1]);
      break;
    }
    case 'distance': {
      const result = resolveDistance(text);
      if (result.status === 'resolved') intent = result.intent;
      break;
    }
    case 'distance-value': {
      const value = quantity(text, true);
      if (value !== undefined) intent = distanceIntent(value, pending.unit);
      else {
        const result = resolveDistance(text);
        if (result.status === 'resolved') intent = result.intent;
      }
      break;
    }
  }
  if (intent) return { status: 'resolved', intent, reason: 'clarification' };
}

export function resolveDriverCommand(raw: string): CommandResolution {
  if (raw.length > 500) return { status: 'unknown' };
  const normalized = normalize(raw);
  if (/^(?:сколько (?:я )?заработал|заработал|итог(?: смены)?)[.!?]*$/.test(normalized)) return exact({ kind: 'earnings' });
  if (normalized.includes('?')) return { status: 'ambiguous', reason: 'question' };
  const text = normalized.replace(/[.!]+$/, '');
  if (/^(?:отмена|отмени|отмени уточнение|не меняй)$/.test(text)) return { status: 'cancelled' };
  if (/^не (?:бери|беру|принимай|принять|предлагай ставку|ставь|поставь|исключай|исключи|убирай|возвращай|верни|сбрасывай|сбрось|очищай|пропускай|пропусти|включай|включи|выключай|выключи)(?: |$)/.test(text)) {
    return { status: 'ambiguous', reason: 'negated' };
  }
  const passenger = passengerState.get(text);
  if (passenger !== undefined) return exact({ kind: 'passenger', enabled: passenger });
  if (text === 'включи звук' || text === 'выключи звук') return exact({ kind: 'sound', enabled: text.startsWith('включи') });

  if (/^(?:не показывай|не предлагай) заказы из зоны(?: |$)/.test(text)) {
    return { status: 'unsupported', intent: 'origin-zone' };
  }
  const zone = /^(исключи зону|из ключи зон[уа]|не хочу ехать в зону|не предлагай заказы в зону|не показывай заказы в зону|верни зону)(?: (.*))?$/.exec(text);
  const ordinalZone = /^убери (.+) зону$/.exec(text);
  const possibleTypo = /^(\S+) зону (.+)$/.exec(text);
  const typoZone = !zone && possibleTypo && isZoneVerbTypo(possibleTypo[1]) ? possibleTypo[2] : undefined;
  if (zone || ordinalZone || typoZone) {
    let argument = zone?.[2] ?? ordinalZone?.[1] ?? typoZone ?? '';
    const exclude = zone?.[1] !== 'верни зону';
    if (!argument) return { status: 'missing', intent: 'zone', parameter: 'zone', exclude };
    if (ordinalZone) argument = argument.replace(/\S+$/, word => ordinals.get(word) ?? word);
    const value = quantity(argument);
    return value === undefined ? { status: 'ambiguous', reason: 'invalid-parameter', intent: 'zone' } : {
      status: 'resolved', intent: { kind: 'zone', value, exclude },
      reason: typoZone ? 'bounded-zone-typo' : zone?.[1]?.startsWith('из ключи ') ? 'known-vosk-split' : 'exact',
    };
  }

  const price = /^(?:(?:(?:ставь|поставь) )?(?:минимум|минималка|минималку)|(?:(?:только|заказы|примени фильтр|показывай заказы) )?от|минимальная цена(?: от)?|не меньше|не предлагай заказы дешевле)(?: (.*))?$/.exec(text);
  const cheaper = /^дешевле(?: (.*?))? не показывай$/.exec(text);
  if (price || cheaper) {
    const argument = price?.[1] ?? cheaper?.[1] ?? '';
    if (distanceUnit.test(argument)) return { status: 'ambiguous', reason: 'minimum-distance' };
    const amount = withoutPriceUnit(argument);
    const value = quantity(amount === 'трехста' ? 'трехсот' : amount);
    if (value !== undefined && value <= maxFilterValue) return exact({ kind: 'price', value });
    return !amount || amount === 'за' || (amount === 'ты' && text === 'минимум ты')
      ? { status: 'missing', intent: 'price', parameter: 'amount' } : invalid;
  }
  const onlyPrice = /^только (.+ (?:рублей|рубля|рубль|руб|р|₽))$/.exec(text);
  if (onlyPrice && quantity(withoutPriceUnit(onlyPrice[1])) !== undefined) {
    return { status: 'ambiguous', reason: 'price-direction' };
  }

  const distance = /^(?:(?:(?:подача|примени фильтр) )?(?:до|дальше|не (?:дальше|больше|более)|максимум)|не предлагай заказы дальше|максимальная подача(?: до)?|установи максимальную дистанцию подачи)(?: (.*))?$/.exec(text);
  if (distance) return resolveDistance(distance[1] ?? '');

  if (/^(?:сброс|сбрось(?: фильтры)?|покажи все|очисти(?: фильтры)?|убери все ограничения)$/.test(text)) return exact({ kind: 'reset' });
  const bid = /^(ставь|поставь|ставка|предложи|став) (.+)$/.exec(text);
  if (bid) {
    // A currency abbreviation can touch digits (500р), but cannot repair a malformed word.
    const amount = bid[2].replace(/(?: |(?<=\d))(?:рублей|рубля|рубль|руб|р|₽)$/, '');
    // «От тысячи» has a definite filter value. «Ставь тысячи» has no definite bid.
    if (/^тысячи(?: |$)/.test(amount)) return invalid;
    const value = quantity(amount);
    if (value !== undefined) {
      if (bid[1] === 'став') return { status: 'ambiguous', reason: 'price-or-bid' };
      return exact({ kind: 'bid', value });
    }
    if (/^\d+$/.test(amount)) return invalid;
  }
  if (/^(?:бери|беру|принимай|принять|давай)(?: заказ)?$/.test(text)) return exact({ kind: 'accept' });
  if (/^бери[ ,]+бери$/.test(text)) return exact({ kind: 'accept', repeated: true });
  if (/^(?:пропусти(?:ть)?|пропуск|скип|не надо|нет)(?: заказ)?$/.test(text)) return exact({ kind: 'skip' });
  return { status: 'unknown' };
}
