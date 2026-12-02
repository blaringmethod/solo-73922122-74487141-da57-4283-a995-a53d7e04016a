# syntax=docker/dockerfile:1

# ---------- 构建阶段：安装依赖并执行 tsc 类型检查 + Vite 生产构建 ----------
FROM node:22-alpine AS build
WORKDIR /app

# 先拷贝依赖清单以利用 Docker 层缓存
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 拷贝源码与配置（.dockerignore 已排除 node_modules/dist/tmp 等）
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY scripts ./scripts

# 生产构建（tsc --noEmit 严格类型检查 + vite build）
RUN npm run build

# ---------- 运行阶段：nginx 托管静态产物 ----------
FROM nginx:1.27-alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null 2>&1 || exit 1

CMD ["nginx", "-g", "daemon off;"]
