import path from 'node:path';
import { Hono } from 'hono';

const PUBLIC_DASHBOARD_DIR = path.resolve(import.meta.dir, '../../public/dashboard');

interface StaticAsset {
  filename: string;
  contentType: string;
}

const ASSETS = {
  html: {
    filename: 'index.html',
    contentType: 'text/html; charset=utf-8',
  },
  css: {
    filename: 'styles.css',
    contentType: 'text/css; charset=utf-8',
  },
  js: {
    filename: 'app.js',
    contentType: 'application/javascript; charset=utf-8',
  },
} as const satisfies Record<string, StaticAsset>;

async function serveAsset(asset: StaticAsset): Promise<Response> {
  const filePath = path.join(PUBLIC_DASHBOARD_DIR, asset.filename);
  const file = Bun.file(filePath);

  if (!(await file.exists())) {
    return new Response(`Asset "${asset.filename}" not found`, {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  }

  return new Response(file, {
    status: 200,
    headers: {
      'Content-Type': asset.contentType,
      'Cache-Control': 'no-cache',
    },
  });
}

export function createDashboardUiRoutes() {
  const app = new Hono();

  app.get('/', () => serveAsset(ASSETS.html));
  app.get('/login', (c) => c.redirect('/dashboard'));
  app.get('/index.html', () => serveAsset(ASSETS.html));
  app.get('/styles.css', () => serveAsset(ASSETS.css));
  app.get('/app.js', () => serveAsset(ASSETS.js));

  return app;
}

export const dashboardUiRoutes = createDashboardUiRoutes();
