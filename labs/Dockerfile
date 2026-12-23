FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM python:3.14-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --only-binary :all: -r requirements.txt
COPY api ./api
COPY oracle ./oracle
COPY simulator ./simulator
COPY models ./models
COPY web ./web
COPY --from=web /app/node_modules/ethers/dist/ethers.min.js ./node_modules/ethers/dist/ethers.min.js
ENV PYTHONUNBUFFERED=1
