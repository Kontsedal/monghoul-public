FROM mongodb/mongodb-enterprise-server:7.0-ubi9

USER root

COPY entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh

HEALTHCHECK --interval=2s --timeout=5s --retries=30 --start-period=10s \
  CMD test -f /tmp/mongod-ready

EXPOSE 27017

ENTRYPOINT ["/entrypoint.sh"]
