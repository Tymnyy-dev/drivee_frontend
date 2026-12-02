const numberWords = new Map<string, number>();
for (const [value, forms] of [
  [0, 'ноль нуля'], [1, 'один одна одного одной'], [2, 'два две двух'], [3, 'три трёх'],
  [4, 'четыре четырёх'], [5, 'пять пяти'], [6, 'шесть шести'], [7, 'семь семи'],
  [8, 'восемь восьми'], [9, 'девять девяти'], [10, 'десять десяти'],
  [11, 'одиннадцать одиннадцати'], [12, 'двенадцать двенадцати'],
  [13, 'тринадцать тринадцати'], [14, 'четырнадцать четырнадцати'],
  [15, 'пятнадцать пятнадцати'], [16, 'шестнадцать шестнадцати'],
  [17, 'семнадцать семнадцати'], [18, 'восемнадцать восемнадцати'],
  [19, 'девятнадцать девятнадцати'], [20, 'двадцать двадцати'], [30, 'тридцать тридцати'],
  [40, 'сорок сорока'], [50, 'пятьдесят пятидесяти'], [60, 'шестьдесят шестидесяти'],
  [70, 'семьдесят семидесяти'], [80, 'восемьдесят восьмидесяти'], [90, 'девяносто девяноста'],
  [100, 'сто ста'], [200, 'двести двухсот'], [300, 'триста трёхсот'], [400, 'четыреста четырёхсот'],
  [500, 'пятьсот пятисот'], [600, 'шестьсот шестисот'], [700, 'семьсот семисот'],
  [800, 'восемьсот восьмисот'], [900, 'девятьсот девятисот'],
] as const) {
  for (const form of forms.split(' ')) numberWords.set(form.replaceAll('ё', 'е'), value);
}

export function parseNumber(text: string, decimal = false, allowThousands = false): number | undefined {
  if ((decimal ? /^\d+(?:[.,]\d+)?$/ : /^\d+$/).test(text)) {
    const number = Number(text.replace(',', '.'));
    return number <= Number.MAX_SAFE_INTEGER ? number : undefined;
  }
  if (decimal && /^(?:полтора|полторы|полутора)$/.test(text)) return 1.5;
  if (allowThousands) {
    const thousands = /^(?:(.+?) )?(тысяча|тысячу|тысячи|тысяч)(?: (.+))?$/.exec(text);
    if (thousands) {
      const [, prefix, form, suffix] = thousands;
      const count = prefix === 'полторы' ? 1.5 : prefix ? parseNumber(prefix) : form === 'тысяч' ? undefined : 1;
      if (!count || (prefix && /\d/.test(prefix))) return;
      const last = count % 10;
      const teen = count % 100 >= 11 && count % 100 <= 14;
      const expected = count === 1.5 || (!teen && last >= 2 && last <= 4) ? 'тысячи'
        : !teen && last === 1 ? 'тысяча' : 'тысяч';
      if (prefix && form !== expected && !(expected === 'тысяча' && form === 'тысячу')) return;
      if (prefix && (/(?:^| )один$/.test(prefix) || /(?:^| )два$/.test(prefix))) return;
      const rest = suffix ? parseNumber(suffix) : 0;
      if (rest === undefined || rest >= 1000 || (suffix && count === 1.5)) return;
      return count * 1000 + rest;
    }
  }
  let number = 0;
  let limit = 1000;
  const words = text.replaceAll('ё', 'е').split(' ');
  for (const word of words) {
    const value = numberWords.get(word);
    if (value === undefined || value >= limit || (value === 0 && words.length !== 1)) return;
    number += value;
    limit = value >= 100 ? 100 : value >= 20 ? 10 : 0;
  }
  return number;
}

export function parseMockFilterCommand(rawText: string) {
  const text = rawText.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
  const zone = /^(исключи зону|не предлагай заказы в зону|верни зону)(?: (.+)|$)/.exec(text);
  if (zone) return { kind: 'zone' as const, value: parseNumber(zone[2] ?? ''), exclude: zone[1] !== 'верни зону' };

  const price = /^(?:только от|от|минимум|минимальная цена(?: от)?|не предлагай заказы дешевле) (.+?)(?:\s*(?:рублей|рубля|рубль|руб|р|₽))?$/.exec(text);
  if (price) {
    const value = parseNumber(price[1]);
    if (value !== undefined) return { kind: 'price' as const, value };
  }

  const distance = /^(?:до|(?:не )?дальше|не предлагай заказы дальше|максимальная подача(?: до)?) (.+?)(?:\s*(км|километр(?:а|ов)?|м|метр(?:а|ов)?))?$/.exec(text);
  if (distance) {
    const value = parseNumber(distance[1], true);
    const unit = distance[2] ?? '';
    const meters = value === undefined ? NaN : Math.round(unit.startsWith('м') ? value : value * 1000);
    if (Number.isSafeInteger(meters)) return { kind: 'distance' as const, value: meters };
  }
}
