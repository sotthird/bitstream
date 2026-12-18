/** What the GNOME tile (gnome/) shows, worked out from what the system says. */
import { describe, expect, it } from 'vitest';
import { describeFiles, freeName, parseAsk, subtitle, unitState } from '../gnome/bitstream-airdrop@bitstream/state.js';

const show = (active: string, result = 'success') =>
  `LoadState=loaded\nActiveState=${active}\nResult=${result}\nActiveEnterTimestampMonotonic=1000000\n`;

describe('the AirDrop tile', () => {
  it('reads the state of the service', () => {
    expect(unitState('', false, 0).state).toBe('missing');
    expect(unitState(show('inactive'), false, 0).state).toBe('off');
    expect(unitState(show('failed', 'timeout'), false, 0).state).toBe('off');
    expect(unitState(show('failed', 'exit-code'), false, 0).state).toBe('failed');
    expect(unitState(show('active'), false, 1_000_000).state).toBe('starting');
    expect(unitState(show('active'), true, 61_000_000)).toEqual({ state: 'on', secondsLeft: 120 });
    expect(unitState(show('deactivating'), true, 0).state).toBe('stopping');
  });

  it('says what is happening', () => {
    expect(subtitle('off', 0, false, false)).toBe('Turns Wi-Fi off');
    expect(subtitle('on', 161, false, false)).toBe('Waiting · 2:41');
    expect(subtitle('on', 9, true, false)).toBe('Receiving · 0:09');
    expect(subtitle('on', 9, false, true)).toBe('Asking · 0:09');
  });

  it('takes only a well-formed question, and tidies what a sender wrote', () => {
    expect(parseAsk('nonsense')).toBeNull();
    expect(parseAsk('{"id":"1 accept","files":[]}')).toBeNull();
    expect(parseAsk('{"id":"5"}')).toBeNull();
    const ask = parseAsk(JSON.stringify({ id: '5', sender: 'A\u202eB\nC', files: [{ name: 'x'.repeat(500), size: 2_500_000 }] }))!;
    expect(ask.sender).toBe('ABC');
    expect(ask.files[0]!.name).toHaveLength(80);
    expect(describeFiles(ask.files)).toMatch(/· 2\.5 MB$/);
    expect(describeFiles(Array.from({ length: 5 }, () => ({ name: 'a', size: 0 })))).toBe('a\na\na\nand 2 more');
  });

  it('never writes over a file that is already in Downloads', () => {
    const taken = new Set(['a.jpg', 'a (2).jpg', '.env']);
    expect(freeName('b.jpg', (n) => taken.has(n))).toBe('b.jpg');
    expect(freeName('a.jpg', (n) => taken.has(n))).toBe('a (3).jpg');
    expect(freeName('.env', (n) => taken.has(n))).toBe('.env (2)');
  });
});
