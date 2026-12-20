export const SANOTTS_TINY_VOCAB_SIZE = 166;
export const PIPER_PAD_ID = 0;
export const PIPER_BOS_ID = 1;
export const PIPER_EOS_ID = 2;
export const PIPER_SPACE_ID = 3;

export const PIPER_PHONEME_ID_MAP: Readonly<Record<string, number>> = {
  _: 0,
  "^": 1,
  $: 2,
  " ": 3,
  "!": 4,
  "'": 5,
  "(": 6,
  ")": 7,
  ",": 8,
  "-": 9,
  ".": 10,
  ":": 11,
  ";": 12,
  "?": 13,
  a: 14,
  b: 15,
  c: 16,
  d: 17,
  e: 18,
  f: 19,
  h: 20,
  i: 21,
  j: 22,
  k: 23,
  l: 24,
  m: 25,
  n: 26,
  o: 27,
  p: 28,
  q: 29,
  r: 30,
  s: 31,
  t: 32,
  u: 33,
  v: 34,
  w: 35,
  x: 36,
  y: 37,
  z: 38,
  "æ": 39,
  "ç": 40,
  "ð": 41,
  "ø": 42,
  "ħ": 43,
  "ŋ": 44,
  "œ": 45,
  "ǀ": 46,
  "ǁ": 47,
  "ǂ": 48,
  "ǃ": 49,
  "ɐ": 50,
  "ɑ": 51,
  "ɒ": 52,
  "ɓ": 53,
  "ɔ": 54,
  "ɕ": 55,
  "ɖ": 56,
  "ɗ": 57,
  "ɘ": 58,
  "ə": 59,
  "ɚ": 60,
  "ɛ": 61,
  "ɜ": 62,
  "ɞ": 63,
  "ɟ": 64,
  "ɠ": 65,
  "ɡ": 66,
  "ɢ": 67,
  "ɣ": 68,
  "ɤ": 69,
  "ɥ": 70,
  "ɦ": 71,
  "ɧ": 72,
  "ɨ": 73,
  "ɪ": 74,
  "ɫ": 75,
  "ɬ": 76,
  "ɭ": 77,
  "ɮ": 78,
  "ɯ": 79,
  "ɰ": 80,
  "ɱ": 81,
  "ɲ": 82,
  "ɳ": 83,
  "ɴ": 84,
  "ɵ": 85,
  "ɶ": 86,
  "ɸ": 87,
  "ɹ": 88,
  "ɺ": 89,
  "ɻ": 90,
  "ɽ": 91,
  "ɾ": 92,
  "ʀ": 93,
  "ʁ": 94,
  "ʂ": 95,
  "ʃ": 96,
  "ʄ": 97,
  "ʈ": 98,
  "ʉ": 99,
  "ʊ": 100,
  "ʋ": 101,
  "ʌ": 102,
  "ʍ": 103,
  "ʎ": 104,
  "ʏ": 105,
  "ʐ": 106,
  "ʑ": 107,
  "ʒ": 108,
  "ʔ": 109,
  "ʕ": 110,
  "ʘ": 111,
  "ʙ": 112,
  "ʛ": 113,
  "ʜ": 114,
  "ʝ": 115,
  "ʟ": 116,
  "ʡ": 117,
  "ʢ": 118,
  "ʲ": 119,
  "ˈ": 120,
  "ˌ": 121,
  "ː": 122,
  "ˑ": 123,
  "˞": 124,
  "β": 125,
  "θ": 126,
  "χ": 127,
  "ᵻ": 128,
  "ⱱ": 129,
  "0": 130,
  "1": 131,
  "2": 132,
  "3": 133,
  "4": 134,
  "5": 135,
  "6": 136,
  "7": 137,
  "8": 138,
  "9": 139,
  "\u0327": 140,
  "\u0303": 141,
  "\u032a": 142,
  "\u032f": 143,
  "\u0329": 144,
  "ʰ": 145,
  "ˤ": 146,
  "ε": 147,
  "↓": 148,
  "#": 149,
  '"': 150,
  "↑": 151,
  "\u033a": 152,
  "\u033b": 153,
  g: 154,
  "ʦ": 155,
  X: 156,
  "\u031d": 157,
  "\u030a": 158,
  "ɝ": 159,
  "ʷ": 160,
  "aɪ": 161,
  "aʊ": 162,
  "ɔɪ": 163,
  "eɪ": 164,
  "oʊ": 165,
};

