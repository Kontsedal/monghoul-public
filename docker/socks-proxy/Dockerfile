# A SOCKS5 proxy for the connection tests.
#
# The driver reaches a MongoDB through `proxyHost`/`proxyPort`, optionally with
# `proxyUsername`/`proxyPassword`, and it needs the optional `socks` package to do it. Without
# the package a URI naming `proxyHost` fails with `MongoMissingDependencyError`.
#
# Dante is used rather than a Go one-liner because it can require a username and a password, which
# is the half that matters here: `proxyPassword` is a credential the app takes out of the stored
# URI and puts back to connect, and the tests prove that the round trip reaches a server.
FROM ubuntu:22.04

RUN apt-get update && \
    apt-get install -y dante-server iproute2 && \
    rm -rf /var/lib/apt/lists/*

# One user, for the authenticated case. The anonymous case is a second rule in the config below.
RUN useradd -M -s /usr/sbin/nologin proxyuser && \
    echo 'proxyuser:proxypass' | chpasswd

COPY sockd.conf /etc/sockd.conf

EXPOSE 1080
CMD ["/usr/sbin/danted", "-f", "/etc/sockd.conf", "-N", "1"]
