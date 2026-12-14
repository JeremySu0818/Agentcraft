FROM node:24-bookworm-slim AS build
WORKDIR /source
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm pack --silent --pack-destination /tmp && \
    npm install --offline --prefix /opt/runtime --omit=dev --ignore-scripts /tmp/*agentcraft-*.tgz

FROM node:24-bookworm-slim
ENV AGENTCRAFT_HOME=/data AGENTCRAFT_CHROMIUM=/usr/bin/chromium \
    MINDCRAFT_BIND_HOST=0.0.0.0 NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends chromium ca-certificates fonts-noto-cjk tini && \
    rm -rf /var/lib/apt/lists/* && install -d -o node -g node -m 0700 /data
COPY --from=build /opt/runtime /opt/runtime
RUN ln -s /opt/runtime/node_modules/.bin/agentcraft /usr/local/bin/agentcraft
WORKDIR /data
USER node
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini","--","agentcraft"]
CMD ["start"]
