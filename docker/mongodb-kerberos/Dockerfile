FROM mongodb/mongodb-enterprise-server:7.0-ubi9

USER root

# Kerberos client tools (kinit, klist) AND the Cyrus SASL GSSAPI plugin.
#
# `cyrus-sasl-gssapi` is required: without it mongod cannot offer the GSSAPI mechanism at all,
# and every attempt fails on the server with
#   "SASL(-4): no mechanism available: Couldn't find mech GSSAPI"
# while the client side looks correct (KRB5_TRACE shows a valid service ticket). That looks like
# a keytab or principal problem, but it is not.
#
# `7.0-ubi9` is a moving tag, and a newer base can drop the plugin. So the packages are
# installed here rather than taken from whatever the base ships.
RUN dnf install -y krb5-workstation cyrus-sasl-gssapi && dnf clean all

COPY entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh

HEALTHCHECK --interval=2s --timeout=5s --retries=30 --start-period=10s \
  CMD test -f /tmp/mongod-ready

EXPOSE 27017

ENTRYPOINT ["/entrypoint.sh"]
