FROM node:22-alpine
WORKDIR /app

# Install deps
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# Copy app
COPY . .

ENV NODE_ENV=production \
    PORT=3000
EXPOSE 3000

CMD ["npm","start"]


