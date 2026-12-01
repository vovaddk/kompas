// Збірка для GitHub Pages: npm run build:pages. Результат у client/dist-pages.
import { spawnSync } from 'node:child_process';

const r = spawnSync('npm', ['run', 'build', '-w', 'client'], { stdio: 'inherit', shell: true, env: { ...process.env, PAGES: '1' } });
process.exit(r.status ?? 1);
