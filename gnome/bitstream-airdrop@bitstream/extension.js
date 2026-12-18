// The AirDrop tile in GNOME's top-right menu. It only does what the AirDrop web page
// does: asks systemd to start and stop the one receiver service (airdrop/install.sh
// allows that without a password), and answers the receiver's question through the
// files in shared/.airdrop. It needs no server or browser. What is accepted from here is
// then moved to the Downloads folder.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {ASK_SECONDS, UNIT, clock, describeFiles, freeName, parseAsk, subtitle, unitState} from './state.js';

const SYSTEMCTL = 'systemctl';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');

async function systemctl(...args) {
    const process = Gio.Subprocess.new([SYSTEMCTL, ...args],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const [out] = await process.communicate_utf8_async(null, null);
    if (!process.get_successful())
        throw new Error(`systemctl ${args[0]} failed`);
    return out;
}

const AirDropToggle = GObject.registerClass(
class AirDropToggle extends QuickToggle {
    _init(gicon) {
        super._init({title: 'AirDrop', gicon, toggleMode: false});
    }
});

const AirDropIndicator = GObject.registerClass(
class AirDropIndicator extends SystemIndicator {
    _init(gicon, shared) {
        super._init();
        this._shared = shared;
        this._state = 'off';
        this._ask = null;
        this._answered = '';
        this._before = null;
        // Sizes of new files at the last look: one that has stopped growing has arrived.
        this._sizes = new Map();
        this._arriving = false;
        this._timer = 0;
        this._gone = false;
        this._busy = false;

        this._icon = this._addIndicator();
        this._icon.gicon = gicon;
        this._icon.visible = false;
        // The countdown beside it in the top bar.
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER, visible: false});
        this.add_child(this._label);

        this._gicon = gicon;
        this._toggle = new AirDropToggle(gicon);
        this._toggle.connect('clicked', () => this._click().catch(logError));
        this.quickSettingsItems.push(this._toggle);

        this._refresh();
    }

    async _click() {
        const stop = this._state === 'on' || this._state === 'starting';
        if (this._state === 'missing') {
            Main.notify('AirDrop is not installed', 'In the Bitstream folder run: sudo airdrop/install.sh');
            return;
        }
        if (this._state === 'stopping')
            return;
        try {
            // Without --no-block the answer would wait for Wi-Fi to come back.
            await systemctl(stop ? 'stop' : 'start', '--no-block', UNIT);
        } catch {
            Main.notify('AirDrop', 'That did not work. Run “sudo airdrop/install.sh” again.');
        }
        await this._refresh();
    }

    /** Looks at the service and the receiver's question, and shows what it finds. */
    async _refresh() {
        if (this._busy || this._gone)
            return;
        this._busy = true;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        try {
            const text = await systemctl('show', UNIT,
                '--property=LoadState,ActiveState,Result,ActiveEnterTimestampMonotonic').catch(() => '');
            const ready = GLib.file_test('/sys/class/net/awdl0', GLib.FileTest.EXISTS);
            const {state, secondsLeft} = unitState(text, ready, GLib.get_monotonic_time());
            let ask = state === 'on' ? await this._pending() : null;
            if (ask?.id === this._answered)
                ask = null;
            // Also once the session has ended, for a file saved just before.
            await this._collect(state === 'on' || state === 'starting' || state === 'stopping');
            const receiving = state === 'on' && this._arriving;
            if (this._gone)
                return;
            if (state === 'failed' && this._state !== 'failed')
                Main.notify('AirDrop stopped with an error', `For details: journalctl -u ${UNIT}`);
            this._state = state;
            this._show(secondsLeft, receiving, ask);
        } catch (error) {
            logError(error);
        } finally {
            this._busy = false;
            if (!this._gone) {
                // Every second while it runs, for the countdown and a prompt question.
                const wait = this._state === 'off' || this._state === 'missing' || this._state === 'failed' ? 5 : 1;
                this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, wait, () => {
                    this._timer = 0;
                    this._refresh();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    _show(secondsLeft, receiving, ask) {
        const running = this._state === 'on' || this._state === 'starting';
        this._toggle.checked = running;
        this._toggle.subtitle = subtitle(this._state, secondsLeft, receiving, !!ask);
        this._icon.visible = running || this._state === 'stopping';
        this._label.visible = this._state === 'on';
        this._label.text = clock(secondsLeft);

        if (ask?.id !== this._ask?.id) {
            this._notification?.destroy();
            this._ask = ask;
            if (ask)
                this._notify(ask);
        }
    }

    async _pending() {
        const file = this._shared.get_child('.airdrop').get_child('request.json');
        try {
            const info = await file.query_info_async('time::modified', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, null);
            // One left behind by a stopped receiver is no longer a question.
            if (Date.now() / 1000 - info.get_attribute_uint64('time::modified') > ASK_SECONDS)
                return null;
            const [bytes] = await file.load_contents_async(null);
            return parseAsk(new TextDecoder().decode(bytes));
        } catch {
            return null;
        }
    }

    async _names() {
        const names = new Set();
        try {
            const list = await this._shared.enumerate_children_async('standard::name',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
            let found;
            while ((found = await list.next_files_async(100, GLib.PRIORITY_DEFAULT, null)).length) {
                for (const info of found) {
                    if (!info.get_name().startsWith('.'))
                        names.add(info.get_name());
                }
            }
        } catch {
            // Not made yet.
        }
        return names;
    }

    /** Moves what has arrived since Accept from the shared folder to Downloads. */
    async _collect(running) {
        if (!this._before)
            return;
        const moved = [];
        let waiting = false;
        for (const name of await this._names()) {
            if (this._before.has(name))
                continue;
            const file = this._shared.get_child(name);
            try {
                const info = await file.query_info_async('standard::type,standard::size',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
                if (info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;
                if (this._sizes.get(name) !== info.get_size()) {
                    this._sizes.set(name, info.get_size());
                    waiting = true;
                    continue;
                }
                moved.push(await this._moveToDownloads(file, name));
                this._sizes.delete(name);
                this._arriving = false;
            } catch (error) {
                // Left where it is, and not tried again.
                logError(error);
                this._before.add(name);
                Main.notify('AirDrop', `${name} is still in ${this._shared.get_path()}: it could not be moved.`);
            }
        }
        if (moved.length)
            Main.notify('AirDrop', `Saved to Downloads: ${moved.join(', ')}`);
        if (!running && !waiting) {
            this._before = null;
            this._arriving = false;
            this._sizes.clear();
        }
    }

    /** Answers with the name it has there, which differs if that one was taken. */
    async _moveToDownloads(file, name) {
        const path = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ??
            GLib.build_filenamev([GLib.get_home_dir(), 'Downloads']);
        const downloads = Gio.File.new_for_path(path);
        GLib.mkdir_with_parents(path, 0o755);
        const kept = freeName(name, candidate => downloads.get_child(candidate).query_exists(null));
        // A program of its own, so that a move to another disk does not stall the desktop.
        const mv = Gio.Subprocess.new(['mv', '-n', '--', file.get_path(), downloads.get_child(kept).get_path()],
            Gio.SubprocessFlags.STDERR_SILENCE);
        await mv.communicate_utf8_async(null, null);
        if (!mv.get_successful() || file.query_exists(null))
            throw new Error(`could not move ${name}`);
        return kept;
    }

    async _answer(ask, accept) {
        this._answered = ask.id;
        if (accept) {
            // Kept from an earlier Accept, so that a file still arriving is not forgotten.
            this._before ??= await this._names();
            this._arriving = true;
        }
        try {
            // Too late if the receiver has stopped waiting, or asks something else by now.
            if ((await this._pending())?.id !== ask.id)
                throw new Error('no longer asked');
            const answer = this._shared.get_child('.airdrop').get_child('answer');
            await answer.replace_contents_bytes_async(
                new GLib.Bytes(new TextEncoder().encode(`${ask.id} ${accept ? 'accept' : 'decline'}`)),
                null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch {
            this._arriving = false;
            Main.notify('AirDrop', 'Too late to answer. Send it again from the iPhone.');
        }
        await this._refresh();
    }

    _notify(ask) {
        const source = new MessageTray.Source({title: 'AirDrop', icon: this._gicon});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({
            source,
            title: `${ask.sender} wants to send`,
            body: describeFiles(ask.files),
            gicon: this._gicon,
            // Stays on screen until answered, also with Do Not Disturb on.
            urgency: MessageTray.Urgency.CRITICAL,
        });
        notification.addAction('Accept', () => this._answer(ask, true).catch(logError));
        notification.addAction('Decline', () => this._answer(ask, false).catch(logError));
        notification.connect('destroy', () => {
            if (this._notification === notification)
                this._notification = null;
        });
        this._notification = notification;
        source.addNotification(notification);
    }

    destroy() {
        this._gone = true;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._notification?.destroy();
        this.quickSettingsItems.forEach(item => item.destroy());
        super.destroy();
    }
});

export default class BitstreamAirDrop extends Extension {
    enable() {
        // Written by gnome/install.sh: where the receiver saves.
        const [, bytes] = this.dir.get_child('config.json').load_contents(null);
        const {shared} = JSON.parse(new TextDecoder().decode(bytes));
        const gicon = Gio.icon_new_for_string(`${this.path}/bitstream-airdrop-symbolic.svg`);
        this._indicator = new AirDropIndicator(gicon, Gio.File.new_for_path(shared));
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
