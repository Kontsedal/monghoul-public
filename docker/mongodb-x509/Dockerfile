FROM mongo:7.0

# Install OpenSSL for certificate generation
RUN apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

# Copy initialization script
COPY init-mongo.sh /docker-entrypoint-initdb.d/

# Copy pre-generated certificates
COPY certs /certs

# Create server PEM (cert + key combined) if not present, fix permissions
RUN cat /certs/server.crt /certs/server.key > /certs/server.pem && \
    chmod 600 /certs/server.pem /certs/server.key /certs/ca.key && \
    chmod 644 /certs/ca.crt /certs/server.crt /certs/client.crt /certs/client.pem && \
    chown -R mongodb:mongodb /certs

# Set permissions
RUN chmod +x /docker-entrypoint-initdb.d/init-mongo.sh

EXPOSE 27017

# Start with TLS enabled
CMD ["mongod", "--bind_ip_all", "--tlsMode", "allowTLS", "--tlsCertificateKeyFile", "/certs/server.pem", "--tlsCAFile", "/certs/ca.crt"]
