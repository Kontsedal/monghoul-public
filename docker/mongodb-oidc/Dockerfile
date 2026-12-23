FROM mongodb/mongodb-enterprise-server:7.0-ubi9

USER root

COPY entrypoint.sh /entrypoint.sh
COPY healthcheck.sh /healthcheck.sh
COPY providers.json providers-short.json /etc/mongod-oidc/
RUN sed -i 's/\r$//' /entrypoint.sh /healthcheck.sh && chmod +x /entrypoint.sh /healthcheck.sh

HEALTHCHECK --interval=2s --timeout=10s --retries=60 --start-period=10s \
  CMD /healthcheck.sh

EXPOSE 27017 27018 28090

ENTRYPOINT ["/entrypoint.sh"]
