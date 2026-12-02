// Require more than an isolated sample, then retain a guard before the onset.
export function inspectPCM(samples, sampleRate, {threshold = 0.001, guardMs = 35} = {}) {
  const window = Math.max(1, Math.round(sampleRate * 0.004));
  let hits = 0;
  let firstHit = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= threshold) {
      if (firstHit === -1) firstHit = i;
      hits++;
    }
    if (i >= window && Math.abs(samples[i - window]) >= threshold) hits--;
    if (hits >= 4) {
      let onset = Math.max(0, i - window + 1);
      while (onset < i && Math.abs(samples[onset]) < threshold) onset++;
      while (onset > 0 && Math.abs(samples[onset - 1]) >= threshold / 8) onset--;
      return {firstHit, onset, cut: Math.max(0, onset - Math.round(sampleRate * guardMs / 1000))};
    }
  }
  return {firstHit, onset: -1, cut: 0};
}

export function splitSpeech(text) {
  // Intl handles decimals and many full stops. Protect common Russian abbreviations
  // before asking it for sentence boundaries, then take slices of the original.
  const masked = text
    .replace(/(?<!\p{L})(?:т\.\s*[деоп]\.|ул\.|д\.|г\.|им\.|рис\.|см\.)/giu,
      token => token.replaceAll(".", "·"))
    .replace(/(?<!\p{L})(?:руб|коп|км|мин|сек)\.(?=\s+[\p{Ll}\d])/gu,
      token => token.replace(".", "·"));
  const segments = new Intl.Segmenter("ru", {granularity: "sentence"}).segment(masked);
  return Array.from(segments, ({index, segment}) => {
    const original = text.slice(index, index + segment.length);
    if (original.length < 65) return [original];
    const breaks = [...original.matchAll(/[;:]\s+/g)];
    const cut = breaks.find(({index}) =>
      original.slice(0,index).trim().split(/\s+/).length >= 3 &&
      original.slice(index+1).trim().split(/\s+/).length >= 3);
    const end = cut && cut.index + cut[0].length;
    return end ? [original.slice(0,end),original.slice(end)] : [original];
  }).flat();
}
