// Pokemon Colosseum and Pokemon XD (GameCube .gci), USA versions.
import { NAMES } from './names.js';
import { PLACES } from './places.js';
import { SaveError, number, choice, shown } from './editor.js';

const STATS = ['HP', 'Attack', 'Defence', 'Sp. Attack', 'Sp. Defence', 'Speed'];
const NATURES = ('Hardy Lonely Brave Adamant Naughty Bold Docile Relaxed Impish Lax Timid Hasty Serious Jolly Naive ' +
  'Modest Mild Quiet Bashful Rash Calm Gentle Sassy Careful Quirky').split(' ');
const BALLS = 1, ITEMS = 2, BERRIES = 3, TMS = 4, KEY = 5, SCENTS = 6, DISCS = 7;
const NONE = [0, '(none)'];

const int = Math.floor;
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// --- experience ---

const CURVES = {
  'Fast': n => int(4 * n ** 3 / 5),
  'Medium fast': n => n ** 3,
  'Medium slow': n => int(6 * n ** 3 / 5) - 15 * n * n + 100 * n - 140,
  'Slow': n => int(5 * n ** 3 / 4),
  'Erratic': n => n <= 50 ? int(n ** 3 * (100 - n) / 50) : n <= 68 ? int(n ** 3 * (150 - n) / 100)
    : n <= 98 ? int(n ** 3 * int((1911 - 10 * n) / 3) / 500) : int(n ** 3 * (160 - n) / 100),
  'Fluctuating': n => int(n ** 3 * (n <= 15 ? int((n + 1) / 3) + 24 : n <= 36 ? n + 14 : int(n / 2) + 32) / 50),
};
const expAt = (curve, level) => level <= 1 ? 0 : CURVES[curve](level);
const curvesFor = (level, exp) => Object.keys(CURVES).filter(c => expAt(c, level) <= exp && (level === 100 || exp < expAt(c, level + 1)));
const knownCurves = new Map(); // species -> growth rate, worked out or picked while the page is open

// --- one party member ---

class Pokemon {
  constructor(save, start) {
    Object.assign(this, { save, start, o: save.pokemon, v: save.view });
    this.species = this.u16('species');
    if (!this.species) return;
    const found = curvesFor(this.level, this.exp);
    this.certain = found.length === 1;
    if (this.certain) knownCurves.set(this.species, found[0]);
  }
  u8(key, more = 0) { return this.v.getUint8(this.start + this.o[key] + more); }
  u16(key, more = 0) { return this.v.getUint16(this.start + this.o[key] + more); }
  u32(key) { return this.v.getUint32(this.start + this.o[key]); }
  set8(key, v, more = 0) { this.v.setUint8(this.start + this.o[key] + more, v); }
  set16(key, v, more = 0) { this.v.setUint16(this.start + this.o[key] + more, v); }
  set32(key, v) { this.v.setUint32(this.start + this.o[key], v); }

  get level() { return this.u8('level'); }
  get exp() { return this.u32('exp'); }
  get curve() { return knownCurves.get(this.species) ?? null; }
  get nature() { return this.u32('pid') % 25; }
  get nickname() { return this.save.text(this.start + this.o.nickname); }
  iv(i) { return this.save.wideIvs ? this.u16('ivs', 2 * i) : this.u8('ivs', i); }
  ev(i) { return this.u16('evs', 2 * i); }

