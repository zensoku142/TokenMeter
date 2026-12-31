FROM node:24-alpine
WORKDIR /app
COPY start.mjs server.mjs ./
COPY lib/ ./lib/
RUN node start.mjs --prepare && mkdir -p /data && chown node:node /data
USER node
ENV TOKEN_MONITOR_HOST=0.0.0.0 TOKEN_MONITOR_DATA_FILE=/data/devices.sqlite
EXPOSE 17321
VOLUME ["/data"]
CMD ["node", "start.mjs"]