const PIPER_DIPHTHONGS = ["aɪ", "aʊ", "ɔɪ", "eɪ", "oʊ"] as const;

const LETTER_NAMES: Readonly<Record<string, string>> = {
  a: "ˈeɪ",
  b: "bˈiː",
  c: "sˈiː",
  d: "dˈiː",
  e: "ˈiː",
  f: "ˈɛf",
  g: "dʒˈiː",
  h: "ˈeɪtʃ",
  i: "ˈaɪ",
  j: "dʒˈeɪ",
  k: "kˈeɪ",
  l: "ˈɛl",
  m: "ˈɛm",
  n: "ˈɛn",
  o: "ˈoʊ",
  p: "pˈiː",
  q: "kjˈuː",
  r: "ˈɑːɹ",
  s: "ˈɛs",
  t: "tˈiː",
  u: "jˈuː",
  v: "vˈiː",
  w: "dˈʌbəljˌuː",
  x: "ˈɛks",
  y: "wˈaɪ",
  z: "zˈiː",
};

const ENGLISH_LEXICON: Readonly<Record<string, string>> = {
  a: "ə",
  about: "əbˈaʊt",
  after: "ˈæftɚ",
  again: "əɡˈɛn",
  agent: "ˈeɪdʒənt",
  agents: "ˈeɪdʒənts",
  all: "ˈɔːl",
  also: "ˈɔːlsoʊ",
  always: "ˈɔːlweɪz",
  am: "ˈæm",
  an: "æn",
  and: "ænd",
  any: "ˈɛni",
  are: "ɑːɹ",
  arent: "ˈɑːɹənt",
  around: "əɹˈaʊnd",
  as: "æz",
  ask: "ˈæsk",
  at: "æt",
  audio: "ˈɔːdioʊ",
  back: "bˈæk",
  be: "biː",
  because: "bɪkˈʌz",
  been: "bˈɪn",
  before: "bɪfˈɔːɹ",
  best: "bˈɛst",
  better: "bˈɛɾɚ",
  big: "bˈɪɡ",
  both: "bˈoʊθ",
  branch: "bɹˈæntʃ",
  build: "bˈɪld",
  built: "bˈɪlt",
  but: "bʌt",
  by: "baɪ",
  call: "kˈɔːl",
  can: "kæn",
  cant: "kˈænt",
  change: "tʃˈeɪndʒ",
  chat: "tʃˈæt",
  check: "tʃˈɛk",
  clean: "klˈiːn",
  cloud: "klˈaʊd",
  cloudflare: "klˈaʊdflɛɹ",
  code: "kˈoʊd",
  come: "kˈʌm",
  commit: "kəmˈɪt",
  complete: "kəmplˈiːt",
  could: "kˈʊd",
  couldnt: "kˈʊdənt",
  create: "kɹiˈeɪt",
  data: "dˈeɪɾə",
  day: "dˈeɪ",
  deploy: "dɪplˈɔɪ",
  deployed: "dɪplˈɔɪd",
  did: "dˈɪd",
  didnt: "dˈɪdənt",
  do: "dˈuː",
  does: "dˈʌz",
  doesnt: "dˈʌzənt",
  done: "dˈʌn",
  dont: "dˈoʊnt",
  door: "dˈɔːɹ",
  down: "dˈaʊn",
  each: "ˈiːtʃ",
  eight: "ˈeɪt",
  eighteen: "eɪtˈiːn",
  eighty: "ˈeɪɾi",
  eleven: "ɪlˈɛvən",
  end: "ˈɛnd",
  english: "ˈɪŋɡlɪʃ",
  error: "ˈɛɹɚ",
  even: "ˈiːvən",
  every: "ˈɛvɹi",
  fail: "fˈeɪl",
  failed: "fˈeɪld",
  fallback: "fˈɔːlbæk",
  fast: "fˈæst",
  few: "fjˈuː",
  fifteen: "fɪftˈiːn",
  fifty: "fˈɪfti",
  file: "fˈaɪl",
  files: "fˈaɪlz",
  find: "fˈaɪnd",
  finish: "fˈɪnɪʃ",
  finished: "fˈɪnɪʃt",
  first: "fˈɜːst",
  five: "fˈaɪv",
  fix: "fˈɪks",
  fixed: "fˈɪkst",
  for: "fɔːɹ",
  forty: "fˈɔːɹɾi",
  four: "fˈɔːɹ",
  fourteen: "fɔːɹtˈiːn",
  from: "fɹˈʌm",
  front: "fɹˈʌnt",
  full: "fˈʊl",
  gateway: "ɡˈeɪtweɪ",
  get: "ɡˈɛt",
  give: "ɡˈɪv",
  go: "ɡˈoʊ",
  going: "ɡˈoʊɪŋ",
  good: "ɡˈʊd",
  got: "ɡˈɑːt",
  great: "ɡɹˈeɪt",
  green: "ɡɹˈiːn",
  had: "hˈæd",
  has: "hˈæz",
  hasnt: "hˈæzənt",
  have: "hˈæv",
  havent: "hˈævənt",
  he: "hiː",
  hello: "həlˈoʊ",
  help: "hˈɛlp",
  her: "hˈɜː",
  here: "hˈɪɹ",
  hey: "hˈeɪ",
  hi: "hˈaɪ",
  high: "hˈaɪ",
  him: "hˈɪm",
  his: "hˈɪz",
  hold: "hˈoʊld",
  home: "hˈoʊm",
  hour: "ˈaʊɚ",
  how: "hˈaʊ",
  hundred: "hˈʌndɹəd",
  i: "ˈaɪ",
  if: "ˈɪf",
  ill: "ˈaɪl",
  im: "ˈaɪm",
  in: "ɪn",
  into: "ˈɪntuː",
  is: "ɪz",
  isnt: "ˈɪzənt",
  issue: "ˈɪʃuː",
  it: "ɪt",
  its: "ɪts",
  ive: "ˈaɪv",
  job: "dʒˈɑːb",
  just: "dʒˈʌst",
  keep: "kˈiːp",
  key: "kˈiː",
  know: "nˈoʊ",
  last: "lˈæst",
  later: "lˈeɪɾɚ",
  left: "lˈɛft",
  let: "lˈɛt",
  lets: "lˈɛts",
  like: "lˈaɪk",
  line: "lˈaɪn",
  list: "lˈɪst",
  live: "lˈaɪv",
  local: "lˈoʊkəl",
  long: "lˈɔːŋ",
  look: "lˈʊk",
  made: "mˈeɪd",
  make: "mˈeɪk",
  many: "mˈɛni",
  may: "mˈeɪ",
  me: "miː",
  merge: "mˈɜːdʒ",
  message: "mˈɛsɪdʒ",
  might: "mˈaɪt",
  minute: "mˈɪnɪt",
  mission: "mˈɪʃən",
  mode: "mˈoʊd",
  model: "mˈɑːdəl",
  more: "mˈɔːɹ",
  most: "mˈoʊst",
  move: "mˈuːv",
  much: "mˈʌtʃ",
  must: "mˈʌst",
  my: "maɪ",
  name: "nˈeɪm",
  need: "nˈiːd",
  network: "nˈɛtwɜːk",
  new: "njˈuː",
  next: "nˈɛkst",
  nine: "nˈaɪn",
  nineteen: "naɪntˈiːn",
  ninety: "nˈaɪnti",
  no: "nˈoʊ",
  not: "nˈɑːt",
  now: "nˈaʊ",
  number: "nˈʌmbɚ",
  of: "ʌv",
  off: "ˈɔːf",
  offline: "ˈɔːflaɪn",
  ok: "oʊkˈeɪ",
  okay: "oʊkˈeɪ",
  old: "ˈoʊld",
  on: "ɑːn",
  once: "wˈʌns",
  one: "wˈʌn",
  only: "ˈoʊnli",
  open: "ˈoʊpən",
  or: "ɔːɹ",
  other: "ˈʌðɚ",
  our: "ˈaʊɚ",
  out: "ˈaʊt",
  over: "ˈoʊvɚ",
  own: "ˈoʊn",
  page: "pˈeɪdʒ",
  part: "pˈɑːɹt",
  pass: "pˈæs",
  passed: "pˈæst",
  path: "pˈæθ",
  people: "pˈiːpəl",
  phone: "fˈoʊn",
  place: "pˈleɪs",
  plan: "plˈæn",
  play: "plˈeɪ",
  please: "plˈiːz",
  point: "pˈɔɪnt",
  pull: "pˈʊl",
  push: "pˈʊʃ",
  put: "pˈʊt",
  queue: "kjˈuː",
  queued: "kjˈuːd",
  quick: "kwˈɪk",
  read: "ɹˈiːd",
  ready: "ɹˈɛdi",
  really: "ɹˈɪli",
  reply: "ɹɪplˈaɪ",
  repo: "ɹˈiːpoʊ",
  request: "ɹɪkwˈɛst",
  right: "ɹˈaɪt",
  route: "ɹˈaʊt",
  run: "ɹˈʌn",
  running: "ɹˈʌnɪŋ",
  said: "sˈɛd",
  same: "sˈeɪm",
  save: "sˈeɪv",
  say: "sˈeɪ",
  second: "sˈɛkənd",
  see: "sˈiː",
  send: "sˈɛnd",
  sent: "sˈɛnt",
  server: "sˈɜːvɚ",
  session: "sˈɛʃən",
  set: "sˈɛt",
  seven: "sˈɛvən",
  seventeen: "sɛvəntˈiːn",
  seventy: "sˈɛvənti",
  she: "ʃiː",
  ship: "ʃˈɪp",
  should: "ʃˈʊd",
  shouldnt: "ʃˈʊdənt",
  show: "ʃˈoʊ",
  since: "sˈɪns",
  six: "sˈɪks",
  sixteen: "sɪkstˈiːn",
  sixty: "sˈɪksti",
  small: "smˈɔːl",
  so: "soʊ",
  some: "sˈʌm",
  sorry: "sˈɑːɹi",
  sound: "sˈaʊnd",
  speak: "spˈiːk",
  speech: "spˈiːtʃ",
  start: "stˈɑːɹt",
  state: "stˈeɪt",
  status: "stˈæɾəs",
  still: "stˈɪl",
  stop: "stˈɑːp",
  stream: "stɹˈiːm",
  sure: "ʃˈʊɹ",
  sync: "sˈɪŋk",
  system: "sˈɪstəm",
  take: "tˈeɪk",
  talk: "tˈɔːk",
  task: "tˈæsk",
  tell: "tˈɛl",
  ten: "tˈɛn",
  test: "tˈɛst",
  tests: "tˈɛsts",
  text: "tˈɛkst",
  than: "ðæn",
  thank: "θˈæŋk",
  thanks: "θˈæŋks",
  that: "ðæt",
  thats: "ðˈæts",
  the: "ðə",
  their: "ðˈɛɹ",
  them: "ðˈɛm",
  then: "ðˈɛn",
  there: "ðˈɛɹ",
  theres: "ðˈɛɹz",
  these: "ðˈiːz",
  they: "ðˈeɪ",
  theyre: "ðˈɛɹ",
  thing: "θˈɪŋ",
  things: "θˈɪŋz",
  think: "θˈɪŋk",
  thinking: "θˈɪŋkɪŋ",
  thirteen: "θɜːtˈiːn",
  thirty: "θˈɜːɾi",
  this: "ðˈɪs",
  those: "ðˈoʊz",
  though: "ðˈoʊ",
  thousand: "θˈaʊzənd",
  three: "θɹˈiː",
  through: "θɹˈuː",
  time: "tˈaɪm",
  tiny: "tˈaɪni",
  to: "tuː",
  today: "tədˈeɪ",
  too: "tˈuː",
  tool: "tˈuːl",
  tools: "tˈuːlz",
  try: "tɹˈaɪ",
  turn: "tˈɜːn",
  twelve: "twˈɛlv",
  twenty: "twˈɛnti",
  two: "tˈuː",
  under: "ˈʌndɚ",
  unlocked: "ʌnlˈɑːkt",
  up: "ˈʌp",
  update: "ˈʌpdeɪt",
  us: "ˈʌs",
  use: "jˈuːz",
  used: "jˈuːzd",
  user: "jˈuːzɚ",
  using: "jˈuːzɪŋ",
  very: "vˈɛɹi",
  voice: "vˈɔɪs",
  wait: "wˈeɪt",
  waiting: "wˈeɪɾɪŋ",
  want: "wˈɑːnt",
  was: "wˈʌz",
  wasnt: "wˈʌzənt",
  water: "wˈɔːɾɚ",
  way: "wˈeɪ",
  we: "wiː",
  well: "wˈɛl",
  were: "wˈɜː",
  werent: "wˈɜːnt",
  what: "wˈʌt",
  whats: "wˈʌts",
  when: "wˈɛn",
  where: "wˈɛɹ",
  which: "wˈɪtʃ",
  while: "wˈaɪl",
  who: "hˈuː",
  why: "wˈaɪ",
  will: "wˈɪl",
  with: "wˈɪð",
  wont: "wˈoʊnt",
  word: "wˈɜːd",
  work: "wˈɜːk",
  worker: "wˈɜːkɚ",
  working: "wˈɜːkɪŋ",
  world: "wˈɜːld",
  would: "wˈʊd",
  wouldnt: "wˈʊdənt",
  write: "ɹˈaɪt",
  year: "jˈɪɹ",
  yes: "jˈɛs",
  yet: "jˈɛt",
  you: "jˈuː",
  youll: "jˈuːl",
  your: "jˈɔːɹ",
  youre: "jˈʊɹ",
  youve: "jˈuːv",
  zero: "zˈɪɹoʊ",
};

