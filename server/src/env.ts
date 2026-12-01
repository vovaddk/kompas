import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
export const dbFile = () => process.env.DB_FILE ?? join(root, 'data', 'kompas.sqlite');
export const distDir = () => process.env.DIST_DIR ?? join(root, '../client/dist');
export const port = () => Number(process.env.PORT ?? 3001);
export const host = () => process.env.HOST ?? '127.0.0.1';
