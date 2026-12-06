import { pathToFileURL } from 'node:url';
import { createApp } from './app.mjs';

export { createApp };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3080);
  const host = process.env.HOST || '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Проверь PORT.');
  const app = createApp({ appUrl: process.env.APP_URL || 'http://localhost:'+port });
  app.server.listen(port, host, () => {
    console.log('Тайный Санта открыт на '+(process.env.APP_URL || 'http://localhost:'+port));
  });
  for (const signal of ['SIGINT','SIGTERM']) {
    process.once(signal, () => {
      void app.close().catch(error => {
        console.error(error);
        process.exitCode = 1;
      });
    });
  }
}
