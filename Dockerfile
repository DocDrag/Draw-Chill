# Stage 1: Build frontend (TypeScript + React + Vite)
FROM node:22-alpine AS web-builder
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# Stage 2: Build single static Go binary with embedded frontend
FROM golang:1.23-alpine AS go-builder
WORKDIR /app/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
COPY --from=web-builder /app/server/static ./static
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /drawserver .

# Stage 3: Minimal runtime image
FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=go-builder /drawserver /drawserver
ENV PORT=8080
EXPOSE 8080
CMD ["/drawserver"]
