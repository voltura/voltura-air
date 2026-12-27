FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package*.json ./
COPY services/relay/package.json services/relay/package.json
RUN npm install --global npm@12.2.3 \
    && npm ci --omit=dev --workspace @voltura-air/relay --include-workspace-root=false
COPY services/relay/tsconfig.json services/relay/tsconfig.json
COPY services/relay/src services/relay/src
CMD ["npm", "run", "start", "--workspace", "@voltura-air/relay"]
