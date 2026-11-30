# Retrivio web app. Works on Render, Railway, Fly.io, or any VPS with Docker.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev
COPY index.html login.html help.html ./
COPY css css
COPY js js
COPY assets assets
COPY server/*.js server/
USER node
EXPOSE 8080
CMD ["node", "server/index.js"]
