FROM node:22-alpine AS web-builder
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig*.json vite.config.ts components.json ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM python:3.12-slim
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    STUDIO_DB_PATH=/app/data/studio.db \
    STUDIO_STATIC_DIR=/app/static

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
COPY --from=web-builder /web/dist ./static

RUN mkdir -p /app/data

EXPOSE 8160

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8160"]
