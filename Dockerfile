FROM node:22-bookworm-slim AS base
WORKDIR /app

# Install dependencies cleanly
COPY package.json bun.lock* ./
RUN npm install --no-audit --no-fund

# Copy project source and build Vite frontend
COPY . .
ENV NODE_ENV=production
RUN npm run build

# Run Express + WebSocket production server
ENV PORT=3000
EXPOSE 3000
CMD ["npx", "tsx", "server.ts"]
