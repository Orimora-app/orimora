FROM node:22-alpine AS build
RUN corepack enable && corepack prepare yarn@1.22.22 --activate
WORKDIR /app

COPY package.json yarn.lock* ./
RUN yarn install --frozen-lockfile || yarn install

COPY . .

ARG BASE_URL=/
ARG PUBLIC_SITE_URL=https://docs.orimora.com
ENV BASE_URL=${BASE_URL}
ENV PUBLIC_SITE_URL=${PUBLIC_SITE_URL}

# Praxistipps dogfooding pull (scripts/pull-orimora.mjs) — empty defaults mean
# the pull is skipped and the build stays green when the folder share isn't
# configured. COLLECTION = the Praxistipps collection id; TOKEN = its folder-share token.
ARG ORIMORA_URL=""
ARG ORIMORA_PRAXISTIPPS_COLLECTION=""
ARG ORIMORA_PRAXISTIPPS_TOKEN=""
ENV ORIMORA_URL=${ORIMORA_URL}
ENV ORIMORA_PRAXISTIPPS_COLLECTION=${ORIMORA_PRAXISTIPPS_COLLECTION}
ENV ORIMORA_PRAXISTIPPS_TOKEN=${ORIMORA_PRAXISTIPPS_TOKEN}

RUN yarn build

FROM nginx:alpine AS production
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
