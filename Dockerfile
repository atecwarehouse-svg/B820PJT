# 회사 서버용 앱 이미지. 비밀값은 넣지 않는다(실행 시 selfhost/.env·env_file로 주입).
FROM node:22-bookworm-slim

# PDF·노선 스크린샷용 크롬 + 한글 폰트. Vercel이 아니면 코드가 PUPPETEER_EXECUTABLE_PATH의 크롬을 쓴다.
# 데비안 chromium 래퍼는 /etc/chromium.d/* 를 읽어 옵션을 붙인다 — 컨테이너(root) 안이라 샌드박스를 끈다.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-noto-cjk ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && echo 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox"' > /etc/chromium.d/no-sandbox
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    NEXT_TELEMETRY_DISABLED=1

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .

# NEXT_PUBLIC_* 는 빌드 때 코드에 박힌다. 서버 코드는 이 주소의 /rest/v1 을 POSTGREST_URL로 돌린다(비밀값 아님).
ARG GIT_SHA=""
ENV NEXT_PUBLIC_SUPABASE_URL=http://selfhost.local \
    VERCEL_GIT_COMMIT_SHA=$GIT_SHA
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000
CMD ["npx", "next", "start", "-p", "3000"]
