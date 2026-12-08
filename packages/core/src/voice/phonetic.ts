/**
 * A compact, Metaphone-style sound-alike key. "there" and "their" share a key, so a
 * recogniser that hears the wrong spelling still lines up with the script.
 *
 * It is deliberately simple: it only has to be right often enough to keep following
 * when the recogniser mishears a word.
 */

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

function isVowel(c: string | undefined): boolean {
  return c !== undefined && VOWELS.has(c);
}

export function phoneticKey(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!w) return '';
  if (/\d/.test(w)) return w; // numbers and codes: compare as written

  // Silent or reshaped starts.
  if (/^(kn|gn|pn|wr|ps)/.test(w)) w = w.slice(1);
  else if (w.startsWith('x')) w = `s${w.slice(1)}`;
  else if (w.startsWith('wh')) w = `w${w.slice(2)}`;

  let out = '';
  const n = w.length;
  for (let i = 0; i < n; i++) {
    const c = w[i];
    const prev = w[i - 1];
    const next = w[i + 1];
    const next2 = w[i + 2];

    // Drop doubled letters (except c, which can be "cc" -> k/x).
    if (c === prev && c !== 'c') continue;

    if (isVowel(c)) {
      if (i === 0) out += 'a';
      continue;
    }

    switch (c) {
      case 'b':
        if (!(prev === 'm' && i === n - 1)) out += 'b';
        break;
      case 'c':
        if (next === 'i' && next2 === 'a') out += 'x';
        else if (next === 'h') {
          out += 'x';
          i++;
        } else if (next === 'i' || next === 'e' || next === 'y') out += 's';
        else if (next === 'k') {
          /* "ck": the k carries it */
        } else out += 'k';
        break;
      case 'd':
        if (next === 'g' && (next2 === 'e' || next2 === 'y' || next2 === 'i')) {
          out += 'j';
          i++;
        } else out += 't';
        break;
      case 'g':
        if (next === 'h') {
          // "gh" before a consonant or at the end is silent (night, though); otherwise g.
          if (i + 2 >= n || !isVowel(next2)) {
            i++;
            break;
          }
          out += 'k';
          i++;
        } else if (next === 'n' && i + 2 >= n) {
          /* sign, design: silent g */
        } else if (next === 'i' || next === 'e' || next === 'y') out += 'j';
        else out += 'k';
        break;
      case 'h':
        if (isVowel(next) && !'cgpst'.includes(prev ?? '-')) out += 'h';
        break;
      case 'k':
        if (prev !== 'c') out += 'k';
        break;
      case 'p':
        if (next === 'h') {
          out += 'f';
          i++;
        } else out += 'p';
        break;
      case 'q':
        out += 'k';
        break;
      case 's':
        if (next === 'h') {
          out += 'x';
          i++;
        } else if (next === 'i' && (next2 === 'o' || next2 === 'a')) out += 'x';
        else out += 's';
        break;
      case 't':
        if (next === 'i' && (next2 === 'o' || next2 === 'a')) out += 'x';
        else if (next === 'h') {
          out += '0';
          i++;
        } else if (!(next === 'c' && next2 === 'h')) out += 't';
        break;
      case 'v':
        out += 'f';
        break;
      case 'w':
      case 'y':
        if (isVowel(next)) out += c;
        break;
      case 'x':
        out += 'ks';
        break;
      case 'z':
        out += 's';
        break;
      default:
        out += c; // f j l m n r
    }
  }
  return out;
}
