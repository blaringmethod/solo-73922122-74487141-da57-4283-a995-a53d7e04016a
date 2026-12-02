import { defineConfig } from 'vite';

// 网页仅使用静态资源；开发服务器与预览服务器均绑定 0.0.0.0，
// 便于 Docker Compose 端口映射后从宿主访问。
export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
  },
});