  stats() {
    const base = this.save.species.get(this.species).slice(1), up = int(this.nature / 5), down = this.nature % 5;
    return base.map((b, i) => {
      const v = int((2 * b + this.iv(i) + int(this.ev(i) / 4)) * this.level / 100);
      if (i === 0) return b === 1 ? 1 : v + this.level + 10;
      const order = [, 0, 1, 3, 4, 2][i]; // natures count attack, defence, speed, sp. attack, sp. defence
      if (up === down || (order !== up && order !== down)) return v + 5;
      return int((v + 5) * (order === up ? 11 : 9) / 10);
    });
  }
  recalculate() {
    const old = this.u16('stats'), now = this.stats(), hp = this.u16('hp');
    now.forEach((v, i) => this.set16('stats', v, 2 * i));
    this.set16('hp', hp === 0 ? 0 : Math.max(1, Math.min(now[0], hp + now[0] - old)));
  }
  needCurve() {
    if (!this.curve) throw new SaveError('Pick the growth rate first. More than one fits this level.');
    return this.curve;
  }
  setLevel(v) {
    this.set32('exp', expAt(this.needCurve(), v));
    this.set8('level', v);
    this.recalculate();
  }
  setExp(v) {
    const curve = this.needCurve();
    v = Math.min(v, expAt(curve, 100));
    let level = 100;
    while (expAt(curve, level) > v) level--;
    this.set32('exp', v);
    this.set8('level', level);
    this.recalculate();
  }
  setIv(i, v) {
    if (this.save.wideIvs) this.set16('ivs', v, 2 * i); else this.set8('ivs', v, i);
    this.recalculate();
  }
  setEv(i, v) {
    const total = STATS.reduce((sum, _, j) => sum + (j === i ? v : this.ev(j)), 0);
    if (total > 510) throw new SaveError(`EVs may add up to 510. This makes ${total}.`);
    this.set16('evs', v, 2 * i);
    this.recalculate();
  }
  setMove(slot, move) {
    const moves = [0, 1, 2, 3].map(i => i === slot ? move : this.u16('moves', 4 * i)), real = moves.filter(Boolean);
    if (!real.length) throw new SaveError('A Pokemon needs at least one move.');
    if (new Set(real).size !== real.length) throw new SaveError('It already knows that move.');
    if (moves.slice(0, real.length).includes(0)) throw new SaveError('Leave no gap between moves.');
    this.set16('moves', move, 4 * slot);
    this.set8('moves', move ? this.save.moves.get(move)[1] : 0, 4 * slot + 2);
    this.set8('moves', 0, 4 * slot + 3);
  }
  setNickname(value) {
    value = value.trim();
    if (!/^[ -~]{1,10}$/.test(value)) throw new SaveError('Use 1 to 10 plain letters, numbers or signs.');
    for (const key of ['nickname', 'nickname2']) {
      for (let i = 0; i < 11; i++) this.set16(key, value.charCodeAt(i) || 0, 2 * i);
    }
  }

  section(slot) {
    const { save } = this, shadow = save.isShadow(this);
    const fits = Object.keys(CURVES).filter(c => c === this.curve || curvesFor(this.level, this.exp).includes(c));
    return { title: this.nickname || `Slot ${slot}`, groups: [
      { title: 'Pokemon', fields: [
        shown('Species', () => save.species.get(this.species)[0]),
        shown('Nature', () => NATURES[this.nature]),
        shown('Shadow Pokemon', () => shadow ? 'Yes' : 'No'),
        choice('Growth rate', () => this.curve, this.certain ? null : c => c && knownCurves.set(this.species, c),
          [...(this.curve ? [] : [[null, 'Pick one']]), ...fits.map(c => [c, c])]),
        { label: 'Nickname', get: () => this.nickname, set: v => this.setNickname(v), text: true },
        choice('Held item', () => this.u16('item'), v => this.set16('item', v), save.held),
        number('Level', () => this.level, shadow ? null : v => this.setLevel(v), 1, 100),
        number('Experience', () => this.exp, shadow ? null : v => this.setExp(v), 0, 2000000),
        number('HP', () => this.u16('hp'), v => {
          if (v > this.u16('stats')) throw new SaveError(`The maximum is ${this.u16('stats')}.`);
          this.set16('hp', v);
        }, 0, 999),
        number('Friendship', () => this.u16('friendship'), v => this.set16('friendship', v), 0, 255),
      ] },
      { title: 'Moves', fields: [0, 1, 2, 3].map(i =>
        choice(`Move ${i + 1}`, () => this.u16('moves', 4 * i), v => this.setMove(i, v), save.moveChoices)) },
      { title: 'Stats', heads: ['Stat', 'Value', 'IV', 'EV'], rows: STATS.map((s, i) => [s,
        shown(s, () => this.u16('stats', 2 * i)),
        number(s, () => this.iv(i), v => this.setIv(i, v), 0, 31),
        number(s, () => this.ev(i), v => this.setEv(i, v), 0, 255)]) },
    ] };
  }
}

// --- one save ---

