import { defineConfig } from 'vite';

export default defineConfig({
  // Port fixe : .vscode/launch.json pointe dessus.
  server: { port: 5173, strictPort: true, proxy: { '/events': 'http://localhost:3000' } },
});
