import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fetchCambluGoogleCalendarEvents } from './functions/src/googleCalendar';

function localGoogleCalendarApiPlugin(): Plugin {
  return {
    name: 'camblu-local-google-calendar-api',
    configureServer(server) {
      server.middlewares.use('/api/calendar/google-events', async (_req, res) => {
        try {
          const events = await fetchCambluGoogleCalendarEvents();
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'public, max-age=300');
          res.end(JSON.stringify({ ok: true, events }));
        } catch (err) {
          console.warn('[CAMBLU:Vite] Falha ao consultar Google Agenda local', err);
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              ok: false,
              events: [],
              error: 'Falha ao consultar Google Agenda.',
            }),
          );
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localGoogleCalendarApiPlugin()],
  optimizeDeps: {
    exclude: ['@jsquash/webp', '@jsquash/jpeg', '@jsquash/oxipng'],
  },
  server: {
    allowedHosts: ['.trycloudflare.com'],
  },
  build: {
    outDir: 'dist',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor',
              test: /node_modules\/(react|react-dom|react-router|react-router-dom)\//,
            },
            {
              name: 'firebase',
              test: /node_modules\/(firebase|@firebase)\//,
            },
            {
              name: 'pdf',
              test: /node_modules\/(pdf-lib|qrcode)\//,
            },
            {
              name: 'three',
              test: /node_modules\/three\//,
            },
          ],
        },
      },
    },
  },
});