class Save {
  constructor(file, bytes, names) {
    Object.assign(this, { file, bytes, view: view(bytes), items: names.items, place: '' });
    this.species = new Map(names.species.map(([id, ...rest]) => [id, rest]));
    this.moves = new Map(names.moves.map(([id, ...rest]) => [id, rest]));
    this.moveChoices = [NONE, ...names.moves.map(([id, name]) => [id, name])];
    this.held = [NONE, ...this.kinds(BALLS, ITEMS, BERRIES, TMS)];
  }
  open() {
    this.trainer = this.findTrainer();
    this.regions = this.findLocation().map(([at, size]) => this.bytes.subarray(at, at + size)); // the map fields come first
    this.home = this.regions.map(r => r.slice());
    this.party = [0, 1, 2, 3, 4, 5].map(i => new Pokemon(this, this.trainer + 0x30 + i * this.size)).filter(p => p.species);
    if (this.party.some(p => !this.species.has(p.species))) throw new SaveError('The party holds an unknown Pokemon.');
    return this;
  }
  // Some names repeat, so those also get their number.
  kinds(...wanted) {
    const rows = this.items.filter(([, , kind]) => wanted.includes(kind)), names = rows.map(([, name]) => name);
    return rows.map(([id, name]) => [id, names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} (${id})`]);
  }
  text(at) {
    let out = '';
    for (let i = 0; i < 11; i++) {
      const c = this.view.getUint16(at + 2 * i);
      if (!c) break;
      out += String.fromCharCode(c);
    }
    return out;
  }
  location() {
    const map = this.home.length && view(this.home[0]).getUint32(0);
    if (!(map > 0 && map < 1000)) return shown('Start from', () => 'Cannot be changed in this save');
    return choice('Start from', () => this.place, v => this.move(v), [['', 'Where you saved'], ...this.places.map(([id, , name]) => [id, name])]);
  }
  // Arrive at an entry point of another map, as if coming from the one you saved in.
  move(place) {
    this.regions.forEach((r, i) => r.set(this.home[i]));
    this.place = place;
    if (!place) return;
    const [map, ...rest] = this.regions;
    view(map).setUint32(0, place);
    map.set(this.home[0].subarray(0, 4), 8);
    map[12] = this.places.find(([id]) => id === place)[1];
    rest.forEach(r => r.fill(0));
  }
  sections() {
    const word = (label, o) => number(label, () => this.view.getInt32(this.trainer + o), v => this.view.setInt32(this.trainer + o, v), 0, 9999999);
    return [{ title: 'Trainer', groups: [{ title: 'Trainer', fields: [shown('Name', () => this.text(this.trainer)),
      word('Money', this.money), word('Poke Coupons', this.money + 4)] },
      { title: 'Location', fields: [this.location()] }] }, ...this.party.map((p, i) => p.section(i + 1))];
  }
  pockets() {
    return this.bag.map(([title, offset, slots, kind]) => ({
      title, slots, names: this.kinds(kind),
      read: () => {
        const out = [];
        for (let at = this.trainer + offset, i = 0; i < slots; i++, at += 4) {
          if (this.view.getUint16(at)) out.push([this.view.getUint16(at), this.view.getUint16(at + 2)]);
        }
        return out;
      },
      write: entries => {
        for (let i = 0; i < slots; i++) {
          const [id, count] = entries[i] ?? [0, 0], at = this.trainer + offset + 4 * i;
          this.view.setUint16(at, id);
          this.view.setUint16(at + 2, count);
        }
      },
    }));
  }
}

class ColosseumSave extends Save {
  note = 'The game keeps three copies of a save. This is the newest one, and only this copy is changed. Moving to another place can skip or break story events.';
  places = PLACES.colo;
  size = 0x138;
  wideIvs = true;
  money = 0xA84;
  pokemon = { species: 0x00, pid: 0x04, nickname: 0x2E, nickname2: 0x44, exp: 0x5C, level: 0x60, moves: 0x78, item: 0x88,
    hp: 0x8A, stats: 0x8C, evs: 0x98, ivs: 0xA4, friendship: 0xB0, shadow: 0xD8, gauge: 0xDC };
  bag = [['Items', 0x780, 20, ITEMS], ['Key items', 0x7D0, 43, KEY], ['Balls', 0x87C, 16, BALLS], ['TMs', 0x8BC, 64, TMS],
    ['Berries', 0x9BC, 46, BERRIES], ['Scents', 0xA74, 3, SCENTS]];
  isShadow(p) { return p.u16('shadow') !== 0 && p.u32('gauge') < 0x80000000; }
  findTrainer() { return 0x78; }
  findLocation() { return [[0x24, 13]]; }
}

class XDSave extends Save {
  note = 'XD support is untested on a real save. Keep your old file, and check the result in the game before you play on. Moving to another place can skip or break story events.';
  places = PLACES.xd;
  size = 0xC4;
  wideIvs = false;
  money = 0x8E4;
  pokemon = { species: 0x00, item: 0x02, hp: 0x04, friendship: 0x06, level: 0x11, exp: 0x20, pid: 0x28, nickname: 0x4E,
    nickname2: 0x64, moves: 0x80, stats: 0x90, evs: 0x9C, ivs: 0xA8, shadow: 0xBA };
  bag = [['Items', 0x4C8, 30, ITEMS], ['Key items', 0x540, 43, KEY], ['Balls', 0x5EC, 16, BALLS], ['TMs', 0x62C, 64, TMS],
    ['Berries', 0x72C, 46, BERRIES], ['Scents', 0x7E4, 3, SCENTS], ['Battle CDs', 0x7F0, 60, DISCS]];
  isShadow(p) { return p.u16('shadow') !== 0; }
  findTrainer() {
    const at = this.view.getUint16(0x44) + this.view.getUint16(0x46) * 0x10000 + 0xA8;
    if (at + 0x978 > XD_BODY) throw new SaveError('The section table in this save is damaged.');
    return at;
  }
  // The map fields, and the snapshot of the running scripts with the exact position. The game starts at the
  // entry point when the snapshot is all zero, and writes one like that itself after the credits.
  findLocation() {
    const section = o => this.view.getUint16(o) + this.view.getUint16(o + 2) * 0x10000 + 0xA0;
    const config = section(0x38), snapshot = section(0x74), size = this.view.getUint16(0x36);
    if (config + 0x88 > XD_BODY || size !== 0xC800 || snapshot + size > XD_BODY) return [];
    return [[config + 0x1C, 13], [snapshot, size]];
  }
}

// --- Colosseum slot: XORed with a chain of SHA-1 hashes, plain digest at the end ---

const COLO_SLOT = 0x1E000, COLO_BODY = 0x1DFD8;

function sha1(bytes) {
  const size = bytes.length, blocks = (size + 8 >> 6) + 1, data = new Uint8Array(blocks * 64), v = view(data), w = new Int32Array(80);
  data.set(bytes);
  data[size] = 0x80;
  v.setUint32(blocks * 64 - 4, size * 8);
  let h0 = 0x67452301, h1 = 0xEFCDAB89 | 0, h2 = 0x98BADCFE | 0, h3 = 0x10325476, h4 = 0xC3D2E1F0 | 0;
  for (let at = 0; at < data.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = v.getInt32(at + 4 * i);
    for (let i = 16; i < 80; i++) { const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = x << 1 | x >>> 31; }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c | ~b & d) + 0x5A827999 : i < 40 ? (b ^ c ^ d) + 0x6ED9EBA1
        : i < 60 ? (b & c | b & d | c & d) + 0x8F1BBCDC : (b ^ c ^ d) + 0xCA62C1D6;
      const next = (a << 5 | a >>> 27) + f + e + w[i] | 0;
      e = d; d = c; c = b << 30 | b >>> 2; b = a; a = next;
    }
    h0 = h0 + a | 0; h1 = h1 + b | 0; h2 = h2 + c | 0; h3 = h3 + d | 0; h4 = h4 + e | 0;
  }
  const out = new Uint8Array(20);
  [h0, h1, h2, h3, h4].forEach((h, i) => view(out).setInt32(4 * i, h));
  return out;
}

function coloCrypt(slot, encrypt) {
  const out = slot.slice();
  let key = slot.slice(-20).map(b => 255 - b);
  for (let at = 0x18; at < COLO_BODY; at += 20) {
    for (let i = 0; i < 20; i++) out[at + i] = slot[at + i] ^ key[i];
    key = sha1((encrypt ? out : slot).subarray(at, at + 20));
  }
  return out;
}
function coloDigest(plain) {
  const body = plain.slice(0, COLO_BODY);
  body.fill(0, 12, 16);
  return sha1(body);
}
function coloHeader(raw) {
  let sum = 0;
  for (let i = 0; i < 32; i += 4) if (i !== 12) sum += view(raw).getUint32(i);
  return -sum >>> 0;
}
function coloOpen(raw) {
  if (raw[0] !== 1 || raw[1] !== 1 || view(raw).getUint32(12) !== coloHeader(raw)) return null;
  const plain = coloCrypt(raw, false), digest = raw.slice(-20);
  return coloDigest(plain).every((b, i) => b === digest[i]) ? plain : null;
}
function coloClose(plain) {
  plain = plain.slice();
  plain.set(coloDigest(plain), COLO_SLOT - 20);
  const raw = coloCrypt(plain, true);
  view(raw).setUint32(12, coloHeader(raw));
  return raw;
}

// --- XD slot: four rolling 16-bit keys, and four sums ---

const XD_SLOT = 0x28000, XD_BODY = 0x27FD8;

function xdCrypt(slot, sign) {
  const out = slot.slice(), v = view(out);
  let keys = [0, 1, 2, 3].map(i => v.getUint16(8 + 2 * i));
  for (let at = 0x10; at < XD_BODY; at += 8) {
    keys.forEach((k, i) => v.setUint16(at + 2 * i, v.getUint16(at + 2 * i) + sign * k & 0xFFFF));
    const next = keys.map((k, i) => k + [0x43, 0x29, 0x17, 0x13][i] & 0xFFFF);
    keys = [0, 4, 8, 12].map(shift => next.reduce((word, k, i) => word | (k >> shift & 15) << 4 * i, 0));
  }
  return out;
}
function xdSums(plain) {
  const v = view(plain), out = [];
  for (let part = 0; part < 4; part++) {
    let sum = 0;
    for (let i = 0; i < 0x9FF4; i += 2) {
      const at = 8 + part * 0x9FF4 + i;
      if (at < 0x10 || at >= 0x20) sum += v.getUint16(at);
    }
    out.unshift(sum & 0xFFFF, sum >>> 16);
  }
  return out;
}
function xdOpen(raw) {
  if (raw[0] !== 1 || raw[1] !== 1 || raw[2] !== 1) return null;
  const plain = xdCrypt(raw, -1);
  return xdSums(plain).every((s, i) => s === view(plain).getUint16(0x10 + 2 * i)) ? plain : null;
}
function xdClose(plain) {
  plain = plain.slice();
  xdSums(plain).forEach((s, i) => view(plain).setUint16(0x10 + 2 * i, s));
  return xdCrypt(plain, 1);
}

// --- files ---

const GAMES = {
  GC6E01: { name: 'Colosseum', Kind: ColosseumSave, names: NAMES.colo, size: 0x60040, slot: COLO_SLOT, slots: 3, open: coloOpen, close: coloClose },
  GXXE01: { name: 'XD', Kind: XDSave, names: NAMES.xd, size: 0x56040, slot: XD_SLOT, slots: 2, open: xdOpen, close: xdClose },
};

export function load(bytes) {
  const game = GAMES[String.fromCharCode(...bytes.subarray(0, 6))];
  if (!game) throw new SaveError('This is not a USA Pokemon Colosseum or Pokemon XD .gci file.');
  if (bytes.length !== game.size) throw new SaveError(`This ${game.name} save is not the expected size.`);
  let best = null;
  for (let i = 0; i < game.slots; i++) {
    const at = 0x6040 + i * game.slot, plain = game.open(bytes.slice(at, at + game.slot)), count = view(bytes).getInt32(at + 4);
    if (plain && (!best || count > best.count)) best = { at, plain, count };
  }
  if (!best) throw new SaveError(`Every copy of the ${game.name} save in this file is damaged.`);
  const file = { build() {
    const out = bytes.slice();
    out.set(game.close(best.plain), best.at);
    return out;
  } };
  const save = new game.Kind(file, best.plain, game.names).open();
  save.title = `${game.name}: ${save.text(save.trainer)}, save number ${best.count}`;
  return [save];
}
