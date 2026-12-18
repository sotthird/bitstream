export declare const UNIT: string;
export declare const LIMIT_SECONDS: number;
export declare const ASK_SECONDS: number;
export type State = 'missing' | 'off' | 'starting' | 'on' | 'stopping' | 'failed';
export interface Ask {
  id: string;
  sender: string;
  files: { name: string; size: number }[];
}
export declare function unitState(text: string, ready: boolean, nowMicros: number): { state: State; secondsLeft: number };
export declare function parseAsk(text: string): Ask | null;
export declare function describeFiles(files: Ask['files']): string;
export declare function freeName(name: string, taken: (name: string) => boolean): string;
export declare function clock(seconds: number): string;
export declare function subtitle(state: State, secondsLeft: number, receiving: boolean, asking: boolean): string;
