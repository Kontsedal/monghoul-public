FROM mongo:7.0

# Custom entrypoint, because the stock one has no way to initiate a replica set and then stay in
# the foreground. Same shape as `docker/mongodb-replica`, without the auth user.
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# The sentinel is written after the set has elected a primary, not when mongod starts answering:
# `--wait` on a `ping` healthcheck returns before the instance can accept a write.
HEALTHCHECK --interval=2s --timeout=5s --retries=40 --start-period=10s \
  CMD test -f /tmp/rs-ready

ENTRYPOINT ["/entrypoint.sh"]
