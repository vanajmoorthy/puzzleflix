FROM node:22
WORKDIR /usr/src/app
COPY . .
RUN npm ci
ENV VITE_ENVIRONMENT=PRODUCTION
RUN npm run build
EXPOSE 24600
CMD ["npm", "run", "serve"]