const ACRONYMS = new Set([
  "AI",
  "API",
  "CLI",
  "CPU",
  "CSS",
  "D1",
  "DNS",
  "DO",
  "GPU",
  "HTML",
  "HTTP",
  "HTTPS",
  "ID",
  "IOS",
  "IP",
  "JS",
  "JSON",
  "JWT",
  "KV",
  "LLM",
  "MCP",
  "MIT",
  "OK",
  "PR",
  "PWA",
  "R2",
  "SDK",
  "SQL",
  "SSH",
  "SSL",
  "STT",
  "TCP",
  "TLS",
  "TS",
  "TTS",
  "UI",
  "URL",
  "USB",
  "UX",
  "WASM",
]);

const SMALL_NUMBERS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];

const TENS_WORDS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function expandIntegerToWords(digits: string): string[] {
  if (digits.length > 4 || /^0\d+/.test(digits)) {
    return [...digits].map((ch) => SMALL_NUMBERS[Number(ch)] ?? "zero");
  }
  const n = Number.parseInt(digits, 10);
  if (!Number.isFinite(n) || n < 0) return [];
  if (n < 20) return [SMALL_NUMBERS[n]];
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const rem = n % 10;
    return rem === 0 ? [TENS_WORDS[tens]] : [TENS_WORDS[tens], SMALL_NUMBERS[rem]];
  }
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    return rem === 0
      ? [SMALL_NUMBERS[hundreds], "hundred"]
      : [SMALL_NUMBERS[hundreds], "hundred", ...expandIntegerToWords(String(rem))];
  }
  const thousands = Math.floor(n / 1000);
  const rem = n % 1000;
  return rem === 0
    ? [SMALL_NUMBERS[thousands], "thousand"]
    : [SMALL_NUMBERS[thousands], "thousand", ...expandIntegerToWords(String(rem))];
}

