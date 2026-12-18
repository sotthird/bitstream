// What the AirDrop tile shows, worked out from what the system says. Nothing here
// touches GNOME, so it can be tested. It follows server/airdrop.ts.

export const UNIT = 'bitstream-airdrop.service';
/** Keep in step with RuntimeMaxSec in airdrop/install.sh. */
export const LIMIT_SECONDS = 180;
/** How long the receiver waits for an answer before it declines. */
export const ASK_SECONDS = 35;

/** The state of the receiver, from `systemctl show`, and the seconds it has left. */
export function unitState(text, ready, nowMicros) {
    const unit = new Map(text.split('\n').map(line => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
    }));
    const off = state => ({state, secondsLeft: 0});
    if (unit.get('LoadState') !== 'loaded')
        return off('missing');
    const active = unit.get('ActiveState');
    if (active === 'activating')
        return off('starting');
    if (active === 'deactivating')
        return off('stopping');
    // Running out of time is how a session normally ends.
    if (active === 'failed')
        return off(unit.get('Result') === 'timeout' ? 'off' : 'failed');
    if (active !== 'active')
        return off('off');
    const ran = (nowMicros - Number(unit.get('ActiveEnterTimestampMonotonic'))) / 1e6;
    return {state: ready ? 'on' : 'starting', secondsLeft: Math.max(0, Math.round(LIMIT_SECONDS - ran))};
}

// Names come from whoever is sending: no control or direction-changing characters, and not too long.
const clean = (text, most) => String(text ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').slice(0, most);

/** The receiver's question (request.json), or null if it cannot be read as one. */
export function parseAsk(text) {
    let ask;
    try {
        ask = JSON.parse(text);
    } catch {
        return null;
    }
    if (typeof ask?.id !== 'string' || !/^\d{1,40}$/.test(ask.id) || !Array.isArray(ask.files))
        return null;
    return {
        id: ask.id,
        sender: clean(ask.sender, 60) || 'An Apple device',
        files: ask.files.map(f => ({name: clean(f?.name, 80) || 'file', size: Number(f?.size) || 0})),
    };
}

function size(bytes) {
    if (bytes <= 0)
        return '';
    if (bytes < 1000)
        return `${bytes} B`;
    if (bytes < 1e6)
        return `${Math.round(bytes / 1e3)} KB`;
    return `${(bytes / 1e6).toFixed(1)} MB`;
}

/** The body of the notification: the first few files, and how many more. */
export function describeFiles(files) {
    const lines = files.slice(0, 3).map(f => [f.name, size(f.size)].filter(Boolean).join(' · '));
    if (files.length > 3)
        lines.push(`and ${files.length - 3} more`);
    return lines.join('\n') || 'Something with no name';
}

/** `name`, or "name (2)" and so on if it is taken: nothing is written over. */
export function freeName(name, taken) {
    const dot = name.lastIndexOf('.');
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    for (let n = 2; taken(candidate); n++)
        candidate = `${stem} (${n})${ending}`;
    return candidate;
}

export const clock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** The line under the tile's title. */
export function subtitle(state, secondsLeft, receiving, asking) {
    if (state === 'on') {
        const what = asking ? 'Asking' : receiving ? 'Receiving' : 'Waiting';
        return `${what} · ${clock(secondsLeft)}`;
    }
    return {
        missing: 'Not installed',
        off: 'Turns Wi-Fi off',
        starting: 'Starting…',
        stopping: 'Reconnecting…',
        failed: 'Failed',
    }[state];
}
