FROM node:22
WORKDIR /usr/src/app
COPY . .
RUN npm ci
RUN npm install --global nodemon
EXPOSE 24100
CMD ["npm", "run", "start"]
