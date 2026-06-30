# Edge reverse proxy: TLS termination, gzip, SPA fallback, /api proxy, security headers.
FROM nginx:1.27-alpine

# Replace the default config with the BLS reverse-proxy configuration.
COPY infra/nginx/nginx.conf /etc/nginx/nginx.conf
COPY infra/nginx/conf.d/bls.conf /etc/nginx/conf.d/default.conf

EXPOSE 80 443
CMD ["nginx", "-g", "daemon off;"]
