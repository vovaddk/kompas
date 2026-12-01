// HTTPS-тунель для тестів на телефоні без контейнерів: npm run tunnel
// Потрібен установлений cloudflared (winget install Cloudflare.cloudflared).
import { spawn, spawnSync } from 'node:child_process';

const port = process.env.PORT ?? '3001';
if (spawnSync('cloudflared', ['--version'], { shell: true }).status !== 0) {
  console.error('Не знайдено cloudflared. Установіть: winget install Cloudflare.cloudflared');
  console.error(
    'Без тунелю можна під’єднати Android кабелем: adb reverse tcp:3001 tcp:3001, далі http://localhost:3001 на телефоні.',
  );
  process.exit(1);
}
console.log('Тунель робить сервер доступним з інтернету за випадковою адресою. Зупинити: Ctrl+C.');
spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], {
  stdio: 'inherit',
  shell: true,
});
