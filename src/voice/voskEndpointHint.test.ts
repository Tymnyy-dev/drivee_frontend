import { expect, it } from 'vitest';
import { hasCompleteEndpointHint } from './voskEndpointHint';

it.each(['не дальше двух', 'минимальная цена триста', 'исключи зону тридцать',
  'верни зону тридцать семь', 'скажи какие заказы есть', 'не дальше двух и', ''])(
  'keeps the native endpoint for an ambiguous or free-form partial: %s',
  text => expect(hasCompleteEndpointHint(text)).toBe(false),
);

it.each(['не дальше двух километров', 'минимальная цена триста рублей', 'сбрось фильтры',
  'примени фильтр не больше двух километров', 'показывай заказы от трехсот рублей'])(
  'allows the worklet to request a real final after a complete hint: %s',
  text => expect(hasCompleteEndpointHint(text)).toBe(true),
);
