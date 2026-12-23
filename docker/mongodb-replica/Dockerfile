FROM mongo:7.0

# Copy custom entrypoint (bypasses default mongo entrypoint to handle replSet init)
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# Healthcheck waits for the sentinel file written after RS init completes
HEALTHCHECK --interval=2s --timeout=5s --retries=30 --start-period=10s \
  CMD test -f /tmp/rs-ready

ENTRYPOINT ["/entrypoint.sh"]
