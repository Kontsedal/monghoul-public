FROM ubuntu:22.04

RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y \
    krb5-kdc krb5-admin-server && \
    rm -rf /var/lib/apt/lists/*

RUN mkdir -p /keytabs

COPY kdc-init.sh /kdc-init.sh
RUN sed -i 's/\r$//' /kdc-init.sh && chmod +x /kdc-init.sh

HEALTHCHECK --interval=2s --timeout=5s --retries=15 --start-period=5s \
  CMD test -f /tmp/kdc-ready

EXPOSE 88 749

ENTRYPOINT ["/kdc-init.sh"]
