# The base is pinned by digest; the apt packages are not pinned.
FROM ubuntu:22.04@sha256:5ec03bb3441e8b0bf3b4f9cd4629a1ae763010dc3035bb8da3ae6cf026486401

# Install SSH server
RUN apt-get update && \
    apt-get install -y openssh-server && \
    rm -rf /var/lib/apt/lists/*

# Create SSH directory
RUN mkdir /var/run/sshd

# Configure SSH
RUN echo 'PermitRootLogin yes' >> /etc/ssh/sshd_config && \
    echo 'PasswordAuthentication yes' >> /etc/ssh/sshd_config

# Create test user
RUN useradd -m -s /bin/bash testuser && \
    echo 'testuser:testpass' | chpasswd

# Expose SSH port
EXPOSE 22

# Healthcheck: verify sshd is listening
HEALTHCHECK --interval=2s --timeout=5s --retries=10 --start-period=3s \
  CMD bash -c 'echo > /dev/tcp/localhost/22' || exit 1

# Start SSH server
CMD ["/usr/sbin/sshd", "-D"]

