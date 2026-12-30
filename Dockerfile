FROM node:22-alpine
WORKDIR /app

COPY package.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm install && npm --prefix server install && npm --prefix client install

COPY . .
RUN npm run build

ENV PORT=3001
EXPOSE 3001

CMD ["node", "server/dist/index.js"]
