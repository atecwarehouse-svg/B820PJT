# https 앞단. DuckDNS DNS 방식 인증서 — 80/443 포트를 안 열어도 발급된다.
# 플러그인 포함 바이너리는 Caddy 공식 빌드 서버에서 받는다(데비안 기반: CentOS 7에서 alpine 문제 회피).
FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && curl -fsSL -o /usr/bin/caddy "https://caddyserver.com/api/download?os=linux&arch=amd64&p=github.com/caddy-dns/duckdns" \
 && chmod +x /usr/bin/caddy && caddy version \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
ENV XDG_DATA_HOME=/data XDG_CONFIG_HOME=/config
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
