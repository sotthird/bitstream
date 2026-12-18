// Not every Node can run TypeScript itself (some distributions leave that out), so Vite loads it.
import { runnerImport } from 'vite';

const { module } = await runnerImport(new URL('./cert.ts', import.meta.url).pathname);
module.command(process.argv[2]);