function isVowelChar(ch: string | undefined): boolean {
  return ch !== undefined && "aeiouy".includes(ch);
}

function spellAcronym(token: string): string {
  const parts: string[] = [];
  for (const ch of token.toLowerCase()) {
    if (ch >= "0" && ch <= "9") {
      const word = SMALL_NUMBERS[Number(ch)];
      parts.push(ENGLISH_LEXICON[word] ?? word);
    } else if (LETTER_NAMES[ch]) {
      parts.push(LETTER_NAMES[ch]);
    }
  }
  return parts.join(" ");
}

function applyRuleBasedG2p(word: string): string {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return "";
  if (ENGLISH_LEXICON[clean]) return ENGLISH_LEXICON[clean];

  let out = "";
  let i = 0;
  const n = clean.length;
  const hasSilentE = n >= 4 && clean.endsWith("e") && !isVowelChar(clean[n - 2]) && !clean.endsWith("le");

  while (i < n) {
    const rest = clean.slice(i);
    const ch = clean[i];
    const next = clean[i + 1];
    const next2 = clean[i + 2];

    if (rest === "tion" || rest === "tions") {
      out += rest.endsWith("s") ? "ʃənz" : "ʃən";
      break;
    }
    if (rest === "sion" || rest === "sions") {
      out += rest.endsWith("s") ? "ʒənz" : "ʒən";
      break;
    }
    if (rest === "ment" || rest === "ments") {
      out += rest.endsWith("s") ? "mənts" : "mənt";
      break;
    }
    if (rest === "ness") {
      out += "nəs";
      break;
    }
    if (rest === "ing" && i > 0) {
      out += "ɪŋ";
      break;
    }
    if (rest === "le" && i > 0 && !isVowelChar(clean[i - 1])) {
      out += "əl";
      break;
    }
    if (rest === "ed" && i >= 2) {
      const prev = clean[i - 1];
      if (prev === "t" || prev === "d") out += "ɪd";
      else if ("pkfsx".includes(prev)) out += "t";
      else out += "d";
      break;
    }
    if (rest === "e" && hasSilentE) {
      break;
    }
    if (rest.startsWith("igh")) {
      out += "aɪ";
      i += 3;
      continue;
    }
    if (rest.startsWith("tch")) {
      out += "tʃ";
      i += 3;
      continue;
    }
    if (rest.startsWith("dge")) {
      out += "dʒ";
      i += 3;
      continue;
    }
    if (rest.startsWith("kn") && i === 0) {
      out += "n";
      i += 2;
      continue;
    }
    if (rest.startsWith("wr") && i === 0) {
      out += "ɹ";
      i += 2;
      continue;
    }
    if (rest.startsWith("qu")) {
      out += "kw";
      i += 2;
      continue;
    }
    if (rest.startsWith("th")) {
      out += i === 0 && clean.length <= 4 ? "ð" : "θ";
      i += 2;
      continue;
    }
    if (rest.startsWith("sh")) {
      out += "ʃ";
      i += 2;
      continue;
    }
    if (rest.startsWith("ch")) {
      out += "tʃ";
      i += 2;
      continue;
    }
    if (rest.startsWith("ph")) {
      out += "f";
      i += 2;
      continue;
    }
    if (rest.startsWith("wh")) {
      out += "w";
      i += 2;
      continue;
    }
    if (rest.startsWith("ng")) {
      out += "ŋ";
      i += 2;
      continue;
    }
    if (rest.startsWith("ck")) {
      out += "k";
      i += 2;
      continue;
    }
    if (rest.startsWith("gh")) {
      i += 2;
      continue;
    }
    if (rest.startsWith("ee") || rest.startsWith("ea")) {
      out += "iː";
      i += 2;
      continue;
    }
    if (rest.startsWith("oo")) {
      out += "uː";
      i += 2;
      continue;
    }
    if (rest.startsWith("ou") || rest.startsWith("ow")) {
      out += rest.startsWith("ow") && i + 2 === n ? "oʊ" : "aʊ";
      i += 2;
      continue;
    }
    if (rest.startsWith("ai") || rest.startsWith("ay")) {
      out += "eɪ";
      i += 2;
      continue;
    }
    if (rest.startsWith("oi") || rest.startsWith("oy")) {
      out += "ɔɪ";
      i += 2;
      continue;
    }
    if (rest.startsWith("au") || rest.startsWith("aw")) {
      out += "ɔː";
      i += 2;
      continue;
    }
    if (rest.startsWith("oa")) {
      out += "oʊ";
      i += 2;
      continue;
    }
    if (rest.startsWith("ie") || rest.startsWith("ei")) {
      out += "iː";
      i += 2;
      continue;
    }
    if (rest.startsWith("ue") || rest.startsWith("ui")) {
      out += "uː";
      i += 2;
      continue;
    }
    if (rest.startsWith("ar")) {
      out += "ɑːɹ";
      i += 2;
      continue;
    }
    if (rest.startsWith("er") || rest.startsWith("ir") || rest.startsWith("ur")) {
      out += i + 2 === n ? "ɚ" : "ɜːɹ";
      i += 2;
      continue;
    }
    if (rest.startsWith("or")) {
      out += "ɔːɹ";
      i += 2;
      continue;
    }

    if (next === ch && !isVowelChar(ch)) {
      i += 1;
      continue;
    }

    const magicLong = hasSilentE && i === n - 3 && !isVowelChar(next);
    switch (ch) {
      case "a":
        out += magicLong ? "eɪ" : "æ";
        break;
      case "e":
        out += magicLong ? "iː" : i === n - 1 ? "i" : "ɛ";
        break;
      case "i":
        out += magicLong ? "aɪ" : "ɪ";
        break;
      case "o":
        out += magicLong ? "oʊ" : i === n - 1 ? "oʊ" : "ɑː";
        break;
      case "u":
        out += magicLong ? "uː" : "ʌ";
        break;
      case "y":
        out += i === 0 ? "j" : i === n - 1 ? "i" : "ɪ";
        break;
      case "b":
        out += "b";
        break;
      case "c":
        out += next === "e" || next === "i" || next === "y" ? "s" : "k";
        break;
      case "d":
        out += "d";
        break;
      case "f":
        out += "f";
        break;
      case "g":
        out += next === "e" || next === "i" || next === "y" ? "dʒ" : "ɡ";
        break;
      case "h":
        out += "h";
        break;
      case "j":
        out += "dʒ";
        break;
      case "k":
        out += "k";
        break;
      case "l":
        out += "l";
        break;
      case "m":
        out += "m";
        break;
      case "n":
        out += "n";
        break;
      case "p":
        out += "p";
        break;
      case "q":
        out += "k";
        break;
      case "r":
        out += "ɹ";
        break;
      case "s":
        out += i === n - 1 && i > 0 && "bdglmnrvaeiou".includes(clean[i - 1]) ? "z" : "s";
        break;
      case "t":
        out += next2 === undefined && next === "s" ? "t" : "t";
        break;
      case "v":
        out += "v";
        break;
      case "w":
        out += "w";
        break;
      case "x":
        out += "ks";
        break;
      case "z":
        out += "z";
        break;
      default:
        break;
    }
    i += 1;
  }

  if (!out) return "";
  if (!out.includes("ˈ") && out.length >= 2) {
    return `ˈ${out}`;
  }
  return out;
}

