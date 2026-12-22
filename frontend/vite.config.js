import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 构建产物直接输出到项目根的 dist/，由 backend/server.py 托管
export default defineConfig({
  base: '/dist/',
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react')) return 'react';
          if (id.includes('node_modules')) return 'vendor';
        }
      }
    }
  }
});
