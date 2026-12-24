/** Extract host and port from a mongodb URI, falling back to localhost:27017. */
export function parseUri(uri: string): { host: string; port: number } {
  try {
    const url = new URL(uri);
    const hostname = url.hostname || 'localhost';
    const port = url.port ? Number.parseInt(url.port, 10) : 27017;
    return { host: hostname, port };
  } catch (_error) {
    // Fallback for malformed URIs
    return { host: 'localhost', port: 27017 };
  }
}

/** Rewrite a URI to point at a local SSH-tunnel port on 127.0.0.1. */
export function modifyUriForTunnel(uri: string, localPort: number): string {
  try {
    const url = new URL(uri);
    url.hostname = '127.0.0.1';
    url.port = localPort.toString();
    return url.toString();
  } catch (_error) {
    // Fallback for malformed URIs
    return `mongodb://127.0.0.1:${localPort}`;
  }
}

export function buildUri(options: {
  host: string;
  port: number;
  username?: string;
  password?: string;
  database?: string;
  authSource?: string;
  replicaSet?: string;
  ssl?: boolean;
}): string {
  let uri = 'mongodb://';

  if (options.username) {
    uri += encodeURIComponent(options.username);
    if (options.password) {
      uri += `:${encodeURIComponent(options.password)}`;
    }
    uri += '@';
  }

  uri += `${options.host}:${options.port}`;

  if (options.database) {
    uri += `/${options.database}`;
  }

  const params: string[] = [];

  if (options.authSource) {
    // Always include authSource explicitly — the driver defaults to the
    // database in the URI path (not 'admin') when authSource is omitted.
    params.push(`authSource=${encodeURIComponent(options.authSource)}`);
  }

  if (options.replicaSet) {
    params.push(`replicaSet=${encodeURIComponent(options.replicaSet)}`);
  }

  if (options.ssl) {
    params.push('ssl=true');
  }

  if (params.length > 0) {
    uri += `?${params.join('&')}`;
  }

  return uri;
}