function wordToIpa(rawToken: string): string {
  const trimmed = rawToken.replace(/^['’]+|['’]+$/g, "");
  if (!trimmed) return "";
  if (ACRONYMS.has(trimmed) || (/^[A-Z]{2,5}$/.test(trimmed) && !ENGLISH_LEXICON[trimmed.toLowerCase()])) {
    return spellAcronym(trimmed);
  }
  if (/^\d+$/.test(trimmed)) {
    return expandIntegerToWords(trimmed)
      .map((w) => ENGLISH_LEXICON[w] ?? applyRuleBasedG2p(w))
      .filter(Boolean)
      .join(" ");
  }
  const normalized = trimmed.toLowerCase().replace(/['’]/g, "");
  if (ENGLISH_LEXICON[normalized]) return ENGLISH_LEXICON[normalized];
  if (trimmed.includes("-")) {
    return trimmed
      .split("-")
      .map((part) => wordToIpa(part))
      .filter(Boolean)
      .join(" ");
  }
  return applyRuleBasedG2p(normalized);
}

export function textToPiperIpa(text: string): string {
  const cleaned = text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  const tokens = cleaned.match(/[A-Za-z]+(?:['-][A-Za-z]+)*|\d+|[.,!?;:]/g);
  if (!tokens || tokens.length === 0) return "";

  const out: string[] = [];
  for (const token of tokens) {
    if (/^[.,!?;:]$/.test(token)) {
      if (out.length > 0) {
        out[out.length - 1] = `${out[out.length - 1]}${token}`;
      }
      continue;
    }
    const ipa = wordToIpa(token);
    if (ipa) out.push(ipa);
  }
  return out.join(" ");
}

export function ipaToPiperPhonemeIds(ipa: string): Int32Array {
  const ids: number[] = [PIPER_BOS_ID, PIPER_PAD_ID];
  let i = 0;
  while (i < ipa.length) {
    let matched: number | undefined;
    for (const diphthong of PIPER_DIPHTHONGS) {
      if (ipa.startsWith(diphthong, i)) {
        matched = PIPER_PHONEME_ID_MAP[diphthong];
        i += diphthong.length;
        break;
      }
    }
    if (matched === undefined) {
      const ch = ipa[i];
      matched = PIPER_PHONEME_ID_MAP[ch];
      i += 1;
    }
    if (matched !== undefined && matched >= 0 && matched < SANOTTS_TINY_VOCAB_SIZE) {
      ids.push(matched, PIPER_PAD_ID);
    }
  }
  ids.push(PIPER_EOS_ID);
  return Int32Array.from(ids);
}

export function textToPiperPhonemeIds(text: string): Int32Array {
  const ipa = textToPiperIpa(text);
  if (!ipa) return new Int32Array(0);
  return ipaToPiperPhonemeIds(ipa);
}
