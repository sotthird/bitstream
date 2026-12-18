/** A QR code drawn with half blocks, two rows of modules to each line of the terminal. */
export function terminalQr({ size, dark }: { size: number; dark: (row: number, col: number) => boolean }): string {
  const quiet = 2;
  const at = (row: number, col: number) => row >= 0 && col >= 0 && row < size && col < size && dark(row, col);
  const lines: string[] = [];
  for (let y = -quiet; y < size + quiet; y += 2) {
    let line = '';
    for (let x = -quiet; x < size + quiet; x++) line += [[' ', '▄'], ['▀', '█']][Number(at(y, x))]![Number(at(y + 1, x))];
    // Black on white whatever the terminal's own colours: a camera reads dark on light best.
    lines.push(`\x1b[30;107m${line}\x1b[0m`);
  }
  return lines.join('\n');
}
