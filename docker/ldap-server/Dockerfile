# Pinned: the image under `latest` is a new build that refuses the --copy-service flag.
FROM osixia/openldap:1.5.0

# Copy bootstrap LDIF to create test users
COPY bootstrap.ldif /container/service/slapd/assets/config/bootstrap/ldif/custom/

HEALTHCHECK --interval=2s --timeout=5s --retries=15 --start-period=10s \
  CMD ldapsearch -x -H ldap://localhost -b "dc=test,dc=local" -D "cn=admin,dc=test,dc=local" -w "$LDAP_ADMIN_PASSWORD" > /dev/null 2>&1 || exit 1

EXPOSE 389 636
