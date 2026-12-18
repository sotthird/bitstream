/** Where Bitstream keeps what is not part of the project. */
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Settings that outlive an update: the trusted devices and the local certificate authority. */
export const configFolder = (): string => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'bitstream');
