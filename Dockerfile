FROM node:24-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     ffmpeg \
     python3 \
     curl \
     ca-certificates \
     fontconfig \
     fonts-dejavu-core \
  && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && fc-cache -f \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY web/public ./web/public
COPY scripts ./scripts

ENV NODE_ENV=production
ENV PORT=3080
EXPOSE 3080

VOLUME ["/app/data"]

CMD ["npm", "start"]
